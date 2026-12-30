import { memo, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Coins, Info, Link2, Lock, Shield, Sparkles } from 'lucide-react';
import { getCardChemistryType } from '@shared/engine/chemistryEngine';
import type { CardImpactPreview, DraftCard, PlayerSide } from '@shared/types';
import { CARD_TYPE_LABELS_RU, FutCard, getCardPlayStylesPlus, getCardStats, getPositionLabel } from './FutCard';

export interface CardHoverTooltipProps {
  showGgRating?: boolean;
  card: DraftCard;
  preview: CardImpactPreview | null;
  previewSide: PlayerSide;
  previewOwnerName: string;
  /** Стартовая позиция якоря курсора; дальнейшее слежение идёт напрямую через DOM + rAF без setState */
  anchor: { x: number; y: number };
  statusNote?: string | null;
  isWaitingOpponentTurn: boolean;
  /** Если карточка уже находится на тактическом поле — показываем её текущую сыгранность */
  pitchChemistry?: { chemistry: 0 | 1 | 2 | 3; inPosition: boolean; slotLabel?: string } | null;
}

export const CardHoverTooltip = memo(function CardHoverTooltip({
  showGgRating = true,
  card,
  preview,
  previewSide,
  previewOwnerName,
  anchor,
  statusNote,
  isWaitingOpponentTurn,
  pitchChemistry,
}: CardHoverTooltipProps) {
  const tooltipRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef<{ x: number; y: number }>({ x: anchor.x, y: anchor.y });
  const sizeRef = useRef<{ width: number; height: number }>({ width: 460, height: 340 });

  pointerRef.current.x = anchor.x;
  pointerRef.current.y = anchor.y;

  useLayoutEffect(() => {
    const tooltip = tooltipRef.current;
    if (!tooltip) return;

    let rafId = 0;
    const applyTransform = () => {
      rafId = 0;
      const { width, height } = sizeRef.current;
      const { x, y } = pointerRef.current;
      const winW = window.innerWidth;
      const winH = window.innerHeight;
      const rawLeft = x + width + 32 <= winW ? x + 20 : x - width - 20;
      const rawTop = y + height + 28 <= winH ? y + 16 : y - height - 16;
      const clampedLeft = Math.round(Math.max(12, Math.min(rawLeft, winW - width - 12)));
      const clampedTop = Math.round(Math.max(12, Math.min(rawTop, winH - height - 12)));
      tooltip.style.transform = `translate3d(${clampedLeft}px, ${clampedTop}px, 0)`;
    };

    const measureAndPosition = () => {
      const rect = tooltip.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        sizeRef.current = { width: rect.width, height: rect.height };
      }
      applyTransform();
    };

    const handlePointerMove = (e: MouseEvent) => {
      pointerRef.current.x = e.clientX;
      pointerRef.current.y = e.clientY;
      if (!rafId) {
        rafId = window.requestAnimationFrame(applyTransform);
      }
    };

    measureAndPosition();
    const observer = new ResizeObserver(measureAndPosition);
    observer.observe(tooltip);
    window.addEventListener('mousemove', handlePointerMove, { passive: true });
    window.addEventListener('resize', measureAndPosition, { passive: true });

    return () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
      }
      observer.disconnect();
      window.removeEventListener('mousemove', handlePointerMove);
      window.removeEventListener('resize', measureAndPosition);
    };
  }, [card.id]);

  const delta = preview?.chemistryDelta ?? 0;
  const deltaBadgeClass =
    delta > 0
      ? 'bg-emerald-500/25 text-emerald-300 border-emerald-400/40'
      : delta < 0
        ? 'bg-rose-500/25 text-rose-300 border-rose-400/40'
        : 'bg-white/10 text-slate-300 border-white/15';

  const typeLabel = CARD_TYPE_LABELS_RU[card.cardType];
  const rarityLabel =
    card.rarityName ||
    card.promoName ||
    (card.cardType === 'STANDARD' ? (card.ovr >= 80 ? 'Gold Rare' : 'Gold Common') : '');
  const showDistinctRarity =
    Boolean(rarityLabel) &&
    rarityLabel.toUpperCase() !== card.cardType &&
    rarityLabel.toLowerCase() !== typeLabel.toLowerCase();

  const playStyles = getCardPlayStylesPlus(card);

  return createPortal(
    <div
      ref={tooltipRef}
      role="tooltip"
      style={{ top: 0, left: 0, willChange: 'transform', contain: 'layout style paint' }}
      className="pointer-events-none fixed z-50 max-h-[calc(100vh-24px)] w-[460px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-white/20 bg-[#070d1b]/[0.97] p-3 text-slate-100 shadow-[0_18px_40px_rgba(0,0,0,0.82)]"
    >
      <div className="flex items-center gap-3">
        <div className="shrink-0">
          <FutCard card={card} size="preview" showGgRating={showGgRating} />
        </div>

        <div className="min-w-0 flex-1 space-y-3">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="inline-flex rounded-md border border-amber-400/40 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-200">
                {card.tierCost} {card.tierCost === 1 ? 'PT' : 'PTS'}
              </span>
              {card.coinPrice > 0 && (
                <span className="inline-flex items-center gap-1 rounded-md border border-white/15 bg-white/[0.06] px-1.5 py-0.5 text-[10px] font-bold text-amber-100 tabular-nums">
                  <Coins className="h-3 w-3 text-amber-300" />
                  {card.coinPrice.toLocaleString('ru-RU')}
                </span>
              )}
            </div>
            <p className="break-words text-sm font-bold leading-tight text-white">{card.name}</p>
            {showGgRating && Number.isFinite(card.effectiveGgr ?? card.ggRating) && (() => {
              const displayedGg = (card.effectiveGgr ?? card.ggRating)!;
              const displayedPos = card.effectiveGgrPosition ?? card.ggBestPosition;
              const showGlobalMax =
                Boolean(card.ggBestPosition) &&
                Number.isFinite(card.ggRating) &&
                Boolean(displayedPos) &&
                card.ggBestPosition !== displayedPos &&
                Math.abs((card.ggRating ?? displayedGg) - displayedGg) >= 0.05;
              return (
                <div className="rounded-lg bg-amber-400/10 px-2 py-1 text-xs text-amber-100">
                  <strong>
                    {displayedPos
                      ? `${getPositionLabel(displayedPos)} · GG ${displayedGg.toFixed(2)}`
                      : `GG-рейтинг ${displayedGg.toFixed(2)}`}
                  </strong>
                  {showGlobalMax && card.ggBestPosition && (
                    <div>
                      Макс. GG: {card.ggRating?.toFixed(2)} ({getPositionLabel(card.ggBestPosition)})
                    </div>
                  )}
                  {!showGlobalMax && card.ggBestPosition && (
                    <div>Лучшая позиция: {getPositionLabel(card.ggBestPosition)}</div>
                  )}
                  {!pitchChemistry && (
                    <div>В раунде: {card.tierCost} {card.tierCost === 1 ? 'PT' : 'PTS'}</div>
                  )}
                </div>
              );
            })()}
            <p className="text-[11px] text-slate-300">{typeLabel}{showDistinctRarity && ` · ${rarityLabel}`}</p>
          </div>

          <dl className="space-y-1 border-t border-white/10 pt-2 text-[11px] leading-snug">
            <div><dt className="text-slate-400">Нация</dt><dd>{card.nationName}</dd></div>
            <div><dt className="text-slate-400">Лига</dt><dd>{card.leagueName}</dd></div>
            <div>
              <dt className="text-slate-400">Клуб</dt>
              <dd>
                {(() => {
                  const chemType = getCardChemistryType(card);
                  if (chemType === 'icon') return 'Кумир (+1 ко всем лигам, +1 к нации)';
                  if (chemType === 'hall_of_fut') return 'Hall of FUT (+1 к лиге, +1 к нации)';
                  if (chemType === 'hero') return 'Герой (+1 к лиге, +1 к нации)';
                  return card.clubName;
                })()}
              </dd>
            </div>
            {playStyles.length > 0 && (
              <div><dt className="text-amber-200">PlayStyle+</dt><dd>{playStyles.join(', ')}</dd></div>
            )}
          </dl>

          {card.imageKind === 'FULL_CARD' && (
            <div className="space-y-1 border-t border-white/10 pt-2 text-[10px]">
              <p>{card.positions.map(getPositionLabel).join(' · ')}</p>
              {(card.foot || card.skillMoves || card.weakFoot) && (
                <p>{[card.foot && `Нога ${card.foot === 'Left' ? 'Л' : 'П'}`, card.skillMoves && card.weakFoot && `${card.skillMoves}★${card.weakFoot}`].filter(Boolean).join(' · ')}</p>
              )}
              <div className="grid grid-cols-6 text-center">
                {getCardStats(card).map(({ label, value }) => (
                  <div key={label}><span className="block text-slate-400">{label}</span><strong>{value}</strong></div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Текущая сыгранность карты на тактическом поле */}
      {pitchChemistry && (
        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-1.5 text-[11px]">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-300">
            <Shield className="h-3.5 w-3.5 text-sky-300" />
            {pitchChemistry.slotLabel
              ? `Слот на поле: ${pitchChemistry.slotLabel}`
              : 'Игрок в составе'}
          </span>
          <span
            className={`font-black ${
              pitchChemistry.inPosition ? 'text-sky-300' : 'text-amber-300'
            }`}
          >
            {pitchChemistry.inPosition
              ? `Сыгранность: ${pitchChemistry.chemistry} / 3`
              : 'Вне позиции · 0/3 (0 линков)'}
          </span>
        </div>
      )}

      {/* Живое превью прироста химии */}
      {preview && (
        <div className="mt-2.5 rounded-xl border border-white/10 bg-white/[0.04] px-3 py-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold text-slate-400">
              Для состава{' '}
              <strong className={previewSide === 'RED' ? 'text-rose-300' : 'text-sky-300'}>
                {previewOwnerName}
              </strong>
            </span>
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-black ${deltaBadgeClass}`}
            >
              <Sparkles className="h-3 w-3" />
              Химия: {preview.oldChemistry} → {preview.newChemistry} (
              {delta > 0 ? `+${delta}` : delta})
            </span>
          </div>

          <p className="mt-1 flex items-center gap-1 text-[10px] text-slate-400">
            <Link2 className="h-3 w-3 text-emerald-400" />
            {preview.linkedCardIds.length > 0
              ? `Линки с ${preview.linkedCardIds.length} игрок. на поле (подсвечены)`
              : 'Прямых линков с текущим составом нет'}
          </p>
        </div>
      )}

      {statusNote && (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-rose-400/30 bg-rose-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-rose-200">
          <Lock className="h-3.5 w-3.5 shrink-0" />
          <span>{statusNote}</span>
        </div>
      )}

      {!statusNote && isWaitingOpponentTurn && (
        <div className="mt-2 flex items-center gap-1.5 rounded-lg border border-sky-400/30 bg-sky-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-sky-200">
          <Info className="h-3.5 w-3.5 shrink-0" />
          <span>Ждём ход соперника</span>
        </div>
      )}
    </div>,
    document.body,
  );
});
