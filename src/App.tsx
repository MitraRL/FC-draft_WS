import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { History, X } from 'lucide-react';
import { parseCloudUrlParams } from '@shared/cloudRealtime';
import { MOCK_CARDS, generateDraftPack } from '@shared/data/mockCards';
import { DEFAULT_DRAFT_SETTINGS } from '@shared/engine/draftEngine';
import {
  applyPromoPatch,
  createPromoCardFromBase,
  parsePromoPatchJson,
} from '@shared/promoPatch';
import {
  DEFAULT_OVR_TIER_THRESHOLDS,
  DEFAULT_TIER_THRESHOLDS,
  computeCardsDatabaseStats,
  enforceHardMinOvr75,
  normalizeOvrTierThresholds,
  normalizeTierThresholds,
  recalculateDatabaseTiers,
} from '@shared/tierEngine';
import {
  HARD_MIN_OVR,
  type BudgetPreset,
  type CardType,
  type CardsDatabaseStats,
  type CloudOnlineConfig,
  type DbBundleStatus,
  type DraftCard,
  type DraftSettings,
  type Fc27SyncProgress,
  type FutDbConfig,
  type FutDbSyncProgress,
  type FutDbSyncRequest,
  type FutDbSyncResponse,
  type FutDbTestResult,
  type FutMcpPlatform,
  type SpecialCardsSyncProgress,
  type GeneratedDraftPack,
  type MatchHistoryEntry,
  type OvrTierThresholds,
  type Position,
  type TierCost,
  type TierPriceThresholds,
} from '@shared/types';
import { DraftStage } from './components/DraftStage';
import { ErrorBoundary } from './components/ErrorBoundary';
import { FormationVetoStage } from './components/FormationVetoStage';
import { LobbyScreen } from './components/LobbyScreen';
import type { StudioTab } from './components/SettingsStudio';
import { useDraftSession } from './hooks/useDraftSession';

const LazyDraftSummary = lazy(() =>
  import('./components/DraftSummary').then((m) => ({ default: m.DraftSummary })),
);
const LazyMatchHistoryPanel = lazy(() =>
  import('./components/DraftSummary').then((m) => ({ default: m.MatchHistoryPanel })),
);
const LazySettingsStudio = lazy(() =>
  import('./components/SettingsStudio').then((m) => ({ default: m.SettingsStudio })),
);
import {
  loadPersistedData,
  mergeDraftSettings,
  parseExternalCardsDatabase,
  readLocalPersistedData,
  savePersistedData,
} from './utils/storage';

const INITIAL_FUTDB_CONFIG: FutDbConfig = {
  apiKey: '',
  requestDelayMs: 250,
  quotaSafetyBuffer: 20,
  rateLimitLimit: null,
  rateLimitRemaining: null,
  rateLimitUpdatedAt: null,
  lastDownloadedPage: 0,
  totalPages: null,
  lastSyncAt: null,
  metaLoaded: false,
  metaCounts: { clubs: 0, leagues: 0, nations: 0, rarities: 0 },
};

/** Проверяет, является ли JSON-текст компактным Промо-патчем (а не полной базой карт с клубом/лигой/нацией) */
function isCompactPromoPatchJson(rawText: string): boolean {
  const clean = rawText.replace(/^\uFEFF/, '').trim();
  if (!clean.startsWith('[') && !clean.startsWith('{')) {
    return false;
  }
  try {
    const parsed = JSON.parse(clean) as unknown;
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object'
        ? ((parsed as Record<string, unknown>).patch ??
          (parsed as Record<string, unknown>).items ??
          null)
        : null;

    if (!Array.isArray(list) || list.length === 0) {
      return false;
    }

    const first = list.find((item) => item && typeof item === 'object') as
      | Record<string, unknown>
      | undefined;
    if (!first) return false;

    const hasPatchKeys =
      typeof first.baseName === 'string' ||
      typeof first.promoName === 'string' ||
      typeof first.promo === 'string';
    const hasFullMetadata =
      (first.club !== undefined || first.clubName !== undefined || first.team !== undefined) &&
      (first.league !== undefined || first.leagueName !== undefined) &&
      (first.nation !== undefined ||
        first.nationName !== undefined ||
        first.nationality !== undefined);

    return hasPatchKeys && !hasFullMetadata;
  } catch {
    return false;
  }
}

