import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Check,
  Copy,
  Crown,
  Eye,
  LogOut,
  Play,
  Shield,
  Sparkles,
  Undo2,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { FORMATIONS, getFormationLineSummary } from '@shared/formations';
import type { FormationId, FormationPreset, PlayerSide, Position } from '@shared/types';
import { getClientBuildId } from '@shared/buildInfo';
import { soundEngine } from '../engine/soundEngine';
import type { DraftSessionController } from '../hooks/useDraftSession';
import { loadObsWebcamsFlag, saveObsWebcamsFlag } from '../utils/obsWebcams';
import { BuildMismatchBanner, CopyDiagnosticsButton, CopyStatusButton } from './SyncDiagnosticControls';
import { getPositionLabel } from './FutCard';
import './FormationVetoStage.css';

function getLineNodeStyle(position: Position): {
  fill: string;
  stroke: string;
  text: string;
} {
  if (position === 'GK') {
    return { fill: 'rgba(245, 158, 11, 0.92)', stroke: '#fef3c7', text: '#090d16' };
  }
  if (position === 'CB' || position === 'LB' || position === 'RB') {
    return { fill: 'rgba(16, 185, 129, 0.9)', stroke: '#d1fae5', text: '#05150f' };
  }
  if (position === 'CDM' || position === 'CM' || position === 'CAM' || position === 'LM' || position === 'RM') {
    return { fill: 'rgba(56, 189, 248, 0.9)', stroke: '#e0f2fe', text: '#071525' };
  }
  return { fill: 'rgba(244, 63, 94, 0.92)', stroke: '#ffe4e6', text: '#ffffff' };
}

