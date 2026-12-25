import { resolveFormation } from '../formations';
import { sortRoundCardsByTierGoalkeepersFirst } from '../cardOrder';
import {
  buildEaOfficialAvatarUrl,
  buildFutDbAssetProxyUrl,
  buildLazyCardImageUrl,
  estimateFaceStats,
  resolveCardShellId,
  resolveKnownClubId,
  resolveKnownNationId,
} from '../tierEngine';
import { isForbiddenLegacyCard } from '../validateCardsDb';
import { normalizeGgTierGrading, ggBuckets, ggTierLookup, type GgTierGrading } from '../engine/ggTierGrading';
import {
  filterCardsByLeagueConfig,
  isLeagueFilterActive,
  matchesLeagueFilter,
} from '../engine/leagueFilter';
import { getCardEffectiveGgr, stampCardEffectiveGgr } from '../engine/positionalGgr';
import { isMarketEligibleCard } from '../marketEligibility';
import {
  CARDS_PER_TIER,
  HARD_MIN_OVR,
  TIER_COSTS,
  type DraftCard,
  type DraftPackFilters,
  type DraftRoundPack,
  type FormationId,
  type FormationPreset,
  type GeneratedDraftPack,
  type Position,
  type TierCost,
} from '../types';

/** Справочник актуальных лиг EA FC 27 для минимального офлайн-фолбэка и unit-тестов */
const LEAGUES = {
  epl: { id: 'premier-league', name: 'Premier League' },
  laliga: { id: 'laliga-ea-sports', name: 'LALIGA EA SPORTS' },
  bundesliga: { id: 'bundesliga', name: 'Bundesliga' },
  seriea: { id: 'serie-a-enilive', name: 'Serie A Enilive' },
  ligue1: { id: 'ligue-1-mcdonald-s', name: "Ligue 1 McDonald's" },
  saudi: { id: 'roshn-saudi-league', name: 'ROSHN Saudi League' },
  mls: { id: 'mls', name: 'MLS' },
  tur: { id: 'trendyol-super-lig', name: 'Trendyol Süper Lig' },
  wsl: { id: 'barclays-wsl', name: 'Barclays WSL' },
} as const;

type LeagueKey = keyof typeof LEAGUES;

/** Актуальные клубы сезона EA FC 27 (2026/27) для минимального офлайн-фолбэка */
const CLUBS = {
  mci: { id: '10', name: 'Manchester City', league: 'epl' as LeagueKey },
  ars: { id: '1', name: 'Arsenal', league: 'epl' as LeagueKey },
  liv: { id: '9', name: 'Liverpool', league: 'epl' as LeagueKey },
  che: { id: '5', name: 'Chelsea', league: 'epl' as LeagueKey },
  mun: { id: '11', name: 'Man Utd', league: 'epl' as LeagueKey },
  tot: { id: '18', name: 'Spurs', league: 'epl' as LeagueKey },
  avl: { id: '2', name: 'Aston Villa', league: 'epl' as LeagueKey },
  hul: { id: '1952', name: 'Hull City', league: 'epl' as LeagueKey },
  lcl: { id: '132176', name: 'London City', league: 'wsl' as LeagueKey },
  rma: { id: '243', name: 'Real Madrid', league: 'laliga' as LeagueKey },
  bar: { id: '241', name: 'FC Barcelona', league: 'laliga' as LeagueKey },
  atm: { id: '240', name: 'Atlético de Madrid', league: 'laliga' as LeagueKey },
  ath: { id: '448', name: 'Athletic Club', league: 'laliga' as LeagueKey },
  bay: { id: '21', name: 'FC Bayern München', league: 'bundesliga' as LeagueKey },
  bvb: { id: '22', name: 'Borussia Dortmund', league: 'bundesliga' as LeagueKey },
  rbl: { id: '112172', name: 'RB Leipzig', league: 'bundesliga' as LeagueKey },
  int: { id: '44', name: 'Lombardia FC', league: 'seriea' as LeagueKey },
  mil: { id: '47', name: 'Milano FC', league: 'seriea' as LeagueKey },
  fio: { id: '110374', name: 'Fiorentina', league: 'seriea' as LeagueKey },
  psg: { id: '73', name: 'Paris SG', league: 'ligue1' as LeagueKey },
  aln: { id: '112139', name: 'Al Nassr', league: 'saudi' as LeagueKey },
  alh: { id: '605', name: 'Al Hilal', league: 'saudi' as LeagueKey },
  mia: { id: '112893', name: 'Inter Miami CF', league: 'mls' as LeagueKey },
  fen: { id: '326', name: 'Fenerbahçe', league: 'tur' as LeagueKey },
} as const;

type ClubKey = keyof typeof CLUBS;

/** Справочник национальностей для минимального офлайн-фолбэка */
const NATIONS = {
  fr: { id: '18', name: 'France' },
  es: { id: '45', name: 'Spain' },
  en: { id: '14', name: 'England' },
  br: { id: '54', name: 'Brazil' },
  ar: { id: '52', name: 'Argentina' },
  pt: { id: '38', name: 'Portugal' },
  de: { id: '21', name: 'Germany' },
  nl: { id: '34', name: 'Netherlands' },
  it: { id: '27', name: 'Italy' },
  be: { id: '7', name: 'Belgium' },
  no: { id: '36', name: 'Norway' },
  uy: { id: '60', name: 'Uruguay' },
  eg: { id: '111', name: 'Egypt' },
  hr: { id: '10', name: 'Croatia' },
  ma: { id: '129', name: 'Morocco' },
  ge: { id: '20', name: 'Georgia' },
  pl: { id: '37', name: 'Poland' },
  si: { id: '44', name: 'Slovenia' },
  ca: { id: '70', name: 'Canada' },
  ec: { id: '57', name: 'Ecuador' },
  se: { id: '46', name: 'Sweden' },
  ch: { id: '47', name: 'Switzerland' },
  gr: { id: '22', name: 'Greece' },
  sk: { id: '43', name: 'Slovakia' },
  at: { id: '4', name: 'Austria' },
} as const;

type NationKey = keyof typeof NATIONS;

type VerifiedGoldFallbackTuple = readonly [
  eaId: string,
  name: string,
  ovr: number,
  positions: Position[],
  club: ClubKey,
  nation: NationKey,
  tierCost: TierCost,
];

