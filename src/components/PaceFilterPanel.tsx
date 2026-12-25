import { useMemo, useState } from 'react';
import { AlertTriangle, ChevronDown, ChevronUp, Gauge, RotateCcw } from 'lucide-react';
import {
  evaluateLeaguePool,
  filterCardsByLeagueConfig,
  normalizeLeagueFilter,
} from '@shared/engine/leagueFilter';
import {
  PACE_FILTER_MAX,
  PACE_FILTER_MIN,
  PACE_FILTER_QUICK_PRESETS,
  filterCardsByPace,
  formatPaceFilterBadge,
  getEffectiveMinPaceForRound,
  isGoalkeeperCard,
  isPaceFilterActive,
  normalizePaceFilter,
  normalizePaceValue,
} from '@shared/engine/paceFilter';
import { FORMATIONS } from '@shared/formations';
import { isMarketEligibleCard } from '@shared/marketEligibility';
import { isForbiddenLegacyCard } from '@shared/validateCardsDb';
import {
  HARD_MIN_OVR,
  type DraftCard,
  type FormationId,
  type LeagueFilterConfig,
  type PaceFilterConfig,
} from '@shared/types';

export interface PaceFilterPanelProps {
  cards: readonly DraftCard[];
  value?: PaceFilterConfig;
  paceLabelOverride?: string;
  leagueFilter?: LeagueFilterConfig;
  formationOrVeto?: FormationId | 'veto';
  excludeUntradeableCards?: boolean;
  readOnly?: boolean;
  compact?: boolean;
  onChange?: (next: PaceFilterConfig, paceLabel: string | undefined) => void;
}

const DEFAULT_ROUND_LABELS = ['Р1 Защита', 'Р2 Фланги', 'Р3 Центр', 'Р4 Атака', 'Р5 Нападение'];
const numberFmt = new Intl.NumberFormat('ru-RU');

/**
 * Компактная секция фильтрации полевых игроков по минимальной скорости (PAC).
 * Никогда не отсеивает вратарей (GK). Поддерживает быстрые пресеты, точный ввод (ползунок + числовое поле)
 * и сворачиваемую настройку отдельных порогов по раундам (Р1..Р4/Р5).
 */
