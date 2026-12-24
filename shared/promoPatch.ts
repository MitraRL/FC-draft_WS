import {
  DEFAULT_TIER_THRESHOLDS,
  assignTierCost,
  buildLazyCardImageUrl,
  normalizePosition,
  normalizeTierThresholds,
  resolveCardShellId,
  resolveCardTypeFromRarity,
} from './tierEngine';
import {
  HARD_MIN_OVR,
  TIER_COSTS,
  type CardFaceStats,
  type CardShellId,
  type CardType,
  type DraftCard,
  type Position,
  type PromoPatchApplyResult,
  type PromoPatchItem,
  type TierCost,
  type TierPriceThresholds,
} from './types';

function normalizeNameForSearch(value: string): string {
  return value
    .replace(/[øØ]/g, 'o')
    .replace(/[đĐ]/g, 'd')
    .replace(/[łŁ]/g, 'l')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9а-яё\s]+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function slugifyToken(value: string): string {
  const clean = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return clean || 'PROMO';
}

function normalizeOptionalTier(raw: unknown): TierCost | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  if (!Number.isFinite(num)) return undefined;
  if (TIER_COSTS.includes(num as TierCost)) return num as TierCost;
  if (num >= 14) return 15;
  if (num >= 11) return 12;
  if (num >= 8) return 10;
  if (num >= 4) return 5;
  if (num >= 2) return 3;
  return 1;
}

/**
 * Ищет базовую карту игрока в текущей базе EA FC 27 (2 555+ игроков):
 * 1) Точное совпадение по `basePlayerId` или `id` (с приоритетом STANDARD-карты с портретом)
 * 2) Точное нормализованное совпадение имени (без диакритики)
 * 3) Нечёткое совпадение по токенам фамилии/имени
 */
export function findBaseCardForPromoPatch(
  item: Pick<PromoPatchItem, 'basePlayerId' | 'baseName'>,
  database: readonly DraftCard[],
): DraftCard | null {
  const preferBase = (matches: DraftCard[]): DraftCard | null => {
    if (matches.length === 0) return null;
    const sorted = [...matches].sort((a, b) => {
      const aStd = a.cardType === 'STANDARD' ? 0 : 1;
      const bStd = b.cardType === 'STANDARD' ? 0 : 1;
      if (aStd !== bStd) return aStd - bStd;
      const aImg = a.imageUrl ? 0 : 1;
      const bImg = b.imageUrl ? 0 : 1;
      if (aImg !== bImg) return aImg - bImg;
      return b.ovr - a.ovr;
    });
    return sorted[0] ?? null;
  };

  if (
    item.basePlayerId !== undefined &&
    item.basePlayerId !== null &&
    String(item.basePlayerId).trim() !== ''
  ) {
    const targetId = String(item.basePlayerId).trim();
    const byId = database.filter((c) => c.basePlayerId === targetId || c.id === targetId);
    const found = preferBase(byId);
    if (found) return found;
  }

  const rawName = String(item.baseName ?? '').trim();
  if (!rawName) return null;

  const targetNorm = normalizeNameForSearch(rawName);
  if (!targetNorm) return null;

  const exactMatches = database.filter((c) => normalizeNameForSearch(c.name) === targetNorm);
  const exactFound = preferBase(exactMatches);
  if (exactFound) return exactFound;

  const queryTokens = targetNorm.split(' ').filter((t) => t.length >= 2);
  if (queryTokens.length > 0) {
    const tokenMatches = database.filter((c) => {
      const cardNorm = normalizeNameForSearch(c.name);
      return queryTokens.every((tok) => cardNorm.includes(tok));
    });
    const tokenFound = preferBase(tokenMatches);
    if (tokenFound) return tokenFound;
  }

  const reverseMatches = database.filter((c) => {
    const cardNorm = normalizeNameForSearch(c.name);
    return cardNorm.length >= 4 && targetNorm.includes(cardNorm);
  });
  return preferBase(reverseMatches);
}

/**
 * Создаёт пользовательскую промо-карту на основе существующей карты из базы EA FC 27:
 * - сохраняет `basePlayerId` базовой карты (запрет дублей одного игрока в составе);
 * - переносит ТОЧНЫЕ `imageUrl`, `sourceImageUrl`, `clubImageUrl`, `clubSourceImageUrl`,
 *   `nationImageUrl`, `nationSourceImageUrl`, клуб, лигу, нацию и масштабирует 6 статов.
 */