function createFallbackGoldCard(tuple: VerifiedGoldFallbackTuple): DraftCard {
  const [eaId, name, ovr, positions, clubKey, nationKey, tierCost] = tuple;
  const club = CLUBS[clubKey];
  const league = LEAGUES[club.league];
  const nation = NATIONS[nationKey];
  const numericClubId = Number(club.id) || resolveKnownClubId(club.name);
  const numericNationId = Number(nation.id) || resolveKnownNationId(nation.name);
  const rarityName = ovr >= 80 ? 'Gold Rare' : 'Gold Common';

  return {
    id: eaId,
    basePlayerId: eaId,
    name,
    ovr,
    positions: [...positions],
    clubId: club.id,
    clubName: club.name,
    leagueId: league.id,
    leagueName: league.name,
    nationId: nation.id,
    nationName: nation.name,
    cardType: 'STANDARD',
    rarityName,
    cardShell: resolveCardShellId({ cardType: 'STANDARD', ovr }),
    stats: estimateFaceStats(ovr, positions[0] ?? 'ST'),
    futdbClubId: numericClubId,
    futdbNationId: numericNationId,
    clubImageUrl: numericClubId ? buildFutDbAssetProxyUrl('club', numericClubId) : undefined,
    nationImageUrl: numericNationId ? buildFutDbAssetProxyUrl('nation', numericNationId) : undefined,
    tierCost,
    coinPrice: 0,
    offlineFallback: true,
    imageUrl: buildLazyCardImageUrl(eaId),
    sourceImageUrl: buildEaOfficialAvatarUrl(eaId),
    imageKind: 'PORTRAIT',
  };
}

/**
 * Минимальный офлайн-фолбэк (используется ТОЛЬКО в unit-тестах или если локальный fc27_cards_db.json не найден).
 * Содержит исключительно реальных действующих золотых игроков EA FC 27 (75+ OVR) с проверенными EA ID
 * и актуальными клубами сезона 2026/27. Никаких синтетических промо-карт, выдуманных ID и удалённых легенд.
 */
const VERIFIED_GOLD_FALLBACK_SEEDS: readonly VerifiedGoldFallbackTuple[] = [
  // GK
  ['192119', 'Thibaut Courtois', 90, ['GK'], 'rma', 'be', 15],
  ['230621', 'Gianluigi Donnarumma', 89, ['GK'], 'mci', 'it', 15],
  ['220901', 'David Raya', 88, ['GK'], 'ars', 'es', 15],
  ['200389', 'Jan Oblak', 88, ['GK'], 'atm', 'si', 15],
  ['215698', 'Mike Maignan', 87, ['GK'], 'mil', 'fr', 12],
  ['212831', 'Alisson', 87, ['GK'], 'liv', 'br', 12],
  ['235073', 'Gregor Kobel', 87, ['GK'], 'bvb', 'ch', 12],
  ['202811', 'Emiliano Martínez', 85, ['GK'], 'avl', 'ar', 10],
  ['230869', 'Unai Simón', 85, ['GK'], 'ath', 'es', 10],
  ['193080', 'De Gea', 83, ['GK'], 'fio', 'es', 5],
  ['192448', 'Marc-André ter Stegen', 82, ['GK'], 'bar', 'de', 5],
  ['252552', 'Konstantinos Tzolakis', 79, ['GK'], 'hul', 'gr', 3],
  ['210257', 'Ederson', 78, ['GK'], 'mci', 'br', 1],
  // CB
  ['232580', 'Gabriel', 89, ['CB'], 'ars', 'br', 15],
  ['256196', 'Willian Pacho', 89, ['CB'], 'psg', 'ec', 15],
  ['243715', 'William Saliba', 88, ['CB'], 'ars', 'fr', 15],
  ['203376', 'Virgil van Dijk', 88, ['CB'], 'liv', 'nl', 15],
  ['207865', 'Marquinhos', 87, ['CB'], 'psg', 'br', 12],
  ['239818', 'Rúben Dias', 87, ['CB'], 'mci', 'pt', 12],
  ['229558', 'Dayot Upamecano', 87, ['CB'], 'bay', 'fr', 12],
  ['237383', 'Alessandro Bastoni', 86, ['CB'], 'int', 'it', 12],
  ['278046', 'Pau Cubarsí', 86, ['CB'], 'bar', 'es', 12],
  ['251517', 'Joško Gvardiol', 85, ['CB', 'LB'], 'mci', 'hr', 10],
  ['205452', 'Antonio Rüdiger', 83, ['CB'], 'rma', 'de', 5],
  ['203574', 'John Stones', 82, ['CB'], 'mci', 'en', 5],
  ['232363', 'Milan Škriniar', 81, ['CB'], 'fen', 'sk', 3],
  ['262138', 'Castello Lukeba', 81, ['CB', 'LB'], 'rbl', 'fr', 3],
  ['264453', 'Micky van de Ven', 81, ['CB'], 'tot', 'nl', 3],
  // LB & RB
  ['252145', 'Nuno Mendes', 89, ['LB'], 'psg', 'pt', 15],
  ['236401', 'Marc Cucurella', 86, ['LB'], 'che', 'es', 12],
  ['223959', 'Federico Dimarco', 86, ['LB', 'LM'], 'int', 'it', 12],
  ['234396', 'Alphonso Davies', 82, ['LB', 'LM'], 'bay', 'ca', 5],
  ['232656', 'Theo Hernández', 82, ['LB', 'LM'], 'alh', 'fr', 5],
  ['235212', 'Achraf Hakimi', 88, ['RB', 'RM'], 'psg', 'ma', 15],
  ['241486', 'Jules Koundé', 87, ['RB', 'CB'], 'bar', 'fr', 12],
  ['231281', 'Trent Alexander-Arnold', 86, ['RB'], 'rma', 'en', 12],
  ['204963', 'Dani Carvajal', 85, ['RB'], 'rma', 'es', 10],
  ['226161', 'Marcos Llorente', 85, ['RB', 'RM', 'CM'], 'atm', 'es', 10],
  ['224411', 'Konrad Laimer', 85, ['RB', 'CDM'], 'bay', 'at', 10],
  ['253149', 'Jeremie Frimpong', 81, ['RB', 'RM'], 'liv', 'nl', 3],
  // CDM / CM / CAM
  ['231866', 'Rodri', 90, ['CDM', 'CM'], 'bar', 'es', 15],
  ['234378', 'Declan Rice', 88, ['CDM', 'CM'], 'ars', 'en', 15],
  ['212622', 'Joshua Kimmich', 88, ['CDM', 'RB'], 'bay', 'de', 15],
  ['241637', 'Aurélien Tchouaméni', 85, ['CDM', 'CB'], 'rma', 'fr', 10],
  ['227203', 'Alexia Putellas', 91, ['CM', 'CAM', 'ST'], 'lcl', 'es', 15],
  ['251854', 'Pedri', 90, ['CM', 'CAM'], 'bar', 'es', 15],
  ['255253', 'Vitinha', 90, ['CM', 'CDM'], 'psg', 'pt', 15],
  ['239053', 'Federico Valverde', 87, ['CM', 'CDM', 'RB'], 'rma', 'uy', 12],
  ['224232', 'Nicolò Barella', 87, ['CM'], 'int', 'it', 12],
  ['228702', 'Frenkie de Jong', 87, ['CM', 'CDM'], 'bar', 'nl', 12],
  ['252371', 'Jude Bellingham', 90, ['CAM', 'CM'], 'rma', 'en', 15],
  ['212198', 'Bruno Fernandes', 89, ['CAM', 'CM'], 'mun', 'pt', 15],
  ['158023', 'Lionel Messi', 89, ['CAM', 'RW'], 'mia', 'ar', 15],
  ['256790', 'Jamal Musiala', 87, ['CAM', 'LM'], 'bay', 'de', 12],
  ['256630', 'Florian Wirtz', 86, ['CAM', 'LW'], 'liv', 'de', 12],
  ['237692', 'Phil Foden', 86, ['CAM', 'RW', 'LW'], 'mci', 'en', 12],
  ['257534', 'Cole Palmer', 85, ['CAM', 'RW'], 'che', 'en', 10],
  ['245367', 'Xavi Simons', 83, ['CAM', 'LW'], 'rbl', 'nl', 5],
  // LW / RW / LM / RM / ST
  ['238794', 'Vini Jr.', 89, ['LW', 'LM', 'ST'], 'rma', 'br', 15],
  ['247635', 'Khvicha Kvaratskhelia', 89, ['LW', 'LM'], 'psg', 'ge', 15],
  ['233419', 'Raphinha', 88, ['LW', 'RW', 'RM'], 'bar', 'br', 15],
  ['256516', 'Nico Williams', 85, ['LW', 'LM', 'RW'], 'ath', 'es', 10],
  ['241721', 'Rafael Leão', 83, ['LW', 'LM'], 'mil', 'pt', 5],
  ['277643', 'Lamine Yamal', 90, ['RW', 'RM'], 'bar', 'es', 15],
  ['247827', 'Michael Olise', 90, ['RM', 'RW', 'CAM'], 'bay', 'fr', 15],
  ['209331', 'Mohamed Salah', 87, ['RM', 'RW'], 'liv', 'eg', 12],
  ['246669', 'Bukayo Saka', 87, ['RW', 'RM'], 'ars', 'en', 12],
  ['243812', 'Rodrygo', 85, ['RW', 'LW'], 'rma', 'br', 10],
  ['231747', 'Kylian Mbappé', 91, ['ST', 'LW'], 'rma', 'fr', 15],
  ['239085', 'Erling Haaland', 91, ['ST'], 'mci', 'no', 15],
  ['202126', 'Harry Kane', 90, ['ST'], 'bay', 'en', 15],
  ['231443', 'Ousmane Dembélé', 90, ['ST', 'RW', 'RM'], 'psg', 'fr', 15],
  ['231478', 'Lautaro Martínez', 87, ['ST'], 'int', 'ar', 12],
  ['246191', 'Julián Álvarez', 87, ['ST', 'CAM'], 'atm', 'ar', 12],
  ['233731', 'Alexander Isak', 86, ['ST'], 'liv', 'se', 12],
  ['241651', 'Viktor Gyökeres', 86, ['ST'], 'ars', 'se', 12],
  ['188545', 'Robert Lewandowski', 86, ['ST'], 'bar', 'pl', 12],
  ['228093', 'Marcus Thuram', 85, ['ST'], 'int', 'fr', 10],
  ['20801', 'Cristiano Ronaldo', 84, ['ST'], 'aln', 'pt', 10],
  ['251566', 'Benjamin Šeško', 81, ['ST'], 'rbl', 'si', 3],
];

