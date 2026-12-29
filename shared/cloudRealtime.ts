import {
  createClient,
  type RealtimeChannel,
  type RealtimePresenceState,
  type SupabaseClient,
} from '@supabase/supabase-js';
import { getClientBuildId, isBuildVersionMismatch } from './buildInfo';
import { FORMATIONS } from './formations';
import {
  monotonicNow,
  type PublicDraftSnapshot,
  type PublicEventToast,
} from './publicSnapshot';
import type {
  CloudConnectionTestResult,
  CloudOnlineConfig,
  CloudRoomLinks,
  DraftAction,
  FormationId,
  OnlineTransportProvider,
} from './types';

export const CLOUD_CHANNEL_PREFIX = 'fc27-draft:';
export const CLOUD_HEARTBEAT_INTERVAL_MS = 10_000;
export const CLOUD_SYNC_DEBOUNCE_MS = 150;
export const CLOUD_SYNC_JITTER_MIN_MS = 100;
export const CLOUD_SYNC_JITTER_MAX_MS = 600;
export const CLOUD_COMMAND_RETRY_1_MS = 1_000;
export const CLOUD_COMMAND_RETRY_2_MS = 2_100;
export const CLOUD_COMMAND_TIMEOUT_MS = 4_800;
export const CLOUD_SNAPSHOT_CHUNK_THRESHOLD_CHARS = 4_000;
export const CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS = 2_400;
export const CLOUD_CHUNK_PACING_MS = 40;
export const CLOUD_CHUNK_MISSING_TIMEOUT_MS = 700;
export const CLOUD_LOBBY_PING_INTERVAL_MS = 2_500;
export const CLOUD_DB_POLL_HEALTHY_MS = 2_500;
export const CLOUD_DB_POLL_FALLBACK_MS = 800;
export const CLOUD_DB_ACTION_POLL_MS = 600;
export const CLOUD_DB_ACTION_FALLBACK_MS = 900;
export const CLOUD_WS_CONNECT_TIMEOUT_MS = 2_500;
export const CLOUD_DB_FETCH_TIMEOUT_MS = 4_000;
export const CLOUD_TRANSITION_BURST_DELAYS_MS = [600, 1_500] as const;
export const CLOUD_RECONNECT_DELAYS_MS = [1_000, 2_000, 4_000, 10_000] as const;
const CLOUD_WS_FALLBACK_FAILURE_STREAK = 2;

const SAFE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const SAFE_PIN_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const MAX_DIAGNOSTIC_LOGS = 20;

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

export type CloudChannelSocketStatus =
  | 'IDLE'
  | 'CONNECTING'
  | 'JOINING'
  | 'SUBSCRIBED'
  | 'TIMED_OUT'
  | 'CHANNEL_ERROR'
  | 'CLOSED';

export type CloudTransportMode =
  | 'ws'
  | 'https_fallback'
  | 'relay_websocket'
  | 'relay_polling';

export interface CloudDiagnosticsSnapshot {
  buildId: string;
  hostBuildId: string | null;
  role: CloudPresenceRole;
  roomCode: string;
  channelName: string;
  channelStatus: CloudChannelSocketStatus;
  provider?: OnlineTransportProvider;
  serverUrl?: string;
  transportMode: CloudTransportMode;
  transportLabel?: string;
  lastDbSyncRev: number;
  lastDbRowFound?: boolean | null;
  lastDbError: string | null;
  lastAction: string | null;
  lastSendResult: string;
  lastHttpError: string | null;
  lastRejectReason: string | null;
  lastSnapshotRev: number;
  last10Logs: string[];
}

export interface IOnlineHostTransport {
  broadcastSnapshot: (force?: boolean) => PublicDraftSnapshot;
  broadcastToast: (toast: PublicEventToast) => void;
  triggerSyncResponse: () => void;
  getDiagnostics: () => CloudDiagnosticsSnapshot;
  closeRoom: (reason?: string) => Promise<void>;
}

export interface IOnlineClientTransport {
  readonly playerClientId: string;
  getDiagnostics: () => CloudDiagnosticsSnapshot;
  requestSync: (preferDual?: boolean) => void;
  requestSyncWithFeedback: (timeoutMs?: number) => Promise<ManualSyncFeedbackResult>;
  sendPlayerJoin: (name: string) => void;
  sendPlayerReady: (ready: boolean) => void;
  sendPlayerAction: (action: GuestAllowedDraftAction) => void;
  sendClientDiag: (reason: string, customError?: string) => void;
  disconnect: () => Promise<void>;
}

export function formatCloudTransportLabel(mode: CloudTransportMode): string {
  switch (mode) {
    case 'relay_websocket':
      return 'relay (websocket)';
    case 'relay_polling':
      return 'relay (polling)';
    case 'https_fallback':
      return 'HTTPS (резерв)';
    case 'ws':
    default:
      return 'Supabase WS';
  }
}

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
  name?: string;
}

export interface CloudPlayerActionMessage {
  pin: string;
  clientId: string;
  action: DraftAction;
  name?: string;
}

export interface CloudRequestSyncMessage {
  role: 'player' | 'spectator';
  lastVersion?: number;
}

export interface CloudSnapshotMetaMessage {
  rev: number;
  phase: string;
  totalChunks: number;
  bytes: number;
  chunked: boolean;
  hostBuildId?: string;
}

export interface CloudSnapshotChunkMessage {
  rev: number;
  index: number;
  total: number;
  payload: string;
  hostBuildId?: string;
}

export interface CloudRequestChunksMessage {
  role: 'player' | 'spectator';
  rev: number;
  missing: number[];
}

export interface CloudPingPhaseMessage {
  role: 'player' | 'spectator';
  phase: string;
  lastRev: number;
}

export interface CloudClientDiagMessage {
  clientId: string;
  role: 'player' | 'spectator';
  buildId: string;
  phase: string;
  lastRev: number;
  lastError: string | null;
  channelStatus: CloudChannelSocketStatus;
  lastSendResult: string;
  reason: string;
}

export interface ManualSyncFeedbackResult {
  ok: boolean;
  phase: string;
  rev: number;
  error?: string;
}

export function normalizeSnapshotPhase(snap: Pick<PublicDraftSnapshot, 'phase' | 'draft'>): string {
  return (snap.draft?.status ?? snap.phase).toLowerCase();
}

export function getCloudPayloadByteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function splitSnapshotIntoChunks(
  json: string,
  chunkSizeChars = CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS,
): string[] {
  const safeChunkSize = Math.max(512, Math.floor(chunkSizeChars));
  const chunks: string[] = [];
  for (let offset = 0; offset < json.length; offset += safeChunkSize) {
    chunks.push(json.slice(offset, offset + safeChunkSize));
  }
  return chunks.length > 0 ? chunks : ['{}'];
}

export type ParsedCloudUrlRole =
  | { role: 'player'; roomId: string; pin: string; relayUrl?: string }
  | { role: 'spectator'; roomId: string; relayUrl?: string }
  | { role: 'none' };

export type GuestCommandAuthResult<TPayload> =
  | { ok: true; payload: TPayload }
  | {
      ok: false;
      error: 'MISSING_PIN' | 'INVALID_PIN' | 'FORBIDDEN_HOST_COMMAND' | 'INVALID_PAYLOAD';
    };

export interface HttpBroadcastResult {
  ok: boolean;
  status?: number;
  via: 'httpSend' | 'restBatch' | 'skipped';
  detail: string;
}

export interface ReliableBroadcastResult {
  ok: boolean;
  wsResult: string;
  httpResult?: HttpBroadcastResult;
  detail: string;
}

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

