/** Игровые позиции на поле EA FC */
export type Position =
  | 'GK'
  | 'CB'
  | 'LB'
  | 'RB'
  | 'CDM'
  | 'CM'
  | 'CAM'
  | 'LM'
  | 'RM'
  | 'LW'
  | 'RW'
  | 'ST';

/** Тиры стоимости карточек в очках бюджета (PTS) */
export type TierCost = 15 | 12 | 10 | 5 | 3 | 1;

/** Упорядоченный список тиров от самого дорогого к самому дешёвому */
export const TIER_COSTS: readonly TierCost[] = [15, 12, 10, 5, 3, 1] as const;

/** Жёсткий минимальный рейтинг базы (без серебра и бронзы) */
export const HARD_MIN_OVR = 75;

/** Количество карточек каждого тира в одном раунде */
export const CARDS_PER_TIER = 5;

/** Общее количество карточек в одном раунде (6 тиров × 5 карт) */
export const CARDS_PER_ROUND = TIER_COSTS.length * CARDS_PER_TIER;

/** Тип карточки EA FC 27 */
export type CardType = 'STANDARD' | 'TOTW' | 'PROMO' | 'ICON' | 'HERO';

/** Тип картинки карточки: вырезанный портрет (рендерится в щите FC 27) или полный готовый рендер */
export type CardImageKind = 'PORTRAIT' | 'FULL_CARD';

/** Идентификатор официального щита (оболочки) карточки EA FC 27 из public/shells/ */
export type CardShellId =
  | 'gold_rare'
  | 'gold_common'
  | 'totw'
  | 'icon'
  | 'hero'
  | 'winter_wildcards'
  | 'winter_wildcards_icon'
  | 'winter_wildcards_hero'
  | 'thunderstruck'
  | 'thunderstruck_icon'
  | 'barclaysmen'
  | 'barclaysmen_icon'
  | 'ultimate_scream'
  | 'running_riot'
  | 'promo_live';

/** 6 лицевых характеристик FUT-карточки (для вратарей GK: DIV, HAN, KIC, REF, SPD, POS) */
export interface CardFaceStats {
  pac: number;
  sho: number;
  pas: number;
  dri: number;
  def: number;
  phy: number;
}

/** Сторона игрока в драфте */
export type PlayerSide = 'RED' | 'BLUE';

/** Режим управления ходами (переключается на лету без сброса партии) */
export type ControlMode = 'PLAYERS' | 'HOST_ONLY';

/** Режим запуска приложения: сетевая игра или локально на одном ПК */
export type AppMode = 'ONLINE' | 'LOCAL';

/** Правило определения первого хода в каждом раунде */
export type RoundStarterRule = 'ALTERNATE' | 'ALWAYS_RED' | 'ALWAYS_BLUE' | 'RANDOM';

/** Идентификаторы встроенных тактических схем */
export type FormationId = '4-2-1-3' | '4-4-2' | '4-3-3 (4)' | '4-2-3-1' | '3-5-2';

/** Режим выбора тактической схемы перед стартом драфта */
export type FormationSelectionMode = 'fixed' | 'veto';

/** Правило первого бана в предматчевой фазе «Бан схем (Вето)» */
export type VetoFirstBanRule = 'RED' | 'BLUE' | 'RANDOM';

/** Запись об одном бане схемы в фазе вето */
export interface FormationVetoBan {
  formationId: FormationId;
  by: PlayerSide;
}

/** Компактное состояние предматчевой фазы «Бан схем (Вето)» */
export interface FormationVetoState {
  /** Пул схем (строго нечётная длина 2k + 1, минимум 3, без дубликатов) */
  pool: FormationId[];
  /** История банов схем в хронологическом порядке */
  bans: FormationVetoBan[];
  /** Сторона, которая банит схему прямо сейчас */
  currentTurnSide: PlayerSide;
  /** Победившая схема матча (заполняется, когда осталась ровно 1 незабаненная схема) */
  selectedFormationId: FormationId | null;
  /** Метка времени завершения вето (epoch ms) для плавного 1.5–2с перехода в Раунд 1 */
  completedAtMs?: number | null;
}

/** Жизненный цикл состояния партии драфта */
export type DraftLifecycleStatus = 'FORMATION_VETO' | 'IN_PROGRESS' | 'FINISHED';

/** Настраиваемые пороги рыночной цены (в монетах) для расчёта тиров 15/12/10/5/3/1 PTS */
export interface TierPriceThresholds {
  tier15: number;
  tier12: number;
  tier10: number;
  tier5: number;
  tier3: number;
}

/** Настраиваемые пороги рейтинга OVR для расчёта тиров 15/12/10/5/3/1 PTS (для FUT-DB / без цен) */
export interface OvrTierThresholds {
  special15: number;
  special12: number;
  special10: number;
  special5: number;
  special3: number;
  gold15: number;
  gold12: number;
  gold10: number;
  gold5: number;
  gold3: number;
}

/** Локальные настройки и состояние синхронизации бесплатного REST API FUT-DB.com (EA FC 27) */
export interface FutDbConfig {
  /** Бесплатный API-ключ FUT-DB.com (заголовок X-AUTH-TOKEN, хранится только локально) */
  apiKey: string;
  /** Пауза между HTTP-запросами к FUT-DB (в миллисекундах) */
  requestDelayMs: number;
  /** Автопауза, если x-ratelimit-remaining опустился ниже этого порога (минимум 20) */
  quotaSafetyBuffer: number;
  /** Суточный лимит запросов (из заголовка x-ratelimit-limit) */
  rateLimitLimit: number | null;
  /** Оставшееся число запросов сегодня (из заголовка x-ratelimit-remaining) */
  rateLimitRemaining: number | null;
  /** Дата последнего обновления лимита (ISO) */
  rateLimitUpdatedAt: string | null;
  /** Последняя полностью скачанная страница /api/players?page=N (для продолжения на следующий день) */
  lastDownloadedPage: number;
  /** Общее число страниц /api/players (из pagination.pageTotal) */
  totalPages: number | null;
  /** Дата последней синхронизации FUT-DB (ISO) */
  lastSyncAt: string | null;
  /** Загружены ли локальные справочники клубов/лиг/наций/редкостей в data/futdb_meta.json */
  metaLoaded: boolean;
  /** Количество записей в кэше справочников FUT-DB */
  metaCounts?: {
    clubs: number;
    leagues: number;
    nations: number;
    rarities: number;
  };
}

/** Результат проверки бесплатного ключа FUT-DB.com (1 запрос к /api/rarities?page=1) */
export type FutDbTestResult =
  | {
      ok: true;
      raritiesCount: number;
      sampleRarities: string[];
      rateLimitLimit: number | null;
      rateLimitRemaining: number | null;
      config: FutDbConfig;
    }
  | {
      ok: false;
      error: string;
      statusCode?: number;
      rateLimitLimit: number | null;
      rateLimitRemaining: number | null;
      config: FutDbConfig;
    };

