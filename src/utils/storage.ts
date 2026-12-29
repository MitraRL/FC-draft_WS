import { normalizeGgTierGrading } from '@shared/engine/ggTierGrading';
import { formatLeaguePoolLabel, normalizeLeagueFilter } from '@shared/engine/leagueFilter';
import { formatPaceFilterBadge, normalizePaceFilter } from '@shared/engine/paceFilter';
import { FORMATIONS, normalizeVetoPoolSize } from '@shared/formations';
import {
  DEFAULT_OVR_TIER_THRESHOLDS,
  DEFAULT_TIER_THRESHOLDS,
  assignTierCost,
  buildEaPortraitUrl,
  buildFutDbAssetProxyUrl,
  buildFutggImageUrl,
  buildLazyCardImageUrl,
  estimateFaceStats,
  migrateEaCardPortrait,
  normalizeNationName,
  normalizeOvrTierThresholds,
  normalizePosition,
  normalizeTierThresholds,
  resolveCardShellId,
  resolveCardTypeFromRarity,
  resolveKnownClubId,
  resolveKnownNationId,
} from '@shared/tierEngine';
import {
  HARD_MIN_OVR,
  TIER_COSTS,
  type BudgetPreset,
  type CardFaceStats,
  type CardImageKind,
  type CardType,
  type DraftCard,
  type DraftSettings,
  type DraftState,
  type ExportedDraftPackFile,
  type FormationId,
  type GeneratedDraftPack,
  type MatchHistoryEntry,
  type MatchSquadSummary,
  type OvrTierThresholds,
  type PersistedAppData,
  type PlayerDraftState,
  type PlayerSide,
  type Position,
  type TierCost,
  type TierPriceThresholds,
  type TwoLegMatchScore,
} from '@shared/types';

const STORAGE_KEY = 'fc27_fantasy_draft_persisted_v1';

/** Встроенные быстрые пресеты бюджетов и гандикапов */
export const DEFAULT_BUDGET_PRESETS: readonly BudgetPreset[] = [
  { id: 'preset-90-90', label: '90 / 90', redBudget: 90, blueBudget: 90 },
  { id: 'preset-80-60', label: '80 / 60', redBudget: 80, blueBudget: 60 },
  { id: 'preset-100-60', label: '100 / 60', redBudget: 100, blueBudget: 60 },
  { id: 'preset-120-60', label: '120 / 60', redBudget: 120, blueBudget: 60 },
  { id: 'preset-140-50', label: '140 / 50', redBudget: 140, blueBudget: 50 },
];

export function readLocalPersistedData(): PersistedAppData {
  if (typeof window === 'undefined') {
    return { customPresets: [], matchHistory: [] };
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return { customPresets: [], matchHistory: [] };
    }
    const parsed = JSON.parse(raw) as Partial<PersistedAppData>;
    return {
      customPresets: Array.isArray(parsed.customPresets) ? parsed.customPresets : [],
      matchHistory: Array.isArray(parsed.matchHistory) ? parsed.matchHistory : [],
      savedSettings: parsed.savedSettings,
      tierThresholds: parsed.tierThresholds
        ? normalizeTierThresholds(parsed.tierThresholds)
        : undefined,
      ovrThresholds: parsed.ovrThresholds
        ? normalizeOvrTierThresholds(parsed.ovrThresholds)
        : undefined,
      minGoldOvr:
        typeof parsed.minGoldOvr === 'number'
          ? Math.max(HARD_MIN_OVR, Math.min(88, Math.round(parsed.minGoldOvr)))
          : undefined,
      cloudOnlineConfig:
        parsed.cloudOnlineConfig && typeof parsed.cloudOnlineConfig === 'object'
          ? {
              provider:
                parsed.cloudOnlineConfig.provider === 'relay' ||
                parsed.cloudOnlineConfig.provider === 'supabase'
                  ? parsed.cloudOnlineConfig.provider
                  : undefined,
              relayServerUrl: String(parsed.cloudOnlineConfig.relayServerUrl ?? '').trim(),
              publicWebUrl: String(parsed.cloudOnlineConfig.publicWebUrl ?? '').trim(),
              supabaseUrl: String(parsed.cloudOnlineConfig.supabaseUrl ?? '').trim(),
              supabaseAnonKey: String(parsed.cloudOnlineConfig.supabaseAnonKey ?? '').trim(),
            }
          : undefined,
    };
  } catch {
    return { customPresets: [], matchHistory: [] };
  }
}

