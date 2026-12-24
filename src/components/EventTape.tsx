import { Check, X } from 'lucide-react';
import type { TurnStep } from '@shared/types';

export interface EventTapeProps {
  steps: readonly TurnStep[];
  currentStepIndex: number;
  isDraftFinished: boolean;
}

/**
 * Вертикальная лента событий раунда строго по центру между левыми (15/10/3) и правыми (12/5/1) тирами.
 * Красные и синие квадратики с ✕ (бан) и ✓ (пик); текущий шаг подсвечен и пульсирует.
 */
export function EventTape({ steps, currentStepIndex, isDraftFinished }: EventTapeProps) {
  return (
    <div
      className="flex flex-col items-center justify-center gap-1 rounded-2xl border border-white/10 bg-slate-950/75 px-1.5 py-1.5 backdrop-blur-xl"
      aria-label="Лента ходов раунда"
    >
      <span className="text-[7px] font-bold uppercase tracking-widest text-slate-400">Ходы</span>

      <div className="flex flex-col items-center gap-[3px]">
        {steps.map((step, idx) => {
          const isCompleted = isDraftFinished || idx < currentStepIndex;
          const isCurrent = !isDraftFinished && idx === currentStepIndex;
          const isRed = step.side === 'RED';
          const isBan = step.type === 'BAN';

          const tooltip = `Шаг ${idx + 1}: ${isRed ? 'Красный' : 'Синий'} — ${
            isBan ? 'Бан' : step.requiredPosition ? `Пик (${step.requiredPosition})` : 'Пик'
          }`;

          let boxClasses = '';
          if (isCurrent) {
            boxClasses = isRed
              ? 'scale-110 border-rose-300 bg-rose-500 text-white shadow-[0_0_12px_rgba(244,63,94,0.9)] ring-2 ring-rose-400/50 animate-pulse'
              : 'scale-110 border-sky-300 bg-sky-500 text-slate-950 shadow-[0_0_12px_rgba(56,189,248,0.9)] ring-2 ring-sky-400/50 animate-pulse';
          } else if (isCompleted) {
            boxClasses = isRed
              ? 'border-rose-500/30 bg-rose-500/20 text-rose-300/60 opacity-60'
              : 'border-sky-500/30 bg-sky-500/20 text-sky-300/60 opacity-60';
          } else {
            boxClasses = isRed
              ? 'border-rose-500/45 bg-rose-500/10 text-rose-300'
              : 'border-sky-500/45 bg-sky-500/10 text-sky-300';
          }

          return (
            <div
              key={`${step.roundIndex}-${step.stepIndex}`}
              title={tooltip}
              className={`relative flex h-[18px] w-[18px] items-center justify-center rounded border text-[9px] font-black transition-all ${boxClasses}`}
            >
              {isBan ? (
                <X className="h-2.5 w-2.5 stroke-[3]" />
              ) : (
                <Check className="h-2.5 w-2.5 stroke-[3]" />
              )}
              {step.requiredPosition === 'GK' && (
                <span className="pointer-events-none absolute -right-1.5 -bottom-1 rounded bg-amber-400 px-[2px] text-[6px] font-black leading-tight text-slate-950">
                  GK
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
