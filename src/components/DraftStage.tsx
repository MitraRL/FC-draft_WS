import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import {
  AlertTriangle,
  Ban,
  Check,
  Clock,
  Coins,
  Copy,
  Crown,
  Dices,
  Eye,
  Lock,
  Pause,
  Play,
  Redo2,
  Settings,
  Trophy,
  Undo2,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { previewCardImpact } from '@shared/engine/chemistryEngine';
import { getEffectiveMinPaceForRound } from '@shared/engine/paceFilter';
import {
  ROUND_INTRO_MS,
  canOpenPandora,
  getCardPickability,
  isRoundIntroActive,
  resolvePickAccess,
  resolveRoundIntroDurationMs,
  getMaxAllowedPickCost,
  getPlayerAllCards,
  getRemainingEmptySlotsCount,
  getRemainingPicksAfterCurrent,
} from '@shared/engine/draftEngine';
import type {
  CardImpactPreview,
  ChemLinkType,
  DraftCard,
  DraftRoundState,
  PlayerDraftState,
  PlayerSide,
  Position,
  TierCost,
} from '@shared/types';
import { getClientBuildId } from '@shared/buildInfo';
import { soundEngine } from '../engine/soundEngine';
import type { DraftSessionController } from '../hooks/useDraftSession';
import { loadObsWebcamsFlag, saveObsWebcamsFlag } from '../utils/obsWebcams';
import { CardHoverTooltip } from './CardHoverTooltip';
import { EventTape } from './EventTape';
import {
  FutCard,
  getPositionLabel,
  resolveCardEmblemUrls,
  resolveCardImageUrl,
  type FutCardVisualState,
} from './FutCard';
import { preloadRoundAssets, type RoundPreloadProgress } from '../utils/imageResolver';
import { PandoraModal, type PandoraRevealEvent } from './PandoraModal';
import { SlotSelectionModal } from './SlotSelectionModal';
import { BuildMismatchBanner, CopyDiagnosticsButton, CopyStatusButton } from './SyncDiagnosticControls';
import { TacticalPitch, type PitchCardHoverPayload } from './TacticalPitch';
import './DraftStage.css';

const TIER_STYLES: Record<TierCost, string> = {
  15: 'border-amber-300/55 bg-amber-500/18 text-amber-200',
  12: 'border-orange-300/50 bg-orange-500/16 text-orange-200',
  10: 'border-sky-400/50 bg-sky-500/16 text-sky-200',
  5: 'border-emerald-400/45 bg-emerald-500/14 text-emerald-200',
  3: 'border-cyan-400/40 bg-cyan-500/12 text-cyan-200',
  1: 'border-slate-400/35 bg-slate-500/15 text-slate-300',
};

function formatClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
}

/** Форматирует позиции раунда вида ['GK', 'CB', 'CB'] -> 'GK + 2 CB' */
function formatRoundPositions(positions: readonly Position[]): string {
  const counts = new Map<Position, number>();
  for (const pos of positions) {
    counts.set(pos, (counts.get(pos) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([pos, count]) => (count > 1 ? `${count} ${pos}` : pos))
    .join(' + ');
}

/** Список уникальных позиций раунда на русском для интро-заглушки ('ВРТ', 'ЦЗ', ...) */
function formatRoundPositionChipsRu(positions: readonly Position[]): string[] {
  const seen = new Set<Position>();
  const labels: string[] = [];
  for (const pos of positions) {
    if (seen.has(pos)) continue;
    seen.add(pos);
    labels.push(getPositionLabel(pos));
  }
  return labels;
}

interface RoundIntroOverlayData {
  visible: boolean;
  fading: boolean;
  roundNumber: number;
  totalRounds: number;
  roundTitle: string;
  positionChipsRu: string[];
  firstSide: PlayerSide;
  firstPlayerName: string;
  firstActionLabel: string;
  secondsLeft: number;
  remainingMs: number;
  totalMs: number;
  preload: RoundPreloadProgress;
}

const EMPTY_LINKS_MAP: ReadonlyMap<string, ChemLinkType[]> = new Map();

interface DraftHoverState {
  hoveredCard: DraftCard | null;
  hoveredPitchPayload: PitchCardHoverPayload | null;
  anchor: { x: number; y: number };
}

interface DraftHoverStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => DraftHoverState;
  setBoardHover: (card: DraftCard, x: number, y: number) => void;
  clearBoardHover: (cardId: string) => void;
  setPitchHover: (payload: PitchCardHoverPayload) => void;
  clearPitchHover: (cardId: string) => void;
  reset: () => void;
}

/**
 * Изолированное pub-sub хранилище hover-состояния без useState в DraftStage:
 * наведение и движение курсора по 30 картам раунда дают 0 ререндеров родителя и сетки.
 */
function createDraftHoverStore(): DraftHoverStore {
  let state: DraftHoverState = {
    hoveredCard: null,
    hoveredPitchPayload: null,
    anchor: { x: 0, y: 0 },
  };
  const listeners = new Set<() => void>();
  const notify = () => {
    listeners.forEach((listener) => listener());
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return state;
    },
    setBoardHover(card, x, y) {
      if (state.hoveredCard?.id === card.id && state.hoveredPitchPayload === null) {
        state.anchor.x = x;
        state.anchor.y = y;
        return;
      }
      state = {
        hoveredCard: card,
        hoveredPitchPayload: null,
        anchor: { x, y },
      };
      notify();
    },
    clearBoardHover(cardId) {
      if (state.hoveredCard?.id !== cardId) return;
      state = {
        hoveredCard: null,
        hoveredPitchPayload: state.hoveredPitchPayload,
        anchor: state.anchor,
      };
      notify();
    },
    setPitchHover(payload) {
      if (
        state.hoveredCard === null &&
        state.hoveredPitchPayload?.card.id === payload.card.id &&
        state.hoveredPitchPayload?.slotLabel === payload.slotLabel
      ) {
        state.anchor.x = payload.anchor.x;
        state.anchor.y = payload.anchor.y;
        return;
      }
      state = {
        hoveredCard: null,
        hoveredPitchPayload: payload,
        anchor: { x: payload.anchor.x, y: payload.anchor.y },
      };
      notify();
    },
    clearPitchHover(cardId) {
      if (state.hoveredPitchPayload?.card.id !== cardId) return;
      state = {
        hoveredCard: state.hoveredCard,
        hoveredPitchPayload: null,
        anchor: state.anchor,
      };
      notify();
    },
    reset() {
      if (state.hoveredCard === null && state.hoveredPitchPayload === null) return;
      state = {
        hoveredCard: null,
        hoveredPitchPayload: null,
        anchor: state.anchor,
      };
      notify();
    },
  };
}

function computeBoardCardImpactPreview(
  hoveredCard: DraftCard | null,
  currentRound: DraftRoundState,
  targetPlayer: PlayerDraftState,
  side: PlayerSide,
): CardImpactPreview | null {
  if (!hoveredCard) return null;
  if (
    currentRound.bannedCardIds.includes(hoveredCard.id) ||
    Boolean(currentRound.pickedCardIds[hoveredCard.id])
  ) {
    return null;
  }
  const currentCards = getPlayerAllCards(targetPlayer);
  const roundSlotIds = currentRound.slotIdsBySide?.[side] ?? currentRound.slotIds;
  return previewCardImpact(currentCards, hoveredCard, targetPlayer.formation, {
    currentSlots: targetPlayer.slots,
    roundSlotIds,
    manualSlotArrangement: targetPlayer.manualSlotArrangement,
    benchedCard: targetPlayer.optimalSquad.benchedCard,
  });
}

type BoardCardEvaluation = {
  visualState: FutCardVisualState;
  reason: string | null;
  lockLabel?: string;
};

interface DraftBoardShowcaseProps {
  boardTiers: readonly TierCost[];
  tierCardsByTier: ReadonlyMap<TierCost, readonly DraftCard[]>;
  cardEvalById: ReadonlyMap<string, BoardCardEvaluation>;
  pickedCardIds: Readonly<Record<string, PlayerSide>>;
  tierBlockedByTier: ReadonlyMap<TierCost, boolean>;
  activeOnlyCostOneCap: number | null;
  activePickBudgetCap: number | null;
  isWatchSpectator: boolean;
  roundIntro: RoundIntroOverlayData | null;
  onCardClick: (card: DraftCard) => void;
  onCardMouseEnter: (card: DraftCard, event: ReactMouseEvent<HTMLElement>) => void;
  onCardMouseLeave: (cardId: string) => void;
}

