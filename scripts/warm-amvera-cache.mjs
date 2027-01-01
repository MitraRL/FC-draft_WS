#!/usr/bin/env node
/**
 * Одноразовый (или периодический) CLI-прогрев дискового WebP-кэша `/data/img-cache` на Amvera.
 * Заранее прогревает все уникальные эмблемы клубов, лиг, флаги наций (w=64) и портреты (w=280 + серверный &fb=).
 * Включает мягкое ограничение скорости (`--rps`, по умолчанию 13 req/s) и авто-ретрай при `HTTP 429` / сетевых сбоях.
 *
 * Использование:
 *   node scripts/warm-amvera-cache.mjs
 *   node scripts/warm-amvera-cache.mjs --base=https://draft-mitrael.msk1.amvera.tech --preset=top5_men_icons --rps=13 --concurrency=6
 *   node scripts/warm-amvera-cache.mjs --preset=all --rps=13 --concurrency=6
 *   node scripts/warm-amvera-cache.mjs --emblems-only
 *   node scripts/warm-amvera-cache.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const DEFAULT_BASE_URL = 'https://draft-mitrael.msk1.amvera.tech';
const DEFAULT_RPS = 13;
const DEFAULT_CONCURRENCY = 6;
const DEFAULT_MAX_RETRIES = 6;
const DEFAULT_429_COOLDOWN_MS = 18_000;
const TOP5_MEN_LEAGUE_IDS = new Set([13, 53, 19, 31, 16]);
const ICONS_LEAGUE_ID = 2118;

const ALLOWED_HOSTS = new Set([
  'game-assets.fut.gg',
  'ratings-images-prod.pulse.ea.com',
  'cdn.futwiz.com',
  'drop-assets.ea.com',
  'media.contentapi.ea.com',
  'www.ea.com',
  'futmcp.com',
  'media.api-sports.io',
  'toppserien.no',
]);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function parseArgs(argv) {
  const opts = {
    baseUrl: DEFAULT_BASE_URL,
    preset: 'top5_men_icons',
    concurrency: DEFAULT_CONCURRENCY,
    rps: DEFAULT_RPS,
    maxRetries: DEFAULT_MAX_RETRIES,
    offset: 0,
    emblemsOnly: false,
    dryRun: false,
    timeoutMs: 15_000,
  };
  for (const arg of argv) {
    if (arg.startsWith('--base=')) opts.baseUrl = arg.slice('--base='.length).trim().replace(/\/+$/, '');
    else if (arg.startsWith('--preset=')) opts.preset = arg.slice('--preset='.length).trim().toLowerCase();
    else if (arg.startsWith('--concurrency=')) {
      const n = Number(arg.slice('--concurrency='.length));
      if (Number.isFinite(n) && n >= 1 && n <= 24) opts.concurrency = Math.floor(n);
    } else if (arg.startsWith('--rps=')) {
      const n = Number(arg.slice('--rps='.length));
      if (Number.isFinite(n) && n >= 0 && n <= 100) opts.rps = n;
    } else if (arg.startsWith('--max-retries=')) {
      const n = Number(arg.slice('--max-retries='.length));
      if (Number.isFinite(n) && n >= 0 && n <= 20) opts.maxRetries = Math.floor(n);
    } else if (arg.startsWith('--offset=')) {
      const n = Number(arg.slice('--offset='.length));
      if (Number.isFinite(n) && n >= 0) opts.offset = Math.floor(n);
    } else if (arg.startsWith('--timeout-ms=')) {
      const n = Number(arg.slice('--timeout-ms='.length));
      if (Number.isFinite(n) && n >= 1000 && n <= 60_000) opts.timeoutMs = Math.floor(n);
    } else if (arg === '--emblems-only') opts.emblemsOnly = true;
    else if (arg === '--dry-run') opts.dryRun = true;
  }
  return opts;
}

/**
 * Разбирает заголовок `Retry-After` (секунды или HTTP-date) для `HTTP 429`.
 * При отсутствии заголовка возвращает адаптивную паузу 18–30 с (+ небольшой джиттер).
 */