/** Нормализует URL собственного релей-сервера (https://... или http://localhost:3001 без завершающего /) */
export function normalizeRelayServerUrl(raw?: string | null): string {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return '';
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    const isLocalHost = /^(localhost|127\.0\.0\.1|192\.168\.|10\.|26\.)/i.test(candidate);
    candidate = `${isLocalHost ? 'http' : 'https'}://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    return `${parsed.origin}${cleanPath === '/' ? '' : cleanPath}`;
  } catch {
    return '';
  }
}

/** Проверяет, задан ли валидный URL собственного Socket.IO релей-сервера */
export function isRelayServerConfigured(config: Partial<CloudOnlineConfig> | null | undefined): boolean {
  const normalized = normalizeRelayServerUrl(config?.relayServerUrl);
  return /^https?:\/\/[^/\s]+/i.test(normalized);
}

/** Определяет активный провайдер онлайна ('relay' или 'supabase') с обратной совместимостью */
export function resolveActiveOnlineProvider(
  config: Partial<CloudOnlineConfig> | null | undefined,
): OnlineTransportProvider {
  if (config?.provider === 'relay') return 'relay';
  if (config?.provider === 'supabase') return 'supabase';
  if (isRelayServerConfigured(config) && !isCloudSupabaseConfigured({
    publicWebUrl: String(config?.publicWebUrl ?? ''),
    supabaseUrl: String(config?.supabaseUrl ?? ''),
    supabaseAnonKey: String(config?.supabaseAnonKey ?? ''),
  })) {
    return 'relay';
  }
  return 'supabase';
}

/** Проверяет, готов ли выбранный онлайн-транспорт (свой релей-сервер или Supabase) к созданию комнаты */
export function isOnlineTransportConfigured(config: CloudOnlineConfig): boolean {
  const provider = resolveActiveOnlineProvider(config);
  return provider === 'relay'
    ? isRelayServerConfigured(config)
    : isCloudSupabaseConfigured(config);
}

/**
 * Автоопределение URL релей-сервера для веб-клиента в браузере:
 * - если в URL явно передан `?relay=https://...` — берём его;
 * - если страница открыта НЕ на `*.github.io` и НЕ на локальном LAN/Vite порту (`5173`/`3742`)
 *   (например, на `https://xxx.amvera.io`, `cloudpub.ru` или `http://localhost:3001`),
 *   используем `window.location.origin` без CORS и без настроек у друга.
 */
export function detectBrowserRelayServerUrl(
  search?: string,
  locationObj?: { origin?: string; protocol?: string; hostname?: string; port?: string } | null,
): string | null {
  const rawSearch =
    search ?? (typeof window !== 'undefined' ? window.location.search : '');
  try {
    const cleanSearch = rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`;
    const params = new URLSearchParams(cleanSearch);
    const explicitRelay = normalizeRelayServerUrl(params.get('relay'));
    if (explicitRelay) {
      return explicitRelay;
    }
  } catch {
    // ignore malformed search
  }

  const loc = locationObj ?? (typeof window !== 'undefined' ? window.location : null);
  if (!loc || !loc.origin) return null;
  const protocol = String(loc.protocol ?? '').toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') return null;
  const hostname = String(loc.hostname ?? '').toLowerCase();
  const port = String(loc.port ?? '');
  if (!hostname || hostname.endsWith('.github.io')) {
    return null;
  }
  if (protocol === 'http:' && (port === '5173' || port === '3742')) {
    return null;
  }
  return normalizeRelayServerUrl(loc.origin) || null;
}

/** Чтение переменных окружения Vite при сборке (для GitHub Pages, Amvera и локального .env) */
export function getEnvCloudOnlineConfig(): CloudOnlineConfig {
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env ?? {};
  const rawProvider = String(env.VITE_ONLINE_PROVIDER ?? '').trim().toLowerCase();
  const provider: OnlineTransportProvider | undefined =
    rawProvider === 'relay' || rawProvider === 'supabase' ? rawProvider : undefined;
  return {
    provider,
    relayServerUrl: String(env.VITE_RELAY_SERVER_URL ?? '').trim(),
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

  const relayServerUrl = (saved?.relayServerUrl?.trim() || envCfg.relayServerUrl || '').trim();
  const provider: OnlineTransportProvider | undefined =
    saved?.provider === 'relay' || saved?.provider === 'supabase'
      ? saved.provider
      : envCfg.provider;

  return {
    provider,
    relayServerUrl,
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

function isLiveSupabaseRestEndpoint(config: CloudOnlineConfig): boolean {
  if (!isCloudSupabaseConfigured(config)) {
    return false;
  }
  try {
    const host = new URL(config.supabaseUrl.trim()).hostname.toLowerCase();
    if (host === 'example.supabase.co' || host.endsWith('.example.org') || host.endsWith('.example.com')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Формирует готовые пригласительные ссылки для соперника (1v1) и наблюдателей с версией сборки `&v=<buildId>` */
export function buildCloudInviteUrls(
  publicWebUrl: string,
  roomId: string,
  playerPin: string,
  buildId: string = getClientBuildId(),
): CloudRoomLinks {
  const cleanRoom = roomId.trim().toUpperCase();
  const cleanPin = playerPin.trim();
  const cleanBuild = String(buildId ?? '').trim();
  const includeVersionParam = Boolean(cleanBuild && cleanBuild !== 'dev');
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
    if (includeVersionParam) {
      playerUrl.searchParams.set('v', cleanBuild);
    }

    const spectatorUrl = new URL(baseUrl.toString());
    spectatorUrl.searchParams.set('watch', cleanRoom);
    if (includeVersionParam) {
      spectatorUrl.searchParams.set('v', cleanBuild);
    }

    return {
      roomId: cleanRoom,
      playerUrl: playerUrl.toString(),
      spectatorUrl: spectatorUrl.toString(),
    };
  } catch {
    const stripped = normalizedBase.replace(/[?#].*$/, '').replace(/\/?$/, '/');
    const vSuffix = includeVersionParam ? `&v=${encodeURIComponent(cleanBuild)}` : '';
    return {
      roomId: cleanRoom,
      playerUrl: `${stripped}?room=${encodeURIComponent(cleanRoom)}&pin=${encodeURIComponent(cleanPin)}${vSuffix}`,
      spectatorUrl: `${stripped}?watch=${encodeURIComponent(cleanRoom)}${vSuffix}`,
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
    const relayUrl = normalizeRelayServerUrl(params.get('relay')) || undefined;

    if (watchParam && /^[A-Z0-9_-]{4,32}$/.test(watchParam)) {
      return relayUrl
        ? { role: 'spectator', roomId: watchParam, relayUrl }
        : { role: 'spectator', roomId: watchParam };
    }

    if (
      roomParam &&
      /^[A-Z0-9_-]{4,32}$/.test(roomParam) &&
      pinParam &&
      /^[A-Za-z0-9_-]{6,64}$/.test(pinParam)
    ) {
      return relayUrl
        ? { role: 'player', roomId: roomParam, pin: pinParam, relayUrl }
        : { role: 'player', roomId: roomParam, pin: pinParam };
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
  const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 32) : '';
  return {
    ok: true,
    payload: {
      pin: obj.pin.trim(),
      clientId,
      ready: obj.ready,
      ...(name ? { name } : {}),
    },
  };
}

export function authorizeCloudPlayerAction(
  rawPayload: unknown,
  expectedPlayerPin: string,
): GuestCommandAuthResult<{ pin: string; clientId: string; action: GuestAllowedDraftAction; name?: string }> {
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
  const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 32) : '';
  const nameField = name ? { name } : {};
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
        ...nameField,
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
      payload: {
        pin: obj.pin.trim(),
        clientId,
        ...nameField,
        action: { type: 'BAN_CARD', cardId: action.cardId },
      },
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
        ...nameField,
        action: slotId
          ? { type: 'PICK_CARD', cardId: action.cardId, slotId }
          : { type: 'PICK_CARD', cardId: action.cardId },
      },
    };
  }
  if (action.type === 'SELECT_SLOT') {
    if (typeof action.slotId !== 'string' || !action.slotId) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return {
      ok: true,
      payload: {
        pin: obj.pin.trim(),
        clientId,
        ...nameField,
        action: { type: 'SELECT_SLOT', slotId: action.slotId },
      },
    };
  }
  if (action.type === 'CANCEL_SLOT_SELECTION') {
    return {
      ok: true,
      payload: {
        pin: obj.pin.trim(),
        clientId,
        ...nameField,
        action: { type: 'CANCEL_SLOT_SELECTION' },
      },
    };
  }
  if (action.type === 'SWAP_SLOTS') {
    const side = action.side === 'RED' || action.side === 'BLUE' ? action.side : null;
    const fromSlotId =
      typeof action.fromSlotId === 'string' && action.fromSlotId.trim()
        ? action.fromSlotId.trim().slice(0, 32)
        : '';
    const toSlotId =
      typeof action.toSlotId === 'string' && action.toSlotId.trim()
        ? action.toSlotId.trim().slice(0, 32)
        : '';
    if (!side || !fromSlotId || !toSlotId || fromSlotId === toSlotId) {
      return { ok: false, error: 'INVALID_PAYLOAD' };
    }
    return {
      ok: true,
      payload: {
        pin: obj.pin.trim(),
        clientId,
        ...nameField,
        action: { type: 'SWAP_SLOTS', side, fromSlotId, toSlotId },
      },
    };
  }
  return {
    ok: true,
    payload: {
      pin: obj.pin.trim(),
      clientId,
      ...nameField,
      action: { type: 'OPEN_PANDORA' },
    },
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

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

export function isRawSocketClosedError(message?: string | null): boolean {
  if (!message) return false;
  return /socket\s+closed/i.test(message);
}

export function formatCloudSocketError(rawMessage?: string, status?: string): string {
  const msg = String(rawMessage ?? '').trim();
  const codeMatch = /socket\s+closed:\s*(\d+)/i.exec(msg);
  if (codeMatch) {
    return `Обрыв WebSocket Supabase (код ${codeMatch[1]}). Проверьте интернет или VPN — клиент автоматически повторит попытку через HTTPS.`;
  }
  if (isRawSocketClosedError(msg)) {
    return 'Обрыв WebSocket-соединения с Supabase. Проверьте интернет или VPN.';
  }
  if (status === 'TIMED_OUT') {
    return 'Таймаут WebSocket-подключения к Supabase. Проверьте сеть или VPN.';
  }
  return msg || `Ошибка канала Supabase (${status ?? 'ERROR'}).`;
}

function getReconnectDelayMs(attempt: number): number {
  const idx = Math.max(0, Math.min(attempt - 1, CLOUD_RECONNECT_DELAYS_MS.length - 1));
  return CLOUD_RECONNECT_DELAYS_MS[idx]!;
}

interface DraftRoomDbRow {
  room_code: string;
  rev: number;
  phase: string;
  host_build_id?: string | null;
  snapshot?: PublicDraftSnapshot | null;
  updated_at?: string;
}

interface DraftActionDbRow {
  id: number;
  room_code: string;
  action_id: string;
  sender_role: string;
  payload: Record<string, unknown>;
  created_at?: string;
}

function hasSupabaseDbClient(supabase: SupabaseClient): boolean {
  return typeof (supabase as unknown as { from?: unknown }).from === 'function';
}

function isMissingTableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as { code?: unknown; status?: unknown; message?: unknown; details?: unknown };
  const code = String(obj.code ?? '').toUpperCase();
  const status = Number(obj.status ?? 0);
  const msg = `${String(obj.message ?? '')} ${String(obj.details ?? '')}`;
  if (code === '42P01' || code === 'PGRST205' || code === 'PGRST204' || status === 404) {
    return true;
  }
  return /relation\s+["']?[\w.]+["']?\s+does not exist|could not find the table|schema cache/i.test(msg);
}

function isDuplicateKeyError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const obj = err as { code?: unknown; message?: unknown };
  return String(obj.code ?? '') === '23505' || /duplicate key/i.test(String(obj.message ?? ''));
}

function formatDbError(err: unknown): string {
  if (!err) return 'db_error';
  if (typeof err === 'string') return err.slice(0, 120);
  if (typeof err === 'object') {
    const obj = err as { code?: unknown; status?: unknown; message?: unknown };
    const code = obj.code ? String(obj.code) : obj.status ? String(obj.status) : '';
    const msg = obj.message ? String(obj.message) : '';
    return [code, msg].filter(Boolean).join(': ').slice(0, 140) || 'db_error';
  }
  return String(err).slice(0, 120);
}

async function withPromiseTimeout<T>(
  promise: PromiseLike<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`${label}:timeout(${timeoutMs}ms)`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([Promise.resolve(promise), timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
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

  const startedAt = monotonicNow();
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
        finish({ ok: true, latencyMs: Math.max(1, Math.round(monotonicNow() - startedAt)) });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        finish({
          ok: false,
          error: formatCloudSocketError(err?.message, status),
        });
      }
    });
  });
}

function normalizeChannelStatus(status: string): CloudChannelSocketStatus {
  if (
    status === 'SUBSCRIBED' ||
    status === 'TIMED_OUT' ||
    status === 'CHANNEL_ERROR' ||
    status === 'CLOSED' ||
    status === 'JOINING' ||
    status === 'CONNECTING'
  ) {
    return status;
  }
  return 'CONNECTING';
}

function formatLogStamp(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function parseHttpStatusFromError(err: unknown): number | undefined {
  if (!err || typeof err !== 'object') return undefined;
  const obj = err as { status?: unknown; message?: unknown };
  if (typeof obj.status === 'number' && Number.isFinite(obj.status)) {
    return obj.status;
  }
  if (typeof obj.message === 'string') {
    const match = /\b(400|401|403|404|408|429|500|502|503|504)\b/.exec(obj.message);
    if (match) return Number(match[1]);
  }
  return undefined;
}

/**
 * Резервный/параллельный HTTP REST Broadcast канал поверх Supabase Realtime
 * (без создания таблиц в Postgres и без потери команд при обрывах WebSocket):
 * 1) сначала использует `channel.httpSend(event, payload)` из `@supabase/supabase-js` v2.121+;
 * 2) при 404 или отсутствии `httpSend` отправляет в универсальный batch-эндпоинт
 *    `POST <supabaseUrl>/realtime/v1/api/broadcast`.
 * Никогда не глотает ошибки в пустом catch — возвращает реальный HTTP-статус и текст ошибки.
 */
export async function sendBroadcastViaHttp(options: {
  channel: RealtimeChannel;
  config: CloudOnlineConfig;
  channelName: string;
  event: string;
  payload: Record<string, unknown>;
  timeoutMs?: number;
}): Promise<HttpBroadcastResult> {
  const { channel, config, channelName, event, payload, timeoutMs = 2200 } = options;
  const maybeHttpSend = (
    channel as RealtimeChannel & {
      httpSend?: (
        ev: string,
        body: Record<string, unknown>,
        opts?: { timeout?: number },
      ) => Promise<{ success?: boolean }>;
    }
  ).httpSend;

  let httpSendErrorDetail: string | null = null;
  let httpSendStatus: number | undefined;
  let shouldFallbackToBatchRest = typeof maybeHttpSend !== 'function';

  if (typeof maybeHttpSend === 'function') {
    try {
      const res = await maybeHttpSend.call(channel, event, payload, { timeout: timeoutMs });
      if (res && res.success === false) {
        httpSendErrorDetail = 'httpSend:success=false';
        shouldFallbackToBatchRest = true;
      } else {
        return { ok: true, status: 202, via: 'httpSend', detail: 'httpSend:202' };
      }
    } catch (err) {
      httpSendStatus = parseHttpStatusFromError(err);
      const msg = err instanceof Error ? err.message : String(err);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      httpSendErrorDetail = isTimeout
        ? 'httpSend:timeout'
        : `httpSend:${httpSendStatus ?? 'err'}${msg ? ` (${msg.slice(0, 90)})` : ''}`;
      console.warn('[OnlineSync] httpSend failed', event, httpSendErrorDetail);
      // При любой ошибке httpSend (404, 413, 422, 500, timeout) на живом Supabase пробуем batch /realtime/v1/api/broadcast
      shouldFallbackToBatchRest = isLiveSupabaseRestEndpoint(config);
      if (!shouldFallbackToBatchRest) {
        return { ok: false, status: httpSendStatus, via: 'httpSend', detail: httpSendErrorDetail };
      }
    }
  }

  if (shouldFallbackToBatchRest && typeof globalThis.fetch === 'function' && isLiveSupabaseRestEndpoint(config)) {
    const endpoint = `${config.supabaseUrl.trim().replace(/\/+$/, '')}/realtime/v1/api/broadcast`;
    const anonKey = config.supabaseAnonKey.trim();
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const response = await globalThis.fetch(endpoint, {
        method: 'POST',
        headers: {
          apikey: anonKey,
          Authorization: `Bearer ${anonKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: [
            {
              topic: channelName,
              event,
              payload,
              private: false,
            },
          ],
        }),
        ...(controller ? { signal: controller.signal } : {}),
      });
      if (timer !== null) clearTimeout(timer);
      if (response.ok) {
        return {
          ok: true,
          status: response.status,
          via: 'restBatch',
          detail: `restBatch:${response.status}`,
        };
      }
      let errText = response.statusText || '';
      try {
        const bodyText = await response.text();
        if (bodyText) {
          try {
            const parsed = JSON.parse(bodyText) as { error?: string; message?: string };
            errText = parsed.error || parsed.message || bodyText.slice(0, 90);
          } catch {
            errText = bodyText.slice(0, 90);
          }
        }
      } catch {
        // ignore body read failure
      }
      const detail = `HTTP ${response.status}${errText ? ` (${errText})` : ''}`;
      console.warn('[OnlineSync] REST broadcast failed', event, detail);
      return { ok: false, status: response.status, via: 'restBatch', detail };
    } catch (err) {
      if (timer !== null) clearTimeout(timer);
      const isTimeout = err instanceof Error && err.name === 'AbortError';
      const msg = err instanceof Error ? err.message : String(err);
      const detail = isTimeout ? 'HTTP timeout' : `HTTP err (${msg.slice(0, 90)})`;
      console.warn('[OnlineSync] REST broadcast exception', event, detail);
      return { ok: false, via: 'restBatch', detail };
    }
  }

  if (httpSendErrorDetail) {
    return { ok: false, status: httpSendStatus, via: 'httpSend', detail: httpSendErrorDetail };
  }
  return { ok: false, via: 'skipped', detail: 'http:unavailable' };
}

async function sendWsBroadcast(
  channel: RealtimeChannel,
  event: string,
  payload: Record<string, unknown>,
  timeoutMs = 1500,
): Promise<string> {
  try {
    const result = await channel.send({ type: 'broadcast', event, payload }, { timeout: timeoutMs });
    if (result !== 'ok') {
      console.warn('[OnlineSync] ws send failed', event, result);
    }
    return String(result);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'exception';
    console.warn('[OnlineSync] ws send exception', event, msg);
    return `exception:${msg.slice(0, 60)}`;
  }
}

async function sendReliableBroadcast(options: {
  channel: RealtimeChannel;
  config: CloudOnlineConfig;
  channelName: string;
  subscribed: boolean;
  event: string;
  payload: Record<string, unknown>;
  mode: 'ws_with_http_fallback' | 'http_with_ws_fallback' | 'dual_ws_and_http';
  wsTimeoutMs?: number;
  httpTimeoutMs?: number;
}): Promise<ReliableBroadcastResult> {
  const {
    channel,
    config,
    channelName,
    subscribed,
    event,
    payload,
    mode,
    wsTimeoutMs = 2200,
    httpTimeoutMs = 3000,
  } = options;

  if (mode === 'http_with_ws_fallback') {
    const httpResult = await sendBroadcastViaHttp({
      channel,
      config,
      channelName,
      event,
      payload,
      timeoutMs: httpTimeoutMs,
    });
    if (httpResult.ok) {
      return {
        ok: true,
        wsResult: 'skipped_http_primary',
        httpResult,
        detail: `http:${httpResult.detail}`,
      };
    }
    if (subscribed) {
      const wsResult = await sendWsBroadcast(channel, event, payload, wsTimeoutMs);
      return {
        ok: wsResult === 'ok',
        wsResult,
        httpResult,
        detail: `${httpResult.detail} -> ws:${wsResult}`,
      };
    }
    return {
      ok: false,
      wsResult: 'unsubscribed',
      httpResult,
      detail: `http:${httpResult.detail}`,
    };
  }

  if (mode === 'dual_ws_and_http') {
    const [wsResult, httpResult] = await Promise.all([
      subscribed ? sendWsBroadcast(channel, event, payload, wsTimeoutMs) : Promise.resolve('unsubscribed'),
      sendBroadcastViaHttp({ channel, config, channelName, event, payload, timeoutMs: httpTimeoutMs }),
    ]);
    const ok = wsResult === 'ok' || httpResult.ok;
    const detail =
      httpResult.via === 'skipped'
        ? `ws:${wsResult}`
        : `ws:${wsResult} + ${httpResult.detail}`;
    return { ok, wsResult, httpResult, detail };
  }

  // ws_with_http_fallback: сначала WS, при любом сбое или отключении WS — мгновенный HTTP fallback
  if (subscribed) {
    const wsResult = await sendWsBroadcast(channel, event, payload, wsTimeoutMs);
    if (wsResult === 'ok') {
      return { ok: true, wsResult, detail: 'ws:ok' };
    }
    const httpResult = await sendBroadcastViaHttp({
      channel,
      config,
      channelName,
      event,
      payload,
      timeoutMs: httpTimeoutMs,
    });
    const detail =
      httpResult.via === 'skipped'
        ? `ws:${wsResult}`
        : `ws:${wsResult} -> ${httpResult.detail}`;
    return { ok: httpResult.ok, wsResult, httpResult, detail };
  }

  const httpResult = await sendBroadcastViaHttp({
    channel,
    config,
    channelName,
    event,
    payload,
    timeoutMs: httpTimeoutMs,
  });
  return {
    ok: httpResult.ok,
    wsResult: 'unsubscribed',
    httpResult,
    detail: `ws:unsubscribed -> ${httpResult.detail}`,
  };
}

