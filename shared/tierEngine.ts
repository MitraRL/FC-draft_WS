import {
  HARD_MIN_OVR,
  type CardFaceStats,
  type CardShellId,
  type CardType,
  type CardsDatabaseStats,
  type DraftCard,
  type OvrTierThresholds,
  type Position,
  type TierCost,
  type TierPriceThresholds,
} from './types';

/** Пороги рыночной цены (монеты) по умолчанию для 6 тиров стоимости (15/12/10/5/3/1 PTS) */
export const DEFAULT_TIER_THRESHOLDS: TierPriceThresholds = {
  tier15: 500_000,
  tier12: 200_000,
  tier10: 80_000,
  tier5: 30_000,
  tier3: 10_000,
};

/** Пороги рейтинга OVR по умолчанию (откалиброваны под реальные рейтинги EA FC 27: золото 75–91 и спецкарты) */
export const DEFAULT_OVR_TIER_THRESHOLDS: OvrTierThresholds = {
  special15: 91,
  special12: 89,
  special10: 87,
  special5: 85,
  special3: 83,
  gold15: 88,
  gold12: 86,
  gold10: 84,
  gold5: 82,
  gold3: 79,
};

const VALID_POSITIONS = new Set<Position>([
  'GK',
  'CB',
  'LB',
  'RB',
  'CDM',
  'CM',
  'CAM',
  'LM',
  'RM',
  'LW',
  'RW',
  'ST',
]);

