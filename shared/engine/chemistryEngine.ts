import { resolveFormation } from '../formations';
import type {
  CardChemistryBreakdown,
  CardImpactPreview,
  CardLinkDetail,
  ChemLinkType,
  ChemistryCalculationResult,
  ChemistryOptions,
  DraftCard,
  FormationId,
  FormationPreset,
  FormationSlot,
  ManagerConfig,
  OptimalSquadResult,
  Position,
  SlotAssignment,
} from '../types';

interface EffectiveCardWeights {
  guaranteedChemistry: 0 | 1 | 2 | 3;
  clubWeight: number;
  leagueWeight: number;
  nationWeight: number;
  allLeaguesBonus: number;
}

/** Определяет вклады карточки в счётчики химии (когда она стоит на родной позиции) */
function getCardWeights(card: DraftCard): EffectiveCardWeights {
  const profile = card.chemProfile;

  if (card.cardType === 'ICON') {
    return {
      guaranteedChemistry: profile?.guaranteedChemistry ?? 3,
      clubWeight: profile?.clubWeight ?? 0,
      leagueWeight: profile?.leagueWeight ?? 0,
      nationWeight: profile?.nationWeight ?? 2,
      allLeaguesBonus: profile?.allLeaguesBonus ?? 1,
    };
  }

  if (card.cardType === 'HERO') {
    return {
      guaranteedChemistry: profile?.guaranteedChemistry ?? 3,
      clubWeight: profile?.clubWeight ?? 0,
      leagueWeight: profile?.leagueWeight ?? 2,
      nationWeight: profile?.nationWeight ?? 1,
      allLeaguesBonus: profile?.allLeaguesBonus ?? 0,
    };
  }

  return {
    guaranteedChemistry: profile?.guaranteedChemistry ?? 0,
    clubWeight: profile?.clubWeight ?? 1,
    leagueWeight: profile?.leagueWeight ?? 1,
    nationWeight: profile?.nationWeight ?? 1,
    allLeaguesBonus: profile?.allLeaguesBonus ?? 0,
  };
}

/** Пороги клуба EA FC: 2 -> +1, 4 -> +2, 7 -> +3 */
function getClubPoints(count: number): number {
  if (count >= 7) return 3;
  if (count >= 4) return 2;
  if (count >= 2) return 1;
  return 0;
}

/** Пороги лиги EA FC: 3 -> +1, 5 -> +2, 8 -> +3 */
function getLeaguePoints(count: number): number {
  if (count >= 8) return 3;
  if (count >= 5) return 2;
  if (count >= 3) return 1;
  return 0;
}

/** Пороги нации EA FC: 2 -> +1, 5 -> +2, 8 -> +3 */
function getNationPoints(count: number): number {
  if (count >= 8) return 3;
  if (count >= 5) return 2;
  if (count >= 2) return 1;
  return 0;
}

function isRealLeague(card: DraftCard): boolean {
  return card.cardType !== 'ICON' && card.leagueId !== '' && card.leagueId !== 'icons';
}

function isRealClub(card: DraftCard): boolean {
  return (
    card.cardType !== 'ICON' &&
    card.cardType !== 'HERO' &&
    card.clubId !== '' &&
    card.clubId !== 'icon' &&
    !card.clubId.startsWith('hero_')
  );
}

