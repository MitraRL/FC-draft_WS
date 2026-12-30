/**
 * Единый скрипт сборки предсобранного сжатого бандла базы карт EA FC 27 + позиционных GG-рейтингов:
 * - Загружает базовый снапшот (предыдущий db-bundle.json.gz / public/data/fc27_cards_db.json) и кэш futgg_positional_ggr.json.
 * - В сетевом режиме обновляет глобальные GG и рыночные цены ПК с открытого R2-бакета FUT.GG (https://r2.fut.gg/27/),
 *   а для карт без попозиционного GG выполняет дельта-допарсинг с https://www.fut.gg/api/fut/metarank/player/<eaId>/?game=27.
 * - Предварительно склеивает `ggrByPosition` прямо внутрь объектов карт (`premergedPositionalGgr: true`),
 *   прогоняет строгий sanity-check (>= 90% от предыдущей базы, OVR >= 75, 6 целых статов 1..99, непустые GG),
 *   сжимает в `db-bundle.json.gz` (gzip level 9) и атомарно записывает вместе с `db-manifest.json`.
 *
 * Коды возврата:
 *   0  — успешно собран и проверен бандл;
 *   41 — сетевая ошибка источника;
 *   42 — провал sanity-check (существующая рабочая база НЕ перезаписана);
 *   43 — HTTP 403 / Cloudflare challenge со стороны источника (существующая база НЕ перезаписана).
 *
 * Использование:
 *   node scripts/build-db-bundle.mjs --from-local [--out-dir=public/data]
 *   node scripts/build-db-bundle.mjs [--out-dir=.tmp/db-out] [--baseline=.tmp/prev-db/db-bundle.json.gz]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import {
  AimdConcurrencyController,
  extractPositionalGgrFromMetarankJson,
  isCacheEntryComplete,
  normalizePos,
  parseRetryAfterMs,
} from './sync-positional-ggr.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');

export const EXIT_NETWORK_ERROR = 41;
export const EXIT_SANITY_FAILED = 42;
export const EXIT_CLOUDFLARE_BLOCKED = 43;

export const R2_BASE_URL = 'https://r2.fut.gg/27/';
export const R2_KEYS = [
  'player-gg-ratings',
  'fc-core-data',
  'player-prices-index',
  'player-prices-pc-dyn',
];

const METARANK_API_BASE = 'https://www.fut.gg/api/fut/metarank/player/';
const FORBIDDEN_LEGACY_NAMES = new Set(['yashin', 'lev yashin', 'лев яшин']);
const HARD_MIN_OVR = 75;
const REQUEST_TIMEOUT_MS = 15_000;

export class CloudflareBlockedError extends Error {
  constructor(message, status = 403) {
    super(message);
    this.name = 'CloudflareBlockedError';
    this.status = status;
    this.exitCode = EXIT_CLOUDFLARE_BLOCKED;
  }
}

export class SanityCheckError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'SanityCheckError';
    this.details = details;
    this.exitCode = EXIT_SANITY_FAILED;
  }
}

export function isCloudflareChallenge(status, bodySnippet = '', headers = null) {
  const cfMitigated = headers?.get?.('cf-mitigated') || headers?.['cf-mitigated'] || '';
  if (String(cfMitigated).toLowerCase().includes('challenge')) return true;
  if (status === 403 || status === 503) {
    const lower = String(bodySnippet || '').toLowerCase();
    if (
      status === 403 ||
      lower.includes('just a moment') ||
      lower.includes('cf-browser-verification') ||
      lower.includes('attention required') ||
      lower.includes('cloudflare')
    ) {
      return true;
    }
  }
  return false;
}

export function computeSha256(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

export function readDatabasePayloadFile(filePath) {
  if (!filePath || !fs.existsSync(filePath)) {
    throw new Error(`Файл базы не найден: ${filePath}`);
  }
  const rawBuf = fs.readFileSync(filePath);
  const text =
    filePath.toLowerCase().endsWith('.gz') || (rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b)
      ? zlib.gunzipSync(rawBuf).toString('utf8')
      : rawBuf.toString('utf8');
  const parsed = JSON.parse(text.replace(/^\uFEFF/, ''));
  if (Array.isArray(parsed)) {
    return {
      version: 5,
      game: 'EA_FC_27',
      hardMinOvr: HARD_MIN_OVR,
      cards: parsed,
    };
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.cards)) {
    throw new Error(`Некорректная структура базы (отсутствует массив cards): ${filePath}`);
  }
  return parsed;
}

export function readPositionalCacheMap(cachePaths) {
  const byEaId = new Map();
  for (const filePath of cachePaths) {
    if (!filePath || !fs.existsSync(filePath)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
      const rawMap = parsed?.byEaId;
      if (!rawMap || typeof rawMap !== 'object') continue;
      for (const [eaId, posMap] of Object.entries(rawMap)) {
        if (!posMap || typeof posMap !== 'object' || byEaId.has(eaId)) continue;
        const clean = {};
        for (const [rawPos, rawVal] of Object.entries(posMap)) {
          const pos = normalizePos(rawPos);
          if (!pos) continue;
          if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0 && rawVal <= 100) {
            clean[pos] = Math.round(rawVal * 100) / 100;
          }
        }
        if (Object.keys(clean).length > 0) {
          byEaId.set(String(eaId), clean);
        }
      }
      if (byEaId.size > 0) return byEaId;
    } catch {
      // Пропускаем битый файл кэша
    }
  }
  return byEaId;
}

/**
 * Предварительно склеивает попозиционные GG-рейтинги прямо внутрь объектов карт,
 * не затирая уже собранные значения и автоматически заполняя однопозиционные карты.
 */
