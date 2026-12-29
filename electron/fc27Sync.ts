import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_OVR_TIER_THRESHOLDS,
  DEFAULT_TIER_THRESHOLDS,
  assignTierCost,
  buildFutDbAssetProxyUrl,
  buildLazyCardImageUrl,
  computeCardsDatabaseStats,
  enforceHardMinOvr75,
  estimateFaceStats,
  migrateEaCardPortrait,
  normalizeNationName,
  normalizeOvrTierThresholds,
  normalizePosition,
  normalizeTierThresholds,
  recalculateDatabaseTiers,
  resolveCardShellId,
  resolveEaFc27PortraitUrl,
} from '../shared/tierEngine';
import { isForbiddenLegacyCard } from '../shared/validateCardsDb';
import { getOfficialLeagueBadgeUrl, migrateLeagueBadge } from '../shared/leagueBadges';
import { completeSpecialCardDetails } from '../shared/specialCardDetails';
import {
  applyPositionalGgrCache,
  getDefaultPositionalGgrCachePaths,
  loadPositionalGgrCache,
} from './positionalGgrCache';
import {
  HARD_MIN_OVR,
  type CardFaceStats,
  type CardsDatabaseStats,
  type DraftCard,
  type Fc27CardsDatabaseFile,
  type Fc27SyncProgress,
  type Fc27SyncRequest,
  type Fc27SyncResponse,
  type OvrTierThresholds,
  type Position,
  type TierPriceThresholds,
} from '../shared/types';

/** Официальная страница рейтингов EA SPORTS FC 27 (источник актуального buildId и JSON-объектов игроков) */
export const EA_FC27_RATINGS_PAGE_URL = 'https://www.ea.com/games/ea-sports-fc/ratings';

const OFFICIAL_FC27_SOURCE_LABEL = 'EA SPORTS FC 27 Official Ratings API (75+ OVR)';
const ESTIMATED_GOLD_75_ROWS = 2555;
const PAGE_SIZE = 100;
const MAX_PAGES = 35;

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface Fc27DbPaths {
  /** Основной путь сохранения fc27_cards_db.json на диск */
  savePath: string;
  /** Приоритетный список путей поиска существующей базы (от пользовательской к встроенной) */
  searchPaths: Array<{ filePath: string; writable: boolean; fallbackLabel: string }>;
}

export interface LoadedFc27Db {
  cards: DraftCard[];
  stats: CardsDatabaseStats;
  tierThresholds: TierPriceThresholds;
  ovrThresholds: OvrTierThresholds;
  droppedBelow75: number;
  filePath: string;
}

export interface LoadedFc27DbWithDiagnostics {
  loaded: LoadedFc27Db | null;
  diagnostics: string[];
}

/** Структура одного официального JSON-объекта игрока с EA.com FC 27 Ratings */
export interface EaOfficialPlayerItem {
  id: number;
  overallRating: number;
  firstName?: string | null;
  lastName?: string | null;
  commonName?: string | null;
  leagueName?: string | null;
  league?: { imageUrl?: string | null } | null;
  avatarUrl?: string | null;
  position?: {
    id?: string | number;
    shortLabel?: string | null;
    label?: string | null;
  } | null;
  alternatePositions?: Array<{
    id?: string | number;
    shortLabel?: string | null;
    label?: string | null;
  }> | null;
  team?: {
    id?: number | string | null;
    label?: string | null;
    imageUrl?: string | null;
  } | null;
  nationality?: {
    id?: number | string | null;
    label?: string | null;
    imageUrl?: string | null;
  } | null;
  stats?: Record<string, { value?: number | null } | number | null | undefined> | null;
}

function slugify(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'unknown';
}

function readEaStatValue(
  statsObj: EaOfficialPlayerItem['stats'],
  key: string,
  fallback: number,
): number {
  if (!statsObj || typeof statsObj !== 'object') return fallback;
  const entry = statsObj[key];
  const raw =
    typeof entry === 'number'
      ? entry
      : entry && typeof entry === 'object'
        ? entry.value
        : undefined;
  const num = Math.round(Number(raw));
  return Number.isFinite(num) && num > 0 ? Math.max(20, Math.min(99, num)) : fallback;
}

function normalizeHttpUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return undefined;
}

/**
 * Преобразует ОДИН официальный JSON-объект игрока EA SPORTS FC 27 в `DraftCard`.
 * Строго берёт портрет (`avatarUrl`), клуб (`team.id` / `team.label` / `team.imageUrl`),
 * нацию (`nationality.id` / `nationality.label` / `nationality.imageUrl`) и 6 статов
 * из одного и того же JSON-объекта — без склейки со сторонними словарями и без матчинга по фамилии.
 */
