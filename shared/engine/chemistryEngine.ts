import { resolveFormation } from '../formations';
import type {
  CardChemistryBreakdown,
  CardChemistryType,
  CardImpactPreview,
  CardLinkDetail,
  ChemLinkType,
  ChemistryCalculationResult,
  DraftCard,
  FormationId,
  FormationPreset,
  FormationSlot,
  OptimalSquadResult,
  Position,
  SlotAssignment,
} from '../types';

/** Идентификаторы редкостей Icon в EA FC 27 (Base, Barclaysmen, WW, WW Red, Thunderstruck, Champion Int.) */
export const ICON_RARITY_IDS = new Set<number>([12, 21, 35, 53, 157, 161]);

/** Идентификаторы чисто-Hero редкостей в EA FC 27 (без смешанных промо вроде 54/55) */
export const HERO_RARITY_IDS = new Set<number>([18, 67, 70, 72, 168]);

/** Идентификаторы редкостей Hall of FUT в EA FC 27 (Base Hall of FUT = 9, Hall of FUT: Unleashed = 10) */
export const HALL_OF_FUT_RARITY_IDS = new Set<number>([9, 10]);

/** Специальные клубные ID, не являющиеся обычными клубами */
export const ICON_CLUB_ID = '112658';
export const HERO_CLUB_ID = '114605';
export const HALL_OF_FUT_CLUB_ID = '132794';

export interface CardChemistryProfile {
  chemistryType: CardChemistryType;
  isAlwaysFullChemOnPosition: boolean;
  guaranteedChemistry: 0 | 1 | 2 | 3;
  clubLinkWeight: number;
  leagueLinkWeight: number;
  nationLinkWeight: number;
  allLeaguesBonus: number;
}

/**
 * Единая функция определения химического типа карты по правилам EA FC 27:
 * `'icon' | 'hero' | 'hall_of_fut' | 'standard'`.
 */
export function getCardChemistryType(
  card: Pick<
    DraftCard,
    'cardType' | 'chemType' | 'rarityId' | 'rarityName' | 'promoName' | 'clubId' | 'clubName' | 'leagueId'
  >,
): CardChemistryType {
  if (
    card.chemType === 'icon' ||
    card.chemType === 'hero' ||
    card.chemType === 'hall_of_fut' ||
    card.chemType === 'standard'
  ) {
    return card.chemType;
  }

  const clubId = String(card.clubId ?? '').trim().toLowerCase();
  const leagueId = String(card.leagueId ?? '').trim().toLowerCase();
  const rarityText = `${card.rarityName ?? ''} ${card.promoName ?? ''}`.trim();
  const clubText = String(card.clubName ?? '').trim();

  // 1. ICON (проверяется до HERO, чтобы гибридные записи с leagueId='icons' вроде Louisa Necib оставались ICON)
  if (
    card.cardType === 'ICON' ||
    clubId === ICON_CLUB_ID ||
    clubId === 'icon' ||
    leagueId === 'icons' ||
    (typeof card.rarityId === 'number' && ICON_RARITY_IDS.has(card.rarityId)) ||
    /\bicons?\b/i.test(rarityText)
  ) {
    return 'icon';
  }

  // 2. HALL OF FUT (Base Hall of FUT = 9, Hall of FUT: Unleashed = 10, clubId = 132794)
  if (
    (typeof card.rarityId === 'number' && HALL_OF_FUT_RARITY_IDS.has(card.rarityId)) ||
    clubId === HALL_OF_FUT_CLUB_ID ||
    /hall\s*of\s*fut/i.test(rarityText) ||
    /hall\s*of\s*fut/i.test(clubText)
  ) {
    return 'hall_of_fut';
  }

  // 3. HERO (включая промо-версии с cardType='HERO' или clubId='114605')
  if (
    card.cardType === 'HERO' ||
    clubId === HERO_CLUB_ID ||
    clubId.startsWith('hero_') ||
    (typeof card.rarityId === 'number' && HERO_RARITY_IDS.has(card.rarityId)) ||
    /\bhero(?:es)?\b/i.test(rarityText)
  ) {
    return 'hero';
  }

  return 'standard';
}

