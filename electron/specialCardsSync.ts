import { setTimeout as delay } from 'node:timers/promises';
import {
  DEFAULT_OVR_TIER_THRESHOLDS,
  DEFAULT_TIER_THRESHOLDS,
  assignTierCost,
  buildFutDbAssetProxyUrl,
  buildLazyCardImageUrl,
  normalizeNationName,
  normalizeOvrTierThresholds,
  normalizePosition,
  normalizeTierThresholds,
  resolveCardShellId,
} from '../shared/tierEngine';
import { getLeagueBadgeKey, migrateLeagueBadge } from '../shared/leagueBadges';
import { completeSpecialCardDetails, supportsSpecialCardDetails } from '../shared/specialCardDetails';
import { isForbiddenLegacyCard } from '../shared/validateCardsDb';
import {
  HARD_MIN_OVR,
  type CardFaceStats,
  type CardType,
  type DraftCard,
  type FutMcpPlatform,
  type OvrTierThresholds,
  type Position,
  type SpecialCardsSyncProgress,
  type SpecialCardsSyncRequest,
  type SpecialCardsSyncResponse,
  type TierPriceThresholds,
} from '../shared/types';
import type { Fc27DatabaseSyncService } from './fc27Sync';
import { loadLocalPrices, matchLocalPrices, readLocalMetadata } from './localMetadataImport';
import { mergeGgRatings, readGgRatingsMap } from './ggRatingsImport';
import { inferCardAcquisition } from '../shared/marketEligibility';

/** Бесплатный открытый REST API FUTMCP (живой рынок EA SPORTS FC 27, без API-ключа) */
export const FUTMCP_API_BASE_URL = 'https://futmcp.com/v1';

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const FUTMCP_MAX_LIMIT = 50;

const FC27_MARKET_START = Date.UTC(2026, 8, 1) / 1000;
const FC27_MARKET_END = Date.UTC(2027, 8, 1) / 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const REQUEST_GAP_MS = 275;

interface MarketSnapshot {
  observed_at?: number;
  stale?: boolean;
}

interface FutMcpEvents extends MarketSnapshot {
  events?: Array<{ type?: string; confirmed?: boolean; starts_at?: number }>;
}

function verifyMarketSnapshot(payload: MarketSnapshot) {
  const snapshot = payload.observed_at ?? 0;
  if (payload.stale !== false || snapshot < FC27_MARKET_START || snapshot >= FC27_MARKET_END) {
    throw new Error('FUTMCP не подтвердил свежие данные рынка сезона FC 27.');
  }
}

/** Сырой объект карточки из `GET https://futmcp.com/v1/items` */
export interface FutMcpItemRaw {
  id: string | number;
  asset_id: number;
  name: string;
  rating: number;
  position: string;
  alt_positions?: string[] | null;
  positions?: string[] | null;
  version: string;
  special?: boolean;
  is_sbc?: boolean;
  is_objective?: boolean;
  is_tradeable?: boolean;
  club?: string | null;
  club_id?: number | null;
  league?: string | null;
  league_id?: number | null;
  nation?: string | null;
  nation_id?: number | null;
  holographic?: boolean;
  foot?: string | null;
  skill_moves?: number | null;
  weak_foot?: number | null;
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
  image_url?: string | null;
  dynamic_image_url?: string | null;
  resource_id?: number | string | null;
  def_id?: number | string | null;
  definition_id?: number | string | null;
  guid_asset_id?: string | null;
  guidAssetId?: string | null;
  stats?: Partial<Record<'pac' | 'sho' | 'pas' | 'dri' | 'def' | 'phy' | 'div' | 'han' | 'kic' | 'ref' | 'spd' | 'pos', number>>;
  club_image_url?: string | null;
  nation_image_url?: string | null;
  league_image_url?: string | null;
  prices?: {
    console?: { price?: number | null; read_at?: number | null } | null;
    pc?: { price?: number | null; read_at?: number | null } | null;
  } | null;
}

interface FutMcpReferenceResponse extends MarketSnapshot {
  kind?: string;
  values?: Array<{ value: string; cards: number }>;
}

interface FutMcpItemsResponse extends MarketSnapshot {
  items?: FutMcpItemRaw[];
}

