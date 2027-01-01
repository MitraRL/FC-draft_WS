import { BALANCED_GRADING, normalizeGgTierGrading } from './ggTierGrading';
import {
  DEFAULT_LEAGUE_FILTER,
  formatLeaguePoolLabel,
  isLeagueFilterActive,
  matchesLeagueFilter,
  normalizeLeagueFilter,
} from './leagueFilter';
import {
  DEFAULT_PACE_FILTER,
  formatPaceFilterBadge,
  getEffectiveMinPaceForRound,
  isPaceFilterActive,
  matchesPaceFilter,
  normalizePaceFilter,
  normalizePaceValue,
} from './paceFilter';
import { getCardEffectiveGgr, stampCardEffectiveGgr } from './positionalGgr';
import { sortRoundCardsByTierGoalkeepersFirst } from '../cardOrder';
import { generateDraftPack } from '../data/mockCards';
import {
  FORMATION_LIST,
  FORMATIONS,
  getDefaultVetoPoolSize,
  normalizeVetoPoolSize,
  resolveFormation,
} from '../formations';
import type {
  ActionActor,
  ActiveTimeoutDebuff,
  DraftAction,
  DraftActionResult,
  DraftCard,
  DraftErrorCode,
  DraftLogEntry,
  DraftPackFilters,
  DraftRoundState,
  DraftSettings,
  DraftState,
  DraftStateSnapshot,
  FormationId,
  FormationPreset,
  FormationSelectionMode,
  FormationSlot,
  FormationVetoState,
  GeneratedDraftPack,
  PlayerDraftState,
  PlayerSide,
  RoundDefinition,
  TimeoutDebuffMode,
  TurnStep,
  VetoFirstBanRule,
} from '../types';
import {
  evaluateSlottedSquadChemistry,
  findOptimalSquadChemistry,
  isCardInSlotPosition,
} from './chemistryEngine';
import { isMarketEligibleCard } from '../marketEligibility';

/** Настройки драфта по умолчанию */
export const DEFAULT_DRAFT_SETTINGS: DraftSettings = {
  autoSyncFutggR2: true,
  showGgRating: true,
  tierCriteria: 'GG_RATING',
  ggTierGrading: BALANCED_GRADING,
  excludeUntradeableCards: true,
  leagueFilter: DEFAULT_LEAGUE_FILTER,
  poolLabel: 'Все лиги',
  paceFilter: DEFAULT_PACE_FILTER,
  paceLabel: undefined,
  formationId: '4-2-1-3',
  formationSelectionMode: 'fixed',
  formationVetoPoolSize: getDefaultVetoPoolSize(),
  formationVetoFirstBan: 'RANDOM',
  useIndividualFormations: false,
  redFormationId: '4-2-1-3',
  blueFormationId: '4-2-1-3',
  startingBudget: 100,
  redStartingBudget: undefined,
  blueStartingBudget: undefined,
  redStageBonus: false,
  blueStageBonus: false,
  pandoraCost: 7,
  pandoraGoodChance: 0.45,
  lockPandoraOnTimeout: true,
  initialTimerSeconds: 600,
  timeoutDebuffMode: 'only_cost_1',
  firstTurnSide: 'RED',
  roundStarterRule: 'ALTERNATE',
  appMode: 'ONLINE',
  initialControlMode: 'PLAYERS',
  redName: 'Красный',
  blueName: 'Синий',
};

/** Бонус очков за победу в предыдущей стадии */
export const STAGE_WIN_BONUS_PTS = 7;

/** Длительность синхронной заглушки (интро-экрана) перед 1-м раундом и между раундами (мс) */
export const ROUND_INTRO_MS = 6500;

/** Возвращает фактическую длительность интро-заглушки раунда из настроек (по умолчанию 6500 мс) */
export function resolveRoundIntroDurationMs(settings?: Partial<DraftSettings> | null): number {
  const raw = settings?.roundIntroMs;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.round(raw);
  }
  return ROUND_INTRO_MS;
}

/** Проверяет, активен ли сейчас синхронный интро-экран раунда (доска скрыта, таймер на паузе) */
export function isRoundIntroActive(
  state: Pick<DraftState, 'status' | 'roundIntroUntil'> | null | undefined,
  nowMs = Date.now(),
): boolean {
  return Boolean(
    state &&
      state.status === 'IN_PROGRESS' &&
      typeof state.roundIntroUntil === 'number' &&
      Number.isFinite(state.roundIntroUntil) &&
      nowMs < state.roundIntroUntil,
  );
}

/** Минимальная стоимость одного платного пика в очках бюджета (1 PT) */
export const MIN_PICK_COST = 1;

/** Противоположная сторона игрока */
export function getOppositeSide(side: PlayerSide): PlayerSide {
  return side === 'RED' ? 'BLUE' : 'RED';
}

/** Вычисляет итоговый стартовый бюджет стороны с учётом гандикапа и бонуса +7 PTS */
export function resolvePlayerStartingBudget(settings: DraftSettings, side: PlayerSide): number {
  const base =
    side === 'RED'
      ? (settings.redStartingBudget ?? settings.startingBudget)
      : (settings.blueStartingBudget ?? settings.startingBudget);
  const bonus =
    side === 'RED'
      ? settings.redStageBonus
        ? STAGE_WIN_BONUS_PTS
        : 0
      : settings.blueStageBonus
        ? STAGE_WIN_BONUS_PTS
        : 0;
  return Math.max(11, Math.round(base + bonus));
}

/**
 * Нормализует поля тактической схемы в настройках, защищая от залипания старого
 * `useIndividualFormations: true` со старыми `redFormationId/blueFormationId`
 * при явном выборе общей схемы в лобби или на стартовом экране.
 */
export function normalizeDraftFormationSettings(
  settings: DraftSettings,
  explicitFormationId?: FormationId,
): DraftSettings {
  const safeMain: FormationId =
    explicitFormationId && explicitFormationId in FORMATIONS
      ? explicitFormationId
      : settings.formationId in FORMATIONS
        ? settings.formationId
        : DEFAULT_DRAFT_SETTINGS.formationId;

  const safeRed: FormationId =
    settings.redFormationId && settings.redFormationId in FORMATIONS
      ? settings.redFormationId
      : safeMain;
  const safeBlue: FormationId =
    settings.blueFormationId && settings.blueFormationId in FORMATIONS
      ? settings.blueFormationId
      : safeMain;

  const safeSelectionMode: FormationSelectionMode =
    settings.formationSelectionMode === 'veto' ? 'veto' : 'fixed';
  const safeVetoPoolSize = normalizeVetoPoolSize(settings.formationVetoPoolSize);
  const safeVetoFirstBan: VetoFirstBanRule =
    settings.formationVetoFirstBan === 'RED' ||
    settings.formationVetoFirstBan === 'BLUE' ||
    settings.formationVetoFirstBan === 'RANDOM'
      ? settings.formationVetoFirstBan
      : 'RANDOM';

  const normalizedLeagueFilter = normalizeLeagueFilter(settings.leagueFilter);
  const resolvedPoolLabel =
    settings.poolLabel && settings.poolLabel.trim().length > 0
      ? settings.poolLabel.trim()
      : formatLeaguePoolLabel(normalizedLeagueFilter);

  const vetoNormalized = {
    formationSelectionMode: safeSelectionMode,
    formationVetoPoolSize: safeVetoPoolSize,
    formationVetoFirstBan: safeVetoFirstBan,
    leagueFilter: normalizedLeagueFilter,
    poolLabel: resolvedPoolLabel,
  };

  if (safeSelectionMode === 'veto') {
    return {
      ...settings,
      ...vetoNormalized,
      formationId: safeMain,
      useIndividualFormations: false,
      redFormationId: safeMain,
      blueFormationId: safeMain,
    };
  }

  if (explicitFormationId) {
    // Сохраняем раздельные схемы только если пользователь реально задал разные схемы для Красного и Синего
    // и не менял основную схему на другую
    const keepDistinctIndividual = Boolean(
      settings.useIndividualFormations &&
        safeRed === safeMain &&
        safeBlue !== safeMain,
    );
    if (keepDistinctIndividual) {
      return {
        ...settings,
        ...vetoNormalized,
        formationId: safeMain,
        useIndividualFormations: true,
        redFormationId: safeRed,
        blueFormationId: safeBlue,
      };
    }
    return {
      ...settings,
      ...vetoNormalized,
      formationId: safeMain,
      useIndividualFormations: false,
      redFormationId: safeMain,
      blueFormationId: safeMain,
    };
  }

  // Защита: если в старых настройках сохранилось useIndividualFormations: true с двумя одинаковыми
  // устаревшими схемами (например 4-2-1-3 / 4-2-1-3), а formationId изменили на другую схему —
  // применяем выбранный formationId для обеих сторон.
  if (settings.useIndividualFormations) {
    if (safeRed === safeBlue) {
      return {
        ...settings,
        ...vetoNormalized,
        formationId: safeMain,
        useIndividualFormations: false,
        redFormationId: safeMain,
        blueFormationId: safeMain,
      };
    }
    return {
      ...settings,
      ...vetoNormalized,
      formationId: safeRed,
      useIndividualFormations: true,
      redFormationId: safeRed,
      blueFormationId: safeBlue,
    };
  }

  return {
    ...settings,
    ...vetoNormalized,
    formationId: safeMain,
    useIndividualFormations: false,
    redFormationId: safeMain,
    blueFormationId: safeMain,
  };
}

/** Определяет тактическую схему для указанной стороны */
export function resolvePlayerFormation(
  settings: DraftSettings,
  side: PlayerSide,
): FormationPreset {
  const normalized = normalizeDraftFormationSettings(settings);
  if (normalized.useIndividualFormations) {
    const id =
      side === 'RED'
        ? (normalized.redFormationId ?? normalized.formationId)
        : (normalized.blueFormationId ?? normalized.formationId);
    return resolveFormation(id);
  }
  return resolveFormation(normalized.formationId);
}

/** Детерминированный шаг ГПСЧ (Mulberry32) для чистоты редюсера */
function nextDeterministicRandom(rngState: number): { value: number; nextState: number } {
  const nextState = (rngState + 0x6d2b79f5) >>> 0;
  let t = Math.imul(nextState ^ (nextState >>> 15), 1 | nextState);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextState };
}

/**
 * Формирует ленту ходов для одного раунда по утверждённой системе пиков и банов:
 * - 2 пика (10 ходов): A:BAN, B:BAN, A:BAN, B:BAN, B:PICK, A:PICK, B:BAN, A:BAN, A:PICK, B:PICK
 * - 3 пика (12 ходов): A:BAN, B:BAN, A:BAN, B:BAN, B:PICK, A:PICK, B:BAN, A:BAN, A:PICK, B:PICK, A:PICK, B:PICK
 * - 4 пика (14 ходов): A:BAN, B:BAN, A:BAN, B:BAN, B:PICK, A:PICK, B:BAN, A:BAN, A:PICK, B:PICK, A:PICK, B:PICK, A:PICK, B:PICK
 * В каждом раунде ровно 3 бана на сторону (2 до первых пиков + 1 в середине).
 */
export function buildRoundTurnTape(
  roundIndex: number,
  roundDef: Pick<RoundDefinition, 'slotIds' | 'requireGkFirstPick'>,
  roundStarter: PlayerSide,
): TurnStep[] {
  const first = roundStarter;
  const second = getOppositeSide(roundStarter);
  const slotsPerPlayer = roundDef.slotIds.length;
  const steps: TurnStep[] = [];

  const pushStep = (
    type: TurnStep['type'],
    phase: TurnStep['phase'],
    side: PlayerSide,
    requiredPosition?: TurnStep['requiredPosition'],
  ) => {
    steps.push({
      roundIndex,
      stepIndex: steps.length,
      type,
      phase,
      side,
      requiredPosition,
    });
  };

  // Фаза 1: 2+2 стартовых бана (A, B, A, B)
  pushStep('BAN', 'BAN_PHASE_1', first);
  pushStep('BAN', 'BAN_PHASE_1', second);
  pushStep('BAN', 'BAN_PHASE_1', first);
  pushStep('BAN', 'BAN_PHASE_1', second);

  // Фаза 2: 1+1 первых пиков (B, затем A; в раунде 1 первый пик строго вратарь GK)
  const firstPickReq = roundDef.requireGkFirstPick ? 'GK' : undefined;
  pushStep('PICK', 'PICK_PHASE_1', second, firstPickReq);
  pushStep('PICK', 'PICK_PHASE_1', first, firstPickReq);

  // Фаза 3: 1+1 промежуточный бан (B, затем A)
  pushStep('BAN', 'BAN_PHASE_2', second);
  pushStep('BAN', 'BAN_PHASE_2', first);

  // Фаза 4: оставшиеся пики раунда (A, затем B для каждого оставшегося пика)
  const remainingPicksPerPlayer = Math.max(0, slotsPerPlayer - 1);
  for (let p = 0; p < remainingPicksPerPlayer; p += 1) {
    pushStep('PICK', 'PICK_PHASE_2', first);
    pushStep('PICK', 'PICK_PHASE_2', second);
  }

  return steps;
}