/** Минимальный офлайн-фолбэк реальных золотых игроков EA FC 27 (без синтетических спецкарт и удалённых легенд) */
export const MOCK_CARDS: readonly DraftCard[] = VERIFIED_GOLD_FALLBACK_SEEDS.map(
  createFallbackGoldCard,
);

/** Детерминированный генератор псевдослучайных чисел (Mulberry32) */
function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffleWithRng<T>(items: readonly T[], rng: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const current = result[i]!;
    result[i] = result[j]!;
    result[j] = current;
  }
  return result;
}

function pickWeightedCard(
  cards: readonly DraftCard[],
  rng: () => number,
  recentSessions: readonly (readonly string[])[],
): DraftCard {
  const recent = recentSessions.slice(-3).reverse().map((session) => new Set(session));
  const weights = cards.map((card) => {
    const index = recent.findIndex((session) => session.has(card.id.replace(/-r\d+-t\d+-v\d+$/, '')));
    return index === 0 ? 0.1 : index === 1 ? 0.25 : index === 2 ? 0.45 : 1;
  });
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let draw = rng() * total;
  for (let index = 0; index < cards.length; index += 1) {
    draw -= weights[index]!;
    if (draw < 0) return cards[index]!;
  }
  return cards[cards.length - 1]!;
}

/** Применение пользовательских фильтров к базе карточек (жёсткий минимум — 75 OVR, без удалённых/фейковых карт) */
function matchesFilters(card: DraftCard, filters?: DraftPackFilters): boolean {
  if (card.ovr < HARD_MIN_OVR || isForbiddenLegacyCard(card)) {
    return false;
  }
  if (!isMarketEligibleCard(card, filters?.excludeUntradeableCards !== false)) return false;
  if (!filters) {
    return true;
  }
  if (filters.leagueFilter && !matchesLeagueFilter(card, filters.leagueFilter)) {
    return false;
  }
  if (filters.includeIcons === false && card.cardType === 'ICON') {
    return false;
  }
  if (filters.includeHeroes === false && card.cardType === 'HERO') {
    return false;
  }
  if (filters.includePromos === false && (card.cardType === 'PROMO' || card.cardType === 'TOTW')) {
    return false;
  }
  if (filters.cardTypes && filters.cardTypes.length > 0 && !filters.cardTypes.includes(card.cardType)) {
    return false;
  }
  if (filters.leagues && filters.leagues.length > 0 && !filters.leagues.includes(card.leagueId)) {
    return false;
  }
  if (filters.nations && filters.nations.length > 0 && !filters.nations.includes(card.nationId)) {
    return false;
  }
  if (filters.clubs && filters.clubs.length > 0 && !filters.clubs.includes(card.clubId)) {
    return false;
  }
  const effectiveMinOvr = Math.max(HARD_MIN_OVR, filters.minOvr ?? HARD_MIN_OVR);
  if (card.ovr < effectiveMinOvr) {
    return false;
  }
  if (filters.maxOvr !== undefined && card.ovr > filters.maxOvr) {
    return false;
  }
  if (filters.maxCoinPrice !== undefined && card.coinPrice > filters.maxCoinPrice) {
    return false;
  }
  return true;
}

const LEFT_FULLBACK_CODES = new Set<string>(['LB', 'LWB']);
const RIGHT_FULLBACK_CODES = new Set<string>(['RB', 'RWB']);

/** Карта поддерживает позицию левого крайнего защитника (ЛЗ: LB / LWB) */
export function isLeftFullbackCard(card: Pick<DraftCard, 'positions'>): boolean {
  return card.positions.some((pos) => LEFT_FULLBACK_CODES.has(String(pos).toUpperCase()));
}

/** Карта поддерживает позицию правого крайнего защитника (ПЗ: RB / RWB) */
export function isRightFullbackCard(card: Pick<DraftCard, 'positions'>): boolean {
  return card.positions.some((pos) => RIGHT_FULLBACK_CODES.has(String(pos).toUpperCase()));
}

/**
 * Основная сторона крайнего защитника ('LB' или 'RB') по порядку позиций в карте.
 * Позволяет не терять универсалов (LB+RB), но гарантировать честный баланс 2 ЛЗ + 2 ПЗ + 1.
 */
