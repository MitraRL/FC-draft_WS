import type { ReactNode } from 'react';

export interface NumericSliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  hint?: string;
  accent?: 'sky' | 'rose' | 'amber' | 'emerald';
  disabled?: boolean;
  extraBadge?: ReactNode;
  onChange: (nextValue: number) => void;
}

const ACCENT_CLASSES = {
  sky: 'accent-sky-400 focus:border-sky-400',
  rose: 'accent-rose-400 focus:border-rose-400',
  amber: 'accent-amber-400 focus:border-amber-400',
  emerald: 'accent-emerald-400 focus:border-emerald-400',
};

/**
 * Единый контрол числовых настроек по стандарту AGENTS.md:
 * синхронизированная связка ползунок (range) + прямое числовое поле (input type="number").
 */
export function NumericSliderField({
  label,
  value,
  min,
  max,
  step = 1,
  unit,
  hint,
  accent = 'sky',
  disabled = false,
  extraBadge,
  onChange,
}: NumericSliderFieldProps) {
  const clamp = (raw: number): number => {
    if (!Number.isFinite(raw)) return min;
    const clamped = Math.max(min, Math.min(max, raw));
    return step >= 1 ? Math.round(clamped) : Number(clamped.toFixed(2));
  };

  return (
    <div className="rounded-xl border border-white/10 bg-slate-950/60 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <label className="text-xs font-bold text-slate-200">{label}</label>
          {hint && <p className="mt-0.5 text-[11px] text-slate-400">{hint}</p>}
        </div>
        {extraBadge}
      </div>

      <div className="mt-2.5 flex items-center gap-3">
        <input
          type="range"
          min={min}
          max={max}
          step={step}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(clamp(Number(e.target.value)))}
          className={`h-2 flex-1 cursor-pointer disabled:cursor-not-allowed disabled:opacity-50 ${ACCENT_CLASSES[accent]}`}
        />

        <div className="flex items-center gap-1.5">
          <input
            type="number"
            min={min}
            max={max}
            step={step}
            value={value}
            disabled={disabled}
            onChange={(e) => {
              if (e.target.value === '') return;
              onChange(clamp(Number(e.target.value)));
            }}
            className={`w-20 rounded-lg border border-white/15 bg-slate-900 px-2.5 py-1.5 text-center font-mono text-xs font-bold text-white outline-none disabled:cursor-not-allowed disabled:opacity-60 ${ACCENT_CLASSES[accent]}`}
          />
          {unit && <span className="min-w-[28px] text-[11px] font-semibold text-slate-400">{unit}</span>}
        </div>
      </div>
    </div>
  );
}
