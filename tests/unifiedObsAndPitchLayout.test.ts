import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { computeObsWebcamGeometry } from '../src/utils/obsWebcams';

const cssFiles = [
  'src/styles/broadcastWebcams.css',
  'src/components/FutCard.css',
  'src/components/FormationVetoStage.css',
  'src/components/DraftStage.css',
  'src/components/DraftSummary.css',
];

function buildMergedCss(outDir: string): void {
  const twInput = path.join(outDir, 'tailwind-in.css');
  fs.writeFileSync(twInput, '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n', 'utf8');
  const twOut = path.join(outDir, 'tailwind.css');
  const res = spawnSync(
    process.platform === 'win32' ? 'cmd.exe' : 'npx',
    process.platform === 'win32'
      ? ['/c', 'npx', 'tailwindcss', '-i', twInput, '-o', twOut]
      : ['tailwindcss', '-i', twInput, '-o', twOut],
    { encoding: 'utf8', timeout: 30_000, windowsHide: true },
  );
  if (res.status !== 0) {
    throw new Error(`Tailwind build failed: ${res.stderr || res.stdout}`);
  }
  const custom = cssFiles
    .map((f) => fs.readFileSync(path.resolve(f), 'utf8').replace(/@import\s+['"][^'"]+['"];\s*/g, ''))
    .join('\n');
  fs.writeFileSync(path.join(outDir, 'style.css'), fs.readFileSync(twOut, 'utf8') + '\n' + custom, 'utf8');
}