export function getPrimaryFullbackSide(card: Pick<DraftCard, 'positions'>): 'LB' | 'RB' | null {
  for (const rawPos of card.positions) {
    const pos = String(rawPos).toUpperCase();
    if (LEFT_FULLBACK_CODES.has(pos)) return 'LB';
    if (RIGHT_FULLBACK_CODES.has(pos)) return 'RB';
  }
  return null;
}

/** Проверяет, что раунд состоит исключительно из крайних защитников (ЛЗ + ПЗ) */
export function isFullbackRoundPositions(roundPositions: readonly Position[]): boolean {
  const unique = new Set(roundPositions.map((pos) => String(pos).toUpperCase()));
  if (unique.size === 0) return false;
  let hasLeft = false;
  let hasRight = false;
  for (const pos of unique) {
    if (LEFT_FULLBACK_CODES.has(pos)) hasLeft = true;
    else if (RIGHT_FULLBACK_CODES.has(pos)) hasRight = true;
    else return false;
  }
  return hasLeft && hasRight;
}

/** Карта поддерживает позицию левого полузащитника (LM) */
export function isLeftWideMidCard(card: Pick<DraftCard, 'positions'>): boolean {
  return card.positions.includes('LM');
}

/** Карта поддерживает позицию правого полузащитника (RM) */
export function isRightWideMidCard(card: Pick<DraftCard, 'positions'>): boolean {
  return card.positions.includes('RM');
}

/** Основная сторона флангового полузащитника ('LM' или 'RM') */
export function getPrimaryWideMidSide(card: Pick<DraftCard, 'positions'>): 'LM' | 'RM' | null {
  for (const pos of card.positions) {
    if (pos === 'LM') return 'LM';
    if (pos === 'RM') return 'RM';
  }
  return null;
}

/** Проверяет, что раунд состоит исключительно из крайних полузащитников (LM + RM) */
export function isWideMidfieldRoundPositions(roundPositions: readonly Position[]): boolean {
  const unique = new Set(roundPositions.map((pos) => String(pos).toUpperCase()));
  return unique.size === 2 && unique.has('LM') && unique.has('RM');
}

export interface FullbackTierPickOptions {
  count?: number;
  excludedBasePlayerIds?: ReadonlySet<string>;
  excludedCardIds?: ReadonlySet<string>;
  maxTierCost?: TierCost;
  /** Ограничение бюджета активного игрока с учётом резерва: гарантирует минимум 1 доступную карту <= maxAllowedCost */
  maxAllowedCost?: number;
  filters?: DraftPackFilters;
  recentSessionCardIds?: readonly (readonly string[])[];
  seed?: number;
  rng?: () => number;
}

/**
 * Защита от софтлока раздачи: если у игрока действует ограничение `maxAllowedCost`,
 * гарантирует наличие минимум 1 карты стоимостью `<= maxAllowedCost` (в предельном случае — за 1 балл).
 */
export function ensureAffordableCardInOffer(
  offerCards: readonly DraftCard[],
  fallbackPool: readonly DraftCard[],
  maxAllowedCost: number,
  options: {
    excludedBasePlayerIds?: ReadonlySet<string>;
    excludedCardIds?: ReadonlySet<string>;
    requiredPosition?: Position;
    preferFullback?: boolean;
    filters?: DraftPackFilters;
    rng?: () => number;
  } = {},
): DraftCard[] {
  if (offerCards.length === 0) return [];
  const cap = Math.max(1, Math.floor(maxAllowedCost));
  if (offerCards.some((card) => card.tierCost <= cap)) {
    return [...offerCards];
  }

  const rng = options.rng ?? Math.random;
  const usedCardIds = new Set<string>([
    ...(options.excludedCardIds ?? []),
    ...offerCards.map((c) => c.id),
  ]);
  const usedBaseIds = new Set<string>([
    ...(options.excludedBasePlayerIds ?? []),
    ...offerCards.map((c) => c.basePlayerId),
  ]);

  const result = [...offerCards];
  const replaceIdx = result.length - 1;
  const replacedCard = result[replaceIdx]!;
  const replacedSide = options.preferFullback ? getPrimaryFullbackSide(replacedCard) : null;

  const findReplacement = (sameSide: boolean): DraftCard | undefined => {
    const candidates = fallbackPool.filter((card) => {
      if (card.tierCost > cap) return false;
      if (!matchesFilters(card, options.filters)) return false;
      if (usedCardIds.has(card.id) || usedBaseIds.has(card.basePlayerId)) return false;
      if (options.requiredPosition && !card.positions.includes(options.requiredPosition)) return false;
      if (options.preferFullback) {
        if (!isLeftFullbackCard(card) && !isRightFullbackCard(card)) return false;
        if (sameSide && replacedSide && getPrimaryFullbackSide(card) !== replacedSide) return false;
      }
      return true;
    });
    if (candidates.length === 0) return undefined;
    return candidates[Math.floor(rng() * candidates.length)]!;
  };

  const replacement = findReplacement(true) ?? findReplacement(false);
  if (replacement) {
    result[replaceIdx] = replacement;
    return result;
  }

  // Предельный случай: в пуле физически нет карты дешевле cap — снижаем тир последней карты до допустимого
  const affordableTier = TIER_COSTS.find((t) => t <= cap) ?? 1;
  result[replaceIdx] = { ...replacedCard, tierCost: affordableTier };
  return result;
}

/**
 * Генерирует 5-карточную раздачу крайних защитников (ЛЗ/ПЗ) с жёстким гарантом:
 * минимум 2 ЛЗ (LB/LWB) + минимум 2 ПЗ (RB/RWB) + 5-я случайная карта из того же пула (ЛЗ или ПЗ).
 * Безопасно обрабатывает edge cases (меньше 2 свободных ЛЗ/ПЗ) без зависаний и дубликатов basePlayerId.
 */
