import { useMemo, useState } from 'react';
import { BALANCED_GRADING, normalizeGgTierGrading, previewGgTierDistribution,
  type GgTierGrading } from '@shared/engine/ggTierGrading';
import type { DraftCard, Position } from '@shared/types';

const positions: [string, Position[]][] = [
  ['Все позиции', []], ['ВРТ', ['GK']], ['ЦЗ', ['CB']], ['ЛЗ', ['LB']], ['ПЗ', ['RB']],
  ['ЦОП', ['CDM']], ['ЦП', ['CM']], ['ЦАП', ['CAM']], ['ЛП/ЛВ', ['LM', 'LW']],
  ['ПП/ПВ', ['RM', 'RW']], ['НАП', ['ST']],
];
const colors = ['#eab65d', '#c297ef', '#60bbde', '#68bfa6', '#8297cf', '#728097'];

interface Props {
  cards: DraftCard[];
  grading?: GgTierGrading;
  disabled: boolean;
  onChange: (value: GgTierGrading) => void;
}

export function GgGradingTab({ cards, grading, disabled, onChange }: Props) {
  const [position, setPosition] = useState(0);
  const config = useMemo(() => normalizeGgTierGrading(grading), [grading]);
  const rows = useMemo(() => previewGgTierDistribution(cards, config,
    positions[position]?.[1].length ? positions[position]![1] : undefined), [cards, config, position]);
  const exact = config.mode === 'THRESHOLDS';
  const values = exact ? config.thresholds : config.percentiles;
  function edit(index: number, value: number) {
    if (exact) {
      const thresholds = [...values];
      thresholds[index] = value;
      onChange(normalizeGgTierGrading({ ...config, thresholds }, index));
      return;
    }
    const percentiles = [...values];
    percentiles[index] = Math.max(1, Math.min(95, Math.round(value)));
    let remainder = 100 - percentiles.reduce((sum, item) => sum + item, 0);
    for (let i = 5; i >= 0 && remainder; i--) {
      if (i === index) continue;
      const change = Math.max(1 - percentiles[i]!, remainder);
      percentiles[i]! += change;
      remainder -= change;
    }
    onChange({ ...config, percentiles });
  }
  const button = 'rounded-lg border border-white/15 px-3 py-2 text-xs font-bold hover:bg-white/10 disabled:opacity-50';
  return (
    <section className="space-y-4 text-slate-100">
      <div className="flex flex-wrap gap-2">
        {(['THRESHOLDS', 'PERCENTILES'] as const).map(mode => (
          <button key={mode} disabled={disabled} aria-pressed={mode === config.mode}
            className={button + (mode === config.mode ? ' bg-amber-400/20 text-amber-200' : '')}
            onClick={() => onChange({ ...config, mode })}>
            {mode === 'THRESHOLDS' ? 'Точные пороги GG' : 'Доли пула (%)'}
          </button>
        ))}
        <button className={button} disabled={disabled} onClick={() => onChange(BALANCED_GRADING)}>Баланс (по умолчанию)</button>
        <button className={button} disabled={disabled} onClick={() => onChange({ ...BALANCED_GRADING, thresholds: [90, 85, 80, 75, 70] })}>Строгая мета</button>
        <button className={button} disabled={disabled} onClick={() => onChange({ ...BALANCED_GRADING, mode: 'PERCENTILES' })}>Авто-проценты</button>
        <button className={button} disabled={disabled} onClick={() => onChange(BALANCED_GRADING)}>Сбросить</button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
        <p>Сохраняется автоматически. Применится в следующем драфте или после перемешивания пула.</p>
        <select aria-label="Позиция" className="rounded-lg bg-slate-800 px-3 py-2"
          value={position} onChange={event => setPosition(Number(event.target.value))}>
          {positions.map(([name], i) => <option key={name} value={i}>{name}</option>)}
        </select>
      </div>
      <div className="flex h-4 overflow-hidden rounded-lg bg-slate-800">
        {rows.map((row, i) => <div key={row.tier} title={row.tier + ' PTS · ' + row.totalCards + ' карт'}
          style={{ flex: exact ? row.totalCards : values[i], background: colors[i] }} />)}
      </div>
      <p className="text-xs text-slate-400">Рыночный пул до добора. Жёлтый — меньше 10 игроков, красный — меньше 5. {exact ? 'Укажите нижнюю границу GG.' : 'Сумма долей — 100%.'}</p>
      {rows.map((row, i) => {
        const label = row.tier + (i === 5 ? ' PT' : ' PTS');
        const props = { min: exact ? 0.1 : 1, max: exact ? 100 : 95, step: exact ? 0.1 : 1,
          value: values[i], disabled, 'aria-label': label,
          onChange: (e: React.ChangeEvent<HTMLInputElement>) => edit(i, Number(e.target.value)) };
        return (
          <div key={row.tier} className="grid items-center gap-3 rounded-xl border border-white/10 bg-slate-950/60 p-3 text-xs lg:grid-cols-[75px_1fr_180px_1.6fr]">
            <strong className="rounded-lg py-2 text-center text-slate-950" style={{ background: colors[i] }}>{label}</strong>
            <div className="flex items-center gap-3">
              {i === 5 ? <strong>{exact ? '< ' + values[4]!.toFixed(1) + ' GG' : values[5] + '% · остаток'}</strong> : <>
                <input type="range" className="min-w-0 flex-1 accent-amber-400" {...props} />
                <input type="number" className="w-20 rounded-lg bg-slate-800 p-2 text-right" {...props} />
              </>}
            </div>
            <div>
              <strong className={row.criticalPool ? 'text-rose-400' : row.lowPool ? 'text-yellow-300' : 'text-emerald-300'}>
                {row.uniquePlayers} игроков · {row.totalCards} карт
              </strong>
              <div className="mt-1 text-slate-400">{row.minGG === null ? '—' : row.minGG + ' – ' + row.maxGG + ' GG'}</div>
            </div>
            <div className="flex flex-wrap gap-1">
              {row.examples.map(card => <span key={card.id} className="rounded-md bg-slate-800 px-2 py-1">
                {card.name} <strong className="text-amber-200">{(card.effectiveGgr ?? card.ggRating)?.toFixed(1)}</strong>
              </span>)}
            </div>
          </div>
        );
      })}
    </section>
  );
}
