import fs from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { migrateLeagueBadge } from '../shared/leagueBadges';
import { buildEaPortraitUrl, buildFutDbAssetProxyUrl, buildLazyCardImageUrl, normalizeNationName, normalizePosition, resolveCardShellId, assignTierCost } from '../shared/tierEngine';
import { HARD_MIN_OVR, type CardType, type DraftCard, type FutMcpPlatform, type OvrTierThresholds, type TierPriceThresholds } from '../shared/types';
import { isForbiddenLegacyCard } from '../shared/validateCardsDb';
import { inferCardAcquisition } from '../shared/marketEligibility';

const ASSET_ORIGIN = 'https://game-assets.fut.gg';
const FIELD_STATS = ['facePace', 'faceShooting', 'facePassing', 'faceDribbling', 'faceDefending', 'facePhysicality'];
const GK_STATS = ['gkFaceDiving', 'gkFaceHandling', 'gkFaceKicking', 'gkFaceReflexes', 'gkFaceSpeed', 'gkFacePositioning'];

interface Entity { eaId?: number; name?: string; imageUrl?: string; imagePath?: string }
interface LocalRow {
  eaId?: number; basePlayerEaId?: number; game?: string | number; overall?: number;
  commonName?: string; cardName?: string; rarityName?: string; rarityEaId?: number;
  position?: string; alternativePositions?: string[]; foot?: string;
  skillMoves?: number; weakFoot?: number; faceStatsV2?: Record<string, number>;
  hasCompleteFaceStats?: boolean; isSpecial?: boolean; isIcon?: boolean; isHero?: boolean;
  isDynamic?: boolean; isEvolutionPlayerItem?: boolean; isProvisional?: boolean;
  isSbc?: boolean; isObjective?: boolean;
  uniqueClub?: Entity; club?: Entity; league?: Entity; nation?: Entity;
  imageUrl?: string; imagePath?: string;
}

interface MarketItem {
  id: string | number; asset_id: number; rating: number; special?: boolean;
  is_sbc?: boolean; is_objective?: boolean; is_tradeable?: boolean;
  prices?: Partial<Record<FutMcpPlatform, { price?: number } | null>>;
}

interface MarketBatch { items: MarketItem[]; stale?: boolean }

function numericId(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function slug(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9а-яё]+/gi, '-').replace(/^-+|-+$/g, '') || 'unknown';
}

function assetUrl(full?: string, relative?: string, folder?: string): string | undefined {
  for (const raw of [full, relative]) {
    if (typeof raw !== 'string' || !raw || !URL.canParse(raw, ASSET_ORIGIN)) continue;
    const url = new URL(raw, ASSET_ORIGIN);
    if (url.origin !== ASSET_ORIGIN || url.username || url.password) continue;
    const asset = url.pathname.match(/\/2027\/([a-z0-9-]+)\/[^/]+\.(?:webp|png|jpe?g|avif)$/i);
    if (asset && (!folder || asset[1] === folder)) return url.href;
  }
}

const stars = (value: number | undefined) =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 5 ? value : undefined;

