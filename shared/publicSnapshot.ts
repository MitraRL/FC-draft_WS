import { getClientBuildId } from './buildInfo';
import { sortRoundCardsByTierGoalkeepersFirst } from './cardOrder';
import { getCardChemistryType } from './engine/chemistryEngine';
import {
  canOpenPandora,
  computePlayerSquadChemistry,
  DEFAULT_DRAFT_SETTINGS,
  getOppositeSide,
  resolvePickAccess,
} from './engine/draftEngine';
import { formatLeaguePoolLabel, isLeagueFilterActive } from './engine/leagueFilter';
import {
  formatPaceFilterBadge,
  getEffectiveMinPaceForRound,
  isPaceFilterActive,
  normalizePaceFilter,
  normalizePaceValue,
} from './engine/paceFilter';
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
  DraftLifecycleStatus,
  DraftLogEntry,
  DraftRoundState,
  DraftSettings,
  DraftState,
  FormationId,
  FormationVetoState,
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
  /** Короткая текстовая метка активного пула лиг (без массива ID, чтобы снапшот оставался < 50 КБ) */
  poolLabel?: string;
  /** Короткая текстовая метка фильтра скорости (например 'PAC 75+') */
  paceLabel?: string;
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
  /**
   * Ссылки на карты текущего активного раунда (уже переданные в `rounds[activeRoundIndex].cards`),
   * чтобы не дублировать одни и те же 1 КБ объекты и удерживать FINISHED-снапшот строго < 50 КБ.
   */
  slotCardIds?: Record<string, string>;
  pandoraUsed: boolean;
  /** Открытая карта Пандоры передаётся ТОЛЬКО после реальной активации */
  pandoraCard: DraftCard | null;
  pandoraOutcome: 'GOOD' | 'WEAK' | null;
  /** true после ручной перестановки слотов (SWAP_SLOTS) */
  manualSlotArrangement?: boolean;
  /** Запасная 12-я карта после ручного свапа с 12-м слотом (передаётся только если отличается от pandoraCard) */
  benchedCard?: DraftCard | null;
  /** Ссылка на запасную карту из активного раунда (экономит байты снапшота) */
  benchedCardId?: string;
  /**
   * Опционально на проводе (в новых снапшотах не дублируется, а мгновенно пересчитывается
   * на клиенте по `slots + pandoraCard`, удерживая даже FINISHED-снапшот строго < 50 КБ).
   */
  optimalSquad?: OptimalSquadResult;
}

export interface PublicActiveDraftSnapshot {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: DraftLifecycleStatus;
  controlMode: ControlMode;
  isPaused: boolean;
  formationId: FormationId;
  formationVeto?: FormationVetoState | null;
  /** Короткая текстовая метка активного пула лиг */
  poolLabel?: string;
  /** Короткая текстовая метка фильтра скорости матча */
  paceLabel?: string;
  /** Активный порог минимальной скорости (PAC) текущего раунда (null/undefined = выключено) */
  activeMinPace?: number | null;
  currentRoundIndex: number;
  currentStepIndex: number;
  currentTurn: TurnStep | null;
  actingSide?: PlayerSide | null;
  forcedOpponentPickReason?: 'insufficient_budget' | 'timeout' | null;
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
  /** Короткий Build ID сборки хоста (для детекции устаревшего кэша веб-клиента) */
  hostBuildId?: string;
  phase: 'LOBBY' | 'DRAFTING';
  stateVersion: number;
  /** Последний обработанный actionId гостя (совместимо со старым полем lastActionId) */
  lastActionId?: string;
  lastProcessedActionId?: string;
  /** Последние несколько обработанных actionId гостя (защита от перезаписи при быстрых апдейтах) */
  recentProcessedActionIds?: string[];
  hostNow: number;
  spectatorCount: number;
  lastEventToast: PublicEventToast | null;
  lobby: PublicLobbySnapshot;
  draft: PublicActiveDraftSnapshot | null;
}

