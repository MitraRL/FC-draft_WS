import { Check, X } from 'lucide-react';
import type { TurnStep } from '@shared/types';

export interface EventTapeProps {
  steps: readonly TurnStep[];
  currentStepIndex: number;
  isDraftFinished: boolean;
  orientation?: 'vertical' | 'horizontal';
}

/**
 * Шкала очерёдности ходов раунда (горизонтальная для broadcast-шапки или вертикальная).
 * Пилюли цвета стороны с ✕ (бан) и ✓ (пик); пройденные приглушены, активный ход подсвечен.
 */
export function EventTape({
  steps,
  currentStepIndex,
  isDraftFinished,
  orientation = 'horizontal',
}: EventTapeProps) {
  const isHorizontal = orientation === 'horizontal';

  return (
    <div
      className={
        isHorizontal
          ? 'inline-flex items-center gap-1 rounded-xl border border-white/10 bg-slate-950/75 px-2 py-1 backdrop-blur-xl'
          : 'flex flex-col items-center justify-center gap-1 rounded-2xl border border-white/10 bg-slate-950/75 px-1.5 py-1.5 backdrop-blur-xl'
      }
      aria-label="Шкала очерёдности ходов раунда"
    >
      {!isHorizontal && (
        <span className="text-[7px] font-bold uppercase tracking-widest text-slate-400">Ходы</span>
      )}

      <div
        className={
          isHorizontal
            ? 'flex items-center gap-1'
            : 'flex flex-col items-center gap-[3px]'
        }
      >
        {steps.map((step, idx) => {
          const isCompleted = isDraftFinished || idx < currentStepIndex;
          const isCurrent = !isDraftFinished && idx === currentStepIndex;
          const isRed = step.side === 'RED';
          const isBan = step.type === 'BAN';

          const tooltip = `Шаг ${idx + 1}: ${isRed ? 'Красный' : 'Синий'} — ${
            isBan ? 'Бан' : step.requiredPosition ? `Пик (${step.requiredPosition})` : 'Пик'
          }`;

          let pillClasses = '';
          if (isCurrent) {
            pillClasses = isRed
              ? 'scale-110 border-rose-300 bg-rose-500 text-white shadow-[0_0_12px_rgba(244,63,94,0.85)] ring-2 ring-rose-400/45'
              : 'scale-110 border-sky-300 bg-sky-500 text-slate-950 shadow-[0_0_12px_rgba(56,189,248,0.85)] ring-2 ring-sky-400/45';
          } else if (isCompleted) {
            pillClasses = isRed
              ? 'border-rose-500/20 bg-rose-500/12 text-rose-300/45 opacity-50'
              : 'border-sky-500/20 bg-sky-500/12 text-sky-300/45 opacity-50';
          } else {
            pillClasses = isRed
              ? 'border-rose-500/40 bg-rose-500/12 text-rose-300'
              : 'border-sky-500/40 bg-sky-500/12 text-sky-300';
          }

          return (
            <div
              key={`${step.roundIndex}-${step.stepIndex}`}
              title={tooltip}
              className={`relative flex items-center justify-center rounded-md border font-black transition-all ${
                isHorizontal ? 'h-[20px] min-w-[20px] px-1 text-[9px]' : 'h-[18px] w-[18px] text-[9px]'
              } ${pillClasses}`}
            >
              {isBan ? (
                <X className="h-2.5 w-2.5 stroke-[3]" />
              ) : (
                <Check className="h-2.5 w-2.5 stroke-[3]" />
              )}
              {step.requiredPosition === 'GK' && (
                <span className="pointer-events-none ml-0.5 text-[7px] font-black leading-none tracking-tight opacity-95">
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
