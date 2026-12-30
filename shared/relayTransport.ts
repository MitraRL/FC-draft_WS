import { io, type Socket } from 'socket.io-client';
import { getClientBuildId } from './buildInfo';
import {
  CLOUD_COMMAND_RETRY_1_MS,
  CLOUD_COMMAND_RETRY_2_MS,
  CLOUD_COMMAND_TIMEOUT_MS,
  CLOUD_HEARTBEAT_INTERVAL_MS,
  CLOUD_SYNC_DEBOUNCE_MS,
  authorizeCloudPlayerAction,
  authorizeCloudPlayerJoin,
  authorizeCloudPlayerReady,
  buildCloudChannelName,
  createDebouncedSyncResponder,
  formatCloudTransportLabel,
  getCloudPayloadByteLength,
  normalizeRelayServerUrl,
  normalizeSnapshotPhase,
  snapshotSatisfiesGuestCommand,
  summarizeGuestCommandLabel,
  type CloudChannelSocketStatus,
  type CloudClientDiagMessage,
  type CloudClientTransportCallbacks,
  type CloudDiagnosticsSnapshot,
  type CloudHostTransportCallbacks,
  type CloudPlayerJoinMessage,
  type CloudPresenceSummary,
  type CloudTransportMode,
  type GuestAllowedDraftAction,
  type IOnlineClientTransport,
  type IOnlineHostTransport,
  type ManualSyncFeedbackResult,
} from './cloudRealtime';
import {
  monotonicNow,
  type PublicDraftSnapshot,
  type PublicEventToast,
} from './publicSnapshot';
import type { CloudConnectionTestResult } from './types';

export type RelayEngineTransportName = 'websocket' | 'polling';

const MAX_DIAGNOSTIC_LOGS = 20;
const RELAY_SECRET_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const RELAY_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const WS_DROP_WINDOW_MS = 60_000;
const WS_DROP_THRESHOLD = 2;
const RELAY_PREFER_POLLING_PREFIX = 'fc27_relay_prefer_polling:';

function getPreferPollingStorageKey(relayServerUrl: string): string {
  return `${RELAY_PREFER_POLLING_PREFIX}${relayServerUrl}`;
}

export function readRelayPreferPollingPreference(relayServerUrl: string): boolean {
  const clean = normalizeRelayServerUrl(relayServerUrl);
  if (!clean) return false;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage.getItem(getPreferPollingStorageKey(clean)) === '1';
    }
  } catch {
    // ignore storage errors in restricted contexts
  }
  return false;
}

export function writeRelayPreferPollingPreference(relayServerUrl: string, preferPolling: boolean): void {
  const clean = normalizeRelayServerUrl(relayServerUrl);
  if (!clean) return;
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      const key = getPreferPollingStorageKey(clean);
      if (preferPolling) {
        window.sessionStorage.setItem(key, '1');
      } else {
        window.sessionStorage.removeItem(key);
      }
    }
  } catch {
    // ignore storage errors
  }
}

function isWebSocketConnectError(
  err: unknown,
  activeTransport: RelayEngineTransportName,
  configuredFirstTransport?: RelayEngineTransportName,
): boolean {
  const msg =
    err && typeof err === 'object' && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : String(err ?? '');
  if (/websocket/i.test(msg)) return true;
  const desc =
    err && typeof err === 'object' && 'description' in err
      ? String((err as { description?: unknown }).description ?? '')
      : '';
  if (/websocket/i.test(desc)) return true;
  if (configuredFirstTransport === 'websocket' && activeTransport === 'websocket') {
    return /transport|1006|econnreset|closed/i.test(msg);
  }
  return false;
}

function isAbnormalWsDisconnectReason(reason: string): boolean {
  return (
    reason === 'transport error' ||
    reason === 'transport close' ||
    reason === 'ping timeout'
  );
}

function pruneWsDropTimestamps(timestamps: number[], nowMono: number): void {
  while (timestamps.length > 0 && nowMono - timestamps[0]! > WS_DROP_WINDOW_MS) {
    timestamps.shift();
  }
}

interface SocketIoEngineLike {
  transport?: { name?: string };
  on?: (ev: string, fn: (arg?: unknown) => void) => void;
}

function readSocketEngine(socket: Socket): SocketIoEngineLike | undefined {
  return (socket.io as unknown as { engine?: SocketIoEngineLike })?.engine;
}

function randomChars(length: number, alphabet: string): string {
  const bytes = new Uint8Array(length);
  if (typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < length; i += 1) {
    out += alphabet[bytes[i]! % alphabet.length];
  }
  return out;
}

function formatLogStamp(): string {
  const d = new Date();
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  const ms = String(d.getMilliseconds()).padStart(3, '0');
  return `${hh}:${mm}:${ss}.${ms}`;
}

function readSocketEngineTransport(socket: Socket): RelayEngineTransportName {
  const name = (socket.io as unknown as { engine?: { transport?: { name?: string } } })?.engine?.transport?.name;
  return name === 'polling' ? 'polling' : 'websocket';
}

function toRelayTransportMode(engineName: RelayEngineTransportName): CloudTransportMode {
  return engineName === 'polling' ? 'relay_polling' : 'relay_websocket';
}

function parseSnapshotSafe(raw: unknown): PublicDraftSnapshot | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw) as PublicDraftSnapshot;
      return parsed && parsed.version === 1 ? parsed : null;
    } catch {
      return null;
    }
  }
  if (typeof raw === 'object') {
    const snap = raw as PublicDraftSnapshot;
    return snap.version === 1 ? snap : null;
  }
  return null;
}

/**
 * Проверяет доступность собственного Socket.IO релей-сервера через `GET <relayUrl>/health`.
 */
