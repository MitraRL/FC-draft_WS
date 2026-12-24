import type { DraftCard } from './types';

const SBC_RARITY = /\bPOTM\b|player of the month|squad building challenge|\bshowdown\b|\bflashback\b|end of an era/i;
const OBJECTIVE_RARITY = /squad foundations|season ladder|season rewards|\bobjective\b/i;

export function inferCardAcquisition(rarityName: string): { isSbc: boolean; isObjective: boolean } {
  return {
    isSbc: SBC_RARITY.test(rarityName),
    isObjective: OBJECTIVE_RARITY.test(rarityName),
  };
}

export function isMarketEligibleCard(card: DraftCard, excludeUntradeableCards = true): boolean {
  if (card.ovr < 75) return false;
  if (!excludeUntradeableCards) return card.coinPrice > 0 || card.isSbc === true ||
    card.isObjective === true || card.isTradeable === false;
  if (card.coinPrice <= 0 && !(card.offlineFallback === true && card.cardType === 'STANDARD')) return false;
  const inferred = inferCardAcquisition(card.rarityName ?? card.promoName ?? '');
  return card.isSbc !== true && card.isObjective !== true && card.isTradeable !== false &&
    !inferred.isSbc && !inferred.isObjective;
}
