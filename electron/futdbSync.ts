import fs from 'node:fs';
import { getLeagueBadgeKey, getOfficialLeagueBadgeUrl, getPublicLeagueBadgeUrl } from '../shared/leagueBadges';
import path from 'node:path';
import {
  assignTierCost,
  buildEaPortraitUrl,
  buildFutDbAssetProxyUrl,
  buildFutwizClubBadgeUrl,
  buildFutwizNationFlagUrl,
  estimateFaceStats,
  normalizeNationName,
  normalizeOvrTierThresholds,
  normalizePosition,
  normalizeTierThresholds,
  resolveCardShellId,
  resolveCardTypeFromRarity,
} from '../shared/tierEngine';
import {
  HARD_MIN_OVR,
  type CardFaceStats,
  type DraftCard,
  type FutDbConfig,
  type FutDbSyncProgress,
  type FutDbSyncRequest,
  type FutDbSyncResponse,
  type FutDbTestResult,
  type OvrTierThresholds,
  type Position,
  type TierPriceThresholds,
} from '../shared/types';
import { CardImageCache, type CachedCardImage } from './cardImageCache';
import { Fc27DatabaseSyncService } from './fc27Sync';

/** Базовый URL официального REST API FUT-DB.com (Swagger v27) */
export const FUTDB_API_BASE_URL = 'https://api.fut-db.com';

/** Минимальный безопасный запас запросов суточной квоты для автопаузы */
export const MIN_QUOTA_SAFETY_BUFFER = 20;

/** Минимальный размер валидного изображения в байтах (компактные 3-полосные WebP-флаги вроде GER весят ~90–120 байт) */
const MIN_VALID_ASSET_BYTES = 48;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export const DEFAULT_FUTDB_CONFIG: FutDbConfig = {
  apiKey: '',
  requestDelayMs: 250,
  quotaSafetyBuffer: MIN_QUOTA_SAFETY_BUFFER,
  rateLimitLimit: null,
  rateLimitRemaining: null,
  rateLimitUpdatedAt: null,
  lastDownloadedPage: 0,
  totalPages: null,
  lastSyncAt: null,
  metaLoaded: false,
  metaCounts: {
    clubs: 0,
    leagues: 0,
    nations: 0,
    rarities: 0,
  },
};

/** Справочники FUT-DB.com, кэшируемые один раз в data/futdb_meta.json */
export interface FutDbMetaDictionaries {
  updatedAt: string | null;
  clubs: Record<string, string>;
  leagues: Record<string, string>;
  nations: Record<string, string>;
  rarities: Record<string, string>;
}

export interface FutDbPagination {
  countCurrent?: number;
  countTotal?: number;
  pageCurrent?: number;
  pageTotal?: number;
  itemsPerPage?: number;
}

/**
 * Схема игрока FUT-DB API v27 (подтверждена по https://api.fut-db.com/api/doc/v1/swagger.json).
 */
export interface FutDbPlayerRaw {
  id: number;
  resourceId?: number | null;
  resourceBaseId?: number | null;
  standardItemId?: number | null;
  standardPlayerId?: number | null;
  firstName?: string | null;
  lastName?: string | null;
  name?: string | null;
  commonName?: string | null;
  rating?: number | null;
  position?: string | null;
  positionAlternatives?: string[] | null;
  possiblePositions?: string[] | null;
  rarity?: number | null;
  club?: number | null;
  league?: number | null;
  nation?: number | null;
  pace?: number | null;
  shooting?: number | null;
  passing?: number | null;
  dribbling?: number | null;
  defending?: number | null;
  physicality?: number | null;
  diving?: number | null;
  handling?: number | null;
  kicking?: number | null;
  reflexes?: number | null;
  speed?: number | null;
  positioning?: number | null;
  paceAttributes?: { acceleration?: number | null; sprintSpeed?: number | null } | null;
  shootingAttributes?: {
    positioning?: number | null;
    finishing?: number | null;
    shotPower?: number | null;
    longShots?: number | null;
    volleys?: number | null;
    penalties?: number | null;
  } | null;
  passingAttributes?: {
    vision?: number | null;
    crossing?: number | null;
    freeKickAccuracy?: number | null;
    shortPassing?: number | null;
    longPassing?: number | null;
    curve?: number | null;
  } | null;
  dribblingAttributes?: {
    agility?: number | null;
    balance?: number | null;
    reactions?: number | null;
    ballControl?: number | null;
    dribbling?: number | null;
    composure?: number | null;
  } | null;
  defendingAttributes?: {
    interceptions?: number | null;
    headingAccuracy?: number | null;
    standingTackle?: number | null;
    slidingTackle?: number | null;
  } | null;
  physicalityAttributes?: {
    jumping?: number | null;
    stamina?: number | null;
    strength?: number | null;
    aggression?: number | null;
  } | null;
  goalkeeperAttributes?: {
    diving?: number | null;
    handling?: number | null;
    kicking?: number | null;
    positioning?: number | null;
    reflexes?: number | null;
  } | null;
}

export interface FutDbPaths {
  configPath: string;
  metaPath: string;
  cacheRootDir: string;
}

export type FutDbAssetKind = 'player' | 'club' | 'nation' | 'league';

const ASSET_SUBDIR: Record<FutDbAssetKind, string> = {
  player: 'players',
  club: 'clubs',
  nation: 'nations',
  league: 'v27/leagues',
};

const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
};

const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/webp': '.webp',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/svg+xml': '.svg',
};

const CACHE_EXTS = ['.png', '.webp', '.jpg', '.svg'] as const;

function slugify(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'unknown';
}

function sanitizeNumericOrSlug(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

function parseNullableInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.round(num) : null;
}

function parseStatValue(raw: unknown): number | null {
  const n = parseNullableInt(raw);
  if (n === null || n <= 0) return null;
  return Math.max(20, Math.min(99, n));
}

function avgNonNull(values: Array<number | null | undefined>): number | null {
  const valid = values
    .map((v) => parseStatValue(v))
    .filter((v): v is number => v !== null);
  if (valid.length === 0) return null;
  const sum = valid.reduce((acc, v) => acc + v, 0);
  return Math.max(20, Math.min(99, Math.round(sum / valid.length)));
}

/** Читает заголовки лимитов из ответа FUT-DB API */
export function parseFutDbRateLimitHeaders(headers: Headers): {
  limit: number | null;
  remaining: number | null;
  retryAfterSeconds: number | null;
} {
  const limit = parseNullableInt(headers.get('x-ratelimit-limit'));
  const remaining = parseNullableInt(headers.get('x-ratelimit-remaining'));
  const retryAfterSeconds = parseNullableInt(
    headers.get('x-ratelimit-retry-after') ?? headers.get('retry-after'),
  );
  return { limit, remaining, retryAfterSeconds };
}

