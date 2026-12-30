import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { Pool } from 'undici';

const brotliDecompressAsync = promisify(zlib.brotliDecompress);
const gunzipAsync = promisify(zlib.gunzip);
const inflateAsync = promisify(zlib.inflate);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const PUBLIC_DB_PATH = path.join(rootDir, 'public', 'data', 'fc27_cards_db.json');
const LOCAL_DATA_DB_PATH = path.join(rootDir, 'data', 'fc27_cards_db.json');
const RELEASE_DB_PATH = path.join(rootDir, 'release', 'EA-FC-27-Fantasy-Draft', 'data', 'fc27_cards_db.json');
const RELEASE_CACHE_PATH = path.join(rootDir, 'release', 'EA-FC-27-Fantasy-Draft', 'data', 'futgg_positional_ggr.json');
const DUMP_PATH = path.join(rootDir, 'futgg_fc27_dump.json');
const GGR_MAP_PATH = path.join(rootDir, 'futgg_ggr_map.json');
const CACHE_PATH = path.join(rootDir, 'futgg_positional_ggr.json');
const DEFAULT_JOURNAL_PATH = path.join(rootDir, '.tmp', 'sync-positional-ggr.journal.ndjson');

const FUTGG_ORIGIN = 'https://www.fut.gg';
const REQUEST_TIMEOUT_MS = 8000;
const MAX_TASK_ATTEMPTS = 4;
const PROGRESS_LOG_EVERY = 25;
const PROGRESS_LOG_INTERVAL_MS = 1500;

export const DEFAULT_AIMD_OPTIONS = {
  minConcurrency: 2,
  startConcurrency: 8,
  maxConcurrency: 14,
  rampUpAfterSuccesses: 25,
  jitterMinMs: 30,
  jitterMaxMs: 90,
  backoffMs: [2000, 5000, 12000],
};

const VALID_POSITIONS = new Set([
  'GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST',
]);

export function normalizePos(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const upper = raw.trim().toUpperCase();
  if (upper === 'LWB') return 'LB';
  if (upper === 'RWB') return 'RB';
  if (upper === 'CF') return 'ST';
  if (upper === 'LF') return 'LW';
  if (upper === 'RF') return 'RW';
  return VALID_POSITIONS.has(upper) ? upper : null;
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readJsonClean(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

/**
 * Атомарная запись JSON через временный `.tmp` с сохранением резервной копии `.bak`
 * (если предыдущий файл существовал и не пуст).
 */
export function writeJsonAtomicWithBackup(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const serialized = JSON.stringify(data);
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  const bak = `${filePath}.bak`;

  fs.writeFileSync(tmp, serialized, 'utf8');

  if (fs.existsSync(filePath)) {
    try {
      const st = fs.statSync(filePath);
      if (st.isFile() && st.size > 2) {
        fs.copyFileSync(filePath, bak);
      }
    } catch {
      // Не блокируем основную запись, если .bak временно недоступен
    }
  }

  fs.renameSync(tmp, filePath);
}

/** Дописывает одну спарсенную запись в лёгкий .ndjson журнал без переписывания всего JSON */
export function appendJournalEntry(journalPath, eaId, ggrByPosition) {
  fs.mkdirSync(path.dirname(journalPath), { recursive: true });
  const line = `${JSON.stringify({ eaId: String(eaId), ggrByPosition })}\n`;
  fs.appendFileSync(journalPath, line, 'utf8');
}

/**
 * Восстанавливает накопленный прогресс из `.ndjson`-журнала (безопасно игнорируя
 * возможную оборванную последнюю строку после аварийной остановки).
 */
export function replayJournalIntoCache(journalPath, byEaId) {
  if (!journalPath || !fs.existsSync(journalPath)) return 0;
  let recovered = 0;
  const content = fs.readFileSync(journalPath, 'utf8');
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    try {
      const parsed = JSON.parse(line);
      const eaId = parsed?.eaId != null ? String(parsed.eaId).trim() : '';
      const map = parsed?.ggrByPosition;
      if (!eaId || !map || typeof map !== 'object') continue;
      const clean = {};
      for (const [rawPos, rawVal] of Object.entries(map)) {
        const pos = normalizePos(rawPos);
        if (!pos) continue;
        if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0 && rawVal <= 100) {
          clean[pos] = round2(rawVal);
        }
      }
      if (Object.keys(clean).length > 0) {
        byEaId[eaId] = { ...(byEaId[eaId] ?? {}), ...clean };
        recovered += 1;
      }
    } catch {
      // Повреждённая или усечённая строка журнала — пропускаем
    }
  }
  return recovered;
}