export function mapEaOfficialPlayerToDraftCard(
  item: EaOfficialPlayerItem,
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
  ovrThresholds: OvrTierThresholds = DEFAULT_OVR_TIER_THRESHOLDS,
): DraftCard | null {
  if (!item || typeof item !== 'object') return null;

  const ovr = Math.round(Number(item.overallRating));
  if (!Number.isFinite(ovr) || ovr < HARD_MIN_OVR) {
    return null;
  }

  const numericId = Math.round(Number(item.id));
  if (!Number.isFinite(numericId) || numericId <= 0) {
    return null;
  }
  const eaId = String(numericId);

  const common = (item.commonName ?? '').trim();
  const first = (item.firstName ?? '').trim();
  const last = (item.lastName ?? '').trim();
  const name = common || `${first} ${last}`.trim();
  if (!name) return null;

  const positions: Position[] = [];
  const primary = normalizePosition(item.position?.shortLabel ?? item.position?.label);
  if (primary) positions.push(primary);
  if (Array.isArray(item.alternatePositions)) {
    for (const alt of item.alternatePositions) {
      const parsed = normalizePosition(alt?.shortLabel ?? alt?.label);
      if (parsed && !positions.includes(parsed)) {
        positions.push(parsed);
      }
    }
  }
  if (positions.length === 0) {
    positions.push('CM');
  }

  const primaryPos = positions[0]!;
  const clampedOvr = Math.min(99, ovr);
  const fallbackStats = estimateFaceStats(clampedOvr, primaryPos);

  const stats: CardFaceStats =
    primaryPos === 'GK'
      ? {
          pac: readEaStatValue(item.stats, 'gkDiving', fallbackStats.pac), // DIV
          sho: readEaStatValue(item.stats, 'gkHandling', fallbackStats.sho), // HAN
          pas: readEaStatValue(item.stats, 'gkKicking', fallbackStats.pas), // KIC
          dri: readEaStatValue(item.stats, 'gkReflexes', fallbackStats.dri), // REF
          def: readEaStatValue(
            item.stats,
            'pac',
            readEaStatValue(item.stats, 'sprintSpeed', fallbackStats.def),
          ), // SPD
          phy: readEaStatValue(item.stats, 'gkPositioning', fallbackStats.phy), // POS
        }
      : {
          pac: readEaStatValue(item.stats, 'pac', fallbackStats.pac),
          sho: readEaStatValue(item.stats, 'sho', fallbackStats.sho),
          pas: readEaStatValue(item.stats, 'pas', fallbackStats.pas),
          dri: readEaStatValue(item.stats, 'dri', fallbackStats.dri),
          def: readEaStatValue(item.stats, 'def', fallbackStats.def),
          phy: readEaStatValue(item.stats, 'phy', fallbackStats.phy),
        };

  const clubName = (item.team?.label ?? '').trim() || 'Unknown Club';
  const rawTeamId = Number(item.team?.id);
  const teamId = Number.isFinite(rawTeamId) && rawTeamId > 0 ? Math.round(rawTeamId) : undefined;
  const clubSourceImageUrl = normalizeHttpUrl(item.team?.imageUrl);

  const leagueName = (item.leagueName ?? '').trim() || 'Unknown League';

  const nationName = normalizeNationName((item.nationality?.label ?? '').trim() || 'World');
  const rawNationId = Number(item.nationality?.id);
  const nationIdNum =
    Number.isFinite(rawNationId) && rawNationId > 0 ? Math.round(rawNationId) : undefined;
  const nationSourceImageUrl = normalizeHttpUrl(item.nationality?.imageUrl);

  const avatarUrl = normalizeHttpUrl(item.avatarUrl);
  const rarityName = clampedOvr >= 80 ? 'Gold Rare' : 'Gold Common';

  return migrateLeagueBadge({
    id: eaId,
    basePlayerId: eaId,
    name,
    ovr: clampedOvr,
    positions,
    clubId: teamId ? String(teamId) : slugify(clubName),
    clubName,
    leagueId: slugify(leagueName),
    leagueName,
    leagueSourceImageUrl: getOfficialLeagueBadgeUrl(normalizeHttpUrl(item.league?.imageUrl)),
    nationId: nationIdNum ? String(nationIdNum) : slugify(nationName),
    nationName,
    cardType: 'STANDARD',
    rarityName,
    cardShell: resolveCardShellId({ cardType: 'STANDARD', ovr: clampedOvr }),
    stats,
    futdbClubId: teamId,
    futdbNationId: nationIdNum,
    clubImageUrl: teamId && clubSourceImageUrl ? buildFutDbAssetProxyUrl('club', teamId) : undefined,
    clubSourceImageUrl,
    nationImageUrl:
      nationIdNum && nationSourceImageUrl
        ? buildFutDbAssetProxyUrl('nation', nationIdNum)
        : undefined,
    nationSourceImageUrl,
    tierCost: assignTierCost(clampedOvr, 'STANDARD', 0, thresholds, ovrThresholds),
    coinPrice: 0,
    imageUrl: avatarUrl ? buildLazyCardImageUrl(eaId) : undefined,
    sourceImageUrl: avatarUrl ? resolveEaFc27PortraitUrl(avatarUrl) : undefined,
    imageKind: avatarUrl ? 'PORTRAIT' : undefined,
  });
}

