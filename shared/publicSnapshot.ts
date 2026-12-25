import { sortRoundCardsByTierGoalkeepersFirst } from './cardOrder';
import { canOpenPandora, DEFAULT_DRAFT_SETTINGS, getOppositeSide } from './engine/draftEngine';
import { FORMATIONS } from './formations';
import { getLeagueBadgeKey, getPublicLeagueBadgeUrl, migrateLeagueBadge } from './leagueBadges';
import { getSpecialDynamicImageUrl } from './specialCardDetails';
import {
  buildEaPortraitUrl,
  buildFutwizClubBadgeUrl,
  buildFutwizNationFlagUrl,
  migrateEaCardPortrait,
  resolveKnownClubId,
  resolveKnownNationId,
} from './tierEngine';
import type {
  ActiveTimeoutDebuff,
  ConnectedParticipant,
  ControlMode,
  DraftCard,
  DraftLogEntry,
  DraftRoundState,
  DraftSettings,
  DraftState,
  FormationId,
  LobbyState,
  OptimalSquadResult,
  PendingSlotSelection,
  PlayerDraftState,
  PlayerSide,
  Position,
  RoomSnapshot,
  TurnStep,
} from './types';

export interface PublicEventToast {
  id: string;
  message: string;
  at: number;
}

export interface PublicLobbyParticipantSummary {
  name: string;
  role: 'HOST' | 'GUEST';
  side: PlayerSide;
  ready: boolean;
  connected: boolean;
}

export interface PublicLobbySnapshot {
  controlMode: ControlMode;
  formationId: FormationId;
  hostSide: PlayerSide;
  hostName: string;
  guestName: string | null;
  participants: PublicLobbyParticipantSummary[];
  settings: DraftSettings;
}

export interface PublicRoundSnapshot {
  roundNumber: number;
  title: string;
  slotIds: string[];
  slotIdsBySide?: Record<PlayerSide, string[]>;
  positions: Position[];
  requireGkFirstPick: boolean;
  /** 30 карт только для текущего активного раунда; для остальных раундов пустой массив */
  cards: DraftCard[];
  bannedCardIds: string[];
  pickedCardIds: Record<string, PlayerSide>;
  turnTape: TurnStep[];
}

export interface PublicPlayerSnapshot {
  side: PlayerSide;
  name: string;
  startingBudget: number;
  budget: number;
  formationId: FormationId;
  timeRemainingMs: number;
  slots: Record<string, DraftCard | null>;
  pandoraUsed: boolean;
  /** Открытая карта Пандоры передаётся ТОЛЬКО после реальной активации */
  pandoraCard: DraftCard | null;
  pandoraOutcome: 'GOOD' | 'WEAK' | null;
  optimalSquad: OptimalSquadResult;
}

export interface PublicActiveDraftSnapshot {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: 'IN_PROGRESS' | 'FINISHED';
  controlMode: ControlMode;
  isPaused: boolean;
  formationId: FormationId;
  currentRoundIndex: number;
  currentStepIndex: number;
  currentTurn: TurnStep | null;
  turnEndsAt: number | null;
  pausedRemainingMs: Record<PlayerSide, number>;
  rounds: PublicRoundSnapshot[];
  players: Record<PlayerSide, PublicPlayerSnapshot>;
  pendingSlotSelection: PendingSlotSelection | null;
  timeoutDebuff: ActiveTimeoutDebuff | null;
  remotePandoraAvailable: boolean;
  actionLog: DraftLogEntry[];
}

/**
 * Компактный публичный сетевой снапшот состояния комнаты и драфта (< 100 КБ).
 * Не содержит playerPin, roomPin, hostToken, supabaseAnonKey, undoStack (history/future),
 * скрытого пула Ящика Пандоры и карт будущих раундов.
 */
export interface PublicDraftSnapshot {
  version: 1;
  roomId: string;
  phase: 'LOBBY' | 'DRAFTING';
  stateVersion: number;
  hostNow: number;
  spectatorCount: number;
  lastEventToast: PublicEventToast | null;
  lobby: PublicLobbySnapshot;
  draft: PublicActiveDraftSnapshot | null;
}