/**
 * Возвращает полный химический профиль и веса линков карты по актуальным правилам EA FC 27:
 * - `icon`: на своей позиции 3/3, +1 ко ВСЕМ лигам состава, +1 к своей нации, 0 к клубу;
 * - `hero` и `hall_of_fut`: на своей позиции 3/3, +1 к своей лиге, +1 к своей нации, 0 к клубу;
 * - `standard`: по порогам Клуб (2/4/7), Лига (3/5/8), Нация (2/5/8), вклад +1/+1/+1.
 */
export function getCardChemistryProfile(card: DraftCard): CardChemistryProfile {
  const chemistryType = getCardChemistryType(card);
  const override = card.chemProfile;

  if (chemistryType === 'icon') {
    const guaranteedChemistry = override?.guaranteedChemistry ?? 3;
    return {
      chemistryType,
      isAlwaysFullChemOnPosition: guaranteedChemistry >= 3,
      guaranteedChemistry,
      clubLinkWeight: override?.clubWeight ?? 0,
      leagueLinkWeight: override?.leagueWeight ?? 0,
      nationLinkWeight: override?.nationWeight ?? 1,
      allLeaguesBonus: override?.allLeaguesBonus ?? 1,
    };
  }

  if (chemistryType === 'hall_of_fut' || chemistryType === 'hero') {
    const guaranteedChemistry = override?.guaranteedChemistry ?? 3;
    return {
      chemistryType,
      isAlwaysFullChemOnPosition: guaranteedChemistry >= 3,
      guaranteedChemistry,
      clubLinkWeight: override?.clubWeight ?? 0,
      leagueLinkWeight: override?.leagueWeight ?? 1,
      nationLinkWeight: override?.nationWeight ?? 1,
      allLeaguesBonus: override?.allLeaguesBonus ?? 0,
    };
  }

  const guaranteedChemistry = override?.guaranteedChemistry ?? 0;
  return {
    chemistryType: 'standard',
    isAlwaysFullChemOnPosition: guaranteedChemistry >= 3,
    guaranteedChemistry,
    clubLinkWeight: override?.clubWeight ?? 1,
    leagueLinkWeight: override?.leagueWeight ?? 1,
    nationLinkWeight: override?.nationWeight ?? 1,
    allLeaguesBonus: override?.allLeaguesBonus ?? 0,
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
  const chemType = getCardChemistryType(card);
  const leagueId = String(card.leagueId ?? '').trim().toLowerCase();
  return chemType !== 'icon' && leagueId !== '' && leagueId !== 'icons';
}

function isRealClub(card: DraftCard): boolean {
  const chemType = getCardChemistryType(card);
  const clubId = String(card.clubId ?? '').trim().toLowerCase();
  return (
    chemType === 'standard' &&
    clubId !== '' &&
    clubId !== 'icon' &&
    clubId !== ICON_CLUB_ID &&
    clubId !== HERO_CLUB_ID &&
    clubId !== HALL_OF_FUT_CLUB_ID &&
    !clubId.startsWith('hero_')
  );
}

/** Нормализация кода позиции для строгого точного сравнения ('LB' != 'RB', 'LM' != 'LW') */
export function normalizePositionCode(pos: string | undefined | null): string {
  return String(pos ?? '').trim().toUpperCase();
}

/**
 * Строгая проверка совпадения позиции слота с массивом `card.positions`:
 * карта считается на своей позиции ТОЛЬКО при точном наличии кода `slotPosition` в `card.positions`.
 */
export function isCardInSlotPosition(
  card: Pick<DraftCard, 'positions'>,
  slotPosition: Position | string,
): boolean {
  const target = normalizePositionCode(slotPosition);
  if (!target || !Array.isArray(card.positions)) {
    return false;
  }
  return card.positions.some((pos) => normalizePositionCode(pos) === target);
}

/**
 * Чистый расчёт сыгранности состава EA FC 27 (0–33) строго по фактическим слотам на поле (без тренера):
 * - Вне своей позиции: личная химия строго 0/3 и вклад строго 0 (включая Icon, Hero, Hall of FUT);
 * - Пороги: Клуб 2/4/7, Лига 3/5/8, Нация 2/5/8;
 * - Icon в позиции: 3/3 себе, +1 ко всем лигам состава, +1 к нации;
 * - Hero / Hall of FUT в позиции: 3/3 себе, +1 к своей лиге, +1 к своей нации, 0 к клубу.
 */
export function calculateLineupChemistry(
  assignments: readonly SlotAssignment[],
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
    profile: CardChemistryProfile;
  }> = [];

  for (const { slot, card } of assignments) {
    if (!card) {
      continue;
    }
    filledCount += 1;
    totalOvr += card.ovr;

    const inPosition = isCardInSlotPosition(card, slot.position);
    const profile = getCardChemistryProfile(card);
    prepared.push({ slot, card, inPosition, profile });

    // Вне своей позиции — химия 0 и вклад в счётчики 0 (включая Icon, Hero и Hall of FUT)
    if (!inPosition) {
      continue;
    }

    inPositionCount += 1;

    if (profile.clubLinkWeight > 0 && isRealClub(card)) {
      clubCounts[card.clubId] = (clubCounts[card.clubId] ?? 0) + profile.clubLinkWeight;
    }

    if (isRealLeague(card)) {
      presentRealLeagues.add(card.leagueId);
      if (profile.leagueLinkWeight > 0) {
        leagueCounts[card.leagueId] = (leagueCounts[card.leagueId] ?? 0) + profile.leagueLinkWeight;
      }
    }

    if (profile.nationLinkWeight > 0 && card.nationId) {
      nationCounts[card.nationId] = (nationCounts[card.nationId] ?? 0) + profile.nationLinkWeight;
    }

    if (profile.allLeaguesBonus > 0) {
      allLeaguesBonus += profile.allLeaguesBonus;
    }
  }

  // Иконы в позиции дают +1 ко ВСЕМ реальным лигам состава
  if (allLeaguesBonus > 0) {
    for (const leagueId of presentRealLeagues) {
      leagueCounts[leagueId] = (leagueCounts[leagueId] ?? 0) + allLeaguesBonus;
    }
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
      item.profile.clubLinkWeight > 0 && isRealClub(item.card)
        ? getClubPoints(clubCounts[item.card.clubId] ?? 0)
        : 0;
    const leaguePoints = isRealLeague(item.card)
      ? getLeaguePoints(leagueCounts[item.card.leagueId] ?? 0)
      : 0;
    const nationPoints = item.card.nationId
      ? getNationPoints(nationCounts[item.card.nationId] ?? 0)
      : 0;

    const rawPoints = clubPoints + leaguePoints + nationPoints;
    const finalChem = Math.min(3, Math.max(item.profile.guaranteedChemistry, rawPoints)) as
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

  return {
    totalChemistry,
    inPositionCount,
    totalOvr,
    averageOvr: filledCount > 0 ? Number((totalOvr / filledCount).toFixed(2)) : 0,
    cards,
    clubCounts,
    leagueCounts,
    nationCounts,
    appliedManager: null,
  };
}

/** Псевдоним расчёта сыгранности команды строго по фактическим слотам расстановки */
export const calculateTeamChemistry = calculateLineupChemistry;

/**
 * Расчёт сыгранности состава строго по фактической расстановке `slots` на поле
 * без какой-либо скрытой перетасовки карт на другие слоты.
 */
export function evaluateSlottedSquadChemistry(
  slots: Readonly<Record<string, DraftCard | null>>,
  formationInput: FormationPreset | FormationId,
  benchedCard: DraftCard | null = null,
): OptimalSquadResult {
  const formation = resolveFormation(formationInput);
  const startingAssignments: SlotAssignment[] = formation.slots.map((slot) => ({
    slot,
    card: slots[slot.slotId] ?? null,
  }));
  const chemistry = calculateLineupChemistry(startingAssignments);

  return {
    startingAssignments,
    benchedCard,
    chemistry,
    totalChemistry: chemistry.totalChemistry,
    inPositionCount: chemistry.inPositionCount,
    totalOvr: chemistry.totalOvr,
  };
}

/**
 * Умная авто-расстановка массива карточек по слотам схемы:
 * ставит максимум карт на родные позиции (макс. химия -> макс. в позиции -> сумма OVR),
 * а не поместившиеся карты (например, второго чистого LB) кладёт в оставшиеся слоты (RB) с 0/3 и 0 линков.
 */
export function assignCardsToFormationSlots(
  cards: readonly DraftCard[],
  formationInput: FormationPreset | FormationId,
): {
  slots: Record<string, DraftCard | null>;
  benchedCard: DraftCard | null;
  optimalSquad: OptimalSquadResult;
} {
  const optimalSquad = findOptimalSquadChemistry(cards, formationInput);
  const slots: Record<string, DraftCard | null> = {};
  for (const assignment of optimalSquad.startingAssignments) {
    slots[assignment.slot.slotId] = assignment.card;
  }
  return {
    slots,
    benchedCard: optimalSquad.benchedCard,
    optimalSquad,
  };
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

  const demandByPos = new Map<Position, number>();
  for (const validList of validPositionsByIdx) {
    for (const pos of validList) {
      demandByPos.set(pos, (demandByPos.get(pos) ?? 0) + 1);
    }
  }

  const remainingPlaceable = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    remainingPlaceable[i] =
      remainingPlaceable[i + 1]! + (validPositionsByIdx[i]!.length > 0 ? 1 : 0);
  }

  const remainingCap = new Map<Position, number>(initialCapacity);
  const currentChoice = new Array<Position | null>(n).fill(null);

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

    const result = calculateLineupChemistry(syntheticAssignments);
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

    if (!placedInAtLeastOne || hasContestedPosition) {
      currentChoice[idx] = null;
      dfs(idx + 1, inPosMask, inPosCount, primaryMatches);
    }
  };

  dfs(0, 0, 0, 0);

  const resolvedBest = bestHolder.value;
  const finalChoice = resolvedBest ? resolvedBest.choice : new Array<Position | null>(n).fill(null);
  const startingAssignments = materializeAssignments(formation, orderedCards, finalChoice);
  const chemistry = calculateLineupChemistry(startingAssignments);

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
 * Автоматический подбор оптимального состава (строго по 11 игрокам без тренера):
 * - при <= 11 картах ищет лучшую расстановку по слотам схемы;
 * - при 12 картах (с 12-м игроком из Ящика Пандоры) перебирает все 12 подмножеств по 11 карт.
 * Тай-брейкеры: макс. химия -> макс. в позиции -> макс. сумма OVR.
 */