/** Запрос на запуск / продолжение бесплатной синхронизации FUT-DB.com (строго 75+ OVR) */
export interface FutDbSyncRequest {
  apiKey?: string;
  /** Начать сначала со страницы 1 (иначе продолжает с lastDownloadedPage + 1) */
  restartFromPage1?: boolean;
  /** Принудительно обновить справочники клубов/лиг/наций/редкостей */
  refreshMeta?: boolean;
  requestDelayMs?: number;
  quotaSafetyBuffer?: number;
  ovrThresholds?: OvrTierThresholds;
  tierThresholds?: TierPriceThresholds;
}

/** Живой прогресс синхронизации FUT-DB.com (отправляется из main в renderer) */
export interface FutDbSyncProgress {
  phase:
    | 'IDLE'
    | 'LOADING_META'
    | 'SYNCING_PLAYERS'
    | 'SAVING'
    | 'PAUSED_QUOTA'
    | 'STOPPED'
    | 'DONE'
    | 'ERROR';
  message: string;
  currentPage: number;
  totalPages: number;
  savedCards: number;
  addedThisRun: number;
  droppedBelow75: number;
  rateLimitLimit: number | null;
  rateLimitRemaining: number | null;
  percent: number;
}

/** Итоговый ответ синхронизации FUT-DB.com */
export type FutDbSyncResponse =
  | {
      ok: true;
      stopped: boolean;
      pausedByQuota: boolean;
      completedAllPages: boolean;
      cards: DraftCard[];
      stats: CardsDatabaseStats;
      addedCount: number;
      droppedBelow75: number;
      lastDownloadedPage: number;
      totalPages: number;
      config: FutDbConfig;
      savedPath: string;
    }
  | {
      ok: false;
      error: string;
      config: FutDbConfig;
    };

/** Элемент короткого Промо-патча для быстрого добавления TOTW / Promo поверх базы */
export interface PromoPatchItem {
  baseName?: string;
  basePlayerId?: string | number;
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
}

/** Итог применения Промо-патча к базе */
export interface PromoPatchApplyResult {
  createdCards: DraftCard[];
  mergedDatabase: DraftCard[];
  matchedCount: number;
  unmatchedItems: string[];
  droppedBelow75: number;
}

/** Статистика локальной базы карточек EA FC 27 (75+ OVR) */
export interface CardsDatabaseStats {
  total: number;
  promoCount: number;
  totwCount: number;
  iconCount: number;
  heroCount: number;
  goldCount: number;
  updatedAt: string | null;
  sourceLabel: string;
  minGoldOvr: number;
}

/** Платформа рыночных цен FUTMCP */
export type FutMcpPlatform = 'console' | 'pc';

/** Запрос на синхронизацию актуальных спецкарт EA FC 27 (TOTW / Промо / Кумиры / Герои) через FUTMCP */
export interface SpecialCardsSyncRequest {
  platform?: FutMcpPlatform;
  tierThresholds?: TierPriceThresholds;
  ovrThresholds?: OvrTierThresholds;
}

/** Живой прогресс загрузки спецкарт EA FC 27 через FUTMCP */
export interface SpecialCardsSyncProgress {
  phase: 'IDLE' | 'CONNECTING' | 'SYNCING_VERSIONS' | 'SAVING' | 'STOPPED' | 'DONE' | 'ERROR';
  message: string;
  processedVersions: number;
  totalVersions: number;
  loadedSpecials: number;
  totwCount: number;
  promoCount: number;
  heroCount: number;
  iconCount: number;
  percent: number;
}

/** Итоговый ответ загрузки спецкарт EA FC 27 через FUTMCP */
export type SpecialCardsSyncResponse =
  | {
      ok: true;
      stopped: boolean;
      cards: DraftCard[];
      stats: CardsDatabaseStats;
      loadedSpecials: number;
      droppedUntradeableOrLow: number;
      platform: FutMcpPlatform;
      savedPath: string;
    }
  | {
      ok: false;
      error: string;
    };

/** Формат файла базы данных fc27_cards_db.json */
export interface Fc27CardsDatabaseFile {
  version: 2 | 3 | 4 | 5;
  game: 'EA_FC_27';
  hardMinOvr: 75;
  minGoldOvr: number;
  updatedAt: string;
  sourceLabel: string;
  tierThresholds: TierPriceThresholds;
  ovrThresholds?: OvrTierThresholds;
  cards: DraftCard[];
}

/** Контрольная проверка трансферного игрока сезона 2026/27 */
export interface TransferSpotCheck {
  queryName: string;
  found: boolean;
  cardId?: string;
  name?: string;
  ovr?: number;
  clubName?: string;
  leagueName?: string;
  hasPortraitUrl: boolean;
  hasClubImageUrl: boolean;
  hasNationImageUrl: boolean;
}

/** Структурированный отчёт валидации базы карточек EA FC 27 */
export interface CardsDbValidationReport {
  valid: boolean;
  totalCards: number;
  goldCount: number;
  iconCount: number;
  heroCount: number;
  promoCount: number;
  totwCount: number;
  below75Count: number;
  duplicateIdCount: number;
  removedOrSyntheticIds: string[];
  missingPortraitIds: string[];
  missingClubOrEmblemIds: string[];
  missingNationOrFlagIds: string[];
  missingStatsIds: string[];
  transferChecks: TransferSpotCheck[];
  issues: string[];
}

/** Прогресс встроенной синхронизации открытой базы EA FC 27 (отправляется из main в renderer) */
export interface Fc27SyncProgress {
  phase:
    | 'IDLE'
    | 'CONNECTING'
    | 'SYNCING_GOLD'
    | 'SYNCING_PROMOS'
    | 'SAVING'
    | 'DONE'
    | 'STOPPED'
    | 'ERROR';
  mode: 'FULL' | 'PROMOS_ONLY';
  message: string;
  processedRows: number;
  totalRows: number;
  savedCards: number;
  droppedBelow75: number;
  percent: number;
}

/** Запрос на запуск синхронизации открытой базы EA FC 27 */
export interface Fc27SyncRequest {
  mode: 'FULL' | 'PROMOS_ONLY';
  minGoldOvr: number;
  tierThresholds?: TierPriceThresholds;
  ovrThresholds?: OvrTierThresholds;
}

/** Итоговый ответ синхронизации открытой базы EA FC 27 */
export type Fc27SyncResponse =
  | {
      ok: true;
      stopped: boolean;
      cards: DraftCard[];
      stats: CardsDatabaseStats;
      droppedBelow75: number;
      tierThresholds: TierPriceThresholds;
      savedPath: string;
    }
  | {
      ok: false;
      error: string;
    };

/** Тип химического профиля карты по правилам EA FC 27 */
export type CardChemistryType = 'icon' | 'hero' | 'hall_of_fut' | 'standard';

/** Особый профиль сыгранности карточки (например, для промо-карт или кастомных правил) */
export interface CardChemProfile {
  /** Гарантированный минимум химии при нахождении на родной позиции */
  guaranteedChemistry?: 0 | 1 | 2 | 3;
  /** Вклад в счётчик клуба на родной позиции (по умолчанию 1 для STANDARD/PROMO/TOTW, 0 для ICON/HERO/HALL_OF_FUT) */
  clubWeight?: number;
  /** Вклад в счётчик своей лиги на родной позиции (EA FC 27: 1 для STANDARD/HERO/HALL_OF_FUT, 0 для ICON) */
  leagueWeight?: number;
  /** Вклад в счётчик нации на родной позиции (EA FC 27: 1 для всех типов) */
  nationWeight?: number;
  /** Бонус ко ВСЕМ лигам состава (для ICON = 1) */
  allLeaguesBonus?: number;
}