export function summarizeGuestCommandLabel(
  event: 'player_ready' | 'player_action',
  body: { ready: boolean } | { action: GuestAllowedDraftAction },
  actionId: string,
): string {
  if (event === 'player_ready' && 'ready' in body) {
    return `SET_READY(${body.ready ? 'true' : 'false'}) [${actionId}]`;
  }
  if ('action' in body) {
    const a = body.action;
    if (a.type === 'BAN_FORMATION') return `BAN_FORMATION(${a.formationId}) [${actionId}]`;
    if (a.type === 'BAN_CARD') return `BAN_CARD(${a.cardId}) [${actionId}]`;
    if (a.type === 'PICK_CARD') return `PICK_CARD(${a.cardId}) [${actionId}]`;
    if (a.type === 'SELECT_SLOT') return `SELECT_SLOT(${a.slotId}) [${actionId}]`;
    if (a.type === 'SWAP_SLOTS') return `SWAP_SLOTS(${a.fromSlotId}<->${a.toSlotId}) [${actionId}]`;
    return `${a.type} [${actionId}]`;
  }
  return `${event} [${actionId}]`;
}

/**
 * Проверяет, отражает ли полученный публичный снапшот уже выполненное действие гостя.
 * Защищает от ложного таймаута при потере ACTION_ACK, перезаписи lastActionId
 * или небольшом рассинхроне протокола хоста.
 */
export function snapshotSatisfiesGuestCommand(
  snap: PublicDraftSnapshot,
  event: 'player_ready' | 'player_action',
  body: { ready: boolean } | { action: GuestAllowedDraftAction },
): boolean {
  if (event === 'player_ready' && 'ready' in body) {
    if (snap.phase === 'DRAFTING') return body.ready;
    const guest = snap.lobby.participants.find((p) => p.role === 'GUEST');
    return Boolean(guest && guest.ready === body.ready);
  }
  if (!('action' in body) || !snap.draft) return false;
  const action = body.action;
  const d = snap.draft;
  const activeRound = d.rounds[d.currentRoundIndex];
  const guestSide = snap.lobby.hostSide === 'RED' ? 'BLUE' : 'RED';
  const guestPlayer = d.players[guestSide];

  switch (action.type) {
    case 'BAN_FORMATION':
      return (
        d.status === 'IN_PROGRESS' ||
        Boolean(d.formationVeto?.bans.some((b) => b.formationId === action.formationId))
      );
    case 'BAN_CARD':
      return Boolean(activeRound?.bannedCardIds?.includes(action.cardId));
    case 'PICK_CARD':
      return Boolean(
        activeRound?.pickedCardIds?.[action.cardId] ||
          d.pendingSlotSelection?.cardId === action.cardId ||
          Object.values(guestPlayer?.slots ?? {}).some((c) => c?.id === action.cardId) ||
          Object.values(guestPlayer?.slotCardIds ?? {}).includes(action.cardId),
      );
    case 'SELECT_SLOT':
      return (
        !d.pendingSlotSelection &&
        Boolean(guestPlayer?.slots?.[action.slotId] || guestPlayer?.slotCardIds?.[action.slotId])
      );
    case 'CANCEL_SLOT_SELECTION':
      return !d.pendingSlotSelection;
    case 'OPEN_PANDORA':
      return Boolean(guestPlayer?.pandoraUsed);
    case 'SWAP_SLOTS':
      return false;
    default:
      return false;
  }
}

export interface CloudHostTransportCallbacks {
  buildSnapshot: (hostNow: number) => PublicDraftSnapshot;
  onPresenceChanged: (summary: CloudPresenceSummary) => void;
  onPlayerJoin: (payload: CloudPlayerJoinMessage) => void;
  onPlayerReady: (payload: CloudPlayerReadyMessage) => string | void;
  onPlayerAction: (payload: { clientId: string; action: GuestAllowedDraftAction; name?: string }) => string | void;
  onStatusChanged?: (status: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR', error?: string) => void;
  onDiagnosticsChanged?: (diagnostics: CloudDiagnosticsSnapshot) => void;
  onLogLine?: (line: string) => void;
}

/**
 * Авторитетный транспорт хоста поверх Supabase Realtime (Broadcast + HTTP REST fallback + Presence).
 * - Идемпотентная обработка входящих actionId (повторный приход подтверждается без двойного бана/пика)
 * - Автоматическое переподключение при CHANNEL_ERROR / TIMED_OUT / CLOSED с публикацией актуального снапшота
 * - Двойная отправка (WS + мгновенный HTTP fallback при сбое WS)
 * - Кольцевой буфер диагностики + Build ID в снапшоте
 */
export class CloudHostTransport implements IOnlineHostTransport {
  private readonly config: CloudOnlineConfig;
  private readonly roomId: string;
  private readonly channelName: string;
  private readonly hostName: string;
  private readonly hostClientId: string;
  private readonly hostBuildId: string;
  private readonly supabase: SupabaseClient;
  private channel: RealtimeChannel;
  private readonly playerPin: string;
  private readonly callbacks: CloudHostTransportCallbacks;
  private readonly syncResponder: ReturnType<typeof createDebouncedSyncResponder>;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private transitionBurstTimers: Array<ReturnType<typeof setTimeout>> = [];
  private reconnectAttempts = 0;
  private lastPublishedVersion = -1;
  private lastPublishedPhase: string | null = null;
  private lastPublishedActionId: string | undefined;
  private lastActionId?: string;
  private readonly recentActionIds: string[] = [];
  private readonly accepted = new Set<string>();
  private lastChunkedSnapshot: {
    rev: number;
    phase: string;
    total: number;
    bytes: number;
    chunks: string[];
  } | null = null;
  private snapshotCache: {
    stateVersion: number;
    spectatorCount: number;
    lastActionId?: string;
    builtAtMono: number;
    snapshot: PublicDraftSnapshot;
  } | null = null;
  private subscribed = false;
  private closed = false;
  private channelGeneration = 0;
  private wsFailureStreak = 0;
  private preferHttpTransport = false;
  private httpsFallbackAvailable = true;
  private lastDbSyncRev = -1;
  private lastDbSyncActionId: string | undefined;
  private lastDbError: string | null = null;
  private lastProcessedDbActionId = 0;
  private readonly processedDbActionRowIds = new Set<number>();
  private dbActionPollTimer: ReturnType<typeof setInterval> | null = null;
  private dbActionPollInFlight = false;
  private readonly chunkPacingMs: number;
  private activeChunkSend: { rev: number; cancelled: boolean } | null = null;
  private channelStatus: CloudChannelSocketStatus = 'CONNECTING';
  private lastActionLabel: string | null = null;
  private lastSendResult = '—';
  private lastHttpError: string | null = null;
  private lastRejectReason: string | null = null;
  private readonly logs: string[] = [];

  constructor(options: {
    config: CloudOnlineConfig;
    roomId: string;
    playerPin: string;
    hostName: string;
    hostClientId: string;
    hostBuildId?: string;
    chunkPacingMs?: number;
    callbacks: CloudHostTransportCallbacks;
  }) {
    this.config = options.config;
    this.roomId = options.roomId.trim().toUpperCase();
    this.channelName = buildCloudChannelName(this.roomId);
    this.hostName = options.hostName;
    this.hostClientId = options.hostClientId;
    this.hostBuildId = (options.hostBuildId ?? getClientBuildId()).trim() || 'dev';
    this.playerPin = options.playerPin;
    this.chunkPacingMs =
      typeof options.chunkPacingMs === 'number'
        ? Math.max(0, options.chunkPacingMs)
        : isLiveSupabaseRestEndpoint(options.config)
          ? CLOUD_CHUNK_PACING_MS
          : 0;
    this.callbacks = options.callbacks;
    this.supabase = createCloudSupabaseClient(options.config);
    this.channel = this.createChannel();

    this.syncResponder = createDebouncedSyncResponder(() => {
      this.broadcastSnapshot(true);
    }, CLOUD_SYNC_DEBOUNCE_MS);

    this.startDbActionPolling();
    this.attachAndSubscribe(this.channel);
    // Сразу публикуем стартовый снапшот комнаты в public.draft_rooms (t = 0ms, не дожидаясь WS SUBSCRIBED!)
    if (hasSupabaseDbClient(this.supabase) && this.lastDbSyncRev < 0) {
      this.broadcastSnapshot(true);
    }
  }

  private createChannel(): RealtimeChannel {
    return this.supabase.channel(this.channelName, {
      config: {
        broadcast: { self: false, ack: true },
        presence: { key: `host:${this.hostClientId}` },
      },
    });
  }

  private pushLog(entry: string): void {
    const stamped = `${formatLogStamp()} ${entry}`;
    this.logs.push(stamped);
    if (this.logs.length > MAX_DIAGNOSTIC_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_DIAGNOSTIC_LOGS);
    }
    this.callbacks.onLogLine?.(stamped);
    this.emitDiagnostics();
  }

  private clearTransitionBursts(): void {
    for (const timer of this.transitionBurstTimers) {
      clearTimeout(timer);
    }
    this.transitionBurstTimers = [];
  }

  private scheduleTransitionBursts(targetPhase: string): void {
    this.clearTransitionBursts();
    for (const delayMs of CLOUD_TRANSITION_BURST_DELAYS_MS) {
      const timer = setTimeout(() => {
        if (this.closed || this.lastPublishedPhase !== targetPhase) return;
        this.pushLog(`transition burst +${delayMs}ms (${targetPhase})`);
        this.broadcastSnapshot(true);
      }, delayMs);
      this.transitionBurstTimers.push(timer);
    }
  }

  private emitDiagnostics(): void {
    this.callbacks.onDiagnosticsChanged?.(this.getDiagnostics());
  }

  public getDiagnostics(): CloudDiagnosticsSnapshot {
    const mode: CloudTransportMode = this.preferHttpTransport ? 'https_fallback' : 'ws';
    return {
      buildId: this.hostBuildId,
      hostBuildId: this.hostBuildId,
      role: 'host',
      roomCode: this.roomId,
      channelName: this.channelName,
      channelStatus: this.channelStatus,
      provider: 'supabase',
      serverUrl: this.config.supabaseUrl,
      transportMode: mode,
      transportLabel: formatCloudTransportLabel(mode),
      lastDbSyncRev: this.lastDbSyncRev,
      lastDbError: this.lastDbError,
      lastAction: this.lastActionLabel,
      lastSendResult: this.lastSendResult,
      lastHttpError: this.lastHttpError,
      lastRejectReason: this.lastRejectReason,
      lastSnapshotRev: this.lastPublishedVersion,
      last10Logs: this.logs.slice(-10),
    };
  }

  private disableDbFallbackUnavailable(context: string): void {
    if (!this.httpsFallbackAvailable) return;
    this.httpsFallbackAvailable = false;
    this.lastDbError = 'httpsFallback: unavailable';
    this.stopDbActionPolling();
    this.pushLog(`httpsFallback: unavailable (${context})`);
  }

  private startDbActionPolling(): void {
    if (!hasSupabaseDbClient(this.supabase) || !this.httpsFallbackAvailable || this.closed) return;
    this.stopDbActionPolling();
    this.dbActionPollTimer = setInterval(() => {
      void this.pollDbActions();
    }, CLOUD_DB_ACTION_POLL_MS);
  }

  private stopDbActionPolling(): void {
    if (this.dbActionPollTimer !== null) {
      clearInterval(this.dbActionPollTimer);
      this.dbActionPollTimer = null;
    }
  }

  private async upsertRoomSnapshotToDb(
    snapshot: PublicDraftSnapshot,
    rev: number,
    phase: string,
  ): Promise<boolean> {
    if (this.closed || !this.httpsFallbackAvailable || !hasSupabaseDbClient(this.supabase)) {
      return false;
    }
    try {
      const row: DraftRoomDbRow = {
        room_code: this.roomId,
        rev,
        phase,
        host_build_id: this.hostBuildId,
        snapshot,
        updated_at: new Date().toISOString(),
      };
      const { error } = await this.supabase
        .from('draft_rooms')
        .upsert(row, { onConflict: 'room_code' });
      if (error) {
        if (isMissingTableError(error)) {
          this.disableDbFallbackUnavailable('draft_rooms upsert');
          return false;
        }
        this.lastDbError = formatDbError(error);
        this.pushLog(`db room upsert err rev=${rev}: ${this.lastDbError}`);
        return false;
      }
      this.lastDbSyncRev = Math.max(this.lastDbSyncRev, rev);
      this.lastDbSyncActionId = snapshot.lastActionId;
      this.lastDbError = null;
      this.emitDiagnostics();
      return true;
    } catch (err) {
      if (isMissingTableError(err)) {
        this.disableDbFallbackUnavailable('draft_rooms upsert');
        return false;
      }
      this.lastDbError = formatDbError(err);
      this.pushLog(`db room upsert exc rev=${rev}: ${this.lastDbError}`);
      return false;
    }
  }

