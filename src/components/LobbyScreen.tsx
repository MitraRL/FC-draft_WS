import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  Crown,
  Dices,
  Eye,
  Globe,
  History,
  Link2,
  Loader2,
  LogOut,
  Monitor,
  Play,
  Radio,
  RefreshCw,
  Settings,
  Shield,
  Users,
  Wifi,
  X,
} from 'lucide-react';
import { getClientBuildId } from '@shared/buildInfo';
import {
  formatCloudTransportLabel,
  isRawSocketClosedError,
  normalizeRelayServerUrl,
} from '@shared/cloudRealtime';
import { generateDraftPack } from '@shared/data/mockCards';
import {
  evaluateLeaguePool,
  formatLeaguePoolLabel,
  normalizeLeagueFilter,
} from '@shared/engine/leagueFilter';
import { formatPaceFilterBadge, normalizePaceFilter } from '@shared/engine/paceFilter';
import { readRecentDraftSessions, rememberDraftSession } from '../utils/recentDraftSessions';
import { resolvePlayerStartingBudget } from '@shared/engine/draftEngine';
import {
  FORMATION_LIST,
  getAvailableVetoPoolSizes,
  normalizeVetoPoolSize,
} from '@shared/formations';
import {
  HARD_MIN_OVR,
  type CloudOnlineConfig,
  type ControlMode,
  type DraftCard,
  type DraftSettings,
  type FormationId,
  type FormationSelectionMode,
  type GeneratedDraftPack,
  type LeagueFilterConfig,
  type OnlineTransportProvider,
  type PaceFilterConfig,
  type PlayerSide,
  type VetoFirstBanRule,
} from '@shared/types';
import type { DraftSessionController } from '../hooks/useDraftSession';
import { LeagueFilterPanel } from './LeagueFilterPanel';
import { PaceFilterPanel } from './PaceFilterPanel';
import { BuildMismatchBanner, CopyDiagnosticsButton, CopyStatusButton } from './SyncDiagnosticControls';

const STORAGE_HOST_NAME = 'fc27_draft_host_name';
const STORAGE_GUEST_NAME = 'fc27_draft_guest_name';

