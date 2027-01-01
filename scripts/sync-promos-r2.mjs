#!/usr/bin/env node
/**
 * Безопасное обновление локальной базы EA FC 27 (`public/data/fc27_cards_db.json`) с FUT.GG R2 + API:
 * 1. Обновляет актуальные цены ПК (`s=0 && p>0`) и глобальные GG-рейтинги для всех существующих карт,
 *    полностью сохраняя накопленные `ggrByPosition` и флаги ИПК/Заданий.
 * 2. Обновляет OVR и 6 реальных статов у существующих live-карт, получивших апгрейд (RTTK/Thunderstruck/DFG).
 * 3. Находит все новые НЕ-голографические продаваемые спецкарты 75+ OVR (новые промо, TOTW, WW, Icons/Heroes),
 *    докачивает их полные официальные метаданные с `https://www.fut.gg/api/fut/player-items/27-<eaId>/`,
 *    проводит строгий sanity-check и атомарно сохраняет базу.
 *
 * Использование:
 *   node scripts/sync-promos-r2.mjs
 *   node scripts/sync-promos-r2.mjs --dry-run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const PUBLIC_DB_PATH = path.join(ROOT_DIR, 'public', 'data', 'fc27_cards_db.json');
const SHELLS_DIR = path.join(ROOT_DIR, 'public', 'shells');
const R2_BASE = 'https://r2.fut.gg/27/';
const FUTGG_ITEM_API = 'https://www.fut.gg/api/fut/player-items/27-';
const HARD_MIN_OVR = 75;
const FORBIDDEN_IDS = new Set(['238380']); // Lev Yashin

const VALID_POSITIONS = new Set(['GK', 'CB', 'LB', 'RB', 'CDM', 'CM', 'CAM', 'LM', 'RM', 'LW', 'RW', 'ST']);
const LEGACY_POS_MAP = {
  CF: 'ST',
  LF: 'LW',
  RF: 'RW',
  LWB: 'LB',
  RWB: 'RB',
  RCM: 'CM',
  LCM: 'CM',
  RCB: 'CB',
  LCB: 'CB',
  RDM: 'CDM',
  LDM: 'CDM',
  RAM: 'CAM',
  LAM: 'CAM',
};

const OTHER_LEAGUE_KEYS = new Map([
  ['lpf', 'argentina-lpf'],
  ['liga bbva mx', 'liga-bbva-mx'],
  ['liga colombia', 'liga-colombia'],
  ['liga do brasil', 'liga-do-brasil'],
  ['norge kvinner liga', 'toppserien'],
]);

function normalizePos(raw) {
  if (!raw || typeof raw !== 'string') return null;
  const up = raw.trim().toUpperCase();
  if (VALID_POSITIONS.has(up)) return up;
  return LEGACY_POS_MAP[up] ?? null;
}

function slugify(value) {
  return (
    String(value || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9а-яё]+/gi, '-')
      .replace(/^-+|-+$/g, '') || 'unknown'
  );
}

function inferAcquisition(rarityName) {
  const lower = String(rarityName || '').toLowerCase();
  const isSbc =
    /\bpotm\b|\bsbc\b|flashback|showdown|moments|end of an era|league player|squad building/i.test(lower);
  const isObjective = /\bobjective\b|squad foundations|season ladder|milestone|world tour/i.test(lower);
  return { isSbc, isObjective };
}

function resolveCardShellId({ cardType, ovr, rarityName }) {
  const promo = String(rarityName || '').trim().toLowerCase();
  if (promo.includes('winter') || promo === 'ww') {
    if (cardType === 'ICON') return 'winter_wildcards_icon';
    if (cardType === 'HERO') return 'winter_wildcards_hero';
    return 'winter_wildcards';
  }
  if (promo.includes('thunder')) {
    if (cardType === 'ICON') return 'thunderstruck_icon';
    return 'thunderstruck';
  }
  if (promo.includes('barclays')) {
    if (cardType === 'ICON') return 'barclaysmen_icon';
    return 'barclaysmen';
  }
  if (promo.includes('scream') || promo.includes('halloween')) {
    return 'ultimate_scream';
  }
  if (promo.includes('running riot')) {
    return 'running_riot';
  }
  if (cardType === 'TOTW' || promo.includes('totw') || promo.includes('team of the week')) {
    return 'totw';
  }
  if (cardType === 'ICON') return 'icon';
  if (cardType === 'HERO') return 'hero';
  if (cardType === 'PROMO') return 'promo_live';
  return ovr >= 80 ? 'gold_rare' : 'gold_common';
}

function assignTierCost(ovr, cardType, coinPrice, thresholds, ovrThresholds) {
  const p = Number.isFinite(coinPrice) ? Math.max(0, Math.round(coinPrice)) : 0;
  if (p > 0) {
    if (p >= (thresholds?.tier15 ?? 500_000)) return 15;
    if (p >= (thresholds?.tier12 ?? 200_000)) return 12;
    if (p >= (thresholds?.tier10 ?? 80_000)) return 10;
    if (p >= (thresholds?.tier5 ?? 30_000)) return 5;
    if (p >= (thresholds?.tier3 ?? 10_000)) return 3;
    return 1;
  }
  const isSpecial = cardType !== 'STANDARD';
  if (isSpecial) {
    if (ovr >= (ovrThresholds?.special15 ?? 91)) return 15;
    if (ovr >= (ovrThresholds?.special12 ?? 89)) return 12;
    if (ovr >= (ovrThresholds?.special10 ?? 87)) return 10;
    if (ovr >= (ovrThresholds?.special5 ?? 85)) return 5;
    if (ovr >= (ovrThresholds?.special3 ?? 83)) return 3;
    return 1;
  }
  if (ovr >= (ovrThresholds?.gold15 ?? 88)) return 15;
  if (ovr >= (ovrThresholds?.gold12 ?? 86)) return 12;
  if (ovr >= (ovrThresholds?.gold10 ?? 84)) return 10;
  if (ovr >= (ovrThresholds?.gold5 ?? 82)) return 5;
  if (ovr >= (ovrThresholds?.gold3 ?? 79)) return 3;
  return 1;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchJsonWithRetry(url, attempts = 4) {
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      const resp = await fetch(url, {
        signal: AbortSignal.timeout(15_000),
        headers: { Accept: 'application/json' },
      });
      if (resp.status === 429 || resp.status >= 500) {
        await resp.body?.cancel?.().catch(() => {});
        await sleep(1500 * i);
        lastErr = new Error(`HTTP ${resp.status} for ${url}`);
        continue;
      }
      if (!resp.ok) {
        await resp.body?.cancel?.().catch(() => {});
        throw new Error(`HTTP ${resp.status} for ${url}`);
      }
      return await resp.json();
    } catch (err) {
      lastErr = err;
      if (i < attempts) await sleep(1200 * i);
    }
  }
  throw lastErr;
}

function decodeR2GgRatings(ggRatings, coreData) {
  const rolePosById = new Map();
  for (const role of coreData?.roles || []) {
    const pos = normalizePos(role?.positionName ?? role?.position?.shortName ?? role?.position);
    if (role?.id != null && pos) rolePosById.set(Number(role.id), pos);
  }
  const posById = new Map();
  for (const p of coreData?.positions || []) {
    const pos = normalizePos(p?.shortName ?? p?.name);
    if (p?.id != null && pos) posById.set(Number(p.id), pos);
  }
  const map = new Map();
  let id = ggRatings.id0;
  for (let i = 0; i < ggRatings.sc.length; i += 1) {
    if (i > 0) id += ggRatings.d[i - 1];
    const score = ggRatings.sc[i];
    const rawPos = ggRatings.pos[i];
    if (typeof score === 'number' && score > 0) {
      const ggRating = Math.round((score / 100) * 100) / 100;
      const ggBestPosition = posById.get(Number(rawPos)) ?? rolePosById.get(Number(rawPos)) ?? undefined;
      map.set(String(id), { ggRating, ggBestPosition });
    }
  }
  return map;
}

function parseR2Prices(pIdx, pDyn) {
  const map = new Map();
  let id = pIdx.id0;
  for (let i = 0; i < pDyn.p.length; i += 1) {
    if (i > 0) id += pIdx.d[i - 1];
    map.set(String(id), { price: pDyn.s[i] === 0 ? pDyn.p[i] : 0, status: pDyn.s[i], rawPrice: pDyn.p[i] });
  }
  return map;
}

function extractStatsFromItem(item, primaryPos) {
  const g = item?.attributeGroups;
  if (!g || typeof g !== 'object') return null;
  const keys =
    primaryPos === 'GK'
      ? ['DIVING', 'HANDLING', 'KICKING', 'REFLEXES', 'SPEED', 'POSITIONING']
      : ['PACE', 'SHOOTING', 'PASSING', 'DRIBBLING', 'DEFENDING', 'PHYSICALITY'];
  const vals = keys.map((k) => g[k]?.groupOverall);
  if (!vals.every((v) => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 99)) {
    return null;
  }
  return {
    pac: vals[0],
    sho: vals[1],
    pas: vals[2],
    dri: vals[3],
    def: vals[4],
    phy: vals[5],
  };
}

function parseBasePlayerId(item) {
  const urlMatch = typeof item?.url === 'string' ? item.url.match(/\/players\/(\d+)-/) : null;
  if (urlMatch && Number(urlMatch[1]) > 0) {
    return urlMatch[1];
  }
  const masked = Number(item?.eaId) & 0xffffff;
  return masked > 0 ? String(masked) : null;
}

function normalizeDynamicImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!/^https:\/\/game-assets\.fut\.gg\//i.test(trimmed)) return undefined;
  if (!/\/2027\/player-item\//i.test(trimmed)) return undefined;
  return trimmed.replace(/,width=\d+\//i, ',width=300/');
}

function mapFutggApiItemToCard(item, pcPrice, ggInfo, thresholds, ovrThresholds) {
  if (!item || typeof item !== 'object') return null;
  const eaId = Number(item.eaId);
  const ovr = Number(item.overall);
  if (!Number.isSafeInteger(eaId) || eaId <= 0 || !Number.isInteger(ovr) || ovr < HARD_MIN_OVR || ovr > 99) {
    return null;
  }
  if (String(item.game) !== '27') return null;

  const basePlayerId = parseBasePlayerId(item);
  if (!basePlayerId) return null;
  const id = String(eaId);
  const fullName =
    (item.nickname && String(item.nickname).trim()) ||
    [item.firstName, item.lastName].filter(Boolean).join(' ').trim() ||
    String(item.cardName || '').trim();
  if (!fullName || /^(?:unknown\s*)+$/i.test(fullName)) return null;
  if (FORBIDDEN_IDS.has(basePlayerId) || FORBIDDEN_IDS.has(id) || /\byashin\b|яшин/i.test(fullName)) {
    return null;
  }

  const primaryPos = normalizePos(item.position);
  if (!primaryPos) return null;
  const stats = extractStatsFromItem(item, primaryPos);
  if (!stats) return null;

  const rarityName = String(item.rarity?.name || '').trim();
  const rarityId = Number.isSafeInteger(Number(item.rarity?.eaId)) ? Number(item.rarity.eaId) : undefined;
  if (!rarityName) return null;

  const inferred = inferAcquisition(rarityName);
  const isSbc = item.isSbc === true || inferred.isSbc;
  const isObjective = item.isObjective === true || inferred.isObjective;
  if (isSbc || isObjective) return null;

  const clubNum = Number.isSafeInteger(Number(item.club?.eaId)) && Number(item.club.eaId) > 0 ? Number(item.club.eaId) : undefined;
  const leagueNum = Number.isSafeInteger(Number(item.league?.eaId)) && Number(item.league.eaId) > 0 ? Number(item.league.eaId) : undefined;
  const nationNum = Number.isSafeInteger(Number(item.nation?.eaId)) && Number(item.nation.eaId) > 0 ? Number(item.nation.eaId) : undefined;

  const isIconCard = item.isIcon === true || /\bicon\b/i.test(rarityName) || leagueNum === 2118 || clubNum === 112658;
  const isHeroCard = !isIconCard && (item.isHero === true || /\bhero\b/i.test(rarityName) || clubNum === 114605);
  const cardType = isIconCard
    ? 'ICON'
    : isHeroCard
      ? 'HERO'
      : !item.isSpecial
        ? 'STANDARD'
        : /team of the week|\btotw\b/i.test(rarityName)
          ? 'TOTW'
          : 'PROMO';

  const altPositions = Array.isArray(item.alternativePositions)
    ? item.alternativePositions.map(normalizePos).filter(Boolean)
    : [];
  const positions = [...new Set([primaryPos, ...altPositions])];

  const clubName = String(item.club?.name || '').trim() || (cardType === 'ICON' ? 'ICON' : cardType === 'HERO' ? 'FUT Hero' : 'Unknown Club');
  const leagueName = String(item.league?.name || '').trim() || (cardType === 'ICON' ? 'Icons' : 'Unknown League');
  const nationName = String(item.nation?.name || '').trim() || 'World';

  const otherLeagueKey = OTHER_LEAGUE_KEYS.get(leagueName.toLowerCase());
  const leagueBadgeKey = otherLeagueKey ?? (leagueNum ? String(leagueNum) : undefined);

  const dynamicImageUrl = cardType === 'STANDARD' ? undefined : normalizeDynamicImageUrl(item.imageUrl);
  const foot = item.foot === 'L' || item.foot === 'Left' ? 'Left' : item.foot === 'R' || item.foot === 'Right' ? 'Right' : undefined;
  const skillMoves = Number.isInteger(item.skillMoves) && item.skillMoves >= 1 && item.skillMoves <= 5 ? item.skillMoves : undefined;
  const weakFoot = Number.isInteger(item.weakFoot) && item.weakFoot >= 1 && item.weakFoot <= 5 ? item.weakFoot : undefined;
  const coinPrice = Math.max(0, Math.round(pcPrice));

  const card = {
    id,
    basePlayerId,
    name: fullName,
    ovr,
    cardType,
    stats,
    metadataSource: 'LOCAL_DUMP',
    positions,
    rarityId,
    rarityName,
    ...(cardType === 'PROMO' || cardType === 'TOTW' ? { promoName: rarityName } : {}),
    cardShell: resolveCardShellId({ cardType, ovr, rarityName }),
    clubId: clubNum ? String(clubNum) : slugify(clubName),
    clubName,
    leagueId: slugify(leagueName),
    leagueName,
    nationId: nationNum ? String(nationNum) : slugify(nationName),
    nationName,
    futdbClubId: clubNum,
    futdbLeagueId: leagueNum,
    futdbNationId: nationNum,
    clubImageUrl: clubNum ? `/api/futdb/club-image/${clubNum}` : undefined,
    nationImageUrl: nationNum ? `/api/futdb/nation-image/${nationNum}` : undefined,
    clubSourceImageUrl: typeof item.clubImageUrl === 'string' && /^https:\/\//.test(item.clubImageUrl) ? item.clubImageUrl : item.club?.imageUrl,
    nationSourceImageUrl: typeof item.nationImageUrl === 'string' && /^https:\/\//.test(item.nationImageUrl) ? item.nationImageUrl : item.nation?.imageUrl,
    ...(foot ? { foot } : {}),
    ...(skillMoves ? { skillMoves } : {}),
    ...(weakFoot ? { weakFoot } : {}),
    resourceId: id,
    imageKind: 'PORTRAIT',
    imageUrl: `/api/card-image/${id}`,
    sourceImageUrl: `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${basePlayerId}.webp`,
    ...(dynamicImageUrl ? { dynamicImageUrl, specialImageIsDynamic: item.hasDynamic === true } : {}),
    tierCost: assignTierCost(ovr, cardType, coinPrice, thresholds, ovrThresholds),
    coinPrice,
    ...(leagueBadgeKey ? { leagueImageUrl: `/api/futdb/league-image/${leagueBadgeKey}` } : {}),
    marketPlatform: 'pc',
    isSbc: false,
    isObjective: false,
    isTradeable: coinPrice > 0,
    ...(ggInfo?.ggRating ? { ggRating: ggInfo.ggRating } : {}),
    ...(ggInfo?.ggBestPosition ? { ggBestPosition: ggInfo.ggBestPosition } : {}),
  };

  return card;
}

async function runPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const worker = async () => {
    while (true) {
      const idx = cursor;
      cursor += 1;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
      await sleep(60);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  return results;
}

async function main() {
  const dryRun = process.argv.includes('--dry-run');
  const snapshot = JSON.parse(fs.readFileSync(PUBLIC_DB_PATH, 'utf8').replace(/^\uFEFF/, ''));
  const oldCards = snapshot.cards;
  const oldCount = oldCards.length;
  const oldGgrPosCount = oldCards.filter((c) => c.ggrByPosition && Object.keys(c.ggrByPosition).length > 0).length;

  console.log(`[sync-promos-r2] Текущая база: ${oldCount} карт (${oldGgrPosCount} с ggrByPosition)`);

  const manifest = await fetchJsonWithRetry(`${R2_BASE}manifest.json`);
  const fetchR2 = (k) => fetchJsonWithRetry(`${R2_BASE}${k}.v1.${manifest[k]}.json`);
  const [sp, pIdx, pcDyn, ggRaw, coreData] = await Promise.all([
    fetchR2('streamlined-pool'),
    fetchR2('player-prices-index'),
    fetchR2('player-prices-pc-dyn'),
    fetchR2('player-gg-ratings'),
    fetchR2('fc-core-data'),
  ]);

  const ggMap = decodeR2GgRatings(ggRaw, coreData);
  const priceMap = parseR2Prices(pIdx, pcDyn);
  const rarityByEaId = new Map((coreData.rarities || []).map((r) => [r.eaId, r.name]));

  const idToSpIdx = new Map();
  let curId = pIdx.id0;
  for (let i = 0; i < sp.n; i += 1) {
    if (i > 0) curId += pIdx.d[i - 1];
    idToSpIdx.set(String(curId), i);
  }

  const existingIds = new Set(oldCards.map((c) => String(c.id)));
  const existingSig4 = new Set();
  const liveUpgradeTargets = [];

  for (const card of oldCards) {
    const idx = idToSpIdx.get(String(card.id));
    if (idx !== undefined) {
      const baseId = Number(card.id) & 0xffffff;
      existingSig4.add(`${baseId}|${sp.r[idx]}|${sp.o[idx]}|${sp.pos[idx]}`);
      if (sp.o[idx] !== card.ovr && sp.o[idx] >= HARD_MIN_OVR) {
        liveUpgradeTargets.push({ id: String(card.id), name: card.name, oldOvr: card.ovr, newOvr: sp.o[idx] });
      }
    }
  }

  // Находим все новые НЕ-голографические продаваемые спецкарты 75+ OVR
  const newCandidatesBySig = new Map();
  let idIter = pIdx.id0;
  for (let i = 0; i < sp.n; i += 1) {
    if (i > 0) idIter += pIdx.d[i - 1];
    const sid = String(idIter);
    const r = sp.r[i];
    if (r === 0 || r === 1 || sp.o[i] < HARD_MIN_OVR || existingIds.has(sid)) continue;
    if (pcDyn.s[i] !== 0 || pcDyn.p[i] <= 0) continue;
    const baseId = idIter & 0xffffff;
    const sig4 = `${baseId}|${r}|${sp.o[i]}|${sp.pos[i]}`;
    if (existingSig4.has(sig4)) continue;
    const prev = newCandidatesBySig.get(sig4);
    if (!prev || idIter < prev.numId) {
      newCandidatesBySig.set(sig4, {
        numId: idIter,
        id: sid,
        ovr: sp.o[i],
        rarityEaId: r,
        rarityName: rarityByEaId.get(r) || `#${r}`,
        pcPrice: pcDyn.p[i],
      });
    }
  }

  const newCandidates = [...newCandidatesBySig.values()].sort((a, b) => b.ovr - a.ovr || b.pcPrice - a.pcPrice);
  console.log(
    `[sync-promos-r2] Найдено: ${newCandidates.length} новых спецкарт, ${liveUpgradeTargets.length} live-апгрейдов существующих карт`,
  );

  // Докачиваем полные метаданные с FUT.GG API для новых карт и live-апгрейдов
  const fetchIds = [...new Set([...newCandidates.map((c) => c.id), ...liveUpgradeTargets.map((u) => u.id)])];
  console.log(`[sync-promos-r2] Загружаем метаданные ${fetchIds.length} карт с FUT.GG API...`);

  const fetchedItems = new Map();
  let fetchErrors = 0;
  await runPool(fetchIds, 6, async (eaId) => {
    try {
      const payload = await fetchJsonWithRetry(`${FUTGG_ITEM_API}${eaId}/`);
      if (payload?.data) {
        fetchedItems.set(eaId, payload.data);
      } else {
        fetchErrors += 1;
      }
    } catch (err) {
      fetchErrors += 1;
      console.warn(`[sync-promos-r2] Ошибка загрузки 27-${eaId}: ${err.message}`);
    }
  });
  console.log(`[sync-promos-r2] Загружено метаданных: ${fetchedItems.size}/${fetchIds.length} (ошибок: ${fetchErrors})`);

  const thresholds = snapshot.tierThresholds;
  const ovrThresholds = snapshot.ovrThresholds;

  // 1. Обновляем существующие карты (цены ПК + глобальные GG + live-апгрейды OVR/статов, сохраняя все ggrByPosition!)
  let updatedPrices = 0;
  let updatedGg = 0;
  let appliedUpgrades = 0;
  const updatedExistingCards = oldCards.map((card) => {
    const next = { ...card };
    const priceRec = priceMap.get(card.id);
    const ggRec = ggMap.get(card.id);

    const eligible = !card.isSbc && !card.isObjective;
    if (priceRec && eligible) {
      next.coinPrice = priceRec.price;
      if (priceRec.price > 0) {
        next.marketPlatform = 'pc';
        next.isTradeable = true;
        updatedPrices += 1;
      }
    }
    if (ggRec) {
      next.ggRating = ggRec.ggRating;
      const bestPos = ggRec.ggBestPosition ?? card.ggBestPosition;
      if (bestPos) next.ggBestPosition = bestPos;
      if (card.ggrByPosition && bestPos && Array.isArray(card.positions) && card.positions.includes(bestPos)) {
        next.ggrByPosition = {
          ...card.ggrByPosition,
          [bestPos]: ggRec.ggRating,
        };
      }
      updatedGg += 1;
    }

    const upgradedItem = liveUpgradeTargets.some((u) => u.id === card.id) ? fetchedItems.get(card.id) : null;
    if (upgradedItem) {
      const primaryPos = normalizePos(upgradedItem.position) ?? card.positions?.[0];
      const freshStats = primaryPos ? extractStatsFromItem(upgradedItem, primaryPos) : null;
      if (Number.isInteger(upgradedItem.overall) && upgradedItem.overall >= HARD_MIN_OVR && freshStats) {
        next.ovr = upgradedItem.overall;
        next.stats = freshStats;
        const altPos = Array.isArray(upgradedItem.alternativePositions)
          ? upgradedItem.alternativePositions.map(normalizePos).filter(Boolean)
          : [];
        if (primaryPos) {
          next.positions = [...new Set([primaryPos, ...altPos])];
        }
        appliedUpgrades += 1;
      }
    }

    // Обновляем cardShell если появился специализированный (например running_riot)
    next.cardShell = resolveCardShellId({ cardType: next.cardType, ovr: next.ovr, rarityName: next.rarityName });
    next.tierCost = assignTierCost(next.ovr, next.cardType, next.coinPrice, thresholds, ovrThresholds);
    return next;
  });

  // 2. Маппим новые спецкарты
  const addedCards = [];
  let skippedNewSbcOrInvalid = 0;
  for (const cand of newCandidates) {
    const item = fetchedItems.get(cand.id);
    if (!item) {
      skippedNewSbcOrInvalid += 1;
      continue;
    }
    const card = mapFutggApiItemToCard(item, cand.pcPrice, ggMap.get(cand.id), thresholds, ovrThresholds);
    if (card) {
      addedCards.push(card);
    } else {
      skippedNewSbcOrInvalid += 1;
    }
  }

  const mergedCards = [...updatedExistingCards, ...addedCards].sort(
    (a, b) => b.ovr - a.ovr || b.coinPrice - a.coinPrice || b.tierCost - a.tierCost,
  );

  // Sanity-check
  const seen = new Set();
  for (const c of mergedCards) {
    if (seen.has(c.id)) throw new Error(`Sanity failed: duplicate card id ${c.id}`);
    seen.add(c.id);
    if (!Number.isFinite(c.ovr) || c.ovr < HARD_MIN_OVR) throw new Error(`Sanity failed: ovr < 75 on ${c.id}`);
    if (FORBIDDEN_IDS.has(c.basePlayerId) || /\byashin\b/i.test(c.name || '')) {
      throw new Error(`Sanity failed: forbidden card ${c.id} (${c.name})`);
    }
    const s = c.stats;
    if (!s || ![s.pac, s.sho, s.pas, s.dri, s.def, s.phy].every((v) => Number.isInteger(v) && v >= 1 && v <= 99)) {
      throw new Error(`Sanity failed: invalid stats on ${c.id} (${c.name})`);
    }
  }
  const preservedGgrPos = updatedExistingCards.filter((c) => c.ggrByPosition && Object.keys(c.ggrByPosition).length > 0).length;
  if (preservedGgrPos < oldGgrPosCount) {
    throw new Error(`Sanity failed: ggrByPosition dropped from ${oldGgrPosCount} to ${preservedGgrPos}`);
  }
  if (mergedCards.length < oldCount) {
    throw new Error(`Sanity failed: card count dropped from ${oldCount} to ${mergedCards.length}`);
  }

  // Проверка рамок public/shells/*.webp
  const missingShellRarities = new Map();
  for (const c of mergedCards) {
    if (c.rarityId === undefined || c.rarityId === null) continue;
    const shellFile = path.join(SHELLS_DIR, `rarity-${c.rarityId}.webp`);
    if (!fs.existsSync(shellFile)) {
      missingShellRarities.set(c.rarityId, c.rarityName);
    }
  }

  // Подсчёт статистики
  const addedByPromo = {};
  for (const c of addedCards) {
    const key = `${c.rarityName} (rarity-${c.rarityId ?? '?'})`;
    addedByPromo[key] = (addedByPromo[key] || 0) + 1;
  }
  const nowIso = new Date().toISOString();
  const stats = {
    total: mergedCards.length,
    goldCount: mergedCards.filter((c) => c.cardType === 'STANDARD').length,
    iconCount: mergedCards.filter((c) => c.cardType === 'ICON').length,
    heroCount: mergedCards.filter((c) => c.cardType === 'HERO').length,
    promoCount: mergedCards.filter((c) => c.cardType === 'PROMO').length,
    totwCount: mergedCards.filter((c) => c.cardType === 'TOTW').length,
    minGoldOvr: snapshot.stats?.minGoldOvr ?? HARD_MIN_OVR,
  };

  console.log(`[sync-promos-r2] ИТОГ: ${oldCount} -> ${mergedCards.length} (+${addedCards.length} новых, пропущено SBC/невалид: ${skippedNewSbcOrInvalid})`);
  console.log(`[sync-promos-r2] Обновлено: цен ПК=${updatedPrices}, GG=${updatedGg}, live-апгрейдов=${appliedUpgrades}, сохранено ggrByPosition=${preservedGgrPos}/${oldGgrPosCount}`);
  console.log('[sync-promos-r2] Новые карты по промо:', JSON.stringify(addedByPromo, null, 2));
  console.log('[sync-promos-r2] Недостающие рамки в public/shells/:', missingShellRarities.size === 0 ? 'НЕТ (100% покрыто)' : Object.fromEntries(missingShellRarities));
  console.log(
    '[sync-promos-r2] Топ-12 новинок:',
    addedCards
      .slice(0, 12)
      .map((c) => `${c.name} ${c.ovr} (${c.positions.join('/')} · ${c.rarityName} · ${c.coinPrice.toLocaleString('en-US')} PC · GG ${c.ggRating ?? '—'})`)
      .join('\n  '),
  );

  if (dryRun) {
    console.log('[sync-promos-r2] --dry-run: файл базы не изменялся.');
    return;
  }

  const nextSnapshot = {
    ...snapshot,
    updatedAt: nowIso,
    source: 'r2.fut.gg',
    lastR2SyncAt: nowIso,
    manifestHashes: {
      'player-gg-ratings': manifest['player-gg-ratings'],
      'fc-core-data': manifest['fc-core-data'],
      'player-prices-index': manifest['player-prices-index'],
      'player-prices-pc-dyn': manifest['player-prices-pc-dyn'],
    },
    updatedGgCount: updatedGg,
    updatedPriceCount: updatedPrices,
    stats,
    cards: mergedCards,
  };

  const tmpPath = `${PUBLIC_DB_PATH}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(nextSnapshot), 'utf8');
  fs.renameSync(tmpPath, PUBLIC_DB_PATH);
  console.log(`[sync-promos-r2] Атомарно сохранено: ${PUBLIC_DB_PATH}`);
}

main().catch((err) => {
  console.error('[sync-promos-r2] Ошибка:', err);
  process.exit(1);
});
