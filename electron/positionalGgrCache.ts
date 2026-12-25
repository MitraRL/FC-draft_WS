import fs from 'node:fs';
import path from 'node:path';
import { normalizePositionalCode } from '../shared/engine/positionalGgr';
import type { DraftCard, Position } from '../shared/types';

export interface PositionalGgrCacheFile {
  updatedAt?: string;
  byEaId?: Record<string, Partial<Record<string, number>>>;
}

/**
 * Ищет постоянный кэш `futgg_positional_ggr.json` рядом с базой, в папке data/ или в корне проекта.
 * Возвращает карту `eaId -> Partial<Record<Position, number>>`.
 */
export function loadPositionalGgrCache(
  searchPaths: readonly string[],
): Map<string, Partial<Record<Position, number>>> {
  const result = new Map<string, Partial<Record<Position, number>>>();
  for (const candidate of searchPaths) {
    if (!candidate || !fs.existsSync(candidate)) continue;
    try {
      const parsed = JSON.parse(
        fs.readFileSync(candidate, 'utf8').replace(/^\uFEFF/, ''),
      ) as PositionalGgrCacheFile;
      const byEaId = parsed?.byEaId;
      if (!byEaId || typeof byEaId !== 'object') continue;
      for (const [eaId, rawMap] of Object.entries(byEaId)) {
        if (!rawMap || typeof rawMap !== 'object') continue;
        const clean: Partial<Record<Position, number>> = {};
        for (const [rawPos, rawVal] of Object.entries(rawMap)) {
          const pos = normalizePositionalCode(rawPos);
          if (!pos) continue;
          if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0 && rawVal <= 100) {
            clean[pos] = Math.round(rawVal * 100) / 100;
          }
        }
        if (Object.keys(clean).length > 0 && !result.has(eaId)) {
          result.set(eaId, clean);
        }
      }
      if (result.size > 0) return result;
    } catch {
      // Пропускаем битый/нечитаемый файл кэша
    }
  }
  return result;
}

/** Возвращает стандартный набор путей поиска кэша `futgg_positional_ggr.json` относительно файла базы */
export function getDefaultPositionalGgrCachePaths(dbFilePath?: string): string[] {
  const dirs = new Set<string>();
  if (dbFilePath) {
    const dbDir = path.dirname(dbFilePath);
    dirs.add(dbDir);
    dirs.add(path.resolve(dbDir, '..'));
    dirs.add(path.resolve(dbDir, '..', '..'));
  }
  dirs.add(process.cwd());
  dirs.add(path.join(process.cwd(), 'data'));
  return Array.from(dirs).map((dir) => path.join(dir, 'futgg_positional_ggr.json'));
}

/**
 * Применяет кэш `ggrByPosition` к массиву карт, никогда не затирая уже имеющиеся
 * попозиционные рейтинги (и автоматически заполняя однопозиционные карты из ggRating).
 */
export function applyPositionalGgrCache(
  cards: readonly DraftCard[],
  cache: ReadonlyMap<string, Partial<Record<Position, number>>>,
): DraftCard[] {
  return cards.map((card) => {
    if (!Array.isArray(card.positions) || card.positions.length === 0) return card;
    const cached = cache.get(card.id);
    if (!cached && !card.ggrByPosition && (card.positions.length > 1 || !Number.isFinite(card.ggRating))) {
      return card;
    }
    const merged: Partial<Record<Position, number>> = {
      ...(cached ?? {}),
      ...(card.ggrByPosition ?? {}),
    };
    const filtered: Partial<Record<Position, number>> = {};
    for (const rawPos of card.positions) {
      const pos = normalizePositionalCode(rawPos);
      if (!pos) continue;
      const val = merged[pos];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0 && val <= 100) {
        filtered[pos] = Math.round(val * 100) / 100;
      }
    }
    // Для однопозиционных карт с ggRating всегда заполняем единственную позицию
    const uniquePositions = [...new Set(card.positions.map(normalizePositionalCode).filter(Boolean))] as Position[];
    if (
      uniquePositions.length === 1 &&
      filtered[uniquePositions[0]!] === undefined &&
      typeof card.ggRating === 'number' &&
      Number.isFinite(card.ggRating) &&
      card.ggRating > 0
    ) {
      filtered[uniquePositions[0]!] = Math.round(card.ggRating * 100) / 100;
    }
    if (Object.keys(filtered).length === 0) return card;
    return {
      ...card,
      ggrByPosition: filtered,
    };
  });
}