export function PaceFilterPanel({
  cards,
  value,
  paceLabelOverride,
  leagueFilter,
  formationOrVeto,
  excludeUntradeableCards = true,
  readOnly = false,
  compact = false,
  onChange,
}: PaceFilterPanelProps) {
  const [perRoundOpen, setPerRoundOpen] = useState(false);

  const paceFilter = useMemo(() => normalizePaceFilter(value), [value]);
  const normalizedLeague = useMemo(
    () => normalizeLeagueFilter(leagueFilter, cards),
    [cards, leagueFilter],
  );

  const roundDefs = useMemo(() => {
    if (formationOrVeto && formationOrVeto !== 'veto' && formationOrVeto in FORMATIONS) {
      return FORMATIONS[formationOrVeto].rounds.map((r, idx) => ({
        index: idx,
        label: `Р${r.roundNumber} · ${Array.from(new Set(r.positions)).join('/')}`,
        positions: r.positions,
      }));
    }
    return DEFAULT_ROUND_LABELS.slice(0, 4).map((label, idx) => ({
      index: idx,
      label,
      positions: null as readonly string[] | null,
    }));
  }, [formationOrVeto]);

  const activePaceLabel = useMemo(() => {
    const computed = formatPaceFilterBadge(paceFilter, undefined, roundDefs.length);
    return paceLabelOverride ?? computed ?? null;
  }, [paceFilter, paceLabelOverride, roundDefs.length]);

  const leagueScopedMarketCards = useMemo(() => {
    const eligible = cards.filter(
      (c) =>
        c.ovr >= HARD_MIN_OVR &&
        !isForbiddenLegacyCard(c) &&
        isMarketEligibleCard(c, excludeUntradeableCards),
    );
    return filterCardsByLeagueConfig(eligible, normalizedLeague);
  }, [cards, excludeUntradeableCards, normalizedLeague]);

  const globalFilteredStats = useMemo(() => {
    const passed = filterCardsByPace(leagueScopedMarketCards, paceFilter.minPace);
    let outfield = 0;
    let gks = 0;
    for (const card of passed) {
      if (isGoalkeeperCard(card)) gks += 1;
      else outfield += 1;
    }
    return { total: passed.length, outfield, gks };
  }, [leagueScopedMarketCards, paceFilter.minPace]);

  const evaluation = useMemo(
    () =>
      evaluateLeaguePool(cards, normalizedLeague, {
        formationOrVeto,
        excludeUntradeableCards,
        paceFilter,
      }),
    [cards, excludeUntradeableCards, formationOrVeto, normalizedLeague, paceFilter],
  );

  const paceWarnings = useMemo(
    () => evaluation.issues.filter((msg) => msg.includes('PAC')),
    [evaluation.issues],
  );

  const hasPerRoundOverrides = Boolean(
    paceFilter.perRoundMinPace && Object.keys(paceFilter.perRoundMinPace).length > 0,
  );

  const emit = (next: PaceFilterConfig) => {
    if (readOnly || !onChange) return;
    const normalized = normalizePaceFilter(next);
    const label = formatPaceFilterBadge(normalized, undefined, roundDefs.length) ?? undefined;
    onChange(normalized, label);
  };

  const handleGlobalPaceChange = (nextMinPace: number | null) => {
    emit({
      minPace: nextMinPace,
      ...(paceFilter.perRoundMinPace ? { perRoundMinPace: { ...paceFilter.perRoundMinPace } } : {}),
    });
  };

  const handleRoundOverrideChange = (roundIndex: number, nextVal: number | null | undefined) => {
    const nextOverrides: Partial<Record<number, number | null>> = {
      ...(paceFilter.perRoundMinPace ?? {}),
    };
    if (nextVal === undefined) {
      delete nextOverrides[roundIndex];
    } else {
      nextOverrides[roundIndex] = nextVal;
    }
    emit({
      minPace: paceFilter.minPace,
      perRoundMinPace: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
    });
  };

  const handleResetPerRound = () => {
    emit({ minPace: paceFilter.minPace });
  };

  // Режим просмотра для гостя / наблюдателя
  if (readOnly) {
    if (!activePaceLabel) {
      return null;
    }
    return (
      <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 backdrop-blur-xl">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Gauge className="h-4 w-4 text-emerald-300" />
            <h3 className="text-sm font-bold text-white">Мин. скорость (PAC)</h3>
            <span className="rounded border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
              не влияет на ВРТ
            </span>
          </div>
          <span className="rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-1 text-xs font-extrabold text-emerald-100">
            {activePaceLabel}
          </span>
        </div>
      </div>
    );
  }

  const sliderGlobalVal = paceFilter.minPace ?? 75;

  return (
    <section
      className={`rounded-2xl border border-white/10 bg-white/[0.04] backdrop-blur-xl ${
        compact ? 'p-3.5' : 'p-4'
      }`}
    >
      {/* Шапка */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Gauge className="h-4 w-4 text-emerald-300" />
          <h3 className="text-sm font-bold text-white">Мин. скорость (PAC)</h3>
          <span className="rounded-md border border-white/10 bg-white/[0.05] px-1.5 py-0.5 text-[10px] font-semibold text-slate-400">
            не влияет на ВРТ
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <span
            className={`rounded-lg border px-2 py-0.5 font-extrabold ${
              isPaceFilterActive(paceFilter)
                ? 'border-emerald-400/45 bg-emerald-500/15 text-emerald-100'
                : 'border-white/10 bg-white/[0.04] text-slate-400'
            }`}
          >
            {activePaceLabel ?? 'Выкл'}
          </span>
          <span className="rounded-lg border border-white/10 bg-slate-950/60 px-2 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
            {numberFmt.format(globalFilteredStats.outfield)} пол. + {numberFmt.format(globalFilteredStats.gks)} ВРТ
          </span>
        </div>
      </div>

      {/* Быстрые чипы + синхронизированная пара ползунок + числовое поле */}
      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => handleGlobalPaceChange(null)}
            className={`rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
              paceFilter.minPace === null
                ? 'border-emerald-400/70 bg-emerald-500/25 text-white'
                : 'border-white/10 bg-slate-950/60 text-slate-300 hover:border-white/25 hover:text-white'
            }`}
          >
            Выкл
          </button>
          {PACE_FILTER_QUICK_PRESETS.map((preset) => {
            const active = paceFilter.minPace === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => handleGlobalPaceChange(preset)}
                className={`rounded-lg border px-2.5 py-1 font-mono text-xs font-bold transition ${
                  active
                    ? 'border-emerald-400/70 bg-emerald-500/25 text-white shadow-[0_0_12px_-4px_rgba(16,185,129,0.75)]'
                    : 'border-white/10 bg-slate-950/60 text-slate-300 hover:border-white/25 hover:text-white'
                }`}
              >
                {preset}+
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <input
            type="range"
            aria-label="Минимальная скорость PAC (ползунок)"
            min={50}
            max={95}
            step={1}
            value={Math.min(95, Math.max(50, sliderGlobalVal))}
            onChange={(e) => handleGlobalPaceChange(normalizePaceValue(e.target.value))}
            className="h-1.5 w-24 cursor-pointer accent-emerald-400 sm:w-28"
          />
          <input
            type="number"
            aria-label="Минимальная скорость PAC (число)"
            min={PACE_FILTER_MIN}
            max={PACE_FILTER_MAX}
            placeholder="—"
            value={paceFilter.minPace ?? ''}
            onChange={(e) => {
              const raw = e.target.value.trim();
              if (!raw) {
                handleGlobalPaceChange(null);
              } else {
                handleGlobalPaceChange(normalizePaceValue(raw));
              }
            }}
            className="w-14 rounded-lg border border-white/15 bg-slate-950/80 px-2 py-1 text-center font-mono text-xs font-bold text-white outline-none focus:border-emerald-400"
          />

          <button
            type="button"
            onClick={() => setPerRoundOpen((open) => !open)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
              perRoundOpen || hasPerRoundOverrides
                ? 'border-sky-400/45 bg-sky-500/15 text-sky-100'
                : 'border-white/10 bg-slate-950/60 text-slate-300 hover:border-white/25 hover:text-white'
            }`}
          >
            <span>По раундам</span>
            {hasPerRoundOverrides && (
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" aria-hidden="true" />
            )}
            {perRoundOpen ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      {/* Сворачиваемый аккордеон: настройка скорости по раундам */}
      {perRoundOpen && (
        <div className="mt-3 space-y-2 rounded-xl border border-white/10 bg-slate-950/65 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            <span>
              Переопределение для отдельных раундов (по умолчанию наследует общий порог:{' '}
              <strong className="text-slate-200">
                {paceFilter.minPace !== null ? `${paceFilter.minPace}+` : 'Выкл'}
              </strong>
              ).
            </span>
            {hasPerRoundOverrides && (
              <button
                type="button"
                onClick={handleResetPerRound}
                className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] font-bold text-slate-200 hover:bg-white/10"
              >
                <RotateCcw className="h-3 w-3" />
                Сбросить к общему
              </button>
            )}
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            {roundDefs.map((round) => {
              const hasOverride = Boolean(
                paceFilter.perRoundMinPace &&
                  Object.prototype.hasOwnProperty.call(paceFilter.perRoundMinPace, round.index),
              );
              const effPace = getEffectiveMinPaceForRound(paceFilter, round.index);
              const roundCount = round.positions
                ? filterCardsByPace(leagueScopedMarketCards, effPace).filter((c) =>
                    c.positions.some((p) => round.positions!.includes(p)),
                  ).length
                : null;

              return (
                <div
                  key={round.index}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-xs ${
                    hasOverride
                      ? 'border-emerald-400/35 bg-emerald-500/[0.08]'
                      : 'border-white/8 bg-white/[0.02]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="font-bold text-slate-100">{round.label}</span>
                      {hasOverride ? (
                        <button
                          type="button"
                          onClick={() => handleRoundOverrideChange(round.index, undefined)}
                          title="Вернуть общее значение"
                          className="rounded border border-white/15 bg-white/5 px-1 py-0.2 text-[9px] font-semibold text-slate-300 hover:bg-white/15"
                        >
                          Общий
                        </button>
                      ) : (
                        <span className="text-[10px] text-slate-500">(общий)</span>
                      )}
                    </div>
                    {roundCount !== null && (
                      <p className="mt-0.5 font-mono text-[10px] text-slate-400">
                        {numberFmt.format(roundCount)} карт в пуле
                      </p>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleRoundOverrideChange(round.index, null)}
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-bold transition ${
                        effPace === null
                          ? 'border-emerald-400/60 bg-emerald-500/20 text-white'
                          : 'border-white/10 bg-slate-900 text-slate-400 hover:text-white'
                      }`}
                    >
                      Выкл
                    </button>
                    <input
                      type="range"
                      aria-label={`PAC для ${round.label} (ползунок)`}
                      min={50}
                      max={95}
                      step={1}
                      value={Math.min(95, Math.max(50, effPace ?? 75))}
                      onChange={(e) =>
                        handleRoundOverrideChange(round.index, normalizePaceValue(e.target.value))
                      }
                      className="h-1.5 w-16 cursor-pointer accent-emerald-400"
                    />
                    <input
                      type="number"
                      aria-label={`PAC для ${round.label} (число)`}
                      min={PACE_FILTER_MIN}
                      max={PACE_FILTER_MAX}
                      placeholder="—"
                      value={effPace ?? ''}
                      onChange={(e) => {
                        const raw = e.target.value.trim();
                        if (!raw) {
                          handleRoundOverrideChange(round.index, null);
                        } else {
                          handleRoundOverrideChange(round.index, normalizePaceValue(raw));
                        }
                      }}
                      className="w-12 rounded-md border border-white/15 bg-slate-950/90 px-1.5 py-0.5 text-center font-mono text-[11px] font-bold text-white outline-none focus:border-emerald-400"
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Предупреждение о дефиците карт при высоком пороге скорости */}
      {paceWarnings.length > 0 && (
        <div className="mt-2.5 flex items-start gap-2 rounded-xl border border-amber-400/45 bg-amber-500/12 px-3 py-2 text-[11px] text-amber-100">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />
          <span>{paceWarnings[0]}</span>
        </div>
      )}
    </section>
  );
}