const LEGACY_POSITION_MAP: Record<string, Position> = {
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

/** Карта числовых positionId (EA / FUT.GG / FUT-DB) в строковые позиции EA FC */
export const EA_POSITION_ID_MAP: Record<number, Position> = {
  0: 'GK',
  3: 'RB',
  5: 'CB',
  7: 'LB',
  10: 'CDM',
  12: 'RM',
  14: 'CM',
  16: 'LM',
  18: 'CAM',
  21: 'ST',
  23: 'RW',
  25: 'ST',
  27: 'LW',
};

/** Официальные EA / FUT-DB ID наций (для кэширования реальных флагов) */
export const KNOWN_NATION_IDS: Readonly<Record<string, number>> = {
  france: 18,
  brazil: 54,
  spain: 45,
  england: 14,
  argentina: 52,
  germany: 21,
  italy: 27,
  portugal: 38,
  netherlands: 34,
  belgium: 7,
  norway: 36,
  poland: 37,
  croatia: 10,
  uruguay: 60,
  colombia: 56,
  egypt: 111,
  morocco: 129,
  nigeria: 133,
  senegal: 136,
  sweden: 46,
  denmark: 13,
  switzerland: 47,
  austria: 4,
  ukraine: 49,
  russia: 40,
  czechia: 12,
  serbia: 51,
  turkey: 48,
  turkiye: 48,
  scotland: 42,
  wales: 50,
  'united states': 95,
  canada: 70,
  japan: 163,
  'korea republic': 167,
  ecuador: 57,
  ghana: 117,
  "cote d'ivoire": 108,
  algeria: 97,
  cameroon: 103,
  mexico: 83,
  chile: 55,
  slovakia: 43,
  slovenia: 44,
  hungary: 23,
  romania: 39,
  greece: 22,
  'republic of ireland': 25,
  ireland: 25,
  georgia: 20,
  australia: 195,
  mali: 126,
  guinea: 118,
  'burkina faso': 101,
  'dr congo': 110,
  'congo dr': 110,
  gabon: 115,
  angola: 98,
  venezuela: 61,
  paraguay: 58,
  peru: 59,
  costa: 72,
  'costa rica': 72,
  jamaica: 82,
  finland: 17,
  iceland: 24,
  albania: 1,
  'bosnia and herzegovina': 8,
  montenegro: 15,
  'north macedonia': 19,
  bulgaria: 9,
  iran: 161,
  'saudi arabia': 183,
  qatar: 182,
  'new zealand': 198,
  'south africa': 140,
  tunisia: 145,
  'northern ireland': 35,
  israel: 26,
  armenia: 3,
  kosovo: 219,
  zambia: 147,
  haiti: 80,
  indonesia: 160,
  malawi: 125,
  uzbekistan: 191,
  mozambique: 130,
  gambia: 116,
  luxembourg: 31,
  togo: 144,
  liberia: 122,
  mauritania: 127,
  suriname: 92,
  'equatorial guinea': 112,
  'dominican republic': 207,
  'trinidad and tobago': 93,
  comoros: 214,
  'guinea-bissau': 119,
  jordan: 164,
  philippines: 181,
  guatemala: 78,
  'central african republic': 105,
  zimbabwe: 148,
  'cape verde islands': 104,
  'united arab emirates': 190,
};

/** Официальные EA / FUT-DB ID клубов (для кэширования эмблем) */
export const KNOWN_CLUB_IDS: Readonly<Record<string, number>> = {
  'real madrid': 243,
  'fc barcelona': 241,
  barcelona: 241,
  'atletico de madrid': 240,
  'atletico madrid': 240,
  'athletic club': 448,
  'real sociedad': 457,
  'real betis': 449,
  villarreal: 483,
  'villarreal cf': 483,
  sevilla: 481,
  'sevilla fc': 481,
  'valencia cf': 461,
  'girona fc': 110062,
  celta: 450,
  'rc celta': 450,
  'celta vigo': 450,
  'ca osasuna': 479,
  osasuna: 479,
  'rcd espanyol': 452,
  espanyol: 452,
  'rayo vallecano': 480,
  'rc deportivo': 242,
  'getafe cf': 1860,
  'rcd mallorca': 453,
  mallorca: 453,
  'deportivo alaves': 463,
  alaves: 463,
  'ud las palmas': 472,
  'manchester city': 10,
  arsenal: 1,
  liverpool: 9,
  chelsea: 5,
  'manchester united': 11,
  'manchester utd': 11,
  'man utd': 11,
  'tottenham hotspur': 18,
  spurs: 18,
  'newcastle united': 13,
  'newcastle utd': 13,
  'aston villa': 2,
  'west ham united': 19,
  'west ham': 19,
  brighton: 1808,
  'brighton & hove albion': 1808,
  'crystal palace': 1799,
  fulham: 144,
  brentford: 1925,
  everton: 7,
  'nottingham forest': 14,
  "nott'm forest": 14,
  bournemouth: 1943,
  'afc bournemouth': 1943,
  wolves: 110,
  'wolverhampton wanderers': 110,
  'leeds united': 8,
  sunderland: 106,
  ipswich: 94,
  'ipswich town': 94,
  'leicester city': 95,
  southampton: 17,
  burnley: 1796,
  'paris sg': 73,
  'paris saint-germain': 73,
  'paris fc': 111817,
  'olympique de marseille': 219,
  om: 219,
  'olympique lyonnais': 66,
  ol: 66,
  'ol lyonnes': 116033,
  'as monaco': 69,
  'losc lille': 65,
  lille: 65,
  'ogc nice': 72,
  nice: 72,
  'rc lens': 64,
  'stade rennais': 74,
  'stade rennais fc': 74,
  strasbourg: 76,
  'rc strasbourg': 76,
  'toulouse fc': 1809,
  'stade brestois 29': 378,
  brest: 378,
  'fc nantes': 71,
  'stade de reims': 379,
  'fc bayern munchen': 21,
  'bayern munich': 21,
  'fc bayern munich': 21,
  'borussia dortmund': 22,
  'bayer 04 leverkusen': 32,
  'bayer leverkusen': 32,
  leverkusen: 32,
  'rb leipzig': 112172,
  'eintracht frankfurt': 1824,
  frankfurt: 1824,
  'vfb stuttgart': 36,
  'vfl wolfsburg': 175,
  'sc freiburg': 25,
  'borussia mgladbach': 23,
  'tsg hoffenheim': 10029,
  hoffenheim: 10029,
  'union berlin': 1831,
  '1. fc union berlin': 1831,
  '1. fsv mainz 05': 169,
  mainz: 169,
  '1. fc koln': 31,
  'sv werder bremen': 38,
  'werder bremen': 38,
  'fc augsburg': 100409,
  'vfl bochum 1848': 160,
  '1. fc heidenheim': 111235,
  'fc st. pauli': 110329,
  inter: 44,
  'lombardia fc': 44,
  'ac milan': 47,
  'milano fc': 47,
  juventus: 45,
  napoli: 48,
  'ssc napoli': 48,
  roma: 52,
  'as roma': 52,
  lazio: 46,
  latium: 46,
  atalanta: 39,
  'bergamo calcio': 39,
  fiorentina: 110374,
  'acf fiorentina': 110374,
  bologna: 189,
  torino: 54,
  como: 1745,
  udinese: 55,
  genoa: 110556,
  parma: 50,
  cagliari: 1842,
  'hellas verona': 206,
  'sporting cp': 237,
  'sl benfica': 234,
  benfica: 234,
  'fc porto': 236,
  porto: 236,
  ajax: 245,
  psv: 247,
  feyenoord: 246,
  galatasaray: 325,
  fenerbahce: 326,
  besiktas: 327,
  'olympiacos fc': 280,
  'aek athens': 278,
  'river plate': 1876,
  'boca juniors': 1877,
  'al hilal': 605,
  'al nassr': 112139,
  'al ittihad': 607,
  'al ahli': 112387,
  'al qadsiah': 112391,
  'inter miami cf': 112893,
  'inter miami': 112893,
  'la galaxy': 697,
  lafc: 112996,
  celtic: 78,
  rangers: 86,
  'nc courage': 116307,
  'portland thorns': 116309,
  'san diego wave': 116311,
  'washington spirit': 116312,
  'orlando pride': 116308,
  'gotham fc': 116304,
  'kc current': 116306,
  'angel city fc': 116302,
  icon: 112658,
  icons: 112658,
  'fut hero': 114605,
  heroes: 114605,
};

function normalizeLookupKey(raw: string): string {
  return raw
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

/** Ищет официальный числовой ID нации по имени (для флага в кэше /api/futdb/nation-image/:id) */
export function resolveKnownNationId(nationName?: string | null): number | undefined {
  if (!nationName) return undefined;
  const key = normalizeLookupKey(normalizeNationName(nationName));
  return KNOWN_NATION_IDS[key];
}

/** Ищет официальный числовой ID клуба по имени (для эмблемы в кэше /api/futdb/club-image/:id) */
export function resolveKnownClubId(clubName?: string | null): number | undefined {
  if (!clubName) return undefined;
  const key = normalizeLookupKey(clubName);
  return KNOWN_CLUB_IDS[key];
}

/** Нормализует названия стран из EA FC 27 CSV/API (Holland -> Netherlands, Czech Republic -> Czechia) ради точных линков химии */
export function normalizeNationName(raw: string): string {
  const trimmed = raw.trim();
  const lower = trimmed.toLowerCase();
  if (lower === 'holland' || lower === 'the netherlands') return 'Netherlands';
  if (lower === 'czech republic') return 'Czechia';
  if (lower === 'usa' || lower === 'u.s.a.') return 'United States';
  if (lower === 'ivory coast') return "Côte d'Ivoire";
  if (lower === 'south korea') return 'Korea Republic';
  return trimmed || 'World';
}

/** Нормализует строковую или числовую позицию к валидной позиции EA FC 27 */
export function normalizePosition(raw: unknown): Position | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return EA_POSITION_ID_MAP[Math.trunc(raw)] ?? null;
  }
  if (typeof raw !== 'string') {
    return null;
  }
  const clean = raw.trim().toUpperCase();
  if (!clean) {
    return null;
  }
  if (/^\d+$/.test(clean)) {
    return EA_POSITION_ID_MAP[Number(clean)] ?? null;
  }
  if (VALID_POSITIONS.has(clean as Position)) {
    return clean as Position;
  }
  return LEGACY_POSITION_MAP[clean] ?? null;
}