/** Карточка футболиста в пуле драфта EA FC 27 */
export interface DraftCard {
  id: string;
  basePlayerId: string;
  name: string;
  ovr: number;
  /** Основная позиция (индекс 0) и альтернативные позиции */
  positions: Position[];
  clubId: string;
  clubName: string;
  leagueId: string;
  leagueName: string;
  nationId: string;
  nationName: string;
  cardType: CardType;
  /** 6 лицевых характеристик (PAC/SHO/PAS/DRI/DEF/PHY; для GK — DIV/HAN/KIC/REF/SPD/POS) */
  stats?: CardFaceStats;
  statsEstimated?: boolean;
  metadataSource?: 'LOCAL_DUMP';
  /** Реальный рейтинг FUT.GG из локальной карты GG (по точному EA ID). */
  ggRating?: number;
  ggBestPosition?: Position;
  /** Попозиционные GG-рейтинги из SSR FUT.GG (максимум по ролям каждой позиции игрока) */
  ggrByPosition?: Partial<Record<Position, number>>;
  /** Эффективный позиционный GG-рейтинг карты для текущего раунда / слота */
  effectiveGgr?: number;
  /** Позиция, по которой вычислен effectiveGgr в текущем раунде */
  effectiveGgrPosition?: Position;
  /** Рабочая нога (если присутствует в источнике) */
  foot?: 'Right' | 'Left';
  /** Звёзды финтов (1–5) */
  skillMoves?: number;
  /** Звёзды слабой ноги (1–5) */
  weakFoot?: number;
  /** Идентификатор редкости/промо EA / FUT-DB */
  rarityId?: number;
  /** Название редкости/промо (например, TOTW, Winter Wildcards, Thunderstruck, Icon, Hero, Gold Rare) */
  rarityName?: string;
  /** Название события / промо (совместимо с promo-патчами) */
  promoName?: string;
  /** Числовой ID карточки в FUT-DB.com (для /api/futdb/player-image/:playerId) */
  futdbPlayerId?: number;
  /** Числовой ID клуба в FUT-DB / EA (для /api/futdb/club-image/:clubId) */
  futdbClubId?: number;
  /** Числовой ID нации в FUT-DB / EA (для /api/futdb/nation-image/:nationId) */
  futdbNationId?: number;
  /** Числовой ID лиги в FUT-DB / EA (для /api/futdb/league-image/:leagueId) */
  futdbLeagueId?: number;
  /** Локальный прокси-URL эмблемы клуба (/api/futdb/club-image/:clubId) */
  clubImageUrl?: string;
  /** Исходный официальный URL эмблемы клуба (team.imageUrl из официального JSON EA FC 27) */
  clubSourceImageUrl?: string;
  /** Локальный прокси-URL флага нации (/api/futdb/nation-image/:nationId) */
  nationImageUrl?: string;
  /** Исходный официальный URL флага нации (nationality.imageUrl из официального JSON EA FC 27) */
  nationSourceImageUrl?: string;
  /** Локальный прокси-URL логотипа лиги (/api/futdb/league-image/:leagueId) */
  leagueImageUrl?: string;
  /** URL логотипа из league.imageUrl каталога EA, когда предоставлен. */
  leagueSourceImageUrl?: string;
  /** Официальный щит карточки EA FC 27 (gold_rare, totw, icon, hero, winter_wildcards, ...) */
  cardShell?: CardShellId;
  tierCost: TierCost;
  coinPrice: number;
  /** Только для встроенного офлайн-набора, когда база рынка ещё не загружена. */
  offlineFallback?: boolean;
  isSbc?: boolean;
  isObjective?: boolean;
  isTradeable?: boolean;
  /** Платформа рыночной цены, подтверждённой FUTMCP. */
  marketPlatform?: FutMcpPlatform;
  /** EA-идентификаторы версии и каталог action shot, если источник их предоставил. */
  resourceId?: string;
  defId?: string;
  dynamicAssetGuid?: string;
  dynamicImageUrl?: string;
  specialImageIsDynamic?: boolean;
  /** Отображаемый URL портрета/фото карты (/api/futdb/player-image/:id или /api/card-image/:eaId) */
  imageUrl?: string;
  /** Исходный удалённый URL портрета/рендера карты для ленивого дискового кэша */
  sourceImageUrl?: string;
  /** PORTRAIT — портрет/динамическое фото внутри щита EA FC 27; FULL_CARD — готовый полный рендер */
  imageKind?: CardImageKind;
  /** Явный химический тип карты (компактный флаг для публичных снапшотов) */
  chemType?: CardChemistryType;
  chemProfile?: CardChemProfile;
}

/** Описание одного слота на футбольном поле */
export interface FormationSlot {
  slotId: string;
  position: Position;
  label: string;
  /** Координата X на поле в процентах (0 — левый край, 100 — правый край) */
  x: number;
  /** Координата Y на поле в процентах (0 — атака сверху, 100 — ворота снизу) */
  y: number;
  /** Индекс раунда (0..3 или 0..4), в котором заполняется слот */
  roundIndex: number;
}

/** Описание раунда драфта в рамках схемы */
export interface RoundDefinition {
  roundNumber: number;
  title: string;
  slotIds: string[];
  positions: Position[];
  /** В раунде 1 первый пик каждого игрока обязан быть вратарём (GK) */
  requireGkFirstPick?: boolean;
}

/** Полный пресет тактической схемы */
export interface FormationPreset {
  id: FormationId;
  name: string;
  description: string;
  slots: FormationSlot[];
  rounds: RoundDefinition[];
}

/** Конфигурация тренера для расчёта сыгранности */
export interface ManagerConfig {
  leagueId?: string;
  leagueName?: string;
  nationId?: string;
  nationName?: string;
}

/** Опции движка расчёта сыгранности */
export interface ChemistryOptions {
  /** Вручную заданный тренер */
  manager?: ManagerConfig | null;
  /** Автоматический подбор оптимального тренера (+1 к одной лиге и +1 к одной нации) */
  useOptimalManager?: boolean;
}

/** Назначение карточки в конкретный слот схемы */
export interface SlotAssignment {
  slot: FormationSlot;
  card: DraftCard | null;
}

/** Детализация сыгранности отдельной карточки в стартовом составе */
export interface CardChemistryBreakdown {
  slotId: string;
  slotPosition: Position;
  cardId: string;
  inPosition: boolean;
  chemistry: 0 | 1 | 2 | 3;
  clubPoints: number;
  leaguePoints: number;
  nationPoints: number;
}

/** Результат расчёта сыгранности состава */
export interface ChemistryCalculationResult {
  totalChemistry: number;
  inPositionCount: number;
  totalOvr: number;
  averageOvr: number;
  cards: CardChemistryBreakdown[];
  clubCounts: Record<string, number>;
  leagueCounts: Record<string, number>;
  nationCounts: Record<string, number>;
  appliedManager: ManagerConfig | null;
}