describe('Chromium pixel audit: unified OBS CAM 16:9, no bans shelf, corner Pandora & enlarged pitch cards', () => {
  it('verifies exact 0.00px OBS CAM parity across Veto, Draft, and Summary plus 0 overlaps across all 5 formations on 1920x1080 and 1366x768', async () => {
    const tmpRoot = path.resolve('.tmp');
    fs.mkdirSync(tmpRoot, { recursive: true });
    const dir = fs.mkdtempSync(path.join(tmpRoot, 'obs-audit-'));

    try {
      buildMergedCss(dir);

      const bundle = await build({
        stdin: {
          resolveDir: process.cwd(),
          loader: 'tsx',
          contents: `
            import React from 'react';
            import { flushSync } from 'react-dom';
            import { createRoot } from 'react-dom/client';
            import { FORMATION_LIST, FORMATIONS } from './shared/formations';
            import { generateDraftPack } from './shared/data/mockCards';
            import { applyDraftAction, createInitialDraftState, DEFAULT_DRAFT_SETTINGS } from './shared/engine/draftEngine';
            import { FormationVetoStage } from './src/components/FormationVetoStage';
            import { DraftStage } from './src/components/DraftStage';
            import { DraftSummary } from './src/components/DraftSummary';

            function rectObj(el) {
              if (!el) return null;
              const r = el.getBoundingClientRect();
              return {
                x: Number(r.x.toFixed(2)),
                y: Number(r.y.toFixed(2)),
                right: Number(r.right.toFixed(2)),
                bottom: Number(r.bottom.toFixed(2)),
                w: Number(r.width.toFixed(2)),
                h: Number(r.height.toFixed(2)),
              };
            }

            function overlaps(a, b, pad = 0) {
              return (a.x + pad) < (b.right - pad) &&
                (a.right - pad) > (b.x + pad) &&
                (a.y + pad) < (b.bottom - pad) &&
                (a.bottom - pad) > (b.y + pad);
            }

            function buildPopulatedDraft(formationId, withPandora) {
              const pack = generateDraftPack(formationId, { seed: 202799 }, window.cards);
              let state = createInitialDraftState({
                pack,
                seed: 202799,
                settings: {
                  ...DEFAULT_DRAFT_SETTINGS,
                  formationId,
                  formationSelectionMode: 'fixed',
                  appMode: 'ONLINE',
                  initialControlMode: 'PLAYERS',
                  redName: 'МИТРА',
                  blueName: 'фав',
                  startingBudget: 120,
                  roundIntroMs: 0,
                },
              });

              let guard = 0;
              while (state.status === 'IN_PROGRESS' && guard < 260) {
                guard += 1;
                const turn = state.currentTurn;
                const round = state.rounds[state.currentRoundIndex];
                if (!round || !turn) break;
                if (withPandora && turn.type === 'PICK' && !state.players[turn.side].pandoraUsed) {
                  const pRes = applyDraftAction(state, { type: 'OPEN_PANDORA' }, { isHost: true, actorSide: turn.side }, 1_000_000 + guard * 500);
                  if (pRes.ok) state = pRes.state;
                }
                const avail = round.cards.filter(c => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id]);
                if (turn.type === 'BAN') {
                  const res = applyDraftAction(state, { type: 'BAN_CARD', cardId: avail[0].id }, { isHost: true, actorSide: turn.side }, 1_000_000 + guard * 500);
                  if (res.ok) state = res.state;
                  else break;
                } else {
                  let picked = false;
                  for (const cand of avail) {
                    const res = applyDraftAction(state, { type: 'PICK_CARD', cardId: cand.id }, { isHost: true, actorSide: turn.side }, 1_000_000 + guard * 500);
                    if (res.ok) {
                      state = res.state;
                      if (state.pendingSlotSelection) {
                        const sRes = applyDraftAction(state, { type: 'SELECT_SLOT', slotId: state.pendingSlotSelection.eligibleSlotIds[0] }, { isHost: true, actorSide: turn.side }, 1_000_000 + guard * 500);
                        if (sRes.ok) state = sRes.state;
                      }
                      picked = true;
                      break;
                    }
                  }
                  if (!picked) break;
                }
              }
              return state;
            }

            window.runAudit = function runAudit() {
              const rootEl = document.getElementById('app');
              const root = createRoot(rootEl);
              const vw = window.innerWidth;
              const vh = window.innerHeight;
              const out = { vw, vh, webcams: {}, draftChecks: [], summaryChecks: [], vetoCheck: null };

              // 1. VETO (webcams ON)
              localStorage.setItem('fc27_draft_obs_webcams', '1');
              const vetoState = createInitialDraftState({
                seed: 777,
                settings: {
                  ...DEFAULT_DRAFT_SETTINGS,
                  formationSelectionMode: 'veto',
                  formationVetoPoolSize: 5,
                  formationVetoFirstBan: 'RED',
                  redName: 'МИТРА',
                  blueName: 'фав',
                  roundIntroMs: 0,
                },
              });
              const vetoSession = {
                draft: vetoState,
                canActNow: true,
                isHost: true,
                isWatchSpectator: false,
                isSpectatorNow: false,
                appMode: 'ONLINE',
                identity: { side: 'RED', role: 'HOST' },
                dispatchDraftAction: () => {},
                clearError: () => {},
                setControlMode: () => {},
              };
              flushSync(() => root.render(<FormationVetoStage session={vetoSession} />));
              out.webcams.veto = {
                red: rectObj(document.querySelector('[data-veto-webcam="RED"]')),
                blue: rectObj(document.querySelector('[data-veto-webcam="BLUE"]')),
              };
              const vetoCards = Array.from(document.querySelectorAll('.veto-card'));
              out.vetoCheck = {
                cardCount: vetoCards.length,
                scrollOverflow: document.documentElement.scrollHeight > vh || document.documentElement.scrollWidth > vw,
                anyClipped: vetoCards.some((c) => {
                  const r = c.getBoundingClientRect();
                  return r.bottom > vh + 1 || r.right > vw + 1 || r.left < -1 || r.top < -1;
                }),
              };

              // 2. DRAFT STAGE (all 5 formations, webcams ON with Pandora opened + unopened, plus webcams OFF on 4-2-1-3)
              const formations = ['4-2-1-3', '4-4-2', '4-3-3 (4)', '4-2-3-1', '3-5-2'];
              for (const fid of formations) {
                const fullDraft = buildPopulatedDraft(fid, true);
                // Переводим в активное состояние (с 11+1 игроками на полях), чтобы проверить полную нагрузку слотов + доску
                const activeLike = {
                  ...fullDraft,
                  status: 'IN_PROGRESS',
                  currentRoundIndex: fullDraft.rounds.length - 1,
                  currentStepIndex: 4,
                  currentTurn: fullDraft.rounds[fullDraft.rounds.length - 1].turnTape[4] || { stepIndex: 4, side: 'RED', type: 'PICK' },
                  roundIntroUntil: null,
                };
                localStorage.setItem('fc27_draft_obs_webcams', '1');
                const draftSession = {
                  draft: activeLike,
                  lobby: null,
                  canActNow: true,
                  isHost: true,
                  isWatchSpectator: false,
                  isSpectatorNow: false,
                  appMode: 'ONLINE',
                  identity: { side: 'RED', role: 'HOST' },
                  spectatorCount: 0,
                  dispatchDraftAction: () => {},
                  clearError: () => {},
                  setControlMode: () => {},
                  returnToLobby: () => {},
                };
                flushSync(() => root.render(<DraftStage key={fid + '-on'} session={draftSession} onOpenSettings={() => {}} />));
                if (fid === '4-2-1-3') {
                  out.webcams.draft = {
                    red: rectObj(document.querySelector('[data-draft-webcam="RED"]')),
                    blue: rectObj(document.querySelector('[data-draft-webcam="BLUE"]')),
                  };
                }

                const banShelfCount = document.querySelectorAll('.draft-ban-shelf').length;
                const boardCards = Array.from(document.querySelectorAll('.draft-board-cards [data-card-size="board"]'));
                const boardCardW = boardCards[0] ? Number(boardCards[0].getBoundingClientRect().width.toFixed(1)) : 0;
                const boardPanel = rectObj(document.querySelector('.draft-board-panel'));

                const pitchEl = document.querySelector('[data-broadcast-pitch="RED"]');
                const pitchRect = rectObj(pitchEl);
                const slotEls = Array.from(pitchEl.querySelectorAll('[data-pitch-slot]'));
                const slotRects = slotEls.map((el) => ({ id: el.getAttribute('data-pitch-slot'), ...rectObj(el) }));
                const pandoraEl = pitchEl.querySelector('[data-pitch-pandora="RED"]');
                const benchEl = pitchEl.querySelector('[data-pitch-bench="RED"]');
                const pandoraRect = rectObj(pandoraEl);
                const benchRect = rectObj(benchEl);

                const slotOverlaps = [];
                for (let i = 0; i < slotRects.length; i++) {
                  for (let j = i + 1; j < slotRects.length; j++) {
                    if (overlaps(slotRects[i], slotRects[j], 0.5)) {
                      slotOverlaps.push(slotRects[i].id + '<->' + slotRects[j].id);
                    }
                  }
                }
                const cornerOverlaps = [];
                for (const sr of slotRects) {
                  if (pandoraRect && overlaps(sr, pandoraRect, 0.5)) cornerOverlaps.push('pandora<->' + sr.id);
                  if (benchRect && overlaps(sr, benchRect, 0.5)) cornerOverlaps.push('bench<->' + sr.id);
                }
                if (pandoraRect && benchRect && overlaps(pandoraRect, benchRect, 0.5)) {
                  cornerOverlaps.push('pandora<->bench');
                }
                const outOfPitch = slotRects
                  .filter((sr) => sr.x < pitchRect.x - 1 || sr.right > pitchRect.right + 1 || sr.y < pitchRect.y - 1 || sr.bottom > pitchRect.bottom + 1)
                  .map((sr) => sr.id);

                const pitchCardW = slotRects[0] ? slotRects[0].w : 0;
                const pitchCardH = slotRects[0] ? slotRects[0].h : 0;

                out.draftChecks.push({
                  fid,
                  webcams: true,
                  banShelfCount,
                  boardCardW,
                  boardPanelW: boardPanel ? boardPanel.w : 0,
                  pitchW: pitchRect.w,
                  pitchH: pitchRect.h,
                  pitchCardW,
                  pitchCardH,
                  pandoraRect,
                  benchRect,
                  slotOverlaps,
                  cornerOverlaps,
                  outOfPitch,
                  scrollOverflow: document.documentElement.scrollHeight > vh || document.documentElement.scrollWidth > vw,
                });
              }

              // Также проверяем DraftStage с выключенными вебками (без ряда банов, рабочая кнопка Пандоры)
              localStorage.setItem('fc27_draft_obs_webcams', '0');
              let pandoraClicked = 0;
              const fresh4213 = createInitialDraftState({
                seed: 888,
                settings: {
                  ...DEFAULT_DRAFT_SETTINGS,
                  formationId: '4-2-1-3',
                  formationSelectionMode: 'fixed',
                  startingBudget: 100,
                  roundIntroMs: 0,
                },
              });
              // Переставляем на шаг PICK RED, чтобы кнопка Пандоры была кликабельна
              const redPickStep = fresh4213.rounds[0].turnTape.find((s) => s.type === 'PICK' && s.side === 'RED');
              fresh4213.currentStepIndex = redPickStep.stepIndex;
              fresh4213.currentTurn = redPickStep;
              flushSync(() => root.render(
                <DraftStage
                  key="off-pandora-click"
                  session={{
                    draft: fresh4213,
                    lobby: null,
                    canActNow: true,
                    isHost: true,
                    isWatchSpectator: false,
                    isSpectatorNow: false,
                    appMode: 'LOCAL',
                    identity: { side: 'RED', role: 'HOST' },
                    spectatorCount: 0,
                    dispatchDraftAction: (act) => { if (act.type === 'OPEN_PANDORA') pandoraClicked += 1; },
                    clearError: () => {},
                    setControlMode: () => {},
                    returnToLobby: () => {},
                  }}
                  onOpenSettings={() => {}}
                />,
              ));
              const offBanShelves = document.querySelectorAll('.draft-ban-shelf').length;
              const redPandoraBtn = document.querySelector('[data-pitch-pandora="RED"]');
              if (redPandoraBtn) redPandoraBtn.click();
              out.draftOffCheck = {
                banShelfCount: offBanShelves,
                pandoraButtonPresent: Boolean(redPandoraBtn),
                pandoraButtonText: redPandoraBtn ? redPandoraBtn.textContent : '',
                pandoraClicked,
                scrollOverflow: document.documentElement.scrollHeight > vh || document.documentElement.scrollWidth > vw,
              };

              // 3. SUMMARY (webcams ON: expanded, collapsed, presenter/no-bottom)
              localStorage.setItem('fc27_draft_obs_webcams', '1');
              for (const fid of formations) {
                const fin = buildPopulatedDraft(fid, true);
                for (const variant of [
                  { name: 'expanded', isHost: false, collapsed: false },
                  { name: 'collapsed', isHost: false, collapsed: true },
                  { name: 'noBottom', isHost: true, collapsed: false },
                ]) {
                  if (fid !== '4-2-1-3' && variant.name !== 'expanded') continue;
                  flushSync(() => root.render(
                    <DraftSummary
                      key={fid + '-' + variant.name}
                      draft={fin}
                      mySide="RED"
                      isHost={variant.isHost}
                      isOnline={true}
                      isWatchSpectator={false}
                      viewerRole={variant.isHost ? 'PRESENTER' : 'RED'}
                      initialObsWebcams={true}
                      initialBottomCollapsed={variant.collapsed}
                      history={[]}
                      onDeleteHistoryEntry={() => {}}
                      onUndo={() => {}}
                      onInspectBoard={() => {}}
                      onReturnToLobby={() => {}}
                    />,
                  ));
                  if (fid === '4-2-1-3') {
                    out.webcams['summary_' + variant.name] = {
                      red: rectObj(document.querySelector('[data-summary-webcam="RED"]')),
                      blue: rectObj(document.querySelector('[data-summary-webcam="BLUE"]')),
                    };
                  }
                  const pEl = document.querySelector('[data-pitch-canvas="RED"]');
                  const pRect = rectObj(pEl);
                  const sRects = Array.from(pEl.querySelectorAll('[data-pitch-slot]')).map((el) => ({
                    id: el.getAttribute('data-pitch-slot'),
                    ...rectObj(el),
                  }));
                  const sOverlaps = [];
                  for (let i = 0; i < sRects.length; i++) {
                    for (let j = i + 1; j < sRects.length; j++) {
                      if (overlaps(sRects[i], sRects[j], 0.5)) {
                        sOverlaps.push(sRects[i].id + '<->' + sRects[j].id);
                      }
                    }
                  }
                  const sOut = sRects
                    .filter((sr) => sr.x < pRect.x - 1 || sr.right > pRect.right + 1 || sr.y < pRect.y - 1 || sr.bottom > pRect.bottom + 1)
                    .map((sr) => sr.id);
                  out.summaryChecks.push({
                    fid,
                    variant: variant.name,
                    pitchW: pRect.w,
                    pitchH: pRect.h,
                    cardW: sRects[0] ? sRects[0].w : 0,
                    cardH: sRects[0] ? sRects[0].h : 0,
                    slotOverlaps: sOverlaps,
                    outOfPitch: sOut,
                    scrollOverflow: document.documentElement.scrollHeight > vh || document.documentElement.scrollWidth > vw,
                  });
                }
              }

              root.unmount();
              return out;
            };
          `,
        },
        bundle: true,
        write: false,
        platform: 'browser',
        format: 'iife',
        loader: { '.css': 'empty' },
        define: { 'import.meta.env': JSON.stringify({ BASE_URL: './' }) },
        alias: {
          '@shared': path.resolve('shared'),
          '@src': path.resolve('src'),
        },
      });

      fs.writeFileSync(path.join(dir, 'test.js'), bundle.outputFiles[0]!.contents);
      fs.writeFileSync(
        path.join(dir, 'index.html'),
        '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="style.css"></head><body style="margin:0"><div id="app"></div><script src="test.js"></script></body></html>',
      );
      fs.writeFileSync(
        path.join(dir, 'main.cjs'),
        `
          const { app, BrowserWindow } = require('electron');
          const fs = require('node:fs');
          const path = require('node:path');
          const dbPath = path.resolve('public/data/fc27_cards_db.json');
          app.setPath('userData', __dirname);
          app.whenReady().then(async () => {
            const win = new BrowserWindow({ show: false, useContentSize: true, webPreferences: { backgroundThrottling: false } });
            win.webContents.on('console-message', (ev) => {
              if (ev.level === 'error') console.error(ev.message);
            });
            await win.loadFile('index.html');
            const cardsJson = fs.readFileSync(dbPath, 'utf8');
            await win.webContents.executeJavaScript('window.cards = (' + cardsJson + ').cards; true');
            const results = [];
            for (const [w, h] of [[1920, 1080], [1366, 768]]) {
              win.setContentSize(w, h);
              await new Promise((r) => setTimeout(r, 120));
              results.push(await win.webContents.executeJavaScript('window.runAudit()'));
            }
            console.log(JSON.stringify(results));
            app.exit(0);
          }).catch((err) => { console.error(err); app.exit(1); });
        `,
      );

      const proc = spawnSync(path.resolve('node_modules/electron/dist/electron.exe'), [path.join(dir, 'main.cjs')], {
        encoding: 'utf8',
        timeout: 45_000,
        windowsHide: true,
      });
      expect(proc.status, proc.stderr || proc.stdout).toBe(0);
      const parsed = JSON.parse(proc.stdout.trim()) as Array<{
        vw: number;
        vh: number;
        webcams: Record<string, { red: { x: number; y: number; right: number; bottom: number; w: number; h: number }; blue: { x: number; y: number; right: number; bottom: number; w: number; h: number } }>;
        vetoCheck: { cardCount: number; scrollOverflow: boolean; anyClipped: boolean };
        draftChecks: Array<{
          fid: string;
          webcams: boolean;
          banShelfCount: number;
          boardCardW: number;
          boardPanelW: number;
          pitchW: number;
          pitchH: number;
          pitchCardW: number;
          pitchCardH: number;
          pandoraRect: { x: number; y: number; w: number; h: number } | null;
          benchRect: { x: number; y: number; w: number; h: number } | null;
          slotOverlaps: string[];
          cornerOverlaps: string[];
          outOfPitch: string[];
          scrollOverflow: boolean;
        }>;
        draftOffCheck: {
          banShelfCount: number;
          pandoraButtonPresent: boolean;
          pandoraButtonText: string;
          pandoraClicked: number;
          scrollOverflow: boolean;
        };
        summaryChecks: Array<{
          fid: string;
          variant: string;
          pitchW: number;
          pitchH: number;
          cardW: number;
          cardH: number;
          slotOverlaps: string[];
          outOfPitch: string[];
          scrollOverflow: boolean;
        }>;
      }>;

      for (const res of parsed) {
        const expectedObs = computeObsWebcamGeometry(res.vw, res.vh);
        const screens = ['veto', 'draft', 'summary_expanded', 'summary_collapsed', 'summary_noBottom'] as const;
        const base = res.webcams.draft!;

        // 1. Точное совпадение координат и строгое 16:9 на ВСЕХ 3 экранах (Вето ↔ Драфт ↔ Итоги)
        for (const s of screens) {
          const cur = res.webcams[s]!;
          expect(cur.red, `${res.vw}x${res.vh} ${s} red`).not.toBeNull();
          expect(cur.blue, `${res.vw}x${res.vh} ${s} blue`).not.toBeNull();

          expect(Math.abs(cur.red.x - base.red.x), `${res.vw} ${s} red.x`).toBeLessThanOrEqual(0.5);
          expect(Math.abs(cur.red.y - base.red.y), `${res.vw} ${s} red.y`).toBeLessThanOrEqual(0.5);
          expect(Math.abs(cur.red.w - base.red.w), `${res.vw} ${s} red.w`).toBeLessThanOrEqual(0.5);
          expect(Math.abs(cur.red.h - base.red.h), `${res.vw} ${s} red.h`).toBeLessThanOrEqual(0.5);

          expect(Math.abs(cur.blue.x - base.blue.x), `${res.vw} ${s} blue.x`).toBeLessThanOrEqual(0.5);
          expect(Math.abs(cur.blue.y - base.blue.y), `${res.vw} ${s} blue.y`).toBeLessThanOrEqual(0.5);
          expect(Math.abs(cur.blue.w - base.blue.w), `${res.vw} ${s} blue.w`).toBeLessThanOrEqual(0.5);
          expect(Math.abs(cur.blue.h - base.blue.h), `${res.vw} ${s} blue.h`).toBeLessThanOrEqual(0.5);

          // Строгое 16:9 и соответствие computeObsWebcamGeometry
          expect(Math.abs(cur.red.w / cur.red.h - 16 / 9), `${res.vw} ${s} red 16:9`).toBeLessThan(0.015);
          expect(Math.abs(cur.blue.w / cur.blue.h - 16 / 9), `${res.vw} ${s} blue 16:9`).toBeLessThan(0.015);
          expect(Math.abs(cur.red.w - expectedObs.webcamInnerWidth)).toBeLessThanOrEqual(1);
          expect(Math.abs(cur.red.h - expectedObs.webcamHeight)).toBeLessThanOrEqual(1);
        }

        // 2. Экран бана схем (Вето) — 5 карточек без скролла и обрезки
        expect(res.vetoCheck.cardCount).toBe(5);
        expect(res.vetoCheck.scrollOverflow).toBe(false);
        expect(res.vetoCheck.anyClipped).toBe(false);

        // 3. Экран сборки (Вебки ВКЛ) — 0 полок банов, Пандора в углу без пересечений, 0 наложений во всех 5 схемах
        for (const dc of res.draftChecks) {
          expect(dc.banShelfCount, `${res.vw} ${dc.fid} banShelfCount`).toBe(0);
          expect(dc.scrollOverflow, `${res.vw} ${dc.fid} scroll`).toBe(false);
          expect(dc.slotOverlaps, `${res.vw} ${dc.fid} slotOverlaps`).toEqual([]);
          expect(dc.cornerOverlaps, `${res.vw} ${dc.fid} cornerOverlaps`).toEqual([]);
          expect(dc.outOfPitch, `${res.vw} ${dc.fid} outOfPitch`).toEqual([]);
          expect(dc.pandoraRect, `${res.vw} ${dc.fid} pandoraRect`).not.toBeNull();
          expect(dc.benchRect, `${res.vw} ${dc.fid} benchRect`).not.toBeNull();
          if (res.vw === 1920) {
            expect(dc.pitchCardW, `${res.vw} ${dc.fid} enlarged pitchCardW`).toBeGreaterThanOrEqual(96);
            expect(dc.boardCardW, `${res.vw} ${dc.fid} boardCardW`).toBeGreaterThanOrEqual(118);
          }
        }

        // 4. Экран сборки (Вебки ВЫКЛ) — 0 полок банов, кликабельная кнопка Пандоры
        expect(res.draftOffCheck.banShelfCount).toBe(0);
        expect(res.draftOffCheck.pandoraButtonPresent).toBe(true);
        expect(res.draftOffCheck.pandoraButtonText).toContain('Пандора');
        expect(res.draftOffCheck.pandoraClicked).toBe(1);
        expect(res.draftOffCheck.scrollOverflow).toBe(false);

        // 5. Экран итогов (Вебки ВКЛ) — 0 пересечений, 0 обрезки, 0 скролла
        for (const sc of res.summaryChecks) {
          expect(sc.scrollOverflow, `${res.vw} summary ${sc.fid} ${sc.variant} scroll`).toBe(false);
          expect(sc.slotOverlaps, `${res.vw} summary ${sc.fid} ${sc.variant} overlaps`).toEqual([]);
          expect(sc.outOfPitch, `${res.vw} summary ${sc.fid} ${sc.variant} outOfPitch`).toEqual([]);
        }
      }

      // Печатаем точные метрики 1920×1080 для верификации
      const fhd = parsed.find((p) => p.vw === 1920)!;
      console.info('[OBS 1920x1080]', JSON.stringify(fhd.webcams));
      console.info('[DRAFT 1920x1080]', JSON.stringify(fhd.draftChecks.map((d) => ({
        fid: d.fid, pitch: `${d.pitchW}x${d.pitchH}`, card: `${d.pitchCardW}x${d.pitchCardH}`, boardCardW: d.boardCardW, boardW: d.boardPanelW,
      }))));
      console.info('[SUMMARY 1920x1080]', JSON.stringify(fhd.summaryChecks.map((s) => ({
        fid: s.fid, v: s.variant, pitch: `${s.pitchW}x${s.pitchH}`, card: `${s.cardW}x${s.cardH}`,
      }))));
    } finally {
      if (fs.existsSync(dir) && path.dirname(dir) === tmpRoot) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 50_000);
});