export function buildMetarankRolePositionMap(ggrMap) {
  const map = new Map();
  const roles = ggrMap?.coreData?.roles;
  if (!Array.isArray(roles)) {
    throw new Error('В futgg_ggr_map.json отсутствует coreData.roles');
  }
  for (const role of roles) {
    if (role && role.metarankId != null) {
      const pos = normalizePos(role.positionName);
      if (pos) {
        map.set(Number(role.metarankId), pos);
      }
    }
  }
  return map;
}

/** Проверяет, валидно ли заполнена запись кэша для всех уникальных позиций карты */
export function isCacheEntryComplete(existing, cardPositions) {
  if (!existing || typeof existing !== 'object') return false;
  const uniquePositions = [...new Set((cardPositions || []).map(normalizePos).filter(Boolean))];
  if (uniquePositions.length === 0) return false;
  return uniquePositions.every((p) => {
    const val = existing[p];
    return typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 100;
  });
}

/** Проверяет, есть ли в записи кэша хотя бы одна валидная позиция */
export function hasAnyValidPosition(existing, cardPositions) {
  if (!existing || typeof existing !== 'object') return false;
  const allowed = new Set((cardPositions || []).map(normalizePos).filter(Boolean));
  for (const [rawPos, val] of Object.entries(existing)) {
    const pos = normalizePos(rawPos);
    if (pos && allowed.has(pos) && typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 100) {
      return true;
    }
  }
  return false;
}

/**
 * Формирует очередь карт для загрузки с учётом режима (`delta` | `full`) и `--retry-missing`:
 * - В `delta` (по умолчанию): пропускаются все карты с валидными позиционными рейтингами;
 *   в очередь попадают отсутствующие/новые карты (а при `retryMissing: true` — и неполные/битые).
 * - В `full`: перепроверяются все мультипозиционные карты (старые записи не стираются до получения новых).
 */
export function buildSyncQueue({
  cards,
  byEaId,
  urlByEaId,
  mode = 'delta',
  retryMissing = false,
  limit = Infinity,
}) {
  const multiCards = cards.filter(
    (c) => new Set((c.positions || []).map(normalizePos).filter(Boolean)).size >= 2,
  );
  const queue = [];
  let skippedFromCache = 0;
  let incompleteSkipped = 0;
  const missingUrl = [];

  for (const card of multiCards) {
    const existing = byEaId[card.id];
    const complete = isCacheEntryComplete(existing, card.positions);
    const hasPartial = !complete && hasAnyValidPosition(existing, card.positions);

    if (mode !== 'full') {
      if (complete) {
        skippedFromCache += 1;
        continue;
      }
      if (hasPartial && !retryMissing) {
        incompleteSkipped += 1;
        skippedFromCache += 1;
        continue;
      }
    }

    const url = urlByEaId?.get(String(card.id)) ?? null;
    queue.push({ card, url });
  }

  return {
    totalMulti: multiCards.length,
    skippedFromCache,
    incompleteSkipped,
    missingUrl,
    queue: Number.isFinite(limit) ? queue.slice(0, Math.max(0, limit)) : queue,
  };
}

/**
 * Парсит заголовок `Retry-After` (секунды или HTTP-дата) в миллисекунды.
 */
export function parseRetryAfterMs(headerVal, nowMs = Date.now()) {
  if (headerVal == null) return null;
  const raw = String(headerVal).trim();
  if (!raw) return null;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.max(1000, Math.min(60_000, Math.round(sec * 1000)));
    }
  }
  const dateMs = Date.parse(raw);
  if (Number.isFinite(dateMs) && dateMs > nowMs) {
    return Math.max(1000, Math.min(60_000, dateMs - nowMs));
  }
  return null;
}

/**
 * Адаптивный контроллер параллелизма (AIMD — Additive Increase / Multiplicative Decrease):
 * - При `429` / `403` / Cloudflare challenge мгновенно режет параллельность вдвое (до `minConcurrency`)
 *   и выставляет кооперативную паузу (`Retry-After` или экспоненциальный backoff `2s -> 5s -> 12s`).
 * - После `rampUpAfterSuccesses` (25) успешных ответов подряд плавно повышает параллельность на `+1`
 *   до `maxConcurrency`.
 */
