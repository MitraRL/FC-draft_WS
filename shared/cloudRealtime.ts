import {
  createClient,
  type RealtimeChannel,
  type RealtimePresenceState,
  type SupabaseClient,
} from '@supabase/supabase-js';
import { FORMATIONS } from './formations';
import type { PublicDraftSnapshot, PublicEventToast } from './publicSnapshot';
import type {
  CloudConnectionTestResult,
  CloudOnlineConfig,
  CloudRoomLinks,
  DraftAction,
  FormationId,
} from './types';

export const CLOUD_CHANNEL_PREFIX = 'fc27-draft:';
export const CLOUD_HEARTBEAT_INTERVAL_MS = 10_000;
export const CLOUD_SYNC_DEBOUNCE_MS = 150;
export const CLOUD_SYNC_JITTER_MIN_MS = 100;
export const CLOUD_SYNC_JITTER_MAX_MS = 600;

const SAFE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SAFE_PIN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

/** Разрешённые игровые действия гостя (пауза, undo/redo, настройки и таймер строго запрещены) */
export type GuestAllowedDraftAction = Extract<
  DraftAction,
  | { type: 'BAN_FORMATION' }
  | { type: 'BAN_CARD' }
  | { type: 'PICK_CARD' }
  | { type: 'SELECT_SLOT' }
  | { type: 'CANCEL_SLOT_SELECTION' }
  | { type: 'SWAP_SLOTS' }
  | { type: 'OPEN_PANDORA' }
>;

const GUEST_ALLOWED_ACTION_TYPES = new Set<string>([
  'BAN_FORMATION',
  'BAN_CARD',
  'PICK_CARD',
  'SELECT_SLOT',
  'CANCEL_SLOT_SELECTION',
  'SWAP_SLOTS',
  'OPEN_PANDORA',
]);

export type CloudPresenceRole = 'host' | 'player' | 'spectator';

export interface CloudPresencePayload {
  role: CloudPresenceRole;
  name?: string;
  clientId?: string;
  joinedAt: number;
}

export interface CloudPresenceSummary {
  hostOnline: boolean;
  playerOnline: boolean;
  playerName: string | null;
  spectatorCount: number;
}

export interface CloudPlayerJoinMessage {
  pin: string;
  clientId: string;
  name: string;
}

export interface CloudPlayerReadyMessage {
  pin: string;
  clientId: string;
  ready: boolean;
}

export interface CloudPlayerActionMessage {
  pin: string;
  clientId: string;
  action: DraftAction;
}

export interface CloudRequestSyncMessage {
  role: 'player' | 'spectator';
  lastVersion?: number;
}

export type ParsedCloudUrlRole =
  | { role: 'player'; roomId: string; pin: string }
  | { role: 'spectator'; roomId: string }
  | { role: 'none' };

export type GuestCommandAuthResult<TPayload> =
  | { ok: true; payload: TPayload }
  | {
      ok: false;
      error: 'MISSING_PIN' | 'INVALID_PIN' | 'FORBIDDEN_HOST_COMMAND' | 'INVALID_PAYLOAD';
    };

function fillRandomBytes(buffer: Uint8Array): Uint8Array {
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    return globalThis.crypto.getRandomValues(buffer);
  }
  for (let i = 0; i < buffer.length; i += 1) {
    buffer[i] = Math.floor(Math.random() * 256);
  }
  return buffer;
}

function randomCharsFromAlphabet(length: number, alphabet: string): string {
  const bytes = fillRandomBytes(new Uint8Array(length));
  let result = '';
  for (let i = 0; i < length; i += 1) {
    result += alphabet[bytes[i]! % alphabet.length];
  }
  return result;
}

/** Генерирует публичный код комнаты (8 символов) для канала `fc27-draft:<roomId>` */
export function generateCloudRoomId(length = 8): string {
  return randomCharsFromAlphabet(length, SAFE_CODE_ALPHABET);
}

/** Генерирует секретный токен соперника (12 символов) — никогда не отправляется в снапшотах */
export function generateCloudPlayerPin(length = 12): string {
  return randomCharsFromAlphabet(length, SAFE_PIN_ALPHABET);
}

/** Формирует имя канала Supabase Realtime для комнаты */
export function buildCloudChannelName(roomId: string): string {
  return `${CLOUD_CHANNEL_PREFIX}${roomId.trim().toUpperCase()}`;
}

