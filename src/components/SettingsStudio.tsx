import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  Check,
  CloudDownload,
  Database,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileJson,
  Globe,
  KeyRound,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Settings,
  ShieldCheck,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
  Wand2,
  X,
} from 'lucide-react';
import { MOCK_CARDS, generateDraftPack } from '@shared/data/mockCards';
import { STAGE_WIN_BONUS_PTS } from '@shared/engine/draftEngine';
import { matchesLeagueFilter } from '@shared/engine/leagueFilter';
import { matchesPaceFilter } from '@shared/engine/paceFilter';
import { LeagueFilterPanel } from './LeagueFilterPanel';
import { PaceFilterPanel } from './PaceFilterPanel';
import {
  FORMATION_LIST,
  getAvailableVetoPoolSizes,
  normalizeVetoPoolSize,
} from '@shared/formations';
import { SAMPLE_PROMO_PATCH_JSON, createPromoCardFromBase } from '@shared/promoPatch';
import {
  DEFAULT_OVR_TIER_THRESHOLDS,
  DEFAULT_TIER_THRESHOLDS,
  estimateFaceStats,
  resolveCardShellId,
} from '@shared/tierEngine';
import { validateCardsDb } from '@shared/validateCardsDb';
import {
  getEnvCloudOnlineConfig,
  normalizeRelayServerUrl,
  resolveActiveOnlineProvider,
  resolveCloudOnlineConfig,
  testSupabaseRealtimeConnection,
} from '@shared/cloudRealtime';
import { testRelayServerConnection } from '@shared/relayTransport';
import { isMarketEligibleCard } from '@shared/marketEligibility';
import {
  HARD_MIN_OVR,
  TIER_COSTS,
  type BudgetPreset,
  type CardType,
  type CardsDatabaseStats,
  type CloudConnectionTestResult,
  type CloudOnlineConfig,
  type DbBundleStatus,
  type OnlineTransportProvider,
  type DraftCard,
  type DraftSettings,
  type Fc27SyncProgress,
  type FormationId,
  type FutDbConfig,
  type FutDbSyncProgress,
  type FutDbSyncRequest,
  type FutDbSyncResponse,
  type FutDbTestResult,
  type FutMcpPlatform,
  type SpecialCardsSyncProgress,
  type SpecialCardsSyncResponse,
  type GeneratedDraftPack,
  type OvrTierThresholds,
  type Position,
  type RoundStarterRule,
  type TierCost,
  type TierPriceThresholds,
  type TimeoutDebuffMode,
} from '@shared/types';
import { soundEngine } from '../engine/soundEngine';
import {
  DEFAULT_BUDGET_PRESETS,
  formatCoinsReadable,
  parseExternalCardsDatabase,
  parseImportedDraftPack,
  serializeDraftPackFile,
} from '../utils/storage';
import { FutCard, refreshCardPortraits } from './FutCard';
import { GgGradingTab } from './GgGradingTab';
import { ggTierLookup } from '@shared/engine/ggTierGrading';
import { NumericSliderField } from './NumericSliderField';
import { readRecentDraftSessions } from '../utils/recentDraftSessions';

export type StudioTab = 'GG' | 'BUDGETS' | 'RULES' | 'CLOUD' | 'CONSTRUCTOR';
type PackViewTab = number | 'PANDORA_GOOD' | 'PANDORA_WEAK';

const ALL_POSITIONS: readonly Position[] = [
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
];

const PROMO_NAME_PRESETS = [
  'TOTW',
  'Winter Wildcards',
  'Thunderstruck',
  'Barclaysmen',
  'TOTS',
  'TOTY',
  'Future Stars',
  'SBC',
] as const;

