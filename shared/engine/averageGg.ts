import type { SlotAssignment } from '../types';

export function averageGg(starters: readonly { card: Pick<NonNullable<SlotAssignment['card']>, 'ggRating'> | null }[]): number | null {
  let total = 0;
  let count = 0;
  for (const { card } of starters) {
    const rating = card?.ggRating;
    if (typeof rating !== 'number' || !Number.isFinite(rating) || rating <= 0 || rating > 100) continue;
    total += rating;
    count++;
  }
  return count ? Math.round(total * 10 / count) / 10 : null;
}