export function mergePositionalGgrIntoCards(cards, positionalByEaId = new Map()) {
  let ggrCount = 0;
  let positionalCardsCount = 0;
  let enrichedFromCache = 0;

  const lookupCached = (card) => {
    const keys = [card.id, card.resourceId, card.defId, card.futdbPlayerId]
      .filter((v) => v !== undefined && v !== null && String(v).trim() !== '')
      .map((v) => String(v).trim());
    for (const key of keys) {
      const hit = positionalByEaId instanceof Map ? positionalByEaId.get(key) : positionalByEaId?.[key];
      if (hit && typeof hit === 'object') return hit;
    }
    return undefined;
  };

  const merged = cards.map((card) => {
    if (!card || typeof card !== 'object') return card;
    const rawPositions = Array.isArray(card.positions) ? card.positions : [];
    const uniquePositions = [...new Set(rawPositions.map(normalizePos).filter(Boolean))];
    const cached = lookupCached(card);
    const existing = card.ggrByPosition && typeof card.ggrByPosition === 'object' ? card.ggrByPosition : null;

    const combined = { ...(cached ?? {}), ...(existing ?? {}) };
    const cleanPosMap = {};
    let addedFromCache = false;
    for (const pos of uniquePositions) {
      const val = combined[pos];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 100) {
        cleanPosMap[pos] = Math.round(val * 100) / 100;
        if (cached && cached[pos] !== undefined && (!existing || existing[pos] === undefined)) {
          addedFromCache = true;
        }
      }
    }
    if (addedFromCache) enrichedFromCache += 1;

    const numericGg =
      typeof card.ggRating === 'number' && Number.isFinite(card.ggRating) && card.ggRating > 0 && card.ggRating <= 100
        ? Math.round(card.ggRating * 100) / 100
        : null;

    // Для однопозиционных карт всегда заполняем ggrByPosition из ggRating
    if (uniquePositions.length === 1 && cleanPosMap[uniquePositions[0]] === undefined && numericGg !== null) {
      cleanPosMap[uniquePositions[0]] = numericGg;
    }

    // Если ggRating есть, а ggBestPosition входит в positions, но отсутствует в cleanPosMap — дополняем
    const bestPos = normalizePos(card.ggBestPosition);
    if (bestPos && uniquePositions.includes(bestPos) && cleanPosMap[bestPos] === undefined && numericGg !== null) {
      cleanPosMap[bestPos] = numericGg;
    }

    const hasPosMap = Object.keys(cleanPosMap).length > 0;
    const hasAnyGg = numericGg !== null || hasPosMap;
    if (hasAnyGg) ggrCount += 1;
    if (hasPosMap) positionalCardsCount += 1;

    if (!hasPosMap) {
      return card;
    }
    return {
      ...card,
      ggrByPosition: cleanPosMap,
    };
  });

  return { cards: merged, ggrCount, positionalCardsCount, enrichedFromCache };
}

function isValidStatInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 99;
}

/**
 * Строгий sanity-check перед публикацией/перезаписью базы:
 * - массив валидных карт, каждая OVR >= 75, 6 целых статов 1..99, без запрещённых удалённых легенд;
 * - количество карт не меньше `minRatio` (по умолчанию 90%) от предыдущей базы;
 * - непустой GG-рейтинг (и не меньше 90% от предыдущего числа карт с GG, если известен baseline).
 */
export function validateBundleSanity(cards, options = {}) {
  const {
    previousCardsCount = 0,
    previousGgrCount = 0,
    minRatio = 0.9,
    minAbsoluteCards = 500,
    requireGgr = true,
  } = options;

  if (!Array.isArray(cards) || cards.length === 0) {
    throw new SanityCheckError('База пуста или не является массивом карточек.');
  }

  const effectiveMinCards =
    previousCardsCount > 0
      ? Math.max(Math.min(minAbsoluteCards, previousCardsCount), Math.ceil(previousCardsCount * minRatio))
      : minAbsoluteCards;

  if (cards.length < effectiveMinCards) {
    throw new SanityCheckError(
      `Слишком мало карточек в новой базе: ${cards.length} < допустимого минимума ${effectiveMinCards} (предыдущая база: ${previousCardsCount}, порог ${Math.round(minRatio * 100)}%).`,
      { cardsCount: cards.length, previousCardsCount, effectiveMinCards },
    );
  }

  let below75Count = 0;
  let invalidStatsCount = 0;
  let forbiddenCount = 0;
  let ggrCount = 0;
  let positionalGgrCount = 0;
  const seenIds = new Set();
  let duplicateIds = 0;

  for (const card of cards) {
    if (!card || typeof card !== 'object' || !card.id || !card.name) {
      throw new SanityCheckError('Обнаружена повреждённая запись карты без id или name.');
    }
    const idKey = String(card.id);
    if (seenIds.has(idKey)) duplicateIds += 1;
    else seenIds.add(idKey);

    if (typeof card.ovr !== 'number' || !Number.isFinite(card.ovr) || card.ovr < HARD_MIN_OVR || card.ovr > 99) {
      below75Count += 1;
    }

    const lowerName = String(card.name).trim().toLowerCase();
    if (FORBIDDEN_LEGACY_NAMES.has(lowerName)) {
      forbiddenCount += 1;
    }

    const s = card.stats;
    if (
      !s ||
      !isValidStatInt(s.pac) ||
      !isValidStatInt(s.sho) ||
      !isValidStatInt(s.pas) ||
      !isValidStatInt(s.dri) ||
      !isValidStatInt(s.def) ||
      !isValidStatInt(s.phy)
    ) {
      invalidStatsCount += 1;
    }

    const hasGg = typeof card.ggRating === 'number' && Number.isFinite(card.ggRating) && card.ggRating > 0;
    const hasPosGg =
      card.ggrByPosition &&
      typeof card.ggrByPosition === 'object' &&
      Object.values(card.ggrByPosition).some((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
    if (hasGg || hasPosGg) ggrCount += 1;
    if (hasPosGg) positionalGgrCount += 1;
  }

  if (below75Count > 0) {
    throw new SanityCheckError(`Нарушен инвариант HARD_MIN_OVR=75: найдено ${below75Count} карт с OVR < 75.`);
  }
  if (forbiddenCount > 0) {
    throw new SanityCheckError(`Найдено ${forbiddenCount} запрещённых устаревших карт (например, Yashin).`);
  }
  if (invalidStatsCount > 0) {
    throw new SanityCheckError(`Найдено ${invalidStatsCount} карт с некорректными статами (ожидаются 6 целых 1..99).`);
  }
  if (duplicateIds > 0) {
    throw new SanityCheckError(`Найдено ${duplicateIds} дубликатов ID карт.`);
  }
  if (requireGgr) {
    if (ggrCount === 0) {
      throw new SanityCheckError('GG-рейтинги полностью отсутствуют в собранной базе.');
    }
    if (previousGgrCount > 0) {
      const minGgr = Math.ceil(previousGgrCount * minRatio);
      if (ggrCount < minGgr) {
        throw new SanityCheckError(
          `Слишком мало карт с GG-рейтингом: ${ggrCount} < ${minGgr} (предыдущее: ${previousGgrCount}).`,
          { ggrCount, previousGgrCount, minGgr },
        );
      }
    }
  }

  return {
    ok: true,
    cardsCount: cards.length,
    ggrCount,
    positionalGgrCount,
  };
}

/**
 * Создаёт сжатый `db-bundle.json.gz` (gzip level 9) и `db-manifest.json` в памяти.
 */
export function buildDbBundleBuffers(dbPayload, options = {}) {
  const updatedAt = options.updatedAt || dbPayload.updatedAt || new Date().toISOString();
  const version =
    options.version ||
    `${updatedAt.slice(0, 10).replace(/-/g, '.')}-${updatedAt.slice(11, 16).replace(':', '')}`;
  const cards = Array.isArray(dbPayload.cards) ? dbPayload.cards : [];

  let ggrCount = 0;
  for (const card of cards) {
    const hasGg = typeof card?.ggRating === 'number' && Number.isFinite(card.ggRating) && card.ggRating > 0;
    const hasPos =
      card?.ggrByPosition &&
      typeof card.ggrByPosition === 'object' &&
      Object.values(card.ggrByPosition).some((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
    if (hasGg || hasPos) ggrCount += 1;
  }

  const normalizedPayload = {
    ...dbPayload,
    version: Math.max(5, Number(dbPayload.version) || 5),
    bundleFormatVersion: 1,
    premergedPositionalGgr: true,
    game: 'EA_FC_27',
    hardMinOvr: HARD_MIN_OVR,
    updatedAt,
    cards,
  };

  const rawJson = JSON.stringify(normalizedPayload);
  const rawBuffer = Buffer.from(rawJson, 'utf8');
  const gzipBuffer = zlib.gzipSync(rawBuffer, { level: 9 });
  const sha256 = computeSha256(gzipBuffer);

  const manifest = {
    version,
    updatedAt,
    sha256,
    cardsCount: cards.length,
    ggrCount,
    gzipBytes: gzipBuffer.length,
    rawBytes: rawBuffer.length,
    source: options.source || dbPayload.source || 'r2.fut.gg+futgg-positional',
  };

  return {
    gzipBuffer,
    manifest,
    rawBytes: rawBuffer.length,
    payload: normalizedPayload,
  };
}

/**
 * Атомарно записывает `db-bundle.json.gz` и `db-manifest.json` через `.tmp` с сохранением `.bak`.
 */
export function writeBundleAtomically(outDir, gzipBuffer, manifest) {
  fs.mkdirSync(outDir, { recursive: true });
  const bundlePath = path.join(outDir, 'db-bundle.json.gz');
  const manifestPath = path.join(outDir, 'db-manifest.json');
  const bundleBakPath = `${bundlePath}.bak`;
  const manifestBakPath = `${manifestPath}.bak`;
  const suffix = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const tmpBundle = `${bundlePath}.${suffix}.tmp`;
  const tmpManifest = `${manifestPath}.${suffix}.tmp`;

  try {
    fs.writeFileSync(tmpBundle, gzipBuffer);
    fs.writeFileSync(tmpManifest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    // Перед заменой делаем .bak существующих рабочих файлов
    if (fs.existsSync(bundlePath)) {
      fs.copyFileSync(bundlePath, bundleBakPath);
    }
    if (fs.existsSync(manifestPath)) {
      fs.copyFileSync(manifestPath, manifestBakPath);
    }

    fs.renameSync(tmpBundle, bundlePath);
    fs.renameSync(tmpManifest, manifestPath);
  } catch (err) {
    try {
      fs.rmSync(tmpBundle, { force: true });
      fs.rmSync(tmpManifest, { force: true });
    } catch {
      // ignore cleanup error
    }
    throw err;
  }

  return { bundlePath, manifestPath, bundleBakPath, manifestBakPath };
}

/**
 * Проверяет и распаковывает `db-bundle.json.gz` с верификацией `sha256`.
 */
export function unpackAndVerifyBundleBuffer(gzipBuffer, expectedSha256) {
  const actualSha256 = computeSha256(gzipBuffer);
  if (expectedSha256 && actualSha256 !== expectedSha256.toLowerCase()) {
    throw new Error(`Несовпадение sha256 бандла: ожидалось ${expectedSha256}, получено ${actualSha256}`);
  }
  const text = zlib.gunzipSync(gzipBuffer).toString('utf8');
  const payload = JSON.parse(text);
  if (!payload || typeof payload !== 'object' || !Array.isArray(payload.cards)) {
    throw new Error('Распакованный бандл не содержит массива cards.');
  }
  return { payload, sha256: actualSha256 };
}

// ==================== СЕТЕВОЕ ОБНОВЛЕНИЕ R2 + DELTA ПОЗИЦИОННОГО GG ====================

async function fetchJsonChecked(url, fetchImpl = fetch) {
  const resp = await fetchImpl(url, {
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    headers: { Accept: 'application/json' },
  });
  const text = await resp.text();
  if (isCloudflareChallenge(resp.status, text.slice(0, 600), resp.headers)) {
    throw new CloudflareBlockedError(`Источник ${url} заблокирован Cloudflare / HTTP ${resp.status}`, resp.status);
  }
  if (!resp.ok) {
    const err = new Error(`HTTP ${resp.status} при запросе ${url}`);
    err.exitCode = EXIT_NETWORK_ERROR;
    throw err;
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`Некорректный JSON от ${url}`);
  }
}

export function decodeR2GgRatings({ ggRatings, coreData }) {
  const roles = Array.isArray(coreData?.roles) ? coreData.roles : [];
  const roleByPosId = new Map();
  const roleById = new Map();
  for (const r of roles) {
    const posName = normalizePos(r?.positionName);
    if (!posName) continue;
    if (Number.isInteger(r?.position)) roleByPosId.set(r.position, posName);
    if (Number.isInteger(r?.id)) roleById.set(r.id, posName);
  }

  const ratings = new Map();
  const id0 = ggRatings?.id0;
  const d = Array.isArray(ggRatings?.d) ? ggRatings.d : null;
  const sc = Array.isArray(ggRatings?.sc) ? ggRatings.sc : null;
  const pos = Array.isArray(ggRatings?.pos) ? ggRatings.pos : null;
  if (!Number.isSafeInteger(id0) || !d || !sc || !pos || sc.length !== d.length + 1 || pos.length !== sc.length) {
    throw new Error('Некорректный формат player-gg-ratings из r2.fut.gg');
  }

  let eaId = id0;
  for (let i = 0; i < sc.length; i += 1) {
    if (i > 0) eaId += d[i - 1];
    const score = Math.round((sc[i] / 100) * 100) / 100;
    const bestPos = roleByPosId.get(pos[i]) ?? null;
    if (Number.isFinite(score) && score > 0 && score <= 100) {
      ratings.set(String(eaId), { ggRating: score, ggBestPosition: bestPos });
    }
  }
  return { ratings, roleById };
}

export function decodeR2PcPrices(index, dynamic) {
  if (
    index?.v !== 2 ||
    dynamic?.v !== 2 ||
    !Array.isArray(index.d) ||
    !Array.isArray(dynamic.p) ||
    !Array.isArray(dynamic.s) ||
    dynamic.p.length !== index.d.length + 1 ||
    dynamic.s.length !== dynamic.p.length
  ) {
    throw new Error('Некорректный формат цен ПК из r2.fut.gg');
  }
  const prices = new Map();
  let id = index.id0;
  for (let i = 0; i < dynamic.p.length; i += 1) {
    if (i > 0) id += index.d[i - 1];
    const price = dynamic.p[i];
    const status = dynamic.s[i];
    prices.set(String(id), status === 0 ? price : 0);
  }
  return prices;
}

export async function refreshFromFutggR2(cards, fetchImpl = fetch) {
  const manifest = await fetchJsonChecked(`${R2_BASE_URL}manifest.json`, fetchImpl);
  const manifestHashes = {};
  const urls = R2_KEYS.map((key) => {
    const hash = manifest?.[key];
    if (typeof hash !== 'string' || !/^[a-f0-9]{8,64}$/i.test(hash)) {
      throw new Error(`Некорректный хеш r2.fut.gg для ${key}`);
    }
    manifestHashes[key] = hash;
    return `${R2_BASE_URL}${key}.v1.${hash}.json`;
  });

  const [ggRatings, coreData, pricesIndex, pricesPcDyn] = await Promise.all(
    urls.map((u) => fetchJsonChecked(u, fetchImpl)),
  );
  const { ratings, roleById } = decodeR2GgRatings({ ggRatings, coreData });
  const prices = decodeR2PcPrices(pricesIndex, pricesPcDyn);

  let updatedGgCount = 0;
  let updatedPriceCount = 0;
  const nextCards = cards.map((card) => {
    const r = ratings.get(String(card.id));
    const p = prices.get(String(card.id));
    const next = { ...card };
    if (r) {
      next.ggRating = r.ggRating;
      const bestPos = normalizePos(r.ggBestPosition) ?? card.ggBestPosition;
      if (bestPos) next.ggBestPosition = bestPos;
      if (
        card.ggrByPosition &&
        bestPos &&
        Array.isArray(card.positions) &&
        card.positions.includes(bestPos)
      ) {
        next.ggrByPosition = {
          ...card.ggrByPosition,
          [bestPos]: r.ggRating,
        };
      }
      updatedGgCount += 1;
    }
    const isProtectedReward = Boolean(card.isSbc || card.isObjective || card.isTradeable === false);
    if (p !== undefined && !isProtectedReward) {
      next.coinPrice = p;
      if (p > 0) {
        next.marketPlatform = 'pc';
        updatedPriceCount += 1;
      }
    }
    return next;
  });

  if (updatedGgCount === 0 || updatedPriceCount === 0) {
    throw new SanityCheckError(
      `Нулевое совпадение R2-данных с локальной базой (GG=${updatedGgCount}, prices=${updatedPriceCount}).`,
    );
  }

  return {
    cards: nextCards,
    manifestHashes,
    roleById,
    updatedGgCount,
    updatedPriceCount,
  };
}

/**
 * Дельта-допарсинг попозиционного GG только для мультипозиционных карт без полного `ggrByPosition`.
 * Если все карты уже покрыты (очередь = 0), не делает ни одного запроса к www.fut.gg.
 */
async function syncMissingPositionalGgr(cards, roleById, fetchImpl = fetch) {
  const missing = cards.filter((card) => {
    const positions = [...new Set((card.positions || []).map(normalizePos).filter(Boolean))];
    if (positions.length <= 1) return false;
    return !isCacheEntryComplete(card.ggrByPosition, positions);
  });

  if (missing.length === 0) {
    return { cards, fetchedCount: 0, cloudflareBlocked: false };
  }

  const aimd = new AimdConcurrencyController({
    minConcurrency: 2,
    startConcurrency: 6,
    maxConcurrency: 10,
    minJitterMs: 40,
    maxJitterMs: 100,
  });

  const fetchedById = new Map();
  let cfError = null;
  const queue = missing.map((card) => ({ card, attempts: 0 }));

  const worker = async () => {
    while (queue.length > 0 && !cfError) {
      await aimd.waitForTurn();
      const job = queue.shift();
      if (!job || cfError) break;
      const eaId = String(job.card.id);
      const allowed = [...new Set((job.card.positions || []).map(normalizePos).filter(Boolean))];
      const url = `${METARANK_API_BASE}${encodeURIComponent(eaId)}/?game=27`;

      try {
        const resp = await fetchImpl(url, {
          signal: AbortSignal.timeout(8_000),
          headers: { Accept: 'application/json' },
        });
        const text = await resp.text();
        if (isCloudflareChallenge(resp.status, text.slice(0, 600), resp.headers)) {
          const retryMs = parseRetryAfterMs(resp.headers?.get?.('retry-after'));
          aimd.onThrottle(retryMs);
          if (job.attempts < 1) {
            job.attempts += 1;
            queue.push(job);
            continue;
          }
          cfError = new CloudflareBlockedError(
            `www.fut.gg вернул HTTP ${resp.status} (Cloudflare challenge) при дельта-загрузке попозиционного GG (карта ${eaId}).`,
            resp.status,
          );
          break;
        }
        if (resp.status === 429) {
          const retryMs = parseRetryAfterMs(resp.headers?.get?.('retry-after'));
          aimd.onThrottle(retryMs);
          if (job.attempts < 2) {
            job.attempts += 1;
            queue.push(job);
          }
          continue;
        }
        if (!resp.ok) {
          aimd.onError();
          continue;
        }
        const extracted = extractPositionalGgrFromMetarankJson(text, eaId, allowed, roleById);
        aimd.onSuccess();
        if (extracted && Object.keys(extracted).length > 0) {
          fetchedById.set(eaId, extracted);
        }
      } catch {
        aimd.onError();
        if (job.attempts < 1) {
          job.attempts += 1;
          queue.push(job);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(6, missing.length) }, () => worker()));

  if (cfError && fetchedById.size === 0) {
    throw cfError;
  }

  const merged = mergePositionalGgrIntoCards(cards, fetchedById);
  return {
    cards: merged.cards,
    fetchedCount: fetchedById.size,
    cloudflareBlocked: Boolean(cfError),
  };
}

function parseCliArgs(argv) {
  const args = {
    fromLocal: false,
    skipPositional: false,
    outDir: path.join(PROJECT_ROOT, 'public', 'data'),
    baselinePath: '',
    dbPath: path.join(PROJECT_ROOT, 'public', 'data', 'fc27_cards_db.json'),
    syncReleaseData: false,
  };
  for (const raw of argv) {
    if (raw === '--from-local' || raw === '--skip-network') args.fromLocal = true;
    else if (raw === '--skip-positional') args.skipPositional = true;
    else if (raw === '--sync-release-data') args.syncReleaseData = true;
    else if (raw.startsWith('--out-dir=')) args.outDir = path.resolve(PROJECT_ROOT, raw.slice('--out-dir='.length));
    else if (raw.startsWith('--baseline=')) args.baselinePath = path.resolve(PROJECT_ROOT, raw.slice('--baseline='.length));
    else if (raw.startsWith('--db=')) args.dbPath = path.resolve(PROJECT_ROOT, raw.slice('--db='.length));
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  const startedAt = performance.now();

  const sourcePath =
    args.baselinePath && fs.existsSync(args.baselinePath) ? args.baselinePath : args.dbPath;
  const basePayload = readDatabasePayloadFile(sourcePath);
  const previousCardsCount = basePayload.cards.length;
  const previousGgrCount = basePayload.cards.filter(
    (c) =>
      (typeof c?.ggRating === 'number' && c.ggRating > 0) ||
      (c?.ggrByPosition && Object.keys(c.ggrByPosition).length > 0),
  ).length;

  // Подхватываем локальный кэш попозиционного GG (если лежит в корне или рядом с базой)
  const positionalCache = readPositionalCacheMap([
    path.join(PROJECT_ROOT, 'futgg_positional_ggr.json'),
    path.join(path.dirname(sourcePath), 'futgg_positional_ggr.json'),
    path.join(PROJECT_ROOT, 'data', 'futgg_positional_ggr.json'),
  ]);

  let workingCards = mergePositionalGgrIntoCards(basePayload.cards, positionalCache).cards;
  let manifestHashes = basePayload.manifestHashes;
  let sourceLabel = args.fromLocal ? 'local-bundle' : 'r2.fut.gg+futgg-positional';
  let updatedAt = args.fromLocal && basePayload.updatedAt ? basePayload.updatedAt : new Date().toISOString();

  if (!args.fromLocal) {
    console.log(`[build-db-bundle] Обновляем глобальные GG и цены ПК с ${R2_BASE_URL} (baseline: ${previousCardsCount} карт)...`);
    const r2 = await refreshFromFutggR2(workingCards);
    workingCards = r2.cards;
    manifestHashes = r2.manifestHashes;
    updatedAt = new Date().toISOString();
    console.log(
      `[build-db-bundle] R2 OK: GG=${r2.updatedGgCount}, PC prices=${r2.updatedPriceCount}`,
    );

    if (!args.skipPositional) {
      const posRes = await syncMissingPositionalGgr(workingCards, r2.roleById);
      workingCards = posRes.cards;
      console.log(
        `[build-db-bundle] Попозиционный GG (delta): догружено ${posRes.fetchedCount} карт`,
      );
    }
  } else {
    console.log(`[build-db-bundle] Локальная сборка бандла из ${sourcePath} (${workingCards.length} карт)...`);
  }

  const mergedFinal = mergePositionalGgrIntoCards(workingCards, positionalCache);
  const sanity = validateBundleSanity(mergedFinal.cards, {
    previousCardsCount,
    previousGgrCount,
    minRatio: 0.9,
    requireGgr: true,
  });

  const { gzipBuffer, manifest, rawBytes } = buildDbBundleBuffers(
    {
      ...basePayload,
      ...(manifestHashes ? { manifestHashes } : {}),
      cards: mergedFinal.cards,
    },
    { updatedAt, source: sourceLabel },
  );

  const written = writeBundleAtomically(args.outDir, gzipBuffer, manifest);
  if (args.syncReleaseData) {
    const releaseDataDir = path.join(PROJECT_ROOT, 'release', 'EA-FC-27-Fantasy-Draft', 'data');
    if (fs.existsSync(releaseDataDir)) {
      writeBundleAtomically(releaseDataDir, gzipBuffer, manifest);
    }
  }

  const elapsedMs = Math.round(performance.now() - startedAt);
  const ratio = ((1 - gzipBuffer.length / Math.max(1, rawBytes)) * 100).toFixed(1);
  console.log(
    `[build-db-bundle] ГОТОВО за ${elapsedMs} мс | карт=${sanity.cardsCount} (GG=${sanity.ggrCount}, posGG=${sanity.positionalGgrCount}) | ` +
      `raw=${(rawBytes / 1024).toFixed(1)} КБ -> gzip=${(gzipBuffer.length / 1024).toFixed(1)} КБ (-${ratio}%) | ` +
      `sha256=${manifest.sha256.slice(0, 12)}... | ${written.bundlePath}`,
  );
}

const isMainEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isMainEntry) {
  main().catch((err) => {
    const code =
      typeof err?.exitCode === 'number'
        ? err.exitCode
        : err instanceof CloudflareBlockedError
          ? EXIT_CLOUDFLARE_BLOCKED
          : err instanceof SanityCheckError
            ? EXIT_SANITY_FAILED
            : EXIT_NETWORK_ERROR;
    console.error(`[build-db-bundle] ОШИБКА (exit=${code}): ${err?.message || err}`);
    process.exit(code);
  });
}