function formatUpdatedAt(iso: string | null): string {
  if (!iso) return 'Встроенная';
  try {
    return new Date(iso).toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export interface SettingsStudioProps {
  open: boolean;
  initialTab?: StudioTab;
  /** Режим просмотра во время уже запущенного матча (громкость остаётся доступной) */
  readOnly?: boolean;
  cloudOnlineConfig?: CloudOnlineConfig;
  onSaveCloudOnlineConfig?: (next: CloudOnlineConfig) => void;
  settings: DraftSettings;
  customPresets: BudgetPreset[];
  cardDatabase: DraftCard[];
  dbStats: CardsDatabaseStats;
  minGoldOvr: number;
  tierThresholds: TierPriceThresholds;
  ovrThresholds: OvrTierThresholds;
  syncProgress: Fc27SyncProgress | null;
  futDbConfig: FutDbConfig;
  futDbSyncProgress: FutDbSyncProgress | null;
  specialSyncProgress: SpecialCardsSyncProgress | null;
  draftPack: GeneratedDraftPack;
  onChangeSettings: (next: DraftSettings) => void;
  onChangePack: (next: GeneratedDraftPack) => void;
  onAddCustomPreset: (preset: BudgetPreset) => void;
  onDeleteCustomPreset: (presetId: string) => void;
  onAddCustomCard: (card: DraftCard) => void;
  onChangeMinGoldOvr: (nextOvr: number) => void;
  onImportExternalDb: (
    cards: DraftCard[],
    label: string,
    mode: 'REPLACE' | 'MERGE_PROMOS',
  ) => Promise<{ total: number; added: number; droppedBelow75: number }>;
  onApplyPromoPatch: (
    rawJson: string,
    patchSourceName?: string,
  ) => Promise<
    | {
        ok: true;
        matchedCount: number;
        total: number;
        unmatchedItems: string[];
        droppedBelow75: number;
        createdNames: string[];
      }
    | { ok: false; error: string }
  >;
  onCreatePromoFromBase: (
    baseCard: DraftCard,
    options: {
      ovr: number;
      promoName: string;
      cardType: CardType;
      positions: Position[];
      tierCost?: TierCost;
      coinPrice?: number;
    },
  ) => Promise<{ ok: true; card: DraftCard; total: number } | { ok: false; error: string }>;
  onFetchOpenUrlDb: (
    url: string,
    mode: 'MERGE_PROMOS' | 'REPLACE',
  ) => Promise<
    | {
        ok: true;
        kind: 'PROMO_PATCH' | 'FULL_DB';
        added: number;
        total: number;
        droppedBelow75: number;
        unmatchedItems?: string[];
      }
    | { ok: false; error: string }
  >;
  onSyncFc27?: (
    mode: 'FULL' | 'PROMOS_ONLY',
    minGoldOvr: number,
  ) => Promise<{
    ok: boolean;
    stopped?: boolean;
    count?: number;
    droppedBelow75?: number;
    error?: string;
  }>;
  onStopFc27Sync?: () => Promise<void>;
  onSaveFutDbConfig: (patch: Partial<FutDbConfig>) => Promise<void>;
  onTestFutDbKey?: (apiKey?: string) => Promise<FutDbTestResult>;
  onSyncFutDb?: (request: FutDbSyncRequest) => Promise<FutDbSyncResponse>;
  onSyncSpecialCards?: (platform: FutMcpPlatform, selectMetadataFile?: boolean) => Promise<SpecialCardsSyncResponse | null>;
  dbBundle?: {
    status: DbBundleStatus | null;
    busy: boolean;
    error: string;
    notice: string;
    checkUpdate: () => Promise<void>;
    rollback: () => Promise<void>;
  };
  r2?: { status: import('@shared/types').FutggR2Status | null; busy: boolean; error: string; sync: () => Promise<void> };
  onImportGgRatings?: () => Promise<null | { ok: true; matched: number; newlyExcluded: number } | { ok: false; error: string }>;
  onStopSpecialCardsSync?: () => void;
  onStopFutDbSync?: () => Promise<void>;
  onResetFutDbProgress?: () => Promise<void>;
  onRecalculateTiers: (
    priceThresholds: TierPriceThresholds,
    ovrThresholds: OvrTierThresholds,
  ) => Promise<{ ok: boolean; count?: number; error?: string }>;
  onResetExternalDb: () => void;
  onClose: () => void;
  /** Опциональная кнопка «Вернуть в лобби / меню» при открытии из активного матча */
  onReturnToLobby?: () => void;
  returnButtonLabel?: string;
}

/**
 * Студия настроек и конструктора раундов EA FC 27:
 * 1) Бюджеты, гандикапы, +7 PTS бонус и пресеты;
 * 2) Схема (общая/индивидуальная/вето), таймер, Ящик Пандоры и громкость звука;
 * 3) База EA FC 27 — FUT-DB.com (Бесплатно), резервный открытый синхронизатор, Промо-патчи,
 *    настраиваемые пороги тиров (OVR + цена) и Конструктор 30 карт каждого раунда.
 */
export function SettingsStudio({
  open,
  initialTab,
  readOnly = false,
  cloudOnlineConfig,
  onSaveCloudOnlineConfig,
  settings,
  customPresets,
  cardDatabase,
  dbStats,
  minGoldOvr,
  tierThresholds,
  ovrThresholds,
  syncProgress,
  futDbConfig,
  futDbSyncProgress,
  specialSyncProgress,
  draftPack,
  onChangeSettings,
  onChangePack,
  onAddCustomPreset,
  onDeleteCustomPreset,
  onAddCustomCard,
  onChangeMinGoldOvr,
  onImportExternalDb,
  onApplyPromoPatch,
  onCreatePromoFromBase,
  onFetchOpenUrlDb,
  onSyncFc27,
  onStopFc27Sync,
  onSaveFutDbConfig,
  onTestFutDbKey,
  onSyncFutDb,
  onSyncSpecialCards,
  dbBundle,
  r2,
  onImportGgRatings,
  onStopSpecialCardsSync,
  onStopFutDbSync,
  onResetFutDbProgress,
  onRecalculateTiers,
  onResetExternalDb,
  onClose,
  onReturnToLobby,
  returnButtonLabel,
}: SettingsStudioProps) {
  const [activeTab, setActiveTab] = useState<StudioTab>(initialTab ?? 'BUDGETS');
  useEffect(() => {
    if (open && initialTab) {
      setActiveTab(initialTab);
    }
  }, [initialTab, open]);

  const envCloudDefaults = useMemo(() => getEnvCloudOnlineConfig(), []);
  const effectiveCloud = useMemo(
    () => resolveCloudOnlineConfig(cloudOnlineConfig),
    [cloudOnlineConfig],
  );
  const [cloudProviderInput, setCloudProviderInput] = useState<OnlineTransportProvider>(() =>
    resolveActiveOnlineProvider(cloudOnlineConfig ?? envCloudDefaults),
  );
  const [cloudRelayUrlInput, setCloudRelayUrlInput] = useState(
    () => cloudOnlineConfig?.relayServerUrl || envCloudDefaults.relayServerUrl || '',
  );
  const [cloudWebUrlInput, setCloudWebUrlInput] = useState(
    () => cloudOnlineConfig?.publicWebUrl || envCloudDefaults.publicWebUrl,
  );
  const [cloudSupabaseUrlInput, setCloudSupabaseUrlInput] = useState(
    () => cloudOnlineConfig?.supabaseUrl || envCloudDefaults.supabaseUrl,
  );
  const [cloudAnonKeyInput, setCloudAnonKeyInput] = useState(
    () => cloudOnlineConfig?.supabaseAnonKey || envCloudDefaults.supabaseAnonKey,
  );
  const [showCloudAnonKey, setShowCloudAnonKey] = useState(false);
  const [testingCloud, setTestingCloud] = useState(false);
  const [cloudTestResult, setCloudTestResult] = useState<CloudConnectionTestResult | null>(null);

  useEffect(() => {
    setCloudProviderInput(resolveActiveOnlineProvider(cloudOnlineConfig ?? envCloudDefaults));
    setCloudRelayUrlInput(cloudOnlineConfig?.relayServerUrl || envCloudDefaults.relayServerUrl || '');
    setCloudWebUrlInput(cloudOnlineConfig?.publicWebUrl || envCloudDefaults.publicWebUrl);
    setCloudSupabaseUrlInput(cloudOnlineConfig?.supabaseUrl || envCloudDefaults.supabaseUrl);
    setCloudAnonKeyInput(cloudOnlineConfig?.supabaseAnonKey || envCloudDefaults.supabaseAnonKey);
  }, [
    cloudOnlineConfig?.provider,
    cloudOnlineConfig?.publicWebUrl,
    cloudOnlineConfig?.relayServerUrl,
    cloudOnlineConfig?.supabaseAnonKey,
    cloudOnlineConfig?.supabaseUrl,
    envCloudDefaults.provider,
    envCloudDefaults.publicWebUrl,
    envCloudDefaults.relayServerUrl,
    envCloudDefaults.supabaseAnonKey,
    envCloudDefaults.supabaseUrl,
  ]);

  const persistCloudInputs = (overrideProvider?: OnlineTransportProvider) => {
    const activeProvider = overrideProvider ?? cloudProviderInput;
    onSaveCloudOnlineConfig?.({
      provider: activeProvider,
      relayServerUrl: normalizeRelayServerUrl(cloudRelayUrlInput) || cloudRelayUrlInput.trim(),
      publicWebUrl: cloudWebUrlInput.trim(),
      supabaseUrl: cloudSupabaseUrlInput.trim(),
      supabaseAnonKey: cloudAnonKeyInput.trim(),
    });
  };

  const handleTestCloudConnection = async () => {
    const normalizedRelay = normalizeRelayServerUrl(cloudRelayUrlInput) || cloudRelayUrlInput.trim();
    const candidate: CloudOnlineConfig = {
      provider: cloudProviderInput,
      relayServerUrl: normalizedRelay || effectiveCloud.relayServerUrl,
      publicWebUrl: cloudWebUrlInput.trim() || effectiveCloud.publicWebUrl,
      supabaseUrl: cloudSupabaseUrlInput.trim() || effectiveCloud.supabaseUrl,
      supabaseAnonKey: cloudAnonKeyInput.trim() || effectiveCloud.supabaseAnonKey,
    };
    persistCloudInputs();
    setTestingCloud(true);
    setCloudTestResult(null);
    try {
      const res =
        cloudProviderInput === 'relay'
          ? await testRelayServerConnection(candidate.relayServerUrl ?? '')
          : await testSupabaseRealtimeConnection(candidate);
      setCloudTestResult(res);
    } finally {
      setTestingCloud(false);
    }
  };
  const [syncingMode, setSyncingMode] = useState<'FULL' | 'PROMOS_ONLY' | null>(null);
  const [recalculatingTiers, setRecalculatingTiers] = useState(false);
  const [showTierConfig, setShowTierConfig] = useState(false);
  const [showFallbackTools, setShowFallbackTools] = useState(false);
  const [importMode, setImportMode] = useState<'MERGE_PROMOS' | 'REPLACE'>('MERGE_PROMOS');
  const [statusNotice, setStatusNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(
    null,
  );

  // Состояние панели бесплатного API FUT-DB.com
  const [futDbKeyInput, setFutDbKeyInput] = useState(futDbConfig.apiKey);
  const [showApiKey, setShowApiKey] = useState(false);
  const [futDbDelayMs, setFutDbDelayMs] = useState(futDbConfig.requestDelayMs);
  const [futDbSafetyBuffer, setFutDbSafetyBuffer] = useState(futDbConfig.quotaSafetyBuffer);
  const [testingFutDbKey, setTestingFutDbKey] = useState(false);
  const [syncingFutDb, setSyncingFutDb] = useState(false);
  const [clearingPortraits, setClearingPortraits] = useState(false);
  const [portraitCacheError, setPortraitCacheError] = useState('');

  const clearPortraitCache = async () => {
    const bridge = window.electronBridge;
    if (!bridge || clearingPortraits) return;
    setClearingPortraits(true);
    setPortraitCacheError('');
    try {
      await bridge.clearPortraitCache();
      refreshCardPortraits();
    } catch {
      setPortraitCacheError('Не удалось очистить кэш портретов.');
    } finally {
      setClearingPortraits(false);
    }
  };

  useEffect(() => {
    setFutDbKeyInput(futDbConfig.apiKey);
    setFutDbDelayMs(futDbConfig.requestDelayMs);
    setFutDbSafetyBuffer(futDbConfig.quotaSafetyBuffer);
  }, [futDbConfig.apiKey, futDbConfig.requestDelayMs, futDbConfig.quotaSafetyBuffer]);

  // Пороги OVR (спецкарты и золото) для пересчёта тиров (строго ползунок + числовое поле)
  const [ovrEdit, setOvrEdit] = useState<OvrTierThresholds>(ovrThresholds);
  useEffect(() => {
    setOvrEdit(ovrThresholds);
  }, [ovrThresholds]);

  // Пороги рыночной цены в тысячах монет (K) для импортированных баз с ценами
  const [tier15K, setTier15K] = useState(() => Math.round(tierThresholds.tier15 / 1000));
  const [tier12K, setTier12K] = useState(() => Math.round(tierThresholds.tier12 / 1000));
  const [tier10K, setTier10K] = useState(() => Math.round(tierThresholds.tier10 / 1000));
  const [tier5K, setTier5K] = useState(() => Math.round(tierThresholds.tier5 / 1000));
  const [tier3K, setTier3K] = useState(() => Math.round(tierThresholds.tier3 / 1000));

  useEffect(() => {
    setTier15K(Math.round(tierThresholds.tier15 / 1000));
    setTier12K(Math.round(tierThresholds.tier12 / 1000));
    setTier10K(Math.round(tierThresholds.tier10 / 1000));
    setTier5K(Math.round(tierThresholds.tier5 / 1000));
    setTier3K(Math.round(tierThresholds.tier3 / 1000));
  }, [tierThresholds]);

  // Панель 1: Короткий Промо-патч (JSON)
  const [showPromoPatchPanel, setShowPromoPatchPanel] = useState(false);
  const [promoPatchText, setPromoPatchText] = useState('');
  const [applyingPromoPatch, setApplyingPromoPatch] = useState(false);
  const [lastPatchUnmatched, setLastPatchUnmatched] = useState<string[]>([]);

  // Панель 2: Мини-форма «Сделать промо-карту из базы»
  const [showPromoBuilder, setShowPromoBuilder] = useState(false);
  const [builderSearch, setBuilderSearch] = useState('');
  const [builderBaseCardId, setBuilderBaseCardId] = useState<string | null>(null);
  const [builderOvr, setBuilderOvr] = useState(92);
  const [builderPromoName, setBuilderPromoName] = useState('TOTW');
  const [builderCardType, setBuilderCardType] = useState<CardType>('TOTW');
  const [builderPositions, setBuilderPositions] = useState<Position[]>(['ST']);
  const [builderTierOverride, setBuilderTierOverride] = useState<'AUTO' | TierCost>('AUTO');
  const [builderCoinsK, setBuilderCoinsK] = useState(0);
  const [creatingPromoCard, setCreatingPromoCard] = useState(false);

  // Панель 3: Загрузка JSON/CSV или Промо-патча по открытой URL-ссылке
  const [openUrlInput, setOpenUrlInput] = useState('');
  const [fetchingOpenUrl, setFetchingOpenUrl] = useState(false);

  // Пресеты, звук, фильтры генерации и конструктор
  const [newPresetName, setNewPresetName] = useState('');
  const [isMuted, setIsMuted] = useState(() => soundEngine.isMuted());
  const [volumePercent, setVolumePercent] = useState(() =>
    Math.round(soundEngine.getVolume() * 100),
  );
  const [filterMinOvr, setFilterMinOvr] = useState(HARD_MIN_OVR);
  const [filterMaxOvr, setFilterMaxOvr] = useState(99);
  const [prioritizeSpecialCards, setPrioritizeSpecialCards] = useState(true);
  const [generationNumber, setGenerationNumber] = useState(0);
  const [specialPlatform, setSpecialPlatform] = useState<FutMcpPlatform>('console');
  const [startingSpecialSync, setStartingSpecialSync] = useState(false);
  const specialCardsSharePercent = settings.specialCardsSharePercent ?? 45;
  const specialSyncActive =
    startingSpecialSync || specialSyncProgress?.phase === 'CONNECTING' ||
    specialSyncProgress?.phase === 'SYNCING_VERSIONS' || specialSyncProgress?.phase === 'SAVING';
  const [useMaxCoinLimit, setUseMaxCoinLimit] = useState(false);
  const [filterMaxCoinsK, setFilterMaxCoinsK] = useState(5000);

  const [packView, setPackView] = useState<PackViewTab>(0);
  const [replaceTarget, setReplaceTarget] = useState<
    | { kind: 'ROUND'; roundIndex: number; cardIndex: number; tier: TierCost }
    | { kind: 'PANDORA'; pool: 'good' | 'weak'; cardIndex: number | null }
    | null
  >(null);
  const [pickerSearch, setPickerSearch] = useState('');
  const [sortByGg, setSortByGg] = useState(false);

  // Форма кастомной карты с нуля (строго 75+ OVR)
  const [showCustomCardForm, setShowCustomCardForm] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customOvr, setCustomOvr] = useState(89);
  const [customPositions, setCustomPositions] = useState<Position[]>(['ST']);
  const [customClub, setCustomClub] = useState('Real Madrid');
  const [customLeague, setCustomLeague] = useState('LALIGA EA SPORTS');
  const [customNation, setCustomNation] = useState('France');
  const [customType, setCustomType] = useState<CardType>('PROMO');
  const [customTier, setCustomTier] = useState<TierCost>(10);
  const [customCoinsK, setCustomCoinsK] = useState(0);
  const [customImageUrl, setCustomImageUrl] = useState('');

  const importPackInputRef = useRef<HTMLInputElement | null>(null);
  const loadDbInputRef = useRef<HTMLInputElement | null>(null);
  const promoPatchFileInputRef = useRef<HTMLInputElement | null>(null);

  const redBudgetBase = settings.redStartingBudget ?? settings.startingBudget;
  const blueBudgetBase = settings.blueStartingBudget ?? settings.startingBudget;
  const redTotalStart = redBudgetBase + (settings.redStageBonus ? STAGE_WIN_BONUS_PTS : 0);
  const blueTotalStart = blueBudgetBase + (settings.blueStageBonus ? STAGE_WIN_BONUS_PTS : 0);
  const timerMinutes = Math.max(1, Math.round(settings.initialTimerSeconds / 60));
  const pandoraChancePercent = Math.round(settings.pandoraGoodChance * 100);

  const dbValidation = useMemo(() => validateCardsDb(cardDatabase), [cardDatabase]);

  const uniqueBasePlayers = useMemo(() => {
    const byBaseId = new Map<string, DraftCard>();
    for (const card of cardDatabase) {
      if (card.ovr < HARD_MIN_OVR) continue;
      const key = card.basePlayerId || card.id;
      const existing = byBaseId.get(key);
      if (!existing) {
        byBaseId.set(key, card);
        continue;
      }
      const cardBetter =
        (card.cardType === 'STANDARD' && existing.cardType !== 'STANDARD') ||
        (Boolean(card.imageUrl) && !existing.imageUrl);
      if (cardBetter) {
        byBaseId.set(key, card);
      }
    }
    return Array.from(byBaseId.values()).sort((a, b) => b.ovr - a.ovr);
  }, [cardDatabase]);

  const builderFilteredPlayers = useMemo(() => {
    const q = builderSearch
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
    return uniqueBasePlayers
      .filter((card) => {
        if (!q) return true;
        const normName = card.name
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        return (
          normName.includes(q) ||
          card.clubName.toLowerCase().includes(q) ||
          card.leagueName.toLowerCase().includes(q) ||
          card.nationName.toLowerCase().includes(q) ||
          card.basePlayerId.includes(q) ||
          card.positions.some((p) => p.toLowerCase().includes(q))
        );
      })
      .slice(0, 40);
  }, [uniqueBasePlayers, builderSearch]);

  const selectedBuilderBase = useMemo(() => {
    if (builderBaseCardId) {
      const found = uniqueBasePlayers.find(
        (c) => c.id === builderBaseCardId || c.basePlayerId === builderBaseCardId,
      );
      if (found) return found;
    }
    return uniqueBasePlayers[0] ?? null;
  }, [builderBaseCardId, uniqueBasePlayers]);

  const previewBuiltPromoCard = useMemo(() => {
    if (!selectedBuilderBase) return null;
    return createPromoCardFromBase(
      selectedBuilderBase,
      {
        ovr: Math.max(HARD_MIN_OVR, Math.min(99, builderOvr)),
        promoName: builderPromoName.trim() || 'PROMO',
        cardType: builderCardType,
        positions: builderPositions.length > 0 ? builderPositions : selectedBuilderBase.positions,
        tierCost: builderTierOverride === 'AUTO' ? undefined : builderTierOverride,
        coinPrice: builderCoinsK > 0 ? builderCoinsK * 1000 : 0,
      },
      tierThresholds,
    );
  }, [
    builderCardType,
    builderCoinsK,
    builderOvr,
    builderPositions,
    builderPromoName,
    builderTierOverride,
    selectedBuilderBase,
    tierThresholds,
  ]);

  const pickerFilteredCards = useMemo(() => {
    const q = pickerSearch
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase();
    return cardDatabase
      .filter((card) => {
        if (card.ovr < HARD_MIN_OVR) return false;
        if (settings.excludeUntradeableCards !== false && !isMarketEligibleCard(card)) return false;
        if (!matchesLeagueFilter(card, settings.leagueFilter)) return false;
        if (!matchesPaceFilter(card, settings.paceFilter?.minPace)) return false;
        if (!q) return true;
        const normName = card.name
          .normalize('NFKD')
          .replace(/[\u0300-\u036f]/g, '')
          .toLowerCase();
        return (
          normName.includes(q) ||
          card.clubName.toLowerCase().includes(q) ||
          card.leagueName.toLowerCase().includes(q) ||
          card.nationName.toLowerCase().includes(q) ||
          card.cardType.toLowerCase().includes(q) ||
          (card.rarityName ?? '').toLowerCase().includes(q) ||
          (card.promoName ?? '').toLowerCase().includes(q) ||
          card.positions.some((p) => p.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => sortByGg ? (b.ggRating ?? -1) - (a.ggRating ?? -1) : 0)
      .slice(0, 60);
  }, [cardDatabase, pickerSearch, sortByGg, settings.excludeUntradeableCards, settings.leagueFilter, settings.paceFilter?.minPace]);

  const ggCosts = useMemo(() => settings.tierCriteria === 'PRICE' ? null :
    ggTierLookup(
      cardDatabase.filter(
        (card) =>
          isMarketEligibleCard(card, settings.excludeUntradeableCards !== false) &&
          matchesLeagueFilter(card, settings.leagueFilter) &&
          matchesPaceFilter(card, settings.paceFilter?.minPace),
      ),
      settings.ggTierGrading,
    ), [cardDatabase, settings.ggTierGrading, settings.tierCriteria, settings.excludeUntradeableCards, settings.leagueFilter, settings.paceFilter?.minPace]);

  if (!open) {
    return null;
  }

  const flashNotice = (kind: 'ok' | 'err', text: string) => {
    setStatusNotice({ kind, text });
  };

  // ==================== FUT-DB.com ДЕЙСТВИЯ ====================
  const handleTestFutDbKeyClick = async () => {
    if (!onTestFutDbKey || testingFutDbKey) return;
    setTestingFutDbKey(true);
    await onSaveFutDbConfig({
      apiKey: futDbKeyInput.trim(),
      requestDelayMs: futDbDelayMs,
      quotaSafetyBuffer: futDbSafetyBuffer,
    });
    const res = await onTestFutDbKey(futDbKeyInput.trim());
    setTestingFutDbKey(false);

    if (res.ok) {
      const remText =
        res.rateLimitRemaining !== null
          ? ` Остаток на сегодня: ${res.rateLimitRemaining}${res.rateLimitLimit ? ` / ${res.rateLimitLimit}` : ''}.`
          : '';
      flashNotice(
        'ok',
        `Ключ FUT-DB.com подтверждён! Найдено ${res.raritiesCount} редкостей (${res.sampleRarities.slice(0, 4).join(', ')}).${remText}`,
      );
    } else {
      flashNotice('err', res.error);
    }
  };

  const handleRunFutDbSync = async (restartFromPage1 = false) => {
    if (!onSyncFutDb || syncingFutDb || specialSyncActive) return;
    setSyncingFutDb(true);
    await onSaveFutDbConfig({
      apiKey: futDbKeyInput.trim(),
      requestDelayMs: futDbDelayMs,
      quotaSafetyBuffer: futDbSafetyBuffer,
    });
    const res = await onSyncFutDb({
      apiKey: futDbKeyInput.trim(),
      restartFromPage1,
      requestDelayMs: futDbDelayMs,
      quotaSafetyBuffer: futDbSafetyBuffer,
      ovrThresholds: ovrEdit,
      tierThresholds: {
        tier15: tier15K * 1000,
        tier12: tier12K * 1000,
        tier10: tier10K * 1000,
        tier5: tier5K * 1000,
        tier3: tier3K * 1000,
      },
    });
    setSyncingFutDb(false);

    if (!res.ok) {
      flashNotice('err', res.error);
      return;
    }

    if (res.pausedByQuota) {
      flashNotice(
        'ok',
        `Автопауза по суточному лимиту: сохранено ${res.cards.length} карт 75+ (страница ${res.lastDownloadedPage}/${res.totalPages}). Завтра нажмите «Продолжить синхронизацию»!`,
      );
    } else if (res.stopped) {
      flashNotice(
        'ok',
        `Синхронизация остановлена и сохранена: ${res.cards.length} карт 75+ (страница ${res.lastDownloadedPage}/${res.totalPages}).`,
      );
    } else {
      flashNotice(
        'ok',
        `Синхронизация FUT-DB.com завершена! В базе ${res.cards.length} карт 75+ OVR (добавлено: +${res.addedCount}, отброшено <75: ${res.droppedBelow75}).`,
      );
    }
  };

  const handleStopFutDbClick = async () => {
    if (onStopFutDbSync) {
      await onStopFutDbSync();
    }
  };

  const handleResetFutDbCursor = async () => {
    if (onResetFutDbProgress) {
      await onResetFutDbProgress();
      flashNotice('ok', 'Курсор страниц FUT-DB сброшен — следующая синхронизация начнётся со стр. 1.');
    }
  };

  // ==================== ОБЩИЕ ДЕЙСТВИЯ ====================
  const handleSelectBuilderBase = (card: DraftCard) => {
    setBuilderBaseCardId(card.id);
    setBuilderOvr(Math.max(HARD_MIN_OVR, Math.min(99, card.ovr + 2)));
    setBuilderPositions([...card.positions]);
  };

  const toggleBuilderPosition = (pos: Position) => {
    setBuilderPositions((prev) => {
      if (prev.includes(pos)) {
        return prev.length > 1 ? prev.filter((p) => p !== pos) : prev;
      }
      return [...prev, pos].slice(0, 4);
    });
  };

  const handleApplyPromoPatchSubmit = async (rawText?: string, fileName?: string) => {
    const source = rawText ?? promoPatchText;
    if (!source.trim() || applyingPromoPatch) return;
    setApplyingPromoPatch(true);
    const res = await onApplyPromoPatch(source, fileName);
    setApplyingPromoPatch(false);

    if (!res.ok) {
      setLastPatchUnmatched([]);
      flashNotice('err', res.error);
      return;
    }

    setLastPatchUnmatched(res.unmatchedItems);
    const extraInfo: string[] = [];
    if (res.droppedBelow75 > 0) extraInfo.push(`отброшено <75: ${res.droppedBelow75}`);
    if (res.unmatchedItems.length > 0) extraInfo.push(`не найдено: ${res.unmatchedItems.length}`);

    flashNotice(
      'ok',
      `Промо-патч применён: добавлено/обновлено ${res.matchedCount} спецкарт (всего в базе: ${res.total}${extraInfo.length > 0 ? `, ${extraInfo.join(', ')}` : ''}).`,
    );
  };

  const handleLoadPromoPatchFile = async (file: File) => {
    try {
      const text = await file.text();
      setPromoPatchText(text);
      await handleApplyPromoPatchSubmit(text, file.name);
    } catch {
      flashNotice('err', 'Не удалось прочитать файл промо-патча.');
    }
  };

  const handleSubmitPromoFromBase = async () => {
    if (!selectedBuilderBase || creatingPromoCard) return;
    setCreatingPromoCard(true);
    const res = await onCreatePromoFromBase(selectedBuilderBase, {
      ovr: Math.max(HARD_MIN_OVR, Math.min(99, builderOvr)),
      promoName: builderPromoName.trim() || 'PROMO',
      cardType: builderCardType,
      positions: builderPositions.length > 0 ? builderPositions : selectedBuilderBase.positions,
      tierCost: builderTierOverride === 'AUTO' ? undefined : builderTierOverride,
      coinPrice: builderCoinsK > 0 ? builderCoinsK * 1000 : 0,
    });
    setCreatingPromoCard(false);

    if (!res.ok) {
      flashNotice('err', res.error);
      return;
    }

    flashNotice(
      'ok',
      `Промо-карта «${res.card.name}» (${res.card.ovr} ${res.card.promoName ?? res.card.cardType} · ${res.card.tierCost} PTS) добавлена в базу (всего: ${res.total}).`,
    );
  };

  const handleFetchOpenUrlSubmit = async () => {
    if (!openUrlInput.trim() || fetchingOpenUrl) return;
    setFetchingOpenUrl(true);
    const res = await onFetchOpenUrlDb(openUrlInput, importMode);
    setFetchingOpenUrl(false);

    if (!res.ok) {
      flashNotice('err', res.error);
      return;
    }

    if (res.unmatchedItems && res.unmatchedItems.length > 0) {
      setLastPatchUnmatched(res.unmatchedItems);
    }

    flashNotice(
      'ok',
      res.kind === 'PROMO_PATCH'
        ? `Промо-патч по ссылке применён: +${res.added} спецкарт (всего в базе: ${res.total}, отброшено <75: ${res.droppedBelow75}).`
        : `Загружено по ссылке: ${res.added} карт 75+ (всего в базе: ${res.total}, отброшено <75: ${res.droppedBelow75}).`,
    );
  };

  const updateSettings = (patch: Partial<DraftSettings>) => {
    if (readOnly) return;
    const next: DraftSettings = { ...settings, ...patch };
    onChangeSettings(next);

    const formationChanged =
      patch.formationId !== undefined ||
      patch.useIndividualFormations !== undefined ||
      patch.redFormationId !== undefined ||
      patch.blueFormationId !== undefined;
    const packFilterChanged =
      patch.excludeUntradeableCards !== undefined ||
      patch.leagueFilter !== undefined ||
      patch.paceFilter !== undefined;
    if (formationChanged || packFilterChanged) {
      const mainFormation = next.useIndividualFormations
        ? (next.redFormationId ?? next.formationId)
        : next.formationId;
      const secondaryFormation =
        next.useIndividualFormations && next.blueFormationId !== mainFormation
          ? next.blueFormationId
          : undefined;

      try {
        const regenerated = generateDraftPack(
          mainFormation,
          {
            minOvr: Math.max(HARD_MIN_OVR, Math.min(filterMinOvr, filterMaxOvr)),
            maxOvr: Math.max(HARD_MIN_OVR, Math.max(filterMinOvr, filterMaxOvr)),
            maxCoinPrice: useMaxCoinLimit ? filterMaxCoinsK * 1000 : undefined,
            prioritizeSpecialCards,
            specialCardsSharePercent,
            ggTierGrading: next.ggTierGrading,
            tierCriteria: next.tierCriteria,
            excludeUntradeableCards: next.excludeUntradeableCards,
            leagueFilter: next.leagueFilter,
            paceFilter: next.paceFilter,
            secondaryFormationId: secondaryFormation,
            seed: Date.now() % 1000000,
          },
          cardDatabase,
        );
        onChangePack(regenerated);
        setPackView(0);
      } catch {
        // Если выбран слишком узкий кастомный пул — предупреждение отображается в LeagueFilterPanel
      }
    }
  };

  const applyBudgetPreset = (preset: BudgetPreset) => {
    updateSettings({
      startingBudget: preset.redBudget,
      redStartingBudget: preset.redBudget,
      blueStartingBudget: preset.blueBudget,
    });
    flashNotice(
      'ok',
      `Применён пресет бюджетов ${preset.label} (${preset.redBudget} / ${preset.blueBudget} PTS).`,
    );
  };

  const handleSaveCustomPreset = () => {
    const label = newPresetName.trim() || `${redBudgetBase} / ${blueBudgetBase}`;
    onAddCustomPreset({
      id: `custom-preset-${Date.now()}`,
      label,
      redBudget: redBudgetBase,
      blueBudget: blueBudgetBase,
      isCustom: true,
    });
    setNewPresetName('');
    flashNotice('ok', `Пресет «${label}» сохранён.`);
  };

  const handleGenerateRandomPack = () => {
    if (readOnly) return;
    const mainFormation = settings.useIndividualFormations
      ? (settings.redFormationId ?? settings.formationId)
      : settings.formationId;
    const secondaryFormation =
      settings.useIndividualFormations && settings.blueFormationId !== mainFormation
        ? settings.blueFormationId
        : undefined;

    const effectiveMin = Math.max(HARD_MIN_OVR, Math.min(filterMinOvr, filterMaxOvr));
    const effectiveMax = Math.max(effectiveMin, Math.max(filterMinOvr, filterMaxOvr));

    const generated = generateDraftPack(
      mainFormation,
      {
        minOvr: effectiveMin,
        maxOvr: effectiveMax,
        maxCoinPrice: useMaxCoinLimit ? filterMaxCoinsK * 1000 : undefined,
        prioritizeSpecialCards,
        specialCardsSharePercent,
        ggTierGrading: settings.ggTierGrading,
        tierCriteria: settings.tierCriteria,
        excludeUntradeableCards: settings.excludeUntradeableCards,
        leagueFilter: settings.leagueFilter,
        paceFilter: settings.paceFilter,
        recentSessionCardIds: readRecentDraftSessions(),
        secondaryFormationId: secondaryFormation,
        seed: Math.floor(Math.random() * 900000) + 10000,
      },
      cardDatabase,
    );
    onChangePack(generated);
    setGenerationNumber((current) => current + 1);
    flashNotice(
      'ok',
      `Сгенерирован новый пак (${generated.rounds.length} раундов × 30 карт · ${effectiveMin}–${effectiveMax} OVR${prioritizeSpecialCards ? ' · приоритет спецкарт' : ''}).`,
    );
  };

  const handleSyncSpecialCards = async (selectMetadataFile = false) => {
    if (!onSyncSpecialCards || specialSyncActive) return;
    setStartingSpecialSync(true);
    try {
      const result = await onSyncSpecialCards(specialPlatform, selectMetadataFile);
      if (result && !result.ok) flashNotice('err', result.error);
    } catch (error) {
      flashNotice('err', error instanceof Error ? error.message : 'Не удалось запустить загрузку спецкарт.');
    } finally {
      setStartingSpecialSync(false);
    }
  };

  const handleRunFc27Sync = async (mode: 'FULL' | 'PROMOS_ONLY') => {
    if (specialSyncActive) return;
    if (!onSyncFc27 || syncingMode) return;
    setSyncingMode(mode);
    const res = await onSyncFc27(mode, minGoldOvr);
    setSyncingMode(null);

    if (res.ok) {
      const actionLabel = res.stopped
        ? 'Синхронизация остановлена и сохранена'
        : mode === 'PROMOS_ONLY'
          ? 'Спецкарты обновлены'
          : 'Открытая база EA FC 27 синхронизирована';
      flashNotice(
        'ok',
        `${actionLabel}: ${res.count ?? 0} карт (75+ OVR), отброшено ниже порога: ${res.droppedBelow75 ?? 0}.`,
      );
    } else {
      flashNotice('err', res.error ?? 'Не удалось синхронизировать открытую базу EA FC 27.');
    }
  };

  const handleApplyTierRecalc = async () => {
    if (readOnly || recalculatingTiers) return;
    setRecalculatingTiers(true);
    const nextPriceThresholds: TierPriceThresholds = {
      tier15: tier15K * 1000,
      tier12: tier12K * 1000,
      tier10: tier10K * 1000,
      tier5: tier5K * 1000,
      tier3: tier3K * 1000,
    };
    const res = await onRecalculateTiers(nextPriceThresholds, ovrEdit);
    setRecalculatingTiers(false);
    if (res.ok) {
      flashNotice(
        'ok',
        `Тиры (15/12/10/5/3/1 PTS) пересчитаны локально для ${res.count ?? cardDatabase.length} карт по новым порогам OVR и цены.`,
      );
    } else {
      flashNotice('err', res.error ?? 'Ошибка пересчёта тиров.');
    }
  };

  const handleReplaceCard = (selectedCard: DraftCard) => {
    if (!replaceTarget || readOnly) return;

    const cost = ggCosts?.get(selectedCard.id);
    if (cost) selectedCard = { ...selectedCard, tierCost: cost };
    if (replaceTarget.kind === 'ROUND') {
      const current = draftPack.rounds[replaceTarget.roundIndex];
      if (current?.cards.some((card, i) => i !== replaceTarget.cardIndex && card.basePlayerId === selectedCard.basePlayerId)) {
        flashNotice('err', 'Этот игрок уже есть в раунде.');
        return;
      }
      const nextRounds = draftPack.rounds.map((round, rIdx) => {
        if (rIdx !== replaceTarget.roundIndex) return round;
        const nextCards = [...round.cards];
        const duplicateIdInRound = nextCards.some(
          (c, idx) => idx !== replaceTarget.cardIndex && c.id === selectedCard.id,
        );
        nextCards[replaceTarget.cardIndex] = {
          ...selectedCard,
          tierCost: replaceTarget.tier,
          id: duplicateIdInRound
            ? `${selectedCard.id}-custom-${Date.now().toString(36)}`
            : selectedCard.id,
        };
        return { ...round, cards: nextCards };
      });
      onChangePack({ ...draftPack, rounds: nextRounds });
      flashNotice('ok', `Карта заменена на ${selectedCard.name} (${replaceTarget.tier} PTS).`);
    } else {
      const poolKey = replaceTarget.pool;
      const currentList = [...draftPack.pandoraPool[poolKey]];
      if (replaceTarget.cardIndex === null) {
        currentList.unshift({
          ...selectedCard,
          id: currentList.some((c) => c.id === selectedCard.id)
            ? `${selectedCard.id}-p-${Date.now().toString(36)}`
            : selectedCard.id,
        });
      } else {
        currentList[replaceTarget.cardIndex] = selectedCard;
      }
      onChangePack({
        ...draftPack,
        pandoraPool: {
          ...draftPack.pandoraPool,
          [poolKey]: currentList,
        },
      });
      flashNotice('ok', `Пул Ящика Пандоры обновлён: ${selectedCard.name}.`);
    }

    setReplaceTarget(null);
    setPickerSearch('');
  };

  const handleRemovePandoraCard = (pool: 'good' | 'weak', idx: number) => {
    if (readOnly) return;
    const list = draftPack.pandoraPool[pool];
    if (list.length <= 1) {
      flashNotice('err', 'В пуле Ящика Пандоры должна оставаться минимум 1 карта.');
      return;
    }
    onChangePack({
      ...draftPack,
      pandoraPool: {
        ...draftPack.pandoraPool,
        [pool]: list.filter((_, i) => i !== idx),
      },
    });
  };

  const handleExportPackJson = () => {
    const json = serializeDraftPackFile(draftPack);
    const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `fc27-pack-${draftPack.formationId.replace(/\s+/g, '-')}.json`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    flashNotice('ok', 'Пак успешно экспортирован в JSON.');
  };

  const handleImportPackFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseImportedDraftPack(text);
      if (!parsed.ok) {
        flashNotice('err', parsed.error);
        return;
      }
      const importedPack = settings.excludeUntradeableCards === false ? parsed.pack : {
        ...parsed.pack,
        rounds: parsed.pack.rounds.map((round) => {
          const usedBaseIds = new Set(round.cards.filter((card) => isMarketEligibleCard(card)).map((card) => card.basePlayerId));
          return {
            ...round,
            cards: round.cards.map((card) => {
              if (isMarketEligibleCard(card)) return card;
              const replacement = cardDatabase.find((candidate) =>
                isMarketEligibleCard(candidate) && (ggCosts?.get(candidate.id) ?? candidate.tierCost) === card.tierCost &&
                candidate.positions.some((position) => round.positions.includes(position)) &&
                !usedBaseIds.has(candidate.basePlayerId));
              if (!replacement) throw new Error('В базе не хватает продаваемых карт для замены наград в импортированном паке.');
              usedBaseIds.add(replacement.basePlayerId);
              return { ...replacement, tierCost: card.tierCost };
            }),
          };
        }),
        pandoraPool: {
          good: parsed.pack.pandoraPool.good.filter((card) => isMarketEligibleCard(card)),
          weak: parsed.pack.pandoraPool.weak.filter((card) => isMarketEligibleCard(card)),
        },
      };
      onChangePack(importedPack);
      if (!readOnly && parsed.pack.formationId !== settings.formationId) {
        onChangeSettings({ ...settings, formationId: parsed.pack.formationId });
      }
      setPackView(0);
      flashNotice(
        'ok',
        `Импортирован пак (${parsed.pack.formationId}, ${parsed.pack.rounds.length} раундов).`,
      );
    } catch (error) {
      flashNotice('err', error instanceof Error ? error.message : 'Не удалось прочитать файл пака.');
    }
  };

  const handleLoadCardsDbFile = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseExternalCardsDatabase(text, tierThresholds, ovrThresholds);
      if (!parsed.ok) {
        flashNotice('err', parsed.error);
        return;
      }
      const res = await onImportExternalDb(parsed.cards, file.name, importMode);
      const totalDropped = parsed.droppedBelow75 + res.droppedBelow75;
      flashNotice(
        'ok',
        importMode === 'MERGE_PROMOS'
          ? `Из «${file.name}» добавлено/обновлено ${parsed.cards.length} карт 75+ (всего в базе: ${res.total}, отброшено <75: ${totalDropped}).`
          : `Загружена база «${file.name}»: ${res.total} карт 75+ OVR (отброшено <75: ${totalDropped}).`,
      );
    } catch {
      flashNotice('err', 'Не удалось прочитать файл базы карточек.');
    }
  };

  const handleAddCustomCardSubmit = () => {
    const cleanName = customName.trim();
    if (!cleanName) {
      flashNotice('err', 'Введите имя футболиста для кастомной карты.');
      return;
    }
    const safeOvr = Math.max(HARD_MIN_OVR, Math.min(99, Math.round(customOvr)));
    const slug = cleanName.toLowerCase().replace(/[^a-zа-я0-9]+/gi, '-');
    const trimmedImg = customImageUrl.trim() || undefined;
    const primaryPos = customPositions[0] ?? 'ST';
    const newCard: DraftCard = {
      id: `custom-${slug}-${Date.now().toString(36)}`,
      basePlayerId: `custom-${slug}`,
      name: cleanName,
      ovr: safeOvr,
      positions: customPositions.length > 0 ? [...customPositions] : ['ST'],
      clubId: customClub.trim().toLowerCase().replace(/\s+/g, '-') || 'custom-club',
      clubName: customClub.trim() || 'Custom Club',
      leagueId: customLeague.trim().toLowerCase().replace(/\s+/g, '-') || 'custom-league',
      leagueName: customLeague.trim() || 'Custom League',
      nationId: customNation.trim().toLowerCase().replace(/\s+/g, '-') || 'world',
      nationName: customNation.trim() || 'World',
      cardType: customType,
      stats: estimateFaceStats(safeOvr, primaryPos),
      rarityName: customType === 'STANDARD' ? (safeOvr >= 80 ? 'Gold Rare' : 'Gold Common') : customType,
      promoName: customType === 'TOTW' ? 'TOTW' : undefined,
      cardShell: resolveCardShellId({ cardType: customType, ovr: safeOvr }),
      tierCost: customTier,
      coinPrice: Math.round(customCoinsK * 1000),
      imageUrl: trimmedImg,
      sourceImageUrl: trimmedImg,
      imageKind: trimmedImg && !trimmedImg.includes('player-portraits') ? 'FULL_CARD' : 'PORTRAIT',
    };

    onAddCustomCard(newCard);
    setCustomName('');
    setCustomImageUrl('');
    setShowCustomCardForm(false);
    flashNotice('ok', `Кастомная карта «${newCard.name}» (${safeOvr} OVR) добавлена в базу 75+.`);
  };

  const toggleCustomPosition = (pos: Position) => {
    setCustomPositions((prev) => {
      if (prev.includes(pos)) {
        return prev.length > 1 ? prev.filter((p) => p !== pos) : prev;
      }
      return [...prev, pos].slice(0, 3);
    });
  };

  const activeRound =
    typeof packView === 'number'
      ? (draftPack.rounds[packView] ?? draftPack.rounds[0])
      : null;

  const isOpenSyncActive =
    syncingMode !== null ||
    (syncProgress !== null &&
      syncProgress.phase !== 'IDLE' &&
      syncProgress.phase !== 'DONE' &&
      syncProgress.phase !== 'STOPPED' &&
      syncProgress.phase !== 'ERROR');

  const isFutDbActive =
    syncingFutDb ||
    (futDbSyncProgress !== null &&
      (futDbSyncProgress.phase === 'LOADING_META' ||
        futDbSyncProgress.phase === 'SYNCING_PLAYERS' ||
        futDbSyncProgress.phase === 'SAVING'));

  const quotaRemaining = futDbConfig.rateLimitRemaining;
  const quotaLimit = futDbConfig.rateLimitLimit;
  const quotaColorClass =
    quotaRemaining === null
      ? 'text-slate-200'
      : quotaRemaining < futDbSafetyBuffer
        ? 'text-rose-300'
        : quotaRemaining < 100
          ? 'text-amber-300'
          : 'text-emerald-300';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 backdrop-blur-md sm:p-5"
      onClick={onClose}
    >
      <div
        className="flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#0b1120]/95 shadow-2xl backdrop-blur-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Шапка студии */}
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 bg-white/[0.03] px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-2xl border border-sky-400/35 bg-sky-500/15 text-sky-300">
              <Settings className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-white">
                Настройки и Конструктор раундов
              </h2>
              <p className="text-xs text-slate-400">
                {readOnly
                  ? 'Режим просмотра во время партии (звук можно настроить прямо сейчас).'
                  : 'Настройте бюджеты, гандикапы, схему, бесплатный API FUT-DB.com (75+ OVR), пороги тиров и соберите идеальный пак.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {onReturnToLobby && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onReturnToLobby();
                }}
                className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-3.5 py-2 text-xs font-bold text-rose-200 transition hover:bg-rose-500/25"
              >
                {returnButtonLabel ?? 'Вернуть в лобби'}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-sky-400"
            >
              <Check className="h-4 w-4" />
              Готово
            </button>
          </div>
        </header>

        {/* Вкладки разделов */}
        <div className="flex flex-wrap items-center gap-2 border-b border-white/10 bg-slate-950/60 px-6 py-2.5">
          {[
            { id: 'BUDGETS' as const, label: 'Бюджеты и Гандикапы', icon: Sliders },
            { id: 'RULES' as const, label: 'Схема, Правила и Звук', icon: Settings },
            { id: 'CLOUD' as const, label: 'Облачный онлайн', icon: Globe },
            { id: 'GG' as const, label: 'Градация GG', icon: Sliders },
            { id: 'CONSTRUCTOR' as const, label: 'База и импорт · Конструктор', icon: Layers },
          ].map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`inline-flex items-center gap-2 rounded-xl border px-3.5 py-2 text-xs font-bold transition ${
                  active
                    ? 'border-sky-400/60 bg-sky-500/20 text-white'
                    : 'border-white/10 bg-white/[0.03] text-slate-400 hover:bg-white/10 hover:text-slate-200'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {/* Уведомления */}
        {statusNotice && (
          <div
            className={`mx-6 mt-3 flex items-center justify-between gap-2 rounded-xl border px-3.5 py-2 text-xs font-semibold ${
              statusNotice.kind === 'ok'
                ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                : 'border-rose-400/40 bg-rose-500/15 text-rose-200'
            }`}
          >
            <span className="flex items-center gap-2">
              {statusNotice.kind === 'err' ? (
                <AlertTriangle className="h-4 w-4 shrink-0" />
              ) : (
                <Check className="h-4 w-4 shrink-0" />
              )}
              {statusNotice.text}
            </span>
            <button type="button" onClick={() => setStatusNotice(null)} aria-label="Закрыть">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Прокручиваемое содержимое вкладок */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {/* ==================== ВКЛАДКА 1: БЮДЖЕТЫ И ГАНДИКАПЫ ==================== */}
          {activeTab === 'GG' && (
            <GgGradingTab cards={cardDatabase} grading={settings.ggTierGrading} disabled={Boolean(readOnly)}
              onChange={ggTierGrading => {
                updateSettings({ ggTierGrading, tierCriteria: 'GG_RATING' });
                flashNotice('ok', 'Градация сохранена. Перемешайте пул или начните новый драфт.');
              }} />
          )}
          {activeTab === 'BUDGETS' && (
            <div className="space-y-5">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="space-y-3 rounded-2xl border border-rose-500/30 bg-rose-500/[0.06] p-4">
                  <NumericSliderField
                    label="Стартовый бюджет Красного"
                    value={redBudgetBase}
                    min={11}
                    max={200}
                    unit="PTS"
                    accent="rose"
                    disabled={readOnly}
                    extraBadge={
                      <span className="rounded-lg bg-rose-500/20 px-2 py-0.5 text-xs font-black text-rose-200">
                        Итого: {redTotalStart} PTS
                      </span>
                    }
                    onChange={(val) =>
                      updateSettings({
                        redStartingBudget: val,
                        startingBudget: val,
                      })
                    }
                  />

                  <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-amber-400/25 bg-slate-950/60 px-3.5 py-2.5 text-xs font-semibold text-amber-100">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={Boolean(settings.redStageBonus)}
                      onChange={(e) => updateSettings({ redStageBonus: e.target.checked })}
                      className="h-4 w-4 accent-amber-400"
                    />
                    <span>+{STAGE_WIN_BONUS_PTS} PTS бонус за прошлую стадию (Красный)</span>
                  </label>
                </div>

                <div className="space-y-3 rounded-2xl border border-sky-500/30 bg-sky-500/[0.06] p-4">
                  <NumericSliderField
                    label="Стартовый бюджет Синего"
                    value={blueBudgetBase}
                    min={11}
                    max={200}
                    unit="PTS"
                    accent="sky"
                    disabled={readOnly}
                    extraBadge={
                      <span className="rounded-lg bg-sky-500/20 px-2 py-0.5 text-xs font-black text-sky-200">
                        Итого: {blueTotalStart} PTS
                      </span>
                    }
                    onChange={(val) => updateSettings({ blueStartingBudget: val })}
                  />

                  <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-amber-400/25 bg-slate-950/60 px-3.5 py-2.5 text-xs font-semibold text-amber-100">
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={Boolean(settings.blueStageBonus)}
                      onChange={(e) => updateSettings({ blueStageBonus: e.target.checked })}
                      className="h-4 w-4 accent-amber-400"
                    />
                    <span>+{STAGE_WIN_BONUS_PTS} PTS бонус за прошлую стадию (Синий)</span>
                  </label>
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <h3 className="text-sm font-bold text-white">Быстрые пресеты гандикапов</h3>
                <p className="mt-0.5 text-xs text-slate-400">
                  Нажмите на пресет, чтобы мгновенно выставить бюджеты Красного / Синего.
                </p>

                <div className="mt-3 flex flex-wrap gap-2">
                  {DEFAULT_BUDGET_PRESETS.map((preset) => {
                    const isCurrent =
                      redBudgetBase === preset.redBudget && blueBudgetBase === preset.blueBudget;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        disabled={readOnly}
                        onClick={() => applyBudgetPreset(preset)}
                        className={`rounded-xl border px-3.5 py-2 text-xs font-extrabold transition ${
                          isCurrent
                            ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                            : 'border-white/10 bg-slate-950/70 text-slate-200 hover:bg-white/10 disabled:opacity-50'
                        }`}
                      >
                        {preset.label} PTS
                      </button>
                    );
                  })}
                </div>

                <div className="mt-5 border-t border-white/10 pt-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
                      Мои пресеты
                    </h4>
                    {!readOnly && (
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="text"
                          value={newPresetName}
                          onChange={(e) => setNewPresetName(e.target.value)}
                          placeholder={`Название (напр. ${redBudgetBase}/${blueBudgetBase} финал)`}
                          className="w-56 rounded-xl border border-white/15 bg-slate-950/80 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                        />
                        <button
                          type="button"
                          onClick={handleSaveCustomPreset}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-emerald-400"
                        >
                          <Save className="h-3.5 w-3.5" />
                          Сохранить пресет
                        </button>
                      </div>
                    )}
                  </div>

                  {customPresets.length === 0 ? (
                    <p className="mt-2.5 text-xs text-slate-500">
                      Пока нет сохранённых пресетов. Выставьте нужные бюджеты сверху и нажмите «Сохранить пресет».
                    </p>
                  ) : (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {customPresets.map((preset) => (
                        <div
                          key={preset.id}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/30 bg-emerald-500/10 px-2.5 py-1.5 text-xs"
                        >
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={() => applyBudgetPreset(preset)}
                            className="font-bold text-emerald-100 hover:underline disabled:opacity-60"
                          >
                            {preset.label} ({preset.redBudget}/{preset.blueBudget})
                          </button>
                          {!readOnly && (
                            <button
                              type="button"
                              onClick={() => onDeleteCustomPreset(preset.id)}
                              className="rounded p-0.5 text-slate-400 hover:bg-white/10 hover:text-rose-300"
                              aria-label="Удалить пресет"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ==================== ВКЛАДКА 2: СХЕМА, ПРАВИЛА И ЗВУК ==================== */}
          {activeTab === 'RULES' && (
            <div className="grid gap-4 lg:grid-cols-2">
              <div className="space-y-3 lg:col-span-2">
                <LeagueFilterPanel
                  cards={cardDatabase}
                  value={settings.leagueFilter}
                  paceFilter={settings.paceFilter}
                  poolLabelOverride={settings.poolLabel}
                  formationOrVeto={
                    settings.formationSelectionMode === 'veto' ? 'veto' : settings.formationId
                  }
                  excludeUntradeableCards={settings.excludeUntradeableCards}
                  readOnly={readOnly}
                  compact
                  onChange={(nextFilter, nextLabel) =>
                    updateSettings({ leagueFilter: nextFilter, poolLabel: nextLabel })
                  }
                />
                <PaceFilterPanel
                  cards={cardDatabase}
                  value={settings.paceFilter}
                  paceLabelOverride={settings.paceLabel}
                  leagueFilter={settings.leagueFilter}
                  formationOrVeto={
                    settings.formationSelectionMode === 'veto' ? 'veto' : settings.formationId
                  }
                  excludeUntradeableCards={settings.excludeUntradeableCards}
                  readOnly={readOnly}
                  compact
                  onChange={(nextPace, nextLabel) =>
                    updateSettings({ paceFilter: nextPace, paceLabel: nextLabel })
                  }
                />
              </div>
              <div className="space-y-4 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-white">Тактическая схема</h3>
                  <div className="inline-flex rounded-xl border border-white/10 bg-slate-950/75 p-0.5 text-xs font-bold">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => updateSettings({ formationSelectionMode: 'fixed' })}
                      className={`rounded-lg px-2.5 py-1 transition ${
                        (settings.formationSelectionMode ?? 'fixed') === 'fixed'
                          ? 'bg-sky-500/30 text-white'
                          : 'text-slate-400 hover:text-slate-200 disabled:opacity-60'
                      }`}
                    >
                      Фиксированная схема
                    </button>
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() =>
                        updateSettings({
                          formationSelectionMode: 'veto',
                          formationVetoPoolSize: normalizeVetoPoolSize(
                            settings.formationVetoPoolSize,
                            FORMATION_LIST.length,
                          ),
                          formationVetoFirstBan: settings.formationVetoFirstBan ?? 'RANDOM',
                          useIndividualFormations: false,
                        })
                      }
                      className={`rounded-lg px-2.5 py-1 transition ${
                        settings.formationSelectionMode === 'veto'
                          ? 'bg-amber-500/30 text-amber-100'
                          : 'text-slate-400 hover:text-slate-200 disabled:opacity-60'
                      }`}
                    >
                      Бан схем (Вето)
                    </button>
                  </div>
                </div>

                {settings.formationSelectionMode === 'veto' ? (
                  <div className="space-y-3 rounded-xl border border-amber-400/25 bg-slate-950/55 p-3.5">
                    <p className="text-xs text-slate-300">
                      Перед 1-м раундом игроки по очереди банят схемы из случайного нечётного пула;
                      последняя оставшаяся автоматически становится схемой матча.
                    </p>
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Количество схем в пуле (строго нечётное · доступно {FORMATION_LIST.length})
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {getAvailableVetoPoolSizes(FORMATION_LIST.length).map((size) => {
                          const currentSize = normalizeVetoPoolSize(
                            settings.formationVetoPoolSize,
                            FORMATION_LIST.length,
                          );
                          return (
                            <button
                              key={size}
                              type="button"
                              disabled={readOnly}
                              onClick={() => updateSettings({ formationVetoPoolSize: size })}
                              className={`rounded-xl border px-3.5 py-2 text-xs font-extrabold transition ${
                                currentSize === size
                                  ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                                  : 'border-white/10 bg-slate-900 text-slate-300 hover:bg-white/10 disabled:opacity-60'
                              }`}
                            >
                              {size} схем ({size - 1} бана)
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        Кто банит первым
                      </p>
                      <div className="mt-2 grid grid-cols-3 gap-2">
                        {(
                          [
                            { id: 'RED' as const, label: 'Красный', activeCls: 'border-rose-400/70 bg-rose-500/25 text-rose-100' },
                            { id: 'BLUE' as const, label: 'Синий', activeCls: 'border-sky-400/70 bg-sky-500/25 text-sky-100' },
                            { id: 'RANDOM' as const, label: 'Случайно (жребий)', activeCls: 'border-violet-400/70 bg-violet-500/25 text-violet-100' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            disabled={readOnly}
                            onClick={() => updateSettings({ formationVetoFirstBan: opt.id })}
                            className={`rounded-xl border px-3 py-2 text-xs font-bold transition ${
                              (settings.formationVetoFirstBan ?? 'RANDOM') === opt.id
                                ? opt.activeCls
                                : 'border-white/10 bg-slate-900 text-slate-300 hover:bg-white/10 disabled:opacity-60'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                ) : (
                  <>
                    <div className="flex justify-end">
                      <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-semibold text-sky-300">
                        <input
                          type="checkbox"
                          disabled={readOnly}
                          checked={Boolean(settings.useIndividualFormations)}
                          onChange={(e) =>
                            updateSettings({
                              useIndividualFormations: e.target.checked,
                              redFormationId: settings.redFormationId ?? settings.formationId,
                              blueFormationId: settings.blueFormationId ?? settings.formationId,
                            })
                          }
                          className="h-4 w-4 accent-sky-400"
                        />
                        Индивидуальные схемы
                      </label>
                    </div>

                    {!settings.useIndividualFormations ? (
                      <div className="flex flex-wrap gap-2">
                        {FORMATION_LIST.map((preset) => (
                          <button
                            key={preset.id}
                            type="button"
                            disabled={readOnly}
                            onClick={() =>
                              updateSettings({
                                formationId: preset.id,
                                redFormationId: preset.id,
                                blueFormationId: preset.id,
                              })
                            }
                            className={`rounded-xl border px-3 py-2 text-xs font-bold transition ${
                              settings.formationId === preset.id
                                ? 'border-sky-400/70 bg-sky-500/25 text-white'
                                : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:opacity-60'
                            }`}
                          >
                            {preset.name} ({preset.rounds.length} р.)
                          </button>
                        ))}
                      </div>
                    ) : (
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div>
                          <label className="mb-1 block text-xs font-bold text-rose-300">
                            Схема Красного
                          </label>
                          <select
                            disabled={readOnly}
                            value={settings.redFormationId ?? settings.formationId}
                            onChange={(e) =>
                              updateSettings({
                                redFormationId: e.target.value as FormationId,
                                formationId: e.target.value as FormationId,
                              })
                            }
                            className="w-full rounded-xl border border-rose-500/35 bg-slate-950 px-3 py-2 text-xs font-bold text-white outline-none"
                          >
                            {FORMATION_LIST.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({p.rounds.length} р.)
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-xs font-bold text-sky-300">
                            Схема Синего
                          </label>
                          <select
                            disabled={readOnly}
                            value={settings.blueFormationId ?? settings.formationId}
                            onChange={(e) =>
                              updateSettings({ blueFormationId: e.target.value as FormationId })
                            }
                            className="w-full rounded-xl border border-sky-500/35 bg-slate-950 px-3 py-2 text-xs font-bold text-white outline-none"
                          >
                            {FORMATION_LIST.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.name} ({p.rounds.length} р.)
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div>
                  <label className="mb-1.5 block text-xs font-bold text-slate-300">
                    Правило первого хода в раундах
                  </label>
                  <select
                    disabled={readOnly}
                    value={settings.roundStarterRule ?? 'ALTERNATE'}
                    onChange={(e) =>
                      updateSettings({ roundStarterRule: e.target.value as RoundStarterRule })
                    }
                    className="w-full rounded-xl border border-white/15 bg-slate-950 px-3 py-2 text-xs font-semibold text-white outline-none"
                  >
                    <option value="ALTERNATE">Чередование (Р1 Красный, Р2 Синий...)</option>
                    <option value="ALWAYS_RED">Всегда начинает Красный</option>
                    <option value="ALWAYS_BLUE">Всегда начинает Синий</option>
                    <option value="RANDOM">Случайный жребий каждый раунд</option>
                  </select>
                </div>

                <div className="space-y-2 pt-1">
                  <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-white/10 bg-slate-950/60 px-3.5 py-2.5 text-xs">
                    <span className="font-semibold text-slate-200">
                      Блокировать Ящик Пандоры при 00:00
                    </span>
                    <input
                      type="checkbox"
                      disabled={readOnly}
                      checked={settings.lockPandoraOnTimeout ?? true}
                      onChange={(e) => updateSettings({ lockPandoraOnTimeout: e.target.checked })}
                      className="h-4 w-4 accent-amber-400"
                    />
                  </label>
                </div>
              </div>

              <div className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <NumericSliderField
                  label="Шахматный таймер на игрока"
                  hint="По умолчанию 10 минут. При 00:00 срабатывает выбранный ниже дебафф."
                  value={timerMinutes}
                  min={1}
                  max={30}
                  unit="мин"
                  accent="sky"
                  disabled={readOnly}
                  onChange={(mins) => updateSettings({ initialTimerSeconds: mins * 60 })}
                />

                <div className="space-y-1.5 rounded-xl border border-amber-400/25 bg-amber-500/[0.06] p-3">
                  <label className="block text-xs font-bold text-amber-200">
                    Дебафф при истечении таймера (00:00)
                  </label>
                  <div className="grid gap-2 sm:grid-cols-2">
                    {(
                      [
                        {
                          id: 'only_cost_1' as TimeoutDebuffMode,
                          title: 'Только игроки за 1 балл',
                          desc: 'На 00:00 открыты только карты за 1 PT (с защитой от софтлока).',
                        },
                        {
                          id: 'opponent_picks' as TimeoutDebuffMode,
                          title: 'Игрока пикает соперник',
                          desc: 'Право клика переходит сопернику (с соблюдением бюджета и резерва жертвы).',
                        },
                      ] as const
                    ).map((opt) => {
                      const active = (settings.timeoutDebuffMode ?? 'only_cost_1') === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          disabled={readOnly}
                          onClick={() => updateSettings({ timeoutDebuffMode: opt.id })}
                          className={`rounded-xl border p-2.5 text-left transition ${
                            active
                              ? 'border-amber-400/70 bg-amber-500/20 text-white'
                              : 'border-white/10 bg-slate-950/60 text-slate-300 hover:bg-white/10 disabled:opacity-60'
                          }`}
                        >
                          <p className="text-xs font-bold">{opt.title}</p>
                          <p className="mt-0.5 text-[10px] leading-snug text-slate-400">{opt.desc}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <NumericSliderField
                  label="Цена Ящика Пандоры"
                  hint="Списывается при открытии 12-го игрока (проверяется анти-софтлок)."
                  value={settings.pandoraCost}
                  min={0}
                  max={25}
                  unit="PTS"
                  accent="amber"
                  disabled={readOnly}
                  onChange={(cost) => updateSettings({ pandoraCost: cost })}
                />

                <NumericSliderField
                  label="Шанс годной карты в Ящике Пандоры"
                  value={pandoraChancePercent}
                  min={0}
                  max={100}
                  unit="%"
                  accent="amber"
                  disabled={readOnly}
                  extraBadge={
                    <div className="flex gap-1">
                      {[25, 50, 75, 100].map((pct) => (
                        <button
                          key={pct}
                          type="button"
                          disabled={readOnly}
                          onClick={() => updateSettings({ pandoraGoodChance: pct / 100 })}
                          className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${
                            pandoraChancePercent === pct
                              ? 'border-amber-400 bg-amber-500/25 text-amber-100'
                              : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
                          }`}
                        >
                          {pct}%
                        </button>
                      ))}
                    </div>
                  }
                  onChange={(pct) => updateSettings({ pandoraGoodChance: pct / 100 })}
                />

                <NumericSliderField
                  label="Громкость звуков (Web Audio)"
                  value={volumePercent}
                  min={0}
                  max={100}
                  unit="%"
                  accent="emerald"
                  extraBadge={
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          const muted = soundEngine.toggleMute();
                          setIsMuted(muted);
                        }}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-bold ${
                          isMuted
                            ? 'border-rose-400/40 bg-rose-500/20 text-rose-200'
                            : 'border-emerald-400/40 bg-emerald-500/20 text-emerald-200'
                        }`}
                      >
                        {isMuted ? (
                          <VolumeX className="h-3 w-3" />
                        ) : (
                          <Volume2 className="h-3 w-3" />
                        )}
                        {isMuted ? 'Mute' : 'Вкл'}
                      </button>
                      <button
                        type="button"
                        onClick={() => soundEngine.playPick()}
                        className="rounded-lg border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-slate-200 hover:bg-white/10"
                      >
                        Тест
                      </button>
                    </div>
                  }
                  onChange={(pct) => {
                    setVolumePercent(pct);
                    soundEngine.setVolume(pct / 100);
                    if (pct > 0 && soundEngine.isMuted()) {
                      soundEngine.setMuted(false);
                      setIsMuted(false);
                    }
                  }}
                />
              </div>
            </div>
          )}

          {/* ==================== ВКЛАДКА: ОНЛАЙН-ТРАНСПОРТ (СВОЙ СЕРВЕР SOCKET.IO / SUPABASE) ==================== */}
          {activeTab === 'CLOUD' && (
            <div className="mx-auto max-w-3xl space-y-4">
              <section className="space-y-4 rounded-2xl border border-sky-400/30 bg-gradient-to-br from-sky-500/[0.08] via-slate-950/80 to-violet-500/[0.08] p-5 shadow-xl">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-400/40 bg-sky-500/15 text-sky-300">
                      <Globe className="h-5 w-5" />
                    </div>
                    <div>
                      <h3 className="text-sm font-extrabold text-white">
                        Онлайн-транспорт 1v1 и зрителей
                      </h3>
                      <p className="mt-1 text-xs text-slate-300">
                        Выберите собственный лёгкий сервер Socket.IO (Amvera / локальный туннель — WebSocket + автоматический HTTP Polling без кэша GitHub Pages) или резервный Supabase. Хост в <code>.exe</code> всегда остаётся единственным авторитетным сервером матча.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Переключатель режима онлайна */}
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <button
                    type="button"
                    disabled={readOnly}
                    data-testid="online-provider-relay"
                    onClick={() => {
                      setCloudProviderInput('relay');
                      setCloudTestResult(null);
                      persistCloudInputs('relay');
                    }}
                    className={`rounded-2xl border p-3.5 text-left transition ${
                      cloudProviderInput === 'relay'
                        ? 'border-emerald-400/60 bg-emerald-500/15 text-white shadow-lg shadow-emerald-950/30'
                        : 'border-white/10 bg-slate-950/70 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold">Свой сервер (Socket.IO)</span>
                      <span className="rounded-md border border-emerald-400/40 bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-200">
                        Рекомендуется
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                      Amvera / CloudPub / локальный релей. Раздаёт свежий веб-клиент и синхронизацию с одного домена, автопереключение WS ↔ Polling.
                    </p>
                  </button>

                  <button
                    type="button"
                    disabled={readOnly}
                    data-testid="online-provider-supabase"
                    onClick={() => {
                      setCloudProviderInput('supabase');
                      setCloudTestResult(null);
                      persistCloudInputs('supabase');
                    }}
                    className={`rounded-2xl border p-3.5 text-left transition ${
                      cloudProviderInput === 'supabase'
                        ? 'border-sky-400/60 bg-sky-500/15 text-white shadow-lg shadow-sky-950/30'
                        : 'border-white/10 bg-slate-950/70 text-slate-300 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-extrabold">Supabase (облако)</span>
                      <span className="rounded-md border border-white/15 bg-white/5 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                        Резерв
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] leading-relaxed text-slate-300">
                      GitHub Pages + Supabase Realtime (Broadcast + HTTPS-резерв). Сохраняется полностью рабочим как запасной вариант.
                    </p>
                  </button>
                </div>

                {cloudProviderInput === 'relay' ? (
                  <div className="space-y-3 pt-1">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-300">
                        URL релей-сервера (Amvera или локальный туннель)
                      </label>
                      <input
                        type="url"
                        disabled={readOnly}
                        data-testid="relay-server-url-input"
                        value={cloudRelayUrlInput}
                        onChange={(e) => setCloudRelayUrlInput(e.target.value)}
                        onBlur={() => persistCloudInputs()}
                        placeholder="https://fc27-draft-relay-username.amvera.io"
                        className="w-full rounded-xl border border-white/15 bg-slate-950/85 px-3.5 py-2.5 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-400"
                      />
                      <p className="mt-1.5 text-[11px] text-slate-400">
                        При создании комнаты ссылки для Синего и Наблюдателя автоматически сформируются на этот домен (<code className="text-emerald-200">&lt;URL&gt;/?room=...&amp;pin=...</code>). Инструкция деплоя: <code className="text-sky-300">DEPLOY_AMVERA.md</code>.
                      </p>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 pt-1">
                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-300">
                        URL сайта (GitHub Pages)
                      </label>
                      <input
                        type="url"
                        disabled={readOnly}
                        value={cloudWebUrlInput}
                        onChange={(e) => setCloudWebUrlInput(e.target.value)}
                        onBlur={() => persistCloudInputs()}
                        placeholder="https://username.github.io/fc27-draft/"
                        className="w-full rounded-xl border border-white/15 bg-slate-950/85 px-3.5 py-2.5 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-300">
                        Supabase URL
                      </label>
                      <input
                        type="url"
                        disabled={readOnly}
                        value={cloudSupabaseUrlInput}
                        onChange={(e) => setCloudSupabaseUrlInput(e.target.value)}
                        onBlur={() => persistCloudInputs()}
                        placeholder="https://xxxxxxxxxxxx.supabase.co"
                        className="w-full rounded-xl border border-white/15 bg-slate-950/85 px-3.5 py-2.5 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-xs font-semibold text-slate-300">
                        Supabase Anon Key (публичный ключ Realtime)
                      </label>
                      <div className="flex items-center gap-2">
                        <input
                          type={showCloudAnonKey ? 'text' : 'password'}
                          disabled={readOnly}
                          value={cloudAnonKeyInput}
                          onChange={(e) => setCloudAnonKeyInput(e.target.value)}
                          onBlur={() => persistCloudInputs()}
                          placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
                          className="min-w-0 flex-1 rounded-xl border border-white/15 bg-slate-950/85 px-3.5 py-2.5 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                        />
                        <button
                          type="button"
                          onClick={() => setShowCloudAnonKey((v) => !v)}
                          className="rounded-xl border border-white/15 bg-white/5 p-2.5 text-slate-300 hover:bg-white/10"
                          aria-label="Показать или скрыть ключ"
                        >
                          {showCloudAnonKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={readOnly}
                      onClick={() => {
                        persistCloudInputs();
                        setStatusNotice({
                          kind: 'ok',
                          text:
                            cloudProviderInput === 'relay'
                              ? 'Настройки релей-сервера Socket.IO сохранены.'
                              : 'Настройки Supabase (облако) сохранены.',
                        });
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-sky-500 px-4 py-2 text-xs font-bold text-slate-950 transition hover:bg-sky-400 disabled:opacity-50"
                    >
                      <Save className="h-3.5 w-3.5" />
                      Сохранить
                    </button>

                    <button
                      type="button"
                      disabled={testingCloud}
                      onClick={() => void handleTestCloudConnection()}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/45 bg-emerald-500/20 px-4 py-2 text-xs font-bold text-emerald-100 transition hover:bg-emerald-500/30 disabled:opacity-50"
                    >
                      {testingCloud ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      {cloudProviderInput === 'relay' ? 'Проверить связь' : 'Проверить подключение'}
                    </button>
                  </div>

                  {cloudTestResult && (
                    <span
                      role="status"
                      className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold ${
                        cloudTestResult.ok
                          ? 'border-emerald-400/45 bg-emerald-500/20 text-emerald-200'
                          : 'border-rose-400/45 bg-rose-500/20 text-rose-200'
                      }`}
                    >
                      {cloudTestResult.ok
                        ? cloudTestResult.provider === 'relay'
                          ? `✅ Релей доступен (${cloudTestResult.latencyMs} мс${cloudTestResult.buildId ? ` · build ${cloudTestResult.buildId}` : ''}${typeof cloudTestResult.rooms === 'number' ? ` · комнат: ${cloudTestResult.rooms}` : ''})`
                          : `✅ Подключено (${cloudTestResult.latencyMs} мс)`
                        : `❌ ${cloudTestResult.error}`}
                    </span>
                  )}
                </div>
              </section>
            </div>
          )}

          {/* ==================== ВКЛАДКА 3: БАЗА EA FC 27 — FUT-DB.com И КОНСТРУКТОР ==================== */}
          {activeTab === 'CONSTRUCTOR' && (
            <div className="space-y-4">
              {dbBundle && (
                <section className="space-y-3 rounded-2xl border border-sky-400/40 bg-gradient-to-br from-sky-500/[0.08] via-slate-950/85 to-emerald-500/[0.06] p-4 shadow-lg backdrop-blur-xl">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-extrabold text-white">
                          Еженедельный бандл базы и GG-рейтинга
                        </h3>
                        <span className="rounded-full border border-sky-400/40 bg-sky-500/15 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-sky-200">
                          {dbBundle.status?.source === 'bundle_gz'
                            ? 'gzip-бандл'
                            : dbBundle.status?.source === 'seed_gz'
                              ? 'стартовый gzip'
                              : dbBundle.status?.source === 'legacy_json'
                                ? 'legacy JSON'
                                : 'автообновление'}
                        </span>
                        {dbBundle.status?.version && (
                          <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
                            v{dbBundle.status.version}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-300">
                        Дата базы:{' '}
                        <span className="font-bold text-sky-200">
                          {formatUpdatedAt(dbBundle.status?.updatedAt ?? dbStats.updatedAt)}
                        </span>
                        {' · '}Карт:{' '}
                        <span className="font-bold text-white">
                          {dbBundle.status?.cardsCount || dbStats.total}
                        </span>
                        {' · '}GG-рейтингов:{' '}
                        <span className="font-bold text-emerald-300">
                          {dbBundle.status?.ggrCount ?? 0}
                        </span>
                        {dbBundle.status?.gzipBytes ? (
                          <>
                            {' · '}Архив:{' '}
                            <span className="font-mono font-semibold text-slate-200">
                              {(dbBundle.status.gzipBytes / 1024).toFixed(1)} КБ
                            </span>
                          </>
                        ) : null}
                        {typeof dbBundle.status?.loadTimeMs === 'number' && (
                          <>
                            {' · '}Загрузка при старте:{' '}
                            <span className="font-mono font-bold text-emerald-300">
                              {dbBundle.status.loadTimeMs} мс
                            </span>
                          </>
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        disabled={dbBundle.busy || Boolean(r2?.busy) || specialSyncActive || isOpenSyncActive || isFutDbActive}
                        onClick={() => void dbBundle.checkUpdate()}
                        className="inline-flex items-center gap-2 rounded-xl bg-sky-400 px-3.5 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-sky-300 disabled:opacity-50"
                      >
                        {dbBundle.busy ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <RefreshCw className="h-3.5 w-3.5" />
                        )}
                        {dbBundle.busy ? 'Проверка обновления…' : 'Проверить обновления сейчас'}
                      </button>

                      {dbBundle.status?.hasBackup && (
                        <button
                          type="button"
                          disabled={readOnly || dbBundle.busy}
                          onClick={() => void dbBundle.rollback()}
                          title={
                            dbBundle.status.backupUpdatedAt
                              ? `Резервная копия от ${formatUpdatedAt(dbBundle.status.backupUpdatedAt)}`
                              : 'Восстановить предыдущую рабочую версию базы (.bak)'
                          }
                          className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/45 bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25 disabled:opacity-50"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Откатить к резервной копии (.bak)
                        </button>
                      )}
                    </div>
                  </div>

                  {dbBundle.status?.pendingApply && (
                    <p role="status" className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-1.5 text-xs font-semibold text-amber-200">
                      Свежая версия базы уже скачана на диск и автоматически применится сразу после завершения текущего драфта.
                    </p>
                  )}
                  {dbBundle.notice && !dbBundle.error && (
                    <p role="status" className="text-xs font-semibold text-emerald-300">
                      {dbBundle.notice}
                    </p>
                  )}
                  {dbBundle.error && (
                    <p role="alert" className="text-xs font-semibold text-rose-300">
                      {dbBundle.error}
                    </p>
                  )}
                </section>
              )}
              {r2 && (
                <section className="space-y-3 rounded-2xl border border-amber-400/40 bg-slate-950/80 p-4">
                  <div className="flex flex-wrap items-center gap-3">
                    <button type="button" disabled={readOnly || r2.busy || specialSyncActive || isOpenSyncActive || isFutDbActive}
                      className="inline-flex items-center gap-2 rounded-xl bg-amber-300 px-4 py-2 text-sm font-bold text-slate-950 disabled:opacity-50"
                      onClick={() => void r2.sync()}>
                      {r2.busy && <Loader2 className="h-4 w-4 animate-spin" />}
                      {r2.busy ? 'Загрузка манифеста и обновление базы…' : 'Обновить GG и цены (FUT.GG)'}
                    </button>
                    <span role="status" className="text-xs text-slate-200">
                      {r2.status ? new Date(r2.status.lastR2SyncAt).toLocaleString('ru-RU') +
                        ' · GG: ' + r2.status.updatedGgCount + ' · Цены ПК: ' + r2.status.updatedPriceCount :
                        'Обновлений FUT.GG пока нет'}
                    </span>
                  </div>
                  {r2.error && <p role="alert" className="text-xs text-rose-300">{r2.error}</p>}
                  <label className="flex items-center gap-2 text-xs font-semibold text-amber-100">
                    <input type="checkbox" className="accent-amber-400" disabled={readOnly}
                      checked={settings.autoSyncFutggR2 !== false}
                      onChange={event => updateSettings({ autoSyncFutggR2: event.target.checked })} />
                    Автообновлять GG и цены при запуске (раз в 12 ч)
                  </label>
                </section>
              )}
              {/* ГЛАВНЫЙ БЛОК: База EA FC 27 — FUT-DB.com (Бесплатно) */}
              <div className="rounded-2xl border border-emerald-400/30 bg-gradient-to-br from-emerald-500/[0.07] via-slate-950/75 to-sky-500/[0.07] p-4 shadow-xl backdrop-blur-xl">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-emerald-400/40 bg-emerald-500/15 text-emerald-300">
                      <Database className="h-5 w-5" />
                    </div>
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-extrabold text-white">
                          База EA FC 27 — FUT-DB.com (Бесплатно)
                        </h3>
                        <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/45 bg-emerald-500/20 px-2.5 py-0.5 text-[10px] font-black uppercase tracking-wide text-emerald-200">
                          <ShieldCheck className="h-3 w-3" />
                          Строго 75+ OVR · Только бесплатные эндпоинты
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-slate-400">
                        Источник:{' '}
                        <span className="font-semibold text-slate-200">{dbStats.sourceLabel}</span>{' '}
                        · Обновлено:{' '}
                        <span className="font-semibold text-sky-300">
                          {formatUpdatedAt(dbStats.updatedAt)}
                        </span>{' '}
                        · Фото игроков, эмблемы клубов и флаги кэшируются лениво в{' '}
                        <code className="text-sky-300">cards_cache/</code>.
                      </p>
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      if (window.electronBridge?.openExternalUrl) {
                        void window.electronBridge.openExternalUrl('https://fut-db.com');
                      } else {
                        window.open('https://fut-db.com', '_blank', 'noopener,noreferrer');
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 py-1.5 text-[11px] font-bold text-sky-200 transition hover:bg-sky-500/20"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Получить бесплатный ключ fut-db.com
                  </button>
                </div>

                {window.electronBridge && (
                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={clearingPortraits}
                      onClick={() => void clearPortraitCache()}
                      className="rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 py-1.5 text-[11px] font-bold text-sky-200 hover:bg-sky-500/20 disabled:opacity-50"
                    >
                      {clearingPortraits
                        ? 'Очистка кэша портретов…'
                        : 'Очистить кэш фото и перезагрузить портреты'}
                    </button>
                    {portraitCacheError && <p role="alert" className="text-xs text-red-300">{portraitCacheError}</p>}
                  </div>
                )}

                {/* Ключевые индикаторы: Диагностика состава базы 75+ (Золото / Кумиры / Герои / Импорт. Промо) и квота FUT-DB */}
                <div className="mt-3.5 grid grid-cols-2 gap-2 sm:grid-cols-4 lg:grid-cols-8">
                  <div className="rounded-xl border border-white/10 bg-slate-950/75 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-slate-400">Всего 75+</p>
                    <p className="mt-0.5 text-base font-black text-white">{dbStats.total}</p>
                  </div>

                  <div className="rounded-xl border border-amber-400/25 bg-amber-500/10 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-amber-300">Золото 75+</p>
                    <p className="mt-0.5 text-base font-black text-amber-100">{dbStats.goldCount}</p>
                  </div>

                  <div className="rounded-xl border border-[#e6d2a2]/30 bg-[#f5dfa6]/10 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-[#f5dfa6]">Кумиры</p>
                    <p className="mt-0.5 text-base font-black text-[#fff7e2]">{dbStats.iconCount}</p>
                  </div>

                  <div className="rounded-xl border border-fuchsia-400/25 bg-fuchsia-500/10 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-fuchsia-300">Герои</p>
                    <p className="mt-0.5 text-base font-black text-fuchsia-100">
                      {dbStats.heroCount}
                    </p>
                  </div>

                  <div className="rounded-xl border border-cyan-400/25 bg-cyan-500/10 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-cyan-300">
                      Промо
                    </p>
                    <p className="mt-0.5 text-base font-black text-cyan-100">{dbStats.promoCount}</p>
                  </div>
                  <div className="rounded-xl border border-yellow-400/25 bg-yellow-500/10 p-2.5">
                    <p className="text-[10px] font-bold uppercase text-yellow-200">TOTW</p>
                    <p className="mt-0.5 text-base font-black text-yellow-100">{dbStats.totwCount}</p>
                  </div>

                  <div className="rounded-xl border border-emerald-400/25 bg-slate-950/75 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-slate-400">
                      Квота FUT-DB
                    </p>
                    <p className={`mt-0.5 font-mono text-base font-black ${quotaColorClass}`}>
                      {quotaRemaining !== null
                        ? `${quotaRemaining}${quotaLimit ? ` / ${quotaLimit}` : ''}`
                        : '—'}
                    </p>
                  </div>

                  <div className="rounded-xl border border-sky-400/25 bg-slate-950/75 px-3 py-2">
                    <p className="text-[10px] font-bold uppercase text-slate-400">
                      Стр. FUT-DB
                    </p>
                    <p className="mt-0.5 font-mono text-base font-black text-sky-200">
                      {futDbConfig.lastDownloadedPage}
                      {futDbConfig.totalPages ? ` / ${futDbConfig.totalPages}` : ''}
                    </p>
                  </div>
                </div>

                {onSyncSpecialCards && (
                  <div className="mt-3 space-y-2 rounded-xl border border-emerald-500/35 bg-slate-950/70 p-3">
                    <div className="flex flex-wrap items-end gap-2">
                      <label className="grid gap-1 text-xs text-slate-300">
                        Рынок FUTMCP
                        <select
                          value={specialPlatform}
                          onChange={(event) => setSpecialPlatform(event.target.value === 'pc' ? 'pc' : 'console')}
                          disabled={specialSyncActive}
                          className="rounded-lg border border-white/15 bg-slate-900 px-2 py-1.5 text-white"
                        >
                          <option value="console">Console (PlayStation / Xbox)</option>
                          <option value="pc">PC</option>
                        </select>
                      </label>
                      <button
                        type="button"
                        disabled={readOnly || specialSyncActive || isOpenSyncActive || isFutDbActive}
                        onClick={() => void handleSyncSpecialCards()}
                        className="rounded-lg bg-emerald-400 px-3 py-1.5 text-xs font-bold text-slate-950 disabled:opacity-45"
                      >
                        Обновить цены FUTMCP
                      </button>
                      <button
                        type="button"
                        disabled={readOnly || specialSyncActive || isOpenSyncActive || isFutDbActive}
                        onClick={() => void handleSyncSpecialCards(true)}
                        className="rounded-lg border border-emerald-400/40 px-3 py-1.5 text-xs font-bold disabled:opacity-45"
                      >
                        Импортировать базу метаданных (JSON)
                      </button>
                      {onImportGgRatings && (
                        <button
                          type="button"
                          disabled={readOnly || specialSyncActive || isOpenSyncActive || isFutDbActive}
                          onClick={() => void onImportGgRatings().then((result) => {
                            if (!result) return;
                            flashNotice(result.ok ? 'ok' : 'err', result.ok
                              ? `GG-рейтинг обновлён у ${result.matched} карт; дополнительно исключено ${result.newlyExcluded}.`
                              : result.error);
                          })}
                          className="rounded-lg border border-emerald-400/40 px-3 py-1.5 text-xs font-bold disabled:opacity-45"
                        >
                          Импортировать GG-рейтинги (futgg_ggr_map.json)
                        </button>
                      )}
                      {specialSyncActive && (
                        <button type="button" onClick={onStopSpecialCardsSync} className="rounded-lg border border-white/20 px-3 py-1.5 text-xs">
                          Остановить
                        </button>
                      )}
                    </div>
                    {specialSyncProgress && (
                      <p role="status" className="text-xs text-slate-200">{specialSyncProgress.message}</p>
                    )}
                  </div>
                )}

                {/* Прозрачная диагностическая плашка валидации базы (validateCardsDb) */}
                <div
                  className={`mt-3 rounded-xl border px-3.5 py-2.5 text-[11px] ${
                    dbValidation.valid
                      ? 'border-emerald-400/35 bg-emerald-500/10 text-emerald-100'
                      : 'border-amber-400/45 bg-amber-500/10 text-amber-100'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-black uppercase ${
                          dbValidation.valid
                            ? 'bg-emerald-500/25 text-emerald-200'
                            : 'bg-amber-500/25 text-amber-200'
                        }`}
                      >
                        {dbValidation.valid ? (
                          <ShieldCheck className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {dbValidation.valid
                          ? 'Диагностика базы: валидна (0 ошибок)'
                          : `Диагностика базы: предупреждений ${dbValidation.issues.length}`}
                      </span>
                      <span className="text-slate-300">
                        Источник: <strong className="text-white">{dbStats.sourceLabel}</strong>
                      </span>
                      <span className="text-slate-400">
                        · Выгрузка:{' '}
                        <strong className="text-sky-200">{formatUpdatedAt(dbStats.updatedAt)}</strong>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-300">
                      <span>&lt;75 OVR: {dbValidation.below75Count}</span>
                      <span>· Фейки/удал.: {dbValidation.removedOrSyntheticIds.length}</span>
                      <span>· Без фото: {dbValidation.missingPortraitIds.length}</span>
                      <span>· Без герба: {dbValidation.missingClubOrEmblemIds.length}</span>
                    </div>
                  </div>

                  {dbValidation.valid ? (
                    <p className="mt-1 text-[10px] text-emerald-200/80">
                      Все карточки привязаны к единому источнику (фото, клуб, герб, флаг и 6 статов).
                      Синтетические промо и удалённые карты прошлых частей исключены; Кумиры, Герои и Промо
                      появляются только при загрузке из FUT-DB.com или вашего импорта JSON/CSV.
                    </p>
                  ) : (
                    <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[10px] text-amber-200">
                      {dbValidation.issues.map((issue) => (
                        <li key={issue}>{issue}</li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Поле бесплатного ключа X-AUTH-TOKEN, кнопки синхронизации и слайдеры задержки/буфера */}
                {!readOnly && (
                  <div className="mt-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-slate-950/75 p-2.5">
                      <KeyRound className="h-4 w-4 shrink-0 text-emerald-300" />
                      <div className="relative min-w-[240px] flex-1">
                        <input
                          type={showApiKey ? 'text' : 'password'}
                          value={futDbKeyInput}
                          onChange={(e) => setFutDbKeyInput(e.target.value)}
                          onBlur={() => {
                            if (futDbKeyInput.trim() !== futDbConfig.apiKey) {
                              void onSaveFutDbConfig({ apiKey: futDbKeyInput.trim() });
                            }
                          }}
                          placeholder="Вставьте бесплатный API-ключ FUT-DB.com (X-AUTH-TOKEN)..."
                          className="w-full rounded-lg border border-white/15 bg-slate-900/95 py-1.5 pr-9 pl-3 font-mono text-xs text-white placeholder-slate-500 outline-none focus:border-emerald-400"
                        />
                        <button
                          type="button"
                          onClick={() => setShowApiKey((v) => !v)}
                          className="absolute top-1/2 right-2.5 -translate-y-1/2 text-slate-400 hover:text-white"
                          aria-label={showApiKey ? 'Скрыть ключ' : 'Показать ключ'}
                        >
                          {showApiKey ? (
                            <EyeOff className="h-3.5 w-3.5" />
                          ) : (
                            <Eye className="h-3.5 w-3.5" />
                          )}
                        </button>
                      </div>

                      {onTestFutDbKey && (
                        <button
                          type="button"
                          disabled={testingFutDbKey || isFutDbActive}
                          onClick={() => void handleTestFutDbKeyClick()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/45 bg-emerald-500/15 px-3.5 py-1.5 text-xs font-extrabold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                        >
                          {testingFutDbKey ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <ShieldCheck className="h-3.5 w-3.5" />
                          )}
                          Проверить ключ
                        </button>
                      )}
                    </div>

                    {/* Основные кнопки управления FUT-DB и тирами */}
                    <div className="flex flex-wrap items-center gap-2">
                      {onSyncFutDb && (
                        <button
                          type="button"
                          disabled={isFutDbActive || isOpenSyncActive || specialSyncActive}
                          onClick={() => void handleRunFutDbSync(false)}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 px-4 py-2 text-xs font-black text-slate-950 shadow-lg transition hover:brightness-110 disabled:opacity-50"
                        >
                          {isFutDbActive ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <CloudDownload className="h-3.5 w-3.5" />
                          )}
                          {futDbConfig.lastDownloadedPage > 0
                            ? `Продолжить синхронизацию (75+) со стр. ${futDbConfig.lastDownloadedPage + 1}`
                            : 'Загрузить / Продолжить синхронизацию (75+)'}
                        </button>
                      )}

                      {isFutDbActive && onStopFutDbSync && (
                        <button
                          type="button"
                          onClick={() => void handleStopFutDbClick()}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/60 bg-rose-500/25 px-3.5 py-2 text-xs font-extrabold text-rose-100 transition hover:bg-rose-500/40"
                        >
                          <Square className="h-3 w-3 fill-current" />
                          Остановить и сохранить
                        </button>
                      )}

                      {futDbConfig.lastDownloadedPage > 0 && onResetFutDbProgress && !isFutDbActive && (
                        <button
                          type="button"
                          onClick={() => void handleResetFutDbCursor()}
                          title="Сбросить номер последней скачанной страницы на 0, чтобы начать сначала со стр. 1"
                          className="inline-flex items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-bold text-slate-300 transition hover:bg-white/10"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Сбросить на стр. 1
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => setShowTierConfig((v) => !v)}
                        className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-extrabold transition ${
                          showTierConfig
                            ? 'border-amber-400 bg-amber-500/30 text-amber-100'
                            : 'border-amber-400/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25'
                        }`}
                      >
                        <Calculator className="h-3.5 w-3.5" />
                        {showTierConfig ? 'Скрыть пороги тиров' : 'Пересчитать тиры'}
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowFallbackTools((v) => !v)}
                        className="ml-auto inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/10"
                      >
                        <Wand2 className="h-3.5 w-3.5 text-fuchsia-300" />
                        {showFallbackTools ? 'Скрыть доп. инструменты' : 'Промо-патчи / Импорт / Резерв'}
                      </button>
                    </div>

                    {/* Числовые настройки FUT-DB (строго связкой ползунок + числовое поле) */}
                    <div className="grid gap-3 md:grid-cols-2">
                      <NumericSliderField
                        label="Задержка между запросами FUT-DB"
                        hint="Бережёт минутный лимит API (рекомендуется 200–400 мс)."
                        value={futDbDelayMs}
                        min={50}
                        max={2000}
                        step={50}
                        unit="мс"
                        accent="sky"
                        disabled={isFutDbActive}
                        onChange={(val) => {
                          setFutDbDelayMs(val);
                          void onSaveFutDbConfig({ requestDelayMs: val });
                        }}
                      />
                      <NumericSliderField
                        label="Автопауза по остатку квоты"
                        hint="Ставит загрузку на паузу с сохранением, если осталось меньше N запросов (мин. 20)."
                        value={futDbSafetyBuffer}
                        min={20}
                        max={200}
                        step={5}
                        unit="запр."
                        accent="emerald"
                        disabled={isFutDbActive}
                        onChange={(val) => {
                          setFutDbSafetyBuffer(val);
                          void onSaveFutDbConfig({ quotaSafetyBuffer: val });
                        }}
                      />
                    </div>

                    {/* Живой прогресс-бар синхронизации FUT-DB.com */}
                    {futDbSyncProgress && futDbSyncProgress.phase !== 'IDLE' && (
                      <div className="rounded-xl border border-emerald-400/35 bg-slate-950/85 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-emerald-200">
                            {futDbSyncProgress.message}
                          </span>
                          <span className="font-mono text-[11px] text-slate-300">
                            Стр. {futDbSyncProgress.currentPage}/{futDbSyncProgress.totalPages || '?'} · 75+:{' '}
                            <strong className="text-emerald-300">{futDbSyncProgress.savedCards}</strong> · &lt;75:{' '}
                            <strong className="text-amber-300">{futDbSyncProgress.droppedBelow75}</strong>
                            {futDbSyncProgress.rateLimitRemaining !== null && (
                              <>
                                {' '}
                                · Остаток:{' '}
                                <strong className="text-sky-300">
                                  {futDbSyncProgress.rateLimitRemaining}
                                </strong>
                              </>
                            )}
                          </span>
                        </div>
                        <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-white/10">
                          <div
                            className={`h-full transition-all duration-200 ${
                              futDbSyncProgress.phase === 'ERROR'
                                ? 'bg-rose-500'
                                : futDbSyncProgress.phase === 'PAUSED_QUOTA'
                                  ? 'bg-amber-400'
                                  : 'bg-gradient-to-r from-emerald-400 to-sky-400'
                            }`}
                            style={{
                              width: `${Math.max(4, Math.min(100, futDbSyncProgress.percent))}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}

                    {/* Панель порогов тиров: OVR для спецкарт, OVR для золота + опц. цена в монетах */}
                    {showTierConfig && (
                      <div className="space-y-4 rounded-2xl border border-amber-400/35 bg-slate-950/85 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-200">
                              Настройка порогов тиров (15 / 12 / 10 / 5 / 3 / 1 PTS)
                            </h4>
                            <p className="mt-0.5 text-[11px] text-slate-400">
                              Для бесплатного FUT-DB API (без рыночных цен) тиры считаются по порогам OVR и типу карты; для импортированных карт с ценой — по порогам монет.
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setOvrEdit(DEFAULT_OVR_TIER_THRESHOLDS);
                                setTier15K(Math.round(DEFAULT_TIER_THRESHOLDS.tier15 / 1000));
                                setTier12K(Math.round(DEFAULT_TIER_THRESHOLDS.tier12 / 1000));
                                setTier10K(Math.round(DEFAULT_TIER_THRESHOLDS.tier10 / 1000));
                                setTier5K(Math.round(DEFAULT_TIER_THRESHOLDS.tier5 / 1000));
                                setTier3K(Math.round(DEFAULT_TIER_THRESHOLDS.tier3 / 1000));
                              }}
                              className="rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-300 hover:bg-white/10"
                            >
                              По умолчанию
                            </button>
                            <button
                              type="button"
                              disabled={recalculatingTiers}
                              onClick={() => void handleApplyTierRecalc()}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-400 px-3.5 py-1.5 text-xs font-extrabold text-slate-950 transition hover:bg-amber-300 disabled:opacity-50"
                            >
                              {recalculatingTiers ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                              ) : (
                                <Calculator className="h-3.5 w-3.5" />
                              )}
                              Применить и пересчитать тиры
                            </button>
                          </div>
                        </div>

                        {/* Пороги OVR для Спецкарт (PROMO / TOTW / ICON / HERO) */}
                        <div>
                          <p className="mb-2 text-[11px] font-extrabold uppercase tracking-wider text-sky-300">
                            Спецкарты (Промо / TOTW / Кумиры / Герои) — пороги OVR
                          </p>
                          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                            <NumericSliderField
                              label="15 PTS от"
                              value={ovrEdit.special15}
                              min={85}
                              max={99}
                              unit="OVR"
                              accent="amber"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, special15: v }))}
                            />
                            <NumericSliderField
                              label="12 PTS от"
                              value={ovrEdit.special12}
                              min={83}
                              max={97}
                              unit="OVR"
                              accent="amber"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, special12: v }))}
                            />
                            <NumericSliderField
                              label="10 PTS от"
                              value={ovrEdit.special10}
                              min={81}
                              max={95}
                              unit="OVR"
                              accent="sky"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, special10: v }))}
                            />
                            <NumericSliderField
                              label="5 PTS от"
                              value={ovrEdit.special5}
                              min={79}
                              max={93}
                              unit="OVR"
                              accent="sky"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, special5: v }))}
                            />
                            <NumericSliderField
                              label="3 PTS от"
                              value={ovrEdit.special3}
                              min={HARD_MIN_OVR}
                              max={90}
                              unit="OVR"
                              accent="emerald"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, special3: v }))}
                            />
                          </div>
                        </div>

                        {/* Пороги OVR для Базового Золота (STANDARD 75+) */}
                        <div>
                          <p className="mb-2 text-[11px] font-extrabold uppercase tracking-wider text-amber-300">
                            Базовое золото (75+ OVR) — пороги OVR
                          </p>
                          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                            <NumericSliderField
                              label="15 PTS от"
                              value={ovrEdit.gold15}
                              min={85}
                              max={99}
                              unit="OVR"
                              accent="amber"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, gold15: v }))}
                            />
                            <NumericSliderField
                              label="12 PTS от"
                              value={ovrEdit.gold12}
                              min={83}
                              max={97}
                              unit="OVR"
                              accent="amber"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, gold12: v }))}
                            />
                            <NumericSliderField
                              label="10 PTS от"
                              value={ovrEdit.gold10}
                              min={81}
                              max={95}
                              unit="OVR"
                              accent="sky"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, gold10: v }))}
                            />
                            <NumericSliderField
                              label="5 PTS от"
                              value={ovrEdit.gold5}
                              min={78}
                              max={92}
                              unit="OVR"
                              accent="sky"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, gold5: v }))}
                            />
                            <NumericSliderField
                              label="3 PTS от"
                              value={ovrEdit.gold3}
                              min={HARD_MIN_OVR}
                              max={89}
                              unit="OVR"
                              accent="emerald"
                              onChange={(v) => setOvrEdit((p) => ({ ...p, gold3: v }))}
                            />
                          </div>
                        </div>

                        {/* Пороги цены (опционально, если в импорте есть coinPrice > 0) */}
                        <div className="border-t border-white/10 pt-3">
                          <p className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                            Если у импортированных карт задана цена в монетах (K)
                          </p>
                          <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
                            <NumericSliderField
                              label="Тир 15 PTS от"
                              value={tier15K}
                              min={100}
                              max={5000}
                              step={25}
                              unit="K"
                              accent="amber"
                              onChange={setTier15K}
                            />
                            <NumericSliderField
                              label="Тир 12 PTS от"
                              value={tier12K}
                              min={50}
                              max={2000}
                              step={10}
                              unit="K"
                              accent="amber"
                              onChange={setTier12K}
                            />
                            <NumericSliderField
                              label="Тир 10 PTS от"
                              value={tier10K}
                              min={20}
                              max={1000}
                              step={5}
                              unit="K"
                              accent="sky"
                              onChange={setTier10K}
                            />
                            <NumericSliderField
                              label="Тир 5 PTS от"
                              value={tier5K}
                              min={10}
                              max={500}
                              step={5}
                              unit="K"
                              accent="sky"
                              onChange={setTier5K}
                            />
                            <NumericSliderField
                              label="Тир 3 PTS от"
                              value={tier3K}
                              min={2}
                              max={200}
                              step={1}
                              unit="K"
                              accent="emerald"
                              onChange={setTier3K}
                            />
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Дополнительные инструменты: Промо-патчи, конструктор промо-карты, импорт JSON/CSV/URL и резервная открытая база */}
                    {showFallbackTools && (
                      <div className="space-y-3 rounded-2xl border border-white/10 bg-slate-950/70 p-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
                            Дополнительные инструменты пополнения базы (без API-ключа)
                          </h4>
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => {
                                setShowPromoPatchPanel((v) => !v);
                                setShowPromoBuilder(false);
                              }}
                              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-extrabold transition ${
                                showPromoPatchPanel
                                  ? 'border-emerald-400 bg-emerald-500/30 text-white'
                                  : 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25'
                              }`}
                            >
                              <FileJson className="h-3.5 w-3.5" />
                              Промо-патч (JSON)
                            </button>

                            <button
                              type="button"
                              onClick={() => {
                                setShowPromoBuilder((v) => !v);
                                setShowPromoPatchPanel(false);
                                if (!builderBaseCardId && uniqueBasePlayers[0]) {
                                  handleSelectBuilderBase(uniqueBasePlayers[0]);
                                }
                              }}
                              className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-extrabold transition ${
                                showPromoBuilder
                                  ? 'border-fuchsia-400 bg-fuchsia-500/30 text-white'
                                  : 'border-fuchsia-400/45 bg-fuchsia-500/15 text-fuchsia-200 hover:bg-fuchsia-500/25'
                              }`}
                            >
                              <Wand2 className="h-3.5 w-3.5" />
                              Сделать промо-карту из базы
                            </button>

                            <button
                              type="button"
                              onClick={() => loadDbInputRef.current?.click()}
                              className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/15 px-3 py-1.5 text-xs font-bold text-violet-200 transition hover:bg-violet-500/25"
                            >
                              <Upload className="h-3.5 w-3.5" />
                              Импорт JSON / CSV (75+)
                            </button>

                            <select
                              value={importMode}
                              onChange={(e) =>
                                setImportMode(e.target.value as 'MERGE_PROMOS' | 'REPLACE')
                              }
                              className="rounded-xl border border-white/15 bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 outline-none"
                            >
                              <option value="MERGE_PROMOS">Добавить к базе</option>
                              <option value="REPLACE">Заменить базу</option>
                            </select>

                            <button
                              type="button"
                              onClick={() => {
                                onResetExternalDb();
                                flashNotice(
                                  'ok',
                                  `Возвращена встроенная база (${MOCK_CARDS.length} карт 75+ OVR).`,
                                );
                              }}
                              className="rounded-xl border border-white/15 bg-white/5 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:bg-white/10"
                            >
                              Сбросить базу
                            </button>
                          </div>
                        </div>

                        {/* Официальная синхронизация EA SPORTS FC 27 (ea.com) без API-ключа */}
                        {onSyncFc27 && (
                          <div className="grid gap-3 lg:grid-cols-[1.05fr_1.45fr]">
                            <NumericSliderField
                              label="Мин. OVR золота (официальный EA FC 27 API)"
                              value={minGoldOvr}
                              min={HARD_MIN_OVR}
                              max={88}
                              unit="OVR"
                              accent="amber"
                              disabled={isOpenSyncActive}
                              onChange={onChangeMinGoldOvr}
                            />
                            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-slate-900/60 p-3">
                              <button
                                type="button"
                                disabled={isOpenSyncActive || isFutDbActive || specialSyncActive}
                                onClick={() => void handleRunFc27Sync('FULL')}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/45 bg-sky-500/15 px-3 py-2 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25 disabled:opacity-50"
                              >
                                {syncingMode === 'FULL' ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <CloudDownload className="h-3.5 w-3.5" />
                                )}
                                Синхронизировать официальную базу EA FC 27 (75+)
                              </button>
                              <button
                                type="button"
                                disabled={isOpenSyncActive || isFutDbActive || specialSyncActive}
                                onClick={() => void handleRunFc27Sync('PROMOS_ONLY')}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3 py-2 text-xs font-bold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                              >
                                {syncingMode === 'PROMOS_ONLY' ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <ShieldCheck className="h-3.5 w-3.5" />
                                )}
                                Очистить устаревшие и пересчитать тиры
                              </button>
                              {isOpenSyncActive && onStopFc27Sync && (
                                <button
                                  type="button"
                                  onClick={() => void onStopFc27Sync()}
                                  className="inline-flex items-center gap-1.5 rounded-xl border border-rose-400/60 bg-rose-500/25 px-3 py-2 text-xs font-extrabold text-rose-100"
                                >
                                  <Square className="h-3 w-3 fill-current" />
                                  Остановить
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {syncProgress && syncProgress.phase !== 'IDLE' && (
                          <div className="rounded-xl border border-sky-400/30 bg-slate-950/80 p-3">
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-bold text-sky-200">{syncProgress.message}</span>
                              <span className="font-mono text-[11px] text-slate-300">
                                75+: {syncProgress.savedCards} · &lt;75: {syncProgress.droppedBelow75} ·{' '}
                                {syncProgress.percent}%
                              </span>
                            </div>
                            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                              <div
                                className="h-full bg-sky-400 transition-all"
                                style={{ width: `${Math.max(4, Math.min(100, syncProgress.percent))}%` }}
                              />
                            </div>
                          </div>
                        )}

                        {/* Загрузка по открытой URL-ссылке */}
                        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2">
                          <Globe className="h-4 w-4 shrink-0 text-sky-300" />
                          <input
                            type="url"
                            value={openUrlInput}
                            onChange={(e) => setOpenUrlInput(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleFetchOpenUrlSubmit();
                              }
                            }}
                            placeholder="Открытая URL-ссылка на JSON / CSV или Промо-патч (raw.githubusercontent.com)..."
                            className="min-w-[260px] flex-1 rounded-lg border border-white/10 bg-slate-950 px-3 py-1.5 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                          />
                          <button
                            type="button"
                            disabled={!openUrlInput.trim() || fetchingOpenUrl}
                            onClick={() => void handleFetchOpenUrlSubmit()}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/45 bg-sky-500/20 px-3 py-1.5 text-xs font-extrabold text-sky-100 transition hover:bg-sky-500/30 disabled:opacity-50"
                          >
                            {fetchingOpenUrl ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <CloudDownload className="h-3.5 w-3.5" />
                            )}
                            Загрузить по ссылке
                          </button>
                        </div>

                        {/* Промо-патч (JSON) */}
                        {showPromoPatchPanel && (
                          <div className="space-y-3 rounded-2xl border border-emerald-400/35 bg-slate-950/90 p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div>
                                <h4 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-emerald-200">
                                  <FileJson className="h-4 w-4" />
                                  Импорт короткого Промо-патча (JSON)
                                </h4>
                                <p className="mt-0.5 text-[11px] text-slate-400">
                                  Движок найдёт игрока по basePlayerId/baseName, подтянет портрет, эмблему, флаг, статы и сохранит запрет дубликатов.
                                </p>
                              </div>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPromoPatchText(SAMPLE_PROMO_PATCH_JSON);
                                    setLastPatchUnmatched([]);
                                  }}
                                  className="rounded-lg border border-sky-400/35 bg-sky-500/15 px-2.5 py-1 text-[11px] font-bold text-sky-200 hover:bg-sky-500/25"
                                >
                                  Вставить пример
                                </button>
                                <button
                                  type="button"
                                  onClick={() => promoPatchFileInputRef.current?.click()}
                                  className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-[11px] font-bold text-slate-200 hover:bg-white/10"
                                >
                                  <Upload className="h-3 w-3" />
                                  Файл .json
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setPromoPatchText('');
                                    setLastPatchUnmatched([]);
                                  }}
                                  className="rounded-lg border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-400 hover:text-white"
                                >
                                  Очистить
                                </button>
                              </div>
                            </div>

                            <textarea
                              rows={6}
                              value={promoPatchText}
                              onChange={(e) => setPromoPatchText(e.target.value)}
                              placeholder={SAMPLE_PROMO_PATCH_JSON}
                              spellCheck={false}
                              className="w-full rounded-xl border border-white/15 bg-[#060b16] p-3 font-mono text-[11px] leading-relaxed text-emerald-100 placeholder-slate-600 outline-none focus:border-emerald-400"
                            />

                            {lastPatchUnmatched.length > 0 && (
                              <div className="rounded-xl border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
                                <span className="font-bold">Не найдены в базе:</span>{' '}
                                {lastPatchUnmatched.join(', ')}
                              </div>
                            )}

                            <div className="flex justify-end">
                              <button
                                type="button"
                                disabled={!promoPatchText.trim() || applyingPromoPatch}
                                onClick={() => void handleApplyPromoPatchSubmit()}
                                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-emerald-400 disabled:opacity-50"
                              >
                                {applyingPromoPatch ? (
                                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                ) : (
                                  <Check className="h-3.5 w-3.5" />
                                )}
                                Применить промо-патч
                              </button>
                            </div>
                          </div>
                        )}

                        {/* Мини-форма «Сделать промо-карту из базы» */}
                        {showPromoBuilder && (
                          <div className="space-y-3 rounded-2xl border border-fuchsia-400/35 bg-slate-950/90 p-4">
                            <div className="flex items-center justify-between gap-2">
                              <h4 className="flex items-center gap-1.5 text-xs font-extrabold uppercase tracking-wider text-fuchsia-200">
                                <Wand2 className="h-4 w-4" />
                                Сделать промо-карту из базы ({uniqueBasePlayers.length} игроков)
                              </h4>
                              <button
                                type="button"
                                onClick={() => setShowPromoBuilder(false)}
                                className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                              >
                                <X className="h-4 w-4" />
                              </button>
                            </div>

                            <div className="grid gap-4 lg:grid-cols-[1.05fr_1.35fr_200px]">
                              <div className="flex flex-col gap-2">
                                <div className="relative">
                                  <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                                  <input
                                    type="text"
                                    value={builderSearch}
                                    onChange={(e) => setBuilderSearch(e.target.value)}
                                    placeholder="Поиск игрока (Mbappé, Yamal, 231747)..."
                                    className="w-full rounded-xl border border-white/15 bg-slate-900 py-2 pr-3 pl-8 text-xs text-white placeholder-slate-500 outline-none focus:border-fuchsia-400"
                                  />
                                </div>
                                <div className="max-h-60 space-y-1 overflow-y-auto rounded-xl border border-white/10 bg-[#060b16] p-1.5">
                                  {builderFilteredPlayers.map((player) => {
                                    const isSelected = selectedBuilderBase?.id === player.id;
                                    return (
                                      <button
                                        key={player.id}
                                        type="button"
                                        onClick={() => handleSelectBuilderBase(player)}
                                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition ${
                                          isSelected
                                            ? 'border border-fuchsia-400/60 bg-fuchsia-500/20 text-white'
                                            : 'border border-transparent bg-white/[0.02] text-slate-300 hover:bg-white/[0.07]'
                                        }`}
                                      >
                                        <div className="min-w-0">
                                          <p className="truncate font-bold text-white">
                                            {player.name}
                                          </p>
                                          <p className="truncate text-[10px] text-slate-400">
                                            {player.positions.join('/')} · {player.clubName}
                                          </p>
                                        </div>
                                        <span className="shrink-0 rounded-md bg-white/10 px-1.5 py-0.5 text-[11px] font-black text-amber-200">
                                          {player.ovr}
                                        </span>
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>

                              <div className="space-y-2.5">
                                <NumericSliderField
                                  label="Новый рейтинг (OVR)"
                                  value={builderOvr}
                                  min={HARD_MIN_OVR}
                                  max={99}
                                  accent="amber"
                                  onChange={(v) => setBuilderOvr(Math.max(HARD_MIN_OVR, v))}
                                />

                                <div className="space-y-1.5 rounded-xl border border-white/10 bg-slate-900/70 p-2.5">
                                  <div className="grid gap-2 sm:grid-cols-2">
                                    <div>
                                      <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400">
                                        Название промо
                                      </label>
                                      <input
                                        type="text"
                                        value={builderPromoName}
                                        onChange={(e) => {
                                          const val = e.target.value;
                                          setBuilderPromoName(val);
                                          if (val.trim().toUpperCase() === 'TOTW') {
                                            setBuilderCardType('TOTW');
                                          }
                                        }}
                                        className="w-full rounded-lg border border-white/15 bg-slate-950 px-2.5 py-1.5 text-xs text-white outline-none focus:border-fuchsia-400"
                                      />
                                    </div>
                                    <div className="grid grid-cols-2 gap-1.5">
                                      <div>
                                        <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400">
                                          Тип
                                        </label>
                                        <select
                                          value={builderCardType}
                                          onChange={(e) =>
                                            setBuilderCardType(e.target.value as CardType)
                                          }
                                          className="w-full rounded-lg border border-white/15 bg-slate-950 px-2 py-1.5 text-xs text-white"
                                        >
                                          <option value="TOTW">TOTW</option>
                                          <option value="PROMO">PROMO</option>
                                          <option value="ICON">ICON</option>
                                          <option value="HERO">HERO</option>
                                        </select>
                                      </div>
                                      <div>
                                        <label className="mb-1 block text-[10px] font-bold uppercase text-slate-400">
                                          Тир PTS
                                        </label>
                                        <select
                                          value={builderTierOverride}
                                          onChange={(e) =>
                                            setBuilderTierOverride(
                                              e.target.value === 'AUTO'
                                                ? 'AUTO'
                                                : (Number(e.target.value) as TierCost),
                                            )
                                          }
                                          className="w-full rounded-lg border border-white/15 bg-slate-950 px-2 py-1.5 text-xs text-white"
                                        >
                                          <option value="AUTO">Авто</option>
                                          {TIER_COSTS.map((t) => (
                                            <option key={t} value={t}>
                                              {t} PTS
                                            </option>
                                          ))}
                                        </select>
                                      </div>
                                    </div>
                                  </div>

                                  <div className="flex flex-wrap gap-1 pt-0.5">
                                    {PROMO_NAME_PRESETS.map((preset) => (
                                      <button
                                        key={preset}
                                        type="button"
                                        onClick={() => {
                                          setBuilderPromoName(preset);
                                          setBuilderCardType(preset === 'TOTW' ? 'TOTW' : 'PROMO');
                                        }}
                                        className={`rounded-md border px-2 py-0.5 text-[10px] font-bold transition ${
                                          builderPromoName === preset
                                            ? 'border-fuchsia-400 bg-fuchsia-500/30 text-white'
                                            : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
                                        }`}
                                      >
                                        {preset}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                <NumericSliderField
                                  label="Цена в монетах (опц., 0 = автотир по OVR)"
                                  value={builderCoinsK}
                                  min={0}
                                  max={15000}
                                  step={25}
                                  unit="K"
                                  accent="sky"
                                  onChange={setBuilderCoinsK}
                                />

                                <div className="flex flex-wrap items-center gap-1">
                                  <span className="mr-1 text-[10px] font-bold uppercase text-slate-400">
                                    Позиции:
                                  </span>
                                  {ALL_POSITIONS.map((pos) => (
                                    <button
                                      key={pos}
                                      type="button"
                                      onClick={() => toggleBuilderPosition(pos)}
                                      className={`rounded-md border px-1.5 py-0.5 text-[10px] font-extrabold ${
                                        builderPositions.includes(pos)
                                          ? 'border-fuchsia-400 bg-fuchsia-500/30 text-white'
                                          : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
                                      }`}
                                    >
                                      {pos}
                                    </button>
                                  ))}
                                </div>
                              </div>

                              <div className="flex flex-col items-center justify-between gap-2 rounded-xl border border-white/10 bg-[#060b16] p-3">
                                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                                  Превью FC 27
                                </p>
                                {previewBuiltPromoCard ? (
                                  <FutCard card={previewBuiltPromoCard} size="preview" />
                                ) : (
                                  <p className="text-xs text-slate-500">Выберите игрока</p>
                                )}
                                <button
                                  type="button"
                                  disabled={!previewBuiltPromoCard || creatingPromoCard}
                                  onClick={() => void handleSubmitPromoFromBase()}
                                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-fuchsia-500 to-sky-500 px-3 py-2 text-xs font-extrabold text-slate-950 transition hover:brightness-110 disabled:opacity-50"
                                >
                                  <Plus className="h-4 w-4" />
                                  Добавить в базу
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <input
                  ref={loadDbInputRef}
                  type="file"
                  accept=".json,.csv,application/json,text/csv"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleLoadCardsDbFile(file);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={promoPatchFileInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleLoadPromoPatchFile(file);
                    e.target.value = '';
                  }}
                />
                <input
                  ref={importPackInputRef}
                  type="file"
                  accept=".json,application/json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    if (file) void handleImportPackFile(file);
                    e.target.value = '';
                  }}
                />
              </div>

              {/* Панель генератора раундов, фильтров и импорта/экспорта пака */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-200">
                      Генератор раундов и Импорт / Экспорт пака
                    </h4>
                    <p className="mt-0.5 text-[11px] text-slate-400">
                      Сгенерируйте 4–5 раундов по 30 карт из базы 75+ или замените любую карту вручную кликом ниже.
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={handleExportPackJson}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-bold text-slate-200 transition hover:bg-white/10"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Экспорт пака (JSON)
                    </button>

                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => importPackInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-bold text-slate-200 transition hover:bg-white/10"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        Импорт пака (JSON)
                      </button>
                    )}
                  </div>
                </div>

                {!readOnly && (
                  <div className="mt-3 space-y-3">
                    <div className="grid gap-3 md:grid-cols-3">
                      <NumericSliderField
                        label="Мин. OVR для текущего драфта"
                        hint="Минимум 75 (можно сузить матч, например, до 82+)."
                        value={filterMinOvr}
                        min={HARD_MIN_OVR}
                        max={99}
                        accent="sky"
                        onChange={(v) => setFilterMinOvr(Math.max(HARD_MIN_OVR, v))}
                      />
                      <NumericSliderField
                        label="Макс. OVR для текущего драфта"
                        value={filterMaxOvr}
                        min={HARD_MIN_OVR}
                        max={99}
                        accent="sky"
                        onChange={(v) => setFilterMaxOvr(Math.max(HARD_MIN_OVR, v))}
                      />
                      <NumericSliderField
                        label="Макс. цена в монетах"
                        value={filterMaxCoinsK}
                        min={50}
                        max={15000}
                        step={50}
                        unit="K"
                        accent="amber"
                        disabled={!useMaxCoinLimit}
                        extraBadge={
                          <label className="inline-flex cursor-pointer items-center gap-1 text-[10px] font-bold text-amber-200">
                            <input
                              type="checkbox"
                              checked={useMaxCoinLimit}
                              onChange={(e) => setUseMaxCoinLimit(e.target.checked)}
                              className="h-3.5 w-3.5 accent-amber-400"
                            />
                            Лимит ({formatCoinsReadable(filterMaxCoinsK * 1000)})
                          </label>
                        }
                        onChange={setFilterMaxCoinsK}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-sky-400/35 bg-sky-500/10 px-3 py-2 text-xs font-bold text-sky-100">
                          <input
                            type="checkbox"
                            checked={prioritizeSpecialCards}
                            onChange={(e) => setPrioritizeSpecialCards(e.target.checked)}
                            className="h-4 w-4 accent-sky-400"
                          />
                          <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                          Приоритет спецкарт (TOTW / Промо / Кумиры / Герои)
                        </label>

                        <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-emerald-400/35 bg-emerald-500/10 px-3 py-2 text-xs font-bold text-emerald-100">
                          <input
                            type="checkbox"
                            checked={settings.excludeUntradeableCards !== false}
                            onChange={(event) => updateSettings({ excludeUntradeableCards: event.target.checked })}
                            className="h-4 w-4 accent-emerald-400"
                          />
                          Исключать карты ИПК и Заданий (только трансферный рынок)
                        </label>

                        <label className="flex items-center gap-2 text-xs font-bold text-amber-100">
                          <input type="checkbox" className="accent-amber-400"
                            checked={settings.showGgRating !== false}
                            onChange={(event) => updateSettings({ showGgRating: event.target.checked })} />
                          Показывать GG-рейтинг на карточках
                        </label>
                        <NumericSliderField
                          label="Доля спецкарт в раунде (%)"
                          value={specialCardsSharePercent}
                          min={0}
                          max={100}
                          unit="%"
                          hint="Целевая доля при генерации пака. Спецкарты сначала занимают тиры 15, 12 и 10 PTS."
                          disabled={!prioritizeSpecialCards}
                          onChange={(value) => updateSettings({ specialCardsSharePercent: value })}
                        />

                        <button
                          type="button"
                          onClick={() => setShowCustomCardForm((v) => !v)}
                          className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/15 px-3.5 py-2 text-xs font-bold text-violet-200 transition hover:bg-violet-500/25"
                        >
                          <Plus className="h-4 w-4" />
                          {showCustomCardForm ? 'Скрыть форму' : 'Кастомная карта с нуля'}
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleGenerateRandomPack}
                        className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-sky-500 to-emerald-500 px-4 py-2 text-xs font-extrabold text-slate-950 shadow-lg transition hover:brightness-110"
                      >
                        <RefreshCw className="h-4 w-4" />
                        Перемешать новый пул карт · №{generationNumber} · {cardDatabase.filter((card) => isMarketEligibleCard(card, settings.excludeUntradeableCards !== false) && matchesLeagueFilter(card, settings.leagueFilter)).length} карт
                      </button>
                    </div>
                  </div>
                )}

                {showCustomCardForm && !readOnly && (
                  <div className="mt-4 space-y-3 rounded-2xl border border-violet-400/35 bg-slate-950/80 p-4">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-violet-300">
                      Новая кастомная карточка с нуля (75+ OVR)
                    </h4>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      <input
                        type="text"
                        value={customName}
                        onChange={(e) => setCustomName(e.target.value)}
                        placeholder="Имя игрока (напр. Arshavin)"
                        className="rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-violet-400"
                      />
                      <input
                        type="text"
                        value={customClub}
                        onChange={(e) => setCustomClub(e.target.value)}
                        placeholder="Клуб"
                        className="rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-violet-400"
                      />
                      <input
                        type="text"
                        value={customLeague}
                        onChange={(e) => setCustomLeague(e.target.value)}
                        placeholder="Лига"
                        className="rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-violet-400"
                      />
                      <input
                        type="text"
                        value={customNation}
                        onChange={(e) => setCustomNation(e.target.value)}
                        placeholder="Нация"
                        className="rounded-xl border border-white/15 bg-slate-900 px-3 py-2 text-xs text-white outline-none focus:border-violet-400"
                      />
                    </div>

                    <div className="grid gap-3 md:grid-cols-3">
                      <NumericSliderField
                        label="Рейтинг (OVR)"
                        value={customOvr}
                        min={HARD_MIN_OVR}
                        max={99}
                        accent="amber"
                        onChange={(v) => setCustomOvr(Math.max(HARD_MIN_OVR, v))}
                      />
                      <NumericSliderField
                        label="Цена в монетах"
                        value={customCoinsK}
                        min={0}
                        max={15000}
                        step={10}
                        unit="K"
                        accent="amber"
                        onChange={setCustomCoinsK}
                      />
                      <div className="grid grid-cols-2 gap-2 rounded-xl border border-white/10 bg-slate-950/60 p-3">
                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-slate-300">
                            Тип
                          </label>
                          <select
                            value={customType}
                            onChange={(e) => setCustomType(e.target.value as CardType)}
                            className="w-full rounded-lg border border-white/15 bg-slate-900 px-2 py-1.5 text-xs text-white"
                          >
                            <option value="PROMO">PROMO</option>
                            <option value="TOTW">TOTW</option>
                            <option value="ICON">ICON</option>
                            <option value="HERO">HERO</option>
                            <option value="STANDARD">STANDARD</option>
                          </select>
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px] font-bold text-slate-300">
                            Тир PTS
                          </label>
                          <select
                            value={customTier}
                            onChange={(e) => setCustomTier(Number(e.target.value) as TierCost)}
                            className="w-full rounded-lg border border-white/15 bg-slate-900 px-2 py-1.5 text-xs text-white"
                          >
                            {TIER_COSTS.map((t) => (
                              <option key={t} value={t}>
                                {t} PTS
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-1">
                        <span className="mr-1 text-[11px] font-bold text-slate-400">
                          Позиции (до 3):
                        </span>
                        {ALL_POSITIONS.map((pos) => (
                          <button
                            key={pos}
                            type="button"
                            onClick={() => toggleCustomPosition(pos)}
                            className={`rounded-lg border px-2 py-1 text-[10px] font-extrabold ${
                              customPositions.includes(pos)
                                ? 'border-violet-400 bg-violet-500/30 text-white'
                                : 'border-white/10 bg-white/5 text-slate-400 hover:text-white'
                            }`}
                          >
                            {pos}
                          </button>
                        ))}
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={customImageUrl}
                          onChange={(e) => setCustomImageUrl(e.target.value)}
                          placeholder="URL картинки (опционально)"
                          className="w-48 rounded-xl border border-white/15 bg-slate-900 px-3 py-1.5 text-xs text-white outline-none"
                        />
                        <button
                          type="button"
                          onClick={handleAddCustomCardSubmit}
                          className="rounded-xl bg-violet-500 px-4 py-1.5 text-xs font-extrabold text-white hover:bg-violet-400"
                        >
                          Добавить в базу
                        </button>
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Переключатель раундов и пула Ящика Пандоры */}
              <div className="flex flex-wrap items-center gap-1.5">
                {draftPack.rounds.map((round, idx) => (
                  <button
                    key={round.roundNumber}
                    type="button"
                    onClick={() => setPackView(idx)}
                    className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                      packView === idx
                        ? 'border-sky-400/60 bg-sky-500/25 text-white'
                        : 'border-white/10 bg-white/5 text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Р{round.roundNumber}: {round.positions.join('+')}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setPackView('PANDORA_GOOD')}
                  className={`inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                    packView === 'PANDORA_GOOD'
                      ? 'border-amber-400/70 bg-amber-500/25 text-amber-100'
                      : 'border-amber-400/25 bg-amber-500/10 text-amber-300/80 hover:text-amber-100'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  Пандора: Годные ({draftPack.pandoraPool.good.length})
                </button>
                <button
                  type="button"
                  onClick={() => setPackView('PANDORA_WEAK')}
                  className={`inline-flex items-center gap-1 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                    packView === 'PANDORA_WEAK'
                      ? 'border-rose-400/70 bg-rose-500/25 text-rose-100'
                      : 'border-rose-400/25 bg-rose-500/10 text-rose-300/80 hover:text-rose-100'
                  }`}
                >
                  Пандора: Слабые ({draftPack.pandoraPool.weak.length})
                </button>
              </div>

              {/* Просмотр и ручная замена 30 карт раунда */}
              {activeRound && typeof packView === 'number' && (
                <div className="space-y-2.5 rounded-2xl border border-white/10 bg-slate-950/60 p-4">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-300">
                      {activeRound.title} — 30 карт (кликните по карте для ручной замены)
                    </h4>
                  </div>

                  {TIER_COSTS.map((tier) => {
                    const indexedCards = activeRound.cards
                      .map((card, cardIndex) => ({ card, cardIndex }))
                      .filter((entry) => entry.card.tierCost === tier);

                    return (
                      <div key={tier} className="grid items-center gap-2 sm:grid-cols-[54px_1fr]">
                        <div className="rounded-lg border border-amber-400/35 bg-amber-500/15 py-2 text-center text-xs font-black text-amber-200">
                          {tier} PT
                        </div>
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-5">
                          {indexedCards.map(({ card, cardIndex }) => (
                            <FutCard
                              key={`${card.id}-${cardIndex}`}
                              card={card}
                              size="board"
                              visualState={readOnly ? 'waiting' : 'available'}
                              onClick={() => {
                                if (!readOnly) {
                                  setReplaceTarget({
                                    kind: 'ROUND',
                                    roundIndex: packView,
                                    cardIndex,
                                    tier,
                                  });
                                }
                              }}
                            />
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Просмотр и редактирование пула Ящика Пандоры */}
              {(packView === 'PANDORA_GOOD' || packView === 'PANDORA_WEAK') && (
                <div className="space-y-3 rounded-2xl border border-amber-400/25 bg-slate-950/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-amber-200">
                      {packView === 'PANDORA_GOOD'
                        ? 'Пул Ящика Пандоры — Годные карты'
                        : 'Пул Ящика Пандоры — Слабые карты'}
                    </h4>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() =>
                          setReplaceTarget({
                            kind: 'PANDORA',
                            pool: packView === 'PANDORA_GOOD' ? 'good' : 'weak',
                            cardIndex: null,
                          })
                        }
                        className="inline-flex items-center gap-1 rounded-xl bg-amber-400 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-300"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Добавить карту в пул
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 md:grid-cols-5">
                    {draftPack.pandoraPool[packView === 'PANDORA_GOOD' ? 'good' : 'weak'].map(
                      (card, idx) => (
                        <div key={`${card.id}-${idx}`} className="relative">
                          <FutCard
                            card={card}
                            size="board"
                            visualState={readOnly ? 'waiting' : 'available'}
                            onClick={() => {
                              if (!readOnly) {
                                setReplaceTarget({
                                  kind: 'PANDORA',
                                  pool: packView === 'PANDORA_GOOD' ? 'good' : 'weak',
                                  cardIndex: idx,
                                });
                              }
                            }}
                          />
                          {!readOnly && (
                            <button
                              type="button"
                              onClick={() =>
                                handleRemovePandoraCard(
                                  packView === 'PANDORA_GOOD' ? 'good' : 'weak',
                                  idx,
                                )
                              }
                              title="Убрать из пула"
                              className="absolute -top-1.5 -right-1.5 flex h-5 w-5 items-center justify-center rounded-full border border-rose-400/50 bg-slate-950 text-rose-300 hover:bg-rose-500 hover:text-white"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      ),
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Встроенный пикер ручной замены карты из базы */}
        {replaceTarget && (
          <div
            className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm"
            onClick={() => setReplaceTarget(null)}
          >
            <div
              className="flex max-h-[80vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-sky-400/40 bg-slate-900 p-5 shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-extrabold text-white">
                  Выберите карту из базы 75+ OVR ({cardDatabase.length} шт.)
                </h3>
                <button
                  type="button"
                  onClick={() => setReplaceTarget(null)}
                  className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="relative mt-3">
                <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  autoFocus
                  value={pickerSearch}
                  onChange={(e) => setPickerSearch(e.target.value)}
                  placeholder="Поиск по имени, клубу, лиге, нации, позиции или типу (TOTW, PROMO, ICON, HERO)..."
                  className="w-full rounded-xl border border-white/15 bg-slate-950 py-2 pr-3 pl-9 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400"
                />
              </div>

              <label className="mt-2 flex items-center gap-2 text-xs text-amber-100">
                <input type="checkbox" checked={sortByGg} onChange={(event) => setSortByGg(event.target.checked)} />
                Сортировать по GG-рейтингу
              </label>
              <div className="mt-3 grid flex-1 grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3 md:grid-cols-4">
                {pickerFilteredCards.map((card) => (
                  <div key={card.id} className="relative">
                    <FutCard card={card} size="board" visualState="available" onClick={() => handleReplaceCard(card)} />
                    {settings.excludeUntradeableCards === false && !isMarketEligibleCard(card) && (
                      <span className="absolute left-1 top-1 rounded bg-rose-900 px-1 text-[10px] font-bold text-white">
                        {card.isObjective ? 'Задания' : card.isSbc ? 'ИПК' : 'Непродаваемая'}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