/** Приводит пороги рыночной цены к корректному убывающему порядку */
export function normalizeTierThresholds(
  input?: Partial<TierPriceThresholds> | null,
): TierPriceThresholds {
  const t3 = Math.max(1_000, Math.round(Number(input?.tier3 ?? DEFAULT_TIER_THRESHOLDS.tier3)));
  const t5 = Math.max(
    t3 + 1_000,
    Math.round(Number(input?.tier5 ?? DEFAULT_TIER_THRESHOLDS.tier5)),
  );
  const t10 = Math.max(
    t5 + 1_000,
    Math.round(Number(input?.tier10 ?? DEFAULT_TIER_THRESHOLDS.tier10)),
  );
  const t12 = Math.max(
    t10 + 1_000,
    Math.round(Number(input?.tier12 ?? DEFAULT_TIER_THRESHOLDS.tier12)),
  );
  const t15 = Math.max(
    t12 + 1_000,
    Math.round(Number(input?.tier15 ?? DEFAULT_TIER_THRESHOLDS.tier15)),
  );
  return {
    tier15: t15,
    tier12: t12,
    tier10: t10,
    tier5: t5,
    tier3: t3,
  };
}

/** Приводит пороги OVR для тиров 15/12/10/5/3/1 PTS к корректному неубывающему порядку (75..99) */
export function normalizeOvrTierThresholds(
  input?: Partial<OvrTierThresholds> | null,
): OvrTierThresholds {
  const clamp = (val: unknown, fallback: number, min: number, max: number) => {
    const num = Math.round(Number(val));
    if (!Number.isFinite(num)) return fallback;
    return Math.max(min, Math.min(max, num));
  };

  const special3 = clamp(input?.special3, DEFAULT_OVR_TIER_THRESHOLDS.special3, HARD_MIN_OVR, 94);
  const special5 = clamp(input?.special5, DEFAULT_OVR_TIER_THRESHOLDS.special5, special3 + 1, 95);
  const special10 = clamp(
    input?.special10,
    DEFAULT_OVR_TIER_THRESHOLDS.special10,
    special5 + 1,
    96,
  );
  const special12 = clamp(
    input?.special12,
    DEFAULT_OVR_TIER_THRESHOLDS.special12,
    special10 + 1,
    97,
  );
  const special15 = clamp(
    input?.special15,
    DEFAULT_OVR_TIER_THRESHOLDS.special15,
    special12 + 1,
    99,
  );

  const gold3 = clamp(input?.gold3, DEFAULT_OVR_TIER_THRESHOLDS.gold3, HARD_MIN_OVR, 94);
  const gold5 = clamp(input?.gold5, DEFAULT_OVR_TIER_THRESHOLDS.gold5, gold3 + 1, 95);
  const gold10 = clamp(input?.gold10, DEFAULT_OVR_TIER_THRESHOLDS.gold10, gold5 + 1, 96);
  const gold12 = clamp(input?.gold12, DEFAULT_OVR_TIER_THRESHOLDS.gold12, gold10 + 1, 97);
  const gold15 = clamp(input?.gold15, DEFAULT_OVR_TIER_THRESHOLDS.gold15, gold12 + 1, 99);

  return {
    special15,
    special12,
    special10,
    special5,
    special3,
    gold15,
    gold12,
    gold10,
    gold5,
    gold3,
  };
}

