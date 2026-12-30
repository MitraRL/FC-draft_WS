import { averageGg } from '@shared/engine/averageGg';
import { memo, useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  ArrowLeft,
  Undo2,
  Check,
  CheckSquare,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  History,
  Square,
  Trash2,
  Trophy,
  Video,
  VideoOff,
} from 'lucide-react';
import type {
  ChemLinkType,
  ControlMode,
  DraftCard,
  DraftState,
  MatchHistoryEntry,
  PlayerSide,
} from '@shared/types';
import {
  loadObsWebcamsFlag,
  loadSummaryBottomCollapsedFlag,
  saveObsWebcamsFlag,
  saveSummaryBottomCollapsedFlag,
} from '../utils/obsWebcams';
import {
  buildSquadSummary,
  computeH2HStats,
  formatCoinsReadable,
  formatDraftSummaryText,
} from '../utils/storage';
import { CardHoverTooltip } from './CardHoverTooltip';
import { TacticalPitch, type PitchCardHoverPayload } from './TacticalPitch';
import './DraftSummary.css';

export type SummaryViewerRole = 'RED' | 'BLUE' | 'PRESENTER' | 'SPECTATOR';

export interface SummaryRoleInput {
  isOnline: boolean;
  isHost: boolean;
  mySide: PlayerSide;
  isWatchSpectator?: boolean;
  controlMode: ControlMode;
}

/**
 * Определяет роль текущего зрителя экрана итогов для строгого разграничения чек-листа:
 * - SPECTATOR: наблюдатель по ссылке ?watch= (без нижней панели, поля на 100% высоты);
 * - PRESENTER: локальный режим на одном ПК (!isOnline) или хост в режиме ведущего (HOST_ONLY)
 *   — без чек-листа и без нижней панели (поля на 100% высоты);
 * - RED / BLUE: онлайн-игрок (хост в режиме PLAYERS или онлайн-гость) — строго компактный 6×2 чек-лист своей стороны.
 */
export function resolveSummaryViewerRole({
  isOnline,
  isHost,
  mySide,
  isWatchSpectator = false,
  controlMode,
}: SummaryRoleInput): SummaryViewerRole {
  if (isWatchSpectator) {
    return 'SPECTATOR';
  }
  if (!isOnline || (isHost && controlMode === 'HOST_ONLY')) {
    return 'PRESENTER';
  }
  return mySide === 'BLUE' ? 'BLUE' : 'RED';
}

export interface MatchHistoryPanelProps {
  history: readonly MatchHistoryEntry[];
  onDeleteEntry: (id: string) => void;
}

/**
 * Переиспользуемая вкладка «История матчей (H2H)»:
 * сводная таблица побед/поражений по парам друзей и хронология всех сыгранных драфтов.
 */