/** Мемоизированная центральная витрина из 30 карт: не ререндерится при hover/mousemove */
const DraftBoardShowcase = memo(function DraftBoardShowcase({
  boardTiers,
  tierCardsByTier,
  cardEvalById,
  pickedCardIds,
  tierBlockedByTier,
  activeOnlyCostOneCap,
  activePickBudgetCap,
  isWatchSpectator,
  roundIntro,
  onCardClick,
  onCardMouseEnter,
  onCardMouseLeave,
}: DraftBoardShowcaseProps) {
  const introCoversBoard = Boolean(roundIntro?.visible);
  const introRingCircumference = 2 * Math.PI * 52;
  const introTimeRatio =
    roundIntro && roundIntro.totalMs > 0
      ? Math.max(0, Math.min(1, roundIntro.remainingMs / roundIntro.totalMs))
      : 0;
  const introPreloadPct =
    roundIntro && roundIntro.preload.cardsTotal > 0
      ? Math.min(
          100,
          roundIntro.preload.done
            ? 100
            : Math.round(
                (roundIntro.preload.total > 0
                  ? roundIntro.preload.loaded / roundIntro.preload.total
                  : roundIntro.preload.cardsReady / roundIntro.preload.cardsTotal) * 100,
              ),
        )
      : 100;
  const isPandoraRound = Boolean(roundIntro && /пандор/i.test(roundIntro.roundTitle));

  return (
    <section className="draft-board-panel rounded-2xl border border-white/[0.08] bg-[#0c1222]/[0.92]">
      <div
        className={`draft-board-rows ${introCoversBoard ? 'draft-board-rows--intro-locked' : ''}`}
        aria-hidden={introCoversBoard || undefined}
      >
        {boardTiers.map((tier) => {
          const tierCards = tierCardsByTier.get(tier) ?? [];
          const tierBlocked = Boolean(tierBlockedByTier.get(tier));

          return (
            <div
              key={tier}
              className={`draft-board-row ${tierBlocked ? 'opacity-45' : ''}`}
            >
              {/* Узкий вертикальный бейдж цены тира слева */}
              <div
                title={
                  tierBlocked
                    ? activeOnlyCostOneCap !== null && tier > activeOnlyCostOneCap
                      ? `⏰ Время вышло! Доступны только игроки за ${activeOnlyCostOneCap} балл`
                      : `Резерв на пики · Макс. цена сейчас: ${activePickBudgetCap} PTS`
                    : `Тир ${tier} ${tier === 1 ? 'PT' : 'PTS'}`
                }
                className={`flex h-[88%] flex-col items-center justify-center rounded-lg border px-0.5 text-center draft-tabular ${
                  TIER_STYLES[tier]
                } ${tierBlocked ? 'grayscale' : ''}`}
              >
                <span className="text-sm font-black leading-none xl:text-base">{tier}</span>
                <span className="mt-0.5 text-[7px] font-extrabold uppercase tracking-wider opacity-80 xl:text-[8px]">
                  {tier === 1 ? 'PT' : 'PTS'}
                </span>
              </div>

              {/* 5 крупных карт ряда (вратари первыми слева, подпись цены/GG — в hover-тултипе) */}
              <div className="draft-board-cards">
                {tierCards.map((card) => {
                  const evalRes = cardEvalById.get(card.id) ?? { visualState: 'available' as const, reason: null };
                  return (
                    <FutCard
                      key={card.id}
                      card={card}
                      size="board"
                      showGgRating={false}
                      visualState={evalRes.visualState}
                      allowInspectClick={isWatchSpectator}
                      pickedBySide={pickedCardIds[card.id]}
                      disabledReason={evalRes.reason ?? undefined}
                      lockLabel={evalRes.lockLabel}
                      onCardClick={onCardClick}
                      onCardMouseEnter={onCardMouseEnter}
                      onCardMouseLeave={onCardMouseLeave}
                    />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>

      {/* Непрозрачная вещательная шторка интро-раунда (строго поверх центральной доски, без спойлеров карт) */}
      {roundIntro?.visible && (
        <div
          data-testid="round-intro-curtain"
          role="status"
          aria-live="polite"
          className={`draft-round-intro-curtain ${
            roundIntro.fading ? 'draft-round-intro-curtain--fading' : ''
          }`}
        >
          <div className="draft-round-intro-curtain__glow" aria-hidden="true" />
          <div className="draft-round-intro-curtain__content">
            <span className="draft-round-intro-curtain__eyebrow">
              <span className="draft-round-intro-curtain__live-dot" />
              EA SPORTS FC 27 · ПОДГОТОВКА РАУНДА
            </span>

            <div className="draft-round-intro-curtain__heading-group">
              <h2 className="draft-round-intro-curtain__title">
                {isPandoraRound
                  ? 'РАУНД ПАНДОРЫ'
                  : `РАУНД ${roundIntro.roundNumber} ИЗ ${roundIntro.totalRounds}`}
              </h2>
              {roundIntro.roundTitle && !/^раунд\s+\d+$/i.test(roundIntro.roundTitle.trim()) && (
                <p className="draft-round-intro-curtain__subtitle">{roundIntro.roundTitle}</p>
              )}
            </div>

            {roundIntro.positionChipsRu.length > 0 && (
              <div className="draft-round-intro-curtain__positions">
                {roundIntro.positionChipsRu.map((label) => (
                  <span key={label} className="draft-round-intro-curtain__pos-chip">
                    {label}
                  </span>
                ))}
              </div>
            )}

            <div
              className={`draft-round-intro-curtain__turn-badge ${
                roundIntro.firstSide === 'RED'
                  ? 'draft-round-intro-curtain__turn-badge--red'
                  : 'draft-round-intro-curtain__turn-badge--blue'
              }`}
            >
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  roundIntro.firstSide === 'RED'
                    ? 'bg-rose-400 shadow-[0_0_10px_rgba(251,113,133,0.9)]'
                    : 'bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.9)]'
                }`}
              />
              <span className="text-slate-300">Первым ходит:</span>
              <strong className="truncate font-black text-white">{roundIntro.firstPlayerName}</strong>
              <span className="text-[11px] font-bold uppercase tracking-wider opacity-75">
                · {roundIntro.firstActionLabel}
              </span>
            </div>

            <div className="draft-round-intro-curtain__countdown">
              <svg className="draft-round-intro-curtain__ring" viewBox="0 0 120 120" aria-hidden="true">
                <circle
                  cx="60"
                  cy="60"
                  r="52"
                  className="draft-round-intro-curtain__ring-track"
                />
                <circle
                  cx="60"
                  cy="60"
                  r="52"
                  className={`draft-round-intro-curtain__ring-fill ${
                    roundIntro.firstSide === 'RED'
                      ? 'draft-round-intro-curtain__ring-fill--red'
                      : 'draft-round-intro-curtain__ring-fill--blue'
                  }`}
                  strokeDasharray={introRingCircumference}
                  strokeDashoffset={introRingCircumference * (1 - introTimeRatio)}
                />
              </svg>
              <div className="draft-round-intro-curtain__timer-core draft-tabular">
                <span className="draft-round-intro-curtain__seconds">{roundIntro.secondsLeft}</span>
                <span className="draft-round-intro-curtain__seconds-label">СЕК</span>
              </div>
            </div>

            <div className="draft-round-intro-curtain__preload">
              <div className="flex items-center justify-between gap-2 text-xs font-bold">
                <span
                  className={
                    roundIntro.preload.done
                      ? 'inline-flex items-center gap-1.5 text-emerald-300'
                      : 'text-slate-300'
                  }
                >
                  {roundIntro.preload.done ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Доска готова
                    </>
                  ) : (
                    'Загрузка доски'
                  )}
                </span>
                <span className="font-mono text-xs font-black text-white draft-tabular">
                  {roundIntro.preload.cardsReady} / {roundIntro.preload.cardsTotal}
                </span>
              </div>
              <div className="draft-round-intro-curtain__progress-track">
                <div
                  className={`draft-round-intro-curtain__progress-fill ${
                    roundIntro.preload.done ? 'draft-round-intro-curtain__progress-fill--done' : ''
                  }`}
                  style={{ width: `${introPreloadPct}%` }}
                />
              </div>
              <p className="text-center text-[11px] font-medium text-slate-400">
                Таймер хода на паузе · Рамки, портреты и эмблемы кэшируются в фоне
              </p>
            </div>
          </div>
        </div>
      )}
    </section>
  );
});

/** Изолированный бейдж дельты химии в полосе статуса: обновляется только при смене hoveredCard */
const DraftSideChemDelta = memo(function DraftSideChemDelta({
  hoverStore,
  isPreviewSide,
  currentRound,
  player,
  side,
}: {
  hoverStore: DraftHoverStore;
  isPreviewSide: boolean;
  currentRound: DraftRoundState;
  player: PlayerDraftState;
  side: PlayerSide;
}) {
  const hoveredCard = useSyncExternalStore(
    hoverStore.subscribe,
    () => (isPreviewSide ? hoverStore.getSnapshot().hoveredCard : null),
    () => null,
  );
  const preview = useMemo(
    () => (isPreviewSide ? computeBoardCardImpactPreview(hoveredCard, currentRound, player, side) : null),
    [currentRound, hoveredCard, isPreviewSide, player, side],
  );
  const chemDelta = preview?.chemistryDelta ?? null;
  if (chemDelta === null || chemDelta === 0) return null;
  return (
    <span
      className={`ml-0.5 rounded px-1 text-[9px] font-black ${
        chemDelta > 0
          ? 'bg-emerald-500/25 text-emerald-300'
          : 'bg-rose-500/25 text-rose-300'
      }`}
    >
      {chemDelta > 0 ? `+${chemDelta}` : chemDelta}
    </span>
  );
});

/** Изолированная обёртка TacticalPitch: подписывается на hover только целевой стороны превью */
const DraftSidePitch = memo(function DraftSidePitch({
  hoverStore,
  isPreviewSide,
  side,
  player,
  currentRound,
  currentRoundSlotIds,
  isPaused,
  isActiveTurn,
  isMySide,
  canSwapSlots,
  onPitchCardHover,
  onPitchCardLeave,
  onSwapSlots,
}: {
  hoverStore: DraftHoverStore;
  isPreviewSide: boolean;
  side: PlayerSide;
  player: PlayerDraftState;
  currentRound: DraftRoundState;
  currentRoundSlotIds: readonly string[];
  isPaused: boolean;
  isActiveTurn: boolean;
  isMySide: boolean;
  canSwapSlots: boolean;
  onPitchCardHover: (payload: PitchCardHoverPayload) => void;
  onPitchCardLeave: (cardId: string) => void;
  onSwapSlots: (fromSlotId: string, toSlotId: string) => void;
}) {
  const hoveredCard = useSyncExternalStore(
    hoverStore.subscribe,
    () => (isPreviewSide ? hoverStore.getSnapshot().hoveredCard : null),
    () => null,
  );
  const preview = useMemo(
    () => (isPreviewSide ? computeBoardCardImpactPreview(hoveredCard, currentRound, player, side) : null),
    [currentRound, hoveredCard, isPreviewSide, player, side],
  );
  const highlightedLinks = useMemo(() => {
    if (!preview || preview.links.length === 0) return EMPTY_LINKS_MAP;
    const map = new Map<string, ChemLinkType[]>();
    for (const item of preview.links) {
      map.set(item.cardId, item.linkTypes);
    }
    return map;
  }, [preview]);

  return (
    <TacticalPitch
      layout="broadcast"
      side={side}
      player={player}
      formation={player.formation}
      currentRoundSlotIds={currentRoundSlotIds}
      isPaused={isPaused}
      isActiveTurn={isActiveTurn}
      isMySide={isMySide}
      highlightedLinks={highlightedLinks}
      hoveredCard={hoveredCard}
      previewChemDelta={preview?.chemistryDelta ?? null}
      onPitchCardHover={onPitchCardHover}
      onPitchCardLeave={onPitchCardLeave}
      canSwapSlots={canSwapSlots}
      onSwapSlots={onSwapSlots}
    />
  );
});

/** Изолированный слой всплывающего превью-тултипа: не трогает DraftStage и сетку 30 карт */
const DraftHoverTooltipLayer = memo(function DraftHoverTooltipLayer({
  hoverStore,
  suppressed,
  showGgRating,
  currentRound,
  previewSide,
  previewPlayer,
  cardEvalById,
  evaluateBoardCard,
  isWaitingOpponentTurn,
}: {
  hoverStore: DraftHoverStore;
  suppressed: boolean;
  showGgRating: boolean;
  currentRound: DraftRoundState;
  previewSide: PlayerSide;
  previewPlayer: PlayerDraftState;
  cardEvalById: ReadonlyMap<string, BoardCardEvaluation>;
  evaluateBoardCard: (card: DraftCard) => BoardCardEvaluation;
  isWaitingOpponentTurn: boolean;
}) {
  const hoverState = useSyncExternalStore(
    hoverStore.subscribe,
    hoverStore.getSnapshot,
    hoverStore.getSnapshot,
  );
  const { hoveredCard, hoveredPitchPayload, anchor } = hoverState;
  const tooltipCard = hoveredCard ?? hoveredPitchPayload?.card ?? null;

  const hoverPreview = useMemo(
    () => (hoveredCard ? computeBoardCardImpactPreview(hoveredCard, currentRound, previewPlayer, previewSide) : null),
    [currentRound, hoveredCard, previewPlayer, previewSide],
  );

  const hoveredCardEvaluation = useMemo(() => {
    if (!hoveredCard) return null;
    return cardEvalById.get(hoveredCard.id) ?? evaluateBoardCard(hoveredCard);
  }, [cardEvalById, evaluateBoardCard, hoveredCard]);

  if (suppressed || !tooltipCard) return null;

  return (
    <CardHoverTooltip
      card={tooltipCard}
      showGgRating={showGgRating}
      preview={hoveredCard ? hoverPreview : null}
      previewSide={previewSide}
      previewOwnerName={previewPlayer.name}
      anchor={anchor}
      pitchChemistry={
        hoveredPitchPayload
          ? {
              chemistry: hoveredPitchPayload.chemistry,
              inPosition: hoveredPitchPayload.inPosition,
              slotLabel: hoveredPitchPayload.slotLabel,
            }
          : null
      }
      statusNote={
        hoveredCard &&
        (hoveredCardEvaluation?.visualState === 'locked' ||
          hoveredCardEvaluation?.visualState === 'banned' ||
          hoveredCardEvaluation?.visualState === 'picked-red' ||
          hoveredCardEvaluation?.visualState === 'picked-blue')
          ? hoveredCardEvaluation.reason
          : null
      }
      isWaitingOpponentTurn={Boolean(hoveredCard) && isWaitingOpponentTurn}
    />
  );
});

export interface DraftStageProps {
  session: DraftSessionController;
  onOpenSettings: () => void;
  onOpenSummary?: () => void;
}

/**
 * Единый вещательный экран сборки составов EA FC 27 Fantasy Draft (broadcast 3-column layout):
 * - Компактная 1-строчная верхняя панель (раунд + статус хода/дебаффа + шкала ходов + управление + Вебки/OBS);
 * - Левая и правая колонки игроков: опц. полноширинная 16:9 OBS-вебка + плотная полоса статуса,
 *   крупная полка «Баны (3 вертикальные карты) + вертикальная карта Пандоры» (~14dvh) и плотное мини-поле;
 * - Центральная витрина пика: 6 крупных строк карт на всю высоту экрана без дублирующей подшапки и нижних подписей.
 */
export function DraftStage({ session, onOpenSettings, onOpenSummary }: DraftStageProps) {
  const draft = session.draft!;
  const fallbackRound = useMemo<DraftRoundState>(
    () => ({
      roundNumber: 1,
      title: 'Ожидание раунда',
      slotIds: [],
      positions: [],
      requireGkFirstPick: false,
      cards: [],
      bannedCardIds: [],
      pickedCardIds: {},
      turnTape: [],
    }),
    [],
  );
  const currentRound =
    draft.rounds[draft.currentRoundIndex] ??
    draft.rounds[draft.rounds.length - 1] ??
    fallbackRound;
  const turn = draft.currentTurn;

  const [obsWebcams, setObsWebcams] = useState<boolean>(loadObsWebcamsFlag);
  const hoverStoreRef = useRef<DraftHoverStore | null>(null);
  if (!hoverStoreRef.current) {
    hoverStoreRef.current = createDraftHoverStore();
  }
  const hoverStore = hoverStoreRef.current;
  const [softHint, setSoftHint] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(() => soundEngine.isMuted());
  const [pandoraModalEvent, setPandoraModalEvent] = useState<PandoraRevealEvent | null>(null);
  const [copiedWatchLink, setCopiedWatchLink] = useState(false);
  const [pinnedSpectatorCard, setPinnedSpectatorCard] = useState<DraftCard | null>(null);
  const [spectatorToast, setSpectatorToast] = useState<string | null>(null);
  const [spectatorPreviewMode, setSpectatorPreviewMode] = useState<'AUTO' | 'RED' | 'BLUE'>('AUTO');

  const [introNowMs, setIntroNowMs] = useState<number>(() => Date.now());
  const [introCurtainPhase, setIntroCurtainPhase] = useState<'hidden' | 'active' | 'fading'>(() =>
    isRoundIntroActive(draft, Date.now()) ? 'active' : 'hidden',
  );
  const [roundPreload, setRoundPreload] = useState<RoundPreloadProgress>(() => ({
    loaded: 0,
    total: 0,
    failed: 0,
    cardsReady: 0,
    cardsTotal: currentRound.cards.length,
    done: false,
  }));

  const introUntilMs =
    draft.status === 'IN_PROGRESS' && typeof draft.roundIntroUntil === 'number'
      ? draft.roundIntroUntil
      : null;
  const introRemainingMs =
    introUntilMs !== null ? Math.max(0, introUntilMs - introNowMs) : 0;
  const isRoundIntroOpen = introUntilMs !== null && introRemainingMs > 0;
  const introSecondsLeft = Math.max(1, Math.ceil(introRemainingMs / 1000));

  useEffect(() => {
    const now = Date.now();
    setIntroNowMs(now);
    if (introUntilMs !== null && introUntilMs > now) {
      setIntroCurtainPhase('active');
      hoverStore.reset();
      setPinnedSpectatorCard(null);
      const interval = window.setInterval(() => {
        const tickNow = Date.now();
        setIntroNowMs(tickNow);
        if (tickNow >= introUntilMs) {
          window.clearInterval(interval);
        }
      }, 100);
      return () => window.clearInterval(interval);
    }
    return undefined;
  }, [draft.id, draft.currentRoundIndex, hoverStore, introUntilMs]);

  useEffect(() => {
    if (isRoundIntroOpen) {
      if (introCurtainPhase !== 'active') {
        setIntroCurtainPhase('active');
      }
      return undefined;
    }
    if (introCurtainPhase === 'active') {
      setIntroCurtainPhase('fading');
      return undefined;
    }
    if (introCurtainPhase === 'fading') {
      const fadeTimer = window.setTimeout(() => {
        setIntroCurtainPhase('hidden');
      }, 260);
      return () => window.clearTimeout(fadeTimer);
    }
    return undefined;
  }, [introCurtainPhase, isRoundIntroOpen]);

  const roundCardsSignature = useMemo(
    () => `${draft.id}:${draft.currentRoundIndex}:${currentRound.cards.map((c) => c.id).join(',')}`,
    [currentRound.cards, draft.currentRoundIndex, draft.id],
  );
  const roundCardsRef = useRef(currentRound.cards);
  roundCardsRef.current = currentRound.cards;

  const lastLogIdRef = useRef<string | null>(
    draft.actionLog[draft.actionLog.length - 1]?.id ?? null,
  );

  const handleToggleObsWebcams = useCallback(() => {
    soundEngine.playClick();
    setObsWebcams((prev) => {
      const next = !prev;
      saveObsWebcamsFlag(next);
      return next;
    });
  }, []);

  const watchShareUrl =
    session.lobby?.cloudLinks?.spectatorUrl ??
    session.lobby?.tunnel?.watchUrl ??
    session.lobby?.primaryLanWatchUrl ??
    '';

  const handleCopyWatchLink = useCallback(async () => {
    if (!watchShareUrl) return;
    try {
      await navigator.clipboard.writeText(watchShareUrl);
      setCopiedWatchLink(true);
      window.setTimeout(() => setCopiedWatchLink(false), 2000);
    } catch {
      setSoftHint('Не удалось скопировать ссылку наблюдателям.');
    }
  }, [watchShareUrl]);

  useEffect(() => {
    if (!session.isWatchSpectator) return;
    const latest = draft.actionLog[draft.actionLog.length - 1];
    if (!latest || latest.id === lastLogIdRef.current) return;
    lastLogIdRef.current = latest.id;
    setSpectatorToast(latest.message);
    const timer = window.setTimeout(() => setSpectatorToast(null), 3200);
    return () => window.clearTimeout(timer);
  }, [draft.actionLog, session.isWatchSpectator]);

  const prevCountsRef = useRef({
    bans: currentRound.bannedCardIds.length,
    picks: Object.keys(currentRound.pickedCardIds).length,
    roundIndex: draft.currentRoundIndex,
    canAct: session.canActNow,
    redPandoraId: draft.players.RED.pandoraCard?.id ?? null,
    bluePandoraId: draft.players.BLUE.pandoraCard?.id ?? null,
    redSec: Math.ceil(draft.players.RED.timeRemainingMs / 1000),
    blueSec: Math.ceil(draft.players.BLUE.timeRemainingMs / 1000),
  });

  useEffect(() => {
    const prev = prevCountsRef.current;
    const nowBans = currentRound.bannedCardIds.length;
    const nowPicks = Object.keys(currentRound.pickedCardIds).length;
    const nowRedPandoraId = draft.players.RED.pandoraCard?.id ?? null;
    const nowBluePandoraId = draft.players.BLUE.pandoraCard?.id ?? null;
    const nowRedSec = Math.ceil(draft.players.RED.timeRemainingMs / 1000);
    const nowBlueSec = Math.ceil(draft.players.BLUE.timeRemainingMs / 1000);

    if (draft.currentRoundIndex === prev.roundIndex) {
      if (nowBans > prev.bans) {
        soundEngine.playBan();
      } else if (nowPicks > prev.picks) {
        soundEngine.playPick();
      }
    } else if (draft.currentRoundIndex > prev.roundIndex) {
      soundEngine.playPick();
    }

    if (!prev.canAct && session.canActNow && draft.status === 'IN_PROGRESS') {
      soundEngine.playYourTurn();
    }

    if (!prev.redPandoraId && nowRedPandoraId && draft.players.RED.pandoraCard) {
      setPandoraModalEvent({
        side: 'RED',
        playerName: draft.players.RED.name,
        card: draft.players.RED.pandoraCard,
        outcome: draft.players.RED.pandoraOutcome ?? 'GOOD',
      });
    } else if (!prev.bluePandoraId && nowBluePandoraId && draft.players.BLUE.pandoraCard) {
      setPandoraModalEvent({
        side: 'BLUE',
        playerName: draft.players.BLUE.name,
        card: draft.players.BLUE.pandoraCard,
        outcome: draft.players.BLUE.pandoraOutcome ?? 'GOOD',
      });
    }

    const activeSide = draft.currentTurn?.side;
    if (activeSide && draft.status === 'IN_PROGRESS' && !draft.isPaused) {
      const prevSec = activeSide === 'RED' ? prev.redSec : prev.blueSec;
      const nowSec = activeSide === 'RED' ? nowRedSec : nowBlueSec;
      if (nowSec < prevSec) {
        if (nowSec === 0) {
          soundEngine.playTimerWarning(true);
        } else if (nowSec === 60 || nowSec === 30 || (nowSec <= 10 && nowSec > 0)) {
          soundEngine.playTimerWarning(false);
        }
      }
    }

    prevCountsRef.current = {
      bans: nowBans,
      picks: nowPicks,
      roundIndex: draft.currentRoundIndex,
      canAct: session.canActNow,
      redPandoraId: nowRedPandoraId,
      bluePandoraId: nowBluePandoraId,
      redSec: nowRedSec,
      blueSec: nowBlueSec,
    };
  }, [
    currentRound.bannedCardIds.length,
    currentRound.pickedCardIds,
    draft.currentRoundIndex,
    draft.currentTurn?.side,
    draft.isPaused,
    draft.players.BLUE.name,
    draft.players.BLUE.pandoraCard,
    draft.players.BLUE.pandoraOutcome,
    draft.players.BLUE.timeRemainingMs,
    draft.players.RED.name,
    draft.players.RED.pandoraCard,
    draft.players.RED.pandoraOutcome,
    draft.players.RED.timeRemainingMs,
    draft.status,
    session.canActNow,
  ]);

  useEffect(() => {
    if (!softHint) return;
    const t = window.setTimeout(() => setSoftHint(null), 2400);
    return () => window.clearTimeout(t);
  }, [softHint]);

  useEffect(() => {
    if (
      draft.isPaused ||
      draft.players[pandoraModalEvent?.side ?? 'RED'].pandoraCard?.id !==
        pandoraModalEvent?.card.id
    ) {
      setPandoraModalEvent(null);
    }
  }, [draft.isPaused, draft.players, pandoraModalEvent]);

  const handleToggleMute = useCallback(() => {
    const nextMuted = soundEngine.toggleMute();
    setIsMuted(nextMuted);
  }, []);

  // Реальная фоновая предзагрузка и декодирование всех рамок, портретов и эмблем раунда при его старте
  useEffect(() => {
    const cards = roundCardsRef.current;
    if (!cards.length) {
      setRoundPreload({
        loaded: 0,
        total: 0,
        failed: 0,
        cardsReady: 0,
        cardsTotal: 0,
        done: true,
      });
      return undefined;
    }
    const controller = new AbortController();
    setRoundPreload({
      loaded: 0,
      total: 0,
      failed: 0,
      cardsReady: 0,
      cardsTotal: cards.length,
      done: false,
    });
    void preloadRoundAssets(
      cards,
      { resolveCardImageUrl, resolveCardEmblemUrls },
      {
        signal: controller.signal,
        onProgress: (progress) => {
          if (!controller.signal.aborted) {
            setRoundPreload(progress);
          }
        },
      },
    );
    return () => {
      controller.abort();
    };
  }, [roundCardsSignature]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }

      if (e.code === 'KeyM' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        handleToggleMute();
        return;
      }

      if (isRoundIntroOpen) return;
      if (!session.isHost) return;

      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        soundEngine.playClick();
        void session.dispatchDraftAction({ type: 'TOGGLE_PAUSE' });
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey) {
        e.preventDefault();
        soundEngine.playClick();
        void session.dispatchDraftAction({ type: 'UNDO' });
        return;
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        (e.code === 'KeyY' || (e.code === 'KeyZ' && e.shiftKey))
      ) {
        e.preventDefault();
        soundEngine.playClick();
        void session.dispatchDraftAction({ type: 'REDO' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleToggleMute, isRoundIntroOpen, session]);

  const { redBannedCards, blueBannedCards } = useMemo(() => {
    const cardById = new Map(currentRound.cards.map((c) => [c.id, c]));
    const banSteps = currentRound.turnTape.filter((step) => step.type === 'BAN');
    const red: DraftCard[] = [];
    const blue: DraftCard[] = [];

    currentRound.bannedCardIds.forEach((cardId, idx) => {
      const card = cardById.get(cardId);
      const step = banSteps[idx];
      if (!card) return;
      if (step?.side === 'BLUE') {
        blue.push(card);
      } else {
        red.push(card);
      }
    });

    return {
      redBannedCards: red,
      blueBannedCards: blue,
    };
  }, [currentRound.bannedCardIds, currentRound.cards, currentRound.turnTape]);

  /** Динамический список тиров раунда по убыванию стоимости (обычно 15, 12, 10, 5, 3, 1) */
  const boardTiers = useMemo<TierCost[]>(() => {
    const present = Array.from(new Set(currentRound.cards.map((c) => c.tierCost))).sort(
      (a, b) => b - a,
    );
    return present.length > 0 ? present : [15, 12, 10, 5, 3, 1];
  }, [currentRound.cards]);

  const previewSide: PlayerSide = useMemo(() => {
    if (session.isWatchSpectator && spectatorPreviewMode !== 'AUTO') {
      return spectatorPreviewMode;
    }
    if (
      session.appMode === 'ONLINE' &&
      !session.isWatchSpectator &&
      draft.controlMode === 'PLAYERS' &&
      session.identity
    ) {
      return turn?.type === 'PICK' ? turn.side : session.identity.side;
    }
    return draft.currentTurn?.side ?? 'RED';
  }, [
    draft.controlMode,
    draft.currentTurn?.side,
    turn?.type,
    session.appMode,
    session.identity,
    session.isWatchSpectator,
    spectatorPreviewMode,
  ]);

  // Сбрасываем hover при смене раунда или открытии модалки Пандоры
  useEffect(() => {
    hoverStore.reset();
  }, [draft.currentRoundIndex, draft.status, hoverStore, pandoraModalEvent]);

  const pickAccess = useMemo(() => resolvePickAccess(draft), [draft]);
  const effectiveChooserSide = pickAccess?.actingSide ?? turn?.side;
  const budgetTakeover = pickAccess?.forcedOpponentPickReason === 'insufficient_budget';

  const isWaitingOpponentTurn = Boolean(
    session.appMode === 'ONLINE' &&
      !session.isWatchSpectator &&
      draft.controlMode === 'PLAYERS' &&
      draft.status === 'IN_PROGRESS' &&
      !draft.isPaused &&
      turn &&
      session.identity?.side !== effectiveChooserSide,
  );

  const activePickBudgetCap = pickAccess?.maxAllowedPickCost ?? null;
  const activePickRemainingAfter = useMemo(() => {
    if (draft.status !== 'IN_PROGRESS' || !turn || turn.type !== 'PICK') return 0;
    return getRemainingPicksAfterCurrent(draft, turn.side);
  }, [draft, turn]);

  const activeOnlyCostOneCap = pickAccess?.timeoutCap ?? null;

  const evaluateBoardCard = useCallback(
    (card: DraftCard): { visualState: FutCardVisualState; reason: string | null; lockLabel?: string } => {
      if (currentRound.bannedCardIds.includes(card.id)) {
        return { visualState: 'banned', reason: 'Карточка забанена' };
      }
      const pickedBy = currentRound.pickedCardIds[card.id];
      if (pickedBy === 'RED') {
        return { visualState: 'picked-red', reason: `Выбрал ${draft.players.RED.name}` };
      }
      if (pickedBy === 'BLUE') {
        return { visualState: 'picked-blue', reason: `Выбрал ${draft.players.BLUE.name}` };
      }
      if (draft.status !== 'IN_PROGRESS' || !turn) {
        return { visualState: 'waiting', reason: 'Драфт завершён' };
      }
      if (draft.isPaused) {
        return { visualState: 'waiting', reason: 'Партия на паузе' };
      }
      if (turn.type === 'PICK' && activeOnlyCostOneCap !== null && card.tierCost > activeOnlyCostOneCap) {
        return {
          visualState: 'locked',
          lockLabel: activeOnlyCostOneCap === 1 ? 'Только за 1' : `До ${activeOnlyCostOneCap} PT`,
          reason: `⏰ Время вышло! Доступны только игроки за ${activeOnlyCostOneCap} балл${activeOnlyCostOneCap === 1 ? '' : 'а'}`,
        };
      }
      if (turn.type === 'PICK' && activePickBudgetCap !== null && card.tierCost > activePickBudgetCap) {
        const isOppPick = draft.timeoutDebuff?.type === 'opponent_picks';
        return {
          visualState: 'locked',
          lockLabel: 'Резерв',
          reason: isOppPick
            ? `Лимит бюджета и резерва жертвы · Макс. цена: ${activePickBudgetCap} PTS`
            : activePickRemainingAfter > 0
              ? `Резерв на пики · Макс. цена сейчас: ${activePickBudgetCap} PTS`
              : `Недостаточно бюджета (макс. цена сейчас: ${activePickBudgetCap} PTS)`,
        };
      }
      if (!session.canActNow) {
        return {
          visualState: 'waiting',
          reason: session.isWatchSpectator
            ? 'Режим наблюдателя · нажмите на карту для просмотра статов'
            : session.isSpectatorNow
              ? 'Управление у ведущего (режим просмотра)'
              : 'Ждём ход соперника',
        };
      }
      if (turn.type === 'BAN') {
        return { visualState: 'available', reason: null };
      }
      const pickability = getCardPickability(draft, card.id, pickAccess);
      if (pickability.allowed) {
        return { visualState: 'available', reason: null };
      }
      return {
        visualState: 'locked',
        lockLabel:
          pickability.reason === 'GK_REQUIRED_FIRST'
            ? 'Нужен ВРТ'
            : pickability.reason === 'GK_LIMIT_REACHED'
              ? 'ВРТ занят'
              : pickability.reason === 'TIMER_EXPIRED_ONLY_1PT'
                ? 'Только за 1'
                : pickability.reason === 'OUT_OF_BUDGET'
                  ? 'Резерв'
                  : undefined,
        reason: pickability.message ?? 'Карточка недоступна для выбора',
      };
    },
    [
      activeOnlyCostOneCap,
      activePickBudgetCap,
      activePickRemainingAfter,
      pickAccess,
      currentRound.bannedCardIds,
      currentRound.pickedCardIds,
      draft,
      session.canActNow,
      session.isSpectatorNow,
      session.isWatchSpectator,
      turn,
    ],
  );

  const tierCardsByTier = useMemo(() => {
    const map = new Map<TierCost, DraftCard[]>();
    for (const tier of boardTiers) {
      map.set(tier, []);
    }
    for (const card of currentRound.cards) {
      const bucket = map.get(card.tierCost);
      if (bucket) bucket.push(card);
    }
    return map;
  }, [boardTiers, currentRound.cards]);

  const cardEvalById = useMemo(() => {
    const map = new Map<string, BoardCardEvaluation>();
    for (const card of currentRound.cards) {
      map.set(card.id, evaluateBoardCard(card));
    }
    return map;
  }, [currentRound.cards, evaluateBoardCard]);

  const tierBlockedByTier = useMemo(() => {
    const map = new Map<TierCost, boolean>();
    const tierEffectiveCap =
      activeOnlyCostOneCap !== null && activePickBudgetCap !== null
        ? Math.min(activeOnlyCostOneCap, activePickBudgetCap)
        : (activeOnlyCostOneCap ?? activePickBudgetCap);
    for (const tier of boardTiers) {
      map.set(
        tier,
        draft.status === 'IN_PROGRESS' &&
          !draft.isPaused &&
          turn?.type === 'PICK' &&
          tierEffectiveCap !== null &&
          tier > tierEffectiveCap,
      );
    }
    return map;
  }, [activeOnlyCostOneCap, activePickBudgetCap, boardTiers, draft.isPaused, draft.status, turn?.type]);

  const handleBoardCardClick = useCallback(
    (card: DraftCard) => {
      if (isRoundIntroOpen || introCurtainPhase !== 'hidden') {
        return;
      }
      if (session.isWatchSpectator) {
        setPinnedSpectatorCard((prev) => (prev?.id === card.id ? null : card));
        return;
      }
      const evaluation = cardEvalById.get(card.id) ?? evaluateBoardCard(card);
      if (evaluation.visualState !== 'available') {
        if (evaluation.reason) {
          setSoftHint(evaluation.reason);
        }
        return;
      }
      if (!turn) return;
      if (turn.type === 'BAN') {
        void session.dispatchDraftAction({ type: 'BAN_CARD', cardId: card.id });
      } else {
        void session.dispatchDraftAction({ type: 'PICK_CARD', cardId: card.id });
      }
    },
    [cardEvalById, evaluateBoardCard, introCurtainPhase, isRoundIntroOpen, session, turn],
  );

  const handleBoardCardMouseEnter = useCallback(
    (card: DraftCard, event: ReactMouseEvent<HTMLElement>) => {
      if (isRoundIntroOpen || introCurtainPhase !== 'hidden') {
        return;
      }
      hoverStore.setBoardHover(card, event.clientX, event.clientY);
    },
    [hoverStore, introCurtainPhase, isRoundIntroOpen],
  );

  const handleBoardCardMouseLeave = useCallback(
    (cardId: string) => {
      hoverStore.clearBoardHover(cardId);
    },
    [hoverStore],
  );

  const handleSwapSlotsRed = useCallback(
    (fromSlotId: string, toSlotId: string) => {
      soundEngine.playClick();
      void session.dispatchDraftAction({
        type: 'SWAP_SLOTS',
        side: 'RED',
        fromSlotId,
        toSlotId,
      });
    },
    [session],
  );

  const handleSwapSlotsBlue = useCallback(
    (fromSlotId: string, toSlotId: string) => {
      soundEngine.playClick();
      void session.dispatchDraftAction({
        type: 'SWAP_SLOTS',
        side: 'BLUE',
        fromSlotId,
        toSlotId,
      });
    },
    [session],
  );

  const pendingCard = useMemo(() => {
    if (!draft.pendingSlotSelection) return null;
    return currentRound.cards.find((c) => c.id === draft.pendingSlotSelection?.cardId) ?? null;
  }, [currentRound.cards, draft.pendingSlotSelection]);

  /** Краткий статус хода / дебаффа для единой верхней панели (без подшапки над доской) */
  const topTurnStatus = useMemo(() => {
    if (draft.status === 'FINISHED' || !turn) {
      return {
        text: 'ДРАФТ ЗАВЕРШЁН',
        accent: 'border-emerald-400/50 bg-emerald-500/18 text-emerald-100',
        title: 'Оба состава собраны',
      };
    }

    if (isRoundIntroOpen) {
      return {
        text: `СТАРТ РАУНДА · ${introSecondsLeft}с`,
        accent: 'border-sky-400/55 bg-sky-500/18 text-sky-100',
        title: 'Подготовка доски раунда — таймер хода на паузе',
      };
    }

    if (budgetTakeover) {
      const redTarget = turn.side === 'RED';
      const target = redTarget ? 'КРАСНОГО' : 'СИНЕГО';
      const chooser = redTarget ? 'СИНИЙ' : 'КРАСНЫЙ';
      const observer = session.isWatchSpectator || draft.controlMode === 'HOST_ONLY' || session.appMode === 'LOCAL';
      const text = observer
        ? `У ${target} НЕ ХВАТАЕТ PTS · ${chooser} ПИКАЕТ ЗА ${target}`
        : session.identity?.side === effectiveChooserSide
          ? `ТВОЙ ХОД: ВЫБЕРИ ИГРОКА ДЛЯ ${target} (НЕТ PTS)`
          : 'НЕТ ДОСТУПНЫХ КАРТ ПО БЮДЖЕТУ · СОПЕРНИК ВЫБИРАЕТ ТЕБЕ ИГРОКА';
      const accent = redTarget
        ? 'border-sky-400/60 bg-sky-500/20 text-sky-100'
        : 'border-rose-400/60 bg-rose-500/20 text-rose-100';
      return { text, accent, title: text };
    }

    if (draft.timeoutDebuff) {
      if (draft.timeoutDebuff.type === 'only_cost_1') {
        const cap = activeOnlyCostOneCap ?? 1;
        const msg = `⏰ Время вышло! Только за ${cap} ${cap === 1 ? 'балл' : 'балла'}`;
        return {
          text: msg,
          accent: 'border-amber-400/65 bg-amber-500/22 text-amber-100',
          title: msg,
        };
      }
      const victimSide = draft.timeoutDebuff.victimSide;
      const victimColor = victimSide === 'RED' ? 'Красного' : 'Синего';
      const victimMax = activePickBudgetCap;
      const isCurrentUserChooser =
        !session.isWatchSpectator &&
        session.canActNow &&
        (session.appMode === 'LOCAL' ||
          draft.controlMode === 'HOST_ONLY' ||
          session.identity?.side === draft.timeoutDebuff.chooserSide);
      const text = isCurrentUserChooser
        ? `⏰ Выбери за ${victimColor} · макс ${victimMax}`
        : `⏰ За ${victimColor} пикает соперник · макс ${victimMax}`;
      return {
        text,
        accent: 'border-rose-400/65 bg-rose-500/24 text-rose-100',
        title: text,
      };
    }

    const isRedTurn = turn.side === 'RED';
    const isMyOwnTurn =
      session.appMode === 'ONLINE' &&
      !session.isWatchSpectator &&
      draft.controlMode === 'PLAYERS' &&
      session.identity?.side === effectiveChooserSide;

    const actionText =
      turn.type === 'BAN'
        ? 'БАН'
        : turn.requiredPosition === 'GK'
          ? 'ПИК ВРТ'
          : 'ПИК';

    const prefix = isMyOwnTurn
      ? 'ТВОЙ ХОД'
      : isRedTurn
        ? draft.players.RED.name.toUpperCase()
        : draft.players.BLUE.name.toUpperCase();

    const accent = draft.isPaused
      ? 'border-amber-400/50 bg-amber-500/18 text-amber-100'
      : isRedTurn
        ? 'border-rose-400/60 bg-rose-500/20 text-rose-100'
        : 'border-sky-400/60 bg-sky-500/20 text-sky-100';

    const label = `${draft.isPaused ? 'ПАУЗА · ' : ''}${prefix}: ${actionText}`;
    return {
      text: label,
      accent,
      title: label,
    };
  }, [
    draft,
    effectiveChooserSide,
    budgetTakeover,
    activePickBudgetCap,
    activeOnlyCostOneCap,
    introSecondsLeft,
    isRoundIntroOpen,
    session.appMode,
    session.canActNow,
    session.identity?.side,
    session.isWatchSpectator,
    turn,
  ]);

  const roundIntroOverlay = useMemo<RoundIntroOverlayData | null>(() => {
    if (introCurtainPhase === 'hidden') return null;
    const firstStep = currentRound.turnTape[0] ?? turn;
    const firstSide: PlayerSide = firstStep?.side ?? 'RED';
    const firstActionLabel = firstStep?.type === 'BAN' ? 'первый бан' : 'первый пик';
    const totalMs = Math.max(1000, resolveRoundIntroDurationMs(draft.settings) || ROUND_INTRO_MS);
    return {
      visible: true,
      fading: introCurtainPhase === 'fading',
      roundNumber: currentRound.roundNumber,
      totalRounds: draft.rounds.length,
      roundTitle: currentRound.title,
      positionChipsRu: formatRoundPositionChipsRu(currentRound.positions),
      firstSide,
      firstPlayerName: draft.players[firstSide].name,
      firstActionLabel,
      secondsLeft: introSecondsLeft,
      remainingMs: introRemainingMs,
      totalMs,
      preload: roundPreload,
    };
  }, [
    currentRound.positions,
    currentRound.roundNumber,
    currentRound.title,
    currentRound.turnTape,
    draft.players,
    draft.rounds.length,
    draft.settings,
    introCurtainPhase,
    introRemainingMs,
    introSecondsLeft,
    roundPreload,
    turn,
  ]);

  const handlePitchCardHover = useCallback(
    (payload: PitchCardHoverPayload) => {
      hoverStore.setPitchHover(payload);
    },
    [hoverStore],
  );

  const handlePitchCardLeave = useCallback(
    (cardId: string) => {
      hoverStore.clearPitchHover(cardId);
    },
    [hoverStore],
  );

  const opponentConnected = Boolean(session.opponentParticipant?.connected);

  /** Крупная полка «Баны (3 вертикальные карты) + вертикальная карточка Пандоры» (~14dvh) */
  const renderBansAndPandoraShelf = (side: PlayerSide) => {
    const isRed = side === 'RED';
    const player = draft.players[side];
    const bannedCards = isRed ? redBannedCards : blueBannedCards;
    const check = canOpenPandora(draft, side, introNowMs);
    const remainingEmpty = getRemainingEmptySlotsCount(player, player.formation);
    const hasEnoughReserve = player.budget - draft.settings.pandoraCost >= remainingEmpty;

    const canClickPandora =
      !isRoundIntroOpen &&
      check.allowed &&
      session.canActNow &&
      turn?.side === side &&
      turn?.type === 'PICK';

    const isPandoraBlockedByReserve = !player.pandoraUsed && !hasEnoughReserve;
    const isPandoraBlockedByTimer =
      !player.pandoraUsed &&
      hasEnoughReserve &&
      ((player.timeRemainingMs <= 0 && draft.settings.pandoraCost > 1) ||
        (draft.timeoutDebuff?.type === 'opponent_picks' && draft.timeoutDebuff.victimSide === side));

    let pandoraSubLabel: string;
    if (player.pandoraUsed && player.pandoraCard) {
      const shortName = player.pandoraCard.name.split(' ').slice(-1)[0] ?? player.pandoraCard.name;
      pandoraSubLabel = shortName;
    } else if (isPandoraBlockedByReserve) {
      pandoraSubLabel = 'Резерв';
    } else if (isPandoraBlockedByTimer) {
      pandoraSubLabel = 'Блок';
    } else if (canClickPandora) {
      pandoraSubLabel = 'Открыть!';
    } else {
      pandoraSubLabel = 'В пик';
    }

    return (
      <div className="draft-ban-shelf">
        {/* Узкая вертикальная подпись БАНЫ слева (не ворует высоту у карт) */}
        <span
          className={`draft-ban-shelf__label ${
            isRed ? 'text-rose-300/75' : 'text-sky-300/75'
          }`}
        >
          БАНЫ
        </span>

        {/* 4 крупных вертикальных слота: 3 слота банов + 1 вертикальная карточка Пандоры */}
        <div className="draft-ban-shelf__grid">
          {[0, 1, 2].map((idx) => {
            const card = bannedCards[idx];
            if (card) {
              return (
                <div key={card.id} className="draft-ban-slot">
                  <FutCard
                    card={card}
                    size="board"
                    showGgRating={false}
                    visualState="banned"
                    allowInspectClick={session.isWatchSpectator}
                    onCardClick={session.isWatchSpectator ? handleBoardCardClick : undefined}
                    onCardMouseEnter={handleBoardCardMouseEnter}
                    onCardMouseLeave={handleBoardCardMouseLeave}
                    disabledReason={`Забанил ${player.name}: ${card.name}`}
                  />
                </div>
              );
            }

            return (
              <div
                key={`empty-ban-${side}-${idx}`}
                title={`Слот бана ${idx + 1} (${player.name})`}
                className={`draft-ban-slot rounded-xl border border-dashed ${
                  isRed
                    ? 'border-rose-400/22 bg-rose-500/[0.035] text-rose-400/30'
                    : 'border-sky-400/22 bg-sky-500/[0.035] text-sky-400/30'
                }`}
              >
                <div className="flex flex-col items-center justify-center gap-1">
                  <Ban className="h-5 w-5 opacity-70" />
                  <span className="text-[8px] font-extrabold uppercase tracking-widest opacity-60">
                    БАН {idx + 1}
                  </span>
                </div>
              </div>
            );
          })}

          {/* 4-й слот: полноценная вертикальная карточка Пандоры */}
          <button
            type="button"
            disabled={!canClickPandora}
            onClick={() => void session.dispatchDraftAction({ type: 'OPEN_PANDORA' })}
            title={
              player.pandoraUsed && player.pandoraCard
                ? `Ящик Пандоры открыт: ${player.pandoraCard.name} (${player.pandoraCard.ovr} OVR)`
                : check.message ?? `Открыть Ящик Пандоры за ${draft.settings.pandoraCost} PTS`
            }
            className={`draft-pandora-card border ${
              player.pandoraUsed
                ? 'cursor-default border-amber-400/35 bg-gradient-to-b from-amber-500/18 to-slate-950/85 text-amber-200/90'
                : canClickPandora
                  ? 'draft-pandora-card--ready cursor-pointer border-amber-300/85 bg-gradient-to-b from-amber-500/35 via-amber-500/20 to-slate-950/90 text-amber-100 shadow-[0_0_20px_rgba(251,191,36,0.35)]'
                  : isPandoraBlockedByReserve || isPandoraBlockedByTimer
                    ? 'cursor-not-allowed border-white/10 bg-slate-950/75 text-slate-500 opacity-65'
                    : 'cursor-default border-amber-500/28 bg-gradient-to-b from-amber-500/12 to-slate-950/85 text-slate-300'
            }`}
          >
            <span
              className={`rounded-md px-1.5 py-0.5 text-[9px] font-black uppercase tracking-wider draft-tabular ${
                canClickPandora
                  ? 'bg-amber-300 text-slate-950'
                  : player.pandoraUsed
                    ? 'bg-amber-400/20 text-amber-200'
                    : 'bg-white/[0.08] text-amber-200/80'
              }`}
            >
              {draft.settings.pandoraCost} PTS
            </span>

            <div className="flex flex-col items-center justify-center gap-0.5">
              {isPandoraBlockedByReserve || isPandoraBlockedByTimer ? (
                <Lock className="h-6 w-6 text-slate-500 xl:h-7 xl:w-7" />
              ) : (
                <Dices
                  className={`h-6 w-6 xl:h-8 xl:w-8 ${
                    canClickPandora ? 'text-amber-200 drop-shadow-[0_0_10px_rgba(251,191,36,0.7)]' : 'text-amber-300/75'
                  }`}
                />
              )}
              <span className="text-[9px] font-black uppercase tracking-wider text-amber-200/95 xl:text-[10px]">
                Пандора
              </span>
            </div>

            <span
              className={`w-full truncate rounded px-1 py-0.5 text-[9px] font-extrabold leading-tight ${
                canClickPandora
                  ? 'bg-amber-400/25 text-amber-100'
                  : player.pandoraUsed
                    ? 'bg-emerald-500/15 text-emerald-200'
                    : isPandoraBlockedByReserve || isPandoraBlockedByTimer
                      ? 'bg-rose-500/15 text-rose-300/90'
                      : 'bg-white/[0.05] text-slate-400'
              }`}
            >
              {pandoraSubLabel}
            </span>
          </button>
        </div>
      </div>
    );
  };

  /** Рендерит левую (RED) или правую (BLUE) колонку игрока */
  const renderPlayerColumn = (side: PlayerSide) => {
    const isRed = side === 'RED';
    const player = draft.players[side];
    const isInProgress = draft.status === 'IN_PROGRESS' && !draft.isPaused && !isRoundIntroOpen;
    const isChooserActive = isInProgress && effectiveChooserSide === side;
    const isOpponentPickVictim = isInProgress && !!pickAccess?.forcedOpponentPickReason && pickAccess.targetSide === side;
    const isOpponentPickChooser = isInProgress && !!pickAccess?.forcedOpponentPickReason && pickAccess.actingSide === side;
    const isMySide =
      session.appMode === 'ONLINE' && !session.isWatchSpectator && session.identity?.side === side;

    const lowTime = player.timeRemainingMs > 0 && player.timeRemainingMs < 60_000;
    const timeExpired = player.timeRemainingMs <= 0;
    const sideMaxPickCost = pickAccess?.targetSide === side && activePickBudgetCap !== null
      ? activePickBudgetCap : getMaxAllowedPickCost(draft, side);
    const sideOnlyCostOne = pickAccess?.targetSide === side ? activeOnlyCostOneCap : null;
    const effectiveMaxCap =
      sideOnlyCostOne !== null ? Math.min(sideOnlyCostOne, sideMaxPickCost) : sideMaxPickCost;
    const showMaxCapHint =
      draft.status === 'IN_PROGRESS' && !(budgetTakeover && isOpponentPickVictim) && (effectiveMaxCap < 15 || sideOnlyCostOne !== null);

    const chemTotal = player.optimalSquad.totalChemistry;
    const chemColor =
      chemTotal >= 28 ? 'text-emerald-300' : chemTotal >= 18 ? 'text-sky-300' : 'text-amber-300';

    const statusStrip = (
      <div className={`draft-status-strip ${obsWebcams ? 'border-t border-white/10' : ''}`}>
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              isRed
                ? 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.85)]'
                : 'bg-sky-400 shadow-[0_0_8px_rgba(56,189,248,0.85)]'
            }`}
          />
          <h3 className="truncate text-xs font-black tracking-tight text-white xl:text-sm">
            {player.name}
          </h3>
          {isMySide && (
            <span className="rounded border border-white/15 bg-white/10 px-1 text-[9px] font-bold text-slate-200">
              Вы
            </span>
          )}
          {isChooserActive && (
            <span
              className={`shrink-0 rounded px-1.5 py-[1px] text-[9px] font-black uppercase tracking-wide ${
                isRed ? 'bg-rose-500/30 text-rose-200' : 'bg-sky-500/30 text-sky-200'
              }`}
            >
              {isOpponentPickChooser ? 'За врага' : 'Ход'}
            </span>
          )}
          {isOpponentPickVictim && (
            <span className="shrink-0 rounded bg-amber-500/25 px-1.5 py-[1px] text-[9px] font-black uppercase text-amber-200">
              Штраф
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 draft-tabular">
          <div
            className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs font-black transition ${
              draft.isPaused
                ? 'border-amber-400/55 bg-amber-500/15 text-amber-100'
                : timeExpired
                  ? 'border-rose-500/75 bg-rose-600/30 text-rose-100'
                  : lowTime
                    ? 'animate-pulse border-rose-400/80 bg-rose-500/28 text-rose-100'
                    : 'border-white/12 bg-white/[0.05] text-white'
            }`}
            title={timeExpired ? 'Время вышло' : 'Оставшееся время'}
          >
            <Clock className="h-3 w-3 shrink-0 opacity-80" />
            <span>{formatClock(player.timeRemainingMs)}</span>
          </div>

          <div
            className="inline-flex items-center gap-1 rounded-md border border-amber-400/30 bg-amber-500/14 px-1.5 py-0.5 text-xs font-black text-amber-200"
            title={budgetTakeover && isOpponentPickVictim ? 'Игрока выбирает соперник' : `Баланс: ${player.budget} PTS · Макс. допустимая цена на пик: ${effectiveMaxCap} PTS`}
          >
            <Coins className="h-3 w-3 shrink-0 text-amber-300" />
            <span>{player.budget}</span>
            {showMaxCapHint && (
              <span className="rounded bg-amber-950/85 px-1 text-[9px] font-extrabold text-amber-300">
                ≤{effectiveMaxCap}
              </span>
            )}
          </div>

          <div className="inline-flex items-center gap-0.5 rounded-md border border-white/12 bg-white/[0.04] px-1.5 py-0.5 text-[11px] font-extrabold">
            <span className={chemColor}>{chemTotal}</span>
            <span className="text-[9px] text-slate-500">/33</span>
            <DraftSideChemDelta
              hoverStore={hoverStore}
              isPreviewSide={previewSide === side}
              currentRound={currentRound}
              player={player}
              side={side}
            />
          </div>
        </div>
      </div>
    );

    return (
      <aside
        className={`draft-player-col ${isRed ? 'draft-player-col--red' : 'draft-player-col--blue'} ${
          isChooserActive ? 'draft-player-col--active' : ''
        }`}
      >
        {/* 1. Единый broadcast-блок: полноширинная вебка OBS (если вкл) + плотная полоса статуса (32px) */}
        <div
          className={`draft-webcam-block ${
            obsWebcams && isChooserActive
              ? isRed
                ? 'border-rose-400/75 shadow-[0_0_20px_rgba(244,63,94,0.28)]'
                : 'border-sky-400/75 shadow-[0_0_20px_rgba(56,189,248,0.28)]'
              : ''
          }`}
        >
          {obsWebcams && (
            <div className="draft-webcam-frame" data-draft-webcam={side}>
              {/* Уголки-ориентиры для наложения камеры в OBS */}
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

              {isChooserActive && (
                <div
                  className={`absolute right-2.5 top-2 rounded-md px-2 py-0.5 text-[9px] font-black uppercase tracking-wider ${
                    isRed ? 'bg-rose-500/85 text-white' : 'bg-sky-400/90 text-slate-950'
                  }`}
                >
                  {isOpponentPickChooser ? 'ПИК ЗА СОПЕРНИКА' : 'АКТИВНЫЙ ХОД'}
                </div>
              )}
            </div>
          )}

          {statusStrip}
        </div>

        {/* 2. Крупная полка «Баны (3 вертикальные карты) + вертикальная карточка Пандоры» */}
        {renderBansAndPandoraShelf(side)}

        {/* 3. Мини-поле состава на всю оставшуюся высоту колонки */}
        <DraftSidePitch
          hoverStore={hoverStore}
          isPreviewSide={previewSide === side}
          side={side}
          player={player}
          currentRound={currentRound}
          currentRoundSlotIds={currentRound.slotIdsBySide?.[side] ?? currentRound.slotIds}
          isPaused={draft.isPaused}
          isActiveTurn={isChooserActive}
          isMySide={isMySide}
          onPitchCardHover={handlePitchCardHover}
          onPitchCardLeave={handlePitchCardLeave}
          canSwapSlots={
            !session.isWatchSpectator &&
            !draft.isPaused &&
            (session.appMode === 'LOCAL' ||
              (draft.controlMode === 'HOST_ONLY'
                ? session.isHost
                : session.identity?.side === side))
          }
          onSwapSlots={isRed ? handleSwapSlotsRed : handleSwapSlotsBlue}
        />
      </aside>
    );
  };

  return (
    <div className="draft-broadcast-root">
      <div className="draft-broadcast-shell">
        {/* ==================== 1. ВЕЩАТЕЛЬНАЯ ШАПКА (~48px) С КРУПНОЙ ШКАЛОЙ ХОДОВ ПО ЦЕНТРУ ==================== */}
        <header className="flex min-h-[48px] flex-wrap items-center justify-between gap-2 rounded-xl border border-white/[0.1] bg-[#0c1222]/[0.96] px-3 py-1 lg:h-[48px] lg:flex-nowrap">
          {/* Слева: Раунд + крупный статус хода / дебаффа */}
          <div className="flex shrink-0 items-center gap-2">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-slate-950/85 px-2.5 py-1 text-xs font-black uppercase tracking-wider text-slate-100 draft-tabular xl:text-[13px]">
              <span>
                Р{currentRound.roundNumber}/{draft.rounds.length}
              </span>
              <span className="hidden text-sky-300 md:inline">
                · {formatRoundPositions(currentRound.positions)}
              </span>
            </span>

            <span
              role="status"
              title={topTurnStatus.title}
              className={`inline-flex shrink-0 items-center rounded-lg border px-2.5 py-1 font-black uppercase ${budgetTakeover ? 'max-w-[340px] text-[11px] leading-tight xl:text-xs' : 'max-w-[270px] truncate text-xs tracking-wide xl:text-[13px]'} ${topTurnStatus.accent}`}
            >
              <span className={budgetTakeover ? 'whitespace-normal' : 'truncate'}>{topTurnStatus.text}</span>
            </span>

            {draft.settings.poolLabel && draft.settings.poolLabel !== 'Все лиги' && (
              <span
                title={`Пул лиг: ${draft.settings.poolLabel}`}
                className="hidden max-w-[190px] shrink-0 truncate rounded-lg border border-sky-400/35 bg-sky-500/12 px-2 py-1 text-[11px] font-bold text-sky-100 2xl:inline-flex"
              >
                {draft.settings.poolLabel}
              </span>
            )}

            {(() => {
              const roundMinPace = getEffectiveMinPaceForRound(
                draft.settings.paceFilter,
                draft.currentRoundIndex,
              );
              if (roundMinPace === null) return null;
              return (
                <span
                  data-testid="active-pace-badge"
                  title={`Фильтр скорости в раунде ${currentRound.roundNumber}: полевые от ${roundMinPace} PAC (не влияет на ВРТ)`}
                  className="inline-flex shrink-0 items-center rounded-lg border border-emerald-400/45 bg-emerald-500/15 px-2 py-1 font-mono text-[11px] font-extrabold text-emerald-200"
                >
                  PAC {roundMinPace}+
                </span>
              );
            })()}

            {activePickBudgetCap !== null &&
              !draft.isPaused &&
              !draft.timeoutDebuff &&
              activePickRemainingAfter > 0 &&
              activePickBudgetCap === getMaxAllowedPickCost(draft, turn!.side) &&
              activePickBudgetCap < 15 && (
                <span
                  title={`После текущего хода останется ещё ${activePickRemainingAfter} пик(а/ов) минимум по 1 PT`}
                  className="hidden shrink-0 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[11px] font-extrabold text-amber-200 2xl:inline-flex"
                >
                  Резерв ≤{activePickBudgetCap}
                </span>
              )}
          </div>

          {/* По центру свободного пространства: крупная читаемая линия очерёдности ходов */}
          <div className="flex min-w-0 flex-1 items-center justify-center gap-2">
            <EventTape
              orientation="horizontal"
              steps={currentRound.turnTape}
              currentStepIndex={draft.currentStepIndex}
              isDraftFinished={draft.status === 'FINISHED'}
            />

            {draft.status === 'FINISHED' && (
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenSummary && (
                  <button
                    type="button"
                    onClick={onOpenSummary}
                    className="inline-flex items-center gap-1 rounded-lg bg-amber-400 px-2.5 py-1 text-xs font-black text-slate-950 transition hover:bg-amber-300"
                  >
                    <Trophy className="h-3.5 w-3.5" />
                    Итоги
                  </button>
                )}
                {session.isHost && (
                  <button
                    type="button"
                    onClick={() => void session.returnToLobby()}
                    className="rounded-lg bg-emerald-400 px-2.5 py-1 text-xs font-black text-slate-950 transition hover:bg-emerald-300"
                  >
                    Новый
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Справа: Вебки/OBS + компактные контролы */}
          <div className="flex shrink-0 items-center justify-end gap-1.5">
            <button
              type="button"
              onClick={handleToggleObsWebcams}
              title={
                obsWebcams
                  ? 'Выключить 16:9 рамки под веб-камеры OBS (расширит поля)'
                  : 'Включить режим вебок OBS (крупные 16:9 рамки во всю ширину колонок)'
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-bold transition ${
                obsWebcams
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-100 shadow-[0_0_12px_rgba(56,189,248,0.2)]'
                  : 'border-white/10 bg-white/[0.04] text-slate-300 hover:bg-white/[0.09] hover:text-white'
              }`}
            >
              {obsWebcams ? <Video className="h-3.5 w-3.5 text-sky-300" /> : <VideoOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">Вебки / OBS</span>
            </button>

            {session.isHost && (
              <div
                className="inline-flex items-center rounded-lg border border-white/12 bg-slate-950/80 p-0.5"
                title="Переключение управления на лету без сброса партии"
              >
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    void session.setControlMode('PLAYERS');
                  }}
                  className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold transition ${
                    draft.controlMode === 'PLAYERS'
                      ? 'bg-sky-500/30 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  Игроки
                </button>
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    void session.setControlMode('HOST_ONLY');
                  }}
                  className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-bold transition ${
                    draft.controlMode === 'HOST_ONLY'
                      ? 'bg-amber-500/30 text-amber-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Crown className="h-3 w-3" />
                  Ведущий
                </button>
              </div>
            )}

            {session.isWatchSpectator ? (
              <div className="inline-flex items-center gap-1">
                <span className="inline-flex items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/15 px-2 py-0.5 text-[10px] font-extrabold text-sky-100 draft-tabular">
                  <Eye className="h-3 w-3 text-sky-300" />
                  <span>{draft.isPaused ? 'ПАУЗА' : 'LIVE'}</span>
                  <span className="rounded bg-slate-950/75 px-1 text-sky-200">
                    👁 {session.spectatorCount}
                  </span>
                </span>
                <div
                  className="inline-flex items-center rounded-lg border border-white/10 bg-slate-950/80 p-0.5 text-[10px] font-bold"
                  title="Состав для превью химии при наведении"
                >
                  <button
                    type="button"
                    onClick={() => setSpectatorPreviewMode('RED')}
                    className={`rounded-md px-1.5 py-0.5 transition ${
                      previewSide === 'RED'
                        ? 'bg-rose-500/30 text-rose-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Кр.
                  </button>
                  <button
                    type="button"
                    onClick={() => setSpectatorPreviewMode('BLUE')}
                    className={`rounded-md px-1.5 py-0.5 transition ${
                      previewSide === 'BLUE'
                        ? 'bg-sky-500/30 text-sky-100'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    Син.
                  </button>
                </div>
              </div>
            ) : (
              session.isSpectatorNow && (
                <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-bold text-amber-200">
                  <Eye className="h-3 w-3" />
                  Ведущий
                </span>
              )
            )}

            {session.isHost && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    void session.dispatchDraftAction({ type: 'TOGGLE_PAUSE' });
                  }}
                  title={draft.isPaused ? 'Продолжить (Space)' : 'Пауза (Space)'}
                  className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[11px] font-semibold transition ${
                    draft.isPaused
                      ? 'border-amber-400/60 bg-amber-500/25 text-amber-100'
                      : 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/[0.09]'
                  }`}
                >
                  {draft.isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  <span className="hidden xl:inline">{draft.isPaused ? 'Старт' : 'Пауза'}</span>
                </button>

                <div className="inline-flex items-center rounded-lg border border-white/10 bg-white/[0.03] p-0.5">
                  <button
                    type="button"
                    disabled={!(draft.canUndo ?? draft.history.length > 0)}
                    onClick={() => {
                      soundEngine.playClick();
                      void session.dispatchDraftAction({ type: 'UNDO' });
                    }}
                    title={
                      draft.lastActionLabel
                        ? `Откатить: ${draft.lastActionLabel} (Ctrl+Z)`
                        : 'Нет ходов для отката'
                    }
                    className="rounded-md p-1 text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    disabled={!(draft.canRedo ?? draft.future.length > 0)}
                    onClick={() => {
                      soundEngine.playClick();
                      void session.dispatchDraftAction({ type: 'REDO' });
                    }}
                    title="Повторить ход (Ctrl+Y)"
                    className="rounded-md p-1 text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <Redo2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </>
            )}

            <button
              type="button"
              onClick={handleToggleMute}
              title="Звук (M)"
              className={`inline-flex items-center justify-center rounded-lg border p-1 transition ${
                isMuted
                  ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                  : 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/[0.09]'
              }`}
            >
              {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>

            {session.isHost && session.appMode === 'ONLINE' && watchShareUrl && (
              <button
                type="button"
                onClick={() => void handleCopyWatchLink()}
                title="Скопировать ссылку для наблюдателей (только просмотр)"
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/35 bg-sky-500/12 px-2 py-0.5 text-[11px] font-bold text-sky-100 transition hover:bg-sky-500/22 draft-tabular"
              >
                {copiedWatchLink ? (
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-sky-300" />
                )}
                <span>👁 {session.spectatorCount}</span>
                <span className="hidden 2xl:inline">
                  {copiedWatchLink ? 'Скопировано' : 'Зрителям'}
                </span>
              </button>
            )}

            {session.isHost && (
              <button
                type="button"
                onClick={onOpenSettings}
                title="Настройки и конструктор"
                className="inline-flex items-center justify-center rounded-lg border border-white/10 bg-white/[0.04] p-1 text-slate-200 transition hover:bg-white/[0.09]"
              >
                <Settings className="h-3.5 w-3.5" />
              </button>
            )}

            {session.appMode === 'ONLINE' &&
              (session.cloudTransportMode === 'https_fallback' ||
                session.cloudTransportMode === 'relay_polling') && (
              <span
                data-testid="draft-https-fallback-pill"
                title={
                  session.cloudTransportMode === 'relay_polling'
                    ? 'Синхронизация через релей-сервер (HTTP Long-Polling)'
                    : 'WebSocket нестабилен — синхронизация идёт напрямую через HTTPS (резерв)'
                }
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-100"
              >
                {session.cloudTransportMode === 'relay_polling' ? 'relay (polling)' : 'HTTPS (резерв)'}
              </span>
            )}

            {session.appMode === 'ONLINE' && !session.isWatchSpectator && (
              <span
                title={
                  opponentConnected
                    ? `Соперник в сети (${session.opponentParticipant?.name ?? ''})`
                    : 'Соперник отключён или ещё не зашёл'
                }
                className="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-slate-950/75 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300"
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    opponentConnected
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                      : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.9)]'
                  }`}
                />
              </span>
            )}
          </div>
        </header>

        {/* ==================== 2. ЕДИНАЯ 3-КОЛОНОЧНАЯ СЕТКА (LEFT | BOARD | RIGHT) ==================== */}
        <main
          className="draft-broadcast-grid"
          style={{ '--board-tier-count': boardTiers.length } as CSSProperties}
        >
          {/* ЛЕВЫЙ ИГРОК (КРАСНЫЙ) */}
          {renderPlayerColumn('RED')}

          {/* ЦЕНТРАЛЬНАЯ ВИТРИНА ПИКА (6 крупных строк карт на всю высоту без лишней подшапки) */}
          <DraftBoardShowcase
            boardTiers={boardTiers}
            tierCardsByTier={tierCardsByTier}
            cardEvalById={cardEvalById}
            pickedCardIds={currentRound.pickedCardIds}
            tierBlockedByTier={tierBlockedByTier}
            activeOnlyCostOneCap={activeOnlyCostOneCap}
            activePickBudgetCap={activePickBudgetCap}
            isWatchSpectator={session.isWatchSpectator}
            roundIntro={roundIntroOverlay}
            onCardClick={handleBoardCardClick}
            onCardMouseEnter={handleBoardCardMouseEnter}
            onCardMouseLeave={handleBoardCardMouseLeave}
          />

          {/* ПРАВЫЙ ИГРОК (СИНИЙ) */}
          {renderPlayerColumn('BLUE')}
        </main>
      </div>

      {/* Предупреждение о несовпадении версий сайта и хоста */}
      {session.isBuildMismatch && (
        <div className="fixed left-1/2 top-14 z-40 max-w-[92vw] -translate-x-1/2 shadow-2xl">
          <BuildMismatchBanner
            isBuildMismatch={session.isBuildMismatch}
            hostBuildId={session.hostBuildId}
            clientBuildId={session.clientBuildId ?? getClientBuildId()}
            compact
          />
        </div>
      )}

      {/* Плавающий тост ошибок / мягких подсказок */}
      {(session.errorMessage || softHint) && (
        <div className="fixed bottom-4 left-1/2 z-40 flex max-w-[92vw] -translate-x-1/2 flex-wrap items-center gap-2.5 rounded-xl border border-rose-400/45 bg-slate-950/[0.97] px-4 py-2 text-xs font-semibold text-rose-100 shadow-2xl">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
          <span>{session.errorMessage ?? softHint}</span>
          {session.errorMessage && (
            <>
              <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} compact />
              <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} compact />
            </>
          )}
          <button
            type="button"
            onClick={() => {
              session.clearError();
              setSoftHint(null);
            }}
            aria-label="Закрыть уведомление"
            className="text-amber-200/80 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Плавающий статус выбора слота соперником */}
      {!draft.isPaused && draft.pendingSlotSelection && !session.canActNow && (
        <div className="pointer-events-none fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-sky-400/40 bg-slate-950/[0.97] px-4 py-2 text-center text-xs font-semibold text-sky-100 shadow-2xl">
          {draft.players[draft.pendingSlotSelection.side].name} выбирает позицию на поле для{' '}
          <strong>{pendingCard?.name ?? 'мультипозиционного игрока'}</strong>...
        </div>
      )}

      {/* Изолированное всплывающее крупное превью карточки со всеми 6 статами, GG и ценой */}
      <DraftHoverTooltipLayer
        hoverStore={hoverStore}
        suppressed={Boolean(pandoraModalEvent) || (!draft.isPaused && Boolean(draft.pendingSlotSelection))}
        showGgRating={draft.settings.showGgRating !== false}
        currentRound={currentRound}
        previewSide={previewSide}
        previewPlayer={draft.players[previewSide]}
        cardEvalById={cardEvalById}
        evaluateBoardCard={evaluateBoardCard}
        isWaitingOpponentTurn={isWaitingOpponentTurn}
      />

      {draft.pendingSlotSelection && pendingCard && session.canActNow && (
        <SlotSelectionModal
          pending={draft.pendingSlotSelection}
          card={pendingCard}
          formation={draft.players[draft.pendingSlotSelection.side].formation}
          onSelectSlot={(slotId) => {
            soundEngine.playClick();
            void session.dispatchDraftAction({ type: 'SELECT_SLOT', slotId });
          }}
          onCancel={() => {
            soundEngine.playClick();
            void session.dispatchDraftAction({ type: 'CANCEL_SLOT_SELECTION' });
          }}
        />
      )}

      <PandoraModal event={pandoraModalEvent} onClose={() => setPandoraModalEvent(null)} />

      {session.isWatchSpectator && spectatorToast && (
        <div
          role="status"
          className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-sky-400/40 bg-slate-950/95 px-4 py-2 text-xs font-bold text-sky-100 shadow-2xl"
        >
          👁 {spectatorToast}
        </div>
      )}

      {session.isWatchSpectator && pinnedSpectatorCard && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 p-4 backdrop-blur-sm"
          onClick={() => setPinnedSpectatorCard(null)}
        >
          <div
            className="relative flex flex-col items-center gap-3 rounded-3xl border border-sky-400/35 bg-[#0b1120]/95 p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={() => setPinnedSpectatorCard(null)}
              aria-label="Закрыть просмотр карточки"
              className="absolute right-3 top-3 rounded-lg border border-white/10 bg-white/5 p-1 text-slate-300 hover:bg-white/15"
            >
              <X className="h-4 w-4" />
            </button>
            <FutCard
              card={pinnedSpectatorCard}
              size="preview"
              showGgRating={draft.settings.showGgRating !== false}
            />
            <div className="text-center text-xs text-slate-300">
              <p className="font-bold text-white">
                {pinnedSpectatorCard.name} · {pinnedSpectatorCard.ovr} OVR (
                {pinnedSpectatorCard.positions.join(' / ')})
              </p>
              <p className="mt-0.5 text-slate-400">
                {pinnedSpectatorCard.clubName} · {pinnedSpectatorCard.leagueName} ·{' '}
                {pinnedSpectatorCard.nationName}
              </p>
              <p className="mt-1 font-semibold text-amber-300 draft-tabular">
                Тир: {pinnedSpectatorCard.tierCost} PTS
                {Number.isFinite(pinnedSpectatorCard.effectiveGgr ?? pinnedSpectatorCard.ggRating)
                  ? ` · ${
                      pinnedSpectatorCard.effectiveGgrPosition
                        ? `${getPositionLabel(pinnedSpectatorCard.effectiveGgrPosition)} `
                        : ''
                    }GG ${(pinnedSpectatorCard.effectiveGgr ?? pinnedSpectatorCard.ggRating)!.toFixed(2)}`
                  : ''}
                {pinnedSpectatorCard.coinPrice > 0
                  ? ` · ${pinnedSpectatorCard.coinPrice.toLocaleString('ru-RU')} монет`
                  : ''}
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