/** Расчёт тира стоимости (15/12/10/5/3/1 PTS) по рейтингу OVR и типу карты */
export function assignTierCostByOvr(
  ovr: number,
  cardType: CardType,
  ovrThresholds: OvrTierThresholds = DEFAULT_OVR_TIER_THRESHOLDS,
): TierCost {
  const isSpecial =
    cardType === 'PROMO' || cardType === 'TOTW' || cardType === 'ICON' || cardType === 'HERO';

  if (isSpecial) {
    if (ovr >= ovrThresholds.special15) return 15;
    if (ovr >= ovrThresholds.special12) return 12;
    if (ovr >= ovrThresholds.special10) return 10;
    if (ovr >= ovrThresholds.special5) return 5;
    if (ovr >= ovrThresholds.special3) return 3;
    return 1;
  }

  if (ovr >= ovrThresholds.gold15) return 15;
  if (ovr >= ovrThresholds.gold12) return 12;
  if (ovr >= ovrThresholds.gold10) return 10;
  if (ovr >= ovrThresholds.gold5) return 5;
  if (ovr >= ovrThresholds.gold3) return 3;
  return 1;
}

/**
 * Автоматическое назначение тира стоимости (15 / 12 / 10 / 5 / 3 / 1 PTS):
 * - Если задана рыночная цена (coinPrice > 0) — считает по настраиваемым порогам цены.
 * - Если цены нет (coinPrice <= 0: бесплатный FUT-DB API / SBC / Objective / рейтинговый датасет) —
 *   считает по настраиваемым порогам OVR и cardType.
 */