export function MatchHistoryPanel({ history, onDeleteEntry }: MatchHistoryPanelProps) {
  const h2hRecords = useMemo(() => computeH2HStats(history), [history]);

  if (history.length === 0) {
    return (
      <div className="rounded-2xl border border-white/10 bg-white/[0.03] p-10 text-center backdrop-blur-xl">
        <History className="mx-auto h-10 w-10 text-slate-500" />
        <h3 className="mt-3 text-base font-bold text-white">История матчей пока пуста</h3>
        <p className="mt-1 text-xs text-slate-400">
          Завершите драфт, введите счёт двух матчей на финальном экране и нажмите «Сохранить результат в историю».
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* Сводная таблица H2H против каждого друга */}
      <section className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-xl">
        <h3 className="text-sm font-extrabold uppercase tracking-wider text-sky-300">
          Сводка Head-to-Head (H2H)
        </h3>
        <div className="mt-3 overflow-x-auto">
          <table className="w-full min-w-[520px] border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-white/10 text-[11px] uppercase text-slate-400">
                <th className="py-2 pr-4">Противостояние</th>
                <th className="px-3 py-2 text-center">Драфты</th>
                <th className="px-3 py-2 text-center">Победы</th>
                <th className="px-3 py-2 text-center">Ничьи</th>
                <th className="px-3 py-2 text-center">Голы</th>
              </tr>
            </thead>
            <tbody>
              {h2hRecords.map((rec) => (
                <tr key={rec.pairKey} className="border-b border-white/5 text-slate-200">
                  <td className="py-2.5 pr-4 font-bold text-white">
                    {rec.playerA} <span className="text-slate-500">vs</span> {rec.playerB}
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono font-bold">{rec.matches}</td>
                  <td className="px-3 py-2.5 text-center font-mono font-extrabold">
                    <span className="text-rose-300">{rec.winsA}</span>
                    <span className="mx-1 text-slate-500">:</span>
                    <span className="text-sky-300">{rec.winsB}</span>
                  </td>
                  <td className="px-3 py-2.5 text-center font-mono text-slate-400">{rec.draws}</td>
                  <td className="px-3 py-2.5 text-center font-mono text-slate-300">
                    {rec.goalsA} : {rec.goalsB}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Полный список сыгранных драфтов */}
      <section className="space-y-3">
        <h3 className="text-sm font-extrabold uppercase tracking-wider text-slate-300">
          Сыгранные драфты ({history.length})
        </h3>
        {history.map((entry) => {
          const playedDate = new Date(entry.playedAt).toLocaleString('ru-RU', {
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          });
          const totalRed = entry.legs?.totalRedGoals ?? entry.score?.redGoals ?? 0;
          const totalBlue = entry.legs?.totalBlueGoals ?? entry.score?.blueGoals ?? 0;

          return (
            <article
              key={entry.id}
              className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 backdrop-blur-xl"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2 text-slate-400">
                  <span>{playedDate}</span>
                  <span>•</span>
                  <span className="font-semibold text-slate-200">{entry.formationId}</span>
                  <span>•</span>
                  <span>{entry.appMode === 'ONLINE' ? 'Онлайн' : 'Локально'}</span>
                </div>

                <div className="flex items-center gap-2">
                  {entry.nextStageBonusWinner && (
                    <span className="inline-flex items-center gap-1 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2 py-0.5 text-[10px] font-black text-amber-200">
                      <Trophy className="h-3 w-3" />
                      +7 PTS:{' '}
                      {entry.nextStageBonusWinner === 'RED'
                        ? entry.red.playerName
                        : entry.blue.playerName}
                    </span>
                  )}
                  <button
                    type="button"
                    onClick={() => onDeleteEntry(entry.id)}
                    title="Удалить запись"
                    className="rounded-lg p-1 text-slate-500 transition hover:bg-white/10 hover:text-rose-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-3 grid items-center gap-3 md:grid-cols-[1fr_auto_1fr]">
                {/* Красный */}
                <div className="rounded-xl border border-rose-500/25 bg-rose-500/[0.07] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-rose-200">{entry.red.playerName}</span>
                    <span className="text-xs font-bold text-emerald-300">
                      {entry.red.totalChemistry}/33
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    OVR {entry.red.averageOvr} · {entry.red.spentBudget}/{entry.red.startingBudget}{' '}
                    PTS ({entry.red.budgetSpentPercent}%) · {formatCoinsReadable(entry.red.totalCoinPrice)}
                  </p>
                </div>

                {/* Счёт 2 матчей */}
                <div className="text-center">
                  <p className="font-mono text-xl font-black text-white">
                    <span className="text-rose-300">{totalRed}</span>
                    <span className="mx-1.5 text-slate-500">:</span>
                    <span className="text-sky-300">{totalBlue}</span>
                  </p>
                  {entry.legs && (
                    <p className="mt-0.5 text-[10px] text-slate-400">
                      М1 ({entry.legs.match1.redGoals}:{entry.legs.match1.blueGoals}) · М2 (
                      {entry.legs.match2.redGoals}:{entry.legs.match2.blueGoals})
                    </p>
                  )}
                </div>

                {/* Синий */}
                <div className="rounded-xl border border-sky-500/25 bg-sky-500/[0.07] p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-extrabold text-sky-200">{entry.blue.playerName}</span>
                    <span className="text-xs font-bold text-emerald-300">
                      {entry.blue.totalChemistry}/33
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-400">
                    OVR {entry.blue.averageOvr} · {entry.blue.spentBudget}/
                    {entry.blue.startingBudget} PTS ({entry.blue.budgetSpentPercent}%) ·{' '}
                    {formatCoinsReadable(entry.blue.totalCoinPrice)}
                  </p>
                </div>
              </div>
            </article>
          );
        })}
      </section>
    </div>
  );
}

export interface DraftSummaryProps {
  draft: DraftState;
  mySide: PlayerSide;
  isHost: boolean;
  isOnline: boolean;
  isWatchSpectator?: boolean;
  /** Необязательное явное переопределение роли (иначе вычисляется через resolveSummaryViewerRole) */
  viewerRole?: SummaryViewerRole;
  /** Начальное состояние режима OBS-вебок (по умолчанию берётся из localStorage) */
  initialObsWebcams?: boolean;
  /** Начальное состояние сворачивания нижней панели (по умолчанию берётся из localStorage) */
  initialBottomCollapsed?: boolean;
  spectatorCount?: number;
  watchUrl?: string;
  history: readonly MatchHistoryEntry[];
  /** Необязательный коллбэк для обратной совместимости (панель ввода счёта удалена с экрана итогов) */
  onSaveMatchHistory?: (entry: MatchHistoryEntry) => void;
  onDeleteHistoryEntry: (id: string) => void;
  onUndo: () => void;
  onSwapSlots?: (side: PlayerSide, fromSlotId: string, toSlotId: string) => void;
  onInspectBoard: () => void;
  onReturnToLobby: () => void;
}

/**
 * Финальный экран итогов драфта и вкладка Истории матчей:
 * 2 оптимальных состава (11+1) с увеличенными карточками, опциональные OBS-вебки в точных координатах
 * DraftStage, сравнение PTS/монет/химии/OVR/GG и компактный сворачиваемый 6×2 чек-лист сборки
 * во всю ширину (строго своя сторона для RED/BLUE; скрыт для ведущего и ?watch=).
 */
type SummaryHoveredPlayer = (PitchCardHoverPayload & { side: PlayerSide }) | null;

interface SummaryHoverStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => SummaryHoveredPlayer;
  setHover: (payload: PitchCardHoverPayload, side: PlayerSide) => void;
  clearHover: (cardId: string) => void;
}

function createSummaryHoverStore(): SummaryHoverStore {
  let current: SummaryHoveredPlayer = null;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((l) => l());
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot() {
      return current;
    },
    setHover(payload, side) {
      if (current && current.card.id === payload.card.id && current.side === side && current.slotLabel === payload.slotLabel) {
        current.anchor.x = payload.anchor.x;
        current.anchor.y = payload.anchor.y;
        return;
      }
      current = { ...payload, side };
      notify();
    },
    clearHover(cardId) {
      if (!current || current.card.id !== cardId) return;
      current = null;
      notify();
    },
  };
}