/** Результат поиска оптимальных 11 игроков из 11 или 12 */
export interface OptimalSquadResult {
  startingAssignments: SlotAssignment[];
  benchedCard: DraftCard | null;
  chemistry: ChemistryCalculationResult;
  totalChemistry: number;
  inPositionCount: number;
  totalOvr: number;
}

/** Тип сыгранности (линка) между двумя карточками */
export type ChemLinkType = 'club' | 'league' | 'nation' | 'icon';

/** Подробное описание линков кандидата с конкретной картой состава */
export interface CardLinkDetail {
  cardId: string;
  linkTypes: ChemLinkType[];
}

/** Результат живого превью влияния карточки при наведении */
export interface CardImpactPreview {
  oldChemistry: number;
  newChemistry: number;
  chemistryDelta: number;
  linkedCardIds: string[];
  links: CardLinkDetail[];
  projectedResult: OptimalSquadResult;
}

/** Режим фильтрации пула по лигам */
export type LeagueFilterMode = 'all' | 'custom';

/** Готовый пресет фильтра пула по лигам */
export type LeagueFilterPresetId =
  | 'all'
  | 'top5_men_icons'
  | 'top5_men'
  | 'all_men_icons'
  | 'custom';

/** Компактная конфигурация фильтра пула по лигам и Кумирам */
export interface LeagueFilterConfig {
  mode: LeagueFilterMode;
  presetId: LeagueFilterPresetId;
  /** Разрешённые числовые EA leagueId (futdbLeagueId), используются когда mode === 'custom' */
  selectedLeagueIds: number[];
  /** Включать ли Кумиров (Icons) поверх выбранных лиг */
  includeIcons: boolean;
}

/** Компактная конфигурация фильтра полевых игроков по минимальной скорости (PAC, не влияет на GK) */
export interface PaceFilterConfig {
  /** Общий минимальный показатель скорости PAC (1–99) для полевых игроков; null = выключено */
  minPace: number | null;
  /** Опциональное переопределение минимальной скорости для конкретных раундов (индексы 0, 1, 2, 3...) */
  perRoundMinPace?: Partial<Record<number, number | null>>;
}

/** Фильтры генерации пака драфта */
export interface DraftPackFilters {
  /** GG — основной критерий; цена используется только до импорта GG-файла. */
  ggTierGrading?: import('./engine/ggTierGrading').GgTierGrading;
  tierCriteria?: 'GG_RATING' | 'PRICE';
  /** Карты на досках последних четырёх завершённых запусков, от старого к новому. */
  recentSessionCardIds?: readonly (readonly string[])[];
  excludeUntradeableCards?: boolean;
  /** Фильтр пула по лигам и Кумирам (пресеты и ручной мультиселект) */
  leagueFilter?: LeagueFilterConfig;
  /** Фильтр полевых игроков по минимальной скорости (PAC, никогда не отсеивает GK) */
  paceFilter?: PaceFilterConfig;
  leagues?: string[];
  nations?: string[];
  clubs?: string[];
  cardTypes?: CardType[];
  minOvr?: number;
  maxOvr?: number;
  /** Максимальная цена карты в монетах EA FC */
  maxCoinPrice?: number;
  includeIcons?: boolean;
  includeHeroes?: boolean;
  includePromos?: boolean;
  /** Приоритет спецкарт (Промо / TOTW / Кумиры / Герои) при генерации раундов */
  prioritizeSpecialCards?: boolean;
  /** Целевая доля спецкарт в раунде (0–100%, по умолчанию 45% при наличии спецкарт в базе) */
  specialCardsSharePercent?: number;
  /** Вторая схема (если выбраны индивидуальные схемы игроков — позиции объединяются в раундах) */
  secondaryFormationId?: FormationId;
  /** Фиксированный сид ГПСЧ для воспроизводимой генерации */
  seed?: number;
}

/** Сгенерированный набор из 30 карточек одного раунда */
export interface DraftRoundPack {
  roundNumber: number;
  title: string;
  slotIds: string[];
  positions: Position[];
  requireGkFirstPick: boolean;
  cards: DraftCard[];
}

/** Пул карточек для Ящика Пандоры (12-й игрок) */
export interface PandoraPool {
  good: DraftCard[];
  weak: DraftCard[];
}

/** Полный сгенерированный пакет драфта */
export interface GeneratedDraftPack {
  formationId: FormationId;
  rounds: DraftRoundPack[];
  pandoraPool: PandoraPool;
}

/** Формат экспорта/импорта готового пака в JSON */
export interface ExportedDraftPackFile {
  version: 1;
  exportedAt: string;
  formationId: FormationId;
  pack: GeneratedDraftPack;
  customCards?: DraftCard[];
}

/** Пресет стартовых бюджетов / гандикапов */
export interface BudgetPreset {
  id: string;
  label: string;
  redBudget: number;
  blueBudget: number;
  isCustom?: boolean;
}

/** Тип шага в ленте ходов */
export type TurnActionType = 'BAN' | 'PICK';

/** Фаза внутри раунда драфта */
export type TurnPhase = 'BAN_PHASE_1' | 'PICK_PHASE_1' | 'BAN_PHASE_2' | 'PICK_PHASE_2';

/** Один шаг ленты ходов */
export interface TurnStep {
  roundIndex: number;
  stepIndex: number;
  type: TurnActionType;
  phase: TurnPhase;
  side: PlayerSide;
  /** Принудительная позиция (например, 'GK' для первого пика в раунде 1) */
  requiredPosition?: Position;
}

/** Состояние ожидания выбора слота для мультипозиционного игрока */
export interface PendingSlotSelection {
  side: PlayerSide;
  cardId: string;
  eligibleSlotIds: string[];
  isOutOfPosition: boolean;
}

/** Режим дебаффа при истечении таймера хода (00:00) */
export type TimeoutDebuffMode = 'only_cost_1' | 'opponent_picks';

/** Активный дебафф текущего хода после истечения таймера */
export interface ActiveTimeoutDebuff {
  type: TimeoutDebuffMode;
  victimSide: PlayerSide;
  chooserSide: PlayerSide;
  /** Для only_cost_1: потолок цены (обычно 1; при физическом отсутствии 1 PT карт — минимально доступная цена) */
  effectiveMaxCost?: number;
}

/** Настройки партии драфта */
export interface FutggR2Status {
  lastR2SyncAt: string;
  manifestHashes: Record<string, string>;
  updatedGgCount: number;
  updatedPriceCount: number;
  source: 'r2.fut.gg';
}

export type FutggR2SyncResult =
  | { ok: true; status: FutggR2Status; cards: DraftCard[]; stats: CardsDatabaseStats }
  | { ok: false; error: string };

/** Манифест предсобранного сжатого бандла базы карт и позиционных GG-рейтингов (`db-manifest.json`) */
export interface DbBundleManifest {
  version: string;
  updatedAt: string;
  sha256: string;
  cardsCount: number;
  ggrCount: number;
  gzipBytes: number;
  rawBytes?: number;
  source?: string;
}

