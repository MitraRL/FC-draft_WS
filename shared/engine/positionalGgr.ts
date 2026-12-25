import type { DraftCard, Position } from '../types';

const VALID_POSITIONS = new Set<Position>([
  'GK',
  'CB',
  'LB',
  'RB',
  'CDM',
  'CM',
  'CAM',
  'LM',
  'RM',
  'LW',
  'RW',
  'ST',
]);

/** Приводит коды позиций (включая LWB/RWB/CF/LF/RF) к 12 каноническим позициям проекта */
export function normalizePositionalCode(raw: string | Position | undefined | null): Position | null {
  if (!raw) return null;
  const upper = String(raw).trim().toUpperCase();
  if (upper === 'LWB') return 'LB';
  if (upper === 'RWB') return 'RB';
  if (upper === 'CF') return 'ST';
  if (upper === 'LF') return 'LW';
  if (upper === 'RF') return 'RW';
  return VALID_POSITIONS.has(upper as Position) ? (upper as Position) : null;
}

export interface EffectiveGgrDetails {
  /** Эффективный GG-рейтинг для переданных позиций (или undefined, если у карты нет GG) */
  score: number | undefined;
  /** Конкретная позиция, давшая этот рейтинг */
  position: Position | undefined;
  /** true, если рейтинг взят строго из попозиционной карты (или предвычисленного effectiveGgr раунда) */
  isPositional: boolean;
}

type GgrCardLike = Pick<
  DraftCard,
  'positions' | 'ggRating' | 'ggBestPosition' | 'ggrByPosition' | 'effectiveGgr' | 'effectiveGgrPosition'
>;

function isValidScore(val: unknown): val is number {
  return typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 100;
}

/**
 * Единая чистая функция позиционного GG-рейтинга карты под конкретный раунд или слот.
 *
 * Правила:
 * 1. Находит пересечение `card.positions` и `allowedPositions` (с учётом LWB->LB, RWB->RB и т.д.).
 * 2. Если у карты есть `ggrByPosition`, берёт максимум строго среди разрешённых позиций этого пересечения.
 *    (Например, CM 93.84 / RB 86.82 в раунде LB+RB вернёт строго 86.82 на RB, а в CM+CDM — 93.84 на CM.)
 * 3. Если `ggrByPosition` отсутствует (например, в компактном `publicSnapshot` на клиенте), но у карты
 *    есть предвычисленный `effectiveGgr` для совместимой позиции — использует его.
 * 4. Только если у редкой новой карты нет попозиционных данных вообще — безопасный фоллбэк на `card.ggRating`.
 */
export function getCardEffectiveGgrDetails(
  card: GgrCardLike,
  allowedPositions?: readonly (Position | string)[] | null,
): EffectiveGgrDetails {
  const cardPositions: Position[] = [];
  for (const rawPos of card.positions ?? []) {
    const norm = normalizePositionalCode(rawPos);
    if (norm && !cardPositions.includes(norm)) {
      cardPositions.push(norm);
    }
  }

  const normalizedAllowed: Position[] = [];
  if (allowedPositions && allowedPositions.length > 0) {
    for (const rawPos of allowedPositions) {
      const norm = normalizePositionalCode(rawPos);
      if (norm && !normalizedAllowed.includes(norm)) {
        normalizedAllowed.push(norm);
      }
    }
  }

  const hasFilter = normalizedAllowed.length > 0;
  const allowedSet = new Set<Position>(normalizedAllowed);
  const matchingPositions = hasFilter
    ? cardPositions.filter((pos) => allowedSet.has(pos))
    : cardPositions;

  // 1. Строго попозиционный словарь ggrByPosition
  if (card.ggrByPosition && matchingPositions.length > 0) {
    let bestScore: number | undefined;
    let bestPos: Position | undefined;
    for (const pos of matchingPositions) {
      const val = card.ggrByPosition[pos];
      if (isValidScore(val) && (bestScore === undefined || val > bestScore)) {
        bestScore = val;
        bestPos = pos;
      }
    }
    if (bestScore !== undefined) {
      return { score: bestScore, position: bestPos, isPositional: true };
    }
  }

  // 2. Предвычисленный эффективный GGR раунда (используется у гостя/наблюдателя из компактного publicSnapshot)
  if (isValidScore(card.effectiveGgr)) {
    const effPos = normalizePositionalCode(card.effectiveGgrPosition);
    if (!hasFilter || !effPos || allowedSet.has(effPos)) {
      return {
        score: card.effectiveGgr,
        position: effPos ?? matchingPositions[0] ?? card.ggBestPosition ?? cardPositions[0],
        isPositional: true,
      };
    }
  }

  // 3. Безопасный фоллбэк на глобальный ggRating только при отсутствии попозиционных данных
  const fallbackScore = isValidScore(card.ggRating) ? card.ggRating : undefined;
  return {
    score: fallbackScore,
    position: matchingPositions[0] ?? card.ggBestPosition ?? cardPositions[0],
    isPositional: false,
  };
}

/** Возвращает числовой эффективный позиционный GG-рейтинг карты для указанных позиций */
export function getCardEffectiveGgr(
  card: GgrCardLike,
  allowedPositions?: readonly (Position | string)[] | null,
): number | undefined {
  return getCardEffectiveGgrDetails(card, allowedPositions).score;
}

/** Прикрепляет к карте вычисленные `effectiveGgr` и `effectiveGgrPosition` под конкретный раунд/слот */
export function stampCardEffectiveGgr(
  card: DraftCard,
  allowedPositions?: readonly (Position | string)[] | null,
): DraftCard {
  const details = getCardEffectiveGgrDetails(card, allowedPositions);
  if (details.score === undefined) {
    return card;
  }
  return {
    ...card,
    effectiveGgr: Math.round(details.score * 100) / 100,
    effectiveGgrPosition: details.position,
  };
}