/** Извлекает 6 лицевых статов из ответа FUT-DB PlayerModel с фолбэком от базового игрока при null */
export function resolveFutDbFaceStats(
  raw: FutDbPlayerRaw,
  ovr: number,
  primaryPos: Position,
  basePlayerCard?: DraftCard,
): { stats: CardFaceStats; usedFallback: boolean } {
  const fallback = basePlayerCard?.stats ?? estimateFaceStats(ovr, primaryPos);

  if (primaryPos === 'GK') {
    const div = parseStatValue(raw.diving) ?? parseStatValue(raw.goalkeeperAttributes?.diving);
    const han = parseStatValue(raw.handling) ?? parseStatValue(raw.goalkeeperAttributes?.handling);
    const kic = parseStatValue(raw.kicking) ?? parseStatValue(raw.goalkeeperAttributes?.kicking);
    const ref = parseStatValue(raw.reflexes) ?? parseStatValue(raw.goalkeeperAttributes?.reflexes);
    const spd =
      parseStatValue(raw.speed) ??
      parseStatValue(raw.pace) ??
      avgNonNull([raw.paceAttributes?.acceleration, raw.paceAttributes?.sprintSpeed]);
    const pos =
      parseStatValue(raw.positioning) ?? parseStatValue(raw.goalkeeperAttributes?.positioning);

    const usedFallback =
      div === null || han === null || kic === null || ref === null || spd === null || pos === null;

    return {
      stats: {
        pac: div ?? fallback.pac,
        sho: han ?? fallback.sho,
        pas: kic ?? fallback.pas,
        dri: ref ?? fallback.dri,
        def: spd ?? fallback.def,
        phy: pos ?? fallback.phy,
      },
      usedFallback,
    };
  }

  const pac =
    parseStatValue(raw.pace) ??
    avgNonNull([raw.paceAttributes?.acceleration, raw.paceAttributes?.sprintSpeed]);
  const sho =
    parseStatValue(raw.shooting) ??
    avgNonNull([
      raw.shootingAttributes?.positioning,
      raw.shootingAttributes?.finishing,
      raw.shootingAttributes?.shotPower,
      raw.shootingAttributes?.longShots,
      raw.shootingAttributes?.volleys,
      raw.shootingAttributes?.penalties,
    ]);
  const pas =
    parseStatValue(raw.passing) ??
    avgNonNull([
      raw.passingAttributes?.vision,
      raw.passingAttributes?.crossing,
      raw.passingAttributes?.freeKickAccuracy,
      raw.passingAttributes?.shortPassing,
      raw.passingAttributes?.longPassing,
      raw.passingAttributes?.curve,
    ]);
  const dri =
    parseStatValue(raw.dribbling) ??
    avgNonNull([
      raw.dribblingAttributes?.agility,
      raw.dribblingAttributes?.balance,
      raw.dribblingAttributes?.reactions,
      raw.dribblingAttributes?.ballControl,
      raw.dribblingAttributes?.dribbling,
      raw.dribblingAttributes?.composure,
    ]);
  const def =
    parseStatValue(raw.defending) ??
    avgNonNull([
      raw.defendingAttributes?.interceptions,
      raw.defendingAttributes?.headingAccuracy,
      raw.defendingAttributes?.standingTackle,
      raw.defendingAttributes?.slidingTackle,
    ]);
  const phy =
    parseStatValue(raw.physicality) ??
    avgNonNull([
      raw.physicalityAttributes?.jumping,
      raw.physicalityAttributes?.stamina,
      raw.physicalityAttributes?.strength,
      raw.physicalityAttributes?.aggression,
    ]);

  const usedFallback =
    pac === null || sho === null || pas === null || dri === null || def === null || phy === null;

  return {
    stats: {
      pac: pac ?? fallback.pac,
      sho: sho ?? fallback.sho,
      pas: pas ?? fallback.pas,
      dri: dri ?? fallback.dri,
      def: def ?? fallback.def,
      phy: phy ?? fallback.phy,
    },
    usedFallback,
  };
}