/** Состояние локального бандла базы (`db-bundle.json.gz`) и фонового Stale-While-Revalidate обновления */
export interface DbBundleStatus {
  version: string | null;
  updatedAt: string | null;
  sha256: string | null;
  cardsCount: number;
  ggrCount: number;
  gzipBytes: number;
  loadTimeMs: number | null;
  source: 'bundle_gz' | 'seed_gz' | 'legacy_json' | 'none';
  filePath?: string;
  hasBackup: boolean;
  backupUpdatedAt: string | null;
  lastCheckAt: string | null;
  lastUpdateResult: 'idle' | 'up_to_date' | 'updated' | 'pending_apply' | 'error';
  lastError: string | null;
  pendingApply: boolean;
}

export type DbBundleUpdateResult =
  | {
      ok: true;
      updated: boolean;
      pendingApply: boolean;
      status: DbBundleStatus;
      cards?: DraftCard[];
      stats?: CardsDatabaseStats;
    }
  | { ok: false; error: string; status: DbBundleStatus };

export type DbBundleRollbackResult =
  | {
      ok: true;
      status: DbBundleStatus;
      cards: DraftCard[];
      stats: CardsDatabaseStats;
    }
  | { ok: false; error: string; status: DbBundleStatus };

export interface DraftSettings {
  autoSyncFutggR2?: boolean;
  showGgRating?: boolean;
  ggTierGrading?: import('./engine/ggTierGrading').GgTierGrading;
  tierCriteria?: 'GG_RATING' | 'PRICE';
  excludeUntradeableCards?: boolean;
  /** Фильтр пула по лигам и Кумирам */
  leagueFilter?: LeagueFilterConfig;
  /** Короткая текстовая метка активного пула лиг (передаётся в publicSnapshot вместо массива ID) */
  poolLabel?: string;
  /** Фильтр полевых игроков по минимальной скорости (PAC, никогда не влияет на GK) */
  paceFilter?: PaceFilterConfig;
  /** Короткая метка фильтра скорости для отображения у гостя/зрителя в лобби и шапке */
  paceLabel?: string;
  /** Целевая доля спецкарт при создании раундов. */
  specialCardsSharePercent?: number;
  formationId: FormationId;
  /** Режим выбора схемы: 'fixed' (фиксированная сразу) или 'veto' (предматчевый бан схем) */
  formationSelectionMode?: FormationSelectionMode;
  /** Размер пула схем в режиме вето (строго нечётный, минимум 3) */
  formationVetoPoolSize?: number;
  /** Кто банит первым в фазе вето схем */
  formationVetoFirstBan?: VetoFirstBanRule;
  /** Включить индивидуальные схемы для Красного и Синего */
  useIndividualFormations?: boolean;
  redFormationId?: FormationId;
  blueFormationId?: FormationId;
  /** Базовый стартовый бюджет очков PTS на игрока */
  startingBudget: number;
  /** Индивидуальный стартовый бюджет Красного (если задан, переопределяет startingBudget) */
  redStartingBudget?: number;
  /** Индивидуальный стартовый бюджет Синего (если задан, переопределяет startingBudget) */
  blueStartingBudget?: number;
  /** Бонус +7 PTS за победу в прошлой стадии для Красного */
  redStageBonus?: boolean;
  /** Бонус +7 PTS за победу в прошлой стадии для Синего */
  blueStageBonus?: boolean;
  /** Стоимость активации Ящика Пандоры (по умолчанию 7 PTS) */
  pandoraCost: number;
  /** Вероятность выпадения годной карты из Ящика Пандоры (0..1) */
  pandoraGoodChance: number;
  /** Блокировать открытие Ящика Пандоры при истечении таймера (00:00) */
  lockPandoraOnTimeout?: boolean;
  /** Стартовое время шахматного таймера в секундах (по умолчанию 600 = 10:00) */
  initialTimerSeconds: number;
  /** Режим дебаффа при истечении таймера хода (00:00) */
  timeoutDebuffMode?: TimeoutDebuffMode;
  /** Длительность синхронного интро-экрана перед 1-м раундом и между раундами в мс (по умолчанию 6500) */
  roundIntroMs?: number;
  /** @deprecated Авто-тренер удалён — химия считается строго по 11 игрокам на поле */
  useOptimalManager?: boolean;
  /** Кто делает первый ход в 1-м раунде */
  firstTurnSide: PlayerSide;
  /** Правило выбора первого хода в каждом раунде */
  roundStarterRule?: RoundStarterRule;
  appMode: AppMode;
  initialControlMode: ControlMode;
  redName: string;
  blueName: string;
}

/** Состояние одного участника драфта */
export interface PlayerDraftState {
  side: PlayerSide;
  name: string;
  /** Изначальный бюджет с учётом гандикапа и бонуса +7 PTS */
  startingBudget: number;
  budget: number;
  /** Тактическая схема игрока (совпадает с общей или индивидуальная) */
  formation: FormationPreset;
  /** Оставшееся время шахматного таймера в миллисекундах */
  timeRemainingMs: number;
  /** 11 основных слотов схемы (ключ — slotId) */
  slots: Record<string, DraftCard | null>;
  pandoraUsed: boolean;
  pandoraCard: DraftCard | null;
  pandoraOutcome: 'GOOD' | 'WEAK' | null;
  /** true после ручной перестановки слотов (SWAP_SLOTS): химия считается строго по текущим слотам без авто-перетасовки */
  manualSlotArrangement?: boolean;
  /** Явно указанный 12-й запасной игрок при ручной перестановке (если отличается от pandoraCard) */
  benchedCard?: DraftCard | null;
  /** Актуальный расчёт сыгранности состава строго по фактическим слотам (или 11 из 12 до ручного свапа) */
  optimalSquad: OptimalSquadResult;
}

/** Состояние одного раунда в активной партии */
export interface DraftRoundState {
  roundNumber: number;
  title: string;
  slotIds: string[];
  /** Слоты этого раунда индивидуально для каждой стороны */
  slotIdsBySide?: Record<PlayerSide, string[]>;
  positions: Position[];
  requireGkFirstPick: boolean;
  cards: DraftCard[];
  bannedCardIds: string[];
  pickedCardIds: Record<string, PlayerSide>;
  turnTape: TurnStep[];
}

/** Запись в журнале событий партии */
export interface DraftLogEntry {
  id: string;
  timestamp: string;
  roundNumber: number;
  side?: PlayerSide;
  actionType: DraftAction['type'];
  message: string;
}

/** Снимок состояния партии для стеков Undo / Redo (без рекурсивной истории) */
export interface DraftStateSnapshot {
  actionLabel?: string;
  status: DraftLifecycleStatus;
  formation?: FormationPreset;
  formationVeto?: FormationVetoState | null;
  rounds: DraftRoundState[];
  currentRoundIndex: number;
  currentStepIndex: number;
  currentTurn: TurnStep | null;
  players: Record<PlayerSide, PlayerDraftState>;
  pandoraPool?: PandoraPool;
  usedPandoraCardIds: string[];
  rngState: number;
  actionLog: DraftLogEntry[];
  /** Активный дебафф при истечении таймера на текущем ходе (сохраняется в Undo/Redo) */
  timeoutDebuff?: ActiveTimeoutDebuff | null;
}