/** Внутренний быстрый расчёт химии по списку слотов и конкретному тренеру */
function evaluateWithManager(
  assignments: readonly SlotAssignment[],
  manager: ManagerConfig | null,
): ChemistryCalculationResult {
  const clubCounts: Record<string, number> = {};
  const leagueCounts: Record<string, number> = {};
  const nationCounts: Record<string, number> = {};

  let allLeaguesBonus = 0;
  let inPositionCount = 0;
  let totalOvr = 0;
  let filledCount = 0;

  const presentRealLeagues = new Set<string>();
  const prepared: Array<{
    slot: FormationSlot;
    card: DraftCard;
    inPosition: boolean;
    weights: EffectiveCardWeights;
  }> = [];

  for (const { slot, card } of assignments) {
    if (!card) {
      continue;
    }
    filledCount += 1;
    totalOvr += card.ovr;

    const inPosition = card.positions.includes(slot.position);
    const weights = getCardWeights(card);
    prepared.push({ slot, card, inPosition, weights });

    // Вне своей позиции — химия 0 и вклад в счётчики 0 (включая Икон и Героев)
    if (!inPosition) {
      continue;
    }

    inPositionCount += 1;

    if (weights.clubWeight > 0 && isRealClub(card)) {
      clubCounts[card.clubId] = (clubCounts[card.clubId] ?? 0) + weights.clubWeight;
    }

    if (isRealLeague(card)) {
      presentRealLeagues.add(card.leagueId);
      if (weights.leagueWeight > 0) {
        leagueCounts[card.leagueId] = (leagueCounts[card.leagueId] ?? 0) + weights.leagueWeight;
      }
    }

    if (weights.nationWeight > 0 && card.nationId) {
      nationCounts[card.nationId] = (nationCounts[card.nationId] ?? 0) + weights.nationWeight;
    }

    if (weights.allLeaguesBonus > 0) {
      allLeaguesBonus += weights.allLeaguesBonus;
    }
  }

  // Иконы в позиции дают +1 ко ВСЕМ реальным лигам состава
  if (allLeaguesBonus > 0) {
    for (const leagueId of presentRealLeagues) {
      leagueCounts[leagueId] = (leagueCounts[leagueId] ?? 0) + allLeaguesBonus;
    }
  }

  // Тренер добавляет +1 к своей лиге и +1 к своей нации
  if (manager?.leagueId) {
    leagueCounts[manager.leagueId] = (leagueCounts[manager.leagueId] ?? 0) + 1;
  }
  if (manager?.nationId) {
    nationCounts[manager.nationId] = (nationCounts[manager.nationId] ?? 0) + 1;
  }

  let totalChemistry = 0;
  const cards: CardChemistryBreakdown[] = [];

  for (const item of prepared) {
    if (!item.inPosition) {
      cards.push({
        slotId: item.slot.slotId,
        slotPosition: item.slot.position,
        cardId: item.card.id,
        inPosition: false,
        chemistry: 0,
        clubPoints: 0,
        leaguePoints: 0,
        nationPoints: 0,
      });
      continue;
    }

    const clubPoints =
      item.weights.clubWeight > 0 && isRealClub(item.card)
        ? getClubPoints(clubCounts[item.card.clubId] ?? 0)
        : 0;
    const leaguePoints = isRealLeague(item.card)
      ? getLeaguePoints(leagueCounts[item.card.leagueId] ?? 0)
      : 0;
    const nationPoints = item.card.nationId
      ? getNationPoints(nationCounts[item.card.nationId] ?? 0)
      : 0;

    const rawPoints = clubPoints + leaguePoints + nationPoints;
    const finalChem = Math.min(3, Math.max(item.weights.guaranteedChemistry, rawPoints)) as
      | 0
      | 1
      | 2
      | 3;

    totalChemistry += finalChem;
    cards.push({
      slotId: item.slot.slotId,
      slotPosition: item.slot.position,
      cardId: item.card.id,
      inPosition: true,
      chemistry: finalChem,
      clubPoints,
      leaguePoints,
      nationPoints,
    });
  }

  const appliedManager =
    manager && (manager.leagueId || manager.nationId)
      ? {
          leagueId: manager.leagueId,
          leagueName: manager.leagueName,
          nationId: manager.nationId,
          nationName: manager.nationName,
        }
      : null;

  return {
    totalChemistry,
    inPositionCount,
    totalOvr,
    averageOvr: filledCount > 0 ? Number((totalOvr / filledCount).toFixed(2)) : 0,
    cards,
    clubCounts,
    leagueCounts,
    nationCounts,
    appliedManager,
  };
}

/**
 * Автоматический точный подбор оптимального тренера (+1 к одной лиге и +1 к одной нации).
 * Проверяются все пороговые лиги (счётчик 2/4/7) и нации (счётчик 1/4/7) игроков с химией < 3.
 */
