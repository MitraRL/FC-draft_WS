import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizePosition } from '../shared/tierEngine';
import { isMarketEligibleCard } from '../shared/marketEligibility';
import type { DraftCard, FutggR2Status } from '../shared/types';
import { decodeColumns } from './ggRatingsImport';
import {
  applyPositionalGgrCache,
  getDefaultPositionalGgrCachePaths,
  loadPositionalGgrCache,
} from './positionalGgrCache';

const root = 'https://r2.fut.gg/27/';
const keys = ['player-gg-ratings', 'fc-core-data', 'player-prices-index', 'player-prices-pc-dyn'] as const;
type Snapshot = { cards: DraftCard[]; updatedAt?: string } & Partial<FutggR2Status>;
type PriceIndex = { v: number; id0: number; d: number[] };
type Prices = { v: number; p: number[]; s: number[] };

async function download(url: string, fetchImpl: typeof fetch) {
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(15000), headers: { Accept: 'application/json' } });
  if (!response.ok) throw new Error('FUT.GG вернул HTTP ' + response.status);
  return response.json();
}

export async function fetchFutggR2Manifest(fetchImpl: typeof fetch = fetch) {
  const manifest = await download(root + 'manifest.json', fetchImpl);
  const manifestHashes: Record<string, string> = {};
  const urls = keys.map(key => {
    const hash = manifest[key];
    if (typeof hash !== 'string' || !/^[a-f0-9]{8,64}$/i.test(hash)) {
      throw new Error('Некорректный хеш FUT.GG для ' + key);
    }
    manifestHashes[key] = hash;
    return root + key + '.v1.' + hash + '.json';
  });
  const [ggRatingsUrl, coreDataUrl, pricesIndexUrl, pricesPcDynUrl] = urls;
  return { ggRatingsUrl: ggRatingsUrl!, coreDataUrl: coreDataUrl!, pricesIndexUrl: pricesIndexUrl!,
    pricesPcDynUrl: pricesPcDynUrl!, manifestHashes };
}

export function parsePcPrices(index: PriceIndex, dynamic: Prices) {
  if (index?.v !== 2 || dynamic?.v !== 2 || !Array.isArray(index.d) || !Array.isArray(dynamic.p) ||
    !Array.isArray(dynamic.s) || dynamic.p.length !== index.d.length + 1 || dynamic.s.length !== dynamic.p.length) {
    throw new Error('Несовместимые колонки цен ПК.');
  }
  const prices = new Map<string, number>();
  let id = index.id0;
  for (const [i, price] of dynamic.p.entries()) {
    const delta = i ? index.d[i - 1]! : 0;
    id += delta;
    const status = dynamic.s[i]!;
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(delta) || (i > 0 && delta <= 0) ||
      !Number.isSafeInteger(price) || price < 0 || ![0, 1, 2, 3].includes(status)) {
      throw new Error('Некорректная запись цены ПК: ' + i);
    }
    // s=1 содержит стоимость ИПК. Нулевые и прочие статусы не дают рыночной цены.
    prices.set(String(id), status === 0 ? price : 0);
  }
  return prices;
}

export function mergeR2Data(cards: readonly DraftCard[], ratings: ReturnType<typeof decodeColumns>,
  prices: ReadonlyMap<string, number>) {
  let updatedGgCount = 0;
  let updatedPriceCount = 0;
  const merged = cards.map(card => {
    const rating = ratings.get(card.id);
    const price = prices.get(card.id);
    const next = { ...card };
    if (rating) {
      next.ggRating = rating.ggRating;
      const bestPos = normalizePosition(rating.ggBestPosition) ?? card.ggBestPosition;
      next.ggBestPosition = bestPos;
      // Сохраняем уже собранную карту попозиционных GGR и точечно обновляем лучшую позицию,
      // не затирая остальные позиции глобальным максимумом.
      if (
        card.ggrByPosition &&
        bestPos &&
        typeof rating.ggRating === 'number' &&
        Array.isArray(card.positions) &&
        card.positions.includes(bestPos)
      ) {
        next.ggrByPosition = {
          ...card.ggrByPosition,
          [bestPos]: Math.round(rating.ggRating * 100) / 100,
        };
      }
      updatedGgCount++;
    }
    // Нулевая цена прошлого снимка не препятствует возвращению карты на рынок.
    const eligible = isMarketEligibleCard({ ...card, coinPrice: 1 });
    if (price !== undefined && eligible) {
      next.coinPrice = price;
      if (price > 0) {
        next.marketPlatform = 'pc';
        updatedPriceCount++;
      }
    }
    return next;
  });
  return { cards: merged, updatedGgCount, updatedPriceCount };
}

export function getFutggR2SyncStatus(file: string): FutggR2Status | null {
  if (!fs.existsSync(file)) return null;
  const { lastR2SyncAt, source, manifestHashes, updatedGgCount, updatedPriceCount } =
    JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  if (source !== 'r2.fut.gg' || !lastR2SyncAt || !manifestHashes ||
    updatedGgCount === undefined || updatedPriceCount === undefined) return null;
  return { lastR2SyncAt, source, manifestHashes, updatedGgCount, updatedPriceCount };
}

export async function syncFutggR2Data(file: string, fetchImpl: typeof fetch = fetch,
  target = file, tempRoot = path.join(path.dirname(target), '.tmp')) {
  const manifest = await fetchFutggR2Manifest(fetchImpl);
  const [ggRatings, coreData, index, dynamic] = await Promise.all(
    [manifest.ggRatingsUrl, manifest.coreDataUrl, manifest.pricesIndexUrl, manifest.pricesPcDynUrl]
      .map(url => download(url, fetchImpl)),
  );
  const ratings = decodeColumns({ ggRatings, coreData });
  const prices = parsePcPrices(index, dynamic);
  if (ratings.size !== prices.size || [...ratings.keys()].some(id => !prices.has(id))) {
    throw new Error('Списки EA ID в файлах FUT.GG расходятся.');
  }
  // Читаем актуальный файл после сети. Между чтением и заменой нет асинхронных операций.
  const snapshot = JSON.parse(fs.readFileSync(file, 'utf8')) as Snapshot;
  if (!Array.isArray(snapshot.cards)) throw new Error('Не найдена локальная база FC 27.');
  const result = mergeR2Data(snapshot.cards, ratings, prices);
  if (!result.updatedGgCount || !result.updatedPriceCount) throw new Error('Нет совпадений GG или цен ПК с базой.');
  const positionalCache = loadPositionalGgrCache(getDefaultPositionalGgrCachePaths(file));
  const cardsWithPositional =
    positionalCache.size > 0
      ? applyPositionalGgrCache(result.cards, positionalCache)
      : result.cards;
  const status: FutggR2Status = {
    source: 'r2.fut.gg', lastR2SyncAt: new Date().toISOString(), manifestHashes: manifest.manifestHashes,
    updatedGgCount: result.updatedGgCount, updatedPriceCount: result.updatedPriceCount,
  };
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.mkdirSync(tempRoot, { recursive: true });
  const temporary = path.join(tempRoot, randomUUID() + '.json');
  try {
    fs.writeFileSync(temporary, JSON.stringify({ ...snapshot, ...status, updatedAt: status.lastR2SyncAt,
      cards: cardsWithPositional }), { flag: 'wx', flush: true });
    fs.renameSync(temporary, target);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
  return status;
}