  public async pollDbActions(): Promise<void> {
    if (
      this.closed ||
      !this.httpsFallbackAvailable ||
      !hasSupabaseDbClient(this.supabase) ||
      this.dbActionPollInFlight
    ) {
      return;
    }
    this.dbActionPollInFlight = true;
    try {
      const { data, error } = await this.supabase
        .from('draft_actions')
        .select('*')
        .eq('room_code', this.roomId)
        .gt('id', this.lastProcessedDbActionId)
        .order('id', { ascending: true });
      if (error) {
        if (isMissingTableError(error)) {
          this.disableDbFallbackUnavailable('draft_actions select');
          return;
        }
        this.lastDbError = formatDbError(error);
        this.emitDiagnostics();
        return;
      }
      if (!Array.isArray(data) || data.length === 0) {
        return;
      }
      for (const rawRow of data as DraftActionDbRow[]) {
        if (this.closed) return;
        const rowId = typeof rawRow.id === 'number' ? rawRow.id : Number(rawRow.id);
        if (Number.isFinite(rowId)) {
          if (rowId > this.lastProcessedDbActionId) {
            this.lastProcessedDbActionId = rowId;
          }
          if (this.processedDbActionRowIds.has(rowId)) {
            continue;
          }
          this.processedDbActionRowIds.add(rowId);
          if (this.processedDbActionRowIds.size > 256) {
            this.processedDbActionRowIds.delete(this.processedDbActionRowIds.values().next().value!);
          }
        }
        const rawPayload =
          rawRow.payload && typeof rawRow.payload === 'object'
            ? (rawRow.payload as Record<string, unknown>)
            : null;
        if (!rawPayload) continue;
        const eventType = typeof rawPayload.event === 'string' ? rawPayload.event : '';
        const mergedPayload: Record<string, unknown> = {
          ...rawPayload,
          ...(rawRow.action_id && !rawPayload.actionId ? { actionId: rawRow.action_id } : {}),
        };
        if (eventType === 'player_join') {
          const auth = authorizeCloudPlayerJoin(mergedPayload, this.playerPin);
          if (!auth.ok) {
            this.pushLog(`db reject player_join (${auth.error})`);
            continue;
          }
          this.pushLog(`db recv player_join (${auth.payload.name})`);
          this.callbacks.onPlayerJoin(auth.payload);
          void this.sendFromHost('player_joined', { clientId: auth.payload.clientId });
        } else if (eventType === 'player_ready') {
          const auth = authorizeCloudPlayerReady(mergedPayload, this.playerPin);
          this.handleCommand(
            mergedPayload,
            'SET_READY',
            auth.ok ? () => this.callbacks.onPlayerReady(auth.payload) : auth.error,
          );
        } else if (eventType === 'player_action') {
          const auth = authorizeCloudPlayerAction(mergedPayload, this.playerPin);
          this.handleCommand(
            mergedPayload,
            auth.ok ? auth.payload.action.type : 'ACTION',
            auth.ok ? () => this.callbacks.onPlayerAction(auth.payload) : auth.error,
          );
        }
      }
    } catch (err) {
      if (isMissingTableError(err)) {
        this.disableDbFallbackUnavailable('draft_actions select');
        return;
      }
      this.lastDbError = formatDbError(err);
      this.emitDiagnostics();
    } finally {
      this.dbActionPollInFlight = false;
    }
  }

  private recordWsFailure(reason: string): void {
    this.wsFailureStreak += 1;
    if (
      !this.preferHttpTransport &&
      (this.wsFailureStreak >= CLOUD_WS_FALLBACK_FAILURE_STREAK || !this.subscribed)
    ) {
      this.preferHttpTransport = true;
      this.pushLog(
        `transport switched: WS -> HTTPS/REST (reason=${reason}, streak=${this.wsFailureStreak})`,
      );
    }
  }

  private recordWsHealthy(): void {
    this.wsFailureStreak = 0;
    if (this.preferHttpTransport) {
      this.preferHttpTransport = false;
      this.pushLog('transport restored: HTTPS/REST -> WS (SUBSCRIBED)');
    }
  }

  public triggerSyncResponse(): void {
    if (!this.closed) {
      this.syncResponder.trigger();
    }
  }

