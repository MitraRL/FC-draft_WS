import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import { getClientBuildId, isBuildVersionMismatch } from '@shared/buildInfo';
import {
  CloudClientTransport,
  CloudHostTransport,
  buildCloudInviteUrls,
  detectBrowserRelayServerUrl,
  formatCloudSocketError,
  formatCloudTransportLabel,
  generateCloudPlayerPin,
  generateCloudRoomId,
  isCloudSupabaseConfigured,
  isOnlineTransportConfigured,
  isRawSocketClosedError,
  isRelayServerConfigured,
  normalizeRelayServerUrl,
  parseCloudUrlParams,
  resolveActiveOnlineProvider,
  resolveCloudOnlineConfig,
  type CloudChannelSocketStatus,
  type CloudDiagnosticsSnapshot,
  type CloudTransportMode,
  type GuestAllowedDraftAction,
  type IOnlineClientTransport,
  type IOnlineHostTransport,
} from '@shared/cloudRealtime';
import { RelayClientTransport, RelayHostTransport } from '@shared/relayTransport';
import {
  DEFAULT_DRAFT_SETTINGS,
  applyDraftAction,
  createInitialDraftState,
  getEffectiveTurnChooserSide,
  getOppositeSide,
  isRoundIntroActive,
  normalizeDraftFormationSettings,
} from '@shared/engine/draftEngine';
import { FORMATIONS } from '@shared/formations';
import {
  buildPublicDraftSnapshot,
  computeMonotonicRemainingMs,
  hydratePublicSnapshotToRoomSnapshot,
  monotonicNow,
} from '@shared/publicSnapshot';
import {
  HARD_MIN_OVR,
  type ActionActor,
  type AppMode,
  type CloudOnlineConfig,
  type ConnectedParticipant,
  type ControlMode,
  type DraftAction,
  type DraftCard,
  type DraftSettings,
  type DraftState,
  type FormationId,
  type GeneratedDraftPack,
  type JoinRoomAck,
  type JoinRoomPayload,
  type LobbyState,
  type OnlineTransportProvider,
  type PlayerSide,
  type PublicRoomMeta,
  type RoomSnapshot,
  type SessionIdentity,
  type SessionPhase,
  type SocketDraftActionAck,
  type SocketSimpleAck,
  type TunnelState,
  type WatchRoomAck,
} from '@shared/types';
import { checkAndAutoReloadIfOutdated } from '../utils/cacheBust';
import { readRecentDraftSessions, rememberDraftSession } from '../utils/recentDraftSessions';
import {
  getPinFromCurrentUrl,
  getWatchCodeFromCurrentUrl,
  parseInviteUrl,
} from '../utils/inviteUrl';

const CLIENT_ID_STORAGE_KEY = 'fc27_draft_client_id';
const ACTIVE_GUEST_SESSION_KEY = 'fc27_draft_active_guest_session';
const ACTIVE_CLOUD_GUEST_KEY = 'fc27_draft_active_cloud_guest_v1';

interface StoredGuestSession {
  serverUrl: string;
  pin: string;
  name: string;
  clientId: string;
}

interface StoredCloudGuestSession {
  roomId: string;
  pin: string;
  name: string;
  clientId: string;
}

interface CloudHostRoomRuntime {
  roomId: string;
  playerPin: string;
  provider: OnlineTransportProvider;
  stateVersion: number;
  customPack: GeneratedDraftPack | null;
  sourceCards: readonly DraftCard[] | null;
  lobbyState: LobbyState;
  draftState: DraftState | null;
  transport: IOnlineHostTransport;
}

const GUEST_ALLOWED_ACTIONS = new Set<DraftAction['type']>([
  'BAN_FORMATION',
  'BAN_CARD',
  'PICK_CARD',
  'SELECT_SLOT',
  'CANCEL_SLOT_SELECTION',
  'SWAP_SLOTS',
  'OPEN_PANDORA',
]);