export function assignTierCost(
  ovr: number,
  cardType: CardType,
  coinPrice: number,
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
  ovrThresholds: OvrTierThresholds = DEFAULT_OVR_TIER_THRESHOLDS,
): TierCost {
  const normalizedPrice = Number.isFinite(coinPrice) ? Math.max(0, Math.round(coinPrice)) : 0;

  if (normalizedPrice > 0) {
    if (normalizedPrice >= thresholds.tier15) return 15;
    if (normalizedPrice >= thresholds.tier12) return 12;
    if (normalizedPrice >= thresholds.tier10) return 10;
    if (normalizedPrice >= thresholds.tier5) return 5;
    if (normalizedPrice >= thresholds.tier3) return 3;
    return 1;
  }

  return assignTierCostByOvr(ovr, cardType, ovrThresholds);
}

/** Определяет тип карточки EA FC 27 по rarityId / названию редкости / promoName */
export function resolveCardTypeFromRarity(
  rarityId?: number | string | null,
  rarityName?: string | null,
  explicitCardType?: string | null,
): CardType {
  if (explicitCardType) {
    const upper = explicitCardType.trim().toUpperCase();
    if (
      upper === 'ICON' ||
      upper === 'HERO' ||
      upper === 'TOTW' ||
      upper === 'PROMO' ||
      upper === 'STANDARD'
    ) {
      return upper;
    }
  }

  const label = String(rarityName ?? '').toLowerCase();
  if (label.includes('icon') || label.includes('кумир')) return 'ICON';
  if (label.includes('hero') || label.includes('геро')) return 'HERO';
  if (
    label.includes('totw') ||
    label.includes('team of the week') ||
    label.includes('in-form') ||
    label.includes('inform')
  ) {
    return 'TOTW';
  }
  if (
    label.includes('rare gold') ||
    label.includes('gold rare') ||
    label.includes('common gold') ||
    label.includes('gold common') ||
    label === 'gold' ||
    label === 'common' ||
    label === 'rare' ||
    label === 'standard'
  ) {
    return 'STANDARD';
  }

  const numId =
    rarityId !== undefined && rarityId !== null && String(rarityId).trim() !== ''
      ? Number(rarityId)
      : Number.NaN;

  if (numId === 12) return 'ICON';
  if (numId === 72 || numId === 121 || numId === 122) return 'HERO';
  if (numId === 3) return 'TOTW';
  if (numId === 0 || numId === 1) return 'STANDARD';

  if (Number.isFinite(numId) && numId > 1) {
    return 'PROMO';
  }
  if (label.length > 0) {
    return 'PROMO';
  }

  return 'STANDARD';
}