export function generateFullbackTierPick(
  sourcePool: readonly DraftCard[],
  options: FullbackTierPickOptions = {},
): DraftCard[] {
  const targetCount = Math.max(1, Math.floor(options.count ?? CARDS_PER_TIER));
  const rng = options.rng ?? createRng(options.seed ?? Math.floor(Math.random() * 0x100000000));
  const recentSessions = options.recentSessionCardIds ?? options.filters?.recentSessionCardIds ?? [];
  const excludedBaseIds = new Set<string>(options.excludedBasePlayerIds ?? []);
  const excludedCardIds = new Set<string>(options.excludedCardIds ?? []);

  const eligible = sourcePool.filter((card) => {
    if (!matchesFilters(card, options.filters)) return false;
    if (options.maxTierCost !== undefined && card.tierCost > options.maxTierCost) return false;
    if (!isLeftFullbackCard(card) && !isRightFullbackCard(card)) return false;
    if (excludedCardIds.has(card.id) || excludedBaseIds.has(card.basePlayerId)) return false;
    return true;
  });

  if (eligible.length === 0) return [];

  const drawFrom = (predicate: (card: DraftCard) => boolean): DraftCard | undefined => {
    const candidates = eligible.filter(
      (card) =>
        !excludedCardIds.has(card.id) &&
        !excludedBaseIds.has(card.basePlayerId) &&
        predicate(card),
    );
    if (candidates.length === 0) return undefined;
    const picked = pickWeightedCard(candidates, rng, recentSessions);
    excludedCardIds.add(picked.id);
    excludedBaseIds.add(picked.basePlayerId);
    return picked;
  };

  const drawForSide = (side: 'LB' | 'RB'): DraftCard | undefined =>
    drawFrom((card) => getPrimaryFullbackSide(card) === side) ??
    drawFrom((card) => (side === 'LB' ? isLeftFullbackCard(card) : isRightFullbackCard(card)));

  const fifthSide: 'LB' | 'RB' = rng() < 0.5 ? 'LB' : 'RB';
  const baseTargets: Array<'LB' | 'RB'> =
    targetCount >= 5
      ? ['LB', 'LB', 'RB', 'RB', fifthSide, ...Array.from({ length: targetCount - 5 }, (): 'LB' | 'RB' => (rng() < 0.5 ? 'LB' : 'RB'))]
      : Array.from({ length: targetCount }, (_, i): 'LB' | 'RB' => (i % 2 === 0 ? 'LB' : 'RB'));

  const picked: DraftCard[] = [];
  for (const side of baseTargets) {
    const card = drawForSide(side);
    if (card) picked.push(card);
  }

  // Безопасный добор оставшимися крайками, если по одной стороне физически < 2 свободных карт
  while (picked.length < targetCount) {
    const fallback = drawFrom(() => true);
    if (!fallback) break;
    picked.push(fallback);
  }

  if (options.maxAllowedCost !== undefined && picked.length > 0) {
    return ensureAffordableCardInOffer(picked, sourcePool, options.maxAllowedCost, {
      excludedBasePlayerIds: options.excludedBasePlayerIds,
      excludedCardIds: options.excludedCardIds,
      preferFullback: true,
      filters: options.filters,
      rng,
    });
  }

  return picked;
}

/** Вычисляет целевое распределение 5 карт одного тира по позициям раунда */
function buildTierPositionTargets(
  roundPositions: readonly Position[],
  tierIndex: number,
  rng: () => number,
): Position[] {
  const counts = new Map<Position, number>();
  for (const pos of roundPositions) {
    counts.set(pos, (counts.get(pos) ?? 0) + 1);
  }
  const uniquePositions = Array.from(counts.keys());

  if (uniquePositions.length === 1) {
    const onlyPos = uniquePositions[0]!;
    return Array.from({ length: CARDS_PER_TIER }, () => onlyPos);
  }

  // Особая пропорция для раунда GK + CB + CB: всегда 2 GK и 3 CB в каждом тире
  if (uniquePositions.includes('GK') && uniquePositions.includes('CB') && uniquePositions.length === 2) {
    return ['GK', 'GK', 'CB', 'CB', 'CB'];
  }

  // Жёсткий гарант для раунда крайних защитников (ЛЗ + ПЗ): 2 ЛЗ + 2 ПЗ + 1 случайная (ЛЗ или ПЗ)
  if (isFullbackRoundPositions(roundPositions)) {
    const fifthSide: Position = rng() < 0.5 ? 'LB' : 'RB';
    return ['LB', 'LB', 'RB', 'RB', fifthSide];
  }

  // Жёсткий гарант для раунда крайних полузащитников (LM + RM): 2 LM + 2 RM + 1 случайная
  if (isWideMidfieldRoundPositions(roundPositions)) {
    const fifthSide: Position = rng() < 0.5 ? 'LM' : 'RM';
    return ['LM', 'LM', 'RM', 'RM', fifthSide];
  }

  const targets: Position[] = [];
  const totalSlots = roundPositions.length;

  for (const pos of uniquePositions) {
    targets.push(pos);
  }

  const weightedOrder: Position[] = [];
  for (const [pos, weight] of counts.entries()) {
    for (let w = 0; w < weight; w += 1) {
      weightedOrder.push(pos);
    }
  }

  let cursor = tierIndex % totalSlots;
  while (targets.length < CARDS_PER_TIER) {
    targets.push(weightedOrder[cursor % weightedOrder.length]!);
    cursor += 1;
  }

  return targets;
}

/** Процентили / пороги по уникальным футболистам позиции строго по позиционному GG-рейтингу этой позиции. */
export function buildPositionTierMap(
  cards: readonly DraftCard[],
  byGg = cards.some((card) => card.ggRating != null),
  grading?: GgTierGrading,
  adaptThresholdsForFilteredPool = false,
): Map<Position, Map<string, TierCost>> {
  const result = new Map<Position, Map<string, TierCost>>();
  const positions = new Set(cards.flatMap((card) => card.positions));
  const normalizedGrading = normalizeGgTierGrading(grading);
  for (const position of positions) {
    if (byGg) {
      const tiers = new Map<string, TierCost>();
      const positionPool = cards.filter((card) => card.positions.includes(position));
      let buckets = ggBuckets(
        positionPool,
        normalizedGrading,
        position === 'GK',
        [position],
      );
      // При активном фильтре по лигам (например, 1–2 лиги или не-топ лиги)
      // фиксированные глобальные пороги могут оставлять верхние/нижние тиры пустыми —
      // в таком случае пересчитываем тиры процентилями строго от отфильтрованного пула.
      if (adaptThresholdsForFilteredPool && normalizedGrading.mode === 'THRESHOLDS') {
        const emptyBuckets = buckets.filter((b) => b.length === 0).length;
        const uniqueInPos = new Set(positionPool.map((c) => c.basePlayerId)).size;
        if (uniqueInPos >= 12 && (emptyBuckets >= 2 || buckets[0]!.length < 3 || buckets[5]!.length < 3)) {
          buckets = ggBuckets(
            positionPool,
            { ...normalizedGrading, mode: 'PERCENTILES' },
            position === 'GK',
            [position],
          );
        }
      }
      buckets.forEach((bucket, index) => {
        for (const card of bucket) tiers.set(card.id, TIER_COSTS[index]!);
      });
      result.set(position, tiers);
      continue;
    }
    const positionCards = cards.filter((card) => card.positions.includes(position))
      .sort((a, b) => b.coinPrice - a.coinPrice || a.id.localeCompare(b.id));
    const playerCount = new Set(positionCards.map((card) => card.basePlayerId)).size;
    const topShare = position === 'GK' ? 0.2 : 0.15;
    const topCount = Math.min(playerCount, Math.max(playerCount >= 120 ? 25 : 5, Math.ceil(playerCount * topShare)));
    const cutoffs = [topCount, ...[0.32, 0.50, 0.68, 0.86].map((share) =>
      Math.min(playerCount, Math.max(topCount, Math.ceil(playerCount * share))))];
    const cardTiers = new Map<string, TierCost>();
    const seenPlayers = new Set<string>();
    let tierIndex = 0;
    for (const card of positionCards) {
      if (tierIndex < TIER_COSTS.length - 1 && seenPlayers.size >= cutoffs[tierIndex]!) tierIndex += 1;
      cardTiers.set(card.id, TIER_COSTS[tierIndex]!);
      seenPlayers.add(card.basePlayerId);
    }
    result.set(position, cardTiers);
  }
  return result;
}