/** Возвращает все уникальные карточки игрока (основные слоты + запасной/12-й игрок из Ящика Пандоры) */
export function getPlayerAllCards(player: PlayerDraftState): DraftCard[] {
  const cards: DraftCard[] = [];
  const seenIds = new Set<string>();
  const pushUnique = (card: DraftCard | null | undefined) => {
    if (card && !seenIds.has(card.id)) {
      seenIds.add(card.id);
      cards.push(card);
    }
  };
  for (const card of Object.values(player.slots)) {
    pushUnique(card);
  }
  pushUnique(player.benchedCard);
  pushUnique(player.pandoraCard);
  return cards;
}

/** Количество незаполненных основных слотов (из 11) */
export function getRemainingEmptySlotsCount(
  player: PlayerDraftState,
  formation?: FormationPreset,
): number {
  const targetFormation = formation ?? player.formation;
  let empty = 0;
  for (const slot of targetFormation.slots) {
    if (!player.slots[slot.slotId]) {
      empty += 1;
    }
  }
  return empty;
}

/**
 * Максимально допустимая цена карты на пик с учётом анти-софтлока бюджета и таймера 00:00:
 * - анти-софтлок: currentPts - (remainingEmptySlots - 1)
 * - таймер 00:00: блокируются все тиры кроме 1 PT
 */
export function getMaxPickCost(player: PlayerDraftState, formation?: FormationPreset): number {
  const remainingEmpty = getRemainingEmptySlotsCount(player, formation ?? player.formation);
  if (remainingEmpty <= 0) {
    return 0;
  }
  const budgetCap = Math.max(0, player.budget - (remainingEmpty - 1));
  if (player.timeRemainingMs <= 0) {
    return Math.min(budgetCap, 1);
  }
  return budgetCap;
}

/** Проверяет наличие дубликата по basePlayerId во всём составе (включая 12-го игрока Пандоры) */
export function hasDuplicateBasePlayer(player: PlayerDraftState, basePlayerId: string): boolean {
  for (const card of Object.values(player.slots)) {
    if (card && card.basePlayerId === basePlayerId) {
      return true;
    }
  }
  if (player.benchedCard && player.benchedCard.basePlayerId === basePlayerId) {
    return true;
  }
  if (player.pandoraCard && player.pandoraCard.basePlayerId === basePlayerId) {
    return true;
  }
  return false;
}

/**
 * Единая точка расчёта сыгранности игрока (используется и на хосте, и в publicSnapshot на клиенте/зрителе):
 * - при <= 11 картах или после ручной перестановки (`manualSlotArrangement`) считает строго по фактическим
 *   `player.slots` на поле без скрытой перетасовки (игрок вне `slot.position` получает 0/3 и 0 линков);
 * - при 12 картах (все 11 основных слотов + Пандора) и без ручной перестановки автоматически выбирает
 *   лучшие 11 из 12 по правилам EA FC 27 (химия -> макс. в позиции -> сумма OVR).
 */
export function computePlayerSquadChemistry(
  player: Pick<
    PlayerDraftState,
    'formation' | 'slots' | 'pandoraCard' | 'benchedCard' | 'manualSlotArrangement'
  >,
) {
  const filledMainSlots = player.formation.slots.reduce(
    (count, slot) => (player.slots[slot.slotId] ? count + 1 : count),
    0,
  );
  const allCardsCount = (() => {
    const seen = new Set<string>();
    for (const slot of player.formation.slots) {
      const c = player.slots[slot.slotId];
      if (c) seen.add(c.id);
    }
    if (player.benchedCard) seen.add(player.benchedCard.id);
    if (player.pandoraCard) seen.add(player.pandoraCard.id);
    return seen.size;
  })();

  if (
    !player.manualSlotArrangement &&
    filledMainSlots >= player.formation.slots.length &&
    allCardsCount > player.formation.slots.length
  ) {
    const uniqueAll: DraftCard[] = [];
    const seen = new Set<string>();
    for (const slot of player.formation.slots) {
      const c = player.slots[slot.slotId];
      if (c && !seen.has(c.id)) {
        seen.add(c.id);
        uniqueAll.push(c);
      }
    }
    if (player.benchedCard && !seen.has(player.benchedCard.id)) {
      seen.add(player.benchedCard.id);
      uniqueAll.push(player.benchedCard);
    }
    if (player.pandoraCard && !seen.has(player.pandoraCard.id)) {
      seen.add(player.pandoraCard.id);
      uniqueAll.push(player.pandoraCard);
    }
    return findOptimalSquadChemistry(uniqueAll, player.formation);
  }

  const benchCard = player.manualSlotArrangement
    ? (player.benchedCard ?? null)
    : (player.pandoraCard ?? null);
  return evaluateSlottedSquadChemistry(player.slots, player.formation, benchCard);
}

/** Пересчитывает состав и сыгранность игрока строго по фактическим слотам (или 11 из 12 до ручного свапа) */
function recomputePlayerOptimalSquad(player: PlayerDraftState): PlayerDraftState {
  const optimalSquad = computePlayerSquadChemistry(player);
  return {
    ...player,
    optimalSquad,
  };
}

/** Создаёт пустое состояние игрока */
function createInitialPlayerState(
  side: PlayerSide,
  name: string,
  formation: FormationPreset,
  settings: DraftSettings,
): PlayerDraftState {
  const slots: Record<string, DraftCard | null> = {};
  for (const slot of formation.slots) {
    slots[slot.slotId] = null;
  }
  const startingBudget = resolvePlayerStartingBudget(settings, side);

  return {
    side,
    name,
    startingBudget,
    budget: startingBudget,
    formation,
    timeRemainingMs: Math.max(0, Math.round(settings.initialTimerSeconds * 1000)),
    slots,
    pandoraUsed: false,
    pandoraCard: null,
    pandoraOutcome: null,
    manualSlotArrangement: false,
    benchedCard: null,
    optimalSquad: evaluateSlottedSquadChemistry(slots, formation, null),
  };
}

/** Распределяет 11 слотов схемы игрока по количеству пиков в раундах доски */
function partitionSlotsByRoundCounts(
  playerFormation: FormationPreset,
  roundPickCounts: readonly number[],
): string[][] {
  const result: string[][] = [];
  let cursor = 0;
  for (const count of roundPickCounts) {
    const slice = playerFormation.slots.slice(cursor, cursor + count).map((s) => s.slotId);
    cursor += count;
    result.push(slice);
  }
  return result;
}

export interface CreateDraftOptions {
  settings?: Partial<DraftSettings>;
  pack?: GeneratedDraftPack;
  filters?: DraftPackFilters;
  sourceCards?: readonly DraftCard[];
  id?: string;
  seed?: number;
  now?: string;
}

export interface ApplyDraftActionOptions {
  sourceCards?: readonly DraftCard[];
  packFilters?: DraftPackFilters;
  pregeneratedPack?: GeneratedDraftPack;
}

/** Собирает случайный пул из N уникальных схем (строго нечётное число >= 3) без дубликатов */
export function buildFormationVetoState(
  settings: DraftSettings,
  initialRngState: number,
): { veto: FormationVetoState; rngState: number } {
  let rngState = initialRngState >>> 0;
  const allIds: FormationId[] = FORMATION_LIST.map((f) => f.id);
  const shuffled = [...allIds];
  for (let i = shuffled.length - 1; i > 0; i -= 1) {
    const roll = nextDeterministicRandom(rngState);
    rngState = roll.nextState;
    const j = Math.floor(roll.value * (i + 1));
    const tmp = shuffled[i]!;
    shuffled[i] = shuffled[j]!;
    shuffled[j] = tmp;
  }

  const poolSize = normalizeVetoPoolSize(settings.formationVetoPoolSize, allIds.length);
  const pool = shuffled.slice(0, poolSize);

  const firstRule: VetoFirstBanRule = settings.formationVetoFirstBan ?? 'RANDOM';
  let currentTurnSide: PlayerSide;
  if (firstRule === 'RED') {
    currentTurnSide = 'RED';
  } else if (firstRule === 'BLUE') {
    currentTurnSide = 'BLUE';
  } else {
    const coin = nextDeterministicRandom(rngState);
    rngState = coin.nextState;
    currentTurnSide = coin.value < 0.5 ? 'RED' : 'BLUE';
  }

  return {
    veto: {
      pool,
      bans: [],
      currentTurnSide,
      selectedFormationId: null,
      completedAtMs: null,
    },
    rngState,
  };
}

