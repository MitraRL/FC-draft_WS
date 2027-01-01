import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  FORMATION_LIST,
  FORMATIONS,
  computeSummaryPitchCardSize,
  getSummaryPitchLayout,
} from '../shared/formations';
import { applyDraftAction, createInitialDraftState } from '../shared/engine/draftEngine';
import { MOCK_CARDS, generateDraftPack } from '../shared/data/mockCards';
import { buildPublicDraftSnapshot } from '../shared/publicSnapshot';
import { DraftSummary, resolveSummaryViewerRole } from '../src/components/DraftSummary';
import {
  OBS_WEBCAMS_STORAGE_KEY,
  SUMMARY_BOTTOM_COLLAPSED_KEY,
  computeObsWebcamGeometry,
  loadObsWebcamsFlag,
  loadSummaryBottomCollapsedFlag,
  saveObsWebcamsFlag,
  saveSummaryBottomCollapsedFlag,
} from '../src/utils/obsWebcams';
import type { ControlMode, DraftCard, DraftState, FormationId, LobbyState } from '../shared/types';

const realCards: DraftCard[] = (() => {
  try {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/fc27_cards_db.json'), 'utf8'));
    return Array.isArray(raw) ? raw : Array.isArray(raw?.cards) ? raw.cards : MOCK_CARDS;
  } catch {
    return MOCK_CARDS;
  }
})();