function findOptimalManagerResult(
  assignments: readonly SlotAssignment[],
): ChemistryCalculationResult {
  const baseline = evaluateWithManager(assignments, null);

  const leagueNames = new Map<string, string>();
  const nationNames = new Map<string, string>();
  const candidateLeagues = new Set<string>();
  const candidateNations = new Set<string>();

  const chemByCardId = new Map<string, number>();
  for (const entry of baseline.cards) {
    chemByCardId.set(entry.cardId, entry.chemistry);
  }

  for (const { slot, card } of assignments) {
    if (!card || !card.positions.includes(slot.position)) {
      continue;
    }
    const currentChem = chemByCardId.get(card.id) ?? 0;
    if (currentChem >= 3) {
      continue;
    }

    if (isRealLeague(card)) {
      leagueNames.set(card.leagueId, card.leagueName);
      const count = baseline.leagueCounts[card.leagueId] ?? 0;
      if (count === 2 || count === 4 || count === 7) {
        candidateLeagues.add(card.leagueId);
      }
    }

    if (card.nationId) {
      nationNames.set(card.nationId, card.nationName);
      const count = baseline.nationCounts[card.nationId] ?? 0;
      if (count === 1 || count === 4 || count === 7) {
        candidateNations.add(card.nationId);
      }
    }
  }

  if (candidateLeagues.size === 0 && candidateNations.size === 0) {
    return baseline;
  }

  const leagueChoices: Array<string | undefined> = [
    undefined,
    ...Array.from(candidateLeagues).sort(),
  ];
  const nationChoices: Array<string | undefined> = [
    undefined,
    ...Array.from(candidateNations).sort(),
  ];

  let bestResult = baseline;
  let bestFieldCount = 0;

  for (const leagueId of leagueChoices) {
    for (const nationId of nationChoices) {
      if (!leagueId && !nationId) {
        continue;
      }
      const fieldCount = (leagueId ? 1 : 0) + (nationId ? 1 : 0);
      const candidate = evaluateWithManager(assignments, {
        leagueId,
        leagueName: leagueId ? leagueNames.get(leagueId) : undefined,
        nationId,
        nationName: nationId ? nationNames.get(nationId) : undefined,
      });

      if (
        candidate.totalChemistry > bestResult.totalChemistry ||
        (candidate.totalChemistry === bestResult.totalChemistry &&
          candidate.totalChemistry > baseline.totalChemistry &&
          fieldCount < bestFieldCount)
      ) {
        bestResult = candidate;
        bestFieldCount = fieldCount;
      }
    }
  }

  return bestResult;
}

/**
 * Чистый расчёт сыгранности состава EA FC (0–33) строго по правилам AGENTS.md
 * с поддержкой ручного тренера или автоматического подбора оптимального тренера.
 */
export function calculateLineupChemistry(
  assignments: readonly SlotAssignment[],
  options?: ChemistryOptions,
): ChemistryCalculationResult {
  if (options?.useOptimalManager) {
    return findOptimalManagerResult(assignments);
  }
  return evaluateWithManager(assignments, options?.manager ?? null);
}

interface SubsetOptimizationResult {
  startingAssignments: SlotAssignment[];
  chemistry: ChemistryCalculationResult;
  totalChemistry: number;
  inPositionCount: number;
  totalOvr: number;
  primaryMatches: number;
}

interface BestPlacementCandidate {
  totalChemistry: number;
  inPositionCount: number;
  primaryMatches: number;
  choice: (Position | null)[];
}

/**
 * Материализует выбранные позиции карточек в конкретные слоты схемы,
 * размещая не попавшие на родную позицию карты в оставшиеся свободные слоты.
 */
function materializeAssignments(
  formation: FormationPreset,
  orderedCards: readonly DraftCard[],
  chosenPosByIndex: readonly (Position | null)[],
): SlotAssignment[] {
  const buckets = new Map<Position, FormationSlot[]>();
  for (const slot of formation.slots) {
    const list = buckets.get(slot.position);
    if (list) {
      list.push(slot);
    } else {
      buckets.set(slot.position, [slot]);
    }
  }

  const assignedBySlotId = new Map<string, DraftCard>();
  const outOfPositionCards: DraftCard[] = [];

  for (let i = 0; i < orderedCards.length; i += 1) {
    const card = orderedCards[i]!;
    const pos = chosenPosByIndex[i]!;
    if (pos) {
      const slotList = buckets.get(pos);
      const freeSlot = slotList?.find((slot) => !assignedBySlotId.has(slot.slotId));
      if (freeSlot) {
        assignedBySlotId.set(freeSlot.slotId, card);
        continue;
      }
    }
    outOfPositionCards.push(card);
  }

  let oopCursor = 0;
  return formation.slots.map((slot) => {
    const nativeCard = assignedBySlotId.get(slot.slotId);
    if (nativeCard) {
      return { slot, card: nativeCard };
    }
    if (oopCursor < outOfPositionCards.length) {
      const fallbackCard = outOfPositionCards[oopCursor]!;
      oopCursor += 1;
      return { slot, card: fallbackCard };
    }
    return { slot, card: null };
  });
}