/** Определяет официальный щит EA FC 27 (из public/shells/) по типу карты, промо-кампании и OVR */
export function resolveCardShellId(
  card: Pick<DraftCard, 'cardType' | 'ovr' | 'promoName' | 'rarityName' | 'cardShell'>,
): CardShellId {
  if (card.cardShell) {
    return card.cardShell;
  }
  const promo = `${card.rarityName ?? ''} ${card.promoName ?? ''}`.trim().toLowerCase();

  if (promo.includes('winter') || promo === 'ww') {
    if (card.cardType === 'ICON') return 'winter_wildcards_icon';
    if (card.cardType === 'HERO') return 'winter_wildcards_hero';
    return 'winter_wildcards';
  }
  if (promo.includes('thunder')) {
    if (card.cardType === 'ICON') return 'thunderstruck_icon';
    return 'thunderstruck';
  }
  if (promo.includes('barclays')) {
    if (card.cardType === 'ICON') return 'barclaysmen_icon';
    return 'barclaysmen';
  }
  if (promo.includes('scream') || promo.includes('halloween')) {
    return 'ultimate_scream';
  }
  if (promo.includes('running riot')) {
    return 'running_riot';
  }
  if (card.cardType === 'TOTW' || promo.includes('totw') || promo.includes('team of the week')) {
    return 'totw';
  }
  if (card.cardType === 'ICON') {
    return 'icon';
  }
  if (card.cardType === 'HERO') {
    return 'hero';
  }
  if (card.cardType === 'PROMO') {
    return 'promo_live';
  }
  return card.ovr >= 80 ? 'gold_rare' : 'gold_common';
}

function clampStat(val: number): number {
  return Math.max(30, Math.min(99, Math.round(val)));
}

/** Реалистичная оценка 6 лицевых статов, если внешний JSON не содержит статы */
export function estimateFaceStats(ovr: number, primaryPosition: Position): CardFaceStats {
  const o = Math.max(75, Math.min(99, Math.round(ovr)));
  switch (primaryPosition) {
    case 'GK':
      return {
        pac: clampStat(o + 1),
        sho: clampStat(o - 1),
        pas: clampStat(o - 3),
        dri: clampStat(o + 2),
        def: clampStat(Math.min(72, o - 34)),
        phy: clampStat(o),
      };
    case 'CB':
      return {
        pac: clampStat(o - 10),
        sho: clampStat(o - 32),
        pas: clampStat(o - 14),
        dri: clampStat(o - 16),
        def: clampStat(o + 1),
        phy: clampStat(o - 1),
      };
    case 'LB':
    case 'RB':
      return {
        pac: clampStat(o + 2),
        sho: clampStat(o - 18),
        pas: clampStat(o - 6),
        dri: clampStat(o - 5),
        def: clampStat(o - 4),
        phy: clampStat(o - 6),
      };
    case 'CDM':
      return {
        pac: clampStat(o - 9),
        sho: clampStat(o - 14),
        pas: clampStat(o - 4),
        dri: clampStat(o - 7),
        def: clampStat(o - 2),
        phy: clampStat(o - 2),
      };
    case 'CM':
      return {
        pac: clampStat(o - 6),
        sho: clampStat(o - 8),
        pas: clampStat(o),
        dri: clampStat(o - 2),
        def: clampStat(o - 10),
        phy: clampStat(o - 8),
      };
    case 'CAM':
      return {
        pac: clampStat(o - 4),
        sho: clampStat(o - 4),
        pas: clampStat(o + 1),
        dri: clampStat(o + 2),
        def: clampStat(o - 34),
        phy: clampStat(o - 16),
      };
    case 'LW':
    case 'RW':
    case 'LM':
    case 'RM':
      return {
        pac: clampStat(o + 3),
        sho: clampStat(o - 5),
        pas: clampStat(o - 5),
        dri: clampStat(o + 2),
        def: clampStat(o - 40),
        phy: clampStat(o - 18),
      };
    case 'ST':
    default:
      return {
        pac: clampStat(o - 1),
        sho: clampStat(o + 2),
        pas: clampStat(o - 11),
        dri: clampStat(o - 2),
        def: clampStat(o - 45),
        phy: clampStat(o - 7),
      };
  }
}

