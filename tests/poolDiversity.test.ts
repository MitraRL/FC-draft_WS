import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { buildPositionTierMap, generateDraftPack } from '../shared/data/mockCards';
import { isMarketEligibleCard } from '../shared/marketEligibility';
import { TIER_COSTS, type DraftCard, type Position } from '../shared/types';

const database = JSON.parse(readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] };
const marketCards = database.cards.filter((card) => isMarketEligibleCard(card));

it('строит широкие ценовые корзины по уникальным игрокам и сохраняет порядок силы внутри позиции', () => {
  const tiers = buildPositionTierMap(marketCards, false);
  for (const position of ['GK', 'CB', 'LB', 'CM', 'ST'] as Position[]) {
    const positionCards = marketCards.filter((card) => card.positions.includes(position));
    const byTier = TIER_COSTS.map((tier) => positionCards.filter((card) => tiers.get(position)?.get(card.id) === tier));
    expect(new Set(byTier[0]!.map((card) => card.basePlayerId)).size).toBeGreaterThanOrEqual(25);
    for (let index = 0; index < byTier.length - 1; index += 1) {
      expect(Math.min(...byTier[index]!.map((card) => card.coinPrice)))
        .toBeGreaterThanOrEqual(Math.max(...byTier[index + 1]!.map((card) => card.coinPrice)));
    }
  }
});

it('даёт более десяти разных игроков верхних тиров за пять последовательных сессий', () => {
  const recentSessions: string[][] = [];
  const byTier = new Map<number, Set<string>>([[15, new Set()], [12, new Set()]]);
  for (let seed = 101; seed <= 105; seed += 1) {
    const pack = generateDraftPack('4-2-1-3', { seed, recentSessionCardIds: recentSessions }, marketCards);
    const cards = pack.rounds.flatMap((round) => round.cards);
    for (const tier of [15, 12]) {
      for (const card of cards.filter((item) => item.tierCost === tier)) byTier.get(tier)!.add(card.basePlayerId);
    }
    recentSessions.push(cards.map((card) => card.id.replace(/-r\d+-t\d+-v\d+$/, '')));
    if (recentSessions.length > 4) recentSessions.shift();
    expect(cards.every((card) => isMarketEligibleCard(card))).toBe(true);
  }
  expect(byTier.get(15)!.size).toBeGreaterThan(10);
  expect(byTier.get(12)!.size).toBeGreaterThan(10);
});