const ALL_POSITIONS: readonly Position[] = [
  'GK',
  'CB',
  'LB',
  'RB',
  'CDM',
  'CM',
  'CAM',
  'LM',
  'RM',
  'LW',
  'RW',
  'ST',
];

function findNonNativePosition(card: DraftCard): Position {
  for (const pos of ALL_POSITIONS) {
    if (!card.positions.includes(pos)) {
      return pos;
    }
  }
  return 'GK';
}

/**
 * Поиск оптимальной расстановки для подмножества из k <= 11 карточек
 * с backtracking по слотам схемы и дедупликацией одинаковых позиций.
 */
function optimizeSubsetPlacement(
  subset: readonly DraftCard[],
  formation: FormationPreset,
  options?: ChemistryOptions,
): SubsetOptimizationResult {
  const initialCapacity = new Map<Position, number>();
  for (const slot of formation.slots) {
    initialCapacity.set(slot.position, (initialCapacity.get(slot.position) ?? 0) + 1);
  }

  const cardEntries = subset.map((card, originalIndex) => {
    const seen = new Set<Position>();
    const validPositions: Position[] = [];
    for (const pos of card.positions) {
      if (initialCapacity.has(pos) && !seen.has(pos)) {
        seen.add(pos);
        validPositions.push(pos);
      }
    }
    return { card, originalIndex, validPositions };
  });

  // Сортировка MRV: сначала карточки с наименьшим количеством подходящих позиций
  cardEntries.sort((a, b) => {
    if (a.validPositions.length !== b.validPositions.length) {
      return a.validPositions.length - b.validPositions.length;
    }
    if (b.card.ovr !== a.card.ovr) {
      return b.card.ovr - a.card.ovr;
    }
    return a.originalIndex - b.originalIndex;
  });

  const orderedCards = cardEntries.map((entry) => entry.card);
  const validPositionsByIdx = cardEntries.map((entry) => entry.validPositions);
  const n = orderedCards.length;

  // Подсчёт спроса на каждую позицию (нужен, чтобы не ветвиться на «вне позиции» без конкуренции)
  const demandByPos = new Map<Position, number>();
  for (const validList of validPositionsByIdx) {
    for (const pos of validList) {
      demandByPos.set(pos, (demandByPos.get(pos) ?? 0) + 1);
    }
  }

  // Суффиксная верхняя граница числа игроков, потенциально способных встать в позицию
  const remainingPlaceable = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    remainingPlaceable[i] =
      remainingPlaceable[i + 1]! + (validPositionsByIdx[i]!.length > 0 ? 1 : 0);
  }

  const remainingCap = new Map<Position, number>(initialCapacity);
  const currentChoice = new Array<Position | null>(n).fill(null);

  // Кэш химии по битовой маске in-position карточек
  const maskChemistryCache = new Map<number, number>();
  const bestPrimaryForMask = new Map<number, number>();
  const bestHolder: { value: BestPlacementCandidate | null } = { value: null };

  const evaluateMaskChemistry = (inPosMask: number): number => {
    const cached = maskChemistryCache.get(inPosMask);
    if (cached !== undefined) {
      return cached;
    }

    const syntheticAssignments: SlotAssignment[] = [];
    for (let i = 0; i < n; i += 1) {
      const card = orderedCards[i]!;
      const isInPos = (inPosMask & (1 << i)) !== 0;
      const slotPosition: Position = isInPos ? currentChoice[i]! : findNonNativePosition(card);
      syntheticAssignments.push({
        slot: {
          slotId: `tmp_${i}`,
          position: slotPosition,
          label: slotPosition,
          x: 0,
          y: 0,
          roundIndex: 0,
        },
        card,
      });
    }

    const result = calculateLineupChemistry(syntheticAssignments, options);
    maskChemistryCache.set(inPosMask, result.totalChemistry);
    return result.totalChemistry;
  };

  const dfs = (
    idx: number,
    inPosMask: number,
    inPosCount: number,
    primaryMatches: number,
  ): void => {
    const currentBest = bestHolder.value;
    if (currentBest !== null) {
      const maxInPos = inPosCount + remainingPlaceable[idx]!;
      const maxChem = maxInPos * 3;
      if (maxChem < currentBest.totalChemistry) {
        return;
      }
      if (maxChem === currentBest.totalChemistry && maxInPos < currentBest.inPositionCount) {
        return;
      }
    }

    if (idx === n) {
      const prevPrimary = bestPrimaryForMask.get(inPosMask);
      if (prevPrimary !== undefined && prevPrimary >= primaryMatches) {
        return;
      }
      bestPrimaryForMask.set(inPosMask, primaryMatches);

      const totalChemistry = evaluateMaskChemistry(inPosMask);
      const latestBest = bestHolder.value;
      if (
        latestBest === null ||
        totalChemistry > latestBest.totalChemistry ||
        (totalChemistry === latestBest.totalChemistry && inPosCount > latestBest.inPositionCount) ||
        (totalChemistry === latestBest.totalChemistry &&
          inPosCount === latestBest.inPositionCount &&
          primaryMatches > latestBest.primaryMatches)
      ) {
        bestHolder.value = {
          totalChemistry,
          inPositionCount: inPosCount,
          primaryMatches,
          choice: [...currentChoice],
        };
      }
      return;
    }

    const card = orderedCards[idx]!;
    const validPositions = validPositionsByIdx[idx]!;
    let placedInAtLeastOne = false;
    let hasContestedPosition = false;

    for (const pos of validPositions) {
      const cap = remainingCap.get(pos) ?? 0;
      if ((demandByPos.get(pos) ?? 0) > (initialCapacity.get(pos) ?? 0)) {
        hasContestedPosition = true;
      }
      if (cap > 0) {
        placedInAtLeastOne = true;
        remainingCap.set(pos, cap - 1);
        currentChoice[idx] = pos;
        const isPrimary = card.positions[0] === pos ? 1 : 0;
        dfs(idx + 1, inPosMask | (1 << idx), inPosCount + 1, primaryMatches + isPrimary);
        remainingCap.set(pos, cap);
      }
    }

    // Пробуем оставить карту вне позиции только если она никуда не влезла
    // ИЛИ если за её позиции конкурируют другие карты подмножества
    if (!placedInAtLeastOne || hasContestedPosition) {
      currentChoice[idx] = null;
      dfs(idx + 1, inPosMask, inPosCount, primaryMatches);
    }
  };

  dfs(0, 0, 0, 0);

  const resolvedBest = bestHolder.value;
  const finalChoice = resolvedBest ? resolvedBest.choice : new Array<Position | null>(n).fill(null);
  const startingAssignments = materializeAssignments(formation, orderedCards, finalChoice);
  const chemistry = calculateLineupChemistry(startingAssignments, options);

  return {
    startingAssignments,
    chemistry,
    totalChemistry: chemistry.totalChemistry,
    inPositionCount: chemistry.inPositionCount,
    totalOvr: chemistry.totalOvr,
    primaryMatches: resolvedBest ? resolvedBest.primaryMatches : 0,
  };
}