/** Авторитарное состояние всей партии драфта */
export interface DraftState extends DraftStateSnapshot {
  id: string;
  createdAt: string;
  updatedAt: string;
  settings: DraftSettings;
  controlMode: ControlMode;
  isPaused: boolean;
  /** Момент последнего списания. На паузе остаток хранится в timeRemainingMs. */
  clockAtMs?: number | null;
  /** Unix-таймстемп (мс) окончания синхронного интро-экрана раунда (таймер на паузе, доска заблокирована) */
  roundIntroUntil?: number | null;
  canUndo?: boolean;
  canRedo?: boolean;
  lastActionLabel?: string;
  hostNotice?: { message: string; at: number };
  formation: FormationPreset;
  /** Состояние предматчевой фазы «Бан схем (Вето)» (или null в режиме fixed) */
  formationVeto?: FormationVetoState | null;
  pendingSlotSelection: PendingSlotSelection | null;
  pandoraPool: PandoraPool;
  /** Доступность Пандоры в сетевом представлении без передачи всего пула. */
  remotePandoraAvailable?: boolean;
  /** Серверный дедлайн текущего хода (epoch ms на часах хоста) для плавного локального таймера без спама */
  turnEndsAt?: number | null;
  /** Зафиксированный остаток мс обоих игроков на момент снапшота / паузы */
  pausedRemainingMs?: Record<PlayerSide, number>;
  /** Монотонная версия публичного снапшота */
  stateVersion?: number;
  history: DraftStateSnapshot[];
  future: DraftStateSnapshot[];
}

/** Авторизованный отправитель действия (определяется сервером/хостом) */
export interface ActionActor {
  /** Истинно для хоста/ведущего */
  isHost: boolean;
  /** Сторона отправителя. В PLAYERS проверяется по праву выбора, которое может перейти сопернику. */
  actorSide?: PlayerSide;
}

/** Все действия редюсера драфта */
export type DraftAction =
  | { type: 'BAN_FORMATION'; formationId: FormationId }
  | { type: 'START_DRAFT_AFTER_VETO' }
  | { type: 'BAN_CARD'; cardId: string }
  | { type: 'PICK_CARD'; cardId: string; slotId?: string }
  | { type: 'SELECT_SLOT'; slotId: string }
  | { type: 'CANCEL_SLOT_SELECTION' }
  | { type: 'SWAP_SLOTS'; side: PlayerSide; fromSlotId: string; toSlotId: string }
  | { type: 'OPEN_PANDORA' }
  | { type: 'SET_CONTROL_MODE'; controlMode: ControlMode }
  | { type: 'TOGGLE_PAUSE'; paused?: boolean }
  | { type: 'TICK_TIMER'; deltaMs?: number }
  | { type: 'UNDO' }
  | { type: 'REDO' };

/** Коды ошибок валидации действий драфта */
export type DraftErrorCode =
  | 'DRAFT_FINISHED'
  | 'DRAFT_PAUSED'
  | 'ROUND_INTRO_ACTIVE'
  | 'UNAUTHORIZED_ACTION'
  | 'WRONG_TURN_SIDE'
  | 'WRONG_TURN_PHASE'
  | 'INVALID_FORMATION'
  | 'FORMATION_ALREADY_BANNED'
  | 'VETO_ALREADY_COMPLETED'
  | 'VETO_NOT_COMPLETED'
  | 'PENDING_SLOT_SELECTION'
  | 'NO_PENDING_SLOT_SELECTION'
  | 'INVALID_SLOT'
  | 'CARD_NOT_FOUND'
  | 'CARD_ALREADY_BANNED'
  | 'CARD_ALREADY_PICKED'
  | 'GK_REQUIRED_FIRST'
  | 'GK_LIMIT_REACHED'
  | 'OUT_OF_BUDGET'
  | 'TIMER_EXPIRED_ONLY_1PT'
  | 'DUPLICATE_BASE_PLAYER'
  | 'PANDORA_ALREADY_USED'
  | 'PANDORA_BUDGET_LOCKED'
  | 'PANDORA_POOL_EXHAUSTED'
  | 'NOTHING_TO_UNDO'
  | 'NOTHING_TO_REDO';

/** Результат выполнения действия в draftEngine */
export type DraftActionResult =
  | {
      ok: true;
      state: DraftState;
      /** true, если карта мультипозиционная и требуется вызов SELECT_SLOT */
      awaitingSlotSelection?: boolean;
    }
  | {
      ok: false;
      error: DraftErrorCode;
      message: string;
      state: DraftState;
    };

/** Подключённый участник сетевой комнаты */
export interface ConnectedParticipant {
  clientId: string;
  socketId: string;
  name: string;
  role: 'HOST' | 'GUEST' | 'SPECTATOR';
  side: PlayerSide;
  ready: boolean;
  connected: boolean;
  connectedAt: string;
}

/** Найденный локальный / VPN IPv4-адрес сервера хоста */
export interface NetworkAddressOption {
  label: string;
  interfaceName: string;
  ip: string;
  url: string;
  watchUrl?: string;
  kind: 'vpn' | 'lan' | 'localhost';
}

/** Статус встроенного Cloudflare Quick Tunnel */
export type PublicProvider = 'auto' | 'localhost.run' | 'pinggy' | 'cloudflared';
export type TunnelStatus = 'IDLE' | 'STARTING' | 'ACTIVE' | 'NOT_FOUND' | 'ERROR';

/** Информация о публичном туннеле cloudflared */
export interface TunnelState {
  status: TunnelStatus;
  provider?: PublicProvider;
  /** Полная пригласительная ссылка с ?pin=XXXX */
  url?: string;
  /** Публичная ссылка для наблюдателей (?watch=CODE) */
  watchUrl?: string;
  /** Базовый URL туннеля без параметров */
  rawUrl?: string;
  error?: string;
  /** Прямая ссылка на официальный бинарник cloudflared для Windows x64 */
  downloadUrl: string;
  /** Папка, рядом с которой приложение ищет cloudflared.exe */
  recommendedDir: string;
}

/** Фаза сессии (Стартовое меню -> Лобби -> Драфт) */
export type SessionPhase = 'START' | 'LOBBY' | 'DRAFTING';

/** Выбранный провайдер онлайн-транспорта: собственный релей-сервер Socket.IO или резервный Supabase */
export type OnlineTransportProvider = 'relay' | 'supabase';

/** Настройки облачного онлайна (Свой сервер Socket.IO / Amvera или резервный Supabase + GitHub Pages) */
export interface CloudOnlineConfig {
  /** Активный провайдер онлайн-транспорта ('relay' | 'supabase') */
  provider?: OnlineTransportProvider;
  /** URL собственного релей-сервера Socket.IO (например, https://xxx.amvera.io или http://localhost:3001) */
  relayServerUrl?: string;
  publicWebUrl: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
}

/** Результат проверки подключения к онлайн-транспорту (Socket.IO релей или Supabase Realtime) */
export type CloudConnectionTestResult =
  | {
      ok: true;
      latencyMs: number;
      buildId?: string | null;
      rooms?: number;
      provider?: OnlineTransportProvider;
    }
  | { ok: false; error: string };