/**
 * Аккуратно нормализует существующие записи при загрузке файла с диска:
 * - НЕ подставляет выдуманные URL фото и НЕ склеивает клубы по сторонним словарям;
 * - нормализует Holland -> Netherlands / Czech Republic -> Czechia и щит/статы при их отсутствии.
 */
function sanitizeLoadedCard(card: DraftCard): { card: DraftCard; mutated: boolean } {
  let next = migrateLeagueBadge(migrateEaCardPortrait(card));
  let mutated = next !== card;

  const normalizedNation = normalizeNationName(next.nationName);
  if (normalizedNation !== next.nationName) {
    next = {
      ...next,
      nationName: normalizedNation,
    };
    mutated = true;
  }

  if (
    !next.imageKind &&
    (next.imageUrl?.startsWith('/api/card-image/') ||
      next.imageUrl?.startsWith('/api/futdb/player-image/'))
  ) {
    next = { ...next, imageKind: 'PORTRAIT' };
    mutated = true;
  }

  const expectedShell = resolveCardShellId(next);
  if (!next.cardShell) {
    next = { ...next, cardShell: expectedShell };
    mutated = true;
  }

  if (!next.stats && next.cardType === 'STANDARD') {
    next = { ...next, stats: estimateFaceStats(next.ovr, next.positions[0] ?? 'ST') };
    mutated = true;
  }

  if (!next.rarityName) {
    next = {
      ...next,
      rarityName:
        next.promoName ??
        (next.cardType === 'STANDARD'
          ? next.ovr >= 80
            ? 'Gold Rare'
            : 'Gold Common'
          : next.cardType),
    };
    mutated = true;
  }

  return { card: next, mutated };
}

function readUtf8FileWithLockRetry(filePath: string): string {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return fs.readFileSync(filePath, 'utf8');
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      const isTransientLock = code === 'EBUSY' || code === 'EPERM' || code === 'EACCES';
      if (!isTransientLock || attempt === 1) {
        throw err;
      }
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
      } catch {
        // Игнорируем в средах без SharedArrayBuffer
      }
    }
  }
  return fs.readFileSync(filePath, 'utf8');
}

/**
 * Читает локальную базу `fc27_cards_db.json` и возвращает подробную диагностику по всем проверенным путям.
 * Автоматически отсеивает:
 * - любые карты с рейтингом ниже 75 OVR;
 * - любые удалённые из FC 27 карты (например, Лев Яшин) и устаревшие синтетические заглушки (`*_WW_*`, `*_TS_*`, `*_FC27_ICON_*` и т.д.).
 * Если пользовательская база осталась от старой версии (`version < 5`) без официальных `clubSourceImageUrl`/`nationSourceImageUrl`,
 * приоритетно подгружает свежую встроенную базу `version: 5` (сохраняя только реальные пользовательские спецкарты, если они были импортированы).
 */
