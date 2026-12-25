import { averageGg } from '@shared/engine/averageGg';
import { useMemo, useState } from 'react';
import {
  ArrowLeft,
  Undo2,
  Check,
  CheckSquare,
  Coins,
  Copy,
  Eye,
  History,
  Save,
  Sparkles,
  Square,
  Trash2,
  Trophy,
} from 'lucide-react';
import type {
  ChemLinkType,
  DraftCard,
  DraftState,
  MatchHistoryEntry,
  PlayerSide,
  TwoLegMatchScore,
} from '@shared/types';
import {
  buildSquadSummary,
  computeH2HStats,
  createMatchHistoryEntry,
  formatCoinsReadable,
  formatDraftSummaryText,
} from '../utils/storage';
import { CardHoverTooltip } from './CardHoverTooltip';
import { TacticalPitch, type PitchCardHoverPayload } from './TacticalPitch';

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
  spectatorCount?: number;
  watchUrl?: string;
  history: readonly MatchHistoryEntry[];
  onSaveMatchHistory: (entry: MatchHistoryEntry) => void;
  onDeleteHistoryEntry: (id: string) => void;
  onUndo: () => void;
  onInspectBoard: () => void;
  onReturnToLobby: () => void;
}

/**
 * Финальный экран итогов драфта и Истории друзей (H2H):
 * 2 оптимальных состава (11+1), сравнение PTS/монет/химии, бейдж +7 PTS,
 * чек-лист сборки в EA FC 27, ввод счёта 2 матчей и копирование составов текстом.
 */