export interface BuildPublicSnapshotOptions {
  roomId?: string;
  hostBuildId?: string;
  phase?: 'LOBBY' | 'DRAFTING';
  stateVersion?: number;
  lastProcessedActionId?: string;
  recentProcessedActionIds?: readonly string[];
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
  if (!url || typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!/^https:\/\//i.test(trimmed) || /^data:/i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

function isNumericId(val: string | number | undefined): string | undefined {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  return /^\d{1,12}$/.test(s) && Number(s) > 0 ? s : undefined;
}

function isFutggHotlinkHost(url: string | undefined): boolean {
  if (!url) return false;
  try {
    return new URL(url).hostname === 'game-assets.fut.gg';
  } catch {
    return false;
  }
}

/**
 * Очищает карточку от base64, локальных путей (`file://`, `fc-card://`, `/api/`, `./cards/`, `E:\`)
 * и лишних метаданных, оставляя только строго публичные `https://` URL для веб-клиента (GitHub Pages):
 * - портрет: `dynamicImageUrl` (https) -> `sourceImageUrl` (https) -> `imageUrl` (https) -> EA CDN;
 *   при наличии `dynamicImageUrl` дополнительно передаёт резервный `sourceImageUrl` на случай 403/ошибки CDN;
 * - клуб / нация / лига: публичные `https://` URL (для блокируемого по hotlink `game-assets.fut.gg`
 *   предпочитает стабильный публичный FutWiz CDN по точному EA ID, без 403 и в 2.5× короче).
 */
export function sanitizeCardForPublicSnapshot(card: DraftCard): DraftCard {
  const migrated = migrateEaCardPortrait(card);
  const rawDynamicUrl =
    migrated.specialImageIsDynamic === true ? getSpecialDynamicImageUrl(migrated) : undefined;
  const dynamicUrl = isDirectHttpsUrl(rawDynamicUrl) ? rawDynamicUrl : undefined;

  const eaBaseId = isNumericId(migrated.basePlayerId);
  const httpsSourcePortrait = isDirectHttpsUrl(migrated.sourceImageUrl)
    ? migrated.sourceImageUrl
    : undefined;
  const httpsImagePortrait = isDirectHttpsUrl(migrated.imageUrl)
    ? migrated.imageUrl
    : undefined;
  const fallbackPortraitUrl =
    httpsSourcePortrait ??
    (httpsImagePortrait && httpsImagePortrait !== dynamicUrl ? httpsImagePortrait : undefined) ??
    (eaBaseId ? buildEaPortraitUrl(eaBaseId) : undefined);

  const resolvedPortraitUrl = dynamicUrl ?? fallbackPortraitUrl;

  const nationNumeric =
    isNumericId(migrated.futdbNationId) ??
    isNumericId(migrated.nationId) ??
    (() => {
      const known = resolveKnownNationId(migrated.nationName);
      return known ? String(known) : undefined;
    })();
  const futwizNationUrl = nationNumeric ? buildFutwizNationFlagUrl(nationNumeric) : undefined;
  const rawNationHttps =
    (isDirectHttpsUrl(migrated.nationSourceImageUrl) ? migrated.nationSourceImageUrl : undefined) ??
    (isDirectHttpsUrl(migrated.nationImageUrl) ? migrated.nationImageUrl : undefined);
  const resolvedNationUrl =
    rawNationHttps && !isFutggHotlinkHost(rawNationHttps)
      ? rawNationHttps
      : (futwizNationUrl ?? rawNationHttps);

  const isIconOrHero = migrated.cardType === 'ICON' || migrated.cardType === 'HERO';
  const clubNumeric = isIconOrHero
    ? undefined
    : (isNumericId(migrated.futdbClubId) ??
      isNumericId(migrated.clubId) ??
      (() => {
        const known = resolveKnownClubId(migrated.clubName);
        return known ? String(known) : undefined;
      })());
  const futwizClubUrl = clubNumeric ? buildFutwizClubBadgeUrl(clubNumeric) : undefined;
  const rawClubHttps = isIconOrHero
    ? undefined
    : ((isDirectHttpsUrl(migrated.clubSourceImageUrl) ? migrated.clubSourceImageUrl : undefined) ??
      (isDirectHttpsUrl(migrated.clubImageUrl) ? migrated.clubImageUrl : undefined));
  const resolvedClubUrl = isIconOrHero
    ? undefined
    : rawClubHttps && !isFutggHotlinkHost(rawClubHttps)
      ? rawClubHttps
      : (futwizClubUrl ?? rawClubHttps);

  const badgeCard = migrateLeagueBadge(migrated);
  const leagueKey = getLeagueBadgeKey(badgeCard);
  const publicLeagueFallback = leagueKey ? getPublicLeagueBadgeUrl(leagueKey) : undefined;
  const resolvedLeagueUrl =
    (isDirectHttpsUrl(badgeCard.leagueSourceImageUrl) ? badgeCard.leagueSourceImageUrl : undefined) ??
    (isDirectHttpsUrl(migrated.leagueImageUrl) ? migrated.leagueImageUrl : undefined) ??
    (isDirectHttpsUrl(publicLeagueFallback) ? publicLeagueFallback : undefined) ??
    (isDirectHttpsUrl(badgeCard.leagueImageUrl) ? badgeCard.leagueImageUrl : undefined);

  const compact: DraftCard = {
    id: migrated.id,
    basePlayerId: migrated.basePlayerId,
    name: migrated.name,
    ovr: migrated.ovr,
    positions: Array.isArray(migrated.positions) ? [...migrated.positions] : ['CM'],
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
  if (migrated.promoName && migrated.promoName !== migrated.rarityName) {
    compact.promoName = migrated.promoName;
  }
  if (migrated.imageKind === 'FULL_CARD') compact.imageKind = migrated.imageKind;
  const chemType = getCardChemistryType(migrated);
  if (chemType !== 'standard') compact.chemType = chemType;
  if (migrated.chemProfile) compact.chemProfile = { ...migrated.chemProfile };

  if (resolvedPortraitUrl) compact.imageUrl = resolvedPortraitUrl;
  if (dynamicUrl) {
    compact.specialImageIsDynamic = true;
    // Передаём резервный sourceImageUrl, только если он отличается от стандартного EA FC27 URL по basePlayerId
    // (стандартный buildEaPortraitUrl(basePlayerId) восстанавливается детерминированно на клиенте без лишних байт).
    const canonicalEaFallback = eaBaseId ? buildEaPortraitUrl(eaBaseId) : undefined;
    if (
      fallbackPortraitUrl &&
      fallbackPortraitUrl !== dynamicUrl &&
      fallbackPortraitUrl !== canonicalEaFallback
    ) {
      compact.sourceImageUrl = fallbackPortraitUrl;
    }
  }
  if (resolvedNationUrl) compact.nationImageUrl = resolvedNationUrl;
  if (resolvedClubUrl) compact.clubImageUrl = resolvedClubUrl;
  if (resolvedLeagueUrl) compact.leagueImageUrl = resolvedLeagueUrl;

  return compact;
}

function resolvePublicPoolLabel(settings: DraftSettings): string | undefined {
  if (typeof settings.poolLabel === 'string' && settings.poolLabel.trim().length > 0) {
    return settings.poolLabel.trim();
  }
  if (isLeagueFilterActive(settings.leagueFilter)) {
    return formatLeaguePoolLabel(settings.leagueFilter);
  }
  return undefined;
}

function resolvePublicPaceLabel(settings: DraftSettings, roundsCount = 4): string | undefined {
  if (isPaceFilterActive(settings.paceFilter)) {
    return formatPaceFilterBadge(settings.paceFilter, undefined, roundsCount) ?? undefined;
  }
  if (typeof settings.paceLabel === 'string' && settings.paceLabel.trim().length > 0) {
    return settings.paceLabel.trim();
  }
  return undefined;
}

function sanitizePublicSettings(settings: DraftSettings): DraftSettings {
  const poolLabel = resolvePublicPoolLabel(settings);
  const paceFilterActive = isPaceFilterActive(settings.paceFilter);
  const paceLabel = resolvePublicPaceLabel(settings);
  return {
    formationId: settings.formationId,
    formationSelectionMode: settings.formationSelectionMode === 'veto' ? 'veto' : 'fixed',
    formationVetoPoolSize: settings.formationVetoPoolSize,
    formationVetoFirstBan: settings.formationVetoFirstBan ?? 'RANDOM',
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
    ...(poolLabel ? { poolLabel } : {}),
    ...(paceFilterActive ? { paceFilter: normalizePaceFilter(settings.paceFilter) } : {}),
    ...(paceLabel ? { paceLabel } : {}),
  };
}

function computeAuthoritativeRemainingMs(
  draft: DraftState,
  side: PlayerSide,
  hostNow: number,
  frozen: boolean,
): number {
  const base = Math.max(0, Math.round(draft.players[side].timeRemainingMs));
  if (
    draft.status !== 'IN_PROGRESS' ||
    draft.isPaused || frozen ||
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
  activeRoundCardIds?: ReadonlySet<string>,
): PublicPlayerSnapshot {
  const slots: Record<string, DraftCard | null> = {};
  const slotCardIds: Record<string, string> = {};
  for (const [slotId, card] of Object.entries(player.slots)) {
    if (!card) {
      slots[slotId] = null;
    } else if (activeRoundCardIds?.has(card.id)) {
      slotCardIds[slotId] = card.id;
    } else {
      slots[slotId] = sanitizeCardForPublicSnapshot(card);
    }
  }

  const exposedPandoraCard =
    player.pandoraUsed && player.pandoraCard
      ? sanitizeCardForPublicSnapshot(player.pandoraCard)
      : null;

  const isManual = Boolean(player.manualSlotArrangement);
  const manualBench = isManual ? (player.benchedCard ?? null) : null;
  const benchDiffersFromPandora = Boolean(manualBench && manualBench.id !== player.pandoraCard?.id);
  const benchedCardId =
    benchDiffersFromPandora && manualBench && activeRoundCardIds?.has(manualBench.id)
      ? manualBench.id
      : undefined;
  const exposedBenchedCard =
    benchDiffersFromPandora && manualBench && !benchedCardId
      ? sanitizeCardForPublicSnapshot(manualBench)
      : undefined;

  return {
    side: player.side,
    name: player.name,
    startingBudget: player.startingBudget,
    budget: player.budget,
    formationId: player.formation.id,
    timeRemainingMs: remainingMs,
    slots,
    ...(Object.keys(slotCardIds).length > 0 ? { slotCardIds } : {}),
    pandoraUsed: player.pandoraUsed,
    pandoraCard: exposedPandoraCard,
    pandoraOutcome: player.pandoraUsed ? player.pandoraOutcome : null,
    ...(isManual ? { manualSlotArrangement: true } : {}),
    ...(benchedCardId ? { benchedCardId } : {}),
    ...(exposedBenchedCard ? { benchedCard: exposedBenchedCard } : {}),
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
  const lobbyPoolLabel = resolvePublicPoolLabel(lobbyInput?.settings ?? fallbackSettings);
  const lobbyPaceLabel = resolvePublicPaceLabel(lobbyInput?.settings ?? fallbackSettings);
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
        ...(lobbyPoolLabel ? { poolLabel: lobbyPoolLabel } : {}),
        ...(lobbyPaceLabel ? { paceLabel: lobbyPaceLabel } : {}),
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
        ...(lobbyPoolLabel ? { poolLabel: lobbyPoolLabel } : {}),
        ...(lobbyPaceLabel ? { paceLabel: lobbyPaceLabel } : {}),
        settings: sanitizePublicSettings(fallbackSettings),
      };

  const resolvedHostBuildId = (options.hostBuildId ?? getClientBuildId()).trim();
  const buildIdField = resolvedHostBuildId && resolvedHostBuildId !== 'dev'
    ? { hostBuildId: resolvedHostBuildId }
    : {};
  const actionMetaFields = {
    ...(options.lastProcessedActionId
      ? {
          lastActionId: options.lastProcessedActionId,
          lastProcessedActionId: options.lastProcessedActionId,
        }
      : {}),
    ...(options.recentProcessedActionIds && options.recentProcessedActionIds.length > 0
      ? { recentProcessedActionIds: options.recentProcessedActionIds.slice(-6) }
      : {}),
  };

  if (!draft) {
    return {
      version: 1,
      roomId,
      ...buildIdField,
      phase,
      stateVersion,
      ...actionMetaFields,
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

  const access = resolvePickAccess(draft);
  const frozen = Boolean(access?.forcedOpponentPickReason);
  const redRemaining = computeAuthoritativeRemainingMs(draft, 'RED', hostNow, frozen);
  const blueRemaining = computeAuthoritativeRemainingMs(draft, 'BLUE', hostNow, frozen);
  const pausedRemainingMs: Record<PlayerSide, number> = {
    RED: redRemaining,
    BLUE: blueRemaining,
  };

  const turnSide = draft.currentTurn?.side ?? null;
  const turnEndsAt =
    draft.status === 'IN_PROGRESS' && !draft.isPaused && turnSide && !draft.timeoutDebuff && !frozen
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

  const isFormationVeto = draft.status === 'FORMATION_VETO';
  const serializedRounds: PublicRoundSnapshot[] = isFormationVeto
    ? []
    : draft.rounds.map((round, idx) => ({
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
        bannedCardIds: idx === activeRoundIndex ? [...round.bannedCardIds] : [],
        pickedCardIds: idx === activeRoundIndex ? { ...round.pickedCardIds } : {},
        turnTape: idx === activeRoundIndex ? round.turnTape.map((step) => ({ ...step })) : [],
      }));
  const activeRoundCardIds = new Set(
    (serializedRounds[activeRoundIndex]?.cards ?? []).map((c) => c.id),
  );

  const serializedVeto: FormationVetoState | null = draft.formationVeto
    ? {
        pool: [...draft.formationVeto.pool],
        bans: draft.formationVeto.bans.map((b) => ({
          formationId: b.formationId,
          by: b.by,
        })),
        currentTurnSide: draft.formationVeto.currentTurnSide,
        selectedFormationId: draft.formationVeto.selectedFormationId ?? null,
        completedAtMs: draft.formationVeto.completedAtMs ?? null,
      }
    : null;

  const draftPoolLabel = resolvePublicPoolLabel(draft.settings) ?? lobbyPoolLabel;
  const draftPaceLabel =
    resolvePublicPaceLabel(draft.settings, draft.rounds.length || draft.formation.rounds.length) ??
    lobbyPaceLabel;
  const activeMinPace = isFormationVeto
    ? normalizePaceValue(draft.settings.paceFilter?.minPace)
    : getEffectiveMinPaceForRound(draft.settings.paceFilter, activeRoundIndex);
  const publicDraft: PublicActiveDraftSnapshot = {
    id: draft.id,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    status: draft.status,
    controlMode: draft.controlMode,
    isPaused: draft.isPaused,
    formationId: draft.formation.id,
    ...(serializedVeto ? { formationVeto: serializedVeto } : {}),
    ...(draftPoolLabel ? { poolLabel: draftPoolLabel } : {}),
    ...(draftPaceLabel ? { paceLabel: draftPaceLabel } : {}),
    ...(activeMinPace !== null ? { activeMinPace } : {}),
    currentRoundIndex: draft.currentRoundIndex,
    currentStepIndex: draft.currentStepIndex,
    currentTurn: isFormationVeto ? null : draft.currentTurn ? { ...draft.currentTurn } : null,
    actingSide: access?.actingSide ?? turnSide,
    forcedOpponentPickReason: access?.forcedOpponentPickReason ?? null,
    turnEndsAt,
    pausedRemainingMs,
    rounds: serializedRounds,
    players: {
      RED: serializePlayerForSnapshot(draft.players.RED, redRemaining, activeRoundCardIds),
      BLUE: serializePlayerForSnapshot(draft.players.BLUE, blueRemaining, activeRoundCardIds),
    },
    pendingSlotSelection: draft.pendingSlotSelection
      ? {
          ...draft.pendingSlotSelection,
          eligibleSlotIds: [...draft.pendingSlotSelection.eligibleSlotIds],
        }
      : null,
    timeoutDebuff: draft.timeoutDebuff ? { ...draft.timeoutDebuff } : null,
    remotePandoraAvailable: Boolean(
      !isFormationVeto && draft.currentTurn && canOpenPandora(draft, draft.currentTurn.side).allowed,
    ),
    // Храним только последние 5 записей лога для компактности и детекции новых событий
    actionLog: draft.actionLog.slice(-5).map((entry) => ({ ...entry })),
  };

  return {
    version: 1,
    roomId,
    ...buildIdField,
    phase,
    stateVersion,
    ...actionMetaFields,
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
  const hydratedPoolLabel =
    snapshot.draft?.poolLabel ??
    snapshot.lobby?.poolLabel ??
    snapshot.lobby?.settings?.poolLabel;
  const hydratedPaceFilter = snapshot.lobby?.settings?.paceFilter
    ? normalizePaceFilter(snapshot.lobby.settings.paceFilter)
    : typeof snapshot.draft?.activeMinPace === 'number'
      ? { minPace: normalizePaceValue(snapshot.draft.activeMinPace) }
      : undefined;
  const hydratedPaceLabel =
    snapshot.draft?.paceLabel ??
    snapshot.lobby?.paceLabel ??
    snapshot.lobby?.settings?.paceLabel ??
    (hydratedPaceFilter ? (formatPaceFilterBadge(hydratedPaceFilter) ?? undefined) : undefined);
  const safeSettings: DraftSettings = {
    ...DEFAULT_DRAFT_SETTINGS,
    ...(snapshot.lobby?.settings ?? {}),
    ...(hydratedPoolLabel ? { poolLabel: hydratedPoolLabel } : {}),
    ...(hydratedPaceFilter ? { paceFilter: hydratedPaceFilter } : {}),
    ...(hydratedPaceLabel ? { paceLabel: hydratedPaceLabel } : {}),
    appMode: 'ONLINE',
  };
  const safeFormationId: FormationId =
    snapshot.lobby?.formationId && snapshot.lobby.formationId in FORMATIONS
      ? snapshot.lobby.formationId
      : safeSettings.formationId in FORMATIONS
        ? safeSettings.formationId
        : '4-2-1-3';
  const safeParticipants = Array.isArray(snapshot.lobby?.participants)
    ? snapshot.lobby.participants
    : [];

  const lobby: LobbyState = {
    phase: snapshot.draft ? 'DRAFTING' : 'LOBBY',
    roomId: snapshot.roomId || undefined,
    hostBuildId: snapshot.hostBuildId,
    roomPin: '',
    spectatorCount: Math.max(0, Math.floor(snapshot.spectatorCount ?? 0)),
    transportMode: 'CLOUD',
    port: 0,
    appMode: 'ONLINE',
    controlMode: snapshot.lobby?.controlMode ?? safeSettings.initialControlMode,
    formationId: safeFormationId,
    hostSide: snapshot.lobby?.hostSide === 'BLUE' ? 'BLUE' : 'RED',
    hostName: snapshot.lobby?.hostName || safeSettings.redName,
    guestName: snapshot.lobby?.guestName ?? null,
    participants: safeParticipants.map((p) => ({
      clientId: p.role === 'HOST' ? 'cloud-host' : 'cloud-guest',
      socketId: '',
      name: p.name || (p.role === 'HOST' ? 'Хост' : 'Соперник'),
      role: p.role,
      side: p.side === 'BLUE' ? 'BLUE' : 'RED',
      ready: Boolean(p.ready),
      connected: Boolean(p.connected),
      connectedAt: '',
    })),
    addresses: [],
    primaryLanUrl: '',
    tunnel: {
      status: 'IDLE',
      downloadUrl: '',
      recommendedDir: '',
    },
    settings: safeSettings,
  };

  if (!snapshot.draft) {
    return {
      lobby,
      draft: null,
      serverTime: snapshot.hostNow ?? localNow,
    };
  }

  const d = snapshot.draft;
  const mainFormation = FORMATIONS[d.formationId] ?? FORMATIONS[safeFormationId] ?? FORMATIONS['4-2-1-3'];
  const pausedRemainingMs: Record<PlayerSide, number> = {
    RED: d.pausedRemainingMs?.RED ?? d.players?.RED?.timeRemainingMs ?? 0,
    BLUE: d.pausedRemainingMs?.BLUE ?? d.players?.BLUE?.timeRemainingMs ?? 0,
  };

  const hydrateCard = (card: DraftCard): DraftCard => {
    if (card.specialImageIsDynamic && !card.sourceImageUrl) {
      const baseId = isNumericId(card.basePlayerId);
      if (baseId) {
        return { ...card, sourceImageUrl: buildEaPortraitUrl(baseId) };
      }
    }
    return card;
  };

  const rawRounds = Array.isArray(d.rounds) ? d.rounds : [];
  const rounds: DraftRoundState[] = rawRounds.map((r, idx) => ({
    roundNumber: r.roundNumber ?? idx + 1,
    title: r.title ?? `Раунд ${idx + 1}`,
    slotIds: Array.isArray(r.slotIds) ? [...r.slotIds] : [],
    slotIdsBySide: r.slotIdsBySide
      ? {
          RED: Array.isArray(r.slotIdsBySide.RED) ? [...r.slotIdsBySide.RED] : [],
          BLUE: Array.isArray(r.slotIdsBySide.BLUE) ? [...r.slotIdsBySide.BLUE] : [],
        }
      : undefined,
    positions: Array.isArray(r.positions) ? [...r.positions] : [],
    requireGkFirstPick: Boolean(r.requireGkFirstPick),
    cards: Array.isArray(r.cards) ? r.cards.map(hydrateCard) : [],
    bannedCardIds: Array.isArray(r.bannedCardIds) ? [...r.bannedCardIds] : [],
    pickedCardIds: r.pickedCardIds ? { ...r.pickedCardIds } : {},
    turnTape: Array.isArray(r.turnTape) ? [...r.turnTape] : [],
  }));

  const roundCardsById = new Map<string, DraftCard>();
  for (const round of rounds) {
    for (const card of round.cards) {
      roundCardsById.set(card.id, card);
    }
  }

  const hydratePlayer = (p: PublicPlayerSnapshot | undefined, fallbackSide: PlayerSide): PlayerDraftState => {
    const side = p?.side ?? fallbackSide;
    const formation = (p?.formationId ? FORMATIONS[p.formationId] : undefined) ?? mainFormation;
    const isActiveRunning =
      d.status === 'IN_PROGRESS' &&
      !d.isPaused &&
      d.currentTurn?.side === side &&
      typeof d.turnEndsAt === 'number';
    const liveMs = isActiveRunning
      ? Math.max(0, Math.round(d.turnEndsAt! - (localNow + clockOffsetMs)))
      : Math.max(0, Math.round(pausedRemainingMs[side] ?? p?.timeRemainingMs ?? 0));

    const slots: Record<string, DraftCard | null> = {};
    for (const slot of formation.slots) {
      const directCard = p?.slots?.[slot.slotId];
      const refCardId = p?.slotCardIds?.[slot.slotId];
      const resolved = directCard
        ? hydrateCard(directCard)
        : refCardId
          ? (roundCardsById.get(refCardId) ?? null)
          : null;
      slots[slot.slotId] = resolved;
    }
    if (p?.slots) {
      for (const [slotId, card] of Object.entries(p.slots)) {
        if (!(slotId in slots) && card) {
          slots[slotId] = hydrateCard(card);
        }
      }
    }
    if (p?.slotCardIds) {
      for (const [slotId, refCardId] of Object.entries(p.slotCardIds)) {
        if (!(slotId in slots) && refCardId) {
          slots[slotId] = roundCardsById.get(refCardId) ?? null;
        }
      }
    }

    const pandoraUsed = Boolean(p?.pandoraUsed);
    const pandoraCard = pandoraUsed && p?.pandoraCard ? hydrateCard(p.pandoraCard) : null;
    const manualSlotArrangement = Boolean(p?.manualSlotArrangement);
    const pandoraAlreadyInSlots = Boolean(
      pandoraCard && Object.values(slots).some((c) => c?.id === pandoraCard.id),
    );
    const hydratedBenchCard = manualSlotArrangement
      ? p?.benchedCard
        ? hydrateCard(p.benchedCard)
        : p?.benchedCardId
          ? (roundCardsById.get(p.benchedCardId) ?? null)
          : pandoraAlreadyInSlots
            ? null
            : pandoraCard
      : null;

    const basePlayer: PlayerDraftState = {
      side,
      name: p?.name || (side === 'RED' ? safeSettings.redName : safeSettings.blueName),
      startingBudget: p?.startingBudget ?? safeSettings.startingBudget,
      budget: p?.budget ?? safeSettings.startingBudget,
      formation,
      timeRemainingMs: liveMs,
      slots,
      pandoraUsed,
      pandoraCard,
      pandoraOutcome: pandoraUsed ? (p?.pandoraOutcome ?? null) : null,
      manualSlotArrangement,
      benchedCard: hydratedBenchCard,
      optimalSquad: p?.optimalSquad ?? computePlayerSquadChemistry({
        formation,
        slots,
        pandoraCard,
        benchedCard: hydratedBenchCard,
        manualSlotArrangement,
      }),
    };

    // Если оптимальный состав не передан по сети (компактный формат < 50 КБ) — пересчитываем локально строго по слотам
    if (!p?.optimalSquad) {
      basePlayer.optimalSquad = computePlayerSquadChemistry(basePlayer);
    }

    return basePlayer;
  };

  const safeRoundIndex =
    rounds.length > 0
      ? Math.max(0, Math.min(d.currentRoundIndex ?? 0, rounds.length - 1))
      : 0;

  const hydratedVeto: FormationVetoState | null =
    d.formationVeto && Array.isArray(d.formationVeto.pool)
      ? {
          pool: d.formationVeto.pool.filter(
            (id): id is FormationId => typeof id === 'string' && Object.hasOwn(FORMATIONS, id),
          ),
          bans: Array.isArray(d.formationVeto.bans)
            ? d.formationVeto.bans
                .filter(
                  (b) =>
                    b &&
                    typeof b.formationId === 'string' &&
                    Object.hasOwn(FORMATIONS, b.formationId) &&
                    (b.by === 'RED' || b.by === 'BLUE'),
                )
                .map((b) => ({ formationId: b.formationId, by: b.by }))
            : [],
          currentTurnSide: d.formationVeto.currentTurnSide === 'BLUE' ? 'BLUE' : 'RED',
          selectedFormationId:
            d.formationVeto.selectedFormationId && Object.hasOwn(FORMATIONS, d.formationVeto.selectedFormationId)
              ? d.formationVeto.selectedFormationId
              : null,
          completedAtMs:
            typeof d.formationVeto.completedAtMs === 'number'
              ? d.formationVeto.completedAtMs
              : null,
        }
      : null;

  const draft: DraftState = {
    id: d.id || 'cloud-draft',
    createdAt: d.createdAt || new Date(snapshot.hostNow ?? localNow).toISOString(),
    updatedAt: d.updatedAt || new Date(snapshot.hostNow ?? localNow).toISOString(),
    status:
      d.status === 'FINISHED'
        ? 'FINISHED'
        : d.status === 'FORMATION_VETO'
          ? 'FORMATION_VETO'
          : 'IN_PROGRESS',
    settings: safeSettings,
    controlMode: d.controlMode ?? lobby.controlMode,
    isPaused: Boolean(d.isPaused),
    canUndo: false,
    canRedo: false,
    hostNotice: snapshot.lastEventToast
      ? { message: snapshot.lastEventToast.message, at: snapshot.lastEventToast.at }
      : undefined,
    formation: mainFormation,
    formationVeto: hydratedVeto,
    rounds,
    currentRoundIndex: safeRoundIndex,
    currentStepIndex: Math.max(0, d.currentStepIndex ?? 0),
    currentTurn: d.currentTurn ?? null,
    players: {
      RED: hydratePlayer(d.players?.RED, 'RED'),
      BLUE: hydratePlayer(d.players?.BLUE, 'BLUE'),
    },
    pendingSlotSelection: d.pendingSlotSelection ?? null,
    timeoutDebuff: d.timeoutDebuff ?? null,
    pandoraPool: { good: [], weak: [] },
    remotePandoraAvailable: Boolean(d.remotePandoraAvailable),
    usedPandoraCardIds: [],
    rngState: 1,
    actionLog: Array.isArray(d.actionLog) ? [...d.actionLog] : [],
    turnEndsAt: typeof d.turnEndsAt === 'number' ? d.turnEndsAt : null,
    pausedRemainingMs,
    stateVersion: snapshot.stateVersion ?? 1,
    history: [],
    future: [],
  };

  return {
    lobby,
    draft,
    serverTime: snapshot.hostNow ?? localNow,
  };
}