export function loadLocalFc27DatabaseWithDiagnostics(
  paths: Fc27DbPaths,
): LoadedFc27DbWithDiagnostics {
  let bestFallbackLegacy: LoadedFc27Db | null = null;
  const diagnostics: string[] = [];
  const seenPaths = new Set<string>();

  for (const candidate of paths.searchPaths) {
    const normalizedKey = path.resolve(candidate.filePath).toLowerCase();
    if (seenPaths.has(normalizedKey)) continue;
    seenPaths.add(normalizedKey);

    try {
      if (!fs.existsSync(candidate.filePath)) {
        diagnostics.push(`missing:${candidate.filePath}`);
        continue;
      }
      const raw = readUtf8FileWithLockRetry(candidate.filePath);
      const parsed = JSON.parse(raw) as Partial<Fc27CardsDatabaseFile> | DraftCard[];

      const rawCards = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.cards)
          ? parsed.cards
          : [];

      const { cards: clean75, droppedBelow75 } = enforceHardMinOvr75(rawCards);
      if (clean75.length === 0) {
        diagnostics.push(`empty75:${candidate.filePath}(raw=${rawCards.length})`);
        continue;
      }

      const withoutForbidden = clean75.filter((c) => !isForbiddenLegacyCard(c));
      const droppedForbidden = clean75.length - withoutForbidden.length;
      if (withoutForbidden.length === 0) {
        diagnostics.push(`allForbidden:${candidate.filePath}(clean75=${clean75.length})`);
        continue;
      }

      let mutatedAny = droppedBelow75 > 0 || droppedForbidden > 0;
      const upgradedCards = withoutForbidden.map((c) => {
        const detailed = completeSpecialCardDetails(c);
        const res = sanitizeLoadedCard(detailed);
        if (res.mutated || detailed !== c) mutatedAny = true;
        return res.card;
      });

      const meta = Array.isArray(parsed) ? null : parsed;
      const version = Number(meta?.version ?? 0);
      const tierThresholds = normalizeTierThresholds(meta?.tierThresholds);
      const ovrThresholds = normalizeOvrTierThresholds(meta?.ovrThresholds);
      const minGoldOvr = Math.max(
        HARD_MIN_OVR,
        Math.min(88, Math.round(Number(meta?.minGoldOvr ?? HARD_MIN_OVR))),
      );
      const sourceLabel = meta?.sourceLabel || candidate.fallbackLabel;
      const updatedAt = meta?.updatedAt ?? null;

      const stats = computeCardsDatabaseStats(upgradedCards, {
        updatedAt,
        sourceLabel,
        minGoldOvr,
      });

      const loadedResult: LoadedFc27Db = {
        cards: upgradedCards,
        stats,
        tierThresholds,
        ovrThresholds,
        droppedBelow75,
        filePath: candidate.filePath,
      };

      // Если это старый файл v<=4 (до перехода на официальный EA FC 27 JSON с team.imageUrl) —
      // сначала проверим, нет ли в searchPaths свежей встроенной базы v5!
      const hasOfficialEmblemUrls = upgradedCards.some(
        (c) => Boolean(c.clubSourceImageUrl) && Boolean(c.nationSourceImageUrl),
      );
      const isFreshV5OrFutDb = version >= 5 || hasOfficialEmblemUrls || sourceLabel.includes('FUT-DB');

      if (!isFreshV5OrFutDb && !bestFallbackLegacy) {
        bestFallbackLegacy = loadedResult;
        diagnostics.push(`legacyV${version}:${candidate.filePath}(cards=${upgradedCards.length})`);
        // Очистим старый файл от удалённых/синтетических карт на всякий случай
        if (mutatedAny && candidate.writable) {
          try {
            const cleanedLegacy: Fc27CardsDatabaseFile = {
              version: 4,
              game: 'EA_FC_27',
              hardMinOvr: 75,
              minGoldOvr,
              updatedAt: updatedAt ?? new Date().toISOString(),
              sourceLabel,
              tierThresholds,
              ovrThresholds,
              cards: upgradedCards,
            };
            fs.writeFileSync(candidate.filePath, JSON.stringify(cleanedLegacy), 'utf8');
          } catch {
            // Игнорируем read-only
          }
        }
        continue;
      }

      if (mutatedAny && candidate.writable) {
        try {
          const cleanedPayload: Fc27CardsDatabaseFile = {
            ...meta,
            version: 5,
            game: 'EA_FC_27',
            hardMinOvr: 75,
            minGoldOvr,
            updatedAt: updatedAt ?? new Date().toISOString(),
            sourceLabel,
            tierThresholds,
            ovrThresholds,
            cards: upgradedCards,
          };
          fs.writeFileSync(candidate.filePath, JSON.stringify(cleanedPayload), 'utf8');
        } catch {
          // Игнорируем ошибку перезаписи (например, read-only каталог)
        }
      }

      diagnostics.push(
        `loaded:${candidate.filePath}(cards=${upgradedCards.length},icons=${stats.iconCount},heroes=${stats.heroCount},v=${version})`,
      );
      return { loaded: loadedResult, diagnostics };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException | null)?.code;
      const msg = err instanceof Error ? err.message : String(err);
      diagnostics.push(`error:${candidate.filePath}(${code || msg.slice(0, 80)})`);
    }
  }

  return { loaded: bestFallbackLegacy, diagnostics };
}

export function loadLocalFc27Database(paths: Fc27DbPaths): LoadedFc27Db | null {
  return loadLocalFc27DatabaseWithDiagnostics(paths).loaded;
}