/** Чистый маппер записи FUT-DB PlayerModel (API v27) в DraftCard (строго >= 75 OVR) */
export function mapFutDbPlayerToDraftCard(
  raw: FutDbPlayerRaw,
  meta: FutDbMetaDictionaries,
  options?: {
    basePlayerByResourceBaseId?: ReadonlyMap<string, DraftCard>;
    ovrThresholds?: OvrTierThresholds;
    tierThresholds?: TierPriceThresholds;
  },
): { card: DraftCard; usedStatFallback: boolean } | null {
  if (!raw || typeof raw !== 'object') return null;

  const rating = parseNullableInt(raw.rating);
  if (rating === null || rating < HARD_MIN_OVR) {
    return null;
  }
  const ovr = Math.min(99, rating);

  const common = (raw.commonName ?? '').trim();
  const explicitName = (raw.name ?? '').trim();
  const firstLast = `${(raw.firstName ?? '').trim()} ${(raw.lastName ?? '').trim()}`.trim();
  const name = common || explicitName || firstLast;
  if (!name) return null;

  const futdbPlayerId = parseNullableInt(raw.id);
  if (futdbPlayerId === null) return null;

  const resourceBaseIdNum = parseNullableInt(raw.resourceBaseId ?? raw.standardPlayerId);
  const resourceIdNum = parseNullableInt(raw.resourceId);

  const rarityIdNum = parseNullableInt(raw.rarity);
  const rawRarityName =
    rarityIdNum !== null ? meta.rarities[String(rarityIdNum)] : undefined;
  const cardType = resolveCardTypeFromRarity(rarityIdNum, rawRarityName ?? null, null);

  const basePlayerId =
    resourceBaseIdNum !== null && resourceBaseIdNum > 0
      ? String(resourceBaseIdNum)
      : String(futdbPlayerId);

  let id: string;
  if (resourceIdNum !== null && resourceIdNum > 0) {
    id = String(resourceIdNum);
  } else {
    id = `futdb_${futdbPlayerId}`;
  }
  if (cardType !== 'STANDARD' && id === basePlayerId) {
    id = `futdb_${futdbPlayerId}`;
  }

  const positions: Position[] = [];
  const primaryParsed = normalizePosition(raw.position);
  if (primaryParsed) positions.push(primaryParsed);
  const rawAlts = [
    ...(Array.isArray(raw.positionAlternatives) ? raw.positionAlternatives : []),
    ...(Array.isArray(raw.possiblePositions) ? raw.possiblePositions : []),
  ];
  for (const alt of rawAlts) {
    const parsedAlt = normalizePosition(alt);
    if (parsedAlt && !positions.includes(parsedAlt)) {
      positions.push(parsedAlt);
    }
  }
  if (positions.length === 0) {
    positions.push('CM');
  }
  const primaryPos = positions[0]!;

  const clubIdNum = parseNullableInt(raw.club);
  const leagueIdNum = parseNullableInt(raw.league);
  const nationIdNum = parseNullableInt(raw.nation);

  const rawClubName =
    (clubIdNum !== null ? meta.clubs[String(clubIdNum)] : undefined) ??
    (cardType === 'ICON'
      ? 'ICON'
      : cardType === 'HERO'
        ? 'FUT Hero'
        : clubIdNum !== null
          ? `Club #${clubIdNum}`
          : 'Unknown Club');
  const rawLeagueName =
    (leagueIdNum !== null ? meta.leagues[String(leagueIdNum)] : undefined) ??
    (cardType === 'ICON'
      ? 'ICONS'
      : leagueIdNum !== null
        ? `League #${leagueIdNum}`
        : 'Unknown League');
  const rawNationName =
    (nationIdNum !== null ? meta.nations[String(nationIdNum)] : undefined) ??
    (nationIdNum !== null ? `Nation #${nationIdNum}` : 'World');
  const nationName = normalizeNationName(rawNationName);

  const rarityName =
    rawRarityName?.trim() ||
    (cardType === 'STANDARD'
      ? ovr >= 80
        ? 'Gold Rare'
        : 'Gold Common'
      : cardType === 'TOTW'
        ? 'TOTW'
        : cardType === 'ICON'
          ? 'Icon'
          : cardType === 'HERO'
            ? 'Hero'
            : 'Promo');

  const promoName = cardType !== 'STANDARD' ? rarityName : undefined;
  const cardShell = resolveCardShellId({
    cardType,
    ovr,
    promoName,
    rarityName,
  });

  const basePlayerCard = options?.basePlayerByResourceBaseId?.get(basePlayerId);
  const { stats, usedFallback } = resolveFutDbFaceStats(raw, ovr, primaryPos, basePlayerCard);

  const ovrThresholds = normalizeOvrTierThresholds(options?.ovrThresholds);
  const priceThresholds = normalizeTierThresholds(options?.tierThresholds);
  const tierCost = assignTierCost(ovr, cardType, 0, priceThresholds, ovrThresholds);

  const card: DraftCard = {
    id,
    basePlayerId,
    name,
    ovr,
    positions,
    clubId: slugify(rawClubName),
    clubName: rawClubName,
    leagueId: slugify(rawLeagueName),
    leagueName: rawLeagueName,
    nationId: slugify(nationName),
    nationName,
    cardType,
    stats: cardType === 'STANDARD' || !usedFallback ? stats : undefined,
    rarityId: rarityIdNum ?? undefined,
    rarityName,
    promoName,
    futdbPlayerId,
    futdbClubId: clubIdNum ?? undefined,
    futdbNationId: nationIdNum ?? undefined,
    futdbLeagueId: leagueIdNum ?? undefined,
    clubImageUrl:
      clubIdNum !== null && clubIdNum > 0
        ? buildFutDbAssetProxyUrl('club', clubIdNum)
        : undefined,
    nationImageUrl:
      nationIdNum !== null && nationIdNum > 0
        ? buildFutDbAssetProxyUrl('nation', nationIdNum)
        : undefined,
    leagueImageUrl:
      leagueIdNum !== null && leagueIdNum > 0
        ? buildFutDbAssetProxyUrl('league', leagueIdNum)
        : undefined,
    cardShell,
    tierCost,
    coinPrice: 0,
    imageUrl: buildFutDbAssetProxyUrl('player', futdbPlayerId),
    sourceImageUrl: buildEaPortraitUrl(basePlayerId),
    imageKind: 'PORTRAIT',
  };

  return { card, usedStatFallback: usedFallback };
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Ленивый постоянный дисковый кэш изображений FUT-DB.com + резервных CDN EA FC 27:
 * - cards_cache/players/<playerId>.png
 * - cards_cache/clubs/<clubId>.png
 * - cards_cache/nations/<nationId>.png
 * - cards_cache/v27/leagues/<leagueId>.png
 */
export class FutDbAssetCache {
  private readonly cacheRootDir: string;
  private readonly fallbackPortraitCache: CardImageCache;
  private readonly getConfig: () => FutDbConfig;
  private readonly onQuotaObserved?: (limit: number | null, remaining: number | null) => void;
  private readonly basePlayerIdByFutDbId = new Map<string, string>();
  private readonly officialClubUrlById = new Map<string, string>();
  private readonly officialNationUrlById = new Map<string, string>();
  private readonly officialLeagueUrlById = new Map<string, string>();
  private readonly inFlight = new Map<string, Promise<CachedCardImage | null>>();
  private readonly negativeCache = new Map<string, number>();
  private readonly negativeTtlMs = 15 * 60 * 1000;

  constructor(options: {
    cacheRootDir: string;
    fallbackPortraitCache: CardImageCache;
    getConfig: () => FutDbConfig;
    onQuotaObserved?: (limit: number | null, remaining: number | null) => void;
  }) {
    this.cacheRootDir = options.cacheRootDir;
    this.fallbackPortraitCache = options.fallbackPortraitCache;
    this.getConfig = options.getConfig;
    this.onQuotaObserved = options.onQuotaObserved;
  }

  public registerCards(cards: readonly DraftCard[]): void {
    for (const card of cards) {
      if (!card) continue;
      if (card.futdbPlayerId !== undefined && card.futdbPlayerId !== null && card.basePlayerId) {
        this.basePlayerIdByFutDbId.set(String(card.futdbPlayerId), card.basePlayerId);
      }
      if (card.id && card.basePlayerId) {
        this.basePlayerIdByFutDbId.set(String(card.id), card.basePlayerId);
      }
      if (card.clubSourceImageUrl && /^https?:\/\//i.test(card.clubSourceImageUrl)) {
        const clubKey = String(card.futdbClubId ?? card.clubId ?? '').trim();
        if (clubKey) {
          this.officialClubUrlById.set(clubKey, card.clubSourceImageUrl);
          this.negativeCache.delete(`club:${sanitizeNumericOrSlug(clubKey)}`);
        }
      }
      if (card.nationSourceImageUrl && /^https?:\/\//i.test(card.nationSourceImageUrl)) {
        const nationKey = String(card.futdbNationId ?? card.nationId ?? '').trim();
        if (nationKey) {
          this.officialNationUrlById.set(nationKey, card.nationSourceImageUrl);
          this.negativeCache.delete(`nation:${sanitizeNumericOrSlug(nationKey)}`);
        }
      }
      const leagueUrl = getOfficialLeagueBadgeUrl(card.leagueSourceImageUrl ?? card.leagueImageUrl);
      if (leagueUrl) {
        const leagueKey = getLeagueBadgeKey(card);
        if (leagueKey) {
          this.officialLeagueUrlById.set(leagueKey, leagueUrl);
          this.negativeCache.delete(`league:${sanitizeNumericOrSlug(leagueKey)}`);
        }
      }
    }
  }

  public findCachedFile(
    kind: FutDbAssetKind,
    rawId: string,
  ): { filePath: string; contentType: string } | null {
    const safeId = sanitizeNumericOrSlug(rawId);
    if (!safeId) return null;
    const subdir = path.join(this.cacheRootDir, ASSET_SUBDIR[kind]);
    // Свежий кэш официальных эмблем/флагов EA FC 27 (`ea27_<id>`) имеет приоритет над старыми файлами
    const keysToCheck = kind === 'player' ? [safeId] : [`ea27_${safeId}`, safeId];

    for (const key of keysToCheck) {
      for (const ext of CACHE_EXTS) {
        const candidate = path.join(subdir, `${key}${ext}`);
        try {
          if (fs.existsSync(candidate) && fs.statSync(candidate).size >= MIN_VALID_ASSET_BYTES) {
            return {
              filePath: candidate,
              contentType: MIME_BY_EXT[ext] ?? 'image/png',
            };
          }
        } catch {
          // Игнорируем временную ошибку чтения
        }
      }
    }

    return null;
  }

  public async getOrFetch(kind: FutDbAssetKind, rawId: string): Promise<CachedCardImage | null> {
    const cleanId = rawId.trim();
    const safeId = sanitizeNumericOrSlug(cleanId);
    if (!safeId) return null;

    const existing = this.findCachedFile(kind, cleanId);
    if (existing) {
      try {
        const buffer = fs.readFileSync(existing.filePath);
        return {
          buffer,
          contentType: existing.contentType,
          filePath: existing.filePath,
          fromCache: true,
        };
      } catch {
        // Пробуем скачать заново при повреждённом файле
      }
    }

    const inflightKey = `${kind}:${safeId}`;
    const negUntil = this.negativeCache.get(inflightKey);
    if (negUntil && Date.now() < negUntil) {
      return null;
    }

    const pending = this.inFlight.get(inflightKey);
    if (pending) {
      return pending;
    }

    const promise = this.fetchAndCache(kind, cleanId, safeId, inflightKey).finally(() => {
      this.inFlight.delete(inflightKey);
    });
    this.inFlight.set(inflightKey, promise);
    return promise;
  }

  private canSpendFutDbRequest(): { allowed: boolean; apiKey: string } {
    const cfg = this.getConfig();
    const apiKey = (cfg.apiKey ?? '').trim();
    if (!apiKey) {
      return { allowed: false, apiKey: '' };
    }
    const safety = Math.max(
      MIN_QUOTA_SAFETY_BUFFER,
      cfg.quotaSafetyBuffer || MIN_QUOTA_SAFETY_BUFFER,
    );
    if (cfg.rateLimitRemaining !== null && cfg.rateLimitRemaining < safety) {
      return { allowed: false, apiKey };
    }
    return { allowed: true, apiKey };
  }

  private async fetchAndCache(
    kind: FutDbAssetKind,
    cleanId: string,
    safeId: string,
    inflightKey: string,
  ): Promise<CachedCardImage | null> {
    const subdir = path.join(this.cacheRootDir, ASSET_SUBDIR[kind]);
    const numericId = /^\d{1,12}$/.test(cleanId) ? cleanId : null;

    // Сначала используем URL из каталога EA или проверенный публичный логотип лиги.
    const officialDirectUrl =
      kind === 'club'
        ? this.officialClubUrlById.get(cleanId)
        : kind === 'nation'
          ? this.officialNationUrlById.get(cleanId)
          : kind === 'league'
            ? this.officialLeagueUrlById.get(cleanId) ?? getPublicLeagueBadgeUrl(cleanId)
            : undefined;

    if (officialDirectUrl) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        const resp = await fetch(officialDirectUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent': BROWSER_USER_AGENT,
            Accept: 'image/png,image/webp,image/*;q=0.8',
          },
        });
        clearTimeout(timer);

        if (resp.ok) {
          const rawType =
            (resp.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
          if (rawType.startsWith('image/')) {
            const buffer = Buffer.from(await resp.arrayBuffer());
            if (buffer.length >= MIN_VALID_ASSET_BYTES) {
              const ext = EXT_BY_MIME[rawType] ?? '.png';
              const filePath = path.join(subdir, `ea27_${safeId}${ext}`);
              fs.mkdirSync(subdir, { recursive: true });
              fs.writeFileSync(filePath, buffer);
              return {
                buffer,
                contentType: MIME_BY_EXT[ext] ?? rawType,
                filePath,
                fromCache: false,
              };
            }
          }
        }
      } catch {
        // Если EA CDN временно недоступен — пробуем остальные каналы
      }
    }

    const { allowed, apiKey } = this.canSpendFutDbRequest();
    if (allowed && numericId) {
      const apiPath =
        kind === 'player'
          ? `/api/players/${numericId}/image`
          : kind === 'club'
            ? `/api/clubs/${numericId}/image`
            : kind === 'nation'
              ? `/api/nations/${numericId}/image`
              : `/api/leagues/${numericId}/image`;

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 12000);
        const resp = await fetch(`${FUTDB_API_BASE_URL}${apiPath}`, {
          signal: controller.signal,
          headers: {
            'X-AUTH-TOKEN': apiKey,
            Accept: 'image/png,image/webp,image/*;q=0.8',
            'User-Agent': BROWSER_USER_AGENT,
          },
        });
        clearTimeout(timer);

        const rate = parseFutDbRateLimitHeaders(resp.headers);
        if (rate.limit !== null || rate.remaining !== null) {
          this.onQuotaObserved?.(rate.limit, rate.remaining);
        }

        if (resp.ok) {
          const rawType =
            (resp.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
          if (rawType.startsWith('image/')) {
            const buffer = Buffer.from(await resp.arrayBuffer());
            if (buffer.length >= MIN_VALID_ASSET_BYTES) {
              const ext = EXT_BY_MIME[rawType] ?? '.png';
              const filePath = path.join(subdir, `${safeId}${ext}`);
              fs.mkdirSync(subdir, { recursive: true });
              fs.writeFileSync(filePath, buffer);
              return {
                buffer,
                contentType: MIME_BY_EXT[ext] ?? rawType,
                filePath,
                fromCache: false,
              };
            }
          }
        }
      } catch {
        // Переходим к резервному открытому CDN
      }
    }

    if (kind === 'player') {
      const fallbackBaseId = this.basePlayerIdByFutDbId.get(cleanId) ?? cleanId;
      const portrait = await this.fallbackPortraitCache.getOrFetch(fallbackBaseId);
      if (portrait) {
        return portrait;
      }
      this.negativeCache.set(inflightKey, Date.now() + this.negativeTtlMs);
      return null;
    }

    if (numericId && kind !== 'league') {
      const fallbackUrl =
        kind === 'club'
          ? buildFutwizClubBadgeUrl(numericId)
          : buildFutwizNationFlagUrl(numericId);

      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10000);
        const resp = await fetch(fallbackUrl, {
          signal: controller.signal,
          headers: {
            'User-Agent': BROWSER_USER_AGENT,
            Accept: 'image/png,image/webp,image/*;q=0.8',
          },
        });
        clearTimeout(timer);

        if (resp.ok) {
          const rawType =
            (resp.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? '';
          if (rawType.startsWith('image/')) {
            const buffer = Buffer.from(await resp.arrayBuffer());
            if (buffer.length >= MIN_VALID_ASSET_BYTES) {
              const ext = EXT_BY_MIME[rawType] ?? '.png';
              const filePath = path.join(subdir, `${safeId}${ext}`);
              fs.mkdirSync(subdir, { recursive: true });
              fs.writeFileSync(filePath, buffer);
              return {
                buffer,
                contentType: MIME_BY_EXT[ext] ?? rawType,
                filePath,
                fromCache: false,
              };
            }
          }
        }
      } catch {
        // Игнорируем временную сетевую ошибку
      }
    }

    this.negativeCache.set(inflightKey, Date.now() + this.negativeTtlMs);
    return null;
  }
}