/** Готовые облачные ссылки комнаты (1v1 сопернику и наблюдателям) */
export interface CloudRoomLinks {
  roomId: string;
  playerUrl: string;
  spectatorUrl: string;
}

/** Авторитарное состояние комнаты в лобби и во время партии */
export interface LobbyState {
  phase: 'LOBBY' | 'DRAFTING';
  /** Публичный код облачной комнаты (например, VETO1234), безопасен для отображения гостю и зрителям */
  roomId?: string;
  /** Короткий Build ID хоста для детекции рассинхрона версий с GitHub Pages */
  hostBuildId?: string;
  roomPin: string;
  spectatorCode?: string;
  spectatorCount?: number;
  transportMode?: 'CLOUD' | 'LAN';
  cloudLinks?: CloudRoomLinks;
  port: number;
  appMode: AppMode;
  controlMode: ControlMode;
  formationId: FormationId;
  hostSide: PlayerSide;
  hostName: string;
  guestName: string | null;
  participants: ConnectedParticipant[];
  addresses: NetworkAddressOption[];
  primaryLanUrl: string;
  primaryLanWatchUrl?: string;
  tunnel: TunnelState;
  settings: DraftSettings;
  hasCustomPack?: boolean;
}

/** Полный снимок сетевой комнаты, синхронизируемый по Socket.IO */
export interface RoomSnapshot {
  lobby: LobbyState;
  draft: DraftState | null;
  serverTime: number;
}

/** Идентификация локального клиента в текущей сессии */
export interface SessionIdentity {
  clientId: string;
  name: string;
  isHost: boolean;
  side: PlayerSide;
  role?: 'HOST' | 'GUEST' | 'SPECTATOR';
}

/** Информация о сетевой комнате хоста (Express + Socket.IO) */
export interface RoomInfo {
  roomCode: string;
  hostName: string;
  port: number;
  lanUrl: string;
  addresses: NetworkAddressOption[];
  tunnelUrl?: string;
  tunnelActive: boolean;
  tunnel: TunnelState;
  appMode: AppMode;
  controlMode: ControlMode;
  participants: ConnectedParticipant[];
}

/** Публичные метаданные комнаты по GET /api/room-meta (без утечки PIN) */
export interface PublicRoomMeta {
  appName: string;
  active: boolean;
  requiresPin: boolean;
  hostName: string;
  phase: 'LOBBY' | 'DRAFTING';
  formationId: FormationId;
  controlMode: ControlMode;
  guestConnected: boolean;
  spectatorCount?: number;
}

/** Запрос из рендерера Electron на запуск встроенного сервера комнаты */
export interface StartOnlineRoomRequest {
  hostName: string;
  formationId?: FormationId;
  controlMode?: ControlMode;
  hostSide?: PlayerSide;
  port?: number;
  settings?: Partial<DraftSettings>;
  customPack?: GeneratedDraftPack | null;
}

/** Ответ main-процесса Electron после поднятия сервера комнаты */
export interface StartOnlineRoomResponse {
  port: number;
  roomPin: string;
  spectatorCode: string;
  hostToken: string;
  localUrl: string;
  primaryLanUrl: string;
  primaryLanWatchUrl: string;
  addresses: NetworkAddressOption[];
  tunnel: TunnelState;
}

/** Payload события Socket.IO room:watch */
export interface WatchRoomPayload {
  watchCode: string;
}

export type WatchRoomErrorCode = 'INVALID_WATCH_CODE' | 'ROOM_CLOSED';

/** Ответ Socket.IO room:watch */
export type WatchRoomAck =
  | {
      ok: true;
      identity: SessionIdentity;
      snapshot: RoomSnapshot;
    }
  | {
      ok: false;
      error: WatchRoomErrorCode;
      message: string;
    };

/** Payload события Socket.IO room:join */
export interface JoinRoomPayload {
  pin: string;
  name: string;
  clientId: string;
  hostToken?: string;
}

export type JoinRoomErrorCode = 'INVALID_PIN' | 'ROOM_FULL' | 'INVALID_NAME' | 'ROOM_CLOSED';

/** Ответ Socket.IO room:join */
export type JoinRoomAck =
  | {
      ok: true;
      identity: SessionIdentity;
      snapshot: RoomSnapshot;
    }
  | {
      ok: false;
      error: JoinRoomErrorCode;
      message: string;
    };

/** Универсальный ответ Socket.IO на управляющие события лобби */
export type SocketSimpleAck =
  | { ok: true; hostSide?: PlayerSide }
  | { ok: false; error: string; message: string };

/** Ответ Socket.IO на draft:action */
export type SocketDraftActionAck =
  | { ok: true; awaitingSlotSelection?: boolean }
  | {
      ok: false;
      error: DraftErrorCode | 'NO_ACTIVE_DRAFT' | 'UNAUTHORIZED_ACTION';
      message: string;
    };

/** Сводка собранного состава для истории матчей (H2H) */
export interface MatchSquadSummary {
  playerName: string;
  side: PlayerSide;
  formationId: FormationId;
  totalChemistry: number;
  averageOvr: number;
  totalOvr: number;
  startingBudget: number;
  spentBudget: number;
  remainingBudget: number;
  budgetSpentPercent: number;
  totalCoinPrice: number;
  usedPandora: boolean;
  startingCardIds: string[];
  startingCardNames?: string[];
  benchedCardId: string | null;
  benchedCardName?: string | null;
}

/** Счёт двухматчевого противостояния */
export interface TwoLegMatchScore {
  match1: { redGoals: number; blueGoals: number };
  match2: { redGoals: number; blueGoals: number };
  totalRedGoals: number;
  totalBlueGoals: number;
}

/** Запись в истории завершённых драфтов / матчей (H2H) */
export interface MatchHistoryEntry {
  id: string;
  playedAt: string;
  formationId: FormationId;
  appMode: AppMode;
  red: MatchSquadSummary;
  blue: MatchSquadSummary;
  score?: {
    redGoals: number;
    blueGoals: number;
  };
  legs?: TwoLegMatchScore;
  winner?: PlayerSide | 'DRAW';
  nextStageBonusWinner?: PlayerSide | null;
  notes?: string;
}

/** Локальное хранилище настроек, пресетов, истории и порогов тиров */
export interface PersistedAppData {
  customPresets: BudgetPreset[];
  matchHistory: MatchHistoryEntry[];
  savedSettings?: Partial<DraftSettings>;
  tierThresholds?: TierPriceThresholds;
  ovrThresholds?: OvrTierThresholds;
  minGoldOvr?: number;
  cloudOnlineConfig?: CloudOnlineConfig;
}