/** Строит раунды, ленты ходов, 11 слотов обоих составов и пул Пандоры под выбранную схему */
function initializeDraftRoundsForFormation(params: {
  formation: FormationPreset;
  redFormation: FormationPreset;
  blueFormation: FormationPreset;
  settings: DraftSettings;
  rngState: number;
  pack?: GeneratedDraftPack;
  filters?: DraftPackFilters;
  sourceCards?: readonly DraftCard[];
}): {
  rounds: DraftRoundState[];
  players: Record<PlayerSide, PlayerDraftState>;
  pandoraPool: { good: DraftCard[]; weak: DraftCard[] };
  firstTurn: TurnStep | null;
  rngState: number;
} {
  const { formation, redFormation, blueFormation, settings, pack: inputPack, filters, sourceCards } = params;
  let rngState = params.rngState >>> 0;

  const activeLeagueFilter = filters?.leagueFilter ?? settings.leagueFilter;
  const activePaceFilter = filters?.paceFilter ?? settings.paceFilter;
  const packMatchesLeagueFilter = (candidatePack: GeneratedDraftPack): boolean => {
    if (!isLeagueFilterActive(activeLeagueFilter)) return true;
    const selectedSet = new Set<number>(activeLeagueFilter!.selectedLeagueIds);
    for (const round of candidatePack.rounds) {
      for (const card of round.cards) {
        if (!matchesLeagueFilter(card, activeLeagueFilter, selectedSet)) return false;
      }
    }
    for (const card of [...candidatePack.pandoraPool.good, ...candidatePack.pandoraPool.weak]) {
      if (!matchesLeagueFilter(card, activeLeagueFilter, selectedSet)) return false;
    }
    return true;
  };
  const packMatchesPaceFilter = (candidatePack: GeneratedDraftPack): boolean => {
    if (!isPaceFilterActive(activePaceFilter)) return true;
    for (let rIdx = 0; rIdx < candidatePack.rounds.length; rIdx += 1) {
      const roundMinPace = getEffectiveMinPaceForRound(activePaceFilter, rIdx);
      if (roundMinPace === null) continue;
      for (const card of candidatePack.rounds[rIdx]!.cards) {
        if (!matchesPaceFilter(card, roundMinPace)) return false;
      }
    }
    const pandoraMinPace = normalizePaceValue(activePaceFilter?.minPace);
    if (pandoraMinPace !== null) {
      for (const card of [...candidatePack.pandoraPool.good, ...candidatePack.pandoraPool.weak]) {
        if (!matchesPaceFilter(card, pandoraMinPace)) return false;
      }
    }
    return true;
  };
  const packMatchesFormation = Boolean(
    inputPack &&
      inputPack.formationId === formation.id &&
      inputPack.rounds.length === formation.rounds.length &&
      packMatchesLeagueFilter(inputPack) &&
      packMatchesPaceFilter(inputPack),
  );
  const pack =
    packMatchesFormation && inputPack
      ? inputPack
      : generateDraftPack(
          formation,
          {
            ...filters,
            ggTierGrading: settings.ggTierGrading,
            tierCriteria: filters?.tierCriteria ?? settings.tierCriteria,
            excludeUntradeableCards: settings.excludeUntradeableCards,
            leagueFilter: activeLeagueFilter,
            paceFilter: activePaceFilter,
            specialCardsSharePercent:
              filters?.specialCardsSharePercent ?? settings.specialCardsSharePercent,
            secondaryFormationId:
              settings.useIndividualFormations && blueFormation.id !== redFormation.id
                ? blueFormation.id
                : undefined,
            seed: rngState,
          },
          sourceCards,
        );

  const roundPickCounts = pack.rounds.map((r) => r.slotIds.length);
  const redSlotsByRound = partitionSlotsByRoundCounts(redFormation, roundPickCounts);
  const blueSlotsByRound = partitionSlotsByRoundCounts(blueFormation, roundPickCounts);
  const rule = settings.roundStarterRule ?? 'ALTERNATE';

  const rounds: DraftRoundState[] = pack.rounds.map((roundPack, roundIndex) => {
    let starter: PlayerSide;
    if (rule === 'ALWAYS_RED') {
      starter = 'RED';
    } else if (rule === 'ALWAYS_BLUE') {
      starter = 'BLUE';
    } else if (rule === 'RANDOM') {
      const roll = nextDeterministicRandom(rngState);
      rngState = roll.nextState;
      starter = roll.value < 0.5 ? 'RED' : 'BLUE';
    } else {
      starter =
        roundIndex % 2 === 0 ? settings.firstTurnSide : getOppositeSide(settings.firstTurnSide);
    }

    const turnTape = buildRoundTurnTape(
      roundIndex,
      { slotIds: roundPack.slotIds, requireGkFirstPick: roundPack.requireGkFirstPick },
      starter,
    );

    return {
      roundNumber: roundPack.roundNumber,
      title: roundPack.title,
      slotIds: [...roundPack.slotIds],
      slotIdsBySide: {
        RED: redSlotsByRound[roundIndex] ?? [...roundPack.slotIds],
        BLUE: blueSlotsByRound[roundIndex] ?? [...roundPack.slotIds],
      },
      positions: [...roundPack.positions],
      requireGkFirstPick: roundPack.requireGkFirstPick,
      cards: sortRoundCardsByTierGoalkeepersFirst(roundPack.cards),
      bannedCardIds: [],
      pickedCardIds: {},
      turnTape,
    };
  });

  return {
    rounds,
    players: {
      RED: createInitialPlayerState('RED', settings.redName, redFormation, settings),
      BLUE: createInitialPlayerState('BLUE', settings.blueName, blueFormation, settings),
    },
    pandoraPool: {
      good: [...pack.pandoraPool.good],
      weak: [...pack.pandoraPool.weak],
    },
    firstTurn: rounds[0]?.turnTape[0] ?? null,
    rngState,
  };
}

/** Создаёт начальное авторитарное состояние новой партии драфта */
export function createInitialDraftState(options: CreateDraftOptions = {}): DraftState {
  const normalizedLeagueFilter = normalizeLeagueFilter(
    options.settings?.leagueFilter ?? options.filters?.leagueFilter,
    options.sourceCards,
  );
  const normalizedPaceFilter = normalizePaceFilter(
    options.settings?.paceFilter ?? options.filters?.paceFilter,
  );
  const resolvedPaceLabel =
    options.settings?.paceLabel ?? (formatPaceFilterBadge(normalizedPaceFilter) ?? undefined);
  const settings: DraftSettings = normalizeDraftFormationSettings({
    ...DEFAULT_DRAFT_SETTINGS,
    ...options.settings,
    ggTierGrading: normalizeGgTierGrading(options.settings?.ggTierGrading ?? options.filters?.ggTierGrading),
    leagueFilter: normalizedLeagueFilter,
    poolLabel: options.settings?.poolLabel ?? formatLeaguePoolLabel(normalizedLeagueFilter),
    paceFilter: normalizedPaceFilter,
    paceLabel: resolvedPaceLabel,
  });

  const seed = options.seed ?? options.filters?.seed ?? Math.floor(Math.random() * 0x100000000);
  const now = options.now ?? new Date().toISOString();
  const parsedCreatedAtMs = Date.parse(now);
  const createdAtMs = Number.isFinite(parsedCreatedAtMs) ? parsedCreatedAtMs : Date.now();

  // Предматчевая фаза «Бан схем (Вето)»: таймеры не идут, раунды генерируются после определения победившей схемы
  if (settings.formationSelectionMode === 'veto') {
    const { veto, rngState } = buildFormationVetoState(settings, seed >>> 0);
    const placeholderFormation = resolveFormation(veto.pool[0] ?? settings.formationId);
    return {
      id: options.id ?? `draft-${seed}`,
      createdAt: now,
      updatedAt: now,
      status: 'FORMATION_VETO',
      settings,
      controlMode: settings.initialControlMode,
      isPaused: false,
      clockAtMs: null,
      roundIntroUntil: null,
      formation: placeholderFormation,
      formationVeto: veto,
      rounds: [],
      currentRoundIndex: 0,
      currentStepIndex: 0,
      currentTurn: null,
      pendingSlotSelection: null,
      players: {
        RED: createInitialPlayerState('RED', settings.redName, placeholderFormation, settings),
        BLUE: createInitialPlayerState('BLUE', settings.blueName, placeholderFormation, settings),
      },
      pandoraPool: { good: [], weak: [] },
      usedPandoraCardIds: [],
      rngState,
      actionLog: [],
      timeoutDebuff: null,
      history: [],
      future: [],
    };
  }

  const redFormation = resolvePlayerFormation(settings, 'RED');
  const blueFormation = resolvePlayerFormation(settings, 'BLUE');
  // Основная схема доски (для структуры раундов) — общая или схема Красного
  const formation = settings.useIndividualFormations
    ? redFormation
    : resolveFormation(settings.formationId);

  const initialized = initializeDraftRoundsForFormation({
    formation,
    redFormation,
    blueFormation,
    settings,
    rngState: seed >>> 0,
    pack: options.pack,
    filters: options.filters,
    sourceCards: options.sourceCards,
  });

  const introMs = initialized.firstTurn ? resolveRoundIntroDurationMs(settings) : 0;
  const roundIntroUntil = introMs > 0 ? createdAtMs + introMs : null;

  return {
    id: options.id ?? `draft-${seed}`,
    createdAt: now,
    updatedAt: now,
    status: initialized.firstTurn ? 'IN_PROGRESS' : 'FINISHED',
    settings,
    controlMode: settings.initialControlMode,
    isPaused: false,
    clockAtMs: roundIntroUntil !== null ? null : createdAtMs,
    roundIntroUntil,
    formation,
    formationVeto: null,
    rounds: initialized.rounds,
    currentRoundIndex: 0,
    currentStepIndex: 0,
    currentTurn: initialized.firstTurn,
    pendingSlotSelection: null,
    players: initialized.players,
    pandoraPool: initialized.pandoraPool,
    usedPandoraCardIds: [],
    rngState: initialized.rngState,
    actionLog: [],
    timeoutDebuff: null,
    history: [],
    future: [],
  };
}

/** Клонирование снимка состояния для Undo/Redo */
function clonePlayerState(player: PlayerDraftState): PlayerDraftState {
  return {
    ...player,
    slots: { ...player.slots },
    manualSlotArrangement: Boolean(player.manualSlotArrangement),
    benchedCard: player.benchedCard ?? null,
    optimalSquad: {
      ...player.optimalSquad,
      startingAssignments: player.optimalSquad.startingAssignments.map((item) => ({ ...item })),
    },
  };
}

function cloneRoundState(round: DraftRoundState): DraftRoundState {
  return {
    ...round,
    slotIds: [...round.slotIds],
    slotIdsBySide: round.slotIdsBySide
      ? {
          RED: [...round.slotIdsBySide.RED],
          BLUE: [...round.slotIdsBySide.BLUE],
        }
      : undefined,
    positions: [...round.positions],
    cards: [...round.cards],
    bannedCardIds: [...round.bannedCardIds],
    pickedCardIds: { ...round.pickedCardIds },
    turnTape: round.turnTape.map((step) => ({ ...step })),
  };
}

function cloneFormationVetoState(
  veto: FormationVetoState | null | undefined,
): FormationVetoState | null {
  if (!veto) return null;
  return {
    pool: [...veto.pool],
    bans: veto.bans.map((b) => ({ ...b })),
    currentTurnSide: veto.currentTurnSide,
    selectedFormationId: veto.selectedFormationId,
    completedAtMs: veto.completedAtMs ?? null,
  };
}

function createSnapshot(
  state: DraftState,
  actionLabel?: string,
  includeVetoStructuralFields = false,
): DraftStateSnapshot {
  const {
    status,
    rounds,
    currentRoundIndex,
    currentStepIndex,
    currentTurn,
    players,
    usedPandoraCardIds,
    rngState,
    actionLog,
    timeoutDebuff,
    formation,
    formationVeto,
    pandoraPool,
  } = state;
  const includeStructure = includeVetoStructuralFields || status === 'FORMATION_VETO';
  return structuredClone({
    status,
    formationVeto: cloneFormationVetoState(formationVeto),
    ...(includeStructure ? { formation, pandoraPool } : {}),
    rounds,
    currentRoundIndex,
    currentStepIndex,
    currentTurn,
    players,
    usedPandoraCardIds,
    rngState,
    actionLog,
    timeoutDebuff: timeoutDebuff ?? null,
    actionLabel,
  });
}

/** Проверка прав доступа на бан схемы в предматчевой фазе formation_veto */
export function canActorPerformVetoAction(
  state: DraftState,
  actor: ActionActor,
): { allowed: boolean; reason?: DraftErrorCode; message?: string } {
  if (state.status !== 'FORMATION_VETO' || !state.formationVeto) {
    return {
      allowed: false,
      reason: 'WRONG_TURN_PHASE',
      message: 'Сейчас не фаза бана схем.',
    };
  }
  if (state.formationVeto.selectedFormationId) {
    return {
      allowed: false,
      reason: 'VETO_ALREADY_COMPLETED',
      message: 'Схема матча уже определена.',
    };
  }
  if (state.isPaused) {
    return {
      allowed: false,
      reason: 'DRAFT_PAUSED',
      message: 'Драфт поставлен на паузу.',
    };
  }
  if (state.controlMode === 'HOST_ONLY') {
    if (!actor.isHost) {
      return {
        allowed: false,
        reason: 'UNAUTHORIZED_ACTION',
        message: 'Включён режим ведущего (HOST_ONLY): ходы выполняет только хост.',
      };
    }
    return { allowed: true };
  }
  if (actor.actorSide !== state.formationVeto.currentTurnSide) {
    return {
      allowed: false,
      reason: 'WRONG_TURN_SIDE',
      message: `Сейчас схему банит ${state.formationVeto.currentTurnSide === 'RED' ? 'Красный' : 'Синий'}.`,
    };
  }
  return { allowed: true };
}