export function findOptimalSquadChemistry(
  cards: readonly DraftCard[],
  formationInput: FormationPreset | FormationId,
): OptimalSquadResult {
  const formation = resolveFormation(formationInput);

  if (cards.length <= formation.slots.length) {
    const result = optimizeSubsetPlacement(cards, formation);
    return {
      startingAssignments: result.startingAssignments,
      benchedCard: null,
      chemistry: result.chemistry,
      totalChemistry: result.totalChemistry,
      inPositionCount: result.inPositionCount,
      totalOvr: result.totalOvr,
    };
  }

  let bestResult: SubsetOptimizationResult | null = null;
  let bestBenchedCard: DraftCard | null = null;

  for (let omitIndex = 0; omitIndex < cards.length; omitIndex += 1) {
    const subset = cards.filter((_, idx) => idx !== omitIndex);
    const evaluated = optimizeSubsetPlacement(subset, formation);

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

  const aType = getCardChemistryType(cardA);
  const bType = getCardChemistryType(cardB);
  const aIsIcon = aType === 'icon';
  const bIsIcon = bType === 'icon';

  // Икона даёт +1 ко всем лигам любого игрока с реальной лигой (включая Hero и Hall of FUT)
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

export interface PreviewCardImpactOptions {
  /** Фактические слоты игрока на поле (для точной проверки inPosition и исключения линков от вне-позиционных карт) */
  currentSlots?: Readonly<Record<string, DraftCard | null>>;
  /** ID слотов текущего раунда, куда может встать наведённая карточка */
  roundSlotIds?: readonly string[];
  /** Если true — игрок вручную переставлял слоты, авто-обмен при превью не применяется */
  manualSlotArrangement?: boolean;
  /** 12-й игрок на скамейке (если уже открыт) */
  benchedCard?: DraftCard | null;
}

/**
 * Живое превью влияния карточки при наведении на доске (строго без авто-тренера):
 * возвращает список id карт состава с общими линками (club / league / nation / icon)
 * и дельту итоговой сыгранности (newChem - oldChem).
 * При передаче `options.currentSlots` учитывает реальные слоты: игроки вне своей позиции
 * не дают линков и не подсвечиваются, а кандидат проверяется строго на доступных слотах раунда.
 */
export function previewCardImpact(
  currentCards: readonly DraftCard[],
  candidateCard: DraftCard,
  formationInput: FormationPreset | FormationId,
  options?: PreviewCardImpactOptions,
): CardImpactPreview {
  const formation = resolveFormation(formationInput);

  if (options?.currentSlots) {
    const currentResult = evaluateSlottedSquadChemistry(
      options.currentSlots,
      formation,
      options.benchedCard ?? null,
    );

    const projectedSlots: Record<string, DraftCard | null> = { ...options.currentSlots };
    const alreadyOnPitch = Object.values(projectedSlots).some((c) => c?.id === candidateCard.id);

    let candidatePlacedInPosition = false;
    if (!alreadyOnPitch) {
      const roundSet = options.roundSlotIds && options.roundSlotIds.length > 0
        ? new Set(options.roundSlotIds)
        : null;
      const candidateEmptySlots = formation.slots.filter(
        (slot) => !projectedSlots[slot.slotId] && (!roundSet || roundSet.has(slot.slotId)),
      );
      const isPureGk =
        candidateCard.positions.length > 0 &&
        candidateCard.positions.every((p) => normalizePositionCode(p) === 'GK');
      const roleSlots = isPureGk
        ? candidateEmptySlots.filter((s) => s.position === 'GK')
        : candidateEmptySlots.filter((s) => s.position !== 'GK');
      const poolSlots = roleSlots.length > 0 ? roleSlots : candidateEmptySlots;
      const nativeSlot = poolSlots.find((s) => isCardInSlotPosition(candidateCard, s.position));
      const chosenSlot = nativeSlot ?? poolSlots[0];

      if (chosenSlot) {
        projectedSlots[chosenSlot.slotId] = candidateCard;
        candidatePlacedInPosition = isCardInSlotPosition(candidateCard, chosenSlot.position);

        // Если пользователь не фиксировал расстановку вручную и новая карта встала вне позиции,
        // проверяем умный взаимовыгодный обмен с уже стоящей на поле мультипозиционной картой
        if (!candidatePlacedInPosition && !options.manualSlotArrangement) {
          for (const otherSlot of formation.slots) {
            if (otherSlot.slotId === chosenSlot.slotId) continue;
            const otherCard = projectedSlots[otherSlot.slotId];
            if (!otherCard) continue;
            if (
              isCardInSlotPosition(candidateCard, otherSlot.position) &&
              isCardInSlotPosition(otherCard, chosenSlot.position)
            ) {
              projectedSlots[otherSlot.slotId] = candidateCard;
              projectedSlots[chosenSlot.slotId] = otherCard;
              candidatePlacedInPosition = true;
              break;
            }
          }
        }
      }
    }

    const projectedResult = evaluateSlottedSquadChemistry(
      projectedSlots,
      formation,
      options.benchedCard ?? null,
    );

    const inPosCardIds = new Set(
      currentResult.chemistry.cards.filter((c) => c.inPosition).map((c) => c.cardId),
    );
    const links: CardLinkDetail[] = [];
    const linkedCardIds: string[] = [];

    // Если сам кандидат встаёт вне позиции, он даёт 0 линков; карты на поле вне позиции тоже не дают линков
    if (candidatePlacedInPosition) {
      for (const assignment of currentResult.startingAssignments) {
        const existingCard = assignment.card;
        if (!existingCard || existingCard.id === candidateCard.id) {
          continue;
        }
        if (!inPosCardIds.has(existingCard.id)) {
          continue;
        }
        const linkTypes = getCardLinkTypes(candidateCard, existingCard);
        if (linkTypes.length > 0) {
          links.push({ cardId: existingCard.id, linkTypes });
          linkedCardIds.push(existingCard.id);
        }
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

  const currentResult = findOptimalSquadChemistry(currentCards, formation);
  const projectedCards = currentCards.some((card) => card.id === candidateCard.id)
    ? [...currentCards]
    : [...currentCards, candidateCard];
  const projectedResult = findOptimalSquadChemistry(projectedCards, formation);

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
