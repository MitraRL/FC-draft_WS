import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isBuildVersionMismatch } from '../shared/buildInfo';
import {
  CloudClientTransport,
  CloudHostTransport,
  sendBroadcastViaHttp,
} from '../shared/cloudRealtime';
import { generateDraftPack } from '../shared/data/mockCards';
import {
  DEFAULT_DRAFT_SETTINGS,
  applyDraftAction,
  createInitialDraftState,
} from '../shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import { LobbyScreen } from '../src/components/LobbyScreen';
import type { DraftState, LobbyState, RoomSnapshot } from '../shared/types';
import type { DraftSessionController } from '../src/hooks/useDraftSession';

interface MockChannelRecord {
  id: number;
  name: string;
  listeners: Map<string, (payload: unknown) => void>;
  statusCallback?: (status: string, err?: Error) => void;
  removed: boolean;
}

const bus = vi.hoisted(() => ({
  nextId: 1,
  channels: [] as MockChannelRecord[],
  wsMode: 'ok' as 'ok' | 'timeout_once' | 'silent_drop_once' | 'drop_all',
  httpMode: 'ok' as 'ok' | 'error_403' | 'disabled',
  httpCalls: [] as Array<{ event: string; payload: unknown }>,
  wsCalls: [] as Array<{ event: string; payload: unknown }>,
  dropAck: false,
  stripActionIdFromSnapshot: false,
  reset() {
    this.nextId = 1;
    this.channels = [];
    this.wsMode = 'ok';
    this.httpMode = 'ok';
    this.httpCalls = [];
    this.wsCalls = [];
    this.dropAck = false;
    this.stripActionIdFromSnapshot = false;
  },
  deliver(sender: MockChannelRecord, event: string, payload: unknown) {
    if (this.dropAck && event === 'ACTION_ACK') return;
    let wirePayload = JSON.parse(JSON.stringify(payload));
    if (this.stripActionIdFromSnapshot && event === 'state_snapshot' && wirePayload?.snapshot) {
      delete wirePayload.snapshot.lastActionId;
      delete wirePayload.snapshot.lastProcessedActionId;
      delete wirePayload.snapshot.recentProcessedActionIds;
    }
    for (const ch of this.channels) {
      if (ch.removed || ch.id === sender.id || ch.name !== sender.name) continue;
      ch.listeners.get(event)?.({ payload: wirePayload });
    }
  },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    realtime: { disconnect() {} },
    removeChannel: async (ch: { __rec?: MockChannelRecord }) => {
      if (ch?.__rec) ch.__rec.removed = true;
    },
    channel: (name: string) => {
      const rec: MockChannelRecord = {
        id: bus.nextId++,
        name,
        listeners: new Map(),
        removed: false,
      };
      bus.channels.push(rec);
      const api = {
        __rec: rec,
        on(_kind: string, filter: { event: string }, cb: (payload: unknown) => void) {
          rec.listeners.set(filter.event, cb);
          return api;
        },
        subscribe(cb: (status: string, err?: Error) => void) {
          rec.statusCallback = cb;
          cb('SUBSCRIBED');
          return api;
        },
        track: async () => 'ok',
        untrack: async () => 'ok',
        presenceState: () => ({}),
        async send(message: { event: string; payload: unknown }) {
          bus.wsCalls.push({ event: message.event, payload: message.payload });
          if (bus.wsMode === 'drop_all' && (message.event === 'player_ready' || message.event === 'player_action')) {
            return 'timed out';
          }
          if (bus.wsMode === 'timeout_once' && (message.event === 'player_ready' || message.event === 'player_action')) {
            bus.wsMode = 'ok';
            return 'timed out';
          }
          if (bus.wsMode === 'silent_drop_once' && (message.event === 'player_ready' || message.event === 'player_action')) {
            bus.wsMode = 'ok';
            return 'ok';
          }
          bus.deliver(rec, message.event, message.payload);
          return 'ok';
        },
        async httpSend(event: string, payload: unknown) {
          bus.httpCalls.push({ event, payload });
          if (bus.httpMode === 'error_403') {
            const err = new Error('Forbidden by RLS') as Error & { status?: number };
            err.status = 403;
            throw err;
          }
          if (bus.httpMode === 'disabled') {
            throw new Error('HTTP disabled');
          }
          bus.deliver(rec, event, payload);
          return { success: true };
        },
      };
      return api;
    },
  }),
}));