export function parseRetryAfterMs(retryAfterHeader, attempt = 1, nowMs = Date.now()) {
  if (typeof retryAfterHeader === 'string' && retryAfterHeader.trim()) {
    const trimmed = retryAfterHeader.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const seconds = Number(trimmed);
      if (Number.isFinite(seconds) && seconds > 0) {
        return Math.min(90_000, Math.max(1_000, Math.ceil(seconds * 1000) + 500));
      }
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      const delta = parsedDate - nowMs;
      if (delta > 0) {
        return Math.min(90_000, Math.max(1_000, Math.ceil(delta) + 500));
      }
    }
  }
  // Без Retry-After: 18с, 20с, 24с, 28с... (потолок 45с)
  const base = DEFAULT_429_COOLDOWN_MS + Math.max(0, attempt - 1) * 4_000;
  return Math.min(45_000, base);
}

/**
 * Общий ограничитель скорости запросов (req/s) + глобальный cooldown при 429 для всех воркеров.
 */
export function createRpsPacer(rps) {
  const intervalMs = Number.isFinite(rps) && rps > 0 ? 1000 / rps : 0;
  let nextSlotMs = performance.now();
  let pausedUntilMs = 0;

  return {
    pauseFor(ms) {
      const target = performance.now() + Math.max(0, ms);
      if (target > pausedUntilMs) {
        pausedUntilMs = target;
      }
      if (nextSlotMs < pausedUntilMs) {
        nextSlotMs = pausedUntilMs;
      }
    },
    async acquire() {
      while (true) {
        const now = performance.now();
        const waitUntil = Math.max(nextSlotMs, pausedUntilMs);
        if (waitUntil <= now) {
          nextSlotMs = intervalMs > 0 ? now + intervalMs : now;
          return;
        }
        const mySlot = waitUntil;
        nextSlotMs = intervalMs > 0 ? mySlot + intervalMs : mySlot;
        await sleep(mySlot - now);
        // Если пока спали, другой воркер словил 429 и сдвинул pausedUntilMs — ждём новый слот
        if (performance.now() >= pausedUntilMs) {
          return;
        }
      }
    },
  };
}

