import fs from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
import { fetchFutggR2Manifest, parsePcPrices, mergeR2Data, syncFutggR2Data, getFutggR2SyncStatus } from '../electron/futggR2Sync';
import { decodeColumns } from '../electron/ggRatingsImport';
import type { DraftCard } from '../shared/types';

const manifest = {
  'player-gg-ratings': 'abcdef12', 'fc-core-data': 'badcafe0',
  'player-prices-index': '00112233', 'player-prices-pc-dyn': 'aabbccdd',
};
const index = { v: 2, id0: 27, d: [14, 10, 5] };
const dynamic = { v: 2, p: [700, 50000, 0, 0], s: [0, 1, 2, 3] };
const ggRatings = { v: 1, id0: 27, d: index.d, sc: [8691, 8769, 8409, 8200], pos: [5, 5, 5, 5] };
const coreData = { roles: [{ position: 5, positionName: 'CB' }] };
const card = { id: '27', ovr: 87, isTradeable: true, coinPrice: 1000, name: 'Test',
  stats: { def: 19 }, imageUrl: 'photo', specialImageIsDynamic: true } as DraftCard;

it('строит адреса из текущих хешей манифеста', async () => {
  const urls = await fetchFutggR2Manifest(async () => Response.json(manifest));
  expect(urls.ggRatingsUrl).toBe('https://r2.fut.gg/27/player-gg-ratings.v1.abcdef12.json');
  expect(urls.coreDataUrl).toContain('badcafe0');
  expect(urls.pricesIndexUrl).toContain('00112233');
  expect(urls.pricesPcDynUrl).toContain('aabbccdd');
});

it('сопоставляет дельты EA ID и исключает стоимость ИПК и недоступные цены', () => {
  expect([...parsePcPrices(index, dynamic)]).toEqual([['27', 700], ['41', 0], ['51', 0], ['56', 0]]);
  expect(() => parsePcPrices(index, { ...dynamic, s: [] })).toThrow();
});

it('сохраняет флаги, фото, статы и возвращает цену при появлении предложения', () => {
  const protectedCards = [{ ...card, isSbc: true }, { ...card, isObjective: true }, { ...card, isTradeable: false }];
  const ratings = decodeColumns({ ggRatings, coreData });
  const result = mergeR2Data([{ ...card, coinPrice: 0 }, ...protectedCards], ratings, parsePcPrices(index, dynamic));
  expect(result.updatedPriceCount).toBe(1);
  expect(result.cards[0]).toEqual({ ...card, ggRating: 86.91, ggBestPosition: 'CB', coinPrice: 700, marketPlatform: 'pc' });
  expect(result.cards.slice(1)).toEqual(protectedCards.map(c => ({ ...c, ggRating: 86.91, ggBestPosition: 'CB' })));
});

it('сохраняет исходный файл при HTTP 500 и сетевой ошибке, затем атомарно обновляет его', async () => {
  fs.mkdirSync('.tmp', { recursive: true });
  const dir = fs.mkdtempSync(path.resolve('.tmp/r2-test-'));
  const file = path.join(dir, 'db.json');
  const original = JSON.stringify({ cards: [card], custom: 123 });
  try {
    fs.writeFileSync(file, original);
    for (const fail of [() => new Response(null, { status: 500 }), () => { throw new Error('offline'); }]) {
      await expect(syncFutggR2Data(file, async url => String(url).endsWith('manifest.json')
        ? Response.json(manifest) : fail())).rejects.toThrow();
      expect(fs.readFileSync(file, 'utf8')).toBe(original);
    }
    const status = await syncFutggR2Data(file, async url => {
      const key = String(url).split('/').pop()?.split('.')[0];
      return Response.json(key === 'manifest' ? manifest : key === 'player-gg-ratings' ? ggRatings :
        key === 'fc-core-data' ? coreData : key === 'player-prices-index' ? index : dynamic);
    }, file, dir);
    expect(getFutggR2SyncStatus(file)).toEqual(status);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ custom: 123, cards: [{ coinPrice: 700 }] });
    expect(fs.readdirSync(dir)).toEqual(['db.json']);
  } finally {
    fs.unlinkSync(file);
    fs.rmdirSync(dir);
  }
});
