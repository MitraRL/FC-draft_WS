import { describe, expect, it } from 'vitest';
import { buildBaseEnrichmentIndex, mapFutMcpItemToDraftCard, type FutMcpItemRaw } from '../electron/specialCardsSync';
import { generateDraftPack, MOCK_CARDS } from '../shared/data/mockCards';
import type { DraftCard, Position } from '../shared/types';

const gold = MOCK_CARDS.find((card) => card.positions[0] === 'ST')!;
const item: FutMcpItemRaw = {
  id: '55000123',
  asset_id: Number(gold.basePlayerId),
  special: true,
  name: gold.name,
  rating: 90,
  version: 'Team of the week',
  position: 'ST',
  prices: { console: { price: 86000 }, pc: null },
};

describe('Спецкарты FUTMCP', () => {
  it('проверяет цену выбранного рынка и использует точный asset_id', () => {
    const enrichment = buildBaseEnrichmentIndex([gold]);
    const card = mapFutMcpItemToDraftCard(item, 'console', enrichment);
    expect(card).toMatchObject({
      id: item.id,
      basePlayerId: gold.basePlayerId,
      cardType: 'TOTW',
      coinPrice: 86000,
      marketPlatform: 'console',
      positions: ['ST'],
      sourceImageUrl: `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${gold.basePlayerId}.webp`,
    });
    expect(card?.statsEstimated).toBeUndefined();
    expect(card?.stats).toBeUndefined();
    expect(mapFutMcpItemToDraftCard(item, 'pc', enrichment)).toBeNull();
    expect(mapFutMcpItemToDraftCard({ ...item, asset_id: 0 }, 'console', enrichment)).toBeNull();
    expect(mapFutMcpItemToDraftCard({ ...item, rating: 74 }, 'console', enrichment)).toBeNull();
    expect(mapFutMcpItemToDraftCard({ ...item, special: false }, 'console', enrichment)).toBeNull();
  });

  it('сохраняет характеристики, когда поставщик действительно их передал', () => {
    const card = mapFutMcpItemToDraftCard({
      ...item, version: 'Winter Wildcards ICON', alt_positions: ['CAM', 'RW'],
      pace: 90, shooting: 89, passing: 83, dribbling: 93, defending: 55, physicality: 70,
      foot: 'left', skill_moves: 5, weak_foot: 4,
    }, 'console', buildBaseEnrichmentIndex([gold]));
    expect(card).toMatchObject({
      cardType: 'ICON', rarityName: 'Winter Wildcards ICON',
      positions: ['ST', 'CAM', 'RW'],
      stats: { pac: 90, sho: 89, pas: 83, dri: 93, def: 55, phy: 70 },
      foot: 'Left', skillMoves: 5, weakFoot: 4,
    });
    expect(card?.statsEstimated).toBeUndefined();
  });

  it('оставляет отсутствующие характеристики пустыми и принимает шесть вратарских полей отдельно', () => {
    const raya: DraftCard = {
      ...gold, id: '220901', basePlayerId: '220901', positions: ['GK'], ovr: 88,
      stats: { pac: 87, sho: 86, pas: 88, dri: 88, def: 87, phy: 86 },
    };
    const raw: FutMcpItemRaw = { ...item, id: '67329765', asset_id: 220901, rating: 89, position: 'GK' };
    const index = buildBaseEnrichmentIndex([raya]);
    expect(mapFutMcpItemToDraftCard(raw, 'console', index)).toMatchObject({
      resourceId: '67329765',
      sourceImageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p220901.webp',
    });
    expect(mapFutMcpItemToDraftCard(raw, 'console', index)?.stats).toBeUndefined();
    const exact = mapFutMcpItemToDraftCard({
      ...raw, stats: { div: 91, han: 92, kic: 93, ref: 94, spd: 65, pos: 90 },
    }, 'console', index);
    expect(exact?.stats).toEqual({ pac: 91, sho: 92, pas: 93, dri: 94, def: 65, phy: 90 });
    expect(exact?.statsEstimated).toBeUndefined();
  });

  it('применяет долю к верхним тирам и не дублирует basePlayerId в раунде', () => {
    const positions: Position[] = ['GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST'];
    const source: DraftCard[] = Array.from({ length: 60 }, (_, index) => {
      const base = { ...gold, basePlayerId: String(800000 + index), positions };
      return [
        { ...base, id: `gold-${index}`, cardType: 'STANDARD' as const },
        { ...base, id: `special-${index}`, cardType: 'TOTW' as const, coinPrice: 85000 },
      ];
    }).flat();
    const pack = generateDraftPack('4-2-1-3', { specialCardsSharePercent: 45, seed: 33 }, source);
    for (const round of pack.rounds) {
      expect(round.cards).toHaveLength(30);
      expect(new Set(round.cards.map((card) => card.basePlayerId)).size).toBe(30);
      const specials = round.cards.filter((card) => card.cardType !== 'STANDARD');
      expect(specials).toHaveLength(14);
      expect(specials.every((card) => card.tierCost >= 10)).toBe(true);
    }
    const goldPack = generateDraftPack('4-2-1-3', { specialCardsSharePercent: 0, seed: 33 }, source);
    expect(goldPack.rounds.every((round) => round.cards.every((card) => card.cardType === 'STANDARD'))).toBe(true);
  });
});
