import { isGoalkeeperCard } from '../cardOrder';
import type { DraftCard, PaceFilterConfig, Position } from '../types';

export { isGoalkeeperCard };

export const PACE_FILTER_MIN = 1;
export const PACE_FILTER_MAX = 99;
export const PACE_FILTER_QUICK_PRESETS: readonly number[] = [65, 70, 75, 80, 85] as const;

/** Конфигурация фильтра скорости по умолчанию (выключен) */
export const DEFAULT_PACE_FILTER: PaceFilterConfig = {
  minPace: null,
};

/**
 * Извлекает показатель скорости (`PAC`) полевой карты из `card.stats.pac`.
 * Для вратарей (`GK`) всегда возвращает `null`, т.к. `stats.pac` у вратарей в EA FC 27
 * хранит показатель нырков (`DIV`), а фильтр скорости никогда не применяется к вратарям.
 */
export function getCardPace(
  card: Pick<DraftCard, 'positions' | 'stats'>,
): number | null {
  if (isGoalkeeperCard(card)) {
    return null;
  }
  const raw = card.stats?.pac;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    return null;
  }
  return Math.round(raw);
}

/** Нормализует значение минимальной скорости до целого 1..99 или `null` (выключено) */
export function normalizePaceValue(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') {
    return null;
  }
  const num = Number(raw);
  if (!Number.isFinite(num) || num <= 0) {
    return null;
  }
  return Math.min(PACE_FILTER_MAX, Math.max(PACE_FILTER_MIN, Math.round(num)));
}

/** Нормализует конфигурацию фильтра скорости (общее значение + опциональные переопределения по раундам) */
export function normalizePaceFilter(raw?: Partial<PaceFilterConfig> | null): PaceFilterConfig {
  if (!raw || typeof raw !== 'object') {
    return { minPace: null };
  }
  const minPace = normalizePaceValue(raw.minPace);
  const rawOverrides = raw.perRoundMinPace;
  if (!rawOverrides || typeof rawOverrides !== 'object') {
    return { minPace };
  }

  const perRoundMinPace: Partial<Record<number, number | null>> = {};
  let hasOverrides = false;
  for (const [key, val] of Object.entries(rawOverrides)) {
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0 || idx > 8) continue;
    if (val === undefined) continue;
    perRoundMinPace[idx] = val === null ? null : normalizePaceValue(val);
    hasOverrides = true;
  }

  return hasOverrides ? { minPace, perRoundMinPace } : { minPace };
}

/**
 * Возвращает эффективный порог минимальной скорости для конкретного раунда (индекс 0..N-1).
 * Если для раунда задано переопределение в `perRoundMinPace` (включая `null` = выкл для этого раунда),
 * используется оно; иначе берётся общий `paceFilter.minPace`.
 */
export function getEffectiveMinPaceForRound(
  paceFilter: PaceFilterConfig | null | undefined,
  roundIndex: number,
): number | null {
  if (!paceFilter) {
    return null;
  }
  const overrides = paceFilter.perRoundMinPace;
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, roundIndex)) {
    const override = overrides[roundIndex];
    if (override === null) {
      return null;
    }
    if (typeof override === 'number' && Number.isFinite(override)) {
      return normalizePaceValue(override);
    }
  }
  return normalizePaceValue(paceFilter.minPace);
}

/** Возвращает true, если включён общий фильтр скорости или хотя бы одно переопределение по раундам */
export function isPaceFilterActive(paceFilter?: PaceFilterConfig | null): boolean {
  if (!paceFilter) return false;
  if (normalizePaceValue(paceFilter.minPace) !== null) return true;
  if (paceFilter.perRoundMinPace) {
    for (const val of Object.values(paceFilter.perRoundMinPace)) {
      if (normalizePaceValue(val) !== null) return true;
    }
  }
  return false;
}

export interface PaceFilterMatchOptions {
  /** Если карта подбирается под слот `GK`, она всегда проходит фильтр скорости */
  targetPosition?: Position;
}

/**
 * Проверяет, проходит ли карта фильтр минимальной скорости (`minPace`):
 * - при `minPace === null` возвращает `true`;
 * - вратари (`GK`) и подбор под слот `GK` ВСЕГДА проходят без ограничений;
 * - полевые карты проходят только при `getCardPace(card) >= minPace`.
 */
export function matchesPaceFilter(
  card: Pick<DraftCard, 'positions' | 'stats'>,
  minPace: number | null | undefined,
  options?: PaceFilterMatchOptions,
): boolean {
  const threshold = normalizePaceValue(minPace);
  if (threshold === null) {
    return true;
  }
  if (options?.targetPosition === 'GK' || isGoalkeeperCard(card)) {
    return true;
  }
  const pace = getCardPace(card);
  return pace !== null && pace >= threshold;
}

/** Фильтрует массив карт по минимальной скорости (`minPace`), гарантированно сохраняя всех вратарей (`GK`) */
export function filterCardsByPace<T extends Pick<DraftCard, 'positions' | 'stats'>>(
  cards: readonly T[],
  minPace: number | null | undefined,
  options?: PaceFilterMatchOptions,
): T[] {
  const threshold = normalizePaceValue(minPace);
  if (threshold === null) {
    return [...cards];
  }
  return cards.filter((card) => matchesPaceFilter(card, threshold, options));
}

/**
 * Форматирует компактную метку фильтра скорости для UI и `publicSnapshot` (< 50 КБ).
 * - При переданном `roundIndex`: `'PAC 75+'` или `null` (если в текущем раунде выключено).
 * - Без `roundIndex` (лобби / итоги / вето): `'PAC 75+'`, `'PAC 65–80+'` или `null`.
 */
export function formatPaceFilterBadge(
  paceFilter?: PaceFilterConfig | null,
  roundIndex?: number,
  roundsCount = 4,
): string | null {
  if (!paceFilter) {
    return null;
  }
  if (typeof roundIndex === 'number') {
    const eff = getEffectiveMinPaceForRound(paceFilter, roundIndex);
    return eff !== null ? `PAC ${eff}+` : null;
  }
  if (!isPaceFilterActive(paceFilter)) {
    return null;
  }

  const values: number[] = [];
  let hasDisabledRound = false;
  const totalRounds = Math.max(1, roundsCount);
  for (let i = 0; i < totalRounds; i += 1) {
    const eff = getEffectiveMinPaceForRound(paceFilter, i);
    if (eff !== null) {
      values.push(eff);
    } else {
      hasDisabledRound = true;
    }
  }

  if (values.length === 0) {
    return null;
  }
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  if (minVal === maxVal && !hasDisabledRound) {
    return `PAC ${minVal}+`;
  }
  if (minVal === maxVal) {
    return `PAC ${minVal}+ (выб. раунды)`;
  }
  return `PAC ${minVal}–${maxVal}+`;
}