/** IPC API, пробрасываемый из Electron preload в окно приложения */
export interface ElectronBridgeApi {
  getAppInfo: () => Promise<{
    name: string;
    version: string;
    platform: string;
    isPackaged: boolean;
  }>;
  startOnlineRoom: (payload: StartOnlineRoomRequest) => Promise<StartOnlineRoomResponse>;
  stopOnlineRoom: () => Promise<{ ok: boolean }>;
  getOnlineRoomInfo: () => Promise<StartOnlineRoomResponse | null>;
  setOnlineRoomPack?: (customPack: GeneratedDraftPack | null) => Promise<{ ok: boolean }>;
  startPublicLink: (provider: PublicProvider) => Promise<TunnelState>;
  stopPublicLink: () => Promise<TunnelState>;
  getPublicLinkStatus: () => Promise<TunnelState | null>;
  onTunnelUpdated: (callback: (tunnel: TunnelState) => void) => () => void;
  openExternalUrl: (url: string) => Promise<void>;
  readPersistedData: () => Promise<PersistedAppData | null>;
  writePersistedData: (data: PersistedAppData) => Promise<{ ok: boolean }>;
  /** Чтение локальной базы fc27_cards_db.json / db-bundle.json.gz (с автоудалением любых карт ниже 75 OVR) */
  readLocalCardsDb: () => Promise<
    | {
        ok: true;
        cards: DraftCard[];
        stats: CardsDatabaseStats;
        tierThresholds: TierPriceThresholds;
        ovrThresholds: OvrTierThresholds;
        droppedBelow75: number;
        filePath?: string;
        loadTimeMs?: number;
        bundleStatus?: DbBundleStatus;
      }
    | { ok: false; error?: string }
  >;
  /** Сохранение базы fc27_cards_db.json на диск (после импорта, промо-патча или пересчёта тиров) */
  saveLocalCardsDb: (payload: {
    cards: DraftCard[];
    sourceLabel: string;
    minGoldOvr?: number;
    tierThresholds?: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
  }) => Promise<
    { ok: true; stats: CardsDatabaseStats; droppedBelow75: number } | { ok: false; error: string }
  >;
  /** Запуск встроенного синхронизатора открытой базы EA FC 27 (строго 75+ OVR) */
  syncFc27Cards: (request: Fc27SyncRequest) => Promise<Fc27SyncResponse>;
  /** Остановка активной синхронизации открытой базы */
  stopFc27Sync: () => Promise<{ ok: boolean }>;
  /** Подписка на живой прогресс синхронизации открытой базы */
  onFc27SyncProgress: (callback: (progress: Fc27SyncProgress) => void) => () => void;
  /** Мгновенный локальный пересчёт тиров (15/12/10/5/3/1 PTS) по OVR и/или цене */
  recalculateFc27Tiers: (payload: {
    cards: DraftCard[];
    tierThresholds: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
    sourceLabel?: string;
    minGoldOvr?: number;
  }) => Promise<
    | { ok: true; cards: DraftCard[]; stats: CardsDatabaseStats; droppedBelow75: number }
    | { ok: false; error: string }
  >;
  /** Обычный открытый GET-запрос текстового JSON/CSV файла (например, raw.githubusercontent.com) */
  fetchOpenUrlText: (
    url: string,
  ) => Promise<{ ok: true; text: string } | { ok: false; error: string }>;
  /** Чтение локального конфига бесплатного REST API FUT-DB.com (X-AUTH-TOKEN, квота, последняя страница) */
  getFutDbConfig: () => Promise<FutDbConfig>;
  /** Сохранение локального конфига FUT-DB.com */
  saveFutDbConfig: (patch: Partial<FutDbConfig>) => Promise<FutDbConfig>;
  /** Проверка бесплатного ключа FUT-DB.com (1 запрос к /api/rarities) */
  testFutDbKey: (apiKey?: string) => Promise<FutDbTestResult>;
  /** Запуск или продолжение бесплатной синхронизации FUT-DB.com (строго 75+ OVR) */
  syncFutDbCards: (request: FutDbSyncRequest) => Promise<FutDbSyncResponse>;
  /** Остановка синхронизации FUT-DB с сохранением уже скачанных карт и номера страницы */
  stopFutDbSync: () => Promise<{ ok: boolean }>;
  /** Сброс курсора страниц FUT-DB на 0 (чтобы при следующем запуске начать со стр. 1) */
  resetFutDbProgress: () => Promise<FutDbConfig>;
  /** Подписка на живой прогресс синхронизации FUT-DB.com */
  onFutDbSyncProgress: (callback: (progress: FutDbSyncProgress) => void) => () => void;
  /** Подписка на обновление остатка суточной квоты и конфига FUT-DB.com */
  onFutDbConfigUpdated: (callback: (config: FutDbConfig) => void) => () => void;
  /** Очищает дисковый кэш портретов. */
  clearPortraitCache: () => Promise<void>;

  /** Загрузка актуальных продаваемых спецкарт EA FC 27 (75+, цена > 0) через бесплатный REST API FUTMCP */
  syncSpecialCards: (request?: SpecialCardsSyncRequest, selectMetadataFile?: boolean) => Promise<SpecialCardsSyncResponse | null>;
  getFutggR2SyncStatus: () => Promise<FutggR2Status | null>;
  syncFutggR2Now: (automatic?: boolean) => Promise<FutggR2SyncResult>;
  /** Статус предсобранного сжатого бандла db-bundle.json.gz (дата, кол-во карт/GG, время загрузки мс, наличие .bak) */
  getDbBundleStatus?: () => Promise<DbBundleStatus>;
  /** Проверка и фоновая/ручная загрузка обновления db-bundle.json.gz (Amvera mirror -> GitHub Release db-latest fallback) */
  checkDbBundleUpdate?: (options?: { manual?: boolean; isDraftActive?: boolean }) => Promise<DbBundleUpdateResult>;
  /** Применение уже скачанного в фоне обновления после завершения активного драфта */
  applyPendingDbBundle?: () => Promise<DbBundleUpdateResult>;
  /** Откат локального db-bundle.json.gz к резервной копии (.bak) */
  rollbackDbBundle?: () => Promise<DbBundleRollbackResult>;
  /** Подписка на фоновое обновление db-bundle.json.gz (Stale-While-Revalidate) */
  onDbBundleUpdated?: (
    callback: (payload: {
      status: DbBundleStatus;
      pendingApply?: boolean;
      cards?: DraftCard[];
      stats?: CardsDatabaseStats;
      tierThresholds?: TierPriceThresholds;
      ovrThresholds?: OvrTierThresholds;
    }) => void,
  ) => () => void;
  importGgRatings: () => Promise<null | { ok: true; cards: DraftCard[]; stats: CardsDatabaseStats; matched: number; newlyExcluded: number; sbcHints: number; objectiveHints: number } | { ok: false; error: string }>;
  /** Остановка активной загрузки спецкарт FUTMCP */
  stopSpecialCardsSync: () => Promise<{ ok: boolean }>;
  /** Подписка на живой прогресс загрузки спецкарт FUTMCP */
  onSpecialCardsSyncProgress: (callback: (progress: SpecialCardsSyncProgress) => void) => () => void;
  /** Запись диагностической строки онлайн-синхронизации в локальный online_sync.log (без секретов) */
  appendOnlineSyncLog?: (line: string) => Promise<void>;
  /** Сброс локального online_sync.log */
  resetOnlineSyncLog?: (reason?: string) => Promise<void>;
  /** Полный путь к локальному файлу online_sync.log */
  getOnlineSyncLogPath?: () => Promise<string>;
}