/** Рассчитываем право выбора заново после каждого изменения доски, включая Undo/Redo. */
export function resolvePickAccess(state: DraftState) {
  const turn = state.currentTurn;
  if (state.status !== 'IN_PROGRESS' || turn?.type !== 'PICK') return null;
  const targetSide = turn.side;
  const remainingBudget = state.players[targetSide].budget;
  const round = state.rounds[state.currentRoundIndex]!;
  // Сначала проверяем состав и слот: недоступный ВРТ не должен скрывать нехватку PTS.
  const availableCards = round.cards.filter(card => isStructurallyPickable(state, round, card, targetSide));
  const minAvailableCost = availableCards.length ? Math.min(...availableCards.map(card => card.tierCost)) : null;
  const reserveCap = getMaxAllowedPickCost(state, targetSide);
  const forcedOpponentPickReason = minAvailableCost !== null && remainingBudget < minAvailableCost
    ? 'insufficient_budget' as const
    : state.timeoutDebuff?.type === 'opponent_picks' && state.timeoutDebuff.victimSide === targetSide
      ? 'timeout' as const
      : null;
  const actingSide = forcedOpponentPickReason ? getOppositeSide(targetSide) : targetSide;
  const maxAllowedPickCost = forcedOpponentPickReason === 'insufficient_budget'
    ? null
    : Math.max(reserveCap, minAvailableCost ?? 0);
  const debuff = state.timeoutDebuff;
  const onlyCostOne = debuff?.type === 'only_cost_1' && debuff.victimSide === targetSide ||
    !debuff && state.players[targetSide].timeRemainingMs <= 0 && (state.settings.timeoutDebuffMode ?? 'only_cost_1') === 'only_cost_1';
  const timeoutCap = onlyCostOne && maxAllowedPickCost !== null
    ? Math.max(debuff?.effectiveMaxCost ?? 1, minAvailableCost ?? 0)
    : null;
  return { targetSide, actingSide, remainingBudget, availableCards, minAvailableCost,
    maxAllowedPickCost, forcedOpponentPickReason, timeoutCap };
}

export function getEffectiveTurnChooserSide(state: DraftState): PlayerSide | null {
  return resolvePickAccess(state)?.actingSide ?? state.currentTurn?.side ?? null;
}

function fail(state: DraftState, error: DraftErrorCode, message: string): DraftActionResult {
  return { ok: false, error, message, state };
}

/** Проверка прав доступа на выполнение игрового хода */
export function canActorPerformTurnAction(
  state: DraftState,
  actor: ActionActor,
  nowMs = Date.now(),
): { allowed: boolean; reason?: DraftErrorCode; message?: string } {
  if (state.status !== 'IN_PROGRESS' || !state.currentTurn) {
    return {
      allowed: false,
      reason: 'DRAFT_FINISHED',
      message: 'Драфт уже завершён.',
    };
  }

  if (isRoundIntroActive(state, nowMs)) {
    return {
      allowed: false,
      reason: 'ROUND_INTRO_ACTIVE',
      message: 'Дождитесь открытия доски раунда.',
    };
  }

  if (state.isPaused) {
    return {
      allowed: false,
      reason: 'DRAFT_PAUSED',
      message: 'Драфт поставлен на паузу.',
    };
  }

  if (state.controlMode === 'HOST_ONLY') {
    if (!actor.isHost) {
      return {
        allowed: false,
        reason: 'UNAUTHORIZED_ACTION',
        message: 'Включён режим ведущего (HOST_ONLY): ходы выполняет только хост.',
      };
    }
    return { allowed: true };
  }

  const access = resolvePickAccess(state);
  const expectedChooserSide = access?.actingSide ?? state.currentTurn.side;
  if (actor.actorSide !== expectedChooserSide) {
    if (access?.forcedOpponentPickReason === 'insufficient_budget' && actor.actorSide === access.targetSide) {
      return { allowed: false, reason: 'WRONG_TURN_SIDE', message: 'Не хватает PTS: игрока для вас выбирает соперник.' };
    }
    if (
      state.timeoutDebuff?.type === 'opponent_picks' &&
      actor.actorSide === state.timeoutDebuff.victimSide
    ) {
      return {
        allowed: false,
        reason: 'WRONG_TURN_SIDE',
        message: 'Ваше время вышло: на этот ход игрока для вас выбирает соперник.',
      };
    }
    return {
      allowed: false,
      reason: 'WRONG_TURN_SIDE',
      message: `Сейчас ход стороны ${expectedChooserSide === 'RED' ? 'Красного' : 'Синего'}.`,
    };
  }

  return { allowed: true };
}

/** Получить незаполненные слоты активного раунда для конкретного игрока */
function getEmptySlotsForCurrentRound(state: DraftState, side: PlayerSide): FormationSlot[] {
  const currentRound = state.rounds[state.currentRoundIndex];
  if (!currentRound) {
    return [];
  }
  const player = state.players[side];
  const playerFormation = player.formation ?? state.formation;
  const slotMap = new Map<string, FormationSlot>(
    playerFormation.slots.map((slot) => [slot.slotId, slot]),
  );

  const targetSlotIds = currentRound.slotIdsBySide?.[side] ?? currentRound.slotIds;
  const empty: FormationSlot[] = [];
  for (const slotId of targetSlotIds) {
    if (!player.slots[slotId]) {
      const slot = slotMap.get(slotId);
      if (slot) {
        empty.push(slot);
      }
    }
  }
  return empty;
}

/** Сколько платных пиков останется у игрока ПОСЛЕ текущего хода (0 на финальном пике) */
export function getRemainingPicksAfterCurrent(
  state: Pick<DraftState, 'players'>,
  side: PlayerSide,
): number {
  const player = state.players[side];
  const remainingEmpty = getRemainingEmptySlotsCount(player, player.formation);
  return Math.max(0, remainingEmpty - 1);
}

/**
 * Максимально допустимая стоимость карты на текущий ход с учётом обязательного резерва:
 * до финального пика баланс после покупки обязан оставаться >= remainingPicksAfterCurrent * 1 (>= 1),
 * и только на последнем пике (remainingPicksAfterCurrent === 0) разрешено потратить остаток в 0.
 */
export function getMaxAllowedPickCost(
  state: Pick<DraftState, 'players'>,
  side: PlayerSide,
  minFuturePickCost = MIN_PICK_COST,
): number {
  const player = state.players[side];
  const remainingEmpty = getRemainingEmptySlotsCount(player, player.formation);
  if (remainingEmpty <= 0) {
    return 0;
  }
  const remainingPicksAfterCurrent = Math.max(0, remainingEmpty - 1);
  const reserveNeeded = remainingPicksAfterCurrent * Math.max(1, minFuturePickCost);
  return Math.max(0, player.budget - reserveNeeded);
}

/** Возвращает доступность конкретной карты для пика в текущий ход */
export function getCardPickability(
  state: DraftState,
  cardId: string,
  access = resolvePickAccess(state),
  nowMs = Date.now(),
): {
  allowed: boolean;
  reason?: DraftErrorCode;
  message?: string;
  candidateSlots?: FormationSlot[];
  representativeSlotIds?: string[];
  isOutOfPosition?: boolean;
} {
  if (state.status !== 'IN_PROGRESS' || !state.currentTurn) {
    return { allowed: false, reason: 'DRAFT_FINISHED', message: 'Драфт завершён.' };
  }
  if (isRoundIntroActive(state, nowMs)) {
    return {
      allowed: false,
      reason: 'ROUND_INTRO_ACTIVE',
      message: 'Дождитесь открытия доски раунда.',
    };
  }
  if (state.currentTurn.type !== 'PICK') {
    return {
      allowed: false,
      reason: 'WRONG_TURN_PHASE',
      message: 'Сейчас фаза бана, а не пика.',
    };
  }

  const currentRound = state.rounds[state.currentRoundIndex]!;
  const card = currentRound.cards.find((c) => c.id === cardId);
  if (!card) {
    return {
      allowed: false,
      reason: 'CARD_NOT_FOUND',
      message: 'Карточка не найдена в текущем раунде.',
    };
  }
  if (!isMarketEligibleCard(card, state.settings.excludeUntradeableCards !== false)) {
    return { allowed: false, reason: 'CARD_NOT_FOUND', message: 'Эта карта недоступна на трансферном рынке.' };
  }
  if (currentRound.bannedCardIds.includes(cardId)) {
    return {
      allowed: false,
      reason: 'CARD_ALREADY_BANNED',
      message: 'Карточка уже забанена.',
    };
  }
  if (currentRound.pickedCardIds[cardId]) {
    return {
      allowed: false,
      reason: 'CARD_ALREADY_PICKED',
      message: 'Карточка уже выбрана.',
    };
  }

  const side = state.currentTurn.side;
  const player = state.players[side];

  if (hasDuplicateBasePlayer(player, card.basePlayerId)) {
    return {
      allowed: false,
      reason: 'DUPLICATE_BASE_PLAYER',
      message: `Игрок ${card.name} уже есть в составе (запрет дубликатов).`,
    };
  }

  // В раунде 1 первый пик строго вратарь (GK)
  if (state.currentTurn.requiredPosition && !card.positions.includes(state.currentTurn.requiredPosition)) {
    return {
      allowed: false,
      reason: 'GK_REQUIRED_FIRST',
      message: `Первый пик этого раунда обязан закрывать позицию ${state.currentTurn.requiredPosition}.`,
    };
  }

  // Жёсткое правило вратарей: в основных 11 слотах максимум 1 GK и GK нельзя ставить в поле (CB и т.д.)
  const isPureGkCard = card.positions.length > 0 && card.positions.every((pos) => pos === 'GK');
  const playerHasMainGk = Object.values(player.slots).some((c) =>
    Boolean(c && c.positions.every((pos) => pos === 'GK')),
  );

  if (isPureGkCard && playerHasMainGk) {
    return {
      allowed: false,
      reason: 'GK_LIMIT_REACHED',
      message: 'Вратарь уже есть в составе — нельзя выбрать более одного вратаря (GK).',
    };
  }

  const maxAllowedCost = access?.maxAllowedPickCost ?? null;
  const onlyCostOneLimit = access?.timeoutCap ?? null;
  if (onlyCostOneLimit !== null && card.tierCost > onlyCostOneLimit) {
    return {
      allowed: false,
      reason: 'TIMER_EXPIRED_ONLY_1PT',
      message: `Время вышло (00:00): доступны только карточки стоимостью до ${onlyCostOneLimit} PT.`,
    };
  }

  if (maxAllowedCost !== null && card.tierCost > maxAllowedCost) {
    const remainingAfter = getRemainingPicksAfterCurrent(state, side);
    return {
      allowed: false,
      reason: 'OUT_OF_BUDGET',
      message:
        remainingAfter > 0
          ? `Резерв на пики (впереди ещё ${remainingAfter}) · Макс. цена сейчас: ${maxAllowedCost} PTS.`
          : `Недостаточно бюджета (макс. цена сейчас: ${maxAllowedCost} PTS).`,
    };
  }

  const emptyRoundSlots = getEmptySlotsForCurrentRound(state, side);
  if (emptyRoundSlots.length === 0) {
    return {
      allowed: false,
      reason: 'INVALID_SLOT',
      message: 'В текущем раунде не осталось свободных слотов.',
    };
  }

  // Вратарь может вставать ТОЛЬКО в слот GK; полевые игроки — ТОЛЬКО в полевые слоты
  const roleCompatibleSlots = isPureGkCard
    ? emptyRoundSlots.filter((slot) => slot.position === 'GK')
    : emptyRoundSlots.filter((slot) => slot.position !== 'GK');

  if (roleCompatibleSlots.length === 0) {
    return {
      allowed: false,
      reason: isPureGkCard ? 'GK_LIMIT_REACHED' : 'GK_REQUIRED_FIRST',
      message: isPureGkCard
        ? 'Слот вратаря уже занят — вратаря нельзя поставить на полевую позицию.'
        : 'Для оставшегося слота требуется вратарь (GK).',
    };
  }

  const requiredPos = state.currentTurn.requiredPosition;
  const nativeMatchingSlots = requiredPos
    ? roleCompatibleSlots.filter((slot) => slot.position === requiredPos)
    : roleCompatibleSlots.filter((slot) => isCardInSlotPosition(card, slot.position));

  const isOutOfPosition = nativeMatchingSlots.length === 0;
  const candidateSlots = isOutOfPosition ? roleCompatibleSlots : nativeMatchingSlots;

  const seenPositions = new Set<string>();
  const representativeSlotIds: string[] = [];
  for (const slot of candidateSlots) {
    if (!seenPositions.has(slot.position)) {
      seenPositions.add(slot.position);
      representativeSlotIds.push(slot.slotId);
    }
  }

  return {
    allowed: true,
    candidateSlots,
    representativeSlotIds,
    isOutOfPosition,
  };
}