function isBetterSquadCandidate(
  candidate: SubsetOptimizationResult,
  currentBest: SubsetOptimizationResult | null,
): boolean {
  if (!currentBest) {
    return true;
  }
  // Тай-брейкеры AGENTS.md: макс. химия -> макс. в позиции -> макс. сумма OVR -> родные основные позиции
  if (candidate.totalChemistry !== currentBest.totalChemistry) {
    return candidate.totalChemistry > currentBest.totalChemistry;
  }
  if (candidate.inPositionCount !== currentBest.inPositionCount) {
    return candidate.inPositionCount > currentBest.inPositionCount;
  }
  if (candidate.totalOvr !== currentBest.totalOvr) {
    return candidate.totalOvr > currentBest.totalOvr;
  }
  return candidate.primaryMatches > currentBest.primaryMatches;
}

/**
 * Автоматический подбор оптимального состава:
 * - при <= 11 картах ищет лучшую расстановку по слотам схемы;
 * - при 12 картах (с 12-м игроком из Ящика Пандоры) перебирает все 12 подмножеств по 11 карт
 *   с backtracking по слотам и дедупликацией одинаковых позиций.
 * Тай-брейкеры: макс. химия -> макс. в позиции -> макс. сумма OVR.
 */
export function findOptimalSquadChemistry(
  cards: readonly DraftCard[],
  formationInput: FormationPreset | FormationId,
  options?: ChemistryOptions,
): OptimalSquadResult {
  const formation = resolveFormation(formationInput);

  if (cards.length <= formation.slots.length) {
    const result = optimizeSubsetPlacement(cards, formation, options);
    return {
      startingAssignments: result.startingAssignments,
      benchedCard: null,
      chemistry: result.chemistry,
      totalChemistry: result.totalChemistry,
      inPositionCount: result.inPositionCount,
      totalOvr: result.totalOvr,
    };
  }

  // Перебор всех 12 подмножеств по 11 карточек (оставляя 1 карту на скамейке)
  let bestResult: SubsetOptimizationResult | null = null;
  let bestBenchedCard: DraftCard | null = null;

  for (let omitIndex = 0; omitIndex < cards.length; omitIndex += 1) {
    const subset = cards.filter((_, idx) => idx !== omitIndex);
    const evaluated = optimizeSubsetPlacement(subset, formation, options);

    if (isBetterSquadCandidate(evaluated, bestResult)) {
      bestResult = evaluated;
      bestBenchedCard = cards[omitIndex]!;
    }
  }

  const resolved = bestResult!;
  return {
    startingAssignments: resolved.startingAssignments,
    benchedCard: bestBenchedCard,
    chemistry: resolved.chemistry,
    totalChemistry: resolved.totalChemistry,
    inPositionCount: resolved.inPositionCount,
    totalOvr: resolved.totalOvr,
  };
}

