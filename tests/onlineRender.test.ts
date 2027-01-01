import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { expect, it } from 'vitest';
import postcss from 'postcss';
import tailwind from 'tailwindcss';

it.skipIf(process.platform !== 'win32')('Chromium: ограниченное число обновлений лобби и вето у гостя', async () => {
  const root = path.resolve('.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'online-render-'));
  try {
    const css = await postcss([tailwind()]).process(fs.readFileSync('src/index.css', 'utf8'), { from: 'src/index.css' });
    const styles = ['styles/broadcastWebcams.css', 'components/FutCard.css', 'components/DraftStage.css', 'components/FormationVetoStage.css'];
    fs.writeFileSync(path.join(dir, 'style.css'), css.css + styles.map(file => fs.readFileSync('src/' + file, 'utf8')).join('\n'));
    fs.writeFileSync(path.join(dir, 'bus.js'), `
      const channels = new Set();
      export const events = [];
      export function createClient() {
        return {
          realtime: { disconnect() {} },
          removeChannel: async channel => channels.delete(channel),
          channel: (name, config) => {
            const listeners = new Map();
            const channel = {
              name, listeners,
              on(kind, filter, callback) { listeners.set(filter.event, callback); return this; },
              subscribe(callback) { queueMicrotask(() => callback('SUBSCRIBED')); },
              track: async () => 'ok', untrack: async () => 'ok', presenceState: () => ({}),
              async send(message) {
                if (!config.config.broadcast.ack) throw Error('Нет подтверждения Supabase');
                const wire = JSON.stringify(message);
                if (new TextEncoder().encode(wire).length >= 50000) throw Error('Слишком большой пакет');
                events.push(JSON.parse(wire));
                for (const other of channels) {
                  if (other !== channel && other.name === name) other.listeners.get(message.event)?.(JSON.parse(wire));
                }
                return 'ok';
              }
            };
            channels.add(channel);
            return channel;
          }
        };
      }
    `);
    const bundle = buildSync({
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import React, { Profiler } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { LobbyScreen } from './src/components/LobbyScreen';
        import { DraftStage } from './src/components/DraftStage';
        import { FormationVetoStage } from './src/components/FormationVetoStage';
        import { applyDraftAction, createInitialDraftState, DEFAULT_DRAFT_SETTINGS } from './shared/engine/draftEngine';
        import { buildPublicDraftSnapshot, hydratePublicSnapshotToRoomSnapshot } from './shared/publicSnapshot';
        import { useDraftSession } from './src/hooks/useDraftSession';
        import { FORMATIONS } from './shared/formations';
        import { events } from '@supabase/supabase-js';
        const settings = { ...DEFAULT_DRAFT_SETTINGS, appMode: 'ONLINE', formationSelectionMode: 'veto',
          formationVetoPoolSize: 5, formationVetoFirstBan: 'BLUE' };
        const participants = [
          { role: 'HOST', name: 'Host', side: 'RED', connected: true, ready: true },
          { role: 'GUEST', name: 'Guest', side: 'BLUE', connected: true, ready: false },
        ];
        const root = createRoot(document.body);
        const counts = { lobby: 0, veto: 0 };
        let clicked = false;
        const noop = () => {};
        function receive(state, rev) {
          const snapshot = buildPublicDraftSnapshot(state, { roomId: 'VETO1234', hostNow: Date.now(),
            stateVersion: rev, lobby: { hostSide: 'RED', hostName: 'Host', guestName: 'Guest',
              participants, settings, formationId: settings.formationId, controlMode: 'PLAYERS' } });
          const room = hydratePublicSnapshotToRoomSnapshot(JSON.parse(JSON.stringify(snapshot)));
          const session = { ...room, phase: room.lobby.phase, appMode: 'ONLINE', connectionStatus: 'CONNECTED',
            identity: room.lobby.participants[1], myParticipant: room.lobby.participants[1],
            opponentParticipant: room.lobby.participants[0], canActNow: state?.formationVeto?.currentTurnSide === 'BLUE', isHost: false,
            commandPending: clicked && !participants[1].ready, toggleReady: () => { clicked = true; receive(null, 1); },
            requestSync: noop, dispatchDraftAction: noop, clearError: noop };
          flushSync(() => root.render(<Profiler id={state ? 'veto' : 'lobby'} onRender={id => counts[id]++}>
            {state ? <FormationVetoStage session={session}/> :
              <LobbyScreen session={session} studioSettings={settings} cardDatabase={[]} draftPack={{}}
                historyCount={0} onOpenSettings={noop} onOpenHistory={noop}/>}
          </Profiler>));
        }
        async function run() {
          const wait = () => new Promise(resolve => setTimeout(resolve, 120));
          receive(null, 1);
          await wait();
          Array.from(document.querySelectorAll('button')).find(b => b.textContent.trim() === 'Готов').click();
          await wait();
          participants[1].ready = true;
          receive(null, 2);
          let state = createInitialDraftState({ settings, seed: 777 });
          receive(state, 3);
          await wait();
          receive(state, 3);
          await wait();
          const pool = state.formationVeto.pool;
          for (let i = 0; i < 4; i++) {
            const side = state.formationVeto.currentTurnSide;
            const result = applyDraftAction(state, { type: 'BAN_FORMATION', formationId: pool[i] },
              { isHost: side === 'RED', actorSide: side }, Date.now());
            if (!result.ok) throw new Error(result.message);
            state = result.state;
            receive(state, 4 + i);
            await wait();
          }
          const vetoVisible = document.querySelectorAll('.veto-pitch-svg').length === 5 &&
            document.querySelectorAll('[data-veto-state="winner"]').length === 1;
          root.unmount();
          return { clicked, counts, vetoVisible };
        }
        const config = { publicWebUrl: 'https://example.org/', supabaseUrl: 'https://example.supabase.co',
          supabaseAnonKey: 'test-key-placeholder-12345' };
        const sessions = {};
        import { generateDraftPack } from './shared/data/mockCards';
        function Session({ role }) {
          const session = useDraftSession(config);
          sessions[role] = session;
          if (role === 'host') {
            if (session.phase !== 'LOBBY') return null;
            return <LobbyScreen session={session} studioSettings={settings} cardDatabase={window.cards} draftPack={window.pack}
              historyCount={0} onOpenSettings={() => {}} onOpenHistory={() => {}}/>;
          }
          if (!session.draft) return null;
          return <FormationVetoStage session={session}/>;
        }
        async function waitFor(ready, description) {
          for (let n = 0; n < 100; n++) {
            if (ready()) return;
            await new Promise(resolve => setTimeout(resolve, 20));
          }
          throw Error(description + ' ' + sessions.guest.errorMessage);
        }
        async function runSession() {
          window.pack = generateDraftPack('4-4-2', {}, window.cards);
          const root = createRoot(document.body);
          flushSync(() => root.render(<><Session role="host"/><Session role="guest"/></>));
          const host = () => sessions.host;
          const guest = () => sessions.guest;
          await host().createOnlineRoom({ hostName: 'МИТРА', hostSide: 'RED', formationId: '4-4-2',
            controlMode: 'PLAYERS', settings });
          await waitFor(() => host().lobby?.cloudLinks, 'Хост');
          sessionStorage.clear();
          await guest().joinOnlineRoom({ inviteUrl: host().lobby.cloudLinks.playerUrl, playerName: 'фав' });
          await waitFor(() => guest().myParticipant?.connected, 'Вход');
          await host().toggleReady();
          await guest().toggleReady();
          await waitFor(() => host().opponentParticipant?.ready && host().draft?.status === 'FORMATION_VETO', 'Автостарт');
          await waitFor(() => guest().canActNow && document.querySelector('[data-formation-id="4-4-2"]'), 'Ход гостя');
          document.querySelector('[data-formation-id="4-4-2"]').click();
          await waitFor(() => guest().draft?.formationVeto?.bans.length === 1, 'Бан');
          const snap = events.filter(m => m.event === 'state_snapshot').at(-1).payload.snapshot;
          const ack = events.filter(m => m.event === 'ACTION_ACK').at(-1).payload;
          if (!snap.lastActionId || snap.lastActionId !== ack.actionId || snap.draft.formationVeto.currentTurnSide !== 'RED')
            throw Error('Нет подтверждения бана');
          await guest().dispatchDraftAction({ type: 'BAN_FORMATION', formationId: '4-4-2' });
          await waitFor(() => guest().errorMessage && !guest().commandPending, 'Отклонение');
          const rejection = events.find(m => m.event === 'ACTION_REJECT')?.payload.error;
          const before = events.length;
          guest().requestSync();
          await waitFor(() => events.slice(before).some(m => m.event === 'state_snapshot' &&
            m.payload.snapshot.stateVersion === snap.stateVersion), 'Повторный снапшот');
          root.unmount();
          return { rejection, accepted: snap.draft.formationVeto.bans.length };
        }
        function measure(size, webcams) {
          const state = createInitialDraftState({ settings, seed: 777 });
          const pool = state.formationVeto.pool;
          while (pool.length < size) {
            const id = 'fixture-' + pool.length;
            FORMATIONS[id] = { ...FORMATIONS[pool[0]], id, name: '4-3-3 (4)' };
            pool.push(id);
          }
          localStorage.setItem('fc27_draft_obs_webcams', webcams ? '1' : '0');
          const root = createRoot(document.body);
          const session = { draft: state, canActNow: true, isHost: false, appMode: 'ONLINE',
            identity: { side: 'BLUE', role: 'GUEST' }, dispatchDraftAction() {} };
          flushSync(() => root.render(<FormationVetoStage session={session}/>));
          if (document.querySelectorAll('.veto-side-col').length !== (webcams ? 2 : 0)) throw Error('OBS');
          const cards = Array.from(document.querySelectorAll('.veto-card'));
          const errors = [];
          if (document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight) errors.push('viewport');
          for (const card of cards) {
            const rect = card.getBoundingClientRect();
            if (rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight ||
              card.scrollWidth > card.clientWidth || card.scrollHeight > card.clientHeight ||
              card.querySelector('.veto-card-action > div').scrollWidth > card.querySelector('.veto-card-action > div').clientWidth)
              errors.push([rect.x, rect.y, rect.width, rect.height, card.scrollWidth, card.clientWidth]);
          }
          const rows = Array.from(document.querySelectorAll('.veto-cards-row'), row => row.children.length);
          root.unmount();
          return { size, webcams, rows, errors, width: innerWidth, height: innerHeight };
        }
        function measurePick() {
          const pack = generateDraftPack('3-5-2', { seed: 777 }, window.cards);
          const state = createInitialDraftState({ settings: { ...settings, formationId: '3-5-2', formationSelectionMode: 'fixed', roundIntroMs: 0 }, pack, seed: 777 });
          const round = state.rounds[3];
          state.currentRoundIndex = 3;
          state.currentStepIndex = 9;
          state.currentTurn = round.turnTape[9];
          state.players.RED.budget = 2;
          round.bannedCardIds = round.cards.filter(c => c.tierCost === 1).map(c => c.id);
          const snapshot = buildPublicDraftSnapshot(state, { roomId: 'VETO1234', hostNow: Date.now() });
          const draft = hydratePublicSnapshotToRoomSnapshot(snapshot).draft;
          const root = createRoot(document.body);
          const views = [];
          for (const side of ['BLUE', 'RED', 'WATCH', 'HOST']) {
            const session = { draft: { ...draft, controlMode: side === 'HOST' ? 'HOST_ONLY' : 'PLAYERS' },
              canActNow: side === 'BLUE' || side === 'HOST', isHost: side === 'HOST',
              isWatchSpectator: side === 'WATCH', appMode: 'ONLINE', identity: { side, role: 'GUEST' },
              dispatchDraftAction() {}, clearError() {} };
            flushSync(() => root.render(<DraftStage session={session} onOpenSettings={() => {}}/>));
            const status = document.querySelector('header [role="status"]');
            const board = document.querySelector('.draft-board-panel');
            const header = document.querySelector('header');
            const active = board.querySelectorAll('[data-card-size="board"][aria-disabled="false"]').length;
            const tape = header.querySelector('[aria-label="Шкала очерёдности ходов раунда"]');
            const bounds = status.getBoundingClientRect();
            const fits = bounds.right <= tape.getBoundingClientRect().left &&
              tape.getBoundingClientRect().right <= header.lastElementChild.getBoundingClientRect().left &&
              status.scrollWidth <= status.clientWidth && status.scrollHeight <= status.clientHeight &&
              board.getBoundingClientRect().bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth &&
              document.documentElement.scrollHeight <= innerHeight;
            views.push({ side, text: status.textContent, active, fits, width: innerWidth, height: innerHeight });
          }
          root.unmount();
          return views;
        }
        window.measurePick = measurePick;
        window.run = run;
        window.runSession = runSession;
        window.measure = measure;
      ` },
      bundle: true, write: false, platform: 'browser', format: 'iife', loader: { '.css': 'empty' },
      define: { 'import.meta.env': JSON.stringify({ BASE_URL: './' }) },
      alias: { '@supabase/supabase-js': path.join(dir, 'bus.js'), '@shared': path.resolve('shared'), '@src': path.resolve('src') },
    });
    fs.writeFileSync(path.join(dir, 'test.js'), bundle.outputFiles[0]!.contents);
    fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><link rel="stylesheet" href="style.css"><body><script src="test.js"></script></body>');
    fs.writeFileSync(path.join(dir, 'main.cjs'), `
      const { app, BrowserWindow } = require('electron');
      const databasePath = require('node:path').resolve('public/data/fc27_cards_db.json');
      app.setPath('userData', __dirname);
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
        window.webContents.on('console-message', event => { if (event.level === 'error') console.error(event.message); });
        await window.loadFile('index.html');
        const result = await window.webContents.executeJavaScript('window.run()');
        const cards = require('node:fs').readFileSync(databasePath, 'utf8');
        await window.webContents.executeJavaScript('window.cards = (' + cards + ').cards; true');
        result.session = await window.webContents.executeJavaScript('window.runSession()');
        result.layouts = [];
        result.picks = [];
        for (const [width, height] of [[1366, 768], [1920, 1080]]) {
          window.setContentSize(width, height);
          await new Promise(resolve => setTimeout(resolve, 150));
          result.picks.push(...await window.webContents.executeJavaScript('window.measurePick()'));
          for (const size of [5, 7, 9]) for (const webcams of [false, true]) {
            result.layouts.push(await window.webContents.executeJavaScript('window.measure(' + size + ',' + webcams + ')'));
          }
        }
        console.log(JSON.stringify(result));
        app.exit(0);
      }).catch(error => { console.error(error); app.exit(1); });
    `);
    const result = spawnSync(path.resolve('node_modules/electron/dist/electron.exe'), [path.join(dir, 'main.cjs')],
      { encoding: 'utf8', timeout: 22000, windowsHide: true });
    expect(result.status, result.stderr).toBe(0);
    console.info(result.stdout.trim());
    const { clicked, counts, vetoVisible, layouts, session, picks } = JSON.parse(result.stdout.trim());
    expect(picks).toHaveLength(8);
    for (const view of picks) {
      expect(view.fits, JSON.stringify(view)).toBe(true);
      // Наблюдатель может открыть карточку для просмотра, но не отправить пик.
      expect(view.active, JSON.stringify(view)).toBe(view.side === 'WATCH' ? 30 : view.side === 'RED' ? 0 : 25);
      expect(view.text).toContain(view.side === 'BLUE' ? 'ТВОЙ ХОД' : view.side === 'RED' ? 'СОПЕРНИК ВЫБИРАЕТ' : 'СИНИЙ ПИКАЕТ');
    }
    expect(session.accepted).toBe(1);
    expect(session.rejection).toContain('Красный');
    expect(layouts).toHaveLength(12);
    expect(new Set(layouts.map((layout: { width: number; height: number }) => layout.width + 'x' + layout.height))).toEqual(new Set(['1366x768', '1920x1080']));
    for (const layout of layouts) {
      expect(layout.errors, JSON.stringify(layout)).toEqual([]);
      expect(layout.rows).toEqual(layout.size === 5 ? [5] : layout.size === 7 ? [4, 3] : [5, 4]);
    }
    expect(clicked).toBe(true);
    expect(vetoVisible).toBe(true);
    expect(counts.lobby).toBeGreaterThanOrEqual(3);
    expect(counts.veto).toBeGreaterThanOrEqual(2);
    expect(counts.lobby + counts.veto).toBeLessThan(25);
  } finally {
    if (fs.realpathSync(dir) === dir && path.dirname(dir) === root) fs.rmSync(dir, { recursive: true, force: true });
  }
}, 35000);