/** Строгая очистка массива карт от бронзы и серебра (ovr < 75). */
export function enforceHardMinOvr75(cards: readonly DraftCard[]): {
  cards: DraftCard[];
  droppedBelow75: number;
} {
  const valid: DraftCard[] = [];
  let droppedBelow75 = 0;

  for (const card of cards) {
    if (!card || typeof card !== 'object') {
      droppedBelow75 += 1;
      continue;
    }
    const ovr = Math.round(Number(card.ovr));
    if (!Number.isFinite(ovr) || ovr < HARD_MIN_OVR) {
      droppedBelow75 += 1;
      continue;
    }
    valid.push({
      ...card,
      ovr: Math.min(99, ovr),
    });
  }

  return { cards: valid, droppedBelow75 };
}

/** Локальный мгновенный пересчёт тиров (15/12/10/5/3/1 PTS) для всей базы 75+ по OVR и/или цене */
export function recalculateDatabaseTiers(
  cards: readonly DraftCard[],
  thresholds: TierPriceThresholds = DEFAULT_TIER_THRESHOLDS,
  ovrThresholds: OvrTierThresholds = DEFAULT_OVR_TIER_THRESHOLDS,
): { cards: DraftCard[]; droppedBelow75: number } {
  const normalizedPrice = normalizeTierThresholds(thresholds);
  const normalizedOvr = normalizeOvrTierThresholds(ovrThresholds);
  const { cards: clean75, droppedBelow75 } = enforceHardMinOvr75(cards);

  const recalculated = clean75.map((card) => ({
    ...card,
    tierCost: assignTierCost(
      card.ovr,
      card.cardType,
      card.coinPrice,
      normalizedPrice,
      normalizedOvr,
    ),
  }));

  return { cards: recalculated, droppedBelow75 };
}

/** Считает сводную статистику базы EA FC 27 (Золото 75+ / TOTW / Промо / Герои / Кумиры) */
export function computeCardsDatabaseStats(
  cards: readonly DraftCard[],
  meta?: {
    updatedAt?: string | null;
    sourceLabel?: string;
    minGoldOvr?: number;
  },
): CardsDatabaseStats {
  let promoCount = 0;
  let totwCount = 0;
  let iconCount = 0;
  let heroCount = 0;
  let goldCount = 0;

  for (const card of cards) {
    if (card.ovr < HARD_MIN_OVR) continue;
    if (card.cardType === 'ICON') iconCount += 1;
    else if (card.cardType === 'HERO') heroCount += 1;
    else if (card.cardType === 'TOTW') totwCount += 1;
    else if (card.cardType === 'PROMO') promoCount += 1;
    else goldCount += 1;
  }

  return {
    total: promoCount + totwCount + iconCount + heroCount + goldCount,
    promoCount,
    totwCount,
    iconCount,
    heroCount,
    goldCount,
    updatedAt: meta?.updatedAt ?? null,
    sourceLabel: meta?.sourceLabel ?? 'База EA FC 27 (75+ OVR)',
    minGoldOvr: Math.max(HARD_MIN_OVR, Math.min(88, Math.round(meta?.minGoldOvr ?? HARD_MIN_OVR))),
  };
}

/** Строит официальный URL портрета игрока из официального EA Ratings API */
export function buildEaOfficialAvatarUrl(eaId: string | number): string {
  return `https://ratings-images-prod.pulse.ea.com/FC25/full/player-portraits/p${String(eaId).trim()}.png?padding=0.7`;
}

