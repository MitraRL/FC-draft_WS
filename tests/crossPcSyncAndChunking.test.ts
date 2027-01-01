import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS,
  CloudClientTransport,
  CloudHostTransport,
  isRawSocketClosedError,
} from '../shared/cloudRealtime';
import { generateDraftPack } from '../shared/data/mockCards';
import {
  DEFAULT_DRAFT_SETTINGS,
  applyDraftAction,
  createInitialDraftState,
  resolvePickAccess,
} from '../shared/engine/draftEngine';
import { buildLeagueFilterFromPreset } from '../shared/engine/leagueFilter';
import {
  buildPublicDraftSnapshot,
  computeMonotonicRemainingMs,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, DraftState, FormationId, RoomSnapshot } from '../shared/types';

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
  dropChunkIndicesOnce: new Set<number>(),
  dropAllSnapshotsUntilCount: 0,
  snapshotSendCount: 0,
  blockHostToClient: false,
  wsSendFail: false,
  fireClosedOnRemove: false,
  sentEvents: [] as Array<{ via: 'ws' | 'http'; event: string; payload: unknown }>,
  reset() {
    this.nextId = 1;
    this.channels = [];
    this.dropChunkIndicesOnce = new Set<number>();
    this.dropAllSnapshotsUntilCount = 0;
    this.snapshotSendCount = 0;
    this.blockHostToClient = false;
    this.wsSendFail = false;
    this.fireClosedOnRemove = false;
    this.sentEvents = [];
  },
  deliver(sender: MockChannelRecord, via: 'ws' | 'http', event: string, payload: unknown) {
    this.sentEvents.push({ via, event, payload });
    if (
      this.blockHostToClient &&
      (event === 'SNAPSHOT_META' || event === 'SNAPSHOT_CHUNK' || event === 'state_snapshot')
    ) {
      return;
    }
    if (event === 'SNAPSHOT_META' || event === 'state_snapshot') {
      this.snapshotSendCount += 1;
      if (this.snapshotSendCount <= this.dropAllSnapshotsUntilCount) {
        return;
      }
    }
    if (event === 'SNAPSHOT_CHUNK') {
      const p = payload as { index?: number } | undefined;
      if (this.snapshotSendCount <= this.dropAllSnapshotsUntilCount) {
        return;
      }
      if (typeof p?.index === 'number' && this.dropChunkIndicesOnce.has(p.index)) {
        this.dropChunkIndicesOnce.delete(p.index);
        return;
      }
    }
    const wirePayload = JSON.parse(JSON.stringify(payload));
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
      if (ch?.__rec) {
        ch.__rec.removed = true;
        if (bus.fireClosedOnRemove) {
          ch.__rec.statusCallback?.('CLOSED');
        }
      }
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
          if (bus.wsSendFail) {
            return 'timed out';
          }
          bus.deliver(rec, 'ws', message.event, message.payload);
          return 'ok';
        },
        async httpSend(event: string, payload: unknown) {
          bus.deliver(rec, 'http', event, payload);
          return { success: true };
        },
      };
      return api;
    },
  }),
}));

const realCards: DraftCard[] = JSON.parse(
  fs.readFileSync('public/data/fc27_cards_db.json', 'utf8'),
).cards;

const testConfig = {
  publicWebUrl: 'https://mitrarl.github.io/FC-draft_WS/',
  supabaseUrl: 'https://example.supabase.co',
  supabaseAnonKey: 'test-anon-key-placeholder-123456',
};

const ROOM = 'XPC35299';
const PIN = 'PinCrossPc9988';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  bus.reset();
});