  private scheduleReconnect(reason: string): void {
    if (this.closed || this.reconnectTimer !== null) return;
    this.reconnectAttempts += 1;
    const delay = getReconnectDelayMs(this.reconnectAttempts);
    this.pushLog(`host reconnect scheduled in ${delay}ms (${reason}, attempt=${this.reconnectAttempts})`);
    this.callbacks.onStatusChanged?.('RECONNECTING');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      const stale = this.channel;
      // Инвалидируем поколение ДО removeChannel(stale), чтобы CLOSED старого канала не запускал дубль-реконнект
      this.channelGeneration += 1;
      this.channelStatus = 'JOINING';
      this.emitDiagnostics();
      void Promise.resolve(this.supabase.removeChannel(stale))
        .catch(() => {})
        .finally(() => {
          if (this.closed) return;
          this.channel = this.createChannel();
          this.attachAndSubscribe(this.channel);
        });
    }, delay);
  }

  private attachAndSubscribe(activeChannel: RealtimeChannel): void {
    const generation = this.channelGeneration;
    const isStale = () =>
      this.closed || this.channel !== activeChannel || this.channelGeneration !== generation;

    const emitPresence = () => {
      if (isStale()) return;
      const state = activeChannel.presenceState<Record<string, unknown>>();
      this.callbacks.onPresenceChanged(summarizeCloudPresence(state));
    };

    activeChannel
      .on('presence', { event: 'sync' }, emitPresence)
      .on('presence', { event: 'join' }, emitPresence)
      .on('presence', { event: 'leave' }, emitPresence)
      .on('broadcast', { event: 'request_sync' }, ({ payload }) => {
        if (isStale()) return;
        const req = payload as Partial<CloudRequestSyncMessage> | undefined;
        this.pushLog(`recv request_sync (role=${req?.role ?? '?'} lastRev=${req?.lastVersion ?? '?'}) -> forced snapshot`);
        this.syncResponder.trigger();
      })
      .on('broadcast', { event: 'PING_PHASE' }, ({ payload }) => {
        if (isStale()) return;
        const ping = payload as Partial<CloudPingPhaseMessage> | undefined;
        this.pushLog(`recv PING_PHASE (role=${ping?.role ?? '?'} phase=${ping?.phase ?? '?'} rev=${ping?.lastRev ?? '?'}) -> forced snapshot`);
        this.syncResponder.trigger();
      })
      .on('broadcast', { event: 'REQUEST_CHUNKS' }, ({ payload }) => {
        if (isStale()) return;
        const req = payload as Partial<CloudRequestChunksMessage> | undefined;
        const requestedRev = typeof req?.rev === 'number' ? req.rev : -1;
        const missing = Array.isArray(req?.missing)
          ? req.missing.filter((idx): idx is number => typeof idx === 'number' && Number.isInteger(idx))
          : [];
        const cached = this.lastChunkedSnapshot;
        if (cached && cached.rev === requestedRev && missing.length > 0) {
          this.pushLog(`recv REQUEST_CHUNKS rev=${requestedRev} missing=[${missing.join(',')}] -> sequential resend`);
          const resendMode =
            this.preferHttpTransport || !this.subscribed
              ? 'http_with_ws_fallback'
              : 'dual_ws_and_http';
          if (this.chunkPacingMs <= 0) {
            for (const idx of missing) {
              const chunkPayload = cached.chunks[idx];
              if (typeof chunkPayload !== 'string') continue;
              void this.sendFromHost(
                'SNAPSHOT_CHUNK',
                {
                  rev: cached.rev,
                  index: idx,
                  total: cached.total,
                  payload: chunkPayload,
                  hostBuildId: this.hostBuildId,
                } satisfies CloudSnapshotChunkMessage as unknown as Record<string, unknown>,
                resendMode,
              );
            }
          } else {
            void (async () => {
              for (let i = 0; i < missing.length; i += 1) {
                if (this.closed || this.lastChunkedSnapshot !== cached) return;
                if (i > 0) {
                  await delayMs(this.chunkPacingMs);
                  if (this.closed || this.lastChunkedSnapshot !== cached) return;
                }
                const idx = missing[i]!;
                const chunkPayload = cached.chunks[idx];
                if (typeof chunkPayload !== 'string') continue;
                await this.sendFromHost(
                  'SNAPSHOT_CHUNK',
                  {
                    rev: cached.rev,
                    index: idx,
                    total: cached.total,
                    payload: chunkPayload,
                    hostBuildId: this.hostBuildId,
                  } satisfies CloudSnapshotChunkMessage as unknown as Record<string, unknown>,
                  resendMode,
                );
              }
            })();
          }
          return;
        }
        this.pushLog(`recv REQUEST_CHUNKS rev=${requestedRev} (cache miss) -> full forced snapshot`);
        this.syncResponder.trigger();
      })
      .on('broadcast', { event: 'CLIENT_DIAG' }, ({ payload }) => {
        if (isStale()) return;
        const diag = payload as Partial<CloudClientDiagMessage> | undefined;
        if (!diag) return;
        const errText = diag.lastError ? String(diag.lastError).slice(0, 140) : 'none';
        this.pushLog(
          `[CLIENT_DIAG] role=${diag.role ?? '?'} build=${diag.buildId ?? '?'} phase=${diag.phase ?? '?'} rev=${diag.lastRev ?? -1} ch=${diag.channelStatus ?? '?'} send=${diag.lastSendResult ?? '—'} reason=${diag.reason ?? '?'} err=${errText}`,
        );
      })
      .on('broadcast', { event: 'player_join' }, ({ payload }) => {
        if (isStale()) return;
        const auth = authorizeCloudPlayerJoin(payload, this.playerPin);
        if (!auth.ok) {
          this.pushLog(`reject player_join (${auth.error})`);
          return;
        }
        this.pushLog(`recv player_join (${auth.payload.name})`);
        this.callbacks.onPlayerJoin(auth.payload);
        void this.sendFromHost('player_joined', { clientId: auth.payload.clientId });
      })
      .on('broadcast', { event: 'player_ready' }, ({ payload }) => {
        if (isStale()) return;
        const auth = authorizeCloudPlayerReady(payload, this.playerPin);
        this.handleCommand(
          payload,
          'SET_READY',
          auth.ok ? () => this.callbacks.onPlayerReady(auth.payload) : auth.error,
        );
      })
      .on('broadcast', { event: 'player_action' }, ({ payload }) => {
        if (isStale()) return;
        const auth = authorizeCloudPlayerAction(payload, this.playerPin);
        this.handleCommand(
          payload,
          auth.ok ? auth.payload.action.type : 'ACTION',
          auth.ok ? () => this.callbacks.onPlayerAction(auth.payload) : auth.error,
        );
      });

    this.channelStatus = 'JOINING';
    this.callbacks.onStatusChanged?.(this.reconnectAttempts > 0 ? 'RECONNECTING' : 'CONNECTING');
    this.emitDiagnostics();

    activeChannel.subscribe(async (status, err) => {
      if (isStale()) return;
      console.info('[OnlineSync] host channel status', status);
      this.channelStatus = normalizeChannelStatus(status);
      this.pushLog(`channel status ${status}${err?.message ? ` (${err.message})` : ''}`);

      if (status === 'SUBSCRIBED') {
        this.subscribed = true;
        this.reconnectAttempts = 0;
        if (this.reconnectTimer !== null) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
          this.pushLog('host reconnect timer cancelled (SUBSCRIBED)');
        }
        this.recordWsHealthy();
        this.callbacks.onStatusChanged?.('CONNECTED');
        try {
          await activeChannel.track({
            role: 'host',
            name: this.hostName,
            clientId: this.hostClientId,
            joinedAt: Date.now(),
          } satisfies CloudPresencePayload);
        } catch {
          console.warn('[OnlineSync] host presence track failed');
          this.pushLog('host presence track failed');
        }
        if (isStale()) return;
        this.broadcastSnapshot(true);
        this.startHeartbeat();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        this.subscribed = false;
        this.stopHeartbeat();
        if (status !== 'CLOSED') {
          this.recordWsFailure(err?.message || status);
          // При активном HTTPS-резерве не роняем комнату красной ошибкой
          this.callbacks.onStatusChanged?.(
            this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase) ? 'CONNECTED' : 'RECONNECTING',
          );
        }
        void this.pollDbActions();
        this.scheduleReconnect(status);
      }
    });
  }

  private async sendFromHost(
    event: string,
    payload: Record<string, unknown>,
    mode: 'ws_with_http_fallback' | 'http_with_ws_fallback' | 'dual_ws_and_http' = 'ws_with_http_fallback',
  ): Promise<ReliableBroadcastResult | null> {
    if (this.closed) return null;
    const effectiveMode =
      mode === 'ws_with_http_fallback' && (this.preferHttpTransport || !this.subscribed)
        ? 'http_with_ws_fallback'
        : mode;
    const res = await sendReliableBroadcast({
      channel: this.channel,
      config: this.config,
      channelName: this.channelName,
      subscribed: this.subscribed,
      event,
      payload,
      mode: effectiveMode,
    });
    if (res.wsResult === 'ok') {
      this.wsFailureStreak = 0;
    } else if (
      res.wsResult !== 'skipped_http_primary' &&
      res.wsResult !== 'unsubscribed'
    ) {
      this.recordWsFailure(res.wsResult);
    }
    this.lastSendResult = res.detail;
    if (res.httpResult && !res.httpResult.ok && res.httpResult.via !== 'skipped') {
      this.lastHttpError = res.httpResult.detail;
    } else if (res.ok) {
      this.lastHttpError = null;
    }
    if (!res.ok) {
      this.pushLog(`send ${event} failed: ${res.detail}`);
    }
    this.emitDiagnostics();
    return res;
  }

  private handleCommand(payload: unknown, type: string, apply: string | (() => string | void)) {
    const request = payload as { clientId?: string; actionId?: string } | null;
    const actionId = typeof request?.actionId === 'string' && request.actionId.trim()
      ? request.actionId.trim()
      : undefined;
    const key = actionId ? `${request?.clientId ?? ''}:${actionId}` : undefined;
    this.lastActionLabel = actionId ? `${type} [${actionId}]` : type;
    console.info('[OnlineSync] recv action', type, actionId);
    this.pushLog(`recv ${this.lastActionLabel}`);

    let error: string | void = undefined;
    let wasDuplicate = false;
    const versionBefore = this.lastPublishedVersion;

    if (typeof apply === 'string') {
      error =
        (
          {
            INVALID_PIN: 'Неверный PIN.',
            MISSING_PIN: 'Отсутствует PIN.',
            INVALID_PAYLOAD: 'Некорректная команда.',
            FORBIDDEN_HOST_COMMAND: 'Команда доступна только хосту.',
          } as Record<string, string>
        )[apply] ?? apply;
    } else if (key && this.accepted.has(key)) {
      // Идемпотентность: повтор того же actionId после потери пакета не применяет команду вторично
      wasDuplicate = true;
      this.pushLog(`idempotent dup ${actionId} -> re-ACK + snapshot`);
      this.broadcastSnapshot(true);
    } else {
      const previous = this.lastActionId;
      this.lastActionId = actionId;
      if (actionId && !this.recentActionIds.includes(actionId)) {
        this.recentActionIds.push(actionId);
        if (this.recentActionIds.length > 6) this.recentActionIds.shift();
      }
      try {
        error = apply();
      } catch (reason) {
        error = reason instanceof Error ? reason.message : 'Ошибка обработки команды';
      }
      if (error) {
        this.lastActionId = previous;
        if (actionId) {
          const idx = this.recentActionIds.lastIndexOf(actionId);
          if (idx >= 0) this.recentActionIds.splice(idx, 1);
        }
      } else if (key) {
        this.accepted.add(key);
        if (this.accepted.size > 128) {
          this.accepted.delete(this.accepted.values().next().value!);
        }
      }
    }

    if (error) {
      this.lastRejectReason = error;
      console.warn('[OnlineSync] reject', type, error);
      this.pushLog(`reject ${type}: ${error}`);
    } else {
      this.lastRejectReason = null;
    }

    if (actionId) {
      void this.sendFromHost(error ? 'ACTION_REJECT' : 'ACTION_ACK', {
        clientId: request?.clientId,
        actionId,
        error: error ?? null,
        hostBuildId: this.hostBuildId,
      });
    }

    // Если команда принята, но callback не опубликовал снапшот сам — принудительно рассылаем свежий снапшот
    if (!wasDuplicate && !error && this.lastPublishedVersion === versionBefore) {
      this.broadcastSnapshot(true);
    } else if (error) {
      // При отказе также возвращаем актуальное состояние для рассинхронизированного клиента
      this.broadcastSnapshot(true);
    }
    this.emitDiagnostics();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.subscribed || this.closed) return;
      this.broadcastSnapshot(true);
    }, CLOUD_HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public broadcastSnapshot(force = false): PublicDraftSnapshot {
    const nowWall = Date.now();
    const nowMono = monotonicNow();
    const fresh = this.callbacks.buildSnapshot(nowWall);
    if (this.hostBuildId && this.hostBuildId !== 'dev') {
      fresh.hostBuildId = this.hostBuildId;
    }
    if (this.lastActionId) {
      fresh.lastActionId = this.lastActionId;
      fresh.lastProcessedActionId = this.lastActionId;
    }
    if (this.recentActionIds.length > 0) {
      fresh.recentProcessedActionIds = [...this.recentActionIds];
    }

    const freshRev = fresh.rev ?? fresh.stateVersion;
    const currentPhase = normalizeSnapshotPhase(fresh);
    const isPhaseTransition =
      this.lastPublishedPhase !== null && this.lastPublishedPhase !== currentPhase;
    if (isPhaseTransition) {
      this.pushLog(`phase ${this.lastPublishedPhase} -> ${currentPhase} (rev ${freshRev})`);
      force = true;
    }

    let snapshotToSend: PublicDraftSnapshot;
    if (
      !force &&
      this.snapshotCache &&
      this.snapshotCache.stateVersion === freshRev &&
      this.snapshotCache.spectatorCount === fresh.spectatorCount &&
      this.snapshotCache.lastActionId === fresh.lastActionId &&
      nowMono - this.snapshotCache.builtAtMono < 1000
    ) {
      snapshotToSend = this.snapshotCache.snapshot;
    } else {
      snapshotToSend = fresh;
      this.snapshotCache = {
        stateVersion: freshRev,
        spectatorCount: fresh.spectatorCount,
        lastActionId: fresh.lastActionId,
        builtAtMono: nowMono,
        snapshot: fresh,
      };
    }

    const sendRev = snapshotToSend.rev ?? snapshotToSend.stateVersion;
    const sendPhase = normalizeSnapshotPhase(snapshotToSend);
    this.lastPublishedPhase = sendPhase;

    if (isPhaseTransition) {
      this.scheduleTransitionBursts(sendPhase);
    }

    const isNewPublish =
      this.lastPublishedVersion !== sendRev ||
      this.lastPublishedActionId !== snapshotToSend.lastActionId ||
      force;

    if (!this.closed && this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase)) {
      const needsDbUpsert =
        sendRev > this.lastDbSyncRev ||
        snapshotToSend.lastActionId !== this.lastDbSyncActionId ||
        isPhaseTransition ||
        force;
      if (needsDbUpsert) {
        if (isNewPublish) {
          this.lastPublishedVersion = sendRev;
          this.lastPublishedActionId = snapshotToSend.lastActionId;
        }
        void this.upsertRoomSnapshotToDb(snapshotToSend, sendRev, sendPhase);
      }
    }

    if (!this.closed && (this.subscribed || isLiveSupabaseRestEndpoint(this.config))) {
      const jsonStr = JSON.stringify(snapshotToSend);
      const sizeBytes = getCloudPayloadByteLength(jsonStr);
      const shouldChunk = jsonStr.length > CLOUD_SNAPSHOT_CHUNK_THRESHOLD_CHARS;
      const chunks = shouldChunk
        ? splitSnapshotIntoChunks(jsonStr, CLOUD_SNAPSHOT_CHUNK_SIZE_CHARS)
        : null;
      const totalChunks = chunks ? chunks.length : 1;

      if (chunks) {
        this.lastChunkedSnapshot = {
          rev: sendRev,
          phase: sendPhase,
          total: totalChunks,
          bytes: sizeBytes,
          chunks,
        };
      }

      if (isNewPublish) {
        this.lastPublishedVersion = sendRev;
        this.lastPublishedActionId = snapshotToSend.lastActionId;
        console.info('[OnlineSync] publish snapshot', sendPhase, sendRev, sizeBytes, `chunks=${totalChunks}`);
      }

      const metaPayload: CloudSnapshotMetaMessage = {
        rev: sendRev,
        phase: sendPhase,
        totalChunks,
        bytes: sizeBytes,
        chunked: shouldChunk,
        hostBuildId: this.hostBuildId,
      };
      void this.sendFromHost('SNAPSHOT_META', metaPayload as unknown as Record<string, unknown>);

      if (!chunks) {
        void this.sendFromHost('state_snapshot', { snapshot: snapshotToSend }).then((res) => {
          if (isNewPublish) {
            this.pushLog(
              `pub snap phase=${sendPhase} rev=${sendRev} bytes=${sizeBytes} chunks=1 send=${res?.detail ?? '—'}`,
            );
          }
        });
      } else if (this.chunkPacingMs <= 0) {
        void Promise.all(
          chunks.map((chunkPayload, index) =>
            this.sendFromHost(
              'SNAPSHOT_CHUNK',
              {
                rev: sendRev,
                index,
                total: totalChunks,
                payload: chunkPayload,
                hostBuildId: this.hostBuildId,
              } satisfies CloudSnapshotChunkMessage as unknown as Record<string, unknown>,
            ),
          ),
        ).then((results) => {
          if (isNewPublish) {
            const okCount = results.filter((r) => r?.ok).length;
            const detail = results.find((r) => r && !r.ok)?.detail ?? results[results.length - 1]?.detail ?? '—';
            this.pushLog(
              `pub snap phase=${sendPhase} rev=${sendRev} bytes=${sizeBytes} chunks=${okCount}/${totalChunks} send=${detail}`,
            );
          }
        });
      } else {
        if (
          this.activeChunkSend &&
          !this.activeChunkSend.cancelled &&
          this.activeChunkSend.rev === sendRev
        ) {
          return snapshotToSend;
        }
        if (this.activeChunkSend) {
          this.activeChunkSend.cancelled = true;
        }
        const sendOp = { rev: sendRev, cancelled: false };
        this.activeChunkSend = sendOp;
        void (async () => {
          let okCount = 0;
          let lastDetail = '—';
          let firstFailDetail: string | undefined;
          for (let index = 0; index < chunks.length; index += 1) {
            if (this.closed || sendOp.cancelled) return;
            if (index > 0) {
              await delayMs(this.chunkPacingMs);
              if (this.closed || sendOp.cancelled) return;
            }
            const res = await this.sendFromHost(
              'SNAPSHOT_CHUNK',
              {
                rev: sendRev,
                index,
                total: totalChunks,
                payload: chunks[index]!,
                hostBuildId: this.hostBuildId,
              } satisfies CloudSnapshotChunkMessage as unknown as Record<string, unknown>,
            );
            if (res?.ok) {
              okCount += 1;
              lastDetail = res.detail;
            } else if (!firstFailDetail && res?.detail) {
              firstFailDetail = res.detail;
            }
          }
          if (this.activeChunkSend === sendOp) {
            this.activeChunkSend = null;
          }
          if (isNewPublish && !sendOp.cancelled) {
            this.pushLog(
              `pub snap phase=${sendPhase} rev=${sendRev} bytes=${sizeBytes} chunks=${okCount}/${totalChunks} send=${firstFailDetail ?? lastDetail}`,
            );
          }
        })();
      }
    }
    return snapshotToSend;
  }

  public broadcastToast(toast: PublicEventToast): void {
    if (!this.subscribed || this.closed) return;
    void this.sendFromHost('event_toast', toast as unknown as Record<string, unknown>);
  }

  public async closeRoom(reason = 'Хост закрыл комнату.'): Promise<void> {
    this.closed = true;
    this.channelGeneration += 1;
    if (this.activeChunkSend) {
      this.activeChunkSend.cancelled = true;
      this.activeChunkSend = null;
    }
    this.syncResponder.cancel();
    this.clearTransitionBursts();
    this.stopHeartbeat();
    this.stopDbActionPolling();
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.subscribed) {
      try {
        await sendWsBroadcast(this.channel, 'room_closed', { reason, at: Date.now() }, 1200);
        await this.channel.untrack();
      } catch {
        // Игнорируем сетевые ошибки при закрытии
      }
    }
    if (this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase)) {
      try {
        await Promise.race([
          Promise.all([
            this.supabase.from('draft_actions').delete().eq('room_code', this.roomId),
            this.supabase.from('draft_rooms').delete().eq('room_code', this.roomId),
          ]),
          delayMs(1200),
        ]);
      } catch {
        // Очистка best-effort — не блокируем выход
      }
    }
    this.subscribed = false;
    this.channelStatus = 'CLOSED';
    this.emitDiagnostics();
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
  onDiagnosticsChanged?: (diagnostics: CloudDiagnosticsSnapshot) => void;
}

interface PendingClientCommand {
  actionId: string;
  event: 'player_ready' | 'player_action';
  label: string;
  payload: Record<string, unknown>;
  matchesSnapshot: (snap: PublicDraftSnapshot) => boolean;
  timer: ReturnType<typeof setTimeout>;
  retry1: ReturnType<typeof setTimeout>;
  retry2: ReturnType<typeof setTimeout>;
  dbFallbackTimer?: ReturnType<typeof setTimeout>;
}

/**
 * Клиентский облачный транспорт для веб-версии (GitHub Pages):
 * - роль `'player'` (`?room=...&pin=...`) или `'spectator'` (`?watch=...`)
 * - двойная доставка команд (WebSocket + HTTP REST fallback/дублирование на ретраях)
 * - до 2 авто-ретраев с тем же actionId + мгновенный сброс ожидания по ACK, lastProcessedActionId
 *   или достижению целевого состояния в снапшоте
 * - авто-переподписка при обрыве канала + полная диагностика без утечки секретов
 */
export class CloudClientTransport implements IOnlineClientTransport {
  private readonly config: CloudOnlineConfig;
  private readonly roomId: string;
  private readonly channelName: string;
  private readonly clientBuildId: string;
  private readonly supabase: SupabaseClient;
  private channel: RealtimeChannel;
  private readonly role: 'player' | 'spectator';
  private readonly pin: string;
  private readonly clientId: string;
  private playerName: string;
  private readonly callbacks: CloudClientTransportCallbacks;
  private jitterTimer: ReturnType<typeof setTimeout> | null = null;
  private hostMissingTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private syncRetryAttempts = 0;
  private receivedSnapshot = false;
  private lastVersion = -1;
  private lastLoggedRev = -1;
  private lastLoggedPhase = '';
  private lastSnapshotAtMono = 0;
  private hostBuildId: string | null = null;
  private recoveryTimer?: ReturnType<typeof setInterval>;
  private pending?: PendingClientCommand;
  private chunkAssembly: {
    rev: number;
    total: number;
    chunks: Map<number, string>;
  } | null = null;
  private pendingMeta: {
    rev: number;
    phase: string;
    totalChunks: number;
    chunked: boolean;
    timer: ReturnType<typeof setTimeout>;
  } | null = null;
  private pendingSyncResolvers: Array<{
    resolve: (result: ManualSyncFeedbackResult) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];
  private readonly lastDiagSentByReason = new Map<string, number>();
  private channelStatus: CloudChannelSocketStatus = 'CONNECTING';
  private phase = 'lobby';
  private lastActionLabel: string | null = null;
  private lastSend = '—';
  private lastHttpError: string | null = null;
  private lastRejectReason: string | null = null;
  private readonly logs: string[] = [];
  private waitingForPhase = true;
  private guestRegistered = false;
  private readonly commandPrefix = randomCharsFromAlphabet(12, SAFE_CODE_ALPHABET);
  private commandSequence = 0;
  private subscribed = false;
  private disconnected = false;
  private channelGeneration = 0;
  private wsFailureStreak = 0;
  private preferHttpTransport = false;
  private httpsFallbackAvailable = true;
  private lastDbSyncRev = -1;
  private lastDbRowFound: boolean | null = null;
  private lastDbError: string | null = null;
  private dbPollTimer: ReturnType<typeof setTimeout> | null = null;
  private wsConnectWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
  private initialDbRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private dbFetchInFlight = false;
  private lastDbJoinKey: string | null = null;

