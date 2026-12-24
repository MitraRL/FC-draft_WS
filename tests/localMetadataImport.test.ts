import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { matchLocalPrices, readLocalMetadata } from '../electron/localMetadataImport';
import { DEFAULT_OVR_TIER_THRESHOLDS, DEFAULT_TIER_THRESHOLDS } from '../shared/tierEngine';

it('берёт вратарские статы из локального дампа и сопоставляет только точную рыночную версию', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fc27-local-'));
  try {
    const file = path.join(dir, 'cards.json');
    const row = {
      eaId: 67329765, basePlayerEaId: 220901, game: '27', overall: 89, position: 'GK',
      commonName: 'David Raya', rarityName: 'Team of the week', isSpecial: true, isDynamic: true,
      foot: 'Right', weakFoot: 3, skillMoves: 1, imagePath: '2027/player-item/27-67329765.webp',
      faceStatsV2: { gkFaceDiving: 88, gkFaceHandling: 87, gkFaceKicking: 89, gkFaceReflexes: 89, gkFaceSpeed: 60, gkFacePositioning: 88 },
    };
    await writeFile(file, JSON.stringify([row, { ...row, eaId: 238380, basePlayerEaId: 238380, commonName: 'Lev Yashin' }]));
    const parsed = await readLocalMetadata(file);
    expect(parsed.size).toBe(1);
    const item = { id: '67329765', asset_id: 220901, rating: 89, special: true, prices: { console: { price: 36000 } } };
    const match = (entries: typeof item[], platform: 'console' | 'pc' = 'console') =>
      matchLocalPrices(parsed, entries, platform, DEFAULT_TIER_THRESHOLDS, DEFAULT_OVR_TIER_THRESHOLDS);
    expect(match([item])).toMatchObject([{
      coinPrice: 36000, metadataSource: 'LOCAL_DUMP', cardType: 'TOTW', weakFoot: 3, skillMoves: 1,
      stats: { pac: 88, sho: 87, pas: 89, dri: 89, def: 60, phy: 88 },
      dynamicImageUrl: 'https://game-assets.fut.gg/2027/player-item/27-67329765.webp',
    }]);
    expect(match([{ ...item, id: '50552549' }, { ...item, asset_id: 99 }, { ...item, rating: 88 }])).toEqual([]);
    expect(match([item], 'pc')).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('не записывает стоимость ИПК как рыночную цену', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'fc27-sbc-'));
  try {
    const file = path.join(dir, 'cards.json');
    await writeFile(file, JSON.stringify([{
      eaId: 151226691, basePlayerEaId: 231747, game: '27', overall: 94, position: 'ST',
      commonName: 'Kylian Mbappé', rarityName: 'POTM LaLiga EA Sports', isSpecial: true, isSbc: true,
      faceStatsV2: { facePace: 97, faceShooting: 94, facePassing: 85, faceDribbling: 95, faceDefending: 40, facePhysicality: 82 },
    }]));
    const parsed = await readLocalMetadata(file);
    const joined = matchLocalPrices(parsed, [{
      id: '151226691', asset_id: 231747, rating: 94, special: true,
      prices: { console: { price: 4_285_400 } },
    }], 'console', DEFAULT_TIER_THRESHOLDS, DEFAULT_OVR_TIER_THRESHOLDS);
    expect(joined).toMatchObject([{ isSbc: true, isTradeable: false, coinPrice: 0 }]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