/** Безопасное сравнение секретного PIN за линейное время */
export function constantTimePinEquals(candidate: unknown, expected: string): boolean {
  if (typeof candidate !== 'string' || !expected) {
    return false;
  }
  const a = candidate.trim();
  const b = expected.trim();
  if (!a || a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/** Чтение переменных окружения Vite при сборке (для GitHub Pages и локального .env) */
export function getEnvCloudOnlineConfig(): CloudOnlineConfig {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};
  return {
    publicWebUrl: String(env.VITE_PUBLIC_WEB_URL ?? '').trim(),
    supabaseUrl: String(env.VITE_SUPABASE_URL ?? '').trim(),
    supabaseAnonKey: String(env.VITE_SUPABASE_ANON_KEY ?? '').trim(),
  };
}

/** Объединяет пользовательские настройки из SettingsStudio с переменными окружения сборки */
export function resolveCloudOnlineConfig(
  saved?: Partial<CloudOnlineConfig> | null,
): CloudOnlineConfig {
  const envCfg = getEnvCloudOnlineConfig();
  const browserOriginFallback =
    typeof window !== 'undefined' &&
    /^https?:\/\//i.test(window.location.protocol) &&
    !window.electronBridge
      ? `${window.location.origin}${window.location.pathname}`
      : '';

  return {
    publicWebUrl: (saved?.publicWebUrl?.trim() || envCfg.publicWebUrl || browserOriginFallback).trim(),
    supabaseUrl: (saved?.supabaseUrl?.trim() || envCfg.supabaseUrl).trim(),
    supabaseAnonKey: (saved?.supabaseAnonKey?.trim() || envCfg.supabaseAnonKey).trim(),
  };
}

export function isCloudSupabaseConfigured(config: CloudOnlineConfig): boolean {
  return (
    /^https:\/\/[a-z0-9-]+\.[a-z0-9.-]+/i.test(config.supabaseUrl) &&
    config.supabaseAnonKey.trim().length >= 20
  );
}

/** Формирует готовые пригласительные ссылки для соперника (1v1) и наблюдателей */
export function buildCloudInviteUrls(
  publicWebUrl: string,
  roomId: string,
  playerPin: string,
): CloudRoomLinks {
  const cleanRoom = roomId.trim().toUpperCase();
  const cleanPin = playerPin.trim();
  const rawBase = publicWebUrl.trim() || 'https://example.github.io/fc27-draft/';

  let normalizedBase = rawBase;
  if (!/^https?:\/\//i.test(normalizedBase)) {
    normalizedBase = `https://${normalizedBase}`;
  }

  try {
    const baseUrl = new URL(normalizedBase);
    baseUrl.search = '';
    baseUrl.hash = '';
    if (!baseUrl.pathname.endsWith('/') && !baseUrl.pathname.endsWith('.html')) {
      baseUrl.pathname = `${baseUrl.pathname}/`;
    }

    const playerUrl = new URL(baseUrl.toString());
    playerUrl.searchParams.set('room', cleanRoom);
    playerUrl.searchParams.set('pin', cleanPin);

    const spectatorUrl = new URL(baseUrl.toString());
    spectatorUrl.searchParams.set('watch', cleanRoom);

    return {
      roomId: cleanRoom,
      playerUrl: playerUrl.toString(),
      spectatorUrl: spectatorUrl.toString(),
    };
  } catch {
    const stripped = normalizedBase.replace(/[?#].*$/, '').replace(/\/?$/, '/');
    return {
      roomId: cleanRoom,
      playerUrl: `${stripped}?room=${encodeURIComponent(cleanRoom)}&pin=${encodeURIComponent(cleanPin)}`,
      spectatorUrl: `${stripped}?watch=${encodeURIComponent(cleanRoom)}`,
    };
  }
}

/**
 * Разбирает URL-параметры веб-клиента без конфликтов между ролями:
 * - `?watch=<roomId>` -> строго `'spectator'` (даже если в URL случайно переданы другие параметры);
 * - `?room=<roomId>&pin=<playerPin>` -> `'player'`;
 * - иначе (включая локальный LAN `?pin=1234` без `room`) -> `'none'`.
 */
export function parseCloudUrlParams(search: string): ParsedCloudUrlRole {
  try {
    const cleanSearch = search.startsWith('?') ? search : `?${search}`;
    const params = new URLSearchParams(cleanSearch);
    const watchParam = (params.get('watch') ?? '').trim().toUpperCase();
    const roomParam = (params.get('room') ?? '').trim().toUpperCase();
    const pinParam = (params.get('pin') ?? '').trim();

    if (watchParam && /^[A-Z0-9_-]{4,32}$/.test(watchParam)) {
      return { role: 'spectator', roomId: watchParam };
    }

    if (
      roomParam &&
      /^[A-Z0-9_-]{4,32}$/.test(roomParam) &&
      pinParam &&
      /^[A-Za-z0-9_-]{6,64}$/.test(pinParam)
    ) {
      return { role: 'player', roomId: roomParam, pin: pinParam };
    }

    return { role: 'none' };
  } catch {
    return { role: 'none' };
  }
}

/**
 * Авторитарная валидация входящих команд гостя на стороне хоста.
 * Жёстко проверяет `pin === expectedPlayerPin` и блокирует любые хостовые команды (`pause`, `undo`, `redo`, `settings`).
 */
export function authorizeCloudPlayerJoin(
  rawPayload: unknown,
  expectedPlayerPin: string,
): GuestCommandAuthResult<CloudPlayerJoinMessage> {
  if (!rawPayload || typeof rawPayload !== 'object') {
    return { ok: false, error: 'INVALID_PAYLOAD' };
  }
  const obj = rawPayload as Record<string, unknown>;
  if (typeof obj.pin !== 'string' || !obj.pin.trim()) {
    return { ok: false, error: 'MISSING_PIN' };
  }
  if (!constantTimePinEquals(obj.pin, expectedPlayerPin)) {
    return { ok: false, error: 'INVALID_PIN' };
  }
  const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 32) : '';
  const clientId = typeof obj.clientId === 'string' ? obj.clientId.trim().slice(0, 64) : '';
  if (!name || !clientId) {
    return { ok: false, error: 'INVALID_PAYLOAD' };
  }
  return {
    ok: true,
    payload: { pin: obj.pin.trim(), clientId, name },
  };
}

export function authorizeCloudPlayerReady(
  rawPayload: unknown,
  expectedPlayerPin: string,
): GuestCommandAuthResult<CloudPlayerReadyMessage> {
  if (!rawPayload || typeof rawPayload !== 'object') {
    return { ok: false, error: 'INVALID_PAYLOAD' };
  }
  const obj = rawPayload as Record<string, unknown>;
  if (typeof obj.pin !== 'string' || !obj.pin.trim()) {
    return { ok: false, error: 'MISSING_PIN' };
  }
  if (!constantTimePinEquals(obj.pin, expectedPlayerPin)) {
    return { ok: false, error: 'INVALID_PIN' };
  }
  const clientId = typeof obj.clientId === 'string' ? obj.clientId.trim().slice(0, 64) : '';
  if (!clientId || typeof obj.ready !== 'boolean') {
    return { ok: false, error: 'INVALID_PAYLOAD' };
  }
  return {
    ok: true,
    payload: { pin: obj.pin.trim(), clientId, ready: obj.ready },
  };
}

export function authorizeCloudPlayerAction(
  rawPayload: unknown,
  expectedPlayerPin: string,
): GuestCommandAuthResult<{ pin: string; clientId: string; action: GuestAllowedDraftAction }> {
  if (!rawPayload || typeof rawPayload !== 'object') {
    return { ok: false, error: 'INVALID_PAYLOAD' };
  }
  const obj = rawPayload as Record<string, unknown>;
  if (typeof obj.pin !== 'string' || !obj.pin.trim()) {
    return { ok: false, error: 'MISSING_PIN' };
  }
  if (!constantTimePinEquals(obj.pin, expectedPlayerPin)) {
    return { ok: false, error: 'INVALID_PIN' };
  }
  const clientId = typeof obj.clientId === 'string' ? obj.clientId.trim().slice(0, 64) : '';
  const action = obj.action as Record<string, unknown> | undefined;
  if (!clientId || !action || typeof action !== 'object' || typeof action.type !== 'string') {
    return { ok: false, error: 'INVALID_PAYLOAD' };
  }

  if (!GUEST_ALLOWED_ACTION_TYPES.has(action.type)) {
    return { ok: false, error: 'FORBIDDEN_HOST_COMMAND' };
  }

  if (action.type === 'BAN_FORMATION') {
    if (typeof action.formationId !== 'string' || !(action.formationId in FORMATIONS)) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return {
      ok: true,
      payload: {
        pin: obj.pin.trim(),
        clientId,
        action: { type: 'BAN_FORMATION', formationId: action.formationId as FormationId },
      },
    };
  }
  if (action.type === 'BAN_CARD') {
    if (typeof action.cardId !== 'string' || !action.cardId) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return {
      ok: true,
      payload: { pin: obj.pin.trim(), clientId, action: { type: 'BAN_CARD', cardId: action.cardId } },
    };
  }
  if (action.type === 'PICK_CARD') {
    if (typeof action.cardId !== 'string' || !action.cardId) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    const slotId = typeof action.slotId === 'string' && action.slotId ? action.slotId : undefined;
    return {
      ok: true,
      payload: {
        pin: obj.pin.trim(),
        clientId,
        action: slotId ? { type: 'PICK_CARD', cardId: action.cardId, slotId } : { type: 'PICK_CARD', cardId: action.cardId },
      },
    };
  }
  if (action.type === 'SELECT_SLOT') {
    if (typeof action.slotId !== 'string' || !action.slotId) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return {
      ok: true,
      payload: { pin: obj.pin.trim(), clientId, action: { type: 'SELECT_SLOT', slotId: action.slotId } },
    };
  }
  if (action.type === 'CANCEL_SLOT_SELECTION') {
    return {
      ok: true,
      payload: { pin: obj.pin.trim(), clientId, action: { type: 'CANCEL_SLOT_SELECTION' } },
    };
  }
  if (action.type === 'SWAP_SLOTS') {
    const side = action.side === 'RED' || action.side === 'BLUE' ? action.side : null;
    const fromSlotId = typeof action.fromSlotId === 'string' && action.fromSlotId.trim() ? action.fromSlotId.trim().slice(0, 32) : '';
    const toSlotId = typeof action.toSlotId === 'string' && action.toSlotId.trim() ? action.toSlotId.trim().slice(0, 32) : '';
    if (!side || !fromSlotId || !toSlotId || fromSlotId === toSlotId) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return {
      ok: true,
      payload: {
        pin: obj.pin.trim(),
        clientId,
        action: { type: 'SWAP_SLOTS', side, fromSlotId, toSlotId },
      },
    };
  }
  return {
    ok: true,
    payload: { pin: obj.pin.trim(), clientId, action: { type: 'OPEN_PANDORA' } },
  };
}

/** Агрегирует состояние Supabase Presence для подсчёта зрителей и статуса онлайн */
export function summarizeCloudPresence(
  presenceState: RealtimePresenceState<Record<string, unknown>>,
): CloudPresenceSummary {
  let hostOnline = false;
  let playerOnline = false;
  let playerName: string | null = null;
  let spectatorCount = 0;

  for (const entries of Object.values(presenceState)) {
    if (!Array.isArray(entries) || entries.length === 0) continue;
    // Берём актуальную запись для ключа присутствия, чтобы не двоить вкладку при реконнекте
    const latest = entries[entries.length - 1] as Partial<CloudPresencePayload> | undefined;
    if (!latest) continue;
    if (latest.role === 'host') {
      hostOnline = true;
    } else if (latest.role === 'player') {
      playerOnline = true;
      if (typeof latest.name === 'string' && latest.name.trim()) {
        playerName = latest.name.trim();
      }
    } else if (latest.role === 'spectator') {
      spectatorCount += 1;
    }
  }

  return {
    hostOnline,
    playerOnline,
    playerName,
    spectatorCount,
  };
}

/** Случайная задержка 100..600 мс перед отправкой `request_sync` для защиты от шторма запросов */
export function computeSyncRequestJitterMs(randomFn: () => number = Math.random): number {
  const clamped = Math.max(0, Math.min(1, randomFn()));
  return Math.round(
    CLOUD_SYNC_JITTER_MIN_MS + clamped * (CLOUD_SYNC_JITTER_MAX_MS - CLOUD_SYNC_JITTER_MIN_MS),
  );
}

/**
 * Дебаунсер ответов хоста на `request_sync`:
 * объединяет серию запросов (например, от 20 одновременно зашедших зрителей)
 * в одну общую широковещательную отправку `state_snapshot`.
 */
export function createDebouncedSyncResponder(
  onFlush: () => void,
  debounceMs = CLOUD_SYNC_DEBOUNCE_MS,
): { trigger: () => void; cancel: () => void; isPending: () => boolean } {
  let timer: ReturnType<typeof setTimeout> | null = null;

  return {
    trigger: () => {
      if (timer !== null) {
        return;
      }
      timer = setTimeout(() => {
        timer = null;
        onFlush();
      }, debounceMs);
    },
    cancel: () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    },
    isPending: () => timer !== null,
  };
}

export function createCloudSupabaseClient(config: CloudOnlineConfig): SupabaseClient {
  return createClient(config.supabaseUrl.trim(), config.supabaseAnonKey.trim(), {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    realtime: {
      params: {
        eventsPerSecond: 20,
      },
    },
  });
}

/** Быстрая проверка работоспособности Supabase Realtime из Настроек хоста */
export async function testSupabaseRealtimeConnection(
  config: CloudOnlineConfig,
  timeoutMs = 6500,
): Promise<CloudConnectionTestResult> {
  if (!isCloudSupabaseConfigured(config)) {
    return {
      ok: false,
      error: 'Укажите корректный Supabase URL (https://...) и Anon Key.',
    };
  }

  const startedAt = Date.now();
  const supabase = createCloudSupabaseClient(config);
  const probeChannelName = `${CLOUD_CHANNEL_PREFIX}probe-${generateCloudRoomId(6)}`;
  const channel = supabase.channel(probeChannelName);

  return new Promise<CloudConnectionTestResult>((resolve) => {
    let settled = false;
    const finish = (result: CloudConnectionTestResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void supabase.removeChannel(channel).finally(() => {
        void supabase.realtime.disconnect();
      });
      resolve(result);
    };

    const timer = setTimeout(() => {
      finish({
        ok: false,
        error: 'Таймаут подключения к Supabase Realtime. Проверьте URL и Anon Key.',
      });
    }, timeoutMs);

    channel.subscribe((status, err) => {
      if (status === 'SUBSCRIBED') {
        finish({ ok: true, latencyMs: Math.max(1, Date.now() - startedAt) });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        finish({
          ok: false,
          error: err?.message || `Ошибка канала Supabase (${status}).`,
        });
      }
    });
  });
}

async function sendBroadcast(channel: RealtimeChannel, event: string, payload: object) {
  try {
    const result = await channel.send({ type: 'broadcast', event, payload }, { timeout: 1800 });
    if (result !== 'ok') console.warn('[OnlineSync] send failed', event, result);
    return result;
  } catch {
    console.warn('[OnlineSync] send failed', event, 'exception');
    return 'error';
  }
}

export interface CloudHostTransportCallbacks {
  buildSnapshot: (hostNow: number) => PublicDraftSnapshot;
  onPresenceChanged: (summary: CloudPresenceSummary) => void;
  onPlayerJoin: (payload: CloudPlayerJoinMessage) => void;
  onPlayerReady: (payload: CloudPlayerReadyMessage) => string | void;
  onPlayerAction: (payload: { clientId: string; action: GuestAllowedDraftAction }) => string | void;
  onStatusChanged?: (status: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR', error?: string) => void;
}

/**
 * Авторитетный транспорт хоста поверх Supabase Realtime (Broadcast + Presence).
 * - Кэширует сериализованный снапшот по `(stateVersion, spectatorCount)`
 * - Отвечает на `request_sync` с дебаунсом 150 мс
 * - Шлёт тихий heartbeat `state_snapshot` раз в 10 секунд (без 1-секундного спама)
 */
export class CloudHostTransport {
  private readonly supabase: SupabaseClient;
  private readonly channel: RealtimeChannel;
  private readonly playerPin: string;
  private readonly callbacks: CloudHostTransportCallbacks;
  private readonly syncResponder: ReturnType<typeof createDebouncedSyncResponder>;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private lastPublishedVersion = -1;
  private lastActionId?: string;
  private readonly accepted = new Set<string>();
  private snapshotCache: {
    stateVersion: number;
    spectatorCount: number;
    builtAt: number;
    snapshot: PublicDraftSnapshot;
  } | null = null;
  private subscribed = false;

  constructor(options: {
    config: CloudOnlineConfig;
    roomId: string;
    playerPin: string;
    hostName: string;
    hostClientId: string;
    callbacks: CloudHostTransportCallbacks;
  }) {
    this.playerPin = options.playerPin;
    this.callbacks = options.callbacks;
    this.supabase = createCloudSupabaseClient(options.config);
    this.channel = this.supabase.channel(buildCloudChannelName(options.roomId), {
      config: {
        broadcast: { self: false, ack: true },
        presence: { key: `host:${options.hostClientId}` },
      },
    });

    this.syncResponder = createDebouncedSyncResponder(() => {
      this.broadcastSnapshot(true);
    }, CLOUD_SYNC_DEBOUNCE_MS);

    this.registerListeners(options.hostName, options.hostClientId);
  }

  private registerListeners(hostName: string, hostClientId: string): void {
    const emitPresence = () => {
      const state = this.channel.presenceState<Record<string, unknown>>();
      this.callbacks.onPresenceChanged(summarizeCloudPresence(state));
    };

    this.channel
      .on('presence', { event: 'sync' }, emitPresence)
      .on('presence', { event: 'join' }, emitPresence)
      .on('presence', { event: 'leave' }, emitPresence)
      .on('broadcast', { event: 'request_sync' }, () => {
        this.syncResponder.trigger();
      })
      .on('broadcast', { event: 'player_join' }, ({ payload }) => {
        const auth = authorizeCloudPlayerJoin(payload, this.playerPin);
        if (!auth.ok) return;
        this.callbacks.onPlayerJoin(auth.payload);
        void sendBroadcast(this.channel, 'player_joined', { clientId: auth.payload.clientId });
      })
      .on('broadcast', { event: 'player_ready' }, ({ payload }) => {
        const auth = authorizeCloudPlayerReady(payload, this.playerPin);
        this.handleCommand(payload, 'READY', auth.ok ? () => this.callbacks.onPlayerReady(auth.payload) : auth.error);
      })
      .on('broadcast', { event: 'player_action' }, ({ payload }) => {
        const auth = authorizeCloudPlayerAction(payload, this.playerPin);
        this.handleCommand(payload, auth.ok ? auth.payload.action.type : 'ACTION',
          auth.ok ? () => this.callbacks.onPlayerAction(auth.payload) : auth.error);
      });

    this.callbacks.onStatusChanged?.('CONNECTING');
    this.channel.subscribe(async (status, err) => {
      console.info('[OnlineSync] channel status', status);
      if (status === 'SUBSCRIBED') {
        this.subscribed = true;
        this.callbacks.onStatusChanged?.('CONNECTED');
        try {
          await this.channel.track({
            role: 'host',
            name: hostName,
            clientId: hostClientId,
            joinedAt: Date.now(),
          } satisfies CloudPresencePayload);
        } catch {
          console.warn('[OnlineSync] host presence track failed');
          // Даже если Presence track временно не ответил, Broadcast-снапшоты должны продолжить работать
        }
        this.broadcastSnapshot(true);
        this.startHeartbeat();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        this.subscribed = false;
        this.callbacks.onStatusChanged?.(
          'ERROR',
          err?.message || 'Ошибка соединения с Supabase Realtime.',
        );
      } else if (status === 'CLOSED') {
        this.subscribed = false;
      }
    });
  }

  private handleCommand(payload: unknown, type: string, apply: string | (() => string | void)) {
    const request = payload as { clientId?: string; actionId?: string } | null;
    const actionId = typeof request?.actionId === 'string' ? request.actionId : undefined;
    const key = actionId && request?.clientId + ':' + actionId;
    console.info('[OnlineSync] recv action', type, actionId);
    let error: string | void = undefined;
    if (typeof apply === 'string') {
      error = ({ INVALID_PIN: 'Неверный PIN.', MISSING_PIN: 'Отсутствует PIN.',
        INVALID_PAYLOAD: 'Некорректная команда.', FORBIDDEN_HOST_COMMAND: 'Команда доступна только хосту.' } as Record<string, string>)[apply] ?? apply;
    } else if (key && this.accepted.has(key)) {
      // Повтор после потери пакета подтверждаем без повторного применения.
      this.broadcastSnapshot(true);
    } else {
      const previous = this.lastActionId;
      // Обработчик синхронно публикует результат через commitCloudHostUpdate.
      this.lastActionId = actionId;
      try {
        error = apply();
      } catch (reason) {
        error = reason instanceof Error ? reason.message : 'Ошибка обработки команды';
      }
      if (error) this.lastActionId = previous;
      else if (key) {
        this.accepted.add(key);
        if (this.accepted.size > 128) this.accepted.delete(this.accepted.values().next().value!);
      }
    }
    if (error) console.warn('[OnlineSync] reject', type, error);
    if (actionId && this.subscribed) {
      void sendBroadcast(this.channel, error ? 'ACTION_REJECT' : 'ACTION_ACK',
        { clientId: request?.clientId, actionId, error: error ?? null });
    }
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.subscribed) return;
      this.broadcastSnapshot(true);
    }, CLOUD_HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public broadcastSnapshot(refreshClock = false): PublicDraftSnapshot {
    const now = Date.now();
    const fresh = this.callbacks.buildSnapshot(now);
    if (this.lastActionId) fresh.lastActionId = this.lastActionId;

    let snapshotToSend: PublicDraftSnapshot;
    if (
      !refreshClock &&
      this.snapshotCache &&
      this.snapshotCache.stateVersion === fresh.stateVersion &&
      this.snapshotCache.spectatorCount === fresh.spectatorCount &&
      now - this.snapshotCache.builtAt < 1000
    ) {
      snapshotToSend = this.snapshotCache.snapshot;
    } else {
      snapshotToSend = fresh;
      this.snapshotCache = {
        stateVersion: fresh.stateVersion,
        spectatorCount: fresh.spectatorCount,
        builtAt: now,
        snapshot: fresh,
      };
    }

    if (this.subscribed) {
      if (this.lastPublishedVersion !== snapshotToSend.stateVersion) {
        this.lastPublishedVersion = snapshotToSend.stateVersion;
        console.info('[OnlineSync] publish snapshot', snapshotToSend.draft?.status ?? snapshotToSend.phase,
          snapshotToSend.stateVersion, new TextEncoder().encode(JSON.stringify(snapshotToSend)).length);
      }
      void sendBroadcast(this.channel, 'state_snapshot', { snapshot: snapshotToSend });
    }
    return snapshotToSend;
  }

  public broadcastToast(toast: PublicEventToast): void {
    if (!this.subscribed) return;
    void sendBroadcast(this.channel, 'event_toast', toast);
  }

  public async closeRoom(reason = 'Хост закрыл комнату.'): Promise<void> {
    this.syncResponder.cancel();
    this.stopHeartbeat();
    if (this.subscribed) {
      try {
        await sendBroadcast(this.channel, 'room_closed', { reason, at: Date.now() });
        await this.channel.untrack();
      } catch {
        // Игнорируем сетевые ошибки при закрытии
      }
    }
    this.subscribed = false;
    await this.supabase.removeChannel(this.channel);
    this.supabase.realtime.disconnect();
  }
}

export interface CloudClientTransportCallbacks {
  onSnapshot: (snapshot: PublicDraftSnapshot, clockOffsetMs: number) => void;
  onPending?: (pending: boolean, error?: string) => void;
  onToast?: (toast: PublicEventToast) => void;
  onPresenceChanged?: (summary: CloudPresenceSummary) => void;
  onRoomClosed: (reason: string) => void;
  onStatusChanged: (status: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR', error?: string) => void;
}

/**
 * Клиентский облачный транспорт для веб-версии (GitHub Pages):
 * - роль `'player'` (`?room=...&pin=...`) или `'spectator'` (`?watch=...`)
 * - автоматический `request_sync` с джиттером 100–600 мс при входе и переподключении
 * - вычисление `clockOffsetMs = snapshot.hostNow - Date.now()` для плавного локального таймера
 */
export class CloudClientTransport {
  private readonly supabase: SupabaseClient;
  private readonly channel: RealtimeChannel;
  private readonly role: 'player' | 'spectator';
  private readonly pin: string;
  private readonly clientId: string;
  private playerName: string;
  private readonly callbacks: CloudClientTransportCallbacks;
  private jitterTimer: ReturnType<typeof setTimeout> | null = null;
  private hostMissingTimer: ReturnType<typeof setTimeout> | null = null;
  private syncRetryAttempts = 0;
  private receivedSnapshot = false;
  private lastVersion = -1;
  private lastHostNow = 0;
  private lastSnapshotAt = 0;
  private recoveryTimer?: ReturnType<typeof setInterval>;
  private pending?: { actionId: string; timer: ReturnType<typeof setTimeout>; retry: ReturnType<typeof setTimeout> };
  private channelStatus = 'CONNECTING';
  private phase = 'lobby';
  private lastSend = '—';
  private waitingForPhase = true;
  private guestRegistered = false;
  private readonly commandPrefix = randomCharsFromAlphabet(12, SAFE_CODE_ALPHABET);
  private commandSequence = 0;
  private subscribed = false;
  private disconnected = false;

  constructor(options: {
    config: CloudOnlineConfig;
    roomId: string;
    role: 'player' | 'spectator';
    clientId: string;
    pin?: string;
    playerName?: string;
    callbacks: CloudClientTransportCallbacks;
  }) {
    this.role = options.role;
    this.pin = options.pin ?? '';
    this.clientId = options.clientId;
    this.playerName = options.playerName ?? '';
    this.callbacks = options.callbacks;
    this.supabase = createCloudSupabaseClient(options.config);
    this.channel = this.supabase.channel(buildCloudChannelName(options.roomId), {
      config: {
        broadcast: { self: false, ack: true },
        presence: { key: `${options.role}:${options.clientId}` },
      },
    });

    this.registerListeners();
  }

  private registerListeners(): void {
    const emitPresence = () => {
      if (this.disconnected) return;
      const state = this.channel.presenceState<Record<string, unknown>>();
      const summary = summarizeCloudPresence(state);
      this.callbacks.onPresenceChanged?.(summary);
      if (summary.hostOnline && !this.receivedSnapshot && this.subscribed) {
        this.scheduleRequestSync();
      }
    };

    this.channel
      .on('presence', { event: 'sync' }, emitPresence)
      .on('presence', { event: 'join' }, emitPresence)
      .on('presence', { event: 'leave' }, emitPresence)
      .on('broadcast', { event: 'ACTION_ACK' }, ({ payload }) => {
        if (payload?.clientId !== this.clientId || payload?.actionId !== this.pending?.actionId) return;
        this.clearPending();
        this.requestSync();
      })
      .on('broadcast', { event: 'ACTION_REJECT' }, ({ payload }) => {
        if (payload?.clientId !== this.clientId || payload?.actionId !== this.pending?.actionId) return;
        this.clearPending(String(payload.error || 'Команда отклонена хостом.'));
        this.requestSync();
      })
      .on('broadcast', { event: 'player_joined' }, ({ payload }) => {
        if (payload?.clientId === this.clientId) this.guestRegistered = true;
      })
      .on('broadcast', { event: 'state_snapshot' }, ({ payload }) => {
        if (this.disconnected) return;
        const snap = (payload as { snapshot?: PublicDraftSnapshot } | undefined)?.snapshot;
        if (!snap || snap.version !== 1) return;
        if (snap.stateVersion < this.lastVersion ||
          (snap.stateVersion === this.lastVersion && snap.hostNow < this.lastHostNow)) return;
        if (snap.stateVersion !== this.lastVersion) {
          console.info('[OnlineSync] recv snapshot', snap.draft?.status ?? snap.phase, snap.stateVersion);
        }
        this.lastVersion = snap.stateVersion;
        this.lastHostNow = snap.hostNow;
        this.lastSnapshotAt = Date.now();
        this.waitingForPhase = snap.phase === 'LOBBY' || snap.draft?.status === 'FORMATION_VETO';
        this.phase = (snap.draft?.status ?? snap.phase).toLowerCase();
        if (this.pending && snap.lastActionId === this.pending.actionId) this.clearPending();
        this.receivedSnapshot = true;
        this.syncRetryAttempts = 0;
        if (this.hostMissingTimer !== null) {
          clearTimeout(this.hostMissingTimer);
          this.hostMissingTimer = null;
        }
        const clockOffsetMs = (typeof snap.hostNow === 'number' ? snap.hostNow : Date.now()) - Date.now();
        this.callbacks.onStatusChanged('CONNECTED');
        this.callbacks.onSnapshot(snap, clockOffsetMs);
      })
      .on('broadcast', { event: 'event_toast' }, ({ payload }) => {
        if (this.disconnected) return;
        const toast = payload as PublicEventToast | undefined;
        if (toast && typeof toast.message === 'string') {
          this.callbacks.onToast?.(toast);
        }
      })
      .on('broadcast', { event: 'room_closed' }, ({ payload }) => {
        if (this.disconnected) return;
        const reason =
          (payload as { reason?: string } | undefined)?.reason ?? 'Хост закрыл комнату.';
        this.callbacks.onRoomClosed(reason);
      });

    this.callbacks.onStatusChanged('CONNECTING');
    this.channel.subscribe(async (status, err) => {
      console.info('[OnlineSync] channel status', status);
      if (this.disconnected) return;
      this.channelStatus = status;
      if (status === 'SUBSCRIBED') {
        this.subscribed = true;
        this.syncRetryAttempts = 0;
        // До прихода первого state_snapshot оставляем статус CONNECTING,
        // чтобы экран наблюдателя не мигал ложной ошибкой «Трансляция недоступна».
        this.callbacks.onStatusChanged(this.receivedSnapshot ? 'CONNECTED' : 'CONNECTING');
        try {
          await this.channel.track({
            role: this.role,
            name: this.role === 'player' ? this.playerName || undefined : undefined,
            clientId: this.clientId,
            joinedAt: Date.now(),
          } satisfies CloudPresencePayload);
        } catch {
          console.warn('[OnlineSync] client presence track failed');
          // Ошибка Presence не должна блокировать запрос снапшота по Broadcast
        }

        if (this.disconnected) return;
        this.guestRegistered = false;
        this.scheduleRequestSync();
        this.scheduleHostPresenceCheck();
        clearInterval(this.recoveryTimer);
        this.recoveryTimer = setInterval(() => {
          if (this.role === 'player' && this.playerName && !this.guestRegistered) {
            this.sendPlayerJoin(this.playerName);
          }
          if (this.waitingForPhase && Date.now() - this.lastSnapshotAt >= 3000) this.requestSync();
        }, 3000);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        this.subscribed = false;
        this.callbacks.onStatusChanged(
          this.receivedSnapshot ? 'RECONNECTING' : 'ERROR',
          this.receivedSnapshot
            ? undefined
            : err?.message || 'Не удалось подключиться к облачному каналу комнаты.',
        );
      } else if (status === 'CLOSED') {
        this.subscribed = false;
        if (!this.disconnected && this.receivedSnapshot) {
          this.callbacks.onStatusChanged('RECONNECTING');
        }
      }
    });
  }

  public get playerClientId() { return this.clientId; }

  public requestSync(): void {
    if (!this.subscribed || this.disconnected) return;
    if (this.role === 'player' && this.playerName && !this.guestRegistered) this.sendPlayerJoin(this.playerName);
    void sendBroadcast(this.channel, 'request_sync', { role: this.role, lastVersion: this.lastVersion });
  }

  private clearPending(error?: string) {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    clearTimeout(this.pending.retry);
    this.pending = undefined;
    this.callbacks.onPending?.(false, error);
  }

  private sendCommand(event: 'player_ready' | 'player_action', body: { ready: boolean } | { action: GuestAllowedDraftAction }) {
    if (this.role !== 'player' || !this.pin || this.pending) return;
    if (!this.subscribed) {
      this.callbacks.onPending?.(false, 'Нет связи с комнатой. Повторите после подключения.');
      return;
    }
    const actionId = this.commandPrefix + ':' + (++this.commandSequence);
    const timeout = event === 'player_ready' ? 2000 : 3000;
    const send = async () => {
      if (!this.subscribed || this.pending?.actionId !== actionId) return;
      this.lastSend = 'pending';
      console.info('[OnlineSync] send action', 'action' in body ? body.action.type : 'READY', actionId);
      const result = await sendBroadcast(this.channel, event, { pin: this.pin, clientId: this.clientId, actionId, ...body });
      if (this.pending?.actionId === actionId) this.lastSend = result;
    };
    this.pending = {
      actionId,
      retry: setTimeout(send, 1000),
      timer: setTimeout(() => {
        this.clearPending('Нет подтверждения от хоста. Запрошена синхронизация. Канал: ' +
          this.channelStatus + ' · lastSend: ' + this.lastSend + ' · phase: ' + this.phase);
        this.requestSync();
      }, timeout),
    };
    this.callbacks.onPending?.(true);
    void send();
  }

  private scheduleRequestSync(): void {
    if (this.disconnected) return;
    if (this.jitterTimer !== null) {
      clearTimeout(this.jitterTimer);
    }
    const delay = computeSyncRequestJitterMs();
    this.jitterTimer = setTimeout(() => {
      this.jitterTimer = null;
      if (!this.subscribed || this.disconnected) return;
      this.requestSync();
    }, delay);
  }

  private scheduleHostPresenceCheck(): void {
    if (this.hostMissingTimer !== null) {
      clearTimeout(this.hostMissingTimer);
    }
    this.hostMissingTimer = setTimeout(() => {
      this.hostMissingTimer = null;
      if (this.receivedSnapshot || !this.subscribed || this.disconnected) return;
      this.syncRetryAttempts += 1;
      const summary = summarizeCloudPresence(
        this.channel.presenceState<Record<string, unknown>>(),
      );
      if (summary.hostOnline || this.syncRetryAttempts <= 2) {
        // Повторяем request_sync до 2 раз (на ~3с и ~6с), чтобы дождаться хоста при медленной сети
        this.scheduleRequestSync();
        this.scheduleHostPresenceCheck();
        return;
      }
      this.callbacks.onStatusChanged(
        'ERROR',
        'Комната не найдена или хост уже завершил сессию.',
      );
    }, 3000);
  }

  public sendPlayerJoin(name: string): void {
    if (this.role !== 'player' || !this.pin) return;
    this.playerName = name.trim();
    if (!this.subscribed || !this.playerName) return;
    void this.channel.track({
      role: 'player',
      name: this.playerName,
      clientId: this.clientId,
      joinedAt: Date.now(),
    } satisfies CloudPresencePayload).catch(() => console.warn('[OnlineSync] presence track failed'));
    void sendBroadcast(this.channel, 'player_join', {
      pin: this.pin, clientId: this.clientId, name: this.playerName,
    } satisfies CloudPlayerJoinMessage);
  }

  public sendPlayerReady(ready: boolean): void {
    this.sendCommand('player_ready', { ready });
  }

  public sendPlayerAction(action: GuestAllowedDraftAction): void {
    this.sendCommand('player_action', { action });
  }

  public async disconnect(): Promise<void> {
    this.disconnected = true;
    clearInterval(this.recoveryTimer);
    this.clearPending();
    if (this.jitterTimer !== null) {
      clearTimeout(this.jitterTimer);
      this.jitterTimer = null;
    }
    if (this.hostMissingTimer !== null) {
      clearTimeout(this.hostMissingTimer);
      this.hostMissingTimer = null;
    }
    if (this.subscribed) {
      try {
        await this.channel.untrack();
      } catch {
        // ignore
      }
    }
    this.subscribed = false;
    await this.supabase.removeChannel(this.channel);
    this.supabase.realtime.disconnect();
  }
}
