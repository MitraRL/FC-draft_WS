import fs from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLOUD_DB_ACTION_POLL_MS,
  CLOUD_DB_POLL_FALLBACK_MS,
  CLOUD_DB_POLL_HEALTHY_MS,
  CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS,
  CLOUD_WS_CONNECT_TIMEOUT_MS,
  CloudClientTransport,
  CloudHostTransport,
  buildCloudInviteUrls,
  isRawSocketClosedError,
  parseCloudUrlParams,
} from '../shared/cloudRealtime';
import {
  CACHE_RELOAD_STORAGE_KEY,
  buildVersionedReloadUrl,
  checkAndAutoReloadIfOutdated,
} from '../src/utils/cacheBust';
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
import type { DraftCard, DraftState, RoomSnapshot } from '../shared/types';

interface MockChannelRecord {
  id: number;
  name: string;
  listeners: Map<string, (payload: unknown) => void>;
  statusCallback?: (status: string, err?: Error) => void;
  removed: boolean;
}

interface MockRoomRow {
  room_code: string;
  rev: number;
  phase: string;
  host_build_id?: string | null;
  snapshot: unknown;
  updated_at?: string;
}

interface MockActionRow {
  id: number;
  room_code: string;
  action_id: string;
  sender_role: string;
  payload: Record<string, unknown>;
  created_at: string;
}

const mockEnv = vi.hoisted(() => ({
  nextChannelId: 1,
  channels: [] as MockChannelRecord[],
  removeChannelCalls: 0,
  autoSubscribe: true,
  wsBlockedForClient: false,
  dropChunksExceptZero: false,
  missingTablesMode: false,
  nextActionRowId: 1,
  rooms: new Map<string, MockRoomRow>(),
  actions: [] as MockActionRow[],
  actionIdSet: new Set<string>(),
  dbCalls: [] as Array<{ table: string; op: string; columns?: string }>,
  reset() {
    this.nextChannelId = 1;
    this.channels = [];
    this.removeChannelCalls = 0;
    this.autoSubscribe = true;
    this.wsBlockedForClient = false;
    this.dropChunksExceptZero = false;
    this.missingTablesMode = false;
    this.nextActionRowId = 1;
    this.rooms = new Map();
    this.actions = [];
    this.actionIdSet = new Set();
    this.dbCalls = [];
  },
  deliverWs(sender: MockChannelRecord, event: string, payload: unknown) {
    if (this.wsBlockedForClient) {
      // Эмулируем потерю чанков [1,2,3...] и обрыв WS при доставке клиенту
      if (event === 'SNAPSHOT_CHUNK') {
        const idx = (payload as { index?: number } | undefined)?.index;
        if (this.dropChunksExceptZero && idx === 0) {
          // Пропускаем только 0-й чанк, остальные [1,2,3...] теряем
        } else {
          return;
        }
      } else if (event !== 'SNAPSHOT_META') {
        return;
      }
    }
    const wire = JSON.parse(JSON.stringify(payload));
    for (const ch of this.channels) {
      if (ch.removed || ch.id === sender.id || ch.name !== sender.name) continue;
      ch.listeners.get(event)?.({ payload: wire });
    }
  },
}));

vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    realtime: { disconnect() {} },
    removeChannel: async (ch: { __rec?: MockChannelRecord }) => {
      mockEnv.removeChannelCalls += 1;
      if (ch?.__rec) ch.__rec.removed = true;
    },
    channel: (name: string) => {
      const rec: MockChannelRecord = {
        id: mockEnv.nextChannelId++,
        name,
        listeners: new Map(),
        removed: false,
      };
      mockEnv.channels.push(rec);
      const api = {
        __rec: rec,
        on(_kind: string, filter: { event: string }, cb: (payload: unknown) => void) {
          rec.listeners.set(filter.event, cb);
          return api;
        },
        subscribe(cb: (status: string, err?: Error) => void) {
          rec.statusCallback = cb;
          if (mockEnv.autoSubscribe) {
            cb('SUBSCRIBED');
          }
          return api;
        },
        track: async () => 'ok',
        untrack: async () => 'ok',
        presenceState: () => ({}),
        async send(message: { event: string; payload: unknown }) {
          if (mockEnv.wsBlockedForClient && rec.id > 1) {
            return 'timed out';
          }
          mockEnv.deliverWs(rec, message.event, message.payload);
          return 'ok';
        },
      };
      return api;
    },
    from: (table: string) => {
      const missingErr = () => ({
        data: null,
        error: { code: '42P01', message: `relation "public.${table}" does not exist` },
      });

      if (table === 'draft_rooms') {
        return {
          upsert: async (row: MockRoomRow) => {
            mockEnv.dbCalls.push({ table, op: 'upsert' });
            if (mockEnv.missingTablesMode) return missingErr();
            mockEnv.rooms.set(row.room_code, JSON.parse(JSON.stringify(row)));
            return { data: [row], error: null };
          },
          select: (columns: string) => ({
            eq: (_col: string, val: string) => ({
              maybeSingle: async () => {
                mockEnv.dbCalls.push({ table, op: 'select', columns });
                if (mockEnv.missingTablesMode) return missingErr();
                const found = mockEnv.rooms.get(val) ?? null;
                if (!found) return { data: null, error: null };
                if (columns.trim() === 'rev, phase') {
                  return { data: { rev: found.rev, phase: found.phase }, error: null };
                }
                return { data: JSON.parse(JSON.stringify(found)), error: null };
              },
            }),
          }),
          delete: () => ({
            eq: async (_col: string, val: string) => {
              mockEnv.dbCalls.push({ table, op: 'delete' });
              if (mockEnv.missingTablesMode) return missingErr();
              mockEnv.rooms.delete(val);
              return { data: null, error: null };
            },
          }),
        };
      }

      if (table === 'draft_actions') {
        return {
          insert: async (row: Omit<MockActionRow, 'id' | 'created_at'>) => {
            mockEnv.dbCalls.push({ table, op: 'insert' });
            if (mockEnv.missingTablesMode) return missingErr();
            if (mockEnv.actionIdSet.has(row.action_id)) {
              return {
                data: null,
                error: { code: '23505', message: 'duplicate key value violates unique constraint "draft_actions_action_id_key"' },
              };
            }
            mockEnv.actionIdSet.add(row.action_id);
            const saved: MockActionRow = {
              ...JSON.parse(JSON.stringify(row)),
              id: mockEnv.nextActionRowId++,
              created_at: new Date().toISOString(),
            };
            mockEnv.actions.push(saved);
            return { data: [saved], error: null };
          },
          select: (columns: string) => ({
            eq: (_col: string, roomCode: string) => ({
              gt: (_idCol: string, afterId: number) => ({
                order: async () => {
                  mockEnv.dbCalls.push({ table, op: 'select', columns });
                  if (mockEnv.missingTablesMode) return missingErr();
                  const rows = mockEnv.actions
                    .filter((a) => a.room_code === roomCode && a.id > afterId)
                    .sort((a, b) => a.id - b.id);
                  return { data: JSON.parse(JSON.stringify(rows)), error: null };
                },
              }),
            }),
          }),
          delete: () => ({
            eq: async (_col: string, roomCode: string) => {
              mockEnv.dbCalls.push({ table, op: 'delete' });
              if (mockEnv.missingTablesMode) return missingErr();
              mockEnv.actions = mockEnv.actions.filter((a) => a.room_code !== roomCode);
              return { data: null, error: null };
            },
          }),
        };
      }

      return {};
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

const ROOM = 'HTTPS550';
const PIN = 'PinHttpsFallback99';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  mockEnv.reset();
});