/** Индекс локальной официальной базы EA FC 27 для точного обогащения по ID (без угадывания по фамилии) */
export interface LocalBaseEnrichmentIndex {
  byBasePlayerId: Map<string, DraftCard>;
  clubById: Map<string, { name: string; imageUrl?: string; sourceImageUrl?: string }>;
  nationById: Map<string, { name: string; imageUrl?: string; sourceImageUrl?: string }>;
  leagueById: Map<string, DraftCard>;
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

function parseOptionalStat(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  return typeof val === 'number' && Number.isInteger(val) && val >= 1 && val <= 99 ? val : null;
}

/** Строит индекс точного обогащения (по числовому ID игрока, клуба и нации) из локальной базовой базы FC 27 */
export function buildBaseEnrichmentIndex(baseCards: readonly DraftCard[]): LocalBaseEnrichmentIndex {
  const byBasePlayerId = new Map<string, DraftCard>();
  const clubById = new Map<string, { name: string; imageUrl?: string; sourceImageUrl?: string }>();
  const nationById = new Map<string, { name: string; imageUrl?: string; sourceImageUrl?: string }>();
  const leagueById = new Map<string, DraftCard>();

  for (const card of baseCards) {
    if (!card || card.cardType !== 'STANDARD') continue;
    if (card.basePlayerId && !byBasePlayerId.has(card.basePlayerId)) {
      byBasePlayerId.set(card.basePlayerId, card);
    }
    const cId = card.futdbClubId ? String(card.futdbClubId) : /^\d+$/.test(card.clubId) ? card.clubId : null;
    if (cId && !clubById.has(cId)) {
      clubById.set(cId, {
        name: card.clubName,
        imageUrl: card.clubImageUrl,
        sourceImageUrl: card.clubSourceImageUrl,
      });
    }
    const nId = card.futdbNationId ? String(card.futdbNationId) : /^\d+$/.test(card.nationId) ? card.nationId : null;
    if (nId && !nationById.has(nId)) {
      nationById.set(nId, {
        name: card.nationName,
        imageUrl: card.nationImageUrl,
        sourceImageUrl: card.nationSourceImageUrl,
      });
    }
    const leagueKey = getLeagueBadgeKey(card);
    if (leagueKey && !leagueById.has(leagueKey)) {
      leagueById.set(leagueKey, migrateLeagueBadge(card));
    }
  }

  return { byBasePlayerId, clubById, nationById, leagueById };
}

/** Классифицирует название версии из FUTMCP (`/v1/reference/version`) в строгий `CardType` */
export function classifyFutMcpVersion(versionName: string): CardType | null {
  const clean = versionName.trim();
  const lower = clean.toLowerCase();
  if (!clean || lower === 'rare' || lower === 'common' || lower === 'gold' || lower === 'silver' || lower === 'bronze') {
    return null;
  }
  // Красные непередаваемые дубликаты Champions Rewards пропускаем (они дублируют обычные версии)
  if (lower.endsWith(' red') || lower === 'fut champions') {
    return null;
  }
  if (lower.includes('icon') || lower.includes('hall of fut')) {
    return 'ICON';
  }
  if (lower.includes('hero')) {
    return 'HERO';
  }
  if (lower.includes('team of the week') || lower === 'totw') {
    return 'TOTW';
  }
  return 'PROMO';
}

/** Извлекает живую рыночную цену на выбранной платформе (> 0) */
export function extractFutMcpCoinPrice(item: FutMcpItemRaw, platform: FutMcpPlatform): number {
  const primary = platform === 'pc' ? item.prices?.pc?.price : item.prices?.console?.price;
  const num = Number(primary);
  return Number.isFinite(num) && num > 0 ? Math.round(num) : 0;
}

/**
 * Преобразует сырую спецкарту FUTMCP EA FC 27 в `DraftCard`:
 * - строгие фильтры `ovr >= 75` и `coinPrice > 0`;
 * - `basePlayerId = String(item.asset_id)` (единый ID с базовой картой для запрета дублей);
 * - точное обогащение портрета, клуба, эмблемы, флага, альтернативных позиций и 6 статов по ID из локальной базы FC 27.
 */
export function mapFutMcpItemToDraftCard(
  item: FutMcpItemRaw,
  platform: FutMcpPlatform,
  enrichment: LocalBaseEnrichmentIndex,
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
  ovrThresholds: OvrTierThresholds = DEFAULT_OVR_TIER_THRESHOLDS,
): DraftCard | null {
  if (!item || typeof item !== 'object' || item.special !== true) return null;

  const ovr = item.rating;
  if (!Number.isInteger(ovr) || ovr < HARD_MIN_OVR || ovr > 99) {
    return null;
  }

  const coinPrice = extractFutMcpCoinPrice(item, platform);
  if (coinPrice <= 0) {
    return null;
  }

  const cardType = classifyFutMcpVersion(String(item.version ?? ''));
  if (!cardType) {
    return null;
  }
  const inferredAcquisition = inferCardAcquisition(String(item.version ?? ''));
  const isSbc = item.is_sbc === true || inferredAcquisition.isSbc;
  const isObjective = item.is_objective === true || inferredAcquisition.isObjective;
  const isTradeable = !isSbc && !isObjective && item.is_tradeable !== false;
  if (!isTradeable) return null;

  const id = String(item.id ?? '').trim();
  const assetIdNum = item.asset_id;
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(assetIdNum) || assetIdNum <= 0) {
    return null;
  }