function getOrCreateClientId(): string {
  if (typeof window === 'undefined') {
    return `client-${Date.now()}`;
  }
  try {
    const existing = window.sessionStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    window.sessionStorage.setItem(CLIENT_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `c-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  }
}

function saveGuestSession(session: StoredGuestSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!session) {
      window.sessionStorage.removeItem(ACTIVE_GUEST_SESSION_KEY);
    } else {
      window.sessionStorage.setItem(ACTIVE_GUEST_SESSION_KEY, JSON.stringify(session));
    }
  } catch {
    // Игнорируем ограничения приватного режима браузера
  }
}

function loadGuestSession(): StoredGuestSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_GUEST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGuestSession>;
    if (parsed.serverUrl && parsed.pin && parsed.name && parsed.clientId) {
      return parsed as StoredGuestSession;
    }
    return null;
  } catch {
    return null;
  }
}

function saveCloudGuestSession(session: StoredCloudGuestSession | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (!session) {
      window.sessionStorage.removeItem(ACTIVE_CLOUD_GUEST_KEY);
    } else {
      window.sessionStorage.setItem(ACTIVE_CLOUD_GUEST_KEY, JSON.stringify(session));
    }
  } catch {
    // Игнорируем ограничения хранилища
  }
}

function loadCloudGuestSession(): StoredCloudGuestSession | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.sessionStorage.getItem(ACTIVE_CLOUD_GUEST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredCloudGuestSession>;
    if (parsed.roomId && parsed.pin && parsed.name && parsed.clientId) {
      return parsed as StoredCloudGuestSession;
    }
    return null;
  } catch {
    return null;
  }
}

export type ConnectionStatus = 'DISCONNECTED' | 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR';

export interface DraftSessionController {
  phase: SessionPhase;
  appMode: AppMode | null;
  isElectron: boolean;
  isCloudConfigured: boolean;
  onlineTransportProvider?: OnlineTransportProvider;
  resolvedCloudConfig: CloudOnlineConfig;
  cloudJoinPending: { roomId: string; pin: string } | null;
  connectionStatus: ConnectionStatus;
  errorMessage: string | null;
  clearError: () => void;

  identity: SessionIdentity | null;
  lobby: LobbyState | null;
  draft: DraftState | null;
  publicRoomMeta: PublicRoomMeta | null;
  invitePinFromUrl: string;
  watchCodeFromUrl: string;
  isBusy: boolean;
  commandPending?: boolean;
  requestSync?: () => void;
  triggerManualSync?: () => Promise<void>;
  syncFeedback?: { ok: boolean; text: string } | null;
  clientBuildId?: string;
  hostBuildId?: string | null;
  isBuildMismatch?: boolean;
  cloudChannelStatus?: CloudChannelSocketStatus;
  cloudTransportMode?: CloudTransportMode;
  cloudTransportLabel?: string;
  cloudDiagnostics?: CloudDiagnosticsSnapshot | null;
  cloudRoomCode?: string | null;
  getDiagnosticsReport?: () => string;
  getShortStatusSummary?: () => string;
  reportClientError?: (message: string) => void;

  isHost: boolean;
  isWatchSpectator: boolean;
  spectatorCount: number;
  myParticipant: ConnectedParticipant | null;
  opponentParticipant: ConnectedParticipant | null;
  canActNow: boolean;
  isSpectatorNow: boolean;
  retryWatch: () => Promise<boolean>;

  createOnlineRoom: (options: {
    hostName: string;
    formationId: FormationId;
    controlMode: ControlMode;
    hostSide?: PlayerSide;
    settings?: Partial<DraftSettings>;
    customPack?: GeneratedDraftPack | null;
    sourceCards?: readonly DraftCard[];
    transport?: 'CLOUD' | 'LAN';
  }) => Promise<boolean>;

  activateReserveLanRoom: (customPack?: GeneratedDraftPack | null) => Promise<boolean>;

  joinOnlineRoom: (options: {
    inviteUrl: string;
    pin?: string;
    playerName: string;
  }) => Promise<boolean>;

  completeCloudGuestJoin: (playerName: string) => Promise<boolean>;

  startLocalDraft: (options: {
    controlMode: ControlMode;
    formationId: FormationId;
    redName: string;
    blueName: string;
    settings?: Partial<DraftSettings>;
    customPack?: GeneratedDraftPack | null;
    sourceCards?: readonly DraftCard[];
  }) => void;

  toggleReady: () => Promise<void>;
  setHostSide: (side: PlayerSide) => Promise<void>;
  randomizeSides: () => Promise<void>;
  setControlMode: (mode: ControlMode) => Promise<void>;
  setFormation: (formationId: FormationId) => Promise<void>;
  updateLobbyConfig: (payload: {
    settings?: Partial<DraftSettings>;
    customPack?: GeneratedDraftPack | null;
  }) => Promise<void>;
  startOnlineDraft: (
    customPack?: GeneratedDraftPack | null,
    sourceCards?: readonly DraftCard[],
  ) => Promise<void>;
  returnToLobby: () => Promise<void>;

  startTunnel: (provider: import('@shared/types').PublicProvider) => Promise<void>;
  stopTunnel: () => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;

  dispatchDraftAction: (action: DraftAction) => Promise<{
    ok: boolean;
    error?: string;
    message?: string;
    awaitingSlotSelection?: boolean;
  }>;

  leaveSession: () => Promise<void>;
}

/**
 * Единый клиентский хук управления сессией драфта:
 * 1) Облачный режим (GitHub Pages + Supabase Realtime Broadcast/Presence, авторитетный хост в .exe);
 * 2) Резервный сетевой режим (встроенный сервер Express + Socket.IO + LAN/туннель);
 * 3) Локальный режим на одном ПК / режим ведущего.
 */
export function useDraftSession(
  savedCloudConfig?: Partial<CloudOnlineConfig> | null,
): DraftSessionController {
  const isElectron = typeof window !== 'undefined' && Boolean(window.electronBridge);
  const resolvedCloudConfig = useMemo(
    () => resolveCloudOnlineConfig(savedCloudConfig),
    [savedCloudConfig],
  );
  const onlineTransportProvider = useMemo(
    () => resolveActiveOnlineProvider(resolvedCloudConfig),
    [resolvedCloudConfig],
  );
  const isCloudConfigured = useMemo(
    () => isOnlineTransportConfigured(resolvedCloudConfig),
    [resolvedCloudConfig],
  );

  const parsedCloudUrl = useMemo(
    () => (typeof window !== 'undefined' ? parseCloudUrlParams(window.location.search) : { role: 'none' as const }),
    [],
  );
  const invitePinFromUrl = useMemo(() => {
    if (parsedCloudUrl.role !== 'none') return '';
    return getPinFromCurrentUrl();
  }, [parsedCloudUrl.role]);
  const watchCodeFromUrl = useMemo(() => getWatchCodeFromCurrentUrl(), []);

  const [phase, setPhase] = useState<SessionPhase>('START');
  const [appMode, setAppMode] = useState<AppMode | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>(() =>
    !isElectron && (parsedCloudUrl.role === 'spectator' || parsedCloudUrl.role === 'player' || Boolean(watchCodeFromUrl))
      ? 'CONNECTING'
      : 'DISCONNECTED',
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState<boolean>(() =>
    !isElectron && (parsedCloudUrl.role === 'spectator' || Boolean(watchCodeFromUrl)),
  );

  const [commandPending, setCommandPending] = useState(false);
  const [cloudChannelStatus, setCloudChannelStatus] = useState<CloudChannelSocketStatus>('IDLE');
  const [cloudTransportMode, setCloudTransportMode] = useState<CloudTransportMode>('ws');
  const [cloudDiagnostics, setCloudDiagnostics] = useState<CloudDiagnosticsSnapshot | null>(null);
  const cloudTransportLabel = useMemo(
    () => cloudDiagnostics?.transportLabel ?? formatCloudTransportLabel(cloudTransportMode),
    [cloudDiagnostics?.transportLabel, cloudTransportMode],
  );
  const [cloudRoomCode, setCloudRoomCode] = useState<string | null>(() =>
    !isElectron && parsedCloudUrl.role !== 'none' ? parsedCloudUrl.roomId : null,
  );
  const [hostBuildId, setHostBuildId] = useState<string | null>(null);
  const clientBuildId = useMemo(() => getClientBuildId(), []);
  const isBuildMismatch = useMemo(
    () => isBuildVersionMismatch(hostBuildId, clientBuildId),
    [clientBuildId, hostBuildId],
  );
  useEffect(() => {
    if (!isBuildMismatch || isElectron) return;
    void checkAndAutoReloadIfOutdated({
      currentBuildId: clientBuildId,
      targetHintBuildId: hostBuildId,
      isElectron,
    });
  }, [clientBuildId, hostBuildId, isBuildMismatch, isElectron]);
  const cloudDiagnosticsRef = useRef<CloudDiagnosticsSnapshot | null>(null);
  const [syncFeedback, setSyncFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const syncFeedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const snapshotClockAnchorRef = useRef<{
    monoAtMs: number;
    side: PlayerSide;
    remainingMs: number;
  } | null>(null);

  const showSyncFeedback = useCallback((ok: boolean, text: string) => {
    if (syncFeedbackTimerRef.current !== null) {
      clearTimeout(syncFeedbackTimerRef.current);
    }
    setSyncFeedback({ ok, text });
    syncFeedbackTimerRef.current = setTimeout(() => {
      syncFeedbackTimerRef.current = null;
      setSyncFeedback(null);
    }, 3000);
  }, []);

  const requestSync = useCallback(() => cloudClientRef.current?.requestSync(true), []);

  const triggerManualSync = useCallback(async () => {
    if (cloudClientRef.current) {
      const res = await cloudClientRef.current.requestSyncWithFeedback(2500);
      if (res.ok) {
        showSyncFeedback(true, `Синхр. ОК · phase: ${res.phase} · rev ${res.rev}`);
      } else {
        showSyncFeedback(false, res.error || 'Нет ответа от хоста');
      }
      return;
    }
    if (cloudHostRef.current) {
      const snap = cloudHostRef.current.transport.broadcastSnapshot(true);
      const p = (snap.draft?.status ?? snap.phase).toLowerCase();
      showSyncFeedback(true, `Синхр. ОК · phase: ${p} · rev ${snap.rev ?? snap.stateVersion}`);
    }
  }, [showSyncFeedback]);

  const reportClientError = useCallback((message: string) => {
    cloudClientRef.current?.sendClientDiag('render_error', message);
    if (cloudHostRef.current) {
      void window.electronBridge?.appendOnlineSyncLog?.(`[HOST_RENDER_ERR] ${message}`);
    }
  }, []);

  const getShortStatusSummary = useCallback((): string => {
    const live =
      cloudClientRef.current?.getDiagnostics() ??
      cloudHostRef.current?.transport.getDiagnostics() ??
      cloudDiagnosticsRef.current;
    const activePhase = draftRef.current ? draftRef.current.status.toLowerCase() : phase.toLowerCase();
    const revVal = live?.lastSnapshotRev ?? draftRef.current?.stateVersion ?? -1;
    const room = live?.roomCode ?? cloudRoomCode ?? lobbyRef.current?.roomId ?? lobbyRef.current?.cloudLinks?.roomId ?? '—';
    const ch = live?.channelStatus ?? cloudChannelStatus;
    const mode = live?.transportMode ?? cloudTransportMode;
    const transportLabel = live?.transportLabel ?? formatCloudTransportLabel(mode);
    const server = live?.serverUrl ?? '—';
    const dbRev = live?.lastDbSyncRev ?? -1;
    const err = errorMessage ?? live?.lastRejectReason ?? live?.lastDbError ?? live?.lastHttpError ?? 'none';
    return [
      `build: ${clientBuildId} | hostBuild: ${hostBuildId ?? live?.hostBuildId ?? '—'}`,
      `room: ${room} | channel: ${ch} | transport: ${transportLabel} | conn: ${connectionStatus}`,
      `server: ${server}`,
      `phase: ${activePhase} | rev: ${revVal} | dbRev: ${dbRev}`,
      `lastSend: ${live?.lastSendResult ?? '—'} | lastError: ${err}`,
    ].join('\n');
  }, [clientBuildId, cloudChannelStatus, cloudRoomCode, cloudTransportMode, connectionStatus, errorMessage, hostBuildId, phase]);
  const getDiagnosticsReport = useCallback((): string => {
    const live =
      cloudClientRef.current?.getDiagnostics() ??
      cloudHostRef.current?.transport.getDiagnostics() ??
      cloudDiagnosticsRef.current;
    const mode = live?.transportMode ?? cloudTransportMode;
    const payload = live
      ? {
          ...live,
          transportMode: mode,
          transportLabel: live.transportLabel ?? formatCloudTransportLabel(mode),
          lastDbSyncRev: live.lastDbSyncRev ?? -1,
          lastDbError: live.lastDbError ?? null,
          errorMessage,
          phase,
          connectionStatus,
        }
      : {
          buildId: clientBuildId,
          hostBuildId,
          role: identityRef.current?.role?.toLowerCase() ?? 'unknown',
          roomCode: cloudRoomCode ?? lobbyRef.current?.roomId ?? lobbyRef.current?.cloudLinks?.roomId ?? '—',
          channelStatus: cloudChannelStatus,
          provider: onlineTransportProvider,
          transportMode: cloudTransportMode,
          transportLabel: formatCloudTransportLabel(cloudTransportMode),
          lastDbSyncRev: -1,
          lastDbError: null,
          lastAction: null,
          lastSendResult: '—',
          lastRejectReason: errorMessage,
          lastSnapshotRev: draftRef.current?.stateVersion ?? -1,
          last10Logs: [],
        };
    return JSON.stringify(payload, null, 2);
  }, [clientBuildId, cloudChannelStatus, cloudRoomCode, cloudTransportMode, connectionStatus, errorMessage, hostBuildId, onlineTransportProvider, phase]);
  const [identity, setIdentity] = useState<SessionIdentity | null>(null);
  const [lobby, setLobby] = useState<LobbyState | null>(null);
  const [draft, setDraft] = useState<DraftState | null>(null);
  const [publicRoomMeta, setPublicRoomMeta] = useState<PublicRoomMeta | null>(null);
  const [cloudJoinPending, setCloudJoinPending] = useState<{ roomId: string; pin: string } | null>(
    () =>
      !isElectron && parsedCloudUrl.role === 'player'
        ? { roomId: parsedCloudUrl.roomId, pin: parsedCloudUrl.pin }
        : null,
  );

  const socketRef = useRef<Socket | null>(null);
  const joinPayloadRef = useRef<JoinRoomPayload | null>(null);
  const cloudHostRef = useRef<CloudHostRoomRuntime | null>(null);
  const cloudClientRef = useRef<IOnlineClientTransport | null>(null);
  const localSourceCardsRef = useRef<readonly DraftCard[] | null>(null);
  const cloudConnectSeqRef = useRef<number>(0);
  const clockOffsetRef = useRef<number>(0);

  const draftRef = useRef<DraftState | null>(null);
  const lobbyRef = useRef<LobbyState | null>(null);
  const appModeRef = useRef<AppMode | null>(null);
  const identityRef = useRef<SessionIdentity | null>(null);
  const cloudConfigRef = useRef<CloudOnlineConfig>(resolvedCloudConfig);

  useEffect(() => {
    draftRef.current = draft;
  }, [draft]);

  useEffect(() => {
    lobbyRef.current = lobby;
  }, [lobby]);

  useEffect(() => {
    appModeRef.current = appMode;
  }, [appMode]);

  useEffect(() => {
    identityRef.current = identity;
  }, [identity]);

  useEffect(() => {
    cloudConfigRef.current = resolvedCloudConfig;
    // Если хост обновил publicWebUrl / relayServerUrl в Настройках при открытом облачном лобби — обновим ссылки на лету
    const runtime = cloudHostRef.current;
    if (runtime) {
      const baseInviteUrl =
        runtime.provider === 'relay'
          ? normalizeRelayServerUrl(resolvedCloudConfig.relayServerUrl) || resolvedCloudConfig.publicWebUrl
          : resolvedCloudConfig.publicWebUrl;
      const nextLinks = buildCloudInviteUrls(
        baseInviteUrl,
        runtime.roomId,
        runtime.playerPin,
        clientBuildId,
      );
      runtime.lobbyState = {
        ...runtime.lobbyState,
        cloudLinks: nextLinks,
      };
      setLobby({ ...runtime.lobbyState });
    }
  }, [resolvedCloudConfig]);

  const clearError = useCallback(() => setErrorMessage(null), []);

  const disconnectSocket = useCallback(() => {
    if (socketRef.current) {
      socketRef.current.removeAllListeners();
      socketRef.current.disconnect();
      socketRef.current = null;
    }
    joinPayloadRef.current = null;
  }, []);

  const teardownCloudTransports = useCallback(
    async (closeHostRoom = false, invalidateClientSeq = true) => {
      if (invalidateClientSeq) {
        cloudConnectSeqRef.current += 1;
      }
      const hostRuntime = cloudHostRef.current;
      cloudHostRef.current = null;
      if (hostRuntime) {
        await hostRuntime.transport.closeRoom(
          closeHostRoom ? 'Хост закрыл комнату.' : 'Комната переключена.',
        );
      }
      const client = cloudClientRef.current;
      cloudClientRef.current = null;
      if (client) {
        await client.disconnect();
      }
    },
    [],
  );

  /** Применяет авторитарный снимок комнаты (для Socket.IO или гидрированного облачного снапшота) */
  const applyRoomSnapshot = useCallback((snapshot: RoomSnapshot) => {
    const localNow = Date.now();
    clockOffsetRef.current = snapshot.serverTime - localNow;
    let normalizedDraft = snapshot.draft;
    if (
      normalizedDraft &&
      snapshot.lobby.transportMode !== 'CLOUD' &&
      typeof normalizedDraft.roundIntroUntil === 'number' &&
      Number.isFinite(snapshot.serverTime)
    ) {
      const remMs = Math.max(0, Math.round(normalizedDraft.roundIntroUntil - snapshot.serverTime));
      normalizedDraft = {
        ...normalizedDraft,
        roundIntroUntil: remMs > 0 ? localNow + remMs : null,
      };
    }

    if (
      normalizedDraft &&
      normalizedDraft.status === 'IN_PROGRESS' &&
      !normalizedDraft.isPaused &&
      !isRoundIntroActive(normalizedDraft, localNow) &&
      normalizedDraft.currentTurn
    ) {
      const activeSide = normalizedDraft.currentTurn.side;
      snapshotClockAnchorRef.current = {
        monoAtMs: monotonicNow(),
        side: activeSide,
        remainingMs: Math.max(0, Math.round(normalizedDraft.players[activeSide].timeRemainingMs)),
      };
    } else {
      snapshotClockAnchorRef.current = null;
    }
    setLobby(snapshot.lobby);
    lobbyRef.current = snapshot.lobby;
    setDraft(normalizedDraft);
    draftRef.current = normalizedDraft;
    setPhase(normalizedDraft ? 'DRAFTING' : snapshot.lobby.phase);

    const currentIdentity = identityRef.current;
    if (currentIdentity && currentIdentity.role !== 'SPECTATOR') {
      const updatedMe =
        snapshot.lobby.participants.find((p) => p.clientId === currentIdentity.clientId) ??
        (snapshot.lobby.transportMode === 'CLOUD'
          ? snapshot.lobby.participants.find((p) => p.role === currentIdentity.role)
          : undefined);
      if (updatedMe) {
        setIdentity({
          clientId: currentIdentity.clientId,
          name: updatedMe.name,
          isHost: updatedMe.role === 'HOST',
          side: updatedMe.side,
          role: updatedMe.role,
        });
      }
    }
  }, []);

  /** Синхронизирует локальный React-стейт хоста и рассылает компактный снапшот в Supabase */
  const commitCloudHostUpdate = useCallback((broadcast = true, refreshClock = false) => {
    const runtime = cloudHostRef.current;
    if (!runtime) return;
    if (broadcast) {
      runtime.stateVersion += 1;
    }
    const lobbyCopy: LobbyState = {
      ...runtime.lobbyState,
      participants: runtime.lobbyState.participants.map((p) => ({ ...p })),
    };
    setLobby(lobbyCopy);
    setDraft(runtime.draftState);
    setPhase(runtime.lobbyState.phase);
    if (broadcast) {
      runtime.transport.broadcastSnapshot(refreshClock);
    }
  }, []);

  // ==================== SOCKET.IO (РЕЗЕРВНЫЙ LAN / ТУННЕЛЬ) ====================
  const connectAndJoin = useCallback(
    async (serverUrl: string, payload: JoinRoomPayload, persistAsGuest: boolean): Promise<boolean> => {
      await teardownCloudTransports(false);
      disconnectSocket();
      setIsBusy(true);
      setErrorMessage(null);
      setConnectionStatus('CONNECTING');

      return new Promise<boolean>((resolve) => {
        let settled = false;
        const socket = io(serverUrl, {
          transports: ['websocket', 'polling'],
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000,
          timeout: 8000,
        });

        socketRef.current = socket;
        joinPayloadRef.current = payload;

        const finishInitial = (success: boolean, errText?: string) => {
          if (settled) return;
          settled = true;
          setIsBusy(false);
          if (!success) {
            if (errText) setErrorMessage(errText);
            setConnectionStatus('ERROR');
            disconnectSocket();
          }
          resolve(success);
        };

        const emitJoin = () => {
          const activePayload = joinPayloadRef.current ?? payload;
          socket.emit('room:join', activePayload, (ack: JoinRoomAck) => {
            if (!ack || !ack.ok) {
              const msg = ack?.message ?? 'Не удалось войти в комнату.';
              if (!settled) {
                finishInitial(false, msg);
              } else {
                setErrorMessage(msg);
                setConnectionStatus('ERROR');
              }
              return;
            }

            setIdentity(ack.identity);
            identityRef.current = ack.identity;
            setAppMode('ONLINE');
            setConnectionStatus('CONNECTED');
            setErrorMessage(null);
            applyRoomSnapshot(ack.snapshot);

            if (persistAsGuest) {
              saveGuestSession({
                serverUrl,
                pin: activePayload.pin,
                name: ack.identity.name,
                clientId: ack.identity.clientId,
              });
            }

            finishInitial(true);
          });
        };

        socket.on('connect', emitJoin);

        socket.on(
          'draft:clock',
          (tick: { id: string; side: PlayerSide; remaining: number; hostNow?: number; turnEndsAt?: number }) => {
            if (typeof tick.hostNow === 'number') {
              clockOffsetRef.current = tick.hostNow - Date.now();
            }
            snapshotClockAnchorRef.current = {
              monoAtMs: monotonicNow(),
              side: tick.side,
              remainingMs: Math.max(0, Math.round(tick.remaining)),
            };
            setDraft((prev) => {
              if (!prev || prev.id !== tick.id || prev.isPaused || prev.currentTurn?.side !== tick.side) {
                return prev;
              }
              const player = prev.players[tick.side];
              return {
                ...prev,
                turnEndsAt: tick.turnEndsAt ?? Date.now() + clockOffsetRef.current + tick.remaining,
                pausedRemainingMs: {
                  RED: tick.side === 'RED' ? tick.remaining : prev.players.RED.timeRemainingMs,
                  BLUE: tick.side === 'BLUE' ? tick.remaining : prev.players.BLUE.timeRemainingMs,
                },
                players: {
                  ...prev.players,
                  [tick.side]: { ...player, timeRemainingMs: tick.remaining },
                },
              };
            });
          },
        );

        socket.on('room:snapshot', (snapshot: RoomSnapshot) => {
          applyRoomSnapshot(snapshot);
        });

        socket.on('room:closed', (data: { reason?: string }) => {
          saveGuestSession(null);
          disconnectSocket();
          setLobby(null);
          setDraft(null);
          setIdentity(null);
          setAppMode(null);
          setPhase('START');
          setConnectionStatus('DISCONNECTED');
          setErrorMessage(data?.reason ?? 'Хост закрыл комнату.');
        });

        socket.on('disconnect', () => {
          if (settled) setConnectionStatus('RECONNECTING');
        });

        socket.on('connect_error', () => {
          if (!settled) {
            finishInitial(
              false,
              'Не удалось подключиться к серверу хоста. Проверьте ссылку, VPN или доступность порта.',
            );
          } else {
            setConnectionStatus('RECONNECTING');
          }
        });
      });
    },
    [applyRoomSnapshot, disconnectSocket, teardownCloudTransports],
  );

  /** Резервный LAN-наблюдатель (Socket.IO room:watch) */
  const connectLanWatch = useCallback(
    async (serverUrl: string, watchCode: string): Promise<boolean> => {
      await teardownCloudTransports(false);
      disconnectSocket();
      setIsBusy(true);
      setErrorMessage(null);
      setConnectionStatus('CONNECTING');

      return new Promise<boolean>((resolve) => {
        let settled = false;
        const socket = io(serverUrl, {
          transports: ['websocket', 'polling'],
          reconnection: true,
          reconnectionAttempts: Infinity,
          reconnectionDelay: 1000,
          reconnectionDelayMax: 5000,
          randomizationFactor: 0.5,
          timeout: 8000,
        });

        socketRef.current = socket;

        const finishInitial = (success: boolean, errText?: string) => {
          if (settled) return;
          settled = true;
          setIsBusy(false);
          if (!success) {
            if (errText) setErrorMessage(errText);
            setConnectionStatus('ERROR');
            disconnectSocket();
          }
          resolve(success);
        };

        socket.on('connect', () => {
          socket.emit('room:watch', { watchCode }, (ack: WatchRoomAck) => {
            if (!ack || !ack.ok) {
              const msg = ack?.message ?? 'Не удалось подключиться к трансляции комнаты.';
              if (!settled) finishInitial(false, msg);
              else {
                setErrorMessage(msg);
                setConnectionStatus('ERROR');
                disconnectSocket();
              }
              return;
            }
            setIdentity(ack.identity);
            identityRef.current = ack.identity;
            setAppMode('ONLINE');
            setConnectionStatus('CONNECTED');
            setErrorMessage(null);
            applyRoomSnapshot(ack.snapshot);
            finishInitial(true);
          });
        });

        socket.on(
          'draft:clock',
          (tick: { id: string; side: PlayerSide; remaining: number; hostNow?: number; turnEndsAt?: number }) => {
            if (typeof tick.hostNow === 'number') {
              clockOffsetRef.current = tick.hostNow - Date.now();
            }
            snapshotClockAnchorRef.current = {
              monoAtMs: monotonicNow(),
              side: tick.side,
              remainingMs: Math.max(0, Math.round(tick.remaining)),
            };
            setDraft((prev) => {
              if (!prev || prev.id !== tick.id || prev.isPaused || prev.currentTurn?.side !== tick.side) {
                return prev;
              }
              const player = prev.players[tick.side];
              return {
                ...prev,
                turnEndsAt: tick.turnEndsAt ?? Date.now() + clockOffsetRef.current + tick.remaining,
                players: {
                  ...prev.players,
                  [tick.side]: { ...player, timeRemainingMs: tick.remaining },
                },
              };
            });
          },
        );

        socket.on('room:snapshot', (snapshot: RoomSnapshot) => {
          applyRoomSnapshot(snapshot);
        });

        socket.on('room:closed', (data: { reason?: string }) => {
          disconnectSocket();
          setLobby(null);
          setDraft(null);
          setIdentity(null);
          setAppMode(null);
          setPhase('START');
          setConnectionStatus('DISCONNECTED');
          setErrorMessage(data?.reason ?? 'Комната закрыта хостом.');
        });

        socket.on('disconnect', () => {
          if (settled) setConnectionStatus('RECONNECTING');
        });

        socket.on('connect_error', () => {
          if (!settled) {
            finishInitial(
              false,
              'Не удалось подключиться к трансляции. Возможно, комната уже закрыта или ссылка неверна.',
            );
          } else {
            setConnectionStatus('RECONNECTING');
          }
        });
      });
    },
    [applyRoomSnapshot, disconnectSocket, teardownCloudTransports],
  );

  // ==================== ОБЛАЧНЫЙ КЛИЕНТ (ГОСТЬ ИЛИ ЗРИТЕЛЬ: SOCKET.IO RELAY ИЛИ SUPABASE) ====================
  const connectCloudClient = useCallback(
    async (options: {
      roomId: string;
      role: 'player' | 'spectator';
      pin?: string;
      playerName?: string;
      relayUrl?: string;
    }): Promise<boolean> => {
      const cfg = cloudConfigRef.current;
      const autoRelayUrl = !isElectron ? detectBrowserRelayServerUrl() : null;
      const explicitRelayUrl = normalizeRelayServerUrl(options.relayUrl) || null;
      const configuredRelayUrl =
        resolveActiveOnlineProvider(cfg) === 'relay' && isRelayServerConfigured(cfg)
          ? normalizeRelayServerUrl(cfg.relayServerUrl)
          : null;
      const targetRelayUrl = explicitRelayUrl || autoRelayUrl || configuredRelayUrl;

      if (!targetRelayUrl && !isCloudSupabaseConfigured(cfg)) {
        setConnectionStatus('ERROR');
        setErrorMessage(
          'Веб-клиент не настроен: не задан адрес релей-сервера и не настроены ключи Supabase.',
        );
        return false;
      }

      const connectSeq = ++cloudConnectSeqRef.current;
      await teardownCloudTransports(false, false);
      if (cloudConnectSeqRef.current !== connectSeq) {
        return false;
      }
      disconnectSocket();
      setErrorMessage(null);
      setIsBusy(true);
      setConnectionStatus('CONNECTING');
      setCommandPending(false);

      const normalizedRoomId = options.roomId.trim().toUpperCase();
      setCloudRoomCode(normalizedRoomId);
      setCloudChannelStatus('JOINING');
      setCloudTransportMode(targetRelayUrl ? 'relay_websocket' : 'ws');
      setCloudDiagnostics(null);
      setHostBuildId(null);
      const clientId = getOrCreateClientId();
      if (options.role === 'spectator') {
        const specIdentity: SessionIdentity = {
          clientId: '',
          name: 'Наблюдатель',
          isHost: false,
          side: 'RED',
          role: 'SPECTATOR',
        };
        setIdentity(specIdentity);
        identityRef.current = specIdentity;
        setAppMode('ONLINE');
      } else if (options.playerName) {
        const guestIdentity: SessionIdentity = {
          clientId,
          name: options.playerName,
          isHost: false,
          side: 'BLUE',
          role: 'GUEST',
        };
        setIdentity(guestIdentity);
        identityRef.current = guestIdentity;
        setAppMode('ONLINE');
      }

      let lastReceivedRevision = -1;
      const sharedClientCallbacks = {
        onDiagnosticsChanged: (diag: CloudDiagnosticsSnapshot) => {
          if (cloudConnectSeqRef.current !== connectSeq) return;
          cloudDiagnosticsRef.current = diag;
          setCloudDiagnostics(diag);
          setCloudChannelStatus(diag.channelStatus);
          setCloudTransportMode(diag.transportMode);
          setCloudRoomCode(diag.roomCode);
          if (diag.hostBuildId) setHostBuildId(diag.hostBuildId);
        },
        onStatusChanged: (
          status: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR',
          err?: string,
        ) => {
          if (cloudConnectSeqRef.current !== connectSeq) return;
          setConnectionStatus(status);
          if (status === 'CONNECTED') {
            if (lobbyRef.current || draftRef.current) {
              setIsBusy(false);
            }
          } else if (status === 'ERROR') {
            setIsBusy(false);
            if (err) {
              setErrorMessage(isRawSocketClosedError(err) ? formatCloudSocketError(err) : err);
            }
          }
        },
        onPresenceChanged: (summary: { spectatorCount: number }) => {
          if (cloudConnectSeqRef.current !== connectSeq) return;
          setLobby((prev) =>
            prev ? { ...prev, spectatorCount: summary.spectatorCount } : prev,
          );
          setPublicRoomMeta((prev) =>
            prev ? { ...prev, spectatorCount: summary.spectatorCount } : prev,
          );
        },
        onPending: (pending: boolean, error?: string) => {
          if (cloudConnectSeqRef.current !== connectSeq) return;
          setCommandPending(pending);
          if (pending || error) setErrorMessage(error ?? null);
        },
        onSnapshot: (publicSnap: import('@shared/publicSnapshot').PublicDraftSnapshot, clockOffsetMs: number) => {
          if (cloudConnectSeqRef.current !== connectSeq) return;
          clockOffsetRef.current = clockOffsetMs;
          const incomingRev = publicSnap.rev ?? publicSnap.stateVersion;
          let roomSnap: RoomSnapshot;
          try {
            roomSnap = hydratePublicSnapshotToRoomSnapshot(
              publicSnap,
              Date.now(),
              clockOffsetMs,
            );
          } catch (err) {
            const msg =
              err instanceof Error
                ? `Ошибка обработки состояния комнаты: ${err.message}`
                : 'Не удалось обработать снимок состояния комнаты.';
            setIsBusy(false);
            setConnectionStatus('ERROR');
            setErrorMessage(msg);
            cloudClientRef.current?.sendClientDiag('hydrate_error', msg);
            return;
          }

          if (publicSnap.hostBuildId) {
            setHostBuildId(publicSnap.hostBuildId);
          }
          if (publicSnap.roomId) {
            setCloudRoomCode(publicSnap.roomId);
          }
          if (incomingRev !== lastReceivedRevision) {
            setErrorMessage(null);
            lastReceivedRevision = incomingRev;
          }
          setIsBusy(false);
          setConnectionStatus('CONNECTED');

          setPublicRoomMeta({
            appName: 'EA FC 27 Fantasy Draft',
            active: true,
            requiresPin: true,
            hostName: roomSnap.lobby.hostName,
            phase: roomSnap.lobby.phase,
            formationId: roomSnap.lobby.formationId,
            controlMode: roomSnap.lobby.controlMode,
            guestConnected: roomSnap.lobby.participants.some(
              (p) => p.role === 'GUEST' && p.connected,
            ),
            spectatorCount: roomSnap.lobby.spectatorCount ?? 0,
          });

          // Если гость ещё не ввёл ник (cloudJoinPending активен), сохраняем лобби синхронно в ref и ждём ввода ника
          if (options.role === 'player' && !identityRef.current) {
            lobbyRef.current = roomSnap.lobby;
            draftRef.current = roomSnap.draft;
            setLobby(roomSnap.lobby);
            setDraft(roomSnap.draft);
            return;
          }

          try {
            setAppMode('ONLINE');
            applyRoomSnapshot(roomSnap);
          } catch (err) {
            const msg =
              err instanceof Error
                ? `Ошибка применения состояния комнаты: ${err.message}`
                : 'Не удалось применить состояние комнаты.';
            setErrorMessage(msg);
            cloudClientRef.current?.sendClientDiag('apply_snapshot_error', msg);
          }
        },
        onToast: (toast: import('@shared/publicSnapshot').PublicEventToast) => {
          if (cloudConnectSeqRef.current !== connectSeq) return;
          setDraft((prev) =>
            prev ? { ...prev, hostNotice: { message: toast.message, at: toast.at } } : prev,
          );
        },
        onRoomClosed: (reason: string) => {
          if (cloudConnectSeqRef.current !== connectSeq) return;
          saveCloudGuestSession(null);
          void teardownCloudTransports(false);
          setLobby(null);
          setDraft(null);
          setIdentity(null);
          setAppMode(null);
          setPhase('START');
          setIsBusy(false);
          setConnectionStatus('DISCONNECTED');
          setErrorMessage(reason || 'Хост закрыл комнату.');
        },
      };

      const transport: IOnlineClientTransport = targetRelayUrl
        ? new RelayClientTransport({
            relayServerUrl: targetRelayUrl,
            roomId: normalizedRoomId,
            role: options.role,
            clientId,
            pin: options.pin,
            playerName: options.playerName,
            clientBuildId,
            callbacks: sharedClientCallbacks,
          })
        : new CloudClientTransport({
            config: cfg,
            roomId: normalizedRoomId,
            role: options.role,
            clientId,
            pin: options.pin,
            playerName: options.playerName,
            clientBuildId,
            callbacks: sharedClientCallbacks,
          });

      cloudClientRef.current = transport;
      return true;
    },
    [applyRoomSnapshot, clientBuildId, disconnectSocket, isElectron, teardownCloudTransports],
  );

  const completeCloudGuestJoin = useCallback(async (playerName: string): Promise<boolean> => {
    const cleanName = playerName.trim();
    if (!cleanName) {
      setErrorMessage('Введите ваш игровой ник перед входом.');
      return false;
    }
    if (!cloudJoinPending) {
      return false;
    }

    const clientId = cloudClientRef.current?.playerClientId ?? getOrCreateClientId();
    const guestSide = lobbyRef.current ? getOppositeSide(lobbyRef.current.hostSide) : 'BLUE';
    const nextIdentity: SessionIdentity = {
      clientId,
      name: cleanName,
      isHost: false,
      side: guestSide,
      role: 'GUEST',
    };
    setIdentity(nextIdentity);
    identityRef.current = nextIdentity;
    setAppMode('ONLINE');
    setCloudJoinPending(null);
    setErrorMessage(null);

    saveCloudGuestSession({
      roomId: cloudJoinPending.roomId,
      pin: cloudJoinPending.pin,
      name: cleanName,
      clientId,
    });

    if (cloudClientRef.current) {
      cloudClientRef.current.sendPlayerJoin(cleanName);
      if (draftRef.current) {
        setPhase('DRAFTING');
      } else if (lobbyRef.current) {
        setPhase(lobbyRef.current.phase);
      }
      return true;
    }

    return connectCloudClient({
      roomId: cloudJoinPending.roomId,
      role: 'player',
      pin: cloudJoinPending.pin,
      playerName: cleanName,
    });
  }, [cloudJoinPending, connectCloudClient]);

  const retryWatch = useCallback(async (): Promise<boolean> => {
    if (typeof window === 'undefined' || !watchCodeFromUrl) {
      return false;
    }
    const isGitHubPages = window.location.hostname.endsWith('.github.io');
    if (isGitHubPages || parsedCloudUrl.role === 'spectator') {
      const origin = window.location.origin;
      if (!isGitHubPages && window.location.protocol === 'http:' && window.location.port !== '5173') {
        try {
          const metaRes = await fetch(`${origin}/api/room-meta`);
          const contentType = metaRes.headers.get('content-type') ?? '';
          if (metaRes.ok && contentType.includes('application/json')) {
            const meta = (await metaRes.json()) as PublicRoomMeta;
            if (meta?.active) {
              return connectLanWatch(origin, watchCodeFromUrl);
            }
          }
        } catch {
          // Нет локального Express — подключаемся через Supabase Cloud
        }
      }
      return connectCloudClient({
        roomId: parsedCloudUrl.role === 'spectator' ? parsedCloudUrl.roomId : watchCodeFromUrl.toUpperCase(),
        role: 'spectator',
        relayUrl: parsedCloudUrl.role === 'spectator' ? parsedCloudUrl.relayUrl : undefined,
      });
    }
    return connectLanWatch(window.location.origin, watchCodeFromUrl);
  }, [connectCloudClient, connectLanWatch, parsedCloudUrl, watchCodeFromUrl]);

  // Подписка на обновления статуса туннеля из Electron IPC
  useEffect(() => {
    const bridge = window.electronBridge;
    if (!bridge) return;
    return bridge.onTunnelUpdated((tunnel: TunnelState) => {
      setLobby((prev) => (prev ? { ...prev, tunnel } : prev));
    });
  }, []);

  // Авто-вход в браузере (GitHub Pages ?room=&pin=, ?watch=, либо резервный LAN ?pin= / ?watch=)
  useEffect(() => {
    if (isElectron || typeof window === 'undefined') {
      return;
    }

    let cancelled = false;
    const origin = window.location.origin;

    // 1. Облачный соперник 1v1 (?room=<roomId>&pin=<playerPin>)
    if (parsedCloudUrl.role === 'player') {
      const stored = loadCloudGuestSession();
      const restoredName =
        stored &&
        stored.roomId.toUpperCase() === parsedCloudUrl.roomId.toUpperCase() &&
        stored.pin === parsedCloudUrl.pin
          ? stored.name
          : undefined;

      if (restoredName) {
        setCloudJoinPending(null);
      }
      void connectCloudClient({
        roomId: parsedCloudUrl.roomId,
        role: 'player',
        pin: parsedCloudUrl.pin,
        playerName: restoredName,
        relayUrl: parsedCloudUrl.relayUrl,
      });
      return () => {
        cancelled = true;
      };
    }

    // 2. Режим наблюдателя (?watch=<roomId>)
    if (parsedCloudUrl.role === 'spectator' && watchCodeFromUrl) {
      const targetRoomId = parsedCloudUrl.roomId;
      void (async () => {
        if (
          !window.location.hostname.endsWith('.github.io') &&
          window.location.protocol === 'http:' &&
          window.location.port !== '5173'
        ) {
          try {
            const res = await fetch(`${origin}/api/room-meta`);
            const ct = res.headers.get('content-type') ?? '';
            if (!cancelled && res.ok && ct.includes('application/json')) {
              const meta = (await res.json()) as PublicRoomMeta;
              if (meta?.active) {
                await connectLanWatch(origin, watchCodeFromUrl);
                return;
              }
            }
          } catch {
            // Переходим к облачному каналу Supabase
          }
        }
        if (!cancelled) {
          await connectCloudClient({
            roomId: targetRoomId,
            role: 'spectator',
            relayUrl: parsedCloudUrl.relayUrl,
          });
        }
      })();
      return () => {
        cancelled = true;
      };
    }

    // 3. Резервный локальный LAN (?pin=1234 на встроенном Express сервере)
    if (window.location.hostname.endsWith('.github.io')) {
      return;
    }

    void fetch(`${origin}/api/room-meta`)
      .then((res) => {
        const ct = res.headers.get('content-type') ?? '';
        return res.ok && ct.includes('application/json')
          ? (res.json() as Promise<PublicRoomMeta>)
          : null;
      })
      .then((meta) => {
        if (cancelled || !meta?.active) return;
        setPublicRoomMeta(meta);

        const stored = loadGuestSession();
        const urlPin = getPinFromCurrentUrl();
        const pinToUse = urlPin || stored?.pin || '';
        if (stored && stored.serverUrl === origin && pinToUse && stored.pin === pinToUse) {
          void connectAndJoin(
            origin,
            {
              pin: pinToUse,
              name: stored.name,
              clientId: stored.clientId,
            },
            true,
          );
        }
      })
      .catch(() => {
        // Статический хостинг без локального Express
      });

    return () => {
      cancelled = true;
    };
  }, [connectAndJoin, connectCloudClient, connectLanWatch, isElectron, parsedCloudUrl, watchCodeFromUrl]);

  // Авторитетный локальный таймер (для LOCAL и для CLOUD-хоста в Electron — без сетевого спама!)
  useEffect(() => {
    const isLocalMode = appMode === 'LOCAL' && phase === 'DRAFTING';
    const isCloudHostDrafting =
      appMode === 'ONLINE' &&
      phase === 'DRAFTING' &&
      Boolean(cloudHostRef.current) &&
      Boolean(identity?.isHost);

    if (!isLocalMode && !isCloudHostDrafting) {
      return;
    }

    const timer = window.setInterval(() => {
      if (cloudHostRef.current) {
        const runtime = cloudHostRef.current;
        const current = runtime.draftState;
        if (!current || current.status !== 'IN_PROGRESS' || current.isPaused) {
          return;
        }
        const prevSide = current.currentTurn?.side;
        const prevRem = prevSide ? current.players[prevSide].timeRemainingMs : 0;
        const prevDebuff = current.timeoutDebuff ?? null;
        const prevIntroUntil = current.roundIntroUntil ?? null;
        const res = applyDraftAction(
          current,
          { type: 'TICK_TIMER', deltaMs: 0 },
          { isHost: true },
          Date.now(),
        );
        if (res.ok && res.state !== current) {
          runtime.draftState = res.state;
          setDraft(res.state);
          const nextRem = prevSide ? res.state.players[prevSide].timeRemainingMs : 0;
          const debuffTriggered = !prevDebuff && Boolean(res.state.timeoutDebuff);
          const introJustEnded = Boolean(prevIntroUntil) && !res.state.roundIntroUntil;
          // При завершении интро, наступлении 00:00 или срабатывании дебаффа сразу шлём снапшот
          if (introJustEnded || debuffTriggered || (prevRem > 0 && nextRem === 0)) {
            commitCloudHostUpdate(true, true);
          }
        }
        return;
      }

      setDraft((prev) => {
        if (!prev || prev.status !== 'IN_PROGRESS' || prev.isPaused) {
          return prev;
        }
        const res = applyDraftAction(
          prev,
          { type: 'TICK_TIMER', deltaMs: 0 },
          { isHost: true },
          Date.now(),
        );
        return res.ok ? res.state : prev;
      });
    }, 1000);

    return () => window.clearInterval(timer);
  }, [appMode, commitCloudHostUpdate, identity?.isHost, phase]);

  // Точный таймер завершения 6.5с интро-заглушки на стороне хоста (мгновенное снятие шторки + синхронный старт таймера у всех)
  useEffect(() => {
    const isLocalMode = appMode === 'LOCAL' && phase === 'DRAFTING';
    const isCloudHostDrafting =
      appMode === 'ONLINE' &&
      phase === 'DRAFTING' &&
      Boolean(cloudHostRef.current) &&
      Boolean(identity?.isHost);

    if (!isLocalMode && !isCloudHostDrafting) {
      return;
    }
    if (!draft || draft.status !== 'IN_PROGRESS' || typeof draft.roundIntroUntil !== 'number') {
      return;
    }

    const delayMs = Math.max(0, draft.roundIntroUntil - Date.now() + 20);
    const timer = window.setTimeout(() => {
      const now = Date.now();
      if (cloudHostRef.current) {
        const runtime = cloudHostRef.current;
        const current = runtime.draftState;
        if (!current || !current.roundIntroUntil) return;
        const res = applyDraftAction(
          current,
          { type: 'TICK_TIMER', deltaMs: 0 },
          { isHost: true },
          now,
        );
        if (res.ok && res.state !== current) {
          runtime.draftState = res.state;
          commitCloudHostUpdate(true, true);
        }
        return;
      }
      setDraft((prev) => {
        if (!prev || !prev.roundIntroUntil) return prev;
        const res = applyDraftAction(
          prev,
          { type: 'TICK_TIMER', deltaMs: 0 },
          { isHost: true },
          now,
        );
        return res.ok ? res.state : prev;
      });
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [appMode, commitCloudHostUpdate, draft?.id, draft?.roundIntroUntil, draft?.status, identity?.isHost, phase]);

  // Плавный локальный обратный отсчёт на удалённых клиентах (гость и наблюдатель) строго по монотонным часам (не зависит от сдвига системных часов между ПК)
  useEffect(() => {
    if (
      appMode !== 'ONLINE' ||
      phase !== 'DRAFTING' ||
      Boolean(cloudHostRef.current)
    ) {
      return;
    }

    const timer = window.setInterval(() => {
      const anchor = snapshotClockAnchorRef.current;
      if (!anchor) return;
      setDraft((prev) => {
        if (
          !prev ||
          prev.status !== 'IN_PROGRESS' ||
          prev.isPaused ||
          isRoundIntroActive(prev, Date.now()) ||
          !prev.currentTurn ||
          prev.currentTurn.side !== anchor.side ||
          prev.turnEndsAt === null
        ) {
          return prev;
        }
        const side = prev.currentTurn.side;
        const nextRemaining = computeMonotonicRemainingMs(
          anchor.remainingMs,
          anchor.monoAtMs,
        );
        if (nextRemaining === prev.players[side].timeRemainingMs) {
          return prev;
        }
        return {
          ...prev,
          players: {
            ...prev.players,
            [side]: {
              ...prev.players[side],
              timeRemainingMs: nextRemaining,
            },
          },
        };
      });
    }, 250);

    return () => window.clearInterval(timer);
  }, [appMode, phase]);

  useEffect(() => {
    return () => {
      if (syncFeedbackTimerRef.current !== null) {
        clearTimeout(syncFeedbackTimerRef.current);
      }
      disconnectSocket();
      void teardownCloudTransports(false);
    };
  }, [disconnectSocket, teardownCloudTransports]);

  /** 1. Хост создаёт онлайн-комнату (основной режим: Cloud Supabase Realtime; резерв: LAN) */
  const createOnlineRoom = useCallback(
    async (options: {
      hostName: string;
      formationId: FormationId;
      controlMode: ControlMode;
      hostSide?: PlayerSide;
      settings?: Partial<DraftSettings>;
      customPack?: GeneratedDraftPack | null;
      sourceCards?: readonly DraftCard[];
      transport?: 'CLOUD' | 'LAN';
    }): Promise<boolean> => {
      const preferredTransport = options.transport ?? 'CLOUD';
      const cfg = cloudConfigRef.current;

      if (preferredTransport === 'CLOUD') {
        const activeProvider = resolveActiveOnlineProvider(cfg);
        const normalizedRelayUrl = normalizeRelayServerUrl(cfg.relayServerUrl);

        if (activeProvider === 'relay' && !isRelayServerConfigured(cfg)) {
          setErrorMessage(
            'Для режима «Свой сервер (Socket.IO)» укажите URL релей-сервера (например, https://xxx.amvera.io) в «Настройках → Онлайн».',
          );
          return false;
        }
        if (activeProvider === 'supabase' && !isCloudSupabaseConfigured(cfg)) {
          setErrorMessage(
            'Для облачной комнаты Supabase заполните Supabase URL и Anon Key в «Настройках → Онлайн» (или выберите «Свой сервер (Socket.IO)»).',
          );
          return false;
        }

        await teardownCloudTransports(false);
        disconnectSocket();
        setIsBusy(true);
        setErrorMessage(null);

        const cleanHostName = options.hostName.trim() || 'Хост';
        const hostClientId = getOrCreateClientId();
        const hostSide: PlayerSide = options.hostSide ?? 'RED';
        const formationId: FormationId =
          options.formationId in FORMATIONS ? options.formationId : '4-2-1-3';
        const controlMode: ControlMode = options.controlMode ?? 'PLAYERS';
        const roomId = generateCloudRoomId(8);
        const playerPin = generateCloudPlayerPin(12);
        const inviteBaseUrl =
          activeProvider === 'relay' ? normalizedRelayUrl : cfg.publicWebUrl;
        const cloudLinks = buildCloudInviteUrls(inviteBaseUrl, roomId, playerPin, clientBuildId);

        const mergedSettings: DraftSettings = normalizeDraftFormationSettings(
          {
            ...DEFAULT_DRAFT_SETTINGS,
            ...options.settings,
            formationId,
            appMode: 'ONLINE',
            initialControlMode: controlMode,
          },
          formationId,
        );

        const initialLobby: LobbyState = {
          phase: 'LOBBY',
          roomId,
          hostBuildId: clientBuildId,
          roomPin: roomId,
          spectatorCount: 0,
          transportMode: 'CLOUD',
          cloudLinks,
          port: 0,
          appMode: 'ONLINE',
          controlMode,
          formationId,
          hostSide,
          hostName: cleanHostName,
          guestName: null,
          participants: [
            {
              clientId: hostClientId,
              socketId: 'cloud-host',
              name: cleanHostName,
              role: 'HOST',
              side: hostSide,
              ready: false,
              connected: true,
              connectedAt: new Date().toISOString(),
            },
          ],
          addresses: [],
          primaryLanUrl: '',
          primaryLanWatchUrl: cloudLinks.spectatorUrl,
          tunnel: {
            status: 'IDLE',
            watchUrl: cloudLinks.spectatorUrl,
            downloadUrl: '',
            recommendedDir: '',
          },
          settings: mergedSettings,
          hasCustomPack: Boolean(options.customPack),
        };

        const hostIdentity: SessionIdentity = {
          clientId: hostClientId,
          name: cleanHostName,
          isHost: true,
          side: hostSide,
          role: 'HOST',
        };

        setCloudRoomCode(roomId);
        setCloudChannelStatus('JOINING');
        setCloudTransportMode(activeProvider === 'relay' ? 'relay_websocket' : 'ws');
        setCloudDiagnostics(null);
        setHostBuildId(clientBuildId);
        void window.electronBridge?.appendOnlineSyncLog?.(
          activeProvider === 'relay'
            ? `--- ROOM ${roomId} (build=${clientBuildId}, provider=relay, server=${normalizedRelayUrl}, formation=${formationId}, mode=${mergedSettings.formationSelectionMode ?? 'fixed'}) ---`
            : `--- ROOM ${roomId} (build=${clientBuildId}, provider=supabase, formation=${formationId}, mode=${mergedSettings.formationSelectionMode ?? 'fixed'}) ---`,
        );

        const sharedHostCallbacks = {
          onLogLine: (line: string) => {
            void window.electronBridge?.appendOnlineSyncLog?.(line);
          },
          onDiagnosticsChanged: (diag: CloudDiagnosticsSnapshot) => {
            cloudDiagnosticsRef.current = diag;
            setCloudDiagnostics(diag);
            setCloudChannelStatus(diag.channelStatus);
            setCloudTransportMode(diag.transportMode);
            setCloudRoomCode(diag.roomCode);
          },
          buildSnapshot: (hostNow: number) => {
            const rt = cloudHostRef.current;
            const activeLobby = rt?.lobbyState ?? initialLobby;
            return buildPublicDraftSnapshot(rt?.draftState ?? null, {
              roomId,
              hostBuildId: clientBuildId,
              phase: activeLobby.phase,
              stateVersion: rt?.stateVersion ?? 1,
              spectatorCount: activeLobby.spectatorCount ?? 0,
              hostNow,
              lobby: {
                controlMode: activeLobby.controlMode,
                formationId: activeLobby.formationId,
                hostSide: activeLobby.hostSide,
                hostName: activeLobby.hostName,
                guestName: activeLobby.guestName,
                participants: activeLobby.participants,
                settings: activeLobby.settings,
              },
            });
          },
          onStatusChanged: (
            status: 'CONNECTING' | 'CONNECTED' | 'RECONNECTING' | 'ERROR',
            err?: string,
          ) => {
            if (!cloudHostRef.current || cloudHostRef.current.roomId !== roomId) return;
            setConnectionStatus(status);
            if (status === 'CONNECTED') {
              setIsBusy(false);
            } else if (status === 'ERROR') {
              setIsBusy(false);
              if (err) {
                setErrorMessage(isRawSocketClosedError(err) ? formatCloudSocketError(err) : err);
              }
            }
          },
          onPresenceChanged: (summary: { spectatorCount: number; playerOnline: boolean }) => {
            const rt = cloudHostRef.current;
            if (!rt) return;
            let changed = false;
            if ((rt.lobbyState.spectatorCount ?? 0) !== summary.spectatorCount) {
              rt.lobbyState.spectatorCount = summary.spectatorCount;
              changed = true;
            }
            const guest = rt.lobbyState.participants.find((p) => p.role === 'GUEST');
            if (guest && guest.connected !== summary.playerOnline) {
              guest.connected = summary.playerOnline;
              changed = true;
            }
            if (changed) {
              commitCloudHostUpdate(true, false);
            }
          },
          onPlayerJoin: ({ clientId, name }: { clientId: string; name: string }) => {
            const rt = cloudHostRef.current;
            if (!rt) return;
            const guestSide = getOppositeSide(rt.lobbyState.hostSide);
            const existingGuest = rt.lobbyState.participants.find((p) => p.role === 'GUEST');
            const unchangedJoin =
              Boolean(existingGuest) &&
              existingGuest!.clientId === clientId &&
              existingGuest!.name === name &&
              existingGuest!.side === guestSide &&
              existingGuest!.connected === true &&
              rt.lobbyState.guestName === name &&
              (!rt.draftState || rt.draftState.players[guestSide].name === name);
            if (unchangedJoin) {
              rt.transport.triggerSyncResponse();
              return;
            }
            if (existingGuest) {
              if (existingGuest.clientId !== clientId && rt.lobbyState.phase === 'LOBBY') existingGuest.ready = false;
              existingGuest.clientId = clientId;
              existingGuest.name = name;
              existingGuest.side = guestSide;
              existingGuest.connected = true;
            } else {
              rt.lobbyState.participants.push({
                clientId,
                socketId: 'cloud-guest',
                name,
                role: 'GUEST',
                side: guestSide,
                ready: false,
                connected: true,
                connectedAt: new Date().toISOString(),
              });
            }
            rt.lobbyState.guestName = name;
            if (rt.draftState) {
              rt.draftState = {
                ...rt.draftState,
                players: {
                  ...rt.draftState.players,
                  [guestSide]: {
                    ...rt.draftState.players[guestSide],
                    name,
                  },
                },
              };
            }
            commitCloudHostUpdate(true, true);
          },
          onPlayerReady: ({ clientId, ready, name }: { clientId: string; ready: boolean; name?: string }) => {
            const rt = cloudHostRef.current;
            if (!rt || rt.lobbyState.phase !== 'LOBBY') return 'Лобби уже закрыто.';
            let guest = rt.lobbyState.participants.find(
              (p) => p.role === 'GUEST' && p.clientId === clientId,
            );
            if (!guest) {
              const guestSide = getOppositeSide(rt.lobbyState.hostSide);
              const existingGuest = rt.lobbyState.participants.find((p) => p.role === 'GUEST');
              const guestName = name || existingGuest?.name || rt.lobbyState.guestName || 'Соперник';
              if (existingGuest) {
                existingGuest.clientId = clientId;
                existingGuest.name = guestName;
                existingGuest.side = guestSide;
                existingGuest.connected = true;
                guest = existingGuest;
              } else {
                guest = {
                  clientId,
                  socketId: 'cloud-guest',
                  name: guestName,
                  role: 'GUEST',
                  side: guestSide,
                  ready: false,
                  connected: true,
                  connectedAt: new Date().toISOString(),
                };
                rt.lobbyState.participants.push(guest);
              }
              rt.lobbyState.guestName = guestName;
            }
            guest.ready = ready;
            guest.connected = true;
            commitCloudHostUpdate(true, false);
          },
          onPlayerAction: ({
            clientId,
            action,
            name,
          }: {
            clientId: string;
            action: GuestAllowedDraftAction;
            name?: string;
          }) => {
            const rt = cloudHostRef.current;
            if (!rt || rt.lobbyState.phase !== 'DRAFTING' || !rt.draftState) return 'Матч ещё не начался.';
            let guest = rt.lobbyState.participants.find(
              (p) => p.role === 'GUEST' && p.clientId === clientId,
            );
            if (!guest) {
              const guestSide = getOppositeSide(rt.lobbyState.hostSide);
              const existingGuest = rt.lobbyState.participants.find((p) => p.role === 'GUEST');
              const guestName = name || existingGuest?.name || rt.lobbyState.guestName || 'Соперник';
              if (existingGuest) {
                existingGuest.clientId = clientId;
                existingGuest.name = guestName;
                existingGuest.side = guestSide;
                existingGuest.connected = true;
                guest = existingGuest;
              } else {
                guest = {
                  clientId,
                  socketId: 'cloud-guest',
                  name: guestName,
                  role: 'GUEST',
                  side: guestSide,
                  ready: true,
                  connected: true,
                  connectedAt: new Date().toISOString(),
                };
                rt.lobbyState.participants.push(guest);
              }
              rt.lobbyState.guestName = guestName;
            }
            const hadRoundsBefore = rt.draftState.rounds.length > 0;
            const applyOptions =
              rt.draftState.status === 'FORMATION_VETO'
                ? {
                    sourceCards: rt.sourceCards ?? undefined,
                    packFilters: {
                      minOvr: HARD_MIN_OVR,
                      prioritizeSpecialCards: true,
                      recentSessionCardIds: readRecentDraftSessions(),
                    },
                  }
                : undefined;
            const res = applyDraftAction(
              rt.draftState,
              action,
              { isHost: false, actorSide: guest.side },
              Date.now(),
              applyOptions,
            );
            if (!res.ok) return res.message;
            if (!hadRoundsBefore && res.state.rounds.length > 0) {
              rememberDraftSession({
                formationId: res.state.formation.id,
                rounds: res.state.rounds,
                pandoraPool: res.state.pandoraPool,
              });
            }
            rt.draftState = res.state;
            if (res.state.formation.id !== rt.lobbyState.formationId) {
              rt.lobbyState.formationId = res.state.formation.id;
              rt.lobbyState.settings = res.state.settings;
            }
            commitCloudHostUpdate(true, true);
          },
        };

        const transport: IOnlineHostTransport =
          activeProvider === 'relay'
            ? new RelayHostTransport({
                relayServerUrl: normalizedRelayUrl,
                roomId,
                playerPin,
                hostName: cleanHostName,
                hostClientId,
                hostBuildId: clientBuildId,
                callbacks: sharedHostCallbacks,
              })
            : new CloudHostTransport({
                config: cfg,
                roomId,
                playerPin,
                hostName: cleanHostName,
                hostClientId,
                hostBuildId: clientBuildId,
                callbacks: sharedHostCallbacks,
              });

        cloudHostRef.current = {
          roomId,
          playerPin,
          provider: activeProvider,
          stateVersion: 1,
          customPack: options.customPack ?? null,
          sourceCards: options.sourceCards ?? null,
          lobbyState: initialLobby,
          draftState: null,
          transport,
        };

        // Гарантируем немедленную публикацию начального снапшота комнаты
        transport.broadcastSnapshot(true);

        setIdentity(hostIdentity);
        identityRef.current = hostIdentity;
        setAppMode('ONLINE');
        setLobby(initialLobby);
        setDraft(null);
        setPhase('LOBBY');
        return true;
      }

      // Резервный режим LAN / локальный сервер Electron
      const bridge = window.electronBridge;
      if (!bridge) {
        setErrorMessage('Резервный локальный сервер доступен только в десктопном приложении (.exe).');
        return false;
      }

      setIsBusy(true);
      setErrorMessage(null);
      try {
        const roomInfo = await bridge.startOnlineRoom({
          hostName: options.hostName.trim() || 'Хост',
          formationId: options.formationId,
          controlMode: options.controlMode,
          hostSide: options.hostSide ?? 'RED',
          settings: options.settings,
          customPack: options.customPack ?? null,
        });

        const clientId = getOrCreateClientId();
        return await connectAndJoin(
          roomInfo.localUrl,
          {
            pin: roomInfo.roomPin,
            name: options.hostName.trim() || 'Хост',
            clientId,
            hostToken: roomInfo.hostToken,
          },
          false,
        );
      } catch (error) {
        setIsBusy(false);
        setErrorMessage(
          error instanceof Error ? error.message : 'Не удалось запустить резервный сервер комнаты.',
        );
        return false;
      }
    },
    [commitCloudHostUpdate, connectAndJoin, disconnectSocket, teardownCloudTransports],
  );

  /** Переключение текущего лобби хоста на резервный локальный сервер LAN / туннель */
  const activateReserveLanRoom = useCallback(
    async (customPack?: GeneratedDraftPack | null): Promise<boolean> => {
      const currentLobby = lobbyRef.current;
      const hostName = currentLobby?.hostName || identityRef.current?.name || 'Хост';
      const formationId = currentLobby?.formationId ?? '4-2-1-3';
      const controlMode = currentLobby?.controlMode ?? 'PLAYERS';
      const hostSide = currentLobby?.hostSide ?? 'RED';
      const settings = currentLobby?.settings;
      const packToUse = customPack ?? cloudHostRef.current?.customPack ?? null;

      return createOnlineRoom({
        hostName,
        formationId,
        controlMode,
        hostSide,
        settings,
        customPack: packToUse,
        transport: 'LAN',
      });
    },
    [createOnlineRoom],
  );

  /** 2. Подключение к комнате хоста по ссылке (облачной ?room=&pin= или резервной LAN ?pin=) */
  const joinOnlineRoom = useCallback(
    async (options: { inviteUrl: string; pin?: string; playerName: string }): Promise<boolean> => {
      const cleanName = options.playerName.trim();
      if (!cleanName) {
        setErrorMessage('Введите ваш ник перед подключением.');
        return false;
      }

      // Проверяем, не вставил ли пользователь облачную ссылку ?room=...&pin=...
      try {
        const candidateUrl = /^https?:\/\//i.test(options.inviteUrl.trim())
          ? new URL(options.inviteUrl.trim())
          : new URL(`https://${options.inviteUrl.trim()}`);
        const cloudParsed = parseCloudUrlParams(candidateUrl.search);
        if (cloudParsed.role === 'player') {
          const clientId = getOrCreateClientId();
          saveCloudGuestSession({
            roomId: cloudParsed.roomId,
            pin: cloudParsed.pin,
            name: cleanName,
            clientId,
          });
          setCloudJoinPending(null);
          return connectCloudClient({
            roomId: cloudParsed.roomId,
            role: 'player',
            pin: cloudParsed.pin,
            playerName: cleanName,
          });
        }
      } catch {
        // Продолжаем парсинг как LAN URL
      }

      const parsed = parseInviteUrl(options.inviteUrl, options.pin);
      if (!isElectron && parsed.ok && parsed.serverUrl !== window.location.origin) {
        setErrorMessage('Откройте приглашение по адресу комнаты.');
        return false;
      }
      if (!parsed.ok) {
        setErrorMessage(parsed.error);
        return false;
      }

      const clientId = getOrCreateClientId();
      return connectAndJoin(
        parsed.serverUrl,
        {
          pin: parsed.pin,
          name: cleanName,
          clientId,
        },
        true,
      );
    },
    [connectAndJoin, connectCloudClient, isElectron],
  );

  /** 3. Запуск локального режима без сети (Режим ведущего или Hotseat на одном ПК) */
  const startLocalDraft = useCallback(
    (options: {
      controlMode: ControlMode;
      formationId: FormationId;
      redName: string;
      blueName: string;
      settings?: Partial<DraftSettings>;
      customPack?: GeneratedDraftPack | null;
      sourceCards?: readonly DraftCard[];
    }) => {
      void teardownCloudTransports(false);
      disconnectSocket();
      saveGuestSession(null);
      localSourceCardsRef.current = options.sourceCards ?? null;

      const normalizedLocalSettings = normalizeDraftFormationSettings(
        {
          ...DEFAULT_DRAFT_SETTINGS,
          ...options.settings,
          formationId: options.formationId,
          initialControlMode: options.controlMode,
          appMode: 'LOCAL',
          redName: options.redName.trim() || 'Красный',
          blueName: options.blueName.trim() || 'Синий',
        },
        options.formationId,
      );

      const isVetoMode = normalizedLocalSettings.formationSelectionMode === 'veto';
      const newDraft = createInitialDraftState({
        settings: normalizedLocalSettings,
        pack:
          !isVetoMode &&
          options.customPack &&
          options.customPack.formationId === normalizedLocalSettings.formationId
            ? options.customPack
            : undefined,
        sourceCards: options.sourceCards,
        seed: Date.now() % 1000000,
      });

      setAppMode('LOCAL');
      setIdentity({
        clientId: 'local-host',
        name: 'Ведущий',
        isHost: true,
        side: 'RED',
        role: 'HOST',
      });
      setLobby(null);
      setDraft(newDraft);
      setPhase('DRAFTING');
      setConnectionStatus('CONNECTED');
      setErrorMessage(null);
    },
    [disconnectSocket, teardownCloudTransports],
  );

  const emitLobbyEvent = useCallback(
    async (event: string, payload?: unknown): Promise<boolean> => {
      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        setErrorMessage('Нет соединения с сервером комнаты.');
        return false;
      }
      return new Promise<boolean>((resolve) => {
        const handleAck = (ack: SocketSimpleAck) => {
          if (!ack || !ack.ok) {
            setErrorMessage(ack?.message ?? 'Команда отклонена сервером.');
            resolve(false);
            return;
          }
          setErrorMessage(null);
          resolve(true);
        };

        if (payload === undefined) {
          socket.emit(event, handleAck);
        } else {
          socket.emit(event, payload, handleAck);
        }
      });
    },
    [],
  );

  const myParticipant = useMemo(() => {
    if (!lobby || !identity) return null;
    return (
      lobby.participants.find((p) => p.clientId === identity.clientId) ??
      (lobby.transportMode === 'CLOUD'
        ? lobby.participants.find((p) => p.role === identity.role) ?? null
        : null)
    );
  }, [identity, lobby]);

  const opponentParticipant = useMemo(() => {
    if (!lobby || !identity) return null;
    return (
      lobby.participants.find((p) => {
        if (lobby.transportMode === 'CLOUD' && identity.role) {
          return p.role !== identity.role;
        }
        return p.clientId !== identity.clientId;
      }) ?? null
    );
  }, [identity, lobby]);

  const toggleReady = useCallback(async () => {
    if (cloudHostRef.current) {
      const rt = cloudHostRef.current;
      const hostP = rt.lobbyState.participants.find((p) => p.role === 'HOST');
      if (hostP) {
        hostP.ready = !hostP.ready;
        commitCloudHostUpdate(true, false);
      }
      return;
    }
    if (cloudClientRef.current && identityRef.current?.role === 'GUEST') {
      const nextReady = !(myParticipant?.ready ?? false);
      cloudClientRef.current.sendPlayerReady(nextReady);
      return;
    }
    const nextReady = !(myParticipant?.ready ?? false);
    await emitLobbyEvent('lobby:setReady', { ready: nextReady });
  }, [commitCloudHostUpdate, emitLobbyEvent, myParticipant?.ready]);

  const applyCloudHostSide = useCallback(
    (hostSide: PlayerSide) => {
      const rt = cloudHostRef.current;
      if (!rt || rt.lobbyState.phase !== 'LOBBY') return;
      rt.lobbyState.hostSide = hostSide;
      const guestSide = getOppositeSide(hostSide);
      for (const p of rt.lobbyState.participants) {
        p.side = p.role === 'HOST' ? hostSide : guestSide;
      }
      if (identityRef.current) {
        const nextId = { ...identityRef.current, side: hostSide };
        setIdentity(nextId);
        identityRef.current = nextId;
      }
      commitCloudHostUpdate(true, false);
    },
    [commitCloudHostUpdate],
  );

  const setHostSide = useCallback(
    async (side: PlayerSide) => {
      if (cloudHostRef.current) {
        applyCloudHostSide(side);
        return;
      }
      await emitLobbyEvent('lobby:setSide', { hostSide: side });
    },
    [applyCloudHostSide, emitLobbyEvent],
  );

  const randomizeSides = useCallback(async () => {
    if (cloudHostRef.current) {
      const side: PlayerSide = Math.random() < 0.5 ? 'RED' : 'BLUE';
      applyCloudHostSide(side);
      return;
    }
    await emitLobbyEvent('lobby:randomizeSides');
  }, [applyCloudHostSide, emitLobbyEvent]);

  const setControlMode = useCallback(
    async (mode: ControlMode) => {
      if (identityRef.current?.role === 'SPECTATOR') {
        return;
      }
      if (cloudHostRef.current) {
        const rt = cloudHostRef.current;
        rt.lobbyState.controlMode = mode;
        rt.lobbyState.settings = { ...rt.lobbyState.settings, initialControlMode: mode };
        if (rt.lobbyState.phase === 'DRAFTING' && rt.draftState) {
          const res = applyDraftAction(
            rt.draftState,
            { type: 'SET_CONTROL_MODE', controlMode: mode },
            { isHost: true, actorSide: rt.lobbyState.hostSide },
            Date.now(),
          );
          if (res.ok) rt.draftState = res.state;
        }
        commitCloudHostUpdate(true, true);
        return;
      }

      if (appModeRef.current === 'LOCAL') {
        const current = draftRef.current;
        if (!current) return;
        const res = applyDraftAction(
          current,
          { type: 'SET_CONTROL_MODE', controlMode: mode },
          { isHost: true },
          Date.now(),
        );
        if (res.ok) {
          setDraft(res.state);
          setErrorMessage(null);
        } else {
          setErrorMessage(res.message);
        }
        return;
      }
      await emitLobbyEvent('lobby:setControlMode', { controlMode: mode });
    },
    [commitCloudHostUpdate, emitLobbyEvent],
  );

  const setFormation = useCallback(
    async (formationId: FormationId) => {
      if (cloudHostRef.current) {
        const rt = cloudHostRef.current;
        if (rt.lobbyState.phase !== 'LOBBY' || !(formationId in FORMATIONS)) return;
        rt.lobbyState.formationId = formationId;
        rt.lobbyState.settings = {
          ...rt.lobbyState.settings,
          formationId,
          useIndividualFormations: false,
          redFormationId: formationId,
          blueFormationId: formationId,
        };
        if (rt.customPack && rt.customPack.formationId !== formationId) {
          rt.customPack = null;
          rt.lobbyState.hasCustomPack = false;
        }
        commitCloudHostUpdate(true, false);
        return;
      }
      await emitLobbyEvent('lobby:setFormation', { formationId });
    },
    [commitCloudHostUpdate, emitLobbyEvent],
  );

  const updateLobbyConfig = useCallback(
    async (payload: {
      settings?: Partial<DraftSettings>;
      customPack?: GeneratedDraftPack | null;
    }) => {
      if (cloudHostRef.current) {
        const rt = cloudHostRef.current;
        if (rt.lobbyState.phase !== 'LOBBY') return;
        if (payload.settings) {
          const merged = normalizeDraftFormationSettings({
            ...rt.lobbyState.settings,
            ...payload.settings,
            appMode: 'ONLINE',
          });
          rt.lobbyState.settings = merged;
          rt.lobbyState.formationId = merged.formationId;
          rt.lobbyState.controlMode = merged.initialControlMode;
        }
        if ('customPack' in payload) {
          rt.customPack = payload.customPack ?? null;
          rt.lobbyState.hasCustomPack = Boolean(rt.customPack);
        }
        commitCloudHostUpdate(true, false);
        return;
      }

      if ('customPack' in payload && window.electronBridge?.setOnlineRoomPack) {
        await window.electronBridge.setOnlineRoomPack(payload.customPack ?? null);
        if (payload.settings) {
          await emitLobbyEvent('lobby:updateConfig', { settings: payload.settings });
        }
        return;
      }
      await emitLobbyEvent('lobby:updateConfig', payload);
    },
    [commitCloudHostUpdate, emitLobbyEvent],
  );

  const startOnlineDraft = useCallback(
    async (customPack?: GeneratedDraftPack | null, sourceCards?: readonly DraftCard[]) => {
      if (cloudHostRef.current) {
        const rt = cloudHostRef.current;
        if (rt.lobbyState.phase !== 'LOBBY') return;
        if (sourceCards && sourceCards.length > 0) {
          rt.sourceCards = sourceCards;
        }
        const hostP = rt.lobbyState.participants.find((p) => p.role === 'HOST');
        const guestP = rt.lobbyState.participants.find((p) => p.role === 'GUEST');
        const hostLabel = hostP?.name ?? rt.lobbyState.hostName;
        const guestLabel =
          guestP?.name ??
          rt.lobbyState.guestName ??
          (rt.lobbyState.hostSide === 'RED' ? 'Синий' : 'Красный');

        const redName = rt.lobbyState.hostSide === 'RED' ? hostLabel : guestLabel;
        const blueName = rt.lobbyState.hostSide === 'BLUE' ? hostLabel : guestLabel;
        const activePack = customPack !== undefined ? customPack : rt.customPack;
        rt.customPack = activePack ?? null;

        const startSettings = normalizeDraftFormationSettings(
          {
            ...rt.lobbyState.settings,
            formationId: rt.lobbyState.formationId,
            initialControlMode: rt.lobbyState.controlMode,
            appMode: 'ONLINE',
            redName,
            blueName,
          },
          rt.lobbyState.formationId,
        );
        const isVetoMode = startSettings.formationSelectionMode === 'veto';
        const validatedPack =
          !isVetoMode && activePack && activePack.formationId === startSettings.formationId
            ? activePack
            : undefined;

        rt.draftState = createInitialDraftState({
          settings: startSettings,
          pack: validatedPack,
          sourceCards: rt.sourceCards ?? undefined,
          seed: Date.now() % 1000000,
        });
        rt.lobbyState.phase = 'DRAFTING';
        void window.electronBridge?.appendOnlineSyncLog?.(
          `[START_DRAFT] phase LOBBY -> ${rt.draftState.status} formation=${rt.draftState.formation.id} nextRev=${rt.stateVersion + 1}`,
        );
        commitCloudHostUpdate(true, true);
        return;
      }

      if (customPack !== undefined && window.electronBridge?.setOnlineRoomPack) {
        await window.electronBridge.setOnlineRoomPack(customPack);
        await emitLobbyEvent('lobby:startDraft', {});
        return;
      }
      await emitLobbyEvent('lobby:startDraft', { customPack });
    },
    [commitCloudHostUpdate, emitLobbyEvent],
  );

  const returnToLobby = useCallback(async () => {
    if (cloudHostRef.current) {
      const rt = cloudHostRef.current;
      rt.lobbyState.phase = 'LOBBY';
      rt.draftState = null;
      for (const member of rt.lobbyState.participants) {
        member.ready = false;
      }
      commitCloudHostUpdate(true, false);
      return;
    }
    if (appModeRef.current === 'LOCAL') {
      setDraft(null);
      setAppMode(null);
      setIdentity(null);
      setPhase('START');
      setConnectionStatus('DISCONNECTED');
      return;
    }
    await emitLobbyEvent('lobby:returnToLobby');
  }, [commitCloudHostUpdate, emitLobbyEvent]);

  const startTunnel = useCallback(async (provider: import('@shared/types').PublicProvider) => {
    const bridge = window.electronBridge;
    if (!bridge) return;
    setErrorMessage(null);
    const nextTunnel = await bridge.startPublicLink(provider);
    setLobby((prev) => (prev ? { ...prev, tunnel: nextTunnel } : prev));
  }, []);

  const stopTunnel = useCallback(async () => {
    const bridge = window.electronBridge;
    if (!bridge) return;
    const nextTunnel = await bridge.stopPublicLink();
    setLobby((prev) => (prev ? { ...prev, tunnel: nextTunnel } : prev));
  }, []);

  const openExternalUrl = useCallback(async (url: string) => {
    if (window.electronBridge) {
      await window.electronBridge.openExternalUrl(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }, []);

  /** Универсальная отправка действия драфта (LOCAL / CLOUD Host / CLOUD Guest / Socket.IO) */
  const dispatchDraftAction = useCallback(
    async (
      action: DraftAction,
    ): Promise<{
      ok: boolean;
      error?: string;
      message?: string;
      awaitingSlotSelection?: boolean;
    }> => {
      if (identityRef.current?.role === 'SPECTATOR') {
        return {
          ok: false,
          error: 'UNAUTHORIZED_ACTION',
          message: 'Режим наблюдателя: управление отключено.',
        };
      }

      if (cloudHostRef.current) {
        const rt = cloudHostRef.current;
        const current = rt.draftState;
        if (!current) {
          return { ok: false, error: 'NO_ACTIVE_DRAFT', message: 'Драфт не запущен.' };
        }
        const hadRoundsBefore = current.rounds.length > 0;
        const applyOptions =
          current.status === 'FORMATION_VETO'
            ? {
                sourceCards: rt.sourceCards ?? undefined,
                packFilters: {
                  minOvr: HARD_MIN_OVR,
                  prioritizeSpecialCards: true,
                  recentSessionCardIds: readRecentDraftSessions(),
                },
              }
            : undefined;
        const result = applyDraftAction(
          current,
          action,
          { isHost: true, actorSide: rt.lobbyState.hostSide },
          Date.now(),
          applyOptions,
        );
        if (!result.ok) {
          setErrorMessage(result.message);
          return { ok: false, error: result.error, message: result.message };
        }
        if (!hadRoundsBefore && result.state.rounds.length > 0) {
          rememberDraftSession({
            formationId: result.state.formation.id,
            rounds: result.state.rounds,
            pandoraPool: result.state.pandoraPool,
          });
        }
        rt.draftState = result.state;
        rt.lobbyState.controlMode = result.state.controlMode;
        if (result.state.formation.id !== rt.lobbyState.formationId) {
          rt.lobbyState.formationId = result.state.formation.id;
          rt.lobbyState.settings = result.state.settings;
        }
        setErrorMessage(null);
        commitCloudHostUpdate(true, true);
        return { ok: true, awaitingSlotSelection: result.awaitingSlotSelection };
      }

      if (cloudClientRef.current && identityRef.current?.role === 'GUEST') {
        if (!GUEST_ALLOWED_ACTIONS.has(action.type)) {
          const msg = 'Эта команда доступна только хосту.';
          setErrorMessage(msg);
          return { ok: false, error: 'UNAUTHORIZED_ACTION', message: msg };
        }
        cloudClientRef.current.sendPlayerAction(action as GuestAllowedDraftAction);
        return { ok: true };
      }

      if (appModeRef.current === 'LOCAL') {
        const current = draftRef.current;
        if (!current) {
          return { ok: false, error: 'NO_ACTIVE_DRAFT', message: 'Драфт не запущен.' };
        }
        const hadRoundsBefore = current.rounds.length > 0;
        const actor: ActionActor = {
          isHost: true,
          actorSide:
            current.status === 'FORMATION_VETO'
              ? (current.formationVeto?.currentTurnSide ?? 'RED')
              : (getEffectiveTurnChooserSide(current) ?? 'RED'),
        };
        const applyOptions =
          current.status === 'FORMATION_VETO'
            ? {
                sourceCards: localSourceCardsRef.current ?? undefined,
                packFilters: {
                  minOvr: HARD_MIN_OVR,
                  prioritizeSpecialCards: true,
                  recentSessionCardIds: readRecentDraftSessions(),
                },
              }
            : undefined;
        const result = applyDraftAction(current, action, actor, Date.now(), applyOptions);
        if (!result.ok) {
          setErrorMessage(result.message);
          return { ok: false, error: result.error, message: result.message };
        }
        if (!hadRoundsBefore && result.state.rounds.length > 0) {
          rememberDraftSession({
            formationId: result.state.formation.id,
            rounds: result.state.rounds,
            pandoraPool: result.state.pandoraPool,
          });
        }
        setDraft(result.state);
        setErrorMessage(null);
        return { ok: true, awaitingSlotSelection: result.awaitingSlotSelection };
      }

      const socket = socketRef.current;
      if (!socket || !socket.connected) {
        const msg = 'Нет соединения с сервером комнаты.';
        setErrorMessage(msg);
        return { ok: false, error: 'DISCONNECTED', message: msg };
      }

      return new Promise((resolve) => {
        socket.emit('draft:action', action, (ack: SocketDraftActionAck) => {
          if (!ack || !ack.ok) {
            const msg = ack?.message ?? 'Действие отклонено сервером.';
            setErrorMessage(msg);
            resolve({ ok: false, error: ack?.error, message: msg });
            return;
          }
          setErrorMessage(null);
          resolve({ ok: true, awaitingSlotSelection: ack.awaitingSlotSelection });
        });
      });
    },
    [commitCloudHostUpdate],
  );

  /** Выход из комнаты (хост также закрывает облачный канал или локальный сервер) */
  const leaveSession = useCallback(async () => {
    const wasLanHostOnline =
      appModeRef.current === 'ONLINE' &&
      identityRef.current?.isHost &&
      !cloudHostRef.current;

    await teardownCloudTransports(true);
    disconnectSocket();
    saveGuestSession(null);
    saveCloudGuestSession(null);

    if (wasLanHostOnline && window.electronBridge) {
      await window.electronBridge.stopOnlineRoom();
    }

    setLobby(null);
    setDraft(null);
    setIdentity(null);
    setAppMode(null);
    setPhase('START');
    setConnectionStatus('DISCONNECTED');
    setErrorMessage(null);
  }, [disconnectSocket, teardownCloudTransports]);

  const isHost = Boolean(identity?.isHost);
  const isWatchSpectator = Boolean(
    identity?.role === 'SPECTATOR' ||
      (!isElectron && parsedCloudUrl.role === 'spectator') ||
      (!isElectron && Boolean(watchCodeFromUrl) && parsedCloudUrl.role === 'none'),
  );

  // Плавный автоматический переход (~1.8с) от победившей схемы вето к Раунду 1 на стороне хоста
  useEffect(() => {
    if (!isHost || !draft || draft.status !== 'FORMATION_VETO') {
      return;
    }
    const veto = draft.formationVeto;
    if (!veto || !veto.selectedFormationId) {
      return;
    }
    const completedAt = veto.completedAtMs ?? Date.now();
    const delayMs = Math.max(0, 1800 - (Date.now() - completedAt));
    const timer = window.setTimeout(() => {
      void dispatchDraftAction({ type: 'START_DRAFT_AFTER_VETO' });
    }, delayMs);
    return () => window.clearTimeout(timer);
  }, [dispatchDraftAction, draft?.id, draft?.status, draft?.formationVeto?.selectedFormationId, draft?.formationVeto?.completedAtMs, isHost]);

  const spectatorCount = lobby?.spectatorCount ?? publicRoomMeta?.spectatorCount ?? 0;
  const isSpectatorNow = useMemo(() => {
    if (isWatchSpectator) return true;
    if (appMode !== 'ONLINE' || isHost) return false;
    const activeControlMode = draft?.controlMode ?? lobby?.controlMode ?? 'PLAYERS';
    return activeControlMode === 'HOST_ONLY';
  }, [appMode, draft?.controlMode, isHost, isWatchSpectator, lobby?.controlMode]);

  const canActNow = useMemo(() => {
    if (isWatchSpectator) {
      return false;
    }
    if (!draft || draft.isPaused) {
      return false;
    }
    if (draft.status === 'FORMATION_VETO') {
      const veto = draft.formationVeto;
      if (!veto || veto.selectedFormationId) {
        return false;
      }
      if (appMode === 'LOCAL') {
        return true;
      }
      if (draft.controlMode === 'HOST_ONLY') {
        return isHost;
      }
      return identity?.side === veto.currentTurnSide;
    }
    if (draft.status !== 'IN_PROGRESS' || !draft.currentTurn) {
      return false;
    }
    if (isRoundIntroActive(draft, Date.now())) {
      return false;
    }
    if (appMode === 'LOCAL') {
      return true;
    }
    if (draft.controlMode === 'HOST_ONLY') {
      return isHost;
    }
    return identity?.side === getEffectiveTurnChooserSide(draft);
  }, [appMode, draft, identity?.side, isHost, isWatchSpectator]);

  return {
    phase,
    appMode,
    isElectron,
    isCloudConfigured,
    onlineTransportProvider,
    resolvedCloudConfig,
    cloudJoinPending,
    connectionStatus,
    errorMessage,
    clearError,
    identity,
    lobby,
    draft,
    publicRoomMeta,
    invitePinFromUrl,
    watchCodeFromUrl,
    isBusy,
    commandPending,
    requestSync,
    triggerManualSync,
    syncFeedback,
    clientBuildId,
    hostBuildId,
    isBuildMismatch,
    cloudChannelStatus,
    cloudTransportMode,
    cloudTransportLabel,
    cloudDiagnostics,
    cloudRoomCode,
    getDiagnosticsReport,
    getShortStatusSummary,
    reportClientError,
    isHost,
    isWatchSpectator,
    spectatorCount,
    myParticipant,
    opponentParticipant,
    canActNow,
    isSpectatorNow,
    retryWatch,
    createOnlineRoom,
    activateReserveLanRoom,
    joinOnlineRoom,
    completeCloudGuestJoin,
    startLocalDraft,
    toggleReady,
    setHostSide,
    randomizeSides,
    setControlMode,
    setFormation,
    updateLobbyConfig,
    startOnlineDraft,
    returnToLobby,
    startTunnel,
    stopTunnel,
    openExternalUrl,
    dispatchDraftAction,
    leaveSession,
  };
}