export function App() {
  const [cloudOnlineConfig, setCloudOnlineConfig] = useState<CloudOnlineConfig | undefined>(() => readLocalPersistedData().cloudOnlineConfig);
  const session = useDraftSession(cloudOnlineConfig);

  const initialLocal = readLocalPersistedData();
  const [studioSettings, setStudioSettings] = useState<DraftSettings>(() =>
    mergeDraftSettings(DEFAULT_DRAFT_SETTINGS, initialLocal.savedSettings),
  );
  const [customPresets, setCustomPresets] = useState<BudgetPreset[]>(
    () => initialLocal.customPresets,
  );
  const [matchHistory, setMatchHistory] = useState<MatchHistoryEntry[]>(
    () => initialLocal.matchHistory,
  );
  const [tierThresholds, setTierThresholds] = useState<TierPriceThresholds>(() =>
    normalizeTierThresholds(initialLocal.tierThresholds ?? DEFAULT_TIER_THRESHOLDS),
  );
  const [ovrThresholds, setOvrThresholds] = useState<OvrTierThresholds>(() =>
    normalizeOvrTierThresholds(initialLocal.ovrThresholds ?? DEFAULT_OVR_TIER_THRESHOLDS),
  );
  const [minGoldOvr, setMinGoldOvr] = useState<number>(() =>
    Math.max(HARD_MIN_OVR, Math.min(88, Math.round(initialLocal.minGoldOvr ?? HARD_MIN_OVR))),
  );

  // Активная база карт EA FC 27 (строго 75+ OVR) и текущий собранный пак
  const [cardDatabase, setCardDatabase] = useState<DraftCard[]>(() => [...MOCK_CARDS]);
  const [isLoadingLocalDb, setIsLoadingLocalDb] = useState<boolean>(() =>
    typeof window !== 'undefined' && Boolean(window.electronBridge?.readLocalCardsDb),
  );
  const [dbStats, setDbStats] = useState<CardsDatabaseStats>(() =>
    computeCardsDatabaseStats(MOCK_CARDS, {
      updatedAt: null,
      sourceLabel: 'Встроенная база EA FC 27 (75+ OVR)',
      minGoldOvr: HARD_MIN_OVR,
    }),
  );
  const [syncProgress, setSyncProgress] = useState<Fc27SyncProgress | null>(null);
  const [futDbConfig, setFutDbConfig] = useState<FutDbConfig>(INITIAL_FUTDB_CONFIG);
  const [futDbSyncProgress, setFutDbSyncProgress] = useState<FutDbSyncProgress | null>(null);
  const [dbBundleStatus, setDbBundleStatus] = useState<DbBundleStatus | null>(null);
  const [dbBundleBusy, setDbBundleBusy] = useState(false);
  const [dbBundleError, setDbBundleError] = useState('');
  const [dbBundleNotice, setDbBundleNotice] = useState('');
  const pendingBundleApplyRef = useRef<{ cards: DraftCard[]; stats: CardsDatabaseStats } | null>(null);
  const isDraftActiveRef = useRef(false);
  const latestSettingsRef = useRef(studioSettings);
  latestSettingsRef.current = studioSettings;
  const latestSessionRef = useRef(session);
  latestSessionRef.current = session;

  const [draftPack, setDraftPack] = useState<GeneratedDraftPack>(() => {
    const isCloudWebGuest =
      typeof window !== 'undefined' &&
      !window.electronBridge &&
      parseCloudUrlParams(window.location.search).role !== 'none';
    if (isCloudWebGuest) {
      // Веб-гость и наблюдатель получают раунды от хоста — не тратим время на генерацию локального пака при старте
      return {
        formationId: studioSettings.formationId,
        rounds: [],
        pandoraPool: { good: [], weak: [] },
      };
    }
    try {
      return generateDraftPack(
        studioSettings.formationId,
        {
          minOvr: HARD_MIN_OVR,
          prioritizeSpecialCards: true,
          ggTierGrading: studioSettings.ggTierGrading,
          tierCriteria: studioSettings.tierCriteria,
          excludeUntradeableCards: studioSettings.excludeUntradeableCards,
          leagueFilter: studioSettings.leagueFilter,
          paceFilter: studioSettings.paceFilter,
          specialCardsSharePercent: studioSettings.specialCardsSharePercent,
          seed: Math.floor(Math.random() * 0x100000000),
        },
        MOCK_CARDS,
      );
    } catch {
      return generateDraftPack(
        studioSettings.formationId,
        {
          minOvr: HARD_MIN_OVR,
          prioritizeSpecialCards: true,
          ggTierGrading: studioSettings.ggTierGrading,
          tierCriteria: studioSettings.tierCriteria,
          excludeUntradeableCards: studioSettings.excludeUntradeableCards,
          specialCardsSharePercent: studioSettings.specialCardsSharePercent,
          seed: Math.floor(Math.random() * 0x100000000),
        },
        MOCK_CARDS,
      );
    }
  });

  const [studioOpen, setStudioOpen] = useState(false);
  const [studioInitialTab, setStudioInitialTab] = useState<StudioTab | undefined>(undefined);
  const [historyModalOpen, setHistoryModalOpen] = useState(false);
  const [inspectBoardAfterFinish, setInspectBoardAfterFinish] = useState(false);

  // Подписки на живой прогресс синхронизаторов (открытой базы и FUT-DB.com) и обновление квоты
  useEffect(() => {
    const bridge = window.electronBridge;
    if (!bridge) return;
    const unsubs: Array<() => void> = [];

    if (bridge.onFc27SyncProgress) {
      unsubs.push(
        bridge.onFc27SyncProgress((progress) => {
          setSyncProgress(progress);
        }),
      );
    }
    if (bridge.onFutDbSyncProgress) {
      unsubs.push(
        bridge.onFutDbSyncProgress((progress) => {
          setFutDbSyncProgress(progress);
        }),
      );
    }
    if (bridge.onFutDbConfigUpdated) {
      unsubs.push(
        bridge.onFutDbConfigUpdated((cfg) => {
          setFutDbConfig(cfg);
        }),
      );
    }
    if (bridge.getFutDbConfig) {
      void bridge.getFutDbConfig().then((cfg) => {
        if (cfg) setFutDbConfig(cfg);
      });
    }

    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, []);

  // Автоматическая подгрузка актуальной базы fc27_cards_db.json (строго 75+ OVR) при запуске
  useEffect(() => {
    let active = true;

    const applyLoadedDatabase = (
      cards: DraftCard[],
      stats: CardsDatabaseStats,
      loadedPriceThresholds?: TierPriceThresholds,
      loadedOvrThresholds?: OvrTierThresholds,
    ) => {
      if (!active) return;
      const { cards: clean75 } = enforceHardMinOvr75(cards);
      if (clean75.length < 30) return;

      setCardDatabase(clean75);
      setDbStats(stats);
      if (loadedPriceThresholds) {
        setTierThresholds(normalizeTierThresholds(loadedPriceThresholds));
      }
      if (loadedOvrThresholds) {
        setOvrThresholds(normalizeOvrTierThresholds(loadedOvrThresholds));
      }
      setDraftPack((prev) => {
        try {
          return generateDraftPack(
            prev.formationId,
            {
              minOvr: HARD_MIN_OVR,
              prioritizeSpecialCards: true,
              ggTierGrading: initialLocal.savedSettings?.ggTierGrading,
              tierCriteria: initialLocal.savedSettings?.tierCriteria,
              excludeUntradeableCards: initialLocal.savedSettings?.excludeUntradeableCards,
              leagueFilter: initialLocal.savedSettings?.leagueFilter,
              paceFilter: initialLocal.savedSettings?.paceFilter,
              specialCardsSharePercent: initialLocal.savedSettings?.specialCardsSharePercent,
              seed: Math.floor(Math.random() * 0x100000000),
            },
            clean75,
          );
        } catch {
          return prev;
        }
      });
    };

    const loadInitialCards = async () => {
      try {
        if (window.electronBridge?.readLocalCardsDb) {
          const retryDelaysMs = [0, 350, 900];
          let lastError = 'unknown';
          for (let attempt = 0; attempt < retryDelaysMs.length; attempt += 1) {
            if (!active) return;
            if (retryDelaysMs[attempt]! > 0) {
              await new Promise((resolve) => setTimeout(resolve, retryDelaysMs[attempt]!));
              if (!active) return;
            }
            try {
              const res = await window.electronBridge.readLocalCardsDb();
              if (res.ok) {
                if (res.bundleStatus) {
                  setDbBundleStatus(res.bundleStatus);
                }
                applyLoadedDatabase(res.cards, res.stats, res.tierThresholds, res.ovrThresholds);
                return;
              }
              lastError = res.error ?? 'ok=false';
            } catch (err) {
              lastError = err instanceof Error ? err.message : String(err);
            }
          }
          void window.electronBridge.appendOnlineSyncLog?.(
            `[DB:renderer] readLocalCardsDb failed after 3 attempts (${lastError}) -> trying ./data/fc27_cards_db.json`,
          );
        }

        if (!window.electronBridge) return;
        try {
          const resp = await fetch('./data/fc27_cards_db.json');
          if (!resp.ok) {
            void window.electronBridge.appendOnlineSyncLog?.(
              `[DB:renderer] fetch ./data/fc27_cards_db.json HTTP ${resp.status} -> fallback to 80 MOCK_CARDS`,
            );
            return;
          }
          const raw = await resp.text();
          const parsed = parseExternalCardsDatabase(raw);
          if (parsed.ok) {
            let meta: { updatedAt?: string; sourceLabel?: string; minGoldOvr?: number } = {};
            try {
              const obj = JSON.parse(raw) as Record<string, unknown>;
              if (obj && !Array.isArray(obj)) {
                meta = {
                  updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : undefined,
                  sourceLabel: typeof obj.sourceLabel === 'string' ? obj.sourceLabel : undefined,
                  minGoldOvr: typeof obj.minGoldOvr === 'number' ? obj.minGoldOvr : undefined,
                };
              }
            } catch {
              // Игнорируем ошибку метаданных
            }
            const stats = computeCardsDatabaseStats(parsed.cards, {
              updatedAt: meta.updatedAt ?? null,
              sourceLabel: meta.sourceLabel ?? 'EA FC 27 (75+ OVR · база приложения)',
              minGoldOvr: meta.minGoldOvr ?? HARD_MIN_OVR,
            });
            applyLoadedDatabase(parsed.cards, stats);
          }
        } catch (err) {
          void window.electronBridge.appendOnlineSyncLog?.(
            `[DB:renderer] fetch fallback failed (${err instanceof Error ? err.message : String(err)}) -> staying on 80 MOCK_CARDS`,
          );
        }
      } finally {
        if (active) {
          setIsLoadingLocalDb(false);
        }
      }
    };

    void loadInitialCards();
    return () => {
      active = false;
    };
  }, []);

  // Подгрузка сохранённого JSON-файла приложения (в Electron)
  useEffect(() => {
    let active = true;
    void loadPersistedData().then((loaded) => {
      if (!active) return;
      setCustomPresets(loaded.customPresets);
      setMatchHistory(loaded.matchHistory);
      if (loaded.savedSettings) {
        setStudioSettings((prev) => mergeDraftSettings(prev, loaded.savedSettings));
      }
      if (loaded.tierThresholds) {
        setTierThresholds(normalizeTierThresholds(loaded.tierThresholds));
      }
      if (loaded.ovrThresholds) {
        setOvrThresholds(normalizeOvrTierThresholds(loaded.ovrThresholds));
      }
      if (typeof loaded.minGoldOvr === 'number') {
        setMinGoldOvr(Math.max(HARD_MIN_OVR, Math.min(88, Math.round(loaded.minGoldOvr))));
      }
      if (loaded.cloudOnlineConfig) {
        setCloudOnlineConfig(loaded.cloudOnlineConfig);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (session.draft?.status !== 'FINISHED') {
      setInspectBoardAfterFinish(false);
    }
  }, [session.draft?.id, session.draft?.status]);

  const persistAll = useCallback(
    (next: {
      customPresets?: BudgetPreset[];
      matchHistory?: MatchHistoryEntry[];
      savedSettings?: DraftSettings;
      tierThresholds?: TierPriceThresholds;
      ovrThresholds?: OvrTierThresholds;
      minGoldOvr?: number;
      cloudOnlineConfig?: CloudOnlineConfig;
    }) => {
      void savePersistedData({
        customPresets: next.customPresets ?? customPresets,
        matchHistory: next.matchHistory ?? matchHistory,
        savedSettings: next.savedSettings ?? studioSettings,
        tierThresholds: next.tierThresholds ?? tierThresholds,
        ovrThresholds: next.ovrThresholds ?? ovrThresholds,
        minGoldOvr: next.minGoldOvr ?? minGoldOvr,
        cloudOnlineConfig: next.cloudOnlineConfig ?? cloudOnlineConfig,
      });
    },
    [customPresets, matchHistory, studioSettings, tierThresholds, ovrThresholds, minGoldOvr, cloudOnlineConfig],
  );

  /** Сохраняет обновлённую базу 75+, пересчитывает статистику, генерирует свежий пак и синхронизирует лобби */
  const commitDatabaseUpdate = useCallback(
    async (nextCards: DraftCard[], nextSourceLabel: string): Promise<DraftCard[]> => {
      const { cards: clean75 } = enforceHardMinOvr75(nextCards);
      setCardDatabase(clean75);

      const fallbackStats = computeCardsDatabaseStats(clean75, {
        updatedAt: new Date().toISOString(),
        sourceLabel: nextSourceLabel,
        minGoldOvr,
      });
      setDbStats(fallbackStats);

      if (window.electronBridge?.saveLocalCardsDb) {
        const saveRes = await window.electronBridge.saveLocalCardsDb({
          cards: clean75,
          sourceLabel: nextSourceLabel,
          minGoldOvr,
          tierThresholds,
          ovrThresholds,
        });
        if (saveRes.ok) {
          setDbStats(saveRes.stats);
        }
      }

      const mainFormation = studioSettings.useIndividualFormations
        ? (studioSettings.redFormationId ?? studioSettings.formationId)
        : studioSettings.formationId;
      const secondaryFormation =
        studioSettings.useIndividualFormations &&
        studioSettings.blueFormationId &&
        studioSettings.blueFormationId !== mainFormation
          ? studioSettings.blueFormationId
          : undefined;

      const freshPack = generateDraftPack(
        mainFormation,
        {
          minOvr: HARD_MIN_OVR,
          prioritizeSpecialCards: true,
          ggTierGrading: studioSettings.ggTierGrading,
          tierCriteria: studioSettings.tierCriteria,
          excludeUntradeableCards: studioSettings.excludeUntradeableCards,
          leagueFilter: studioSettings.leagueFilter,
          paceFilter: studioSettings.paceFilter,
          secondaryFormationId: secondaryFormation,
          seed: Math.floor(Math.random() * 0x100000000),
        },
        clean75,
      );
      setDraftPack(freshPack);
      if (session.phase === 'LOBBY' && session.isHost) {
        void session.updateLobbyConfig({ customPack: freshPack });
      }

      return clean75;
    },
    [
      minGoldOvr,
      ovrThresholds,
      session,
      studioSettings.blueFormationId,
      studioSettings.formationId,
      studioSettings.redFormationId,
      studioSettings.useIndividualFormations,
      tierThresholds,
    ],
  );

  const handleChangeStudioSettings = useCallback(
    (nextSettings: DraftSettings) => {
      setStudioSettings(nextSettings);
      persistAll({ savedSettings: nextSettings });
      if (session.phase === 'LOBBY' && session.isHost) {
        void session.updateLobbyConfig({ settings: nextSettings });
      }
    },
    [persistAll, session],
  );

  const handleChangeDraftPack = useCallback(
    (nextPack: GeneratedDraftPack) => {
      setDraftPack(nextPack);
      if (session.phase === 'LOBBY' && session.isHost) {
        void session.updateLobbyConfig({ customPack: nextPack });
      }
    },
    [session],
  );

  const handleAddCustomPreset = useCallback(
    (preset: BudgetPreset) => {
      setCustomPresets((prev) => {
        const next = [preset, ...prev];
        persistAll({ customPresets: next });
        return next;
      });
    },
    [persistAll],
  );

  const handleDeleteCustomPreset = useCallback(
    (presetId: string) => {
      setCustomPresets((prev) => {
        const next = prev.filter((p) => p.id !== presetId);
        persistAll({ customPresets: next });
        return next;
      });
    },
    [persistAll],
  );

  const handleAddCustomCard = useCallback(
    (card: DraftCard) => {
      if (card.ovr < HARD_MIN_OVR) return;
      const mergedMap = new Map<string, DraftCard>();
      for (const existing of cardDatabase) {
        if (existing.ovr >= HARD_MIN_OVR) {
          mergedMap.set(existing.id, existing);
        }
      }
      mergedMap.set(card.id, card);
      const next = Array.from(mergedMap.values()).sort(
        (a, b) => b.ovr - a.ovr || b.tierCost - a.tierCost,
      );
      void commitDatabaseUpdate(next, dbStats.sourceLabel);
    },
    [cardDatabase, commitDatabaseUpdate, dbStats.sourceLabel],
  );

  const handleChangeMinGoldOvr = useCallback(
    (nextOvr: number) => {
      const clamped = Math.max(HARD_MIN_OVR, Math.min(88, Math.round(nextOvr)));
      setMinGoldOvr(clamped);
      persistAll({ minGoldOvr: clamped });
    },
    [persistAll],
  );

  const handleImportExternalDb = useCallback(
    async (
      importedCards: DraftCard[],
      label: string,
      mode: 'REPLACE' | 'MERGE_PROMOS',
    ): Promise<{ total: number; added: number; droppedBelow75: number }> => {
      const { cards: cleanImported, droppedBelow75 } = enforceHardMinOvr75(importedCards);
      let nextCards: DraftCard[];
      let addedCount = cleanImported.length;

      if (mode === 'MERGE_PROMOS') {
        const merged = new Map<string, DraftCard>();
        for (const existing of cardDatabase) {
          if (existing.ovr >= HARD_MIN_OVR) {
            merged.set(existing.id, existing);
          }
        }
        const beforeSize = merged.size;
        for (const incoming of cleanImported) {
          merged.set(incoming.id, incoming);
        }
        nextCards = Array.from(merged.values()).sort(
          (a, b) => b.ovr - a.ovr || b.tierCost - a.tierCost,
        );
        addedCount = Math.max(0, nextCards.length - beforeSize);
      } else {
        nextCards = [...cleanImported].sort((a, b) => b.ovr - a.ovr || b.tierCost - a.tierCost);
      }

      const nextSourceLabel =
        mode === 'MERGE_PROMOS'
          ? dbStats.sourceLabel.includes(label)
            ? dbStats.sourceLabel
            : `${dbStats.sourceLabel} + ${label}`
          : label;

      const saved = await commitDatabaseUpdate(nextCards, nextSourceLabel);
      return { total: saved.length, added: addedCount, droppedBelow75 };
    },
    [cardDatabase, commitDatabaseUpdate, dbStats.sourceLabel],
  );

  const handleApplyPromoPatch = useCallback(
    async (
      rawJson: string,
      patchSourceName?: string,
    ): Promise<
      | {
          ok: true;
          matchedCount: number;
          total: number;
          unmatchedItems: string[];
          droppedBelow75: number;
          createdNames: string[];
        }
      | { ok: false; error: string }
    > => {
      const parsed = parsePromoPatchJson(rawJson);
      if (!parsed.ok) {
        return { ok: false, error: parsed.error };
      }

      const result = applyPromoPatch(parsed.items, cardDatabase, tierThresholds);
      if (result.matchedCount === 0) {
        const reasonParts: string[] = [];
        if (result.droppedBelow75 > 0) {
          reasonParts.push(`отброшено карт ниже 75 OVR: ${result.droppedBelow75}`);
        }
        if (result.unmatchedItems.length > 0) {
          reasonParts.push(
            `не найдены в базе: ${result.unmatchedItems.slice(0, 5).join(', ')}`,
          );
        }
        return {
          ok: false,
          error: `Ни одна карта из промо-патча не была добавлена (${reasonParts.join('; ') || 'проверьте baseName / basePlayerId'}).`,
        };
      }

      const suffix = patchSourceName ? `Промо-патч (${patchSourceName})` : 'Промо-патчи';
      const nextLabel = dbStats.sourceLabel.includes('Промо-патч')
        ? dbStats.sourceLabel
        : `${dbStats.sourceLabel} + ${suffix}`;

      const saved = await commitDatabaseUpdate(result.mergedDatabase, nextLabel);
      return {
        ok: true,
        matchedCount: result.matchedCount,
        total: saved.length,
        unmatchedItems: result.unmatchedItems,
        droppedBelow75: result.droppedBelow75,
        createdNames: result.createdCards.map(
          (c) => `${c.name} (${c.ovr} ${c.promoName ?? c.cardType})`,
        ),
      };
    },
    [cardDatabase, commitDatabaseUpdate, dbStats.sourceLabel, tierThresholds],
  );

  const handleCreatePromoFromBase = useCallback(
    async (
      baseCard: DraftCard,
      options: {
        ovr: number;
        promoName: string;
        cardType: CardType;
        positions: Position[];
        tierCost?: TierCost;
        coinPrice?: number;
      },
    ): Promise<{ ok: true; card: DraftCard; total: number } | { ok: false; error: string }> => {
      const created = createPromoCardFromBase(baseCard, options, tierThresholds);
      if (!created) {
        return {
          ok: false,
          error: `Рейтинг карты должен быть не ниже ${HARD_MIN_OVR} OVR.`,
        };
      }

      const merged = new Map<string, DraftCard>();
      for (const existing of cardDatabase) {
        if (existing.ovr >= HARD_MIN_OVR) {
          merged.set(existing.id, existing);
        }
      }
      merged.set(created.id, created);
      const nextCards = Array.from(merged.values()).sort(
        (a, b) => b.ovr - a.ovr || b.tierCost - a.tierCost,
      );

      const nextLabel = dbStats.sourceLabel.includes('Промо-патч')
        ? dbStats.sourceLabel
        : `${dbStats.sourceLabel} + Промо-патчи`;

      const saved = await commitDatabaseUpdate(nextCards, nextLabel);
      return { ok: true, card: created, total: saved.length };
    },
    [cardDatabase, commitDatabaseUpdate, dbStats.sourceLabel, tierThresholds],
  );

  const handleFetchOpenUrlDb = useCallback(
    async (
      rawUrl: string,
      mode: 'MERGE_PROMOS' | 'REPLACE',
    ): Promise<
      | {
          ok: true;
          kind: 'PROMO_PATCH' | 'FULL_DB';
          added: number;
          total: number;
          droppedBelow75: number;
          unmatchedItems?: string[];
        }
      | { ok: false; error: string }
    > => {
      const trimmed = rawUrl.trim();
      if (!/^https?:\/\//i.test(trimmed)) {
        return {
          ok: false,
          error: 'Укажите корректную открытую ссылку, начинающуюся с http:// или https://.',
        };
      }

      let rawText: string;
      if (window.electronBridge?.fetchOpenUrlText) {
        const fetched = await window.electronBridge.fetchOpenUrlText(trimmed);
        if (!fetched.ok) {
          return { ok: false, error: fetched.error };
        }
        rawText = fetched.text;
      } else {
        try {
          const resp = await fetch(trimmed);
          if (!resp.ok) {
            return { ok: false, error: `Сервер вернул HTTP ${resp.status}.` };
          }
          rawText = await resp.text();
        } catch (err) {
          return {
            ok: false,
            error:
              err instanceof Error
                ? `Ошибка загрузки URL: ${err.message}`
                : 'Не удалось загрузить файл по ссылке.',
          };
        }
      }

      let hostLabel = 'URL';
      try {
        const parsedUrl = new URL(trimmed);
        const fileName = parsedUrl.pathname.split('/').filter(Boolean).pop();
        hostLabel = fileName || parsedUrl.hostname;
      } catch {
        hostLabel = 'URL';
      }

      if (isCompactPromoPatchJson(rawText)) {
        const patchRes = await handleApplyPromoPatch(rawText, hostLabel);
        if (!patchRes.ok) {
          return { ok: false, error: patchRes.error };
        }
        return {
          ok: true,
          kind: 'PROMO_PATCH',
          added: patchRes.matchedCount,
          total: patchRes.total,
          droppedBelow75: patchRes.droppedBelow75,
          unmatchedItems: patchRes.unmatchedItems,
        };
      }

      const parsedDb = parseExternalCardsDatabase(rawText, tierThresholds, ovrThresholds);
      if (!parsedDb.ok) {
        return { ok: false, error: parsedDb.error };
      }

      const imported = await handleImportExternalDb(parsedDb.cards, hostLabel, mode);
      return {
        ok: true,
        kind: 'FULL_DB',
        added: parsedDb.cards.length,
        total: imported.total,
        droppedBelow75: parsedDb.droppedBelow75 + imported.droppedBelow75,
      };
    },
    [handleApplyPromoPatch, handleImportExternalDb, ovrThresholds, tierThresholds],
  );

  // ==================== ОБРАБОТЧИКИ БЕСПЛАТНОГО API FUT-DB.com ====================
  const handleSaveFutDbConfig = useCallback(async (patch: Partial<FutDbConfig>) => {
    setFutDbConfig((prev) => ({ ...prev, ...patch }));
    if (window.electronBridge?.saveFutDbConfig) {
      const saved = await window.electronBridge.saveFutDbConfig(patch);
      setFutDbConfig(saved);
    }
  }, []);

  const handleTestFutDbKey = useCallback(async (apiKey?: string): Promise<FutDbTestResult> => {
    const bridge = window.electronBridge;
    if (!bridge?.testFutDbKey) {
      return {
        ok: false,
        error: 'Проверка ключа FUT-DB.com доступна в десктопном приложении (.exe).',
        rateLimitLimit: futDbConfig.rateLimitLimit,
        rateLimitRemaining: futDbConfig.rateLimitRemaining,
        config: futDbConfig,
      };
    }
    const res = await bridge.testFutDbKey(apiKey);
    if (res.config) {
      setFutDbConfig(res.config);
    }
    return res;
  }, [futDbConfig]);

  const handleSyncFutDb = useCallback(
    async (request: FutDbSyncRequest): Promise<FutDbSyncResponse> => {
      const bridge = window.electronBridge;
      if (!bridge?.syncFutDbCards) {
        return {
          ok: false,
          error: 'Синхронизация FUT-DB.com доступна в десктопном приложении (.exe).',
          config: futDbConfig,
        };
      }

      const res = await bridge.syncFutDbCards({
        ...request,
        ovrThresholds,
        tierThresholds,
      });

      if (res.config) {
        setFutDbConfig(res.config);
      }

      if (res.ok && res.cards.length >= 30) {
        setCardDatabase(res.cards);
        setDbStats(res.stats);
        const freshPack = generateDraftPack(
          studioSettings.formationId,
          {
            minOvr: HARD_MIN_OVR,
            prioritizeSpecialCards: true,
            ggTierGrading: studioSettings.ggTierGrading,
            tierCriteria: studioSettings.tierCriteria,
            excludeUntradeableCards: studioSettings.excludeUntradeableCards,
            leagueFilter: studioSettings.leagueFilter,
            seed: Math.floor(Math.random() * 0x100000000),
          },
          res.cards,
        );
        setDraftPack(freshPack);
        if (session.phase === 'LOBBY' && session.isHost) {
          void session.updateLobbyConfig({ customPack: freshPack });
        }
      }

      return res;
    },
    [futDbConfig, ovrThresholds, session, studioSettings.formationId, tierThresholds],
  );

  const handleStopFutDbSync = useCallback(async () => {
    if (window.electronBridge?.stopFutDbSync) {
      await window.electronBridge.stopFutDbSync();
    }
  }, []);

  const [specialSyncProgress, setSpecialSyncProgress] = useState<SpecialCardsSyncProgress | null>(null);
  useEffect(() => window.electronBridge?.onSpecialCardsSyncProgress(setSpecialSyncProgress), []);

  const handleSyncSpecialCards = async (platform: FutMcpPlatform, selectMetadataFile = false) => {
    const bridge = window.electronBridge;
    if (!bridge) return { ok: false as const, error: 'Загрузка FUTMCP доступна в десктопном приложении.' };
    const result = await bridge.syncSpecialCards({ platform, tierThresholds, ovrThresholds }, selectMetadataFile);
    if (result?.ok) {
      setCardDatabase(result.cards);
      setDbStats(result.stats);
      const pack = generateDraftPack(studioSettings.formationId, {
        minOvr: HARD_MIN_OVR,
        prioritizeSpecialCards: true,
        ggTierGrading: studioSettings.ggTierGrading,
        tierCriteria: studioSettings.tierCriteria,
        excludeUntradeableCards: studioSettings.excludeUntradeableCards,
        leagueFilter: studioSettings.leagueFilter,
        specialCardsSharePercent: studioSettings.specialCardsSharePercent,
        seed: Math.floor(Math.random() * 0x100000000),
      }, result.cards);
      setDraftPack(pack);
      if (session.phase === 'LOBBY' && session.isHost) {
        void session.updateLobbyConfig({ customPack: pack });
      }
    }
    return result;
  };

  const applyHotLoadedDatabase = useCallback((cards: DraftCard[], stats: CardsDatabaseStats) => {
    const { cards: clean75 } = enforceHardMinOvr75(cards);
    if (clean75.length < 30) return;
    setCardDatabase(clean75);
    setDbStats(stats);
    const activeSettings = latestSettingsRef.current;
    const activeSession = latestSessionRef.current;
    try {
      const mainFormation = activeSettings.useIndividualFormations
        ? (activeSettings.redFormationId ?? activeSettings.formationId)
        : activeSettings.formationId;
      const secondaryFormation =
        activeSettings.useIndividualFormations &&
        activeSettings.blueFormationId &&
        activeSettings.blueFormationId !== mainFormation
          ? activeSettings.blueFormationId
          : undefined;
      const freshPack = generateDraftPack(
        mainFormation,
        {
          minOvr: HARD_MIN_OVR,
          prioritizeSpecialCards: true,
          ggTierGrading: activeSettings.ggTierGrading,
          tierCriteria: activeSettings.tierCriteria,
          excludeUntradeableCards: activeSettings.excludeUntradeableCards,
          leagueFilter: activeSettings.leagueFilter,
          paceFilter: activeSettings.paceFilter,
          specialCardsSharePercent: activeSettings.specialCardsSharePercent,
          secondaryFormationId: secondaryFormation,
          seed: Math.floor(Math.random() * 0x100000000),
        },
        clean75,
      );
      setDraftPack(freshPack);
      if (activeSession.phase === 'LOBBY' && activeSession.isHost) {
        void activeSession.updateLobbyConfig({ customPack: freshPack });
      }
    } catch {
      // Не сбрасываем текущий пак при ошибке генерации
    }
  }, []);

  // Подписка на фоновые обновления сжатого бандла БД (Stale-While-Revalidate)
  useEffect(() => {
    const bridge = window.electronBridge;
    if (!bridge) return;
    let active = true;
    if (bridge.getDbBundleStatus) {
      void bridge.getDbBundleStatus().then((st) => {
        if (active && st) setDbBundleStatus(st);
      }).catch(() => undefined);
    }
    const unsub = bridge.onDbBundleUpdated?.((payload) => {
      if (!active) return;
      if (payload.pendingApply || isDraftActiveRef.current) {
        if (payload.cards && payload.stats) {
          pendingBundleApplyRef.current = { cards: payload.cards, stats: payload.stats };
        }
        setDbBundleStatus({ ...payload.status, pendingApply: true });
        setDbBundleNotice('Обновление базы скачано и применится сразу после завершения текущей партии.');
        return;
      }
      setDbBundleStatus(payload.status);
      if (payload.cards && payload.stats) {
        applyHotLoadedDatabase(payload.cards, payload.stats);
        setDbBundleNotice(`База обновлена (${payload.cards.length} карт).`);
      }
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, [applyHotLoadedDatabase]);

  const handleCheckDbBundleUpdate = useCallback(async () => {
    const bridge = window.electronBridge;
    if (!bridge?.checkDbBundleUpdate) return;
    setDbBundleBusy(true);
    setDbBundleError('');
    setDbBundleNotice('');
    try {
      const res = await bridge.checkDbBundleUpdate({ isDraftActive: isDraftActiveRef.current });
      setDbBundleStatus(res.status);
      if (!res.ok) {
        setDbBundleError(res.error);
        return;
      }
      if (!res.updated) {
        setDbBundleNotice(
          res.pendingApply
            ? 'Обновление уже скачано и ждёт завершения текущего драфта.'
            : 'Установлена самая свежая версия базы.',
        );
        return;
      }
      if (res.pendingApply || isDraftActiveRef.current) {
        if (res.cards && res.stats) {
          pendingBundleApplyRef.current = { cards: res.cards, stats: res.stats };
        }
        setDbBundleNotice('Новая база скачана и применится после завершения текущего драфта.');
        return;
      }
      if (res.cards && res.stats) {
        applyHotLoadedDatabase(res.cards, res.stats);
        setDbBundleNotice(`База успешно обновлена (${res.cards.length} карт).`);
      }
    } catch (error) {
      setDbBundleError(error instanceof Error ? error.message : 'Ошибка проверки обновлений базы.');
    } finally {
      setDbBundleBusy(false);
    }
  }, [applyHotLoadedDatabase]);

  const handleRollbackDbBundle = useCallback(async () => {
    const bridge = window.electronBridge;
    if (!bridge?.rollbackDbBundle) return;
    setDbBundleBusy(true);
    setDbBundleError('');
    setDbBundleNotice('');
    try {
      const res = await bridge.rollbackDbBundle();
      setDbBundleStatus(res.status);
      if (!res.ok) {
        setDbBundleError(res.error);
        return;
      }
      pendingBundleApplyRef.current = null;
      applyHotLoadedDatabase(res.cards, res.stats);
      setDbBundleNotice(`Выполнен откат к резервной копии (.bak · ${res.cards.length} карт).`);
    } catch (error) {
      setDbBundleError(error instanceof Error ? error.message : 'Не удалось откатиться к .bak.');
    } finally {
      setDbBundleBusy(false);
    }
  }, [applyHotLoadedDatabase]);

  const [r2Status, setR2Status] = useState<import('@shared/types').FutggR2Status | null>(null);
  const [r2Busy, setR2Busy] = useState(false);
  const [r2Error, setR2Error] = useState('');
  const syncFutggR2Now = useCallback(async (automatic = false) => {
    const bridge = window.electronBridge;
    if (!bridge) return;
    setR2Busy(true);
    setR2Error('');
    try {
      const result = await bridge.syncFutggR2Now(automatic);
      if (!result.ok) throw new Error(result.error);
      setR2Status(result.status);
      setCardDatabase(result.cards);
      setDbStats(result.stats);
    } catch (error) {
      console.warn('FUT.GG:', error);
      if (!automatic) setR2Error(error instanceof Error ? error.message : 'Проверьте подключение к интернету.');
    } finally {
      setR2Busy(false);
    }
  }, []);

  useEffect(() => {
    const bridge = window.electronBridge;
    if (!bridge) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const status = await bridge.getFutggR2SyncStatus();
        if (!active) return;
        setR2Status(status);
        if (studioSettings.autoSyncFutggR2 !== false &&
          (!status || Date.now() - Date.parse(status.lastR2SyncAt) >= 12 * 3600000)) {
          await syncFutggR2Now(true);
        }
      } catch (error) {
        console.warn('FUT.GG:', error);
      }
    }, 2500);
    return () => { active = false; window.clearTimeout(timer); };
  }, [studioSettings.autoSyncFutggR2, syncFutggR2Now]);

  const handleImportGgRatings = async () => {
    const result = await window.electronBridge?.importGgRatings();
    if (result?.ok) {
      setCardDatabase(result.cards);
      setDbStats(result.stats);
      const pack = generateDraftPack(studioSettings.formationId, {
        minOvr: HARD_MIN_OVR,
        ggTierGrading: studioSettings.ggTierGrading,
        tierCriteria: studioSettings.tierCriteria,
        excludeUntradeableCards: studioSettings.excludeUntradeableCards,
        leagueFilter: studioSettings.leagueFilter,
        specialCardsSharePercent: studioSettings.specialCardsSharePercent,
      }, result.cards);
      setDraftPack(pack);
      if (session.phase === 'LOBBY' && session.isHost) {
        void session.updateLobbyConfig({ customPack: pack });
      }
    }
    return result ?? null;
  };

  const handleResetFutDbProgress = useCallback(async () => {
    if (window.electronBridge?.resetFutDbProgress) {
      const updated = await window.electronBridge.resetFutDbProgress();
      setFutDbConfig(updated);
    } else {
      setFutDbConfig((prev) => ({ ...prev, lastDownloadedPage: 0 }));
    }
  }, []);

  const handleSyncFc27 = useCallback(
    async (
      mode: 'FULL' | 'PROMOS_ONLY',
      targetMinGoldOvr: number,
    ): Promise<{
      ok: boolean;
      stopped?: boolean;
      count?: number;
      droppedBelow75?: number;
      error?: string;
    }> => {
      const bridge = window.electronBridge;
      if (!bridge?.syncFc27Cards) {
        return {
          ok: false,
          error: 'Встроенный синхронизатор базы EA FC 27 доступен в десктопном приложении (.exe).',
        };
      }

      const clampedMin = Math.max(HARD_MIN_OVR, Math.min(88, Math.round(targetMinGoldOvr)));
      setMinGoldOvr(clampedMin);
      persistAll({ minGoldOvr: clampedMin });

      const res = await bridge.syncFc27Cards({
        mode,
        minGoldOvr: clampedMin,
        tierThresholds,
        ovrThresholds,
      });

      if (!res.ok) {
        return { ok: false, error: res.error };
      }

      setCardDatabase(res.cards);
      setDbStats(res.stats);
      setTierThresholds(res.tierThresholds);

      const freshPack = generateDraftPack(
        studioSettings.formationId,
        {
          minOvr: HARD_MIN_OVR,
          prioritizeSpecialCards: true,
          ggTierGrading: studioSettings.ggTierGrading,
          tierCriteria: studioSettings.tierCriteria,
          excludeUntradeableCards: studioSettings.excludeUntradeableCards,
          leagueFilter: studioSettings.leagueFilter,
          seed: Math.floor(Math.random() * 0x100000000),
        },
        res.cards,
      );
      setDraftPack(freshPack);
      if (session.phase === 'LOBBY' && session.isHost) {
        void session.updateLobbyConfig({ customPack: freshPack });
      }

      return {
        ok: true,
        stopped: res.stopped,
        count: res.cards.length,
        droppedBelow75: res.droppedBelow75,
      };
    },
    [ovrThresholds, persistAll, session, studioSettings.formationId, tierThresholds],
  );

  const handleStopFc27Sync = useCallback(async () => {
    if (window.electronBridge?.stopFc27Sync) {
      await window.electronBridge.stopFc27Sync();
    }
  }, []);

  const handleRecalculateTiers = useCallback(
    async (
      nextPriceThresholds: TierPriceThresholds,
      nextOvrThresholds: OvrTierThresholds,
    ): Promise<{ ok: boolean; count?: number; error?: string }> => {
      const normalizedPrice = normalizeTierThresholds(nextPriceThresholds);
      const normalizedOvr = normalizeOvrTierThresholds(nextOvrThresholds);
      setTierThresholds(normalizedPrice);
      setOvrThresholds(normalizedOvr);
      persistAll({ tierThresholds: normalizedPrice, ovrThresholds: normalizedOvr });

      if (window.electronBridge?.recalculateFc27Tiers) {
        const res = await window.electronBridge.recalculateFc27Tiers({
          cards: cardDatabase,
          tierThresholds: normalizedPrice,
          ovrThresholds: normalizedOvr,
          sourceLabel: dbStats.sourceLabel,
          minGoldOvr,
        });
        if (!res.ok) {
          return { ok: false, error: res.error };
        }
        setCardDatabase(res.cards);
        setDbStats(res.stats);
        const freshPack = generateDraftPack(
          studioSettings.formationId,
          {
            minOvr: HARD_MIN_OVR,
            prioritizeSpecialCards: true,
            ggTierGrading: studioSettings.ggTierGrading,
            tierCriteria: studioSettings.tierCriteria,
            excludeUntradeableCards: studioSettings.excludeUntradeableCards,
            leagueFilter: studioSettings.leagueFilter,
            seed: Math.floor(Math.random() * 0x100000000),
          },
          res.cards,
        );
        setDraftPack(freshPack);
        if (session.phase === 'LOBBY' && session.isHost) {
          void session.updateLobbyConfig({ customPack: freshPack });
        }
        return { ok: true, count: res.cards.length };
      }

      const localRecalc = recalculateDatabaseTiers(cardDatabase, normalizedPrice, normalizedOvr);
      setCardDatabase(localRecalc.cards);
      setDbStats(
        computeCardsDatabaseStats(localRecalc.cards, {
          updatedAt: new Date().toISOString(),
          sourceLabel: dbStats.sourceLabel,
          minGoldOvr,
        }),
      );
      const freshPack = generateDraftPack(
        studioSettings.formationId,
        {
          minOvr: HARD_MIN_OVR,
          prioritizeSpecialCards: true,
          ggTierGrading: studioSettings.ggTierGrading,
          tierCriteria: studioSettings.tierCriteria,
          excludeUntradeableCards: studioSettings.excludeUntradeableCards,
          leagueFilter: studioSettings.leagueFilter,
          seed: Math.floor(Math.random() * 0x100000000),
        },
        localRecalc.cards,
      );
      setDraftPack(freshPack);
      return { ok: true, count: localRecalc.cards.length };
    },
    [cardDatabase, dbStats.sourceLabel, minGoldOvr, persistAll, session, studioSettings.formationId],
  );

  const handleResetExternalDb = useCallback(() => {
    setCardDatabase([...MOCK_CARDS]);
    setDbStats(
      computeCardsDatabaseStats(MOCK_CARDS, {
        updatedAt: null,
        sourceLabel: 'Встроенная база EA FC 27 (75+ OVR)',
        minGoldOvr: HARD_MIN_OVR,
      }),
    );
    setDraftPack(
      generateDraftPack(
        studioSettings.formationId,
        {
          minOvr: HARD_MIN_OVR,
          prioritizeSpecialCards: true,
          ggTierGrading: studioSettings.ggTierGrading,
          tierCriteria: studioSettings.tierCriteria,
          excludeUntradeableCards: studioSettings.excludeUntradeableCards,
          seed: Math.floor(Math.random() * 0x100000000),
        },
        MOCK_CARDS,
      ),
    );
  }, [studioSettings.formationId]);

  const handleSaveMatchHistory = useCallback(
    (entry: MatchHistoryEntry) => {
      setMatchHistory((prev) => {
        const next = [entry, ...prev];
        persistAll({ matchHistory: next });
        return next;
      });
    },
    [persistAll],
  );

  const handleDeleteHistoryEntry = useCallback(
    (entryId: string) => {
      setMatchHistory((prev) => {
        const next = prev.filter((item) => item.id !== entryId);
        persistAll({ matchHistory: next });
        return next;
      });
    },
    [persistAll],
  );

  const isDrafting = Boolean(session.draft) && (session.phase === 'DRAFTING' ||
    (session.appMode === 'ONLINE' && !session.cloudJoinPending));

  useEffect(() => {
    isDraftActiveRef.current = isDrafting;
    if (isDrafting) return;

    if (pendingBundleApplyRef.current) {
      const pending = pendingBundleApplyRef.current;
      pendingBundleApplyRef.current = null;
      applyHotLoadedDatabase(pending.cards, pending.stats);
      setDbBundleStatus((prev) => (prev ? { ...prev, pendingApply: false, lastUpdateResult: 'updated' } : prev));
      setDbBundleNotice(`Отложенное обновление базы применено (${pending.cards.length} карт).`);
      return;
    }

    if (dbBundleStatus?.pendingApply && window.electronBridge?.applyPendingDbBundle) {
      void window.electronBridge.applyPendingDbBundle().then((res) => {
        setDbBundleStatus(res.status);
        if (res.ok && res.updated && res.cards && res.stats) {
          applyHotLoadedDatabase(res.cards, res.stats);
          setDbBundleNotice(`Отложенное обновление базы применено (${res.cards.length} карт).`);
        }
      }).catch(() => undefined);
    }
  }, [applyHotLoadedDatabase, dbBundleStatus?.pendingApply, isDrafting]);
  const studioActiveSettings = isDrafting && session.draft ? session.draft.settings : studioSettings;
  const studioActivePack: GeneratedDraftPack =
    isDrafting && session.draft
      ? {
          formationId: session.draft.formation.id,
          rounds: session.draft.rounds.map((r) => ({
            roundNumber: r.roundNumber,
            title: r.title,
            slotIds: r.slotIds,
            positions: r.positions,
            requireGkFirstPick: r.requireGkFirstPick,
            cards: r.cards,
          })),
          pandoraPool: session.draft.pandoraPool,
        }
      : draftPack;

  const notice = session.draft?.hostNotice;
  const lastSeenNoticeKeyRef = useRef<string | null>(null);
  const [visibleNotice, setVisibleNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!notice) return;
    const noticeKey = `${notice.at}:${notice.message}`;
    if (lastSeenNoticeKeyRef.current === noticeKey) return;
    lastSeenNoticeKeyRef.current = noticeKey;
    setVisibleNotice(noticeKey);
    const timer = window.setTimeout(() => setVisibleNotice(null), 3000);
    return () => window.clearTimeout(timer);
  }, [notice?.at, notice?.message]);

  const showFormationVetoStage =
    isDrafting &&
    session.draft &&
    session.draft.status === 'FORMATION_VETO' &&
    Boolean(session.draft.formationVeto);

  const showSummaryScreen =
    isDrafting &&
    session.draft &&
    session.draft.status === 'FINISHED' &&
    !inspectBoardAfterFinish;

  return (
    <>
      {notice && visibleNotice === `${notice.at}:${notice.message}` && (
        <div role="status" className="pointer-events-none fixed bottom-5 left-1/2 z-[100] -translate-x-1/2 rounded-xl border border-amber-400/40 bg-slate-950/95 px-4 py-2 text-sm font-bold text-amber-100 shadow-xl">
          {notice.message}
        </div>
      )}
      {!isDrafting || !session.draft ? (
        <LobbyScreen
          session={session}
          studioSettings={studioSettings}
          cardDatabase={cardDatabase}
          isLoadingLocalDb={isLoadingLocalDb}
          draftPack={draftPack}
          historyCount={matchHistory.length}
          onChangeSettings={handleChangeStudioSettings}
          onChangePack={handleChangeDraftPack}
          onChangeCloudOnlineConfig={(cfg) => {
            setCloudOnlineConfig(cfg);
            persistAll({ cloudOnlineConfig: cfg });
          }}
          onOpenSettings={(tab?: unknown) => {
            setStudioInitialTab(typeof tab === 'string' ? (tab as StudioTab) : undefined);
            setStudioOpen(true);
          }}
          onOpenHistory={() => setHistoryModalOpen(true)}
        />
      ) : showFormationVetoStage ? (
        <ErrorBoundary onError={session.reportClientError}>
          <FormationVetoStage session={session} />
        </ErrorBoundary>
      ) : showSummaryScreen ? (
        <ErrorBoundary onError={session.reportClientError}>
          <Suspense
            fallback={
              <div className="flex min-h-screen items-center justify-center bg-[#080c16] text-sm font-semibold text-slate-300">
                Загружаем экран итогов…
              </div>
            }
          >
            <LazyDraftSummary
              draft={session.draft}
              mySide={session.identity?.side ?? 'RED'}
              isHost={session.isHost}
              isOnline={session.appMode === 'ONLINE'}
              isWatchSpectator={session.isWatchSpectator}
              spectatorCount={session.spectatorCount}
              watchUrl={session.lobby?.cloudLinks?.spectatorUrl ?? session.lobby?.tunnel?.watchUrl ?? session.lobby?.primaryLanWatchUrl}
              history={matchHistory}
              onSaveMatchHistory={handleSaveMatchHistory}
              onDeleteHistoryEntry={handleDeleteHistoryEntry}
              onUndo={() => void session.dispatchDraftAction({ type: 'UNDO' })}
              onSwapSlots={(side, fromSlotId, toSlotId) =>
                void session.dispatchDraftAction({ type: 'SWAP_SLOTS', side, fromSlotId, toSlotId })
              }
              onInspectBoard={() => setInspectBoardAfterFinish(true)}
              onReturnToLobby={() => void session.returnToLobby()}
            />
          </Suspense>
        </ErrorBoundary>
      ) : (
        <ErrorBoundary onError={session.reportClientError}>
          <DraftStage
            session={session}
            onOpenSettings={(tab?: unknown) => {
              setStudioInitialTab(typeof tab === 'string' ? (tab as StudioTab) : undefined);
              setStudioOpen(true);
            }}
            onOpenSummary={
              session.draft.status === 'FINISHED'
                ? () => setInspectBoardAfterFinish(false)
                : undefined
            }
          />
        </ErrorBoundary>
      )}

      {/* Вкладка / студия Настроек и Конструктора раундов (подгружается лениво только при открытии) */}
      {studioOpen && !session.isWatchSpectator && (
        <Suspense fallback={null}>
          <LazySettingsStudio
            open
            initialTab={studioInitialTab}
            cloudOnlineConfig={cloudOnlineConfig}
            onSaveCloudOnlineConfig={(cfg) => {
              setCloudOnlineConfig(cfg);
              persistAll({ cloudOnlineConfig: cfg });
            }}
            readOnly={isDrafting || (session.phase === 'LOBBY' && !session.isHost)}
            settings={studioActiveSettings}
            customPresets={customPresets}
            cardDatabase={cardDatabase}
            dbStats={dbStats}
            minGoldOvr={minGoldOvr}
            tierThresholds={tierThresholds}
            ovrThresholds={ovrThresholds}
            syncProgress={syncProgress}
            futDbConfig={futDbConfig}
            futDbSyncProgress={futDbSyncProgress}
            specialSyncProgress={specialSyncProgress}
            draftPack={studioActivePack}
            onChangeSettings={handleChangeStudioSettings}
            onChangePack={handleChangeDraftPack}
            onAddCustomPreset={handleAddCustomPreset}
            onDeleteCustomPreset={handleDeleteCustomPreset}
            onAddCustomCard={handleAddCustomCard}
            onChangeMinGoldOvr={handleChangeMinGoldOvr}
            onImportExternalDb={handleImportExternalDb}
            onApplyPromoPatch={handleApplyPromoPatch}
            onCreatePromoFromBase={handleCreatePromoFromBase}
            onFetchOpenUrlDb={handleFetchOpenUrlDb}
            onSyncFc27={session.isElectron ? handleSyncFc27 : undefined}
            onStopFc27Sync={session.isElectron ? handleStopFc27Sync : undefined}
            onSaveFutDbConfig={handleSaveFutDbConfig}
            onTestFutDbKey={session.isElectron ? handleTestFutDbKey : undefined}
            onSyncFutDb={session.isElectron ? handleSyncFutDb : undefined}
            onSyncSpecialCards={session.isElectron ? handleSyncSpecialCards : undefined}
            dbBundle={
              session.isElectron
                ? {
                    status: dbBundleStatus,
                    busy: dbBundleBusy,
                    error: dbBundleError,
                    notice: dbBundleNotice,
                    checkUpdate: handleCheckDbBundleUpdate,
                    rollback: handleRollbackDbBundle,
                  }
                : undefined
            }
            r2={session.isElectron ? { status: r2Status, busy: r2Busy, error: r2Error, sync: syncFutggR2Now } : undefined}
            onImportGgRatings={session.isElectron ? handleImportGgRatings : undefined}
            onStopSpecialCardsSync={session.isElectron ? () => { void window.electronBridge?.stopSpecialCardsSync(); } : undefined}
            onStopFutDbSync={session.isElectron ? handleStopFutDbSync : undefined}
            onResetFutDbProgress={session.isElectron ? handleResetFutDbProgress : undefined}
            onRecalculateTiers={handleRecalculateTiers}
            onResetExternalDb={handleResetExternalDb}
            onClose={() => setStudioOpen(false)}
            onReturnToLobby={
              isDrafting && session.isHost ? () => void session.returnToLobby() : undefined
            }
            returnButtonLabel={
              session.appMode === 'ONLINE' ? 'Вернуть комнату в лобби' : 'Выйти в стартовое меню'
            }
          />
        </Suspense>
      )}

      {/* Модальное окно Истории матчей (H2H) со стартового экрана и из Лобби */}
      {historyModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md"
          onClick={() => setHistoryModalOpen(false)}
        >
          <div
            className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-3xl border border-white/15 bg-[#0b1120]/95 shadow-2xl backdrop-blur-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="flex items-center justify-between border-b border-white/10 bg-white/[0.03] px-6 py-4">
              <div className="flex items-center gap-2.5">
                <History className="h-5 w-5 text-amber-300" />
                <h2 className="text-lg font-extrabold text-white">
                  История матчей и таблица H2H
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setHistoryModalOpen(false)}
                className="rounded-xl border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:bg-white/15"
                aria-label="Закрыть историю"
              >
                <X className="h-4 w-4" />
              </button>
            </header>
            <div className="flex-1 overflow-y-auto p-6">
              <Suspense fallback={null}>
                <LazyMatchHistoryPanel
                  history={matchHistory}
                  onDeleteEntry={handleDeleteHistoryEntry}
                />
              </Suspense>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