  const basePlayerId = String(assetIdNum);
  const name = String(item.name ?? '').trim();
  if (!name) return null;

  if (isForbiddenLegacyCard({ id, basePlayerId, name })) {
    return null;
  }

  // Точный поиск базовой карты игрока в официальной локальной базе EA FC 27 по basePlayerId (без угадывания по фамилии!)
  const baseCard = enrichment.byBasePlayerId.get(basePlayerId);

  const positions: Position[] = [];
  const mainPos = normalizePosition(item.position);
  if (mainPos) positions.push(mainPos);

  const rawAlts = [...(item.alt_positions ?? []), ...(item.positions ?? [])];
  for (const alt of rawAlts) {
    const parsed = normalizePosition(alt);
    if (parsed && !positions.includes(parsed)) {
      positions.push(parsed);
    }
  }
  const primaryPos = positions[0];
  if (!primaryPos) return null;

  const values = primaryPos === 'GK'
    ? [
        item.diving ?? item.stats?.div, item.handling ?? item.stats?.han,
        item.kicking ?? item.stats?.kic, item.reflexes ?? item.stats?.ref,
        item.speed ?? item.stats?.spd, item.positioning ?? item.stats?.pos,
      ]
    : [
        item.pace ?? item.stats?.pac, item.shooting ?? item.stats?.sho,
        item.passing ?? item.stats?.pas, item.dribbling ?? item.stats?.dri,
        item.defending ?? item.stats?.def, item.physicality ?? item.stats?.phy,
      ];
  const [pac, sho, pas, dri, def, phy] = values.map(parseOptionalStat);
  const stats: CardFaceStats | undefined =
    pac != null && sho != null && pas != null && dri != null && def != null && phy != null
      ? { pac, sho, pas, dri, def, phy }
      : undefined;

  // Клуб, лига, нация — точное совпадение по ID из локальной официальной базы EA FC 27
  const rawClubId = Number(item.club_id);
  const clubIdNum = Number.isFinite(rawClubId) && rawClubId > 0 ? Math.round(rawClubId) : undefined;
  const clubKey = clubIdNum ? String(clubIdNum) : undefined;
  const clubFromBase = clubKey ? enrichment.clubById.get(clubKey) : undefined;

  const clubName =
    cardType === 'ICON'
      ? 'ICON'
      : cardType === 'HERO'
        ? 'FUT Hero'
        : clubFromBase?.name ?? (String(item.club ?? '').trim() || baseCard?.clubName || 'Unknown Club');
  const clubId = clubKey ?? (baseCard?.clubId || slugify(clubName));

  const rawLeagueId = Number(item.league_id);
  const leagueIdNum = Number.isFinite(rawLeagueId) && rawLeagueId > 0 ? Math.round(rawLeagueId) : undefined;
  const rawLeagueName = String(item.league ?? '').trim();
  const leagueFromBase = leagueIdNum ? enrichment.leagueById.get(String(leagueIdNum)) : undefined;
  const leagueName =
    cardType === 'ICON'
      ? 'ICONS'
      : leagueFromBase?.leagueName || rawLeagueName || (!leagueIdNum ? baseCard?.leagueName : '') || 'Unknown League';
  const leagueId =
    cardType === 'ICON'
      ? 'icons'
      : leagueFromBase?.leagueId ?? (!leagueIdNum && baseCard ? baseCard.leagueId : slugify(leagueName));