export async function loadPersistedData(): Promise<PersistedAppData> {
  const local = readLocalPersistedData();
  if (typeof window !== 'undefined' && window.electronBridge) {
    try {
      const fromFile = await window.electronBridge.readPersistedData();
      if (fromFile) {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(fromFile));
        return {
          customPresets: Array.isArray(fromFile.customPresets) ? fromFile.customPresets : [],
          matchHistory: Array.isArray(fromFile.matchHistory) ? fromFile.matchHistory : [],
          savedSettings: fromFile.savedSettings,
          tierThresholds: fromFile.tierThresholds
            ? normalizeTierThresholds(fromFile.tierThresholds)
            : undefined,
          ovrThresholds: fromFile.ovrThresholds
            ? normalizeOvrTierThresholds(fromFile.ovrThresholds)
            : undefined,
          minGoldOvr:
            typeof fromFile.minGoldOvr === 'number'
              ? Math.max(HARD_MIN_OVR, Math.min(88, Math.round(fromFile.minGoldOvr)))
              : undefined,
          cloudOnlineConfig:
            fromFile.cloudOnlineConfig && typeof fromFile.cloudOnlineConfig === 'object'
              ? {
                  provider:
                    fromFile.cloudOnlineConfig.provider === 'relay' ||
                    fromFile.cloudOnlineConfig.provider === 'supabase'
                      ? fromFile.cloudOnlineConfig.provider
                      : undefined,
                  relayServerUrl: String(fromFile.cloudOnlineConfig.relayServerUrl ?? '').trim(),
                  publicWebUrl: String(fromFile.cloudOnlineConfig.publicWebUrl ?? '').trim(),
                  supabaseUrl: String(fromFile.cloudOnlineConfig.supabaseUrl ?? '').trim(),
                  supabaseAnonKey: String(fromFile.cloudOnlineConfig.supabaseAnonKey ?? '').trim(),
                }
              : local.cloudOnlineConfig,
        };
      }
    } catch {
      // Используем localStorage при ошибке чтения файла
    }
  }
  return local;
}

export async function savePersistedData(data: PersistedAppData): Promise<void> {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    } catch {
      // Игнорируем переполнение localStorage
    }
    if (window.electronBridge) {
      try {
        await window.electronBridge.writePersistedData(data);
      } catch {
        // localStorage уже обновлён
      }
    }
  }
}

