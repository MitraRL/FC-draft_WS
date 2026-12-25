import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const PUBLIC_DB_PATH = path.join(rootDir, 'public', 'data', 'fc27_cards_db.json');
const RELEASE_DB_PATH = path.join(rootDir, 'release', 'EA-FC-27-Fantasy-Draft', 'data', 'fc27_cards_db.json');
const DUMP_PATH = path.join(rootDir, 'futgg_fc27_dump.json');
const GGR_MAP_PATH = path.join(rootDir, 'futgg_ggr_map.json');
const CACHE_PATH = path.join(rootDir, 'futgg_positional_ggr.json');

const CONCURRENCY = 4;
const MIN_DELAY_MS = 150;
const MAX_DELAY_MS = 250;
const CHECKPOINT_EVERY = 50;
const BACKOFF_MS = [2000, 5000, 15000];

const VALID_POSITIONS = new Set([
  'GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST',
]);

function normalizePos(raw) {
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

function randomDelay() {
  return MIN_DELAY_MS + Math.floor(Math.random() * (MAX_DELAY_MS - MIN_DELAY_MS + 1));
}

function readJsonClean(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  fs.renameSync(tmp, filePath);
}

function buildMetarankRolePositionMap(ggrMap) {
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

/**
 * Извлекает попозиционные GG-рейтинги строго из блока `{eaId:<eaId>,scores:[...]}` SSR-страницы FUT.GG.
 * Возвращает Record<Position, number> (только позиции из allowedPositions, максимум по ролям/стилям).
 */
export function extractPositionalGgrFromHtml(html, eaId, allowedPositions, metarankRoleMap) {
  const allowedSet = new Set(allowedPositions.map(normalizePos).filter(Boolean));
  if (allowedSet.size === 0) return null;

  // Строго ищем контейнер конкретной карты: {eaId:50560350,scores:
  const anchor = `eaId:${eaId},scores:`;
  let section = '';
  const startIdx = html.indexOf(anchor);
  if (startIdx >= 0) {
    // Конец массива scores идёт до "]}},dataUpdateCount" или "]}},error" или "]}]"
    const endMarker = html.indexOf('dataUpdateCount', startIdx);
    const sliceEnd = endMarker > startIdx ? endMarker : Math.min(html.length, startIdx + 80000);
    section = html.slice(startIdx, sliceEnd);
  } else {
    // Fallback на JSON-формат с кавычками (если SSR-формат сменится)
    const quotedAnchor = `"eaId":${eaId},"scores":`;
    const qStart = html.indexOf(quotedAnchor);
    if (qStart >= 0) {
      const qEnd = html.indexOf('dataUpdateCount', qStart);
      section = html.slice(qStart, qEnd > qStart ? qEnd : Math.min(html.length, qStart + 80000));
    }
  }

  if (!section) return null;

  const re = /\{(?:"?role"?):(\d+),(?:"?chemistryStyle"?):(\d+),(?:"?score"?):([\d.]+),(?:"?rank"?):(\d+)/g;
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

async function fetchCardPositionalGgr(card, urlPath, metarankRoleMap) {
  const fullUrl = `https://www.fut.gg${urlPath.startsWith('/') ? urlPath : `/${urlPath}`}`;
  let lastError = null;

  for (let attempt = 0; attempt <= BACKOFF_MS.length; attempt += 1) {
    try {
      const response = await fetch(fullUrl, {
        signal: AbortSignal.timeout(15000),
        headers: {
          Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'Accept-Language': 'en-US,en;q=0.9',
        },
      });

      if (response.status === 429 || response.status >= 500) {
        lastError = new Error(`HTTP ${response.status}`);
        if (attempt < BACKOFF_MS.length) {
          await sleep(BACKOFF_MS[attempt]);
          continue;
        }
        return { ok: false, error: lastError.message };
      }

      if (!response.ok) {
        return { ok: false, error: `HTTP ${response.status}` };
      }

      const html = await response.text();
      const parsed = extractPositionalGgrFromHtml(html, card.id, card.positions, metarankRoleMap);
      if (!parsed) {
        return { ok: false, error: 'Не найден блок eaId/scores в SSR HTML' };
      }
      return { ok: true, ggrByPosition: parsed };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < BACKOFF_MS.length) {
        await sleep(BACKOFF_MS[attempt]);
        continue;
      }
      return { ok: false, error: lastError.message };
    }
  }

  return { ok: false, error: lastError?.message ?? 'Unknown error' };
}

function mergeCacheIntoDbFile(dbPath, byEaId) {
  if (!fs.existsSync(dbPath)) return { updated: 0, total: 0 };
  const snapshot = readJsonClean(dbPath);
  if (!Array.isArray(snapshot.cards)) return { updated: 0, total: 0 };

  let updated = 0;
  let withTwoDistinct = 0;
  const nextCards = snapshot.cards.map((card) => {
    const cached = byEaId[card.id];
    if (!cached || typeof cached !== 'object') return card;
    const filtered = {};
    for (const rawPos of card.positions || []) {
      const pos = normalizePos(rawPos);
      if (!pos) continue;
      const val = cached[pos];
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

  writeJsonAtomic(dbPath, {
    ...snapshot,
    cards: nextCards,
    positionalGgrUpdatedAt: new Date().toISOString(),
  });

  return { updated, withTwoDistinct, total: nextCards.length };
}

async function main() {
  const mergeOnly = process.argv.includes('--merge-only');
  const limitArg = process.argv.find((a) => a.startsWith('--limit='));
  const maxLimit = limitArg ? Math.max(1, Number(limitArg.split('=')[1])) : Infinity;

  if (!fs.existsSync(PUBLIC_DB_PATH)) {
    throw new Error(`Не найден файл базы: ${PUBLIC_DB_PATH}`);
  }
  const dbSnapshot = readJsonClean(PUBLIC_DB_PATH);
  const cards = dbSnapshot.cards;

  // Загружаем существующий постоянный кэш (если уже есть — возобновляем)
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
      console.warn('[sync-positional-ggr] Повреждён кэш, начинаем заново.');
    }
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
  let skippedFromCache = 0;
  const failures = [];

  if (!mergeOnly) {
    const dump = readJsonClean(DUMP_PATH);
    const ggrMap = readJsonClean(GGR_MAP_PATH);
    const metarankRoleMap = buildMetarankRolePositionMap(ggrMap);
    const urlByEaId = new Map();
    for (const item of dump) {
      if (item && item.eaId != null && typeof item.url === 'string' && item.url.trim()) {
        urlByEaId.set(String(item.eaId), item.url.trim());
      }
    }

    const multiCards = cards.filter((c) => new Set((c.positions || []).map(normalizePos).filter(Boolean)).size >= 2);
    const queue = [];

    for (const card of multiCards) {
      const uniquePositions = [...new Set((card.positions || []).map(normalizePos).filter(Boolean))];
      const existing = cache.byEaId[card.id];
      const alreadyComplete =
        existing &&
        typeof existing === 'object' &&
        uniquePositions.every((p) => typeof existing[p] === 'number' && existing[p] > 0);
      if (alreadyComplete) {
        skippedFromCache += 1;
        continue;
      }
      const url = urlByEaId.get(card.id);
      if (!url) {
        failures.push({ id: card.id, name: card.name, error: 'Нет URL в futgg_fc27_dump.json' });
        continue;
      }
      queue.push({ card, url });
    }

    const toProcess = queue.slice(0, maxLimit);
    console.log(
      `[sync-positional-ggr] Всего карт: ${cards.length} | 1-поз: ${singlePosFilled} | мультипоз: ${multiCards.length} | в кэше: ${skippedFromCache} | к загрузке: ${toProcess.length}`,
    );

    const saveCheckpoint = () => {
      cache.updatedAt = new Date().toISOString();
      writeJsonAtomic(CACHE_PATH, cache);
    };

    // Сохраним 1-позиционные сразу
    saveCheckpoint();

    let nextIndex = 0;
    let processedCount = 0;
    const startedAt = Date.now();

    const worker = async () => {
      while (true) {
        const idx = nextIndex;
        if (idx >= toProcess.length) break;
        nextIndex += 1;

        const { card, url } = toProcess[idx];
        const res = await fetchCardPositionalGgr(card, url, metarankRoleMap);
        processedCount += 1;

        if (res.ok) {
          cache.byEaId[card.id] = res.ggrByPosition;
          fetchedSuccess += 1;
        } else {
          failures.push({ id: card.id, name: card.name, error: res.error });
        }

        if (processedCount % CHECKPOINT_EVERY === 0 || processedCount === toProcess.length) {
          saveCheckpoint();
          const elapsedSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
          const rate = (processedCount / elapsedSec).toFixed(1);
          const etaSec = Math.round((toProcess.length - processedCount) / Math.max(0.1, processedCount / elapsedSec));
          console.log(
            `[sync-positional-ggr] ${processedCount}/${toProcess.length} | ok=${fetchedSuccess} fail=${failures.length} | ${rate} карт/с | ~${etaSec}с осталось`,
          );
        }

        if (nextIndex < toProcess.length) {
          await sleep(randomDelay());
        }
      }
    };

    const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(1, toProcess.length)) }, () => worker());
    await Promise.all(workers);

    saveCheckpoint();
  }

  // Вливаем ggrByPosition в public/data/fc27_cards_db.json и release/.../data/fc27_cards_db.json
  const pubRes = mergeCacheIntoDbFile(PUBLIC_DB_PATH, cache.byEaId);
  const relRes = mergeCacheIntoDbFile(RELEASE_DB_PATH, cache.byEaId);

  console.log('[sync-positional-ggr] === ИТОГ ===');
  console.log(
    `[sync-positional-ggr] 1-поз: ${singlePosFilled} | из кэша: ${skippedFromCache} | спарсено новых: ${fetchedSuccess} | ошибок: ${failures.length}`,
  );
  console.log(
    `[sync-positional-ggr] public DB: обновлено ${pubRes.updated}/${pubRes.total} (с >=2 разными значениями: ${pubRes.withTwoDistinct})`,
  );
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