/**
 * Бесплатный синхронизатор официального REST API FUT-DB.com (EA FC 27).
 */
export class FutDbSyncService {
  private readonly paths: FutDbPaths;
  private readonly dbService: Fc27DatabaseSyncService;
  private readonly assetCache: FutDbAssetCache;
  private readonly fetchImpl: typeof fetch;
  private readonly onConfigUpdated?: (config: FutDbConfig) => void;

  private config: FutDbConfig;
  private metaCache: FutDbMetaDictionaries | null = null;
  private activeAbortController: AbortController | null = null;
  private stopRequested = false;

  constructor(options: {
    paths: FutDbPaths;
    dbService: Fc27DatabaseSyncService;
    fallbackPortraitCache: CardImageCache;
    fetchImpl?: typeof fetch;
    onConfigUpdated?: (config: FutDbConfig) => void;
  }) {
    this.paths = options.paths;
    this.dbService = options.dbService;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.onConfigUpdated = options.onConfigUpdated;
    this.config = this.readConfigFromDisk();
    this.metaCache = this.readMetaFromDisk();
    this.syncMetaSummaryIntoConfig();

    this.assetCache = new FutDbAssetCache({
      cacheRootDir: options.paths.cacheRootDir,
      fallbackPortraitCache: options.fallbackPortraitCache,
      getConfig: () => this.config,
      onQuotaObserved: (limit, remaining) => {
        this.updateQuotaState(limit, remaining);
      },
    });
  }

  public getAssetCache(): FutDbAssetCache {
    return this.assetCache;
  }

  public getConfig(): FutDbConfig {
    return {
      ...this.config,
      metaCounts: this.config.metaCounts ? { ...this.config.metaCounts } : undefined,
    };
  }

