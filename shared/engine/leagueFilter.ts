import { FORMATIONS, FORMATION_LIST, resolveFormation } from '../formations';
import { isMarketEligibleCard } from '../marketEligibility';
import { isForbiddenLegacyCard } from '../validateCardsDb';
import {
  HARD_MIN_OVR,
  type DraftCard,
  type FormationId,
  type FormationPreset,
  type LeagueFilterConfig,
  type LeagueFilterPresetId,
  type PaceFilterConfig,
  type Position,
} from '../types';
import { getCardChemistryType } from './chemistryEngine';
import {
  filterCardsByPace,
  getEffectiveMinPaceForRound,
  isGoalkeeperCard,
  isPaceFilterActive,
  normalizePaceValue,
} from './paceFilter';

/** Официальный числовой EA leagueId для Кумиров (Icons) */
export const ICONS_LEAGUE_ID = 2118;

/**
 * Точные числовые EA leagueId (futdbLeagueId) для 5 мужских топ-лиг EA FC 27.
 * Проверены по public/data/fc27_cards_db.json (0 пересечений с женскими лигами):
 * - 13: Premier League (premier-league)
 * - 53: LALIGA EA SPORTS (laliga-ea-sports)
 * - 19: Bundesliga (bundesliga)
 * - 31: Serie A Enilive (serie-a-enilive)
 * - 16: Ligue 1 McDonald's (ligue-1-mcdonald-s)
 */
export const TOP5_MEN_LEAGUE_IDS: readonly number[] = [13, 53, 19, 31, 16] as const;

const TOP5_MEN_LEAGUE_SET = new Set<number>(TOP5_MEN_LEAGUE_IDS);

/**
 * Точные числовые EA leagueId (futdbLeagueId) всех 11 женских лиг в базе EA FC 27:
 * - 2216: Barclays Women's Super League (barclays-women-s-super-league)
 * - 2221: National Women's Soccer League (national-women-s-soccer-league)
 * - 2222: Liga F (liga-f)
 * - 2215: Google Pixel Frauen-Bundesliga (google-pixel-frauen-bundesliga)
 * - 2218: Arkema Première Ligue (arkema-premiere-ligue)
 * - 2236: Calcio A Femminile (calcio-a-femminile)
 * - 2229: Nederland Vrouwen Liga (nederland-vrouwen-liga)
 * - 2228: Liga Portugal Feminino (liga-portugal-feminino)
 * - 2232: Sverige Liga / Damallsvenskan (sverige-liga)
 * - 2230: Ceska Liga Žen (ceska-liga-zen)
 * - 2233: Scottish Women's League (scottish-women-s-league)
 */
export const WOMEN_LEAGUE_IDS: ReadonlySet<number> = new Set<number>([
  2216,
  2221,
  2222,
  2215,
  2218,
  2236,
  2229,
  2228,
  2232,
  2230,
  2233,
]);