function readStoredName(key: string, fallback: string): string {
  if (typeof window === 'undefined') return fallback;
  try {
    return window.localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

function writeStoredName(key: string, value: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Игнорируем ограничения хранилища
  }
}

interface LobbyScreenProps {
  session: DraftSessionController;
  studioSettings: DraftSettings;
  cardDatabase: DraftCard[];
  isLoadingLocalDb?: boolean;
  draftPack: GeneratedDraftPack;
  historyCount: number;
  onChangeSettings?: (nextSettings: DraftSettings) => void;
  onChangePack?: (nextPack: GeneratedDraftPack) => void;
  onChangeCloudOnlineConfig?: (next: CloudOnlineConfig) => void;
  onOpenSettings: (tab?: 'GG' | 'BUDGETS' | 'RULES' | 'CLOUD' | 'CONSTRUCTOR') => void;
  onOpenHistory: () => void;
}

export function LobbyScreen({
  session,
  studioSettings,
  cardDatabase,
  isLoadingLocalDb = false,
  draftPack,
  historyCount,
  onChangeSettings,
  onChangePack,
  onChangeCloudOnlineConfig,
  onOpenSettings,
  onOpenHistory,
}: LobbyScreenProps) {
  // Поля стартового меню
  const [hostName, setHostName] = useState(() => readStoredName(STORAGE_HOST_NAME, 'Хост'));
  const [onlineFormation, setOnlineFormation] = useState<FormationId>(studioSettings.formationId);
  const [onlineControlMode, setOnlineControlMode] = useState<ControlMode>('PLAYERS');

  const [joinUrlInput, setJoinUrlInput] = useState(() => {
    if (typeof window !== 'undefined' && !window.electronBridge) {
      return window.location.href;
    }
    return '';
  });
  const [joinManualPin, setJoinManualPin] = useState(() => session.invitePinFromUrl);
  const [joinPlayerName, setJoinPlayerName] = useState(() =>
    readStoredName(STORAGE_GUEST_NAME, ''),
  );

  const [localFormation, setLocalFormation] = useState<FormationId>(studioSettings.formationId);
  const [generationNumber, setGenerationNumber] = useState(0);
  const [localRedName, setLocalRedName] = useState('Красный');
  const [localBlueName, setLocalBlueName] = useState('Синий');

  // Синхронизируем выбранную в студии схему со стартовыми выпадающими списками
  useEffect(() => {
    setOnlineFormation(studioSettings.formationId);
    setLocalFormation(studioSettings.formationId);
  }, [studioSettings.formationId]);

  const availableVetoPoolSizes = useMemo(() => getAvailableVetoPoolSizes(FORMATION_LIST.length), []);
  const studioFormationMode: FormationSelectionMode =
    studioSettings.formationSelectionMode === 'veto' ? 'veto' : 'fixed';
  const studioVetoPoolSize = normalizeVetoPoolSize(
    studioSettings.formationVetoPoolSize,
    FORMATION_LIST.length,
  );
  const studioVetoFirstBan: VetoFirstBanRule = studioSettings.formationVetoFirstBan ?? 'RANDOM';
  const studioLeagueFilter = useMemo(
    () => normalizeLeagueFilter(studioSettings.leagueFilter, cardDatabase),
    [cardDatabase, studioSettings.leagueFilter],
  );
  const studioPoolLabel =
    studioSettings.poolLabel || formatLeaguePoolLabel(studioLeagueFilter);
  const studioPaceFilter = useMemo(
    () => normalizePaceFilter(studioSettings.paceFilter),
    [studioSettings.paceFilter],
  );
  const studioPaceLabel =
    studioSettings.paceLabel ?? (formatPaceFilterBadge(studioPaceFilter) ?? undefined);

  const onlineStartPoolEval = useMemo(
    () =>
      evaluateLeaguePool(cardDatabase, studioLeagueFilter, {
        formationOrVeto: studioFormationMode === 'veto' ? 'veto' : onlineFormation,
        excludeUntradeableCards: studioSettings.excludeUntradeableCards,
        paceFilter: studioPaceFilter,
      }),
    [
      cardDatabase,
      onlineFormation,
      studioFormationMode,
      studioLeagueFilter,
      studioPaceFilter,
      studioSettings.excludeUntradeableCards,
    ],
  );

  const localStartPoolEval = useMemo(
    () =>
      evaluateLeaguePool(cardDatabase, studioLeagueFilter, {
        formationOrVeto: studioFormationMode === 'veto' ? 'veto' : localFormation,
        excludeUntradeableCards: studioSettings.excludeUntradeableCards,
        paceFilter: studioPaceFilter,
      }),
    [
      cardDatabase,
      localFormation,
      studioFormationMode,
      studioLeagueFilter,
      studioPaceFilter,
      studioSettings.excludeUntradeableCards,
    ],
  );

  const applyFormationModePatch = (patch: {
    formationSelectionMode?: FormationSelectionMode;
    formationVetoPoolSize?: number;
    formationVetoFirstBan?: VetoFirstBanRule;
  }) => {
    const nextMode = patch.formationSelectionMode ?? studioFormationMode;
    onChangeSettings?.({
      ...studioSettings,
      formationSelectionMode: nextMode,
      formationVetoPoolSize: normalizeVetoPoolSize(
        patch.formationVetoPoolSize ?? studioVetoPoolSize,
        FORMATION_LIST.length,
      ),
      formationVetoFirstBan: patch.formationVetoFirstBan ?? studioVetoFirstBan,
      ...(nextMode === 'veto' ? { useIndividualFormations: false } : {}),
    });
  };

  const applyUnifiedFormation = (nextFormation: FormationId) => {
    setOnlineFormation(nextFormation);
    setLocalFormation(nextFormation);
    onChangeSettings?.({
      ...studioSettings,
      formationSelectionMode: 'fixed',
      formationId: nextFormation,
      useIndividualFormations: false,
      redFormationId: nextFormation,
      blueFormationId: nextFormation,
    });
  };

  /**
   * Гарантирует, что при смене схемы на стартовом экране или в лобби
   * драфт ВСЕГДА строится из активной базы EA FC 27 (2 555+ игроков + Кумиры/Герои/Промо-патчи),
   * а не откатывается на резервные MOCK_CARDS!
   */
  const resolvePackForFormation = (
    targetFormation: FormationId,
    forceFresh = false,
    recordSession = false,
    forceUnified = false,
    leagueFilterOverride?: LeagueFilterConfig,
    paceFilterOverride?: PaceFilterConfig,
  ): GeneratedDraftPack => {
    const effectiveLeagueFilter = leagueFilterOverride ?? studioLeagueFilter;
    const effectivePaceFilter = paceFilterOverride ?? studioPaceFilter;
    if (
      !forceFresh &&
      draftPack.formationId === targetFormation &&
      !leagueFilterOverride &&
      !paceFilterOverride
    ) {
      return draftPack;
    }
    const secondaryFormation =
      !forceUnified &&
      studioSettings.useIndividualFormations &&
      studioSettings.redFormationId === targetFormation &&
      studioSettings.blueFormationId &&
      studioSettings.blueFormationId !== targetFormation
        ? studioSettings.blueFormationId
        : undefined;

    const freshPack = generateDraftPack(
      targetFormation,
      {
        minOvr: HARD_MIN_OVR,
        prioritizeSpecialCards: true,
        ggTierGrading: studioSettings.ggTierGrading,
        tierCriteria: studioSettings.tierCriteria,
        excludeUntradeableCards: studioSettings.excludeUntradeableCards,
        leagueFilter: effectiveLeagueFilter,
        paceFilter: effectivePaceFilter,
        specialCardsSharePercent: studioSettings.specialCardsSharePercent,
        secondaryFormationId: secondaryFormation,
        recentSessionCardIds: readRecentDraftSessions(),
        seed: Math.floor(Math.random() * 0x100000000),
      },
      cardDatabase,
    );
    onChangePack?.(freshPack);
    setGenerationNumber((current) => current + 1);
    if (recordSession) rememberDraftSession(freshPack);
    return freshPack;
  };

  const handleLeagueFilterChange = (
    nextFilter: LeagueFilterConfig,
    nextPoolLabel: string,
    syncOnlineLobby = false,
  ) => {
    const activePace =
      syncOnlineLobby && session.lobby
        ? normalizePaceFilter(session.lobby.settings.paceFilter ?? studioPaceFilter)
        : studioPaceFilter;

    onChangeSettings?.({
      ...studioSettings,
      leagueFilter: nextFilter,
      poolLabel: nextPoolLabel,
    });

    const activeFormation = syncOnlineLobby && session.lobby ? session.lobby.formationId : localFormation;
    const isVeto =
      syncOnlineLobby && session.lobby
        ? session.lobby.settings.formationSelectionMode === 'veto'
        : studioFormationMode === 'veto';
    const nextEval = evaluateLeaguePool(cardDatabase, nextFilter, {
      formationOrVeto: isVeto ? 'veto' : activeFormation,
      excludeUntradeableCards: studioSettings.excludeUntradeableCards,
      paceFilter: activePace,
    });

    let nextPack: GeneratedDraftPack | null = null;
    if (!isVeto && nextEval.status !== 'insufficient') {
      try {
        nextPack = resolvePackForFormation(activeFormation, true, false, false, nextFilter, activePace);
      } catch {
        nextPack = null;
      }
    }

    if (syncOnlineLobby && session.isHost) {
      void session.updateLobbyConfig({
        settings: {
          leagueFilter: nextFilter,
          poolLabel: nextPoolLabel,
        },
        ...(nextPack ? { customPack: nextPack } : { customPack: null }),
      });
    }
  };

  const handlePaceFilterChange = (
    nextPaceFilter: PaceFilterConfig,
    nextPaceLabel: string | undefined,
    syncOnlineLobby = false,
  ) => {
    const activeLeague =
      syncOnlineLobby && session.lobby
        ? normalizeLeagueFilter(session.lobby.settings.leagueFilter ?? studioLeagueFilter, cardDatabase)
        : studioLeagueFilter;

    onChangeSettings?.({
      ...studioSettings,
      paceFilter: nextPaceFilter,
      paceLabel: nextPaceLabel,
    });

    const activeFormation = syncOnlineLobby && session.lobby ? session.lobby.formationId : localFormation;
    const isVeto =
      syncOnlineLobby && session.lobby
        ? session.lobby.settings.formationSelectionMode === 'veto'
        : studioFormationMode === 'veto';
    const nextEval = evaluateLeaguePool(cardDatabase, activeLeague, {
      formationOrVeto: isVeto ? 'veto' : activeFormation,
      excludeUntradeableCards: studioSettings.excludeUntradeableCards,
      paceFilter: nextPaceFilter,
    });

    let nextPack: GeneratedDraftPack | null = null;
    if (!isVeto && nextEval.status !== 'insufficient') {
      try {
        nextPack = resolvePackForFormation(
          activeFormation,
          true,
          false,
          false,
          activeLeague,
          nextPaceFilter,
        );
      } catch {
        nextPack = null;
      }
    }

    if (syncOnlineLobby && session.isHost) {
      void session.updateLobbyConfig({
        settings: {
          paceFilter: nextPaceFilter,
          paceLabel: nextPaceLabel,
        },
        ...(nextPack ? { customPack: nextPack } : { customPack: null }),
      });
    }
  };

  // Состояние интерфейса в Лобби
  const [provider, setProvider] = useState<import('@shared/types').PublicProvider>('auto');
  const [selectedAddressIp, setSelectedAddressIp] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const lobby = session.lobby;
  const autoStarting = useRef(false);
  const [startError, setStartError] = useState('');
  const autoStart = session.isHost && session.phase === 'LOBBY' && lobby?.transportMode === 'CLOUD' &&
    lobby.controlMode === 'PLAYERS' && ['HOST', 'GUEST'].every(role =>
      lobby.participants.some(player => player.role === role && player.connected && player.ready));

  useEffect(() => {
    if (!autoStart || !lobby) {
      autoStarting.current = false;
      return;
    }
    if (autoStarting.current) return;
    const filter = normalizeLeagueFilter(lobby.settings.leagueFilter ?? studioLeagueFilter, cardDatabase);
    const pace = normalizePaceFilter(lobby.settings.paceFilter ?? studioPaceFilter);
    const veto = lobby.settings.formationSelectionMode === 'veto';
    const evaluation = evaluateLeaguePool(cardDatabase, filter, {
      formationOrVeto: veto ? 'veto' : lobby.formationId,
      excludeUntradeableCards: lobby.settings.excludeUntradeableCards, paceFilter: pace,
    });
    if (evaluation.status === 'insufficient') return;
    autoStarting.current = true;
    setStartError('');
    try {
      const pack = veto ? null : resolvePackForFormation(lobby.formationId, true, true,
        !lobby.settings.useIndividualFormations, filter, pace);
      void session.startOnlineDraft(pack, cardDatabase).catch(error => setStartError(String(error)));
    } catch (error) {
      setStartError(String(error));
    }
  }, [autoStart, lobby, cardDatabase, studioLeagueFilter, studioPaceFilter, session.startOnlineDraft]);

  // При появлении адресов выбираем первый приоритетный (Radmin VPN -> LAN -> localhost)
  useEffect(() => {
    if (!lobby || lobby.addresses.length === 0) return;
    const stillExists = lobby.addresses.some((a) => a.ip === selectedAddressIp);
    if (!stillExists) {
      setSelectedAddressIp(lobby.addresses[0]!.ip);
    }
  }, [lobby, selectedAddressIp]);

  const selectedAddress = useMemo(() => {
    if (!lobby) return null;
    return (
      lobby.addresses.find((a) => a.ip === selectedAddressIp) ?? lobby.addresses[0] ?? null
    );
  }, [lobby, selectedAddressIp]);

  const urlContainsPin = useMemo(() => /[?&]pin=\d{4}\b/i.test(joinUrlInput), [joinUrlInput]);

  const copyToClipboard = async (text: string, key: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopiedKey(key);
      window.setTimeout(() => {
        setCopiedKey((prev) => (prev === key ? null : prev));
      }, 2000);
    }
  };

  const handleCreateOnlineRoom = async (transport: 'CLOUD' | 'LAN' = 'CLOUD') => {
    const clean = hostName.trim() || 'Хост';
    writeStoredName(STORAGE_HOST_NAME, clean);
    const isVeto = studioFormationMode === 'veto';
    const keepDistinctIndividual = Boolean(
      !isVeto &&
        studioSettings.useIndividualFormations &&
        studioSettings.redFormationId === onlineFormation &&
        studioSettings.blueFormationId &&
        studioSettings.blueFormationId !== onlineFormation,
    );
    const compatiblePack = isVeto
      ? null
      : resolvePackForFormation(
          onlineFormation,
          true,
          false,
          !keepDistinctIndividual,
          studioLeagueFilter,
        );
    await session.createOnlineRoom({
      hostName: clean,
      formationId: onlineFormation,
      controlMode: onlineControlMode,
      settings: {
        ...studioSettings,
        leagueFilter: studioLeagueFilter,
        poolLabel: studioPoolLabel,
        paceFilter: studioPaceFilter,
        paceLabel: studioPaceLabel,
        formationSelectionMode: studioFormationMode,
        formationVetoPoolSize: studioVetoPoolSize,
        formationVetoFirstBan: studioVetoFirstBan,
        formationId: onlineFormation,
        useIndividualFormations: keepDistinctIndividual,
        redFormationId: keepDistinctIndividual ? studioSettings.redFormationId : onlineFormation,
        blueFormationId: keepDistinctIndividual ? studioSettings.blueFormationId : onlineFormation,
        initialControlMode: onlineControlMode,
      },
      customPack: compatiblePack,
      sourceCards: cardDatabase,
      transport,
    });
  };

  const handleJoinRoom = async (overrideUrl?: string) => {
    const cleanName = joinPlayerName.trim();
    if (cleanName) {
      writeStoredName(STORAGE_GUEST_NAME, cleanName);
    }
    await session.joinOnlineRoom({
      inviteUrl: overrideUrl ?? joinUrlInput,
      pin: joinManualPin,
      playerName: cleanName,
    });
  };

  // ==================== ЭКРАН ГОСТЯ ПО ОБЛАЧНОЙ ССЫЛКЕ (?room=<id>&pin=<pin>) ====================
  if (!session.isElectron && session.cloudJoinPending) {
    const handleCloudGuestSubmit = async () => {
      const cleanName = joinPlayerName.trim();
      if (cleanName) {
        writeStoredName(STORAGE_GUEST_NAME, cleanName);
      }
      await session.completeCloudGuestJoin(cleanName);
    };

    return (
      <div className="flex min-h-screen items-center justify-center bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_42%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_42%),#080c16] px-4 py-8 text-slate-100">
        <div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/[0.04] p-7 shadow-2xl backdrop-blur-2xl">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-400/35 bg-sky-500/15 text-sky-300">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-sky-400">
                Приглашение в драфт 1v1
              </p>
              <h1 className="text-xl font-bold text-white">EA FC 27 Fantasy Draft</h1>
            </div>
          </div>

          <div className="mt-5 rounded-2xl border border-white/10 bg-slate-950/60 p-4 text-xs text-slate-300">
            <p className="text-sm font-semibold text-white">
              {lobby ? `Комната хоста: ${lobby.hostName}` : `Комната #${session.cloudJoinPending.roomId}`}
            </p>
            <p className="mt-1 text-slate-400">
              {lobby ? (
                <>
                  Схема:{' '}
                  <strong className="text-slate-200">
                    {lobby.settings.formationSelectionMode === 'veto'
                      ? `Бан схем (${normalizeVetoPoolSize(lobby.settings.formationVetoPoolSize, FORMATION_LIST.length)})`
                      : lobby.formationId}
                  </strong>{' '}
                  {lobby.settings.poolLabel && (
                    <>
                      • Пул:{' '}
                      <strong className="text-sky-200">{lobby.settings.poolLabel}</strong>{' '}
                    </>
                  )}
                  {lobby.settings.paceLabel && (
                    <>
                      • Скорость:{' '}
                      <strong className="font-mono text-emerald-200">{lobby.settings.paceLabel}</strong>{' '}
                    </>
                  )}
                  • Зрителей:{' '}
                  <strong className="text-violet-300">👁 {session.spectatorCount}</strong>
                </>
              ) : session.connectionStatus === 'CONNECTING' ? (
                'Подключаемся к облачному каналу комнаты…'
              ) : (
                'Введите ваш игровой ник для входа в лобби.'
              )}
            </p>
          </div>

          {session.errorMessage && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
              <span className="break-words">{session.errorMessage}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} compact />
                <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} compact />
              </div>
            </div>
          )}

          <div className="mt-5 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                Ваш игровой ник
              </label>
              <input
                type="text"
                autoFocus
                value={joinPlayerName}
                onChange={(e) => setJoinPlayerName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleCloudGuestSubmit();
                  }
                }}
                placeholder="Например, Alex_FC"
                className="w-full rounded-xl border border-white/15 bg-slate-950/80 px-4 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-sky-400/70"
              />
            </div>

            <button
              type="button"
              onClick={() => void handleCloudGuestSubmit()}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-emerald-500 px-5 py-3 text-sm font-bold text-slate-950 shadow-lg transition hover:brightness-110"
            >
              <Play className="h-4 w-4" />
              Войти в лобби 1v1
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== ОЖИДАНИЕ ВХОДА ГОСТЯ В ОБЛАЧНУЮ КОМНАТУ ====================
  if (
    !session.isElectron &&
    !session.cloudJoinPending &&
    !session.isWatchSpectator &&
    !session.isHost &&
    session.appMode === 'ONLINE' &&
    session.phase === 'START' &&
    !lobby &&
    !session.draft
  ) {
    const diag = session.cloudDiagnostics;
    const activeTransportLabel =
      session.cloudTransportLabel ??
      formatCloudTransportLabel(session.cloudTransportMode ?? 'ws');
    const isRelayClient =
      diag?.provider === 'relay' ||
      session.cloudTransportMode === 'relay_websocket' ||
      session.cloudTransportMode === 'relay_polling';
    const roomLabel = session.cloudRoomCode ? `#${session.cloudRoomCode}` : 'комнату';
    const liveStatusLine = diag?.lastDbError
      ? `${isRelayClient ? 'Релей' : 'HTTPS'}: ошибка — ${diag.lastDbError}`
      : diag?.lastDbRowFound === false
        ? `${isRelayClient ? 'Релей' : 'HTTPS'}: комната ${roomLabel} пока не найдена (ждём хоста или проверьте ссылку)`
        : `${activeTransportLabel} · канал: ${session.cloudChannelStatus ?? 'JOINING'} · build: ${session.clientBuildId ?? getClientBuildId()}`;

    return (
      <div className="flex min-h-screen items-center justify-center bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_42%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_42%),#080c16] px-4 py-8 text-slate-100">
        <div className="w-full max-w-md space-y-4 rounded-3xl border border-white/15 bg-white/[0.04] p-7 shadow-2xl backdrop-blur-2xl">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-400/35 bg-sky-500/15 text-sky-300">
                <Loader2 className="h-5 w-5 animate-spin" />
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-sky-400">
                  Вход в комнату {session.cloudRoomCode ? `#${session.cloudRoomCode}` : ''}
                </p>
                <h1 className="text-lg font-bold text-white">Загружаем состояние матча…</h1>
              </div>
            </div>
            <span className="rounded-lg border border-sky-400/35 bg-sky-500/15 px-2 py-1 font-mono text-[10px] font-bold text-sky-100">
              {activeTransportLabel}
            </span>
          </div>

          <p className="text-xs leading-relaxed text-slate-300">
            {isRelayClient
              ? 'Подключаемся к релей-серверу Socket.IO и получаем актуальный снимок комнаты.'
              : 'Получаем актуальный снимок комнаты напрямую по HTTPS без ожидания WebSocket. Это занимает 1–2 секунды.'}
          </p>

          <div
            data-testid="guest-loading-status"
            className="rounded-xl border border-white/10 bg-slate-950/70 px-3 py-2 font-mono text-[11px] text-slate-300"
          >
            {liveStatusLine}
          </div>

          {session.syncFeedback && (
            <div
              className={`rounded-xl border px-3 py-2 text-xs font-semibold ${
                session.syncFeedback.ok
                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-100'
                  : 'border-amber-400/40 bg-amber-500/15 text-amber-100'
              }`}
            >
              {session.syncFeedback.text}
            </div>
          )}

          {session.errorMessage && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
              <span className="break-words">{session.errorMessage}</span>
              <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} compact />
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void session.triggerManualSync?.()}
              className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-400/45 bg-sky-500/20 px-4 py-2.5 text-xs font-bold text-sky-100 transition hover:bg-sky-500/30"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Синхронизировать
            </button>
            <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} />
            <button
              type="button"
              onClick={() => void session.leaveSession()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-semibold text-slate-300 transition hover:bg-white/10"
            >
              <LogOut className="h-3.5 w-3.5" />
              Отмена
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ==================== РЕЖИМ НАБЛЮДАТЕЛЯ (?watch=CODE, ТОЛЬКО ПРОСМОТР) ====================
  if (session.isWatchSpectator) {
    const redParticipant = lobby?.participants.find((p) => p.side === 'RED') ?? null;
    const blueParticipant = lobby?.participants.find((p) => p.side === 'BLUE') ?? null;
    const isWaitingForInitialSnapshot =
      !lobby &&
      !session.errorMessage &&
      (session.connectionStatus === 'CONNECTING' ||
        session.connectionStatus === 'RECONNECTING' ||
        session.connectionStatus === 'CONNECTED' ||
        session.isBusy);
    const isConnecting =
      session.connectionStatus === 'CONNECTING' ||
      session.connectionStatus === 'RECONNECTING' ||
      isWaitingForInitialSnapshot;

    return (
      <div className="min-h-screen bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_42%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_42%),#080c16] px-4 py-8 text-slate-100 sm:px-6">
        <div className="mx-auto flex max-w-4xl flex-col gap-6">
          <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.04] px-6 py-4 backdrop-blur-xl">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-violet-400/35 bg-violet-500/15 text-violet-300">
                <Eye className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs font-bold uppercase tracking-widest text-violet-300">
                  Режим наблюдателя · Только просмотр
                </p>
                <h1 className="text-xl font-bold text-white">EA FC 27 Fantasy Draft</h1>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/35 bg-violet-500/15 px-3 py-1.5 text-xs font-bold text-violet-200">
                <Eye className="h-3.5 w-3.5" />
                {session.spectatorCount}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                  session.connectionStatus === 'CONNECTED'
                    ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                    : isConnecting
                      ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                      : 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                }`}
              >
                {isConnecting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wifi className="h-3.5 w-3.5" />
                )}
                {session.connectionStatus === 'CONNECTED'
                  ? 'В эфире'
                  : isConnecting
                    ? 'Подключение...'
                    : 'Нет связи'}
              </span>
            </div>
          </header>

          {lobby ? (
            <section className="space-y-5 rounded-3xl border border-white/10 bg-white/[0.04] p-6 backdrop-blur-xl">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-extrabold text-white">Ожидание старта драфта</h2>
                  <p className="mt-1 text-sm text-slate-400">
                    Как только хост запустит драфт, доска и составы появятся автоматически.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-xl border border-sky-400/30 bg-sky-500/15 px-3.5 py-1.5 text-xs font-bold text-sky-200">
                    {lobby.settings.formationSelectionMode === 'veto'
                      ? `Бан схем (${normalizeVetoPoolSize(lobby.settings.formationVetoPoolSize, FORMATION_LIST.length)} шт.)`
                      : `Схема: ${lobby.formationId}`}
                  </span>
                  {lobby.settings.poolLabel && (
                    <span className="rounded-xl border border-amber-400/30 bg-amber-500/12 px-3.5 py-1.5 text-xs font-bold text-amber-100">
                      Пул: {lobby.settings.poolLabel}
                    </span>
                  )}
                  {lobby.settings.paceLabel && (
                    <span className="rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3.5 py-1.5 font-mono text-xs font-extrabold text-emerald-100">
                      {lobby.settings.paceLabel}
                    </span>
                  )}
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                {[
                  { side: 'RED' as const, label: 'Красный', participant: redParticipant },
                  { side: 'BLUE' as const, label: 'Синий', participant: blueParticipant },
                ].map(({ side, label, participant }) => {
                  const isRed = side === 'RED';
                  return (
                    <div
                      key={side}
                      className={`rounded-2xl border p-5 ${
                        isRed
                          ? 'border-rose-500/35 bg-rose-500/[0.08]'
                          : 'border-sky-500/35 bg-sky-500/[0.08]'
                      }`}
                    >
                      <span
                        className={`inline-flex rounded-lg border px-2.5 py-1 text-xs font-bold uppercase tracking-wider ${
                          isRed
                            ? 'border-rose-400/30 bg-rose-500/20 text-rose-200'
                            : 'border-sky-400/30 bg-sky-500/20 text-sky-200'
                        }`}
                      >
                        {label}
                      </span>
                      <p className="mt-3 text-lg font-bold text-white">
                        {participant?.name ?? 'Ожидание игрока...'}
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        {participant
                          ? participant.ready
                            ? 'Готов к старту'
                            : participant.connected
                              ? 'В лобби'
                              : 'Переподключение...'
                          : 'Слот свободен'}
                      </p>
                    </div>
                  );
                })}
              </div>
            </section>
          ) : (
            <section className="flex flex-col items-center justify-center gap-4 rounded-3xl border border-white/10 bg-white/[0.04] px-6 py-12 text-center backdrop-blur-xl">
              {isConnecting ? (
                <>
                  <Loader2 className="h-9 w-9 animate-spin text-violet-300" />
                  <h2 className="text-lg font-bold text-white">Подключаемся к трансляции...</h2>
                  <p className="max-w-md text-sm text-slate-400">
                    Загружаем текущее состояние драфта в режиме наблюдателя.
                  </p>
                </>
              ) : (
                <>
                  <AlertTriangle className="h-9 w-9 text-amber-300" />
                  <h2 className="text-lg font-bold text-white">Трансляция недоступна</h2>
                  <p className="max-w-md text-sm text-slate-300">
                    {session.errorMessage ??
                      'Комната закрыта хостом или ссылка наблюдателя недействительна.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void session.retryWatch()}
                    className="inline-flex items-center gap-2 rounded-xl bg-violet-400 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-violet-300"
                  >
                    <RefreshCw className="h-4 w-4" />
                    Повторить подключение
                  </button>
                </>
              )}
            </section>
          )}
        </div>
      </div>
    );
  }

  // ==================== РЕЖИМ ЛОББИ АКТИВНОЙ ОНЛАЙН-КОМНАТЫ ====================
  if (session.phase === 'LOBBY' && lobby) {
    const redParticipant = lobby.participants.find((p) => p.side === 'RED') ?? null;
    const blueParticipant = lobby.participants.find((p) => p.side === 'BLUE') ?? null;
    const guestParticipant = lobby.participants.find((p) => p.role === 'GUEST') ?? null;
    const hostParticipant = lobby.participants.find((p) => p.role === 'HOST') ?? null;

    const bothReady =
      Boolean(hostParticipant?.ready) &&
      Boolean(guestParticipant?.connected && guestParticipant?.ready);
    const activeOnlineLeagueFilter = normalizeLeagueFilter(
      lobby.settings.leagueFilter ?? studioLeagueFilter,
      cardDatabase,
    );
    const activeOnlinePaceFilter = normalizePaceFilter(
      lobby.settings.paceFilter ?? studioPaceFilter,
    );
    const onlineLobbyPoolEval = session.isHost
      ? evaluateLeaguePool(cardDatabase, activeOnlineLeagueFilter, {
          formationOrVeto:
            lobby.settings.formationSelectionMode === 'veto' ? 'veto' : lobby.formationId,
          excludeUntradeableCards:
            lobby.settings.excludeUntradeableCards ?? studioSettings.excludeUntradeableCards,
          paceFilter: activeOnlinePaceFilter,
        })
      : null;
    const onlinePoolInsufficient = onlineLobbyPoolEval?.status === 'insufficient';
    const canHostStart =
      !onlinePoolInsufficient &&
      (lobby.controlMode === 'HOST_ONLY' ? Boolean(hostParticipant?.ready) : bothReady);

    const renderPlayerSlot = (side: PlayerSide, participant: typeof redParticipant) => {
      const isRed = side === 'RED';
      const isMe = participant?.clientId === session.identity?.clientId;
      const borderClass = isRed
        ? 'border-rose-500/35 bg-rose-500/[0.08]'
        : 'border-sky-500/35 bg-sky-500/[0.08]';
      const badgeClass = isRed
        ? 'bg-rose-500/20 text-rose-200 border-rose-400/30'
        : 'bg-sky-500/20 text-sky-200 border-sky-400/30';

      return (
        <div className={`rounded-2xl border p-5 backdrop-blur-xl transition ${borderClass}`}>
          <div className="flex items-center justify-between gap-2">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-bold uppercase tracking-wider ${badgeClass}`}
            >
              {isRed ? 'Красный (1-й ход в Р1)' : 'Синий'}
            </span>
            {participant?.role === 'HOST' && (
              <span className="inline-flex items-center gap-1 rounded-full border border-amber-400/30 bg-amber-500/15 px-2.5 py-0.5 text-xs font-medium text-amber-200">
                <Crown className="h-3.5 w-3.5" />
                Хост
              </span>
            )}
          </div>

          <div className="mt-4">
            {participant ? (
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-lg font-bold text-white">
                    {participant.name}
                    {isMe && <span className="ml-2 text-xs font-normal text-slate-400">(вы)</span>}
                  </p>
                  <p className="mt-1 flex items-center gap-1.5 text-xs">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        participant.connected ? 'bg-emerald-400' : 'animate-pulse bg-amber-400'
                      }`}
                    />
                    <span className={participant.connected ? 'text-emerald-300' : 'text-amber-300'}>
                      {participant.connected
                        ? `Подключён: ${participant.name}`
                        : 'Отключился · ожидание переподключения...'}
                    </span>
                  </p>
                </div>

                <span
                  className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                    participant.ready
                      ? 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                      : 'border-white/10 bg-white/5 text-slate-400'
                  }`}
                >
                  {participant.ready ? (
                    <>
                      <CheckCircle2 className="h-4 w-4 text-emerald-300" />
                      Готов
                    </>
                  ) : (
                    'Не готов'
                  )}
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-3 py-1">
                <span className="relative flex h-3 w-3">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-amber-400 opacity-75" />
                  <span className="relative inline-flex h-3 w-3 rounded-full bg-amber-400" />
                </span>
                <div>
                  <p className="text-sm font-semibold text-slate-200">Ожидание соперника...</p>
                  <p className="text-xs text-slate-400">
                    Отправьте другу ссылку приглашения — он зайдёт прямо из браузера
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      );
    };

    return (
      <div className="min-h-screen bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_42%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_42%),#080c16] px-4 py-6 text-slate-100 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-col gap-5">
          {/* Верхняя шапка Лобби */}
          <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.04] px-6 py-4 backdrop-blur-xl">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-sky-400/30 bg-sky-500/15 text-sky-300">
                <Radio className="h-5 w-5" />
              </div>
              <div>
                <p className="text-xs font-semibold uppercase tracking-widest text-sky-400">
                  Онлайн-лобби 1v1
                </p>
                <h1 className="text-xl font-bold text-white">EA FC 27 Fantasy Draft</h1>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <span
                data-testid="lobby-channel-pill"
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-slate-950/70 px-3 py-1.5 text-xs font-semibold text-slate-200"
              >
                <Shield className="h-3.5 w-3.5 text-emerald-400" />
                {lobby.transportMode === 'CLOUD' ? 'Канал:' : 'PIN:'}{' '}
                <span className="font-mono text-sm tracking-widest text-white">
                  {lobby.transportMode === 'CLOUD'
                    ? (lobby.roomId || lobby.cloudLinks?.roomId || session.cloudRoomCode || lobby.roomPin || '—')
                    : lobby.roomPin}
                </span>
                {lobby.transportMode === 'CLOUD' && session.cloudChannelStatus && session.cloudChannelStatus !== 'IDLE' && (
                  <span
                    data-testid="lobby-channel-status"
                    className={`rounded-md border px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                      session.cloudTransportMode === 'https_fallback' ||
                      session.cloudTransportMode === 'relay_polling'
                        ? 'border-sky-400/45 bg-sky-500/20 text-sky-100'
                        : session.cloudChannelStatus === 'SUBSCRIBED'
                          ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                          : session.cloudChannelStatus === 'JOINING' || session.cloudChannelStatus === 'CONNECTING'
                            ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                            : 'border-rose-400/45 bg-rose-500/20 text-rose-200'
                    }`}
                  >
                    {session.cloudTransportMode === 'https_fallback'
                      ? 'HTTPS'
                      : session.cloudTransportMode === 'relay_polling'
                        ? 'POLLING'
                        : session.cloudTransportMode === 'relay_websocket' && session.cloudChannelStatus === 'SUBSCRIBED'
                          ? 'WS'
                          : session.cloudChannelStatus}
                  </span>
                )}
              </span>

              <span
                data-testid="build-id-badge"
                className="rounded-lg border border-white/10 bg-slate-950/60 px-2 py-1 font-mono text-[10px] font-semibold text-slate-400"
                title="Идентификатор текущей сборки"
              >
                build {session.clientBuildId ?? getClientBuildId()}
              </span>

              <span
                data-testid="lobby-transport-pill"
                className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium ${
                  lobby.transportMode === 'CLOUD' &&
                  (session.cloudTransportMode === 'https_fallback' ||
                    session.cloudTransportMode === 'relay_polling')
                    ? 'border-sky-400/40 bg-sky-500/15 text-sky-100'
                    : session.connectionStatus === 'CONNECTED'
                      ? 'border-emerald-400/30 bg-emerald-500/15 text-emerald-200'
                      : 'border-amber-400/30 bg-amber-500/15 text-amber-200'
                }`}
              >
                <Wifi className="h-3.5 w-3.5" />
                {lobby.transportMode === 'CLOUD' && session.cloudTransportMode === 'https_fallback'
                  ? 'HTTPS (резерв)'
                  : lobby.transportMode === 'CLOUD' &&
                      (session.cloudTransportMode === 'relay_websocket' ||
                        session.cloudTransportMode === 'relay_polling')
                    ? session.connectionStatus === 'CONNECTED'
                      ? formatCloudTransportLabel(session.cloudTransportMode)
                      : 'Переподключение...'
                    : session.connectionStatus === 'CONNECTED'
                      ? lobby.transportMode === 'CLOUD'
                        ? 'Supabase Realtime'
                        : `Порт ${lobby.port}`
                      : 'Переподключение...'}
              </span>

              {lobby.transportMode === 'CLOUD' && session.isHost && (
                <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} compact />
              )}

              {session.isHost && (
                <button
                  type="button"
                  onClick={() => onOpenSettings()}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3 py-1.5 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25"
                >
                  <Settings className="h-3.5 w-3.5" />
                  Настройки и Конструктор
                </button>
              )}

              <button
                type="button"
                onClick={onOpenHistory}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-white/10"
              >
                <History className="h-3.5 w-3.5" />
                H2H ({historyCount})
              </button>

              <button
                type="button"
                onClick={() => void session.leaveSession()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:border-rose-400/40 hover:bg-rose-500/15 hover:text-rose-200"
              >
                <LogOut className="h-3.5 w-3.5" />
                {session.isHost ? 'Закрыть комнату' : 'Выйти'}
              </button>
            </div>
          </header>

          <BuildMismatchBanner
            isBuildMismatch={session.isBuildMismatch}
            hostBuildId={session.hostBuildId}
            clientBuildId={session.clientBuildId ?? getClientBuildId()}
          />

          {session.errorMessage && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm text-rose-100 backdrop-blur-xl">
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
                <span className="break-words">{session.errorMessage}</span>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} />
                <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} />
                <button
                  type="button"
                  onClick={session.clearError}
                  className="rounded-lg p-1 text-rose-200 hover:bg-white/10"
                  aria-label="Закрыть ошибку"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {/* Блок приглашения для хоста: 1) Ссылка сопернику 1v1, 2) Ссылка наблюдателям + Резерв LAN/туннель */}
          {session.isHost && (
            <section className="space-y-3.5 rounded-2xl border border-sky-400/30 bg-slate-950/60 p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-bold text-white">Пригласить соперника и зрителей</h2>
                  <p className="text-xs text-slate-400">
                    {lobby.transportMode === 'CLOUD'
                      ? 'Облачный канал GitHub Pages + Supabase Realtime (без туннелей и VPN)'
                      : 'Резервный режим: встроенный локальный сервер / публичный туннель'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <span
                    className="inline-flex items-center gap-1.5 rounded-lg border border-violet-400/35 bg-violet-500/15 px-2.5 py-1 text-xs font-bold text-violet-200"
                    title="Активные наблюдатели в комнате"
                  >
                    👁 {session.spectatorCount}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold ${
                      session.opponentParticipant?.connected
                        ? 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200'
                        : 'border-amber-400/30 bg-amber-500/10 text-amber-200'
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        session.opponentParticipant?.connected
                          ? 'bg-emerald-400'
                          : 'animate-pulse bg-amber-400'
                      }`}
                    />
                    {session.opponentParticipant
                      ? session.opponentParticipant.connected
                        ? `Друг в сети: ${session.opponentParticipant.name}`
                        : `${session.opponentParticipant.name} переподключается…`
                      : 'Ожидание друга…'}
                  </span>
                </div>
              </div>

              {lobby.transportMode === 'CLOUD' && lobby.cloudLinks ? (
                <div className="space-y-2.5">
                  {/* 1. Ссылка сопернику (1v1) */}
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-emerald-400/30 bg-emerald-500/[0.07] p-2.5">
                    <input
                      aria-label="Ссылка сопернику (1v1)"
                      readOnly
                      value={lobby.cloudLinks.playerUrl}
                      className="min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-900/90 px-3 py-2 font-mono text-xs text-emerald-100 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => void copyToClipboard(lobby.cloudLinks!.playerUrl, 'cloud-player')}
                      className="inline-flex items-center gap-2 rounded-xl bg-emerald-400 px-4 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-emerald-300"
                    >
                      {copiedKey === 'cloud-player' ? (
                        <>
                          <Check className="h-4 w-4" />
                          Скопировано!
                        </>
                      ) : (
                        <>
                          <Copy className="h-4 w-4" />
                          Скопировать ссылку сопернику (1v1)
                        </>
                      )}
                    </button>
                  </div>

                  {/* 2. Ссылка наблюдателям (только просмотр) */}
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-violet-400/30 bg-violet-500/[0.07] p-2.5">
                    <input
                      aria-label="Ссылка наблюдателям (только просмотр)"
                      readOnly
                      value={lobby.cloudLinks.spectatorUrl}
                      className="min-w-0 flex-1 rounded-lg border border-white/10 bg-slate-900/90 px-3 py-2 font-mono text-xs text-violet-100 outline-none"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        void copyToClipboard(lobby.cloudLinks!.spectatorUrl, 'cloud-watch')
                      }
                      className="inline-flex items-center gap-2 rounded-xl border border-violet-400/45 bg-violet-500/25 px-4 py-2 text-xs font-bold text-violet-100 transition hover:bg-violet-500/35"
                    >
                      {copiedKey === 'cloud-watch' ? (
                        <>
                          <Check className="h-4 w-4 text-emerald-300" />
                          Скопировано!
                        </>
                      ) : (
                        <>
                          <Eye className="h-4 w-4" />
                          Скопировать ссылку наблюдателям (только просмотр) · 👁 {session.spectatorCount}
                        </>
                      )}
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Свёрнутый спойлер: Резерв: локальная сеть / туннель */}
              <details
                open={lobby.transportMode !== 'CLOUD'}
                className="rounded-xl border border-white/10 bg-slate-950/50 px-3.5 py-2.5 text-sm text-slate-300"
              >
                <summary className="cursor-pointer text-xs font-semibold text-slate-300 hover:text-white">
                  Резерв: локальная сеть / туннель
                </summary>
                <div className="mt-3 space-y-3">
                  {lobby.transportMode === 'CLOUD' ? (
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-xs text-slate-400">
                        Если облако недоступно, можно переключить комнату на встроенный локальный сервер (Radmin VPN / LAN / SSH-туннель).
                      </p>
                      {session.isElectron && (
                        <button
                          type="button"
                          onClick={() => void session.activateReserveLanRoom(draftPack)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-100 transition hover:bg-sky-500/25"
                        >
                          <Wifi className="h-3.5 w-3.5" />
                          Переключить на локальный LAN / туннель
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          aria-label="Провайдер"
                          className="rounded-xl bg-slate-800 px-3 py-2 text-xs"
                          value={provider}
                          disabled={lobby.tunnel.status === 'STARTING'}
                          onChange={(event) => setProvider(event.target.value as typeof provider)}
                        >
                          <option value="auto">Авто</option>
                          <option value="localhost.run">localhost.run</option>
                          <option value="pinggy">Pinggy</option>
                          <option value="cloudflared">Cloudflare</option>
                        </select>
                        <button
                          type="button"
                          disabled={lobby.tunnel.status === 'STARTING'}
                          className="inline-flex items-center gap-2 rounded-xl bg-sky-400 px-3.5 py-2 text-xs font-bold text-slate-950 disabled:opacity-70"
                          onClick={() => void session.startTunnel(provider)}
                        >
                          {lobby.tunnel.status === 'STARTING' ? (
                            <>
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              Подключаем туннель…
                            </>
                          ) : lobby.tunnel.status === 'ACTIVE' ? (
                            <>
                              <RefreshCw className="h-3.5 w-3.5" />
                              Переподключить туннель
                            </>
                          ) : (
                            <>
                              <Globe className="h-3.5 w-3.5" />
                              Открыть публичный туннель
                            </>
                          )}
                        </button>
                        {lobby.tunnel.status === 'ACTIVE' && (
                          <button
                            type="button"
                            className="text-xs text-slate-300"
                            onClick={() => void session.stopTunnel()}
                          >
                            Отключить
                          </button>
                        )}
                      </div>
                      {lobby.tunnel.error && (
                        <p role="alert" className="text-xs text-rose-300">
                          {lobby.tunnel.error}
                        </p>
                      )}
                      {lobby.tunnel.status === 'ACTIVE' && lobby.tunnel.url && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap gap-2">
                            <input
                              aria-label="Ссылка сопернику (туннель)"
                              readOnly
                              value={lobby.tunnel.url}
                              className="min-w-0 flex-1 rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-sky-100"
                            />
                            <button
                              type="button"
                              className="inline-flex items-center gap-2 rounded-xl bg-emerald-400 px-4 py-2 text-xs font-bold text-slate-950"
                              onClick={() => void copyToClipboard(lobby.tunnel.url!, 'tunnel')}
                            >
                              <Copy className="h-3.5 w-3.5" />
                              Скопировать ссылку сопернику (1v1)
                            </button>
                          </div>
                          {lobby.tunnel.watchUrl && (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                aria-label="Ссылка для наблюдателей"
                                readOnly
                                value={lobby.tunnel.watchUrl}
                                className="min-w-0 flex-1 rounded-xl border border-violet-400/25 bg-slate-900/90 px-3 py-2 text-xs text-violet-100"
                              />
                              <button
                                type="button"
                                className="inline-flex items-center gap-2 rounded-xl border border-violet-400/40 bg-violet-500/25 px-4 py-2 text-xs font-bold text-violet-100"
                                onClick={() =>
                                  void copyToClipboard(lobby.tunnel.watchUrl!, 'watch-tunnel')
                                }
                              >
                                <Eye className="h-3.5 w-3.5" />
                                Скопировать ссылку наблюдателям (только просмотр)
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      <div className="flex flex-wrap gap-2 pt-1">
                        {lobby.addresses.map((addr) => {
                          const active = selectedAddress?.ip === addr.ip;
                          return (
                            <button
                              key={addr.ip}
                              type="button"
                              onClick={() => setSelectedAddressIp(addr.ip)}
                              className={`rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                                active
                                  ? 'border-sky-400/60 bg-sky-500/20 text-white'
                                  : 'border-white/10 bg-slate-950/50 text-slate-300 hover:bg-white/10'
                              }`}
                            >
                              {addr.label}
                            </button>
                          );
                        })}
                      </div>

                      {selectedAddress && (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              readOnly
                              value={selectedAddress.url}
                              className="min-w-0 flex-1 rounded-xl border border-white/15 bg-slate-950/80 px-3 py-2 font-mono text-xs text-sky-200 outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => void copyToClipboard(selectedAddress.url, 'lan')}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-3.5 py-2 text-xs font-semibold text-slate-950 transition hover:bg-sky-400"
                            >
                              {copiedKey === 'lan' ? (
                                <>
                                  <Check className="h-3.5 w-3.5" />
                                  Скопировано!
                                </>
                              ) : (
                                <>
                                  <Copy className="h-3.5 w-3.5" />
                                  Сопернику (LAN)
                                </>
                              )}
                            </button>
                          </div>

                          {selectedAddress.watchUrl && (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                readOnly
                                value={selectedAddress.watchUrl}
                                aria-label="LAN-ссылка для наблюдателей"
                                className="min-w-0 flex-1 rounded-xl border border-violet-400/25 bg-slate-950/80 px-3 py-2 font-mono text-xs text-violet-200 outline-none"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  void copyToClipboard(selectedAddress.watchUrl!, 'watch-lan')
                                }
                                className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/20 px-3.5 py-2 text-xs font-semibold text-violet-100 transition hover:bg-violet-500/30"
                              >
                                {copiedKey === 'watch-lan' ? (
                                  <>
                                    <Check className="h-3.5 w-3.5 text-emerald-300" />
                                    Скопировано!
                                  </>
                                ) : (
                                  <>
                                    <Eye className="h-3.5 w-3.5" />
                                    Зрителям (LAN)
                                  </>
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </details>
            </section>
          )}

          {/* Стороны Красный / Синий + Жребий */}
          <section className="space-y-3">
            <div className="grid gap-4 md:grid-cols-2">
              {renderPlayerSlot('RED', redParticipant)}
              {renderPlayerSlot('BLUE', blueParticipant)}
            </div>

            {session.isHost && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 backdrop-blur-xl">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-semibold text-slate-400">Сторона хоста:</span>
                  <button
                    type="button"
                    onClick={() => void session.setHostSide('RED')}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      lobby.hostSide === 'RED'
                        ? 'border-rose-400/60 bg-rose-500/25 text-white'
                        : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    Красный
                  </button>
                  <button
                    type="button"
                    onClick={() => void session.setHostSide('BLUE')}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                      lobby.hostSide === 'BLUE'
                        ? 'border-sky-400/60 bg-sky-500/25 text-white'
                        : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
                    }`}
                  >
                    Синий
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() => void session.randomizeSides()}
                  className="inline-flex items-center gap-2 rounded-xl border border-violet-400/40 bg-violet-500/15 px-3.5 py-1.5 text-xs font-semibold text-violet-200 transition hover:bg-violet-500/25"
                >
                  <Dices className="h-4 w-4" />
                  Жребий сторон
                </button>
              </div>
            )}
          </section>

          {/* Настройки схемы и режима управления */}
          <section className="grid gap-4 lg:grid-cols-2">
            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-xl">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-white">Тактическая схема</h3>
                <div className="inline-flex rounded-xl border border-white/10 bg-slate-950/75 p-0.5 text-[11px] font-bold">
                  <button
                    type="button"
                    disabled={!session.isHost}
                    onClick={() => {
                      applyFormationModePatch({ formationSelectionMode: 'fixed' });
                      void session.updateLobbyConfig({
                        settings: { formationSelectionMode: 'fixed' },
                      });
                    }}
                    className={`rounded-lg px-2.5 py-1 transition ${
                      (lobby.settings.formationSelectionMode ?? 'fixed') === 'fixed'
                        ? 'bg-sky-500/30 text-white'
                        : 'text-slate-400 hover:text-slate-200 disabled:cursor-default'
                    }`}
                  >
                    Фиксированная
                  </button>
                  <button
                    type="button"
                    disabled={!session.isHost}
                    onClick={() => {
                      applyFormationModePatch({ formationSelectionMode: 'veto' });
                      void session.updateLobbyConfig({
                        settings: {
                          formationSelectionMode: 'veto',
                          formationVetoPoolSize: normalizeVetoPoolSize(
                            lobby.settings.formationVetoPoolSize ?? studioVetoPoolSize,
                            FORMATION_LIST.length,
                          ),
                          formationVetoFirstBan:
                            lobby.settings.formationVetoFirstBan ?? studioVetoFirstBan,
                          useIndividualFormations: false,
                        },
                      });
                    }}
                    className={`rounded-lg px-2.5 py-1 transition ${
                      lobby.settings.formationSelectionMode === 'veto'
                        ? 'bg-amber-500/30 text-amber-100'
                        : 'text-slate-400 hover:text-slate-200 disabled:cursor-default'
                    }`}
                  >
                    Бан схем (Вето)
                  </button>
                </div>
              </div>

              {lobby.settings.formationSelectionMode === 'veto' ? (
                <div className="mt-3 space-y-3">
                  <p className="text-xs text-slate-400">
                    Перед 1-м раундом на стол выкладывается нечётный пул схем. Игроки по очереди банят
                    по схеме — последняя оставшаяся становится схемой матча.
                  </p>

                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      Схем в пуле (доступно в базе: {FORMATION_LIST.length})
                    </p>
                    <div className="mt-1.5 flex flex-wrap gap-2">
                      {availableVetoPoolSizes.map((size) => {
                        const currentSize = normalizeVetoPoolSize(
                          lobby.settings.formationVetoPoolSize,
                          FORMATION_LIST.length,
                        );
                        const active = currentSize === size;
                        return (
                          <button
                            key={size}
                            type="button"
                            disabled={!session.isHost}
                            onClick={() => {
                              applyFormationModePatch({
                                formationSelectionMode: 'veto',
                                formationVetoPoolSize: size,
                              });
                              void session.updateLobbyConfig({
                                settings: {
                                  formationSelectionMode: 'veto',
                                  formationVetoPoolSize: size,
                                },
                              });
                            }}
                            className={`rounded-xl border px-3 py-1.5 text-xs font-extrabold transition ${
                              active
                                ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                                : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:cursor-default disabled:opacity-70'
                            }`}
                          >
                            {size} схем ({size - 1} бана)
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div>
                    <p className="text-[11px] font-bold uppercase tracking-wider text-slate-300">
                      Кто банит первым
                    </p>
                    <div className="mt-1.5 grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'RED' as const, label: 'Красный', activeCls: 'border-rose-400/70 bg-rose-500/25 text-rose-100' },
                          { id: 'BLUE' as const, label: 'Синий', activeCls: 'border-sky-400/70 bg-sky-500/25 text-sky-100' },
                          { id: 'RANDOM' as const, label: 'Жребий', activeCls: 'border-violet-400/70 bg-violet-500/25 text-violet-100' },
                        ] as const
                      ).map((opt) => {
                        const active = (lobby.settings.formationVetoFirstBan ?? 'RANDOM') === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={!session.isHost}
                            onClick={() => {
                              applyFormationModePatch({
                                formationSelectionMode: 'veto',
                                formationVetoFirstBan: opt.id,
                              });
                              void session.updateLobbyConfig({
                                settings: {
                                  formationSelectionMode: 'veto',
                                  formationVetoFirstBan: opt.id,
                                },
                              });
                            }}
                            className={`rounded-xl border px-2.5 py-1.5 text-xs font-bold transition ${
                              active
                                ? opt.activeCls
                                : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:cursor-default disabled:opacity-70'
                            }`}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <p className="mt-1 text-xs text-slate-400">
                    Выбирается хостом и синхронизируется обоим участникам (активная база EA FC 27 сохраняется).
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {FORMATION_LIST.map((preset) => {
                      const active = lobby.formationId === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          disabled={!session.isHost}
                          onClick={() => {
                            applyUnifiedFormation(preset.id);
                            const nextPack = resolvePackForFormation(preset.id, true, false, true);
                            void session.setFormation(preset.id).then(() => {
                              void session.updateLobbyConfig({
                                settings: { formationSelectionMode: 'fixed' },
                                customPack: nextPack,
                              });
                            });
                          }}
                          className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
                            active
                              ? 'border-sky-400/60 bg-sky-500/25 text-white'
                              : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:cursor-default disabled:opacity-70'
                          }`}
                        >
                          {preset.name}
                        </button>
                      );
                    })}
                  </div>
                  {session.isHost && (
                    <button
                      type="button"
                      disabled={onlinePoolInsufficient}
                      title={onlineLobbyPoolEval?.summaryMessage ?? undefined}
                      onClick={() => {
                        const pack = resolvePackForFormation(
                          lobby.formationId,
                          true,
                          false,
                          false,
                          activeOnlineLeagueFilter,
                        );
                        void session.updateLobbyConfig({ customPack: pack });
                      }}
                      className="mt-3 rounded-xl border border-sky-400/40 bg-sky-500/10 px-3 py-2 text-xs font-bold text-sky-100 hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                      Перемешать новый пул карт · №{generationNumber} · {onlineLobbyPoolEval?.totalCards ?? 0} карт
                    </button>
                  )}
                </>
              )}
            </div>

            <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-xl">
              <h3 className="text-sm font-bold text-white">Стартовый режим управления</h3>
              <p className="mt-1 text-xs text-slate-400">
                Режим можно переключить в любой момент прямо во время драфта без сброса партии.
              </p>
              <div className="mt-3 grid gap-2 sm:grid-cols-2">
                <button
                  type="button"
                  disabled={!session.isHost}
                  onClick={() => void session.setControlMode('PLAYERS')}
                  className={`rounded-xl border p-3 text-left transition ${
                    lobby.controlMode === 'PLAYERS'
                      ? 'border-sky-400/60 bg-sky-500/20 text-white'
                      : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:cursor-default disabled:opacity-75'
                  }`}
                >
                  <p className="text-xs font-bold">Игроки ходят сами</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Красный кликает в свой ход, Синий — в свой.
                  </p>
                </button>
                <button
                  type="button"
                  disabled={!session.isHost}
                  onClick={() => void session.setControlMode('HOST_ONLY')}
                  className={`rounded-xl border p-3 text-left transition ${
                    lobby.controlMode === 'HOST_ONLY'
                      ? 'border-amber-400/60 bg-amber-500/20 text-white'
                      : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:cursor-default disabled:opacity-75'
                  }`}
                >
                  <p className="text-xs font-bold">Ведущий кликает за обоих</p>
                  <p className="mt-1 text-[11px] text-slate-400">
                    Хост управляет обоими составами, друг видит live-обновления.
                  </p>
                </button>
              </div>

              <div className="mt-4 border-t border-white/10 pt-3">
                <p className="text-xs font-bold text-amber-200">Дебафф при истечении таймера (00:00)</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {(
                    [
                      { id: 'only_cost_1' as const, label: 'Только игроки за 1 балл' },
                      { id: 'opponent_picks' as const, label: 'Игрока пикает соперник' },
                    ] as const
                  ).map((opt) => {
                    const active = (lobby.settings.timeoutDebuffMode ?? 'only_cost_1') === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        disabled={!session.isHost}
                        onClick={() =>
                          void session.updateLobbyConfig({
                            settings: { timeoutDebuffMode: opt.id },
                          })
                        }
                        className={`rounded-xl border px-3 py-2 text-left text-xs font-semibold transition ${
                          active
                            ? 'border-amber-400/65 bg-amber-500/20 text-amber-100'
                            : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:cursor-default disabled:opacity-75'
                        }`}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>

          {session.isHost ? <>
          {/* Фильтр пула по лигам и Кумирам */}
          <LeagueFilterPanel
            cards={cardDatabase}
            value={activeOnlineLeagueFilter}
            paceFilter={activeOnlinePaceFilter}
            poolLabelOverride={lobby.settings.poolLabel}
            formationOrVeto={
              lobby.settings.formationSelectionMode === 'veto' ? 'veto' : lobby.formationId
            }
            excludeUntradeableCards={
              lobby.settings.excludeUntradeableCards ?? studioSettings.excludeUntradeableCards
            }
            readOnly={!session.isHost}
            onChange={(nextFilter, nextLabel) =>
              handleLeagueFilterChange(nextFilter, nextLabel, true)
            }
          />

          {/* Фильтр полевых игроков по минимальной скорости (PAC, не влияет на ВРТ) */}
          <PaceFilterPanel
            cards={cardDatabase}
            value={activeOnlinePaceFilter}
            paceLabelOverride={lobby.settings.paceLabel}
            leagueFilter={activeOnlineLeagueFilter}
            formationOrVeto={
              lobby.settings.formationSelectionMode === 'veto' ? 'veto' : lobby.formationId
            }
            excludeUntradeableCards={
              lobby.settings.excludeUntradeableCards ?? studioSettings.excludeUntradeableCards
            }
            readOnly={!session.isHost}
            onChange={(nextPace, nextLabel) =>
              handlePaceFilterChange(nextPace, nextLabel, true)
            }
          />

          </> : (
            <div className="flex flex-wrap items-center gap-2.5 text-xs text-slate-300">
              <span>{lobby.settings.poolLabel ?? 'Все лиги'}</span>
              {lobby.settings.paceLabel && <span>{lobby.settings.paceLabel}</span>}
              {lobby.transportMode === 'CLOUD' && (
                <>
                  <button
                    type="button"
                    data-testid="lobby-sync-btn"
                    className="rounded-lg border border-sky-400/40 bg-sky-500/10 px-3 py-1 font-semibold text-sky-200 transition hover:bg-sky-500/20"
                    onClick={() => void (session.triggerManualSync ? session.triggerManualSync() : session.requestSync?.())}
                  >
                    {session.connectionStatus === 'CONNECTED' ? 'Подключено' : 'Переподключение'} · фаза: lobby · ↻ Синхронизировать
                  </button>
                  <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} compact />
                  {session.syncFeedback && (
                    <span
                      role="status"
                      data-testid="sync-feedback-badge"
                      className={`rounded-lg border px-2.5 py-0.5 text-[11px] font-bold ${
                        session.syncFeedback.ok
                          ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200'
                          : 'border-rose-400/45 bg-rose-500/15 text-rose-200'
                      }`}
                    >
                      {session.syncFeedback.text}
                    </span>
                  )}
                </>
              )}
            </div>
          )}
          {startError && <p role="alert" className="text-sm text-rose-300">{startError}</p>}
          {/* Нижняя панель Готов / Начать драфт */}
          <footer className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.05] px-6 py-4 backdrop-blur-xl">
            <div className="text-xs text-slate-300">
              {onlinePoolInsufficient && onlineLobbyPoolEval?.summaryMessage ? (
                <span className="inline-flex items-center gap-1.5 font-semibold text-rose-300">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  {onlineLobbyPoolEval.summaryMessage}
                </span>
              ) : bothReady ? (
                <span className="font-semibold text-emerald-300">
                  {autoStart ? 'Оба игрока готовы. Запускаем матч…' : 'Оба игрока готовы! Хост может начинать драфт.'}
                </span>
              ) : lobby.controlMode === 'HOST_ONLY' && hostParticipant?.ready ? (
                <span className="font-semibold text-amber-200">
                  Режим ведущего активен — хост может начать драфт сразу.
                </span>
              ) : (
                <span>
                  {lobby.transportMode === 'CLOUD' ? 'Матч начнётся, когда оба игрока нажмут «Готов».' : 'Нажмите «Готов» на обеих сторонах, после чего хост запустит партию.'}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <button
                type="button"
                disabled={session.commandPending}
                onClick={() => void session.toggleReady()}
                className={`inline-flex items-center gap-2 rounded-xl border px-5 py-2.5 text-sm font-bold transition ${
                  session.myParticipant?.ready
                    ? 'border-emerald-400/50 bg-emerald-500/25 text-emerald-100 hover:bg-emerald-500/35'
                    : 'border-white/15 bg-white/10 text-white hover:bg-white/15'
                }`}
              >
                <CheckCircle2 className="h-4 w-4" />
                {session.commandPending ? 'Подтверждение…' : session.myParticipant?.ready ? 'Готов ✓' : 'Готов'}
              </button>

              {session.isHost && (
                <button
                  type="button"
                  disabled={!canHostStart}
                  title={onlinePoolInsufficient ? (onlineLobbyPoolEval?.summaryMessage ?? undefined) : undefined}
                  onClick={() => {
                    const isVeto = lobby.settings.formationSelectionMode === 'veto';
                    void session.startOnlineDraft(
                      isVeto
                        ? null
                        : resolvePackForFormation(
                            lobby.formationId,
                            true,
                            true,
                            !lobby.settings.useIndividualFormations,
                            activeOnlineLeagueFilter,
                          ),
                      cardDatabase,
                    );
                  }}
                  className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-rose-500 to-sky-500 px-6 py-2.5 text-sm font-bold text-white shadow-lg shadow-sky-900/30 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <Play className="h-4 w-4" />
                  {lobby.settings.formationSelectionMode === 'veto'
                    ? 'Начать бан схем'
                    : 'Начать драфт'}
                </button>
              )}
            </div>
          </footer>
        </div>
      </div>
    );
  }

  // ==================== СПЕЦ-ЭКРАН ПРИГЛАШЕНИЯ (ДРУГ ОТКРЫЛ ССЫЛКУ В БРАУЗЕРЕ) ====================
  const showQuickGuestInvite =
    !session.isElectron && Boolean(session.publicRoomMeta?.active);

  if (showQuickGuestInvite && session.publicRoomMeta) {
    const meta = session.publicRoomMeta;
    return (
      <div className="flex min-h-screen items-center justify-center bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.18),_transparent_45%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.18),_transparent_45%),#080c16] p-4 text-slate-100">
        <div className="w-full max-w-md rounded-3xl border border-white/15 bg-white/[0.05] p-7 shadow-2xl backdrop-blur-2xl">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-400/30 bg-sky-500/20 text-sky-300">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-widest text-sky-400">
                Приглашение в драфт
              </p>
              <h1 className="text-xl font-bold text-white">EA FC 27 Fantasy Draft</h1>
            </div>
          </div>

          <div className="mt-5 rounded-2xl border border-white/10 bg-slate-950/60 p-4 text-xs text-slate-300">
            <p className="text-sm font-semibold text-white">Комната хоста: {meta.hostName}</p>
            <p className="mt-1 text-slate-400">
              Схема: <strong className="text-slate-200">{meta.formationId}</strong> • Статус:{' '}
              <strong className="text-emerald-300">
                {meta.phase === 'DRAFTING' ? 'Идёт драфт (можно переподключиться)' : 'Ожидание в лобби'}
              </strong>
            </p>
          </div>

          {session.errorMessage && (
            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2.5 text-xs text-rose-100">
              <span className="break-words">{session.errorMessage}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} compact />
                <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} compact />
              </div>
            </div>
          )}

          <div className="mt-5 space-y-4">
            <div>
              <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                Ваш игровой ник
              </label>
              <input
                type="text"
                autoFocus
                value={joinPlayerName}
                onChange={(e) => setJoinPlayerName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    void handleJoinRoom(window.location.href);
                  }
                }}
                placeholder="Например, Alex_FC"
                className="w-full rounded-xl border border-white/15 bg-slate-950/80 px-4 py-2.5 text-sm text-white placeholder-slate-500 outline-none focus:border-sky-400/70"
              />
            </div>

            {!session.invitePinFromUrl && (
              <div>
                <label className="mb-1.5 block text-xs font-semibold text-slate-300">
                  4-значный PIN комнаты
                </label>
                <input
                  type="text"
                  maxLength={4}
                  value={joinManualPin}
                  onChange={(e) => setJoinManualPin(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="1234"
                  className="w-full rounded-xl border border-white/15 bg-slate-950/80 px-4 py-2.5 font-mono text-base tracking-widest text-white placeholder-slate-500 outline-none focus:border-sky-400/70"
                />
              </div>
            )}

            <button
              type="button"
              disabled={session.isBusy}
              onClick={() => void handleJoinRoom(window.location.href)}
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-emerald-500 px-5 py-3 text-sm font-bold text-slate-950 shadow-lg transition hover:brightness-110 disabled:opacity-50"
            >
              {session.isBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Подключение...
                </>
              ) : (
                <>
                  <Play className="h-4 w-4" />
                  Войти в драфт
                </>
              )}
            </button>


          </div>
        </div>
      </div>
    );
  }

  // ==================== СТАРТОВОЕ МЕНЮ (3 КАРТОЧКИ) ====================
  const redStartPts = resolvePlayerStartingBudget(studioSettings, 'RED');
  const blueStartPts = resolvePlayerStartingBudget(studioSettings, 'BLUE');
  const visibleStartError =
    session.errorMessage && !(session.phase === 'START' && !session.isBusy && isRawSocketClosedError(session.errorMessage))
      ? session.errorMessage
      : null;

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_42%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_42%),#080c16] px-4 py-8 text-slate-100 sm:px-6">
      <div className="mx-auto flex max-w-6xl flex-col gap-6">
        {/* Заголовок */}
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-2 rounded-full border border-sky-400/30 bg-sky-500/10 px-3 py-1 text-xs font-semibold uppercase tracking-widest text-sky-300">
              EA FC 27 • Fantasy Draft Desktop
            </span>
            <h1 className="mt-3 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
              Фэнтези-драфт составов 1v1
            </h1>
            <p className="mt-1.5 text-sm text-slate-400">
              Играйте с другом по сети без регистраций (прямо из браузера) или локально за одним ПК.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span
              data-testid="build-id-badge"
              className="rounded-xl border border-white/10 bg-slate-950/60 px-2.5 py-2 font-mono text-[11px] font-semibold text-slate-400"
              title="Идентификатор текущей сборки"
            >
              build {session.clientBuildId ?? getClientBuildId()}
            </span>
            <span
              data-testid="start-db-badge"
              className="rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2 text-xs text-slate-300 backdrop-blur-xl"
            >
              База:{' '}
              {isLoadingLocalDb ? (
                <strong className="text-sky-300">Загрузка FC 27…</strong>
              ) : (
                <strong className="text-emerald-300">{cardDatabase.length} карт 75+</strong>
              )}{' '}
              · Бюджеты: <strong className="text-rose-300">{redStartPts}</strong> /{' '}
              <strong className="text-sky-300">{blueStartPts}</strong> PTS
            </span>
            <button
              type="button"
              onClick={() => onOpenSettings()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-100 transition hover:bg-sky-500/25"
            >
              <Settings className="h-4 w-4" />
              Настройки и Конструктор
            </button>
            <button
              type="button"
              onClick={onOpenHistory}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/35 bg-amber-500/10 px-3.5 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/20"
            >
              <History className="h-4 w-4" />
              История H2H ({historyCount})
            </button>
          </div>
        </header>

        {visibleStartError && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm text-rose-100 backdrop-blur-xl">
            <div className="flex min-w-0 items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
              <span className="break-words">{visibleStartError}</span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} />
              <button
                type="button"
                onClick={session.clearError}
                className="rounded-lg p-1 text-rose-200 hover:bg-white/10"
                aria-label="Закрыть ошибку"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* Фильтр пула по лигам и минимальной скорости (применяется к онлайну и локальному режиму) */}
        {isLoadingLocalDb ? (
          <div className="flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/[0.03] px-4 py-3 text-xs text-slate-300 backdrop-blur-xl">
            <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            <span>Загружаем локальную базу карточек EA FC 27 (75+ OVR)…</span>
          </div>
        ) : (
          <div className="space-y-3">
            <LeagueFilterPanel
              cards={cardDatabase}
              value={studioLeagueFilter}
              paceFilter={studioPaceFilter}
              formationOrVeto={studioFormationMode === 'veto' ? 'veto' : localFormation}
              excludeUntradeableCards={studioSettings.excludeUntradeableCards}
              compact
              onChange={(nextFilter, nextLabel) =>
                handleLeagueFilterChange(nextFilter, nextLabel, false)
              }
            />
            <PaceFilterPanel
              cards={cardDatabase}
              value={studioPaceFilter}
              leagueFilter={studioLeagueFilter}
              formationOrVeto={studioFormationMode === 'veto' ? 'veto' : localFormation}
              excludeUntradeableCards={studioSettings.excludeUntradeableCards}
              compact
              onChange={(nextPace, nextLabel) =>
                handlePaceFilterChange(nextPace, nextLabel, false)
              }
            />
          </div>
        )}

        {/* Три карточки старта */}
        <div className="grid gap-5 lg:grid-cols-3">
          {/* Карточка 1: Онлайн 1v1 (Хост) */}
          <article className="flex flex-col justify-between rounded-3xl border border-rose-500/25 bg-gradient-to-b from-rose-500/[0.08] to-white/[0.03] p-6 backdrop-blur-xl">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-rose-400/35 bg-rose-500/20 text-rose-300">
                  <Radio className="h-5 w-5" />
                </div>
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-rose-300">
                    Карточка 1
                  </span>
                  <h2 className="text-lg font-bold text-white">Онлайн 1v1 (с другом)</h2>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-slate-300">
                Поднимает встроенный сервер прямо на вашем ПК. Друг заходит по ссылке в обычном
                браузере без скачивания <code className="text-rose-200">.exe</code>.
              </p>

              <div className="space-y-3 pt-1">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">Ваш ник</label>
                  <input
                    type="text"
                    value={hostName}
                    onChange={(e) => setHostName(e.target.value)}
                    placeholder="Например, Дмитрий"
                    className="w-full rounded-xl border border-white/15 bg-slate-950/75 px-3.5 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-rose-400/60"
                  />
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Выбор схемы
                  </label>
                  <div className="mb-2 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyFormationModePatch({ formationSelectionMode: 'fixed' })}
                      className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition ${
                        studioFormationMode === 'fixed'
                          ? 'border-sky-400/60 bg-sky-500/20 text-white'
                          : 'border-white/10 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Фиксированная
                    </button>
                    <button
                      type="button"
                      onClick={() => applyFormationModePatch({ formationSelectionMode: 'veto' })}
                      className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition ${
                        studioFormationMode === 'veto'
                          ? 'border-amber-400/65 bg-amber-500/20 text-amber-100'
                          : 'border-white/10 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Бан схем (Вето)
                    </button>
                  </div>

                  {studioFormationMode === 'fixed' ? (
                    <select
                      value={onlineFormation}
                      onChange={(e) => applyUnifiedFormation(e.target.value as FormationId)}
                      className="w-full rounded-xl border border-white/15 bg-slate-950/90 px-3.5 py-2 text-sm text-white outline-none focus:border-rose-400/60"
                    >
                      {FORMATION_LIST.map((preset) => (
                        <option key={preset.id} value={preset.id} className="bg-slate-950">
                          {preset.name} ({preset.rounds.length} раунда)
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="space-y-2 rounded-xl border border-amber-400/25 bg-slate-950/70 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-300">Схем в пуле:</span>
                        <div className="flex gap-1">
                          {availableVetoPoolSizes.map((size) => (
                            <button
                              key={size}
                              type="button"
                              onClick={() => applyFormationModePatch({ formationVetoPoolSize: size })}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-extrabold transition ${
                                studioVetoPoolSize === size
                                  ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                                  : 'border-white/10 bg-slate-900 text-slate-400 hover:text-white'
                              }`}
                            >
                              {size}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-300">1-й бан:</span>
                        <div className="flex gap-1">
                          {(
                            [
                              { id: 'RED' as const, label: 'Красн.' },
                              { id: 'BLUE' as const, label: 'Синий' },
                              { id: 'RANDOM' as const, label: 'Жребий' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => applyFormationModePatch({ formationVetoFirstBan: opt.id })}
                              className={`rounded-lg border px-2 py-1 text-[11px] font-bold transition ${
                                studioVetoFirstBan === opt.id
                                  ? 'border-sky-400/70 bg-sky-500/25 text-white'
                                  : 'border-white/10 bg-slate-900 text-slate-400 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Стартовый режим управления
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setOnlineControlMode('PLAYERS')}
                      className={`rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                        onlineControlMode === 'PLAYERS'
                          ? 'border-sky-400/60 bg-sky-500/25 text-white'
                          : 'border-white/10 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Игроки сами
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnlineControlMode('HOST_ONLY')}
                      className={`rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                        onlineControlMode === 'HOST_ONLY'
                          ? 'border-amber-400/60 bg-amber-500/25 text-white'
                          : 'border-white/10 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Ведущий
                    </button>
                  </div>
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    Режим можно переключить на лету в любой момент драфта.
                  </p>
                </div>
              </div>
            </div>

            <div className="mt-6 space-y-2.5">
              {session.isElectron && (
                <div className="rounded-xl border border-white/10 bg-slate-950/65 p-2.5 text-xs">
                  <div className="mb-1.5 flex items-center justify-between gap-2">
                    <span className="text-[11px] font-semibold text-slate-400">Онлайн-транспорт</span>
                    <button
                      type="button"
                      onClick={() => onOpenSettings('CLOUD')}
                      className="text-[11px] font-bold text-sky-300 hover:text-sky-200"
                    >
                      Настроить…
                    </button>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {([
                      ['relay', 'Свой сервер (Socket.IO)'],
                      ['supabase', 'Supabase (облако)'],
                    ] as Array<[OnlineTransportProvider, string]>).map(([prov, label]) => {
                      const active = session.onlineTransportProvider === prov;
                      return (
                        <button
                          key={prov}
                          type="button"
                          onClick={() => {
                            onChangeCloudOnlineConfig?.({
                              ...session.resolvedCloudConfig,
                              provider: prov,
                            });
                          }}
                          className={`rounded-lg border px-2 py-1.5 text-[11px] font-bold transition ${
                            active
                              ? prov === 'relay'
                                ? 'border-emerald-400/55 bg-emerald-500/20 text-emerald-100'
                                : 'border-sky-400/55 bg-sky-500/20 text-sky-100'
                              : 'border-white/10 bg-white/[0.03] text-slate-400 hover:text-slate-200'
                          }`}
                        >
                          {label}
                        </button>
                      );
                    })}
                  </div>
                  {session.onlineTransportProvider === 'relay' && session.resolvedCloudConfig.relayServerUrl && (
                    <p className="mt-1.5 truncate font-mono text-[10px] text-emerald-300/90">
                      {normalizeRelayServerUrl(session.resolvedCloudConfig.relayServerUrl)}
                    </p>
                  )}
                </div>
              )}

              {session.isElectron && !session.isCloudConfigured && (
                <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 p-3 text-xs text-amber-100">
                  <p>
                    {session.onlineTransportProvider === 'relay'
                      ? 'Укажите URL вашего релей-сервера (Amvera или локальный туннель) в Настройках → «Онлайн».'
                      : 'Заполните URL GitHub Pages и ключи Supabase в Настройках для мгновенных ссылок 1v1 и зрителям.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => onOpenSettings('CLOUD')}
                    className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-amber-300/40 bg-amber-400/20 px-2.5 py-1 text-[11px] font-bold text-amber-100 hover:bg-amber-400/30"
                  >
                    <Globe className="h-3.5 w-3.5" />
                    Открыть «Онлайн-транспорт»
                  </button>
                </div>
              )}

              <button
                type="button"
                disabled={
                  session.isBusy ||
                  !session.isElectron ||
                  (session.isCloudConfigured && onlineStartPoolEval.status === 'insufficient')
                }
                title={
                  onlineStartPoolEval.status === 'insufficient'
                    ? (onlineStartPoolEval.summaryMessage ?? undefined)
                    : undefined
                }
                onClick={() => {
                  if (!session.isCloudConfigured) {
                    onOpenSettings('CLOUD');
                    return;
                  }
                  void handleCreateOnlineRoom('CLOUD');
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-rose-500 to-orange-500 px-4 py-3 text-sm font-bold text-white shadow-lg shadow-rose-950/40 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
              >
                {session.isBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Подключение канала...
                  </>
                ) : (
                  <>
                    <Radio className="h-4 w-4" />
                    {session.isCloudConfigured
                      ? 'Создать онлайн-комнату'
                      : 'Настроить облачный онлайн'}
                  </>
                )}
              </button>

              {session.isElectron && (
                <details className="text-center text-xs text-slate-400">
                  <summary className="cursor-pointer hover:text-slate-200">
                    Резерв: локальная сеть / туннель
                  </summary>
                  <button
                    type="button"
                    disabled={session.isBusy || onlineStartPoolEval.status === 'insufficient'}
                    title={
                      onlineStartPoolEval.status === 'insufficient'
                        ? (onlineStartPoolEval.summaryMessage ?? undefined)
                        : undefined
                    }
                    onClick={() => void handleCreateOnlineRoom('LAN')}
                    className="mt-2 inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    <Wifi className="h-3.5 w-3.5" />
                    Создать локальную LAN-комнату
                  </button>
                </details>
              )}

              {!session.isElectron && (
                <p className="mt-2 text-center text-[11px] text-amber-300/90">
                  Создание комнаты доступно в десктопном окне Electron (.exe).
                </p>
              )}
            </div>
          </article>

          {/* Карточка 2: Подключиться к комнате */}
          <article className="flex flex-col justify-between rounded-3xl border border-sky-500/25 bg-gradient-to-b from-sky-500/[0.08] to-white/[0.03] p-6 backdrop-blur-xl">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-sky-400/35 bg-sky-500/20 text-sky-300">
                  <Link2 className="h-5 w-5" />
                </div>
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-sky-300">
                    Карточка 2
                  </span>
                  <h2 className="text-lg font-bold text-white">Подключиться к комнате</h2>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-slate-300">
                Вставьте пригласительную ссылку хоста (LAN, Radmin VPN или{' '}
                <code className="text-sky-300">trycloudflare.com</code>) и введите свой ник.
              </p>

              <div className="space-y-3 pt-1">
                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Ссылка хоста
                  </label>
                  <input
                    type="text"
                    value={joinUrlInput}
                    onChange={(e) => setJoinUrlInput(e.target.value)}
                    placeholder="http://26.10.20.30:3742/?pin=1234"
                    className="w-full rounded-xl border border-white/15 bg-slate-950/75 px-3.5 py-2 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400/60"
                  />
                </div>

                {!urlContainsPin && (
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-slate-300">
                      PIN-код (4 цифры, если не вшит в ссылку)
                    </label>
                    <input
                      type="text"
                      maxLength={4}
                      value={joinManualPin}
                      onChange={(e) =>
                        setJoinManualPin(e.target.value.replace(/\D/g, '').slice(0, 4))
                      }
                      placeholder="1234"
                      className="w-full rounded-xl border border-white/15 bg-slate-950/75 px-3.5 py-2 font-mono text-sm tracking-widest text-white placeholder-slate-500 outline-none focus:border-sky-400/60"
                    />
                  </div>
                )}

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">Ваш ник</label>
                  <input
                    type="text"
                    value={joinPlayerName}
                    onChange={(e) => setJoinPlayerName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        void handleJoinRoom();
                      }
                    }}
                    placeholder="Например, Max_FC"
                    className="w-full rounded-xl border border-white/15 bg-slate-950/75 px-3.5 py-2 text-sm text-white placeholder-slate-500 outline-none focus:border-sky-400/60"
                  />
                </div>
              </div>
            </div>

            <div className="mt-6">
              <button
                type="button"
                disabled={session.isBusy}
                onClick={() => void handleJoinRoom()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-sky-500 px-4 py-3 text-sm font-bold text-slate-950 shadow-lg shadow-sky-950/40 transition hover:bg-sky-400 disabled:opacity-50"
              >
                {session.isBusy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Подключение...
                  </>
                ) : (
                  <>
                    <Users className="h-4 w-4" />
                    Подключиться
                  </>
                )}
              </button>
            </div>
          </article>

          {/* Карточка 3: Локальный режим (без сети) */}
          <article className="flex flex-col justify-between rounded-3xl border border-emerald-500/25 bg-gradient-to-b from-emerald-500/[0.08] to-white/[0.03] p-6 backdrop-blur-xl">
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-emerald-400/35 bg-emerald-500/20 text-emerald-300">
                  <Monitor className="h-5 w-5" />
                </div>
                <div>
                  <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                    Карточка 3
                  </span>
                  <h2 className="text-lg font-bold text-white">Локальный режим</h2>
                </div>
              </div>

              <p className="text-xs leading-relaxed text-slate-300">
                Мгновенный запуск на одном ПК без сети — всегда использует актуальную базу EA FC 27
                и все загруженные промо-патчи для любой схемы.
              </p>

              <div className="space-y-3 pt-1">
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-rose-300">
                      Красный
                    </label>
                    <input
                      type="text"
                      value={localRedName}
                      onChange={(e) => setLocalRedName(e.target.value)}
                      className="w-full rounded-xl border border-rose-500/30 bg-slate-950/75 px-3 py-2 text-xs text-white outline-none focus:border-rose-400/70"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-sky-300">Синий</label>
                    <input
                      type="text"
                      value={localBlueName}
                      onChange={(e) => setLocalBlueName(e.target.value)}
                      className="w-full rounded-xl border border-sky-500/30 bg-slate-950/75 px-3 py-2 text-xs text-white outline-none focus:border-sky-400/70"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-semibold text-slate-300">
                    Выбор схемы
                  </label>
                  <div className="mb-2 grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => applyFormationModePatch({ formationSelectionMode: 'fixed' })}
                      className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition ${
                        studioFormationMode === 'fixed'
                          ? 'border-emerald-400/60 bg-emerald-500/20 text-white'
                          : 'border-white/10 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Фиксированная
                    </button>
                    <button
                      type="button"
                      onClick={() => applyFormationModePatch({ formationSelectionMode: 'veto' })}
                      className={`rounded-xl border px-2 py-1.5 text-[11px] font-bold transition ${
                        studioFormationMode === 'veto'
                          ? 'border-amber-400/65 bg-amber-500/20 text-amber-100'
                          : 'border-white/10 bg-slate-950/60 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Бан схем (Вето)
                    </button>
                  </div>

                  {studioFormationMode === 'fixed' ? (
                    <select
                      value={localFormation}
                      onChange={(e) => applyUnifiedFormation(e.target.value as FormationId)}
                      className="w-full rounded-xl border border-white/15 bg-slate-950/90 px-3.5 py-2 text-sm text-white outline-none focus:border-emerald-400/60"
                    >
                      {FORMATION_LIST.map((preset) => (
                        <option key={preset.id} value={preset.id} className="bg-slate-950">
                          {preset.name} ({preset.rounds.length} раунда)
                        </option>
                      ))}
                    </select>
                  ) : (
                    <div className="space-y-2 rounded-xl border border-amber-400/25 bg-slate-950/70 p-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-300">Схем в пуле:</span>
                        <div className="flex gap-1">
                          {availableVetoPoolSizes.map((size) => (
                            <button
                              key={size}
                              type="button"
                              onClick={() => applyFormationModePatch({ formationVetoPoolSize: size })}
                              className={`rounded-lg border px-2.5 py-1 text-[11px] font-extrabold transition ${
                                studioVetoPoolSize === size
                                  ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                                  : 'border-white/10 bg-slate-900 text-slate-400 hover:text-white'
                              }`}
                            >
                              {size}
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold text-slate-300">1-й бан:</span>
                        <div className="flex gap-1">
                          {(
                            [
                              { id: 'RED' as const, label: 'Красн.' },
                              { id: 'BLUE' as const, label: 'Синий' },
                              { id: 'RANDOM' as const, label: 'Жребий' },
                            ] as const
                          ).map((opt) => (
                            <button
                              key={opt.id}
                              type="button"
                              onClick={() => applyFormationModePatch({ formationVetoFirstBan: opt.id })}
                              className={`rounded-lg border px-2 py-1 text-[11px] font-bold transition ${
                                studioVetoFirstBan === opt.id
                                  ? 'border-emerald-400/70 bg-emerald-500/25 text-white'
                                  : 'border-white/10 bg-slate-900 text-slate-400 hover:text-white'
                              }`}
                            >
                              {opt.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            <div className="mt-6 space-y-2.5">
              {studioFormationMode === 'fixed' && (
                <button
                  type="button"
                  disabled={localStartPoolEval.status === 'insufficient'}
                  title={
                    localStartPoolEval.status === 'insufficient'
                      ? (localStartPoolEval.summaryMessage ?? undefined)
                      : undefined
                  }
                  onClick={() => resolvePackForFormation(localFormation, true, false, false, studioLeagueFilter)}
                  className="w-full rounded-xl border border-sky-400/40 bg-sky-500/10 px-4 py-2 text-xs font-bold text-sky-100 hover:bg-sky-500/20 disabled:cursor-not-allowed disabled:opacity-45"
                >
                  Перемешать новый пул карт · №{generationNumber} · {localStartPoolEval.totalCards} карт
                </button>
              )}
              <button
                type="button"
                disabled={localStartPoolEval.status === 'insufficient'}
                title={
                  localStartPoolEval.status === 'insufficient'
                    ? (localStartPoolEval.summaryMessage ?? undefined)
                    : undefined
                }
                onClick={() => {
                  const isVeto = studioFormationMode === 'veto';
                  const keepDistinctIndividual = Boolean(
                    !isVeto &&
                      studioSettings.useIndividualFormations &&
                      studioSettings.redFormationId === localFormation &&
                      studioSettings.blueFormationId &&
                      studioSettings.blueFormationId !== localFormation,
                  );
                  session.startLocalDraft({
                    controlMode: 'HOST_ONLY',
                    formationId: localFormation,
                    redName: localRedName,
                    blueName: localBlueName,
                    settings: {
                      ...studioSettings,
                      leagueFilter: studioLeagueFilter,
                      poolLabel: studioPoolLabel,
                      paceFilter: studioPaceFilter,
                      paceLabel: studioPaceLabel,
                      formationSelectionMode: studioFormationMode,
                      formationVetoPoolSize: studioVetoPoolSize,
                      formationVetoFirstBan: studioVetoFirstBan,
                      formationId: localFormation,
                      useIndividualFormations: keepDistinctIndividual,
                      redFormationId: keepDistinctIndividual ? studioSettings.redFormationId : localFormation,
                      blueFormationId: keepDistinctIndividual ? studioSettings.blueFormationId : localFormation,
                    },
                    customPack: isVeto
                      ? null
                      : resolvePackForFormation(localFormation, true, true, !keepDistinctIndividual, studioLeagueFilter),
                    sourceCards: cardDatabase,
                  });
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-500 px-4 py-2.5 text-sm font-bold text-slate-950 shadow-lg shadow-emerald-950/40 transition hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Crown className="h-4 w-4" />
                Режим ведущего (как в видео)
              </button>

              <button
                type="button"
                disabled={localStartPoolEval.status === 'insufficient'}
                title={
                  localStartPoolEval.status === 'insufficient'
                    ? (localStartPoolEval.summaryMessage ?? undefined)
                    : undefined
                }
                onClick={() => {
                  const isVeto = studioFormationMode === 'veto';
                  const keepDistinctIndividual = Boolean(
                    !isVeto &&
                      studioSettings.useIndividualFormations &&
                      studioSettings.redFormationId === localFormation &&
                      studioSettings.blueFormationId &&
                      studioSettings.blueFormationId !== localFormation,
                  );
                  session.startLocalDraft({
                    controlMode: 'PLAYERS',
                    formationId: localFormation,
                    redName: localRedName,
                    blueName: localBlueName,
                    settings: {
                      ...studioSettings,
                      leagueFilter: studioLeagueFilter,
                      poolLabel: studioPoolLabel,
                      paceFilter: studioPaceFilter,
                      paceLabel: studioPaceLabel,
                      formationSelectionMode: studioFormationMode,
                      formationVetoPoolSize: studioVetoPoolSize,
                      formationVetoFirstBan: studioVetoFirstBan,
                      formationId: localFormation,
                      useIndividualFormations: keepDistinctIndividual,
                      redFormationId: keepDistinctIndividual ? studioSettings.redFormationId : localFormation,
                      blueFormationId: keepDistinctIndividual ? studioSettings.blueFormationId : localFormation,
                    },
                    customPack: isVeto
                      ? null
                      : resolvePackForFormation(localFormation, true, true, !keepDistinctIndividual, studioLeagueFilter),
                    sourceCards: cardDatabase,
                  });
                }}
                className="flex w-full items-center justify-center gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-4 py-2.5 text-sm font-semibold text-emerald-100 transition hover:bg-emerald-500/25 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Users className="h-4 w-4" />
                Вдвоём за одним ПК (Hotseat)
              </button>
            </div>
          </article>
        </div>
      </div>
    </div>
  );
}