const realCards = JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')).cards;
const testConfig = {
  publicWebUrl: 'https://mitrarl.github.io/FC-draft_WS/',
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'test-anon-key-placeholder-123456',
};
const ROOM = 'SYNC9988';
const PIN = 'PinSecret9988';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  bus.reset();
});

describe('Гарантированная доставка команд Гость → Хост, ретраи, идемпотентность и Build ID', () => {
  it('доставляет SET_READY через мгновенный HTTP fallback при сбое WS и BAN_FORMATION через авто-ретрай без красной плашки и без дублей', async () => {
    vi.useFakeTimers();
    bus.reset();

    const settings = {
      ...DEFAULT_DRAFT_SETTINGS,
      appMode: 'ONLINE' as const,
      initialControlMode: 'PLAYERS' as const,
      formationSelectionMode: 'veto' as const,
      formationVetoPoolSize: 5,
      formationVetoFirstBan: 'BLUE' as const,
    };

    const participants = [
      { role: 'HOST' as const, name: 'Host', side: 'RED' as const, ready: true, connected: true },
      { role: 'GUEST' as const, name: 'Guest', side: 'BLUE' as const, ready: false, connected: true },
    ];

    let state: DraftState | null = null;
    let rev = 1;
    let readyApplyCount = 0;
    let banApplyCount = 0;
    let guestRoom: RoomSnapshot | undefined;
    let lastPending = false;
    let lastError: string | undefined;

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-1',
      hostBuildId: 'abc1234',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(state, {
            roomId: ROOM,
            hostBuildId: 'abc1234',
            hostNow,
            stateVersion: rev,
            lobby: {
              hostSide: 'RED',
              hostName: 'Host',
              guestName: 'Guest',
              participants,
              settings,
              formationId: state?.formation.id ?? settings.formationId,
              controlMode: 'PLAYERS',
            },
          }),
        onPresenceChanged() {},
        onPlayerJoin() {
          rev += 1;
          host.broadcastSnapshot(true);
        },
        onPlayerReady: ({ ready }) => {
          readyApplyCount += 1;
          participants[1]!.ready = ready;
          rev += 1;
          host.broadcastSnapshot(true);
        },
        onPlayerAction: ({ action }) => {
          banApplyCount += 1;
          const res = applyDraftAction(
            state!,
            action,
            { isHost: false, actorSide: 'BLUE' },
            Date.now(),
            { sourceCards: realCards },
          );
          if (!res.ok) return res.message;
          state = res.state;
          rev += 1;
          host.broadcastSnapshot(true);
        },
      },
    });

    const client = new CloudClientTransport({
      config: testConfig,
      roomId: ROOM,
      role: 'player',
      clientId: 'guest-1',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'abc1234',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onPending: (p, err) => {
          lastPending = p;
          if (err) lastError = err;
        },
        onSnapshot: (snap) => {
          guestRoom = hydratePublicSnapshotToRoomSnapshot(snap);
        },
      },
    });

    try {
      await vi.advanceTimersByTimeAsync(700);
      expect(guestRoom?.lobby.roomId).toBe(ROOM);
      expect(guestRoom?.lobby.roomPin).toBe('');
      expect(guestRoom?.lobby.hostBuildId).toBe('abc1234');

      // 1) WS возвращает 'timed out' на SET_READY -> мгновенный HTTP fallback доставляет команду
      bus.wsMode = 'timeout_once';
      client.sendPlayerReady(true);
      await vi.advanceTimersByTimeAsync(50);

      expect(readyApplyCount).toBe(1);
      expect(participants[1]!.ready).toBe(true);
      expect(lastPending).toBe(false);
      expect(lastError).toBeUndefined();
      expect(bus.httpCalls.some((c) => c.event === 'player_ready')).toBe(true);

      // 2) Запускаем вето; эмулируем тихую потерю первого WS Broadcast для BAN_FORMATION
      state = createInitialDraftState({ settings, seed: 4242 });
      rev += 1;
      host.broadcastSnapshot(true);
      await vi.advanceTimersByTimeAsync(50);
      const targetFormation = guestRoom!.draft!.formationVeto!.pool[0]!;

      bus.wsMode = 'silent_drop_once';
      client.sendPlayerAction({ type: 'BAN_FORMATION', formationId: targetFormation });
      await vi.advanceTimersByTimeAsync(50);
      // Первый WS пакет потерян молча — пока ждём ретрая
      expect(lastPending).toBe(true);
      expect(banApplyCount).toBe(0);

      // На 1000ms срабатывает dual WS + HTTP retry с тем же actionId -> хост применяет ровно 1 раз!
      await vi.advanceTimersByTimeAsync(1050);
      expect(banApplyCount).toBe(1);
      expect(state.formationVeto!.bans).toHaveLength(1);
      expect(state.formationVeto!.bans[0]!.formationId).toBe(targetFormation);
      expect(lastPending).toBe(false);
      expect(lastError).toBeUndefined();
    } finally {
      await client.disconnect();
      await host.closeRoom();
    }
  });

  it('идемпотентно игнорирует повторный приход того же actionId на хосте (без двойного бана/пика)', async () => {
    vi.useFakeTimers();
    bus.reset();

    const settings = {
      ...DEFAULT_DRAFT_SETTINGS,
      appMode: 'ONLINE' as const,
      initialControlMode: 'PLAYERS' as const,
      formationSelectionMode: 'veto' as const,
      formationVetoPoolSize: 5,
      formationVetoFirstBan: 'BLUE' as const,
    };
    let state = createInitialDraftState({ settings, seed: 101 });
    let applyCalls = 0;
    let rev = 1;

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-1',
      hostBuildId: 'abc1234',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(state, { roomId: ROOM, hostNow, stateVersion: rev, hostBuildId: 'abc1234' }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction: ({ action }) => {
          applyCalls += 1;
          const res = applyDraftAction(state, action, { isHost: false, actorSide: 'BLUE' }, Date.now(), {
            sourceCards: realCards,
          });
          if (!res.ok) return res.message;
          state = res.state;
          rev += 1;
          host.broadcastSnapshot(true);
        },
      },
    });

    const hostChannel = bus.channels[0]!;
    const banListener = hostChannel.listeners.get('player_action')!;
    const payload = {
      pin: PIN,
      clientId: 'guest-dup',
      actionId: 'DUPKEY:77',
      action: { type: 'BAN_FORMATION', formationId: state.formationVeto!.pool[0]! },
    };

    try {
      // Отправляем один и тот же actionId три раза подряд (имитация дубля WS + HTTP + retry)
      banListener({ payload });
      banListener({ payload });
      banListener({ payload });

      expect(applyCalls).toBe(1);
      expect(state.formationVeto!.bans).toHaveLength(1);
    } finally {
      await host.closeRoom();
    }
  });

  it('сбрасывает ожидание по целевому состоянию снапшота при потере ACTION_ACK и сообщает причину HTTP 403 при полном сбое', async () => {
    vi.useFakeTimers();
    bus.reset();

    const participants = [
      { role: 'HOST' as const, name: 'Host', side: 'RED' as const, ready: false, connected: true },
      { role: 'GUEST' as const, name: 'Guest', side: 'BLUE' as const, ready: false, connected: true },
    ];
    let rev = 1;
    let lastPending = false;
    let lastError: string | undefined;

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-1',
      hostBuildId: 'abc1234',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(null, {
            roomId: ROOM,
            hostNow,
            stateVersion: rev,
            lobby: {
              hostSide: 'RED',
              hostName: 'Host',
              guestName: 'Guest',
              participants,
              settings: DEFAULT_DRAFT_SETTINGS,
              formationId: '4-2-1-3',
              controlMode: 'PLAYERS',
            },
          }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady: ({ ready }) => {
          participants[1]!.ready = ready;
          rev += 1;
          host.broadcastSnapshot(true);
        },
        onPlayerAction() {},
      },
    });

    const client = new CloudClientTransport({
      config: testConfig,
      roomId: ROOM,
      role: 'player',
      clientId: 'guest-1',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'abc1234',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onPending: (p, err) => {
          lastPending = p;
          if (err) lastError = err;
        },
        onSnapshot() {},
      },
    });

    try {
      await vi.advanceTimersByTimeAsync(700);

      // 1) Даже если ACTION_ACK потерялся и lastActionId отсутствует — целевое ready=true в снапшоте снимает ожидание
      bus.dropAck = true;
      bus.stripActionIdFromSnapshot = true;
      client.sendPlayerReady(true);
      await vi.advanceTimersByTimeAsync(50);
      expect(lastPending).toBe(false);
      expect(lastError).toBeUndefined();

      // 2) Полный отказ WS + HTTP 403 -> через 4.8с показывается реальная причина (HTTP fallback: 403)
      bus.wsMode = 'drop_all';
      bus.httpMode = 'error_403';
      client.sendPlayerReady(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(lastPending).toBe(false);
      expect(lastError).toContain('403');
      const diag = client.getDiagnostics();
      expect(diag.roomCode).toBe(ROOM);
      expect(diag.lastHttpError).toContain('403');
      expect(diag.last10Logs.length).toBeGreaterThan(0);
    } finally {
      await client.disconnect();
      await host.closeRoom();
    }
  });

  it('хост автоматически переподписывается после CHANNEL_ERROR и публикует актуальный снапшот', async () => {
    vi.useFakeTimers();
    bus.reset();

    let snapshotBuilds = 0;
    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-1',
      hostBuildId: 'abc1234',
      callbacks: {
        buildSnapshot: (hostNow) => {
          snapshotBuilds += 1;
          return buildPublicDraftSnapshot(null, { roomId: ROOM, hostNow, stateVersion: 2 });
        },
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction() {},
      },
    });

    try {
      expect(host.getDiagnostics().channelStatus).toBe('SUBSCRIBED');
      const firstChannel = bus.channels[0]!;
      const buildsBefore = snapshotBuilds;

      // Эмулируем обрыв канала на хосте
      firstChannel.statusCallback?.('CHANNEL_ERROR', new Error('socket dropped'));
      expect(host.getDiagnostics().channelStatus).toBe('CHANNEL_ERROR');

      await vi.advanceTimersByTimeAsync(1500);
      expect(bus.channels.length).toBeGreaterThan(1);
      expect(host.getDiagnostics().channelStatus).toBe('SUBSCRIBED');
      expect(snapshotBuilds).toBeGreaterThan(buildsBefore);
    } finally {
      await host.closeRoom();
    }
  });

  it('sendBroadcastViaHttp логирует 404 от httpSend и доставляет через batch POST /realtime/v1/api/broadcast', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      statusText: 'Accepted',
      text: async () => '',
    });
    vi.stubGlobal('fetch', fetchMock);

    const fakeChannel = {
      httpSend: async () => {
        const err = new Error('httpSend() returned 404') as Error & { status?: number };
        err.status = 404;
        throw err;
      },
    } as unknown as Parameters<typeof sendBroadcastViaHttp>[0]['channel'];

    const res = await sendBroadcastViaHttp({
      channel: fakeChannel,
      config: {
        publicWebUrl: 'https://mitrarl.github.io/FC-draft_WS/',
        supabaseUrl: 'https://myproj123.supabase.co',
        supabaseAnonKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9_valid_len',
      },
      channelName: 'fc27-draft:SYNC9988',
      event: 'player_ready',
      payload: { pin: 'x', clientId: 'c1', ready: true },
    });

    expect(res.ok).toBe(true);
    expect(res.via).toBe('restBatch');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('https://myproj123.supabase.co/realtime/v1/api/broadcast');
    const parsedBody = JSON.parse(String(init.body));
    expect(parsedBody.messages[0].topic).toBe('fc27-draft:SYNC9988');
    expect(parsedBody.messages[0].event).toBe('player_ready');
  });

  it('детектирует несовпадение hostBuildId !== clientBuildId, отображает Канал + статус + плашку устаревшей версии + кнопку диагностики и держит publicSnapshot < 50 КБ', () => {
    expect(isBuildVersionMismatch('a1b2c3d', '9f8e7d6')).toBe(true);
    expect(isBuildVersionMismatch('a1b2c3d', 'a1b2c3d')).toBe(false);
    expect(isBuildVersionMismatch('a1b2c3d', 'dev')).toBe(false);
    expect(isBuildVersionMismatch(null, 'a1b2c3d')).toBe(false);

    // Проверяем размер полного publicSnapshot с hostBuildId + recentProcessedActionIds
    const pack = generateDraftPack('4-2-1-3', { seed: 99 }, realCards);
    const draft = createInitialDraftState({
      settings: { ...DEFAULT_DRAFT_SETTINGS, formationId: '4-2-1-3', appMode: 'ONLINE' },
      pack,
      seed: 99,
    });
    const snap = buildPublicDraftSnapshot(draft, {
      roomId: ROOM,
      hostBuildId: 'a1b2c3d',
      stateVersion: 10,
      lastProcessedActionId: 'CMD123456:9',
      recentProcessedActionIds: ['CMD123456:4', 'CMD123456:5', 'CMD123456:6', 'CMD123456:7', 'CMD123456:8', 'CMD123456:9'],
      hostNow: 1_700_000_000_000,
    });
    const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
    expect(bytes).toBeLessThan(50_000);
    expect(snap.hostBuildId).toBe('a1b2c3d');
    expect(snap.lastProcessedActionId).toBe('CMD123456:9');

    // Проверяем рендер LobbyScreen для гостя: Канал НЕ пустой + статус SUBSCRIBED + жёлтая плашка + кнопка диагностики
    const hydrated = hydratePublicSnapshotToRoomSnapshot(snap);
    const guestLobby: LobbyState = { ...hydrated.lobby, phase: 'LOBBY' };
    const mockSession = {
      phase: 'LOBBY',
      appMode: 'ONLINE',
      isElectron: false,
      isCloudConfigured: true,
      resolvedCloudConfig: testConfig,
      cloudJoinPending: null,
      connectionStatus: 'CONNECTED',
      errorMessage: 'Нет подтверждения от хоста 5с (WS: SUBSCRIBED). Запрошена синхронизация.',
      clearError: () => {},
      identity: guestLobby.participants[1] ?? {
        clientId: 'g1',
        name: 'Guest',
        isHost: false,
        side: 'BLUE',
        role: 'GUEST',
      },
      lobby: guestLobby,
      draft: null,
      publicRoomMeta: null,
      invitePinFromUrl: '',
      watchCodeFromUrl: '',
      isBusy: false,
      commandPending: false,
      requestSync: () => {},
      clientBuildId: '9f8e7d6',
      hostBuildId: 'a1b2c3d',
      isBuildMismatch: true,
      cloudChannelStatus: 'SUBSCRIBED',
      cloudRoomCode: ROOM,
      getDiagnosticsReport: () => '{"roomCode":"SYNC9988"}',
      isHost: false,
      isWatchSpectator: false,
      spectatorCount: 0,
      myParticipant: guestLobby.participants[1] ?? null,
      opponentParticipant: guestLobby.participants[0] ?? null,
      canActNow: false,
      isSpectatorNow: false,
      retryWatch: async () => true,
      createOnlineRoom: async () => true,
      activateReserveLanRoom: async () => true,
      joinOnlineRoom: async () => true,
      completeCloudGuestJoin: async () => true,
      startLocalDraft: () => {},
      toggleReady: async () => {},
      setHostSide: async () => {},
      randomizeSides: async () => {},
      setControlMode: async () => {},
      setFormation: async () => {},
      updateLobbyConfig: async () => {},
      startOnlineDraft: async () => {},
      returnToLobby: async () => {},
      startTunnel: async () => {},
      stopTunnel: async () => {},
      openExternalUrl: async () => {},
      dispatchDraftAction: async () => ({ ok: true }),
      leaveSession: async () => {},
    } as DraftSessionController;

    const html = renderToStaticMarkup(
      React.createElement(LobbyScreen, {
        session: mockSession,
        studioSettings: DEFAULT_DRAFT_SETTINGS,
        cardDatabase: [],
        draftPack: pack,
        historyCount: 0,
        onOpenSettings: () => {},
        onOpenHistory: () => {},
      }),
    );

    expect(html).toContain('data-testid="lobby-channel-pill"');
    expect(html).toContain(ROOM);
    expect(html).toContain('SUBSCRIBED');
    expect(html).toContain('data-testid="build-mismatch-banner"');
    expect(html).toContain('Версия сайта устарела — нажмите Ctrl+F5');
    expect(html).toContain('data-testid="copy-diagnostics-btn"');
    expect(html).toContain('Скопировать диагностику');
    expect(html).toContain('build 9f8e7d6');
  });
});