export function createPromoCardFromBase(
  baseCard: DraftCard,
  options: {
    ovr: number;
    promoName?: string;
    cardType?: CardType;
    cardShell?: CardShellId;
    positions?: Array<Position | string>;
    tierCost?: TierCost | number;
    coinPrice?: number;
    clubName?: string;
    leagueName?: string;
    nationName?: string;
    imageUrl?: string;
    stats?: CardFaceStats;
  },
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
): DraftCard | null {
  const safeOvr = Math.round(Number(options.ovr));
  if (!Number.isFinite(safeOvr) || safeOvr < HARD_MIN_OVR) {
    return null;
  }

  const clampedOvr = Math.min(99, safeOvr);
  const normalizedThresholds = normalizeTierThresholds(thresholds);
  const cleanPromoName = (options.promoName ?? 'PROMO').trim() || 'PROMO';
  const promoSlug = slugifyToken(cleanPromoName).toUpperCase();

  let cardType: CardType;
  if (options.cardType) {
    cardType = options.cardType;
  } else {
    cardType = resolveCardTypeFromRarity(null, cleanPromoName, null);
    if (cardType === 'STANDARD') {
      cardType = 'PROMO';
    }
  }
  if (cleanPromoName.toUpperCase().startsWith('TOTW') && cardType === 'PROMO') {
    cardType = 'TOTW';
  }

  const resolvedPositions: Position[] = [];
  if (Array.isArray(options.positions) && options.positions.length > 0) {
    for (const rawPos of options.positions) {
      const parsed = normalizePosition(rawPos);
      if (parsed && !resolvedPositions.includes(parsed)) {
        resolvedPositions.push(parsed);
      }
    }
  }
  const positions = resolvedPositions.length > 0 ? resolvedPositions : [...baseCard.positions];

  const coinPrice =
    options.coinPrice !== undefined && Number.isFinite(Number(options.coinPrice))
      ? Math.max(0, Math.round(Number(options.coinPrice)))
      : 0;

  const explicitTier = normalizeOptionalTier(options.tierCost);
  const tierCost =
    explicitTier ?? assignTierCost(clampedOvr, cardType, coinPrice, normalizedThresholds);

  const resolvedBaseId = baseCard.basePlayerId || baseCard.id;
  const uniqueId = `${resolvedBaseId}_${promoSlug}_${clampedOvr}`;

  const customImage = options.imageUrl?.trim();
  const imageUrl = customImage
    ? customImage
    : baseCard.imageUrl ?? (/^\d{2,10}$/.test(resolvedBaseId) ? buildLazyCardImageUrl(resolvedBaseId) : undefined);

  // Строго переносим проверенный sourceImageUrl от базовой карты — без подстановки шаблонов наугад
  const sourceImageUrl = customImage ? customImage : baseCard.sourceImageUrl;

  const clubChanged = Boolean(options.clubName?.trim() && options.clubName.trim() !== baseCard.clubName);
  const nationChanged = Boolean(options.nationName?.trim() && options.nationName.trim() !== baseCard.nationName);
  const clubName = options.clubName?.trim() || baseCard.clubName;
  const leagueName = options.leagueName?.trim() || baseCard.leagueName;
  const nationName = options.nationName?.trim() || baseCard.nationName;

  const cardShell = resolveCardShellId({
    cardType,
    ovr: clampedOvr,
    promoName: cleanPromoName,
    rarityName: cleanPromoName,
    cardShell: options.cardShell,
  });

  const stats = options.stats;

  return {
    id: uniqueId,
    basePlayerId: resolvedBaseId,
    name: baseCard.name,
    ovr: clampedOvr,
    positions,
    clubId: clubChanged ? slugifyToken(clubName).toLowerCase() : baseCard.clubId,
    clubName,
    leagueId: options.leagueName?.trim() ? slugifyToken(leagueName).toLowerCase() : baseCard.leagueId,
    leagueName,
    nationId: nationChanged ? slugifyToken(nationName).toLowerCase() : baseCard.nationId,
    nationName,
    futdbClubId: clubChanged ? undefined : baseCard.futdbClubId,
    futdbNationId: nationChanged ? undefined : baseCard.futdbNationId,
    futdbLeagueId: baseCard.futdbLeagueId,
    clubImageUrl: clubChanged ? undefined : baseCard.clubImageUrl,
    clubSourceImageUrl: clubChanged ? undefined : baseCard.clubSourceImageUrl,
    nationImageUrl: nationChanged ? undefined : baseCard.nationImageUrl,
    nationSourceImageUrl: nationChanged ? undefined : baseCard.nationSourceImageUrl,
    leagueImageUrl: baseCard.leagueImageUrl,
    cardType,
    rarityName: cleanPromoName,
    promoName: cleanPromoName,
    cardShell,
    stats,
    tierCost,
    coinPrice,
    imageUrl,
    sourceImageUrl,
    imageKind:
      customImage &&
      !customImage.includes('player-portraits') &&
      !customImage.includes('/components/players/')
        ? 'FULL_CARD'
        : 'PORTRAIT',
  };
}

