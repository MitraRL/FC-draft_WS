import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Copy,
  Crown,
  Eye,
  Pause,
  Play,
  Redo2,
  Settings,
  Sparkles,
  Trophy,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { previewCardImpact } from '@shared/engine/chemistryEngine';
import {
  canOpenPandora,
  getCardPickability,
  getEffectiveTurnChooserSide,
  getMaxAllowedPickCost,
  getPlayerAllCards,
  getRemainingEmptySlotsCount,
  getRemainingPicksAfterCurrent,
} from '@shared/engine/draftEngine';
import type {
  ChemLinkType,
  DraftCard,
  PlayerSide,
  Position,
  TierCost,
} from '@shared/types';
import { soundEngine } from '../engine/soundEngine';
import type { DraftSessionController } from '../hooks/useDraftSession';
import { CardHoverTooltip } from './CardHoverTooltip';
import { EventTape } from './EventTape';
import { FutCard, type FutCardVisualState } from './FutCard';
import { PandoraModal, type PandoraRevealEvent } from './PandoraModal';
import { SlotSelectionModal } from './SlotSelectionModal';
import { TacticalPitch, type PitchCardHoverPayload } from './TacticalPitch';

/** 3 ряда по 10 карт: слева тиры 15 / 10 / 3 PTS, справа 12 / 5 / 1 PT */
const BOARD_ROWS: readonly { leftTier: TierCost; rightTier: TierCost }[] = [
  { leftTier: 15, rightTier: 12 },
  { leftTier: 10, rightTier: 5 },
  { leftTier: 3, rightTier: 1 },
];

const TIER_STYLES: Record<TierCost, string> = {
  15: 'border-amber-300/60 bg-amber-500/20 text-amber-200',
  12: 'border-fuchsia-400/50 bg-fuchsia-500/20 text-fuchsia-200',
  10: 'border-sky-400/50 bg-sky-500/20 text-sky-200',
  5: 'border-emerald-400/45 bg-emerald-500/15 text-emerald-200',
  3: 'border-indigo-400/45 bg-indigo-500/15 text-indigo-200',
  1: 'border-slate-400/35 bg-slate-500/15 text-slate-300',
};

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

export interface DraftStageProps {
  session: DraftSessionController;
  onOpenSettings: () => void;
  onOpenSummary?: () => void;
}

/**
 * Главный экран драфта EA FC 27 Fantasy Draft в стиле dark frosted-glass:
 * 1) Верхняя панель статуса, тумблер режимов, кнопки хоста, лотки банов и Ящик Пандоры;
 * 2) Центральная доска 3×10 (слева 15/10/3, справа 12/5/1) + вертикальная лента событий;
 * 3) Два тактических поля (Красный слева, Синий справа) с 12-м слотом, живым HUD и превью при наведении.
 */