/** Сохраняет базу EA FC 27 в `fc27_cards_db.json` со строгой гарантией отсутствия карт < 75 OVR и запрещённых заглушек */
export function saveLocalFc27Database(
  savePath: string,
  input: {
    cards: readonly DraftCard[];
    sourceLabel: string;
    minGoldOvr?: number;
    tierThresholds?: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
  },
): {
  cards: DraftCard[];
  stats: CardsDatabaseStats;
  droppedBelow75: number;
  tierThresholds: TierPriceThresholds;
  ovrThresholds: OvrTierThresholds;
} {
  const { cards: clean75, droppedBelow75 } = enforceHardMinOvr75(input.cards);
  const allowedCards = clean75.filter((c) => !isForbiddenLegacyCard(c));
  const sanitizedCards = allowedCards.map((c) =>
    sanitizeLoadedCard(completeSpecialCardDetails(c)).card,
  );
  const positionalCache = loadPositionalGgrCache(getDefaultPositionalGgrCachePaths(savePath));
  const cleanCards =
    positionalCache.size > 0
      ? applyPositionalGgrCache(sanitizedCards, positionalCache)
      : sanitizedCards;
  const tierThresholds = normalizeTierThresholds(input.tierThresholds);
  const ovrThresholds = normalizeOvrTierThresholds(input.ovrThresholds);
  const minGoldOvr = Math.max(
    HARD_MIN_OVR,
    Math.min(88, Math.round(input.minGoldOvr ?? HARD_MIN_OVR)),
  );
  const updatedAt = new Date().toISOString();

  const payload: Fc27CardsDatabaseFile = {
    version: 5,
    game: 'EA_FC_27',
    hardMinOvr: 75,
    minGoldOvr,
    updatedAt,
    sourceLabel: input.sourceLabel,
    tierThresholds,
    ovrThresholds,
    cards: cleanCards,
  };

  fs.mkdirSync(path.dirname(savePath), { recursive: true });
  fs.writeFileSync(savePath, JSON.stringify(payload), 'utf8');

  const stats = computeCardsDatabaseStats(cleanCards, {
    updatedAt,
    sourceLabel: input.sourceLabel,
    minGoldOvr,
  });

  return { cards: cleanCards, stats, droppedBelow75, tierThresholds, ovrThresholds };
}

/**
 * Встроенный синхронизатор официальной базы EA SPORTS FC 27 (строго 75+ OVR, без бронзы и серебра):
 * - загружает игроков постранично напрямую с официального EA.com Ratings JSON (единый источник правды:
 *   avatarUrl, team.id/team.label/team.imageUrl, nationality.id/nationality.label/nationality.imageUrl и 6 статов);
 * - останавливается мгновенно при достижении порога `minGoldOvr` (обычно 26 страниц ~ 2 555 карт);
 * - НЕ добавляет никаких синтетических промо-карт, выдуманных ID и удалённых легенд;
 * - сохраняет ранее реально импортированные пользователем спецкарты (например, из FUT-DB.com или JSON-файла).
 */
export class Fc27DatabaseSyncService {
  private readonly paths: Fc27DbPaths;
  private readonly fetchImpl: typeof fetch;
  private activeAbortController: AbortController | null = null;
  private stopRequested = false;
  private memoryCache: LoadedFc27Db | null = null;
  private memoryCacheLoaded = false;
  private lastLoadDiagnostics: string[] = [];

  constructor(paths: Fc27DbPaths, fetchImpl: typeof fetch = fetch) {
    this.paths = paths;
    this.fetchImpl = fetchImpl;
  }

  public stop(): boolean {
    if (!this.activeAbortController) {
      return false;
    }
    this.stopRequested = true;
    this.activeAbortController.abort();
    return true;
  }

  public get databasePath(): string {
    return this.paths.savePath;
  }

  public getLastLoadDiagnostics(): string[] {
    return [...this.lastLoadDiagnostics];
  }

  public warmUp(): LoadedFc27Db | null {
    return this.loadLocal();
  }

  public loadLocal(forceReload = false): LoadedFc27Db | null {
    if (this.memoryCacheLoaded && this.memoryCache && !forceReload) {
      return this.memoryCache;
    }
    const { loaded, diagnostics } = loadLocalFc27DatabaseWithDiagnostics(this.paths);
    this.lastLoadDiagnostics = diagnostics;
    this.memoryCache = loaded;
    // Никогда не кешируем null навсегда: при временной блокировке файла следующий вызов перечитает базу с диска
    this.memoryCacheLoaded = Boolean(loaded);
    return this.memoryCache;
  }

