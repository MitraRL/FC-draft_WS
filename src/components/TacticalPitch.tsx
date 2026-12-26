import { averageGg } from '@shared/engine/averageGg';
import { isCardInSlotPosition } from '@shared/engine/chemistryEngine';
import { getSummaryPitchLayout, getSummaryPitchMaxWidthRatio } from '@shared/formations';
import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import { ArrowLeftRight, Clock, Coins, Sparkles, Video } from 'lucide-react';
import { getMaxPickCost } from '@shared/engine/draftEngine';
import type {
  CardChemistryBreakdown,
  ChemLinkType,
  DraftCard,
  FormationPreset,
  PlayerDraftState,
  PlayerSide,
} from '@shared/types';
import { FutCard } from './FutCard';

function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

function formatCompactCoins(coins: number): string {
  if (coins >= 1_000_000) {
    return `${(coins / 1_000_000).toFixed(2)}M`;
  }
  if (coins >= 1_000) {
    return `${Math.round(coins / 1_000)}K`;
  }
  return String(coins);
}

/**
 * Аккуратный мини-силуэт FUT-щита для пустого слота на поле (вместо «?» и пунктирных коробок).
 */
function EmptyPositionShield({
  label,
  isRed,
  isRoundSlot,
  matchesHoveredPos,
  standard,
}: {
  label: string;
  isRed: boolean;
  isRoundSlot: boolean;
  matchesHoveredPos: boolean;
  standard?: boolean;
}) {
  const strokeColor = matchesHoveredPos
    ? '#34d399'
    : isRoundSlot
      ? isRed
        ? 'rgba(251, 113, 133, 0.72)'
        : 'rgba(56, 189, 248, 0.72)'
      : 'rgba(255, 255, 255, 0.22)';

  const fillColor = matchesHoveredPos
    ? 'rgba(16, 185, 129, 0.22)'
    : isRoundSlot
      ? isRed
        ? 'rgba(244, 63, 94, 0.14)'
        : 'rgba(56, 189, 248, 0.14)'
      : 'rgba(8, 12, 22, 0.62)';

  const textColor = matchesHoveredPos
    ? 'text-emerald-200'
    : isRoundSlot
      ? isRed
        ? 'text-rose-200'
        : 'text-sky-200'
      : 'text-slate-300/85';

  return (
    <div
      className={`draft-empty-shield ${standard ? 'draft-empty-shield--standard' : ''} ${
        matchesHoveredPos
          ? 'scale-110 drop-shadow-[0_0_12px_rgba(52,211,153,0.6)]'
          : isRoundSlot
            ? isRed
              ? 'drop-shadow-[0_0_8px_rgba(244,63,94,0.28)]'
              : 'drop-shadow-[0_0_8px_rgba(56,189,248,0.28)]'
            : ''
      }`}
    >
      <svg
        viewBox="0 0 80 100"
        className="pointer-events-none absolute inset-0 h-full w-full"
        aria-hidden="true"
      >
        <path
          d="M12 10 Q40 2 68 10 L74 22 L70 72 Q56 89 40 96 Q24 89 10 72 L6 22 Z"
          fill={fillColor}
          stroke={strokeColor}
          strokeWidth={matchesHoveredPos ? '3' : isRoundSlot ? '2.4' : '1.8'}
        />
        <path
          d="M16 15 Q40 8 64 15 L69 24 L65 69 Q53 84 40 90 Q27 84 15 69 L11 24 Z"
          fill="none"
          stroke={strokeColor}
          strokeOpacity="0.28"
          strokeWidth="1"
        />
      </svg>
      <div className={`relative z-10 flex flex-col items-center justify-center leading-none ${textColor}`}>
        <span className="text-[11px] font-black tracking-wide sm:text-xs xl:text-sm">{label}</span>
        {isRoundSlot && (
          <span className="mt-0.5 text-[7px] font-extrabold uppercase tracking-wider opacity-85 sm:text-[8px]">
            Раунд
          </span>
        )}
      </div>
    </div>
  );
}