  public saveConfig(patch: Partial<FutDbConfig>): FutDbConfig {
    const nextDelay =
      patch.requestDelayMs !== undefined
        ? Math.max(50, Math.min(5000, Math.round(Number(patch.requestDelayMs) || 250)))
        : this.config.requestDelayMs;
    const nextBuffer =
      patch.quotaSafetyBuffer !== undefined
        ? Math.max(
            MIN_QUOTA_SAFETY_BUFFER,
            Math.min(500, Math.round(Number(patch.quotaSafetyBuffer) || MIN_QUOTA_SAFETY_BUFFER)),
          )
        : this.config.quotaSafetyBuffer;

    this.config = {
      ...this.config,
      ...patch,
      apiKey: patch.apiKey !== undefined ? String(patch.apiKey).trim() : this.config.apiKey,
      requestDelayMs: nextDelay,
      quotaSafetyBuffer: nextBuffer,
      lastDownloadedPage:
        patch.lastDownloadedPage !== undefined
          ? Math.max(0, Math.round(Number(patch.lastDownloadedPage) || 0))
          : this.config.lastDownloadedPage,
    };
    this.writeConfigToDisk();
    this.onConfigUpdated?.(this.getConfig());
    return this.getConfig();
  }

  public resetProgress(): FutDbConfig {
    return this.saveConfig({ lastDownloadedPage: 0 });
  }

  public stop(): boolean {
    if (!this.activeAbortController) {
      return false;
    }
    this.stopRequested = true;
    this.activeAbortController.abort();
    return true;
  }

  public async testConnection(overrideKey?: string): Promise<FutDbTestResult> {
    const apiKey = (overrideKey !== undefined ? overrideKey : this.config.apiKey).trim();
    if (!apiKey) {
      return {
        ok: false,
        error: 'Введите бесплатный API-ключ FUT-DB.com (заголовок X-AUTH-TOKEN).',
        rateLimitLimit: this.config.rateLimitLimit,
        rateLimitRemaining: this.config.rateLimitRemaining,
        config: this.getConfig(),
      };
    }

    if (overrideKey !== undefined && apiKey !== this.config.apiKey) {
      this.saveConfig({ apiKey });
    }

    try {
      const result = await this.fetchJson<{
        pagination?: FutDbPagination;
        items?: Array<{ id: number; name?: string | null }>;
      }>('/api/rarities?page=1', apiKey);

      if (!result.ok) {
        return {
          ok: false,
          error: result.error,
          statusCode: result.status,
          rateLimitLimit: this.config.rateLimitLimit,
          rateLimitRemaining: this.config.rateLimitRemaining,
          config: this.getConfig(),
        };
      }

      const items = Array.isArray(result.data?.items) ? result.data.items : [];
      const total = result.data?.pagination?.countTotal ?? items.length;
      const sample = items
        .map((r) => (r?.name ?? '').trim())
        .filter(Boolean)
        .slice(0, 6);

      return {
        ok: true,
        raritiesCount: total,
        sampleRarities: sample,
        rateLimitLimit: this.config.rateLimitLimit,
        rateLimitRemaining: this.config.rateLimitRemaining,
        config: this.getConfig(),
      };
    } catch (error) {
      return {
        ok: false,
        error:
          error instanceof Error
            ? `Ошибка подключения к api.fut-db.com: ${error.message}`
            : 'Не удалось подключиться к FUT-DB.com.',
        rateLimitLimit: this.config.rateLimitLimit,
        rateLimitRemaining: this.config.rateLimitRemaining,
        config: this.getConfig(),
      };
    }
  }