  public saveLocal(input: {
    cards: readonly DraftCard[];
    sourceLabel: string;
    minGoldOvr?: number;
    tierThresholds?: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
  }) {
    const saved = saveLocalFc27Database(this.paths.savePath, input);
    this.memoryCache = {
      cards: saved.cards,
      stats: saved.stats,
      tierThresholds: saved.tierThresholds,
      ovrThresholds: saved.ovrThresholds,
      droppedBelow75: saved.droppedBelow75,
      filePath: this.paths.savePath,
    };
    this.memoryCacheLoaded = true;
    return saved;
  }

  public recalculateTiers(input: {
    cards: readonly DraftCard[];
    tierThresholds: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
    sourceLabel?: string;
    minGoldOvr?: number;
  }) {
    const existing = this.loadLocal();
    const thresholds = normalizeTierThresholds(input.tierThresholds);
    const ovrThresholds = normalizeOvrTierThresholds(
      input.ovrThresholds ?? existing?.ovrThresholds ?? DEFAULT_OVR_TIER_THRESHOLDS,
    );
    const { cards: recalculated, droppedBelow75 } = recalculateDatabaseTiers(
      input.cards,
      thresholds,
      ovrThresholds,
    );
    const saved = this.saveLocal({
      cards: recalculated,
      sourceLabel: input.sourceLabel ?? existing?.stats.sourceLabel ?? OFFICIAL_FC27_SOURCE_LABEL,
      minGoldOvr: input.minGoldOvr ?? existing?.stats.minGoldOvr ?? HARD_MIN_OVR,
      tierThresholds: thresholds,
      ovrThresholds,
    });
    return {
      cards: saved.cards,
      stats: saved.stats,
      droppedBelow75: droppedBelow75 + saved.droppedBelow75,
      tierThresholds: saved.tierThresholds,
      ovrThresholds: saved.ovrThresholds,
    };
  }

