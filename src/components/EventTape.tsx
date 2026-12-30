import { memo } from 'react';
import { Check, X } from 'lucide-react';
import type { TurnStep } from '@shared/types';

export interface EventTapeProps {
  steps: readonly TurnStep[];
  currentStepIndex: number;
  isDraftFinished: boolean;
  orientation?: 'vertical' | 'horizontal';
}

/**
 * Крупная высококонтрастная шкала очерёдности ходов раунда.
 * - Будущие ходы: заметная цветная заливка стороны (~30%), чёткая рамка 2px и яркая белая иконка;
 * - Активный ход: сплошная заливка, контрастная жирная иконка, scale(1.1) и свечение;
 * - Пройденные ходы: хорошо различимая история (~42% непрозрачности с оттенком стороны).
 */
export const EventTape = memo(function EventTape({
  steps,
  currentStepIndex,
  isDraftFinished,
  orientation = 'horizontal',
}: EventTapeProps) {
  const isHorizontal = orientation === 'horizontal';
  // Для 14-ходового раунда (4 пика, например GK + 3 CB в 3-5-2) слегка уплотняем плитки на 1366px без переноса строки
  const isDenseHorizontal = isHorizontal && steps.length >= 13;

  return (
    <div
      className={
        isHorizontal
          ? `inline-flex items-center rounded-xl border border-white/15 bg-slate-950/[0.92] py-1 ${
              isDenseHorizontal ? 'px-1.5' : 'px-2'
            }`
          : 'flex flex-col items-center justify-center gap-1 rounded-2xl border border-white/10 bg-slate-950/[0.92] px-1.5 py-1.5'
      }
      aria-label="Шкала очерёдности ходов раунда"
    >
      {!isHorizontal && (
        <span className="text-[7px] font-bold uppercase tracking-widest text-slate-400">Ходы</span>
      )}

      <div
        className={
          isHorizontal
            ? isDenseHorizontal
              ? 'flex items-center gap-1 2xl:gap-1.5'
              : 'flex items-center gap-1 xl:gap-1.5'
            : 'flex flex-col items-center gap-1'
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

          let tileClasses = '';
          if (isCurrent) {
            tileClasses = isRed
              ? 'z-10 scale-110 border-2 border-rose-100 bg-rose-500 text-white shadow-[0_0_16px_rgba(244,63,94,0.95)] ring-2 ring-rose-400/60'
              : 'z-10 scale-110 border-2 border-sky-100 bg-sky-500 text-slate-950 shadow-[0_0_16px_rgba(56,189,248,0.95)] ring-2 ring-sky-400/60';
          } else if (isCompleted) {
            tileClasses = isRed
              ? 'border-2 border-rose-400/55 bg-rose-500/25 text-rose-100 opacity-[0.42]'
              : 'border-2 border-sky-400/55 bg-sky-500/25 text-sky-100 opacity-[0.42]';
          } else {
            tileClasses = isRed
              ? 'border-2 border-rose-400/85 bg-rose-500/30 text-white'
              : 'border-2 border-sky-400/85 bg-sky-500/30 text-white';
          }

          return (
            <div
              key={`${step.roundIndex}-${step.stepIndex}`}
              title={tooltip}
              className={`relative flex items-center justify-center rounded-lg font-black transition-[transform,opacity] duration-150 ${
                isHorizontal
                  ? isDenseHorizontal
                    ? 'h-[28px] w-[26px] xl:h-[31px] xl:w-[30px] 2xl:h-[34px] 2xl:w-[35px]'
                    : 'h-[30px] w-[30px] xl:h-[32px] xl:w-[34px] 2xl:h-[34px] 2xl:w-[38px]'
                  : 'h-[26px] w-[26px]'
              } ${tileClasses}`}
            >
              {isBan ? (
                <X
                  className={
                    isDenseHorizontal
                      ? 'h-[14px] w-[14px] stroke-[2.8] xl:h-[16px] xl:w-[16px] 2xl:h-[17px] 2xl:w-[17px]'
                      : 'h-[15px] w-[15px] stroke-[2.8] xl:h-[17px] xl:w-[17px] 2xl:h-[18px] 2xl:w-[18px]'
                  }
                />
              ) : (
                <Check
                  className={
                    isDenseHorizontal
                      ? 'h-[14px] w-[14px] stroke-[2.8] xl:h-[16px] xl:w-[16px] 2xl:h-[17px] 2xl:w-[17px]'
                      : 'h-[15px] w-[15px] stroke-[2.8] xl:h-[17px] xl:w-[17px] 2xl:h-[18px] 2xl:w-[18px]'
                  }
                />
              )}
              {step.requiredPosition === 'GK' && (
                <span className="pointer-events-none absolute -bottom-1 -right-1 rounded bg-amber-400 px-[3px] py-[0.5px] text-[7px] font-black leading-none tracking-tight text-slate-950 shadow-sm">
                  GK
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
});