export interface PitchCardHoverPayload {
  card: DraftCard;
  chemistry: 0 | 1 | 2 | 3;
  inPosition: boolean;
  slotLabel: string;
  anchor: { x: number; y: number };
}

export interface SummaryPitchHeaderMeta {
  spentBudget: number;
  startingBudget: number;
  remainingBudget: number;
  totalCoinPrice: number;
  averageOvr: number;
  usedPandora: boolean;
  isStageWinner: boolean;
  leadsGg: boolean;
}

export interface TacticalPitchProps {
  side: PlayerSide;
  player: PlayerDraftState;
  formation: FormationPreset;
  currentRoundSlotIds: readonly string[];
  isPaused?: boolean;
  isActiveTurn: boolean;
  isMySide: boolean;
  /** 'summary' / 'standard' используется в DraftSummary; 'broadcast' — полновысотное мини-поле в 3-колоночном DraftStage */
  layout?: 'standard' | 'summary' | 'broadcast';
  /** Показывать слот OBS-вебки в тех же координатах, что в DraftStage (только для layout="summary") */
  showObsWebcam?: boolean;
  /** Объединённая сводка метрик команды для компактной шапки на экране итогов */
  summaryMeta?: SummaryPitchHeaderMeta;
  /** Карта линков при наведении на кандидата на доске (cardId -> типы линков) */
  highlightedLinks: ReadonlyMap<string, ChemLinkType[]>;
  /** Карта под курсором (для подсветки подходящих пустых слотов текущего раунда) */
  hoveredCard: DraftCard | null;
  /** Проекция дельты химии при наведении для отображения прямо в HUD */
  previewChemDelta?: number | null;
  /** Коллбэки наведения на мини-карточку на поле для открытия крупного превью со статами */
  onPitchCardHover?: (payload: PitchCardHoverPayload) => void;
  onPitchCardLeave?: (cardId: string) => void;
  /** Разрешена ли ручная перестановка двух слотов на поле кликом (клик по одной -> клик по второй) */
  canSwapSlots?: boolean;
  onSwapSlots?: (fromSlotId: string, toSlotId: string) => void;
}

/**
 * Тактическое футбольное поле игрока с 11 позициями схемы, ромбами личной химии (0–3),
 * выделенным слотом 12-го игрока (Ящик Пандоры / скамейка ради макс. химии) и HUD.
 */