export class AimdConcurrencyController {
  constructor(options = {}) {
    this.minConcurrency = Math.max(1, Math.floor(options.minConcurrency ?? DEFAULT_AIMD_OPTIONS.minConcurrency));
    this.maxConcurrency = Math.max(
      this.minConcurrency,
      Math.floor(options.maxConcurrency ?? DEFAULT_AIMD_OPTIONS.maxConcurrency),
    );
    const requestedStart = Math.floor(options.startConcurrency ?? DEFAULT_AIMD_OPTIONS.startConcurrency);
    this.currentConcurrency = Math.max(this.minConcurrency, Math.min(this.maxConcurrency, requestedStart));
    this.rampUpAfterSuccesses = Math.max(
      1,
      Math.floor(options.rampUpAfterSuccesses ?? DEFAULT_AIMD_OPTIONS.rampUpAfterSuccesses),
    );
    this.jitterMinMs = Math.max(0, Math.floor(options.jitterMinMs ?? DEFAULT_AIMD_OPTIONS.jitterMinMs));
    this.jitterMaxMs = Math.max(
      this.jitterMinMs,
      Math.floor(options.jitterMaxMs ?? DEFAULT_AIMD_OPTIONS.jitterMaxMs),
    );
    this.backoffMs =
      Array.isArray(options.backoffMs) && options.backoffMs.length > 0
        ? [...options.backoffMs]
        : [...DEFAULT_AIMD_OPTIONS.backoffMs];
    this.nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();

    this.consecutiveSuccesses = 0;
    this.throttleStreak = 0;
    this.rateLimitHits = 0;
    this.pausedUntilMs = 0;
  }

  getCurrentConcurrency() {
    return this.currentConcurrency;
  }

  getJitterMs() {
    if (this.jitterMaxMs <= this.jitterMinMs) return this.jitterMinMs;
    return this.jitterMinMs + Math.floor(Math.random() * (this.jitterMaxMs - this.jitterMinMs + 1));
  }

  getPauseRemainingMs() {
    return Math.max(0, this.pausedUntilMs - this.nowFn());
  }

  onSuccess() {
    this.throttleStreak = 0;
    this.consecutiveSuccesses += 1;
    if (this.consecutiveSuccesses >= this.rampUpAfterSuccesses) {
      this.consecutiveSuccesses = 0;
      if (this.currentConcurrency < this.maxConcurrency) {
        this.currentConcurrency += 1;
      }
    }
  }

  onThrottle(retryAfterHeader = null) {
    this.rateLimitHits += 1;
    this.consecutiveSuccesses = 0;
    this.currentConcurrency = Math.max(this.minConcurrency, Math.floor(this.currentConcurrency / 2));

    const now = this.nowFn();
    const retryAfterMs = parseRetryAfterMs(retryAfterHeader, now);
    const backoffIdx = Math.min(this.throttleStreak, this.backoffMs.length - 1);
    const delayMs = retryAfterMs ?? this.backoffMs[backoffIdx];
    this.throttleStreak += 1;
    this.pausedUntilMs = Math.max(this.pausedUntilMs, now + delayMs);
    return delayMs;
  }

  getStats() {
    return {
      concurrency: this.currentConcurrency,
      consecutiveSuccesses: this.consecutiveSuccesses,
      throttleStreak: this.throttleStreak,
      rateLimitHits: this.rateLimitHits,
      pausedUntilMs: this.pausedUntilMs,
    };
  }
}

/**
 * Извлекает попозиционные GG-рейтинги из лёгкого JSON-эндпоинта FUT.GG
 * `GET /api/fut/metarank/player/<eaId>/?game=27` (в ~30× легче SSR HTML, 100% совпадение чисел).
 */
export function extractPositionalGgrFromMetarankJson(rawInput, eaId, allowedPositions, metarankRoleMap) {
  const allowedSet = new Set((allowedPositions || []).map(normalizePos).filter(Boolean));
  if (allowedSet.size === 0) return null;

  let payload = rawInput;
  if (typeof rawInput === 'string') {
    try {
      payload = JSON.parse(rawInput);
    } catch {
      return null;
    }
  }

  const data = payload?.data ?? payload;
  if (!data || typeof data !== 'object') return null;
  if (data.eaId != null && String(data.eaId) !== String(eaId)) {
    return null;
  }
  const scores = Array.isArray(data.scores) ? data.scores : null;
  if (!scores || scores.length === 0) return null;

  const bestByPos = {};
  for (let i = 0; i < scores.length; i += 1) {
    const row = scores[i];
    if (!row) continue;
    const roleId = Number(row.role);
    const score = Number(row.score);
    if (!Number.isFinite(score) || score <= 0 || score > 100) continue;
    const pos = metarankRoleMap.get(roleId);
    if (!pos || !allowedSet.has(pos)) continue;
    const rounded = round2(score);
    if (bestByPos[pos] === undefined || rounded > bestByPos[pos]) {
      bestByPos[pos] = rounded;
    }
  }

  return Object.keys(bestByPos).length > 0 ? bestByPos : null;
}