  const rawNationId = Number(item.nation_id);
  const nationIdNum = Number.isFinite(rawNationId) && rawNationId > 0 ? Math.round(rawNationId) : undefined;
  const nationKey = nationIdNum ? String(nationIdNum) : undefined;
  const nationFromBase = nationKey ? enrichment.nationById.get(nationKey) : undefined;

  const nationName = normalizeNationName(
    nationFromBase?.name ?? (String(item.nation ?? '').trim() || baseCard?.nationName || 'World'),
  );
  const nationId = nationKey ?? (baseCard?.nationId || slugify(nationName));

  const remoteImage = (value: string | null | undefined) =>
    typeof value === 'string' && /^https:\/\//i.test(value.trim()) ? value.trim() : undefined;
  const readId = (value: number | string | null | undefined) => {
    const id = String(value ?? '').trim();
    return /^\d{1,10}$/.test(id) && Number(id) > 0 ? id : undefined;
  };
  const dynamicImageUrl = remoteImage(item.dynamic_image_url) ??
    (item.image_url && /\/(?:actionShot|players_dyn)\//i.test(item.image_url) ? remoteImage(item.image_url) : undefined);
  const resourceId = readId(item.resource_id);
  const defId = readId(item.def_id ?? item.definition_id);
  const dynamicAssetGuid = item.guid_asset_id ?? item.guidAssetId ?? undefined;
  const supportsDetails = supportsSpecialCardDetails({ cardType });
  const sourceImageUrl = remoteImage(item.image_url) ??
    (baseCard?.imageKind !== 'FULL_CARD' ? baseCard?.sourceImageUrl : undefined);
  const imageUrl = sourceImageUrl ? buildLazyCardImageUrl(id) : undefined;

  const exactClub = clubFromBase ?? (!clubIdNum && baseCard ? {
    imageUrl: baseCard.clubImageUrl, sourceImageUrl: baseCard.clubSourceImageUrl,
  } : undefined);
  const exactNation = nationFromBase ?? (!nationIdNum && baseCard ? {
    imageUrl: baseCard.nationImageUrl, sourceImageUrl: baseCard.nationSourceImageUrl,
  } : undefined);
  const exactLeague = leagueFromBase ?? (!leagueIdNum ? baseCard : undefined);
  const clubSourceImageUrl = remoteImage(item.club_image_url) ?? exactClub?.sourceImageUrl;
  const nationSourceImageUrl = remoteImage(item.nation_image_url) ?? exactNation?.sourceImageUrl;
  const clubImageUrl = clubIdNum && clubSourceImageUrl
    ? buildFutDbAssetProxyUrl('club', clubIdNum) : exactClub?.imageUrl;
  const nationImageUrl = nationIdNum && nationSourceImageUrl
    ? buildFutDbAssetProxyUrl('nation', nationIdNum) : exactNation?.imageUrl;
  const leagueImageUrl = remoteImage(item.league_image_url) ?? exactLeague?.leagueImageUrl;

  const rarityName = String(item.version ?? '').trim() || cardType;
  const cardShell = resolveCardShellId({ cardType, ovr, rarityName, promoName: rarityName });

  const normalizedFoot =
    item.foot && /^left$/i.test(item.foot.trim())
      ? 'Left'
      : item.foot && /^right$/i.test(item.foot.trim())
        ? 'Right'
        : undefined;

  const skillMoves =
    item.skill_moves && item.skill_moves >= 1 && item.skill_moves <= 5
      ? Math.round(item.skill_moves)
      : undefined;
  const weakFoot =
    item.weak_foot && item.weak_foot >= 1 && item.weak_foot <= 5
      ? Math.round(item.weak_foot)
      : undefined;

  return completeSpecialCardDetails(migrateLeagueBadge({
    id,
    basePlayerId,
    name,
    ovr,
    positions,
    clubId,
    clubName,
    leagueId,
    leagueName,
    nationId,
    nationName,
    cardType,
    rarityName,
    promoName: cardType === 'PROMO' || cardType === 'TOTW' ? rarityName : undefined,
    cardShell,
    stats,
    foot: normalizedFoot,
    skillMoves,
    weakFoot,
    futdbClubId: clubIdNum,
    futdbNationId: nationIdNum,
    futdbLeagueId: leagueIdNum,
    clubImageUrl,
    clubSourceImageUrl,
    nationImageUrl,
    nationSourceImageUrl,
    leagueImageUrl,
    leagueSourceImageUrl: exactLeague?.leagueSourceImageUrl,
    tierCost: assignTierCost(ovr, cardType, coinPrice, thresholds, ovrThresholds),
    coinPrice,
    isSbc, isObjective, isTradeable,
    marketPlatform: platform,
    ...(supportsDetails ? { resourceId, defId, dynamicAssetGuid, dynamicImageUrl } : {}),
    imageUrl,
    sourceImageUrl,
    imageKind: imageUrl ? 'PORTRAIT' : undefined,
  }));
}

/**
 * Синхронизатор актуальных продаваемых спецкарт EA FC 27 (TOTW, Промо, Герои, Кумиры)
 * поверх бесплатного REST API FUTMCP (`https://futmcp.com/v1/`).
 * Жёсткие фильтры: `ovr >= 75`, `coinPrice > 0`, без выдуманных и удалённых карт.
 */
export class SpecialCardsSyncService {
  private readonly dbService: Fc27DatabaseSyncService;
  private readonly fetchImpl: typeof fetch;
  private activeAbortController: AbortController | null = null;
  private stopRequested = false;

