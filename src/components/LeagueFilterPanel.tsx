import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Filter,
  Search,
  Sparkles,
  X,
} from 'lucide-react';
import {
  LEAGUE_FILTER_PRESETS,
  buildLeagueCatalog,
  buildLeagueFilterFromPreset,
  evaluateLeaguePool,
  formatLeaguePoolLabel,
  getMenLeagueIds,
  normalizeLeagueFilter,
  type LeagueCatalogEntry,
  type LeaguePoolEvaluation,
} from '@shared/engine/leagueFilter';
import { getCardChemistryType } from '@shared/engine/chemistryEngine';
import { isMarketEligibleCard } from '@shared/marketEligibility';
import { isForbiddenLegacyCard } from '@shared/validateCardsDb';
import {
  HARD_MIN_OVR,
  type DraftCard,
  type FormationId,
  type LeagueFilterConfig,
  type LeagueFilterPresetId,
  type PaceFilterConfig,
} from '@shared/types';

export interface LeagueFilterPanelProps {
  cards: readonly DraftCard[];
  value?: LeagueFilterConfig;
  paceFilter?: PaceFilterConfig;
  poolLabelOverride?: string;
  formationOrVeto?: FormationId | 'veto';
  excludeUntradeableCards?: boolean;
  readOnly?: boolean;
  compact?: boolean;
  onChange?: (next: LeagueFilterConfig, poolLabel: string) => void;
}

const numberFmt = new Intl.NumberFormat('ru-RU');

/**
 * Компактная панель выбора пула лиг с 4 готовыми пресетами, тумблером Кумиров (Icons),
 * поиском/мультиселектом лиг (с чёткой пометкой W для женских лиг) и живым индикатором пула.
 */