  constructor(options: {
    config: CloudOnlineConfig;
    roomId: string;
    role: 'player' | 'spectator';
    clientId: string;
    pin?: string;
    playerName?: string;
    clientBuildId?: string;
    callbacks: CloudClientTransportCallbacks;
  }) {
    this.config = options.config;
    this.roomId = options.roomId.trim().toUpperCase();
    this.channelName = buildCloudChannelName(this.roomId);
    this.clientBuildId = (options.clientBuildId ?? getClientBuildId()).trim() || 'dev';
    this.role = options.role;
    this.pin = options.pin ?? '';
    this.clientId = options.clientId;
    this.playerName = options.playerName ?? '';
    this.callbacks = options.callbacks;
    this.supabase = createCloudSupabaseClient(options.config);
    this.channel = this.createChannel();

    // HTTPS-first старт (t = 0ms): немедленный SELECT из public.draft_rooms параллельно с WS, без ожидания SUBSCRIBED!
    if (hasSupabaseDbClient(this.supabase)) {
      void this.fetchSnapshotFromDb('initial_connect', true).then((applied) => {
        if (!applied && !this.receivedSnapshot && !this.disconnected && this.httpsFallbackAvailable) {
          this.initialDbRetryTimer = setTimeout(() => {
            this.initialDbRetryTimer = null;
            if (!this.receivedSnapshot && !this.disconnected) {
              void this.fetchSnapshotFromDb('initial_retry', true);
            }
          }, 350);
        }
      });
      this.scheduleDbPoll();
    }
    this.attachAndSubscribe(this.channel);
  }

  private createChannel(): RealtimeChannel {
    return this.supabase.channel(this.channelName, {
      config: {
        broadcast: { self: false, ack: true },
        presence: { key: `${this.role}:${this.clientId}` },
      },
    });
  }