export async function testRelayServerConnection(
  relayServerUrl: string,
  timeoutMs = 5000,
): Promise<CloudConnectionTestResult> {
  const cleanUrl = normalizeRelayServerUrl(relayServerUrl);
  if (!cleanUrl) {
    return {
      ok: false,
      error: 'Укажите корректный URL релей-сервера (например, https://xxx.amvera.io или http://localhost:3001).',
    };
  }

  const startedAt = monotonicNow();
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const resp = await fetch(`${cleanUrl}/health?t=${Date.now()}`, {
      method: 'GET',
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!resp.ok) {
      return {
        ok: false,
        error: `Сервер ответил HTTP ${resp.status} на /health.`,
      };
    }
    const json = (await resp.json()) as {
      ok?: unknown;
      rooms?: unknown;
      buildId?: unknown;
    } | null;
    if (!json || json.ok !== true) {
      return {
        ok: false,
        error: 'Некорректный ответ /health (ожидается { ok: true }).',
      };
    }
    return {
      ok: true,
      latencyMs: Math.max(1, Math.round(monotonicNow() - startedAt)),
      buildId: typeof json.buildId === 'string' ? json.buildId : null,
      rooms: typeof json.rooms === 'number' ? json.rooms : 0,
      provider: 'relay',
    };
  } catch (err) {
    const isTimeout = err instanceof Error && err.name === 'AbortError';
    return {
      ok: false,
      error: isTimeout
        ? `Таймаут подключения к ${cleanUrl}/health (${Math.round(timeoutMs / 1000)}с).`
        : `Не удалось связаться с ${cleanUrl}: ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

export interface RelayHostTransportOptions {
  relayServerUrl: string;
  roomId: string;
  playerPin: string;
  hostName: string;
  hostClientId: string;
  hostBuildId?: string;
  transports?: RelayEngineTransportName[];
  callbacks: CloudHostTransportCallbacks;
}

/**
 * Авторитетный транспорт хоста поверх собственного Node.js + Socket.IO релей-сервера.
 * - Подключается с официальным порядком `transports: ['polling', 'websocket']` и `tryAllTransports: true`
 * - При `websocket error`, обрыве WS после апгрейда или 2 обрывах WS за 60с мгновенно переходит
 *   в чистый HTTP Long-Polling (`transports: ['polling']`, `upgrade: false`) на текущую сессию
 * - Мгновенно перепубликует состояние при реконнекте и забирает буферизованные действия клиента
 */
export class RelayHostTransport implements IOnlineHostTransport {
  private readonly relayServerUrl: string;
  private readonly roomId: string;
  private readonly channelName: string;
  private readonly hostSecret: string;
  private readonly hostBuildId: string;
  private readonly playerPin: string;
  private readonly callbacks: CloudHostTransportCallbacks;
  private readonly syncResponder: ReturnType<typeof createDebouncedSyncResponder>;
  private readonly allowPollingFallback: boolean;
  private socket: Socket;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private connected = false;
  private preferPolling = false;
  private upgradedToWebSocket = false;
  private readonly wsDropTimestamps: number[] = [];
  private engineTransport: RelayEngineTransportName = 'polling';
  private channelStatus: CloudChannelSocketStatus = 'CONNECTING';
  private lastPublishedVersion = -1;
  private lastPublishedActionId: string | undefined;
  private lastActionId?: string;
  private readonly recentActionIds: string[] = [];
  private readonly accepted = new Set<string>();
  private lastActionLabel: string | null = null;
  private lastSendResult = '—';
  private lastRejectReason: string | null = null;
  private lastError: string | null = null;
  private readonly logs: string[] = [];

  constructor(options: RelayHostTransportOptions) {
    this.relayServerUrl = normalizeRelayServerUrl(options.relayServerUrl);
    this.roomId = options.roomId.trim().toUpperCase();
    this.channelName = buildCloudChannelName(this.roomId);
    this.hostSecret = randomChars(24, RELAY_SECRET_ALPHABET);
    this.hostBuildId = (options.hostBuildId ?? getClientBuildId()).trim() || 'dev';
    this.playerPin = options.playerPin;
    this.callbacks = options.callbacks;

    const requestedTransports: RelayEngineTransportName[] =
      options.transports && options.transports.length > 0
        ? [...options.transports]
        : ['polling', 'websocket'];
    this.allowPollingFallback = requestedTransports.includes('polling');

    const persistedPolling =
      !options.transports && this.allowPollingFallback && readRelayPreferPollingPreference(this.relayServerUrl);
    if ((requestedTransports.length === 1 && requestedTransports[0] === 'polling') || persistedPolling) {
      this.preferPolling = true;
    }

    const activeTransports: RelayEngineTransportName[] = this.preferPolling
      ? ['polling']
      : requestedTransports;
    this.engineTransport = activeTransports[0] === 'websocket' ? 'websocket' : 'polling';

    this.syncResponder = createDebouncedSyncResponder(() => {
      this.broadcastSnapshot(true);
    }, CLOUD_SYNC_DEBOUNCE_MS);

    this.socket = this.createSocket(activeTransports, !this.preferPolling);
    this.attachListeners(this.socket);
  }

  private createSocket(transports: RelayEngineTransportName[], upgrade: boolean): Socket {
    return io(this.relayServerUrl, {
      transports,
      upgrade,
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 600,
      reconnectionDelayMax: 3000,
      timeout: 10000,
      forceNew: true,
    });
  }

  private downgradeToPolling(reason: string): void {
    if (this.closed || !this.allowPollingFallback) return;
    const wasPreferPolling = this.preferPolling;
    this.preferPolling = true;
    writeRelayPreferPollingPreference(this.relayServerUrl, true);
    this.upgradedToWebSocket = false;

    const ioOpts = this.socket.io.opts as { transports?: string[]; upgrade?: boolean };
    ioOpts.transports = ['polling'];
    ioOpts.upgrade = false;

    // Если уже живое polling-соединение — просто запрещаем апгрейд без разрыва!
    if (this.connected && readSocketEngineTransport(this.socket) === 'polling') {
      this.engineTransport = 'polling';
      if (!wasPreferPolling) {
        this.pushLog(`relay host downgrade WS -> HTTP Polling (${reason}) [live polling kept]`);
      }
      return;
    }

    if (wasPreferPolling && this.connected) {
      return;
    }

    this.connected = false;
    this.stopHeartbeat();
    this.engineTransport = 'polling';
    this.channelStatus = 'JOINING';
    this.pushLog(`relay host downgrade WS -> HTTP Polling (${reason}) [fast reconnect]`);
    this.callbacks.onStatusChanged?.('RECONNECTING');

    const stale = this.socket;
    stale.removeAllListeners();
    stale.io.removeAllListeners();
    stale.disconnect();

    this.socket = this.createSocket(['polling'], false);
    this.attachListeners(this.socket);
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

  private emitDiagnostics(): void {
    this.callbacks.onDiagnosticsChanged?.(this.getDiagnostics());
  }

  public getDiagnostics(): CloudDiagnosticsSnapshot {
    const mode = toRelayTransportMode(this.engineTransport);
    return {
      buildId: this.hostBuildId,
      hostBuildId: this.hostBuildId,
      role: 'host',
      roomCode: this.roomId,
      channelName: this.channelName,
      channelStatus: this.channelStatus,
      provider: 'relay',
      serverUrl: this.relayServerUrl,
      transportMode: mode,
      transportLabel: formatCloudTransportLabel(mode),
      lastDbSyncRev: this.lastPublishedVersion,
      lastDbError: this.lastError,
      lastAction: this.lastActionLabel,
      lastSendResult: this.lastSendResult,
      lastHttpError: this.lastError,
      lastRejectReason: this.lastRejectReason,
      lastSnapshotRev: this.lastPublishedVersion,
      last10Logs: this.logs.slice(-10),
    };
  }

  private syncEngineTransport(tag: string): void {
    const next = readSocketEngineTransport(this.socket);
    const changed = next !== this.engineTransport;
    this.engineTransport = next;
    const label = formatCloudTransportLabel(toRelayTransportMode(next));
    if (changed || tag === 'connect') {
      this.pushLog(`relay ${tag}: ${label} (${this.relayServerUrl})`);
    } else {
      this.emitDiagnostics();
    }
  }

  private attachListeners(socket: Socket): void {
    this.channelStatus = 'JOINING';
    this.callbacks.onStatusChanged?.('CONNECTING');
    this.emitDiagnostics();

    const hookedEngines = new WeakSet<object>();
    const bindEngineListeners = () => {
      if (this.closed || this.socket !== socket) return;
      const engine = readSocketEngine(socket);
      if (!engine || hookedEngines.has(engine)) return;
      hookedEngines.add(engine);
      engine.on?.('upgrade', (rawTr) => {
        if (this.closed || this.socket !== socket) return;
        const tr = rawTr as { name?: string } | undefined;
        const upgraded: RelayEngineTransportName = tr?.name === 'polling' ? 'polling' : 'websocket';
        if (upgraded === 'websocket') {
          this.upgradedToWebSocket = true;
        }
        if (upgraded !== this.engineTransport) {
          this.engineTransport = upgraded;
          this.pushLog(`relay transport upgraded -> ${formatCloudTransportLabel(toRelayTransportMode(upgraded))}`);
        }
      });
      engine.on?.('upgradeError', (err) => {
        if (this.closed || this.socket !== socket) return;
        const errMsg = err && typeof err === 'object' && 'message' in err
          ? String((err as { message?: unknown }).message)
          : 'upgradeError';
        this.downgradeToPolling(`upgradeError: ${errMsg}`);
      });
    };

    socket.io.on('open', bindEngineListeners);
    bindEngineListeners();

    socket.on('connect', () => {
      if (this.closed || this.socket !== socket) return;
      this.connected = true;
      this.channelStatus = 'SUBSCRIBED';
      this.lastError = null;
      this.syncEngineTransport('connect');
      if (this.engineTransport === 'polling') {
        this.upgradedToWebSocket = false;
      } else if (this.allowPollingFallback) {
        // Апгрейд до WS мог завершиться до события namespace `connect`
        this.upgradedToWebSocket = true;
      }

      bindEngineListeners();

      this.callbacks.onStatusChanged?.('CONNECTED');
      this.broadcastSnapshot(true);
      this.startHeartbeat();
    });

    socket.on('disconnect', (reason) => {
      if (this.closed || this.socket !== socket) return;
      const prevTransport = this.engineTransport;
      const wasUpgraded = this.upgradedToWebSocket;
      this.connected = false;
      this.channelStatus = 'CLOSED';
      this.stopHeartbeat();
      this.pushLog(`relay host disconnected (${reason})`);

      if (
        !this.preferPolling &&
        this.allowPollingFallback &&
        prevTransport === 'websocket' &&
        isAbnormalWsDisconnectReason(reason)
      ) {
        const nowMono = monotonicNow();
        this.wsDropTimestamps.push(nowMono);
        pruneWsDropTimestamps(this.wsDropTimestamps, nowMono);
        if (
          reason === 'transport error' ||
          wasUpgraded ||
          this.wsDropTimestamps.length >= WS_DROP_THRESHOLD
        ) {
          this.downgradeToPolling(`disconnect:${reason}`);
          return;
        }
      }

      this.callbacks.onStatusChanged?.('RECONNECTING');
    });

    socket.on('connect_error', (err) => {
      if (this.closed || this.socket !== socket) return;
      this.connected = false;
      this.channelStatus = 'CHANNEL_ERROR';
      this.lastError = err?.message ? String(err.message).slice(0, 140) : 'connect_error';
      this.pushLog(`relay host connect_error: ${this.lastError}`);

      const firstConfigured = (socket.io.opts as { transports?: RelayEngineTransportName[] })?.transports?.[0];
      if (
        !this.preferPolling &&
        this.allowPollingFallback &&
        isWebSocketConnectError(err, this.engineTransport, firstConfigured)
      ) {
        this.downgradeToPolling(`connect_error: ${this.lastError}`);
        return;
      }

      this.callbacks.onStatusChanged?.('RECONNECTING');
    });

    socket.on('room:presence', (summary: Partial<CloudPresenceSummary> | undefined) => {
      if (this.closed || this.socket !== socket || !summary) return;
      this.callbacks.onPresenceChanged({
        hostOnline: Boolean(summary.hostOnline),
        playerOnline: Boolean(summary.playerOnline),
        playerName: typeof summary.playerName === 'string' ? summary.playerName : null,
        spectatorCount: typeof summary.spectatorCount === 'number' ? summary.spectatorCount : 0,
      });
    });

    socket.on('host:request_sync', (req: { role?: string; lastVersion?: number } | undefined) => {
      if (this.closed || this.socket !== socket) return;
      this.pushLog(`relay recv request_sync (role=${req?.role ?? '?'} lastRev=${req?.lastVersion ?? '?'})`);
      this.syncResponder.trigger();
    });

    socket.on('host:client_diag', (diag: Partial<CloudClientDiagMessage> | undefined) => {
      if (this.closed || this.socket !== socket || !diag) return;
      const errText = diag.lastError ? String(diag.lastError).slice(0, 140) : 'none';
      this.pushLog(
        `[CLIENT_DIAG] role=${diag.role ?? '?'} build=${diag.buildId ?? '?'} phase=${diag.phase ?? '?'} rev=${diag.lastRev ?? -1} ch=${diag.channelStatus ?? '?'} reason=${diag.reason ?? '?'} err=${errText}`,
      );
    });

    socket.on(
      'host:client_action',
      (msg: { event?: string; actionId?: string; payload?: Record<string, unknown>; queued?: boolean } | undefined) => {
        if (this.closed || this.socket !== socket || !msg || !msg.payload || typeof msg.payload !== 'object') return;
        const mergedPayload: Record<string, unknown> = {
          ...msg.payload,
          ...(msg.actionId && !msg.payload.actionId ? { actionId: msg.actionId } : {}),
        };
        if (msg.event === 'player_join') {
          const auth = authorizeCloudPlayerJoin(mergedPayload, this.playerPin);
          if (!auth.ok) {
            this.pushLog(`relay reject player_join (${auth.error})`);
            return;
          }
          this.pushLog(`relay recv player_join (${auth.payload.name})${msg.queued ? ' [queued]' : ''}`);
          this.callbacks.onPlayerJoin(auth.payload);
          this.socket.emit('host:player_joined', {
            roomCode: this.roomId,
            hostSecret: this.hostSecret,
            clientId: auth.payload.clientId,
          });
        } else if (msg.event === 'player_ready') {
          const auth = authorizeCloudPlayerReady(mergedPayload, this.playerPin);
          this.handleCommand(
            mergedPayload,
            'SET_READY',
            auth.ok ? () => this.callbacks.onPlayerReady(auth.payload) : auth.error,
          );
        } else if (msg.event === 'player_action') {
          const auth = authorizeCloudPlayerAction(mergedPayload, this.playerPin);
          this.handleCommand(
            mergedPayload,
            auth.ok ? auth.payload.action.type : 'ACTION',
            auth.ok ? () => this.callbacks.onPlayerAction(auth.payload) : auth.error,
          );
        }
      },
    );
  }

  private handleCommand(payload: unknown, type: string, apply: string | (() => string | void)): void {
    const request = payload as { clientId?: string; actionId?: string } | null;
    const actionId =
      typeof request?.actionId === 'string' && request.actionId.trim()
        ? request.actionId.trim()
        : undefined;
    const key = actionId ? `${request?.clientId ?? ''}:${actionId}` : undefined;
    this.lastActionLabel = actionId ? `${type} [${actionId}]` : type;
    this.pushLog(`relay recv ${this.lastActionLabel}`);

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
      wasDuplicate = true;
      this.pushLog(`relay idempotent dup ${actionId} -> re-ACK + snapshot`);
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
      this.pushLog(`relay reject ${type}: ${error}`);
    } else {
      this.lastRejectReason = null;
    }

    if (actionId && this.connected) {
      this.socket.emit('host:ack', {
        roomCode: this.roomId,
        hostSecret: this.hostSecret,
        clientId: request?.clientId,
        actionId,
        ok: !error,
        error: error ?? null,
        hostBuildId: this.hostBuildId,
      });
    }

    if (!wasDuplicate && !error && this.lastPublishedVersion === versionBefore) {
      this.broadcastSnapshot(true);
    } else if (error) {
      this.broadcastSnapshot(true);
    }
    this.emitDiagnostics();
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      if (!this.connected || this.closed) return;
      this.broadcastSnapshot(true);
    }, CLOUD_HEARTBEAT_INTERVAL_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  public triggerSyncResponse(): void {
    if (!this.closed) {
      this.syncResponder.trigger();
    }
  }

  public broadcastSnapshot(force = false): PublicDraftSnapshot {
    const fresh = this.callbacks.buildSnapshot(Date.now());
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

    const sendRev = fresh.rev ?? fresh.stateVersion;
    const sendPhase = normalizeSnapshotPhase(fresh);
    const isNewPublish =
      this.lastPublishedVersion !== sendRev ||
      this.lastPublishedActionId !== fresh.lastActionId ||
      force;

    this.lastPublishedVersion = sendRev;
    this.lastPublishedActionId = fresh.lastActionId;

    if (!this.closed && this.connected) {
      const sizeBytes = getCloudPayloadByteLength(JSON.stringify(fresh));
      const transportLabel = formatCloudTransportLabel(toRelayTransportMode(this.engineTransport));
      this.socket.emit(
        'host:publish',
        {
          roomCode: this.roomId,
          hostSecret: this.hostSecret,
          rev: sendRev,
          phase: sendPhase,
          hostBuildId: this.hostBuildId,
          snapshot: fresh,
        },
        (ack: { ok?: boolean; rev?: number; error?: string } | undefined) => {
          if (this.closed) return;
          if (ack?.ok) {
            this.lastSendResult = `${transportLabel}:ok`;
            this.lastError = null;
            if (isNewPublish) {
              this.pushLog(
                `pub snap phase=${sendPhase} rev=${sendRev} bytes=${sizeBytes} via=${transportLabel}`,
              );
            }
          } else {
            this.lastError = ack?.error || 'host_publish_failed';
            this.lastSendResult = `${transportLabel}:err(${this.lastError})`;
            this.pushLog(`relay pub snap err rev=${sendRev}: ${this.lastError}`);
          }
        },
      );
    }

    return fresh;
  }

  public broadcastToast(toast: PublicEventToast): void {
    if (!this.connected || this.closed) return;
    this.socket.emit('host:toast', {
      roomCode: this.roomId,
      hostSecret: this.hostSecret,
      toast,
    });
  }

  public async closeRoom(reason = 'Хост закрыл комнату.'): Promise<void> {
    this.closed = true;
    this.syncResponder.cancel();
    this.stopHeartbeat();

    if (this.connected) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 1200);
        this.socket.emit(
          'host:close',
          {
            roomCode: this.roomId,
            hostSecret: this.hostSecret,
            reason,
          },
          () => {
            clearTimeout(timer);
            resolve();
          },
        );
      });
    }

    this.connected = false;
    this.channelStatus = 'CLOSED';
    this.emitDiagnostics();
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }
}

interface PendingRelayCommand {
  actionId: string;
  event: 'player_ready' | 'player_action';
  label: string;
  payload: Record<string, unknown>;
  matchesSnapshot: (snap: PublicDraftSnapshot) => boolean;
  timer: ReturnType<typeof setTimeout>;
  retry1: ReturnType<typeof setTimeout>;
  retry2: ReturnType<typeof setTimeout>;
}

export interface RelayClientTransportOptions {
  relayServerUrl: string;
  roomId: string;
  role: 'player' | 'spectator';
  clientId: string;
  pin?: string;
  playerName?: string;
  clientBuildId?: string;
  transports?: RelayEngineTransportName[];
  callbacks: CloudClientTransportCallbacks;
}

/**
 * Клиентский транспорт гостя и наблюдателя поверх собственного Node.js + Socket.IO релей-сервера.
 * - Стартует в официальном порядке `transports: ['polling', 'websocket']` (`tryAllTransports: true`),
 *   сначала устанавливая надёжный HTTP Long-Polling и мягко апгрейдясь до WebSocket.
 * - При `websocket error`, обрыве WS после апгрейда или 2 обрывах WS за 60с мгновенно фиксируется
 *   в чистом `relay (polling)` (`upgrade: false`, запоминает в `sessionStorage`), быстро переподключается
 *   без 5-секундной задержки и автоматически доотправляет отложенное действие (`BAN_FORMATION`, `PICK`, `BAN`).
 */
export class RelayClientTransport implements IOnlineClientTransport {
  private readonly relayServerUrl: string;
  private readonly roomId: string;
  private readonly channelName: string;
  private readonly clientBuildId: string;
  private readonly role: 'player' | 'spectator';
  private readonly pin: string;
  private readonly clientId: string;
  private playerName: string;
  private readonly callbacks: CloudClientTransportCallbacks;
  private readonly allowPollingFallback: boolean;
  private socket: Socket;
  private readonly commandPrefix = randomChars(12, RELAY_CODE_ALPHABET);
  private commandSequence = 0;
  private disconnected = false;
  private connected = false;
  private preferPolling = false;
  private upgradedToWebSocket = false;
  private readonly wsDropTimestamps: number[] = [];
  private receivedSnapshot = false;
  private guestRegistered = false;
  private roomFound: boolean | null = null;
  private engineTransport: RelayEngineTransportName = 'polling';
  private channelStatus: CloudChannelSocketStatus = 'CONNECTING';
  private hostBuildId: string | null = null;
  private phase = 'lobby';
  private lastVersion = -1;
  private lastActionLabel: string | null = null;
  private lastSendResult = '—';
  private lastError: string | null = null;
  private lastRejectReason: string | null = null;
  private pending?: PendingRelayCommand;
  private joinRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly logs: string[] = [];

  constructor(options: RelayClientTransportOptions) {
    this.relayServerUrl = normalizeRelayServerUrl(options.relayServerUrl);
    this.roomId = options.roomId.trim().toUpperCase();
    this.channelName = buildCloudChannelName(this.roomId);
    this.clientBuildId = (options.clientBuildId ?? getClientBuildId()).trim() || 'dev';
    this.role = options.role;
    this.pin = options.pin ?? '';
    this.clientId = options.clientId;
    this.playerName = options.playerName ?? '';
    this.callbacks = options.callbacks;

    const requestedTransports: RelayEngineTransportName[] =
      options.transports && options.transports.length > 0
        ? [...options.transports]
        : ['polling', 'websocket'];
    this.allowPollingFallback = requestedTransports.includes('polling');

    const persistedPolling =
      !options.transports && this.allowPollingFallback && readRelayPreferPollingPreference(this.relayServerUrl);
    if ((requestedTransports.length === 1 && requestedTransports[0] === 'polling') || persistedPolling) {
      this.preferPolling = true;
    }

    const activeTransports: RelayEngineTransportName[] = this.preferPolling
      ? ['polling']
      : requestedTransports;
    this.engineTransport = activeTransports[0] === 'websocket' ? 'websocket' : 'polling';

    this.socket = this.createSocket(activeTransports, !this.preferPolling);
    this.attachListeners(this.socket);
  }

  private createSocket(transports: RelayEngineTransportName[], upgrade: boolean): Socket {
    return io(this.relayServerUrl, {
      transports,
      upgrade,
      tryAllTransports: true,
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 600,
      reconnectionDelayMax: 3000,
      timeout: 10000,
      forceNew: true,
    });
  }

  private refreshPendingTimeoutForReconnect(cmd: PendingRelayCommand): void {
    clearTimeout(cmd.timer);
    cmd.timer = setTimeout(() => {
      if (this.pending?.actionId !== cmd.actionId) return;
      this.handlePendingCommandTimeout(cmd);
    }, CLOUD_COMMAND_TIMEOUT_MS);
  }

  private downgradeToPolling(reason: string): void {
    if (this.disconnected || !this.allowPollingFallback) return;
    const wasPreferPolling = this.preferPolling;
    this.preferPolling = true;
    writeRelayPreferPollingPreference(this.relayServerUrl, true);
    this.upgradedToWebSocket = false;

    const ioOpts = this.socket.io.opts as { transports?: string[]; upgrade?: boolean };
    ioOpts.transports = ['polling'];
    ioOpts.upgrade = false;

    // Если сокет уже подключён по polling (например, upgradeError при попытке апгрейда в WS) —
    // оставляем живое соединение без разрыва и просто блокируем будущие апгрейды.
    if (this.connected && readSocketEngineTransport(this.socket) === 'polling') {
      this.engineTransport = 'polling';
      if (!wasPreferPolling) {
        this.pushLog(`relay client downgrade WS -> HTTP Polling (${reason}) [live polling kept]`);
      }
      return;
    }

    if (wasPreferPolling && this.connected) {
      return;
    }

    this.connected = false;
    this.clearJoinRetryTimer();
    this.engineTransport = 'polling';
    this.channelStatus = 'JOINING';
    this.pushLog(`relay client downgrade WS -> HTTP Polling (${reason}) [fast reconnect]`);
    this.callbacks.onStatusChanged(this.receivedSnapshot ? 'RECONNECTING' : 'CONNECTING');

    if (this.pending) {
      this.refreshPendingTimeoutForReconnect(this.pending);
    }

    const stale = this.socket;
    stale.removeAllListeners();
    stale.io.removeAllListeners();
    stale.disconnect();

    this.socket = this.createSocket(['polling'], false);
    this.attachListeners(this.socket);
  }

  public get playerClientId(): string {
    return this.clientId;
  }

  private pushLog(entry: string): void {
    const stamped = `${formatLogStamp()} ${entry}`;
    this.logs.push(stamped);
    if (this.logs.length > MAX_DIAGNOSTIC_LOGS) {
      this.logs.splice(0, this.logs.length - MAX_DIAGNOSTIC_LOGS);
    }
    this.emitDiagnostics();
  }

  private emitDiagnostics(): void {
    this.callbacks.onDiagnosticsChanged?.(this.getDiagnostics());
  }

  public getDiagnostics(): CloudDiagnosticsSnapshot {
    const mode = toRelayTransportMode(this.engineTransport);
    return {
      buildId: this.clientBuildId,
      hostBuildId: this.hostBuildId,
      role: this.role,
      roomCode: this.roomId,
      channelName: this.channelName,
      channelStatus: this.channelStatus,
      provider: 'relay',
      serverUrl: this.relayServerUrl,
      transportMode: mode,
      transportLabel: formatCloudTransportLabel(mode),
      lastDbSyncRev: this.lastVersion,
      lastDbRowFound: this.roomFound,
      lastDbError: this.lastError,
      lastAction: this.lastActionLabel,
      lastSendResult: this.lastSendResult,
      lastHttpError: this.lastError,
      lastRejectReason: this.lastRejectReason,
      lastSnapshotRev: this.lastVersion,
      last10Logs: this.logs.slice(-10),
    };
  }

  private clearJoinRetryTimer(): void {
    if (this.joinRetryTimer !== null) {
      clearTimeout(this.joinRetryTimer);
      this.joinRetryTimer = null;
    }
  }

  private scheduleJoinRetry(): void {
    this.clearJoinRetryTimer();
    if (this.disconnected || this.receivedSnapshot || !this.connected) return;
    this.joinRetryTimer = setTimeout(() => {
      this.joinRetryTimer = null;
      if (!this.disconnected && !this.receivedSnapshot && this.connected) {
        this.emitClientJoin('retry');
      }
    }, 1500);
  }

  private applyIncomingSnapshot(rawSnap: unknown): void {
    const snap = parseSnapshotSafe(rawSnap);
    if (!snap) return;
    const rev = snap.rev ?? snap.stateVersion ?? 0;
    if (this.receivedSnapshot && rev < this.lastVersion) {
      return;
    }
    if (snap.hostBuildId) {
      this.hostBuildId = snap.hostBuildId;
    }
    const nextPhase = normalizeSnapshotPhase(snap);
    this.lastVersion = rev;
    this.phase = nextPhase;
    this.roomFound = true;
    this.lastError = null;
    this.clearJoinRetryTimer();

    if (
      this.role === 'player' &&
      this.playerName &&
      (snap.phase === 'DRAFTING' ||
        snap.lobby.participants.some((p) => p.role === 'GUEST' && p.connected))
    ) {
      this.guestRegistered = true;
    }

    if (this.pending) {
      const idMatched =
        snap.lastProcessedActionId === this.pending.actionId ||
        snap.lastActionId === this.pending.actionId ||
        Boolean(snap.recentProcessedActionIds?.includes(this.pending.actionId));
      const stateMatched = !idMatched && this.pending.matchesSnapshot(snap);
      if (idMatched || stateMatched) {
        this.pushLog(`relay confirm ${this.pending.actionId} via ${idMatched ? 'snap.actionId' : 'snap.state'}`);
        this.lastRejectReason = null;
        this.clearPending();
      }
    }

    this.receivedSnapshot = true;
    const clockOffsetMs = (typeof snap.hostNow === 'number' ? snap.hostNow : Date.now()) - Date.now();
    this.callbacks.onStatusChanged('CONNECTED');
    try {
      this.callbacks.onSnapshot(snap, clockOffsetMs);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.lastRejectReason = msg;
      this.pushLog(`relay snapshot apply error: ${msg}`);
      this.sendClientDiag('snapshot_apply_error', msg);
    }
    this.emitDiagnostics();
  }

  private emitClientJoin(tag: string): void {
    if (this.disconnected || !this.connected) return;
    this.socket.emit(
      'client:join',
      {
        roomCode: this.roomId,
        role: this.role,
        clientId: this.clientId,
        name: this.role === 'player' ? this.playerName || undefined : undefined,
      },
      (ack: {
        ok?: boolean;
        roomFound?: boolean;
        rev?: number;
        phase?: string | null;
        hostBuildId?: string | null;
        snapshot?: PublicDraftSnapshot | null;
        presence?: CloudPresenceSummary;
        error?: string;
      } | undefined) => {
        if (this.disconnected) return;
        if (!ack || !ack.ok) {
          this.lastError = ack?.error || 'client_join_failed';
          this.pushLog(`relay client:join (${tag}) failed: ${this.lastError}`);
          this.scheduleJoinRetry();
          return;
        }
        if (ack.hostBuildId) {
          this.hostBuildId = ack.hostBuildId;
        }
        if (ack.presence) {
          this.callbacks.onPresenceChanged?.(ack.presence);
        }
        this.roomFound = Boolean(ack.roomFound);
        if (ack.roomFound && ack.snapshot) {
          this.pushLog(`relay join (${tag}): instant snapshot rev=${ack.rev ?? '?'} phase=${ack.phase ?? '?'}`);
          this.applyIncomingSnapshot(ack.snapshot);
        } else {
          this.pushLog(`relay join (${tag}): room #${this.roomId} not yet published, waiting...`);
          this.scheduleJoinRetry();
        }
        if (this.role === 'player' && this.playerName && !this.guestRegistered) {
          this.sendPlayerJoin(this.playerName);
        }
        if (this.pending) {
          this.emitClientAction(this.pending, 'reconnect');
        }
      },
    );
  }

  private attachListeners(socket: Socket): void {
    this.channelStatus = 'JOINING';
    this.callbacks.onStatusChanged(this.receivedSnapshot ? 'RECONNECTING' : 'CONNECTING');
    this.emitDiagnostics();

    const hookedEngines = new WeakSet<object>();
    const bindEngineListeners = () => {
      if (this.disconnected || this.socket !== socket) return;
      const engine = readSocketEngine(socket);
      if (!engine || hookedEngines.has(engine)) return;
      hookedEngines.add(engine);
      engine.on?.('upgrade', (rawTr) => {
        if (this.disconnected || this.socket !== socket) return;
        const tr = rawTr as { name?: string } | undefined;
        const upgraded: RelayEngineTransportName = tr?.name === 'polling' ? 'polling' : 'websocket';
        if (upgraded === 'websocket') {
          this.upgradedToWebSocket = true;
        }
        if (upgraded !== this.engineTransport) {
          this.engineTransport = upgraded;
          this.pushLog(`relay client upgraded -> ${formatCloudTransportLabel(toRelayTransportMode(upgraded))}`);
        }
      });
      engine.on?.('upgradeError', (err) => {
        if (this.disconnected || this.socket !== socket) return;
        const errMsg = err && typeof err === 'object' && 'message' in err
          ? String((err as { message?: unknown }).message)
          : 'upgradeError';
        this.downgradeToPolling(`upgradeError: ${errMsg}`);
      });
    };

    socket.io.on('open', bindEngineListeners);
    bindEngineListeners();

    socket.on('connect', () => {
      if (this.disconnected || this.socket !== socket) return;
      this.connected = true;
      this.channelStatus = 'SUBSCRIBED';
      this.lastError = null;
      this.engineTransport = readSocketEngineTransport(socket);
      if (this.engineTransport === 'polling') {
        this.upgradedToWebSocket = false;
      } else if (this.allowPollingFallback) {
        // Апгрейд до WS мог завершиться до события namespace `connect`
        this.upgradedToWebSocket = true;
      }
      const label = formatCloudTransportLabel(toRelayTransportMode(this.engineTransport));
      this.pushLog(`relay client connected: ${label} (${this.relayServerUrl})`);

      bindEngineListeners();

      this.emitClientJoin('connect');
    });

    socket.on('disconnect', (reason) => {
      if (this.disconnected || this.socket !== socket) return;
      const prevTransport = this.engineTransport;
      const wasUpgraded = this.upgradedToWebSocket;
      this.connected = false;
      this.channelStatus = 'CLOSED';
      this.pushLog(`relay client disconnected (${reason})`);

      if (
        !this.preferPolling &&
        this.allowPollingFallback &&
        prevTransport === 'websocket' &&
        isAbnormalWsDisconnectReason(reason)
      ) {
        const nowMono = monotonicNow();
        this.wsDropTimestamps.push(nowMono);
        pruneWsDropTimestamps(this.wsDropTimestamps, nowMono);
        if (
          reason === 'transport error' ||
          wasUpgraded ||
          this.wsDropTimestamps.length >= WS_DROP_THRESHOLD
        ) {
          this.downgradeToPolling(`disconnect:${reason}`);
          return;
        }
      }

      this.callbacks.onStatusChanged(this.receivedSnapshot ? 'RECONNECTING' : 'CONNECTING');
    });

    socket.on('connect_error', (err) => {
      if (this.disconnected || this.socket !== socket) return;
      this.connected = false;
      this.channelStatus = 'CHANNEL_ERROR';
      this.lastError = err?.message ? String(err.message).slice(0, 140) : 'connect_error';
      this.pushLog(`relay client connect_error: ${this.lastError}`);

      const firstConfigured = (socket.io.opts as { transports?: RelayEngineTransportName[] })?.transports?.[0];
      if (
        !this.preferPolling &&
        this.allowPollingFallback &&
        isWebSocketConnectError(err, this.engineTransport, firstConfigured)
      ) {
        this.downgradeToPolling(`connect_error: ${this.lastError}`);
        return;
      }

      this.callbacks.onStatusChanged(this.receivedSnapshot ? 'RECONNECTING' : 'CONNECTING');
    });

    socket.on('room:snapshot', (msg: { snapshot?: PublicDraftSnapshot; hostBuildId?: string } | undefined) => {
      if (this.disconnected || this.socket !== socket || !msg) return;
      if (msg.hostBuildId) {
        this.hostBuildId = msg.hostBuildId;
      }
      this.applyIncomingSnapshot(msg.snapshot);
    });

    socket.on(
      'room:action_result',
      (msg: { clientId?: string; actionId?: string; ok?: boolean; error?: string | null; hostBuildId?: string } | undefined) => {
        if (this.disconnected || this.socket !== socket || !msg) return;
        if (msg.hostBuildId) this.hostBuildId = msg.hostBuildId;
        if (msg.clientId !== this.clientId || msg.actionId !== this.pending?.actionId) return;
        if (msg.ok) {
          this.pushLog(`relay ACTION_ACK ${msg.actionId}`);
          this.lastRejectReason = null;
          this.clearPending();
        } else {
          const reason = String(msg.error || 'Команда отклонена хостом.');
          this.lastRejectReason = reason;
          this.pushLog(`relay ACTION_REJECT ${msg.actionId}: ${reason}`);
          this.clearPending(reason);
          this.requestSync();
        }
      },
    );

    socket.on('room:player_joined', (msg: { clientId?: string } | undefined) => {
      if (this.disconnected || this.socket !== socket) return;
      if (msg?.clientId === this.clientId) {
        this.guestRegistered = true;
        this.pushLog('relay recv player_joined');
      }
    });

    socket.on('room:presence', (summary: Partial<CloudPresenceSummary> | undefined) => {
      if (this.disconnected || this.socket !== socket || !summary) return;
      this.callbacks.onPresenceChanged?.({
        hostOnline: Boolean(summary.hostOnline),
        playerOnline: Boolean(summary.playerOnline),
        playerName: typeof summary.playerName === 'string' ? summary.playerName : null,
        spectatorCount: typeof summary.spectatorCount === 'number' ? summary.spectatorCount : 0,
      });
    });

    socket.on('room:toast', (toast: PublicEventToast | undefined) => {
      if (this.disconnected || this.socket !== socket || !toast || typeof toast.message !== 'string') return;
      this.callbacks.onToast?.(toast);
    });

    socket.on('room:closed', (msg: { reason?: string } | undefined) => {
      if (this.disconnected || this.socket !== socket) return;
      const reason = msg?.reason || 'Хост закрыл комнату.';
      this.pushLog(`relay room_closed: ${reason}`);
      this.callbacks.onRoomClosed(reason);
    });
  }

  public requestSync(): void {
    if (this.disconnected || !this.connected) return;
    if (this.role === 'player' && this.playerName && !this.guestRegistered) {
      this.sendPlayerJoin(this.playerName);
    }
    this.socket.emit(
      'client:request_sync',
      {
        roomCode: this.roomId,
        role: this.role,
        lastVersion: this.lastVersion,
      },
      (ack: { ok?: boolean; snapshot?: PublicDraftSnapshot; rev?: number; phase?: string } | undefined) => {
        if (this.disconnected) return;
        if (ack?.ok && ack.snapshot) {
          this.applyIncomingSnapshot(ack.snapshot);
        }
      },
    );
  }

  public requestSyncWithFeedback(timeoutMs = 2500): Promise<ManualSyncFeedbackResult> {
    if (this.disconnected) {
      return Promise.resolve({
        ok: false,
        phase: this.phase,
        rev: this.lastVersion,
        error: 'Нет соединения с сервером',
      });
    }
    if (!this.connected) {
      this.socket.connect();
      return Promise.resolve({
        ok: false,
        phase: this.phase,
        rev: this.lastVersion,
        error: this.lastError ? `Нет связи: ${this.lastError}` : 'Подключение к релей-серверу…',
      });
    }
    if (this.role === 'player' && this.playerName && !this.guestRegistered) {
      this.sendPlayerJoin(this.playerName);
    }

    return new Promise<ManualSyncFeedbackResult>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        resolve({
          ok: false,
          phase: this.phase,
          rev: this.lastVersion,
          error: 'Таймаут ответа от релей-сервера',
        });
      }, timeoutMs);

      this.socket.emit(
        'client:request_sync',
        {
          roomCode: this.roomId,
          role: this.role,
          lastVersion: this.lastVersion,
        },
        (ack: {
          ok?: boolean;
          roomFound?: boolean;
          rev?: number;
          phase?: string;
          snapshot?: PublicDraftSnapshot;
          error?: string;
        } | undefined) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (ack?.ok && ack.snapshot) {
            this.applyIncomingSnapshot(ack.snapshot);
            resolve({
              ok: true,
              phase: ack.phase ?? this.phase,
              rev: typeof ack.rev === 'number' ? ack.rev : this.lastVersion,
            });
            return;
          }
          if (ack?.roomFound === false) {
            this.roomFound = false;
            this.emitDiagnostics();
            resolve({
              ok: false,
              phase: this.phase,
              rev: this.lastVersion,
              error: `Комната #${this.roomId} пока не найдена на сервере`,
            });
            return;
          }
          resolve({
            ok: false,
            phase: this.phase,
            rev: this.lastVersion,
            error: ack?.error || 'Нет ответа от релей-сервера',
          });
        },
      );
    });
  }

  public sendClientDiag(reason: string, customError?: string): void {
    if (this.disconnected || !this.connected) return;
    const diag: CloudClientDiagMessage = {
      clientId: this.clientId,
      role: this.role,
      buildId: this.clientBuildId,
      phase: this.phase,
      lastRev: this.lastVersion,
      lastError: (customError ?? this.lastRejectReason ?? this.lastError ?? null)?.slice(0, 180) ?? null,
      channelStatus: this.channelStatus,
      lastSendResult: this.lastSendResult,
      reason,
    };
    this.socket.emit('client:diag', {
      roomCode: this.roomId,
      diag,
    });
  }

  public sendPlayerJoin(name: string): void {
    if (this.role !== 'player' || !this.pin) return;
    this.playerName = name.trim();
    if (!this.playerName || this.disconnected || !this.connected) return;
    const joinPayload: CloudPlayerJoinMessage = {
      pin: this.pin,
      clientId: this.clientId,
      name: this.playerName,
    };
    const joinActionId = `join:${this.roomId}:${this.clientId}:${this.playerName}`;
    this.pushLog(`relay send player_join (${this.playerName})`);
    this.socket.emit(
      'client:action',
      {
        roomCode: this.roomId,
        actionId: joinActionId,
        event: 'player_join',
        payload: joinPayload,
      },
      (ack: { ok?: boolean; queued?: boolean; error?: string } | undefined) => {
        if (this.disconnected) return;
        const label = formatCloudTransportLabel(toRelayTransportMode(this.engineTransport));
        this.lastSendResult = ack?.ok
          ? `${label}:${ack.queued ? 'queued' : 'ok'}`
          : `${label}:err(${ack?.error ?? 'fail'})`;
        this.emitDiagnostics();
      },
    );
  }

  private clearPending(error?: string): void {
    if (!this.pending) return;
    clearTimeout(this.pending.timer);
    clearTimeout(this.pending.retry1);
    clearTimeout(this.pending.retry2);
    this.pending = undefined;
    this.callbacks.onPending?.(false, error);
    this.emitDiagnostics();
  }

  private emitClientAction(cmd: PendingRelayCommand, tag: string): void {
    if (this.disconnected || this.pending?.actionId !== cmd.actionId) return;
    const label = formatCloudTransportLabel(toRelayTransportMode(this.engineTransport));
    this.lastSendResult = `${label}:${tag}:sending`;
    this.pushLog(`relay send ${cmd.label} (${tag}/${label})`);
    if (!this.connected) return;
    this.socket.emit(
      'client:action',
      {
        roomCode: this.roomId,
        actionId: cmd.actionId,
        event: cmd.event,
        payload: cmd.payload,
      },
      (ack: { ok?: boolean; queued?: boolean; error?: string } | undefined) => {
        if (this.disconnected || this.pending?.actionId !== cmd.actionId) return;
        if (ack?.ok) {
          this.lastSendResult = `${label}:${ack.queued ? 'queued' : 'ok'}`;
          this.lastError = null;
        } else {
          this.lastError = ack?.error || 'client_action_failed';
          this.lastSendResult = `${label}:err(${this.lastError})`;
        }
        this.emitDiagnostics();
      },
    );
  }

  private handlePendingCommandTimeout(cmd: PendingRelayCommand): void {
    if (this.pending?.actionId !== cmd.actionId) return;
    const transportLabel = formatCloudTransportLabel(toRelayTransportMode(this.engineTransport));
    const transportReconnecting =
      !this.connected ||
      this.channelStatus === 'CLOSED' ||
      this.channelStatus === 'CHANNEL_ERROR' ||
      this.channelStatus === 'CONNECTING' ||
      this.channelStatus === 'JOINING';
    const msg = transportReconnecting
      ? `Нет подтверждения от хоста: переподключение транспорта (${transportLabel}${this.lastError ? ` · ${this.lastError}` : ` · ${this.channelStatus}`}). Запрошена синхронизация.`
      : `Нет подтверждения от хоста 5с (${transportLabel} · ${this.lastSendResult} · фаза: ${this.phase}). Запрошена синхронизация.`;
    this.pushLog(`relay timeout ${cmd.actionId}: ${msg}`);
    this.clearPending(msg);
    this.sendClientDiag('command_timeout', msg);
    this.requestSync();
  }

  private sendCommand(
    event: 'player_ready' | 'player_action',
    body: { ready: boolean } | { action: GuestAllowedDraftAction },
  ): void {
    if (this.role !== 'player' || !this.pin || this.pending) return;
    const actionId = `${this.commandPrefix}:${++this.commandSequence}`;
    const label = summarizeGuestCommandLabel(event, body, actionId);
    this.lastActionLabel = label;
    this.lastRejectReason = null;

    const payload: Record<string, unknown> = {
      pin: this.pin,
      clientId: this.clientId,
      actionId,
      ...(this.playerName ? { name: this.playerName } : {}),
      ...body,
    };

    const cmd: PendingRelayCommand = {
      actionId,
      event,
      label,
      payload,
      matchesSnapshot: (snap) => snapshotSatisfiesGuestCommand(snap, event, body),
      retry1: setTimeout(() => {
        if (this.pending?.actionId === actionId) {
          this.emitClientAction(cmd, 'retry1');
        }
      }, CLOUD_COMMAND_RETRY_1_MS),
      retry2: setTimeout(() => {
        if (this.pending?.actionId === actionId) {
          this.emitClientAction(cmd, 'retry2');
          this.requestSync();
        }
      }, CLOUD_COMMAND_RETRY_2_MS),
      timer: setTimeout(() => {
        this.handlePendingCommandTimeout(cmd);
      }, CLOUD_COMMAND_TIMEOUT_MS),
    };

    this.pending = cmd;
    this.callbacks.onPending?.(true);
    this.emitClientAction(cmd, 'try1');
  }

  public sendPlayerReady(ready: boolean): void {
    this.sendCommand('player_ready', { ready });
  }

  public sendPlayerAction(action: GuestAllowedDraftAction): void {
    this.sendCommand('player_action', { action });
  }

  public async disconnect(): Promise<void> {
    this.disconnected = true;
    this.clearJoinRetryTimer();
    this.clearPending();
    this.connected = false;
    this.channelStatus = 'CLOSED';
    this.emitDiagnostics();
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }
}