export function DraftStage({ session, onOpenSettings, onOpenSummary }: DraftStageProps) {
  const draft = session.draft!;
  const currentRound = draft.rounds[draft.currentRoundIndex] ?? draft.rounds[draft.rounds.length - 1]!;
  const turn = draft.currentTurn;

  // Локальное состояние UI: наведение на доску или мини-карту поля, звук, модалка Пандоры
  const [hoveredCard, setHoveredCard] = useState<DraftCard | null>(null);
  const [hoveredPitchPayload, setHoveredPitchPayload] = useState<PitchCardHoverPayload | null>(null);
  const [hoverAnchor, setHoverAnchor] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [softHint, setSoftHint] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(() => soundEngine.isMuted());
  const [pandoraModalEvent, setPandoraModalEvent] = useState<PandoraRevealEvent | null>(null);
  const [copiedWatchLink, setCopiedWatchLink] = useState(false);
  const [pinnedSpectatorCard, setPinnedSpectatorCard] = useState<DraftCard | null>(null);
  const [spectatorToast, setSpectatorToast] = useState<string | null>(null);
  const lastLogIdRef = useRef<string | null>(
    draft.actionLog[draft.actionLog.length - 1]?.id ?? null,
  );

  const [spectatorPreviewMode, setSpectatorPreviewMode] = useState<'AUTO' | 'RED' | 'BLUE'>('AUTO');

  const watchShareUrl =
    session.lobby?.cloudLinks?.spectatorUrl ??
    session.lobby?.tunnel.watchUrl ??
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
    const t = window.setTimeout(() => setSoftHint(null), 2200);
    return () => window.clearTimeout(t);
  }, [softHint]);

  useEffect(() => {
    if (draft.isPaused || draft.players[pandoraModalEvent?.side ?? 'RED'].pandoraCard?.id !== pandoraModalEvent?.card.id) {
      setPandoraModalEvent(null);
    }
  }, [draft.isPaused, draft.players, pandoraModalEvent]);

  const handleToggleMute = useCallback(() => {
    const nextMuted = soundEngine.toggleMute();
    setIsMuted(nextMuted);
  }, []);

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
  }, [handleToggleMute, session]);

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

    return { redBannedCards: red, blueBannedCards: blue };
  }, [currentRound.bannedCardIds, currentRound.cards, currentRound.turnTape]);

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
      return session.identity.side;
    }
    return draft.currentTurn?.side ?? 'RED';
  }, [
    draft.controlMode,
    draft.currentTurn?.side,
    session.appMode,
    session.identity,
    session.isWatchSpectator,
    spectatorPreviewMode,
  ]);

  const hoverPreview = useMemo(() => {
    if (!hoveredCard) return null;
    if (
      currentRound.bannedCardIds.includes(hoveredCard.id) ||
      Boolean(currentRound.pickedCardIds[hoveredCard.id])
    ) {
      return null;
    }
    const targetPlayer = draft.players[previewSide];
    const currentCards = getPlayerAllCards(targetPlayer);
    return previewCardImpact(
      currentCards,
      hoveredCard,
      targetPlayer.formation,
      draft.settings.useOptimalManager,
    );
  }, [
    currentRound.bannedCardIds,
    currentRound.pickedCardIds,
    draft.players,
    draft.settings.useOptimalManager,
    hoveredCard,
    previewSide,
  ]);

  const highlightedLinksMap = useMemo(() => {
    const map = new Map<string, ChemLinkType[]>();
    if (!hoverPreview) return map;
    for (const item of hoverPreview.links) {
      map.set(item.cardId, item.linkTypes);
    }
    return map;
  }, [hoverPreview]);

  const emptyLinksMap = useMemo(() => new Map<string, ChemLinkType[]>(), []);

  const effectiveChooserSide = useMemo(() => getEffectiveTurnChooserSide(draft), [draft]);

  const isWaitingOpponentTurn = Boolean(
    session.appMode === 'ONLINE' &&
      !session.isWatchSpectator &&
      draft.controlMode === 'PLAYERS' &&
      draft.status === 'IN_PROGRESS' &&
      !draft.isPaused &&
      turn &&
      session.identity?.side !== effectiveChooserSide,
  );

  const activePickBudgetCap = useMemo(() => {
    if (draft.status !== 'IN_PROGRESS' || !turn || turn.type !== 'PICK') return null;
    return getMaxAllowedPickCost(draft, turn.side);
  }, [draft, turn]);

  const activePickRemainingAfter = useMemo(() => {
    if (draft.status !== 'IN_PROGRESS' || !turn || turn.type !== 'PICK') return 0;
    return getRemainingPicksAfterCurrent(draft, turn.side);
  }, [draft, turn]);

  const activeOnlyCostOneCap = useMemo(() => {
    if (draft.status !== 'IN_PROGRESS' || !turn || turn.type !== 'PICK') return null;
    if (draft.timeoutDebuff?.type === 'only_cost_1' && draft.timeoutDebuff.victimSide === turn.side) {
      return draft.timeoutDebuff.effectiveMaxCost ?? 1;
    }
    const mode = draft.settings.timeoutDebuffMode ?? 'only_cost_1';
    if (!draft.timeoutDebuff && draft.players[turn.side].timeRemainingMs <= 0 && mode === 'only_cost_1') {
      return 1;
    }
    return null;
  }, [draft, turn]);

  const evaluateBoardCard = useCallback(
    (card: DraftCard): { visualState: FutCardVisualState; reason: string | null } => {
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
          reason: `⏰ Время вышло! Доступны только игроки за ${activeOnlyCostOneCap} балл${activeOnlyCostOneCap === 1 ? '' : 'а'}`,
        };
      }
      if (turn.type === 'PICK' && activePickBudgetCap !== null && card.tierCost > activePickBudgetCap) {
        const isOppPick = draft.timeoutDebuff?.type === 'opponent_picks';
        return {
          visualState: 'locked',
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
      const pickability = getCardPickability(draft, card.id);
      if (pickability.allowed) {
        return { visualState: 'available', reason: null };
      }
      return {
        visualState: 'locked',
        reason: pickability.message ?? 'Карточка недоступна для выбора',
      };
    },
    [
      activeOnlyCostOneCap,
      activePickBudgetCap,
      activePickRemainingAfter,
      currentRound.bannedCardIds,
      currentRound.pickedCardIds,
      draft,
      session.canActNow,
      session.isSpectatorNow,
      session.isWatchSpectator,
      turn,
    ],
  );

  const hoveredCardEvaluation = useMemo(
    () => (hoveredCard ? evaluateBoardCard(hoveredCard) : null),
    [evaluateBoardCard, hoveredCard],
  );

  const handleBoardCardClick = (card: DraftCard) => {
    if (session.isWatchSpectator) {
      setPinnedSpectatorCard((prev) => (prev?.id === card.id ? null : card));
      return;
    }
    const evaluation = evaluateBoardCard(card);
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
  };

  const pendingCard = useMemo(() => {
    if (!draft.pendingSlotSelection) return null;
    return currentRound.cards.find((c) => c.id === draft.pendingSlotSelection?.cardId) ?? null;
  }, [currentRound.cards, draft.pendingSlotSelection]);

  const turnBanner = useMemo(() => {
    if (draft.status === 'FINISHED' || !turn) {
      return {
        text: 'ДРАФТ ЗАВЕРШЁН',
        accent: 'border-emerald-400/50 bg-emerald-500/20 text-emerald-100',
      };
    }

    const isOppPick =
      turn.type === 'PICK' &&
      draft.timeoutDebuff?.type === 'opponent_picks' &&
      draft.timeoutDebuff.victimSide === turn.side;
    const isRedTurn = (isOppPick ? draft.timeoutDebuff!.chooserSide : turn.side) === 'RED';
    const isMyOwnTurn =
      session.appMode === 'ONLINE' &&
      !session.isWatchSpectator &&
      draft.controlMode === 'PLAYERS' &&
      session.identity?.side === effectiveChooserSide;

    const actionText =
      turn.type === 'BAN'
        ? 'БАН'
        : isOppPick
          ? `ПИК ЗА ${turn.side === 'RED' ? 'КРАСНОГО' : 'СИНЕГО'}`
          : turn.requiredPosition === 'GK'
            ? 'ПИК ВРАТАРЯ (GK)'
            : 'ПИК';

    const prefix = isMyOwnTurn
      ? 'ТВОЙ ХОД'
      : isRedTurn
        ? 'ХОД КРАСНОГО'
        : 'ХОД СИНЕГО';

    const accent = draft.isPaused
      ? 'border-amber-400/50 bg-amber-500/20 text-amber-100'
      : isRedTurn
        ? 'border-rose-400/65 bg-rose-500/20 text-rose-100 shadow-[0_0_24px_rgba(244,63,94,0.28)]'
        : 'border-sky-400/65 bg-sky-500/20 text-sky-100 shadow-[0_0_24px_rgba(56,189,248,0.28)]';

    return {
      text: `${draft.isPaused ? 'ПАУЗА · ' : ''}${prefix}: ${actionText}`,
      accent,
    };
  }, [
    draft.controlMode,
    draft.isPaused,
    draft.status,
    session.appMode,
    session.identity?.side,
    turn,
  ]);

  const renderPandoraButton = (side: PlayerSide) => {
    const player = draft.players[side];
    const check = canOpenPandora(draft, side);
    const remainingEmpty = getRemainingEmptySlotsCount(player, player.formation);
    const hasEnoughReserve = player.budget - draft.settings.pandoraCost >= remainingEmpty;

    const canClickPandora =
      check.allowed &&
      session.canActNow &&
      turn?.side === side &&
      turn?.type === 'PICK';

    let statusLine: string;
    if (player.pandoraUsed && player.pandoraCard) {
      const shortName = player.pandoraCard.name.split(' ').slice(-1)[0] ?? player.pandoraCard.name;
      statusLine = `Открыт: ${shortName}`;
    } else if (!hasEnoughReserve) {
      statusLine = 'Недостаточно PTS';
    } else if (player.timeRemainingMs <= 0 && draft.settings.pandoraCost > 1) {
      statusLine = 'Блок (00:00)';
    } else if (check.allowed) {
      statusLine = 'Доступен!';
    } else {
      statusLine = 'Доступен в пик';
    }

    return (
      <button
        type="button"
        disabled={!canClickPandora}
        onClick={() => void session.dispatchDraftAction({ type: 'OPEN_PANDORA' })}
        title={
          player.pandoraUsed && player.pandoraCard
            ? `Ящик Пандоры открыт: ${player.pandoraCard.name} (${player.pandoraCard.ovr} OVR)`
            : check.message ?? `Открыть Ящик Пандоры за ${draft.settings.pandoraCost} PTS`
        }
        className={`group flex min-w-[146px] items-center gap-2 rounded-xl border px-2.5 py-1.5 text-left transition ${
          player.pandoraUsed
            ? 'border-amber-400/30 bg-amber-500/10 text-amber-200/80'
            : canClickPandora
              ? 'cursor-pointer border-amber-300/80 bg-gradient-to-r from-amber-500/35 to-yellow-500/25 text-amber-100 shadow-[0_0_18px_rgba(251,191,36,0.35)] hover:brightness-110'
              : 'cursor-default border-amber-500/25 bg-slate-950/65 text-slate-400'
        }`}
      >
        <div
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
            canClickPandora
              ? 'border-amber-300/70 bg-amber-400/25 text-amber-200'
              : 'border-amber-500/25 bg-amber-500/10 text-amber-400/70'
          }`}
        >
          <Sparkles className="h-4 w-4" />
        </div>
        <div className="min-w-0 leading-tight">
          <div className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wide text-amber-300">
            <span>Пандора</span>
            <span className="rounded bg-amber-400/20 px-1 text-[9px]">
              {draft.settings.pandoraCost} PTS
            </span>
          </div>
          <p className="mt-0.5 truncate text-[10px] font-semibold text-slate-200">{statusLine}</p>
        </div>
      </button>
    );
  };

  const opponentConnected = Boolean(session.opponentParticipant?.connected);

  const renderTierWing = (tier: TierCost, align: 'left' | 'right') => {
    const tierCards = currentRound.cards.filter((c) => c.tierCost === tier);
    const tierEffectiveCap =
      activeOnlyCostOneCap !== null && activePickBudgetCap !== null
        ? Math.min(activeOnlyCostOneCap, activePickBudgetCap)
        : (activeOnlyCostOneCap ?? activePickBudgetCap);
    const tierBlockedByReserve =
      draft.status === 'IN_PROGRESS' &&
      !draft.isPaused &&
      turn?.type === 'PICK' &&
      tierEffectiveCap !== null &&
      tier > tierEffectiveCap;
    const tierPill = (
      <div
        title={
          tierBlockedByReserve
            ? activeOnlyCostOneCap !== null && tier > activeOnlyCostOneCap
              ? `⏰ Время вышло! Доступны только игроки за ${activeOnlyCostOneCap} балл`
              : `Резерв на пики · Макс. цена сейчас: ${activePickBudgetCap} PTS`
            : undefined
        }
        className={`flex w-11 shrink-0 flex-col items-center justify-center rounded-xl border px-1 text-center transition ${
          TIER_STYLES[tier]
        } ${tierBlockedByReserve ? 'opacity-40 grayscale' : ''}`}
      >
        <span className="text-sm font-black leading-none">{tier}</span>
        <span className="mt-0.5 text-[8px] font-extrabold uppercase opacity-80">
          {tier === 1 ? 'PT' : 'PTS'}
        </span>
      </div>
    );

    const cardsGrid = (
      <div className="grid min-w-0 flex-1 grid-cols-5 gap-1.5">
        {tierCards.map((card) => {
          const evalRes = evaluateBoardCard(card);
          return (
            <FutCard
              key={card.id}
              card={card}
              size="board"
              showGgRating={draft.settings.showGgRating}
              visualState={evalRes.visualState}
              pickedBySide={currentRound.pickedCardIds[card.id]}
              disabledReason={evalRes.reason ?? undefined}
              onClick={() => handleBoardCardClick(card)}
              onMouseEnter={(e) => {
                setHoveredPitchPayload(null);
                setHoveredCard(card);
                setHoverAnchor({ x: e.clientX, y: e.clientY });
              }}
              onMouseLeave={() => {
                setHoveredCard((prev) => (prev?.id === card.id ? null : prev));
              }}
            />
          );
        })}
      </div>
    );

    return (
      <div className="flex items-stretch gap-1.5">
        {align === 'left' ? (
          <>
            {tierPill}
            {cardsGrid}
          </>
        ) : (
          <>
            {cardsGrid}
            {tierPill}
          </>
        )}
      </div>
    );
  };

  const handlePitchCardHover = useCallback((payload: PitchCardHoverPayload) => {
    setHoveredCard(null);
    setHoveredPitchPayload(payload);
    setHoverAnchor(payload.anchor);
  }, []);

  const handlePitchCardLeave = useCallback((cardId: string) => {
    setHoveredPitchPayload((prev) => (prev?.card.id === cardId ? null : prev));
  }, []);

  const tooltipCard = hoveredCard ?? hoveredPitchPayload?.card ?? null;

  return (
    <div
      className="min-h-screen bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_40%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_40%),#080c16] px-3 py-2.5 text-slate-100"
      onMouseMove={(e) => {
        if (hoveredCard || hoveredPitchPayload) {
          setHoverAnchor({ x: e.clientX, y: e.clientY });
        }
      }}
    >
      <div className="mx-auto flex max-w-[1680px] flex-col gap-2.5">
        {/* ==================== 1. ВЕРХНЯЯ ПАНЕЛЬ СТАТУСА И УПРАВЛЕНИЯ ==================== */}
        <header className="rounded-2xl border border-white/10 bg-white/[0.04] px-3 py-2.5 backdrop-blur-xl">
          <div className="grid items-center gap-2.5 lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
            <div className="flex flex-wrap items-center gap-2 lg:flex-nowrap">
              {renderPandoraButton('RED')}

              <div className="flex items-center gap-1 rounded-xl border border-rose-500/25 bg-rose-950/25 px-2 py-1">
                <span className="mr-1 text-[9px] font-bold uppercase tracking-wider text-rose-300/80">
                  Баны
                </span>
                {redBannedCards.length > 0 ? (
                  redBannedCards.map((card) => <FutCard key={card.id} card={card} size="mini" />)
                ) : (
                  <span className="px-1 text-[10px] text-slate-500">—</span>
                )}
              </div>
            </div>

            <div className="flex flex-col items-center gap-1.5 lg:w-[580px] xl:w-[650px] 2xl:w-[780px]">
              <div className="flex flex-wrap items-center justify-center gap-2">
                <div
                  className={`rounded-xl border px-4 py-1.5 text-xs font-black uppercase tracking-wider sm:text-sm ${turnBanner.accent}`}
                >
                  {turnBanner.text}
                </div>
                <span className="rounded-xl border border-white/15 bg-slate-950/75 px-3 py-1.5 text-xs font-bold text-slate-200">
                  РАУНД {currentRound.roundNumber}/{draft.rounds.length} ·{' '}
                  <span className="text-sky-300">
                    {formatRoundPositions(currentRound.positions)}
                  </span>
                </span>
                {activePickBudgetCap !== null &&
                  !draft.isPaused &&
                  activePickRemainingAfter > 0 &&
                  activePickBudgetCap < 15 && (
                    <span
                      title={`После текущего хода останется ещё ${activePickRemainingAfter} пик(а/ов) минимум по 1 PT`}
                      className="rounded-xl border border-amber-400/40 bg-amber-500/15 px-2.5 py-1.5 text-[11px] font-bold text-amber-200"
                    >
                      Резерв на пики · макс. {activePickBudgetCap} PTS
                    </span>
                  )}
              </div>

              <div className="flex flex-wrap items-center justify-center gap-1.5 lg:whitespace-nowrap">
                {session.isHost && (
                  <div
                    className="inline-flex items-center rounded-xl border border-white/15 bg-slate-950/80 p-0.5"
                    title="Переключение управления на лету без сброса партии"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.playClick();
                        void session.setControlMode('PLAYERS');
                      }}
                      className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                        draft.controlMode === 'PLAYERS'
                          ? 'bg-sky-500/30 text-white shadow'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      Игроки сами
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        soundEngine.playClick();
                        void session.setControlMode('HOST_ONLY');
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                        draft.controlMode === 'HOST_ONLY'
                          ? 'bg-amber-500/30 text-amber-100 shadow'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      <Crown className="h-3 w-3" />
                      Ведущий<span className="hidden 2xl:inline"> (перехват)</span>
                    </button>
                  </div>
                )}

                {session.isWatchSpectator ? (
                  <div className="inline-flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/45 bg-violet-500/20 px-3 py-1 text-[11px] font-bold text-violet-100">
                      <Eye className="h-3.5 w-3.5 text-violet-300" />
                      👁 НАБЛЮДАТЕЛЬ · {draft.isPaused ? 'ПАУЗА' : 'LIVE'}
                      <span className="ml-1 rounded-md bg-violet-950/70 px-1.5 py-0.5 text-[10px] text-violet-200">
                        👁 {session.spectatorCount}
                      </span>
                    </span>
                    <div
                      className="inline-flex items-center rounded-xl border border-white/10 bg-slate-950/80 p-0.5 text-[10px] font-bold"
                      title="Переключить состав для превью сыгранности при наведении"
                    >
                      <button
                        type="button"
                        onClick={() => setSpectatorPreviewMode('RED')}
                        className={`rounded-lg px-2 py-0.5 transition ${
                          previewSide === 'RED'
                            ? 'bg-rose-500/30 text-rose-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Красный
                      </button>
                      <button
                        type="button"
                        onClick={() => setSpectatorPreviewMode('BLUE')}
                        className={`rounded-lg px-2 py-0.5 transition ${
                          previewSide === 'BLUE'
                            ? 'bg-sky-500/30 text-sky-100'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        Синий
                      </button>
                    </div>
                  </div>
                ) : (
                  session.isSpectatorNow && (
                    <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-[11px] font-bold text-amber-200">
                      <Eye className="h-3.5 w-3.5" />
                      Управление у ведущего (режим просмотра)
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
                      className={`inline-flex items-center gap-1 rounded-xl border px-2.5 py-1 text-[11px] font-semibold transition ${
                        draft.isPaused
                          ? 'border-amber-400/60 bg-amber-500/25 text-amber-100'
                          : 'border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
                      }`}
                    >
                      {draft.isPaused ? (
                        <Play className="h-3.5 w-3.5" />
                      ) : (
                        <Pause className="h-3.5 w-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {draft.isPaused ? 'Продолжить' : 'Пауза'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={!(draft.canUndo ?? draft.history.length > 0)}
                      onClick={() => {
                        soundEngine.playClick();
                        void session.dispatchDraftAction({ type: 'UNDO' });
                      }}
                      title={draft.lastActionLabel ? `Откатить: ${draft.lastActionLabel} (Ctrl+Z)` : 'Нет ходов для отката'}
                      className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <Undo2 className="h-3.5 w-3.5" />
                      <span className="hidden md:inline">Откатить ход</span>
                    </button>

                    <button
                      type="button"
                      disabled={!(draft.canRedo ?? draft.future.length > 0)}
                      onClick={() => {
                        soundEngine.playClick();
                        void session.dispatchDraftAction({ type: 'REDO' });
                      }}
                      title="Повторить ход (Ctrl+Y)"
                      className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
                    >
                      <Redo2 className="h-3.5 w-3.5" />
                      <span className="hidden 2xl:inline">Повторить</span>
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={handleToggleMute}
                  title="Звук (M)"
                  className={`inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-semibold transition ${
                    isMuted
                      ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                      : 'border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
                  }`}
                >
                  {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                </button>

{session.isHost && (
                <button
                  type="button"
                  onClick={onOpenSettings}
                  title="Настройки и конструктор"
                  className="inline-flex items-center gap-1 rounded-xl border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-white/10"
                >
                  <Settings className="h-3.5 w-3.5" />
                  <span className="hidden 2xl:inline">Настройки</span>
                </button>
                )}

                {session.isHost && session.appMode === 'ONLINE' && watchShareUrl && (
                  <button
                    type="button"
                    onClick={() => void handleCopyWatchLink()}
                    title="Скопировать ссылку для наблюдателей (только просмотр)"
                    className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/35 bg-violet-500/15 px-2.5 py-1 text-[11px] font-bold text-violet-100 transition hover:bg-violet-500/25"
                  >
                    {copiedWatchLink ? (
                      <Check className="h-3.5 w-3.5 text-emerald-300" />
                    ) : (
                      <Copy className="h-3.5 w-3.5 text-violet-300" />
                    )}
                    <span>👁 {session.spectatorCount}</span>
                    <span className="hidden xl:inline">
                      {copiedWatchLink ? 'Скопировано' : 'Ссылка зрителям'}
                    </span>
                  </button>
                )}

                {session.appMode === 'ONLINE' && !session.isWatchSpectator && (
                  <span
                    title={
                      opponentConnected
                        ? `Соперник в сети (${session.opponentParticipant?.name ?? ''})`
                        : 'Соперник отключён или ещё не зашёл'
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-950/70 px-2.5 py-1 text-[11px] font-medium text-slate-300"
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        opponentConnected
                          ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                          : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.9)]'
                      }`}
                    />
                    <span className="hidden xl:inline">
                      {opponentConnected
                        ? session.opponentParticipant?.name ?? 'Друг в сети'
                        : 'Нет соперника'}
                    </span>
                  </span>
                )}
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 lg:flex-nowrap">
              <div className="flex items-center gap-1 rounded-xl border border-sky-500/25 bg-sky-950/25 px-2 py-1">
                <span className="mr-1 text-[9px] font-bold uppercase tracking-wider text-sky-300/80">
                  Баны
                </span>
                {blueBannedCards.length > 0 ? (
                  blueBannedCards.map((card) => <FutCard key={card.id} card={card} size="mini" />)
                ) : (
                  <span className="px-1 text-[10px] text-slate-500">—</span>
                )}
              </div>

              {renderPandoraButton('BLUE')}
            </div>
          </div>
        </header>

        {draft.status === 'IN_PROGRESS' && draft.timeoutDebuff && (
          <div
            role="status"
            className={`flex flex-wrap items-center justify-center gap-2 rounded-xl border px-4 py-2 text-center text-xs font-bold backdrop-blur-xl ${
              draft.timeoutDebuff.type === 'opponent_picks'
                ? 'border-rose-400/50 bg-rose-500/20 text-rose-100'
                : 'border-amber-400/50 bg-amber-500/20 text-amber-100'
            }`}
          >
            {draft.timeoutDebuff.type === 'only_cost_1' ? (
              <span>
                ⏰ Время вышло! Доступны только игроки за {draft.timeoutDebuff.effectiveMaxCost ?? 1}{' '}
                {(draft.timeoutDebuff.effectiveMaxCost ?? 1) === 1 ? 'балл' : 'балла'}
              </span>
            ) : (() => {
              const victimSide = draft.timeoutDebuff.victimSide;
              const victimColor = victimSide === 'RED' ? 'Красного' : 'Синего';
              const victimName = draft.players[victimSide].name;
              const victimMax = getMaxAllowedPickCost(draft, victimSide);
              const isCurrentUserChooser =
                !session.isWatchSpectator &&
                session.canActNow &&
                (session.appMode === 'LOCAL' ||
                  draft.controlMode === 'HOST_ONLY' ||
                  session.identity?.side === draft.timeoutDebuff.chooserSide);

              return isCurrentUserChooser ? (
                <span>
                  ⏰ Время соперника вышло! Выбери игрока для {victimColor} ({victimName}) · макс. цена: {victimMax} PTS
                </span>
              ) : (
                <span>
                  ⏰ Время вышло! Игрока для {victimColor} ({victimName}) выбирает соперник · макс. цена: {victimMax} PTS
                </span>
              );
            })()}
          </div>
        )}

        {(session.errorMessage || softHint) && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-amber-400/40 bg-amber-500/15 px-4 py-2 text-xs font-semibold text-amber-100 backdrop-blur-xl">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-300" />
              {session.errorMessage ?? softHint}
            </span>
            <button
              type="button"
              onClick={() => {
                session.clearError();
                setSoftHint(null);
              }}
              aria-label="Закрыть уведомление"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        )}

        {!draft.isPaused && draft.pendingSlotSelection && !session.canActNow && (
          <div className="rounded-xl border border-violet-400/40 bg-violet-500/15 px-4 py-2 text-center text-xs font-semibold text-violet-100 backdrop-blur-xl">
            {draft.players[draft.pendingSlotSelection.side].name} выбирает позицию на поле для{' '}
            <strong>{pendingCard?.name ?? 'мультипозиционного игрока'}</strong>...
          </div>
        )}

        {draft.status === 'FINISHED' && (
          <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-emerald-400/45 bg-emerald-500/15 px-5 py-3.5 backdrop-blur-xl">
            <div className="flex items-center gap-3">
              <Trophy className="h-6 w-6 text-amber-300" />
              <div>
                <p className="text-sm font-extrabold text-white">
                  Оба состава полностью собраны!
                </p>
                <p className="text-xs text-emerald-100/90">
                  {draft.players.RED.name}: {draft.players.RED.optimalSquad.totalChemistry}/33 химии
                  (OVR {draft.players.RED.optimalSquad.chemistry.averageOvr}) vs{' '}
                  {draft.players.BLUE.name}: {draft.players.BLUE.optimalSquad.totalChemistry}/33
                  химии (OVR {draft.players.BLUE.optimalSquad.chemistry.averageOvr})
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onOpenSummary && (
                <button
                  type="button"
                  onClick={onOpenSummary}
                  className="rounded-xl bg-amber-400 px-4 py-2 text-xs font-black text-slate-950 transition hover:bg-amber-300"
                >
                  Открыть итоги и H2H
                </button>
              )}
              {session.isHost && (
                <button
                  type="button"
                  onClick={() => void session.returnToLobby()}
                  className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-slate-950 transition hover:bg-emerald-300"
                >
                  {session.appMode === 'ONLINE'
                    ? 'Новая партия (в лобби)'
                    : 'Новая партия (в меню)'}
                </button>
              )}
            </div>
          </div>
        )}

        {/* ==================== 2. ЦЕНТРАЛЬНАЯ ЗОНА (ДОСКА 30 КАРТ + ЛЕНТА СОБЫТИЙ) ==================== */}
        <section className="rounded-2xl border border-white/10 bg-white/[0.03] p-2.5 backdrop-blur-xl">
          <div className="grid items-stretch gap-2 lg:grid-cols-[1fr_40px_1fr]">
            <div className="flex flex-col justify-between gap-1.5">
              {BOARD_ROWS.map((row) => (
                <div key={`left-${row.leftTier}`}>{renderTierWing(row.leftTier, 'left')}</div>
              ))}
            </div>

            <EventTape
              steps={currentRound.turnTape}
              currentStepIndex={draft.currentStepIndex}
              isDraftFinished={draft.status === 'FINISHED'}
            />

            <div className="flex flex-col justify-between gap-1.5">
              {BOARD_ROWS.map((row) => (
                <div key={`right-${row.rightTier}`}>{renderTierWing(row.rightTier, 'right')}</div>
              ))}
            </div>
          </div>
        </section>

        {/* ==================== 3. НИЖНЯЯ ЗОНА (ДВА ТАКТИЧЕСКИХ ПОЛЯ И HUD) ==================== */}
        <section className="grid gap-3 lg:grid-cols-2">
          <TacticalPitch
            side="RED"
            player={draft.players.RED}
            formation={draft.players.RED.formation}
            currentRoundSlotIds={currentRound.slotIdsBySide?.RED ?? currentRound.slotIds}
            isPaused={draft.isPaused}
            isActiveTurn={draft.status === 'IN_PROGRESS' && turn?.side === 'RED'}
            isMySide={session.appMode === 'ONLINE' && !session.isWatchSpectator && session.identity?.side === 'RED'}
            useOptimalManager={draft.settings.useOptimalManager}
            highlightedLinks={previewSide === 'RED' ? highlightedLinksMap : emptyLinksMap}
            hoveredCard={previewSide === 'RED' ? hoveredCard : null}
            previewChemDelta={previewSide === 'RED' ? (hoverPreview?.chemistryDelta ?? null) : null}
            onPitchCardHover={handlePitchCardHover}
            onPitchCardLeave={handlePitchCardLeave}
          />

          <TacticalPitch
            side="BLUE"
            player={draft.players.BLUE}
            formation={draft.players.BLUE.formation}
            currentRoundSlotIds={currentRound.slotIdsBySide?.BLUE ?? currentRound.slotIds}
            isPaused={draft.isPaused}
            isActiveTurn={draft.status === 'IN_PROGRESS' && turn?.side === 'BLUE'}
            isMySide={session.appMode === 'ONLINE' && !session.isWatchSpectator && session.identity?.side === 'BLUE'}
            useOptimalManager={draft.settings.useOptimalManager}
            highlightedLinks={previewSide === 'BLUE' ? highlightedLinksMap : emptyLinksMap}
            hoveredCard={previewSide === 'BLUE' ? hoveredCard : null}
            previewChemDelta={
              previewSide === 'BLUE' ? (hoverPreview?.chemistryDelta ?? null) : null
            }
            onPitchCardHover={handlePitchCardHover}
            onPitchCardLeave={handlePitchCardLeave}
          />
        </section>
      </div>

      {/* Всплывающее крупное превью карточки со всеми 6 статами (для доски и для тактического поля) */}
      {tooltipCard && !pandoraModalEvent && (draft.isPaused || !draft.pendingSlotSelection) && (
        <CardHoverTooltip
          card={tooltipCard}
          showGgRating={draft.settings.showGgRating}
          preview={hoveredCard ? hoverPreview : null}
          previewSide={previewSide}
          previewOwnerName={draft.players[previewSide].name}
          anchor={hoverAnchor}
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
      )}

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
          className="pointer-events-none fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-xl border border-violet-400/40 bg-slate-950/95 px-4 py-2 text-xs font-bold text-violet-100 shadow-2xl"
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
            className="relative flex flex-col items-center gap-3 rounded-3xl border border-violet-400/35 bg-[#0b1120]/95 p-5 shadow-2xl"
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
              showGgRating={draft.settings.showGgRating}
            />
            <div className="text-center text-xs text-slate-300">
              <p className="font-bold text-white">
                {pinnedSpectatorCard.name} · {pinnedSpectatorCard.ovr} OVR ({pinnedSpectatorCard.positions.join(' / ')})
              </p>
              <p className="mt-0.5 text-slate-400">
                {pinnedSpectatorCard.clubName} · {pinnedSpectatorCard.leagueName} · {pinnedSpectatorCard.nationName}
              </p>
              <p className="mt-1 font-semibold text-amber-300">
                Тир: {pinnedSpectatorCard.tierCost} PTS
                {pinnedSpectatorCard.ggRating ? ` · GG ${pinnedSpectatorCard.ggRating.toFixed(1)}` : ''}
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