export function LeagueFilterPanel({
  cards,
  value,
  paceFilter,
  poolLabelOverride,
  formationOrVeto,
  excludeUntradeableCards = true,
  readOnly = false,
  compact = false,
  onChange,
}: LeagueFilterPanelProps) {
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');

  const filter = useMemo(() => normalizeLeagueFilter(value, cards), [cards, value]);

  const catalog = useMemo(
    () => buildLeagueCatalog(cards, excludeUntradeableCards),
    [cards, excludeUntradeableCards],
  );

  const totalIconsAvailable = useMemo(() => {
    let count = 0;
    for (const card of cards) {
      if (card.ovr < HARD_MIN_OVR || isForbiddenLegacyCard(card)) continue;
      if (!isMarketEligibleCard(card, excludeUntradeableCards)) continue;
      if (getCardChemistryType(card) === 'icon') count += 1;
    }
    return count;
  }, [cards, excludeUntradeableCards]);

  const evaluation: LeaguePoolEvaluation = useMemo(
    () =>
      evaluateLeaguePool(cards, filter, {
        formationOrVeto,
        excludeUntradeableCards,
        paceFilter,
      }),
    [cards, excludeUntradeableCards, filter, formationOrVeto, paceFilter],
  );

  const activePoolLabel = useMemo(
    () => poolLabelOverride || formatLeaguePoolLabel(filter, catalog),
    [catalog, filter, poolLabelOverride],
  );

  const selectedSet = useMemo(() => {
    if (filter.mode === 'all') {
      return new Set<number>(catalog.map((e) => e.leagueId));
    }
    return new Set<number>(filter.selectedLeagueIds);
  }, [catalog, filter.mode, filter.selectedLeagueIds]);

  const emit = (next: LeagueFilterConfig) => {
    if (readOnly || !onChange) return;
    onChange(next, formatLeaguePoolLabel(next, catalog));
  };

  const handleSelectPreset = (presetId: Exclude<LeagueFilterPresetId, 'custom'>) => {
    const next = buildLeagueFilterFromPreset(presetId, cards);
    emit(next);
  };

  const handleToggleIcons = () => {
    const nextIncludeIcons = !filter.includeIcons;
    const baseLeagueIds =
      filter.mode === 'all' ? catalog.map((e) => e.leagueId) : filter.selectedLeagueIds;
    emit({
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: baseLeagueIds,
      includeIcons: nextIncludeIcons,
    });
  };

  const handleToggleLeague = (leagueId: number) => {
    const nextSet = new Set<number>(
      filter.mode === 'all' ? catalog.map((e) => e.leagueId) : filter.selectedLeagueIds,
    );
    if (nextSet.has(leagueId)) {
      nextSet.delete(leagueId);
    } else {
      nextSet.add(leagueId);
    }
    emit({
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: Array.from(nextSet),
      includeIcons: filter.includeIcons,
    });
  };

  const handleSelectAllLeagues = () => {
    emit({
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: catalog.map((e) => e.leagueId),
      includeIcons: filter.includeIcons,
    });
  };

  const handleSelectMenLeagues = () => {
    emit({
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: getMenLeagueIds(cards),
      includeIcons: filter.includeIcons,
    });
  };

  const handleClearLeagues = () => {
    emit({
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: [],
      includeIcons: filter.includeIcons,
    });
  };

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return catalog;
    return catalog.filter(
      (entry) =>
        entry.name.toLowerCase().includes(q) ||
        entry.shortName.toLowerCase().includes(q) ||
        entry.slug.toLowerCase().includes(q) ||
        String(entry.leagueId) === q,
    );
  }, [catalog, searchQuery]);

  const menEntries = useMemo(
    () => filteredCatalog.filter((e) => !e.isWomen),
    [filteredCatalog],
  );
  const womenEntries = useMemo(
    () => filteredCatalog.filter((e) => e.isWomen),
    [filteredCatalog],
  );

  // Режим просмотра для гостя / наблюдателя
  if (readOnly) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 backdrop-blur-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-sky-300" />
            <h3 className="text-sm font-bold text-white">Пул лиг</h3>
          </div>
          <span className="rounded-lg border border-sky-400/40 bg-sky-500/15 px-2.5 py-1 text-xs font-extrabold text-sky-100">
            {activePoolLabel}
          </span>
        </div>
        <p className="mt-1.5 text-xs text-slate-400">
          Выбирается хостом до старта матча и применяется ко всем раундам и Ящику Пандоры.
        </p>
      </div>
    );
  }

  const statusTone =
    evaluation.status === 'insufficient'
      ? 'border-rose-500/50 bg-rose-500/15 text-rose-100'
      : evaluation.status === 'warning'
        ? 'border-amber-400/45 bg-amber-500/12 text-amber-100'
        : 'border-emerald-400/30 bg-emerald-500/10 text-emerald-100';

  const renderLeagueRow = (entry: LeagueCatalogEntry) => {
    const checked = selectedSet.has(entry.leagueId);
    return (
      <button
        key={entry.leagueId}
        type="button"
        onClick={() => handleToggleLeague(entry.leagueId)}
        className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-left text-xs transition ${
          checked
            ? entry.isWomen
              ? 'border-violet-400/55 bg-violet-500/18 text-white'
              : 'border-sky-400/55 bg-sky-500/18 text-white'
            : 'border-white/8 bg-slate-950/60 text-slate-300 hover:border-white/20 hover:bg-white/[0.06]'
        }`}
      >
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
              checked
                ? entry.isWomen
                  ? 'border-violet-300 bg-violet-500 text-white'
                  : 'border-sky-300 bg-sky-500 text-slate-950'
                : 'border-white/20 bg-slate-900'
            }`}
          >
            {checked && <Check className="h-3 w-3 stroke-[3]" />}
          </span>
          <span className="truncate font-semibold">{entry.name}</span>
          {entry.isWomen && (
            <span
              title="Женская лига"
              className="shrink-0 rounded border border-violet-400/45 bg-violet-500/20 px-1 py-0.2 text-[9px] font-black text-violet-200"
            >
              W
            </span>
          )}
          {entry.isTop5Men && (
            <span className="shrink-0 rounded border border-emerald-400/35 bg-emerald-500/15 px-1 text-[9px] font-extrabold text-emerald-200">
              ТОП-5
            </span>
          )}
        </div>
        <span className="shrink-0 font-mono text-[11px] font-bold text-slate-300">
          {entry.count}
        </span>
      </button>
    );
  };

  return (
    <section
      data-testid="league-filter-panel"
      className={`rounded-2xl border border-white/10 bg-white/[0.04] backdrop-blur-xl ${
        compact ? 'p-4' : 'p-5'
      }`}
    >
      {/* Заголовок + активная метка пула + тумблер Кумиров */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Filter className="h-4 w-4 shrink-0 text-sky-300" />
          <h3 className="text-sm font-bold text-white">Пул лиг</h3>
          <span className="truncate rounded-lg border border-white/12 bg-slate-950/75 px-2 py-0.5 text-[11px] font-bold text-sky-200">
            {activePoolLabel}
          </span>
        </div>

        {/* Тумблер Кумиры (Icons) */}
        <button
          type="button"
          role="switch"
          aria-checked={filter.includeIcons}
          onClick={handleToggleIcons}
          className={`inline-flex items-center gap-2 rounded-xl border px-3 py-1.5 text-xs font-extrabold transition ${
            filter.includeIcons
              ? 'border-amber-400/65 bg-amber-500/20 text-amber-100 shadow-[0_0_14px_-4px_rgba(251,191,36,0.45)]'
              : 'border-white/12 bg-slate-950/70 text-slate-400 hover:text-slate-200'
          }`}
        >
          <Sparkles className={`h-3.5 w-3.5 ${filter.includeIcons ? 'text-amber-300' : 'text-slate-500'}`} />
          <span>Кумиры (Icons)</span>
          <span className="font-mono text-[10px] opacity-80">({totalIconsAvailable})</span>
          <span
            className={`inline-flex h-4 w-7 items-center rounded-full p-0.5 transition ${
              filter.includeIcons ? 'bg-amber-400 justify-end' : 'bg-slate-700 justify-start'
            }`}
          >
            <span className="h-3 w-3 rounded-full bg-slate-950" />
          </span>
        </button>
      </div>

      {/* 4 быстрых пресета */}
      <div className="mt-3 flex flex-wrap gap-1.5">
        {LEAGUE_FILTER_PRESETS.map((preset) => {
          const active = filter.presetId === preset.id;
          return (
            <button
              key={preset.id}
              type="button"
              title={preset.description}
              onClick={() => handleSelectPreset(preset.id)}
              className={`rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
                active
                  ? 'border-sky-400/70 bg-sky-500/25 text-white shadow-[0_0_16px_-4px_rgba(56,189,248,0.45)]'
                  : 'border-white/10 bg-slate-950/65 text-slate-300 hover:border-white/20 hover:bg-white/10'
              }`}
            >
              {preset.shortLabel}
            </button>
          );
        })}

        <button
          type="button"
          onClick={() => setDrawerOpen((prev) => !prev)}
          className={`ml-auto inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-bold transition ${
            drawerOpen || filter.presetId === 'custom'
              ? 'border-emerald-400/50 bg-emerald-500/15 text-emerald-100'
              : 'border-white/10 bg-slate-950/65 text-slate-300 hover:bg-white/10'
          }`}
        >
          <span>
            Выбрать лиги ({selectedSet.size}/{catalog.length})
          </span>
          {drawerOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>

      {/* Живой индикатор пула + предупреждение о нехватке карт */}
      <div className={`mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs ${statusTone}`}>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-semibold draft-tabular">
          <span>
            Пул: <strong className="font-extrabold">{numberFmt.format(evaluation.totalCards)}</strong> карт
          </span>
          <span className="opacity-50">·</span>
          <span className="text-[11px] opacity-90">
            вкл. <strong>{evaluation.iconCards}</strong> Кумиров ·{' '}
            <strong>{evaluation.heroAndHofCards}</strong> Героев/HOF
          </span>
          <span className="opacity-50">·</span>
          <span className="text-[11px] opacity-85">
            ВРТ: {evaluation.gkUniqueCount} · ЦЗ: {evaluation.cbUniqueCount} · ЛЗ/ПЗ:{' '}
            {evaluation.lbUniqueCount}/{evaluation.rbUniqueCount}
          </span>
        </div>

        {evaluation.status !== 'ok' && evaluation.summaryMessage && (
          <div className="flex items-center gap-1.5 text-[11px] font-bold">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
            <span>{evaluation.summaryMessage}</span>
          </div>
        )}
      </div>

      {/* Раскрывающийся мультиселект лиг */}
      {drawerOpen && (
        <div className="mt-3 rounded-xl border border-white/10 bg-slate-950/80 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[180px] flex-1">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Поиск лиги..."
                className="w-full rounded-lg border border-white/12 bg-slate-900/90 py-1.5 pl-8 pr-7 text-xs text-white placeholder-slate-500 outline-none focus:border-sky-400/60"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                  aria-label="Очистить поиск"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleSelectAllLeagues}
              className="rounded-lg border border-white/12 bg-white/5 px-2.5 py-1.5 text-[11px] font-bold text-slate-200 transition hover:bg-white/10"
            >
              Выбрать все
            </button>
            <button
              type="button"
              onClick={handleSelectMenLeagues}
              className="rounded-lg border border-sky-400/35 bg-sky-500/10 px-2.5 py-1.5 text-[11px] font-bold text-sky-200 transition hover:bg-sky-500/20"
            >
              Только мужские
            </button>
            <button
              type="button"
              onClick={handleClearLeagues}
              className="rounded-lg border border-rose-400/35 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-bold text-rose-200 transition hover:bg-rose-500/20"
            >
              Снять все
            </button>
          </div>

          <div className="mt-2.5 max-h-56 space-y-2.5 overflow-y-auto pr-1">
            {menEntries.length > 0 && (
              <div>
                <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  Мужские лиги ({menEntries.length}) · Герои и Hall of FUT включаются автоматически
                </p>
                <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {menEntries.map(renderLeagueRow)}
                </div>
              </div>
            )}

            {womenEntries.length > 0 && (
              <div>
                <p className="mb-1.5 text-[10px] font-bold uppercase tracking-wider text-violet-300/85">
                  Женские лиги · W ({womenEntries.length})
                </p>
                <div className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                  {womenEntries.map(renderLeagueRow)}
                </div>
              </div>
            )}

            {filteredCatalog.length === 0 && (
              <p className="py-4 text-center text-xs text-slate-500">
                По запросу «{searchQuery}» лиг не найдено.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