describe('Двусторонний HTTPS-транспорт (draft_rooms / draft_actions) и фиксы гонки WebSocket', () => {
  it('проходит полный цикл игры при мёртвом WebSocket (1006 + потеря чанков [1,2,3]): HTTPS rev=55 → 30/30 карт → BAN через draft_actions → дедупликация → rev=56', async () => {
    vi.useFakeTimers();
    mockEnv.reset();

    expect(CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS).toBeLessThanOrEqual(2_400);

    const pack = generateDraftPack('3-5-2', { seed: 2027 }, realCards);
    let state: DraftState = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationId: '3-5-2',
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        redName: 'МИТРА',
        blueName: 'фав',
        roundIntroMs: 0,
      },
      pack,
      seed: 2027,
    });
    // Делаем активным ход Синего (гостя) для проверки хода через draft_actions
    const blueBanIdx = state.rounds[0]!.turnTape.findIndex((s) => s.type === 'BAN' && s.side === 'BLUE');
    state = {
      ...state,
      currentStepIndex: blueBanIdx,
      currentTurn: state.rounds[0]!.turnTape[blueBanIdx]!,
    };
    let rev = 55;
    let hostApplyCount = 0;

    const participants = [
      { role: 'HOST' as const, name: 'МИТРА', side: 'RED' as const, ready: true, connected: true },
      { role: 'GUEST' as const, name: 'фав', side: 'BLUE' as const, ready: true, connected: true },
    ];

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'МИТРА',
      hostClientId: 'host-1',
      hostBuildId: 'b555555',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(state, {
            roomId: ROOM,
            hostBuildId: 'b555555',
            hostNow,
            stateVersion: rev,
            phase: 'DRAFTING',
            lobby: {
              hostSide: 'RED',
              hostName: 'МИТРА',
              guestName: 'фав',
              participants,
              settings: state.settings,
              formationId: '3-5-2',
              controlMode: 'PLAYERS',
            },
          }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction: ({ action }) => {
          hostApplyCount += 1;
          const res = applyDraftAction(
            state,
            action,
            { isHost: false, actorSide: 'BLUE' },
            Date.now(),
          );
          if (!res.ok) return res.message;
          state = res.state;
          rev += 1;
          host.broadcastSnapshot(true);
        },
      },
    });

    // Хост уже опубликовал rev=55 (phase: in_progress, 30 карт) в draft_rooms по HTTPS
    await vi.advanceTimersByTimeAsync(10);
    expect(mockEnv.rooms.get(ROOM)?.rev).toBe(55);
    expect(mockEnv.rooms.get(ROOM)?.phase).toBe('in_progress');
    expect(host.getDiagnostics().lastDbSyncRev).toBe(55);

    // Теперь включаем полный отвал WS для гостя: чанки [1,2,3...] теряются + socket closed: 1006!
    mockEnv.autoSubscribe = false;
    mockEnv.wsBlockedForClient = true;
    mockEnv.dropChunksExceptZero = true;

    const guestRoomRef: { current: RoomSnapshot | null } = { current: null };
    let guestPending = false;
    const clientStatuses: Array<{ status: string; error?: string }> = [];

    const guest = new CloudClientTransport({
      config: testConfig,
      roomId: ROOM,
      role: 'player',
      clientId: 'guest-1',
      pin: PIN,
      playerName: 'фав',
      clientBuildId: 'b555555',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged: (status, error) => clientStatuses.push({ status, error }),
        onPending: (p) => {
          guestPending = p;
        },
        onSnapshot: (snap) => {
          guestRoomRef.current = hydratePublicSnapshotToRoomSnapshot(snap);
        },
      },
    });

    try {
      const guestChannel = mockEnv.channels[1]!;
      // Эмулируем приход SNAPSHOT_META + только 0-го чанка и обрыв WebSocket с кодом 1006!
      host.broadcastSnapshot(true);
      guestChannel.statusCallback?.('CHANNEL_ERROR', new Error('socket closed: 1006'));

      await vi.advanceTimersByTimeAsync(50);

      // Гость НЕ упал в ERROR / socket closed: 1006, перешёл в https_fallback и сразу получил rev=55 с 30/30 карт!
      expect(clientStatuses.some((s) => s.status === 'ERROR')).toBe(false);
      expect(clientStatuses.some((s) => isRawSocketClosedError(s.error))).toBe(false);
      expect(guest.getDiagnostics().transportMode).toBe('https_fallback');
      expect(guest.getDiagnostics().lastDbSyncRev).toBe(55);
      expect(guest.getDiagnostics().lastDbError).toBeNull();
      expect(guestRoomRef.current?.lobby.phase).toBe('DRAFTING');
      expect(guestRoomRef.current?.draft?.status).toBe('IN_PROGRESS');
      expect(guestRoomRef.current?.draft?.rounds[0]?.cards).toHaveLength(30);

      // Гость отправляет BAN карты при полностью мёртвом WebSocket -> попадает в draft_actions
      const targetCardId = guestRoomRef.current!.draft!.rounds[0]!.cards[0]!.id;
      guest.sendPlayerAction({ type: 'BAN_CARD', cardId: targetCardId });
      expect(guestPending).toBe(true);

      await vi.advanceTimersByTimeAsync(10);
      const insertedAction = mockEnv.actions.find(
        (row) => row.room_code === ROOM && row.payload.event === 'player_action',
      );
      expect(insertedAction).toBeDefined();

      // Эмулируем повторную вставку того же action_id (уникальность 23505) и повторную доставку в хост -> должно примениться ровно 1 раз!
      const dupActionRow: MockActionRow = {
        ...JSON.parse(JSON.stringify(insertedAction)),
        id: mockEnv.nextActionRowId++,
      };
      mockEnv.actions.push(dupActionRow);

      // Через 600ms хост забирает действие из draft_actions, применяет ровно 1 раз и публикует rev=56 в draft_rooms
      await vi.advanceTimersByTimeAsync(CLOUD_DB_ACTION_POLL_MS + 50);
      expect(hostApplyCount).toBe(1);
      expect(rev).toBe(56);
      expect(state.rounds[0]!.bannedCardIds).toEqual([targetCardId]);
      expect(mockEnv.rooms.get(ROOM)?.rev).toBe(56);

      // Через <= 800ms гость на HTTPS-поллинге забирает rev=56 из draft_rooms и снимает pending!
      await vi.advanceTimersByTimeAsync(CLOUD_DB_POLL_FALLBACK_MS + 50);
      expect(guestPending).toBe(false);
      expect(guest.getDiagnostics().lastSnapshotRev).toBe(56);
      expect(guest.getDiagnostics().lastDbSyncRev).toBe(56);
      expect(guestRoomRef.current?.draft?.rounds[0]?.bannedCardIds).toEqual([targetCardId]);

      // Кнопка «Синхронизировать» также отвечает ОК по HTTPS при мёртвом WS
      const syncFeedback = await guest.requestSyncWithFeedback(1500);
      expect(syncFeedback.ok).toBe(true);
      expect(syncFeedback.rev).toBe(56);
      expect(syncFeedback.phase).toBe('in_progress');
    } finally {
      await guest.disconnect();
      await host.closeRoom();
      // Хост очистил свои строки в draft_rooms и draft_actions при выходе
      expect(mockEnv.rooms.has(ROOM)).toBe(false);
      expect(mockEnv.actions.filter((a) => a.room_code === ROOM)).toHaveLength(0);
    }
  });

  it('отменяет запланированный reconnectTimer при гонке CLOSED → +64ms SUBSCRIBED (не рвёт восстановившийся канал)', async () => {
    vi.useFakeTimers();
    mockEnv.reset();

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-race',
      hostBuildId: 'b111111',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(null, { roomId: ROOM, hostNow, stateVersion: 1 }),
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
      clientId: 'guest-race',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'b111111',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onSnapshot() {},
      },
    });

    try {
      const hostCh = mockEnv.channels[0]!;
      const clientCh = mockEnv.channels[1]!;
      const initialChannelsCount = mockEnv.channels.length;
      const initialRemoves = mockEnv.removeChannelCalls;

      // Эмулируем точную гонку из лога: CLOSED -> планируется реконнект -> через 64мс канал сам возвращается в SUBSCRIBED
      clientCh.statusCallback?.('CLOSED');
      hostCh.statusCallback?.('CLOSED');
      await vi.advanceTimersByTimeAsync(64);
      clientCh.statusCallback?.('SUBSCRIBED');
      hostCh.statusCallback?.('SUBSCRIBED');

      // Ждём дольше максимального таймера реконнекта (5000ms) -> старые таймеры обязаны быть отменены!
      await vi.advanceTimersByTimeAsync(5_000);
      expect(mockEnv.removeChannelCalls).toBe(initialRemoves);
      expect(mockEnv.channels.length).toBe(initialChannelsCount);
      expect(client.getDiagnostics().channelStatus).toBe('SUBSCRIBED');
      expect(client.getDiagnostics().transportMode).toBe('ws');
      expect(host.getDiagnostics().channelStatus).toBe('SUBSCRIBED');
      expect(host.getDiagnostics().transportMode).toBe('ws');
    } finally {
      await client.disconnect();
      await host.closeRoom();
    }
  });

  it('не падает при отсутствии таблиц (42P01 → httpsFallback: unavailable) и делает только лёгкий select(rev, phase) при здоровом WS', async () => {
    vi.useFakeTimers();
    mockEnv.reset();

    // 1) Лёгкий фоновый опрос при здоровом WS
    const host1 = new CloudHostTransport({
      config: testConfig,
      roomId: ROOM,
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-ok',
      hostBuildId: 'b222222',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(null, { roomId: ROOM, hostNow, stateVersion: 10 }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction() {},
      },
    });
    const client1 = new CloudClientTransport({
      config: testConfig,
      roomId: ROOM,
      role: 'player',
      clientId: 'guest-ok',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'b222222',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onSnapshot() {},
      },
    });

    try {
      await vi.advanceTimersByTimeAsync(100);
      mockEnv.dbCalls = [];
      // При здоровом WS через 2.5с уходит только лёгкий select('rev, phase') без скачивания полного snapshot ('*')
      await vi.advanceTimersByTimeAsync(CLOUD_DB_POLL_HEALTHY_MS + 50);
      const roomSelects = mockEnv.dbCalls.filter((c) => c.table === 'draft_rooms' && c.op === 'select');
      expect(roomSelects.length).toBeGreaterThanOrEqual(1);
      expect(roomSelects.every((c) => c.columns === 'rev, phase')).toBe(true);
    } finally {
      await client1.disconnect();
      await host1.closeRoom();
    }

    // 2) Отсутствующие таблицы (42P01) -> graceful degradation без исключений + продолжение работы по WS
    mockEnv.reset();
    mockEnv.missingTablesMode = true;

    let receivedViaWs = -1;
    const host2 = new CloudHostTransport({
      config: testConfig,
      roomId: 'NOTBL123',
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-notbl',
      hostBuildId: 'b222222',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(null, { roomId: 'NOTBL123', hostNow, stateVersion: 3 }),
        onPresenceChanged() {},
        onPlayerJoin() {},
        onPlayerReady() {},
        onPlayerAction() {},
      },
    });
    const client2 = new CloudClientTransport({
      config: testConfig,
      roomId: 'NOTBL123',
      role: 'player',
      clientId: 'guest-notbl',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'b222222',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged() {},
        onSnapshot: (snap) => {
          receivedViaWs = snap.rev ?? snap.stateVersion;
        },
      },
    });

    try {
      await vi.advanceTimersByTimeAsync(800);
      expect(host2.getDiagnostics().lastDbError).toBe('httpsFallback: unavailable');
      expect(client2.getDiagnostics().lastDbError).toBe('httpsFallback: unavailable');
      expect(receivedViaWs).toBe(3);
    } finally {
      await client2.disconnect();
      await host2.closeRoom();
    }
  });

  it('проходит полный цикл вход (< 500ms) → Готов → Вето → Раунд 1 → бан/пик при полностью висящем/мёртвом WebSocket (без 1006 и без F5)', async () => {
    vi.useFakeTimers();
    mockEnv.reset();
    // WebSocket полностью молчит / не подключается (завис в JOINING) у обеих сторон!
    mockEnv.autoSubscribe = false;
    mockEnv.wsBlockedForClient = true;

    const settings = {
      ...DEFAULT_DRAFT_SETTINGS,
      formationId: '3-5-2' as const,
      formationSelectionMode: 'veto' as const,
      formationVetoPoolSize: 3,
      formationVetoFirstBan: 'BLUE' as const,
      appMode: 'ONLINE' as const,
      initialControlMode: 'PLAYERS' as const,
      redName: 'Host',
      blueName: 'Guest',
      roundIntroMs: 0,
    };
    const participants = [
      { role: 'HOST' as const, name: 'Host', side: 'RED' as const, ready: true, connected: true },
    ] as Array<{ role: 'HOST' | 'GUEST'; name: string; side: 'RED' | 'BLUE'; ready: boolean; connected: boolean }>;

    let state: DraftState | null = null;
    let rev = 1;
    let readyCount = 0;
    let actionCount = 0;

    const host = new CloudHostTransport({
      config: testConfig,
      roomId: 'FLOW1234',
      playerPin: PIN,
      hostName: 'Host',
      hostClientId: 'host-flow',
      hostBuildId: 'c999999',
      callbacks: {
        buildSnapshot: (hostNow) =>
          buildPublicDraftSnapshot(state, {
            roomId: 'FLOW1234',
            hostBuildId: 'c999999',
            hostNow,
            stateVersion: rev,
            phase: state ? 'DRAFTING' : 'LOBBY',
            lobby: {
              hostSide: 'RED',
              hostName: 'Host',
              guestName: participants.find((p) => p.role === 'GUEST')?.name ?? null,
              participants,
              settings,
              formationId: state?.formation.id ?? '3-5-2',
              controlMode: 'PLAYERS',
            },
          }),
        onPresenceChanged() {},
        onPlayerJoin: ({ name }) => {
          if (!participants.some((p) => p.role === 'GUEST')) {
            participants.push({ role: 'GUEST', name, side: 'BLUE', ready: false, connected: true });
            rev += 1;
            host.broadcastSnapshot(true);
          }
        },
        onPlayerReady: ({ ready }) => {
          readyCount += 1;
          const guest = participants.find((p) => p.role === 'GUEST')!;
          guest.ready = ready;
          // Автостарт в фазу вето (formation_veto), как только оба готовы
          if (ready) {
            state = createInitialDraftState({ settings, sourceCards: realCards, seed: 303 });
          }
          rev += 1;
          host.broadcastSnapshot(true);
        },
        onPlayerAction: ({ action }) => {
          actionCount += 1;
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

    // Сразу при создании комнаты (t = 0ms, без WS SUBSCRIBED!) таблица draft_rooms уже заполнена rev=1
    await vi.advanceTimersByTimeAsync(10);
    expect(mockEnv.rooms.get('FLOW1234')?.rev).toBe(1);
    expect(mockEnv.rooms.get('FLOW1234')?.phase).toBe('lobby');

    const guestRoomRef: { current: RoomSnapshot | null } = { current: null };
    const guestStatuses: Array<{ status: string; error?: string }> = [];
    const guest = new CloudClientTransport({
      config: testConfig,
      roomId: 'FLOW1234',
      role: 'player',
      clientId: 'guest-flow',
      pin: PIN,
      playerName: 'Guest',
      clientBuildId: 'c999999',
      callbacks: {
        onRoomClosed() {},
        onStatusChanged: (status, error) => guestStatuses.push({ status, error }),
        onSnapshot: (snap) => {
          guestRoomRef.current = hydratePublicSnapshotToRoomSnapshot(snap);
        },
      },
    });

    try {
      // 1) Мгновенный HTTPS-first вход (< 500ms, не дожидаясь WS!)
      await vi.advanceTimersByTimeAsync(50);
      expect(guestRoomRef.current?.lobby.phase).toBe('LOBBY');
      expect(guest.getDiagnostics().lastDbSyncRev).toBe(1);

      // 2) WS висит в JOINING > 2.5с -> тихий автопереход в https_fallback без красных ошибок!
      await vi.advanceTimersByTimeAsync(CLOUD_WS_CONNECT_TIMEOUT_MS + 50);
      expect(guest.getDiagnostics().transportMode).toBe('https_fallback');
      expect(guestStatuses.some((s) => s.status === 'ERROR')).toBe(false);

      // 3) Вход игрока + «Готов» через draft_actions -> хост запускает вето (formation_veto)
      guest.sendPlayerJoin('Guest');
      await vi.advanceTimersByTimeAsync(CLOUD_DB_ACTION_POLL_MS + 50);
      guest.sendPlayerReady(true);
      await vi.advanceTimersByTimeAsync(CLOUD_DB_ACTION_POLL_MS + CLOUD_DB_POLL_FALLBACK_MS + 100);
      expect(readyCount).toBe(1);
      expect(guestRoomRef.current?.draft?.status).toBe('FORMATION_VETO');

      // 4) Гость банит схему в вето через draft_actions -> хост банит 2-ю -> старт Раунда 1 (30/30 карт)
      const vetoPool = guestRoomRef.current!.draft!.formationVeto!.pool;
      guest.sendPlayerAction({ type: 'BAN_FORMATION', formationId: vetoPool[0]! });
      await vi.advanceTimersByTimeAsync(CLOUD_DB_ACTION_POLL_MS + CLOUD_DB_POLL_FALLBACK_MS + 100);
      expect(actionCount).toBe(1);
      expect(state!.formationVeto!.bans).toHaveLength(1);

      const hostBan = applyDraftAction(
        state!,
        { type: 'BAN_FORMATION', formationId: vetoPool[1]! },
        { isHost: true, actorSide: 'RED' },
        Date.now(),
        { sourceCards: realCards },
      );
      expect(hostBan.ok).toBe(true);
      state = hostBan.ok ? hostBan.state : state;
      const startDraft = applyDraftAction(
        state!,
        { type: 'START_DRAFT_AFTER_VETO' },
        { isHost: true, actorSide: 'RED' },
        Date.now(),
        { sourceCards: realCards },
      );
      expect(startDraft.ok).toBe(true);
      state = startDraft.ok ? startDraft.state : state;
      // Переводим ход на BLUE (гость) для проверки бана в Раунде 1 по HTTPS
      const blueTurnIdx = state!.rounds[0]!.turnTape.findIndex((s) => s.type === 'BAN' && s.side === 'BLUE');
      state = {
        ...state!,
        currentStepIndex: blueTurnIdx,
        currentTurn: state!.rounds[0]!.turnTape[blueTurnIdx]!,
      };
      rev += 1;
      host.broadcastSnapshot(true);

      await vi.advanceTimersByTimeAsync(CLOUD_DB_POLL_FALLBACK_MS + 100);
      expect(guestRoomRef.current?.draft?.status).toBe('IN_PROGRESS');
      expect(guestRoomRef.current?.draft?.rounds[0]?.cards).toHaveLength(30);

      // 5) Бан карты в Раунде 1 через draft_actions -> доска обновилась у гостя без F5
      const cardToBan = guestRoomRef.current!.draft!.rounds[0]!.cards[0]!.id;
      guest.sendPlayerAction({ type: 'BAN_CARD', cardId: cardToBan });
      await vi.advanceTimersByTimeAsync(CLOUD_DB_ACTION_POLL_MS + CLOUD_DB_POLL_FALLBACK_MS + 100);
      expect(actionCount).toBe(2);
      expect(guestRoomRef.current?.draft?.rounds[0]?.bannedCardIds).toContain(cardToBan);
      expect(guestStatuses.some((s) => s.status === 'ERROR')).toBe(false);
    } finally {
      await guest.disconnect();
      await host.closeRoom();
    }
  });

  it('автосброс кэша GitHub Pages: добавляет &v=<buildId> в ссылки, однократно перезагружает устаревшего клиента и защищает от цикла через sessionStorage', async () => {
    // 1) Ссылки содержат &v=<buildId>, а парсер URL корректно извлекает room/pin/watch
    const links = buildCloudInviteUrls('https://mitrarl.github.io/FC-draft_WS/', 'ABCD1234', 'SecretPin999', 'a1b2c3d');
    expect(links.playerUrl).toBe('https://mitrarl.github.io/FC-draft_WS/?room=ABCD1234&pin=SecretPin999&v=a1b2c3d');
    expect(links.spectatorUrl).toBe('https://mitrarl.github.io/FC-draft_WS/?watch=ABCD1234&v=a1b2c3d');
    expect(parseCloudUrlParams(new URL(links.playerUrl).search)).toEqual({
      role: 'player',
      roomId: 'ABCD1234',
      pin: 'SecretPin999',
    });
    expect(parseCloudUrlParams(new URL(links.spectatorUrl).search)).toEqual({
      role: 'spectator',
      roomId: 'ABCD1234',
    });
    expect(
      buildVersionedReloadUrl('https://mitrarl.github.io/FC-draft_WS/?room=ABCD1234&pin=SecretPin999&v=old0000', 'new9999'),
    ).toBe('https://mitrarl.github.io/FC-draft_WS/?room=ABCD1234&pin=SecretPin999&v=new9999');

    // 2) Устаревший клиент (old0000) при version.json=new9999 делает ровно 1 replace() и НЕ уходит в цикл благодаря sessionStorage
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    const replaceMock = vi.fn();
    const locationObj = {
      href: 'https://mitrarl.github.io/FC-draft_WS/?room=ABCD1234&pin=SecretPin999',
      replace: replaceMock,
    };
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ buildId: 'new9999' }),
    })) as unknown as typeof fetch;

    const first = await checkAndAutoReloadIfOutdated({
      currentBuildId: 'old0000',
      fetchImpl: fetchMock,
      locationObj,
      storage,
      isElectron: false,
    });
    expect(first.reloaded).toBe(true);
    expect(first.serverBuildId).toBe('new9999');
    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(replaceMock).toHaveBeenCalledWith(
      'https://mitrarl.github.io/FC-draft_WS/?room=ABCD1234&pin=SecretPin999&v=new9999',
    );
    expect(store.get(CACHE_RELOAD_STORAGE_KEY)).toBe('new9999');

    // Повторная проверка для того же serverBuildId -> заблокирована sessionStorage (0 повторных перезагрузок!)
    const second = await checkAndAutoReloadIfOutdated({
      currentBuildId: 'old0000',
      fetchImpl: fetchMock,
      locationObj,
      storage,
      isElectron: false,
    });
    expect(second.reloaded).toBe(false);
    expect(second.skippedReason).toBe('already_reloaded');
    expect(replaceMock).toHaveBeenCalledTimes(1);

    // Актуальный клиент (new9999 === new9999) -> перезагрузка не нужна
    const upToDate = await checkAndAutoReloadIfOutdated({
      currentBuildId: 'new9999',
      fetchImpl: fetchMock,
      locationObj,
      storage,
      isElectron: false,
    });
    expect(upToDate.reloaded).toBe(false);
    expect(upToDate.skippedReason).toBe('up_to_date');
  });
});