/** Разбирает текст/JSON короткого Промо-патча (массив или объект { patch / cards / items }) */
export function parsePromoPatchJson(
  rawJson: string,
): { ok: true; items: PromoPatchItem[] } | { ok: false; error: string } {
  const clean = rawJson.replace(/^\uFEFF/, '').trim();
  if (!clean) {
    return { ok: false, error: 'Вставьте JSON промо-патча перед импортом.' };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(clean);
  } catch {
    return { ok: false, error: 'Некорректный JSON в промо-патче (проверьте скобки и запятые).' };
  }

  const rawList = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? ((parsed as Record<string, unknown>).patch ??
        (parsed as Record<string, unknown>).cards ??
        (parsed as Record<string, unknown>).items ??
        [parsed])
      : null;

  if (!Array.isArray(rawList) || rawList.length === 0) {
    return { ok: false, error: 'Промо-патч должен быть непустым JSON-массивом объектов.' };
  }

  const items: PromoPatchItem[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const ovr = Number(obj.ovr ?? obj.overall ?? obj.rating);
    if (!Number.isFinite(ovr)) continue;

    items.push({
      baseName:
        typeof obj.baseName === 'string'
          ? obj.baseName
          : typeof obj.name === 'string'
            ? obj.name
            : undefined,
      basePlayerId:
        obj.basePlayerId !== undefined
          ? (obj.basePlayerId as string | number)
          : obj.eaId !== undefined
            ? (obj.eaId as string | number)
            : undefined,
      ovr,
      promoName:
        typeof obj.promoName === 'string'
          ? obj.promoName
          : typeof obj.promo === 'string'
            ? obj.promo
            : undefined,
      cardType:
        typeof obj.cardType === 'string' ? (obj.cardType.trim().toUpperCase() as CardType) : undefined,
      cardShell: typeof obj.cardShell === 'string' ? (obj.cardShell.trim() as CardShellId) : undefined,
      positions: Array.isArray(obj.positions) ? (obj.positions as string[]) : undefined,
      tierCost: obj.tierCost !== undefined ? Number(obj.tierCost) : undefined,
      coinPrice:
        obj.coinPrice !== undefined
          ? Number(obj.coinPrice)
          : obj.price !== undefined
            ? Number(obj.price)
            : undefined,
      clubName: typeof obj.clubName === 'string' ? obj.clubName : undefined,
      leagueName: typeof obj.leagueName === 'string' ? obj.leagueName : undefined,
      nationName: typeof obj.nationName === 'string' ? obj.nationName : undefined,
      imageUrl: typeof obj.imageUrl === 'string' ? obj.imageUrl : undefined,
    });
  }

  if (items.length === 0) {
    return {
      ok: false,
      error: 'В промо-патче не найдено валидных записей с полем ovr и baseName / basePlayerId.',
    };
  }

  return { ok: true, items };
}

/** Применяет Промо-патч поверх текущей базы EA FC 27 (строго 75+ OVR) */
export function applyPromoPatch(
  items: readonly PromoPatchItem[],
  currentDatabase: readonly DraftCard[],
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
): PromoPatchApplyResult {
  const normalizedThresholds = normalizeTierThresholds(thresholds);
  const createdCards: DraftCard[] = [];
  const unmatchedItems: string[] = [];
  let droppedBelow75 = 0;

  const mergedMap = new Map<string, DraftCard>();
  for (const existing of currentDatabase) {
    if (existing.ovr >= HARD_MIN_OVR) {
      mergedMap.set(existing.id, existing);
    }
  }

  for (const item of items) {
    const ovr = Math.round(Number(item.ovr));
    if (!Number.isFinite(ovr) || ovr < HARD_MIN_OVR) {
      droppedBelow75 += 1;
      continue;
    }

    const baseCard = findBaseCardForPromoPatch(item, currentDatabase);
    if (!baseCard) {
      unmatchedItems.push(String(item.baseName ?? item.basePlayerId ?? 'Неизвестный игрок'));
      continue;
    }

    const created = createPromoCardFromBase(baseCard, item, normalizedThresholds);
    if (!created) {
      droppedBelow75 += 1;
      continue;
    }

    createdCards.push(created);
    mergedMap.set(created.id, created);
  }

  const mergedDatabase = Array.from(mergedMap.values()).sort(
    (a, b) => b.ovr - a.ovr || b.tierCost - a.tierCost,
  );

  return {
    createdCards,
    mergedDatabase,
    matchedCount: createdCards.length,
    unmatchedItems,
    droppedBelow75,
  };
}

/** Готовый пример Промо-патча для кнопки «Вставить пример» в интерфейсе Настроек */
export const SAMPLE_PROMO_PATCH_JSON = JSON.stringify(
  [
    {
      baseName: 'Kylian Mbappé',
      basePlayerId: '231747',
      ovr: 94,
      promoName: 'TOTW',
      cardType: 'TOTW',
      positions: ['ST', 'LW'],
      tierCost: 15,
      coinPrice: 1800000,
    },
    {
      baseName: 'Lamine Yamal',
      ovr: 93,
      promoName: 'Thunderstruck',
      cardType: 'PROMO',
      positions: ['RW', 'ST'],
      tierCost: 15,
      coinPrice: 1650000,
    },
    {
      baseName: 'Rodri',
      ovr: 92,
      promoName: 'Winter Wildcards',
      cardType: 'PROMO',
      positions: ['CDM', 'CM'],
    },
  ],
  null,
  2,
);