/**
 * Размещает существующую карточку в целевом тире доски, если при строгих фильтрах
 * не хватило карт с точным совпадением тира.
 * СТРОГОЕ ПРАВИЛО: никогда НЕ выдумывает фейковый тип (PROMO/TOTW), НЕ подменяет щит,
 * НЕ переписывает реальный OVR и статы игрока — меняется только ID слота доски и цена тира.
 */
function placeCardInTierSlot(
  source: DraftCard,
  targetTier: TierCost,
  variantIndex: number,
  roundNumber: number,
  needsUniqueSlotId: boolean,
): DraftCard {
  return {
    ...source,
    id: needsUniqueSlotId ? `${source.id}-r${roundNumber}-t${targetTier}-v${variantIndex}` : source.id,
    tierCost: targetTier,
  };
}

/**
 * Мгновенная генерация полного пакета драфта для выбранной схемы:
 * - строго только реальные карты из переданной базы (ovr >= 75, без удалённых и фейковых карт);
 * - не допускает пустых текстовых заглушек без портрета, если в пуле есть карты с портретами;
 * - 4 или 5 раундов по 30 карт (ровно по 5 карт на каждый тир 15 / 12 / 10 / 5 / 3 / 1 PTS);
 * - при наличии в базе реально импортированных спецкарт может приоритизировать их по фильтру,
 *   но никогда не синтезирует фейковые промо-карты из обычного золота.
 */