/** Строит официальный URL студийного портрета новичка EA SPORTS FC 27 (EA Pulse CDN) */
export function buildEaPortraitUrl(eaId: string | number): string {
  return `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${String(eaId).trim()}.webp`;
}

export function resolveEaFc27PortraitUrl(sourceUrl: string): string {
  let url: URL;
  try {
    url = new URL(sourceUrl);
  } catch {
    return sourceUrl;
  }
  if (url.origin !== 'https://ratings-images-prod.pulse.ea.com') return sourceUrl;

  // Каталог FC 27 по-прежнему публикует часть avatarUrl в путях прошлых сезонов.
  const legacyPortrait = url.pathname.match(/^\/FC(?:24|25|26)\/full\/player-portraits\/p(\d{2,10})\.png$/i);
  return legacyPortrait ? buildEaPortraitUrl(legacyPortrait[1]!) : sourceUrl;
}

/** Мигрирует старые ссылки EA в базе, импортированных паках и уже созданных карточках. */
export function migrateEaCardPortrait(card: DraftCard): DraftCard {
  const { imageUrl, sourceImageUrl } = card;
  const migratedSource = sourceImageUrl ? resolveEaFc27PortraitUrl(sourceImageUrl) : sourceImageUrl;
  const migratedImage = imageUrl ? resolveEaFc27PortraitUrl(imageUrl) : imageUrl;
  if (migratedSource === sourceImageUrl && migratedImage === imageUrl) return card;

  return {
    ...card,
    imageKind: 'PORTRAIT',
    imageUrl: buildLazyCardImageUrl(card.id),
    sourceImageUrl: migratedSource !== sourceImageUrl ? migratedSource : migratedImage,
  };
}

/** Строит резервный URL портрета игрока FC 27 на FutWiz CDN (выручает, если EA Pulse отдаёт 403) */
export function buildFutwizFaceUrl(playerId: string | number): string {
  return `https://cdn.futwiz.com/assets/img/fc27/faces/${String(playerId).trim()}.png`;
}

/** Строит резервный URL эмблемы клуба FC 27 (используется ТОЛЬКО если у импортированной карты нет официального team.imageUrl) */
export function buildFutwizClubBadgeUrl(clubId: string | number): string {
  return `https://cdn.futwiz.com/assets/img/fc27/badges/${String(clubId).trim()}.png`;
}

/** Строит резервный URL флага нации FC 27 (FutWiz CDN) */
export function buildFutwizNationFlagUrl(nationId: string | number): string {
  return `https://cdn.futwiz.com/assets/img/fc27/flags/${String(nationId).trim()}.png`;
}

/** Строит резервный URL логотипа лиги FC 27 (FutWiz CDN) */
export function buildFutwizLeagueLogoUrl(leagueId: string | number): string {
  return `https://cdn.futwiz.com/assets/img/fc27/leagues/${String(leagueId).trim()}.png`;
}

/** Строит относительный URL ленивого кэша портрета/картинки карты */
export function buildLazyCardImageUrl(eaId: string | number): string {
  return `/api/card-image/${encodeURIComponent(String(eaId).trim())}`;
}

/** Строит относительный URL ленивого прокси-кэша FUT-DB (игрок / клуб / нация / лига) */
export function buildFutDbAssetProxyUrl(
  kind: 'player' | 'club' | 'nation' | 'league',
  id: string | number,
): string {
  return `/api/futdb/${kind}-image/${encodeURIComponent(String(id).trim())}`;
}

/** Превращает относительный путь FUT.GG (imagePath/futggCardImagePath) в полный CDN URL */
export function buildFutggImageUrl(rawPath?: string | null): string | undefined {
  if (!rawPath || typeof rawPath !== 'string') return undefined;
  const trimmed = rawPath.trim();
  if (!trimmed) return undefined;
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  const cleanPath = trimmed.replace(/^\/+/, '');
  return `https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=300/${cleanPath}`;
}