/** Известные соответствия slug leagueId -> числовой EA leagueId (в т.ч. для офлайн-фолбэка MOCK_CARDS) */
const SLUG_TO_NUMERIC_LEAGUE_ID: Readonly<Record<string, number>> = {
  'premier-league': 13,
  'laliga-ea-sports': 53,
  bundesliga: 19,
  'serie-a-enilive': 31,
  'ligue-1-mcdonald-s': 16,
  icons: ICONS_LEAGUE_ID,
  'barclays-women-s-super-league': 2216,
  'barclays-wsl': 2216,
  'national-women-s-soccer-league': 2221,
  'liga-f': 2222,
  'google-pixel-frauen-bundesliga': 2215,
  'arkema-premiere-ligue': 2218,
  'calcio-a-femminile': 2236,
  'nederland-vrouwen-liga': 2229,
  'liga-portugal-feminino': 2228,
  'sverige-liga': 2232,
  'ceska-liga-zen': 2230,
  'scottish-women-s-league': 2233,
  'roshn-saudi-league': 350,
  'major-league-soccer': 39,
  mls: 39,
  'trendyol-super-lig': 68,
  'liga-portugal': 308,
  eredivisie: 10,
  'liga-profesional-de-futbol': 353,
  'efl-championship': 14,
  'liga-bbva-mx': 341,
  'hellas-liga': 63,
  '1a-pro-league': 4,
  'laliga-hypermotion': 54,
  'ceska-liga': 319,
  'bundesliga-2': 20,
  'scottish-premiership': 50,
  eliteserien: 41,
  'conmebol-sudamericana': 1014,
  'serie-bkt': 32,
  'pko-bank-polski-ekstraklasa': 66,
  'ukrayina-liha': 332,
  'osterreichische-fu-ball-bundesliga': 80,
  '3f-superliga': 1,
  'credit-suisse-super-league': 189,
  'united-emirates-league': 2172,
  'conmebol-libertadores': 1003,
  'liga-hrvatska': 317,
  'liga-do-brasil': 2267,
  'chinese-football-association-super-league': 2012,
  'efl-league-two': 61,
  allsvenskan: 56,
  'efl-league-one': 60,
  'k-league-1': 83,
  'magyar-liga': 2211,
  'liga-colombia': 2209,
  'liga-cyprus': 2210,
  'ligue-2-bkt': 17,
  '3-liga': 2076,
  superliga: 330,
  'isuzu-ute-a-league': 351,
};

/** Короткие читаемые названия популярных лиг для компактных бейджей в матче и снапшоте */
const SHORT_LEAGUE_LABELS: Readonly<Record<number, string>> = {
  13: 'АПЛ',
  53: 'Ла Лига',
  19: 'Бундеслига',
  31: 'Серия А',
  16: 'Лига 1',
  350: 'Сауд. лига',
  308: 'Португалия',
  68: 'Турция',
  39: 'MLS',
  10: 'Эредивизи',
  353: 'Аргентина',
  14: 'Чемпионшип',
  341: 'Мексика',
  2216: 'WSL (W)',
  2221: 'NWSL (W)',
  2222: 'Liga F (W)',
  2215: 'Frauen-BL (W)',
  2218: 'Première (W)',
  2236: 'Serie A (W)',
};