export function generateDraftPack(
  formationInput: FormationPreset | FormationId,
  filters?: DraftPackFilters,
  sourceCards: readonly DraftCard[] = MOCK_CARDS,
): GeneratedDraftPack {
  const formation = resolveFormation(formationInput);
  const secondaryFormation = filters?.secondaryFormationId
    ? resolveFormation(filters.secondaryFormationId)
    : null;
  const seed = filters?.seed ?? Math.floor(Math.random() * 0x100000000);
  const rng = createRng(seed);
  const recentSessions = filters?.recentSessionCardIds ?? [];
  const prioritizeSpecials = filters?.prioritizeSpecialCards ?? filters?.specialCardsSharePercent !== undefined;
  const specialShare = filters?.specialCardsSharePercent ?? 45;
  const specialQuota = prioritizeSpecials
    ? Math.round((Math.min(100, Math.max(0, Number.isFinite(specialShare) ? specialShare : 45)) / 100) *
      CARDS_PER_TIER * TIER_COSTS.length)
    : 0;

  const safeSource75 = sourceCards.filter(
    (card) => !isForbiddenLegacyCard(card) &&
      (sourceCards === MOCK_CARDS
        ? card.ovr >= HARD_MIN_OVR
        : isMarketEligibleCard(card, filters?.excludeUntradeableCards !== false)),
  );
  if (safeSource75.length === 0 && sourceCards !== MOCK_CARDS) {
    throw new Error('В базе нет доступных для драфта карт с подтверждённой рыночной ценой.');
  }
  const pricedSource = safeSource75.length > 0 ? safeSource75 : MOCK_CARDS;
  const leagueFilterActive = isLeagueFilterActive(filters?.leagueFilter);
  const leagueScopedPriced = leagueFilterActive
    ? filterCardsByLeagueConfig(pricedSource, filters?.leagueFilter)
    : pricedSource;
  if (leagueFilterActive && leagueScopedPriced.length === 0) {
    throw new Error('В выбранных лигах нет доступных для драфта карт.');
  }
  const useGg = filters?.tierCriteria !== 'PRICE' &&
    leagueScopedPriced.some((card) => typeof card.ggRating === 'number' && card.ggRating > 0);
  const baseSource = useGg
    ? leagueScopedPriced.filter((card) => typeof card.ggRating === 'number' && card.ggRating > 0)
    : leagueScopedPriced;
  const filteredPool = baseSource.filter((card) => matchesFilters(card, filters) &&
    (!useGg || (typeof card.ggRating === 'number' && card.ggRating > 0)));
  if (leagueFilterActive && filteredPool.length === 0) {
    throw new Error('В выбранных лигах и фильтрах нет подходящих карт для драфта.');
  }
  const activePool = filteredPool.length > 0 ? filteredPool : [...baseSource];
  if (useGg && filteredPool.length === 0) {
    throw new Error('В текущих фильтрах нет карт с реальным GG-рейтингом.');
  }
  const grading = normalizeGgTierGrading(filters?.ggTierGrading);
  const positionTierMap = useGg || activePool.some((card) => card.metadataSource === 'LOCAL_DUMP')
    ? buildPositionTierMap(activePool, useGg, grading, leagueFilterActive)
    : null;

  const globallyUsedCardIds = new Set<string>();
  const rounds: DraftRoundPack[] = [];
  let slotVariantCounter = 1;

  const secondaryPositionsByRound: Position[][] = [];
  if (secondaryFormation && secondaryFormation.id !== formation.id) {
    let cursor = 0;
    for (const roundDef of formation.rounds) {
      const slice = secondaryFormation.slots
        .slice(cursor, cursor + roundDef.slotIds.length)
        .map((s) => s.position);
      cursor += roundDef.slotIds.length;
      secondaryPositionsByRound.push(slice);
    }
  }

  for (let roundIdx = 0; roundIdx < formation.rounds.length; roundIdx += 1) {
    const roundDef = formation.rounds[roundIdx]!;
    const extraPositions = secondaryPositionsByRound[roundIdx] ?? [];
    const mergedPositions: Position[] = [...roundDef.positions, ...extraPositions];
    const isFullbackRound = isFullbackRoundPositions(mergedPositions);
    const isWideMidRound = !isFullbackRound && isWideMidfieldRoundPositions(mergedPositions);
    const isFlankRound = isFullbackRound || isWideMidRound;
    const flankLeft: Position = isWideMidRound ? 'LM' : 'LB';
    const flankRight: Position = isWideMidRound ? 'RM' : 'RB';
    const isLeftFlank = (card: DraftCard): boolean =>
      isWideMidRound ? isLeftWideMidCard(card) : isLeftFullbackCard(card);
    const isRightFlank = (card: DraftCard): boolean =>
      isWideMidRound ? isRightWideMidCard(card) : isRightFullbackCard(card);
    const getPrimaryFlank = (card: DraftCard): Position | null =>
      isWideMidRound ? getPrimaryWideMidSide(card) : getPrimaryFullbackSide(card);

    const roundCards: DraftCard[] = [];
    const roundUsedCardIds = new Set<string>();
    const roundUsedBaseIds = new Set<string>();
    let specialCount = 0;
    let prevTierMinGg: number | null = null;

    for (let tierIdx = 0; tierIdx < TIER_COSTS.length; tierIdx += 1) {
      const tier = TIER_COSTS[tierIdx]!;
      const targetPositions = buildTierPositionTargets(mergedPositions, tierIdx, rng);
      if (isFlankRound && targetPositions.length === CARDS_PER_TIER) {
        const remainingTiersAfter = TIER_COSTS.length - 1 - tierIdx;
        const minNeededPerSide = remainingTiersAfter * 2 + 2;
        const freeLeftCount = new Set(
          activePool
            .filter((c) => !roundUsedBaseIds.has(c.basePlayerId) && isLeftFlank(c))
            .map((c) => c.basePlayerId),
        ).size;
        const freeRightCount = new Set(
          activePool
            .filter((c) => !roundUsedBaseIds.has(c.basePlayerId) && isRightFlank(c))
            .map((c) => c.basePlayerId),
        ).size;
        const fifth = targetPositions[CARDS_PER_TIER - 1];
        if (fifth === flankLeft && freeLeftCount <= minNeededPerSide && freeRightCount > minNeededPerSide) {
          targetPositions[CARDS_PER_TIER - 1] = flankRight;
        } else if (fifth === flankRight && freeRightCount <= minNeededPerSide && freeLeftCount > minNeededPerSide) {
          targetPositions[CARDS_PER_TIER - 1] = flankLeft;
        }
      }
      const tierCards: DraftCard[] = [];

      for (const targetPos of targetPositions) {
        // В фланговом раунде (2 LB + 2 RB или 2 LM + 2 RM) слот оценивается строго по своей стороне [targetPos];
        // в обычных раундах — по позиционному рейтингу целевой позиции [targetPos] при отборе и по mergedPositions при ранжировании.
        const slotEvalPositions: readonly Position[] = isFlankRound ? [targetPos] : mergedPositions;
        const cardPosGg = (card: DraftCard): number =>
          getCardEffectiveGgr(card, slotEvalPositions) ?? -1;

        const matchesPositionTarget = (card: DraftCard, strictFlankSide: boolean): boolean => {
          if (isFlankRound && (targetPos === flankLeft || targetPos === flankRight)) {
            if (strictFlankSide) {
              return getPrimaryFlank(card) === targetPos;
            }
            return targetPos === flankLeft ? isLeftFlank(card) : isRightFlank(card);
          }
          return card.positions.includes(targetPos);
        };

        const pickCandidate = (
          pool: readonly DraftCard[],
          requireExactTier: boolean,
          requireGlobalUnused: boolean,
          forbidRoundDuplicateBase: boolean,
          special?: boolean,
          strictFlankSide = isFlankRound,
          maxGg: number | null = isFlankRound && useGg ? prevTierMinGg : null,
        ): DraftCard | undefined => {
          const candidates = pool.filter((card) => {
            if (card.ovr < HARD_MIN_OVR) return false;
            if (!matchesPositionTarget(card, strictFlankSide)) return false;
            if (maxGg !== null && cardPosGg(card) > maxGg) return false;
            if (requireExactTier && (positionTierMap?.get(targetPos)?.get(card.id) ?? card.tierCost) !== tier) return false;
            if (roundUsedCardIds.has(card.id)) return false;
            if (requireGlobalUnused && globallyUsedCardIds.has(card.id)) return false;
            if (forbidRoundDuplicateBase && roundUsedBaseIds.has(card.basePlayerId)) return false;
            if (special !== undefined && (card.cardType !== 'STANDARD') !== special) return false;
            return true;
          });

          if (candidates.length === 0) return undefined;

          if (useGg) return pickWeightedCard(candidates, rng, recentSessions);
          const withImg = candidates.filter((card) => Boolean(card.imageUrl));
          let bucket = withImg.length > 0 ? withImg : candidates;

          return pickWeightedCard(bucket, rng, recentSessions);
        };

        const pickWithFallbackSide = (
          pool: readonly DraftCard[],
          requireExactTier: boolean,
          requireGlobalUnused: boolean,
          forbidRoundDuplicateBase: boolean,
          special?: boolean,
        ): DraftCard | undefined =>
          pickCandidate(pool, requireExactTier, requireGlobalUnused, forbidRoundDuplicateBase, special, isFlankRound) ??
          (isFlankRound
            ? pickCandidate(pool, requireExactTier, requireGlobalUnused, forbidRoundDuplicateBase, special, false)
            : undefined);

        const wantSpecial = prioritizeSpecials ? specialCount < specialQuota : undefined;
        let selected =
          pickWithFallbackSide(activePool, true, true, true, wantSpecial) ??
          pickWithFallbackSide(activePool, true, false, true, wantSpecial) ??
          (!useGg ? pickWithFallbackSide(activePool, false, true, true, wantSpecial) : undefined) ??
          (!useGg ? pickWithFallbackSide(activePool, false, false, true, wantSpecial) : undefined) ??
          pickWithFallbackSide(activePool, true, true, true) ??
          pickWithFallbackSide(activePool, true, false, true);
        if (!selected && useGg) {
          const pickNearestGg = (strictSide: boolean, respectMaxGg: boolean): DraftCard | undefined => {
            const candidates = activePool.filter(
              (card) =>
                matchesPositionTarget(card, strictSide) &&
                !roundUsedBaseIds.has(card.basePlayerId) &&
                (!respectMaxGg || prevTierMinGg === null || cardPosGg(card) <= prevTierMinGg),
            );
            if (candidates.length === 0) return undefined;
            const positionTiers = positionTierMap!.get(targetPos);
            const gap = (card: DraftCard) =>
              TIER_COSTS.indexOf(positionTiers?.get(card.id) ?? card.tierCost) - tierIdx;
            const thresholds = grading.thresholds;
            const distance = (card: DraftCard) => {
              const eff = cardPosGg(card);
              if (grading.mode === 'THRESHOLDS' && eff > 0) {
                const boundary = thresholds[gap(card) < 0 ? tierIdx - 1 : tierIdx];
                if (boundary !== undefined) return Math.abs(eff - boundary);
              }
              return Math.abs(gap(card));
            };
            candidates.sort(
              (a, b) =>
                distance(a) - distance(b) ||
                (gap(a) < 0 ? cardPosGg(a) - cardPosGg(b) : cardPosGg(b) - cardPosGg(a)),
            );
            return candidates[0];
          };
          selected =
            pickNearestGg(isFlankRound, true) ??
            (isFlankRound ? pickNearestGg(false, true) : undefined) ??
            (isFlankRound && prevTierMinGg !== null ? pickNearestGg(true, false) : undefined) ??
            (isFlankRound && prevTierMinGg !== null ? pickNearestGg(false, false) : undefined);
        }
        if (!selected && useGg) {
          const available = activePool.filter((card) => !roundUsedBaseIds.has(card.basePlayerId));
          const compatible = available.filter((card) =>
            isFlankRound
              ? isLeftFlank(card) || isRightFlank(card)
              : card.positions.some((p) => mergedPositions.includes(p)),
          );
          if (compatible.length === 0) {
            throw new Error('В раунде меньше 30 доступных игроков подходящих позиций.');
          }
          const capped =
            isFlankRound && prevTierMinGg !== null
              ? compatible.filter((card) => cardPosGg(card) <= prevTierMinGg!)
              : compatible;
          selected = pickWeightedCard(capped.length > 0 ? capped : compatible, rng, recentSessions);
        }
        if (!selected && activePool !== baseSource) {
          selected = pickWithFallbackSide(baseSource, true, true, true);
        }

        if (!selected) {
          selected = pickWithFallbackSide(activePool, false, true, true);
        }
        if (!selected && activePool !== baseSource) {
          selected = pickWithFallbackSide(baseSource, false, true, true);
        }
        if (!selected) {
          selected = pickWithFallbackSide(activePool, false, false, true);
        }
        if (!selected && isFlankRound) {
          const anyFlank = activePool.filter(
            (card) =>
              (isLeftFlank(card) || isRightFlank(card)) &&
              !roundUsedBaseIds.has(card.basePlayerId),
          );
          if (anyFlank.length > 0) {
            selected = pickWeightedCard(anyFlank, rng, recentSessions);
          }
        }
        if (!selected) {
          selected = shuffleWithRng(baseSource.filter((card) => !roundUsedBaseIds.has(card.basePlayerId)), rng)[0];
        }
        if (!selected) {
          selected = pickCandidate(baseSource, false, false, false, undefined, false, null);
        }
        if (!selected) {
          const fallbackPool = shuffleWithRng(baseSource, rng);
          selected = fallbackPool[0]!;
        }

        const alreadyUsed = globallyUsedCardIds.has(selected.id) || roundUsedCardIds.has(selected.id);
        const placedCard =
          selected.tierCost !== tier || alreadyUsed
            ? placeCardInTierSlot(
                selected,
                tier,
                slotVariantCounter++,
                roundDef.roundNumber,
                alreadyUsed,
              )
            : selected;
        // Фиксируем на карте точный позиционный GGR для текущего раунда / флангового слота
        const finalCard = useGg ? stampCardEffectiveGgr(placedCard, slotEvalPositions) : placedCard;

        tierCards.push(finalCard);
        if (finalCard.cardType !== 'STANDARD') specialCount++;
        roundUsedCardIds.add(finalCard.id);
        roundUsedBaseIds.add(finalCard.basePlayerId);
        globallyUsedCardIds.add(finalCard.id);
      }

      if (isFlankRound && useGg) {
        tierCards.sort(
          (a, b) =>
            (b.effectiveGgr ?? b.ggRating ?? -1) - (a.effectiveGgr ?? a.ggRating ?? -1) ||
            b.ovr - a.ovr ||
            a.id.localeCompare(b.id),
        );
        const finiteGgs = tierCards
          .map((c) => c.effectiveGgr ?? c.ggRating)
          .filter((gg): gg is number => typeof gg === 'number' && Number.isFinite(gg));
        if (finiteGgs.length > 0) {
          prevTierMinGg = Math.min(...finiteGgs);
        }
      }
      roundCards.push(...tierCards);
    }

    if (useGg && !isFlankRound) {
      roundCards.sort(
        (a, b) =>
          (b.effectiveGgr ?? getCardEffectiveGgr(b, mergedPositions) ?? -1) -
            (a.effectiveGgr ?? getCardEffectiveGgr(a, mergedPositions) ?? -1) ||
          b.ovr - a.ovr ||
          a.id.localeCompare(b.id),
      );
      for (let index = 0; index < roundCards.length; index += 1) {
        roundCards[index] = {
          ...roundCards[index]!,
          tierCost: TIER_COSTS[Math.floor(index / CARDS_PER_TIER)]!,
        };
      }
    }
    const orderedRoundCards = sortRoundCardsByTierGoalkeepersFirst(roundCards);
    rounds.push({
      roundNumber: roundDef.roundNumber,
      title: roundDef.title,
      slotIds: [...roundDef.slotIds],
      positions: [...roundDef.positions],
      requireGkFirstPick: Boolean(roundDef.requireGkFirstPick),
      cards: orderedRoundCards,
    });
  }

  // Пул Ящика Пандоры оценивается динамически по позициям активной схемы от уже отфильтрованного пула
  const formationPositions = Array.from(
    new Set([
      ...formation.slots.map((s) => s.position),
      ...(secondaryFormation ? secondaryFormation.slots.map((s) => s.position) : []),
    ]),
  );
  const pandoraGrading =
    leagueFilterActive && grading.mode === 'THRESHOLDS'
      ? (() => {
          const check = ggBuckets(activePool, grading, false, formationPositions);
          const goodCount = check[0]!.length + check[1]!.length + check[2]!.length;
          const weakCount = check[3]!.length + check[4]!.length + check[5]!.length;
          return goodCount < 10 || weakCount < 10
            ? { ...grading, mode: 'PERCENTILES' as const }
            : grading;
        })()
      : grading;
  const ggCosts = useGg ? ggTierLookup(activePool, pandoraGrading, formationPositions) : null;
  const pandoraCards = ggCosts
    ? activePool
        .filter((card) => ggCosts.has(card.id))
        .map((card) =>
          stampCardEffectiveGgr(
            { ...card, tierCost: ggCosts.get(card.id)! },
            formationPositions,
          ),
        )
    : activePool;
  const buildPandoraSubset = (predicate: (c: DraftCard) => boolean, tag: string): DraftCard[] => {
    const unusedAll = pandoraCards.filter(
      (c) => c.ovr >= HARD_MIN_OVR && predicate(c) && !globallyUsedCardIds.has(c.id),
    );
    const orderedUnused = prioritizeSpecials
      ? [
          ...shuffleWithRng(unusedAll.filter((c) => c.cardType !== 'STANDARD'), rng),
          ...shuffleWithRng(unusedAll.filter((c) => c.cardType === 'STANDARD'), rng),
        ]
      : shuffleWithRng(unusedAll, rng);

    if (orderedUnused.length >= 10) {
      return orderedUnused;
    }

    const extraSource = shuffleWithRng(
      pandoraCards.filter(
        (c) =>
          c.ovr >= HARD_MIN_OVR &&
          predicate(c) &&
          !orderedUnused.some((u) => u.basePlayerId === c.basePlayerId),
      ),
      rng,
    );
    const combined = [...orderedUnused];
    for (const card of extraSource) {
      if (combined.length >= 16) break;
      combined.push(
        globallyUsedCardIds.has(card.id)
          ? { ...card, id: `${card.id}-pandora-${tag}-${slotVariantCounter++}` }
          : card,
      );
    }
    return combined;
  };

  const goodPandora = buildPandoraSubset((c) => c.tierCost >= 10 || (!useGg && c.ovr >= 86), 'good');
  const weakPandora = buildPandoraSubset(
    (c) => c.tierCost <= 5 && (useGg || c.ovr < 86) && c.ovr >= HARD_MIN_OVR,
    'weak',
  );

  return {
    formationId: formation.id,
    rounds,
    pandoraPool: {
      good: goodPandora,
      weak: weakPandora,
    },
  };
}