export async function readLocalMetadata(filePath: string): Promise<Map<string, DraftCard>> {
  const parsed: unknown = JSON.parse((await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, ''));
  const rows = Array.isArray(parsed) ? parsed : (parsed as { data?: unknown } | null)?.data;
  if (!Array.isArray(rows)) throw new Error('В дампе ожидается массив карточек FC 27.');

  const cards = new Map<string, DraftCard>();
  const ambiguous = new Set<string>();
  for (const raw of rows) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as LocalRow;
    const eaId = numericId(row.eaId);
    const baseId = numericId(row.basePlayerEaId);
    const ovr = numericId(row.overall);
    if (!eaId || !baseId || !ovr || ovr < HARD_MIN_OVR || ovr > 99 || String(row.game) !== '27' ||
      row.isEvolutionPlayerItem || row.isProvisional || row.hasCompleteFaceStats === false) continue;
    const id = String(eaId);
    const basePlayerId = String(baseId);
    const name = (row.commonName || row.cardName || '').trim();
    if (!name || /^(?:unknown\s*)+$/i.test(name) || /яшин/i.test(name) ||
      isForbiddenLegacyCard({ id, basePlayerId, name })) continue;
    const primary = normalizePosition(row.position);
    if (!primary || !row.faceStatsV2) continue;
    const values = (primary === 'GK' ? GK_STATS : FIELD_STATS).map((field) => row.faceStatsV2?.[field]);
    if (!values.every((v) => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 99)) continue;
    const [pac, sho, pas, dri, def, phy] = values as [number, number, number, number, number, number];
    const rarityName = row.rarityName?.trim();
    if (!rarityName) continue;
    const inferredAcquisition = inferCardAcquisition(rarityName);
    const isSbc = row.isSbc === true || inferredAcquisition.isSbc;
    const isObjective = row.isObjective === true || inferredAcquisition.isObjective;
    const cardType: CardType = row.isIcon ? 'ICON' : row.isHero ? 'HERO' : !row.isSpecial ? 'STANDARD' :
      /team of the week|\btotw\b/i.test(rarityName) ? 'TOTW' : 'PROMO';
    const alternatives = Array.isArray(row.alternativePositions) ? row.alternativePositions : [];
    const positions = [primary, ...alternatives.map(normalizePosition).filter((pos) => pos != null)];
    const club = row.uniqueClub ?? row.club;
    const clubNum = numericId(club?.eaId);
    const leagueNum = numericId(row.league?.eaId);
    const nationNum = numericId(row.nation?.eaId);
    const clubName = club?.name?.trim() || 'Unknown Club';
    const leagueName = row.league?.name?.trim() || 'Unknown League';
    const nationName = normalizeNationName(row.nation?.name?.trim() || 'World');
    const alternatePortrait = cardType === 'STANDARD' ? undefined : assetUrl(row.imageUrl, row.imagePath, 'player-item');
    const card = migrateLeagueBadge({
      id, basePlayerId, name, ovr, cardType, stats: { pac, sho, pas, dri, def, phy }, metadataSource: 'LOCAL_DUMP',
      positions: [...new Set(positions)],
      rarityId: numericId(row.rarityEaId), rarityName,
      isSbc, isObjective, isTradeable: false,
      promoName: cardType === 'PROMO' || cardType === 'TOTW' ? rarityName : undefined,
      cardShell: resolveCardShellId({ cardType, ovr, rarityName }),
      clubId: clubNum ? String(clubNum) : slug(clubName), clubName,
      leagueId: slug(leagueName), leagueName,
      nationId: nationNum ? String(nationNum) : slug(nationName), nationName,
      futdbClubId: clubNum, futdbLeagueId: leagueNum, futdbNationId: nationNum,
      clubImageUrl: clubNum ? buildFutDbAssetProxyUrl('club', clubNum) : undefined,
      nationImageUrl: nationNum ? buildFutDbAssetProxyUrl('nation', nationNum) : undefined,
      clubSourceImageUrl: assetUrl(club?.imageUrl, club?.imagePath),
      nationSourceImageUrl: assetUrl(row.nation?.imageUrl, row.nation?.imagePath),
      foot: row.foot === 'Left' || row.foot === 'Right' ? row.foot : undefined,
      skillMoves: stars(row.skillMoves), weakFoot: stars(row.weakFoot),
      resourceId: id, imageKind: 'PORTRAIT', imageUrl: buildLazyCardImageUrl(id),
      sourceImageUrl: buildEaPortraitUrl(baseId), dynamicImageUrl: alternatePortrait,
      specialImageIsDynamic: alternatePortrait ? row.isDynamic === true : undefined,
      tierCost: 1, coinPrice: 0,
    });
    const previous = cards.get(id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(card)) {
      cards.delete(id);
      ambiguous.add(id);
    } else if (!ambiguous.has(id)) cards.set(id, card);
  }
  if (cards.size === 0) throw new Error('В дампе нет валидных карточек FC 27 с шестью статами.');
  return cards;
}

export function matchLocalPrices(
  cards: ReadonlyMap<string, DraftCard>, items: readonly MarketItem[], platform: FutMcpPlatform,
  tiers: TierPriceThresholds, ovrTiers: OvrTierThresholds,
): DraftCard[] {
  const joined = new Map<string, DraftCard>();
  for (const item of items) {
    const id = String(item.id);
    const card = cards.get(id);
    const price = item.prices?.[platform]?.price;
    if (!card || card.basePlayerId !== String(item.asset_id) || card.ovr !== item.rating ||
      item.special !== (card.cardType !== 'STANDARD') || typeof price !== 'number' ||
      !Number.isSafeInteger(price) || price <= 0) continue;
    const isSbc = card.isSbc === true || item.is_sbc === true;
    const isObjective = card.isObjective === true || item.is_objective === true;
    const isTradeable = !isSbc && !isObjective && item.is_tradeable !== false;
    const coinPrice = isTradeable ? price : 0;
    joined.set(id, {
      ...card, isSbc, isObjective, isTradeable, coinPrice, marketPlatform: platform,
      tierCost: assignTierCost(card.ovr, card.cardType, coinPrice, tiers, ovrTiers),
    });
  }
  return [...joined.values()].sort((a, b) => b.ovr - a.ovr || b.coinPrice - a.coinPrice);
}

export async function loadLocalPrices(
  metadata: ReadonlyMap<string, DraftCard>, signal: AbortSignal, fetchImpl: typeof fetch,
  progress: (done: number, total: number) => void,
): Promise<MarketItem[]> {
  const ids = [...metadata.keys()];
  const items: MarketItem[] = [];
  for (let offset = 0; offset < ids.length; offset += 100) {
    if (offset > 0) await delay(500, undefined, { signal });
    const response = await fetchImpl(`https://futmcp.com/v1/items/batch?ids=${ids.slice(offset, offset + 100).join(',')}`, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
    });
    if (!response.ok) throw new Error(`FUTMCP вернул HTTP ${response.status}. Текущая база сохранена.`);
    const data = await response.json() as MarketBatch;
    if (data.stale !== false || !Array.isArray(data.items)) {
      throw new Error('FUTMCP не подтвердил свежесть цен. Текущая база сохранена.');
    }
    items.push(...data.items);
    progress(Math.min(offset + 100, ids.length), ids.length);
  }
  return items;
}