/** Проверяет, может ли указанная сторона открыть Ящик Пандоры в текущий момент */
export function canOpenPandora(
  state: DraftState,
  side: PlayerSide,
  nowMs = Date.now(),
): { allowed: boolean; reason?: DraftErrorCode; message?: string } {
  if (state.status !== 'IN_PROGRESS' || !state.currentTurn) {
    return { allowed: false, reason: 'DRAFT_FINISHED', message: 'Драфт уже завершён.' };
  }
  if (isRoundIntroActive(state, nowMs)) {
    return {
      allowed: false,
      reason: 'ROUND_INTRO_ACTIVE',
      message: 'Ящик Пандоры откроется после начала раунда.',
    };
  }
  if (state.isPaused) {
    return { allowed: false, reason: 'DRAFT_PAUSED', message: 'Драфт на паузе.' };
  }
  if (state.pendingSlotSelection) {
    return {
      allowed: false,
      reason: 'PENDING_SLOT_SELECTION',
      message: 'Сначала выберите слот для выбранного мультипозиционного игрока.',
    };
  }
  if (state.currentTurn.side !== side) {
    return {
      allowed: false,
      reason: 'WRONG_TURN_SIDE',
      message: 'Ящик Пандоры можно открыть только в свой ход.',
    };
  }
  if (state.currentTurn.type !== 'PICK') {
    return {
      allowed: false,
      reason: 'WRONG_TURN_PHASE',
      message: 'Ящик Пандоры открывается в фазу пика до выбора карты.',
    };
  }

  const player = state.players[side];
  if (player.pandoraUsed) {
    return {
      allowed: false,
      reason: 'PANDORA_ALREADY_USED',
      message: 'Ящик Пандоры можно активировать только 1 раз на игрока.',
    };
  }

  const lockOnTimeout = state.settings.lockPandoraOnTimeout ?? true;
  if (state.timeoutDebuff?.type === 'opponent_picks') {
    return {
      allowed: false,
      reason: 'TIMER_EXPIRED_ONLY_1PT',
      message: 'Время вышло: при активном дебаффе Ящик Пандоры недоступен.',
    };
  }
  if (lockOnTimeout && player.timeRemainingMs <= 0 && state.settings.pandoraCost > 1) {
    return {
      allowed: false,
      reason: 'TIMER_EXPIRED_ONLY_1PT',
      message: 'Время вышло (00:00): Ящик Пандоры заблокирован.',
    };
  }

  const remainingEmpty = getRemainingEmptySlotsCount(player, player.formation);
  if (player.budget - state.settings.pandoraCost < remainingEmpty * MIN_PICK_COST) {
    return {
      allowed: false,
      reason: 'PANDORA_BUDGET_LOCKED',
      message: `Недостаточно PTS для Ящика Пандоры: после траты ${state.settings.pandoraCost} PTS должно остаться минимум ${remainingEmpty} PTS.`,
    };
  }

  const playerAlreadyHasGk = Object.values(player.slots).some((c) =>
    Boolean(c && c.positions.every((pos) => pos === 'GK')),
  );
  const isPandoraCandidateBase = (card: DraftCard): boolean =>
    isMarketEligibleCard(card, state.settings.excludeUntradeableCards !== false) &&
    matchesLeagueFilter(card, state.settings.leagueFilter) &&
    !state.usedPandoraCardIds.includes(card.id) &&
    !hasDuplicateBasePlayer(player, card.basePlayerId) &&
    !(playerAlreadyHasGk && card.positions.every((pos) => pos === 'GK'));
  const hasEligibleCard =
    state.remotePandoraAvailable ??
    [...state.pandoraPool.good, ...state.pandoraPool.weak].some(isPandoraCandidateBase);
  if (!hasEligibleCard) {
    return {
      allowed: false,
      reason: 'PANDORA_POOL_EXHAUSTED',
      message: 'В пуле Ящика Пандоры не осталось доступных уникальных карт.',
    };
  }

  return { allowed: true };
}

/** Продвигает курсор шага и раунда вперёд после совершения бана или пика */
function advanceTurnCursor(
  rounds: readonly DraftRoundState[],
  currentRoundIndex: number,
  currentStepIndex: number,
): {
  status: 'IN_PROGRESS' | 'FINISHED';
  currentRoundIndex: number;
  currentStepIndex: number;
  currentTurn: TurnStep | null;
} {
  const currentRound = rounds[currentRoundIndex]!;
  if (currentStepIndex + 1 < currentRound.turnTape.length) {
    const nextStepIndex = currentStepIndex + 1;
    return {
      status: 'IN_PROGRESS',
      currentRoundIndex,
      currentStepIndex: nextStepIndex,
      currentTurn: currentRound.turnTape[nextStepIndex]!,
    };
  }

  if (currentRoundIndex + 1 < rounds.length) {
    const nextRoundIndex = currentRoundIndex + 1;
    const nextRound = rounds[nextRoundIndex]!;
    return {
      status: 'IN_PROGRESS',
      currentRoundIndex: nextRoundIndex,
      currentStepIndex: 0,
      currentTurn: nextRound.turnTape[0] ?? null,
    };
  }

  return {
    status: 'FINISHED',
    currentRoundIndex,
    currentStepIndex,
    currentTurn: null,
  };
}

function appendLog(
  log: readonly DraftLogEntry[],
  roundNumber: number,
  actionType: DraftAction['type'],
  message: string,
  side?: PlayerSide,
): DraftLogEntry[] {
  return [
    ...log,
    {
      id: `log-${log.length + 1}`,
      timestamp: new Date().toISOString(),
      roundNumber,
      side,
      actionType,
      message,
    },
  ];
}

/** Проверка доступности без цены и таймера для расчёта минимальной стоимости пика. */
function isStructurallyPickable(
  state: DraftState,
  round: DraftRoundState,
  card: DraftCard,
  victimSide: PlayerSide,
): boolean {
  if (!isMarketEligibleCard(card, state.settings.excludeUntradeableCards !== false)) return false;
  if (round.bannedCardIds.includes(card.id) || Boolean(round.pickedCardIds[card.id])) return false;
  const player = state.players[victimSide];
  if (hasDuplicateBasePlayer(player, card.basePlayerId)) return false;
  if (state.currentTurn?.requiredPosition && !card.positions.includes(state.currentTurn.requiredPosition)) {
    return false;
  }
  const isPureGkCard = card.positions.length > 0 && card.positions.every((pos) => pos === 'GK');
  const playerHasMainGk = Object.values(player.slots).some((c) =>
    Boolean(c && c.positions.every((pos) => pos === 'GK')),
  );
  if (isPureGkCard && playerHasMainGk) return false;
  const emptyRoundSlots = getEmptySlotsForCurrentRound(state, victimSide);
  const roleCompatible = isPureGkCard
    ? emptyRoundSlots.filter((slot) => slot.position === 'GK')
    : emptyRoundSlots.filter((slot) => slot.position !== 'GK');
  if (roleCompatible.length === 0) return false;
  return true;
}

/**
 * Активирует дебафф при достижении таймером 00:00 на этапе пика.
 * - Идемпотентна: если дебафф для текущего хода уже активен, повторно не триггерится.
 * - Для `only_cost_1` гарантирует защиту от софтлока: если на доске нет доступной карты за 1 PT,
 *   подставляет валидную 1 PT карту из резервного пула (с сохранением сортировки ВРТ первыми)
 *   или разблокирует минимально доступную карту по `getMaxAllowedPickCost`.
 * - На фазе бана дебафф не активируется (таймер просто останавливается на 00:00).
 */
function activateTimeoutDebuffIfNeeded(state: DraftState): DraftState {
  if (state.status !== 'IN_PROGRESS' || !state.currentTurn) {
    return state.timeoutDebuff ? { ...state, timeoutDebuff: null } : state;
  }
  const turn = state.currentTurn;
  if (turn.type !== 'PICK') {
    return state.timeoutDebuff ? { ...state, timeoutDebuff: null } : state;
  }

  const victimSide = turn.side;
  const victimPlayer = state.players[victimSide];
  if (victimPlayer.timeRemainingMs > 0) {
    return state.timeoutDebuff ? { ...state, timeoutDebuff: null } : state;
  }

  // Уже активирован для этой стороны на текущем ходе — не триггерим повторно
  if (state.timeoutDebuff && state.timeoutDebuff.victimSide === victimSide) {
    return state;
  }

  const mode: TimeoutDebuffMode = state.settings.timeoutDebuffMode ?? 'only_cost_1';
  const round = state.rounds[state.currentRoundIndex]!;
  const access = resolvePickAccess(state)!;
  if (access.forcedOpponentPickReason === 'insufficient_budget') return state;

  if (mode === 'opponent_picks') {
    const chooserSide = getOppositeSide(victimSide);
    const debuff: ActiveTimeoutDebuff = {
      type: 'opponent_picks',
      victimSide,
      chooserSide,
    };
    const nextLog = appendLog(
      state.actionLog,
      round.roundNumber,
      'TICK_TIMER',
      `⏰ Время ${victimPlayer.name} вышло! Игрока для ${victimPlayer.name} выбирает ${state.players[chooserSide].name}`,
      victimSide,
    );
    return {
      ...state,
      timeoutDebuff: debuff,
      actionLog: nextLog,
    };
  }

  // Режим only_cost_1: проверяем наличие хотя бы одной доступной карты за 1 PT
  let updatedRounds = state.rounds;
  let effectiveMaxCost = 1;

  const pickableCards = access.availableCards;
  const hasOnePtCard = pickableCards.some((card) => card.tierCost <= 1);

  if (!hasOnePtCard) {
    const usedOnBoardBaseIds = new Set(round.cards.map((c) => c.basePlayerId));
    const roundMinPace = getEffectiveMinPaceForRound(state.settings.paceFilter, state.currentRoundIndex);
    const poolCandidatesBase = [...state.pandoraPool.weak, ...state.pandoraPool.good].filter((card) => {
      if (usedOnBoardBaseIds.has(card.basePlayerId)) return false;
      if (hasDuplicateBasePlayer(victimPlayer, card.basePlayerId)) return false;
      if (!isMarketEligibleCard(card, state.settings.excludeUntradeableCards !== false)) return false;
      if (!matchesLeagueFilter(card, state.settings.leagueFilter)) return false;
      if (turn.requiredPosition && !card.positions.includes(turn.requiredPosition)) return false;
      if (!turn.requiredPosition && !card.positions.some((p) => round.positions.includes(p))) return false;
      const isPureGk = card.positions.length > 0 && card.positions.every((p) => p === 'GK');
      const hasGk = Object.values(victimPlayer.slots).some((c) =>
        Boolean(c && c.positions.every((p) => p === 'GK')),
      );
      if (isPureGk && hasGk) return false;
      return true;
    });
    const paceMatchedFallback =
      roundMinPace !== null
        ? poolCandidatesBase.filter((card) =>
            matchesPaceFilter(card, roundMinPace, { targetPosition: turn.requiredPosition }),
          )
        : poolCandidatesBase;
    const poolCandidates = paceMatchedFallback.length > 0 ? paceMatchedFallback : poolCandidatesBase;

    // Сортируем кандидатов по позиционному GGR текущего раунда (выбирая действительно дешёвую 1 PT карту для этих позиций)
    const fallbackPositions = turn.requiredPosition ? [turn.requiredPosition] : round.positions;
    poolCandidates.sort((a, b) => {
      const aGgr = getCardEffectiveGgr(a, fallbackPositions) ?? Number.POSITIVE_INFINITY;
      const bGgr = getCardEffectiveGgr(b, fallbackPositions) ?? Number.POSITIVE_INFINITY;
      return aGgr - bGgr || a.tierCost - b.tierCost || a.ovr - b.ovr;
    });
    const replacementSource = poolCandidates[0];
    const replaceableIndex = round.cards.findIndex(
      (c) => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id],
    );

    if (replacementSource && replaceableIndex !== -1) {
      const clonedRounds = state.rounds.map(cloneRoundState);
      const targetRound = clonedRounds[state.currentRoundIndex]!;
      const injectedCard: DraftCard = stampCardEffectiveGgr(
        {
          ...replacementSource,
          id: `${replacementSource.id}-timeout1pt-${round.roundNumber}`,
          tierCost: 1,
        },
        fallbackPositions,
      );
      targetRound.cards[replaceableIndex] = injectedCard;
      targetRound.cards = sortRoundCardsByTierGoalkeepersFirst(targetRound.cards);
      updatedRounds = clonedRounds;
      effectiveMaxCost = 1;
    } else if (pickableCards.length > 0) {
      // В базе вообще не осталось запасных карт за 1 PT — разблокируем самую дешёвую допустимую карту
      effectiveMaxCost = Math.min(...pickableCards.map((c) => c.tierCost));
    }
  }

  const debuff: ActiveTimeoutDebuff = {
    type: 'only_cost_1',
    victimSide,
    chooserSide: victimSide,
    effectiveMaxCost,
  };
  const nextLog = appendLog(
    state.actionLog,
    round.roundNumber,
    'TICK_TIMER',
    `⏰ Время ${victimPlayer.name} вышло! Доступны только игроки за ${effectiveMaxCost} балл${effectiveMaxCost === 1 ? '' : 'а'}`,
    victimSide,
  );
  return {
    ...state,
    rounds: updatedRounds,
    timeoutDebuff: debuff,
    actionLog: nextLog,
  };
}