  public async runSync(
    request: FutDbSyncRequest,
    onProgress?: (progress: FutDbSyncProgress) => void,
  ): Promise<FutDbSyncResponse> {
    if (this.activeAbortController) {
      return {
        ok: false,
        error: 'Синхронизация FUT-DB.com уже выполняется.',
        config: this.getConfig(),
      };
    }

    const apiKey = (request.apiKey !== undefined ? request.apiKey : this.config.apiKey).trim();
    if (!apiKey) {
      return {
        ok: false,
        error: 'Сначала укажите бесплатный API-ключ FUT-DB.com в Настройках.',
        config: this.getConfig(),
      };
    }

    const requestDelayMs = Math.max(
      50,
      Math.min(5000, Math.round(request.requestDelayMs ?? this.config.requestDelayMs ?? 250)),
    );
    const quotaSafetyBuffer = Math.max(
      MIN_QUOTA_SAFETY_BUFFER,
      Math.min(
        500,
        Math.round(
          request.quotaSafetyBuffer ?? this.config.quotaSafetyBuffer ?? MIN_QUOTA_SAFETY_BUFFER,
        ),
      ),
    );
    const ovrThresholds = normalizeOvrTierThresholds(request.ovrThresholds);
    const priceThresholds = normalizeTierThresholds(request.tierThresholds);

    this.saveConfig({
      apiKey,
      requestDelayMs,
      quotaSafetyBuffer,
      ...(request.restartFromPage1 ? { lastDownloadedPage: 0 } : {}),
    });

    const controller = new AbortController();
    this.activeAbortController = controller;
    this.stopRequested = false;

    const emit = (p: FutDbSyncProgress) => {
      onProgress?.(p);
    };

    try {
      const existingDb = this.dbService.loadLocal(true);
      const mergedById = new Map<string, DraftCard>();
      const basePlayerByResourceBaseId = new Map<string, DraftCard>();

      for (const card of existingDb?.cards ?? []) {
        if (card.ovr < HARD_MIN_OVR) continue;
        mergedById.set(card.id, card);
        if (card.basePlayerId) {
          const prev = basePlayerByResourceBaseId.get(card.basePlayerId);
          if (!prev || (card.cardType === 'STANDARD' && prev.cardType !== 'STANDARD')) {
            basePlayerByResourceBaseId.set(card.basePlayerId, card);
          }
        }
      }

      let meta = this.metaCache ?? this.createEmptyMeta();
      const needsMeta =
        Boolean(request.refreshMeta) ||
        Object.keys(meta.rarities).length === 0 ||
        Object.keys(meta.clubs).length === 0 ||
        Object.keys(meta.leagues).length === 0 ||
        Object.keys(meta.nations).length === 0;

      if (needsMeta) {
        const metaOutcome = await this.loadMetadataDictionaries({
          apiKey,
          meta,
          requestDelayMs,
          quotaSafetyBuffer,
          signal: controller.signal,
          onStep: (label, pct) => {
            emit({
              phase: 'LOADING_META',
              message: label,
              currentPage: this.config.lastDownloadedPage,
              totalPages: this.config.totalPages ?? 0,
              savedCards: mergedById.size,
              addedThisRun: 0,
              droppedBelow75: 0,
              rateLimitLimit: this.config.rateLimitLimit,
              rateLimitRemaining: this.config.rateLimitRemaining,
              percent: pct,
            });
          },
        });
        meta = metaOutcome.meta;
        this.metaCache = meta;
        this.writeMetaToDisk(meta);
        this.syncMetaSummaryIntoConfig();

        if (metaOutcome.pausedByQuota) {
          const saved = this.persistMergedDatabase(
            mergedById,
            ovrThresholds,
            priceThresholds,
            existingDb?.stats.minGoldOvr ?? HARD_MIN_OVR,
          );
          emit({
            phase: 'PAUSED_QUOTA',
            message: `Справочники сохранены; автопауза по суточному лимиту (осталось ${this.config.rateLimitRemaining ?? 0} запросов). Продолжите завтра!`,
            currentPage: this.config.lastDownloadedPage,
            totalPages: this.config.totalPages ?? 0,
            savedCards: saved.cards.length,
            addedThisRun: 0,
            droppedBelow75: saved.droppedBelow75,
            rateLimitLimit: this.config.rateLimitLimit,
            rateLimitRemaining: this.config.rateLimitRemaining,
            percent: 100,
          });
          return {
            ok: true,
            stopped: false,
            pausedByQuota: true,
            completedAllPages: false,
            cards: saved.cards,
            stats: saved.stats,
            addedCount: 0,
            droppedBelow75: saved.droppedBelow75,
            lastDownloadedPage: this.config.lastDownloadedPage,
            totalPages: this.config.totalPages ?? 0,
            config: this.getConfig(),
            savedPath: this.dbService.loadLocal()?.filePath ?? '',
          };
        }

        if (metaOutcome.stopped) {
          const saved = this.persistMergedDatabase(
            mergedById,
            ovrThresholds,
            priceThresholds,
            existingDb?.stats.minGoldOvr ?? HARD_MIN_OVR,
          );
          return {
            ok: true,
            stopped: true,
            pausedByQuota: false,
            completedAllPages: false,
            cards: saved.cards,
            stats: saved.stats,
            addedCount: 0,
            droppedBelow75: saved.droppedBelow75,
            lastDownloadedPage: this.config.lastDownloadedPage,
            totalPages: this.config.totalPages ?? 0,
            config: this.getConfig(),
            savedPath: this.dbService.loadLocal()?.filePath ?? '',
          };
        }

        if (metaOutcome.error) {
          emit({
            phase: 'ERROR',
            message: metaOutcome.error,
            currentPage: this.config.lastDownloadedPage,
            totalPages: this.config.totalPages ?? 0,
            savedCards: mergedById.size,
            addedThisRun: 0,
            droppedBelow75: 0,
            rateLimitLimit: this.config.rateLimitLimit,
            rateLimitRemaining: this.config.rateLimitRemaining,
            percent: 0,
          });
          return {
            ok: false,
            error: metaOutcome.error,
            config: this.getConfig(),
          };
        }
      }

      let page = request.restartFromPage1 ? 1 : Math.max(1, this.config.lastDownloadedPage + 1);
      let totalPages = this.config.totalPages ?? page;
      let lastCompletedPage = request.restartFromPage1 ? 0 : this.config.lastDownloadedPage;
      let addedThisRun = 0;
      let droppedBelow75 = 0;
      let pausedByQuota = false;
      let completedAllPages = false;
      const cardsNeedingBaseStatPatch: Array<{ id: string; raw: FutDbPlayerRaw }> = [];

      while (!this.stopRequested) {
        if (
          this.config.rateLimitRemaining !== null &&
          this.config.rateLimitRemaining < quotaSafetyBuffer
        ) {
          pausedByQuota = true;
          break;
        }

        const resp = await this.fetchJson<{
          pagination?: FutDbPagination;
          items?: FutDbPlayerRaw[] | null;
        }>(`/api/players?page=${page}`, apiKey, controller.signal);

        if (!resp.ok) {
          if (resp.isDailyLimit) {
            pausedByQuota = true;
            break;
          }
          if (resp.isMinuteLimit) {
            const waitSec = Math.min(65, Math.max(5, resp.retryAfterSeconds ?? 15));
            emit({
              phase: 'SYNCING_PLAYERS',
              message: `Минутный лимит FUT-DB (429): пауза ${waitSec} сек. перед страницей ${page}...`,
              currentPage: lastCompletedPage,
              totalPages,
              savedCards: mergedById.size,
              addedThisRun,
              droppedBelow75,
              rateLimitLimit: this.config.rateLimitLimit,
              rateLimitRemaining: this.config.rateLimitRemaining,
              percent:
                totalPages > 0 ? Math.min(95, Math.round((lastCompletedPage / totalPages) * 100)) : 10,
            });
            await sleepAbortable(waitSec * 1000, controller.signal);
            continue;
          }
          if (this.stopRequested) {
            break;
          }
          if (addedThisRun > 0) {
            this.persistMergedDatabase(
              mergedById,
              ovrThresholds,
              priceThresholds,
              existingDb?.stats.minGoldOvr ?? HARD_MIN_OVR,
            );
            this.saveConfig({ lastDownloadedPage: lastCompletedPage, totalPages });
          }
          emit({
            phase: 'ERROR',
            message: resp.error,
            currentPage: lastCompletedPage,
            totalPages,
            savedCards: mergedById.size,
            addedThisRun,
            droppedBelow75,
            rateLimitLimit: this.config.rateLimitLimit,
            rateLimitRemaining: this.config.rateLimitRemaining,
            percent: 0,
          });
          return {
            ok: false,
            error: resp.error,
            config: this.getConfig(),
          };
        }

        const items = Array.isArray(resp.data?.items) ? resp.data.items : [];
        if (resp.data?.pagination?.pageTotal && resp.data.pagination.pageTotal > 0) {
          totalPages = resp.data.pagination.pageTotal;
        }

        for (const rawPlayer of items) {
          const mapped = mapFutDbPlayerToDraftCard(rawPlayer, meta, {
            basePlayerByResourceBaseId,
            ovrThresholds,
            tierThresholds: priceThresholds,
          });
          if (!mapped) {
            droppedBelow75 += 1;
            continue;
          }

          const { card, usedStatFallback } = mapped;
          const isNew = !mergedById.has(card.id);
          mergedById.set(card.id, card);
          if (isNew) {
            addedThisRun += 1;
          }

          if (card.basePlayerId) {
            const existingBase = basePlayerByResourceBaseId.get(card.basePlayerId);
            if (
              !existingBase ||
              (card.cardType === 'STANDARD' && existingBase.cardType !== 'STANDARD')
            ) {
              basePlayerByResourceBaseId.set(card.basePlayerId, card);
            }
          }

          if (usedStatFallback) {
            cardsNeedingBaseStatPatch.push({ id: card.id, raw: rawPlayer });
          }
        }

        lastCompletedPage = page;
        this.saveConfig({
          lastDownloadedPage: lastCompletedPage,
          totalPages,
        });

        const percent =
          totalPages > 0 ? Math.min(95, Math.max(5, Math.round((page / totalPages) * 95))) : 50;

        emit({
          phase: 'SYNCING_PLAYERS',
          message: `FUT-DB.com: страница ${page}/${totalPages} · карт 75+ в базе: ${mergedById.size} (отброшено <75: ${droppedBelow75})`,
          currentPage: page,
          totalPages,
          savedCards: mergedById.size,
          addedThisRun,
          droppedBelow75,
          rateLimitLimit: this.config.rateLimitLimit,
          rateLimitRemaining: this.config.rateLimitRemaining,
          percent,
        });

        if (items.length === 0 || (totalPages > 0 && page >= totalPages)) {
          completedAllPages = true;
          break;
        }

        if (
          this.config.rateLimitRemaining !== null &&
          this.config.rateLimitRemaining < quotaSafetyBuffer
        ) {
          pausedByQuota = true;
          break;
        }

        if (page % 15 === 0) {
          this.persistMergedDatabase(
            mergedById,
            ovrThresholds,
            priceThresholds,
            existingDb?.stats.minGoldOvr ?? HARD_MIN_OVR,
          );
        }

        page += 1;
        await sleepAbortable(requestDelayMs, controller.signal);
      }

      for (const entry of cardsNeedingBaseStatPatch) {
        const current = mergedById.get(entry.id);
        if (!current || current.cardType !== 'STANDARD') continue;
        const baseCard = basePlayerByResourceBaseId.get(current.basePlayerId);
        if (!baseCard || baseCard.id === current.id || !baseCard.stats) continue;
        const recomputed = resolveFutDbFaceStats(
          entry.raw,
          current.ovr,
          current.positions[0] ?? 'ST',
          baseCard,
        );
        mergedById.set(entry.id, {
          ...current,
          stats: recomputed.stats,
        });
      }

      emit({
        phase: 'SAVING',
        message: `Сохранение ${mergedById.size} карт EA FC 27 (75+ OVR) в fc27_cards_db.json...`,
        currentPage: lastCompletedPage,
        totalPages,
        savedCards: mergedById.size,
        addedThisRun,
        droppedBelow75,
        rateLimitLimit: this.config.rateLimitLimit,
        rateLimitRemaining: this.config.rateLimitRemaining,
        percent: 98,
      });

      const saved = this.persistMergedDatabase(
        mergedById,
        ovrThresholds,
        priceThresholds,
        existingDb?.stats.minGoldOvr ?? HARD_MIN_OVR,
      );

      this.assetCache.registerCards(saved.cards);

      const updatedConfig = this.saveConfig({
        lastDownloadedPage: lastCompletedPage,
        totalPages,
        lastSyncAt: new Date().toISOString(),
      });

      const finalPhase: FutDbSyncProgress['phase'] = pausedByQuota
        ? 'PAUSED_QUOTA'
        : this.stopRequested
          ? 'STOPPED'
          : 'DONE';

      const finalMessage = pausedByQuota
        ? `Автопауза (осталось ${updatedConfig.rateLimitRemaining ?? 0} запросов < ${quotaSafetyBuffer}). Сохранено ${saved.cards.length} карт 75+ (стр. ${lastCompletedPage}/${totalPages}) — продолжите завтра!`
        : this.stopRequested
          ? `Остановлено и сохранено ${saved.cards.length} карт 75+ (стр. ${lastCompletedPage}/${totalPages}).`
          : `Синхронизация FUT-DB.com завершена! В базе ${saved.cards.length} карт 75+ OVR (отброшено <75: ${droppedBelow75 + saved.droppedBelow75}).`;

      emit({
        phase: finalPhase,
        message: finalMessage,
        currentPage: lastCompletedPage,
        totalPages,
        savedCards: saved.cards.length,
        addedThisRun,
        droppedBelow75: droppedBelow75 + saved.droppedBelow75,
        rateLimitLimit: updatedConfig.rateLimitLimit,
        rateLimitRemaining: updatedConfig.rateLimitRemaining,
        percent: completedAllPages
          ? 100
          : Math.min(99, Math.round((lastCompletedPage / Math.max(1, totalPages)) * 100)),
      });

      return {
        ok: true,
        stopped: this.stopRequested,
        pausedByQuota,
        completedAllPages,
        cards: saved.cards,
        stats: saved.stats,
        addedCount: addedThisRun,
        droppedBelow75: droppedBelow75 + saved.droppedBelow75,
        lastDownloadedPage: lastCompletedPage,
        totalPages,
        config: updatedConfig,
        savedPath: this.dbService.loadLocal()?.filePath ?? '',
      };
    } catch (error) {
      if (this.stopRequested) {
        const existing = this.dbService.loadLocal();
        return {
          ok: true,
          stopped: true,
          pausedByQuota: false,
          completedAllPages: false,
          cards: existing?.cards ?? [],
          stats: existing?.stats ?? {
            total: 0,
            totwCount: 0,
            promoCount: 0,
            iconCount: 0,
            heroCount: 0,
            goldCount: 0,
            updatedAt: null,
            sourceLabel: 'FUT-DB.com (EA FC 27 · 75+ OVR)',
            minGoldOvr: HARD_MIN_OVR,
          },
          addedCount: 0,
          droppedBelow75: 0,
          lastDownloadedPage: this.config.lastDownloadedPage,
          totalPages: this.config.totalPages ?? 0,
          config: this.getConfig(),
          savedPath: existing?.filePath ?? '',
        };
      }

      const msg =
        error instanceof Error
          ? `Ошибка синхронизации FUT-DB.com: ${error.message}`
          : 'Неизвестная ошибка синхронизации FUT-DB.com.';
      emit({
        phase: 'ERROR',
        message: msg,
        currentPage: this.config.lastDownloadedPage,
        totalPages: this.config.totalPages ?? 0,
        savedCards: 0,
        addedThisRun: 0,
        droppedBelow75: 0,
        rateLimitLimit: this.config.rateLimitLimit,
        rateLimitRemaining: this.config.rateLimitRemaining,
        percent: 0,
      });
      return {
        ok: false,
        error: msg,
        config: this.getConfig(),
      };
    } finally {
      this.activeAbortController = null;
      this.stopRequested = false;
    }
  }

