import { isMarketEligibleCard } from '../marketEligibility';
import { getCardEffectiveGgr, stampCardEffectiveGgr } from './positionalGgr';
import { TIER_COSTS, type DraftCard, type Position, type TierCost } from '../types';

export interface GgTierGrading {
  mode: 'THRESHOLDS' | 'PERCENTILES';
  thresholds: number[];
  percentiles: number[];
}

export const BALANCED_GRADING: GgTierGrading = {
  mode: 'THRESHOLDS',
  thresholds: [84.9, 79.1, 74.9, 71.7, 68.1],
  percentiles: [15, 17, 18, 18, 18, 14],
};

export function normalizeGgTierGrading(input?: Partial<GgTierGrading>, edited = 0): GgTierGrading {
  const values = BALANCED_GRADING.thresholds.map((fallback, i) => {
    const value = input?.thresholds?.[i];
    const tenths = Math.round((Number.isFinite(value) ? value! : fallback) * 10);
    return Math.max(5 - i, Math.min(1000 - i, tenths));
  });
  for (let i = edited - 1; i >= 0; i--) values[i] = Math.max(values[i]!, values[i + 1]! + 1);
  for (let i = edited + 1; i < 5; i++) values[i] = Math.min(values[i]!, values[i - 1]! - 1);

  const weights = BALANCED_GRADING.percentiles.map((fallback, i) => {
    const value = input?.percentiles?.[i];
    return Number.isFinite(value) ? Math.min(10000, Math.max(1, value!)) : fallback;
  });
  const total = weights.reduce((sum, value) => sum + value, 0);
  const exact = weights.map(weight => 100 * weight / total);
  if (exact.some(value => value < 1)) {
    weights.forEach((weight, i) => { exact[i] = 1 + 94 * weight / total; });
  }
  const shares = exact.map(value => Math.max(1, Math.floor(value)));
  let remaining = 100 - shares.reduce((sum, value) => sum + value, 0);
  while (remaining !== 0) {
    const step = Math.sign(remaining);
    const index = shares.reduce((best, value, i) =>
      (exact[i]! - value) * step > (exact[best]! - shares[best]!) * step ? i : best, 0);
    shares[index]! += step;
    remaining -= step;
  }
  return {
    mode: input?.mode === 'PERCENTILES' ? 'PERCENTILES' : 'THRESHOLDS',
    thresholds: values.map(value => value / 10),
    percentiles: shares,
  };
}

/**
 * Разбивает пул карт на 6 корзин (15/12/10/5/3/1 PTS) строго по эффективному позиционному GGR
 * для указанных `allowedPositions` (или по максимальному GGR, если позиции не ограничены).
 */
export function ggBuckets(
  cards: readonly DraftCard[],
  input?: GgTierGrading,
  goalkeeper = false,
  allowedPositions?: readonly Position[],
) {
  const grading = normalizeGgTierGrading(input);
  const scored = cards
    .map((card) => ({ card, score: getCardEffectiveGgr(card, allowedPositions) }))
    .filter((entry): entry is { card: DraftCard; score: number } =>
      typeof entry.score === 'number' && Number.isFinite(entry.score) && entry.score > 0,
    )
    .sort((a, b) => b.score - a.score || b.card.ovr - a.card.ovr || a.card.id.localeCompare(b.card.id));

  const buckets = TIER_COSTS.map(() => [] as DraftCard[]);
  const count = new Set(scored.map((entry) => entry.card.basePlayerId)).size;
  const seen = new Set<string>();
  let tier = 0;
  let share = grading.percentiles[0]!;
  const defaultShares = grading.percentiles.every((p, i) => p === BALANCED_GRADING.percentiles[i]);

  for (const { card, score } of scored) {
    if (grading.mode === 'THRESHOLDS') {
      while (tier < 5 && score < grading.thresholds[tier]!) tier++;
    } else if (tier < 5) {
      const percent = tier === 0 && goalkeeper && defaultShares ? 20 : share;
      const minimum = tier === 0 && count >= 120 ? 25 : 5;
      const cutoff = Math.max(minimum, Math.ceil(count * percent / 100));
      if (seen.size >= cutoff) {
        tier++;
        share += grading.percentiles[tier]!;
      }
    }
    buckets[tier]!.push(card);
    seen.add(card.basePlayerId);
  }
  return buckets;
}

export function previewGgTierDistribution(
  cards: readonly DraftCard[],
  grading?: GgTierGrading,
  positionFilter?: Position | readonly Position[],
) {
  const positions = typeof positionFilter === 'string' ? [positionFilter] : positionFilter;
  const eligible = cards.filter(card =>
    isMarketEligibleCard(card) && (!positions || card.positions.some(p => positions.includes(p))),
  );
  return ggBuckets(eligible, grading, positions?.length === 1 && positions[0] === 'GK', positions).map((bucket, i) => {
    const unique = new Map<string, DraftCard>();
    for (const card of bucket) {
      if (!unique.has(card.basePlayerId)) {
        unique.set(card.basePlayerId, positions ? stampCardEffectiveGgr(card, positions) : card);
      }
    }
    const lastCard = bucket.at(-1);
    const firstCard = bucket[0];
    return {
      tier: TIER_COSTS[i]!,
      uniquePlayers: unique.size,
      totalCards: bucket.length,
      minGG: lastCard ? (getCardEffectiveGgr(lastCard, positions) ?? null) : null,
      maxGG: firstCard ? (getCardEffectiveGgr(firstCard, positions) ?? null) : null,
      examples: [...unique.values()].slice(0, 3),
      lowPool: unique.size < 10,
      criticalPool: unique.size < 5,
    };
  });
}

export function ggTierLookup(
  cards: readonly DraftCard[],
  grading?: GgTierGrading,
  allowedPositions?: readonly Position[],
): Map<string, TierCost> {
  const result = new Map<string, TierCost>();
  ggBuckets(cards, grading, allowedPositions?.length === 1 && allowedPositions[0] === 'GK', allowedPositions).forEach(
    (bucket, i) => {
      for (const card of bucket) result.set(card.id, TIER_COSTS[i]!);
    },
  );
  return result;
}
