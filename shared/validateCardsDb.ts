import {
  HARD_MIN_OVR,
  type CardsDbValidationReport,
  type DraftCard,
  type TransferSpotCheck,
} from './types';

/**
 * Игроки / Кумиры прошлых частей игры (FC 25 / FC 26), удалённые из актуального ростера EA FC 27.
 * Любые карточки с этими basePlayerId запрещены в базе EA FC 27.
 */
export const REMOVED_FC27_PLAYER_IDS = new Set<string>([
  '238380', // Lev Yashin — удалён из EA FC 27
]);

/**
 * Шаблоны устаревших синтетических/выдуманных ID из прошлых версий приложения,
 * которых не существует в официальном API EA FC 27 / FUT-DB.
 */
const SYNTHETIC_LEGACY_ID_PATTERNS: readonly RegExp[] = [
  /^\d+_FC27_(?:ICON|HERO)_\d{2}$/i,
  /^\d+_(?:WW|TS|BARCLAYS)_(?:ICON|HERO)_\d{2}$/i,
  /^\d+_(?:WW|TS|SCREAM|TOTW1[0-4])_\d{2}$/i,
  /^\d+_(?:ICON|HERO|PROMO|TOTW)_\d{2}$/i,
];

/** Проверяет, является ли ID карточки устаревшей синтетической заглушкой */
export function isSyntheticLegacyCardId(id: string): boolean {
  const clean = String(id ?? '').trim();
  if (!clean) return false;
  return SYNTHETIC_LEGACY_ID_PATTERNS.some((re) => re.test(clean));
}

/** Проверяет, относится ли карточка к удалённым из EA FC 27 или синтетическим заглушкам */
export function isForbiddenLegacyCard(card: Pick<DraftCard, 'id' | 'basePlayerId' | 'name'>): boolean {
  const baseId = String(card.basePlayerId ?? '').trim();
  const id = String(card.id ?? '').trim();
  if (REMOVED_FC27_PLAYER_IDS.has(baseId) || REMOVED_FC27_PLAYER_IDS.has(id)) {
    return true;
  }
  if (isSyntheticLegacyCardId(id)) {
    return true;
  }
  if (/\byashin\b/i.test(card.name ?? '')) {
    return true;
  }
  return false;
}

const KEY_TRANSFER_SPOT_CHECKS: readonly string[] = [
  'Milan Škriniar',
  'Gianluigi Donnarumma',
  'Rodri',
  'Alexia Putellas',
  'Emiliano Martínez',
  'Konstantinos Tzolakis',
  'Lamine Yamal',
  'Kylian Mbappé',
];