  private pushLog(entry: string): void {
    const stamped = `${formatLogStamp()} ${entry}`;
    this.logs.push(stamped);
    if (this.logs.length > MAX_DIAGNOSTIC_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_DIAGNOSTIC_LOGS);
    }
    this.emitDiagnostics();
  }

  private clearPendingMeta(): void {
    if (this.pendingMeta) {
      clearTimeout(this.pendingMeta.timer);
      this.pendingMeta = null;
    }
  }

  private resolvePendingSyncRequests(result: ManualSyncFeedbackResult): void {
    if (this.pendingSyncResolvers.length === 0) return;
    const list = this.pendingSyncResolvers.splice(0, this.pendingSyncResolvers.length);
    for (const item of list) {
      clearTimeout(item.timer);
      item.resolve(result);
    }
  }

  private applyIncomingSnapshot(snap: PublicDraftSnapshot): void {
    if (!snap || snap.version !== 1) return;
    const rev = snap.rev ?? snap.stateVersion;
    if (this.receivedSnapshot && rev < this.lastVersion) {
      return;
    }
    if (snap.hostBuildId) {
      this.hostBuildId = snap.hostBuildId;
    }
    const nextPhase = normalizeSnapshotPhase(snap);
    if (rev !== this.lastLoggedRev || nextPhase !== this.lastLoggedPhase) {
      this.lastLoggedRev = rev;
      this.lastLoggedPhase = nextPhase;
      console.info('[OnlineSync] recv snapshot', nextPhase, rev);
      this.pushLog(`recv snap rev=${rev} (${nextPhase})`);
    }
    this.lastVersion = rev;
    this.lastSnapshotAtMono = monotonicNow();
    this.waitingForPhase = snap.phase === 'LOBBY' || snap.draft?.status === 'FORMATION_VETO';
    this.phase = nextPhase;
    if (
      this.role === 'player' &&
      this.playerName &&
      (snap.phase === 'DRAFTING' ||
        snap.lobby.participants.some((p) => p.role === 'GUEST' && p.connected))
    ) {
      this.guestRegistered = true;
    }

    if (this.pendingMeta && rev >= this.pendingMeta.rev) {
      this.clearPendingMeta();
    }
    if (this.chunkAssembly && this.chunkAssembly.rev <= rev) {
      this.chunkAssembly = null;
    }

    if (this.pending) {
      const idMatched =
        snap.lastProcessedActionId === this.pending.actionId ||
        snap.lastActionId === this.pending.actionId ||
        Boolean(snap.recentProcessedActionIds?.includes(this.pending.actionId));
      const stateMatched = !idMatched && this.pending.matchesSnapshot(snap);
      if (idMatched || stateMatched) {
        this.pushLog(
          `confirm ${this.pending.actionId} via ${idMatched ? 'snap.actionId' : 'snap.state'}`,
        );
        this.lastRejectReason = null;
        this.clearPending();
      }
    }

    this.receivedSnapshot = true;
    this.syncRetryAttempts = 0;
    if (this.hostMissingTimer !== null) {
      clearTimeout(this.hostMissingTimer);
      this.hostMissingTimer = null;
    }
    this.resolvePendingSyncRequests({ ok: true, phase: nextPhase, rev });
    const clockOffsetMs = (typeof snap.hostNow === 'number' ? snap.hostNow : Date.now()) - Date.now();
    this.callbacks.onStatusChanged('CONNECTED');
    try {
      this.callbacks.onSnapshot(snap, clockOffsetMs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastRejectReason = msg;
      this.pushLog(`snapshot apply error: ${msg}`);
      this.sendClientDiag('snapshot_apply_error', msg);
    }
    this.emitDiagnostics();
  }

  private handleSnapshotMeta(meta: Partial<CloudSnapshotMetaMessage> | undefined): void {
    if (!meta || typeof meta.rev !== 'number' || typeof meta.phase !== 'string') return;
    if (meta.hostBuildId) {
      this.hostBuildId = meta.hostBuildId;
    }
    const targetPhase = meta.phase.toLowerCase();
    const needsSnapshot =
      !this.receivedSnapshot ||
      meta.rev > this.lastVersion ||
      (meta.rev === this.lastVersion && targetPhase !== this.phase);
    if (!needsSnapshot) return;

    const totalChunks = typeof meta.totalChunks === 'number' && meta.totalChunks >= 1 ? meta.totalChunks : 1;
    const chunked = Boolean(meta.chunked) || totalChunks > 1;
    if (this.pendingMeta && this.pendingMeta.rev === meta.rev && this.pendingMeta.phase === targetPhase) {
      return;
    }
    this.clearPendingMeta();
    this.pushLog(
      `recv SNAPSHOT_META rev=${meta.rev} phase=${targetPhase} chunks=${totalChunks} (${meta.bytes ?? '?'}B)`,
    );

    const timer = setTimeout(() => {
      this.pendingMeta = null;
      if (this.disconnected) return;
      if (this.receivedSnapshot && this.lastVersion >= meta.rev! && this.phase === targetPhase) {
        return;
      }
      const hasMissingAssembly =
        chunked &&
        this.chunkAssembly &&
        this.chunkAssembly.rev === meta.rev &&
        this.chunkAssembly.chunks.size > 0;
      const missing: number[] = [];
      if (hasMissingAssembly && this.chunkAssembly) {
        for (let i = 0; i < this.chunkAssembly.total; i += 1) {
          if (!this.chunkAssembly.chunks.has(i)) {
            missing.push(i);
          }
        }
      }

      const fallbackWsRequest = () => {
        if (this.disconnected) return;
        if (this.receivedSnapshot && this.lastVersion >= meta.rev! && this.phase === targetPhase) {
          return;
        }
        if (missing.length > 0) {
          this.pushLog(`chunks missing for rev=${meta.rev} [${missing.join(',')}] -> REQUEST_CHUNKS`);
          void this.sendFromClient(
            'REQUEST_CHUNKS',
            {
              role: this.role,
              rev: meta.rev!,
              missing,
            } satisfies CloudRequestChunksMessage as unknown as Record<string, unknown>,
            'dual_ws_and_http',
          );
          this.sendClientDiag('missing_chunks', `rev=${meta.rev} missing=${missing.join(',')}`);
          return;
        }
        this.pushLog(`meta timeout rev=${meta.rev} phase=${targetPhase} -> request_sync`);
        this.requestSync(true);
        this.sendClientDiag('meta_timeout', `expected rev=${meta.rev} phase=${targetPhase}`);
      };

      // При потере чанков за 700ms приоритетно забираем готовый снапшот из draft_rooms по HTTPS!
      if (this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase)) {
        this.pushLog(
          missing.length > 0
            ? `chunks missing for rev=${meta.rev} [${missing.join(',')}] -> HTTPS draft_rooms fetch`
            : `meta timeout rev=${meta.rev} phase=${targetPhase} -> HTTPS draft_rooms fetch`,
        );
        void this.fetchSnapshotFromDb('missing_chunks', true).then((applied) => {
          if (!applied) {
            fallbackWsRequest();
          }
        });
        return;
      }

      fallbackWsRequest();
    }, CLOUD_CHUNK_MISSING_TIMEOUT_MS);

    this.pendingMeta = {
      rev: meta.rev,
      phase: targetPhase,
      totalChunks,
      chunked,
      timer,
    };
  }

  private handleSnapshotChunk(chunk: Partial<CloudSnapshotChunkMessage> | undefined): void {
    if (
      !chunk ||
      typeof chunk.rev !== 'number' ||
      typeof chunk.index !== 'number' ||
      typeof chunk.total !== 'number' ||
      typeof chunk.payload !== 'string' ||
      chunk.total < 1 ||
      chunk.index < 0 ||
      chunk.index >= chunk.total
    ) {
      return;
    }
    if (chunk.hostBuildId) {
      this.hostBuildId = chunk.hostBuildId;
    }
    if (this.receivedSnapshot && chunk.rev < this.lastVersion) {
      return;
    }
    if (!this.chunkAssembly || chunk.rev > this.chunkAssembly.rev || this.chunkAssembly.total !== chunk.total) {
      this.chunkAssembly = {
        rev: chunk.rev,
        total: chunk.total,
        chunks: new Map<number, string>(),
      };
    }
    this.chunkAssembly.chunks.set(chunk.index, chunk.payload);
    if (this.chunkAssembly.chunks.size < chunk.total) {
      return;
    }

    const parts: string[] = [];
    for (let i = 0; i < chunk.total; i += 1) {
      const part = this.chunkAssembly.chunks.get(i);
      if (typeof part !== 'string') return;
      parts.push(part);
    }
    const joined = parts.join('');
    this.chunkAssembly = null;

    try {
      const parsed = JSON.parse(joined) as PublicDraftSnapshot;
      this.applyIncomingSnapshot(parsed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'chunk JSON parse error';
      this.lastRejectReason = msg;
      this.pushLog(`chunk reassembly parse failed rev=${chunk.rev}: ${msg}`);
      this.sendClientDiag('chunk_parse_error', msg);
      this.requestSync(true);
    }
  }

  private emitDiagnostics(): void {
    this.callbacks.onDiagnosticsChanged?.(this.getDiagnostics());
  }

  public getDiagnostics(): CloudDiagnosticsSnapshot {
    const mode: CloudTransportMode = this.preferHttpTransport ? 'https_fallback' : 'ws';
    return {
      buildId: this.clientBuildId,
      hostBuildId: this.hostBuildId,
      role: this.role,
      roomCode: this.roomId,
      channelName: this.channelName,
      channelStatus: this.channelStatus,
      provider: 'supabase',
      serverUrl: this.config.supabaseUrl,
      transportMode: mode,
      transportLabel: formatCloudTransportLabel(mode),
      lastDbSyncRev: this.lastDbSyncRev,
      lastDbRowFound: this.lastDbRowFound,
      lastDbError: this.lastDbError,
      lastAction: this.lastActionLabel,
      lastSendResult: this.lastSend,
      lastHttpError: this.lastHttpError,
      lastRejectReason: this.lastRejectReason,
      lastSnapshotRev: this.lastVersion,
      last10Logs: this.logs.slice(-10),
    };
  }

  private disableDbFallbackUnavailable(context: string): void {
    if (!this.httpsFallbackAvailable) return;
    this.httpsFallbackAvailable = false;
    this.lastDbError = 'httpsFallback: unavailable';
    this.stopDbPoll();
    this.pushLog(`httpsFallback: unavailable (${context})`);
  }

  private stopDbPoll(): void {
    if (this.dbPollTimer !== null) {
      clearTimeout(this.dbPollTimer);
      this.dbPollTimer = null;
    }
  }

  private clearWsConnectWatchdog(): void {
    if (this.wsConnectWatchdogTimer !== null) {
      clearTimeout(this.wsConnectWatchdogTimer);
      this.wsConnectWatchdogTimer = null;
    }
  }

  private startWsConnectWatchdog(): void {
    this.clearWsConnectWatchdog();
    if (this.disconnected || this.subscribed || !this.httpsFallbackAvailable || !hasSupabaseDbClient(this.supabase)) {
      return;
    }
    this.wsConnectWatchdogTimer = setTimeout(() => {
      this.wsConnectWatchdogTimer = null;
      if (this.disconnected || this.subscribed) return;
      if (!this.preferHttpTransport) {
        this.preferHttpTransport = true;
        this.pushLog(`transport switched: ws -> https_fallback (reason=ws_connect_timeout_${CLOUD_WS_CONNECT_TIMEOUT_MS}ms)`);
      }
      this.callbacks.onStatusChanged(this.receivedSnapshot ? 'CONNECTED' : 'CONNECTING');
      void this.fetchSnapshotFromDb('ws_connect_timeout', !this.receivedSnapshot);
      this.scheduleDbPoll();
    }, CLOUD_WS_CONNECT_TIMEOUT_MS);
  }

  private scheduleDbPoll(): void {
    this.stopDbPoll();
    if (this.disconnected || !this.httpsFallbackAvailable || !hasSupabaseDbClient(this.supabase)) {
      return;
    }
    const isFallback = this.preferHttpTransport || !this.subscribed;
    const intervalMs = isFallback ? CLOUD_DB_POLL_FALLBACK_MS : CLOUD_DB_POLL_HEALTHY_MS;
    this.dbPollTimer = setTimeout(() => {
      this.dbPollTimer = null;
      if (this.disconnected) return;
      void this.fetchSnapshotFromDb(
        isFallback ? 'https_poll' : 'safety_poll',
        !this.receivedSnapshot,
      ).finally(() => {
        if (!this.disconnected) {
          this.scheduleDbPoll();
        }
      });
    }, intervalMs);
  }

  public async fetchSnapshotFromDb(reason = 'manual', forceFull = true): Promise<boolean> {
    if (
      this.disconnected ||
      !this.httpsFallbackAvailable ||
      !hasSupabaseDbClient(this.supabase) ||
      this.dbFetchInFlight
    ) {
      return false;
    }
    this.dbFetchInFlight = true;
    try {
      let needFullFetch = forceFull || !this.receivedSnapshot;
      if (!needFullFetch) {
        const headerRes = await withPromiseTimeout(
          this.supabase
            .from('draft_rooms')
            .select('rev, phase')
            .eq('room_code', this.roomId)
            .maybeSingle(),
          CLOUD_DB_FETCH_TIMEOUT_MS,
          'draft_rooms_header',
        );
        if (headerRes.error) {
          if (isMissingTableError(headerRes.error)) {
            this.disableDbFallbackUnavailable('draft_rooms header');
            return false;
          }
          this.lastDbError = formatDbError(headerRes.error);
          this.emitDiagnostics();
          return false;
        }
        const header = headerRes.data as { rev?: number; phase?: string } | null;
        if (!header || typeof header.rev !== 'number') {
          return false;
        }
        const headerPhase = String(header.phase ?? '').toLowerCase();
        this.lastDbError = null;
        if (header.rev > this.lastVersion || (header.rev === this.lastVersion && headerPhase !== this.phase)) {
          needFullFetch = true;
        } else {
          this.lastDbSyncRev = Math.max(this.lastDbSyncRev, header.rev);
          return false;
        }
      }

      const fullRes = await withPromiseTimeout(
        this.supabase
          .from('draft_rooms')
          .select('*')
          .eq('room_code', this.roomId)
          .maybeSingle(),
        CLOUD_DB_FETCH_TIMEOUT_MS,
        'draft_rooms_select',
      );
      if (fullRes.error) {
        if (isMissingTableError(fullRes.error)) {
          this.disableDbFallbackUnavailable('draft_rooms select');
          return false;
        }
        this.lastDbError = formatDbError(fullRes.error);
        this.emitDiagnostics();
        return false;
      }

      const row = fullRes.data as (Omit<DraftRoomDbRow, 'snapshot'> & { snapshot?: PublicDraftSnapshot | string | null }) | null;
      if (!row) {
        this.lastDbRowFound = false;
        this.emitDiagnostics();
        return false;
      }
      this.lastDbRowFound = true;
      let snap: PublicDraftSnapshot | null = null;
      if (typeof row.snapshot === 'string') {
        try {
          snap = JSON.parse(row.snapshot) as PublicDraftSnapshot;
        } catch (parseErr) {
          this.lastDbError = `invalid_snapshot_json: ${formatDbError(parseErr)}`;
          this.emitDiagnostics();
          return false;
        }
      } else if (row.snapshot && typeof row.snapshot === 'object') {
        snap = row.snapshot;
      }
      if (!snap || snap.version !== 1) {
        this.lastDbError = 'invalid_snapshot_version';
        this.emitDiagnostics();
        return false;
      }
      const snapRev = typeof row.rev === 'number' ? row.rev : (snap.rev ?? snap.stateVersion);
      const snapPhase = normalizeSnapshotPhase(snap);
      this.lastDbSyncRev = Math.max(this.lastDbSyncRev, snapRev);
      this.lastDbError = null;

      const shouldApply =
        !this.receivedSnapshot ||
        snapRev > this.lastVersion ||
        (snapRev === this.lastVersion && snapPhase !== this.phase);
      if (shouldApply) {
        this.pushLog(`db sync rev=${snapRev} (${snapPhase}, reason=${reason})`);
        this.applyIncomingSnapshot(snap);
        return true;
      }
      if (reason === 'manual_sync') {
        this.resolvePendingSyncRequests({ ok: true, phase: this.phase, rev: this.lastVersion });
        this.emitDiagnostics();
        return true;
      }
      this.emitDiagnostics();
      return false;
    } catch (err) {
      if (isMissingTableError(err)) {
        this.disableDbFallbackUnavailable('draft_rooms fetch');
        return false;
      }
      this.lastDbError = formatDbError(err);
      this.emitDiagnostics();
      return false;
    } finally {
      this.dbFetchInFlight = false;
    }
  }

  private async insertActionToDb(
    actionId: string,
    event: 'player_join' | 'player_ready' | 'player_action',
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; detail: string }> {
    if (this.disconnected || !this.httpsFallbackAvailable || !hasSupabaseDbClient(this.supabase)) {
      return { ok: false, detail: 'db:unavailable' };
    }
    try {
      const { error } = await this.supabase.from('draft_actions').insert({
        room_code: this.roomId,
        action_id: actionId,
        sender_role: this.role,
        payload: {
          ...payload,
          event,
          actionId,
        },
      });
      if (error) {
        if (isDuplicateKeyError(error)) {
          this.lastDbError = null;
          return { ok: true, detail: 'db:dup_ok' };
        }
        if (isMissingTableError(error)) {
          this.disableDbFallbackUnavailable('draft_actions insert');
          return { ok: false, detail: 'db:unavailable' };
        }
        this.lastDbError = formatDbError(error);
        this.pushLog(`db insert ${event} err: ${this.lastDbError}`);
        return { ok: false, detail: `db:${this.lastDbError}` };
      }
      this.lastDbError = null;
      this.lastSend = 'db:insert_ok';
      this.pushLog(`db insert ${event} [${actionId}]`);
      return { ok: true, detail: 'db:insert_ok' };
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        return { ok: true, detail: 'db:dup_ok' };
      }
      if (isMissingTableError(err)) {
        this.disableDbFallbackUnavailable('draft_actions insert');
        return { ok: false, detail: 'db:unavailable' };
      }
      this.lastDbError = formatDbError(err);
      this.pushLog(`db insert ${event} exc: ${this.lastDbError}`);
      return { ok: false, detail: `db:${this.lastDbError}` };
    }
  }

  private recordWsFailure(reason: string): void {
    this.wsFailureStreak += 1;
    if (
      !this.preferHttpTransport &&
      (this.wsFailureStreak >= CLOUD_WS_FALLBACK_FAILURE_STREAK || !this.subscribed)
    ) {
      this.preferHttpTransport = true;
      this.pushLog(
        `transport switched: ws -> https_fallback (reason=${reason}, streak=${this.wsFailureStreak})`,
      );
      this.scheduleDbPoll();
    }
  }

  private recordWsHealthy(): void {
    this.wsFailureStreak = 0;
    if (this.preferHttpTransport) {
      this.preferHttpTransport = false;
      this.pushLog('transport restored: https_fallback -> ws (SUBSCRIBED)');
      this.scheduleDbPoll();
    }
  }

  private async sendFromClient(
    event: string,
    payload: Record<string, unknown>,
    preferredMode: 'ws_with_http_fallback' | 'dual_ws_and_http' = 'ws_with_http_fallback',
  ): Promise<ReliableBroadcastResult> {
    const effectiveMode =
      this.preferHttpTransport || !this.subscribed ? 'http_with_ws_fallback' : preferredMode;
    const res = await sendReliableBroadcast({
      channel: this.channel,
      config: this.config,
      channelName: this.channelName,
      subscribed: this.subscribed,
      event,
      payload,
      mode: effectiveMode,
    });
    if (res.wsResult === 'ok') {
      this.wsFailureStreak = 0;
    } else if (
      res.wsResult !== 'skipped_http_primary' &&
      res.wsResult !== 'unsubscribed'
    ) {
      this.recordWsFailure(res.wsResult);
    }
    return res;
  }

  private scheduleReconnect(reason: string): void {
    if (this.disconnected || this.reconnectTimer !== null) return;
    this.reconnectAttempts += 1;
    const delay = getReconnectDelayMs(this.reconnectAttempts);
    this.pushLog(`client reconnect scheduled in ${delay}ms (${reason}, attempt=${this.reconnectAttempts})`);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disconnected) return;
      const stale = this.channel;
      this.channelGeneration += 1;
      this.channelStatus = 'JOINING';
      this.emitDiagnostics();
      void Promise.resolve(this.supabase.removeChannel(stale))
        .catch(() => {})
        .finally(() => {
          if (this.disconnected) return;
          this.channel = this.createChannel();
          this.attachAndSubscribe(this.channel);
        });
    }, delay);
  }

  private attachAndSubscribe(activeChannel: RealtimeChannel): void {
    const generation = this.channelGeneration;
    const isStale = () =>
      this.disconnected || this.channel !== activeChannel || this.channelGeneration !== generation;

    const emitPresence = () => {
      if (isStale()) return;
      const state = activeChannel.presenceState<Record<string, unknown>>();
      const summary = summarizeCloudPresence(state);
      this.callbacks.onPresenceChanged?.(summary);
      if (summary.hostOnline && !this.receivedSnapshot && this.subscribed) {
        this.scheduleRequestSync();
      }
    };

    activeChannel
      .on('presence', { event: 'sync' }, emitPresence)
      .on('presence', { event: 'join' }, emitPresence)
      .on('presence', { event: 'leave' }, emitPresence)
      .on('broadcast', { event: 'ACTION_ACK' }, ({ payload }) => {
        if (isStale()) return;
        const p = payload as { clientId?: string; actionId?: string; hostBuildId?: string } | undefined;
        if (p?.hostBuildId) this.hostBuildId = p.hostBuildId;
        if (p?.clientId !== this.clientId || p?.actionId !== this.pending?.actionId) return;
        this.pushLog(`recv ACTION_ACK ${p.actionId}`);
        this.lastRejectReason = null;
        this.clearPending();
        this.requestSync();
      })
      .on('broadcast', { event: 'ACTION_REJECT' }, ({ payload }) => {
        if (isStale()) return;
        const p = payload as { clientId?: string; actionId?: string; error?: string; hostBuildId?: string } | undefined;
        if (p?.hostBuildId) this.hostBuildId = p.hostBuildId;
        if (p?.clientId !== this.clientId || p?.actionId !== this.pending?.actionId) return;
        const reason = String(p?.error || 'Команда отклонена хостом.');
        this.lastRejectReason = reason;
        this.pushLog(`recv ACTION_REJECT ${p.actionId}: ${reason}`);
        this.clearPending(reason);
        this.requestSync();
      })
      .on('broadcast', { event: 'player_joined' }, ({ payload }) => {
        if (isStale()) return;
        if ((payload as { clientId?: string } | undefined)?.clientId === this.clientId) {
          this.guestRegistered = true;
          this.pushLog('recv player_joined');
        }
      })
      .on('broadcast', { event: 'SNAPSHOT_META' }, ({ payload }) => {
        if (isStale()) return;
        this.handleSnapshotMeta(payload as Partial<CloudSnapshotMetaMessage> | undefined);
      })
      .on('broadcast', { event: 'SNAPSHOT_CHUNK' }, ({ payload }) => {
        if (isStale()) return;
        this.handleSnapshotChunk(payload as Partial<CloudSnapshotChunkMessage> | undefined);
      })
      .on('broadcast', { event: 'state_snapshot' }, ({ payload }) => {
        if (isStale()) return;
        const snap = (payload as { snapshot?: PublicDraftSnapshot } | undefined)?.snapshot;
        if (!snap || snap.version !== 1) return;
        this.applyIncomingSnapshot(snap);
      })
      .on('broadcast', { event: 'event_toast' }, ({ payload }) => {
        if (isStale()) return;
        const toast = payload as PublicEventToast | undefined;
        if (toast && typeof toast.message === 'string') {
          this.callbacks.onToast?.(toast);
        }
      })
      .on('broadcast', { event: 'room_closed' }, ({ payload }) => {
        if (isStale()) return;
        const reason =
          (payload as { reason?: string } | undefined)?.reason ?? 'Хост закрыл комнату.';
        this.pushLog(`recv room_closed: ${reason}`);
        this.callbacks.onRoomClosed(reason);
      });

    this.channelStatus = 'JOINING';
    this.callbacks.onStatusChanged(this.receivedSnapshot ? 'CONNECTED' : 'CONNECTING');
    this.emitDiagnostics();
    this.startWsConnectWatchdog();

    activeChannel.subscribe(async (status, err) => {
      if (isStale()) return;
      console.info('[OnlineSync] client channel status', status);
      this.channelStatus = normalizeChannelStatus(status);
      this.pushLog(`channel status ${status}${err?.message ? ` (${err.message})` : ''}`);

      if (status === 'SUBSCRIBED') {
        this.subscribed = true;
        this.reconnectAttempts = 0;
        this.syncRetryAttempts = 0;
        this.clearWsConnectWatchdog();
        if (this.reconnectTimer !== null) {
          clearTimeout(this.reconnectTimer);
          this.reconnectTimer = null;
          this.pushLog('client reconnect timer cancelled (SUBSCRIBED)');
        }
        this.recordWsHealthy();
        this.callbacks.onStatusChanged(this.receivedSnapshot ? 'CONNECTED' : 'CONNECTING');
        try {
          await activeChannel.track({
            role: this.role,
            name: this.role === 'player' ? this.playerName || undefined : undefined,
            clientId: this.clientId,
            joinedAt: Date.now(),
          } satisfies CloudPresencePayload);
        } catch {
          console.warn('[OnlineSync] client presence track failed');
          this.pushLog('client presence track failed');
        }

        if (isStale()) return;
        if (!this.receivedSnapshot) {
          this.guestRegistered = false;
        }
        this.scheduleRequestSync();
        this.scheduleHostPresenceCheck();
        // Если во время переподключения висела команда — немедленно досылаем её
        if (this.pending) {
          void this.dispatchAttempt(this.pending, 'dual_ws_and_http', 'reconnect');
        }
        clearInterval(this.recoveryTimer);
        this.recoveryTimer = setInterval(() => {
          if (this.disconnected) return;
          if (this.role === 'player' && this.playerName && !this.guestRegistered) {
            this.sendPlayerJoin(this.playerName);
          }
          if (
            (this.waitingForPhase || !this.receivedSnapshot) &&
            monotonicNow() - this.lastSnapshotAtMono >= CLOUD_LOBBY_PING_INTERVAL_MS
          ) {
            this.sendPingPhase();
          }
        }, CLOUD_LOBBY_PING_INTERVAL_MS);
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        this.subscribed = false;
        this.recordWsFailure(err?.message || status);
        const hasDbFallback = this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase);
        if (hasDbFallback) {
          // Мгновенно переходим в рабочий HTTPS-режим (draft_rooms + draft_actions) без фатальной ошибки 1006!
          this.callbacks.onStatusChanged(this.receivedSnapshot ? 'CONNECTED' : 'CONNECTING');
          void this.fetchSnapshotFromDb('ws_error', true);
          this.scheduleDbPoll();
        } else if (this.receivedSnapshot || this.reconnectAttempts < 3) {
          this.callbacks.onStatusChanged(this.receivedSnapshot ? 'RECONNECTING' : 'CONNECTING');
        } else {
          this.callbacks.onStatusChanged('ERROR', formatCloudSocketError(err?.message, status));
        }
        this.scheduleReconnect(status);
      } else if (status === 'CLOSED') {
        this.subscribed = false;
        if (!this.disconnected) {
          const hasDbFallback = this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase);
          if (hasDbFallback) {
            this.recordWsFailure('CLOSED');
            this.callbacks.onStatusChanged(this.receivedSnapshot ? 'CONNECTED' : 'CONNECTING');
            void this.fetchSnapshotFromDb('ws_closed', true);
            this.scheduleDbPoll();
          } else if (this.receivedSnapshot) {
            this.callbacks.onStatusChanged('RECONNECTING');
          }
          this.scheduleReconnect('CLOSED');
        }
      }
    });
  }

  public get playerClientId() {
    return this.clientId;
  }

  public sendPingPhase(): void {
    if (this.disconnected) return;
    if (!this.subscribed && !isLiveSupabaseRestEndpoint(this.config)) return;
    void this.sendFromClient(
      'PING_PHASE',
      {
        role: this.role,
        phase: this.phase,
        lastRev: this.lastVersion,
      } satisfies CloudPingPhaseMessage as unknown as Record<string, unknown>,
      'ws_with_http_fallback',
    );
  }

  public sendClientDiag(reason: string, customError?: string): void {
    if (this.disconnected) return;
    if (!this.subscribed && !isLiveSupabaseRestEndpoint(this.config)) return;
    const nowMono = monotonicNow();
    const lastSent = this.lastDiagSentByReason.get(reason) ?? -Infinity;
    if (nowMono - lastSent < 2000) return;
    this.lastDiagSentByReason.set(reason, nowMono);

    const payload: CloudClientDiagMessage = {
      clientId: this.clientId,
      role: this.role,
      buildId: this.clientBuildId,
      phase: this.phase,
      lastRev: this.lastVersion,
      lastError: (customError ?? this.lastRejectReason ?? this.lastHttpError ?? null)?.slice(0, 180) ?? null,
      channelStatus: this.channelStatus,
      lastSendResult: this.lastSend,
      reason,
    };
    void this.sendFromClient(
      'CLIENT_DIAG',
      payload as unknown as Record<string, unknown>,
      'ws_with_http_fallback',
    );
  }

  public requestSync(preferDual = false): void {
    if (this.disconnected) return;
    if (!this.subscribed && !isLiveSupabaseRestEndpoint(this.config)) return;
    if (this.role === 'player' && this.playerName && !this.guestRegistered) {
      this.sendPlayerJoin(this.playerName);
    }
    void this.sendFromClient(
      'request_sync',
      { role: this.role, lastVersion: this.lastVersion },
      preferDual ? 'dual_ws_and_http' : 'ws_with_http_fallback',
    );
  }

  public requestSyncWithFeedback(timeoutMs = 2500): Promise<ManualSyncFeedbackResult> {
    if (this.disconnected) {
      return Promise.resolve({
        ok: false,
        phase: this.phase,
        rev: this.lastVersion,
        error: 'Нет соединения с комнатой',
      });
    }
    this.requestSync(true);
    const hasDbFallback = this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase);
    return new Promise<ManualSyncFeedbackResult>((resolve) => {
      const entry = {
        resolve,
        timer: setTimeout(() => {
          const idx = this.pendingSyncResolvers.indexOf(entry);
          if (idx >= 0) this.pendingSyncResolvers.splice(idx, 1);
          this.sendClientDiag('manual_sync_timeout', 'Нет ответа от хоста на request_sync');
          resolve({
            ok: false,
            phase: this.phase,
            rev: this.lastVersion,
            error: 'Нет ответа от хоста',
          });
        }, timeoutMs),
      };
      this.pendingSyncResolvers.push(entry);
      if (hasDbFallback) {
        void this.fetchSnapshotFromDb('manual_sync', true);
      }
    });
  }

  private clearPending(error?: string): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    clearTimeout(this.pending.retry1);
    clearTimeout(this.pending.retry2);
    if (this.pending.dbFallbackTimer !== undefined) {
      clearTimeout(this.pending.dbFallbackTimer);
    }
    this.pending = undefined;
    this.callbacks.onPending?.(false, error);
    this.emitDiagnostics();
  }

  private async dispatchAttempt(
    cmd: PendingClientCommand,
    mode: 'ws_with_http_fallback' | 'dual_ws_and_http',
    tag: string,
  ): Promise<void> {
    if (this.disconnected || this.pending?.actionId !== cmd.actionId) return;
    this.lastSend = `${tag}:sending`;
    console.info('[OnlineSync] send action', cmd.label, tag, mode);
    this.pushLog(`send ${cmd.label} (${tag}/${mode})`);
    const res = await this.sendFromClient(cmd.event, cmd.payload, mode);
    if (this.pending?.actionId === cmd.actionId) {
      this.lastSend = res.detail;
      if (res.httpResult && !res.httpResult.ok && res.httpResult.via !== 'skipped') {
        this.lastHttpError = res.httpResult.detail;
      } else if (res.ok) {
        this.lastHttpError = null;
      }
      this.pushLog(`send result ${cmd.actionId}: ${res.detail}`);
    }
  }

  private buildTimeoutErrorMessage(): string {
    if (isBuildVersionMismatch(this.hostBuildId, this.clientBuildId)) {
      return `Нет подтверждения от хоста (несовпадение версий: хост ${this.hostBuildId} ≠ сайт ${this.clientBuildId} — нажмите Ctrl+F5).`;
    }
    if (this.channelStatus !== 'SUBSCRIBED') {
      return `Нет подтверждения от хоста (WS: ${this.channelStatus} · ${this.lastSend}). Запрошена синхронизация.`;
    }
    if (this.lastHttpError) {
      return `Нет подтверждения от хоста (HTTP fallback: ${this.lastHttpError} · ${this.lastSend}). Запрошена синхронизация.`;
    }
    return `Нет подтверждения от хоста 5с (Канал: ${this.roomId} [${this.channelStatus}] · ${this.lastSend} · фаза: ${this.phase}). Запрошена синхронизация.`;
  }

  private sendCommand(
    event: 'player_ready' | 'player_action',
    body: { ready: boolean } | { action: GuestAllowedDraftAction },
  ): void {
    if (this.role !== 'player' || !this.pin || this.pending) return;
    const canTryHttp =
      typeof (this.channel as RealtimeChannel & { httpSend?: unknown }).httpSend === 'function' ||
      isLiveSupabaseRestEndpoint(this.config);
    const canUseDb = this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase);
    if (!this.subscribed && !canTryHttp && !canUseDb) {
      this.callbacks.onPending?.(
        false,
        `Нет связи с комнатой (WS: ${this.channelStatus}). Повторите после подключения.`,
      );
      return;
    }

    const actionId = `${this.commandPrefix}:${++this.commandSequence}`;
    const label = summarizeGuestCommandLabel(event, body, actionId);
    this.lastActionLabel = label;
    this.lastRejectReason = null;
    this.lastHttpError = null;

    const payload: Record<string, unknown> = {
      pin: this.pin,
      clientId: this.clientId,
      actionId,
      ...(this.playerName ? { name: this.playerName } : {}),
      ...body,
    };

    const wsBroken = !this.subscribed || this.preferHttpTransport || this.wsFailureStreak > 0;
    const isCriticalParallelAction =
      event === 'player_ready' ||
      ('action' in body && body.action.type === 'BAN_FORMATION');
    const shouldInsertDbImmediately = canUseDb && (wsBroken || isCriticalParallelAction);

    const cmd: PendingClientCommand = {
      actionId,
      event,
      label,
      payload,
      matchesSnapshot: (snap) => snapshotSatisfiesGuestCommand(snap, event, body),
      dbFallbackTimer:
        canUseDb && !shouldInsertDbImmediately
          ? setTimeout(() => {
              if (this.pending?.actionId === actionId) {
                void this.insertActionToDb(actionId, event, payload);
              }
            }, CLOUD_DB_ACTION_FALLBACK_MS)
          : undefined,
      retry1: setTimeout(() => {
        if (this.pending?.actionId === actionId) {
          void this.dispatchAttempt(cmd, 'dual_ws_and_http', 'retry1');
          if (canUseDb) {
            void this.insertActionToDb(actionId, event, payload);
          }
        }
      }, CLOUD_COMMAND_RETRY_1_MS),
      retry2: setTimeout(() => {
        if (this.pending?.actionId === actionId) {
          void this.dispatchAttempt(cmd, 'dual_ws_and_http', 'retry2');
          if (canUseDb) {
            void this.fetchSnapshotFromDb('retry2', true);
          }
        }
      }, CLOUD_COMMAND_RETRY_2_MS),
      timer: setTimeout(() => {
        if (this.pending?.actionId !== actionId) return;
        const msg = this.buildTimeoutErrorMessage();
        this.pushLog(`timeout ${actionId}: ${msg}`);
        this.clearPending(msg);
        this.sendClientDiag('command_timeout', msg);
        this.requestSync(true);
        if (canUseDb) {
          void this.fetchSnapshotFromDb('command_timeout', true);
        }
      }, CLOUD_COMMAND_TIMEOUT_MS),
    };

    this.pending = cmd;
    this.callbacks.onPending?.(true);
    if (shouldInsertDbImmediately) {
      // Критичные шаги (SET_READY, BAN_FORMATION) и любые ходы при нестабильном WS пишем в draft_actions сразу (0ms)!
      void this.insertActionToDb(actionId, event, payload);
      if (wsBroken) {
        this.scheduleDbPoll();
      }
    }
    if (this.subscribed || canTryHttp) {
      void this.dispatchAttempt(cmd, 'ws_with_http_fallback', 'try1');
    }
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
    if (!this.playerName) return;
    if (this.subscribed) {
      void this.channel
        .track({
          role: 'player',
          name: this.playerName,
          clientId: this.clientId,
          joinedAt: Date.now(),
        } satisfies CloudPresencePayload)
        .catch(() => {
          console.warn('[OnlineSync] presence track failed');
          this.pushLog('presence track failed');
        });
    }
    const joinPayload: CloudPlayerJoinMessage = {
      pin: this.pin,
      clientId: this.clientId,
      name: this.playerName,
    };
    const joinKey = `join:${this.roomId}:${this.clientId}:${this.playerName}`;
    const canUseDb = this.httpsFallbackAvailable && hasSupabaseDbClient(this.supabase);
    if (canUseDb && (!this.subscribed || this.preferHttpTransport || this.lastDbJoinKey !== joinKey)) {
      this.lastDbJoinKey = joinKey;
      void this.insertActionToDb(joinKey, 'player_join', joinPayload as unknown as Record<string, unknown>);
      void this.fetchSnapshotFromDb('player_join', true);
    }
    if (!this.subscribed && !isLiveSupabaseRestEndpoint(this.config)) return;
    this.pushLog(`send player_join (${this.playerName})`);
    void this.sendFromClient(
      'player_join',
      joinPayload as unknown as Record<string, unknown>,
      'ws_with_http_fallback',
    );
  }

  public sendPlayerReady(ready: boolean): void {
    this.sendCommand('player_ready', { ready });
  }

  public sendPlayerAction(action: GuestAllowedDraftAction): void {
    this.sendCommand('player_action', { action });
  }

  public async disconnect(): Promise<void> {
    this.disconnected = true;
    this.channelGeneration += 1;
    clearInterval(this.recoveryTimer);
    this.stopDbPoll();
    this.clearWsConnectWatchdog();
    if (this.initialDbRetryTimer !== null) {
      clearTimeout(this.initialDbRetryTimer);
      this.initialDbRetryTimer = null;
    }
    this.clearPending();
    this.clearPendingMeta();
    this.chunkAssembly = null;
    this.resolvePendingSyncRequests({
      ok: false,
      phase: this.phase,
      rev: this.lastVersion,
      error: 'Отключено',
    });
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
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
    this.channelStatus = 'CLOSED';
    this.emitDiagnostics();
    await this.supabase.removeChannel(this.channel);
    this.supabase.realtime.disconnect();
  }
}
