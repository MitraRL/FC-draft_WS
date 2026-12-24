import { useEffect, useState } from 'react';
import { FastForward, Sparkles, X } from 'lucide-react';
import type { DraftCard, PlayerSide } from '@shared/types';
import { soundEngine } from '../engine/soundEngine';
import { FutCard } from './FutCard';

export interface PandoraRevealEvent {
  side: PlayerSide;
  playerName: string;
  card: DraftCard;
  outcome: 'GOOD' | 'WEAK';
}

export interface PandoraModalProps {
  event: PandoraRevealEvent | null;
  onClose: () => void;
}

const REVEAL_DURATION_MS = 1500;

/**
 * Модалка открытия Ящика Пандоры с синхронизированной 1.5-секундной анимацией раскрытия
 * у обоих игроков и кнопкой «Пропустить».
 */
export function PandoraModal({ event, onClose }: PandoraModalProps) {
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!event) {
      setRevealed(false);
      return;
    }

    setRevealed(false);
    const timer = window.setTimeout(() => {
      setRevealed(true);
      soundEngine.playPandora(event.outcome);
    }, REVEAL_DURATION_MS);

    return () => {
      window.clearTimeout(timer);
    };
  }, [event]);

  useEffect(() => {
    if (!event) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!revealed) {
          setRevealed(true);
          soundEngine.playPandora(event.outcome);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [event, onClose, revealed]);

  if (!event) {
    return null;
  }

  const isGood = event.outcome === 'GOOD';
  const isRed = event.side === 'RED';

  const handleSkip = () => {
    if (!revealed) {
      setRevealed(true);
      soundEngine.playPandora(event.outcome);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-md"
      onClick={() => {
        if (revealed) onClose();
      }}
    >
      <div
        className={`relative w-full max-w-md overflow-hidden rounded-3xl border p-6 text-center shadow-2xl backdrop-blur-2xl transition-all duration-300 ${
          revealed
            ? isGood
              ? 'border-amber-400/70 bg-gradient-to-b from-amber-500/20 via-slate-900/95 to-slate-950/95 shadow-[0_0_60px_rgba(251,191,36,0.3)]'
              : 'border-rose-400/50 bg-gradient-to-b from-rose-500/15 via-slate-900/95 to-slate-950/95'
            : 'border-amber-400/50 bg-gradient-to-b from-amber-500/15 via-slate-900/95 to-slate-950/95'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Верхняя кнопка закрытия после раскрытия */}
        {revealed && (
          <button
            type="button"
            onClick={onClose}
            className="absolute top-4 right-4 rounded-xl border border-white/10 bg-white/5 p-1.5 text-slate-300 transition hover:bg-white/15 hover:text-white"
            aria-label="Закрыть"
          >
            <X className="h-4 w-4" />
          </button>
        )}

        <div className="inline-flex items-center gap-1.5 rounded-full border border-amber-400/40 bg-amber-500/15 px-3 py-1 text-xs font-extrabold uppercase tracking-wider text-amber-200">
          <Sparkles className="h-3.5 w-3.5 text-amber-300" />
          Ящик Пандоры · 12-й игрок
        </div>

        <p className="mt-2 text-sm text-slate-300">
          Открывает{' '}
          <strong className={isRed ? 'text-rose-300' : 'text-sky-300'}>{event.playerName}</strong>
        </p>

        {!revealed ? (
          <div className="my-8 flex flex-col items-center">
            <div className="relative flex h-44 w-44 items-center justify-center">
              <span className="absolute inset-0 animate-ping rounded-full bg-amber-400/20" />
              <span className="absolute inset-4 animate-spin rounded-full border-2 border-dashed border-amber-300/60" />
              <div className="relative flex h-28 w-28 animate-pulse flex-col items-center justify-center rounded-3xl border-2 border-amber-300/80 bg-gradient-to-br from-amber-400/35 via-amber-600/30 to-slate-950 shadow-[0_0_40px_rgba(251,191,36,0.55)]">
                <Sparkles className="h-11 w-11 text-amber-200" />
                <span className="mt-1 text-[10px] font-black uppercase tracking-widest text-amber-100">
                  ???
                </span>
              </div>
            </div>

            <p className="mt-4 text-sm font-semibold text-amber-100">
              Открываем Ящик Пандоры...
            </p>

            <button
              type="button"
              onClick={handleSkip}
              className="mt-5 inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/20"
            >
              <FastForward className="h-3.5 w-3.5" />
              Пропустить
            </button>
          </div>
        ) : (
          <div className="mt-5 flex flex-col items-center">
            <span
              className={`mb-4 rounded-xl border px-3 py-1 text-xs font-black uppercase tracking-wider ${
                isGood
                  ? 'border-emerald-400/50 bg-emerald-500/20 text-emerald-200'
                  : 'border-rose-400/45 bg-rose-500/20 text-rose-200'
              }`}
            >
              {isGood ? 'Топовый дроп!' : 'Не самый удачный дроп'}
            </span>

            <FutCard card={event.card} size="modal" />

            <p className="mt-4 text-xs text-slate-400">
              Карта добавлена в 12-й слот и автоматически участвует в подборе лучших 11 из 12.
              Обязательный пик раунда сохраняется!
            </p>

            <button
              type="button"
              onClick={onClose}
              className="mt-5 w-full rounded-xl bg-amber-400 px-5 py-2.5 text-sm font-extrabold text-slate-950 transition hover:bg-amber-300"
            >
              Продолжить драфт
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