function normalizeForMatch(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function hasValidStats(card: DraftCard): boolean {
  const s = card.stats;
  if (!s) return false;
  return [s.pac, s.sho, s.pas, s.dri, s.def, s.phy]
    .every(value => Number.isInteger(value) && value >= 1 && value <= 99);
}

/**
 * Полная структурная валидация локальной базы карточек EA FC 27:
 * - проверяет отсутствие карт < 75 OVR;
 * - проверяет отсутствие удалённых из FC 27 (Яшин и др.) и синтетических промо-заглушек;
 * - проверяет привязку портретов, клубов, эмблем, флагов наций и 6 лицевых статов;
 * - выводит контрольную сверку ключевых трансферных игроков сезона 2026/27.
 */
export function validateCardsDb(cards: readonly DraftCard[]): CardsDbValidationReport {
  let goldCount = 0;
  let iconCount = 0;
  let heroCount = 0;
  let promoCount = 0;
  let totwCount = 0;
  let below75Count = 0;
  let duplicateIdCount = 0;

  const seenIds = new Set<string>();
  const removedOrSyntheticIds: string[] = [];
  const missingPortraitIds: string[] = [];
  const missingClubOrEmblemIds: string[] = [];
  const missingNationOrFlagIds: string[] = [];
  const missingStatsIds: string[] = [];

  for (const card of cards) {
    if (!card || typeof card !== 'object') continue;

    if (seenIds.has(card.id)) {
      duplicateIdCount += 1;
    } else {
      seenIds.add(card.id);
    }

    if (!Number.isFinite(card.ovr) || card.ovr < HARD_MIN_OVR) {
      below75Count += 1;
    }

    if (card.cardType === 'ICON') iconCount += 1;
    else if (card.cardType === 'HERO') heroCount += 1;
    else if (card.cardType === 'TOTW') totwCount += 1;
    else if (card.cardType === 'PROMO') promoCount += 1;
    else goldCount += 1;

    if (isForbiddenLegacyCard(card)) {
      removedOrSyntheticIds.push(`${card.id} (${card.name})`);
    }

    const hasPortrait = Boolean(card.imageUrl?.trim()) && Boolean(card.sourceImageUrl?.trim() || card.imageUrl?.startsWith('/api/futdb/') || card.imageUrl?.startsWith('/cards/'));
    if (!hasPortrait) {
      missingPortraitIds.push(`${card.id} (${card.name})`);
    }

    const isLegend = card.cardType === 'ICON' || card.cardType === 'HERO';
    const hasClub =
      Boolean(card.clubName?.trim()) &&
      card.clubName !== 'Unknown Club' &&
      (isLegend || Boolean(card.clubImageUrl?.trim() || card.clubSourceImageUrl?.trim()));
    if (!hasClub) {
      missingClubOrEmblemIds.push(`${card.id} (${card.name}: ${card.clubName || 'нет клуба'})`);
    }

    const hasNation =
      Boolean(card.nationName?.trim()) &&
      card.nationName !== 'World' &&
      Boolean(card.nationImageUrl?.trim() || card.nationSourceImageUrl?.trim());
    if (!hasNation) {
      missingNationOrFlagIds.push(`${card.id} (${card.name}: ${card.nationName || 'нет нации'})`);
    }

    if (!hasValidStats(card)) {
      missingStatsIds.push(`${card.id} (${card.name})`);
    }
  }

  const transferChecks: TransferSpotCheck[] = KEY_TRANSFER_SPOT_CHECKS.map((queryName) => {
    const targetNorm = normalizeForMatch(queryName);
    const match =
      cards.find((c) => normalizeForMatch(c.name) === targetNorm) ??
      cards.find((c) => normalizeForMatch(c.name).includes(targetNorm));

    if (!match) {
      return {
        queryName,
        found: false,
        hasPortraitUrl: false,
        hasClubImageUrl: false,
        hasNationImageUrl: false,
      };
    }

    return {
      queryName,
      found: true,
      cardId: match.id,
      name: match.name,
      ovr: match.ovr,
      clubName: match.clubName,
      leagueName: match.leagueName,
      hasPortraitUrl: Boolean(match.sourceImageUrl || match.imageUrl),
      hasClubImageUrl: Boolean(match.clubSourceImageUrl || match.clubImageUrl),
      hasNationImageUrl: Boolean(match.nationSourceImageUrl || match.nationImageUrl),
    };
  });

  const issues: string[] = [];
  if (cards.length === 0) {
    issues.push('База карточек пуста.');
  }
  if (below75Count > 0) {
    issues.push(`Найдено ${below75Count} карт с рейтингом ниже 75 OVR.`);
  }
  if (duplicateIdCount > 0) {
    issues.push(`Найдено ${duplicateIdCount} дублирующихся ID карточек.`);
  }
  if (removedOrSyntheticIds.length > 0) {
    issues.push(
      `Найдено ${removedOrSyntheticIds.length} удалённых или синтетических карт прошлых версий: ${removedOrSyntheticIds.slice(0, 5).join(', ')}.`,
    );
  }
  if (missingPortraitIds.length > 0) {
    issues.push(`У ${missingPortraitIds.length} карт отсутствует привязанный портрет.`);
  }
  if (missingClubOrEmblemIds.length > 0) {
    issues.push(`У ${missingClubOrEmblemIds.length} карт отсутствует клуб или эмблема клуба.`);
  }
  if (missingNationOrFlagIds.length > 0) {
    issues.push(`У ${missingNationOrFlagIds.length} карт отсутствует нация или флаг.`);
  }
  if (missingStatsIds.length > 0) {
    issues.push(`У ${missingStatsIds.length} карт не заполнены 6 лицевых статов.`);
  }

  return {
    valid: issues.length === 0,
    totalCards: cards.length,
    goldCount,
    iconCount,
    heroCount,
    promoCount,
    totwCount,
    below75Count,
    duplicateIdCount,
    removedOrSyntheticIds,
    missingPortraitIds,
    missingClubOrEmblemIds,
    missingNationOrFlagIds,
    missingStatsIds,
    transferChecks,
    issues,
  };
}