  constructor(dbService: Fc27DatabaseSyncService, fetchImpl: typeof fetch = fetch) {
    this.dbService = dbService;
    this.fetchImpl = fetchImpl;
  }

  public stop(): boolean {
    if (!this.activeAbortController) return false;
    this.stopRequested = true;
    this.activeAbortController.abort();
    return true;
  }

  public async runLocalMetadataSync(
    filePath: string,
    request: SpecialCardsSyncRequest,
    onProgress: (progress: SpecialCardsSyncProgress) => void,
    ggFilePath?: string,
  ): Promise<SpecialCardsSyncResponse> {
    if (this.activeAbortController) return { ok: false, error: 'Обновление базы уже выполняется.' };
    const controller = new AbortController();
    this.activeAbortController = controller;
    this.stopRequested = false;
    const platform = request.platform === 'pc' ? 'pc' : 'console';
    const progress = (phase: SpecialCardsSyncProgress['phase'], message: string, percent: number,
      extra: Partial<SpecialCardsSyncProgress> = {}) => onProgress({
      phase, message, percent, processedVersions: 0, totalVersions: 0, loadedSpecials: 0,
      totwCount: 0, promoCount: 0, iconCount: 0, heroCount: 0, ...extra,
    });
    try {
      progress('CONNECTING', 'Чтение локального дампа EA FC 27…', 0);
      const local = await readLocalMetadata(filePath);
      const existing = this.dbService.loadLocal();
      const tiers = normalizeTierThresholds(request.tierThresholds ?? existing?.tierThresholds);
      const ovrTiers = normalizeOvrTierThresholds(request.ovrThresholds ?? existing?.ovrThresholds);
      const market = await loadLocalPrices(local, controller.signal, this.fetchImpl, (done, total) => {
        progress('SYNCING_VERSIONS', `Проверены цены FUTMCP для ${done} из ${total} карточек…`,
          Math.floor((done / total) * 90), { processedVersions: done, totalVersions: total });
      });
      controller.signal.throwIfAborted();
      const pricedCards = matchLocalPrices(local, market, platform, tiers, ovrTiers);
      const cards = ggFilePath
        ? mergeGgRatings(pricedCards, await readGgRatingsMap(ggFilePath)).cards
        : pricedCards;
      if (new Set(cards.map((card) => card.basePlayerId)).size < 30) {
        throw new Error('В дампе и на выбранном рынке найдено меньше 30 разных футболистов.');
      }
      progress('SAVING', 'Сохранение проверенных карточек и цен…', 95);
      const saved = this.dbService.saveLocal({
        cards,
        sourceLabel: `Локальный дамп FC 27 + FUTMCP (${platform === 'pc' ? 'PC' : 'Console'})`,
        minGoldOvr: HARD_MIN_OVR, tierThresholds: tiers, ovrThresholds: ovrTiers,
      });
      const loadedSpecials = saved.cards.length - saved.stats.goldCount;
      progress('DONE', `Импорт завершён. Карточек с ценой: ${saved.cards.length}, спецкарт: ${loadedSpecials}.`,
        100, { ...saved.stats, loadedSpecials });
      return {
        ok: true, stopped: false, cards: saved.cards, stats: saved.stats, platform, loadedSpecials,
        droppedUntradeableOrLow: local.size - cards.length, savedPath: this.dbService.loadLocal()?.filePath ?? '',
      };
    } catch (error) {
      const message = this.stopRequested ? 'Импорт остановлен. Текущая база сохранена.' :
        error instanceof Error ? error.message : 'Не удалось импортировать метаданные.';
      progress(this.stopRequested ? 'STOPPED' : 'ERROR', message, 0);
      return { ok: false, error: message };
    } finally {
      this.activeAbortController = null;
      this.stopRequested = false;
    }
  }