interface Rect {
  slotId: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function buildSlotRects(formationId: FormationId, pitchW: number, pitchH: number): Rect[] {
  const preset = FORMATIONS[formationId];
  const layout = getSummaryPitchLayout(preset);
  const { width, height } = computeSummaryPitchCardSize(pitchW, pitchH, layout);

  return preset.slots.map((slot) => {
    const coord = layout.slots[slot.slotId]!;
    const cx = (coord.x / 100) * pitchW;
    const cy = (coord.y / 100) * pitchH;
    return {
      slotId: slot.slotId,
      left: cx - width / 2,
      right: cx + width / 2,
      top: cy - height / 2,
      bottom: cy + height / 2,
    };
  });
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function buildFinishedDraft(
  formationId: FormationId,
  options?: { controlMode?: ControlMode; appMode?: 'ONLINE' | 'LOCAL' },
): DraftState {
  const seed = 20261225;
  const pack = generateDraftPack(formationId, { seed }, realCards);
  let state = createInitialDraftState({
    pack,
    seed,
    settings: {
      formationId,
      formationSelectionMode: 'fixed',
      appMode: options?.appMode ?? 'ONLINE',
      initialControlMode: options?.controlMode ?? 'PLAYERS',
      redName: 'Красный',
      blueName: 'Синий',
      startingBudget: 120,
      roundIntroMs: 0,
    },
  });

  // Быстро проигрываем все шаги драфта до статуса FINISHED
  let guard = 0;
  while (state.status === 'IN_PROGRESS' && guard < 240) {
    guard += 1;
    const turn = state.currentTurn;
    const round = state.rounds[state.currentRoundIndex];
    if (!round || !turn) break;
    const available = round.cards.filter(
      (c) => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id],
    );
    if (turn.type === 'BAN') {
      const res = applyDraftAction(
        state,
        { type: 'BAN_CARD', cardId: available[0]!.id },
        { isHost: true, actorSide: turn.side },
        1_000_000 + guard * 1000,
      );
      if (res.ok) state = res.state;
      else break;
    } else {
      let picked = false;
      for (const candidate of available) {
        const res = applyDraftAction(
          state,
          { type: 'PICK_CARD', cardId: candidate.id },
          { isHost: true, actorSide: turn.side },
          1_000_000 + guard * 1000,
        );
        if (res.ok) {
          state = res.state;
          if (state.pendingSlotSelection) {
            const slotRes = applyDraftAction(
              state,
              { type: 'SELECT_SLOT', slotId: state.pendingSlotSelection.eligibleSlotIds[0]! },
              { isHost: true, actorSide: turn.side },
              1_000_000 + guard * 1000,
            );
            if (slotRes.ok) state = slotRes.state;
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

function renderSummary(
  draft: DraftState,
  overrides: Partial<Parameters<typeof DraftSummary>[0]> = {},
): string {
  return renderToStaticMarkup(
    createElement(DraftSummary, {
      draft,
      mySide: 'RED',
      isHost: true,
      isOnline: true,
      isWatchSpectator: false,
      initialObsWebcams: false,
      initialBottomCollapsed: false,
      history: [],
      onSaveMatchHistory: () => {},
      onDeleteHistoryEntry: () => {},
      onUndo: () => {},
      onInspectBoard: () => {},
      onReturnToLobby: () => {},
      ...overrides,
    }),
  );
}

describe('Summary pitch geometry & symmetry (all formations)', () => {
  it('центрирует GK строго на x=50 и выравнивает симметричные пары по Y и X для всех 5 схем', () => {
    for (const formation of FORMATION_LIST) {
      const layout = getSummaryPitchLayout(formation);
      const gk = layout.slots.GK;
      expect(gk).toBeDefined();
      expect(gk!.x).toBe(50);
      expect(gk!.y).toBeGreaterThanOrEqual(87);

      expect(Object.keys(layout.slots)).toHaveLength(11);

      const mirrorPairs: Array<[string, string]> = [
        ['LB', 'RB'],
        ['CM_1', 'CM_2'],
        ['CDM_1', 'CDM_2'],
        ['LW', 'RW'],
        ['LM', 'RM'],
        ['CAM_1', 'CAM_3'],
        ['ST_1', 'ST_2'],
      ];

      for (const [leftId, rightId] of mirrorPairs) {
        const left = layout.slots[leftId];
        const right = layout.slots[rightId];
        if (left && right) {
          expect(left.y, `${formation.id}: ${leftId}.y === ${rightId}.y`).toBe(right.y);
          expect(left.x + right.x, `${formation.id}: ${leftId}.x + ${rightId}.x === 100`).toBe(100);
        }
      }

      if (layout.slots.CB_3) {
        expect(layout.slots.CB_1!.y).toBe(layout.slots.CB_2!.y);
        expect(layout.slots.CB_2!.y).toBe(layout.slots.CB_3!.y);
        expect(layout.slots.CB_2!.x).toBe(50);
        expect(layout.slots.CB_1!.x + layout.slots.CB_3!.x).toBe(100);
      } else {
        expect(layout.slots.CB_1!.y).toBe(layout.slots.CB_2!.y);
        expect(layout.slots.CB_1!.x + layout.slots.CB_2!.x).toBe(100);
      }

      for (const centerId of ['ST', 'CAM', 'CAM_2']) {
        if (layout.slots[centerId]) {
          expect(layout.slots[centerId]!.x, `${formation.id}: ${centerId}.x === 50`).toBe(50);
        }
      }
    }
  });

  it('гарантирует 0 пересечений карт (включая ромбы химии), 0 обрезки и укрупнение карт (+25–35%+) в режимах Вебки ВКЛ/ВЫКЛ × Низ свёрнут/развёрнут на 1920×1080, 1440×900, 1366×768 и 1280×720', () => {
    const clamp = (min: number, val: number, max: number) => Math.max(min, Math.min(max, val));
    const SHIELD_ASPECT = 462 / 344;
    const screens = [
      { label: '1920x1080', vw: 1920, vh: 1080 },
      { label: '1440x900', vw: 1440, vh: 900 },
      { label: '1366x768', vw: 1366, vh: 768 },
      { label: '1280x720', vw: 1280, vh: 720 },
    ];

    const pitchViewports: Array<{
      label: string;
      width: number;
      height: number;
      screen: string;
      mode: 'ON-exp' | 'ON-col' | 'ON-nob' | 'OFF-exp' | 'OFF-col' | 'OFF-nob';
    }> = [];

    for (const s of screens) {
      const obs = computeObsWebcamGeometry(s.vw, s.vh);
      const gridGap = clamp(8, s.vw * 0.0065, 12);
      const benchW = clamp(94, s.vw * 0.068, 126);
      const headerOffH = s.vw >= 1600 ? 34 : 46;
      const teamOuterWWebcams = (s.vw - obs.shellPadX * 2 - gridGap) / 2;
      const pitchWWebcams = teamOuterWWebcams - (obs.colPad + 1) * 2 - benchW - 5;
      const summaryWebcamH = clamp(146, s.vh * 0.218, 236);

      // 1) Вебки ВКЛ + компактный 6×2 чек-лист развёрнут
      const bottomExpandedWebcams = clamp(104, s.vh * 0.102, 110);
      const row2HExpanded = s.vh - obs.shellPadY * 2 - obs.headerHeight - obs.shellGap * 2 - bottomExpandedWebcams;
      const pitchHWebcamsExpanded = row2HExpanded - (obs.colPad + 3 + 2) - (summaryWebcamH + 2) - 3;
      pitchViewports.push({
        label: `${s.label} [webcams ON, expanded]`,
        screen: s.label,
        mode: 'ON-exp',
        width: pitchWWebcams,
        height: pitchHWebcamsExpanded,
      });

      // 2) Вебки ВКЛ + чек-лист свёрнут (34px)
      const row2HCollapsed = s.vh - obs.shellPadY * 2 - obs.headerHeight - obs.shellGap * 2 - 34;
      const pitchHWebcamsCollapsed = row2HCollapsed - (obs.colPad + 3 + 2) - (summaryWebcamH + 2) - 3;
      pitchViewports.push({
        label: `${s.label} [webcams ON, collapsed]`,
        screen: s.label,
        mode: 'ON-col',
        width: pitchWWebcams,
        height: pitchHWebcamsCollapsed,
      });

      // 3) Вебки ВКЛ + без нижней панели (ведущий / зритель)
      const row2HNoBottom = s.vh - obs.shellPadY * 2 - obs.headerHeight - obs.shellGap;
      const pitchHWebcamsNoBottom = row2HNoBottom - (obs.colPad + 3 + 2) - (summaryWebcamH + 2) - 3;
      pitchViewports.push({
        label: `${s.label} [webcams ON, no-bottom]`,
        screen: s.label,
        mode: 'ON-nob',
        width: pitchWWebcams,
        height: pitchHWebcamsNoBottom,
      });

      // 4) Вебки ВЫКЛ + компактный 6×2 чек-лист развёрнут
      const bottomExpandedOff = clamp(106, s.vh * 0.104, 114);
      const teamOuterWOff = (s.vw - 16 - gridGap) / 2;
      const pitchWOff = teamOuterWOff - 12 - benchW - 5;
      const pitchHOffExpanded = s.vh - 10 - 48 - 10 - bottomExpandedOff - 10 - headerOffH - 4;
      pitchViewports.push({
        label: `${s.label} [webcams OFF, expanded]`,
        screen: s.label,
        mode: 'OFF-exp',
        width: pitchWOff,
        height: pitchHOffExpanded,
      });

      // 5) Вебки ВЫКЛ + чек-лист свёрнут (34px)
      const pitchHOffCollapsed = s.vh - 10 - 48 - 10 - 34 - 10 - headerOffH - 4;
      pitchViewports.push({
        label: `${s.label} [webcams OFF, collapsed]`,
        screen: s.label,
        mode: 'OFF-col',
        width: pitchWOff,
        height: pitchHOffCollapsed,
      });

      // 6) Вебки ВЫКЛ + без нижней панели (ведущий / зритель)
      const pitchHOffNoBottom = s.vh - 10 - 48 - 5 - 10 - headerOffH - 4;
      pitchViewports.push({
        label: `${s.label} [webcams OFF, no-bottom]`,
        screen: s.label,
        mode: 'OFF-nob',
        width: pitchWOff,
        height: pitchHOffNoBottom,
      });
    }

    for (const vp of pitchViewports) {
      for (const formation of FORMATION_LIST) {
        const layout = getSummaryPitchLayout(formation);
        const size = computeSummaryPitchCardSize(vp.width, vp.height, layout);
        const rects = buildSlotRects(formation.id, vp.width, vp.height);

        // Каждая карта максимально заполняет поле либо по высоте (>=20.4cqh), либо по ширине (при узком 16:10)
        const shieldCqhPct = ((size.width * SHIELD_ASPECT) / vp.height) * 100;
        const widthCqwPct = (size.width / vp.width) * 100;
        const maxCqwPct = (layout.maxCols >= 5 ? 18.2 : layout.maxCols >= 4 ? 22 : 24) - 1.5;
        expect(
          shieldCqhPct >= 20.4 || widthCqwPct >= maxCqwPct,
          `${vp.label} ${formation.id}: shieldCqh=${shieldCqhPct.toFixed(1)}%, widthCqw=${widthCqwPct.toFixed(1)}%`,
        ).toBe(true);
        expect(shieldCqhPct, `${vp.label} ${formation.id} shieldCqh`).toBeLessThanOrEqual(23.6);

        // На 1920×1080 с развёрнутым компактным 6×2 чек-листом карты крупнее на ~30%+ против старых 98px (OFF) / 70px (ON)
        if (vp.screen === '1920x1080' && vp.mode === 'OFF-exp') {
          expect(size.width, `${vp.label} ${formation.id} enlarged width`).toBeGreaterThanOrEqual(130);
        }
        if (vp.screen === '1920x1080' && vp.mode === 'ON-exp') {
          expect(size.width, `${vp.label} ${formation.id} enlarged webcams ON width`).toBeGreaterThanOrEqual(90);
        }

        // Все 11 карточек целиком внутри границ поля без обрезки
        for (const rect of rects) {
          expect(rect.left, `${vp.label} ${formation.id} ${rect.slotId} left`).toBeGreaterThanOrEqual(4);
          expect(rect.right, `${vp.label} ${formation.id} ${rect.slotId} right`).toBeLessThanOrEqual(
            vp.width - 4,
          );
          expect(rect.top, `${vp.label} ${formation.id} ${rect.slotId} top`).toBeGreaterThanOrEqual(1.5);
          expect(rect.bottom, `${vp.label} ${formation.id} ${rect.slotId} bottom`).toBeLessThanOrEqual(
            vp.height - 1.5,
          );
        }

        // 0 пересечений между карточками (включая точки сыгранности) + чистый зазор по вертикали и горизонтали
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            const a = rects[i]!;
            const b = rects[j]!;
            expect(
              rectsOverlap(a, b),
              `${vp.label} ${formation.id}: ${a.slotId} пересекается с ${b.slotId}`,
            ).toBe(false);

            const xOverlap = a.left < b.right && a.right > b.left;
            if (xOverlap) {
              const vGap = Math.max(a.top - b.bottom, b.top - a.bottom);
              expect(
                vGap,
                `${vp.label} ${formation.id}: верт. зазор ${a.slotId}<->${b.slotId} слишком мал (${vGap.toFixed(1)}px)`,
              ).toBeGreaterThanOrEqual(2);
            }

            const yOverlap = a.top < b.bottom && a.bottom > b.top;
            if (yOverlap) {
              const hGap = Math.max(a.left - b.right, b.left - a.right);
              expect(
                hGap,
                `${vp.label} ${formation.id}: гориз. зазор ${a.slotId}<->${b.slotId} слишком мал (${hGap.toFixed(1)}px)`,
              ).toBeGreaterThanOrEqual(6);
            }
          }
        }
      }
    }

    // При сворачивании чек-листа карточки строго увеличиваются на обоих режимах вебок
    for (const screen of ['1920x1080', '1366x768'] as const) {
      for (const prefix of ['ON', 'OFF'] as const) {
        const expVp = pitchViewports.find((v) => v.screen === screen && v.mode === `${prefix}-exp`)!;
        const colVp = pitchViewports.find((v) => v.screen === screen && v.mode === `${prefix}-col`)!;
        for (const formation of FORMATION_LIST) {
          const layout = getSummaryPitchLayout(formation);
          const expSize = computeSummaryPitchCardSize(expVp.width, expVp.height, layout);
          const colSize = computeSummaryPitchCardSize(colVp.width, colVp.height, layout);
          expect(colSize.width, `${screen} ${prefix} ${formation.id} collapsed > expanded`).toBeGreaterThan(
            expSize.width * 1.07,
          );
        }
      }
    }
  });

  it('синхронизирует геометрию слотов вебок OBS симметрично и независимо от нижней панели', () => {
    for (const [vw, vh] of [
      [1920, 1080],
      [1366, 768],
      [1280, 720],
    ] as const) {
      const geo = computeObsWebcamGeometry(vw, vh);
      expect(geo.redFrame.top).toBeCloseTo(geo.blueFrame.top, 4);
      expect(geo.redFrame.width).toBeCloseTo(geo.blueFrame.width, 4);
      expect(geo.redFrame.height).toBeCloseTo(geo.blueFrame.height, 4);
      expect(geo.redFrame.left).toBeCloseTo(vw - geo.blueFrame.right, 4);
      // В каждой половине DraftSummary остаётся достаточно места для блока статистики рядом с вебкой
      const summaryHalfInnerW = (vw - geo.shellPadX * 2 - Math.max(8, Math.min(12, vw * 0.0065))) / 2 - (geo.colPad + 1) * 2;
      const statsBesideWebcamW = summaryHalfInnerW - geo.webcamOuterWidth - 6;
      expect(statsBesideWebcamW, `${vw}x${vh} stats width beside webcam`).toBeGreaterThanOrEqual(210);
    }
  });
});

describe('DraftSummary role-based checklist, collapsible bottom bar & OBS webcams', () => {
  const finished433 = buildFinishedDraft('4-3-3 (4)', { appMode: 'ONLINE', controlMode: 'PLAYERS' });
  const finished4231 = buildFinishedDraft('4-2-3-1', { appMode: 'ONLINE', controlMode: 'PLAYERS' });
  const finished352 = buildFinishedDraft('3-5-2', { appMode: 'ONLINE', controlMode: 'PLAYERS' });

  it('корректно определяет роли red / blue / presenter / spectator через resolveSummaryViewerRole', () => {
    expect(
      resolveSummaryViewerRole({ isOnline: true, isHost: true, mySide: 'RED', controlMode: 'PLAYERS' }),
    ).toBe('RED');
    expect(
      resolveSummaryViewerRole({ isOnline: true, isHost: false, mySide: 'BLUE', controlMode: 'PLAYERS' }),
    ).toBe('BLUE');
    expect(
      resolveSummaryViewerRole({ isOnline: true, isHost: true, mySide: 'BLUE', controlMode: 'PLAYERS' }),
    ).toBe('BLUE');
    expect(
      resolveSummaryViewerRole({ isOnline: true, isHost: false, mySide: 'RED', controlMode: 'HOST_ONLY' }),
    ).toBe('RED');
    expect(
      resolveSummaryViewerRole({ isOnline: true, isHost: true, mySide: 'RED', controlMode: 'HOST_ONLY' }),
    ).toBe('PRESENTER');
    expect(
      resolveSummaryViewerRole({ isOnline: false, isHost: true, mySide: 'RED', controlMode: 'PLAYERS' }),
    ).toBe('PRESENTER');
    expect(
      resolveSummaryViewerRole({ isOnline: false, isHost: true, mySide: 'RED', controlMode: 'HOST_ONLY' }),
    ).toBe('PRESENTER');
    expect(
      resolveSummaryViewerRole({
        isOnline: true,
        isHost: false,
        mySide: 'BLUE',
        isWatchSpectator: true,
        controlMode: 'PLAYERS',
      }),
    ).toBe('SPECTATOR');
  });

  it('роль RED: рендерит полноширинный 6×2 чек-лист Красного с кнопкой «Свернуть», без блока результатов матчей H2H, но с вкладкой «История» в шапке', () => {
    const html = renderSummary(finished433, {
      mySide: 'RED',
      isHost: true,
      isOnline: true,
    });

    expect(html).toContain('data-summary-role="RED"');
    expect(html).toContain('data-testid="summary-checklist"');
    expect(html).toContain('data-checklist-side="RED"');
    expect(html).toContain('summary-bottom-grid--single');
    expect(html).toContain('lg:grid-cols-6');
    expect(html).toContain('Чек-лист сборки в EA FC 27');
    expect(html).toContain('0/11');
    expect(html).toContain('История (0)');
    expect(html).toContain('data-testid="summary-bottom-toggle"');

    // Блок ввода результатов матчей H2H полностью удалён с экрана итогов
    expect(html).not.toContain('data-testid="summary-h2h-card"');
    expect(html).not.toContain('data-testid="summary-save-h2h"');
    expect(html).not.toContain('Результат 2 матчей');
    expect(html).not.toContain('Сумма 2 матчей');
    expect(html).not.toContain('Сохранить результат в историю');
    expect(html).not.toContain('Таблица H2H');

    const checklistStart = html.indexOf('data-testid="summary-checklist"');
    expect(checklistStart).toBeGreaterThan(-1);
    const checklistHtml = html.slice(checklistStart);

    // В чек-листе ровно 11 кнопок-строк игроков + кнопка «Свернуть» в заголовке (без переключателя Красный/Синий)
    const checklistItemButtons = checklistHtml.match(/data-checklist-item="/g) ?? [];
    expect(checklistItemButtons).toHaveLength(11);
    expect(checklistHtml).toContain('Красный');
    expect(checklistHtml).not.toContain('>Синий<');
    expect(checklistHtml).toContain('Свернуть');

    for (const assignment of finished433.players.RED.optimalSquad.startingAssignments) {
      if (assignment.card) {
        expect(checklistHtml).toContain(assignment.slot.label);
      }
    }
  });

  it('роль BLUE: рендерит полноширинный 6×2 чек-лист Синего без блока результатов матчей H2H', () => {
    const html = renderSummary(finished433, {
      mySide: 'BLUE',
      isHost: false,
      isOnline: true,
    });

    expect(html).toContain('data-summary-role="BLUE"');
    expect(html).toContain('data-testid="summary-checklist"');
    expect(html).toContain('data-checklist-side="BLUE"');
    expect(html).toContain('lg:grid-cols-6');
    expect(html).toContain('0/11');
    expect(html).not.toContain('data-testid="summary-h2h-card"');
    expect(html).not.toContain('Сохранить результат в историю');

    const checklistStart = html.indexOf('data-testid="summary-checklist"');
    const checklistHtml = html.slice(checklistStart);

    const checklistItemButtons = checklistHtml.match(/data-checklist-item="/g) ?? [];
    expect(checklistItemButtons).toHaveLength(11);
    expect(checklistHtml).toContain('Синий');
    expect(checklistHtml).not.toContain('>Красный<');

    for (const assignment of finished433.players.BLUE.optimalSquad.startingAssignments) {
      if (assignment.card) {
        expect(checklistHtml).toContain(assignment.slot.label);
      }
    }
  });

  it('роль ведущего (HOST_ONLY / локальный режим): ни чек-лист, ни блок H2H не рендерятся, поля занимают 100% высоты', () => {
    const hostOnlyDraft = buildFinishedDraft('4-3-3 (4)', {
      appMode: 'ONLINE',
      controlMode: 'HOST_ONLY',
    });

    for (const html of [
      renderSummary(hostOnlyDraft, { isOnline: true, isHost: true, mySide: 'RED' }),
      renderSummary(finished433, { isOnline: false, isHost: true, mySide: 'RED' }),
    ]) {
      expect(html).toContain('data-summary-role="PRESENTER"');
      expect(html).toContain('summary-shell--no-bottom');
      expect(html).toContain('История (0)');
      expect(html).not.toContain('data-testid="summary-checklist"');
      expect(html).not.toContain('Чек-лист сборки в EA FC 27');
      expect(html).not.toContain('data-testid="summary-h2h-card"');
      expect(html).not.toContain('data-testid="summary-bottom-panel"');
      expect(html).not.toContain('data-testid="summary-bottom-collapsed-bar"');
      expect(html).not.toContain('data-testid="summary-save-h2h"');
    }
  });

  it('роль наблюдателя (?watch=): не рендерит ни чек-лист, ни блок H2H, ни пустую нижнюю панель', () => {
    const html = renderSummary(finished433, {
      isOnline: true,
      isHost: false,
      mySide: 'BLUE',
      isWatchSpectator: true,
    });

    expect(html).toContain('data-summary-role="SPECTATOR"');
    expect(html).toContain('summary-shell--no-bottom');
    expect(html).not.toContain('data-testid="summary-checklist"');
    expect(html).not.toContain('Чек-лист сборки в EA FC 27');
    expect(html).not.toContain('data-testid="summary-h2h-card"');
    expect(html).not.toContain('data-testid="summary-bottom-panel"');
    expect(html).not.toContain('data-testid="summary-bottom-collapsed-bar"');
    expect(html).not.toContain('data-testid="summary-save-h2h"');
  });

  it('поддерживает сворачивание/разворачивание чек-листа в заголовке и сохранение флага в localStorage', () => {
    // Развёрнутое состояние (игрок)
    const expandedPlayer = renderSummary(finished433, {
      mySide: 'RED',
      isOnline: true,
      initialBottomCollapsed: false,
    });
    expect(expandedPlayer).toContain('data-bottom-collapsed="false"');
    expect(expandedPlayer).toContain('data-testid="summary-bottom-panel"');
    expect(expandedPlayer).toContain('data-testid="summary-bottom-toggle"');
    expect(expandedPlayer).not.toContain('data-testid="summary-bottom-collapsed-bar"');

    // Свёрнутое состояние (игрок)
    const collapsedPlayer = renderSummary(finished433, {
      mySide: 'RED',
      isOnline: true,
      initialBottomCollapsed: true,
    });
    expect(collapsedPlayer).toContain('data-bottom-collapsed="true"');
    expect(collapsedPlayer).toContain('summary-shell--bottom-collapsed');
    expect(collapsedPlayer).toContain('data-testid="summary-bottom-collapsed-bar"');
    expect(collapsedPlayer).toContain('Чек-лист сборки в EA FC 27');
    expect(collapsedPlayer).toContain('Развернуть');
    expect(collapsedPlayer).not.toContain('Счёт:');
    expect(collapsedPlayer).not.toContain('data-testid="summary-bottom-panel"');

    // Проверка сохранения состояния в localStorage (для нижней панели и вебок OBS)
    const store = new Map<string, string>();
    const prevWindow = (globalThis as { window?: unknown }).window;
    (globalThis as { window?: unknown }).window = {
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
      },
    };
    try {
      expect(loadSummaryBottomCollapsedFlag()).toBe(false);
      saveSummaryBottomCollapsedFlag(true);
      expect(store.get(SUMMARY_BOTTOM_COLLAPSED_KEY)).toBe('1');
      expect(loadSummaryBottomCollapsedFlag()).toBe(true);
      saveSummaryBottomCollapsedFlag(false);
      expect(loadSummaryBottomCollapsedFlag()).toBe(false);

      expect(loadObsWebcamsFlag()).toBe(false);
      saveObsWebcamsFlag(true);
      expect(store.get(OBS_WEBCAMS_STORAGE_KEY)).toBe('1');
      expect(loadObsWebcamsFlag()).toBe(true);
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });

  it('рендерит слоты OBS-вебок (RED и BLUE), укрупнённый 12-й слот и 22 слота для 4-3-3 (4), 4-2-3-1 и 3-5-2', () => {
    for (const draft of [finished433, finished4231, finished352]) {
      expect(draft.status).toBe('FINISHED');

      const htmlOff = renderSummary(draft, { initialObsWebcams: false });
      expect(htmlOff).toContain('data-obs-webcams="off"');
      expect(htmlOff).not.toContain('data-summary-webcam="RED"');
      expect(htmlOff).not.toContain('data-summary-webcam="BLUE"');

      const htmlOn = renderSummary(draft, { initialObsWebcams: true });
      expect(htmlOn).toContain('data-obs-webcams="on"');
      expect(htmlOn).toContain('summary-shell--webcams');
      expect(htmlOn).toContain('data-summary-webcam="RED"');
      expect(htmlOn).toContain('data-summary-webcam="BLUE"');
      expect(htmlOn).toContain('data-bench-strip="RED"');
      expect(htmlOn).toContain('data-bench-strip="BLUE"');
      expect(htmlOn).toContain('summary-team-webcam-row--red');
      expect(htmlOn).toContain('summary-team-webcam-row--blue');
      expect(htmlOn).toContain('OBS CAM · 16:9');
      expect(htmlOn).toContain(`data-formation-id="${draft.players.RED.formation.id}"`);
      expect(htmlOn).toContain('data-line-count="4"');
      expect(htmlOn).not.toContain('Потрачено PTS');
      expect(htmlOn).not.toContain('Авто-тренер');
      expect(htmlOn).toContain('summary-metric-pill__label">OVR</span>');
      expect(htmlOn).toContain('Ср. GG');
      const slotMatches = htmlOn.match(/data-pitch-slot="/g) ?? [];
      expect(slotMatches).toHaveLength(22);

      // В строке заголовка обоих игроков — строго цветная точка и ник (без схемы, «Вы», «11 из 12 (Пандора)» и т.п.)
      for (const [side, name] of [
        ['RED', draft.players.RED.name],
        ['BLUE', draft.players.BLUE.name],
      ] as const) {
        for (const html of [htmlOff, htmlOn]) {
          const titleMatch = html.match(
            new RegExp(`data-summary-player-title="${side}"[^>]*>([\\s\\S]*?)<\\/div><div class="summary-team-header__metrics`),
          );
          expect(titleMatch, `${draft.players.RED.formation.id} ${side} title block`).not.toBeNull();
          const titleText = titleMatch![1]!.replace(/<[^>]+>/g, '').trim();
          expect(titleText).toBe(name);
          expect(titleMatch![1]).not.toContain(draft.players.RED.formation.id);
          expect(titleMatch![1]).not.toContain('>Вы<');
          expect(titleMatch![1]).not.toContain('11 из 12');
          expect(titleMatch![1]).not.toContain('Пандора');
          expect(titleMatch![1]).not.toContain('/11');
        }
      }
    }
  });

  it('сохраняет размер publicSnapshot строго меньше 50 КБ на финальном экране', () => {
    const lobby: LobbyState = {
      phase: 'DRAFTING',
      roomPin: '1234',
      spectatorCode: 'SPEC1',
      spectatorCount: 2,
      port: 3742,
      appMode: 'ONLINE',
      controlMode: 'PLAYERS',
      formationId: '4-3-3 (4)',
      hostSide: 'RED',
      hostName: 'Красный',
      guestName: 'Синий',
      participants: [],
      addresses: [],
      primaryLanUrl: '',
      tunnel: {
        status: 'IDLE',
        downloadUrl: '',
        recommendedDir: '',
      },
      settings: finished433.settings,
    };

    const snapshot = buildPublicDraftSnapshot(finished433, {
      roomId: 'room-summary-test',
      stateVersion: 42,
      lobby,
      hostNow: 2_000_000,
    });
    const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
    expect(bytes).toBeLessThan(50 * 1024);
  });
});