const WOMEN_LEAGUE_NAME_RE =
  /\b(women'?s?|frauen|femminile|feminino|vrouwen|wsl|nwsl|liga\s*f|premi[eè]re\s+ligue|ž?zen)\b/i;

/** Базовая конфигурация фильтра (по умолчанию — вся база) */
export const DEFAULT_LEAGUE_FILTER: LeagueFilterConfig = {
  mode: 'all',
  presetId: 'all',
  selectedLeagueIds: [],
  includeIcons: true,
};

export interface LeaguePresetMeta {
  id: Exclude<LeagueFilterPresetId, 'custom'>;
  label: string;
  shortLabel: string;
  description: string;
}

export const LEAGUE_FILTER_PRESETS: readonly LeaguePresetMeta[] = [
  {
    id: 'all',
    label: 'Все лиги',
    shortLabel: 'Все лиги',
    description: 'Вся актуальная база EA FC 27 без ограничений по лигам.',
  },
  {
    id: 'top5_men_icons',
    label: 'Топ-5 мужских + Кумиры',
    shortLabel: 'Топ-5 мужских + Кумиры',
    description: 'АПЛ, Ла Лига, Бундеслига, Серия А, Лига 1 (включая их Героев и Hall of FUT) + Кумиры.',
  },
  {
    id: 'all_men_icons',
    label: 'Все мужские + Кумиры',
    shortLabel: 'Все мужские + Кумиры',
    description: 'Все мужские лиги базы (включая их Героев и Hall of FUT) + Кумиры, без женских лиг.',
  },
  {
    id: 'top5_men',
    label: 'Топ-5 мужских (без Кумиров)',
    shortLabel: 'Топ-5 мужских',
    description: 'Строго 5 мужских топ-лиг (включая их Героев и Hall of FUT), без Кумиров и женских лиг.',
  },
] as const;

/** Определяет числовой EA leagueId карты (futdbLeagueId -> числовой leagueId -> slug-карта) */
export function resolveCardNumericLeagueId(
  card: Pick<DraftCard, 'leagueId' | 'leagueName' | 'futdbLeagueId' | 'cardType' | 'rarityId' | 'rarityName' | 'promoName' | 'clubId' | 'clubName' | 'chemType'>,
): number | null {
  if (
    typeof card.futdbLeagueId === 'number' &&
    Number.isFinite(card.futdbLeagueId) &&
    card.futdbLeagueId > 0
  ) {
    return Math.trunc(card.futdbLeagueId);
  }
  const rawId = String(card.leagueId ?? '').trim().toLowerCase();
  if (/^\d+$/.test(rawId)) {
    const parsed = Number(rawId);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  if (rawId && rawId in SLUG_TO_NUMERIC_LEAGUE_ID) {
    return SLUG_TO_NUMERIC_LEAGUE_ID[rawId]!;
  }
  if (getCardChemistryType(card) === 'icon') {
    return ICONS_LEAGUE_ID;
  }
  return null;
}

/** Проверяет, относится ли лига к женским лигам (по точному ID и текстовой эвристике на случай новых лиг) */
export function isWomenLeague(
  numericLeagueId: number | null,
  leagueSlug?: string,
  leagueName?: string,
): boolean {
  if (numericLeagueId !== null && WOMEN_LEAGUE_IDS.has(numericLeagueId)) {
    return true;
  }
  if (numericLeagueId !== null && TOP5_MEN_LEAGUE_SET.has(numericLeagueId)) {
    return false;
  }
  if (numericLeagueId === ICONS_LEAGUE_ID) {
    return false;
  }
  const text = `${leagueSlug ?? ''} ${leagueName ?? ''}`;
  return WOMEN_LEAGUE_NAME_RE.test(text);
}

/** Элемент каталога лиг для UI мультиселекта */
export interface LeagueCatalogEntry {
  leagueId: number;
  slug: string;
  name: string;
  shortName: string;
  count: number;
  totalCount: number;
  heroAndHofCount: number;
  isWomen: boolean;
  isTop5Men: boolean;
}

/**
 * Собирает каталог всех доступных лиг из базы (кроме технической лиги Кумиров `2118`,
 * т.к. Кумиры управляются отдельным переключателем `includeIcons`).
 */
export function buildLeagueCatalog(
  cards: readonly DraftCard[],
  excludeUntradeableCards = true,
): LeagueCatalogEntry[] {
  const map = new Map<number, LeagueCatalogEntry>();

  for (const card of cards) {
    if (card.ovr < HARD_MIN_OVR || isForbiddenLegacyCard(card)) continue;
    const chemType = getCardChemistryType(card);
    if (chemType === 'icon') continue;
    const numericId = resolveCardNumericLeagueId(card);
    if (numericId === null || numericId === ICONS_LEAGUE_ID) continue;

    const eligible = isMarketEligibleCard(card, excludeUntradeableCards);
    let entry = map.get(numericId);
    if (!entry) {
      const slug = String(card.leagueId || numericId);
      const name = card.leagueName || slug;
      entry = {
        leagueId: numericId,
        slug,
        name,
        shortName: SHORT_LEAGUE_LABELS[numericId] ?? name,
        count: 0,
        totalCount: 0,
        heroAndHofCount: 0,
        isWomen: isWomenLeague(numericId, slug, name),
        isTop5Men: TOP5_MEN_LEAGUE_SET.has(numericId),
      };
      map.set(numericId, entry);
    }
    entry.totalCount += 1;
    if (eligible) {
      entry.count += 1;
      if (chemType === 'hero' || chemType === 'hall_of_fut') {
        entry.heroAndHofCount += 1;
      }
    }
  }

  return Array.from(map.values())
    .filter((entry) => entry.count > 0 || entry.totalCount > 0)
    .sort((a, b) => {
      if (a.isWomen !== b.isWomen) return a.isWomen ? 1 : -1;
      if (a.isTop5Men !== b.isTop5Men) return a.isTop5Men ? -1 : 1;
      return b.count - a.count || b.totalCount - a.totalCount || a.name.localeCompare(b.name);
    });
}

/** Возвращает все числовые ID мужских лиг из переданной базы (строго без женских лиг и без лиги Icons) */
export function getMenLeagueIds(cards: readonly DraftCard[]): number[] {
  const ids = new Set<number>();
  for (const card of cards) {
    if (card.ovr < HARD_MIN_OVR || isForbiddenLegacyCard(card)) continue;
    if (getCardChemistryType(card) === 'icon') continue;
    const numericId = resolveCardNumericLeagueId(card);
    if (numericId === null || numericId === ICONS_LEAGUE_ID) continue;
    if (!isWomenLeague(numericId, card.leagueId, card.leagueName)) {
      ids.add(numericId);
    }
  }
  if (ids.size === 0) {
    return [...TOP5_MEN_LEAGUE_IDS];
  }
  return Array.from(ids).sort((a, b) => a - b);
}

/** Создаёт готовую конфигурацию фильтра по ID одного из 4 пресетов */
export function buildLeagueFilterFromPreset(
  presetId: Exclude<LeagueFilterPresetId, 'custom'>,
  cards: readonly DraftCard[] = [],
): LeagueFilterConfig {
  switch (presetId) {
    case 'all':
      return {
        mode: 'all',
        presetId: 'all',
        selectedLeagueIds: [],
        includeIcons: true,
      };
    case 'top5_men_icons':
      return {
        mode: 'custom',
        presetId: 'top5_men_icons',
        selectedLeagueIds: [...TOP5_MEN_LEAGUE_IDS],
        includeIcons: true,
      };
    case 'top5_men':
      return {
        mode: 'custom',
        presetId: 'top5_men',
        selectedLeagueIds: [...TOP5_MEN_LEAGUE_IDS],
        includeIcons: false,
      };
    case 'all_men_icons':
      return {
        mode: 'custom',
        presetId: 'all_men_icons',
        selectedLeagueIds: getMenLeagueIds(cards),
        includeIcons: true,
      };
  }
}

/** Нормализует сохранённый или переданный конфиг фильтра лиг */
export function normalizeLeagueFilter(
  raw?: Partial<LeagueFilterConfig> | null,
  cards?: readonly DraftCard[],
): LeagueFilterConfig {
  if (!raw) {
    return { ...DEFAULT_LEAGUE_FILTER, selectedLeagueIds: [] };
  }

  const presetId: LeagueFilterPresetId =
    raw.presetId === 'all' ||
    raw.presetId === 'top5_men_icons' ||
    raw.presetId === 'top5_men' ||
    raw.presetId === 'all_men_icons' ||
    raw.presetId === 'custom'
      ? raw.presetId
      : raw.mode === 'custom'
        ? 'custom'
        : 'all';

  if (presetId === 'all' && raw.mode !== 'custom' && raw.includeIcons !== false) {
    return { mode: 'all', presetId: 'all', selectedLeagueIds: [], includeIcons: true };
  }

  const mode = raw.mode === 'custom' || presetId !== 'all' ? 'custom' : 'all';
  const includeIcons = typeof raw.includeIcons === 'boolean' ? raw.includeIcons : presetId !== 'top5_men';

  let selectedLeagueIds: number[];
  if (Array.isArray(raw.selectedLeagueIds)) {
    selectedLeagueIds = Array.from(
      new Set(
        raw.selectedLeagueIds
          .map((id) => Number(id))
          .filter((id) => Number.isFinite(id) && id > 0 && id !== ICONS_LEAGUE_ID)
          .map((id) => Math.trunc(id)),
      ),
    );
  } else if (presetId === 'top5_men_icons' || presetId === 'top5_men') {
    selectedLeagueIds = [...TOP5_MEN_LEAGUE_IDS];
  } else if (presetId === 'all_men_icons') {
    selectedLeagueIds = cards && cards.length > 0 ? getMenLeagueIds(cards) : [...TOP5_MEN_LEAGUE_IDS];
  } else {
    selectedLeagueIds = [];
  }

  if (presetId === 'all_men_icons' && selectedLeagueIds.length === 0 && cards && cards.length > 0) {
    selectedLeagueIds = getMenLeagueIds(cards);
  }

  return {
    mode,
    presetId,
    selectedLeagueIds,
    includeIcons,
  };
}

/** Проверяет, активен ли ограничивающий фильтр по лигам или отключение Кумиров */
export function isLeagueFilterActive(leagueFilter?: LeagueFilterConfig | null): boolean {
  if (!leagueFilter) return false;
  if (leagueFilter.mode === 'custom') return true;
  return leagueFilter.includeIcons === false;
}

/**
 * Проверяет, проходит ли одна карта фильтр пула по лигам и Кумирам:
 * - `mode === 'all'` (и `includeIcons !== false`) — пропускает все карты;
 * - `Icons` (`getCardChemistryType(card) === 'icon'`) управляются строго флагом `includeIcons`;
 * - остальные карты (включая `Heroes` и `Hall of FUT`) проходят, если их числовой EA `leagueId`
 *   входит в `selectedLeagueIds`.
 */
export function matchesLeagueFilter(
  card: DraftCard,
  leagueFilter?: LeagueFilterConfig | null,
  selectedIdSet?: ReadonlySet<number>,
): boolean {
  if (!leagueFilter) return true;
  const chemType = getCardChemistryType(card);
  if (leagueFilter.mode === 'all') {
    return leagueFilter.includeIcons === false ? chemType !== 'icon' : true;
  }
  if (chemType === 'icon') {
    return Boolean(leagueFilter.includeIcons);
  }
  const lid = resolveCardNumericLeagueId(card);
  if (lid === null) return false;
  if (selectedIdSet) {
    return selectedIdSet.has(lid);
  }
  return leagueFilter.selectedLeagueIds.includes(lid);
}

/**
 * Чистая функция фильтрации массива карт по конфигу лиг и Кумиров.
 * Применяется единообразно для всех раундов доски, Ящика Пандоры и fallback-подстановок.
 */
export function filterCardsByLeagueConfig(
  cards: readonly DraftCard[],
  leagueFilter?: LeagueFilterConfig | null,
): DraftCard[] {
  if (!leagueFilter || (leagueFilter.mode === 'all' && leagueFilter.includeIcons !== false)) {
    return [...cards];
  }
  const selectedSet = new Set<number>(leagueFilter.selectedLeagueIds);
  return cards.filter((card) => matchesLeagueFilter(card, leagueFilter, selectedSet));
}

export type LeaguePoolStatus = 'ok' | 'warning' | 'insufficient';

export interface LeaguePoolEvaluation {
  status: LeaguePoolStatus;
  totalCards: number;
  uniquePlayers: number;
  iconCards: number;
  heroAndHofCards: number;
  womenCards: number;
  gkUniqueCount: number;
  cbUniqueCount: number;
  lbUniqueCount: number;
  rbUniqueCount: number;
  lmUniqueCount: number;
  rmUniqueCount: number;
  issues: string[];
  summaryMessage: string | null;
}

export interface EvaluateLeaguePoolOptions {
  /** Конкретная схема, массив схем или `'veto'` (проверяет все схемы из базы для вето) */
  formationOrVeto?: FormationPreset | FormationId | readonly FormationId[] | 'veto';
  /** Учитывать рыночный фильтр (по умолчанию true) */
  excludeUntradeableCards?: boolean;
  /** Учитывать только карты с GG-рейтингом, если база содержит GG (по умолчанию true) */
  requireGgWhenPresent?: boolean;
  /** Фильтр полевых игроков по минимальной скорости (PAC, никогда не ограничивает GK) */
  paceFilter?: PaceFilterConfig | null;
}

const LEFT_FULLBACK_POS = new Set<Position>(['LB']);
const RIGHT_FULLBACK_POS = new Set<Position>(['RB']);

function countUniqueBasePlayers(cards: readonly DraftCard[], predicate?: (c: DraftCard) => boolean): number {
  const seen = new Set<string>();
  for (const card of cards) {
    if (!predicate || predicate(card)) {
      seen.add(card.basePlayerId);
    }
  }
  return seen.size;
}

/**
 * Оценивает достаточность отфильтрованного пула лиг для полного драфта (защита от софтлока).
 * Возвращает счётчики карт/Кумиров/Героев+HOF, статус `'ok' | 'warning' | 'insufficient'`
 * и понятное русское предупреждение при дефиците вратарей, защитников или флангов.
 */
export function evaluateLeaguePool(
  cards: readonly DraftCard[],
  leagueFilter?: LeagueFilterConfig | null,
  options: EvaluateLeaguePoolOptions = {},
): LeaguePoolEvaluation {
  const excludeUntradeable = options.excludeUntradeableCards !== false;
  const requireGgWhenPresent = options.requireGgWhenPresent !== false;

  const baseEligible = cards.filter(
    (card) =>
      card.ovr >= HARD_MIN_OVR &&
      !isForbiddenLegacyCard(card) &&
      isMarketEligibleCard(card, excludeUntradeable),
  );
  const dbHasGg =
    requireGgWhenPresent &&
    baseEligible.some((card) => typeof card.ggRating === 'number' && card.ggRating > 0);
  const ggEligible = dbHasGg
    ? baseEligible.filter((card) => typeof card.ggRating === 'number' && card.ggRating > 0)
    : baseEligible;

  const leaguePool = filterCardsByLeagueConfig(ggEligible, leagueFilter);
  const paceFilter = options.paceFilter;
  const paceActive = isPaceFilterActive(paceFilter);
  const globalMinPace = normalizePaceValue(paceFilter?.minPace);
  const pool = globalMinPace !== null ? filterCardsByPace(leaguePool, globalMinPace) : leaguePool;

  let iconCards = 0;
  let heroAndHofCards = 0;
  let womenCards = 0;
  for (const card of pool) {
    const chemType = getCardChemistryType(card);
    if (chemType === 'icon') {
      iconCards += 1;
    } else {
      if (chemType === 'hero' || chemType === 'hall_of_fut') {
        heroAndHofCards += 1;
      }
      const lid = resolveCardNumericLeagueId(card);
      if (isWomenLeague(lid, card.leagueId, card.leagueName)) {
        womenCards += 1;
      }
    }
  }

  const uniquePlayers = countUniqueBasePlayers(pool);
  const gkUniqueCount = countUniqueBasePlayers(leaguePool, (c) => isGoalkeeperCard(c));
  const cbUniqueCount = countUniqueBasePlayers(
    paceActive ? filterCardsByPace(leaguePool, getEffectiveMinPaceForRound(paceFilter, 0)) : leaguePool,
    (c) => c.positions.includes('CB'),
  );
  const lbUniqueCount = countUniqueBasePlayers(pool, (c) =>
    c.positions.some((p) => LEFT_FULLBACK_POS.has(p)),
  );
  const rbUniqueCount = countUniqueBasePlayers(pool, (c) =>
    c.positions.some((p) => RIGHT_FULLBACK_POS.has(p)),
  );
  const lmUniqueCount = countUniqueBasePlayers(pool, (c) => c.positions.includes('LM'));
  const rmUniqueCount = countUniqueBasePlayers(pool, (c) => c.positions.includes('RM'));

  const targetFormations: FormationPreset[] = (() => {
    const spec = options.formationOrVeto;
    if (!spec || spec === 'veto') {
      return [...FORMATION_LIST];
    }
    if (Array.isArray(spec)) {
      return spec
        .filter((id): id is FormationId => typeof id === 'string' && id in FORMATIONS)
        .map((id) => FORMATIONS[id]);
    }
    return [resolveFormation(spec as FormationPreset | FormationId)];
  })();

  const criticalIssues: string[] = [];
  const warningIssues: string[] = [];

  // Критические проверки достаточности идут по пулу лиг (без ослабления лиг доску не собрать),
  // а дефицит из-за высокого порога PAC выводится как понятное предупреждение (в генераторе работает мягкий фоллбэк по самым быстрым).
  const leagueCbUniqueCount = countUniqueBasePlayers(leaguePool, (c) => c.positions.includes('CB'));
  const leagueLbUniqueCount = countUniqueBasePlayers(leaguePool, (c) =>
    c.positions.some((p) => LEFT_FULLBACK_POS.has(p)),
  );
  const leagueRbUniqueCount = countUniqueBasePlayers(leaguePool, (c) =>
    c.positions.some((p) => RIGHT_FULLBACK_POS.has(p)),
  );
  const leagueLmUniqueCount = countUniqueBasePlayers(leaguePool, (c) => c.positions.includes('LM'));
  const leagueRmUniqueCount = countUniqueBasePlayers(leaguePool, (c) => c.positions.includes('RM'));

  if (leaguePool.length === 0) {
    criticalIssues.push('Не выбрано ни одной подходящей карты — выберите хотя бы одну лигу или включите Кумиров.');
  } else {
    if (gkUniqueCount < 6) {
      criticalIssues.push(
        `Мало вратарей в выбранных лигах (${gkUniqueCount} из мин. 6) — выберите ещё лигу или включите Кумиров.`,
      );
    } else if (gkUniqueCount < 12) {
      warningIssues.push(`Небольшой выбор вратарей (${gkUniqueCount} уникальных) — часть тиров доберётся из доступных ВРТ.`);
    }

    if (leagueCbUniqueCount < 14) {
      criticalIssues.push(
        `Мало центральных защитников (${leagueCbUniqueCount} из мин. 14) — выберите ещё лигу.`,
      );
    } else if (paceActive && cbUniqueCount < 18) {
      const r1Pace = getEffectiveMinPaceForRound(paceFilter, 0);
      warningIssues.push(
        `Порог PAC ${r1Pace}+ оставляет только ${cbUniqueCount} ЦЗ — недостающие слоты доберутся из самых быстрых доступных ЦЗ.`,
      );
    }

    const needsFullbacks = targetFormations.some((f) =>
      f.slots.some((s) => s.position === 'LB' || s.position === 'RB'),
    );
    if (needsFullbacks) {
      const fbTotal = countUniqueBasePlayers(leaguePool, (c) =>
        c.positions.some((p) => p === 'LB' || p === 'RB'),
      );
      if (leagueLbUniqueCount < 6 || leagueRbUniqueCount < 6 || fbTotal < 30) {
        criticalIssues.push(
          `Мало крайних защитников (ЛЗ: ${leagueLbUniqueCount}, ПЗ: ${leagueRbUniqueCount}, всего: ${fbTotal}/30) — выберите ещё лигу.`,
        );
      } else if (leagueLbUniqueCount < 14 || leagueRbUniqueCount < 14) {
        warningIssues.push(
          `Узкий выбор крайних защитников (ЛЗ: ${leagueLbUniqueCount}, ПЗ: ${leagueRbUniqueCount}).`,
        );
      }
    }

    const needsWideMids = targetFormations.some((f) =>
      f.rounds.some((r) => r.positions.includes('LM') && r.positions.includes('RM') && r.positions.length === 2),
    );
    if (needsWideMids) {
      const wmTotal = countUniqueBasePlayers(leaguePool, (c) =>
        c.positions.some((p) => p === 'LM' || p === 'RM'),
      );
      if (leagueLmUniqueCount < 6 || leagueRmUniqueCount < 6 || wmTotal < 30) {
        criticalIssues.push(
          `Мало фланговых полузащитников LM/RM (LM: ${leagueLmUniqueCount}, RM: ${leagueRmUniqueCount}, всего: ${wmTotal}/30) — выберите ещё лигу.`,
        );
      }
    }

    // Проверяем, хватает ли уникальных игроков на 30-карточную доску в каждом раунде целевых схем
    for (const formation of targetFormations) {
      for (let rIdx = 0; rIdx < formation.rounds.length; rIdx += 1) {
        const round = formation.rounds[rIdx]!;
        const roundPosSet = new Set<Position>(round.positions);
        const leagueCompatibleCount = countUniqueBasePlayers(leaguePool, (c) =>
          c.positions.some((p) => roundPosSet.has(p)),
        );
        if (leagueCompatibleCount < 30) {
          const posText = Array.from(roundPosSet).join('/');
          const msg = `В раунде ${round.roundNumber} (${posText}) только ${leagueCompatibleCount} из 30 уникальных игроков — выберите ещё лигу.`;
          if (!criticalIssues.includes(msg)) {
            criticalIssues.push(msg);
          }
          break;
        }

        if (paceActive) {
          const roundMinPace = getEffectiveMinPaceForRound(paceFilter, rIdx);
          if (roundMinPace !== null) {
            const paceRoundPool = filterCardsByPace(leaguePool, roundMinPace);
            const paceCompatibleCount = countUniqueBasePlayers(paceRoundPool, (c) =>
              c.positions.some((p) => roundPosSet.has(p)),
            );
            if (paceCompatibleCount < 30) {
              const posText = Array.from(roundPosSet).join('/');
              const msg = `Порог PAC ${roundMinPace}+ в Р${round.roundNumber} (${posText}) оставляет ${paceCompatibleCount}/30 игроков — нехватку доберём самыми быстрыми.`;
              if (!warningIssues.includes(msg)) {
                warningIssues.push(msg);
              }
            }
          }
        }
      }
    }

    if (criticalIssues.length === 0 && uniquePlayers < 140) {
      warningIssues.push(
        `Небольшой пул (${uniquePlayers} уникальных игроков) — возможны повторы между соседними матчами.`,
      );
    }
  }

  const status: LeaguePoolStatus =
    criticalIssues.length > 0 ? 'insufficient' : warningIssues.length > 0 ? 'warning' : 'ok';
  const issues = [...criticalIssues, ...warningIssues];

  return {
    status,
    totalCards: pool.length,
    uniquePlayers,
    iconCards,
    heroAndHofCards,
    womenCards,
    gkUniqueCount,
    cbUniqueCount,
    lbUniqueCount,
    rbUniqueCount,
    lmUniqueCount,
    rmUniqueCount,
    issues,
    summaryMessage: issues[0] ?? null,
  };
}

/** Псевдоним комплексной оценки достаточности пула (лиги + минимальная скорость PAC) */
export const evaluateDraftPool = evaluateLeaguePool;

/**
 * Короткая человекочитаемая метка активного пула лиг для UI и компактного publicSnapshot (< 50 КБ).
 * Примеры: "Все лиги", "Топ-5 мужских + Кумиры", "АПЛ, Бундеслига + Кумиры", "Бундеслига".
 */
export function formatLeaguePoolLabel(
  leagueFilter?: LeagueFilterConfig | null,
  catalog?: readonly LeagueCatalogEntry[],
): string {
  if (!leagueFilter || (leagueFilter.mode === 'all' && leagueFilter.includeIcons !== false)) {
    return 'Все лиги';
  }
  if (leagueFilter.mode === 'all' && leagueFilter.includeIcons === false) {
    return 'Все лиги (без Кумиров)';
  }
  if (leagueFilter.presetId === 'top5_men_icons') {
    return 'Топ-5 мужских + Кумиры';
  }
  if (leagueFilter.presetId === 'top5_men') {
    return 'Топ-5 мужских (без Кумиров)';
  }
  if (leagueFilter.presetId === 'all_men_icons') {
    return 'Все мужские + Кумиры';
  }

  const ids = leagueFilter.selectedLeagueIds;
  if (ids.length === 0) {
    return leagueFilter.includeIcons ? 'Только Кумиры' : 'Пул не выбран';
  }

  const catalogById = catalog ? new Map(catalog.map((e) => [e.leagueId, e])) : null;
  const names = ids.map((id) => {
    const short = SHORT_LEAGUE_LABELS[id];
    if (short) return short;
    const found = catalogById?.get(id);
    return found?.shortName ?? found?.name ?? `Лига #${id}`;
  });

  const iconsSuffix = leagueFilter.includeIcons ? ' + Кумиры' : '';
  if (names.length <= 2) {
    return `${names.join(', ')}${iconsSuffix}`;
  }
  if (names.length === 3 && `${names.join(', ')}${iconsSuffix}`.length <= 42) {
    return `${names.join(', ')}${iconsSuffix}`;
  }
  return `${names.slice(0, 2).join(', ')} + ещё ${names.length - 2}${iconsSuffix}`;
}