const EMPTY_ROUND_SLOT_IDS: readonly string[] = [];

const SummaryHoverTooltipLayer = memo(function SummaryHoverTooltipLayer({
  hoverStore,
  showGgRating,
  redName,
  blueName,
}: {
  hoverStore: SummaryHoverStore;
  showGgRating?: boolean;
  redName: string;
  blueName: string;
}) {
  const hoveredPlayer = useSyncExternalStore(
    hoverStore.subscribe,
    hoverStore.getSnapshot,
    hoverStore.getSnapshot,
  );
  if (!hoveredPlayer) return null;
  return (
    <CardHoverTooltip
      card={hoveredPlayer.card}
      showGgRating={showGgRating}
      anchor={hoveredPlayer.anchor}
      preview={null}
      previewSide={hoveredPlayer.side}
      previewOwnerName={hoveredPlayer.side === 'RED' ? redName : blueName}
      pitchChemistry={hoveredPlayer}
      isWaitingOpponentTurn={false}
    />
  );
});

export function DraftSummary({
  draft,
  mySide,
  isHost,
  isOnline,
  isWatchSpectator = false,
  viewerRole: explicitViewerRole,
  initialObsWebcams,
  initialBottomCollapsed,
  spectatorCount = 0,
  watchUrl,
  history,
  onDeleteHistoryEntry,
  onUndo,
  onSwapSlots,
  onInspectBoard,
  onReturnToLobby,
}: DraftSummaryProps) {
  const [activeTab, setActiveTab] = useState<'SUMMARY' | 'HISTORY'>('SUMMARY');
  const [copiedWatchUrl, setCopiedWatchUrl] = useState(false);
  const [obsWebcams, setObsWebcams] = useState<boolean>(
    () => initialObsWebcams ?? loadObsWebcamsFlag(),
  );
  const [isBottomCollapsed, setIsBottomCollapsed] = useState<boolean>(
    () => initialBottomCollapsed ?? loadSummaryBottomCollapsedFlag(),
  );
  const [checkedCardIds, setCheckedCardIds] = useState<Record<string, boolean>>({});
  const summaryHoverStoreRef = useRef<SummaryHoverStore | null>(null);
  if (!summaryHoverStoreRef.current) {
    summaryHoverStoreRef.current = createSummaryHoverStore();
  }
  const summaryHoverStore = summaryHoverStoreRef.current;
  const hoverRedPlayer = useCallback(
    (player: PitchCardHoverPayload) => summaryHoverStore.setHover(player, 'RED'),
    [summaryHoverStore],
  );
  const hoverBluePlayer = useCallback(
    (player: PitchCardHoverPayload) => summaryHoverStore.setHover(player, 'BLUE'),
    [summaryHoverStore],
  );
  const leavePlayer = useCallback(
    (id: string) => summaryHoverStore.clearHover(id),
    [summaryHoverStore],
  );
  const handleSwapRed = useCallback(
    (fromSlotId: string, toSlotId: string) => onSwapSlots?.('RED', fromSlotId, toSlotId),
    [onSwapSlots],
  );
  const handleSwapBlue = useCallback(
    (fromSlotId: string, toSlotId: string) => onSwapSlots?.('BLUE', fromSlotId, toSlotId),
    [onSwapSlots],
  );

  const viewerRole: SummaryViewerRole = useMemo(
    () =>
      explicitViewerRole ??
      resolveSummaryViewerRole({
        isOnline,
        isHost,
        mySide,
        isWatchSpectator,
        controlMode: draft.controlMode,
      }),
    [draft.controlMode, explicitViewerRole, isHost, isOnline, isWatchSpectator, mySide],
  );

  const checklistSide: PlayerSide | null =
    viewerRole === 'RED' ? 'RED' : viewerRole === 'BLUE' ? 'BLUE' : null;
  const showChecklist = checklistSide !== null;
  const hasBottomPanel = showChecklist;

  const handleToggleObsWebcams = useCallback(() => {
    setObsWebcams((prev) => {
      const next = !prev;
      saveObsWebcamsFlag(next);
      return next;
    });
  }, []);

  const handleToggleBottomCollapsed = useCallback(() => {
    setIsBottomCollapsed((prev) => {
      const next = !prev;
      saveSummaryBottomCollapsedFlag(next);
      return next;
    });
  }, []);

  const [copiedText, setCopiedText] = useState(false);

  const redSummary = useMemo(() => buildSquadSummary(draft.players.RED), [draft.players.RED]);
  const blueSummary = useMemo(() => buildSquadSummary(draft.players.BLUE), [draft.players.BLUE]);

  // Список игроков для чек-листа сборки в EA FC 27 (строго для своей стороны RED / BLUE)
  const checklistItems = useMemo(() => {
    if (!checklistSide) {
      return [];
    }
    const player = draft.players[checklistSide];
    const starters = player.optimalSquad.startingAssignments
      .filter((a): a is { slot: typeof a.slot; card: DraftCard } => Boolean(a.card))
      .map((a) => ({
        key: `${checklistSide}-${a.slot.slotId}-${a.card.id}`,
        slotLabel: a.slot.label,
        card: a.card,
        isBench: false,
      }));
    const benchCard = player.manualSlotArrangement
      ? (player.benchedCard ?? player.optimalSquad.benchedCard)
      : player.optimalSquad.benchedCard;
    if (benchCard) {
      starters.push({
        key: `${checklistSide}-BENCH-${benchCard.id}`,
        slotLabel: '12-й (Запас)',
        card: benchCard,
        isBench: true,
      });
    }
    return starters;
  }, [checklistSide, draft.players]);

  const checkedCount = checklistItems.filter((item) => checkedCardIds[item.key]).length;
  const emptyLinks = useMemo(() => new Map<string, ChemLinkType[]>(), []);

  const handleCopyText = async () => {
    const text = formatDraftSummaryText(draft);
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
    }
    setCopiedText(true);
    window.setTimeout(() => setCopiedText(false), 2200);
  };

  const redGg = useMemo(
    () => averageGg(draft.players.RED.optimalSquad.startingAssignments),
    [draft.players.RED.optimalSquad.startingAssignments],
  );
  const blueGg = useMemo(
    () => averageGg(draft.players.BLUE.optimalSquad.startingAssignments),
    [draft.players.BLUE.optimalSquad.startingAssignments],
  );
  const redLeadsGg = redGg !== null && blueGg !== null && redGg > blueGg;
  const blueLeadsGg = redGg !== null && blueGg !== null && blueGg > redGg;

  const shellClasses = [
    'summary-shell',
    obsWebcams ? 'summary-shell--webcams' : '',
    activeTab === 'HISTORY'
      ? 'summary-shell--history'
      : !hasBottomPanel
        ? 'summary-shell--no-bottom'
        : isBottomCollapsed
          ? 'summary-shell--bottom-collapsed'
          : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className="summary-root"
      data-testid="draft-summary-root"
      data-summary-role={viewerRole}
      data-obs-webcams={obsWebcams ? 'on' : 'off'}
      data-bottom-collapsed={isBottomCollapsed ? 'true' : 'false'}
    >
      <div className={shellClasses}>
        {/* СТРОКА 1: Компактная верхняя панель (ровно 48px на десктопе — как в DraftStage) */}
        <header className="summary-topbar">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-amber-400/40 bg-amber-500/20 text-amber-300">
              <Trophy className="h-3.5 w-3.5" />
            </div>
            <div className="flex min-w-0 items-center gap-x-2">
              <span className="shrink-0 rounded-md border border-amber-400/35 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-black uppercase tracking-wider text-amber-200">
                Драфт завершён
              </span>
              {draft.settings.poolLabel && draft.settings.poolLabel !== 'Все лиги' && (
                <span
                  title={`Пул лиг: ${draft.settings.poolLabel}`}
                  className="hidden max-w-[140px] shrink-0 truncate rounded-md border border-sky-400/40 bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-bold text-sky-100 2xl:inline-flex"
                >
                  {draft.settings.poolLabel}
                </span>
              )}
              {draft.settings.paceLabel && (
                <span
                  title={`Фильтр скорости полевых: ${draft.settings.paceLabel} (не влияет на ВРТ)`}
                  className="hidden shrink-0 rounded-md border border-emerald-400/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-extrabold text-emerald-100 xl:inline-flex"
                >
                  {draft.settings.paceLabel}
                </span>
              )}
              <h1 className="truncate text-xs font-extrabold text-white xl:text-sm">
                <span className="text-rose-300">{redSummary.playerName}</span>
                <span className="mx-1.5 text-slate-500">vs</span>
                <span className="text-sky-300">{blueSummary.playerName}</span>
              </h1>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {isWatchSpectator && (
              <span className="inline-flex items-center gap-1 rounded-lg border border-violet-400/40 bg-violet-500/20 px-2 py-1 text-[11px] font-bold text-violet-100">
                <Eye className="h-3.5 w-3.5 text-violet-300" />
                НАБЛЮДАТЕЛЬ · 👁 {spectatorCount}
              </span>
            )}

            <button
              type="button"
              onClick={handleToggleObsWebcams}
              data-testid="summary-obs-webcams-toggle"
              title={
                obsWebcams
                  ? 'Выключить 16:9 рамки под веб-камеры OBS (расширит поля)'
                  : 'Включить режим вебок OBS (в тех же координатах, что на экране сборки)'
              }
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold transition ${
                obsWebcams
                  ? 'border-sky-400/60 bg-sky-500/20 text-sky-100 shadow-[0_0_12px_rgba(56,189,248,0.2)]'
                  : 'border-white/10 bg-white/[0.04] text-slate-300 hover:bg-white/[0.09] hover:text-white'
              }`}
            >
              {obsWebcams ? <Video className="h-3.5 w-3.5 text-sky-300" /> : <VideoOff className="h-3.5 w-3.5" />}
              <span className="hidden sm:inline">Вебки / OBS</span>
            </button>

            {isHost && isOnline && watchUrl && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(watchUrl);
                    setCopiedWatchUrl(true);
                    window.setTimeout(() => setCopiedWatchUrl(false), 2000);
                  } catch {
                    // ignore
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-violet-400/35 bg-violet-500/15 px-2 py-1 text-[11px] font-bold text-violet-100 transition hover:bg-violet-500/25"
              >
                {copiedWatchUrl ? (
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-violet-300" />
                )}
                👁 {spectatorCount} · {copiedWatchUrl ? 'Скопировано!' : 'Зрителям'}
              </button>
            )}

            {/* Вкладки Итоги <-> История матчей (H2H) */}
            {!isWatchSpectator && (
              <div className="inline-flex rounded-lg border border-white/10 bg-slate-950/75 p-0.5">
                <button
                  type="button"
                  onClick={() => setActiveTab('SUMMARY')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold transition ${
                    activeTab === 'SUMMARY'
                      ? 'bg-sky-500/25 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Trophy className="h-3 w-3" />
                  Итоги
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('HISTORY')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11px] font-bold transition ${
                    activeTab === 'HISTORY'
                      ? 'bg-amber-500/25 text-amber-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <History className="h-3 w-3" />
                  История ({history.length})
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleCopyText()}
              className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/15 px-2 py-1 text-[11px] font-bold text-sky-200 transition hover:bg-sky-500/25"
            >
              {copiedText ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
              <span className="hidden xl:inline">{copiedText ? 'Скопировано!' : 'Копировать текстом'}</span>
              <span className="xl:hidden">{copiedText ? 'Ок!' : 'Текст'}</span>
            </button>

            <button
              type="button"
              onClick={onInspectBoard}
              className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[11px] font-semibold text-slate-200 transition hover:bg-white/10"
            >
              <Eye className="h-3.5 w-3.5" />
              Доска
            </button>

            {isHost && (draft.canUndo ?? draft.history.length > 0) && (
              <button
                type="button"
                onClick={onUndo}
                title={draft.lastActionLabel}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-400/50 bg-amber-400/15 px-2 py-1 text-[11px] font-bold text-amber-100 transition hover:bg-amber-400/25"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span className="hidden 2xl:inline">Откатить ход</span>
                <span className="2xl:hidden">Откат</span>
              </button>
            )}

            {isHost && (
              <button
                type="button"
                onClick={onReturnToLobby}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 px-2.5 py-1 text-[11px] font-extrabold text-slate-950 transition hover:bg-emerald-400"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {isOnline ? 'Новый драфт' : 'В меню'}
              </button>
            )}
          </div>
        </header>

        {activeTab === 'HISTORY' ? (
          <div className="summary-history-scroll">
            <MatchHistoryPanel history={history} onDeleteEntry={onDeleteHistoryEntry} />
          </div>
        ) : (
          <>
            {/* СТРОКА 2: Два итоговых состава с объединёнными шапками, OBS-вебками и адаптивными полями */}
            <section className="summary-pitches-grid" data-testid="summary-pitches">
              <TacticalPitch
                layout="summary"
                showObsWebcam={obsWebcams}
                side="RED"
                player={draft.players.RED}
                formation={draft.players.RED.formation}
                summaryMeta={{
                  spentBudget: redSummary.spentBudget,
                  startingBudget: redSummary.startingBudget,
                  remainingBudget: redSummary.remainingBudget,
                  totalCoinPrice: redSummary.totalCoinPrice,
                  averageOvr: redSummary.averageOvr,
                  usedPandora: redSummary.usedPandora,
                  isStageWinner: false,
                  leadsGg: redLeadsGg,
                }}
                currentRoundSlotIds={EMPTY_ROUND_SLOT_IDS}
                isActiveTurn={false}
                isMySide={isOnline && !isWatchSpectator && mySide === 'RED'}
                highlightedLinks={emptyLinks}
                hoveredCard={null}
                onPitchCardHover={hoverRedPlayer}
                onPitchCardLeave={leavePlayer}
                canSwapSlots={
                  Boolean(onSwapSlots) &&
                  !isWatchSpectator &&
                  (!isOnline || (draft.controlMode === 'HOST_ONLY' ? isHost : mySide === 'RED'))
                }
                onSwapSlots={onSwapSlots ? handleSwapRed : undefined}
              />

              <TacticalPitch
                layout="summary"
                showObsWebcam={obsWebcams}
                side="BLUE"
                player={draft.players.BLUE}
                formation={draft.players.BLUE.formation}
                summaryMeta={{
                  spentBudget: blueSummary.spentBudget,
                  startingBudget: blueSummary.startingBudget,
                  remainingBudget: blueSummary.remainingBudget,
                  totalCoinPrice: blueSummary.totalCoinPrice,
                  averageOvr: blueSummary.averageOvr,
                  usedPandora: blueSummary.usedPandora,
                  isStageWinner: false,
                  leadsGg: blueLeadsGg,
                }}
                currentRoundSlotIds={EMPTY_ROUND_SLOT_IDS}
                isActiveTurn={false}
                isMySide={isOnline && !isWatchSpectator && mySide === 'BLUE'}
                highlightedLinks={emptyLinks}
                hoveredCard={null}
                onPitchCardHover={hoverBluePlayer}
                onPitchCardLeave={leavePlayer}
                canSwapSlots={
                  Boolean(onSwapSlots) &&
                  !isWatchSpectator &&
                  (!isOnline || (draft.controlMode === 'HOST_ONLY' ? isHost : mySide === 'BLUE'))
                }
                onSwapSlots={onSwapSlots ? handleSwapBlue : undefined}
              />
            </section>

            <SummaryHoverTooltipLayer
              hoverStore={summaryHoverStore}
              showGgRating={draft.settings.showGgRating}
              redName={draft.players.RED.name}
              blueName={draft.players.BLUE.name}
            />

            {/* СТРОКА 3: Компактный полноширинный сворачиваемый чек-лист сборки (6×2; только для RED/BLUE) */}
            {hasBottomPanel && checklistSide && (
              isBottomCollapsed ? (
                <button
                  type="button"
                  onClick={handleToggleBottomCollapsed}
                  data-testid="summary-bottom-collapsed-bar"
                  aria-expanded={false}
                  className="summary-bottom-collapsed"
                >
                  <span className="inline-flex min-w-0 items-center gap-2 text-xs font-extrabold text-slate-100">
                    <ChevronUp className="h-4 w-4 shrink-0 text-sky-300" />
                    <span className="truncate">Чек-лист сборки в EA FC 27</span>
                  </span>

                  <span className="flex shrink-0 items-center gap-2 text-[11px]">
                    <span
                      className={`rounded-md border px-2 py-0.5 font-mono font-bold ${
                        checklistSide === 'RED'
                          ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                          : 'border-sky-400/35 bg-sky-500/15 text-sky-200'
                      }`}
                    >
                      {draft.players[checklistSide].name}: {checkedCount}/{checklistItems.length}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/5 px-2 py-0.5 font-bold text-slate-200">
                      <ChevronUp className="h-3.5 w-3.5 text-sky-300" />
                      <span>Развернуть</span>
                    </span>
                  </span>
                </button>
              ) : (
                <section
                  className="summary-bottom-grid summary-bottom-grid--single"
                  data-testid="summary-bottom-panel"
                >
                  <div
                    className="summary-bottom-card"
                    data-testid="summary-checklist"
                    data-checklist-side={checklistSide}
                  >
                    <div className="flex shrink-0 items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <h3 className="truncate text-xs font-extrabold text-white">
                          Чек-лист сборки в EA FC 27
                        </h3>
                        <span
                          className={`shrink-0 rounded-md border px-1.5 py-0.5 text-[10px] font-extrabold leading-none ${
                            checklistSide === 'RED'
                              ? 'border-rose-400/40 bg-rose-500/20 text-rose-100'
                              : 'border-sky-400/40 bg-sky-500/20 text-sky-100'
                          }`}
                        >
                          {draft.players[checklistSide].name}
                        </span>
                        <span className="shrink-0 rounded-md border border-emerald-400/30 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none text-emerald-200">
                          {checkedCount}/{checklistItems.length}
                        </span>
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        <div className="hidden h-1.5 w-24 shrink-0 overflow-hidden rounded-full bg-white/10 sm:block xl:w-32">
                          <div
                            style={{
                              width: `${checklistItems.length > 0 ? Math.round((checkedCount / checklistItems.length) * 100) : 0}%`,
                            }}
                            className="h-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all duration-200"
                          />
                        </div>

                        <button
                          type="button"
                          onClick={handleToggleBottomCollapsed}
                          data-testid="summary-bottom-toggle"
                          aria-expanded={true}
                          title="Свернуть чек-лист (увеличит поля составов)"
                          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-0.5 text-[11px] font-bold text-slate-200 transition hover:border-sky-400/45 hover:bg-white/10 hover:text-white"
                        >
                          <ChevronDown className="h-3.5 w-3.5 text-sky-300" />
                          <span>Свернуть</span>
                        </button>
                      </div>
                    </div>

                    <div className="summary-checklist-scroll mt-1">
                      <div
                        className="summary-checklist-grid grid grid-cols-2 content-start gap-1 sm:grid-cols-3 lg:grid-cols-6 xl:gap-1.5"
                        data-testid="summary-checklist-grid"
                      >
                        {checklistItems.map((item) => {
                          const checked = Boolean(checkedCardIds[item.key]);
                          return (
                            <button
                              key={item.key}
                              type="button"
                              data-checklist-item={item.key}
                              onClick={() =>
                                setCheckedCardIds((prev) => ({ ...prev, [item.key]: !prev[item.key] }))
                              }
                              className={`flex min-h-[28px] items-center justify-between gap-1.5 rounded-lg border px-2 py-[2px] text-left transition xl:min-h-[30px] ${
                                checked
                                  ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-100'
                                  : 'border-white/10 bg-slate-950/60 text-slate-200 hover:bg-white/10'
                              }`}
                            >
                              <div className="flex min-w-0 items-center gap-1.5">
                                {checked ? (
                                  <CheckSquare className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                                ) : (
                                  <Square className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                                )}
                                <div className="min-w-0">
                                  <p
                                    className={`truncate text-[11px] font-bold leading-[1.12] ${
                                      checked ? 'line-through opacity-75' : ''
                                    }`}
                                  >
                                    {item.card.name}
                                  </p>
                                  <p className="truncate text-[9.5px] leading-[1.12] text-slate-400">
                                    {item.slotLabel} · {item.card.ovr} · {item.card.clubName}
                                  </p>
                                </div>
                              </div>
                              <span className="shrink-0 font-mono text-[10px] font-bold text-amber-300">
                                {formatCoinsReadable(item.card.coinPrice)}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>
                </section>
              )
            )}
          </>
        )}
      </div>
    </div>
  );
}