export interface BuildPublicSnapshotOptions {
  roomId?: string;
  phase?: 'LOBBY' | 'DRAFTING';
  stateVersion?: number;
  spectatorCount?: number;
  hostNow?: number;
  lobby?: {
    controlMode: ControlMode;
    formationId: FormationId;
    hostSide: PlayerSide;
    hostName: string;
    guestName: string | null;
    participants: ReadonlyArray<Pick<ConnectedParticipant, 'name' | 'role' | 'side' | 'ready' | 'connected'>>;
    settings: DraftSettings;
  } | null;
  lastEventToast?: PublicEventToast | null;
}

function isDirectHttpsUrl(url: string | undefined): url is string {
  return Boolean(url && /^https:\/\//i.test(url) && !url.startsWith('data:'));
}

function normalizeStaticWebCardUrl(url: string | undefined): string | undefined {
  if (!url || url.startsWith('data:')) return undefined;
  if (/^https:\/\//i.test(url)) return url;
  if (url.startsWith('/cards/')) return `.${url}`;
  if (url.startsWith('./cards/')) return url;
  return undefined;
}

function isNumericId(val: string | number | undefined): string | undefined {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  return /^\d{1,12}$/.test(s) && Number(s) > 0 ? s : undefined;
}

/**
 * Очищает карточку от base64, серверных прокси-полей и лишних метаданных,
 * оставляя только поля, нужные FutCard.tsx, превью химии и экрану итогов,
 * с прямыми HTTPS CDN ссылками для статического веб-клиента (GitHub Pages).
 */
export function sanitizeCardForPublicSnapshot(card: DraftCard): DraftCard {
  const migrated = migrateEaCardPortrait(card);
  const dynamicUrl =
    migrated.specialImageIsDynamic === true ? getSpecialDynamicImageUrl(migrated) : undefined;

  const eaBaseId = isNumericId(migrated.basePlayerId);
  const resolvedPortraitUrl =
    dynamicUrl ??
    (isDirectHttpsUrl(migrated.sourceImageUrl) ? migrated.sourceImageUrl : undefined) ??
    normalizeStaticWebCardUrl(migrated.imageUrl) ??
    (eaBaseId ? buildEaPortraitUrl(eaBaseId) : undefined);

  const nationNumeric =
    isNumericId(migrated.futdbNationId) ??
    isNumericId(migrated.nationId) ??
    (() => {
      const known = resolveKnownNationId(migrated.nationName);
      return known ? String(known) : undefined;
    })();
  const resolvedNationUrl =
    (isDirectHttpsUrl(migrated.nationSourceImageUrl) ? migrated.nationSourceImageUrl : undefined) ??
    (isDirectHttpsUrl(migrated.nationImageUrl) ? migrated.nationImageUrl : undefined) ??
    (nationNumeric ? buildFutwizNationFlagUrl(nationNumeric) : undefined);

  const isIconOrHero = migrated.cardType === 'ICON' || migrated.cardType === 'HERO';
  const clubNumeric = isIconOrHero
    ? undefined
    : (isNumericId(migrated.futdbClubId) ??
      isNumericId(migrated.clubId) ??
      (() => {
        const known = resolveKnownClubId(migrated.clubName);
        return known ? String(known) : undefined;
      })());
  const resolvedClubUrl = isIconOrHero
    ? undefined
    : ((isDirectHttpsUrl(migrated.clubSourceImageUrl) ? migrated.clubSourceImageUrl : undefined) ??
      (isDirectHttpsUrl(migrated.clubImageUrl) ? migrated.clubImageUrl : undefined) ??
      (clubNumeric ? buildFutwizClubBadgeUrl(clubNumeric) : undefined));

  const badgeCard = migrateLeagueBadge(migrated);
  const leagueKey = getLeagueBadgeKey(badgeCard);
  const resolvedLeagueUrl =
    (isDirectHttpsUrl(badgeCard.leagueSourceImageUrl) ? badgeCard.leagueSourceImageUrl : undefined) ??
    (leagueKey ? getPublicLeagueBadgeUrl(leagueKey) : undefined) ??
    (isDirectHttpsUrl(badgeCard.leagueImageUrl) ? badgeCard.leagueImageUrl : undefined);

  const compact: DraftCard = {
    id: migrated.id,
    basePlayerId: migrated.basePlayerId,
    name: migrated.name,
    ovr: migrated.ovr,
    positions: [...migrated.positions],
    clubId: migrated.clubId,
    clubName: migrated.clubName,
    leagueId: migrated.leagueId,
    leagueName: migrated.leagueName,
    nationId: migrated.nationId,
    nationName: migrated.nationName,
    cardType: migrated.cardType,
    tierCost: migrated.tierCost,
    coinPrice: migrated.coinPrice,
  };

  if (migrated.stats && !migrated.statsEstimated) {
    compact.stats = { ...migrated.stats };
  }
  if (typeof migrated.ggRating === 'number' && Number.isFinite(migrated.ggRating)) {
    compact.ggRating = migrated.ggRating;
  }
  if (migrated.ggBestPosition) compact.ggBestPosition = migrated.ggBestPosition;
  // Передаём только скалярный эффективный позиционный GGR раунда; словарь ggrByPosition НЕ включаем в снапшот (< 50 КБ)
  if (typeof migrated.effectiveGgr === 'number' && Number.isFinite(migrated.effectiveGgr)) {
    compact.effectiveGgr = migrated.effectiveGgr;
  }
  if (migrated.effectiveGgrPosition) compact.effectiveGgrPosition = migrated.effectiveGgrPosition;
  if (migrated.foot) compact.foot = migrated.foot;
  if (migrated.skillMoves) compact.skillMoves = migrated.skillMoves;
  if (migrated.weakFoot) compact.weakFoot = migrated.weakFoot;
  if (migrated.rarityId !== undefined) compact.rarityId = migrated.rarityId;
  if (migrated.rarityName) compact.rarityName = migrated.rarityName;
  if (migrated.promoName) compact.promoName = migrated.promoName;
  if (migrated.cardShell) compact.cardShell = migrated.cardShell;
  if (migrated.imageKind) compact.imageKind = migrated.imageKind;
  if (migrated.chemProfile) compact.chemProfile = { ...migrated.chemProfile };

  if (resolvedPortraitUrl) compact.imageUrl = resolvedPortraitUrl;
  if (dynamicUrl) {
    compact.specialImageIsDynamic = true;
    compact.dynamicImageUrl = dynamicUrl;
  }
  if (resolvedNationUrl) compact.nationImageUrl = resolvedNationUrl;
  if (resolvedClubUrl) compact.clubImageUrl = resolvedClubUrl;
  if (resolvedLeagueUrl) compact.leagueImageUrl = resolvedLeagueUrl;

  return compact;
}

function sanitizePublicSettings(settings: DraftSettings): DraftSettings {
  return {
    formationId: settings.formationId,
    useIndividualFormations: settings.useIndividualFormations,
    redFormationId: settings.redFormationId,
    blueFormationId: settings.blueFormationId,
    startingBudget: settings.startingBudget,
    redStartingBudget: settings.redStartingBudget,
    blueStartingBudget: settings.blueStartingBudget,
    redStageBonus: settings.redStageBonus,
    blueStageBonus: settings.blueStageBonus,
    pandoraCost: settings.pandoraCost,
    pandoraGoodChance: settings.pandoraGoodChance,
    lockPandoraOnTimeout: settings.lockPandoraOnTimeout,
    initialTimerSeconds: settings.initialTimerSeconds,
    timeoutDebuffMode: settings.timeoutDebuffMode ?? 'only_cost_1',
    useOptimalManager: settings.useOptimalManager,
    firstTurnSide: settings.firstTurnSide,
    roundStarterRule: settings.roundStarterRule,
    appMode: 'ONLINE',
    initialControlMode: settings.initialControlMode,
    redName: settings.redName,
    blueName: settings.blueName,
    showGgRating: settings.showGgRating,
    tierCriteria: settings.tierCriteria,
    excludeUntradeableCards: settings.excludeUntradeableCards,
    specialCardsSharePercent: settings.specialCardsSharePercent,
  };
}

function computeAuthoritativeRemainingMs(
  draft: DraftState,
  side: PlayerSide,
  hostNow: number,
): number {
  const base = Math.max(0, Math.round(draft.players[side].timeRemainingMs));
  if (
    draft.status !== 'IN_PROGRESS' ||
    draft.isPaused ||
    draft.currentTurn?.side !== side ||
    typeof draft.clockAtMs !== 'number'
  ) {
    return base;
  }
  const elapsed = Math.max(0, hostNow - draft.clockAtMs);
  return Math.max(0, Math.round(base - elapsed));
}

function serializePlayerForSnapshot(
  player: PlayerDraftState,
  remainingMs: number,
): PublicPlayerSnapshot {
  const slots: Record<string, DraftCard | null> = {};
  for (const [slotId, card] of Object.entries(player.slots)) {
    slots[slotId] = card ? sanitizeCardForPublicSnapshot(card) : null;
  }

  const exposedPandoraCard =
    player.pandoraUsed && player.pandoraCard
      ? sanitizeCardForPublicSnapshot(player.pandoraCard)
      : null;

  return {
    side: player.side,
    name: player.name,
    startingBudget: player.startingBudget,
    budget: player.budget,
    formationId: player.formation.id,
    timeRemainingMs: remainingMs,
    slots,
    pandoraUsed: player.pandoraUsed,
    pandoraCard: exposedPandoraCard,
    pandoraOutcome: player.pandoraUsed ? player.pandoraOutcome : null,
    optimalSquad: {
      ...player.optimalSquad,
      benchedCard: player.optimalSquad.benchedCard
        ? sanitizeCardForPublicSnapshot(player.optimalSquad.benchedCard)
        : null,
      startingAssignments: player.optimalSquad.startingAssignments.map((assignment) => ({
        ...assignment,
        card: assignment.card ? sanitizeCardForPublicSnapshot(assignment.card) : null,
      })),
    },
  };
}

/**
 * Чистый сериализатор компактного публичного состояния драфта (< 100 КБ).
 * Поддерживает вызов напрямую с `DraftState` или с `null` (фаза лобби) + опции комнаты.
 */
export function buildPublicDraftSnapshot(
  draft: DraftState | null,
  options: BuildPublicSnapshotOptions = {},
): PublicDraftSnapshot {
  const hostNow = options.hostNow ?? Date.now();
  const stateVersion = options.stateVersion ?? draft?.stateVersion ?? 1;
  const spectatorCount = Math.max(0, Math.floor(options.spectatorCount ?? 0));
  const roomId = options.roomId ?? 'LOCAL';
  const phase: 'LOBBY' | 'DRAFTING' = options.phase ?? (draft ? 'DRAFTING' : 'LOBBY');

  const fallbackSettings = draft?.settings ?? DEFAULT_DRAFT_SETTINGS;
  const lobbyInput = options.lobby;
  const publicLobby: PublicLobbySnapshot = lobbyInput
    ? {
        controlMode: lobbyInput.controlMode,
        formationId: lobbyInput.formationId,
        hostSide: lobbyInput.hostSide,
        hostName: lobbyInput.hostName,
        guestName: lobbyInput.guestName,
        participants: lobbyInput.participants
          .filter((p): p is ConnectedParticipant & { role: 'HOST' | 'GUEST' } =>
            p.role === 'HOST' || p.role === 'GUEST',
          )
          .map((p) => ({
            name: p.name,
            role: p.role,
            side: p.side,
            ready: p.ready,
            connected: p.connected,
          })),
        settings: sanitizePublicSettings(lobbyInput.settings),
      }
    : {
        controlMode: draft?.controlMode ?? fallbackSettings.initialControlMode,
        formationId: draft?.formation.id ?? fallbackSettings.formationId,
        hostSide: 'RED',
        hostName: draft?.players.RED.name ?? fallbackSettings.redName,
        guestName: draft?.players.BLUE.name ?? fallbackSettings.blueName,
        participants: [
          {
            name: draft?.players.RED.name ?? fallbackSettings.redName,
            role: 'HOST',
            side: 'RED',
            ready: true,
            connected: true,
          },
          {
            name: draft?.players.BLUE.name ?? fallbackSettings.blueName,
            role: 'GUEST',
            side: getOppositeSide('RED'),
            ready: true,
            connected: true,
          },
        ],
        settings: sanitizePublicSettings(fallbackSettings),
      };

  if (!draft) {
    return {
      version: 1,
      roomId,
      phase,
      stateVersion,
      hostNow,
      spectatorCount,
      lastEventToast: options.lastEventToast ?? null,
      lobby: publicLobby,
      draft: null,
    };
  }

  const activeRoundIndex =
    draft.status === 'FINISHED'
      ? Math.max(0, draft.rounds.length - 1)
      : Math.max(0, Math.min(draft.currentRoundIndex, draft.rounds.length - 1));

  const redRemaining = computeAuthoritativeRemainingMs(draft, 'RED', hostNow);
  const blueRemaining = computeAuthoritativeRemainingMs(draft, 'BLUE', hostNow);
  const pausedRemainingMs: Record<PlayerSide, number> = {
    RED: redRemaining,
    BLUE: blueRemaining,
  };

  const turnSide = draft.currentTurn?.side ?? null;
  const turnEndsAt =
    draft.status === 'IN_PROGRESS' && !draft.isPaused && turnSide && !draft.timeoutDebuff
      ? hostNow + pausedRemainingMs[turnSide]
      : null;

  const latestLog = draft.actionLog[draft.actionLog.length - 1];
  const derivedToast: PublicEventToast | null =
    options.lastEventToast !== undefined
      ? options.lastEventToast
      : draft.hostNotice
        ? { id: `notice-${draft.hostNotice.at}`, message: draft.hostNotice.message, at: draft.hostNotice.at }
        : latestLog
          ? {
              id: latestLog.id,
              message: latestLog.message,
              at: Date.parse(latestLog.timestamp) || hostNow,
            }
          : null;

  const publicDraft: PublicActiveDraftSnapshot = {
    id: draft.id,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    status: draft.status,
    controlMode: draft.controlMode,
    isPaused: draft.isPaused,
    formationId: draft.formation.id,
    currentRoundIndex: draft.currentRoundIndex,
    currentStepIndex: draft.currentStepIndex,
    currentTurn: draft.currentTurn ? { ...draft.currentTurn } : null,
    turnEndsAt,
    pausedRemainingMs,
    rounds: draft.rounds.map((round, idx) => ({
      roundNumber: round.roundNumber,
      title: round.title,
      slotIds: [...round.slotIds],
      slotIdsBySide: round.slotIdsBySide
        ? { RED: [...round.slotIdsBySide.RED], BLUE: [...round.slotIdsBySide.BLUE] }
        : undefined,
      positions: [...round.positions],
      requireGkFirstPick: round.requireGkFirstPick,
      cards:
        idx === activeRoundIndex
          ? sortRoundCardsByTierGoalkeepersFirst(round.cards.map(sanitizeCardForPublicSnapshot))
          : [],
      bannedCardIds: [...round.bannedCardIds],
      pickedCardIds: { ...round.pickedCardIds },
      turnTape: round.turnTape.map((step) => ({ ...step })),
    })),
    players: {
      RED: serializePlayerForSnapshot(draft.players.RED, redRemaining),
      BLUE: serializePlayerForSnapshot(draft.players.BLUE, blueRemaining),
    },
    pendingSlotSelection: draft.pendingSlotSelection
      ? {
          ...draft.pendingSlotSelection,
          eligibleSlotIds: [...draft.pendingSlotSelection.eligibleSlotIds],
        }
      : null,
    timeoutDebuff: draft.timeoutDebuff ? { ...draft.timeoutDebuff } : null,
    remotePandoraAvailable: Boolean(
      draft.currentTurn && canOpenPandora(draft, draft.currentTurn.side).allowed,
    ),
    // Храним только последние 5 записей лога для компактности и детекции новых событий
    actionLog: draft.actionLog.slice(-5).map((entry) => ({ ...entry })),
  };

  return {
    version: 1,
    roomId,
    phase,
    stateVersion,
    hostNow,
    spectatorCount,
    lastEventToast: derivedToast,
    lobby: publicLobby,
    draft: publicDraft,
  };
}

/**
 * Вычисляет живой остаток времени игрока на клиенте по `turnEndsAt` + `clockOffsetMs`
 * без ежесекундных сетевых пакетов.
 */
export function computeLivePlayerRemainingMs(
  draft: Pick<DraftState, 'status' | 'isPaused' | 'currentTurn' | 'turnEndsAt' | 'pausedRemainingMs' | 'players'>,
  side: PlayerSide,
  localNow = Date.now(),
  clockOffsetMs = 0,
): number {
  const baseRemaining =
    draft.pausedRemainingMs?.[side] ?? draft.players[side].timeRemainingMs;
  if (
    draft.status !== 'IN_PROGRESS' ||
    draft.isPaused ||
    draft.currentTurn?.side !== side ||
    typeof draft.turnEndsAt !== 'number'
  ) {
    return Math.max(0, Math.round(baseRemaining));
  }
  const estimatedHostNow = localNow + clockOffsetMs;
  return Math.max(0, Math.round(draft.turnEndsAt - estimatedHostNow));
}

/**
 * Восстанавливает клиентский `RoomSnapshot` из публичного компактного снапшота
 * с учётом разницы часов (`clockOffsetMs = snapshot.hostNow - receivedAtLocalMs`).
 */
export function hydratePublicSnapshotToRoomSnapshot(
  snapshot: PublicDraftSnapshot,
  localNow = Date.now(),
  clockOffsetMs = 0,
): RoomSnapshot {
  const lobby: LobbyState = {
    phase: snapshot.phase,
    roomPin: '',
    spectatorCount: snapshot.spectatorCount,
    transportMode: 'CLOUD',
    port: 0,
    appMode: 'ONLINE',
    controlMode: snapshot.lobby.controlMode,
    formationId: snapshot.lobby.formationId,
    hostSide: snapshot.lobby.hostSide,
    hostName: snapshot.lobby.hostName,
    guestName: snapshot.lobby.guestName,
    participants: snapshot.lobby.participants.map((p) => ({
      clientId: p.role === 'HOST' ? 'cloud-host' : 'cloud-guest',
      socketId: '',
      name: p.name,
      role: p.role,
      side: p.side,
      ready: p.ready,
      connected: p.connected,
      connectedAt: '',
    })),
    addresses: [],
    primaryLanUrl: '',
    tunnel: {
      status: 'IDLE',
      downloadUrl: '',
      recommendedDir: '',
    },
    settings: snapshot.lobby.settings,
  };

  if (!snapshot.draft) {
    return {
      lobby,
      draft: null,
      serverTime: snapshot.hostNow,
    };
  }

  const d = snapshot.draft;
  const mainFormation = FORMATIONS[d.formationId] ?? FORMATIONS['4-2-1-3'];
  const hydratePlayer = (p: PublicPlayerSnapshot): PlayerDraftState => {
    const formation = FORMATIONS[p.formationId] ?? mainFormation;
    const isActiveRunning =
      d.status === 'IN_PROGRESS' &&
      !d.isPaused &&
      d.currentTurn?.side === p.side &&
      typeof d.turnEndsAt === 'number';
    const liveMs = isActiveRunning
      ? Math.max(0, Math.round(d.turnEndsAt! - (localNow + clockOffsetMs)))
      : Math.max(0, Math.round(d.pausedRemainingMs[p.side] ?? p.timeRemainingMs));

    return {
      side: p.side,
      name: p.name,
      startingBudget: p.startingBudget,
      budget: p.budget,
      formation,
      timeRemainingMs: liveMs,
      slots: { ...p.slots },
      pandoraUsed: p.pandoraUsed,
      pandoraCard: p.pandoraUsed ? p.pandoraCard : null,
      pandoraOutcome: p.pandoraUsed ? p.pandoraOutcome : null,
      optimalSquad: p.optimalSquad,
    };
  };

  const rounds: DraftRoundState[] = d.rounds.map((r) => ({
    roundNumber: r.roundNumber,
    title: r.title,
    slotIds: [...r.slotIds],
    slotIdsBySide: r.slotIdsBySide
      ? { RED: [...r.slotIdsBySide.RED], BLUE: [...r.slotIdsBySide.BLUE] }
      : undefined,
    positions: [...r.positions],
    requireGkFirstPick: r.requireGkFirstPick,
    cards: [...r.cards],
    bannedCardIds: [...r.bannedCardIds],
    pickedCardIds: { ...r.pickedCardIds },
    turnTape: [...r.turnTape],
  }));

  const draft: DraftState = {
    id: d.id,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    status: d.status,
    settings: snapshot.lobby.settings,
    controlMode: d.controlMode,
    isPaused: d.isPaused,
    canUndo: false,
    canRedo: false,
    hostNotice: snapshot.lastEventToast
      ? { message: snapshot.lastEventToast.message, at: snapshot.lastEventToast.at }
      : undefined,
    formation: mainFormation,
    rounds,
    currentRoundIndex: d.currentRoundIndex,
    currentStepIndex: d.currentStepIndex,
    currentTurn: d.currentTurn,
    players: {
      RED: hydratePlayer(d.players.RED),
      BLUE: hydratePlayer(d.players.BLUE),
    },
    pendingSlotSelection: d.pendingSlotSelection,
    timeoutDebuff: d.timeoutDebuff ?? null,
    pandoraPool: { good: [], weak: [] },
    remotePandoraAvailable: d.remotePandoraAvailable,
    usedPandoraCardIds: [],
    rngState: 1,
    actionLog: d.actionLog,
    turnEndsAt: d.turnEndsAt,
    pausedRemainingMs: { ...d.pausedRemainingMs },
    stateVersion: snapshot.stateVersion,
    history: [],
    future: [],
  };

  return {
    lobby,
    draft,
    serverTime: snapshot.hostNow,
  };
}