export function DraftSummary({
  draft,
  mySide,
  isHost,
  isOnline,
  isWatchSpectator = false,
  spectatorCount = 0,
  watchUrl,
  history,
  onSaveMatchHistory,
  onDeleteHistoryEntry,
  onUndo,
  onInspectBoard,
  onReturnToLobby,
}: DraftSummaryProps) {
  const [activeTab, setActiveTab] = useState<'SUMMARY' | 'HISTORY'>('SUMMARY');
  const [copiedWatchUrl, setCopiedWatchUrl] = useState(false);
  const [checklistSide, setChecklistSide] = useState<PlayerSide>(mySide);
  const [checkedCardIds, setCheckedCardIds] = useState<Record<string, boolean>>({});
  const [hoveredPlayer, setHoveredPlayer] = useState<(PitchCardHoverPayload & { side: PlayerSide }) | null>(null);
  const leavePlayer = (id: string) => {
    setHoveredPlayer((current) => current?.card.id === id ? null : current);
  };

  // Счёт 2 матчей
  const [m1Red, setM1Red] = useState(0);
  const [m1Blue, setM1Blue] = useState(0);
  const [m2Red, setM2Red] = useState(0);
  const [m2Blue, setM2Blue] = useState(0);
  const [savedNotice, setSavedNotice] = useState(false);
  const [copiedText, setCopiedText] = useState(false);

  const redSummary = useMemo(() => buildSquadSummary(draft.players.RED), [draft.players.RED]);
  const blueSummary = useMemo(() => buildSquadSummary(draft.players.BLUE), [draft.players.BLUE]);

  const legs: TwoLegMatchScore = useMemo(
    () => ({
      match1: { redGoals: m1Red, blueGoals: m1Blue },
      match2: { redGoals: m2Red, blueGoals: m2Blue },
      totalRedGoals: m1Red + m2Red,
      totalBlueGoals: m1Blue + m2Blue,
    }),
    [m1Blue, m1Red, m2Blue, m2Red],
  );

  // Определяем обладателя бейджа «+7 PTS НА СЛЕДУЮЩУЮ СТАДИЮ»
  const stageWinnerSide: PlayerSide | null = useMemo(() => {
    if (legs.totalRedGoals !== legs.totalBlueGoals) {
      return legs.totalRedGoals > legs.totalBlueGoals ? 'RED' : 'BLUE';
    }
    return null;
  }, [legs.totalBlueGoals, legs.totalRedGoals]);

  const hasEnteredScore = m1Red + m1Blue + m2Red + m2Blue > 0;

  // Список игроков для чек-листа сборки в EA FC 27
  const checklistItems = useMemo(() => {
    const player = draft.players[checklistSide];
    const starters = player.optimalSquad.startingAssignments
      .filter((a): a is { slot: typeof a.slot; card: DraftCard } => Boolean(a.card))
      .map((a) => ({
        key: `${checklistSide}-${a.card.id}`,
        slotLabel: a.slot.label,
        card: a.card,
        isBench: false,
      }));
    if (player.optimalSquad.benchedCard) {
      starters.push({
        key: `${checklistSide}-${player.optimalSquad.benchedCard.id}`,
        slotLabel: '12-й (Запас)',
        card: player.optimalSquad.benchedCard,
        isBench: true,
      });
    }
    return starters;
  }, [checklistSide, draft.players]);

  const checkedCount = checklistItems.filter((item) => checkedCardIds[item.key]).length;
  const emptyLinks = useMemo(() => new Map<string, ChemLinkType[]>(), []);

  const handleSaveResult = () => {
    const entry = createMatchHistoryEntry(draft, legs);
    onSaveMatchHistory(entry);
    setSavedNotice(true);
    window.setTimeout(() => setSavedNotice(false), 3000);
  };

  const handleCopyText = async () => {
    const text = formatDraftSummaryText(draft, hasEnteredScore ? legs : undefined);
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

  const parseGoal = (raw: string): number => {
    const n = Number(raw);
    return Number.isFinite(n) ? Math.max(0, Math.min(30, Math.round(n))) : 0;
  };

  return (
    <div className="min-h-screen bg-[radial-gradient(ellipse_at_top_left,_rgba(244,63,94,0.16),_transparent_42%),radial-gradient(ellipse_at_top_right,_rgba(56,189,248,0.16),_transparent_42%),#080c16] px-4 py-5 text-slate-100 sm:px-6">
      <div className="mx-auto flex max-w-[1600px] flex-col gap-5">
        {/* Верхняя шапка итогов */}
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-white/10 bg-white/[0.04] px-5 py-4 backdrop-blur-xl">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-amber-400/40 bg-amber-500/20 text-amber-300">
              <Trophy className="h-6 w-6" />
            </div>
            <div>
              <p className="text-xs font-bold uppercase tracking-widest text-amber-300">
                Драфт завершён · Финальные составы
              </p>
              <h1 className="text-xl font-extrabold text-white">
                {redSummary.playerName} vs {blueSummary.playerName}
              </h1>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isWatchSpectator && (
              <span className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/40 bg-violet-500/20 px-3 py-2 text-xs font-bold text-violet-100">
                <Eye className="h-3.5 w-3.5 text-violet-300" />
                НАБЛЮДАТЕЛЬ · 👁 {spectatorCount}
              </span>
            )}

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
                className="inline-flex items-center gap-1.5 rounded-xl border border-violet-400/35 bg-violet-500/15 px-3 py-2 text-xs font-bold text-violet-100 transition hover:bg-violet-500/25"
              >
                {copiedWatchUrl ? (
                  <Check className="h-3.5 w-3.5 text-emerald-300" />
                ) : (
                  <Copy className="h-3.5 w-3.5 text-violet-300" />
                )}
                👁 {spectatorCount} · {copiedWatchUrl ? 'Скопировано!' : 'Ссылка зрителям'}
              </button>
            )}

            {/* Вкладки Итоги <-> История матчей (H2H) */}
            {!isWatchSpectator && (
              <div className="inline-flex rounded-xl border border-white/10 bg-slate-950/75 p-1">
                <button
                  type="button"
                  onClick={() => setActiveTab('SUMMARY')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    activeTab === 'SUMMARY'
                      ? 'bg-sky-500/25 text-white'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Trophy className="h-3.5 w-3.5" />
                  Итоги драфта
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('HISTORY')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                    activeTab === 'HISTORY'
                      ? 'bg-amber-500/25 text-amber-100'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  История матчей ({history.length})
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={() => void handleCopyText()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/40 bg-sky-500/15 px-3.5 py-2 text-xs font-bold text-sky-200 transition hover:bg-sky-500/25"
            >
              {copiedText ? <Check className="h-4 w-4 text-emerald-300" /> : <Copy className="h-4 w-4" />}
              {copiedText ? 'Скопировано!' : 'Скопировать составы текстом'}
            </button>

            <button
              type="button"
              onClick={onInspectBoard}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs font-semibold text-slate-300 transition hover:bg-white/10"
            >
              <Eye className="h-3.5 w-3.5" />
              Доска драфта
            </button>

            {isHost && (draft.canUndo ?? draft.history.length > 0) && (
              <button type="button" onClick={onUndo} title={draft.lastActionLabel}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-400/50 bg-amber-400/15 px-3 py-2 text-xs font-bold text-amber-100">
                <Undo2 className="h-4 w-4" /> Откатить последний ход
              </button>
            )}
            {isHost && (
              <button
                type="button"
                onClick={onReturnToLobby}
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 px-4 py-2 text-xs font-extrabold text-slate-950 transition hover:bg-emerald-400"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {isOnline ? 'Новый драфт (в лобби)' : 'В меню'}
              </button>
            )}
          </div>
        </header>

        {activeTab === 'HISTORY' ? (
          <MatchHistoryPanel history={history} onDeleteEntry={onDeleteHistoryEntry} />
        ) : (
          <>
            {/* Сравнение показателей и бейдж +7 PTS НА СЛЕДУЮЩУЮ СТАДИЮ */}
            <section className="grid gap-4 md:grid-cols-2">
              {[
                { side: 'RED' as const, summary: redSummary },
                { side: 'BLUE' as const, summary: blueSummary },
              ].map(({ side, summary }) => {
                const gg = averageGg(draft.players[side].optimalSquad.startingAssignments);
                const rivalGg = averageGg(draft.players[side === 'RED' ? 'BLUE' : 'RED'].optimalSquad.startingAssignments);
                const leads = gg !== null && rivalGg !== null && gg > rivalGg;
                const isRed = side === 'RED';
                const isWinner = stageWinnerSide === side;
                return (
                  <div
                    key={side}
                    className={`rounded-2xl border p-4 backdrop-blur-xl transition ${
                      isWinner
                        ? 'border-amber-400/75 bg-gradient-to-br from-amber-500/15 via-slate-900/90 to-slate-950/90 shadow-[0_0_32px_rgba(251,191,36,0.22)]'
                        : isRed
                          ? 'border-rose-500/35 bg-rose-500/[0.07]'
                          : 'border-sky-500/35 bg-sky-500/[0.07]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span
                          className={`h-3 w-3 rounded-full ${isRed ? 'bg-rose-500' : 'bg-sky-400'}`}
                        />
                        <h2 className="text-base font-extrabold text-white">{summary.playerName}</h2>
                        <span className="rounded-lg border border-white/10 bg-black/30 px-2 py-0.5 text-[11px] font-bold text-slate-300">
                          {summary.formationId}
                        </span>
                      </div>

                      {isWinner && (
                        <span className="inline-flex items-center gap-1.5 rounded-xl border border-amber-300/70 bg-amber-400/25 px-3 py-1 text-xs font-black uppercase tracking-wider text-amber-100">
                          <Sparkles className="h-3.5 w-3.5 text-amber-300" />
                          +7 PTS НА СЛЕДУЮЩУЮ СТАДИЮ
                        </span>
                      )}
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                      <div className="rounded-xl border border-white/10 bg-slate-950/65 p-2.5">
                        <p className="text-[10px] font-semibold uppercase text-slate-400">
                          Потрачено PTS
                        </p>
                        <p className="mt-1 text-sm font-black text-amber-200">
                          {summary.spentBudget}/{summary.startingBudget}
                        </p>
                        <p className="text-[10px] text-slate-400">
                          {summary.budgetSpentPercent}% бюджета
                        </p>
                      </div>

                      <div className="rounded-xl border border-white/10 bg-slate-950/65 p-2.5">
                        <p className="text-[10px] font-semibold uppercase text-slate-400">
                          Цена в монетах
                        </p>
                        <p className="mt-1 inline-flex items-center gap-1 font-mono text-sm font-black text-amber-300">
                          <Coins className="h-3.5 w-3.5" />
                          {formatCoinsReadable(summary.totalCoinPrice)}
                        </p>
                        <p className="text-[10px] text-slate-400">всего состава</p>
                      </div>

                      <div className="rounded-xl border border-white/10 bg-slate-950/65 p-2.5">
                        <p className="text-[10px] font-semibold uppercase text-slate-400">
                          Сыгранность
                        </p>
                        <p className="mt-1 text-sm font-black text-emerald-300">
                          {summary.totalChemistry} / 33
                        </p>
                        <p className="text-[10px] text-slate-400">
                          {draft.settings.useOptimalManager ? 'с авто-тренером' : 'без тренера'}
                        </p>
                      </div>

                      <div className="rounded-xl border border-white/10 bg-slate-950/65 p-2.5">
                        <p className="text-[10px] font-semibold uppercase text-slate-400">
                          Средний OVR
                        </p>
                        <p className="mt-1 text-sm font-black text-white">
                          {summary.averageOvr}{' '}
                          <span className={leads ? 'rounded bg-amber-400/20 px-1 text-amber-200' : 'text-slate-300'}>
                            Ср. GG {gg?.toFixed(1) ?? '—'}
                          </span>
                        </p>
                        <p className="text-[10px] text-slate-400">
                          {summary.usedPandora ? '11 из 12 (Пандора)' : '11 игроков'}
                        </p>
                      </div>
                    </div>
                  </div>
                );
              })}
            </section>

            {/* Два итоговых состава рядом (оптимальные 11 на поле + 12-й игрок сбоку) */}
            <section className="grid gap-4 lg:grid-cols-2">
              <TacticalPitch
                side="RED"
                player={draft.players.RED}
                formation={draft.players.RED.formation}
                currentRoundSlotIds={[]}
                isActiveTurn={false}
                isMySide={isOnline && !isWatchSpectator && mySide === 'RED'}
                useOptimalManager={draft.settings.useOptimalManager}
                highlightedLinks={emptyLinks}
                hoveredCard={null}
                onPitchCardHover={(player) => setHoveredPlayer({ ...player, side: 'RED' })}
                onPitchCardLeave={leavePlayer}
              />

              <TacticalPitch
                side="BLUE"
                player={draft.players.BLUE}
                formation={draft.players.BLUE.formation}
                currentRoundSlotIds={[]}
                isActiveTurn={false}
                isMySide={isOnline && !isWatchSpectator && mySide === 'BLUE'}
                useOptimalManager={draft.settings.useOptimalManager}
                highlightedLinks={emptyLinks}
                hoveredCard={null}
                onPitchCardHover={(player) => setHoveredPlayer({ ...player, side: 'BLUE' })}
                onPitchCardLeave={leavePlayer}
              />
            </section>

            {hoveredPlayer && (
              <CardHoverTooltip
                card={hoveredPlayer.card}
                showGgRating={draft.settings.showGgRating}
                anchor={hoveredPlayer.anchor}
                preview={null}
                previewSide={hoveredPlayer.side}
                previewOwnerName={draft.players[hoveredPlayer.side].name}
                pitchChemistry={hoveredPlayer}
                isWaitingOpponentTurn={false}
              />
            )}

            {/* Нижняя зона: Чек-лист сборки в EA FC 27 + Блок счёта 2 матчей */}
            <section className="grid gap-4 lg:grid-cols-2">
              {/* Чек-лист сборки в EA FC 27 */}
              <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-xl">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-extrabold text-white">
                      Чек-лист сборки в EA FC 27
                    </h3>
                    <p className="text-xs text-slate-400">
                      Отмечайте купленных и выставленных игроков: {checkedCount} /{' '}
                      {checklistItems.length}
                    </p>
                  </div>

                  <div className="inline-flex rounded-xl border border-white/10 bg-slate-950/75 p-1">
                    <button
                      type="button"
                      onClick={() => setChecklistSide('RED')}
                      className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                        checklistSide === 'RED'
                          ? 'bg-rose-500/30 text-rose-100'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {draft.players.RED.name}
                    </button>
                    <button
                      type="button"
                      onClick={() => setChecklistSide('BLUE')}
                      className={`rounded-lg px-2.5 py-1 text-xs font-bold ${
                        checklistSide === 'BLUE'
                          ? 'bg-sky-500/30 text-sky-100'
                          : 'text-slate-400 hover:text-white'
                      }`}
                    >
                      {draft.players.BLUE.name}
                    </button>
                  </div>
                </div>

                {/* Прогресс-бар */}
                <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-white/10">
                  <div
                    style={{
                      width: `${checklistItems.length > 0 ? Math.round((checkedCount / checklistItems.length) * 100) : 0}%`,
                    }}
                    className="h-full bg-gradient-to-r from-emerald-400 to-sky-400 transition-all duration-200"
                  />
                </div>

                <div className="mt-3 grid gap-1.5 sm:grid-cols-2">
                  {checklistItems.map((item) => {
                    const checked = Boolean(checkedCardIds[item.key]);
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() =>
                          setCheckedCardIds((prev) => ({ ...prev, [item.key]: !prev[item.key] }))
                        }
                        className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition ${
                          checked
                            ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-100'
                            : 'border-white/10 bg-slate-950/60 text-slate-200 hover:bg-white/10'
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          {checked ? (
                            <CheckSquare className="h-4 w-4 shrink-0 text-emerald-400" />
                          ) : (
                            <Square className="h-4 w-4 shrink-0 text-slate-500" />
                          )}
                          <div className="min-w-0">
                            <p
                              className={`truncate font-bold ${checked ? 'line-through opacity-75' : ''}`}
                            >
                              {item.card.name}
                            </p>
                            <p className="truncate text-[10px] text-slate-400">
                              {item.slotLabel} · {item.card.ovr} OVR · {item.card.clubName}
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

              {/* Блок счёта 2 матчей и сохранения в H2H */}
              {!isWatchSpectator && (
              <div className="flex flex-col justify-between rounded-2xl border border-white/10 bg-white/[0.04] p-5 backdrop-blur-xl">
                <div>
                  <h3 className="text-sm font-extrabold text-white">
                    Результат 2 матчей в EA FC 27 и запись в H2H
                  </h3>
                  <p className="mt-0.5 text-xs text-slate-400">
                    Введите счёт обоих матчей (дома и в гостях). Победитель по сумме получает
                    бонус <strong className="text-amber-300">+7 PTS</strong> на следующую стадию!
                  </p>

                  <div className="mt-4 space-y-3">
                    {/* Матч 1 */}
                    <div className="grid grid-cols-[90px_1fr_auto_1fr] items-center gap-2 rounded-xl border border-white/10 bg-slate-950/65 px-3.5 py-2.5">
                      <span className="text-xs font-bold text-slate-300">Матч 1</span>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        value={m1Red}
                        onChange={(e) => setM1Red(parseGoal(e.target.value))}
                        aria-label="Голы Красного в Матче 1"
                        className="w-full rounded-lg border border-rose-500/40 bg-slate-900 py-1.5 text-center font-mono text-sm font-black text-rose-200 outline-none focus:border-rose-400"
                      />
                      <span className="font-mono font-bold text-slate-500">:</span>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        value={m1Blue}
                        onChange={(e) => setM1Blue(parseGoal(e.target.value))}
                        aria-label="Голы Синего в Матче 1"
                        className="w-full rounded-lg border border-sky-500/40 bg-slate-900 py-1.5 text-center font-mono text-sm font-black text-sky-200 outline-none focus:border-sky-400"
                      />
                    </div>

                    {/* Матч 2 */}
                    <div className="grid grid-cols-[90px_1fr_auto_1fr] items-center gap-2 rounded-xl border border-white/10 bg-slate-950/65 px-3.5 py-2.5">
                      <span className="text-xs font-bold text-slate-300">Матч 2</span>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        value={m2Red}
                        onChange={(e) => setM2Red(parseGoal(e.target.value))}
                        aria-label="Голы Красного в Матче 2"
                        className="w-full rounded-lg border border-rose-500/40 bg-slate-900 py-1.5 text-center font-mono text-sm font-black text-rose-200 outline-none focus:border-rose-400"
                      />
                      <span className="font-mono font-bold text-slate-500">:</span>
                      <input
                        type="number"
                        min={0}
                        max={30}
                        value={m2Blue}
                        onChange={(e) => setM2Blue(parseGoal(e.target.value))}
                        aria-label="Голы Синего в Матче 2"
                        className="w-full rounded-lg border border-sky-500/40 bg-slate-900 py-1.5 text-center font-mono text-sm font-black text-sky-200 outline-none focus:border-sky-400"
                      />
                    </div>

                    {/* Итог по сумме 2 матчей */}
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-400/30 bg-amber-500/10 px-4 py-3">
                      <span className="text-xs font-bold text-amber-100">
                        Сумма 2 матчей:{' '}
                        <span className="ml-1 font-mono text-base font-black text-white">
                          {legs.totalRedGoals} : {legs.totalBlueGoals}
                        </span>
                      </span>

                      <span className="text-xs font-extrabold text-amber-200">
                        {stageWinnerSide === 'RED'
                          ? `🏆 ${redSummary.playerName} (+7 PTS)`
                          : stageWinnerSide === 'BLUE'
                            ? `🏆 ${blueSummary.playerName} (+7 PTS)`
                            : 'Ничья (введите счёт для определения победителя)'}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    onClick={handleSaveResult}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-amber-400 px-4 py-2.5 text-sm font-extrabold text-slate-950 transition hover:bg-amber-300"
                  >
                    {savedNotice ? (
                      <>
                        <Check className="h-4 w-4" />
                        Сохранено в историю!
                      </>
                    ) : (
                      <>
                        <Save className="h-4 w-4" />
                        Сохранить результат в историю
                      </>
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={() => setActiveTab('HISTORY')}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-xs font-bold text-slate-200 transition hover:bg-white/10"
                  >
                    <History className="h-4 w-4" />
                    Таблица H2H
                  </button>
                </div>
              </div>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
}