  private async fetchJson<T extends MarketSnapshot>(url: string, signal: AbortSignal): Promise<T> {
    for (let attempt = 0; ; attempt++) {
      await delay(REQUEST_GAP_MS, undefined, { signal });
      const resp = await this.fetchImpl(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]),
        headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
      });
      if (resp.status === 429 && attempt < 2 && resp.headers.get('x-ratelimit-remaining') !== '0') {
        const retryAfter = resp.headers.get('retry-after');
        const seconds = retryAfter && /^\d+$/.test(retryAfter)
          ? Number(retryAfter)
          : retryAfter ? (Date.parse(retryAfter) - Date.now()) / 1000 : 0;
        const waitMs = Math.max(1000 * (attempt + 1), Number.isFinite(seconds) ? seconds * 1000 : 0);
        await resp.body?.cancel();
        if (waitMs <= 15000) {
          await delay(waitMs, undefined, { signal });
          continue;
        }
      }
      if (!resp.ok) throw new Error(`FUTMCP API вернул HTTP ${resp.status}`);
      const data = (await resp.json()) as T;
      verifyMarketSnapshot(data);
      return data;
    }
  }

  private async fetchVersionItems(
    versionName: string,
    platform: FutMcpPlatform,
    signal: AbortSignal,
  ): Promise<FutMcpItemRaw[]> {
    // FUTMCP ограничивает выдачу 50 картами и не поддерживает offset.
    // Разбиваем переполненные выборки на непересекающиеся диапазоны.
    const fetchRange = async (
      minOvr: number, maxOvr: number, minPrice: number, maxPrice?: number, position?: string,
    ): Promise<FutMcpItemRaw[]> => {
      const params = new URLSearchParams({
        version: versionName, rating_min: String(minOvr), rating_max: String(maxOvr),
        price_platform: platform, price_min: String(minPrice), sort: 'price_asc',
        limit: String(FUTMCP_MAX_LIMIT),
      });
      if (maxPrice !== undefined) params.set('price_max', String(maxPrice));
      if (position) params.set('position', position);
      const { items } = await this.fetchJson<FutMcpItemsResponse>(
        `${FUTMCP_API_BASE_URL}/items?${params}`, signal,
      );
      if (!Array.isArray(items)) throw new Error(`FUTMCP не вернул товары для ${versionName}.`);
      if (items.length < FUTMCP_MAX_LIMIT) return items;

      if (minOvr < maxOvr) {
        const middle = Math.floor((minOvr + maxOvr) / 2);
        return [
          ...await fetchRange(minOvr, middle, minPrice, maxPrice, position),
          ...await fetchRange(middle + 1, maxOvr, minPrice, maxPrice, position),
        ];
      }

      const lastPrice = extractFutMcpCoinPrice(items[items.length - 1]!, platform);
      if (lastPrice < minPrice || (maxPrice !== undefined && lastPrice > maxPrice)) {
        throw new Error(`FUTMCP вернул цену вне диапазона для ${versionName}.`);
      }

      if (maxPrice !== minPrice) {
        const boundary = maxPrice === lastPrice || lastPrice > minPrice ? lastPrice - 1 : lastPrice;
        if (boundary >= minPrice) {
          return [
            ...await fetchRange(minOvr, maxOvr, minPrice, boundary, position),
            ...await fetchRange(minOvr, maxOvr, boundary + 1, maxPrice, position),
          ];
        }
      }

      if (!position) {
        const reference = await this.fetchJson<FutMcpReferenceResponse>(
          `${FUTMCP_API_BASE_URL}/reference/position`, signal,
        );
        const knownPositions = [...new Set(reference.values?.map(({ value }) => value))];
        if (knownPositions.length === 0) throw new Error('FUTMCP не вернул список позиций.');
        const results: FutMcpItemRaw[] = [];
        for (const knownPosition of knownPositions) {
          results.push(...await fetchRange(minOvr, maxOvr, minPrice, maxPrice, knownPosition));
        }
        return results;
      }
      throw new Error(`Лимит FUTMCP не позволяет получить все карты ${versionName} (${minOvr}, ${position}). База сохранена без изменений.`);
    };

    return fetchRange(HARD_MIN_OVR, 99, 1);
  }

  public async runSync(
    request: SpecialCardsSyncRequest = {},
    onProgress?: (progress: SpecialCardsSyncProgress) => void,
  ): Promise<SpecialCardsSyncResponse> {
    if (this.activeAbortController) {
      return { ok: false, error: 'Загрузка спецкарт FUTMCP уже выполняется.' };
    }

    const platform: FutMcpPlatform = request.platform === 'pc' ? 'pc' : 'console';
    const existingDb = this.dbService.loadLocal(true);
    const thresholds = normalizeTierThresholds(
      request.tierThresholds ?? existingDb?.tierThresholds ?? DEFAULT_TIER_THRESHOLDS,
    );
    const ovrThresholds = normalizeOvrTierThresholds(
      request.ovrThresholds ?? existingDb?.ovrThresholds ?? DEFAULT_OVR_TIER_THRESHOLDS,
    );

    const controller = new AbortController();
    this.activeAbortController = controller;
    this.stopRequested = false;

    const emit = (progress: SpecialCardsSyncProgress) => {
      onProgress?.(progress);
    };

    try {
      emit({
        phase: 'CONNECTING',
        message: 'Получение списка актуальных событий и редкостей EA FC 27 с FUTMCP...',
        processedVersions: 0,
        totalVersions: 0,
        loadedSpecials: 0,
        totwCount: 0,
        promoCount: 0,
        heroCount: 0,
        iconCount: 0,
        percent: 5,
      });

      const [marketEvents, refData] = await Promise.all([
        this.fetchJson<FutMcpEvents>(`${FUTMCP_API_BASE_URL}/events`, controller.signal),
        this.fetchJson<FutMcpReferenceResponse>(`${FUTMCP_API_BASE_URL}/reference/version`, controller.signal),
      ]);
      if (!marketEvents.events?.some((event) =>
        event.type === 'promo' && event.confirmed === true &&
        (event.starts_at ?? 0) >= FC27_MARKET_START && (event.starts_at ?? 0) < FC27_MARKET_END
      )) {
        throw new Error('FUTMCP не подтвердил промособытие сезона FC 27.');
      }
      const targetVersions = [...new Set((refData.values ?? [])
        .map((v) => v.value)
        .filter((name) => classifyFutMcpVersion(name) !== null))];

      if (targetVersions.length === 0) {
        throw new Error('FUTMCP не вернул список спецверсий EA FC 27.');
      }

      const existingGoldCards = (existingDb?.cards ?? []).filter(
        (c) => c.cardType === 'STANDARD' && c.ovr >= HARD_MIN_OVR && !isForbiddenLegacyCard(c),
      );
      const enrichment = buildBaseEnrichmentIndex(existingGoldCards);

      // Один ID соответствует одной карточке. Версии одного футболиста сохраняются раздельно.
      const rawById = new Map<string, FutMcpItemRaw>();
      let droppedUntradeableOrLow = 0;

      const countBuckets = () => {
        let totwCount = 0;
        let promoCount = 0;
        let heroCount = 0;
        let iconCount = 0;
        for (const raw of rawById.values()) {
          const t = classifyFutMcpVersion(raw.version);
          if (t === 'TOTW') totwCount += 1;
          else if (t === 'ICON') iconCount += 1;
          else if (t === 'HERO') heroCount += 1;
          else if (t === 'PROMO') promoCount += 1;
        }
        return { totwCount, promoCount, heroCount, iconCount };
      };

      let processedVersions = 0;

      for (const version of targetVersions) {
        const items = await this.fetchVersionItems(version, platform, controller.signal);
        processedVersions += 1;
        for (const raw of items) {
          if (raw.special !== true || !Number.isInteger(raw.rating) || raw.rating < HARD_MIN_OVR ||
              extractFutMcpCoinPrice(raw, platform) <= 0) {
            droppedUntradeableOrLow += 1;
            continue;
          }
          rawById.set(String(raw.id), raw);
        }

        const counts = countBuckets();
        emit({
          phase: 'SYNCING_VERSIONS',
          message: `Загрузка спецкарт FC 27 (${processedVersions}/${targetVersions.length} версий): найдено ${rawById.size} продаваемых карт...`,
          processedVersions,
          totalVersions: targetVersions.length,
          loadedSpecials: rawById.size,
          ...counts,
          percent: Math.min(92, 10 + Math.round((processedVersions / targetVersions.length) * 82)),
        });
      }

      const mappedSpecials: DraftCard[] = [];
      for (const raw of rawById.values()) {
        const card = mapFutMcpItemToDraftCard(raw, platform, enrichment, thresholds, ovrThresholds);
        if (card) {
          mappedSpecials.push(card);
        } else {
          droppedUntradeableOrLow += 1;
        }
      }

      controller.signal.throwIfAborted();
      if (mappedSpecials.length === 0) {
        throw new Error('FUTMCP не вернул продаваемых спецкарт FC 27. База сохранена без изменений.');
      }
      emit({
        phase: 'SAVING',
        message: `Сохранение ${mappedSpecials.length} спецкарт FC 27 поверх ${existingGoldCards.length} золотых карт...`,
        processedVersions,
        totalVersions: targetVersions.length,
        loadedSpecials: mappedSpecials.length,
        ...countBuckets(),
        percent: 96,
      });

      const mergedMap = new Map<string, DraftCard>();
      for (const gold of existingGoldCards) {
        mergedMap.set(gold.id, gold);
      }
      for (const special of mappedSpecials) {
        mergedMap.set(special.id, special);
      }

      const mergedList = Array.from(mergedMap.values()).sort(
        (a, b) => b.ovr - a.ovr || b.coinPrice - a.coinPrice || b.tierCost - a.tierCost,
      );

      const platformLabel = platform === 'pc' ? 'PC' : 'Console';
      const sourceLabel = `EA FC 27 Official + FUTMCP Спецкарты (${platformLabel}, цена > 0)`;

      const saved = this.dbService.saveLocal({
        cards: mergedList,
        sourceLabel,
        minGoldOvr: existingDb?.stats.minGoldOvr ?? HARD_MIN_OVR,
        tierThresholds: thresholds,
        ovrThresholds,
      });

      emit({
        phase: this.stopRequested ? 'STOPPED' : 'DONE',
        message: this.stopRequested
          ? `Остановлено и сохранено ${mappedSpecials.length} спецкарт FC 27.`
          : `Готово! Загружено ${mappedSpecials.length} актуальных спецкарт FC 27 (TOTW: ${saved.stats.totwCount}, Промо: ${saved.stats.promoCount}, Герои: ${saved.stats.heroCount}, Кумиры: ${saved.stats.iconCount}).`,
        processedVersions,
        totalVersions: targetVersions.length,
        loadedSpecials: mappedSpecials.length,
        totwCount: saved.stats.totwCount,
        promoCount: saved.stats.promoCount,
        heroCount: saved.stats.heroCount,
        iconCount: saved.stats.iconCount,
        percent: 100,
      });

      return {
        ok: true,
        stopped: this.stopRequested,
        cards: saved.cards,
        stats: saved.stats,
        loadedSpecials: mappedSpecials.length,
        droppedUntradeableOrLow,
        platform,
        savedPath: this.dbService.loadLocal()?.filePath ?? '',
      };
    } catch (error) {
      controller.abort();
      const msg =
        this.stopRequested
          ? 'Загрузка остановлена. База сохранена без изменений.'
          : error instanceof Error
          ? `Ошибка загрузки спецкарт FUTMCP: ${error.message}`
          : 'Неизвестная ошибка загрузки спецкарт FUTMCP.';
      emit({
        phase: this.stopRequested ? 'STOPPED' : 'ERROR',
        message: msg,
        processedVersions: 0,
        totalVersions: 0,
        loadedSpecials: 0,
        totwCount: 0,
        promoCount: 0,
        heroCount: 0,
        iconCount: 0,
        percent: 0,
      });
      return { ok: false, error: msg };
    } finally {
      this.activeAbortController = null;
      this.stopRequested = false;
    }
  }
}