/** Фиксирует пик карточки в конкретный слот, обновляет бюджет, химию, историю и ход */
function commitPickIntoSlot(
  state: DraftState,
  card: DraftCard,
  slotId: string,
  nowMs: number,
): DraftActionResult {
  const side = state.currentTurn!.side;
  const access = resolvePickAccess(state)!;
  const isOpponentPick = access.actingSide !== side;
  const chooserName = state.players[access.actingSide].name;

  const snapshot = createSnapshot(
    state,
    isOpponentPick
      ? `Пик соперником: ${card.name} для ${state.players[side].name}`
      : `Пик: ${card.name} (${state.players[side].name})`,
  );
  const updatedRounds = state.rounds.map(cloneRoundState);
  const round = updatedRounds[state.currentRoundIndex]!;
  round.pickedCardIds[card.id] = side;

  const currentPlayer = clonePlayerState(state.players[side]);
  currentPlayer.budget = Math.max(0, currentPlayer.budget - card.tierCost);
  currentPlayer.slots[slotId] = card;

  // Умная авто-расстановка по умолчанию (до ручных свапов):
  // если новая карта встала не на свою позицию (например, второй LB попал на RB,
  // а на LB стоит универсал LB/RB) — меняем их местами, чтобы оба стояли в позиции.
  // Если оба чистые LB, ни один не подходит под RB — первый остаётся на LB с химией, второй на RB с 0/3.
  let finalPlacedSlotId = slotId;
  if (!currentPlayer.manualSlotArrangement) {
    const targetSlot = currentPlayer.formation.slots.find((s) => s.slotId === slotId);
    if (targetSlot && !isCardInSlotPosition(card, targetSlot.position)) {
      for (const otherSlot of currentPlayer.formation.slots) {
        if (otherSlot.slotId === slotId) continue;
        const otherCard = currentPlayer.slots[otherSlot.slotId];
        if (!otherCard) continue;
        if (
          isCardInSlotPosition(card, otherSlot.position) &&
          isCardInSlotPosition(otherCard, targetSlot.position)
        ) {
          currentPlayer.slots[otherSlot.slotId] = card;
          currentPlayer.slots[slotId] = otherCard;
          finalPlacedSlotId = otherSlot.slotId;
          break;
        }
      }
    }
  }

  const updatedPlayer = recomputePlayerOptimalSquad(currentPlayer);

  const cursor = advanceTurnCursor(updatedRounds, state.currentRoundIndex, state.currentStepIndex);
  const slotLabel =
    updatedPlayer.formation.slots.find((s) => s.slotId === finalPlacedSlotId)?.label ?? finalPlacedSlotId;
  const nextLog = appendLog(
    state.actionLog,
    round.roundNumber,
    'PICK_CARD',
    isOpponentPick
      ? `${chooserName} выбрал ${card.name} (${card.tierCost} PTS) для ${updatedPlayer.name} на слот ${slotLabel} (${access.forcedOpponentPickReason === 'insufficient_budget' ? 'не хватает PTS' : 'дебафф таймера'})`
      : `${updatedPlayer.name} выбрал ${card.name} (${card.tierCost} PTS) на слот ${slotLabel}`,
    access.actingSide,
  );

  const isRoundTransition =
    cursor.status === 'IN_PROGRESS' && cursor.currentRoundIndex !== state.currentRoundIndex;
  const introMs = isRoundTransition ? resolveRoundIntroDurationMs(state.settings) : 0;
  const nextRoundIntroUntil =
    cursor.status === 'FINISHED'
      ? null
      : isRoundTransition && introMs > 0
        ? nowMs + introMs
        : null;

  const baseNextState: DraftState = {
    ...state,
    updatedAt: new Date(nowMs).toISOString(),
    status: cursor.status,
    roundIntroUntil: nextRoundIntroUntil,
    rounds: updatedRounds,
    currentRoundIndex: cursor.currentRoundIndex,
    currentStepIndex: cursor.currentStepIndex,
    currentTurn: cursor.currentTurn,
    pendingSlotSelection: null,
    timeoutDebuff: null,
    players: {
      ...state.players,
      [side]: updatedPlayer,
    },
    actionLog: nextLog,
    history: [...state.history, snapshot].slice(-25),
    future: [],
  };

  return { ok: true, state: activateTimeoutDebuffIfNeeded(baseNextState) };
}

/**
 * Чистый авторитарный редюсер драфта.
 * Единая точка валидации и переходов для локального и сетевого режимов.
 */
export function applyDraftAction(
  state: DraftState,
  action: DraftAction,
  actor: ActionActor,
  nowMs?: number,
  applyOptions?: ApplyDraftActionOptions,
): DraftActionResult {
  const now = nowMs ?? Date.now();
  let current = state;
  if (typeof state.roundIntroUntil === 'number' && now >= state.roundIntroUntil) {
    // Синхронное интро завершилось: снимаем заглушку без списания паузы интро с таймера игрока
    current = {
      ...state,
      roundIntroUntil: null,
      clockAtMs:
        state.status === 'IN_PROGRESS' && !state.isPaused && state.currentTurn ? now : null,
    };
  } else if (
    nowMs !== undefined &&
    !state.isPaused &&
    state.currentTurn &&
    state.status === 'IN_PROGRESS' &&
    !isRoundIntroActive(state, now)
  ) {
    const elapsed = Math.max(0, now - (state.clockAtMs ?? now));
    current = reduceDraftAction(state, { type: 'TICK_TIMER', deltaMs: elapsed }, { isHost: true }, now).state;
  }
  const result = reduceDraftAction(current, action, actor, now, applyOptions);
  if (!result.ok) return { ...result, state };
  const next = result.state;
  if (action.type === 'UNDO' && next.status === 'IN_PROGRESS' && next.currentTurn &&
    !next.timeoutDebuff && !resolvePickAccess(next)?.forcedOpponentPickReason) {
    const side = next.currentTurn.side;
    next.players[side].timeRemainingMs = Math.round(next.settings.initialTimerSeconds * 1000);
  }
  const label = next.history.at(-1)?.actionLabel;
  const notice = action.type === 'UNDO'
    ? 'Хост откатил последний ход: ' + (state.history.at(-1)?.actionLabel ?? '')
    : action.type === 'TOGGLE_PAUSE' && next.isPaused !== state.isPaused
      ? (next.isPaused ? 'Хост поставил драфт на паузу' : 'Хост возобновил драфт')
      : null;
  if (next === state && !notice) return result;
  const nextIntroActive = isRoundIntroActive(next, now);
  return { ...result, state: {
    ...next,
    clockAtMs:
      next.status !== 'IN_PROGRESS' || next.isPaused || !next.currentTurn || nextIntroActive
        ? null
        : now,
    canUndo: next.history.length > 0,
    canRedo: next.future.length > 0,
    lastActionLabel: label,
    hostNotice: notice ? { message: notice, at: now } : state.hostNotice,
  } };
}