  private persistMergedDatabase(
    mergedById: Map<string, DraftCard>,
    ovrThresholds: OvrTierThresholds,
    priceThresholds: TierPriceThresholds,
    minGoldOvr: number,
  ) {
    const sorted = Array.from(mergedById.values()).sort(
      (a, b) => b.ovr - a.ovr || b.tierCost - a.tierCost,
    );
    return this.dbService.saveLocal({
      cards: sorted,
      sourceLabel: 'FUT-DB.com API v27 (EA FC 27 · 75+ OVR)',
      minGoldOvr,
      tierThresholds: priceThresholds,
      ovrThresholds,
    });
  }

  private async loadMetadataDictionaries(params: {
    apiKey: string;
    meta: FutDbMetaDictionaries;
    requestDelayMs: number;
    quotaSafetyBuffer: number;
    signal: AbortSignal;
    onStep: (message: string, percent: number) => void;
  }): Promise<{
    meta: FutDbMetaDictionaries;
    pausedByQuota: boolean;
    stopped: boolean;
    error?: string;
  }> {
    const sections: Array<{
      key: 'rarities' | 'nations' | 'leagues' | 'clubs';
      endpoint: string;
      label: string;
      basePercent: number;
    }> = [
      { key: 'rarities', endpoint: '/api/rarities', label: 'редкостей', basePercent: 2 },
      { key: 'nations', endpoint: '/api/nations', label: 'наций', basePercent: 4 },
      { key: 'leagues', endpoint: '/api/leagues', label: 'лиг', basePercent: 6 },
      { key: 'clubs', endpoint: '/api/clubs', label: 'клубов', basePercent: 8 },
    ];

    const meta: FutDbMetaDictionaries = {
      updatedAt: params.meta.updatedAt,
      clubs: { ...params.meta.clubs },
      leagues: { ...params.meta.leagues },
      nations: { ...params.meta.nations },
      rarities: { ...params.meta.rarities },
    };

    for (const sec of sections) {
      let page = 1;
      let pageTotal = 1;

      while (page <= pageTotal) {
        if (this.stopRequested) {
          return { meta, pausedByQuota: false, stopped: true };
        }
        if (
          this.config.rateLimitRemaining !== null &&
          this.config.rateLimitRemaining < params.quotaSafetyBuffer
        ) {
          return { meta, pausedByQuota: true, stopped: false };
        }

        params.onStep(
          `Загрузка справочника ${sec.label} FUT-DB.com (стр. ${page}/${pageTotal})...`,
          sec.basePercent,
        );

        const resp = await this.fetchJson<{
          pagination?: FutDbPagination;
          items?: Array<{ id: number; name?: string | null }> | null;
        }>(`${sec.endpoint}?page=${page}`, params.apiKey, params.signal);

        if (!resp.ok) {
          if (resp.isDailyLimit) {
            return { meta, pausedByQuota: true, stopped: false };
          }
          if (resp.isMinuteLimit) {
            const waitSec = Math.min(65, Math.max(5, resp.retryAfterSeconds ?? 15));
            await sleepAbortable(waitSec * 1000, params.signal);
            continue;
          }
          if (this.stopRequested) {
            return { meta, pausedByQuota: false, stopped: true };
          }
          return { meta, pausedByQuota: false, stopped: false, error: resp.error };
        }

        const items = Array.isArray(resp.data?.items) ? resp.data.items : [];
        for (const item of items) {
          if (item && item.id !== undefined && item.id !== null) {
            const cleanName = (item.name ?? '').trim();
            if (cleanName) {
              meta[sec.key][String(item.id)] = cleanName;
            }
          }
        }

        pageTotal = resp.data?.pagination?.pageTotal ?? 1;
        if (items.length === 0 || page >= pageTotal) {
          break;
        }
        page += 1;
        await sleepAbortable(params.requestDelayMs, params.signal);
      }

      meta.updatedAt = new Date().toISOString();
      this.writeMetaToDisk(meta);
    }

    return { meta, pausedByQuota: false, stopped: false };
  }

