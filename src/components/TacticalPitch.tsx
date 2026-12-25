import { averageGg } from '@shared/engine/averageGg';
import { useMemo } from 'react';
import { Clock, Coins, Sparkles, UserCheck } from 'lucide-react';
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

export interface TacticalPitchProps {
  side: PlayerSide;
  player: PlayerDraftState;
  formation: FormationPreset;
  currentRoundSlotIds: readonly string[];
  isPaused?: boolean;
  isActiveTurn: boolean;
  isMySide: boolean;
  useOptimalManager: boolean;
  /** 'standard' используется в DraftSummary; 'broadcast' — полновысотное мини-поле в 3-колоночном DraftStage */
  layout?: 'standard' | 'broadcast';
  /** Карта линков при наведении на кандидата на доске (cardId -> типы линков) */
  highlightedLinks: ReadonlyMap<string, ChemLinkType[]>;
  /** Карта под курсором (для подсветки подходящих пустых слотов текущего раунда) */
  hoveredCard: DraftCard | null;
  /** Проекция дельты химии при наведении для отображения прямо в HUD */
  previewChemDelta?: number | null;
  /** Коллбэки наведения на мини-карточку на поле для открытия крупного превью со статами */
  onPitchCardHover?: (payload: PitchCardHoverPayload) => void;
  onPitchCardLeave?: (cardId: string) => void;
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
  useOptimalManager,
  layout = 'standard',
  highlightedLinks,
  hoveredCard,
  previewChemDelta,
  onPitchCardHover,
  onPitchCardLeave,
}: TacticalPitchProps) {
  const isRed = side === 'RED';
  const lowTime = player.timeRemainingMs > 0 && player.timeRemainingMs < 60_000;
  const timeExpired = player.timeRemainingMs <= 0;
  const maxPickCost = getMaxPickCost(player, formation);

  const benchedCard = player.optimalSquad.benchedCard;
  const showingBest11Of12 = Boolean(player.pandoraCard && benchedCard);

  const chemByCardId = useMemo(() => {
    const map = new Map<string, CardChemistryBreakdown>();
    for (const entry of player.optimalSquad.chemistry.cards) {
      map.set(entry.cardId, entry);
    }
    return map;
  }, [player.optimalSquad.chemistry.cards]);

  const pitchAssignments = useMemo(() => {
    if (showingBest11Of12) {
      return player.optimalSquad.startingAssignments;
    }
    return formation.slots.map((slot) => ({
      slot,
      card: player.slots[slot.slotId] ?? null,
    }));
  }, [formation.slots, player.optimalSquad.startingAssignments, player.slots, showingBest11Of12]);

  const filledSlotCount = useMemo(
    () => pitchAssignments.filter((item) => Boolean(item.card)).length,
    [pitchAssignments],
  );

  const sideSlotCard = showingBest11Of12 ? benchedCard : player.pandoraCard;
  const pandoraInStartingXi = Boolean(
    showingBest11Of12 &&
      player.pandoraCard &&
      benchedCard &&
      benchedCard.id !== player.pandoraCard.id,
  );

  const appliedManager = player.optimalSquad.chemistry.appliedManager;
  const managerText = useMemo(() => {
    if (!useOptimalManager || !appliedManager) return null;
    const parts: string[] = [];
    if (appliedManager.leagueName) parts.push(appliedManager.leagueName);
    if (appliedManager.nationName) parts.push(appliedManager.nationName);
    return parts.length > 0 ? parts.join(' · ') : null;
  }, [appliedManager, useOptimalManager]);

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

        {/* Верхний правый компактный бейдж авто-тренера */}
        {managerText && (
          <div
            title={`Авто-тренер: ${managerText}`}
            className="pointer-events-none absolute right-2 top-2 z-20 inline-flex max-w-[44%] items-center gap-1 truncate rounded-lg border border-emerald-400/25 bg-[#080c16]/80 px-2 py-1 text-[9px] font-semibold text-emerald-300/95 backdrop-blur-md"
          >
            <UserCheck className="h-3 w-3 shrink-0" />
            <span className="truncate">{managerText}</span>
          </div>
        )}

        {/* 11 позиционных слотов (плотное вертикальное распределение линий без пустой зелени) */}
        {pitchAssignments.map(({ slot, card }) => {
          const isRoundSlot = currentRoundSlotIds.includes(slot.slotId);
          const matchesHoveredPos = Boolean(
            !card &&
              hoveredCard &&
              isRoundSlot &&
              hoveredCard.positions.includes(slot.position),
          );
          const chemEntry = card ? chemByCardId.get(card.id) : undefined;
          const links = card ? highlightedLinks.get(card.id) : undefined;
          const chemVal = chemEntry?.chemistry ?? 0;
          const inPosVal =
            chemEntry?.inPosition ?? (card ? card.positions.includes(slot.position) : true);

          // Уплотняем вертикальные разрывы (15..89% -> 13..87%), сохраняя чистый зазор между CB и GK
          const broadcastY = 13 + ((slot.y - 15) / (89 - 15)) * 74;

          return (
            <div
              key={slot.slotId}
              style={{
                left: `${slot.x}%`,
                top: `${broadcastY}%`,
              }}
              className={`absolute -translate-x-1/2 -translate-y-1/2 ${
                card ? 'fc-pitch-slot-filled z-10' : 'z-[5]'
              }`}
            >
              {card ? (
                <FutCard
                  card={card}
                  size="pitch"
                  chemistry={chemVal}
                  inPosition={inPosVal}
                  highlightLinks={links}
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
          <div className="draft-pitch-bench-card absolute bottom-1.5 right-1.5 z-20 flex flex-col items-center rounded-xl border border-amber-400/35 bg-[#080c16]/88 p-1.5 shadow-lg backdrop-blur-md">
            <span className="mb-0.5 inline-flex items-center gap-0.5 text-[8px] font-black uppercase tracking-wider text-amber-300">
              <Sparkles className="h-2.5 w-2.5" />
              {showingBest11Of12 ? (pandoraInStartingXi ? 'Запас' : '12-й') : 'Пандора'}
            </span>
            <FutCard
              card={sideSlotCard}
              size="pitch"
              chemistry={
                showingBest11Of12 ? undefined : (chemByCardId.get(sideSlotCard.id)?.chemistry ?? 0)
              }
              inPosition={
                showingBest11Of12
                  ? true
                  : (chemByCardId.get(sideSlotCard.id)?.inPosition ?? true)
              }
              highlightLinks={highlightedLinks.get(sideSlotCard.id)}
              onMouseEnter={(e) =>
                onPitchCardHover?.({
                  card: sideSlotCard,
                  chemistry: chemByCardId.get(sideSlotCard.id)?.chemistry ?? 0,
                  inPosition: chemByCardId.get(sideSlotCard.id)?.inPosition ?? true,
                  slotLabel: showingBest11Of12 ? 'Запас (12-й)' : 'Ящик Пандоры',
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

  // ==================== СТАНДАРТНЫЙ РЕЖИМ (DraftSummary) ====================
  const panelAccent = isRed
    ? isActiveTurn
      ? 'border-rose-400/70 bg-rose-950/20 shadow-[0_0_28px_rgba(244,63,94,0.2)]'
      : 'border-rose-500/25 bg-white/[0.03]'
    : isActiveTurn
      ? 'border-sky-400/70 bg-sky-950/20 shadow-[0_0_28px_rgba(56,189,248,0.2)]'
      : 'border-sky-500/25 bg-white/[0.03]';

  return (
    <section
      className={`flex flex-col gap-2.5 rounded-2xl border p-3 backdrop-blur-xl transition-all ${panelAccent}`}
    >
      {/* HUD игрока */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-white/10 bg-slate-950/70 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`h-2.5 w-2.5 shrink-0 rounded-full ${
              isRed
                ? 'bg-rose-500 shadow-[0_0_10px_rgba(244,63,94,0.9)]'
                : 'bg-sky-400 shadow-[0_0_10px_rgba(56,189,248,0.9)]'
            }`}
          />
          <h3 className="truncate text-sm font-extrabold text-white">{player.name}</h3>
          {isMySide && (
            <span className="rounded-md border border-white/15 bg-white/10 px-1.5 py-0.5 text-[10px] font-bold text-slate-200">
              Вы
            </span>
          )}
          {isActiveTurn && (
            <span
              className={`rounded-md px-1.5 py-0.5 text-[10px] font-black uppercase ${
                isRed ? 'bg-rose-500/30 text-rose-200' : 'bg-sky-500/30 text-sky-200'
              }`}
            >
              Ход
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 draft-tabular">
          <div
            className="inline-flex items-center gap-1 rounded-lg border border-amber-400/30 bg-amber-500/15 px-2 py-1 text-xs font-extrabold text-amber-200"
            title={`Максимально доступный тир на пик с учётом резерва: ${maxPickCost} PTS`}
          >
            <Coins className="h-3.5 w-3.5 text-amber-300" />
            <span>{player.budget} PTS</span>
          </div>

          <div
            className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 font-mono text-xs font-extrabold transition ${
              isPaused
                ? 'border-amber-400/60 bg-amber-400/15 text-amber-100'
                : timeExpired
                  ? 'border-rose-500/80 bg-rose-600/35 text-rose-100'
                  : lowTime
                    ? 'animate-pulse border-rose-400/80 bg-rose-500/30 text-rose-100 shadow-[0_0_12px_rgba(244,63,94,0.55)]'
                    : 'border-white/15 bg-white/5 text-slate-100'
            }`}
            title={timeExpired ? 'Время вышло' : 'Оставшееся время'}
          >
            <Clock className="h-3.5 w-3.5" />
            <span>{formatClock(player.timeRemainingMs)}</span>
            {isPaused && <span className="font-sans text-[10px] text-amber-200">ПАУЗА</span>}
          </div>

          <div className="inline-flex items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-extrabold">
            <span className="text-slate-400">Химия:</span>
            <span className={chemColor}>{chemTotal}</span>
            <span className="text-slate-500">/ 33</span>
            {previewChemDelta !== null && previewChemDelta !== undefined && previewChemDelta !== 0 && (
              <span
                className={`ml-0.5 rounded px-1 py-[1px] text-[10px] font-black ${
                  previewChemDelta > 0
                    ? 'bg-emerald-500/25 text-emerald-300'
                    : 'bg-rose-500/25 text-rose-300'
                }`}
              >
                {previewChemDelta > 0 ? `+${previewChemDelta}` : previewChemDelta}
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Подсказка авто-тренера и среднего рейтинга */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-slate-400 draft-tabular">
        <span>
          Схема <strong className="text-slate-200">{formation.name}</strong> · OVR{' '}
          <strong className="text-amber-300">
            {player.optimalSquad.chemistry.averageOvr || '—'}
          </strong>
        </span>
        <strong className="text-amber-200">Ср. GG {gg?.toFixed(1) ?? '—'}</strong>
        {managerText ? (
          <span className="inline-flex items-center gap-1 text-emerald-300/90">
            <UserCheck className="h-3 w-3" />
            Авто-тренер: {managerText}
          </span>
        ) : useOptimalManager ? (
          <span className="text-slate-500">Авто-тренер: активен</span>
        ) : null}
      </div>

      {/* Тело: Футбольное поле + боковой слот 12-го игрока */}
      <div className="grid grid-cols-[1fr_104px] gap-2.5 sm:grid-cols-[1fr_114px]">
        <div className="relative h-[340px] overflow-hidden rounded-2xl border border-emerald-400/20 bg-gradient-to-b from-[#0b271c]/95 via-[#091f17]/95 to-[#071812]/95 shadow-inner sm:h-[370px]">
          {pitchSvgMarkings}

          {pitchAssignments.map(({ slot, card }) => {
            const isRoundSlot = currentRoundSlotIds.includes(slot.slotId);
            const matchesHoveredPos = Boolean(
              !card &&
                hoveredCard &&
                isRoundSlot &&
                hoveredCard.positions.includes(slot.position),
            );
            const chemEntry = card ? chemByCardId.get(card.id) : undefined;
            const links = card ? highlightedLinks.get(card.id) : undefined;
            const chemVal = chemEntry?.chemistry ?? 0;
            const inPosVal =
              chemEntry?.inPosition ?? (card ? card.positions.includes(slot.position) : true);

            return (
              <div
                key={slot.slotId}
                style={{
                  left: `${slot.x}%`,
                  top: `${slot.y}%`,
                }}
                className="absolute -translate-x-1/2 -translate-y-1/2"
              >
                {card ? (
                  <FutCard
                    card={card}
                    size="pitch"
                    chemistry={chemVal}
                    inPosition={inPosVal}
                    highlightLinks={links}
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
                    standard
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* Боковой слот 12-го игрока */}
        <div className="flex flex-col items-center justify-between rounded-2xl border border-amber-400/25 bg-slate-950/75 p-2 text-center">
          <div className="w-full">
            <span className="inline-flex items-center gap-1 text-[9px] font-extrabold uppercase tracking-wider text-amber-300">
              <Sparkles className="h-3 w-3" />
              12-й слот
            </span>
            <p className="mt-0.5 text-[9px] leading-tight text-slate-400">
              {showingBest11Of12 ? 'На скамейке ради макс. химии' : 'Ящик Пандоры'}
            </p>
          </div>

          <div className="my-2 flex flex-col items-center justify-center">
            {sideSlotCard ? (
              <FutCard
                card={sideSlotCard}
                size="pitch"
                chemistry={
                  showingBest11Of12 ? undefined : (chemByCardId.get(sideSlotCard.id)?.chemistry ?? 0)
                }
                inPosition={
                  showingBest11Of12
                    ? true
                    : (chemByCardId.get(sideSlotCard.id)?.inPosition ?? true)
                }
                highlightLinks={highlightedLinks.get(sideSlotCard.id)}
                onMouseEnter={(e) =>
                  onPitchCardHover?.({
                    card: sideSlotCard,
                    chemistry: chemByCardId.get(sideSlotCard.id)?.chemistry ?? 0,
                    inPosition: chemByCardId.get(sideSlotCard.id)?.inPosition ?? true,
                    slotLabel: showingBest11Of12 ? 'Запас (12-й)' : 'Ящик Пандоры',
                    anchor: { x: e.clientX, y: e.clientY },
                  })
                }
                onMouseLeave={() => onPitchCardLeave?.(sideSlotCard.id)}
              />
            ) : (
              <div className="flex h-20 w-[78px] flex-col items-center justify-center rounded-xl border border-dashed border-amber-400/30 bg-amber-500/[0.04] px-1 text-[9px] text-slate-500">
                <Sparkles className="mb-1 h-4 w-4 text-amber-400/40" />
                <span>Пусто</span>
              </div>
            )}
          </div>

          <div className="w-full rounded-lg border border-white/10 bg-white/[0.04] px-1.5 py-1 text-[9px] leading-tight">
            {showingBest11Of12 && benchedCard ? (
              <span className="font-semibold text-amber-200">
                {pandoraInStartingXi
                  ? `Пандора в старте · запас: ${benchedCard.name.split(' ').slice(-1)[0]}`
                  : `Запас: ${benchedCard.name.split(' ').slice(-1)[0]}`}
              </span>
            ) : player.pandoraCard ? (
              <span className="font-semibold text-emerald-300">Участвует в 11 из 12</span>
            ) : (
              <span className="text-slate-500">Не открыт</span>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
