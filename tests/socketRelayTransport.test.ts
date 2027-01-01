import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buildCloudInviteUrls,
  detectBrowserRelayServerUrl,
  parseCloudUrlParams,
  type CloudDiagnosticsSnapshot,
  type CloudPresenceSummary,
} from '../shared/cloudRealtime';
import {
  applyDraftAction,
  createInitialDraftState,
  DEFAULT_DRAFT_SETTINGS,
} from '../shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
  type PublicDraftSnapshot,
} from '../shared/publicSnapshot';
import {
  RelayClientTransport,
  RelayHostTransport,
  testRelayServerConnection,
  type RelayEngineTransportName,
} from '../shared/relayTransport';
import type { DraftCard, DraftSettings, DraftState, LobbyState } from '../shared/types';
// @ts-expect-error ESM-сервер релея без d.ts
import { createRelayServer } from '../relay-server/server.mjs';

const REAL_DB_PATH = path.resolve(process.cwd(), 'public/data/fc27_cards_db.json');
const REAL_CARDS: DraftCard[] = (JSON.parse(fs.readFileSync(REAL_DB_PATH, 'utf8')) as { cards: DraftCard[] }).cards;

async function waitFor(predicate: () => boolean, timeoutMs = 8000, label = 'condition'): Promise<void> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timeout waiting for ${label} (${timeoutMs}ms)`);
}

describe('Собственный релей-сервер Socket.IO (relay-server + RelayHostTransport + RelayClientTransport)', () => {
  const tmpRoot = path.resolve('.tmp');
  let tmpPublicDir = '';
  let relay: ReturnType<typeof createRelayServer>;
  let baseUrl = '';

  beforeAll(async () => {
    fs.mkdirSync(tmpRoot, { recursive: true });
    tmpPublicDir = fs.mkdtempSync(path.join(tmpRoot, 'relay-public-'));
    fs.mkdirSync(path.join(tmpPublicDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpPublicDir, 'index.html'), '<!doctype html><html><body>FC27 Relay Test</body></html>');
    fs.writeFileSync(path.join(tmpPublicDir, 'version.json'), JSON.stringify({ buildId: 'test777' }));
    fs.writeFileSync(path.join(tmpPublicDir, 'assets', 'index-abc123.js'), 'console.log("ok");');

    relay = createRelayServer({ publicDir: tmpPublicDir });
    const { port } = await relay.listen(0, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    if (relay) {
      await relay.close();
    }
    if (tmpPublicDir && fs.existsSync(tmpPublicDir)) {
      fs.rmSync(tmpPublicDir, { recursive: true, force: true });
    }
  });

  it('отдаёт /health, жёсткие no-cache заголовки на index.html/version.json, immutable на /assets/ и корректно определяет домен релея', async () => {
    const healthTest = await testRelayServerConnection(baseUrl);
    expect(healthTest.ok).toBe(true);
    if (healthTest.ok) {
      expect(healthTest.provider).toBe('relay');
      expect(healthTest.buildId).toBe('test777');
      expect(healthTest.rooms).toBe(0);
    }

    const healthResp = await fetch(`${baseUrl}/health`);
    expect(healthResp.status).toBe(200);
    expect(healthResp.headers.get('access-control-allow-origin')).toBe('*');
    expect(healthResp.headers.get('cache-control')).toContain('no-store');
    const healthBody = (await healthResp.json()) as { ok: boolean; rooms: number; uptimeSec: number; buildId: string };
    expect(healthBody.ok).toBe(true);
    expect(healthBody.buildId).toBe('test777');
    expect(healthBody.uptimeSec).toBeGreaterThanOrEqual(0);

    const indexResp = await fetch(`${baseUrl}/`);
    expect(indexResp.status).toBe(200);
    expect(indexResp.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');

    const versionResp = await fetch(`${baseUrl}/version.json`);
    expect(versionResp.status).toBe(200);
    expect(versionResp.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');

    const assetResp = await fetch(`${baseUrl}/assets/index-abc123.js`);
    expect(assetResp.status).toBe(200);
    expect(assetResp.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    // Проверка автоопределения домена релея и генерации ссылок
    expect(
      detectBrowserRelayServerUrl('?room=ABCD1234&pin=SecretPin123', {
        origin: 'https://fc27-draft.amvera.io',
        protocol: 'https:',
        hostname: 'fc27-draft.amvera.io',
        port: '',
      }),
    ).toBe('https://fc27-draft.amvera.io');

    expect(
      detectBrowserRelayServerUrl('?room=ABCD1234&pin=SecretPin123', {
        origin: 'https://mitrarl.github.io',
        protocol: 'https:',
        hostname: 'mitrarl.github.io',
        port: '',
      }),
    ).toBeNull();

    expect(
      detectBrowserRelayServerUrl('?room=ABCD1234&pin=SecretPin123&relay=https://fc27-draft.amvera.io', {
        origin: 'https://mitrarl.github.io',
        protocol: 'https:',
        hostname: 'mitrarl.github.io',
        port: '',
      }),
    ).toBe('https://fc27-draft.amvera.io');

    expect(
      detectBrowserRelayServerUrl('?room=ABCD1234&pin=SecretPin123', {
        origin: 'http://localhost:3001',
        protocol: 'http:',
        hostname: 'localhost',
        port: '3001',
      }),
    ).toBe('http://localhost:3001');

    expect(
      detectBrowserRelayServerUrl('?pin=1234', {
        origin: 'http://192.168.1.5:3742',
        protocol: 'http:',
        hostname: '192.168.1.5',
        port: '3742',
      }),
    ).toBeNull();

    const links = buildCloudInviteUrls('https://fc27-draft.amvera.io', 'ROOM7788', 'PinSecret999', 'test777');
    expect(links.playerUrl).toBe('https://fc27-draft.amvera.io/?room=ROOM7788&pin=PinSecret999&v=test777');
    expect(links.spectatorUrl).toBe('https://fc27-draft.amvera.io/?watch=ROOM7788&v=test777');

    const parsed = parseCloudUrlParams('?room=ROOM7788&pin=PinSecret999&relay=https://fc27-draft.amvera.io&v=test777');
    expect(parsed).toEqual({
      role: 'player',
      roomId: 'ROOM7788',
      pin: 'PinSecret999',
      relayUrl: 'https://fc27-draft.amvera.io',
    });
  });

  async function runFullMatchOverRelay(
    modeLabel: string,
    transports: RelayEngineTransportName[],
    expectedMode: 'relay_websocket' | 'relay_polling',
    expectedLabel: 'relay (websocket)' | 'relay (polling)',
  ) {
    const roomCode = `RLY${modeLabel.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5)}`;
    const playerPin = 'RelayPin2027';
    let stateVersion = 1;
    const settings: DraftSettings = {
      ...DEFAULT_DRAFT_SETTINGS,
      appMode: 'ONLINE',
      formationId: '4-2-1-3',
      formationSelectionMode: 'veto',
      formationVetoPoolSize: 5,
      formationVetoFirstBan: 'RED',
      roundIntroMs: 0,
    };

    const lobbyState: LobbyState = {
      phase: 'LOBBY',
      roomId: roomCode,
      hostBuildId: 'test777',
      roomPin: roomCode,
      spectatorCount: 0,
      transportMode: 'CLOUD',
      port: 0,
      appMode: 'ONLINE',
      controlMode: 'PLAYERS',
      formationId: '4-2-1-3',
      hostSide: 'RED',
      hostName: 'HostRed',
      guestName: null,
      participants: [
        {
          clientId: 'host-1',
          socketId: 'relay-host',
          name: 'HostRed',
          role: 'HOST',
          side: 'RED',
          ready: true,
          connected: true,
          connectedAt: new Date().toISOString(),
        },
      ],
      addresses: [],
      primaryLanUrl: '',
      tunnel: { status: 'IDLE', downloadUrl: '', recommendedDir: '' },
      settings,
    };

    let draftState: DraftState | null = null;
    let hostDiag = null as CloudDiagnosticsSnapshot | null;
    let hostPresence = null as CloudPresenceSummary | null;
    let hostTransport!: RelayHostTransport;

    const publishHost = (force = true) => {
      stateVersion += 1;
      hostTransport.broadcastSnapshot(force);
    };

    hostTransport = new RelayHostTransport({
      relayServerUrl: baseUrl,
      roomId: roomCode,
      playerPin,
      hostName: 'HostRed',
      hostClientId: 'host-1',
      hostBuildId: 'test777',
      transports,
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(draftState, {
            roomId: roomCode,
            hostBuildId: 'test777',
            phase: lobbyState.phase,
            stateVersion,
            spectatorCount: lobbyState.spectatorCount ?? 0,
            hostNow,
            lobby: {
              controlMode: lobbyState.controlMode,
              formationId: lobbyState.formationId,
              hostSide: lobbyState.hostSide,
              hostName: lobbyState.hostName,
              guestName: lobbyState.guestName,
              participants: lobbyState.participants,
              settings: lobbyState.settings,
            },
          }),
        onPresenceChanged: (summary) => {
          hostPresence = summary;
          lobbyState.spectatorCount = summary.spectatorCount;
        },
        onDiagnosticsChanged: (diag) => {
          hostDiag = diag;
        },
        onPlayerJoin: ({ clientId, name }) => {
          const existing = lobbyState.participants.find((p) => p.role === 'GUEST');
          if (existing) {
            existing.clientId = clientId;
            existing.name = name;
            existing.connected = true;
          } else {
            lobbyState.participants.push({
              clientId,
              socketId: 'relay-guest',
              name,
              role: 'GUEST',
              side: 'BLUE',
              ready: false,
              connected: true,
              connectedAt: new Date().toISOString(),
            });
          }
          lobbyState.guestName = name;
          publishHost(true);
        },
        onPlayerReady: ({ clientId, ready }) => {
          const guest = lobbyState.participants.find((p) => p.role === 'GUEST' && p.clientId === clientId);
          if (!guest) return 'Гость не найден.';
          guest.ready = ready;
          publishHost(true);
        },
        onPlayerAction: ({ action }) => {
          if (!draftState) return 'Матч ещё не начался.';
          const applyOptions =
            draftState.status === 'FORMATION_VETO'
              ? {
                  sourceCards: REAL_CARDS,
                  packFilters: { minOvr: 75, prioritizeSpecialCards: true },
                }
              : undefined;
          const res = applyDraftAction(
            draftState,
            action,
            { isHost: false, actorSide: 'BLUE' },
            Date.now(),
            applyOptions,
          );
          if (!res.ok) return res.message;
          draftState = res.state;
          publishHost(true);
        },
      },
    });

    let guestSnap = null as PublicDraftSnapshot | null;
    let guestDiag = null as CloudDiagnosticsSnapshot | null;
    let guestTransport: RelayClientTransport | null = null;
    let refreshedGuest: RelayClientTransport | null = null;
    let spectator: RelayClientTransport | null = null;

    try {
      // 1. Ждём, пока хост опубликует комнату в памяти релея
      await waitFor(() => relay.rooms.has(roomCode) && Boolean(relay.rooms.get(roomCode)?.snapshot), 6000, 'host publish');
      expect(hostDiag?.transportMode).toBe(expectedMode);
      expect(hostDiag?.transportLabel).toBe(expectedLabel);

      // 2. Гость входит через client:join и мгновенно получает снапшот из памяти сервера
      const guestJoinStarted = Date.now();
      guestTransport = new RelayClientTransport({
        relayServerUrl: baseUrl,
        roomId: roomCode,
        role: 'player',
        clientId: 'guest-blue-1',
        pin: playerPin,
        playerName: 'GuestBlue',
        clientBuildId: 'test777',
        transports,
        callbacks: {
          onSnapshot: (snap) => {
            guestSnap = snap;
          },
          onDiagnosticsChanged: (diag) => {
            guestDiag = diag;
          },
          onRoomClosed: () => {},
          onStatusChanged: () => {},
        },
      });

      await waitFor(() => guestSnap !== null, 3000, 'guest initial snapshot');
      const joinElapsedMs = Date.now() - guestJoinStarted;
      expect(joinElapsedMs).toBeLessThan(1500);
      expect(guestDiag?.transportMode).toBe(expectedMode);
      expect(guestDiag?.transportLabel).toBe(expectedLabel);

      // Ждём регистрации гостя у хоста
      await waitFor(
        () => lobbyState.participants.some((p) => p.role === 'GUEST' && p.name === 'GuestBlue'),
        4000,
        'guest registered on host',
      );

      // 3. Гость нажимает «Готов»
      guestTransport.sendPlayerReady(true);
      await waitFor(
        () => Boolean(lobbyState.participants.find((p) => p.role === 'GUEST')?.ready),
        4000,
        'guest ready',
      );

      // 4. Хост запускает предматчевое Вето схем
      draftState = createInitialDraftState({
        settings: {
          ...settings,
          redName: 'HostRed',
          blueName: 'GuestBlue',
        },
        sourceCards: REAL_CARDS,
      });
      lobbyState.phase = 'DRAFTING';
      publishHost(true);

      await waitFor(() => guestSnap?.draft?.status === 'FORMATION_VETO', 4000, 'guest veto phase');

      // 5. Проходим 4 поочерёдных бана схем (RED -> BLUE -> RED -> BLUE)
      const vetoPool = [...(draftState.formationVeto?.pool ?? [])];
      expect(vetoPool.length).toBe(5);

      const hostBanVeto = (formationId: (typeof vetoPool)[number]) => {
        const res = applyDraftAction(
          draftState!,
          { type: 'BAN_FORMATION', formationId },
          { isHost: true, actorSide: 'RED' },
          Date.now(),
          { sourceCards: REAL_CARDS, packFilters: { minOvr: 75, prioritizeSpecialCards: true } },
        );
        expect(res.ok).toBe(true);
        if (res.ok) {
          draftState = res.state;
          publishHost(true);
        }
      };

      hostBanVeto(vetoPool[0]!);
      await waitFor(() => guestSnap?.draft?.formationVeto?.currentTurnSide === 'BLUE', 4000, 'veto turn BLUE 1');

      guestTransport.sendPlayerAction({ type: 'BAN_FORMATION', formationId: vetoPool[1]! });
      await waitFor(
        () =>
          draftState?.formationVeto?.bans.length === 2 &&
          guestSnap?.draft?.formationVeto?.bans.length === 2,
        4000,
        'veto ban 2',
      );

      hostBanVeto(vetoPool[2]!);
      await waitFor(
        () =>
          guestSnap?.draft?.formationVeto?.bans.length === 3 &&
          guestSnap?.draft?.formationVeto?.currentTurnSide === 'BLUE',
        4000,
        'veto turn BLUE 2',
      );

      guestTransport.sendPlayerAction({ type: 'BAN_FORMATION', formationId: vetoPool[3]! });
      await waitFor(
        () =>
          Boolean(draftState?.formationVeto?.selectedFormationId) &&
          Boolean(guestSnap?.draft?.formationVeto?.selectedFormationId),
        4000,
        'veto winner selected',
      );
      expect(draftState?.formationVeto?.selectedFormationId).toBe(vetoPool[4]);

      // 6. Переход в Раунд 1
      const startRes = applyDraftAction(
        draftState!,
        { type: 'START_DRAFT_AFTER_VETO' },
        { isHost: true },
        Date.now(),
      );
      expect(startRes.ok).toBe(true);
      if (startRes.ok) {
        draftState = startRes.state;
        publishHost(true);
      }

      await waitFor(() => guestSnap?.draft?.status === 'IN_PROGRESS', 4000, 'guest round 1');

      // Проверяем 30/30 карт Раунда 1, валидные публичные https URL и статы у гостя
      const hydratedRound1 = hydratePublicSnapshotToRoomSnapshot(guestSnap!, Date.now(), 0);
      const r1Cards = hydratedRound1.draft?.rounds[0]?.cards ?? [];
      expect(r1Cards).toHaveLength(30);
      for (const card of r1Cards) {
        expect(card.ovr).toBeGreaterThanOrEqual(75);
        expect(card.stats).toBeDefined();
        if (card.stats) {
          for (const val of Object.values(card.stats)) {
            expect(val).toBeGreaterThanOrEqual(1);
            expect(val).toBeLessThanOrEqual(99);
          }
        }
        if (card.imageUrl) {
          expect(card.imageUrl.startsWith('https://')).toBe(true);
          expect(card.imageUrl).not.toMatch(/^(file:|fc-card:|\/api\/|\.)/i);
        }
      }

      // 7. Делаем 4 бана (RED, BLUE, RED, BLUE) и 2 пика (BLUE, RED) по новой таблице turnOrder
      const hostAction = (action: Parameters<typeof applyDraftAction>[1]) => {
        const res = applyDraftAction(draftState!, action, { isHost: true, actorSide: 'RED' }, Date.now());
        expect(res.ok, res.ok ? '' : res.message).toBe(true);
        if (res.ok) {
          draftState = res.state;
          publishHost(true);
        }
      };

      // Шаг 0: RED BAN
      hostAction({ type: 'BAN_CARD', cardId: r1Cards[0]!.id });
      await waitFor(() => guestSnap?.draft?.currentStepIndex === 1, 4000, 'step 1');

      // Шаг 1: BLUE BAN (через релей!)
      guestTransport.sendPlayerAction({ type: 'BAN_CARD', cardId: r1Cards[1]!.id });
      await waitFor(() => draftState?.currentStepIndex === 2 && guestSnap?.draft?.currentStepIndex === 2, 4000, 'step 2');

      // Шаг 2: RED BAN
      hostAction({ type: 'BAN_CARD', cardId: r1Cards[2]!.id });
      await waitFor(() => guestSnap?.draft?.currentStepIndex === 3, 4000, 'step 3');

      // Шаг 3: BLUE BAN
      guestTransport.sendPlayerAction({ type: 'BAN_CARD', cardId: r1Cards[3]!.id });
      await waitFor(() => draftState?.currentStepIndex === 4 && guestSnap?.draft?.currentStepIndex === 4, 4000, 'step 4');

      // Шаг 4: BLUE PICK (выбираем доступную карту ВРТ, т.к. Р1 требует первого ВРТ)
      const blueGkCandidate = r1Cards.find(
        (c, idx) => idx >= 4 && c.positions.includes('GK'),
      ) ?? r1Cards[4]!;
      guestTransport.sendPlayerAction({ type: 'PICK_CARD', cardId: blueGkCandidate.id });
      await waitFor(() => draftState?.currentStepIndex === 5 && guestSnap?.draft?.currentStepIndex === 5, 4000, 'step 5 after BLUE pick');

      // Шаг 5: RED PICK
      const redGkCandidate = r1Cards.find(
        (c, idx) => idx >= 4 && c.id !== blueGkCandidate.id && c.positions.includes('GK'),
      ) ?? r1Cards.find((c, idx) => idx >= 4 && c.id !== blueGkCandidate.id)!;
      hostAction({ type: 'PICK_CARD', cardId: redGkCandidate.id });
      await waitFor(() => guestSnap?.draft?.currentStepIndex === 6, 4000, 'step 6 after RED pick');

      const revBeforeF5 = stateVersion;

      // 8. Имитация F5 у гостя: полное переподключение нового RelayClientTransport (мгновенное восстановление из памяти)
      await guestTransport.disconnect();
      guestTransport = null;

      let f5Snap = null as PublicDraftSnapshot | null;
      let f5Diag = null as CloudDiagnosticsSnapshot | null;
      const f5Start = Date.now();
      refreshedGuest = new RelayClientTransport({
        relayServerUrl: baseUrl,
        roomId: roomCode,
        role: 'player',
        clientId: 'guest-blue-1',
        pin: playerPin,
        playerName: 'GuestBlue',
        clientBuildId: 'test777',
        transports,
        callbacks: {
          onSnapshot: (snap) => {
            f5Snap = snap;
          },
          onDiagnosticsChanged: (diag) => {
            f5Diag = diag;
          },
          onRoomClosed: () => {},
          onStatusChanged: () => {},
        },
      });

      await waitFor(() => f5Snap !== null, 3000, 'F5 snapshot recovery');
      expect(Date.now() - f5Start).toBeLessThan(1500);
      expect(f5Diag?.transportMode).toBe(expectedMode);
      expect(f5Snap!.rev ?? f5Snap!.stateVersion).toBe(revBeforeF5);
      expect(f5Snap!.draft?.status).toBe('IN_PROGRESS');
      expect(f5Snap!.draft?.currentStepIndex).toBe(6);

      const f5Hydrated = hydratePublicSnapshotToRoomSnapshot(f5Snap!, Date.now(), 0);
      expect(f5Hydrated.draft?.rounds[0]?.bannedCardIds).toHaveLength(4);
      expect(Object.keys(f5Hydrated.draft?.rounds[0]?.pickedCardIds ?? {})).toHaveLength(2);

      // Проверяем ручную синхронизацию requestSyncWithFeedback
      const syncFeedback = await refreshedGuest.requestSyncWithFeedback(2000);
      expect(syncFeedback.ok).toBe(true);
      expect(syncFeedback.rev).toBe(revBeforeF5);

      // 9. Наблюдатель подключается и мгновенно получает снапшот + обновляет spectatorCount у хоста
      let specSnap = null as PublicDraftSnapshot | null;
      spectator = new RelayClientTransport({
        relayServerUrl: baseUrl,
        roomId: roomCode,
        role: 'spectator',
        clientId: 'spec-1',
        clientBuildId: 'test777',
        transports,
        callbacks: {
          onSnapshot: (snap) => {
            specSnap = snap;
          },
          onRoomClosed: () => {},
          onStatusChanged: () => {},
        },
      });

      await waitFor(() => specSnap !== null, 3000, 'spectator snapshot');
      await waitFor(() => (hostPresence?.spectatorCount ?? 0) === 1, 3000, 'spectator count = 1');
      expect(specSnap!.draft?.currentStepIndex).toBe(6);
    } finally {
      await spectator?.disconnect();
      await refreshedGuest?.disconnect();
      await guestTransport?.disconnect();
      await hostTransport.closeRoom('Тест завершён');
    }
  }

  it('полный матч (вход → Готов → вето → Р1 30/30 карт → баны/пики → F5) через обычный WebSocket + Polling', async () => {
    await runFullMatchOverRelay('ws', ['websocket', 'polling'], 'relay_websocket', 'relay (websocket)');
  }, 25_000);

  it('полный матч (вход → Готов → вето → Р1 30/30 карт → баны/пики → F5) строго через HTTP Polling (transports: ["polling"])', async () => {
    await runFullMatchOverRelay('poll', ['polling'], 'relay_polling', 'relay (polling)');
  }, 25_000);

  it('буферизует действие клиента на 30с при кратком отвале хоста и доставляет его сразу после реконнекта хоста', async () => {
    const roomCode = 'QUEUE99';
    const playerPin = 'QueuePin1234';
    const lobbyState: LobbyState = {
      phase: 'LOBBY',
      roomId: roomCode,
      hostBuildId: 'test777',
      roomPin: roomCode,
      spectatorCount: 0,
      transportMode: 'CLOUD',
      port: 0,
      appMode: 'ONLINE',
      controlMode: 'PLAYERS',
      formationId: '4-2-1-3',
      hostSide: 'RED',
      hostName: 'HostQ',
      guestName: 'GuestQ',
      participants: [
        {
          clientId: 'host-q',
          socketId: 'relay-host',
          name: 'HostQ',
          role: 'HOST',
          side: 'RED',
          ready: true,
          connected: true,
          connectedAt: new Date().toISOString(),
        },
        {
          clientId: 'guest-q',
          socketId: 'relay-guest',
          name: 'GuestQ',
          role: 'GUEST',
          side: 'BLUE',
          ready: false,
          connected: true,
          connectedAt: new Date().toISOString(),
        },
      ],
      addresses: [],
      primaryLanUrl: '',
      tunnel: { status: 'IDLE', downloadUrl: '', recommendedDir: '' },
      settings: { ...DEFAULT_DRAFT_SETTINGS, appMode: 'ONLINE' },
    };

    let stateVersion = 1;
    let guestReadyOnHost = false;
    const host = new RelayHostTransport({
      relayServerUrl: baseUrl,
      roomId: roomCode,
      playerPin,
      hostName: 'HostQ',
      hostClientId: 'host-q',
      hostBuildId: 'test777',
      transports: ['polling'],
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(null, {
            roomId: roomCode,
            hostBuildId: 'test777',
            phase: 'LOBBY',
            stateVersion,
            hostNow,
            lobby: {
              controlMode: lobbyState.controlMode,
              formationId: lobbyState.formationId,
              hostSide: lobbyState.hostSide,
              hostName: lobbyState.hostName,
              guestName: lobbyState.guestName,
              participants: lobbyState.participants,
              settings: lobbyState.settings,
            },
          }),
        onPresenceChanged: () => {},
        onPlayerJoin: () => {},
        onPlayerReady: ({ ready }) => {
          guestReadyOnHost = ready;
          lobbyState.participants[1]!.ready = ready;
          stateVersion += 1;
          host.broadcastSnapshot(true);
        },
        onPlayerAction: () => {},
      },
    });

    let guestSnap: PublicDraftSnapshot | null = null;
    const guest = new RelayClientTransport({
      relayServerUrl: baseUrl,
      roomId: roomCode,
      role: 'player',
      clientId: 'guest-q',
      pin: playerPin,
      playerName: 'GuestQ',
      clientBuildId: 'test777',
      transports: ['polling'],
      callbacks: {
        onSnapshot: (s) => {
          guestSnap = s;
        },
        onRoomClosed: () => {},
        onStatusChanged: () => {},
      },
    });

    try {
      await waitFor(() => guestSnap !== null, 4000, 'queue test initial snapshot');

      // Имитируем краткий разрыв связи хоста (сокета хоста нет, но комната жива в памяти релея!)
      const hostInternalSocket = (host as unknown as { socket: { disconnect: () => void; connect: () => void } }).socket;
      hostInternalSocket.disconnect();
      await waitFor(() => relay.rooms.get(roomCode)?.hostSocketId === null, 3000, 'host offline');

      // Пока хост оффлайн, гость нажимает «Готов» — сервер буферизует действие!
      guest.sendPlayerReady(true);
      await waitFor(() => (relay.rooms.get(roomCode)?.pendingActions.length ?? 0) >= 1, 3000, 'action queued on relay');

      // Хост переподключается -> сервер мгновенно доставляет очередь -> готовность применяется!
      hostInternalSocket.connect();
      await waitFor(() => guestReadyOnHost === true, 5000, 'queued action delivered after host reconnect');
      await waitFor(
        () => Boolean(guestSnap?.lobby.participants.find((p) => p.role === 'GUEST')?.ready),
        4000,
        'guest received updated ready snapshot',
      );
    } finally {
      await guest.disconnect();
      await host.closeRoom('Тест очереди завершён');
    }
  }, 15_000);

  it('автоматически откатывается WS → HTTP Polling при обрыве и блокировке WebSocket на этапе BAN_FORMATION и доставляет действие без зацикливания', async () => {
    // Поднимаем изолированный релей-сервер, у которого посреди матча жёстко блокируем все WebSocket-апгрейды
    const wsKillRelay = createRelayServer({ publicDir: path.resolve('relay-server/public') });
    let blockWebSockets = false;
    const rawWsSockets = new Set<{ destroy: () => void }>();

    // Перехватываем HTTP upgrade ДО обработчика Engine.IO
    const originalUpgradeListeners = wsKillRelay.httpServer.listeners('upgrade').slice();
    wsKillRelay.httpServer.removeAllListeners('upgrade');
    wsKillRelay.httpServer.on(
      'upgrade',
      (
        req: unknown,
        socket: { destroy: () => void; once: (ev: string, fn: () => void) => void },
        head: unknown,
      ) => {
      if (blockWebSockets) {
        socket.destroy();
        return;
      }
      rawWsSockets.add(socket);
      socket.once('close', () => rawWsSockets.delete(socket));
      for (const listener of originalUpgradeListeners) {
        (listener as (...args: unknown[]) => void).call(wsKillRelay.httpServer, req, socket, head);
      }
    });

    const { port } = await wsKillRelay.listen(0, '127.0.0.1');
    const killBaseUrl = `http://127.0.0.1:${port}`;
    const roomCode = 'WSFAIL1';
    const playerPin = 'WsFailPin88';
    const settings: DraftSettings = {
      ...DEFAULT_DRAFT_SETTINGS,
      appMode: 'ONLINE',
      formationId: '4-2-1-3',
      formationSelectionMode: 'veto',
      formationVetoPoolSize: 5,
      formationVetoFirstBan: 'RED',
      roundIntroMs: 0,
    };
    const lobbyState: LobbyState = {
      phase: 'LOBBY',
      roomId: roomCode,
      hostBuildId: 'test888',
      roomPin: roomCode,
      spectatorCount: 0,
      transportMode: 'CLOUD',
      port: 0,
      appMode: 'ONLINE',
      controlMode: 'PLAYERS',
      formationId: '4-2-1-3',
      hostSide: 'RED',
      hostName: 'HostWs',
      guestName: null,
      participants: [
        {
          clientId: 'host-ws',
          socketId: 'relay-host',
          name: 'HostWs',
          role: 'HOST',
          side: 'RED',
          ready: true,
          connected: true,
          connectedAt: new Date().toISOString(),
        },
      ],
      addresses: [],
      primaryLanUrl: '',
      tunnel: { status: 'IDLE', downloadUrl: '', recommendedDir: '' },
      settings,
    };

    let stateVersion = 1;
    let draftState: DraftState | null = null;
    let hostDiag = null as CloudDiagnosticsSnapshot | null;
    let guestDiag = null as CloudDiagnosticsSnapshot | null;
    let guestSnap = null as PublicDraftSnapshot | null;
    const guestErrors: string[] = [];
    let hostTransport!: RelayHostTransport;

    const publishHost = () => {
      stateVersion += 1;
      hostTransport.broadcastSnapshot(true);
    };

    // Дефолтные транспорты (без переопределения): polling -> upgrade to websocket
    hostTransport = new RelayHostTransport({
      relayServerUrl: killBaseUrl,
      roomId: roomCode,
      playerPin,
      hostName: 'HostWs',
      hostClientId: 'host-ws',
      hostBuildId: 'test888',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(draftState, {
            roomId: roomCode,
            hostBuildId: 'test888',
            phase: lobbyState.phase,
            stateVersion,
            hostNow,
            lobby: {
              controlMode: lobbyState.controlMode,
              formationId: lobbyState.formationId,
              hostSide: lobbyState.hostSide,
              hostName: lobbyState.hostName,
              guestName: lobbyState.guestName,
              participants: lobbyState.participants,
              settings: lobbyState.settings,
            },
          }),
        onPresenceChanged: () => {},
        onDiagnosticsChanged: (d) => {
          hostDiag = d;
        },
        onPlayerJoin: ({ clientId, name }) => {
          if (!lobbyState.participants.some((p) => p.role === 'GUEST')) {
            lobbyState.participants.push({
              clientId,
              socketId: 'relay-guest',
              name,
              role: 'GUEST',
              side: 'BLUE',
              ready: false,
              connected: true,
              connectedAt: new Date().toISOString(),
            });
          }
          lobbyState.guestName = name;
          publishHost();
        },
        onPlayerReady: ({ ready }) => {
          const guest = lobbyState.participants.find((p) => p.role === 'GUEST');
          if (guest) guest.ready = ready;
          publishHost();
        },
        onPlayerAction: ({ action }) => {
          if (!draftState) return 'Матч ещё не начался.';
          const res = applyDraftAction(
            draftState,
            action,
            { isHost: false, actorSide: 'BLUE' },
            Date.now(),
            { sourceCards: REAL_CARDS, packFilters: { minOvr: 75, prioritizeSpecialCards: true } },
          );
          if (!res.ok) return res.message;
          draftState = res.state;
          publishHost();
        },
      },
    });

    const guestTransport = new RelayClientTransport({
      relayServerUrl: killBaseUrl,
      roomId: roomCode,
      role: 'player',
      clientId: 'guest-ws',
      pin: playerPin,
      playerName: 'GuestWs',
      clientBuildId: 'test888',
      callbacks: {
        onSnapshot: (snap) => {
          guestSnap = snap;
        },
        onDiagnosticsChanged: (d) => {
          guestDiag = d;
        },
        onPending: (_pending, error) => {
          if (error) guestErrors.push(error);
        },
        onRoomClosed: () => {},
        onStatusChanged: () => {},
      },
    });

    try {
      // 1. В лобби оба подключаются и апгрейдятся до relay (websocket)
      await waitFor(() => hostDiag?.transportMode === 'relay_websocket', 4000, 'host upgraded to websocket');
      await waitFor(() => guestDiag?.transportMode === 'relay_websocket' && guestSnap !== null, 4000, 'guest upgraded to websocket');

      guestTransport.sendPlayerReady(true);
      await waitFor(
        () => Boolean(lobbyState.participants.find((p) => p.role === 'GUEST')?.ready),
        4000,
        'guest ready in lobby',
      );

      // 2. Переход LOBBY -> FORMATION_VETO: Красный банит '3-5-2', очередь переходит к Синему
      draftState = createInitialDraftState({ settings, sourceCards: REAL_CARDS, seed: 202705 });
      lobbyState.phase = 'DRAFTING';
      const redBan = applyDraftAction(
        draftState,
        { type: 'BAN_FORMATION', formationId: '3-5-2' },
        { isHost: true, actorSide: 'RED' },
        Date.now(),
      );
      expect(redBan.ok).toBe(true);
      draftState = redBan.state;
      publishHost();

      await waitFor(
        () =>
          guestSnap?.draft?.status === 'FORMATION_VETO' &&
          guestSnap.draft.formationVeto?.currentTurnSide === 'BLUE',
        4000,
        'guest entered formation veto on BLUE turn',
      );

      // 3. Посреди вето жёстко блокируем WebSocket на сервере и рвём все активные WS-сокеты!
      blockWebSockets = true;
      for (const s of rawWsSockets) {
        s.destroy();
      }
      rawWsSockets.clear();

      // Синий отправляет BAN_FORMATION прямо в момент обрыва WS
      guestTransport.sendPlayerAction({ type: 'BAN_FORMATION', formationId: '4-4-2' });

      // 4. Оба обязаны мгновенно откатиться в relay (polling) без 5-секундных циклов websocket error,
      // а BAN_FORMATION (4-4-2) обязан успешно дойти и примениться на хосте!
      await waitFor(
        () =>
          guestDiag?.transportMode === 'relay_polling' &&
          guestDiag?.transportLabel === 'relay (polling)',
        4000,
        'guest downgraded to relay (polling)',
      );
      await waitFor(
        () =>
          hostDiag?.transportMode === 'relay_polling' &&
          hostDiag?.transportLabel === 'relay (polling)',
        4000,
        'host downgraded to relay (polling)',
      );
      await waitFor(
        () =>
          Boolean(
            draftState?.formationVeto?.bans.some(
              (b) => b.formationId === '4-4-2' && b.by === 'BLUE',
            ),
          ),
        5000,
        'BAN_FORMATION delivered over polling after WS drop',
      );
      await waitFor(
        () =>
          Boolean(
            guestSnap?.draft?.formationVeto?.bans.some(
              (b) => b.formationId === '4-4-2' && b.by === 'BLUE',
            ),
          ),
        4000,
        'guest received updated veto snapshot over polling',
      );

      // Никаких ошибок таймаута и повторных WS-попыток
      expect(guestErrors).toEqual([]);
      const guestSocketOpts = (
        guestTransport as unknown as { socket: { io: { opts: { transports?: string[]; upgrade?: boolean } } } }
      ).socket.io.opts;
      expect(guestSocketOpts.transports).toEqual(['polling']);
      expect(guestSocketOpts.upgrade).toBe(false);
    } finally {
      await guestTransport.disconnect();
      await hostTransport.closeRoom('Тест отката WS завершён');
      await wsKillRelay.close();
    }
  }, 20_000);

  it('при connect_error: websocket error мгновенно переходит в polling без 5с цикла и не подменяет транспортную ошибку несовпадением версий', async () => {
    const blockedWsRelay = createRelayServer({ publicDir: path.resolve('relay-server/public') });
    blockedWsRelay.httpServer.removeAllListeners('upgrade');
    blockedWsRelay.httpServer.on('upgrade', (_req: unknown, socket: { destroy: () => void }) => {
      socket.destroy();
    });
    const { port } = await blockedWsRelay.listen(0, '127.0.0.1');
    const blockedUrl = `http://127.0.0.1:${port}`;
    const roomCode = 'WSERR1';
    const playerPin = 'WsErrPin77';

    const host = new RelayHostTransport({
      relayServerUrl: blockedUrl,
      roomId: roomCode,
      playerPin,
      hostName: 'HostErr',
      hostClientId: 'host-err',
      hostBuildId: 'new9999',
      transports: ['websocket', 'polling'],
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(null, {
            roomId: roomCode,
            hostBuildId: 'new9999',
            phase: 'LOBBY',
            stateVersion: 1,
            hostNow,
          }),
        onPresenceChanged: () => {},
        onPlayerJoin: () => {},
        onPlayerReady: () => {},
        onPlayerAction: () => {},
      },
    });

    let clientDiag = null as CloudDiagnosticsSnapshot | null;
    let clientSnap = null as PublicDraftSnapshot | null;
    const client = new RelayClientTransport({
      relayServerUrl: blockedUrl,
      roomId: roomCode,
      role: 'player',
      clientId: 'guest-err',
      pin: playerPin,
      playerName: 'GuestErr',
      clientBuildId: 'old1111', // намеренно отличается от hostBuildId
      transports: ['websocket', 'polling'],
      callbacks: {
        onSnapshot: (s) => {
          clientSnap = s;
        },
        onDiagnosticsChanged: (d) => {
          clientDiag = d;
        },
        onRoomClosed: () => {},
        onStatusChanged: () => {},
      },
    });

    try {
      const started = Date.now();
      await waitFor(
        () => clientDiag?.transportMode === 'relay_polling' && clientSnap !== null,
        4000,
        'client auto-downgraded from websocket error to polling',
      );
      expect(Date.now() - started).toBeLessThan(3500);
      expect(clientDiag?.transportLabel).toBe('relay (polling)');
      expect(host.getDiagnostics().transportMode).toBe('relay_polling');

      // Проверяем текст таймаута при оборванном транспорте даже при разных buildId:
      // должен указывать на переподключение транспорта, а не путать "несовпадением версий"
      const clientAny = client as unknown as {
        connected: boolean;
        channelStatus: string;
        lastError: string | null;
        pending?: { actionId: string };
        handlePendingCommandTimeout: (cmd: { actionId: string }) => void;
        callbacks: { onPending?: (p: boolean, err?: string) => void };
      };
      let capturedTimeoutMsg = '';
      clientAny.callbacks.onPending = (_p, err) => {
        if (err) capturedTimeoutMsg = err;
      };
      clientAny.connected = false;
      clientAny.channelStatus = 'CHANNEL_ERROR';
      clientAny.lastError = 'websocket error';
      clientAny.pending = { actionId: 'test-timeout-1' };
      clientAny.handlePendingCommandTimeout({ actionId: 'test-timeout-1' });
      expect(capturedTimeoutMsg).toContain('переподключение транспорта');
      expect(capturedTimeoutMsg).not.toContain('несовпадение версий');
    } finally {
      await client.disconnect();
      await host.closeRoom('Тест connect_error завершён');
      await blockedWsRelay.close();
    }
  }, 15_000);
});