  private async fetchJson<T>(
    apiPath: string,
    apiKey: string,
    signal?: AbortSignal,
  ): Promise<
    | { ok: true; status: number; data: T }
    | {
        ok: false;
        status: number;
        error: string;
        isDailyLimit?: boolean;
        isMinuteLimit?: boolean;
        retryAfterSeconds?: number | null;
      }
  > {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    const onOuterAbort = () => controller.abort();
    signal?.addEventListener('abort', onOuterAbort, { once: true });

    try {
      const resp = await this.fetchImpl(`${FUTDB_API_BASE_URL}${apiPath}`, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          'X-AUTH-TOKEN': apiKey,
          Accept: 'application/json',
          'User-Agent': BROWSER_USER_AGENT,
        },
      });

      const rate = parseFutDbRateLimitHeaders(resp.headers);
      if (rate.limit !== null || rate.remaining !== null) {
        this.updateQuotaState(rate.limit, rate.remaining);
      }

      const rawText = await resp.text();
      let parsed: Record<string, unknown> | null = null;
      try {
        parsed = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
      } catch {
        parsed = null;
      }

      if (resp.ok) {
        return { ok: true, status: resp.status, data: (parsed ?? {}) as T };
      }

      const apiErrorCode = String(parsed?.error ?? '').toLowerCase();
      const apiMessage = String(parsed?.message ?? '').trim();

      if (resp.status === 401 || resp.status === 403) {
        return {
          ok: false,
          status: resp.status,
          error:
            apiMessage ||
            'Неверный API-ключ FUT-DB.com (HTTP 401/403). Проверьте X-AUTH-TOKEN в личном кабинете fut-db.com.',
        };
      }

      if (resp.status === 402) {
        return {
          ok: false,
          status: resp.status,
          error: apiMessage || 'Эндпоинт требует платный тариф FUT-DB (HTTP 402).',
        };
      }

      if (resp.status === 429) {
        const isDaily =
          apiErrorCode === 'rate_limit_daily' ||
          (rate.remaining !== null && rate.remaining <= 0);
        return {
          ok: false,
          status: 429,
          error:
            apiMessage ||
            (isDaily
              ? 'Исчерпан дневной лимит бесплатных запросов FUT-DB.com (HTTP 429).'
              : 'Превышен минутный лимит запросов FUT-DB.com (HTTP 429).'),
          isDailyLimit: isDaily,
          isMinuteLimit: !isDaily,
          retryAfterSeconds: rate.retryAfterSeconds,
        };
      }

      return {
        ok: false,
        status: resp.status,
        error: apiMessage || `FUT-DB.com вернул ошибку HTTP ${resp.status}.`,
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  private updateQuotaState(limit: number | null, remaining: number | null): void {
    let changed = false;
    if (limit !== null && limit !== this.config.rateLimitLimit) {
      this.config.rateLimitLimit = limit;
      changed = true;
    }
    if (remaining !== null && remaining !== this.config.rateLimitRemaining) {
      this.config.rateLimitRemaining = remaining;
      changed = true;
    }
    if (changed) {
      this.config.rateLimitUpdatedAt = new Date().toISOString();
      this.writeConfigToDisk();
      this.onConfigUpdated?.(this.getConfig());
    }
  }

  private createEmptyMeta(): FutDbMetaDictionaries {
    return {
      updatedAt: null,
      clubs: {},
      leagues: {},
      nations: {},
      rarities: {},
    };
  }

  private readMetaFromDisk(): FutDbMetaDictionaries | null {
    try {
      if (!fs.existsSync(this.paths.metaPath)) return null;
      const raw = fs.readFileSync(this.paths.metaPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<FutDbMetaDictionaries>;
      return {
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        clubs: parsed.clubs && typeof parsed.clubs === 'object' ? parsed.clubs : {},
        leagues: parsed.leagues && typeof parsed.leagues === 'object' ? parsed.leagues : {},
        nations: parsed.nations && typeof parsed.nations === 'object' ? parsed.nations : {},
        rarities: parsed.rarities && typeof parsed.rarities === 'object' ? parsed.rarities : {},
      };
    } catch {
      return null;
    }
  }

  private writeMetaToDisk(meta: FutDbMetaDictionaries): void {
    try {
      fs.mkdirSync(path.dirname(this.paths.metaPath), { recursive: true });
      fs.writeFileSync(this.paths.metaPath, JSON.stringify(meta), 'utf8');
    } catch {
      // Игнорируем ошибку записи метаданных
    }
  }

  private syncMetaSummaryIntoConfig(): void {
    const m = this.metaCache;
    if (!m) {
      this.config.metaLoaded = false;
      this.config.metaCounts = { clubs: 0, leagues: 0, nations: 0, rarities: 0 };
      return;
    }
    const counts = {
      clubs: Object.keys(m.clubs).length,
      leagues: Object.keys(m.leagues).length,
      nations: Object.keys(m.nations).length,
      rarities: Object.keys(m.rarities).length,
    };
    this.config.metaCounts = counts;
    this.config.metaLoaded =
      counts.clubs > 0 && counts.leagues > 0 && counts.nations > 0 && counts.rarities > 0;
  }

  private readConfigFromDisk(): FutDbConfig {
    try {
      if (!fs.existsSync(this.paths.configPath)) {
        return { ...DEFAULT_FUTDB_CONFIG };
      }
      const raw = fs.readFileSync(this.paths.configPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<FutDbConfig>;
      return {
        ...DEFAULT_FUTDB_CONFIG,
        ...parsed,
        apiKey: typeof parsed.apiKey === 'string' ? parsed.apiKey.trim() : '',
        requestDelayMs: Math.max(
          50,
          Math.min(5000, Math.round(Number(parsed.requestDelayMs ?? 250))),
        ),
        quotaSafetyBuffer: Math.max(
          MIN_QUOTA_SAFETY_BUFFER,
          Math.min(500, Math.round(Number(parsed.quotaSafetyBuffer ?? MIN_QUOTA_SAFETY_BUFFER))),
        ),
        lastDownloadedPage: Math.max(0, Math.round(Number(parsed.lastDownloadedPage ?? 0))),
      };
    } catch {
      return { ...DEFAULT_FUTDB_CONFIG };
    }
  }

  private writeConfigToDisk(): void {
    try {
      fs.mkdirSync(path.dirname(this.paths.configPath), { recursive: true });
      fs.writeFileSync(this.paths.configPath, JSON.stringify(this.config, null, 2), 'utf8');
    } catch {
      // Игнорируем ошибку записи локального конфига
    }
  }
}