/**
 * Извлекает попозиционные GG-рейтинги строго из блока `{eaId:<eaId>,scores:[...]}` SSR-страницы FUT.GG
 * напрямую целевым срезом строки (без DOM-разбора).
 */
export function extractPositionalGgrFromHtml(html, eaId, allowedPositions, metarankRoleMap) {
  const allowedSet = new Set((allowedPositions || []).map(normalizePos).filter(Boolean));
  if (allowedSet.size === 0) return null;

  const anchor = `eaId:${eaId},scores:`;
  let section = '';
  const startIdx = html.indexOf(anchor);
  if (startIdx >= 0) {
    const endMarker = html.indexOf('dataUpdateCount', startIdx);
    const sliceEnd = endMarker > startIdx ? endMarker : Math.min(html.length, startIdx + 80000);
    section = html.slice(startIdx, sliceEnd);
  } else {
    const quotedAnchor = `"eaId":${eaId},"scores":`;
    const qStart = html.indexOf(quotedAnchor);
    if (qStart >= 0) {
      const qEnd = html.indexOf('dataUpdateCount', qStart);
      section = html.slice(qStart, qEnd > qStart ? qEnd : Math.min(html.length, qStart + 80000));
    }
  }

  if (!section) return null;

  const re = /\{(?:"?role"?):(\d+),(?:"?chemistryStyle"?):(\d+),(?:"?score"?):([\d.]+),(?:"?rank"?):(\d+|null)/g;
  const bestByPos = {};
  let matchCount = 0;
  let m;
  while ((m = re.exec(section)) !== null) {
    matchCount += 1;
    const roleId = Number(m[1]);
    const score = Number(m[3]);
    if (!Number.isFinite(score) || score <= 0 || score > 100) continue;
    const pos = metarankRoleMap.get(roleId);
    if (!pos || !allowedSet.has(pos)) continue;
    const rounded = round2(score);
    if (bestByPos[pos] === undefined || rounded > bestByPos[pos]) {
      bestByPos[pos] = rounded;
    }
  }

  if (matchCount === 0 || Object.keys(bestByPos).length === 0) {
    return null;
  }
  return bestByPos;
}

function isCloudflareChallengeBody(statusCode, contentType, text) {
  if (statusCode === 403 || statusCode === 429 || statusCode === 503) {
    if (
      text.includes('cf-browser-verification') ||
      text.includes('challenge-platform') ||
      text.includes('Just a moment...')
    ) {
      return true;
    }
  }
  if (contentType.includes('text/html') && text.includes('Just a moment...') && text.includes('cloudflare')) {
    return true;
  }
  return false;
}

async function decodeCompressedBody(buffer, contentEncoding) {
  const enc = String(contentEncoding || '').toLowerCase().trim();
  if (!buffer || buffer.length === 0) return '';
  try {
    if (enc === 'br') {
      return (await brotliDecompressAsync(buffer)).toString('utf8');
    }
    if (enc === 'gzip' || enc === 'x-gzip') {
      return (await gunzipAsync(buffer)).toString('utf8');
    }
    if (enc === 'deflate') {
      return (await inflateAsync(buffer)).toString('utf8');
    }
  } catch {
    // Если тело уже распаковано — читаем напрямую
  }
  return buffer.toString('utf8');
}

async function requestViaPool(pool, reqPath, acceptHeader, timeoutMs = REQUEST_TIMEOUT_MS) {
  const res = await pool.request({
    path: reqPath,
    method: 'GET',
    headers: {
      accept: acceptHeader,
      'accept-encoding': 'br, gzip, deflate',
      'accept-language': 'en-US,en;q=0.9',
    },
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const rawBuf = Buffer.from(await res.body.arrayBuffer());
  const contentType = String(res.headers['content-type'] ?? '').toLowerCase();
  const contentEncoding = String(res.headers['content-encoding'] ?? '');
  const retryAfter = res.headers['retry-after'] != null ? String(res.headers['retry-after']) : null;
  const text = await decodeCompressedBody(rawBuf, contentEncoding);
  return { status: res.statusCode, contentType, retryAfter, text, wireBytes: rawBuf.length };
}

/**
 * Выполняет одиночный запрос по карте:
 * 1) `source === 'auto' | 'json'`: лёгкий JSON `/api/fut/metarank/player/<eaId>/?game=27`.
 * 2) При отсутствии данных в JSON (или `source === 'ssr'`): fallback на SSR HTML по `urlPath`.
 * Возвращает `{ ok, ggrByPosition, sourceUsed, throttled, retryAfter, retryable, error }`.
 */
async function fetchCardOnce(pool, card, urlPath, metarankRoleMap, sourceMode = 'auto') {
  const tryJson = sourceMode === 'auto' || sourceMode === 'json';
  const trySsr = (sourceMode === 'auto' || sourceMode === 'ssr') && Boolean(urlPath);

  if (tryJson) {
    try {
      const apiPath = `/api/fut/metarank/player/${encodeURIComponent(String(card.id))}/?game=27`;
      const res = await requestViaPool(pool, apiPath, 'application/json, */*;q=0.8');

      if (res.status === 429 || res.status === 403 || isCloudflareChallengeBody(res.status, res.contentType, res.text)) {
        return {
          ok: false,
          throttled: true,
          retryable: true,
          retryAfter: res.retryAfter,
          error: `HTTP ${res.status} (json)`,
        };
      }
      if (res.status >= 500) {
        return { ok: false, throttled: false, retryable: true, error: `HTTP ${res.status} (json)` };
      }
      if (res.status === 200) {
        const parsed = extractPositionalGgrFromMetarankJson(
          res.text,
          card.id,
          card.positions,
          metarankRoleMap,
        );
        if (parsed) {
          return { ok: true, ggrByPosition: parsed, sourceUsed: 'json', wireBytes: res.wireBytes };
        }
      }
      if (!trySsr) {
        return {
          ok: false,
          throttled: false,
          retryable: false,
          error: res.status === 200 ? 'Пустой ответ metarank JSON' : `HTTP ${res.status} (json)`,
        };
      }
    } catch (err) {
      if (!trySsr) {
        return {
          ok: false,
          throttled: false,
          retryable: true,
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }
  }

  if (trySsr) {
    try {
      const ssrPath = urlPath.startsWith('/') ? urlPath : `/${urlPath}`;
      const res = await requestViaPool(
        pool,
        ssrPath,
        'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      );
      if (res.status === 429 || res.status === 403 || isCloudflareChallengeBody(res.status, res.contentType, res.text)) {
        return {
          ok: false,
          throttled: true,
          retryable: true,
          retryAfter: res.retryAfter,
          error: `HTTP ${res.status} (ssr)`,
        };
      }
      if (res.status >= 500) {
        return { ok: false, throttled: false, retryable: true, error: `HTTP ${res.status} (ssr)` };
      }
      if (res.status !== 200) {
        return { ok: false, throttled: false, retryable: false, error: `HTTP ${res.status} (ssr)` };
      }
      const parsed = extractPositionalGgrFromHtml(res.text, card.id, card.positions, metarankRoleMap);
      if (!parsed) {
        return { ok: false, throttled: false, retryable: false, error: 'Не найден блок eaId/scores в SSR HTML' };
      }
      return { ok: true, ggrByPosition: parsed, sourceUsed: 'ssr', wireBytes: res.wireBytes };
    } catch (err) {
      return {
        ok: false,
        throttled: false,
        retryable: true,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  return { ok: false, throttled: false, retryable: false, error: 'Нет URL для SSR fallback' };
}

/**
 * Вливает кэш `ggrByPosition` в файл базы `fc27_cards_db.json` атомарно (`.tmp` + `.bak`),
 * никогда не затирая уже имеющиеся валидные попозиционные значения.
 */
export function mergeCacheIntoDbFile(dbPath, byEaId) {
  if (!fs.existsSync(dbPath)) return { updated: 0, withTwoDistinct: 0, total: 0 };
  const snapshot = readJsonClean(dbPath);
  if (!Array.isArray(snapshot.cards)) return { updated: 0, withTwoDistinct: 0, total: 0 };

  let updated = 0;
  let withTwoDistinct = 0;
  const nextCards = snapshot.cards.map((card) => {
    const cached = byEaId[card.id];
    const existing = card.ggrByPosition && typeof card.ggrByPosition === 'object' ? card.ggrByPosition : null;
    if (!cached && !existing) return card;

    const merged = { ...(existing ?? {}), ...(cached ?? {}) };
    const filtered = {};
    for (const rawPos of card.positions || []) {
      const pos = normalizePos(rawPos);
      if (!pos) continue;
      const val = merged[pos];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 100) {
        filtered[pos] = round2(val);
      }
    }
    if (Object.keys(filtered).length === 0) return card;
    updated += 1;
    if (new Set(Object.values(filtered)).size >= 2) withTwoDistinct += 1;
    return {
      ...card,
      ggrByPosition: filtered,
    };
  });

  writeJsonAtomicWithBackup(dbPath, {
    ...snapshot,
    cards: nextCards,
    positionalGgrUpdatedAt: new Date().toISOString(),
  });

  return { updated, withTwoDistinct, total: nextCards.length };
}

function parseCliArgs(argv) {
  const modeArg = argv.find((a) => a.startsWith('--mode='));
  const mode = modeArg?.split('=')[1] === 'full' ? 'full' : 'delta';
  const sourceArg = argv.find((a) => a.startsWith('--source='));
  const rawSource = sourceArg?.split('=')[1] ?? 'auto';
  const sourceMode = rawSource === 'ssr' || rawSource === 'json' ? rawSource : 'auto';
  const limitArg = argv.find((a) => a.startsWith('--limit='));
  const limit = limitArg ? Math.max(1, Math.floor(Number(limitArg.split('=')[1]))) : Infinity;
  const concArg = argv.find((a) => a.startsWith('--concurrency='));
  const concurrencyOverride = concArg ? Math.max(1, Math.min(32, Math.floor(Number(concArg.split('=')[1])))) : null;

  return {
    mode,
    sourceMode,
    limit: Number.isFinite(limit) ? limit : Infinity,
    concurrencyOverride: Number.isFinite(concurrencyOverride) ? concurrencyOverride : null,
    retryMissing: argv.includes('--retry-missing'),
    mergeOnly: argv.includes('--merge-only'),
    dryRun: argv.includes('--dry-run'),
  };
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const runStartedAt = Date.now();

  if (!fs.existsSync(PUBLIC_DB_PATH)) {
    throw new Error(`Не найден файл базы: ${PUBLIC_DB_PATH}`);
  }
  const dbSnapshot = readJsonClean(PUBLIC_DB_PATH);
  const cards = dbSnapshot.cards;

  // Загружаем постоянный кэш + восстанавливаем любой незавершённый .ndjson-журнал
  let cache = { updatedAt: new Date().toISOString(), byEaId: {} };
  if (fs.existsSync(CACHE_PATH)) {
    try {
      const loaded = readJsonClean(CACHE_PATH);
      if (loaded && typeof loaded.byEaId === 'object' && loaded.byEaId !== null) {
        cache = {
          updatedAt: loaded.updatedAt ?? new Date().toISOString(),
          byEaId: { ...loaded.byEaId },
        };
      }
    } catch {
      console.warn('[sync-positional-ggr] Основной кэш повреждён, пробуем .bak...');
      const bakPath = `${CACHE_PATH}.bak`;
      if (fs.existsSync(bakPath)) {
        const bakLoaded = readJsonClean(bakPath);
        if (bakLoaded?.byEaId && typeof bakLoaded.byEaId === 'object') {
          cache = { updatedAt: bakLoaded.updatedAt ?? new Date().toISOString(), byEaId: { ...bakLoaded.byEaId } };
        }
      }
    }
  }

  const recoveredFromJournal = replayJournalIntoCache(DEFAULT_JOURNAL_PATH, cache.byEaId);
  if (recoveredFromJournal > 0) {
    console.log(`[sync-positional-ggr] Восстановлено из .ndjson журнала: ${recoveredFromJournal} записей`);
  }

  // 1. Все однопозиционные карты заполняем мгновенно (0 HTTP-запросов)
  let singlePosFilled = 0;
  for (const card of cards) {
    const positions = (card.positions || []).map(normalizePos).filter(Boolean);
    const uniquePositions = [...new Set(positions)];
    if (uniquePositions.length === 1 && typeof card.ggRating === 'number' && card.ggRating > 0) {
      cache.byEaId[card.id] = { [uniquePositions[0]]: round2(card.ggRating) };
      singlePosFilled += 1;
    }
  }

  let fetchedSuccess = 0;
  let fetchedViaJson = 0;
  let fetchedViaSsr = 0;
  let totalWireBytes = 0;
  let skippedFromCache = 0;
  const failures = [];

  if (!opts.mergeOnly) {
    const ggrMap = readJsonClean(GGR_MAP_PATH);
    const metarankRoleMap = buildMetarankRolePositionMap(ggrMap);
    const urlByEaId = new Map();
    if (fs.existsSync(DUMP_PATH)) {
      const dump = readJsonClean(DUMP_PATH);
      for (const item of dump) {
        if (item && item.eaId != null && typeof item.url === 'string' && item.url.trim()) {
          urlByEaId.set(String(item.eaId), item.url.trim());
        }
      }
    }

    const plan = buildSyncQueue({
      cards,
      byEaId: cache.byEaId,
      urlByEaId,
      mode: opts.mode,
      retryMissing: opts.retryMissing,
      limit: opts.limit,
    });
    skippedFromCache = plan.skippedFromCache;
    const toProcess = plan.queue.map((item) => ({ ...item, attempts: 0 }));

    const startConc = opts.concurrencyOverride ?? DEFAULT_AIMD_OPTIONS.startConcurrency;
    const maxConc = opts.concurrencyOverride
      ? Math.max(DEFAULT_AIMD_OPTIONS.maxConcurrency, opts.concurrencyOverride)
      : DEFAULT_AIMD_OPTIONS.maxConcurrency;
    const aimd = new AimdConcurrencyController({
      ...DEFAULT_AIMD_OPTIONS,
      startConcurrency: startConc,
      maxConcurrency: maxConc,
    });

    console.log(
      `[sync-positional-ggr] mode=${opts.mode} source=${opts.sourceMode}${opts.dryRun ? ' DRY-RUN' : ''} | карт: ${cards.length} | 1-поз: ${singlePosFilled} | мультипоз: ${plan.totalMulti} | пропущено из кэша: ${skippedFromCache} | в очереди: ${toProcess.length} | startConc=${aimd.getCurrentConcurrency()} (min=${aimd.minConcurrency}..max=${aimd.maxConcurrency})`,
    );

    if (toProcess.length > 0) {
      const pool = new Pool(FUTGG_ORIGIN, {
        connections: aimd.maxConcurrency,
        pipelining: 1,
        keepAliveTimeout: 30_000,
        keepAliveMaxTimeout: 60_000,
      });

      const pendingQueue = [...toProcess];
      const totalTasks = pendingQueue.length;
      let completedTasks = 0;
      let activeWorkers = 0;
      let lastLogAt = Date.now();
      const fetchStartedAt = Date.now();

      const logProgress = (force = false) => {
        const now = Date.now();
        if (!force && completedTasks % PROGRESS_LOG_EVERY !== 0 && now - lastLogAt < PROGRESS_LOG_INTERVAL_MS) {
          return;
        }
        lastLogAt = now;
        const elapsedSec = Math.max(0.05, (now - fetchStartedAt) / 1000);
        const rate = completedTasks / elapsedSec;
        const remaining = Math.max(0, totalTasks - completedTasks);
        const etaSec = rate > 0 ? remaining / rate : 0;
        const st = aimd.getStats();
        console.log(
          `[sync-positional-ggr] ${completedTasks}/${totalTasks} | ${rate.toFixed(1)} карт/с | conc=${st.concurrency} | 429=${st.rateLimitHits} err=${failures.length} | ETA ~${etaSec.toFixed(1)}с (json=${fetchedViaJson} ssr=${fetchedViaSsr})`,
        );
      };

      try {
        await new Promise((resolveDone) => {
          const schedule = () => {
            if (pendingQueue.length === 0 && activeWorkers === 0) {
              resolveDone();
              return;
            }
            const limitNow = aimd.getCurrentConcurrency();
            while (activeWorkers < limitNow && pendingQueue.length > 0) {
              const task = pendingQueue.shift();
              activeWorkers += 1;
              void (async () => {
                try {
                  const pauseMs = aimd.getPauseRemainingMs();
                  if (pauseMs > 0) {
                    await sleep(pauseMs);
                  }

                  const res = await fetchCardOnce(
                    pool,
                    task.card,
                    task.url,
                    metarankRoleMap,
                    opts.sourceMode,
                  );

                  if (res.ok) {
                    aimd.onSuccess();
                    completedTasks += 1;
                    fetchedSuccess += 1;
                    totalWireBytes += res.wireBytes ?? 0;
                    if (res.sourceUsed === 'json') fetchedViaJson += 1;
                    else fetchedViaSsr += 1;

                    if (!opts.dryRun) {
                      cache.byEaId[task.card.id] = res.ggrByPosition;
                      appendJournalEntry(DEFAULT_JOURNAL_PATH, task.card.id, res.ggrByPosition);
                    }
                    logProgress();

                    const jitter = aimd.getJitterMs();
                    if (jitter > 0 && pendingQueue.length > 0) {
                      await sleep(jitter);
                    }
                    return;
                  }

                  task.attempts += 1;
                  if (res.throttled) {
                    aimd.onThrottle(res.retryAfter);
                    if (task.attempts < MAX_TASK_ATTEMPTS) {
                      pendingQueue.push(task);
                      logProgress(true);
                      return;
                    }
                  } else if (res.retryable && task.attempts < MAX_TASK_ATTEMPTS) {
                    await sleep(400 * task.attempts);
                    pendingQueue.push(task);
                    return;
                  }

                  completedTasks += 1;
                  failures.push({ id: task.card.id, name: task.card.name, error: res.error });
                  logProgress();
                } finally {
                  activeWorkers -= 1;
                  schedule();
                }
              })();
            }
          };

          schedule();
        });
      } finally {
        await pool.close();
      }

      logProgress(true);
      const fetchElapsedSec = Math.max(0.05, (Date.now() - fetchStartedAt) / 1000);
      const avgWireKb = fetchedSuccess > 0 ? (totalWireBytes / fetchedSuccess / 1024).toFixed(1) : '0.0';
      console.log(
        `[sync-positional-ggr] Загрузка завершена за ${fetchElapsedSec.toFixed(2)}с | ${(completedTasks / fetchElapsedSec).toFixed(1)} карт/с | ср. трафик ${avgWireKb} КБ/карта | 429/throttle=${aimd.getStats().rateLimitHits}`,
      );
    }
  }

  if (opts.dryRun) {
    console.log(
      `[sync-positional-ggr] DRY-RUN завершён за ${((Date.now() - runStartedAt) / 1000).toFixed(2)}с: ok=${fetchedSuccess} (json=${fetchedViaJson}, ssr=${fetchedViaSsr}), err=${failures.length}. Файлы на диске не изменялись.`,
    );
    return;
  }

  // Атомарно сохраняем итоговый кэш (.tmp + .bak) и очищаем временный .ndjson журнал
  cache.updatedAt = new Date().toISOString();
  writeJsonAtomicWithBackup(CACHE_PATH, cache);
  if (fs.existsSync(path.dirname(RELEASE_CACHE_PATH))) {
    writeJsonAtomicWithBackup(RELEASE_CACHE_PATH, cache);
  }
  if (fs.existsSync(DEFAULT_JOURNAL_PATH)) {
    fs.rmSync(DEFAULT_JOURNAL_PATH, { force: true });
  }

  // Синхронизируем ggrByPosition во все существующие копии fc27_cards_db.json
  const pubRes = mergeCacheIntoDbFile(PUBLIC_DB_PATH, cache.byEaId);
  const localDataRes = mergeCacheIntoDbFile(LOCAL_DATA_DB_PATH, cache.byEaId);
  const relRes = mergeCacheIntoDbFile(RELEASE_DB_PATH, cache.byEaId);

  console.log('[sync-positional-ggr] === ИТОГ ===');
  console.log(
    `[sync-positional-ggr] Время: ${((Date.now() - runStartedAt) / 1000).toFixed(2)}с | 1-поз: ${singlePosFilled} | из кэша: ${skippedFromCache} | спарсено новых: ${fetchedSuccess} (json=${fetchedViaJson}, ssr=${fetchedViaSsr}) | ошибок: ${failures.length}`,
  );
  console.log(
    `[sync-positional-ggr] public DB: обновлено ${pubRes.updated}/${pubRes.total} (с >=2 разными значениями: ${pubRes.withTwoDistinct})`,
  );
  if (localDataRes.total > 0) {
    console.log(
      `[sync-positional-ggr] data DB: обновлено ${localDataRes.updated}/${localDataRes.total}`,
    );
  }
  if (relRes.total > 0) {
    console.log(
      `[sync-positional-ggr] release DB: обновлено ${relRes.updated}/${relRes.total} (с >=2 разными значениями: ${relRes.withTwoDistinct})`,
    );
  }
  if (failures.length > 0) {
    console.log('[sync-positional-ggr] Примеры ошибок:', JSON.stringify(failures.slice(0, 10)));
  }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);
if (isDirectRun) {
  main().catch((err) => {
    console.error('[sync-positional-ggr] Критическая ошибка:', err);
    process.exit(1);
  });
}