function reduceDraftAction(
  state: DraftState,
  action: DraftAction,
  actor: ActionActor,
  nowMs: number,
  applyOptions?: ApplyDraftActionOptions,
): DraftActionResult {
  switch (action.type) {
    case 'BAN_FORMATION': {
      const auth = canActorPerformVetoAction(state, actor);
      if (!auth.allowed) {
        return fail(state, auth.reason!, auth.message!);
      }
      const veto = state.formationVeto!;
      if (!(action.formationId in FORMATIONS) || !veto.pool.includes(action.formationId)) {
        return fail(state, 'INVALID_FORMATION', 'Эта схема не участвует в текущем вето.');
      }
      if (veto.bans.some((b) => b.formationId === action.formationId)) {
        return fail(state, 'FORMATION_ALREADY_BANNED', 'Эта схема уже забанена.');
      }

      const bannerSide = veto.currentTurnSide;
      const bannerName = state.players[bannerSide].name;
      const snapshot = createSnapshot(
        state,
        `Бан схемы: ${action.formationId} (${bannerName})`,
        true,
      );

      const nextBans = [...veto.bans, { formationId: action.formationId, by: bannerSide }];
      const bannedSet = new Set(nextBans.map((b) => b.formationId));
      const remaining = veto.pool.filter((id) => !bannedSet.has(id));

      // Вето продолжается — ход переходит сопернику
      if (remaining.length > 1) {
        const nextVeto: FormationVetoState = {
          pool: [...veto.pool],
          bans: nextBans,
          currentTurnSide: getOppositeSide(bannerSide),
          selectedFormationId: null,
          completedAtMs: null,
        };
        const nextLog = appendLog(
          state.actionLog,
          0,
          'BAN_FORMATION',
          `${bannerName} забанил схему ${action.formationId}`,
          bannerSide,
        );
        return {
          ok: true,
          state: {
            ...state,
            updatedAt: new Date(nowMs).toISOString(),
            formationVeto: nextVeto,
            actionLog: nextLog,
            history: [...state.history, snapshot].slice(-25),
            future: [],
          },
        };
      }

      // Осталась ровно 1 незабаненная схема — фиксируем победителя и перестраиваем Раунд 1 строго под неё
      const winningFormationId = remaining[0]!;
      const winningFormation = resolveFormation(winningFormationId);
      const nextSettings = normalizeDraftFormationSettings(
        {
          ...state.settings,
          formationId: winningFormationId,
          useIndividualFormations: false,
          redFormationId: winningFormationId,
          blueFormationId: winningFormationId,
        },
        winningFormationId,
      );

      const initialized = initializeDraftRoundsForFormation({
        formation: winningFormation,
        redFormation: winningFormation,
        blueFormation: winningFormation,
        settings: nextSettings,
        rngState: state.rngState,
        pack: applyOptions?.pregeneratedPack,
        filters: applyOptions?.packFilters,
        sourceCards: applyOptions?.sourceCards,
      });

      const completedVeto: FormationVetoState = {
        pool: [...veto.pool],
        bans: nextBans,
        currentTurnSide: bannerSide,
        selectedFormationId: winningFormationId,
        completedAtMs: nowMs,
      };

      const nextLog = appendLog(
        state.actionLog,
        0,
        'BAN_FORMATION',
        `${bannerName} забанил схему ${action.formationId} · Выбрана схема матча: ${winningFormation.name}`,
        bannerSide,
      );

      return {
        ok: true,
        state: {
          ...state,
          updatedAt: new Date(nowMs).toISOString(),
          status: 'FORMATION_VETO',
          settings: nextSettings,
          formation: winningFormation,
          formationVeto: completedVeto,
          rounds: initialized.rounds,
          currentRoundIndex: 0,
          currentStepIndex: 0,
          currentTurn: initialized.firstTurn,
          players: initialized.players,
          pandoraPool: initialized.pandoraPool,
          pendingSlotSelection: null,
          timeoutDebuff: null,
          rngState: initialized.rngState,
          actionLog: nextLog,
          history: [...state.history, snapshot].slice(-25),
          future: [],
        },
      };
    }

    case 'START_DRAFT_AFTER_VETO': {
      if (!actor.isHost) {
        return fail(state, 'UNAUTHORIZED_ACTION', 'Запустить Раунд 1 после вето может только хост.');
      }
      if (state.status !== 'FORMATION_VETO' || !state.formationVeto?.selectedFormationId) {
        return fail(state, 'VETO_NOT_COMPLETED', 'Сначала завершите бан схем.');
      }

      const winningFormationId = state.formationVeto.selectedFormationId;
      const winningFormation = resolveFormation(winningFormationId);
      let rounds = state.rounds;
      let players = state.players;
      let pandoraPool = state.pandoraPool;
      let currentTurn = state.currentTurn;
      let rngState = state.rngState;
      const nextSettings = normalizeDraftFormationSettings(
        {
          ...state.settings,
          formationId: winningFormationId,
          useIndividualFormations: false,
          redFormationId: winningFormationId,
          blueFormationId: winningFormationId,
        },
        winningFormationId,
      );

      if (rounds.length === 0 || state.formation.id !== winningFormationId) {
        const initialized = initializeDraftRoundsForFormation({
          formation: winningFormation,
          redFormation: winningFormation,
          blueFormation: winningFormation,
          settings: nextSettings,
          rngState: state.rngState,
          pack: applyOptions?.pregeneratedPack,
          filters: applyOptions?.packFilters,
          sourceCards: applyOptions?.sourceCards,
        });
        rounds = initialized.rounds;
        players = initialized.players;
        pandoraPool = initialized.pandoraPool;
        currentTurn = initialized.firstTurn;
        rngState = initialized.rngState;
      }

      const nextLog = appendLog(
        state.actionLog,
        1,
        'START_DRAFT_AFTER_VETO',
        `Старт Раунда 1 по схеме ${winningFormation.name}`,
      );

      const introMs = currentTurn ? resolveRoundIntroDurationMs(nextSettings) : 0;
      const roundIntroUntil = introMs > 0 ? nowMs + introMs : null;

      return {
        ok: true,
        state: {
          ...state,
          updatedAt: new Date(nowMs).toISOString(),
          status: currentTurn ? 'IN_PROGRESS' : 'FINISHED',
          isPaused: false,
          roundIntroUntil,
          settings: nextSettings,
          formation: winningFormation,
          rounds,
          currentRoundIndex: 0,
          currentStepIndex: 0,
          currentTurn,
          players,
          pandoraPool,
          pendingSlotSelection: null,
          timeoutDebuff: null,
          rngState,
          actionLog: nextLog,
          history: [],
          future: [],
        },
      };
    }

    case 'SET_CONTROL_MODE': {
      if (!actor.isHost) {
        return fail(state, 'UNAUTHORIZED_ACTION', 'Менять режим управления может только хост.');
      }
      const roundNumber = state.rounds[state.currentRoundIndex]?.roundNumber ?? 1;
      return {
        ok: true,
        state: {
          ...state,
          updatedAt: new Date().toISOString(),
          controlMode: action.controlMode,
          actionLog: appendLog(
            state.actionLog,
            roundNumber,
            'SET_CONTROL_MODE',
            `Режим управления переключён на ${action.controlMode === 'HOST_ONLY' ? 'Ведущий (HOST_ONLY)' : 'Игроки (PLAYERS)'}`,
          ),
        },
      };
    }

    case 'TOGGLE_PAUSE': {
      if (!actor.isHost) {
        return fail(state, 'UNAUTHORIZED_ACTION', 'Управлять паузой может только хост.');
      }
      if (state.status !== 'IN_PROGRESS') return fail(state, 'DRAFT_FINISHED', 'Драфт завершён.');
      const nextPaused = action.paused ?? !state.isPaused;
      return {
        ok: true,
        state: {
          ...state,
          updatedAt: new Date().toISOString(),
          isPaused: nextPaused,
        },
      };
    }

    case 'TICK_TIMER': {
      if (!actor.isHost) {
        return fail(state, 'UNAUTHORIZED_ACTION', 'Таймер обновляется только на стороне хоста.');
      }
      if (state.status !== 'IN_PROGRESS' || state.isPaused || !state.currentTurn) {
        return { ok: true, state };
      }
      if (isRoundIntroActive(state, nowMs)) {
        return { ok: true, state };
      }
      if (resolvePickAccess(state)?.forcedOpponentPickReason) return { ok: true, state };
      const deltaMs = Math.max(0, action.deltaMs ?? 1000);
      const activeSide = state.currentTurn.side;
      const activePlayer = state.players[activeSide];
      const nextTimeMs = Math.max(0, activePlayer.timeRemainingMs - deltaMs);

      if (nextTimeMs === activePlayer.timeRemainingMs) {
        const checked = activateTimeoutDebuffIfNeeded(state);
        return { ok: true, state: checked };
      }

      const tickedState: DraftState = {
        ...state,
        updatedAt: new Date().toISOString(),
        players: {
          ...state.players,
          [activeSide]: {
            ...activePlayer,
            timeRemainingMs: nextTimeMs,
          },
        },
      };

      return {
        ok: true,
        state: activateTimeoutDebuffIfNeeded(tickedState),
      };
    }

    case 'UNDO': {
      if (!actor.isHost) {
        return fail(state, 'UNAUTHORIZED_ACTION', 'Откат хода (Undo) доступен только хосту.');
      }
      if (state.history.length === 0) {
        return fail(state, 'NOTHING_TO_UNDO', 'Нет действий для отката.');
      }
      const previousSnapshot = state.history[state.history.length - 1]!;
      const currentSnapshot = createSnapshot(
        state,
        previousSnapshot.actionLabel,
        state.status === 'FORMATION_VETO' || previousSnapshot.status === 'FORMATION_VETO',
      );
      const nextHistory = state.history.slice(0, -1);
      const restoredFormation = previousSnapshot.formation ?? state.formation;
      const restoredSettings = previousSnapshot.formation
        ? {
            ...state.settings,
            formationId: restoredFormation.id,
            redFormationId: restoredFormation.id,
            blueFormationId: restoredFormation.id,
          }
        : state.settings;

      return {
        ok: true,
        state: {
          ...state,
          ...previousSnapshot,
          formation: restoredFormation,
          settings: restoredSettings,
          formationVeto: cloneFormationVetoState(previousSnapshot.formationVeto),
          pandoraPool: previousSnapshot.pandoraPool
            ? {
                good: [...previousSnapshot.pandoraPool.good],
                weak: [...previousSnapshot.pandoraPool.weak],
              }
            : state.pandoraPool,
          rounds: previousSnapshot.rounds.map(cloneRoundState),
          players: {
            RED: clonePlayerState(previousSnapshot.players.RED),
            BLUE: clonePlayerState(previousSnapshot.players.BLUE),
          },
          usedPandoraCardIds: [...previousSnapshot.usedPandoraCardIds],
          actionLog: [...previousSnapshot.actionLog],
          pendingSlotSelection: null,
          roundIntroUntil: null,
          updatedAt: new Date(nowMs).toISOString(),
          history: nextHistory,
          future: [...state.future, currentSnapshot],
        },
      };
    }

    case 'REDO': {
      if (!actor.isHost) {
        return fail(state, 'UNAUTHORIZED_ACTION', 'Повтор хода (Redo) доступен только хосту.');
      }
      if (state.future.length === 0) {
        return fail(state, 'NOTHING_TO_REDO', 'Нет действий для повтора.');
      }
      const nextSnapshot = state.future[state.future.length - 1]!;
      const currentSnapshot = createSnapshot(
        state,
        nextSnapshot.actionLabel,
        state.status === 'FORMATION_VETO' || nextSnapshot.status === 'FORMATION_VETO',
      );
      const nextFuture = state.future.slice(0, -1);
      const restoredFormation = nextSnapshot.formation ?? state.formation;
      const restoredSettings = nextSnapshot.formation
        ? {
            ...state.settings,
            formationId: restoredFormation.id,
            redFormationId: restoredFormation.id,
            blueFormationId: restoredFormation.id,
          }
        : state.settings;

      return {
        ok: true,
        state: {
          ...state,
          ...nextSnapshot,
          formation: restoredFormation,
          settings: restoredSettings,
          formationVeto: cloneFormationVetoState(nextSnapshot.formationVeto),
          pandoraPool: nextSnapshot.pandoraPool
            ? {
                good: [...nextSnapshot.pandoraPool.good],
                weak: [...nextSnapshot.pandoraPool.weak],
              }
            : state.pandoraPool,
          rounds: nextSnapshot.rounds.map(cloneRoundState),
          players: {
            RED: clonePlayerState(nextSnapshot.players.RED),
            BLUE: clonePlayerState(nextSnapshot.players.BLUE),
          },
          usedPandoraCardIds: [...nextSnapshot.usedPandoraCardIds],
          actionLog: [...nextSnapshot.actionLog],
          pendingSlotSelection: null,
          roundIntroUntil: null,
          updatedAt: new Date(nowMs).toISOString(),
          history: [...state.history, currentSnapshot].slice(-25),
          future: nextFuture,
        },
      };
    }

    case 'BAN_CARD': {
      const auth = canActorPerformTurnAction(state, actor, nowMs);
      if (!auth.allowed) {
        return fail(state, auth.reason!, auth.message!);
      }
      if (state.pendingSlotSelection) {
        return fail(
          state,
          'PENDING_SLOT_SELECTION',
          'Сначала завершите выбор слота для мультипозиционной карточки.',
        );
      }
      const turn = state.currentTurn!;
      if (turn.type !== 'BAN') {
        return fail(state, 'WRONG_TURN_PHASE', 'Сейчас фаза пика, а не бана.');
      }

      const round = state.rounds[state.currentRoundIndex]!;
      const card = round.cards.find((c) => c.id === action.cardId);
      if (!card) {
        return fail(state, 'CARD_NOT_FOUND', 'Карточка не найдена в текущем раунде.');
      }
      if (!isMarketEligibleCard(card, state.settings.excludeUntradeableCards !== false)) {
        return fail(state, 'CARD_NOT_FOUND', 'Эта карта недоступна на трансферном рынке.');
      }
      if (round.bannedCardIds.includes(card.id)) {
        return fail(state, 'CARD_ALREADY_BANNED', 'Эта карточка уже забанена.');
      }
      if (round.pickedCardIds[card.id]) {
        return fail(state, 'CARD_ALREADY_PICKED', 'Нельзя забанить уже выбранную карточку.');
      }

      const snapshot = createSnapshot(state, `Бан: ${card.name} (${state.players[turn.side].name})`);
      const updatedRounds = state.rounds.map(cloneRoundState);
      updatedRounds[state.currentRoundIndex]!.bannedCardIds.push(card.id);

      const cursor = advanceTurnCursor(updatedRounds, state.currentRoundIndex, state.currentStepIndex);
      const playerName = state.players[turn.side].name;
      const nextLog = appendLog(
        state.actionLog,
        round.roundNumber,
        'BAN_CARD',
        `${playerName} забанил ${card.name} (${card.tierCost} PTS)`,
        turn.side,
      );

      const isRoundTransition =
        cursor.status === 'IN_PROGRESS' && cursor.currentRoundIndex !== state.currentRoundIndex;
      const introMs = isRoundTransition ? resolveRoundIntroDurationMs(state.settings) : 0;
      const nextRoundIntroUntil =
        cursor.status === 'FINISHED'
          ? null
          : isRoundTransition && introMs > 0
            ? nowMs + introMs
            : null;

      return {
        ok: true,
        state: activateTimeoutDebuffIfNeeded({
          ...state,
          updatedAt: new Date(nowMs).toISOString(),
          status: cursor.status,
          roundIntroUntil: nextRoundIntroUntil,
          rounds: updatedRounds,
          currentRoundIndex: cursor.currentRoundIndex,
          currentStepIndex: cursor.currentStepIndex,
          currentTurn: cursor.currentTurn,
          pendingSlotSelection: null,
          timeoutDebuff: null,
          actionLog: nextLog,
          history: [...state.history, snapshot].slice(-25),
          future: [],
        }),
      };
    }

    case 'PICK_CARD': {
      const auth = canActorPerformTurnAction(state, actor, nowMs);
      if (!auth.allowed) {
        return fail(state, auth.reason!, auth.message!);
      }
      if (state.pendingSlotSelection) {
        return fail(
          state,
          'PENDING_SLOT_SELECTION',
          'Ожидается выбор слота для ранее выбранной мультипозиционной карточки.',
        );
      }

      const pickability = getCardPickability(state, action.cardId, undefined, nowMs);
      if (!pickability.allowed) {
        return fail(state, pickability.reason!, pickability.message!);
      }

      const round = state.rounds[state.currentRoundIndex]!;
      const card = round.cards.find((c) => c.id === action.cardId)!;
      const candidateSlots = pickability.candidateSlots!;
      const representativeSlotIds = pickability.representativeSlotIds!;

      if (action.slotId) {
        const chosenSlot = candidateSlots.find((s) => s.slotId === action.slotId);
        if (!chosenSlot) {
          return fail(
            state,
            'INVALID_SLOT',
            `Слот ${action.slotId} недоступен для карточки ${card.name} в этом раунде.`,
          );
        }
        return commitPickIntoSlot(state, card, chosenSlot.slotId, nowMs);
      }

      if (representativeSlotIds.length === 1) {
        return commitPickIntoSlot(state, card, representativeSlotIds[0]!, nowMs);
      }

      return {
        ok: true,
        awaitingSlotSelection: true,
        state: {
          ...state,
          updatedAt: new Date(nowMs).toISOString(),
          pendingSlotSelection: {
            side: state.currentTurn!.side,
            cardId: card.id,
            eligibleSlotIds: representativeSlotIds,
            isOutOfPosition: Boolean(pickability.isOutOfPosition),
          },
        },
      };
    }

    case 'SELECT_SLOT': {
      const auth = canActorPerformTurnAction(state, actor, nowMs);
      if (!auth.allowed) {
        return fail(state, auth.reason!, auth.message!);
      }
      if (!state.pendingSlotSelection) {
        return fail(state, 'NO_PENDING_SLOT_SELECTION', 'Нет активного ожидания выбора слота.');
      }

      const pending = state.pendingSlotSelection;
      const pickability = getCardPickability(state, pending.cardId, undefined, nowMs);
      if (!pickability.allowed) {
        return fail(state, pickability.reason!, pickability.message!);
      }

      const chosenSlot = pickability.candidateSlots!.find((s) => s.slotId === action.slotId);
      if (!chosenSlot) {
        return fail(
          state,
          'INVALID_SLOT',
          `Слот ${action.slotId} нельзя выбрать для текущей карточки.`,
        );
      }

      const round = state.rounds[state.currentRoundIndex]!;
      const card = round.cards.find((c) => c.id === pending.cardId)!;
      return commitPickIntoSlot(state, card, chosenSlot.slotId, nowMs);
    }

    case 'CANCEL_SLOT_SELECTION': {
      const auth = canActorPerformTurnAction(state, actor, nowMs);
      if (!auth.allowed) {
        return fail(state, auth.reason!, auth.message!);
      }
      if (!state.pendingSlotSelection) {
        return fail(state, 'NO_PENDING_SLOT_SELECTION', 'Нет активного ожидания выбора слота.');
      }
      return {
        ok: true,
        state: {
          ...state,
          updatedAt: new Date().toISOString(),
          pendingSlotSelection: null,
        },
      };
    }

    case 'SWAP_SLOTS': {
      if (state.status === 'FORMATION_VETO') {
        return fail(state, 'WRONG_TURN_PHASE', 'Перестановка слотов доступна после начала драфта.');
      }
      if (state.isPaused && state.status === 'IN_PROGRESS') {
        return fail(state, 'DRAFT_PAUSED', 'Драфт на паузе — перестановка временно заблокирована.');
      }
      if (state.controlMode === 'HOST_ONLY') {
        if (!actor.isHost) {
          return fail(state, 'UNAUTHORIZED_ACTION', 'Управление у ведущего (режим просмотра).');
        }
      } else {
        // В PLAYERS и LOCAL хост может переставлять свою сторону (и любую в LOCAL),
        // а подключённый игрок — строго только свой собственный состав; зрителям запрещено.
        const isLocalHost = actor.isHost && state.settings.appMode === 'LOCAL';
        if (!isLocalHost) {
          if (!actor.actorSide || actor.actorSide !== action.side) {
            return fail(
              state,
              'UNAUTHORIZED_ACTION',
              'Можно переставлять игроков только внутри собственного состава.',
            );
          }
        }
      }

      const { side, fromSlotId, toSlotId } = action;
      if (!fromSlotId || !toSlotId || fromSlotId === toSlotId) {
        return fail(state, 'INVALID_SLOT', 'Выберите два разных слота для перестановки.');
      }

      const currentPlayer = clonePlayerState(state.players[side]);
      const validSlotIds = new Set(currentPlayer.formation.slots.map((s) => s.slotId));
      const hasBenchCard = Boolean(
        currentPlayer.pandoraCard || currentPlayer.benchedCard || currentPlayer.optimalSquad.benchedCard,
      );
      const isValidTarget = (id: string) => validSlotIds.has(id) || (id === 'BENCH' && hasBenchCard);

      if (!isValidTarget(fromSlotId) || !isValidTarget(toSlotId)) {
        return fail(state, 'INVALID_SLOT', 'Указан недопустимый слот расстановки.');
      }

      // Если до этого отображался авто-подбор 11 из 12 (Пандора), сначала материализуем его в slots + benchedCard
      if (!currentPlayer.manualSlotArrangement) {
        if (currentPlayer.optimalSquad.benchedCard) {
          for (const assignment of currentPlayer.optimalSquad.startingAssignments) {
            currentPlayer.slots[assignment.slot.slotId] = assignment.card;
          }
          currentPlayer.benchedCard = currentPlayer.optimalSquad.benchedCard;
        } else {
          currentPlayer.benchedCard = currentPlayer.pandoraCard ?? null;
        }
      }

      const readSlotCard = (id: string): DraftCard | null =>
        id === 'BENCH' ? (currentPlayer.benchedCard ?? null) : (currentPlayer.slots[id] ?? null);
      const writeSlotCard = (id: string, value: DraftCard | null) => {
        if (id === 'BENCH') {
          currentPlayer.benchedCard = value;
        } else {
          currentPlayer.slots[id] = value;
        }
      };

      const cardA = readSlotCard(fromSlotId);
      const cardB = readSlotCard(toSlotId);
      if (!cardA && !cardB) {
        return fail(state, 'INVALID_SLOT', 'Оба выбранных слота пусты.');
      }

      const snapshot = createSnapshot(
        state,
        `Перестановка слотов (${currentPlayer.name}: ${fromSlotId} ↔ ${toSlotId})`,
      );

      writeSlotCard(fromSlotId, cardB);
      writeSlotCard(toSlotId, cardA);
      currentPlayer.manualSlotArrangement = true;

      const updatedPlayer = recomputePlayerOptimalSquad(currentPlayer);
      const labelOf = (id: string) =>
        id === 'BENCH'
          ? '12-й'
          : (updatedPlayer.formation.slots.find((s) => s.slotId === id)?.label ?? id);
      const roundNumber = state.rounds[state.currentRoundIndex]?.roundNumber ?? 1;
      const nextLog = appendLog(
        state.actionLog,
        roundNumber,
        'SWAP_SLOTS',
        `${updatedPlayer.name} переставил слоты ${labelOf(fromSlotId)} ↔ ${labelOf(toSlotId)} (химия ${updatedPlayer.optimalSquad.totalChemistry}/33)`,
        side,
      );

      return {
        ok: true,
        state: {
          ...state,
          updatedAt: new Date(nowMs).toISOString(),
          players: {
            ...state.players,
            [side]: updatedPlayer,
          },
          actionLog: nextLog,
          history: [...state.history, snapshot].slice(-25),
          future: [],
        },
      };
    }

    case 'OPEN_PANDORA': {
      const auth = canActorPerformTurnAction(state, actor, nowMs);
      if (!auth.allowed) {
        return fail(state, auth.reason!, auth.message!);
      }
      const side = state.currentTurn!.side;
      const check = canOpenPandora(state, side, nowMs);
      if (!check.allowed) {
        return fail(state, check.reason!, check.message!);
      }

      const player = state.players[side];
      const playerAlreadyHasGk = Object.values(player.slots).some((c) =>
        Boolean(c && c.positions.every((pos) => pos === 'GK')),
      );
      const pandoraMinPace = normalizePaceValue(state.settings.paceFilter?.minPace);
      const filterEligible = (pool: readonly DraftCard[], enforcePace: boolean): DraftCard[] =>
        pool.filter(
          (card) =>
            isMarketEligibleCard(card, state.settings.excludeUntradeableCards !== false) &&
            matchesLeagueFilter(card, state.settings.leagueFilter) &&
            (!enforcePace || matchesPaceFilter(card, pandoraMinPace)) &&
            !state.usedPandoraCardIds.includes(card.id) &&
            !hasDuplicateBasePlayer(player, card.basePlayerId) &&
            !(playerAlreadyHasGk && card.positions.every((pos) => pos === 'GK')),
        );

      let eligibleGood = filterEligible(state.pandoraPool.good, true);
      let eligibleWeak = filterEligible(state.pandoraPool.weak, true);
      if (eligibleGood.length === 0 && eligibleWeak.length === 0 && pandoraMinPace !== null) {
        eligibleGood = filterEligible(state.pandoraPool.good, false);
        eligibleWeak = filterEligible(state.pandoraPool.weak, false);
      }

      const roll1 = nextDeterministicRandom(state.rngState);
      const wantsGood = roll1.value < state.settings.pandoraGoodChance;

      let chosenOutcome: 'GOOD' | 'WEAK' = wantsGood ? 'GOOD' : 'WEAK';
      let candidates = wantsGood ? eligibleGood : eligibleWeak;

      if (candidates.length === 0) {
        chosenOutcome = wantsGood ? 'WEAK' : 'GOOD';
        candidates = wantsGood ? eligibleWeak : eligibleGood;
      }

      if (candidates.length === 0) {
        return fail(
          state,
          'PANDORA_POOL_EXHAUSTED',
          'В Ящике Пандоры не осталось карт без дубликатов.',
        );
      }

      const roll2 = nextDeterministicRandom(roll1.nextState);
      const pickedIndex = Math.floor(roll2.value * candidates.length);
      const drawnCard = candidates[pickedIndex]!;

      const snapshot = createSnapshot(state, `Пандора: ${drawnCard.name} (${player.name})`);
      const nextPlayerBase = clonePlayerState(player);
      nextPlayerBase.budget -= state.settings.pandoraCost;
      nextPlayerBase.pandoraUsed = true;
      nextPlayerBase.pandoraCard = drawnCard;
      nextPlayerBase.pandoraOutcome = chosenOutcome;
      if (nextPlayerBase.manualSlotArrangement) {
        nextPlayerBase.benchedCard = drawnCard;
      }

      const updatedPlayer = recomputePlayerOptimalSquad(nextPlayerBase);

      const roundNumber = state.rounds[state.currentRoundIndex]?.roundNumber ?? 1;
      const nextLog = appendLog(
        state.actionLog,
        roundNumber,
        'OPEN_PANDORA',
        `${updatedPlayer.name} открыл Ящик Пандоры (${state.settings.pandoraCost} PTS) и получил 12-го игрока: ${drawnCard.name} (${drawnCard.ovr} OVR)`,
        side,
      );

      return {
        ok: true,
        state: {
          ...state,
          updatedAt: new Date().toISOString(),
          players: {
            ...state.players,
            [side]: updatedPlayer,
          },
          usedPandoraCardIds: [...state.usedPandoraCardIds, drawnCard.id],
          rngState: roll2.nextState,
          actionLog: nextLog,
          history: [...state.history, snapshot].slice(-25),
          future: [],
        },
      };
    }

    default: {
      const exhaustiveCheck: never = action;
      return fail(state, 'UNAUTHORIZED_ACTION', `Неизвестное действие: ${String(exhaustiveCheck)}`);
    }
  }
}
