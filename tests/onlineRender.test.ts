import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { buildSync } from 'esbuild';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'win32')('Chromium: ограниченное число обновлений лобби и вето у гостя', () => {
  const root = path.resolve('.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, 'online-render-'));
  try {
    const bundle = buildSync({
      stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
        import React, { Profiler } from 'react';
        import { createRoot } from 'react-dom/client';
        import { flushSync } from 'react-dom';
        import { LobbyScreen } from './src/components/LobbyScreen';
        import { FormationVetoStage } from './src/components/FormationVetoStage';
        import { applyDraftAction, createInitialDraftState, DEFAULT_DRAFT_SETTINGS } from './shared/engine/draftEngine';
        import { buildPublicDraftSnapshot, hydratePublicSnapshotToRoomSnapshot } from './shared/publicSnapshot';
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
        window.run = run;
      ` },
      bundle: true, write: false, platform: 'browser', format: 'iife', loader: { '.css': 'empty' },
      define: { 'import.meta.env': JSON.stringify({ BASE_URL: './' }) },
      alias: { '@shared': path.resolve('shared'), '@src': path.resolve('src') },
    });
    fs.writeFileSync(path.join(dir, 'test.js'), bundle.outputFiles[0]!.contents);
    fs.writeFileSync(path.join(dir, 'index.html'), '<body><script src="test.js"></script></body>');
    fs.writeFileSync(path.join(dir, 'main.cjs'), `
      const { app, BrowserWindow } = require('electron');
      app.setPath('userData', __dirname);
      app.whenReady().then(async () => {
        const window = new BrowserWindow({ show: false, webPreferences: { backgroundThrottling: false } });
        window.webContents.on('console-message', (_, level, text) => { if (level >= 2) console.error(text); });
        await window.loadFile('index.html');
        const result = await window.webContents.executeJavaScript('window.run()');
        console.log(JSON.stringify(result));
        app.exit(0);
      }).catch(error => { console.error(error); app.exit(1); });
    `);
    const result = spawnSync(path.resolve('node_modules/electron/dist/electron.exe'), [path.join(dir, 'main.cjs')],
      { encoding: 'utf8', timeout: 22000, windowsHide: true });
    expect(result.status, result.stderr).toBe(0);
    console.info(result.stdout.trim());
    const { clicked, counts, vetoVisible } = JSON.parse(result.stdout.trim());
    expect(clicked).toBe(true);
    expect(vetoVisible).toBe(true);
    expect(counts.lobby).toBeGreaterThanOrEqual(3);
    expect(counts.veto).toBeGreaterThanOrEqual(2);
    expect(counts.lobby + counts.veto).toBeLessThan(25);
  } finally {
    if (fs.realpathSync(dir) === dir && path.dirname(dir) === root) fs.rmSync(dir, { recursive: true, force: true });
  }
}, 35000);
