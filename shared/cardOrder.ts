import { TIER_COSTS, type DraftCard, type TierCost } from './types';

const GOALKEEPER_POSITION_CODES = new Set<string>(['GK', 'ВРТ']);

/** Проверяет, имеет ли карта позицию вратаря (GK / ВРТ) */
export function isGoalkeeperCard(card: Pick<DraftCard, 'positions'>): boolean {
  return card.positions.some((pos) => GOALKEEPER_POSITION_CODES.has(String(pos).trim().toUpperCase()));
}

/**
 * Детерминированная стабильная сортировка линии предложенных карт:
 * - все вратари (GK / ВРТ) всегда перемещаются в начало массива (индексы 0, 1, ...);
 * - взаимный порядок вратарей между собой и остальных полевых карт сохраняется.
 */
export function sortOfferCardsGoalkeepersFirst<T extends Pick<DraftCard, 'positions'>>(
  cards: readonly T[],
): T[] {
  const goalkeepers: T[] = [];
  const outfield: T[] = [];

  for (const card of cards) {
    if (isGoalkeeperCard(card)) {
      goalkeepers.push(card);
    } else {
      outfield.push(card);
    }
  }

  return [...goalkeepers, ...outfield];
}

/**
 * Применяет правило «вратари первыми (слева)» к каждой 5-карточной тир-линии раунда
 * (15, 12, 10, 5, 3, 1 PTS), сохраняя порядок тиров и взаимный порядок карт внутри групп.
 */
export function sortRoundCardsByTierGoalkeepersFirst<
  T extends Pick<DraftCard, 'positions' | 'tierCost'>,
>(roundCards: readonly T[]): T[] {
  const byTier = new Map<TierCost, T[]>();
  const other: T[] = [];

  for (const tier of TIER_COSTS) {
    byTier.set(tier, []);
  }

  for (const card of roundCards) {
    const bucket = byTier.get(card.tierCost);
    if (bucket) {
      bucket.push(card);
    } else {
      other.push(card);
    }
  }

  const ordered: T[] = [];
  for (const tier of TIER_COSTS) {
    ordered.push(...sortOfferCardsGoalkeepersFirst(byTier.get(tier)!));
  }
  if (other.length > 0) {
    ordered.push(...sortOfferCardsGoalkeepersFirst(other));
  }

  return ordered;
}