export function TacticalPitch({
  side,
  player,
  formation,
  currentRoundSlotIds,
  isPaused,
  isActiveTurn,
  isMySide,
  layout = 'standard',
  showObsWebcam = false,
  summaryMeta,
  highlightedLinks,
  hoveredCard,
  previewChemDelta,
  onPitchCardHover,
  onPitchCardLeave,
  canSwapSlots = false,
  onSwapSlots,
}: TacticalPitchProps) {
  const [selectedSwapSlotId, setSelectedSwapSlotId] = useState<string | null>(null);

  useEffect(() => {
    if (!canSwapSlots) {
      setSelectedSwapSlotId(null);
    }
  }, [canSwapSlots, formation.id]);

  useEffect(() => {
    if (!selectedSwapSlotId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSelectedSwapSlotId(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedSwapSlotId]);

  const handleSlotSwapClick = (slotId: string, hasCard: boolean) => {
    if (!canSwapSlots || !onSwapSlots) return;
    if (!selectedSwapSlotId) {
      if (!hasCard) return;
      setSelectedSwapSlotId(slotId);
      return;
    }
    if (selectedSwapSlotId === slotId) {
      setSelectedSwapSlotId(null);
      return;
    }
    onSwapSlots(selectedSwapSlotId, slotId);
    setSelectedSwapSlotId(null);
  };

  const isRed = side === 'RED';
  const lowTime = player.timeRemainingMs > 0 && player.timeRemainingMs < 60_000;
  const timeExpired = player.timeRemainingMs <= 0;
  const maxPickCost = layout === 'broadcast' ? 0 : getMaxPickCost(player, formation);

  const summaryLayout = useMemo(() => getSummaryPitchLayout(formation), [formation]);

  const benchedCard = player.optimalSquad.benchedCard;
  const showingBest11Of12 = Boolean(
    !player.manualSlotArrangement && player.pandoraCard && benchedCard,
  );

  // Индексируем сыгранность строго по slotId (фактическому слоту на поле), а не только по cardId
  const chemBySlotId = useMemo(() => {
    const map = new Map<string, CardChemistryBreakdown>();
    for (const entry of player.optimalSquad.chemistry.cards) {
      map.set(entry.slotId, entry);
    }
    return map;
  }, [player.optimalSquad.chemistry.cards]);

  const pitchAssignments = useMemo(() => {
    if (player.optimalSquad.startingAssignments.length === formation.slots.length) {
      return player.optimalSquad.startingAssignments;
    }
    return formation.slots.map((slot) => ({
      slot,
      card: player.slots[slot.slotId] ?? null,
    }));
  }, [formation.slots, player.optimalSquad.startingAssignments, player.slots]);

  const filledSlotCount = useMemo(
    () => pitchAssignments.filter((item) => Boolean(item.card)).length,
    [pitchAssignments],
  );

  const sideSlotCard = player.manualSlotArrangement
    ? (player.benchedCard ?? benchedCard ?? null)
    : showingBest11Of12
      ? benchedCard
      : player.pandoraCard;
  const pandoraInStartingXi = Boolean(
    player.pandoraCard &&
      sideSlotCard &&
      sideSlotCard.id !== player.pandoraCard.id,
  );

  const gg = averageGg(player.optimalSquad.startingAssignments);
  const chemTotal = player.optimalSquad.totalChemistry;
  const chemColor =
    chemTotal >= 28 ? 'text-emerald-300' : chemTotal >= 18 ? 'text-sky-300' : 'text-amber-300';

  const pitchSvgMarkings = (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="pointer-events-none absolute inset-0 h-full w-full opacity-[0.22]"
      aria-hidden="true"
    >
      <rect x="4" y="3" width="92" height="94" fill="none" stroke="#6ee7b7" strokeWidth="0.55" />
      <line x1="4" y1="50" x2="96" y2="50" stroke="#6ee7b7" strokeWidth="0.45" />
      <circle cx="50" cy="50" r="10.5" fill="none" stroke="#6ee7b7" strokeWidth="0.45" />
      <circle cx="50" cy="50" r="0.8" fill="#6ee7b7" />
      <rect x="25" y="3" width="50" height="14" fill="none" stroke="#6ee7b7" strokeWidth="0.45" />
      <rect x="37" y="3" width="26" height="5.5" fill="none" stroke="#6ee7b7" strokeWidth="0.4" />
      <rect x="25" y="83" width="50" height="14" fill="none" stroke="#6ee7b7" strokeWidth="0.45" />
      <rect x="37" y="91.5" width="26" height="5.5" fill="none" stroke="#6ee7b7" strokeWidth="0.4" />
    </svg>
  );

  // ==================== РЕЖИМ BROADCAST (DraftStage 3-column) ====================
  if (layout === 'broadcast') {
    const avgOvr = player.optimalSquad.chemistry.averageOvr;
    return (
      <div className="draft-pitch-canvas">
        {pitchSvgMarkings}

        {/* Верхний левый бейдж прогресса состава и схемы */}
        <div className="pointer-events-none absolute left-2 top-2 z-20 flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#080c16]/80 px-2 py-1 text-[10px] font-bold text-slate-200 backdrop-blur-md draft-tabular">
          <span className={isRed ? 'text-rose-300' : 'text-sky-300'}>{formation.name}</span>
          <span className="text-slate-600">·</span>
          <span>
            {filledSlotCount}/{formation.slots.length}
          </span>
          <span className="text-slate-600">·</span>
          <span>
            OVR <strong className="text-amber-300">{avgOvr ? avgOvr.toFixed(1) : '—'}</strong>
          </span>
          {gg !== null && (
            <>
              <span className="text-slate-600">·</span>
              <span>
                GG <strong className="text-amber-200">{gg.toFixed(1)}</strong>
              </span>
            </>
          )}
        </div>

        {/* Подсказка режима ручной перестановки слотов */}
        {selectedSwapSlotId && (
          <div className="pointer-events-none absolute right-2 top-2 z-30 inline-flex items-center gap-1 rounded-lg border border-amber-400/60 bg-amber-500/20 px-2 py-0.5 text-[10px] font-extrabold text-amber-100 shadow-lg backdrop-blur-md">
            <ArrowLeftRight className="h-3 w-3 text-amber-300" />
            <span>Выберите слот для обмена</span>
          </div>
        )}

        {/* 11 позиционных слотов (плотное вертикальное распределение линий без пустой зелени) */}
        {pitchAssignments.map(({ slot, card }) => {
          const isRoundSlot = currentRoundSlotIds.includes(slot.slotId);
          const matchesHoveredPos = Boolean(
            !card &&
              hoveredCard &&
              isRoundSlot &&
              isCardInSlotPosition(hoveredCard, slot.position),
          );
          const chemEntry = card ? chemBySlotId.get(slot.slotId) : undefined;
          const links = card ? highlightedLinks.get(card.id) : undefined;
          const inPosVal = card ? isCardInSlotPosition(card, slot.position) : true;
          const chemVal = inPosVal ? (chemEntry?.chemistry ?? 0) : 0;
          const isSwapSource = selectedSwapSlotId === slot.slotId;
          const isSwapTargetCandidate = Boolean(selectedSwapSlotId && selectedSwapSlotId !== slot.slotId);

          // Уплотняем вертикальные разрывы (15..89% -> 13..87%), сохраняя чистый зазор между CB и GK
          const broadcastY = 13 + ((slot.y - 15) / (89 - 15)) * 74;

          return (
            <div
              key={slot.slotId}
              data-pitch-slot={slot.slotId}
              data-slot-pos={slot.position}
              style={{
                left: `${slot.x}%`,
                top: `${broadcastY}%`,
              }}
              className={`absolute -translate-x-1/2 -translate-y-1/2 ${
                card ? 'fc-pitch-slot-filled z-10' : 'z-[5]'
              } ${isSwapTargetCandidate ? 'cursor-pointer rounded-xl ring-1 ring-amber-300/60' : ''}`}
              onClick={!card && isSwapTargetCandidate ? () => handleSlotSwapClick(slot.slotId, false) : undefined}
            >
              {card ? (
                <FutCard
                  card={card}
                  size="pitch"
                  chemistry={chemVal}
                  inPosition={inPosVal}
                  highlightLinks={links}
                  isSwapSelected={isSwapSource}
                  onClick={canSwapSlots && onSwapSlots ? () => handleSlotSwapClick(slot.slotId, true) : undefined}
                  onMouseEnter={(e) =>
                    onPitchCardHover?.({
                      card,
                      chemistry: chemVal,
                      inPosition: inPosVal,
                      slotLabel: slot.label,
                      anchor: { x: e.clientX, y: e.clientY },
                    })
                  }
                  onMouseLeave={() => onPitchCardLeave?.(card.id)}
                />
              ) : (
                <EmptyPositionShield
                  label={slot.label}
                  isRed={isRed}
                  isRoundSlot={isRoundSlot}
                  matchesHoveredPos={matchesHoveredPos}
                />
              )}
            </div>
          );
        })}

        {/* Встроенный слот 12-го игрока (Пандора / запас) в правом нижнем углу поля */}
        {sideSlotCard && (
          <div
            className={`draft-pitch-bench-card absolute bottom-1.5 right-1.5 z-20 flex flex-col items-center rounded-xl border bg-[#080c16]/88 p-1.5 shadow-lg backdrop-blur-md ${
              selectedSwapSlotId === 'BENCH'
                ? 'border-amber-300 ring-2 ring-amber-400/70'
                : 'border-amber-400/35'
            }`}
          >
            <span className="mb-0.5 inline-flex items-center gap-0.5 text-[8px] font-black uppercase tracking-wider text-amber-300">
              <Sparkles className="h-2.5 w-2.5" />
              {showingBest11Of12 || player.manualSlotArrangement
                ? (pandoraInStartingXi ? 'Запас' : '12-й')
                : 'Пандора'}
            </span>
            <FutCard
              card={sideSlotCard}
              size="pitch"
              chemistry={undefined}
              inPosition
              isSwapSelected={selectedSwapSlotId === 'BENCH'}
              onClick={canSwapSlots && onSwapSlots ? () => handleSlotSwapClick('BENCH', true) : undefined}
              highlightLinks={highlightedLinks.get(sideSlotCard.id)}
              onMouseEnter={(e) =>
                onPitchCardHover?.({
                  card: sideSlotCard,
                  chemistry: 0,
                  inPosition: true,
                  slotLabel: pandoraInStartingXi ? 'Запас (12-й)' : 'Ящик Пандоры (12-й)',
                  anchor: { x: e.clientX, y: e.clientY },
                })
              }
              onMouseLeave={() => onPitchCardLeave?.(sideSlotCard.id)}
            />
          </div>
        )}
      </div>
    );
  }

  // ==================== РЕЖИМ ИТОГОВ (DraftSummary / standard) ====================
  const startingBudget = summaryMeta?.startingBudget ?? (player.startingBudget || 100);
  const remainingBudget = summaryMeta?.remainingBudget ?? player.budget;
  const spentBudget = summaryMeta?.spentBudget ?? Math.max(0, startingBudget - remainingBudget);
  const avgOvr = summaryMeta?.averageOvr ?? player.optimalSquad.chemistry.averageOvr;
  const usedPandora = summaryMeta?.usedPandora ?? player.pandoraUsed;
  const isStageWinner = Boolean(summaryMeta?.isStageWinner);
  const leadsGg = Boolean(summaryMeta?.leadsGg);
  const totalCoinPrice = useMemo(() => {
    if (summaryMeta) {
      return summaryMeta.totalCoinPrice;
    }
    const startingSum = player.optimalSquad.startingAssignments.reduce(
      (sum, item) => sum + (item.card?.coinPrice ?? 0),
      0,
    );
    return startingSum + (player.optimalSquad.benchedCard?.coinPrice ?? 0);
  }, [player.optimalSquad.benchedCard?.coinPrice, player.optimalSquad.startingAssignments, summaryMeta]);

  const cardThemeClass = isStageWinner
    ? 'summary-team-card--winner'
    : isRed
      ? 'summary-team-card--red'
      : 'summary-team-card--blue';

  const pitchCanvasStyle = {
    '--summary-row-step': summaryLayout.rowStep,
    '--summary-max-cols': summaryLayout.maxCols,
    '--summary-max-cqw': getSummaryPitchMaxWidthRatio(summaryLayout.maxCols),
  } as CSSProperties;

  const teamHeader = (
    <div
      className={`summary-team-header ${
        showObsWebcam ? 'summary-team-header--beside-webcam' : ''
      }`}
    >
      <div className="summary-team-header__top">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              isRed
                ? 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.9)]'
                : 'bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.9)]'
            }`}
          />
          <h2 className="truncate text-sm font-extrabold text-white">{player.name}</h2>
          <span className="shrink-0 rounded-md border border-white/12 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-bold text-slate-200">
            {formation.name}
          </span>
          {isMySide && (
            <span className="shrink-0 rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-slate-200">
              Вы
            </span>
          )}
          <span className="hidden shrink-0 text-[10px] font-medium text-slate-400 sm:inline">
            {usedPandora ? '11 из 12 (Пандора)' : `${filledSlotCount}/${formation.slots.length}`}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {isActiveTurn && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-black uppercase ${
                isRed ? 'bg-rose-500/30 text-rose-200' : 'bg-sky-500/30 text-sky-200'
              }`}
            >
              Ход
            </span>
          )}
          {isStageWinner && (
            <span className="inline-flex items-center gap-1 rounded-md border border-amber-300/70 bg-amber-400/25 px-2 py-0.5 text-[10px] font-black uppercase tracking-wide text-amber-100">
              <Sparkles className="h-3 w-3 shrink-0 text-amber-300" />
              <span className="truncate">+7 PTS НА СЛЕДУЮЩУЮ СТАДИЮ</span>
            </span>
          )}
        </div>
      </div>

      {/* Раздельные пилюли метрик без слипания OVR и Ср. GG */}
      <div
        className={`summary-team-header__metrics ${
          showObsWebcam ? 'summary-team-header__metrics--grid' : ''
        }`}
      >
        <div
          className="summary-metric-pill border-amber-400/25 bg-amber-500/10"
          title={`Потрачено ${spentBudget} из ${startingBudget} PTS (остаток ${remainingBudget}, макс. тир: ${maxPickCost} PTS)`}
        >
          <span className="summary-metric-pill__label">PTS</span>
          <span className="summary-metric-pill__value text-amber-200">
            {spentBudget}/{startingBudget}
          </span>
          <span className="text-[10px] font-semibold text-amber-200/70">
            (ост. {remainingBudget})
          </span>
        </div>

        <div
          className={`summary-metric-pill font-mono ${
            isPaused
              ? 'border-amber-400/60 bg-amber-400/15 text-amber-100'
              : timeExpired
                ? 'border-rose-500/75 bg-rose-600/30 text-rose-100'
                : lowTime
                  ? 'border-rose-400/75 bg-rose-500/25 text-rose-100'
                  : 'text-slate-100'
          }`}
          title={timeExpired ? 'Время вышло' : 'Оставшееся время'}
        >
          <Clock className="h-3 w-3 shrink-0 opacity-85" />
          <span className="summary-metric-pill__value">{formatClock(player.timeRemainingMs)}</span>
          {isPaused && <span className="font-sans text-[9px] font-bold text-amber-200">ПАУЗА</span>}
        </div>

        <div className="summary-metric-pill border-amber-400/20 bg-amber-500/[0.08]" title="Стоимость состава в монетах">
          <Coins className="h-3 w-3 shrink-0 text-amber-300" />
          <span className="summary-metric-pill__value font-mono text-amber-300">
            {formatCompactCoins(totalCoinPrice)}
          </span>
        </div>

        <div className="summary-metric-pill" title="Сыгранность по 11 игрокам (правила EA FC 27)">
          <span className="summary-metric-pill__label">Химия</span>
          <span className={`summary-metric-pill__value ${chemColor}`}>
            {chemTotal}/33
          </span>
          {previewChemDelta !== null && previewChemDelta !== undefined && previewChemDelta !== 0 && (
            <span
              className={`rounded px-1 text-[9px] font-black ${
                previewChemDelta > 0
                  ? 'bg-emerald-500/25 text-emerald-300'
                  : 'bg-rose-500/25 text-rose-300'
              }`}
            >
              {previewChemDelta > 0 ? `+${previewChemDelta}` : previewChemDelta}
            </span>
          )}
        </div>

        <div className="summary-metric-pill" title="Средний OVR стартового состава">
          <span className="summary-metric-pill__label">OVR</span>
          <span className="summary-metric-pill__value text-white">
            {avgOvr ? avgOvr.toFixed(2) : '—'}
          </span>
        </div>

        <div
          className={`summary-metric-pill ${
            leadsGg
              ? 'border-amber-400/50 bg-amber-400/20 text-amber-100'
              : 'border-white/10 text-slate-200'
          }`}
          title="Средний позиционный GG-рейтинг стартовых 11 игроков"
        >
          <span className={`summary-metric-pill__label ${leadsGg ? '!text-amber-200/90' : ''}`}>
            Ср. GG
          </span>
          <span className={`summary-metric-pill__value ${leadsGg ? 'text-amber-200' : 'text-amber-100/90'}`}>
            {gg !== null ? gg.toFixed(1) : '—'}
          </span>
        </div>
      </div>
    </div>
  );

  const obsWebcamBox = showObsWebcam ? (
    <div
      className={`summary-webcam-box draft-webcam-block ${
        isRed ? 'border-rose-400/35' : 'border-sky-400/35'
      }`}
      data-summary-webcam-box={side}
    >
      <div className="draft-webcam-frame" data-summary-webcam={side}>
        {/* Уголки-ориентиры для наложения камеры в OBS (1:1 как в DraftStage) */}
        <span
          className={`pointer-events-none absolute left-2.5 top-2.5 h-3 w-3 border-l-2 border-t-2 ${
            isRed ? 'border-rose-400/60' : 'border-sky-400/60'
          }`}
        />
        <span
          className={`pointer-events-none absolute right-2.5 top-2.5 h-3 w-3 border-r-2 border-t-2 ${
            isRed ? 'border-rose-400/60' : 'border-sky-400/60'
          }`}
        />
        <span
          className={`pointer-events-none absolute bottom-2.5 left-2.5 h-3 w-3 border-b-2 border-l-2 ${
            isRed ? 'border-rose-400/60' : 'border-sky-400/60'
          }`}
        />
        <span
          className={`pointer-events-none absolute bottom-2.5 right-2.5 h-3 w-3 border-b-2 border-r-2 ${
            isRed ? 'border-rose-400/60' : 'border-sky-400/60'
          }`}
        />

        <div className="flex h-full w-full flex-col items-center justify-center text-slate-600">
          <Video className="h-6 w-6 opacity-40" />
          <span className="mt-1 text-[10px] font-bold uppercase tracking-widest opacity-50">
            OBS CAM · 16:9
          </span>
        </div>
      </div>
    </div>
  ) : null;

  return (
    <section
      data-summary-side={side}
      data-formation-id={formation.id}
      className={`summary-team-card ${cardThemeClass}`}
    >
      {showObsWebcam ? (
        <div
          className={`summary-team-webcam-row ${
            isRed ? 'summary-team-webcam-row--red' : 'summary-team-webcam-row--blue'
          }`}
        >
          {isRed ? (
            <>
              {obsWebcamBox}
              {teamHeader}
            </>
          ) : (
            <>
              {teamHeader}
              {obsWebcamBox}
            </>
          )}
        </div>
      ) : (
        teamHeader
      )}

      {/* Тело: Адаптивное симметричное футбольное поле + узкий слот 12-го игрока */}
      <div className="summary-pitch-body">
        <div
          className="summary-pitch-canvas"
          style={pitchCanvasStyle}
          data-pitch-canvas={side}
          data-line-count={summaryLayout.lineCount}
        >
          <div className="summary-pitch-surface">{pitchSvgMarkings}</div>

          {selectedSwapSlotId && (
            <div className="pointer-events-none absolute right-2 top-2 z-30 inline-flex items-center gap-1 rounded-lg border border-amber-400/60 bg-amber-500/20 px-2 py-0.5 text-[10px] font-extrabold text-amber-100 shadow-lg backdrop-blur-md">
              <ArrowLeftRight className="h-3 w-3 text-amber-300" />
              <span>Выберите слот для обмена</span>
            </div>
          )}

          {pitchAssignments.map(({ slot, card }) => {
            const isRoundSlot = currentRoundSlotIds.includes(slot.slotId);
            const matchesHoveredPos = Boolean(
              !card &&
                hoveredCard &&
                isRoundSlot &&
                isCardInSlotPosition(hoveredCard, slot.position),
            );
            const chemEntry = card ? chemBySlotId.get(slot.slotId) : undefined;
            const links = card ? highlightedLinks.get(card.id) : undefined;
            const inPosVal = card ? isCardInSlotPosition(card, slot.position) : true;
            const chemVal = inPosVal ? (chemEntry?.chemistry ?? 0) : 0;
            const coord = summaryLayout.slots[slot.slotId] ?? { x: slot.x, y: slot.y };
            const isSwapSource = selectedSwapSlotId === slot.slotId;
            const isSwapTargetCandidate = Boolean(selectedSwapSlotId && selectedSwapSlotId !== slot.slotId);

            return (
              <div
                key={slot.slotId}
                data-pitch-slot={slot.slotId}
                data-slot-pos={slot.position}
                style={{
                  left: `${coord.x}%`,
                  top: `${coord.y}%`,
                }}
                className={`summary-pitch-slot ${
                  card ? 'summary-pitch-slot--filled' : 'summary-pitch-slot--empty'
                } ${isSwapTargetCandidate ? 'cursor-pointer rounded-xl ring-1 ring-amber-300/60' : ''}`}
                onClick={!card && isSwapTargetCandidate ? () => handleSlotSwapClick(slot.slotId, false) : undefined}
              >
                {card ? (
                  <FutCard
                    card={card}
                    size="pitch"
                    chemistry={chemVal}
                    inPosition={inPosVal}
                    highlightLinks={links}
                    isSwapSelected={isSwapSource}
                    onClick={canSwapSlots && onSwapSlots ? () => handleSlotSwapClick(slot.slotId, true) : undefined}
                    onMouseEnter={(e) =>
                      onPitchCardHover?.({
                        card,
                        chemistry: chemVal,
                        inPosition: inPosVal,
                        slotLabel: slot.label,
                        anchor: { x: e.clientX, y: e.clientY },
                      })
                    }
                    onMouseLeave={() => onPitchCardLeave?.(card.id)}
                  />
                ) : (
                  <EmptyPositionShield
                    label={slot.label}
                    isRed={isRed}
                    isRoundSlot={isRoundSlot}
                    matchesHoveredPos={matchesHoveredPos}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Узкая колонка 12-го слота / Ящика Пандоры */}
        <div className="summary-bench-strip">
          <div className="w-full">
            <span className="inline-flex items-center justify-center gap-0.5 text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
              <Sparkles className="h-2.5 w-2.5 shrink-0" />
              12-й
            </span>
            <p className="mt-0.5 text-[8.5px] leading-tight text-slate-400">
              {showingBest11Of12 || player.manualSlotArrangement ? 'Запас' : 'Пандора'}
            </p>
          </div>

          <div
            className={`summary-bench-card my-1 ${
              !sideSlotCard && selectedSwapSlotId && selectedSwapSlotId !== 'BENCH' && player.pandoraUsed
                ? 'cursor-pointer rounded-xl ring-1 ring-amber-300/60'
                : ''
            }`}
            onClick={
              !sideSlotCard && selectedSwapSlotId && selectedSwapSlotId !== 'BENCH' && player.pandoraUsed
                ? () => handleSlotSwapClick('BENCH', false)
                : undefined
            }
          >
            {sideSlotCard ? (
              <FutCard
                card={sideSlotCard}
                size="pitch"
                chemistry={undefined}
                inPosition
                isSwapSelected={selectedSwapSlotId === 'BENCH'}
                onClick={canSwapSlots && onSwapSlots ? () => handleSlotSwapClick('BENCH', true) : undefined}
                highlightLinks={highlightedLinks.get(sideSlotCard.id)}
                onMouseEnter={(e) =>
                  onPitchCardHover?.({
                    card: sideSlotCard,
                    chemistry: 0,
                    inPosition: true,
                    slotLabel: pandoraInStartingXi ? 'Запас (12-й)' : 'Ящик Пандоры (12-й)',
                    anchor: { x: e.clientX, y: e.clientY },
                  })
                }
                onMouseLeave={() => onPitchCardLeave?.(sideSlotCard.id)}
              />
            ) : (
              <div className="flex h-16 w-full max-w-[66px] flex-col items-center justify-center rounded-xl border border-dashed border-amber-400/25 bg-amber-500/[0.04] px-1 text-[8.5px] text-slate-500">
                <Sparkles className="mb-0.5 h-3.5 w-3.5 text-amber-400/40" />
                <span>Пусто</span>
              </div>
            )}
          </div>

          <div className="w-full rounded-md border border-white/10 bg-white/[0.04] px-1 py-0.5 text-[8.5px] leading-tight">
            {showingBest11Of12 && benchedCard ? (
              <span className="block truncate font-semibold text-amber-200" title={benchedCard.name}>
                {pandoraInStartingXi
                  ? `В старте`
                  : benchedCard.name.split(' ').slice(-1)[0]}
              </span>
            ) : player.pandoraCard ? (
              <span className="font-semibold text-emerald-300">11 из 12</span>
            ) : (
              <span className="text-slate-500">Не открыт</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