  private async resolveEaRatingsSession(signal: AbortSignal): Promise<{
    buildId: string;
    firstPageItems: EaOfficialPlayerItem[];
    totalItems: number;
  }> {
    const resp = await this.fetchImpl(EA_FC27_RATINGS_PAGE_URL, {
      signal,
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      },
    });
    if (!resp.ok) {
      throw new Error(`Официальная страница EA FC 27 Ratings вернула статус HTTP ${resp.status}`);
    }
    const html = await resp.text();
    const nextDataMatch = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!nextDataMatch?.[1]) {
      throw new Error('Не удалось извлечь официальный JSON EA SPORTS FC 27 со страницы рейтингов.');
    }

    const nextData = JSON.parse(nextDataMatch[1]) as {
      buildId?: string;
      props?: {
        pageProps?: {
          ratingDetails?: {
            totalItems?: number;
            items?: EaOfficialPlayerItem[];
          };
        };
      };
    };

    const buildId = String(nextData.buildId ?? '').trim();
    const ratingDetails = nextData.props?.pageProps?.ratingDetails;
    const firstPageItems = Array.isArray(ratingDetails?.items) ? ratingDetails.items : [];
    const totalItems = Number(ratingDetails?.totalItems ?? 19789);

    if (!buildId || firstPageItems.length === 0) {
      throw new Error('Официальный ответ EA SPORTS FC 27 не содержит buildId или списка игроков.');
    }

    return { buildId, firstPageItems, totalItems };
  }

  private async fetchEaRatingsPage(
    buildId: string,
    page: number,
    signal: AbortSignal,
  ): Promise<EaOfficialPlayerItem[]> {
    const url = `https://www.ea.com/_next/data/${encodeURIComponent(buildId)}/en/games/ea-sports-fc/ratings.json?page=${page}`;
    const resp = await this.fetchImpl(url, {
      signal,
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json',
      },
    });
    if (!resp.ok) {
      throw new Error(`Официальный API EA FC 27 (стр. ${page}) вернул статус HTTP ${resp.status}`);
    }
    const data = (await resp.json()) as {
      pageProps?: {
        ratingDetails?: {
          items?: EaOfficialPlayerItem[];
        };
      };
    };
    return Array.isArray(data.pageProps?.ratingDetails?.items)
      ? data.pageProps!.ratingDetails!.items!
      : [];
  }

  public async runSync(
    request: Fc27SyncRequest,
    onProgress?: (progress: Fc27SyncProgress) => void,
  ): Promise<Fc27SyncResponse> {
    if (this.activeAbortController) {
      return { ok: false, error: 'Синхронизация уже выполняется.' };
    }

    const minGoldOvr = Math.max(
      HARD_MIN_OVR,
      Math.min(88, Math.round(request.minGoldOvr || HARD_MIN_OVR)),
    );
    const thresholds = normalizeTierThresholds(request.tierThresholds ?? DEFAULT_TIER_THRESHOLDS);
    const ovrThresholds = normalizeOvrTierThresholds(
      request.ovrThresholds ?? DEFAULT_OVR_TIER_THRESHOLDS,
    );
    const controller = new AbortController();
    this.activeAbortController = controller;
    this.stopRequested = false;

    const emit = (progress: Fc27SyncProgress) => {
      onProgress?.(progress);
    };

    try {
      const existingDb = this.loadLocal(true);
      // Сохраняем ТОЛЬКО реально импортированные пользователем спецкарты (не фейковые/удалённые!)
      const userImportedSpecials = (existingDb?.cards ?? []).filter(
        (card) =>
          card.cardType !== 'STANDARD' &&
          card.ovr >= HARD_MIN_OVR &&
          !isForbiddenLegacyCard(card),
      );

      if (request.mode === 'PROMOS_ONLY') {
        // Режим очистки и пересчёта тиров без выдумывания синтетических карт
        const existingClean = (existingDb?.cards ?? []).filter(
          (card) => card.ovr >= HARD_MIN_OVR && !isForbiddenLegacyCard(card),
        );
        const saved = this.saveLocal({
          cards: existingClean.map((card) => ({
            ...card,
            tierCost: assignTierCost(
              card.ovr,
              card.cardType,
              card.coinPrice,
              thresholds,
              ovrThresholds,
            ),
          })),
          sourceLabel: existingDb?.stats.sourceLabel || OFFICIAL_FC27_SOURCE_LABEL,
          minGoldOvr,
          tierThresholds: thresholds,
          ovrThresholds,
        });

        emit({
          phase: 'DONE',
          mode: 'PROMOS_ONLY',
          message: `База проверена и очищена от устаревших карт: ${saved.cards.length} карт 75+ OVR.`,
          processedRows: saved.cards.length,
          totalRows: saved.cards.length,
          savedCards: saved.cards.length,
          droppedBelow75: saved.droppedBelow75,
          percent: 100,
        });

        return {
          ok: true,
          stopped: false,
          cards: saved.cards,
          stats: saved.stats,
          droppedBelow75: saved.droppedBelow75,
          tierThresholds: saved.tierThresholds,
          savedPath: this.paths.savePath,
        };
      }

      emit({
        phase: 'CONNECTING',
        mode: 'FULL',
        message: 'Подключение к официальному API рейтингов EA SPORTS FC 27 (ea.com)...',
        processedRows: 0,
        totalRows: ESTIMATED_GOLD_75_ROWS,
        savedCards: 0,
        droppedBelow75: 0,
        percent: 5,
      });

      const { buildId, firstPageItems, totalItems } = await this.resolveEaRatingsSession(
        controller.signal,
      );

      const goldCards: DraftCard[] = [];
      const seenIds = new Set<string>();
      let processedRows = 0;
      let droppedBelowMin = 0;
      let reachedThreshold = false;

      const ingestItems = (items: EaOfficialPlayerItem[]): boolean => {
        for (const item of items) {
          processedRows += 1;
          const ovr = Math.round(Number(item?.overallRating));
          if (!Number.isFinite(ovr) || ovr < minGoldOvr) {
            droppedBelowMin = Math.max(droppedBelowMin, Math.max(0, totalItems - goldCards.length));
            reachedThreshold = true;
            return false;
          }
          const mapped = mapEaOfficialPlayerToDraftCard(item, thresholds, ovrThresholds);
          if (!mapped || seenIds.has(mapped.id) || isForbiddenLegacyCard(mapped)) {
            continue;
          }
          seenIds.add(mapped.id);
          goldCards.push(mapped);
        }
        return true;
      };

      ingestItems(firstPageItems);

      emit({
        phase: 'SYNCING_GOLD',
        mode: 'FULL',
        message: `Загружена стр. 1 официального EA FC 27 API: ${goldCards.length} карт (${minGoldOvr}+ OVR)...`,
        processedRows,
        totalRows: ESTIMATED_GOLD_75_ROWS,
        savedCards: goldCards.length,
        droppedBelow75: droppedBelowMin,
        percent: 12,
      });

      // Загружаем последующие страницы небольшими параллельными батчами по 4 страницы с немедленным early-stop на < minGoldOvr
      const BATCH_SIZE = 4;
      for (let startPage = 2; startPage <= MAX_PAGES && !reachedThreshold && !this.stopRequested; startPage += BATCH_SIZE) {
        const pageNumbers: number[] = [];
        for (let p = startPage; p < startPage + BATCH_SIZE && p <= MAX_PAGES; p += 1) {
          pageNumbers.push(p);
        }

        try {
          const pagesData = await Promise.all(
            pageNumbers.map((p) => this.fetchEaRatingsPage(buildId, p, controller.signal)),
          );

          for (const pageItems of pagesData) {
            if (pageItems.length === 0) {
              reachedThreshold = true;
              break;
            }
            const shouldContinue = ingestItems(pageItems);
            if (!shouldContinue || pageItems.length < PAGE_SIZE) {
              reachedThreshold = true;
              break;
            }
          }
        } catch (err) {
          if (this.stopRequested) {
            break;
          }
          throw err;
        }

        emit({
          phase: 'SYNCING_GOLD',
          mode: 'FULL',
          message: reachedThreshold
            ? `Достигнут порог ${minGoldOvr} OVR — загрузка остановлена (серебро и бронза не загружались).`
            : `Загрузка официальной базы EA FC 27 (${minGoldOvr}+ OVR): ${goldCards.length} карт...`,
          processedRows,
          totalRows: ESTIMATED_GOLD_75_ROWS,
          savedCards: goldCards.length,
          droppedBelow75: droppedBelowMin,
          percent: Math.min(90, 12 + Math.round((goldCards.length / ESTIMATED_GOLD_75_ROWS) * 78)),
        });
      }

      const mergedMap = new Map<string, DraftCard>();
      for (const card of goldCards) {
        mergedMap.set(card.id, card);
      }
      // Сохраняем реально импортированные пользователем спецкарты (если они есть)
      for (const importedSpecial of userImportedSpecials) {
        if (!mergedMap.has(importedSpecial.id)) {
          mergedMap.set(importedSpecial.id, {
            ...importedSpecial,
            tierCost: assignTierCost(
              importedSpecial.ovr,
              importedSpecial.cardType,
              importedSpecial.coinPrice,
              thresholds,
              ovrThresholds,
            ),
          });
        }
      }

      const finalCards = Array.from(mergedMap.values()).sort(
        (a, b) => b.ovr - a.ovr || b.tierCost - a.tierCost,
      );

      emit({
        phase: 'SAVING',
        mode: 'FULL',
        message: `Сохранение ${finalCards.length} официальных карточек EA FC 27 (${minGoldOvr}+ OVR)...`,
        processedRows,
        totalRows: ESTIMATED_GOLD_75_ROWS,
        savedCards: finalCards.length,
        droppedBelow75: droppedBelowMin,
        percent: 96,
      });

      const sourceLabel =
        userImportedSpecials.length > 0
          ? `${OFFICIAL_FC27_SOURCE_LABEL} + ${userImportedSpecials.length} импорт. спецкарт`
          : OFFICIAL_FC27_SOURCE_LABEL;

      const saved = this.saveLocal({
        cards: finalCards,
        sourceLabel,
        minGoldOvr,
        tierThresholds: thresholds,
        ovrThresholds,
      });

      const totalDropped = droppedBelowMin + saved.droppedBelow75;
      emit({
        phase: this.stopRequested ? 'STOPPED' : 'DONE',
        mode: 'FULL',
        message: this.stopRequested
          ? `Остановлено и сохранено ${saved.cards.length} официальных карт 75+ OVR.`
          : `Готово! Загружено ${saved.cards.length} официальных карт EA FC 27 (точные фото, клубы, флаги и 6 статов; отброшено < ${minGoldOvr}: ${totalDropped}).`,
        processedRows,
        totalRows: ESTIMATED_GOLD_75_ROWS,
        savedCards: saved.cards.length,
        droppedBelow75: totalDropped,
        percent: 100,
      });

      return {
        ok: true,
        stopped: this.stopRequested,
        cards: saved.cards,
        stats: saved.stats,
        droppedBelow75: totalDropped,
        tierThresholds: saved.tierThresholds,
        savedPath: this.paths.savePath,
      };
    } catch (error) {
      const msg =
        error instanceof Error
          ? `Ошибка синхронизации официальной базы EA FC 27: ${error.message}`
          : 'Неизвестная ошибка синхронизации базы EA FC 27.';
      emit({
        phase: 'ERROR',
        mode: request.mode,
        message: msg,
        processedRows: 0,
        totalRows: ESTIMATED_GOLD_75_ROWS,
        savedCards: 0,
        droppedBelow75: 0,
        percent: 0,
      });
      return { ok: false, error: msg };
    } finally {
      this.activeAbortController = null;
      this.stopRequested = false;
    }
  }
}