function normalizeTierCost(raw: unknown): TierCost {
  const num = Number(raw);
  if (TIER_COSTS.includes(num as TierCost)) {
    return num as TierCost;
  }
  if (num >= 14) return 15;
  if (num >= 11) return 12;
  if (num >= 8) return 10;
  if (num >= 4) return 5;
  if (num >= 2) return 3;
  return 1;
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

function readNestedLabel(field: unknown, fallback: string): string {
  if (typeof field === 'string' && field.trim()) return field.trim();
  if (field && typeof field === 'object') {
    const obj = field as Record<string, unknown>;
    const candidate = obj.name ?? obj.label ?? obj.commonName ?? obj.shortName;
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return fallback;
}

function readNestedId(field: unknown, fallbackName: string): string {
  if (field && typeof field === 'object') {
    const obj = field as Record<string, unknown>;
    const rawId = obj.eaId ?? obj.id;
    if (rawId !== undefined && rawId !== null && String(rawId).trim()) {
      return String(rawId).trim();
    }
  }
  return slugify(fallbackName);
}

function splitCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

function parseStatField(raw: unknown, fallback: number): number {
  const num = Math.round(Number(raw));
  return Number.isFinite(num) && num > 0 ? Math.max(20, Math.min(99, num)) : fallback;
}

/**
 * Парсит CSV-файл игроков EA FC 27 со строгим отсевом всех карт ниже 75 OVR.
 */
export function parseExternalCardsCsv(
  rawCsv: string,
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
  ovrThresholds: OvrTierThresholds = DEFAULT_OVR_TIER_THRESHOLDS,
): { ok: true; cards: DraftCard[]; droppedBelow75: number } | { ok: false; error: string } {
  const cleanText = rawCsv.replace(/^\uFEFF/, '');
  const lines = cleanText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length < 2) {
    return { ok: false, error: 'CSV-файл пуст или не содержит строк игроков.' };
  }

  const headers = splitCsvLine(lines[0]!).map((h) => h.trim().toLowerCase());
  const idxOf = (...names: string[]): number => {
    for (const name of names) {
      const idx = headers.indexOf(name);
      if (idx !== -1) return idx;
    }
    return -1;
  };

  const idIdx = idxOf('player_id', 'ea_id', 'eaid', 'id');
  const commonIdx = idxOf('common_name', 'name', 'short_name', 'full_name');
  const firstIdx = idxOf('first_name');
  const lastIdx = idxOf('last_name');
  const ovrIdx = idxOf('overall_rating', 'overall', 'ovr', 'rating');
  const posIdx = idxOf('position', 'pos', 'primary_position');
  const altPosIdx = idxOf('alternate_positions', 'alternative_positions', 'alt_positions', 'positions');
  const clubIdx = idxOf('club', 'club_name', 'team');
  const leagueIdx = idxOf('league', 'league_name');
  const nationIdx = idxOf('nationality', 'nation', 'nation_name', 'country');
  const typeIdx = idxOf('card_type', 'cardtype', 'rarity');
  const promoIdx = idxOf('promo_name', 'promoname', 'promo');
  const priceIdx = idxOf('coin_price', 'coinprice', 'price');
  const pacIdx = idxOf('pace', 'pac');
  const shoIdx = idxOf('shooting', 'sho');
  const pasIdx = idxOf('passing', 'pas');
  const driIdx = idxOf('dribbling', 'dri');
  const defIdx = idxOf('defending', 'def');
  const phyIdx = idxOf('physicality', 'phy');
  const gkDivIdx = idxOf('goalkeeping_diving', 'diving');
  const gkHanIdx = idxOf('goalkeeping_handling', 'handling');
  const gkKicIdx = idxOf('goalkeeping_kicking', 'kicking');
  const gkRefIdx = idxOf('goalkeeping_reflexes', 'reflexes');
  const gkPosIdx = idxOf('goalkeeping_positioning', 'positioning');

  if (ovrIdx === -1 || (commonIdx === -1 && lastIdx === -1)) {
    return {
      ok: false,
      error: 'CSV-файл не содержит обязательных колонок рейтинга (overall_rating/ovr) и имени игрока.',
    };
  }

  const normalized: DraftCard[] = [];
  const seenIds = new Set<string>();
  let droppedBelow75 = 0;

  for (let i = 1; i < lines.length; i += 1) {
    const row = splitCsvLine(lines[i]!);
    const ovr = Math.round(Number(row[ovrIdx]));
    if (!Number.isFinite(ovr) || ovr < HARD_MIN_OVR) {
      droppedBelow75 += 1;
      continue;
    }

    const common = commonIdx !== -1 ? (row[commonIdx] ?? '').trim() : '';
    const first = firstIdx !== -1 ? (row[firstIdx] ?? '').trim() : '';
    const last = lastIdx !== -1 ? (row[lastIdx] ?? '').trim() : '';
    const name = common || `${first} ${last}`.trim();
    if (!name) continue;

    const rawId = idIdx !== -1 ? (row[idIdx] ?? '').trim() : '';
    const id = rawId || `csv-${slugify(name)}-${i}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const positions: Position[] = [];
    const mainPos = posIdx !== -1 ? normalizePosition(row[posIdx]) : null;
    if (mainPos) positions.push(mainPos);
    if (altPosIdx !== -1 && row[altPosIdx]) {
      for (const token of row[altPosIdx]!.split(/[\s,;/|]+/)) {
        const parsedPos = normalizePosition(token);
        if (parsedPos && !positions.includes(parsedPos)) {
          positions.push(parsedPos);
        }
      }
    }
    if (positions.length === 0) positions.push('CM');

    const clubName = (clubIdx !== -1 ? row[clubIdx] : '')?.trim() || 'Unknown Club';
    const leagueName = (leagueIdx !== -1 ? row[leagueIdx] : '')?.trim() || 'Unknown League';
    const nationName = normalizeNationName((nationIdx !== -1 ? row[nationIdx] : '')?.trim() || 'World');
    const promoName = promoIdx !== -1 ? (row[promoIdx] ?? '').trim() || undefined : undefined;
    const cardType: CardType = resolveCardTypeFromRarity(
      null,
      (typeIdx !== -1 ? row[typeIdx] : null) ?? promoName,
      typeIdx !== -1 ? row[typeIdx] : null,
    );
    const coinPrice = priceIdx !== -1 ? Math.max(0, Math.round(Number(row[priceIdx]) || 0)) : 0;
    const isNumericEa = /^\d{2,10}$/.test(id);
    const clampedOvr = Math.min(99, ovr);
    const primaryPos = positions[0]!;
    const fallbackStats = estimateFaceStats(clampedOvr, primaryPos);

    const stats: CardFaceStats =
      primaryPos === 'GK'
        ? {
            pac: parseStatField(gkDivIdx !== -1 ? row[gkDivIdx] : undefined, fallbackStats.pac),
            sho: parseStatField(gkHanIdx !== -1 ? row[gkHanIdx] : undefined, fallbackStats.sho),
            pas: parseStatField(gkKicIdx !== -1 ? row[gkKicIdx] : undefined, fallbackStats.pas),
            dri: parseStatField(gkRefIdx !== -1 ? row[gkRefIdx] : undefined, fallbackStats.dri),
            def: parseStatField(pacIdx !== -1 ? row[pacIdx] : undefined, fallbackStats.def),
            phy: parseStatField(gkPosIdx !== -1 ? row[gkPosIdx] : undefined, fallbackStats.phy),
          }
        : {
            pac: parseStatField(pacIdx !== -1 ? row[pacIdx] : undefined, fallbackStats.pac),
            sho: parseStatField(shoIdx !== -1 ? row[shoIdx] : undefined, fallbackStats.sho),
            pas: parseStatField(pasIdx !== -1 ? row[pasIdx] : undefined, fallbackStats.pas),
            dri: parseStatField(driIdx !== -1 ? row[driIdx] : undefined, fallbackStats.dri),
            def: parseStatField(defIdx !== -1 ? row[defIdx] : undefined, fallbackStats.def),
            phy: parseStatField(phyIdx !== -1 ? row[phyIdx] : undefined, fallbackStats.phy),
          };

    const knownClubId = resolveKnownClubId(clubName);
    const knownNationId = resolveKnownNationId(nationName);

    normalized.push({
      id,
      basePlayerId: isNumericEa ? id : slugify(name),
      name,
      ovr: clampedOvr,
      positions,
      clubId: slugify(clubName),
      clubName,
      leagueId: slugify(leagueName),
      leagueName,
      nationId: slugify(nationName),
      nationName,
      cardType,
      stats,
      rarityName: promoName ?? (cardType === 'STANDARD' ? (clampedOvr >= 80 ? 'Gold Rare' : 'Gold Common') : cardType),
      promoName,
      futdbClubId: knownClubId,
      futdbNationId: knownNationId,
      clubImageUrl: knownClubId ? buildFutDbAssetProxyUrl('club', knownClubId) : undefined,
      nationImageUrl: knownNationId ? buildFutDbAssetProxyUrl('nation', knownNationId) : undefined,
      cardShell: resolveCardShellId({ cardType, ovr: clampedOvr, promoName }),
      tierCost: assignTierCost(clampedOvr, cardType, coinPrice, thresholds, ovrThresholds),
      coinPrice,
      imageUrl: isNumericEa ? buildLazyCardImageUrl(id) : undefined,
      sourceImageUrl: isNumericEa ? buildEaPortraitUrl(id) : undefined,
      imageKind: isNumericEa ? 'PORTRAIT' : undefined,
    });
  }

  if (normalized.length === 0) {
    return {
      ok: false,
      error: 'В CSV-файле не найдено ни одной карточки с рейтингом 75+ OVR.',
    };
  }

  return { ok: true, cards: normalized, droppedBelow75 };
}

/**
 * Парсит и валидирует внешнюю базу карт (JSON или CSV) со строгим фильтром ovr >= 75.
 */
export function parseExternalCardsDatabase(
  rawContent: string,
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
  ovrThresholds: OvrTierThresholds = DEFAULT_OVR_TIER_THRESHOLDS,
): { ok: true; cards: DraftCard[]; droppedBelow75: number } | { ok: false; error: string } {
  const trimmed = rawContent.replace(/^\uFEFF/, '').trim();
  if (!trimmed) {
    return { ok: false, error: 'Файл базы пуст.' };
  }

  if (!trimmed.startsWith('[') && !trimmed.startsWith('{')) {
    return parseExternalCardsCsv(trimmed, thresholds, ovrThresholds);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return { ok: false, error: 'Некорректный JSON в файле базы карточек.' };
  }

  const rootObj = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  const rawList = Array.isArray(parsed)
    ? parsed
    : rootObj && Array.isArray(rootObj.cards)
      ? rootObj.cards
      : rootObj && Array.isArray(rootObj.data)
        ? rootObj.data
        : rootObj && Array.isArray(rootObj.items)
          ? rootObj.items
          : rootObj && Array.isArray(rootObj.players)
            ? rootObj.players
            : null;

  if (!rawList || rawList.length === 0) {
    return {
      ok: false,
      error:
        'Файл должен содержать непустой массив карточек или объект { "cards" | "data" | "items": [...] }.',
    };
  }

  const normalized: DraftCard[] = [];
  const seenIds = new Set<string>();
  let droppedBelow75 = 0;

  for (let i = 0; i < rawList.length; i += 1) {
    const item = rawList[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;

    const rawOvr = item.ovr ?? item.overall ?? item.overallRating ?? item.rating;
    const ovr = Math.round(Number(rawOvr));
    if (!Number.isFinite(ovr) || ovr < HARD_MIN_OVR) {
      droppedBelow75 += 1;
      continue;
    }

    const commonName = typeof item.commonName === 'string' ? item.commonName.trim() : '';
    const fullName = `${String(item.firstName ?? '').trim()} ${String(item.lastName ?? '').trim()}`.trim();
    const name = String(item.name ?? commonName ?? fullName ?? '').trim();
    if (!name) continue;

    const rawId = item.id ?? item.eaId ?? item.playerId;
    const id =
      rawId !== undefined && rawId !== null && String(rawId).trim()
        ? String(rawId).trim()
        : `ext-${i + 1}-${slugify(name)}`;
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const rawBaseId = item.basePlayerId ?? item.basePlayerEaId ?? item.resourceBaseId ?? item.baseId;
    const basePlayerId =
      rawBaseId !== undefined && rawBaseId !== null && String(rawBaseId).trim()
        ? String(rawBaseId).trim()
        : /^\d{2,10}$/.test(id)
          ? id
          : slugify(name);

    const positions: Position[] = [];
    const pushPos = (val: unknown) => {
      if (val && typeof val === 'object') {
        const pObj = val as Record<string, unknown>;
        const p = normalizePosition(pObj.shortLabel ?? pObj.name ?? pObj.id);
        if (p && !positions.includes(p)) positions.push(p);
        return;
      }
      const p = normalizePosition(val);
      if (p && !positions.includes(p)) positions.push(p);
    };

    if (Array.isArray(item.positions)) {
      for (const p of item.positions) pushPos(p);
    }
    if (item.position !== undefined) pushPos(item.position);
    if (item.pos !== undefined) pushPos(item.pos);
    if (Array.isArray(item.positionAlternatives)) {
      for (const p of item.positionAlternatives) pushPos(p);
    }
    if (Array.isArray(item.alternativePositionIds)) {
      for (const p of item.alternativePositionIds) pushPos(p);
    }
    if (Array.isArray(item.alternatePositions)) {
      for (const p of item.alternatePositions) pushPos(p);
    }
    if (positions.length === 0) {
      positions.push('CM');
    }

    const clubName = readNestedLabel(item.clubName ?? item.club ?? item.team, 'Unknown Club');
    const clubId =
      typeof item.clubId === 'string' || typeof item.clubId === 'number'
        ? String(item.clubId)
        : readNestedId(item.club ?? item.team, clubName);

    const leagueName = readNestedLabel(item.leagueName ?? item.league, 'Unknown League');
    const leagueId =
      typeof item.leagueId === 'string' || typeof item.leagueId === 'number'
        ? String(item.leagueId)
        : readNestedId(item.league, leagueName);

    const nationName = normalizeNationName(
      readNestedLabel(item.nationName ?? item.nation ?? item.nationality ?? item.nat, 'World'),
    );
    const nationId =
      typeof item.nationId === 'string' || typeof item.nationId === 'number'
        ? String(item.nationId)
        : readNestedId(item.nation ?? item.nationality, nationName);

    const promoName =
      typeof item.promoName === 'string' && item.promoName.trim()
        ? item.promoName.trim()
        : undefined;

    const rarityObj =
      item.rarity && typeof item.rarity === 'object' ? (item.rarity as Record<string, unknown>) : null;
    const rarityName =
      (typeof item.rarityName === 'string' && item.rarityName.trim()) ||
      promoName ||
      (typeof rarityObj?.name === 'string' && rarityObj.name.trim()) ||
      undefined;

    const cardType = resolveCardTypeFromRarity(
      (item.rarityEaId ?? item.rarityId ?? rarityObj?.eaId ?? rarityObj?.id) as number | string | null,
      (rarityName ?? (typeof item.rarity === 'string' ? item.rarity : null)) as string | null,
      typeof item.cardType === 'string' ? item.cardType : null,
    );

    const rawPrice =
      item.coinPrice ??
      item.price ??
      (item.prices && typeof item.prices === 'object'
        ? (item.prices as Record<string, unknown>).ps ?? (item.prices as Record<string, unknown>).pc
        : undefined);
    const coinPrice = Number.isFinite(Number(rawPrice)) ? Math.max(0, Math.round(Number(rawPrice))) : 0;

    const clampedOvr = Math.min(99, ovr);
    const tierCost =
      item.tierCost !== undefined
        ? normalizeTierCost(item.tierCost)
        : assignTierCost(clampedOvr, cardType, coinPrice, thresholds, ovrThresholds);

    const futggFullRender = buildFutggImageUrl(
      (item.futggCardImagePath ?? item.imagePath ?? item.cardImagePath) as string | undefined,
    );
    const numericEaId = /^\d{2,10}$/.test(basePlayerId)
      ? basePlayerId
      : /^\d{2,10}$/.test(id)
        ? id
        : null;

    let sourceImageUrl: string | undefined = futggFullRender;
    let imageKind: CardImageKind | undefined = futggFullRender ? 'FULL_CARD' : undefined;

    const explicitAvatarUrl =
      typeof item.avatarUrl === 'string' && /^https?:\/\//i.test(item.avatarUrl.trim())
        ? item.avatarUrl.trim()
        : undefined;

    if (!sourceImageUrl) {
      const explicitSource =
        explicitAvatarUrl ||
        (typeof item.sourceImageUrl === 'string' && item.sourceImageUrl.trim()) ||
        (typeof item.imageUrl === 'string' && /^https?:\/\//i.test(item.imageUrl.trim())
          ? item.imageUrl.trim()
          : undefined);

      if (explicitSource && !explicitSource.includes('/player-shields/')) {
        sourceImageUrl = explicitSource;
        imageKind =
          item.imageKind === 'FULL_CARD' || item.imageKind === 'PORTRAIT'
            ? item.imageKind
            : explicitSource.includes('/player-portraits/') ||
                explicitSource.includes('/components/players/')
              ? 'PORTRAIT'
              : 'FULL_CARD';
      } else if (numericEaId) {
        sourceImageUrl = buildEaPortraitUrl(numericEaId);
        imageKind = 'PORTRAIT';
      }
    }

    const hasExplicitLocalImg =
      typeof item.imageUrl === 'string' && item.imageUrl.trim().startsWith('/');

    const imageUrl = hasExplicitLocalImg
      ? item.imageUrl!.toString().trim()
      : sourceImageUrl
        ? buildLazyCardImageUrl(id)
        : undefined;

    if (
      !imageKind &&
      (imageUrl?.startsWith('/api/card-image/') || imageUrl?.startsWith('/api/futdb/player-image/'))
    ) {
      imageKind = 'PORTRAIT';
    }

    const rawStats =
      item.stats && typeof item.stats === 'object' ? (item.stats as Record<string, unknown>) : null;
    const fallbackStats = estimateFaceStats(clampedOvr, positions[0]!);
    const stats: CardFaceStats = rawStats
      ? {
          pac: parseStatField(rawStats.pac, fallbackStats.pac),
          sho: parseStatField(rawStats.sho, fallbackStats.sho),
          pas: parseStatField(rawStats.pas, fallbackStats.pas),
          dri: parseStatField(rawStats.dri, fallbackStats.dri),
          def: parseStatField(rawStats.def, fallbackStats.def),
          phy: parseStatField(rawStats.phy, fallbackStats.phy),
        }
      : {
          pac: parseStatField(item.pace ?? item.diving, fallbackStats.pac),
          sho: parseStatField(item.shooting ?? item.handling, fallbackStats.sho),
          pas: parseStatField(item.passing ?? item.kicking, fallbackStats.pas),
          dri: parseStatField(item.dribbling ?? item.reflexes, fallbackStats.dri),
          def: parseStatField(item.defending ?? item.speed, fallbackStats.def),
          phy: parseStatField(item.physicality ?? item.positioning, fallbackStats.phy),
        };

    const rawTeamObj =
      item.team && typeof item.team === 'object' ? (item.team as Record<string, unknown>) : null;
    const rawNationObj =
      item.nationality && typeof item.nationality === 'object'
        ? (item.nationality as Record<string, unknown>)
        : null;

    const clubSourceImageUrl =
      (typeof item.clubSourceImageUrl === 'string' && /^https?:\/\//i.test(item.clubSourceImageUrl.trim())
        ? item.clubSourceImageUrl.trim()
        : undefined) ??
      (typeof rawTeamObj?.imageUrl === 'string' && /^https?:\/\//i.test(rawTeamObj.imageUrl.trim())
        ? rawTeamObj.imageUrl.trim()
        : undefined);

    const nationSourceImageUrl =
      (typeof item.nationSourceImageUrl === 'string' &&
      /^https?:\/\//i.test(item.nationSourceImageUrl.trim())
        ? item.nationSourceImageUrl.trim()
        : undefined) ??
      (typeof rawNationObj?.imageUrl === 'string' &&
      /^https?:\/\//i.test(rawNationObj.imageUrl.trim())
        ? rawNationObj.imageUrl.trim()
        : undefined);

    const numericClubFromObj =
      rawTeamObj?.id !== undefined && Number.isFinite(Number(rawTeamObj.id)) && Number(rawTeamObj.id) > 0
        ? Math.round(Number(rawTeamObj.id))
        : undefined;
    const numericNationFromObj =
      rawNationObj?.id !== undefined &&
      Number.isFinite(Number(rawNationObj.id)) &&
      Number(rawNationObj.id) > 0
        ? Math.round(Number(rawNationObj.id))
        : undefined;

    const futdbClubId =
      typeof item.futdbClubId === 'number'
        ? item.futdbClubId
        : numericClubFromObj ?? resolveKnownClubId(clubName);
    const futdbNationId =
      typeof item.futdbNationId === 'number'
        ? item.futdbNationId
        : numericNationFromObj ?? resolveKnownNationId(nationName);
    const futdbLeagueId = typeof item.futdbLeagueId === 'number' ? item.futdbLeagueId : undefined;

    normalized.push({
      id,
      basePlayerId,
      name,
      ovr: clampedOvr,
      positions,
      clubId,
      clubName,
      leagueId,
      leagueName,
      nationId,
      nationName,
      cardType,
      stats,
      rarityName: rarityName ?? (cardType === 'STANDARD' ? (clampedOvr >= 80 ? 'Gold Rare' : 'Gold Common') : cardType),
      promoName,
      futdbPlayerId: typeof item.futdbPlayerId === 'number' ? item.futdbPlayerId : undefined,
      futdbClubId,
      futdbNationId,
      futdbLeagueId,
      clubImageUrl:
        typeof item.clubImageUrl === 'string'
          ? item.clubImageUrl
          : futdbClubId
            ? buildFutDbAssetProxyUrl('club', futdbClubId)
            : undefined,
      clubSourceImageUrl,
      nationImageUrl:
        typeof item.nationImageUrl === 'string'
          ? item.nationImageUrl
          : futdbNationId
            ? buildFutDbAssetProxyUrl('nation', futdbNationId)
            : undefined,
      nationSourceImageUrl,
      leagueImageUrl:
        typeof item.leagueImageUrl === 'string'
          ? item.leagueImageUrl
          : futdbLeagueId
            ? buildFutDbAssetProxyUrl('league', futdbLeagueId)
            : undefined,
      cardShell: resolveCardShellId({ cardType, ovr: clampedOvr, promoName, rarityName }),
      tierCost,
      coinPrice,
      imageUrl,
      sourceImageUrl,
      imageKind,
    });
  }

  if (normalized.length === 0) {
    return {
      ok: false,
      error:
        droppedBelow75 > 0
          ? `Все ${droppedBelow75} карт в файле имели рейтинг ниже 75 OVR и были отброшены (правило 75+).`
          : 'Не удалось распознать ни одной валидной карточки 75+ OVR в файле.',
    };
  }

  return { ok: true, cards: normalized.map(migrateEaCardPortrait), droppedBelow75 };
}

/** Сериализация готового пака раундов и Пандоры в JSON для экспорта */
export function serializeDraftPackFile(
  pack: GeneratedDraftPack,
  customCards?: DraftCard[],
): string {
  const payload: ExportedDraftPackFile = {
    version: 1,
    exportedAt: new Date().toISOString(),
    formationId: pack.formationId,
    pack,
    customCards: customCards && customCards.length > 0 ? customCards : undefined,
  };
  return JSON.stringify(payload, null, 2);
}

/** Валидация и импорт готового пака раундов из JSON */
export function parseImportedDraftPack(
  rawJson: string,
):
  | { ok: true; pack: GeneratedDraftPack; customCards: DraftCard[] }
  | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: 'Некорректный JSON-файл пака.' };
  }

  if (!parsed || typeof parsed !== 'object') {
    return { ok: false, error: 'Неверная структура файла пака.' };
  }

  const obj = parsed as Partial<ExportedDraftPackFile> & Partial<GeneratedDraftPack>;
  const candidatePack = (obj.pack ?? obj) as Partial<GeneratedDraftPack>;

  if (
    !candidatePack.formationId ||
    !(candidatePack.formationId in FORMATIONS) ||
    !Array.isArray(candidatePack.rounds) ||
    candidatePack.rounds.length < 4 ||
    !candidatePack.pandoraPool ||
    !Array.isArray(candidatePack.pandoraPool.good) ||
    !Array.isArray(candidatePack.pandoraPool.weak)
  ) {
    return {
      ok: false,
      error:
        'Файл не соответствует формату пака EA FC 27 Fantasy Draft (проверьте rounds и pandoraPool).',
    };
  }

  const pack = candidatePack as GeneratedDraftPack;
  return {
    ok: true,
    pack: {
      ...pack,
      rounds: pack.rounds.map((round) => ({
        ...round,
        cards: round.cards.map(migrateEaCardPortrait),
      })),
      pandoraPool: {
        good: pack.pandoraPool.good.map(migrateEaCardPortrait),
        weak: pack.pandoraPool.weak.map(migrateEaCardPortrait),
      },
    },
    customCards: Array.isArray(obj.customCards)
      ? obj.customCards.filter((c) => Number(c?.ovr) >= HARD_MIN_OVR).map(migrateEaCardPortrait)
      : [],
  };
}

/** Собирает сводку состава для экрана итогов и истории матчей */
export function buildSquadSummary(player: PlayerDraftState): MatchSquadSummary {
  const startingCards = player.optimalSquad.startingAssignments
    .map((a) => a.card)
    .filter((c): c is DraftCard => Boolean(c));
  const benched = player.optimalSquad.benchedCard;
  const startingBudget = player.startingBudget || 100;
  const spentBudget = Math.max(0, startingBudget - player.budget);
  const budgetSpentPercent =
    startingBudget > 0 ? Math.round((spentBudget / startingBudget) * 100) : 0;

  const allSquadCards = benched ? [...startingCards, benched] : startingCards;
  const totalCoinPrice = allSquadCards.reduce((sum, card) => sum + card.coinPrice, 0);

  return {
    playerName: player.name,
    side: player.side,
    formationId: player.formation.id,
    totalChemistry: player.optimalSquad.totalChemistry,
    averageOvr: player.optimalSquad.chemistry.averageOvr,
    totalOvr: player.optimalSquad.totalOvr,
    startingBudget,
    spentBudget,
    remainingBudget: player.budget,
    budgetSpentPercent,
    totalCoinPrice,
    usedPandora: player.pandoraUsed,
    startingCardIds: startingCards.map((c) => c.id),
    startingCardNames: startingCards.map((c) => `${c.name} (${c.ovr})`),
    benchedCardId: benched?.id ?? null,
    benchedCardName: benched ? `${benched.name} (${benched.ovr})` : null,
  };
}

/** Формирует запись истории матча из завершённого драфта и счёта двух матчей */
export function createMatchHistoryEntry(
  draft: DraftState,
  legs: TwoLegMatchScore,
): MatchHistoryEntry {
  const red = buildSquadSummary(draft.players.RED);
  const blue = buildSquadSummary(draft.players.BLUE);

  let winner: PlayerSide | 'DRAW' = 'DRAW';
  let nextStageBonusWinner: PlayerSide | null = null;
  if (legs.totalRedGoals > legs.totalBlueGoals) {
    winner = 'RED';
    nextStageBonusWinner = 'RED';
  } else if (legs.totalBlueGoals > legs.totalRedGoals) {
    winner = 'BLUE';
    nextStageBonusWinner = 'BLUE';
  }

  return {
    id: `match-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    playedAt: new Date().toISOString(),
    formationId: draft.formation.id,
    appMode: draft.settings.appMode,
    red,
    blue,
    score: {
      redGoals: legs.totalRedGoals,
      blueGoals: legs.totalBlueGoals,
    },
    legs,
    winner,
    nextStageBonusWinner,
  };
}

/** Агрегированная статистика H2H против каждого соперника */
export interface H2HOpponentRecord {
  pairKey: string;
  playerA: string;
  playerB: string;
  matches: number;
  winsA: number;
  winsB: number;
  draws: number;
  goalsA: number;
  goalsB: number;
}

export function computeH2HStats(history: readonly MatchHistoryEntry[]): H2HOpponentRecord[] {
  const map = new Map<string, H2HOpponentRecord>();

  for (const entry of history) {
    const names = [entry.red.playerName.trim(), entry.blue.playerName.trim()];
    const sorted = [...names].sort((a, b) => a.localeCompare(b, 'ru'));
    const playerA = sorted[0]!;
    const playerB = sorted[1]!;
    const pairKey = `${playerA.toLowerCase()}__vs__${playerB.toLowerCase()}`;

    const record = map.get(pairKey) ?? {
      pairKey,
      playerA,
      playerB,
      matches: 0,
      winsA: 0,
      winsB: 0,
      draws: 0,
      goalsA: 0,
      goalsB: 0,
    };

    record.matches += 1;
    const redIsA = entry.red.playerName.trim() === playerA;
    const redGoals = entry.legs?.totalRedGoals ?? entry.score?.redGoals ?? 0;
    const blueGoals = entry.legs?.totalBlueGoals ?? entry.score?.blueGoals ?? 0;

    if (redIsA) {
      record.goalsA += redGoals;
      record.goalsB += blueGoals;
      if (entry.winner === 'RED') record.winsA += 1;
      else if (entry.winner === 'BLUE') record.winsB += 1;
      else record.draws += 1;
    } else {
      record.goalsA += blueGoals;
      record.goalsB += redGoals;
      if (entry.winner === 'BLUE') record.winsA += 1;
      else if (entry.winner === 'RED') record.winsB += 1;
      else record.draws += 1;
    }

    map.set(pairKey, record);
  }

  return Array.from(map.values()).sort((a, b) => b.matches - a.matches);
}

export function formatCoinsReadable(coins: number): string {
  if (coins >= 1_000_000) {
    return `${(coins / 1_000_000).toFixed(2)}M`;
  }
  if (coins >= 1_000) {
    return `${Math.round(coins / 1_000)}K`;
  }
  return String(coins);
}

/** Генерирует красивый текст итоговых составов для Telegram / Discord */
export function formatDraftSummaryText(draft: DraftState, legs?: TwoLegMatchScore): string {
  const redSummary = buildSquadSummary(draft.players.RED);
  const blueSummary = buildSquadSummary(draft.players.BLUE);

  const renderTeamBlock = (
    label: string,
    player: PlayerDraftState,
    summary: MatchSquadSummary,
  ) => {
    const lines = player.optimalSquad.startingAssignments.map(({ slot, card }) => {
      if (!card) return `  • ${slot.label}: —`;
      return `  • ${slot.label}: ${card.name} (${card.ovr} OVR · ${card.tierCost} PTS)`;
    });
    if (player.optimalSquad.benchedCard) {
      const b = player.optimalSquad.benchedCard;
      lines.push(`  • Запас (12-й): ${b.name} (${b.ovr} OVR)`);
    }
    return [
      `${label} ${summary.playerName} [${summary.formationId}]`,
      `Химия: ${summary.totalChemistry}/33 | Ср. OVR: ${summary.averageOvr} | Бюджет: ${summary.spentBudget}/${summary.startingBudget} PTS (${summary.budgetSpentPercent}%) | Монеты: ${formatCoinsReadable(summary.totalCoinPrice)}`,
      ...lines,
    ].join('\n');
  };

  const parts = [
    `⚽ EA FC 27 Fantasy Draft — Итоги составов`,
    '',
    renderTeamBlock('🔴', draft.players.RED, redSummary),
    '',
    renderTeamBlock('🔵', draft.players.BLUE, blueSummary),
  ];

  if (legs) {
    const winnerText =
      legs.totalRedGoals > legs.totalBlueGoals
        ? `🏆 Победитель: ${redSummary.playerName} (+7 PTS на следующую стадию)`
        : legs.totalBlueGoals > legs.totalRedGoals
          ? `🏆 Победитель: ${blueSummary.playerName} (+7 PTS на следующую стадию)`
          : '🤝 Ничья по сумме двух матчей';

    parts.push(
      '',
      `📊 Счёт 2 матчей: Матч 1 (${legs.match1.redGoals}:${legs.match1.blueGoals}), Матч 2 (${legs.match2.redGoals}:${legs.match2.blueGoals}) → Итог ${legs.totalRedGoals}:${legs.totalBlueGoals}`,
      winnerText,
    );
  }

  return parts.join('\n');
}

export function mergeDraftSettings(
  base: DraftSettings,
  partial?: Partial<DraftSettings>,
): DraftSettings {
  if (!partial) return base;
  const formationId: FormationId =
    partial.formationId && partial.formationId in FORMATIONS
      ? partial.formationId
      : base.formationId;
  const redFormationId: FormationId =
    partial.redFormationId && partial.redFormationId in FORMATIONS
      ? partial.redFormationId
      : formationId;
  const blueFormationId: FormationId =
    partial.blueFormationId && partial.blueFormationId in FORMATIONS
      ? partial.blueFormationId
      : formationId;
  const useIndividualFormations = Boolean(partial.useIndividualFormations);
  const formationSelectionMode =
    partial.formationSelectionMode === 'veto' || partial.formationSelectionMode === 'fixed'
      ? partial.formationSelectionMode
      : base.formationSelectionMode === 'veto'
        ? 'veto'
        : 'fixed';
  const formationVetoPoolSize = normalizeVetoPoolSize(
    partial.formationVetoPoolSize ?? base.formationVetoPoolSize,
  );
  const formationVetoFirstBan =
    partial.formationVetoFirstBan === 'RED' ||
    partial.formationVetoFirstBan === 'BLUE' ||
    partial.formationVetoFirstBan === 'RANDOM'
      ? partial.formationVetoFirstBan
      : (base.formationVetoFirstBan ?? 'RANDOM');
  const leagueFilter = normalizeLeagueFilter(partial.leagueFilter ?? base.leagueFilter);
  const poolLabel =
    partial.poolLabel ??
    (partial.leagueFilter ? formatLeaguePoolLabel(leagueFilter) : base.poolLabel) ??
    formatLeaguePoolLabel(leagueFilter);
  const paceFilter = normalizePaceFilter(partial.paceFilter ?? base.paceFilter);
  const paceLabel =
    partial.paceLabel !== undefined
      ? partial.paceLabel
      : (formatPaceFilterBadge(paceFilter) ?? undefined);
  return {
    ...base,
    ...partial,
    ggTierGrading: normalizeGgTierGrading(partial.ggTierGrading ?? base.ggTierGrading),
    leagueFilter,
    poolLabel,
    paceFilter,
    paceLabel,
    formationSelectionMode,
    formationVetoPoolSize,
    formationVetoFirstBan,
    formationId: useIndividualFormations && formationSelectionMode !== 'veto' ? redFormationId : formationId,
    useIndividualFormations: formationSelectionMode === 'veto' ? false : useIndividualFormations,
    redFormationId: useIndividualFormations && formationSelectionMode !== 'veto' ? redFormationId : formationId,
    blueFormationId: useIndividualFormations && formationSelectionMode !== 'veto' ? blueFormationId : formationId,
  };
}
