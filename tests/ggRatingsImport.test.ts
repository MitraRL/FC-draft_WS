import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { mergeGgRatings, readGgRatingsMap } from '../electron/ggRatingsImport';
import { buildPositionTierMap, generateDraftPack } from '../shared/data/mockCards';
import { TIER_COSTS, type DraftCard } from '../shared/types';

const makeCard = (index: number): DraftCard => ({
  id: String(100000 + index), basePlayerId: String(100000 + index), name: `Player ${index}`,
  ovr: 75 + (index % 20), positions: ['CB'], clubId: '1', clubName: 'Club',
  leagueId: '1', leagueName: 'League', nationId: '1', nationName: 'Nation',
  cardType: 'STANDARD', tierCost: 1, coinPrice: 1000 + index,
  isTradeable: true, metadataSource: 'LOCAL_DUMP',
});

it('декодирует первый EA ID, дельты, сотые доли и позицию GK с кодом 0', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'fc27-gg-'));
  try {
    const file = path.join(dir, 'ratings.json');
    const snapshot = {
      ggRatings: { v: 1, id0: 27, d: [14, 10], sc: [8691, 8769, 8409], pos: [18, 0, 18] },
      coreData: { roles: [{ position: 18, positionName: 'CAM' }, { position: 0, positionName: 'GK' }] },
    };
    await writeFile(file, JSON.stringify(snapshot));
    const rows = await readGgRatingsMap(file);
    expect([...rows.keys()]).toEqual(['27', '41', '51']);
    expect(rows.get('27')).toMatchObject({ ggRating: 86.91, ggBestPosition: 'CAM' });
    expect(rows.get('41')).toMatchObject({ ggRating: 87.69, ggBestPosition: 'GK' });
    snapshot.ggRatings.pos.pop();
    await writeFile(file, JSON.stringify(snapshot));
    await expect(readGgRatingsMap(file)).rejects.toThrow('колонок');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('проверяет непустой GG-файл, точный EA ID и подсказки ИПК', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'fc27-gg-'));
  try {
    const file = path.join(dir, 'ratings.json');
    await writeFile(file, JSON.stringify({ count: 0, byEaId: {} }));
    await expect(readGgRatingsMap(file)).rejects.toThrow('пуст');
    await writeFile(file, JSON.stringify({ count: 2, byEaId: {
      '100001': { eaId: 100001, basePlayerId: 100001, ggRating: 89.2, ggBestPosition: 'CB', isSbcHint: true },
      '100002': { eaId: 100002, basePlayerId: 999999, ggRating: 90 },
    } }));
    const merged = mergeGgRatings([makeCard(1), makeCard(2)], await readGgRatingsMap(file));
    expect(merged.matched).toBe(1);
    expect(merged.newlyExcluded).toBe(1);
    expect(merged.cards[0]).toMatchObject({ ggRating: 89.2, ggBestPosition: 'CB', isSbc: true, isTradeable: false, coinPrice: 0 });
    expect(merged.cards[1]?.ggRating).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('сортирует корзины по GG с тай-брейкером OVR, без влияния цены', () => {
  const cards = Array.from({ length: 180 }, (_, i) => ({
    ...makeCard(i), ggRating: 99 - i / 3, coinPrice: i === 179 ? 10_000_000 : 1000,
  }));
  const bins = buildPositionTierMap(cards);
  for (let index = 0; index < TIER_COSTS.length - 1; index += 1) {
    const higher = cards.filter((card) => bins.get('CB')?.get(card.id) === TIER_COSTS[index]);
    const lower = cards.filter((card) => bins.get('CB')?.get(card.id) === TIER_COSTS[index + 1]);
    expect(Math.min(...higher.map((card) => card.ggRating))).toBeGreaterThanOrEqual(
      Math.max(...lower.map((card) => card.ggRating)),
    );
  }
});

it('сохраняет монотонность GG во всех раундах и исключает карты без рейтинга', async () => {
  const db = JSON.parse(await readFile('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] };
  const cards = db.cards.map((card, index) => ({
    ...card,
    ggrByPosition: undefined,
    ggRating: card.isTradeable !== false && card.coinPrice > 0 && index % 17 !== 0
      ? 65 + (index % 300) / 10
      : undefined,
  }));
  const pack = generateDraftPack('4-2-1-3', { seed: 78210 }, cards);
  for (const round of pack.rounds) {
    expect(round.cards).toHaveLength(30);
    expect(round.cards.every((card) => card.ggRating != null)).toBe(true);
    for (let index = 0; index < 5; index += 1) {
      const higher = round.cards.filter((card) => card.tierCost === TIER_COSTS[index]);
      const lower = round.cards.filter((card) => card.tierCost === TIER_COSTS[index + 1]);
      expect(higher).toHaveLength(5);
      expect(lower).toHaveLength(5);
      expect(Math.min(...higher.map((card) => card.ggRating!))).toBeGreaterThanOrEqual(
        Math.max(...lower.map((card) => card.ggRating!)),
      );
    }
  }
});