function isAllowedHttpsUrl(raw) {
  if (!raw || typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (!/^https:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' && ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function numericId(val) {
  if (val === undefined || val === null) return null;
  const s = String(val).trim();
  return /^\d{1,12}$/.test(s) && Number(s) > 0 ? s : null;
}

function loadCardsDatabase() {
  const jsonCandidates = [
    path.join(ROOT_DIR, 'public', 'data', 'fc27_cards_db.json'),
    path.join(ROOT_DIR, 'release', 'EA-FC-27-Fantasy-Draft', 'data', 'fc27_cards_db.json'),
  ];
  for (const p of jsonCandidates) {
    if (fs.existsSync(p)) {
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      const cards = Array.isArray(parsed) ? parsed : parsed.cards;
      if (Array.isArray(cards) && cards.length > 0) {
        return { cards, filePath: p };
      }
    }
  }
  const gzPath = path.join(ROOT_DIR, 'public', 'data', 'db-bundle.json.gz');
  if (fs.existsSync(gzPath)) {
    const parsed = JSON.parse(zlib.gunzipSync(fs.readFileSync(gzPath)).toString('utf8'));
    if (Array.isArray(parsed?.cards) && parsed.cards.length > 0) {
      return { cards: parsed.cards, filePath: gzPath };
    }
  }
  throw new Error('Не найдена локальная база карточек (public/data/fc27_cards_db.json или db-bundle.json.gz).');
}

function matchesPreset(card, preset) {
  if (preset === 'all') return true;
  const leagueNum = Number(card.futdbLeagueId ?? card.leagueId);
  if (card.cardType === 'ICON' || card.cardType === 'HERO' || leagueNum === ICONS_LEAGUE_ID) {
    return true;
  }
  return TOP5_MEN_LEAGUE_IDS.has(leagueNum);
}

export function buildWarmQueue(cards, options = {}) {
  const preset = options.preset || 'top5_men_icons';
  const emblemsOnly = Boolean(options.emblemsOnly);

  const emblemMap = new Map();
  const portraitMap = new Map();

  const addEmblem = (url, fb) => {
    if (!isAllowedHttpsUrl(url)) return;
    const validFb = fb && fb !== url && isAllowedHttpsUrl(fb) ? fb : null;
    if (!emblemMap.has(url)) {
      emblemMap.set(url, { kind: 'emblem', url, width: 64, fallbackUrl: validFb });
    }
  };

  const addPortrait = (url, fb) => {
    if (!isAllowedHttpsUrl(url)) return;
    const validFb = fb && fb !== url && isAllowedHttpsUrl(fb) ? fb : null;
    if (!portraitMap.has(url)) {
      portraitMap.set(url, { kind: 'portrait', url, width: 280, fallbackUrl: validFb });
    }
  };

  // 1. Уникальные логотипы клубов, лиг и флаги наций прогреваем по ВСЕЙ базе (они маленькие и общие для всех пресетов)
  for (const card of cards) {
    if (!card || typeof card !== 'object') continue;
    const nationId = numericId(card.futdbNationId) ?? numericId(card.nationId);
    const nationUrl = nationId ? `https://cdn.futwiz.com/assets/img/fc27/flags/${nationId}.png` : null;
    addEmblem(nationUrl || card.nationSourceImageUrl, card.nationSourceImageUrl);

    if (card.cardType !== 'ICON' && card.cardType !== 'HERO') {
      const clubId = numericId(card.futdbClubId) ?? numericId(card.clubId);
      const clubUrl = clubId ? `https://cdn.futwiz.com/assets/img/fc27/badges/${clubId}.png` : null;
      addEmblem(clubUrl || card.clubSourceImageUrl, card.clubSourceImageUrl);
    }

    const leagueId = numericId(card.futdbLeagueId) ?? numericId(card.leagueId);
    const leagueUrl = leagueId ? `https://cdn.futwiz.com/assets/img/fc27/leagues/${leagueId}.png` : null;
    addEmblem(
      isAllowedHttpsUrl(card.leagueSourceImageUrl) ? card.leagueSourceImageUrl : leagueUrl,
      leagueUrl,
    );

    if (emblemsOnly || !matchesPreset(card, preset)) continue;

    const baseId = numericId(card.basePlayerId);
    const eaUrl = baseId
      ? `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${baseId}.webp`
      : null;
    const futwizFace = baseId ? `https://cdn.futwiz.com/assets/img/fc27/faces/${baseId}.png` : null;
    const dynUrl = isAllowedHttpsUrl(card.dynamicImageUrl) ? card.dynamicImageUrl : null;
    const srcUrl = isAllowedHttpsUrl(card.sourceImageUrl) ? card.sourceImageUrl : null;

    if (card.specialImageIsDynamic && dynUrl) {
      addPortrait(dynUrl, srcUrl || eaUrl || futwizFace);
    } else {
      addPortrait(srcUrl || eaUrl || dynUrl, dynUrl || futwizFace);
    }
  }

  return {
    emblems: Array.from(emblemMap.values()),
    portraits: Array.from(portraitMap.values()),
    items: [...emblemMap.values(), ...portraitMap.values()],
  };
}

export async function fetchWithRetry(target, opts, pacer, counters, fetchImpl = globalThis.fetch) {
  let lastStatus = 0;
  let lastError = '';

  for (let attempt = 1; attempt <= opts.maxRetries + 1; attempt += 1) {
    await pacer.acquire();
    try {
      const resp = await fetchImpl(target, {
        method: 'GET',
        signal: AbortSignal.timeout(opts.timeoutMs),
        headers: { Accept: 'image/webp,*/*;q=0.8' },
      });
      const buf = await resp.arrayBuffer();

      if (resp.ok) {
        return { ok: true, resp, buf };
      }

      lastStatus = resp.status;
      lastError = `HTTP ${resp.status}`;

      if (resp.status === 429 && attempt <= opts.maxRetries) {
        counters.retries429 += 1;
        const retryAfterRaw = resp.headers.get('retry-after');
        const waitMs = parseRetryAfterMs(retryAfterRaw, attempt);
        pacer.pauseFor(waitMs);
        if (counters.retries429 <= 5 || counters.retries429 % 5 === 0) {
          console.log(
            `[warm-amvera] HTTP 429 (Retry-After=${retryAfterRaw ?? 'none'}) -> пауза ${(waitMs / 1000).toFixed(1)}с и повтор (попытка ${attempt}/${opts.maxRetries})`,
          );
        }
        continue;
      }

      if ((resp.status === 502 || resp.status === 503 || resp.status === 504 || resp.status === 408) && attempt <= opts.maxRetries) {
        counters.retriesOther += 1;
        const backoffMs = Math.min(12_000, 2_000 * attempt);
        pacer.pauseFor(backoffMs);
        if (counters.retriesOther <= 5 || counters.retriesOther % 10 === 0) {
          console.log(
            `[warm-amvera] HTTP ${resp.status} -> пауза ${(backoffMs / 1000).toFixed(1)}с и повтор (попытка ${attempt}/${opts.maxRetries})`,
          );
        }
        continue;
      }

      return { ok: false, status: lastStatus, error: lastError };
    } catch (err) {
      lastStatus = 0;
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt <= opts.maxRetries) {
        counters.retriesOther += 1;
        const backoffMs = Math.min(15_000, 2_500 * attempt);
        pacer.pauseFor(backoffMs);
        if (counters.retriesOther <= 5 || counters.retriesOther % 10 === 0) {
          console.log(
            `[warm-amvera] Сетевой сбой (${lastError}) -> пауза ${(backoffMs / 1000).toFixed(1)}с и повтор (попытка ${attempt}/${opts.maxRetries})`,
          );
        }
        continue;
      }
      return { ok: false, status: lastStatus, error: lastError };
    }
  }

  return { ok: false, status: lastStatus, error: lastError || 'MAX_RETRIES_EXCEEDED' };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { cards, filePath } = loadCardsDatabase();
  const queue = buildWarmQueue(cards, opts);

  console.log(
    `[warm-amvera] База: ${path.basename(filePath)} (${cards.length} карт) | сервер: ${opts.baseUrl}`,
  );
  console.log(
    `[warm-amvera] План прогрева (preset=${opts.preset}): эмблемы w=64: ${queue.emblems.length}, портреты w=280: ${queue.portraits.length}, всего: ${queue.items.length} (concurrency=${opts.concurrency}, rps=${opts.rps > 0 ? opts.rps : 'unlimited'}, maxRetries=${opts.maxRetries})`,
  );

  if (opts.dryRun) {
    console.log('[warm-amvera] --dry-run: сетевые запросы не выполнялись.');
    return;
  }

  const pacer = createRpsPacer(opts.rps);
  const startIndex = Math.min(queue.items.length, Math.max(0, opts.offset));
  const totalToProcess = queue.items.length - startIndex;
  if (startIndex > 0) {
    console.log(`[warm-amvera] Старт со смещения --offset=${startIndex} (осталось ${totalToProcess} из ${queue.items.length})`);
  }

  const startedMs = performance.now();
  let lastLogMs = startedMs;
  let cursor = startIndex;
  let done = 0;
  let hit = 0;
  let disk = 0;
  let miss = 0;
  let fallbackCount = 0;
  let errors = 0;
  let emblemBytes = 0;
  let emblemOk = 0;
  let portraitBytes = 0;
  let portraitOk = 0;
  const retryCounters = { retries429: 0, retriesOther: 0 };
  const failedItems = [];

  const logProgress = (force = false) => {
    const nowMs = performance.now();
    const shouldTimeLog = nowMs - lastLogMs >= 15_000;
    if (!force && done % 100 !== 0 && done !== totalToProcess && !shouldTimeLog) return;
    lastLogMs = nowMs;
    const elapsedSec = Math.max(0.1, (nowMs - startedMs) / 1000);
    const rps = (done / elapsedSec).toFixed(1);
    const avgPortraitKb = portraitOk > 0 ? (portraitBytes / portraitOk / 1024).toFixed(1) : '—';
    const avgEmblemKb = emblemOk > 0 ? (emblemBytes / emblemOk / 1024).toFixed(1) : '—';
    console.log(
      `[warm-amvera] ${done}/${totalToProcess} (${Math.round((done / Math.max(1, totalToProcess)) * 100)}%) | HIT=${hit} DISK=${disk} MISS=${miss} FB=${fallbackCount} 429-retry=${retryCounters.retries429} net-retry=${retryCounters.retriesOther} ERR=${errors} | avg портрет=${avgPortraitKb} КБ, иконка=${avgEmblemKb} КБ | ${rps} req/s`,
    );
  };

  const worker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= queue.items.length) break;
      const item = queue.items[idx];
      const qs = new URLSearchParams({ u: item.url, w: String(item.width) });
      if (item.fallbackUrl) qs.set('fb', item.fallbackUrl);
      const target = `${opts.baseUrl}/api/img?${qs.toString()}`;

      try {
        const res = await fetchWithRetry(target, opts, pacer, retryCounters);
        if (res.ok) {
          const cacheHeader = (res.resp.headers.get('x-image-proxy-cache') || '').toUpperCase();
          if (cacheHeader === 'HIT') hit += 1;
          else if (cacheHeader === 'DISK') disk += 1;
          else miss += 1;
          if (res.resp.headers.get('x-image-proxy-source') === 'fallback') fallbackCount += 1;

          if (item.kind === 'portrait') {
            portraitOk += 1;
            portraitBytes += res.buf.byteLength;
          } else {
            emblemOk += 1;
            emblemBytes += res.buf.byteLength;
          }
        } else {
          errors += 1;
          if (failedItems.length < 20) {
            failedItems.push({ kind: item.kind, url: item.url, status: res.status, error: res.error });
          }
        }
      } finally {
        done += 1;
        logProgress(false);
      }
    }
  };

  await Promise.all(Array.from({ length: opts.concurrency }, () => worker()));
  logProgress(true);
  const totalSec = ((performance.now() - startedMs) / 1000).toFixed(1);
  const totalMb = ((portraitBytes + emblemBytes) / (1024 * 1024)).toFixed(2);
  console.log(
    `[warm-amvera] ЗАВЕРШЕНО за ${totalSec} с | всего WebP: ${totalMb} МБ | HIT=${hit} DISK=${disk} MISS=${miss} FB=${fallbackCount} | 429-ретраи: ${retryCounters.retries429}, прочие ретраи: ${retryCounters.retriesOther} | портреты: ${portraitOk} (средн. ${portraitOk ? (portraitBytes / portraitOk / 1024).toFixed(1) : 0} КБ) | иконки: ${emblemOk} (средн. ${emblemOk ? (emblemBytes / emblemOk / 1024).toFixed(1) : 0} КБ) | ошибок: ${errors}`,
  );
  if (failedItems.length > 0) {
    console.log('[warm-amvera] Примеры ошибок:', JSON.stringify(failedItems, null, 2));
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error('[warm-amvera] Ошибка:', err);
    process.exit(1);
  });
}