describe('Кросс-ПК синхронизация: < 20 КБ снапшот, чанкинг, Clock Skew ±120с, PING_PHASE и бюджетный софтлок', () => {
  it('удерживает стартовый publicSnapshot Раунда 1 строго < 20 КБ для всех 5 схем и восстанавливает 100% полей при гидрации', () => {
    const formations: FormationId[] = ['3-5-2', '4-2-1-3', '4-3-3 (4)', '4-4-2', '4-2-3-1'];
    const leagueFilter = buildLeagueFilterFromPreset('top5_men_icons', realCards);

    for (const formationId of formations) {
      const pack = generateDraftPack(
        formationId,
        {
          seed: 2027,
          leagueFilter,
          paceFilter: { minPace: 75 },
        },
        realCards,
      );
      const state = createInitialDraftState({
        settings: {
          ...DEFAULT_DRAFT_SETTINGS,
          formationId,
          appMode: 'ONLINE',
          initialControlMode: 'PLAYERS',
          leagueFilter,
          paceFilter: { minPace: 75 },
          redName: 'HostPC',
          blueName: 'GuestPC',
        },
        pack,
        seed: 2027,
      });

      const snap = buildPublicDraftSnapshot(state, {
        roomId: ROOM,
        hostBuildId: 'abc1234',
        stateVersion: 5,
        spectatorCount: 2,
      });
      const json = JSON.stringify(snap);
      const bytes = Buffer.byteLength(json, 'utf8');

      expect(bytes, `Formation ${formationId} Round 1 bytes`).toBeLessThan(20_000);
      expect(snap.rev).toBe(5);
      expect(snap.stateVersion).toBe(5);

      const hydrated = hydratePublicSnapshotToRoomSnapshot(snap);
      expect(hydrated.draft).not.toBeNull();
      const round1Cards = hydrated.draft!.rounds[0]!.cards;
      expect(round1Cards).toHaveLength(30);
      for (const card of round1Cards) {
        expect(card.basePlayerId).toBeTruthy();
        expect(card.clubName.length).toBeGreaterThan(0);
        expect(card.leagueName.length).toBeGreaterThan(0);
        expect(card.nationName.length).toBeGreaterThan(0);
        expect(card.stats).toBeDefined();
        expect(card.imageUrl).toMatch(/^https:\/\//i);
        expect(card.nationImageUrl).toMatch(/^https:\/\//i);
        expect(card.leagueImageUrl).toMatch(/^https:\/\//i);
        if (card.cardType !== 'ICON' && card.cardType !== 'HERO') {
          expect(card.clubImageUrl).toMatch(/^https:\/\//i);
        }
      }
    }
  });

  it.each([120_000, -120_000])(
    'переходит lobby → draft между двумя ПК при сдвиге системных часов %d мс (3-5-2, Топ-5 + Кумиры, PAC 75+)',
    async (clockSkewMs) => {
      vi.useFakeTimers();
      bus.reset();

      const leagueFilter = buildLeagueFilterFromPreset('top5_men_icons', realCards);
      const settings = {
        ...DEFAULT_DRAFT_SETTINGS,
        formationId: '3-5-2' as const,
        formationSelectionMode: 'fixed' as const,
        appMode: 'ONLINE' as const,
        initialControlMode: 'PLAYERS' as const,
        leagueFilter,
        paceFilter: { minPace: 75 },
        initialTimerSeconds: 600,
        redName: 'HostPC',
        blueName: 'GuestPC',
      };

      const participants = [
        { role: 'HOST' as const, name: 'HostPC', side: 'RED' as const, ready: false, connected: true },
        { role: 'GUEST' as const, name: 'GuestPC', side: 'BLUE' as const, ready: false, connected: true },
      ];

      let state: DraftState | null = null;
      let rev = 1;
      const guestRoomRef: { current: RoomSnapshot | null } = { current: null };
      let guestReceivedRev = -1;
      const hostLogs: string[] = [];

      const host = new CloudHostTransport({
        config: testConfig,
        roomId: ROOM,
        playerPin: PIN,
        hostName: 'HostPC',
        hostClientId: 'host-pc',
        hostBuildId: 'b123456',
        callbacks: {
          onLogLine: (line) => hostLogs.push(line),
          buildSnapshot: (hostNow) =>
            buildPublicDraftSnapshot(state, {
              roomId: ROOM,
              hostBuildId: 'b123456',
              // Эмулируем смещение часов хоста относительно ПК гостя на ±120 секунд!
              hostNow: hostNow + clockSkewMs,
              stateVersion: rev,
              phase: state ? 'DRAFTING' : 'LOBBY',
              lobby: {
                hostSide: 'RED',
                hostName: 'HostPC',
                guestName: 'GuestPC',
                participants,
                settings,
                formationId: '3-5-2',
                controlMode: 'PLAYERS',
              },
            }),
          onPresenceChanged() {},
          onPlayerJoin() {
            rev += 1;
            host.broadcastSnapshot(true);
          },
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
        clientId: 'guest-pc',
        pin: PIN,
        playerName: 'GuestPC',
        clientBuildId: 'b123456',
        callbacks: {
          onRoomClosed() {},
          onStatusChanged() {},
          onSnapshot: (snap) => {
            guestReceivedRev = snap.rev ?? snap.stateVersion;
            guestRoomRef.current = hydratePublicSnapshotToRoomSnapshot(snap, Date.now(), 0);
          },
        },
      });

      try {
        await vi.advanceTimersByTimeAsync(700);
        expect(guestRoomRef.current?.lobby.phase).toBe('LOBBY');
        const lobbyRev = guestReceivedRev;

        // 1) Гость нажимает «Готов»
        client.sendPlayerReady(true);
        await vi.advanceTimersByTimeAsync(100);
        expect(participants[1]!.ready).toBe(true);
        expect(guestRoomRef.current?.lobby.participants.find((p) => p.role === 'GUEST')?.ready).toBe(true);

        // 2) Хост нажимает «Готов» и запускает Раунд 1 (3-5-2, Топ-5 мужских + Кумиры, PAC 75+)
        participants[0]!.ready = true;
        rev += 1;
        host.broadcastSnapshot(false);

        const pack = generateDraftPack(
          '3-5-2',
          { seed: 777, leagueFilter, paceFilter: { minPace: 75 } },
          realCards,
        );
        const hostWallNow = Date.now() + clockSkewMs;
        state = {
          ...createInitialDraftState({ settings, pack, seed: 777 }),
          clockAtMs: hostWallNow,
        };
        rev += 1;
        host.broadcastSnapshot(true);

        await vi.advanceTimersByTimeAsync(100);

        // Проверяем: гость мгновенно перешёл в Раунд 1, rev строго вырос, чанки уложились в <= 4.8 КБ
        expect(guestReceivedRev).toBeGreaterThan(lobbyRev);
        expect(guestRoomRef.current?.lobby.phase).toBe('DRAFTING');
        expect(guestRoomRef.current?.draft?.status).toBe('IN_PROGRESS');
        expect(guestRoomRef.current?.draft?.formation.id).toBe('3-5-2');
        expect(guestRoomRef.current?.draft?.rounds[0]?.cards).toHaveLength(30);

        // Проверяем: SNAPSHOT_META < 300 Б и каждый SNAPSHOT_CHUNK <= 4800 символов
        const metas = bus.sentEvents.filter((e) => e.event === 'SNAPSHOT_META');
        const chunks = bus.sentEvents.filter((e) => e.event === 'SNAPSHOT_CHUNK');
        expect(metas.length).toBeGreaterThan(0);
        expect(chunks.length).toBeGreaterThanOrEqual(3);
        for (const m of metas) {
          expect(Buffer.byteLength(JSON.stringify(m.payload), 'utf8')).toBeLessThan(300);
        }
        for (const c of chunks) {
          const p = c.payload as { payload: string };
          expect(p.payload.length).toBeLessThanOrEqual(CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS);
        }

        // Проверяем: таймер активного хода ровно 600_000 мс (никакого прыжка на ±120с!) и плавно тикает по монотонным часам
        const activeSide = guestRoomRef.current!.draft!.currentTurn!.side;
        const startRem = guestRoomRef.current!.draft!.players[activeSide].timeRemainingMs;
        expect(startRem).toBe(600_000);
        expect(computeMonotonicRemainingMs(startRem, 10_000, 15_000)).toBe(595_000);

        // Проверяем: хост записал переход фазы в лог (для online_sync.log) без утечки PIN
        expect(hostLogs.some((l) => l.includes('phase lobby -> in_progress'))).toBe(true);
        expect(hostLogs.join('\n')).not.toContain(PIN);
      } finally {
        await client.disconnect();
        await host.closeRoom();
      }
    },
  );

  it('восстанавливает стартовый Раунд 1 при потере чанка (REQUEST_CHUNKS), при полной потере первого перехода (burst/PING_PHASE) и шлёт CLIENT_DIAG при таймауте', async () => {
    vi.useFakeTimers();
    bus.reset();

    const pack = generateDraftPack('3-5-2', { seed: 909 }, realCards);
    let state: DraftState | null = null;
    let rev = 1;
    const guestRoomRef: { current: RoomSnapshot | null } = { current: null };
    const hostLogs: string[] = [];

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-1',
      hostBuildId: 'c777777',
      callbacks: {
        onLogLine: (line) => hostLogs.push(line),
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(state, {
            roomId: ROOM,
            hostBuildId: 'c777777',
            hostNow,
            stateVersion: rev,
            phase: state ? 'DRAFTING' : 'LOBBY',
          }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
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
      clientBuildId: 'c777777',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onSnapshot: (snap) => {
          guestRoomRef.current = hydratePublicSnapshotToRoomSnapshot(snap);
        },
      },
    });

    try {
      await vi.advanceTimersByTimeAsync(700);
      expect(guestRoomRef.current?.lobby.phase).toBe('LOBBY');

      // 1) Роняем чанк #1 при первом переходе lobby -> draft
      bus.dropChunkIndicesOnce.add(1);
      state = createInitialDraftState({
        settings: { ...DEFAULT_DRAFT_SETTINGS, formationId: '3-5-2', appMode: 'ONLINE' },
        pack,
        seed: 909,
      });
      rev += 1;
      host.broadcastSnapshot(true);

      // Сразу после первой рассылки гость ещё не собрал все чанки -> пока в LOBBY
      await vi.advanceTimersByTimeAsync(50);
      expect(guestRoomRef.current?.lobby.phase).toBe('LOBBY');

      // Через 650–750 мс переходный дубль +600мс / REQUEST_CHUNKS досылают недостающее -> гость переходит в DRAFTING!
      await vi.advanceTimersByTimeAsync(750);
      expect(guestRoomRef.current?.lobby.phase).toBe('DRAFTING');
      expect(guestRoomRef.current?.draft?.rounds[0]?.cards).toHaveLength(30);

      // 2) Ручная кнопка «↻ Синхронизировать» возвращает обратную связь Синхр. ОК
      const syncOkPromise = client.requestSyncWithFeedback(2500);
      await vi.advanceTimersByTimeAsync(250);
      const syncOk = await syncOkPromise;
      expect(syncOk.ok).toBe(true);
      expect(syncOk.phase).toBe('in_progress');
      expect(syncOk.rev).toBe(rev);

      // 3) При полной потере ответов от хоста ручная синхронизация отдаёт ошибку и шлёт CLIENT_DIAG в лог хоста
      bus.blockHostToClient = true;
      const syncFailPromise = client.requestSyncWithFeedback(1200);
      await vi.advanceTimersByTimeAsync(1300);
      const syncFail = await syncFailPromise;
      expect(syncFail.ok).toBe(false);
      expect(syncFail.error).toContain('Нет ответа от хоста');
      expect(hostLogs.some((line) => line.includes('[CLIENT_DIAG]') && line.includes('manual_sync_timeout'))).toBe(true);
      expect(hostLogs.join('\n')).not.toContain(PIN);

      // 4) Проверяем восстановление при полной потере ВСЕХ стартовых пакетов перехода через PING_PHASE (2.5с)
      bus.blockHostToClient = false;
      const client2RoomRef: { current: RoomSnapshot | null } = { current: null };
      bus.blockHostToClient = true;
      const client2 = new CloudClientTransport({
        config: testConfig,
        roomId: ROOM,
        role: 'player',
        clientId: 'guest-2',
        pin: PIN,
        playerName: 'Guest2',
        clientBuildId: 'c777777',
        callbacks: {
          onRoomClosed() {},
          onStatusChanged() {},
          onSnapshot: (snap) => {
            client2RoomRef.current = hydratePublicSnapshotToRoomSnapshot(snap);
          },
        },
      });
      try {
        // Первая попытка request_sync провалилась (канал до гостя был заблокирован)
        await vi.advanceTimersByTimeAsync(800);
        expect(client2RoomRef.current).toBeNull();
        // Связь восстановилась -> очередной PING_PHASE (2.5с) вытягивает Раунд 1 с хоста!
        bus.blockHostToClient = false;
        await vi.advanceTimersByTimeAsync(2_600);
        expect(bus.sentEvents.some((e) => e.event === 'PING_PHASE')).toBe(true);
        expect(client2RoomRef.current?.lobby.phase).toBe('DRAFTING');
        expect(client2RoomRef.current?.draft?.rounds[0]?.cards).toHaveLength(30);
      } finally {
        await client2.disconnect();
      }
    } finally {
      await client.disconnect();
      await host.closeRoom();
    }
  });

  it('защищает от бюджетного софтлока (2 PTS, все 1 PT разобраны): ход переходит сопернику по онлайну, бюджет уходит в 0, UNDO восстанавливает', async () => {
    vi.useFakeTimers();
    bus.reset();

    const pack = generateDraftPack('4-2-1-3', { seed: 2027 }, realCards);
    let state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationId: '4-2-1-3',
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        redStartingBudget: 2,
        blueStartingBudget: 90,
        startingBudget: 90,
        roundIntroMs: 0,
      },
      pack,
      seed: 2027,
    });

    // Проводим баны и убираем все 1 PT карты так, чтобы наступила очередь пика RED с 2 PTS и минимальной доступной картой 3 PTS
    const round0 = state.rounds[0]!;
    const onePtCards = round0.cards.filter((c) => c.tierCost === 1);
    const threePtCard = round0.cards.find((c) => c.tierCost === 3 && c.positions.includes('GK'))
      ?? round0.cards.find((c) => c.tierCost === 3)!;

    // Доводим до первого хода PICK для RED (переставляя ленту на PICK для RED и забанив все 1 PT карты)
    const bannedAllOnePt = onePtCards.map((c) => c.id);
    const pickTurnForRed = round0.turnTape.findIndex((s) => s.type === 'PICK' && s.side === 'RED');
    state = {
      ...state,
      currentStepIndex: pickTurnForRed,
      currentTurn: round0.turnTape[pickTurnForRed]!,
      rounds: state.rounds.map((r, idx) =>
        idx === 0 ? { ...r, bannedCardIds: bannedAllOnePt } : r,
      ),
      players: {
        ...state.players,
        RED: { ...state.players.RED, budget: 2 },
      },
    };

    const access = resolvePickAccess(state);
    expect(access?.targetSide).toBe('RED');
    expect(access?.actingSide).toBe('BLUE');
    expect(access?.forcedOpponentPickReason).toBe('insufficient_budget');

    let rev = 10;
    const guestRoomRef: { current: RoomSnapshot | null } = { current: null };

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'HostRed',
      hostClientId: 'host-red',
      hostBuildId: 'b999999',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(state, { roomId: ROOM, hostNow, stateVersion: rev, hostBuildId: 'b999999' }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction: ({ action }) => {
          const res = applyDraftAction(state, action, { isHost: false, actorSide: 'BLUE' }, Date.now());
          if (!res.ok) return res.message;
          state = res.state;
          rev += 1;
          host.broadcastSnapshot(true);
        },
      },
    });

    const guest = new CloudClientTransport({
      config: testConfig,
      roomId: ROOM,
      role: 'player',
      clientId: 'guest-blue',
      pin: PIN,
      playerName: 'GuestBlue',
      clientBuildId: 'b999999',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onSnapshot: (snap) => {
          guestRoomRef.current = hydratePublicSnapshotToRoomSnapshot(snap);
        },
      },
    });

    try {
      await vi.advanceTimersByTimeAsync(700);
      expect(guestRoomRef.current?.draft?.status).toBe('IN_PROGRESS');

      // Гость (BLUE) выбирает карту за 3 PTS для RED (у которого 2 PTS и все 1 PT разобраны)
      guest.sendPlayerAction({ type: 'PICK_CARD', cardId: threePtCard.id });
      await vi.advanceTimersByTimeAsync(200);

      // Карта попала в состав RED, бюджет RED стал 0 (не отрицательный!)
      const redCards = Object.values(state.players.RED.slots).filter(Boolean);
      expect(redCards.some((c) => c?.id === threePtCard.id)).toBe(true);
      expect(state.players.RED.budget).toBe(0);

      // UNDO хоста корректно возвращает 2 PTS и откатывает карту
      const undoRes = applyDraftAction(state, { type: 'UNDO' }, { isHost: true }, Date.now());
      expect(undoRes.ok).toBe(true);
      if (undoRes.ok) {
        expect(undoRes.state.players.RED.budget).toBe(2);
        expect(Object.values(undoRes.state.players.RED.slots).filter(Boolean)).toHaveLength(0);
      }
    } finally {
      await guest.disconnect();
      await host.closeRoom();
    }
  });

  it('не роняет сессию при socket closed: 1006, переподключается (1s -> 2s -> 4s), игнорирует CLOSED старого канала и авто-переключает отправку на HTTPS/REST', async () => {
    vi.useFakeTimers();
    bus.reset();
    bus.fireClosedOnRemove = true;

    const hostLogs: string[] = [];
    const hostStatuses: Array<{ status: string; error?: string }> = [];
    const clientStatuses: Array<{ status: string; error?: string }> = [];
    let guestReceivedRev = -1;
    let rev = 1;

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-1006',
      hostBuildId: 'b100600',
      callbacks: {
        onLogLine: (line) => hostLogs.push(line),
        onStatusChanged: (status, error) => hostStatuses.push({ status, error }),
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(null, {
            roomId: ROOM,
            hostNow,
            stateVersion: rev,
            hostBuildId: 'b100600',
          }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction() {},
      },
    });

    const client = new CloudClientTransport({
      config: testConfig,
      roomId: ROOM,
      role: 'player',
      clientId: 'guest-1006',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'b100600',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged: (status, error) => clientStatuses.push({ status, error }),
        onSnapshot: (snap) => {
          guestReceivedRev = snap.rev ?? snap.stateVersion;
        },
      },
    });

    try {
      expect(CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS).toBe(2_400);
      const hostCh1 = bus.channels[0]!;
      const clientCh1 = bus.channels[1]!;

      // 1) Клиент получает первый обрыв socket closed: 1006 ДО прихода снапшота -> НЕ уходит в ERROR и не показывает сырой "socket closed: 1006"!
      clientCh1.statusCallback?.('CHANNEL_ERROR', new Error('socket closed: 1006'));
      expect(clientStatuses.some((s) => s.status === 'ERROR')).toBe(false);
      expect(clientStatuses.some((s) => isRawSocketClosedError(s.error))).toBe(false);
      expect(client.getDiagnostics().transportMode).toBe('https_fallback');

      // 2) Хост получает socket closed: 1006 -> НЕ пробрасывает сырую ошибку, переключается на HTTPS/REST и переподключается ровно через 1000ms (без двойного CLOSED-реконнекта!)
      hostCh1.statusCallback?.('CHANNEL_ERROR', new Error('socket closed: 1006'));
      expect(hostStatuses.some((s) => isRawSocketClosedError(s.error))).toBe(false);
      expect(host.getDiagnostics().transportMode).toBe('https_fallback');
      expect(hostLogs.some((l) => l.includes('transport switched: WS -> HTTPS/REST'))).toBe(true);
      expect(hostLogs.some((l) => l.includes('scheduled in 1000ms'))).toBe(true);

      // Пока WS хоста отключён, broadcastSnapshot всё равно доставляет по HTTPS/REST (httpSend) без ожидания WS-таймаута!
      rev = 2;
      host.broadcastSnapshot(true);
      await vi.advanceTimersByTimeAsync(1_150);

      // Оба канала переподписались после 1000ms и не породили дублирующий CLOSED-реконнект
      expect(host.getDiagnostics().channelStatus).toBe('SUBSCRIBED');
      expect(host.getDiagnostics().transportMode).toBe('ws');
      expect(hostLogs.filter((l) => l.includes('host reconnect scheduled')).length).toBe(1);
      expect(client.getDiagnostics().channelStatus).toBe('SUBSCRIBED');
      expect(guestReceivedRev).toBeGreaterThanOrEqual(2);
    } finally {
      await client.disconnect();
      await host.closeRoom();
    }
  });

  it('последовательно отправляет чанки 2.4 КБ с pacing без burst и отменяет устаревший rev при новом обновлении', async () => {
    vi.useFakeTimers();
    bus.reset();

    const pack = generateDraftPack('3-5-2', { seed: 555 }, realCards);
    const state = createInitialDraftState({
      settings: { ...DEFAULT_DRAFT_SETTINGS, formationId: '3-5-2', appMode: 'ONLINE' },
      pack,
      seed: 555,
    });
    let rev = 10;
    let guestReceivedRev = -1;
    let guestCardsCount = 0;

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-paced',
      hostBuildId: 'b777777',
      chunkPacingMs: 40,
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(state, { roomId: ROOM, hostNow, stateVersion: rev, hostBuildId: 'b777777' }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction() {},
      },
    });

    const client = new CloudClientTransport({
      config: testConfig,
      roomId: ROOM,
      role: 'player',
      clientId: 'guest-paced',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'b777777',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onSnapshot: (snap) => {
          guestReceivedRev = snap.rev ?? snap.stateVersion;
          guestCardsCount = snap.draft?.rounds[0]?.cards.length ?? 0;
        },
      },
    });

    try {
      // На t=0 ушёл только chunk #0 (нет параллельного burst всех чанков сразу!)
      const rev10InitialChunks = bus.sentEvents.filter(
        (e) => e.event === 'SNAPSHOT_CHUNK' && (e.payload as { rev?: number }).rev === 10,
      );
      expect(rev10InitialChunks.length).toBeLessThanOrEqual(1);

      // До завершения rev=10 приходит новый rev=11 -> старый rev=10 отменяется, а rev=11 собирается целиком после pacing
      rev = 11;
      host.broadcastSnapshot(true);
      await vi.advanceTimersByTimeAsync(600);

      expect(guestReceivedRev).toBe(11);
      expect(guestCardsCount).toBe(30);
    } finally {
      await client.disconnect();
      await host.closeRoom();
    }
  });
});
