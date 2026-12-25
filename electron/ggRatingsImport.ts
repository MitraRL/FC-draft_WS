import fs from 'node:fs/promises';
import { normalizePosition } from '../shared/tierEngine';
import { TIER_COSTS, type DraftCard, type TierCost } from '../shared/types';

interface GgRow {
  eaId?: number;
  basePlayerId?: number;
  ggRating?: number;
  ggBestPosition?: string;
  isSbcHint?: boolean;
  isObjectiveHint?: boolean;
}

interface GgFile {
  count?: number;
  byEaId?: Record<string, GgRow>;
  ggRatings?: { v: number; id0: number; d: number[]; sc: number[]; pos: number[] };
  coreData?: { roles: { position: number; positionName: string }[] };
}

export function decodeColumns(file: GgFile): Map<string, GgRow> {
  const data = file.ggRatings;
  const roles = file.coreData?.roles;
  if (!data || data.v !== 1 || !Array.isArray(roles) || !Array.isArray(data.d) ||
    !Array.isArray(data.sc) || !Array.isArray(data.pos) ||
    data.sc.length !== data.d.length + 1 || data.pos.length !== data.sc.length) {
    throw new Error('Некорректная структура колонок GG.');
  }
  const positions = new Map<number, string>();
  for (const role of roles) {
    const position = normalizePosition(role.positionName);
    if (position) positions.set(role.position, position);
  }
  const rows = new Map<string, GgRow>();
  let eaId = data.id0;
  for (const [index, score] of data.sc.entries()) {
    const delta = index === 0 ? 0 : data.d[index - 1]!;
    eaId += delta;
    const ggBestPosition = positions.get(data.pos[index]!);
    if (!Number.isSafeInteger(delta) || delta < 0 || !Number.isSafeInteger(eaId) || eaId <= 0 ||
      rows.has(String(eaId)) || !Number.isInteger(score) || score <= 0 || score > 10000 || !ggBestPosition) {
      throw new Error(`Некорректная запись GG (индекс ${index}).`);
    }
    rows.set(String(eaId), { eaId, ggRating: score / 100, ggBestPosition });
  }
  return rows;
}

export interface GgMergeResult {
  cards: DraftCard[];
  matched: number;
  newlyExcluded: number;
  sbcHints: number;
  objectiveHints: number;
}

export async function readGgRatingsMap(filePath: string): Promise<Map<string, GgRow>> {
  const parsed = JSON.parse((await fs.readFile(filePath, 'utf8')).replace(/^\uFEFF/, '')) as GgFile;
  if (parsed?.ggRatings) return decodeColumns(parsed);
  if (!parsed || typeof parsed !== 'object' || !parsed.byEaId || typeof parsed.byEaId !== 'object') {
    throw new Error('В файле GG ожидается объект byEaId. База сохранена без изменений.');
  }
  const rows = new Map<string, GgRow>();
  for (const [key, value] of Object.entries(parsed.byEaId)) {
    if (!/^\d+$/.test(key) || !value || typeof value !== 'object' || String(value.eaId) !== key ||
      !Number.isFinite(value.ggRating) || (value.ggRating ?? 0) <= 0 || (value.ggRating ?? 0) > 100) continue;
    rows.set(key, value);
  }
  if (rows.size === 0) {
    throw new Error('Файл GG пуст (count: 0 или нет валидных рейтингов). База сохранена без изменений.');
  }
  return rows;
}

export function mergeGgRatings(cards: readonly DraftCard[], ratings: ReadonlyMap<string, GgRow>): GgMergeResult {
  let matched = 0;
  let newlyExcluded = 0;
  let sbcHints = 0;
  let objectiveHints = 0;
  const merged = cards.map((card) => {
    const row = ratings.get(card.id);
    if (!row || (row.basePlayerId != null && String(row.basePlayerId) !== card.basePlayerId)) return card;
    matched += 1;
    const isSbc = card.isSbc === true || row.isSbcHint === true;
    const isObjective = card.isObjective === true || row.isObjectiveHint === true;
    if (row.isSbcHint === true) sbcHints += 1;
    if (row.isObjectiveHint === true) objectiveHints += 1;
    const isTradeable = isSbc || isObjective ? false : card.isTradeable;
    if (card.isTradeable !== false && isTradeable === false) newlyExcluded += 1;
    const bestPosition = row.ggBestPosition ? normalizePosition(row.ggBestPosition) : undefined;
    const nextBestPos = bestPosition ?? card.ggBestPosition;
    const nextGgrByPosition =
      card.ggrByPosition &&
      nextBestPos &&
      typeof row.ggRating === 'number' &&
      Array.isArray(card.positions) &&
      card.positions.includes(nextBestPos)
        ? {
            ...card.ggrByPosition,
            [nextBestPos]: Math.round(row.ggRating * 100) / 100,
          }
        : card.ggrByPosition;
    return {
      ...card,
      ggRating: row.ggRating,
      ggBestPosition: nextBestPos,
      ...(nextGgrByPosition ? { ggrByPosition: nextGgrByPosition } : {}),
      isSbc,
      isObjective,
      isTradeable,
      coinPrice: isTradeable === false ? 0 : card.coinPrice,
    };
  });
  if (matched === 0) throw new Error('GG-файл не содержит EA ID текущей базы. База сохранена без изменений.');
  const ranked = merged.filter((card) => card.isTradeable !== false && card.coinPrice > 0 &&
    typeof card.ggRating === 'number' && card.ggRating > 0)
    .sort((a, b) => (b.ggRating ?? 0) - (a.ggRating ?? 0) || b.ovr - a.ovr || a.id.localeCompare(b.id));
  const playerCount = new Set(ranked.map((card) => card.basePlayerId)).size;
  const cuts = [0.15, 0.32, 0.50, 0.68, 0.86].map((share) => Math.ceil(playerCount * share));
  const seen = new Set<string>();
  const tiers = new Map<string, TierCost>();
  let tierIndex = 0;
  for (const card of ranked) {
    if (tierIndex < TIER_COSTS.length - 1 && seen.size >= cuts[tierIndex]!) tierIndex += 1;
    tiers.set(card.id, TIER_COSTS[tierIndex]!);
    seen.add(card.basePlayerId);
  }
  return { cards: merged.map((card) => tiers.has(card.id) ? { ...card, tierCost: tiers.get(card.id)! } : card),
    matched, newlyExcluded, sbcHints, objectiveHints };
}