function MiniFormationPitch({
  preset,
  isWinner,
  isBanned,
}: {
  preset: FormationPreset;
  isWinner: boolean;
  isBanned: boolean;
}) {
  return (
    <svg
      viewBox="0 0 100 132"
      className="veto-pitch-svg"
      preserveAspectRatio="xMidYMid meet"
      aria-label={`Схема ${preset.name}`}
    >
      <defs>
        <linearGradient id={`pitch-bg-${preset.id.replace(/[^a-z0-9]/gi, '')}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={isWinner ? '#0d3b2d' : '#0b2520'} />
          <stop offset="50%" stopColor={isWinner ? '#092c24' : '#081b1a'} />
          <stop offset="100%" stopColor={isWinner ? '#0c362a' : '#0a221d'} />
        </linearGradient>
      </defs>

      {/* Поле и разметка */}
      <rect
        x="3"
        y="3"
        width="94"
        height="126"
        rx="6"
        fill={`url(#pitch-bg-${preset.id.replace(/[^a-z0-9]/gi, '')})`}
        stroke={isWinner ? 'rgba(52, 211, 153, 0.55)' : 'rgba(148, 163, 184, 0.24)'}
        strokeWidth="1"
      />
      {/* Полосы газона */}
      <rect x="4" y="18" width="92" height="16" fill="rgba(255,255,255,0.025)" />
      <rect x="4" y="50" width="92" height="16" fill="rgba(255,255,255,0.025)" />
      <rect x="4" y="82" width="92" height="16" fill="rgba(255,255,255,0.025)" />
      <rect x="4" y="114" width="92" height="14" fill="rgba(255,255,255,0.025)" />

      {/* Центральная линия и круг */}
      <line x1="3" y1="66" x2="97" y2="66" stroke="rgba(255,255,255,0.16)" strokeWidth="0.8" />
      <circle cx="50" cy="66" r="11" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="0.8" />
      <circle cx="50" cy="66" r="1.2" fill="rgba(255,255,255,0.28)" />

      {/* Штрафные площади */}
      <rect x="24" y="3" width="52" height="17" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="0.8" />
      <rect x="37" y="3" width="26" height="6.5" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="0.8" />
      <rect x="24" y="112" width="52" height="17" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="0.8" />
      <rect x="37" y="122.5" width="26" height="6.5" fill="none" stroke="rgba(255,255,255,0.16)" strokeWidth="0.8" />

      {/* 11 реальных позиций формации */}
      {preset.slots.map((slot) => {
        const px = 6 + (slot.x / 100) * 88;
        const py = 7 + (slot.y / 100) * 116;
        const style = getLineNodeStyle(slot.position);
        const label = getPositionLabel(slot.position);
        return (
          <g key={slot.slotId} transform={`translate(${px}, ${py})`}>
            <rect
              x="-8.6"
              y="-5.3"
              width="17.2"
              height="10.6"
              rx="3.2"
              fill={isBanned ? 'rgba(71, 85, 105, 0.85)' : style.fill}
              stroke={isBanned ? 'rgba(148, 163, 184, 0.5)' : style.stroke}
              strokeWidth="0.7"
            />
            <text
              x="0"
              y="0.5"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize="5.2"
              fontWeight="800"
              fill={isBanned ? '#cbd5e1' : style.text}
              style={{ letterSpacing: '-0.02em', userSelect: 'none' }}
            >
              {label}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

export interface FormationVetoStageProps {
  session: DraftSessionController;
}

/**
 * Предматчевый экран «Бан схем (Вето)» в едином киберспортивном broadcast-стиле (100dvh, без вертикального скролла).
 * Поддерживает хоста, гостя 1v1 (GitHub Pages + Supabase Realtime), наблюдателя (?watch=), Undo и режим Вебки / OBS.
 */
export function FormationVetoStage({ session }: FormationVetoStageProps) {
  const draft = session.draft!;
  const veto = draft.formationVeto!;

  const [obsWebcams, setObsWebcams] = useState<boolean>(loadObsWebcamsFlag);
  const [isMuted, setIsMuted] = useState(() => soundEngine.isMuted());
  const [copiedWatchLink, setCopiedWatchLink] = useState(false);

  const totalPool = veto.pool.length;
  const totalBansNeeded = Math.max(0, totalPool - 1);
  const bansByFormation = useMemo(() => {
    const map = new Map<FormationId, { by: PlayerSide; banIndex: number }>();
    veto.bans.forEach((ban, idx) => {
      map.set(ban.formationId, { by: ban.by, banIndex: idx + 1 });
    });
    return map;
  }, [veto.bans]);

  const remainingCount = Math.max(1, totalPool - veto.bans.length);
  const winnerId = veto.selectedFormationId;
  const isCompleted = Boolean(winnerId);
  const activeSide = veto.currentTurnSide;
  const redName = draft.players.RED.name;
  const blueName = draft.players.BLUE.name;

  // Строим ленту всех шагов вето (кто банит каждый шаг + финальный выбор схемы)
  const vetoSteps = useMemo(() => {
    const firstSide: PlayerSide =
      veto.bans.length > 0 ? veto.bans[0]!.by : veto.currentTurnSide;
    const steps: Array<{
      index: number;
      side: PlayerSide;
      bannedFormationId: FormationId | null;
      isCurrent: boolean;
      isCompleted: boolean;
    }> = [];
    for (let i = 0; i < totalBansNeeded; i += 1) {
      const existing = veto.bans[i];
      const side: PlayerSide =
        existing?.by ??
        (i % 2 === 0 ? firstSide : firstSide === 'RED' ? 'BLUE' : 'RED');
      steps.push({
        index: i,
        side,
        bannedFormationId: existing?.formationId ?? null,
        isCompleted: Boolean(existing),
        isCurrent: !isCompleted && i === veto.bans.length,
      });
    }
    return steps;
  }, [isCompleted, totalBansNeeded, veto.bans, veto.currentTurnSide]);

  const prevStateRef = useRef({
    bansCount: veto.bans.length,
    winnerId: veto.selectedFormationId,
    canAct: session.canActNow,
  });

  useEffect(() => {
    const prev = prevStateRef.current;
    if (veto.selectedFormationId && !prev.winnerId) {
      soundEngine.playPick();
    } else if (veto.bans.length > prev.bansCount) {
      soundEngine.playBan();
    }
    if (!prev.canAct && session.canActNow && !veto.selectedFormationId) {
      soundEngine.playYourTurn();
    }
    prevStateRef.current = {
      bansCount: veto.bans.length,
      winnerId: veto.selectedFormationId,
      canAct: session.canActNow,
    };
  }, [session.canActNow, veto.bans.length, veto.selectedFormationId]);

  const handleToggleObsWebcams = useCallback(() => {
    soundEngine.playClick();
    setObsWebcams((prev) => {
      const next = !prev;
      saveObsWebcamsFlag(next);
      return next;
    });
  }, []);

  const handleToggleMute = useCallback(() => {
    setIsMuted(soundEngine.toggleMute());
  }, []);

  // Горячие клавиши: Ctrl+Z (Undo у хоста) и M (звук)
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
      if (session.isHost && (e.ctrlKey || e.metaKey) && e.code === 'KeyZ' && !e.shiftKey) {
        if (draft.canUndo || draft.history.length > 0) {
          e.preventDefault();
          void session.dispatchDraftAction({ type: 'UNDO' });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [draft.canUndo, draft.history.length, handleToggleMute, session]);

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
      // ignore clipboard errors
    }
  }, [watchShareUrl]);

  const handleBanFormation = useCallback(
    (formationId: FormationId) => {
      if (session.commandPending || !session.canActNow || isCompleted || bansByFormation.has(formationId)) {
        return;
      }
      void session.dispatchDraftAction({ type: 'BAN_FORMATION', formationId });
    },
    [bansByFormation, isCompleted, session],
  );

  const cardRows = useMemo(() => {
    if (veto.pool.length <= 5) {
      return [veto.pool];
    }
    const splitAt = Math.ceil(veto.pool.length / 2);
    return [veto.pool.slice(0, splitAt), veto.pool.slice(splitAt)];
  }, [veto.pool]);

  const canUndoNow = Boolean(session.isHost && (draft.canUndo || draft.history.length > 0));
  const isMyTurnOnline =
    session.appMode === 'ONLINE' &&
    !session.isWatchSpectator &&
    !isCompleted &&
    session.canActNow &&
    draft.controlMode === 'PLAYERS';

  const renderSideWebcamColumn = (side: PlayerSide) => {
    const isRed = side === 'RED';
    const playerName = isRed ? redName : blueName;
    const isTurnActive = !isCompleted && activeSide === side;

    return (
      <aside
        data-veto-side-col={side}
        className={`veto-side-col ${isRed ? 'veto-side-col--red' : 'veto-side-col--blue'} ${
          isTurnActive ? 'veto-side-col--active' : ''
        }`}
      >
        {/* Единый эталонный broadcast-блок OBS (0.00px сдвига при переходе на 1-й раунд DraftStage) */}
        <div
          className={`draft-webcam-block ${
            isTurnActive
              ? isRed
                ? 'border-rose-400/75 shadow-[0_0_20px_rgba(244,63,94,0.28)]'
                : 'border-sky-400/75 shadow-[0_0_20px_rgba(56,189,248,0.28)]'
              : isRed
                ? 'border-rose-400/30'
                : 'border-sky-400/30'
          }`}
        >
          <div className="draft-webcam-frame" data-veto-webcam={side}>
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
                OBS · {isRed ? 'КРАСНЫЙ' : 'СИНИЙ'} · 16:9
              </span>
            </div>

            {isTurnActive && (
              <div
                className={`absolute right-2.5 top-2 rounded-md border px-2 py-0.5 text-[10px] font-black uppercase tracking-wider ${
                  isRed
                    ? 'border-rose-400/70 bg-rose-500/30 text-rose-100'
                    : 'border-sky-400/70 bg-sky-500/30 text-sky-100'
                }`}
              >
                Банит схему
              </div>
            )}
          </div>

          <div className="veto-player-strip">
            <div className="flex min-w-0 items-center gap-2">
              <span
                className={`h-2.5 w-2.5 shrink-0 rounded-full ${
                  isRed
                    ? 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.9)]'
                    : 'bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.9)]'
                }`}
              />
              <span className={`shrink-0 text-[10px] font-bold uppercase tracking-wider ${isRed ? 'text-rose-300' : 'text-sky-300'}`}>
                {isRed ? 'Красный' : 'Синий'}
              </span>
              <span className="truncate text-sm font-black text-white">{playerName}</span>
            </div>
            <span
              className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-[11px] font-extrabold ${
                isRed
                  ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
                  : 'border-sky-400/35 bg-sky-500/15 text-sky-200'
              }`}
            >
              {draft.players[side].budget} PTS
            </span>
          </div>
        </div>
      </aside>
    );
  };

  return (
    <div className="veto-broadcast-root" data-obs-webcams={obsWebcams ? 'on' : 'off'}>
      <div className={`veto-broadcast-shell ${obsWebcams ? 'veto-broadcast-shell--webcams' : ''}`}>
        {/* ==================== ВЕРХНЯЯ BROADCAST-ШАПКА (ровно 48px на десктопе — как в DraftStage) ==================== */}
        <header className="veto-topbar">
          {/* Левый блок: статус фазы + крупный бейдж хода / победителя */}
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-white/15 bg-white/[0.06] px-2 py-1 text-[11px] font-extrabold uppercase tracking-wider text-slate-200">
              <Shield className="h-3.5 w-3.5 text-amber-300" />
              БАН СХЕМ · ОСТАЛОСЬ {remainingCount} ИЗ {totalPool}
            </span>

            {draft.settings.poolLabel && draft.settings.poolLabel !== 'Все лиги' && (
              <span
                title={`Активный пул лиг: ${draft.settings.poolLabel}`}
                className="hidden max-w-[130px] shrink-0 truncate rounded-lg border border-sky-400/40 bg-sky-500/15 px-2 py-1 text-[11px] font-bold text-sky-100 2xl:inline-flex"
              >
                {draft.settings.poolLabel}
              </span>
            )}

            {draft.settings.paceLabel && (
              <span
                title={`Фильтр скорости полевых игроков: ${draft.settings.paceLabel} (не влияет на ВРТ)`}
                className="hidden shrink-0 items-center gap-1 rounded-lg border border-emerald-400/40 bg-emerald-500/15 px-2 py-1 font-mono text-[11px] font-extrabold text-emerald-100 xl:inline-flex"
              >
                {draft.settings.paceLabel}
              </span>
            )}

            {isCompleted && winnerId ? (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-emerald-400/75 bg-emerald-500/25 px-2.5 py-1 text-[11px] font-black uppercase tracking-wider text-emerald-100 shadow-[0_0_20px_-4px_rgba(16,185,129,0.55)]">
                <Sparkles className="h-3.5 w-3.5 text-emerald-300" />
                ВЫБРАНА СХЕМА: {FORMATIONS[winnerId].name}
              </span>
            ) : (
              <span
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] font-black uppercase tracking-wider ${
                  activeSide === 'RED'
                    ? 'border-rose-400/75 bg-rose-500/25 text-rose-100 shadow-[0_0_18px_-4px_rgba(244,63,94,0.5)]'
                    : 'border-sky-400/75 bg-sky-500/25 text-sky-100 shadow-[0_0_18px_-4px_rgba(56,189,248,0.5)]'
                }`}
              >
                <Ban className="h-3.5 w-3.5" />
                {activeSide === 'RED' ? 'КРАСНЫЙ БАНИТ СХЕМУ' : 'СИНИЙ БАНИТ СХЕМУ'}
              </span>
            )}

            {isMyTurnOnline && (
              <span className="shrink-0 rounded-lg border border-amber-300/60 bg-amber-500/20 px-2 py-1 text-[11px] font-black uppercase tracking-wider text-amber-100">
                ТВОЙ ХОД
              </span>
            )}

            {session.isWatchSpectator && (
              <span className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-violet-400/45 bg-violet-500/20 px-2 py-1 text-[11px] font-extrabold uppercase tracking-wider text-violet-100">
                <Eye className="h-3.5 w-3.5" />
                НАБЛЮДАТЕЛЬ · LIVE · {session.spectatorCount}
              </span>
            )}

            {!session.isWatchSpectator && session.isSpectatorNow && (
              <span className="shrink-0 rounded-lg border border-amber-400/40 bg-amber-500/15 px-2 py-1 text-[11px] font-bold text-amber-100">
                Управление у ведущего (просмотр)
              </span>
            )}
          </div>

          {/* Центр: компактная лента шагов вето */}
          <div
            className="flex shrink-0 items-center justify-center gap-1.5"
            aria-label="Очерёдность банов схем"
          >
            {vetoSteps.map((step) => {
              const isRed = step.side === 'RED';
              const stepStyle = step.isCurrent
                ? isRed
                  ? 'scale-110 border-rose-300 bg-rose-500 text-white shadow-[0_0_16px_rgba(244,63,94,0.75)]'
                  : 'scale-110 border-sky-300 bg-sky-500 text-slate-950 shadow-[0_0_16px_rgba(56,189,248,0.75)]'
                : step.isCompleted
                  ? isRed
                    ? 'border-rose-400/40 bg-rose-500/20 text-rose-200/75'
                    : 'border-sky-400/40 bg-sky-500/20 text-sky-200/75'
                  : isRed
                    ? 'border-rose-400/50 bg-rose-500/30 text-rose-100'
                    : 'border-sky-400/50 bg-sky-500/30 text-sky-100';

              return (
                <div
                  key={step.index}
                  title={
                    step.bannedFormationId
                      ? `Бан #${step.index + 1} (${isRed ? redName : blueName}): ${step.bannedFormationId}`
                      : `Бан #${step.index + 1}: ${isRed ? redName : blueName}`
                  }
                  className={`flex h-7 w-7 items-center justify-center rounded-lg border text-xs font-black transition xl:h-8 xl:w-8 ${stepStyle}`}
                >
                  <X className="h-3.5 w-3.5 xl:h-4 xl:w-4" strokeWidth={2.8} />
                </div>
              );
            })}
            <div
              title={winnerId ? `Выбрана схема: ${winnerId}` : 'Финальная схема матча'}
              className={`flex h-7 w-7 items-center justify-center rounded-lg border transition xl:h-8 xl:w-8 ${
                isCompleted
                  ? 'scale-110 border-emerald-300 bg-emerald-400 text-slate-950 shadow-[0_0_16px_rgba(16,185,129,0.75)]'
                  : 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
              }`}
            >
              <Check className="h-3.5 w-3.5 xl:h-4 xl:w-4" strokeWidth={2.8} />
            </div>
          </div>

          {/* Правый блок: кнопки управления хоста */}
          <div className="flex shrink-0 items-center gap-1.5">
            {session.isHost && session.appMode === 'ONLINE' && (
              <div className="inline-flex rounded-lg border border-white/10 bg-slate-900/90 p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => void session.setControlMode('PLAYERS')}
                  className={`rounded-md px-2 py-0.5 transition ${
                    draft.controlMode === 'PLAYERS'
                      ? 'bg-sky-500/30 text-sky-100'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Игроки
                </button>
                <button
                  type="button"
                  onClick={() => void session.setControlMode('HOST_ONLY')}
                  className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 transition ${
                    draft.controlMode === 'HOST_ONLY'
                      ? 'bg-amber-500/30 text-amber-100'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Crown className="h-3 w-3" />
                  Ведущий
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleToggleObsWebcams}
              title="Показать / скрыть рамки вебок (OBS)"
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-bold transition ${
                obsWebcams
                  ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-100'
                  : 'border-white/10 bg-white/5 text-slate-300 hover:bg-white/10'
              }`}
            >
              {obsWebcams ? <Video className="h-3.5 w-3.5" /> : <VideoOff className="h-3.5 w-3.5" />}
              Вебки
            </button>

            <button
              type="button"
              onClick={handleToggleMute}
              title="Вкл/выкл звук (M)"
              className="inline-flex items-center justify-center rounded-lg border border-white/10 bg-white/5 p-1 text-slate-300 transition hover:bg-white/10 hover:text-white"
              aria-label={isMuted ? 'Включить звук' : 'Выключить звук'}
            >
              {isMuted ? <VolumeX className="h-3.5 w-3.5 text-rose-300" /> : <Volume2 className="h-3.5 w-3.5" />}
            </button>

            {session.isHost && (
              <button
                type="button"
                disabled={!canUndoNow}
                onClick={() => void session.dispatchDraftAction({ type: 'UNDO' })}
                title="Отменить последний бан схемы (Ctrl+Z)"
                className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[11px] font-bold text-slate-200 transition hover:bg-white/10 disabled:cursor-not-allowed disabled:opacity-35"
              >
                <Undo2 className="h-3.5 w-3.5" />
                Undo
              </button>
            )}

            {session.appMode === 'ONLINE' &&
              (session.cloudTransportMode === 'https_fallback' ||
                session.cloudTransportMode === 'relay_polling') && (
              <span
                data-testid="veto-https-fallback-pill"
                title={
                  session.cloudTransportMode === 'relay_polling'
                    ? 'Синхронизация через релей-сервер (HTTP Long-Polling)'
                    : 'WebSocket нестабилен — синхронизация идёт напрямую через HTTPS (резерв)'
                }
                className="inline-flex items-center gap-1 rounded-lg border border-sky-400/40 bg-sky-500/15 px-2 py-1 text-[11px] font-bold text-sky-100"
              >
                {session.cloudTransportMode === 'relay_polling' ? 'relay (polling)' : 'HTTPS (резерв)'}
              </span>
            )}

            {session.isHost && watchShareUrl && (
              <button
                type="button"
                onClick={() => void handleCopyWatchLink()}
                className="inline-flex items-center gap-1 rounded-lg border border-violet-400/40 bg-violet-500/15 px-2 py-1 text-[11px] font-bold text-violet-100 transition hover:bg-violet-500/25"
              >
                {copiedWatchLink ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-emerald-300" />
                    Скопировано
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5" />
                    <span className="hidden 2xl:inline">{session.spectatorCount} · Ссылка зрителям</span>
                    <span className="2xl:hidden">{session.spectatorCount} · Зрителям</span>
                    <Copy className="h-3 w-3 opacity-80" />
                  </>
                )}
              </button>
            )}

            {session.isHost && (
              <button
                type="button"
                onClick={() => void session.returnToLobby()}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2 py-1 text-[11px] font-bold text-rose-200 transition hover:bg-rose-500/20"
              >
                <LogOut className="h-3.5 w-3.5" />
                {session.appMode === 'ONLINE' ? 'В лобби' : 'В меню'}
              </button>
            )}
          </div>
        </header>

        {/* ==================== ОСНОВНАЯ ЗОНА ВЕТО (100dvh, БЕЗ СКРОЛЛА) ==================== */}
        <main className={`veto-main-grid ${obsWebcams ? 'veto-main-grid--webcams' : ''}`}>
          {/* Верхняя полоса вебок OBS в точных координатах DraftStage (0.00px сдвига) */}
          {obsWebcams && (
            <div className="veto-webcams-row">
              {renderSideWebcamColumn('RED')}

              <div className="veto-webcams-center">
                {isCompleted && winnerId ? (
                  <div className="flex w-full flex-col gap-2.5 rounded-2xl border border-emerald-400/55 bg-emerald-500/15 px-4 py-3 text-center">
                    <div>
                      <p className="text-sm font-black text-emerald-100 xl:text-base">
                        Схема матча: <span className="text-white">{FORMATIONS[winnerId].name}</span>
                      </p>
                      <p className="mt-0.5 text-xs text-emerald-200/80">
                        Готовим Раунд 1 и 11 позиций под {FORMATIONS[winnerId].name}…
                      </p>
                      <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-900/80">
                        <div className="veto-winner-progress h-full w-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400" />
                      </div>
                    </div>
                    {session.isHost && (
                      <button
                        type="button"
                        onClick={() => void session.dispatchDraftAction({ type: 'START_DRAFT_AFTER_VETO' })}
                        className="mx-auto inline-flex shrink-0 items-center gap-2 rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-slate-950 shadow-lg transition hover:bg-emerald-300"
                      >
                        <Play className="h-4 w-4" />
                        Начать драфт сейчас
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex w-full flex-col items-center gap-2 rounded-2xl border border-white/10 bg-slate-950/75 px-4 py-3 text-center">
                    <span
                      className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 text-xs font-black uppercase tracking-wider ${
                        activeSide === 'RED'
                          ? 'border-rose-400/70 bg-rose-500/20 text-rose-100'
                          : 'border-sky-400/70 bg-sky-500/20 text-sky-100'
                      }`}
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Ход: {activeSide === 'RED' ? redName : blueName}
                    </span>
                    <p className="text-xs font-semibold leading-snug text-slate-300">
                      По очереди забаньте по схеме — последняя оставшаяся станет схемой матча
                    </p>
                    <span className="rounded-md border border-white/10 bg-white/[0.04] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      Таймеры драфта на паузе
                    </span>
                  </div>
                )}

                <BuildMismatchBanner
                  isBuildMismatch={session.isBuildMismatch}
                  hostBuildId={session.hostBuildId}
                  clientBuildId={session.clientBuildId ?? getClientBuildId()}
                  compact
                />

                {session.errorMessage && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-100"
                  >
                    <span>{session.errorMessage}</span>
                    <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} compact />
                    <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} compact />
                  </div>
                )}
              </div>

              {renderSideWebcamColumn('BLUE')}
            </div>
          )}

          <section className="veto-center-stage">
            {/* Компактная полоса сторон или баннер победившей схемы (только когда Вебки выключены) */}
            {!obsWebcams && (
              isCompleted && winnerId ? (
                <div className="flex w-full max-w-3xl flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-400/55 bg-emerald-500/15 px-4 py-2">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-black text-emerald-100">
                      Схема матча определена: <span className="text-white">{FORMATIONS[winnerId].name}</span>
                    </p>
                    <p className="text-xs text-emerald-200/80">
                      Готовим Раунд 1 и 11 позиций состава под {FORMATIONS[winnerId].name}…
                    </p>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-900/80">
                      <div className="veto-winner-progress h-full w-full rounded-full bg-gradient-to-r from-emerald-400 to-sky-400" />
                    </div>
                  </div>
                  {session.isHost && (
                    <button
                      type="button"
                      onClick={() => void session.dispatchDraftAction({ type: 'START_DRAFT_AFTER_VETO' })}
                      className="inline-flex shrink-0 items-center gap-2 rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-slate-950 shadow-lg transition hover:bg-emerald-300"
                    >
                      <Play className="h-4 w-4" />
                      Начать драфт сейчас
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex w-full max-w-5xl items-center justify-between gap-3 rounded-2xl border border-white/10 bg-slate-950/75 px-4 py-1.5">
                  <div
                    className={`flex items-center gap-2 rounded-xl border px-3 py-1 transition ${
                      activeSide === 'RED'
                        ? 'border-rose-400/75 bg-rose-500/20 text-white shadow-[0_0_16px_-4px_rgba(244,63,94,0.6)]'
                        : 'border-rose-500/20 bg-rose-500/[0.06] text-slate-300'
                    }`}
                  >
                    <span className="h-2.5 w-2.5 rounded-full bg-rose-400" />
                    <span className="text-xs font-black">{redName}</span>
                    <span className="text-[11px] font-semibold text-rose-200/80">
                      {draft.players.RED.budget} PTS
                    </span>
                  </div>

                  <p className="hidden text-center text-xs font-semibold text-slate-300 sm:block">
                    По очереди забаньте по схеме — последняя оставшаяся станет схемой матча (таймеры на паузе)
                  </p>

                  <div
                    className={`flex items-center gap-2 rounded-xl border px-3 py-1 transition ${
                      activeSide === 'BLUE'
                        ? 'border-sky-400/75 bg-sky-500/20 text-white shadow-[0_0_16px_-4px_rgba(56,189,248,0.6)]'
                        : 'border-sky-500/20 bg-sky-500/[0.06] text-slate-300'
                    }`}
                  >
                    <span className="text-[11px] font-semibold text-sky-200/80">
                      {draft.players.BLUE.budget} PTS
                    </span>
                    <span className="text-xs font-black">{blueName}</span>
                    <span className="h-2.5 w-2.5 rounded-full bg-sky-400" />
                  </div>
                </div>
              )
            )}

            {!obsWebcams && (
              <>
                <BuildMismatchBanner
                  isBuildMismatch={session.isBuildMismatch}
                  hostBuildId={session.hostBuildId}
                  clientBuildId={session.clientBuildId ?? getClientBuildId()}
                  compact
                />

                {session.errorMessage && (
                  <div
                    role="alert"
                    className="flex flex-wrap items-center justify-center gap-2 rounded-xl border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs text-rose-100"
                  >
                    <span>{session.errorMessage}</span>
                    <CopyStatusButton getShortStatusSummary={session.getShortStatusSummary} compact />
                    <CopyDiagnosticsButton getDiagnosticsReport={session.getDiagnosticsReport} compact />
                  </div>
                )}
              </>
            )}
            {/* Сетка карточек схем */}
            <div className="veto-cards-rows">
              {cardRows.map((rowIds, rowIdx) => (
                <div
                  key={rowIdx}
                  style={{ gridTemplateColumns: 'repeat(' + rowIds.length + ', minmax(0, 1fr))' }}
                  className={`veto-cards-row ${
                    cardRows.length === 1 ? 'veto-cards-row--single' : 'veto-cards-row--multi'
                  }`}
                >
                  {rowIds.map((formationId) => {
                    const preset = FORMATIONS[formationId];
                    const summary = getFormationLineSummary(preset);
                    const banInfo = bansByFormation.get(formationId);
                    const isBanned = Boolean(banInfo);
                    const isWinner = winnerId === formationId;
                    const canClickCard = Boolean(!isBanned && !isCompleted && session.canActNow && !session.commandPending);

                    const cardStateClass = isWinner
                      ? 'veto-card--winner'
                      : isBanned
                        ? `veto-card--banned ${banInfo?.by === 'RED' ? 'veto-card--banned-red' : 'veto-card--banned-blue'}`
                        : canClickCard
                          ? `veto-card--clickable ${activeSide === 'RED' ? 'veto-card--clickable-red' : 'veto-card--clickable-blue'}`
                          : 'veto-card--readonly';

                    return (
                      <button
                        key={formationId}
                        type="button"
                        disabled={!canClickCard}
                        onClick={() => handleBanFormation(formationId)}
                        className={`veto-card group ${cardStateClass}`}
                        data-formation-id={formationId}
                        data-veto-state={isWinner ? 'winner' : isBanned ? 'banned' : 'available'}
                      >
                        {/* Заголовок карточки схемы */}
                        <div className="flex shrink-0 items-center justify-between gap-2">
                          <h2 className="veto-card-name font-black tracking-tight text-white">
                            {preset.name}
                          </h2>
                          <span className="shrink-0 rounded-lg border border-white/15 bg-white/[0.06] px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-300">
                            {summary.roundsCount} {summary.roundsCount === 4 ? 'раунда' : 'раундов'}
                          </span>
                        </div>

                        {/* Мини-поле с 11 реальными позициями */}
                        <div className="veto-pitch-wrap">
                          <MiniFormationPitch
                            preset={preset}
                            isWinner={isWinner}
                            isBanned={isBanned}
                          />

                          {/* Перечёркивание для забаненной схемы */}
                          {isBanned && (
                            <svg
                              viewBox="0 0 100 100"
                              preserveAspectRatio="none"
                              className="veto-strike-overlay"
                              aria-hidden="true"
                            >
                              <line
                                x1="8"
                                y1="92"
                                x2="92"
                                y2="8"
                                stroke={banInfo?.by === 'RED' ? 'rgba(251, 113, 133, 0.85)' : 'rgba(56, 189, 248, 0.85)'}
                                strokeWidth="3.2"
                                strokeLinecap="round"
                              />
                            </svg>
                          )}
                        </div>

                        {/* Статус / кнопка действия внизу карточки */}
                        <div className="veto-card-action mt-1.5 shrink-0">
                          {isWinner ? (
                            <div className="flex items-center justify-center gap-1.5 rounded-xl border border-emerald-300/70 bg-emerald-400/25 px-2.5 py-1.5 text-xs font-black uppercase tracking-wider text-emerald-100">
                              <Check className="h-4 w-4 text-emerald-300" strokeWidth={3} />
                              ВЫБРАНА СХЕМА
                            </div>
                          ) : isBanned && banInfo ? (
                            <div
                              className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-[11px] font-black uppercase tracking-wider ${
                                banInfo.by === 'RED'
                                  ? 'border-rose-400/55 bg-rose-500/20 text-rose-200'
                                  : 'border-sky-400/55 bg-sky-500/20 text-sky-200'
                              }`}
                            >
                              <X className="h-3.5 w-3.5" strokeWidth={3} />
                              БАН · {banInfo.by === 'RED' ? 'КРАСНЫЙ' : 'СИНИЙ'} #{banInfo.banIndex}
                            </div>
                          ) : canClickCard ? (
                            <div
                              className={`flex items-center justify-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-black uppercase tracking-wider transition ${
                                activeSide === 'RED'
                                  ? 'border-rose-400/45 bg-rose-500/15 text-rose-200 group-hover:border-rose-300 group-hover:bg-rose-500 group-hover:text-white'
                                  : 'border-sky-400/45 bg-sky-500/15 text-sky-200 group-hover:border-sky-300 group-hover:bg-sky-500 group-hover:text-slate-950'
                              }`}
                            >
                              <X className="h-3.5 w-3.5" strokeWidth={3} />
                              ЗАБАНИТЬ
                            </div>
                          ) : (
                            <div className="flex items-center justify-center rounded-xl border border-white/10 bg-white/[0.04] px-2.5 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                              {session.commandPending ? 'Подтверждение…' : session.isWatchSpectator ? 'В пуле' : 'Ожидание соперника'}
                            </div>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}
