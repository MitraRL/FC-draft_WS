import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { generateDraftPack } from '../shared/data/mockCards';
import { BALANCED_GRADING, normalizeGgTierGrading, previewGgTierDistribution } from '../shared/engine/ggTierGrading';
import { TIER_COSTS, type DraftCard } from '../shared/types';

const cards = (JSON.parse(readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }).cards;

it('поджимает соседние пороги с шагом 0.1 и нормирует положительные доли', () => {
  const grading = normalizeGgTierGrading({ thresholds: [80, 80, 80, 80, 80], percentiles: [0, -1, 200, 1, 2, 3] }, 2);
  expect(grading.thresholds).toEqual([80.2, 80.1, 80, 79.9, 79.8]);
  expect(grading.percentiles.every(p => p > 0)).toBe(true);
  expect(grading.percentiles.reduce((a, b) => a + b)).toBe(100);
});

it('считает уникальных игроков и исключает награды из предпросмотра', () => {
  const card = { ...cards[0]!, positions: ['GK' as const], ggRating: 84.9, isTradeable: true, coinPrice: 1000 };
  const rows = previewGgTierDistribution([card, { ...card, id: '2' }, { ...card, id: '3', isSbc: true }], BALANCED_GRADING, 'GK');
  expect(rows[0]).toMatchObject({ uniquePlayers: 1, totalCards: 2, minGG: 84.9, maxGG: 84.9, criticalPool: true, lowPool: true });
  expect(rows[1]?.examples).toHaveLength(0);
});

it('добирает недостающих игроков при пустых верхних корзинах и сохраняет порядок GG', () => {
  const ggTierGrading = { ...BALANCED_GRADING, thresholds: [99, 98, 97, 96, 95] };
  const pack = generateDraftPack('4-2-1-3', { ggTierGrading, seed: 42 }, cards);
  for (const round of pack.rounds) {
    expect(new Set(round.cards.map(card => card.basePlayerId)).size).toBe(30);
    for (let i = 0; i < TIER_COSTS.length; i += 1) {
      const tierCards = round.cards.filter(card => card.tierCost === TIER_COSTS[i]);
      expect(tierCards).toHaveLength(5);
      // Внутри каждого тира вратари идут первыми (отсортированы по GG), а полевые сгруппированы по ролям
      // и отсортированы по убыванию позиционного GG внутри каждой роли
      const gks = tierCards.filter(card => card.positions.includes('GK'));
      const outfield = tierCards.filter(card => !card.positions.includes('GK'));
      const scoreOf = (c: DraftCard) => c.effectiveGgr ?? c.ggRating!;
      expect(tierCards.slice(0, gks.length)).toEqual(gks);
      expect(gks.map(scoreOf)).toEqual([...gks.map(scoreOf)].sort((a, b) => b - a));
      const seenRoles: string[] = [];
      let prevRole: string | undefined;
      let prevRoleScore = Infinity;
      for (const card of outfield) {
        const role = card.effectiveGgrPosition ?? card.positions[0]!;
        if (role !== prevRole) {
          expect(seenRoles).not.toContain(role);
          seenRoles.push(role);
          prevRole = role;
          prevRoleScore = scoreOf(card);
        } else {
          expect(scoreOf(card)).toBeLessThanOrEqual(prevRoleScore);
          prevRoleScore = scoreOf(card);
        }
      }
      if (i < TIER_COSTS.length - 1) {
        const nextTierCards = round.cards.filter(card => card.tierCost === TIER_COSTS[i + 1]);
        expect(Math.min(...tierCards.map(scoreOf))).toBeGreaterThanOrEqual(
          Math.max(...nextTierCards.map(scoreOf)),
        );
      }
    }
  }
  expect(pack.pandoraPool.good.every(card => (card.effectiveGgr ?? card.ggRating!) >= 97)).toBe(true);
});

it('использует пользовательские доли по уникальным игрокам', () => {
  const rows = previewGgTierDistribution(cards, { ...BALANCED_GRADING, mode: 'PERCENTILES', percentiles: [30, 10, 15, 15, 15, 15] }, 'CB');
  expect(rows[0]!.uniquePlayers).toBeGreaterThan(previewGgTierDistribution(cards, { ...BALANCED_GRADING, mode: 'PERCENTILES' }, 'CB')[0]!.uniquePlayers);
})