/** Определяет типы линков (club / league / nation / icon) между двумя карточками */
export function getCardLinkTypes(cardA: DraftCard, cardB: DraftCard): ChemLinkType[] {
  const links: ChemLinkType[] = [];

  const aIsIcon = cardA.cardType === 'ICON';
  const bIsIcon = cardB.cardType === 'ICON';

  // Икона даёт +1 ко всем лигам любого не-Икона игрока
  if ((aIsIcon && isRealLeague(cardB)) || (bIsIcon && isRealLeague(cardA))) {
    links.push('icon');
  }

  if (isRealClub(cardA) && isRealClub(cardB) && cardA.clubId === cardB.clubId) {
    links.push('club');
  }

  if (isRealLeague(cardA) && isRealLeague(cardB) && cardA.leagueId === cardB.leagueId) {
    links.push('league');
  }

  if (cardA.nationId && cardB.nationId && cardA.nationId === cardB.nationId) {
    links.push('nation');
  }

  return links;
}

/**
 * Живое превью влияния карточки при наведении на доске:
 * возвращает список id карт состава с общими линками (club / league / nation / icon)
 * и дельту итоговой сыгранности (newChem - oldChem).
 */
export function previewCardImpact(
  currentCards: readonly DraftCard[],
  candidateCard: DraftCard,
  formationInput: FormationPreset | FormationId,
  useOptimalManager = false,
): CardImpactPreview {
  const formation = resolveFormation(formationInput);
  const options: ChemistryOptions = { useOptimalManager };

  const currentResult = findOptimalSquadChemistry(currentCards, formation, options);
  const projectedCards = currentCards.some((card) => card.id === candidateCard.id)
    ? [...currentCards]
    : [...currentCards, candidateCard];
  const projectedResult = findOptimalSquadChemistry(projectedCards, formation, options);

  const links: CardLinkDetail[] = [];
  const linkedCardIds: string[] = [];

  for (const existingCard of currentCards) {
    if (existingCard.id === candidateCard.id) {
      continue;
    }
    const linkTypes = getCardLinkTypes(candidateCard, existingCard);
    if (linkTypes.length > 0) {
      links.push({ cardId: existingCard.id, linkTypes });
      linkedCardIds.push(existingCard.id);
    }
  }

  return {
    oldChemistry: currentResult.totalChemistry,
    newChemistry: projectedResult.totalChemistry,
    chemistryDelta: projectedResult.totalChemistry - currentResult.totalChemistry,
    linkedCardIds,
    links,
    projectedResult,
  };
}
