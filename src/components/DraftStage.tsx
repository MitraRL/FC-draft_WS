import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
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
import './DraftStage.css';

const OBS_WEBCAMS_STORAGE_KEY = 'fc27_draft_obs_webcams';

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

function loadObsWebcamsFlag(): boolean {
  try {
    return window.localStorage.getItem(OBS_WEBCAMS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export interface DraftStageProps {
  session: DraftSessionController;
  onOpenSettings: () => void;
  onOpenSummary?: () => void;
}

/**
 * Единый вещательный экран сборки составов EA FC 27 Fantasy Draft (broadcast 3-column layout):
 * - Верхняя компактная broadcast-панель (раунд + горизонтальная шкала ходов + управление + Вебки/OBS);
 * - Левая колонка (Красный): опц. 16:9 OBS-вебка + статус/таймер/баланс/химия + полка Баны/Пандора + мини-поле;
 * - Центральная витрина пика: динамические строки тиров (15..1 PTS) с вертикальными бейджами и плавным hover;
 * - Правая колонка (Синий): симметричная панель второго игрока.
 * На десктопе строго 100dvh без вертикального скролла в обоих состояниях режима «Вебки / OBS».
 */
export function DraftStage({ session, onOpenSettings, onOpenSummary }: DraftStageProps) {
  const draft = session.draft!;
  const currentRound = draft.rounds[draft.currentRoundIndex] ?? draft.rounds[draft.rounds.length - 1]!;
  const turn = draft.currentTurn;

  const [obsWebcams, setObsWebcams] = useState<boolean>(loadObsWebcamsFlag);
  const [hoveredCard, setHoveredCard] = useState<DraftCard | null>(null);
  const [hoveredPitchPayload, setHoveredPitchPayload] = useState<PitchCardHoverPayload | null>(null);
  const [hoverAnchor, setHoverAnchor] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [softHint, setSoftHint] = useState<string | null>(null);
  const [isMuted, setIsMuted] = useState(() => soundEngine.isMuted());
  const [pandoraModalEvent, setPandoraModalEvent] = useState<PandoraRevealEvent | null>(null);
  const [copiedWatchLink, setCopiedWatchLink] = useState(false);
  const [pinnedSpectatorCard, setPinnedSpectatorCard] = useState<DraftCard | null>(null);
  const [spectatorToast, setSpectatorToast] = useState<string | null>(null);
  const [spectatorPreviewMode, setSpectatorPreviewMode] = useState<'AUTO' | 'RED' | 'BLUE'>('AUTO');

  const lastLogIdRef = useRef<string | null>(
    draft.actionLog[draft.actionLog.length - 1]?.id ?? null,
  );

  const handleToggleObsWebcams = useCallback(() => {
    soundEngine.playClick();
    setObsWebcams((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(OBS_WEBCAMS_STORAGE_KEY, next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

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

  const { redBannedCards, blueBannedCards, redBanCapacity, blueBanCapacity } = useMemo(() => {
    const cardById = new Map(currentRound.cards.map((c) => [c.id, c]));
    const banSteps = currentRound.turnTape.filter((step) => step.type === 'BAN');
    const red: DraftCard[] = [];
    const blue: DraftCard[] = [];
    let redCap = 0;
    let blueCap = 0;

    for (const step of banSteps) {
      if (step.side === 'BLUE') blueCap += 1;
      else redCap += 1;
    }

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
      redBanCapacity: Math.max(redCap, red.length, 2),
      blueBanCapacity: Math.max(blueCap, blue.length, 2),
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
      const pickability = getCardPickability(draft, card.id);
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
        accent: 'border-emerald-400/45 bg-emerald-500/15 text-emerald-100',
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
        ? draft.players.RED.name.toUpperCase()
        : draft.players.BLUE.name.toUpperCase();

    const accent = draft.isPaused
      ? 'border-amber-400/50 bg-amber-500/18 text-amber-100'
      : isRedTurn
        ? 'border-rose-400/60 bg-rose-500/18 text-rose-100'
        : 'border-sky-400/60 bg-sky-500/18 text-sky-100';

    return {
      text: `${draft.isPaused ? 'ПАУЗА · ' : ''}${prefix}: ${actionText}`,
      accent,
    };
  }, [
    draft.controlMode,
    draft.isPaused,
    draft.players.BLUE.name,
    draft.players.RED.name,
    draft.status,
    draft.timeoutDebuff,
    effectiveChooserSide,
    session.appMode,
    session.identity?.side,
    session.isWatchSpectator,
    turn,
  ]);

  const handlePitchCardHover = useCallback((payload: PitchCardHoverPayload) => {
    setHoveredCard(null);
    setHoveredPitchPayload(payload);
    setHoverAnchor(payload.anchor);
  }, []);

  const handlePitchCardLeave = useCallback((cardId: string) => {
    setHoveredPitchPayload((prev) => (prev?.card.id === cardId ? null : prev));
  }, []);

  const opponentConnected = Boolean(session.opponentParticipant?.connected);

  /** Рендерит компактную полку «Баны + Пандора» внутри боковой колонки игрока */
  const renderBansAndPandoraShelf = (side: PlayerSide) => {
    const isRed = side === 'RED';
    const player = draft.players[side];
    const bannedCards = isRed ? redBannedCards : blueBannedCards;
    const banSlotsCount = isRed ? redBanCapacity : blueBanCapacity;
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
    } else if (draft.timeoutDebuff?.type === 'opponent_picks' && draft.timeoutDebuff.victimSide === side) {
      statusLine = 'Блок (штраф)';
    } else if (!hasEnoughReserve) {
      statusLine = 'Резерв PTS';
    } else if (player.timeRemainingMs <= 0 && draft.settings.pandoraCost > 1) {
      statusLine = 'Блок (00:00)';
    } else if (check.allowed) {
      statusLine = 'Доступен';
    } else {
      statusLine = 'В свой пик';
    }

    return (
      <div className="flex shrink-0 items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-slate-950/65 px-2 py-1.5">
        {/* Левая часть: слоты банов раунда */}
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="flex items-center gap-1">
            {Array.from({ length: banSlotsCount }).map((_, idx) => {
              const card = bannedCards[idx];
              if (card) {
                return (
                  <div
                    key={card.id}
                    className="relative"
                    onMouseEnter={(e) => {
                      setHoveredPitchPayload(null);
                      setHoveredCard(card);
                      setHoverAnchor({ x: e.clientX, y: e.clientY });
                    }}
                    onMouseLeave={() => {
                      setHoveredCard((prev) => (prev?.id === card.id ? null : prev));
                    }}
                  >
                    <FutCard card={card} size="mini" />
                  </div>
                );
              }
              return (
                <div
                  key={`empty-ban-${side}-${idx}`}
                  title={`Пустой слот бана (${isRed ? draft.players.RED.name : draft.players.BLUE.name})`}
                  className={`flex h-[42px] w-[32px] items-center justify-center rounded-md border border-dashed ${
                    isRed
                      ? 'border-rose-400/22 bg-rose-500/[0.04] text-rose-400/35'
                      : 'border-sky-400/22 bg-sky-500/[0.04] text-sky-400/35'
                  }`}
                >
                  <Ban className="h-3 w-3" />
                </div>
              );
            })}
          </div>
          <span className="hidden text-[9px] font-bold uppercase tracking-wider text-slate-500 xl:inline">
            Баны
          </span>
        </div>

        {/* Правая часть: компактная кнопка Пандоры */}
        <button
          type="button"
          disabled={!canClickPandora}
          onClick={() => void session.dispatchDraftAction({ type: 'OPEN_PANDORA' })}
          title={
            player.pandoraUsed && player.pandoraCard
              ? `Ящик Пандоры открыт: ${player.pandoraCard.name} (${player.pandoraCard.ovr} OVR)`
              : check.message ?? `Открыть Ящик Пандоры за ${draft.settings.pandoraCost} PTS`
          }
          className={`group flex min-w-0 items-center gap-1.5 rounded-lg border px-2 py-1 text-left transition ${
            player.pandoraUsed
              ? 'border-amber-400/30 bg-amber-500/10 text-amber-200/85'
              : canClickPandora
                ? 'cursor-pointer border-amber-300/80 bg-gradient-to-r from-amber-500/30 to-amber-400/15 text-amber-100 shadow-[0_0_16px_rgba(251,191,36,0.3)] hover:brightness-110'
                : 'cursor-default border-white/10 bg-white/[0.03] text-slate-400'
          }`}
        >
          <div
            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
              canClickPandora
                ? 'border-amber-300/70 bg-amber-400/25 text-amber-200'
                : 'border-amber-500/25 bg-amber-500/10 text-amber-300/70'
            }`}
          >
            <Dices className="h-3.5 w-3.5" />
          </div>
          <div className="min-w-0 leading-tight">
            <div className="flex items-center gap-1 text-[10px] font-black uppercase tracking-wide text-amber-200">
              <span>Пандора</span>
              <span className="rounded bg-amber-400/20 px-1 text-[9px] draft-tabular">
                {draft.settings.pandoraCost}
              </span>
            </div>
            <p className="truncate text-[9px] font-semibold text-slate-300">{statusLine}</p>
          </div>
        </button>
      </div>
    );
  };

  /** Рендерит левую (RED) или правую (BLUE) колонку игрока */
  const renderPlayerColumn = (side: PlayerSide) => {
    const isRed = side === 'RED';
    const player = draft.players[side];
    const isInProgress = draft.status === 'IN_PROGRESS' && !draft.isPaused;
    const isChooserActive = isInProgress && effectiveChooserSide === side;
    const isOpponentPickVictim =
      isInProgress &&
      draft.timeoutDebuff?.type === 'opponent_picks' &&
      draft.timeoutDebuff.victimSide === side;
    const isOpponentPickChooser =
      isInProgress &&
      draft.timeoutDebuff?.type === 'opponent_picks' &&
      draft.timeoutDebuff.chooserSide === side;
    const isMySide =
      session.appMode === 'ONLINE' && !session.isWatchSpectator && session.identity?.side === side;

    const lowTime = player.timeRemainingMs > 0 && player.timeRemainingMs < 60_000;
    const timeExpired = player.timeRemainingMs <= 0;
    const sideMaxPickCost = getMaxAllowedPickCost(draft, side);
    const sideOnlyCostOne =
      draft.timeoutDebuff?.type === 'only_cost_1' && draft.timeoutDebuff.victimSide === side
        ? (draft.timeoutDebuff.effectiveMaxCost ?? 1)
        : null;
    const effectiveMaxCap =
      sideOnlyCostOne !== null ? Math.min(sideOnlyCostOne, sideMaxPickCost) : sideMaxPickCost;
    const showMaxCapHint =
      draft.status === 'IN_PROGRESS' && (effectiveMaxCap < 15 || sideOnlyCostOne !== null);

    const chemTotal = player.optimalSquad.totalChemistry;
    const chemColor =
      chemTotal >= 28 ? 'text-emerald-300' : chemTotal >= 18 ? 'text-sky-300' : 'text-amber-300';
    const chemDelta = previewSide === side ? (hoverPreview?.chemistryDelta ?? null) : null;

    return (
      <aside
        className={`draft-player-col ${isRed ? 'draft-player-col--red' : 'draft-player-col--blue'} ${
          isChooserActive ? 'draft-player-col--active' : ''
        }`}
      >
        {/* 1. Опциональная 16:9 рамка под вебку (OBS) — полностью отсутствует, когда режим выключен */}
        {obsWebcams && (
          <div className="draft-webcam-wrap">
            <div
              className={`draft-webcam-frame ${
                isChooserActive
                  ? isRed
                    ? 'border-rose-400/75 shadow-[0_0_20px_rgba(244,63,94,0.3)]'
                    : 'border-sky-400/75 shadow-[0_0_20px_rgba(56,189,248,0.3)]'
                  : ''
              }`}
            >
              {/* Уголки-ориентиры для наложения камеры в OBS */}
              <span
                className={`pointer-events-none absolute left-2 top-2 h-2.5 w-2.5 border-l-2 border-t-2 ${
                  isRed ? 'border-rose-400/55' : 'border-sky-400/55'
                }`}
              />
              <span
                className={`pointer-events-none absolute right-2 top-2 h-2.5 w-2.5 border-r-2 border-t-2 ${
                  isRed ? 'border-rose-400/55' : 'border-sky-400/55'
                }`}
              />
              <span
                className={`pointer-events-none absolute bottom-2 left-2 h-2.5 w-2.5 border-b-2 border-l-2 ${
                  isRed ? 'border-rose-400/55' : 'border-sky-400/55'
                }`}
              />
              <span
                className={`pointer-events-none absolute bottom-2 right-2 h-2.5 w-2.5 border-b-2 border-r-2 ${
                  isRed ? 'border-rose-400/55' : 'border-sky-400/55'
                }`}
              />

              <div className="flex h-full w-full flex-col items-center justify-center text-slate-600">
                <Video className="h-5 w-5 opacity-45" />
                <span className="mt-1 text-[9px] font-bold uppercase tracking-widest opacity-55">
                  OBS CAM · 16:9
                </span>
              </div>

              {/* Бейдж имени в углу рамки вебки */}
              <div className="absolute bottom-1.5 left-2 inline-flex items-center gap-1.5 rounded-md border border-white/10 bg-[#080c16]/85 px-2 py-0.5 text-[10px] font-extrabold text-white backdrop-blur-md">
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    isRed ? 'bg-rose-400' : 'bg-sky-400'
                  }`}
                />
                <span className="max-w-[140px] truncate">{player.name}</span>
              </div>
              {isChooserActive && (
                <div
                  className={`absolute right-2 top-1.5 rounded-md px-1.5 py-0.5 text-[8px] font-black uppercase tracking-wider ${
                    isRed ? 'bg-rose-500/85 text-white' : 'bg-sky-400/90 text-slate-950'
                  }`}
                >
                  {isOpponentPickChooser ? 'ПИК ЗА СОПЕРНИКА' : 'АКТИВНЫЙ ХОД'}
                </div>
              )}
            </div>
          </div>
        )}

        {/* 2. Полоса статуса игрока: имя, таймер, баланс PTS, макс. цена и химия */}
        <div className="flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 rounded-xl border border-white/[0.08] bg-slate-950/75 px-2.5 py-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                isRed
                  ? 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.85)]'
                  : 'bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.85)]'
              }`}
            />
            <h3 className="truncate text-xs font-black tracking-tight text-white xl:text-sm">
              {player.name}
            </h3>
            {isMySide && (
              <span className="rounded border border-white/15 bg-white/10 px-1 py-[1px] text-[9px] font-bold text-slate-200">
                Вы
              </span>
            )}
            {isChooserActive && (
              <span
                className={`rounded px-1.5 py-[1px] text-[9px] font-black uppercase tracking-wide ${
                  isRed ? 'bg-rose-500/30 text-rose-200' : 'bg-sky-500/30 text-sky-200'
                }`}
              >
                {isOpponentPickChooser ? 'Выбор за врага' : 'Ход'}
              </span>
            )}
            {isOpponentPickVictim && (
              <span className="rounded bg-amber-500/25 px-1.5 py-[1px] text-[9px] font-black uppercase text-amber-200">
                Штраф
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5 draft-tabular">
            {/* Таймер */}
            <div
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-xs font-black transition xl:text-sm ${
                draft.isPaused
                  ? 'border-amber-400/55 bg-amber-500/15 text-amber-100'
                  : timeExpired
                    ? 'border-rose-500/75 bg-rose-600/30 text-rose-100'
                    : lowTime
                      ? 'animate-pulse border-rose-400/80 bg-rose-500/28 text-rose-100 shadow-[0_0_10px_rgba(244,63,94,0.45)]'
                      : 'border-white/12 bg-white/[0.05] text-white'
              }`}
              title={timeExpired ? 'Время вышло' : 'Оставшееся время'}
            >
              <Clock className="h-3 w-3 shrink-0 opacity-80" />
              <span>{formatClock(player.timeRemainingMs)}</span>
            </div>

            {/* Баланс PTS + подсказка макс. цены по резерву */}
            <div
              className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/14 px-2 py-0.5 text-xs font-black text-amber-200 xl:text-sm"
              title={`Баланс: ${player.budget} PTS · Макс. допустимая цена на пик: ${effectiveMaxCap} PTS`}
            >
              <Coins className="h-3 w-3 shrink-0 text-amber-300" />
              <span>{player.budget}</span>
              {showMaxCapHint && (
                <span className="rounded bg-amber-950/80 px-1 text-[9px] font-extrabold text-amber-300">
                  макс:{effectiveMaxCap}
                </span>
              )}
            </div>

            {/* Химия XX/33 */}
            <div className="inline-flex items-center gap-0.5 rounded-lg border border-white/12 bg-white/[0.04] px-1.5 py-0.5 text-[11px] font-extrabold">
              <span className={chemColor}>{chemTotal}</span>
              <span className="text-[10px] text-slate-500">/33</span>
              {chemDelta !== null && chemDelta !== 0 && (
                <span
                  className={`ml-0.5 rounded px-1 text-[9px] font-black ${
                    chemDelta > 0
                      ? 'bg-emerald-500/25 text-emerald-300'
                      : 'bg-rose-500/25 text-rose-300'
                  }`}
                >
                  {chemDelta > 0 ? `+${chemDelta}` : chemDelta}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 3. Полка Баны + Пандора */}
        {renderBansAndPandoraShelf(side)}

        {/* 4. Современное мини-поле состава на всю оставшуюся высоту колонки */}
        <TacticalPitch
          layout="broadcast"
          side={side}
          player={player}
          formation={player.formation}
          currentRoundSlotIds={currentRound.slotIdsBySide?.[side] ?? currentRound.slotIds}
          isPaused={draft.isPaused}
          isActiveTurn={isChooserActive}
          isMySide={isMySide}
          useOptimalManager={draft.settings.useOptimalManager}
          highlightedLinks={previewSide === side ? highlightedLinksMap : emptyLinksMap}
          hoveredCard={previewSide === side ? hoveredCard : null}
          previewChemDelta={chemDelta}
          onPitchCardHover={handlePitchCardHover}
          onPitchCardLeave={handlePitchCardLeave}
        />
      </aside>
    );
  };

  /** Компактный заголовок центральной витрины (фиксированной высоты — при дебаффе/финише сетка не прыгает) */
  const renderCenterBoardHeader = () => {
    if (draft.status === 'FINISHED') {
      return (
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-xl border border-emerald-400/40 bg-emerald-500/15 px-3 text-xs">
          <span className="inline-flex items-center gap-1.5 truncate font-extrabold text-emerald-100">
            <Trophy className="h-4 w-4 shrink-0 text-amber-300" />
            <span className="truncate">
              Составы собраны · {draft.players.RED.optimalSquad.totalChemistry}/33 vs{' '}
              {draft.players.BLUE.optimalSquad.totalChemistry}/33
            </span>
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {onOpenSummary && (
              <button
                type="button"
                onClick={onOpenSummary}
                className="rounded-lg bg-amber-400 px-2.5 py-1 text-[11px] font-black text-slate-950 transition hover:bg-amber-300"
              >
                Итоги и H2H
              </button>
            )}
            {session.isHost && (
              <button
                type="button"
                onClick={() => void session.returnToLobby()}
                className="rounded-lg bg-emerald-400 px-2.5 py-1 text-[11px] font-black text-slate-950 transition hover:bg-emerald-300"
              >
                Новая партия
              </button>
            )}
          </div>
        </div>
      );
    }

    if (draft.status === 'IN_PROGRESS' && draft.timeoutDebuff) {
      const isOppPick = draft.timeoutDebuff.type === 'opponent_picks';
      let debuffText: string;
      if (!isOppPick) {
        const cap = draft.timeoutDebuff.effectiveMaxCost ?? 1;
        debuffText = `⏰ Время вышло! Доступны только игроки за ${cap} ${cap === 1 ? 'балл' : 'балла'}`;
      } else {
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

        debuffText = isCurrentUserChooser
          ? `⏰ Время соперника вышло! Выбери для ${victimColor} (${victimName}) · макс. ${victimMax} PTS`
          : `⏰ Время вышло! За ${victimColor} (${victimName}) выбирает соперник · макс. ${victimMax} PTS`;
      }

      return (
        <div
          role="status"
          className={`flex h-9 shrink-0 items-center justify-center rounded-xl border px-3 text-center text-[11px] font-extrabold leading-tight ${
            isOppPick
              ? 'border-rose-400/55 bg-rose-500/20 text-rose-100'
              : 'border-amber-400/55 bg-amber-500/20 text-amber-100'
          }`}
        >
          <span className="truncate">{debuffText}</span>
        </div>
      );
    }

    return (
      <div className="flex h-9 shrink-0 items-center justify-between gap-2 rounded-xl border border-white/[0.08] bg-slate-950/65 px-3">
        <div
          className={`inline-flex min-w-0 items-center gap-1.5 rounded-lg border px-2.5 py-0.5 text-[11px] font-black uppercase tracking-wider ${turnBanner.accent}`}
        >
          <span className="truncate">{turnBanner.text}</span>
        </div>

        <div className="flex shrink-0 items-center gap-2 text-[11px] font-bold text-slate-300 draft-tabular">
          {activePickBudgetCap !== null &&
          !draft.isPaused &&
          activePickRemainingAfter > 0 &&
          activePickBudgetCap < 15 ? (
            <span
              title={`После текущего хода останется ещё ${activePickRemainingAfter} пик(а/ов) минимум по 1 PT`}
              className="rounded-md border border-amber-400/35 bg-amber-500/15 px-2 py-0.5 text-[10px] font-extrabold text-amber-200"
            >
              Резерв · макс. {activePickBudgetCap} PTS
            </span>
          ) : (
            <span className="text-slate-400">
              Позиции:{' '}
              <strong className="text-sky-300">
                {formatRoundPositions(currentRound.positions)}
              </strong>
            </span>
          )}
        </div>
      </div>
    );
  };

  const tooltipCard = hoveredCard ?? hoveredPitchPayload?.card ?? null;

  return (
    <div
      className="draft-broadcast-root"
      onMouseMove={(e) => {
        if (hoveredCard || hoveredPitchPayload) {
          setHoverAnchor({ x: e.clientX, y: e.clientY });
        }
      }}
    >
      <div className="draft-broadcast-shell">
        {/* ==================== 1. КОМПАКТНАЯ ВЕЩАТЕЛЬНАЯ ШАПКА (1 СТРОКА) ==================== */}
        <header className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-white/[0.09] bg-[#0c1222]/85 px-3 py-1.5 backdrop-blur-xl lg:flex-nowrap">
          {/* Слева: капсула раунда + горизонтальная шкала ходов */}
          <div className="flex min-w-0 items-center gap-2">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-white/12 bg-slate-950/80 px-2.5 py-1 text-[11px] font-black uppercase tracking-wider text-slate-100 draft-tabular">
              <span>
                РАУНД {currentRound.roundNumber}/{draft.rounds.length}
              </span>
              <span className="hidden text-sky-300 sm:inline">
                · {formatRoundPositions(currentRound.positions)}
              </span>
            </span>

            <EventTape
              orientation="horizontal"
              steps={currentRound.turnTape}
              currentStepIndex={draft.currentStepIndex}
              isDraftFinished={draft.status === 'FINISHED'}
            />
          </div>

          {/* Справа: Вебки/OBS + компактное управление */}
          <div className="flex flex-wrap items-center justify-end gap-1.5 lg:flex-nowrap">
            {/* Переключатель режима Вебок / OBS (локальный, сохраняется в localStorage) */}
            <button
              type="button"
              onClick={handleToggleObsWebcams}
              title={
                obsWebcams
                  ? 'Выключить 16:9 рамки под веб-камеры OBS (расширит поля)'
                  : 'Включить режим вебок OBS (добавит 16:9 рамки вверху колонок)'
              }
              className={`inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-bold transition ${
                obsWebcams
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-100 shadow-[0_0_12px_rgba(56,189,248,0.2)]'
                  : 'border-white/10 bg-white/[0.04] text-slate-300 hover:bg-white/[0.09] hover:text-white'
              }`}
            >
              {obsWebcams ? <Video className="h-3.5 w-3.5 text-sky-300" /> : <VideoOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">Вебки / OBS</span>
            </button>

            {/* Хост: перехват управления */}
            {session.isHost && (
              <div
                className="inline-flex items-center rounded-xl border border-white/12 bg-slate-950/80 p-0.5"
                title="Переключение управления на лету без сброса партии"
              >
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    void session.setControlMode('PLAYERS');
                  }}
                  className={`rounded-lg px-2 py-0.5 text-[10px] font-bold transition ${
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
                  className={`inline-flex items-center gap-1 rounded-lg px-2 py-0.5 text-[10px] font-bold transition ${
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

            {/* Наблюдатель (?watch=) или гость в режиме просмотра */}
            {session.isWatchSpectator ? (
              <div className="inline-flex items-center gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-xl border border-sky-400/35 bg-sky-500/15 px-2.5 py-1 text-[10px] font-extrabold text-sky-100 draft-tabular">
                  <Eye className="h-3.5 w-3.5 text-sky-300" />
                  <span>{draft.isPaused ? 'ПАУЗА' : 'LIVE'}</span>
                  <span className="rounded bg-slate-950/75 px-1 text-sky-200">
                    👁 {session.spectatorCount}
                  </span>
                </span>
                <div
                  className="inline-flex items-center rounded-xl border border-white/10 bg-slate-950/80 p-0.5 text-[10px] font-bold"
                  title="Состав для превью химии при наведении"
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
                <span className="inline-flex items-center gap-1 rounded-xl border border-amber-400/35 bg-amber-500/15 px-2.5 py-1 text-[10px] font-bold text-amber-200">
                  <Eye className="h-3.5 w-3.5" />
                  Управление у ведущего
                </span>
              )
            )}

            {/* Хост: Пауза, Undo, Redo */}
            {session.isHost && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    soundEngine.playClick();
                    void session.dispatchDraftAction({ type: 'TOGGLE_PAUSE' });
                  }}
                  title={draft.isPaused ? 'Продолжить (Space)' : 'Пауза (Space)'}
                  className={`inline-flex items-center gap-1 rounded-xl border px-2 py-1 text-[11px] font-semibold transition ${
                    draft.isPaused
                      ? 'border-amber-400/60 bg-amber-500/25 text-amber-100'
                      : 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/[0.09]'
                  }`}
                >
                  {draft.isPaused ? <Play className="h-3.5 w-3.5" /> : <Pause className="h-3.5 w-3.5" />}
                  <span className="hidden xl:inline">{draft.isPaused ? 'Старт' : 'Пауза'}</span>
                </button>

                <div className="inline-flex items-center rounded-xl border border-white/10 bg-white/[0.03] p-0.5">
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
                    className="rounded-lg p-1 text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-30"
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
                    className="rounded-lg p-1 text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <Redo2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </>
            )}

            {/* Звук */}
            <button
              type="button"
              onClick={handleToggleMute}
              title="Звук (M)"
              className={`inline-flex items-center justify-center rounded-xl border p-1.5 transition ${
                isMuted
                  ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                  : 'border-white/10 bg-white/[0.04] text-slate-200 hover:bg-white/[0.09]'
              }`}
            >
              {isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>

            {/* Хост: Ссылка зрителям */}
            {session.isHost && session.appMode === 'ONLINE' && watchShareUrl && (
              <button
                type="button"
                onClick={() => void handleCopyWatchLink()}
                title="Скопировать ссылку для наблюдателей (только просмотр)"
                className="inline-flex items-center gap-1 rounded-xl border border-sky-400/35 bg-sky-500/12 px-2 py-1 text-[11px] font-bold text-sky-100 transition hover:bg-sky-500/22 draft-tabular"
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

            {/* Хост: Настройки */}
            {session.isHost && (
              <button
                type="button"
                onClick={onOpenSettings}
                title="Настройки и конструктор"
                className="inline-flex items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] p-1.5 text-slate-200 transition hover:bg-white/[0.09]"
              >
                <Settings className="h-3.5 w-3.5" />
              </button>
            )}

            {/* Индикатор сети соперника */}
            {session.appMode === 'ONLINE' && !session.isWatchSpectator && (
              <span
                title={
                  opponentConnected
                    ? `Соперник в сети (${session.opponentParticipant?.name ?? ''})`
                    : 'Соперник отключён или ещё не зашёл'
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-950/75 px-2 py-1 text-[10px] font-semibold text-slate-300"
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    opponentConnected
                      ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]'
                      : 'bg-rose-500 shadow-[0_0_8px_rgba(244,63,94,0.9)]'
                  }`}
                />
                <span className="hidden 2xl:inline">
                  {opponentConnected
                    ? session.opponentParticipant?.name ?? 'В сети'
                    : 'Офлайн'}
                </span>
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

          {/* ЦЕНТРАЛЬНАЯ ВИТРИНА ПИКА */}
          <section className="draft-board-panel gap-1.5 rounded-2xl border border-white/[0.09] bg-[#0c1222]/75 p-2 backdrop-blur-xl">
            {renderCenterBoardHeader()}

            <div className="draft-board-rows">
              {boardTiers.map((tier) => {
                const tierCards = currentRound.cards.filter((c) => c.tierCost === tier);
                const tierEffectiveCap =
                  activeOnlyCostOneCap !== null && activePickBudgetCap !== null
                    ? Math.min(activeOnlyCostOneCap, activePickBudgetCap)
                    : (activeOnlyCostOneCap ?? activePickBudgetCap);
                const tierBlocked =
                  draft.status === 'IN_PROGRESS' &&
                  !draft.isPaused &&
                  turn?.type === 'PICK' &&
                  tierEffectiveCap !== null &&
                  tier > tierEffectiveCap;

                return (
                  <div
                    key={tier}
                    className={`draft-board-row rounded-xl border border-white/[0.05] bg-slate-950/45 px-1.5 py-0.5 ${
                      tierBlocked ? 'opacity-45' : ''
                    }`}
                  >
                    {/* Вертикальный бейдж цены тира слева */}
                    <div
                      title={
                        tierBlocked
                          ? activeOnlyCostOneCap !== null && tier > activeOnlyCostOneCap
                            ? `⏰ Время вышло! Доступны только игроки за ${activeOnlyCostOneCap} балл`
                            : `Резерв на пики · Макс. цена сейчас: ${activePickBudgetCap} PTS`
                          : `Тир ${tier} ${tier === 1 ? 'PT' : 'PTS'}`
                      }
                      className={`flex h-[84%] flex-col items-center justify-center rounded-xl border px-1 text-center transition draft-tabular ${
                        TIER_STYLES[tier]
                      } ${tierBlocked ? 'grayscale' : ''}`}
                    >
                      <span className="text-sm font-black leading-none xl:text-base">{tier}</span>
                      <span className="mt-0.5 text-[8px] font-extrabold uppercase tracking-wider opacity-80">
                        {tier === 1 ? 'PT' : 'PTS'}
                      </span>
                    </div>

                    {/* 5 карт ряда (вратари первыми слева) */}
                    <div className="draft-board-cards">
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
                            lockLabel={evalRes.lockLabel}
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
                  </div>
                );
              })}
            </div>
          </section>

          {/* ПРАВЫЙ ИГРОК (СИНИЙ) */}
          {renderPlayerColumn('BLUE')}
        </main>
      </div>

      {/* Плавающий тост ошибок / мягких подсказок (не сдвигает высоту сетки) */}
      {(session.errorMessage || softHint) && (
        <div className="fixed bottom-4 left-1/2 z-40 flex max-w-[92vw] -translate-x-1/2 items-center gap-3 rounded-xl border border-amber-400/45 bg-slate-950/95 px-4 py-2 text-xs font-semibold text-amber-100 shadow-2xl backdrop-blur-xl">
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
          <span>{session.errorMessage ?? softHint}</span>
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

      {/* Плавающий статус выбора слота соперником (не сдвигает высоту сетки) */}
      {!draft.isPaused && draft.pendingSlotSelection && !session.canActNow && (
        <div className="pointer-events-none fixed bottom-4 left-1/2 z-40 -translate-x-1/2 rounded-xl border border-sky-400/40 bg-slate-950/95 px-4 py-2 text-center text-xs font-semibold text-sky-100 shadow-2xl backdrop-blur-xl">
          {draft.players[draft.pendingSlotSelection.side].name} выбирает позицию на поле для{' '}
          <strong>{pendingCard?.name ?? 'мультипозиционного игрока'}</strong>...
        </div>
      )}

      {/* Всплывающее крупное превью карточки со всеми 6 статами */}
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
              showGgRating={draft.settings.showGgRating}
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
                {pinnedSpectatorCard.ggRating
                  ? ` · GG ${pinnedSpectatorCard.ggRating.toFixed(1)}`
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
