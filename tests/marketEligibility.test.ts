import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { MOCK_CARDS, generateDraftPack } from '../shared/data/mockCards';
import { inferCardAcquisition, isMarketEligibleCard } from '../shared/marketEligibility';
import type { DraftCard } from '../shared/types';

const pricedCards = MOCK_CARDS.map((card) => ({
  ...card,
  offlineFallback: undefined,
  coinPrice: 1_000,
  isTradeable: true,
}));

describe('Карты трансферного рынка', () => {
  it('исключает награды ИПК, Заданий и карты без цены из всех раундов и Ящика Пандоры', () => {
    const example = pricedCards[0]!;
    const blocked: DraftCard[] = [
      { ...example, id: 'sbc-test', basePlayerId: 'sbc-test', isSbc: true, coinPrice: 1_000_000, ovr: 99 },
      { ...example, id: 'objective-test', basePlayerId: 'objective-test', isObjective: true, coinPrice: 1_000_000, ovr: 99 },
      { ...example, id: 'untradeable-test', basePlayerId: 'untradeable-test', isTradeable: false, coinPrice: 1_000_000, ovr: 99 },
      { ...example, id: 'unpriced-test', basePlayerId: 'unpriced-test', coinPrice: 0, ovr: 99 },
      { ...example, id: 'low-ovr-test', basePlayerId: 'low-ovr-test', coinPrice: 1_000_000, ovr: 74 },
    ];
    const pack = generateDraftPack('4-2-1-3', { seed: 35 }, [...pricedCards, ...blocked]);
    const allCards = [
      ...pack.rounds.flatMap((round) => round.cards),
      ...pack.pandoraPool.good,
      ...pack.pandoraPool.weak,
    ];
    expect(allCards).toHaveLength(pack.rounds.length * 30 + pack.pandoraPool.good.length + pack.pandoraPool.weak.length);
    expect(allCards.every((card) => isMarketEligibleCard(card))).toBe(true);
    expect(allCards.some((card) => blocked.some((item) => card.basePlayerId === item.basePlayerId))).toBe(false);
  });

  it('сохраняет продаваемые версии промо и Кумиров и определяет гарантированные награды по редкости', () => {
    for (const cardType of ['PROMO', 'ICON'] as const) {
      expect(isMarketEligibleCard({ ...pricedCards[0]!, cardType })).toBe(true);
    }
    expect(inferCardAcquisition('POTM LaLiga EA Sports').isSbc).toBe(true);
    expect(inferCardAcquisition('Squad Foundations').isObjective).toBe(true);
    expect(inferCardAcquisition('Thunderstruck ICON').isSbc).toBe(false);
    const database = JSON.parse(readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] };
    for (const id of ['50535024', '50587844', '84025036', '84026681']) {
      const card = database.cards.find((item) => item.id === id);
      expect(card?.isTradeable).toBe(true);
      expect(card && isMarketEligibleCard(card)).toBe(true);
    }
  });
});
