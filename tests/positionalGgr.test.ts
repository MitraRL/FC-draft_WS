import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildPositionTierMap, generateDraftPack } from '../shared/data/mockCards';
import { createInitialDraftState } from '../shared/engine/draftEngine';
import { BALANCED_GRADING, ggBuckets, ggTierLookup } from '../shared/engine/ggTierGrading';
import { getCardEffectiveGgr, getCardEffectiveGgrDetails } from '../shared/engine/positionalGgr';
import { buildPublicDraftSnapshot } from '../shared/publicSnapshot';
import { TIER_COSTS, type DraftCard, type Position } from '../shared/types';
import { mergeR2Data } from '../electron/futggR2Sync';
import { decodeColumns } from '../electron/ggRatingsImport';
import { applyPositionalGgrCache } from '../electron/positionalGgrCache';

const realDb = JSON.parse(
  readFileSync('public/data/fc27_cards_db.json', 'utf8'),
) as { cards: DraftCard[] };
const realCards = realDb.cards;

describe('Позиционный GG-рейтинг (ggrByPosition) и динамическая градация тиров', () => {
  it('покрывает реальную базу fc27_cards_db.json попозиционными GGR (>95% мультипоз карт заполнено, >90% с разными значениями)', () => {
    const multiPos = realCards.filter((card) => card.positions.length >= 2);
    expect(multiPos.length).toBeGreaterThan(2000);

    const withAllPositions = multiPos.filter((card) =>
      card.ggrByPosition &&
      card.positions.every((pos) => typeof card.ggrByPosition?.[pos] === 'number'),
    );
    expect(withAllPositions.length / multiPos.length).toBeGreaterThan(0.95);

    const withDistinctValues = multiPos.filter((card) => {
      const values = Object.values(card.ggrByPosition ?? {});
      return new Set(values).size >= 2;
    });
    // Оставшиеся ~7% — симметричные фланговые пары (RW/RM, LW/LM), у которых роли FUT.GG равны
    expect(withDistinctValues.length / multiPos.length).toBeGreaterThan(0.9);
  });

  it('строго пересекает card.positions и позиции раунда для реальных мультипозиционных звёзд', () => {
    const byId = new Map(realCards.map((card) => [card.id, card]));

    const deJong = byId.get('50560350')!;
    expect(deJong?.name).toContain('de Jong');
    expect(getCardEffectiveGgrDetails(deJong, ['CM'])).toEqual({
      score: 93.84,
      position: 'CM',
      isPositional: true,
    });
    expect(getCardEffectiveGgrDetails(deJong, ['LB', 'RB'])).toEqual({
      score: 86.82,
      position: 'RB',
      isPositional: true,
    });
    expect(getCardEffectiveGgr(deJong, ['CB'])).toBe(87.59);

    const gullit = byId.get('67322964')!;
    expect(gullit?.name).toContain('Gullit');
    expect(getCardEffectiveGgr(gullit, ['ST'])).toBe(91.4);
    expect(getCardEffectiveGgr(gullit, ['CM'])).toBe(90.65);
    expect(getCardEffectiveGgr(gullit, ['CB'])).toBe(85.54);
    expect(getCardEffectiveGgr(gullit, ['CAM'])).toBe(85.21);

    const valverde = byId.get('50570701')!;
    expect(valverde?.name).toContain('Valverde');
    expect(getCardEffectiveGgr(valverde, ['RB'])).toBe(90.8);
    expect(getCardEffectiveGgr(valverde, ['RM'])).toBe(80.11);
    expect(getCardEffectiveGgr(valverde, ['RW'])).toBe(80.08);

    const carreras = byId.get('84154969')!;
    expect(carreras?.name).toContain('Carreras');
    expect(getCardEffectiveGgr(carreras, ['CB'])).toBe(95.4);
    expect(getCardEffectiveGgr(carreras, ['LB'])).toBe(93.84);
    expect(getCardEffectiveGgr(carreras, ['LM'])).toBe(79.55);

    const llorente = byId.get('50557809')!;
    expect(llorente?.name).toContain('Llorente');
    expect(getCardEffectiveGgr(llorente, ['RB'])).toBe(91.02);
    expect(getCardEffectiveGgr(llorente, ['CM'])).toBe(87.42);
    expect(getCardEffectiveGgr(llorente, ['RM'])).toBe(83.25);
  });

  it('назначает разные ценовые тиры одному игроку на профильной и непрофильной позициях', () => {
    const byId = new Map(realCards.map((card) => [card.id, card]));
    const valverde = byId.get('50570701')!;
    const carreras = byId.get('84154969')!;
    const llorente = byId.get('50557809')!;
    const deJong = byId.get('50560350')!;
    const gullit = byId.get('67322964')!;

    // Режим порогов (дефолтный BALANCED_GRADING):
    const rbBalanced = ggTierLookup(realCards, BALANCED_GRADING, ['RB']);
    const rmBalanced = ggTierLookup(realCards, BALANCED_GRADING, ['RM']);
    const cbBalanced = ggTierLookup(realCards, BALANCED_GRADING, ['CB']);
    const lmBalanced = ggTierLookup(realCards, BALANCED_GRADING, ['LM']);

    expect(rbBalanced.get(valverde.id)).toBe(15);
    expect(rmBalanced.get(valverde.id)).toBe(12);
    expect(rbBalanced.get(llorente.id)).toBe(15);
    expect(rmBalanced.get(llorente.id)).toBe(12);
    expect(cbBalanced.get(carreras.id)).toBe(15);
    expect(lmBalanced.get(carreras.id)).toBe(12);

    // Режим перцентилей (buildPositionTierMap):
    const pctMap = buildPositionTierMap(realCards, true, { ...BALANCED_GRADING, mode: 'PERCENTILES' });
    expect(pctMap.get('CB')?.get(carreras.id)).toBe(15);
    expect(pctMap.get('LM')?.get(carreras.id)!).toBeLessThan(15);

    expect(pctMap.get('RB')?.get(valverde.id)).toBe(15);
    expect(pctMap.get('RM')?.get(valverde.id)!).toBeLessThan(15);

    // При более строгих порогах (например, для топ-драфта) De Jong и Gullit тоже расходятся по тирам
    const strictGrading = { ...BALANCED_GRADING, thresholds: [90, 87, 84, 81, 78] };
    const cmStrict = ggTierLookup(realCards, strictGrading, ['CM']);
    const rbStrict = ggTierLookup(realCards, strictGrading, ['RB']);
    const stStrict = ggTierLookup(realCards, strictGrading, ['ST']);
    const cbStrict = ggTierLookup(realCards, strictGrading, ['CB']);

    expect(cmStrict.get(deJong.id)).toBe(15);
    expect(rbStrict.get(deJong.id)).toBe(10);
    expect(stStrict.get(gullit.id)).toBe(15);
    expect(cbStrict.get(gullit.id)).toBe(10);
  });

  it('штампует effectiveGgr/effectiveGgrPosition в каждом раунде и соблюдает фланговый гарант 2+2 по позиционному GG', () => {
    const formations = ['4-2-1-3', '4-4-2'] as const;
    for (const formation of formations) {
      const pack = generateDraftPack(formation, { seed: 202709, ggTierGrading: BALANCED_GRADING }, realCards);
      for (const round of pack.rounds) {
        expect(round.cards).toHaveLength(30);
        const allowed = new Set<Position>(round.positions);
        for (const card of round.cards) {
          expect(card.effectiveGgr).toBeTypeOf('number');
          expect(card.effectiveGgrPosition).toBeDefined();
          expect(allowed.has(card.effectiveGgrPosition!)).toBe(true);
          expect(card.positions).toContain(card.effectiveGgrPosition);
          if (card.ggrByPosition?.[card.effectiveGgrPosition!] !== undefined) {
            expect(card.effectiveGgr).toBe(card.ggrByPosition[card.effectiveGgrPosition!]);
          }
        }

        // Проверка монотонности тиров строго по effectiveGgr
        for (let i = 0; i < TIER_COSTS.length - 1; i += 1) {
          const higher = round.cards.filter((c) => c.tierCost === TIER_COSTS[i]);
          const lower = round.cards.filter((c) => c.tierCost === TIER_COSTS[i + 1]);
          expect(higher).toHaveLength(5);
          expect(lower).toHaveLength(5);
          expect(Math.min(...higher.map((c) => c.effectiveGgr!))).toBeGreaterThanOrEqual(
            Math.max(...lower.map((c) => c.effectiveGgr!)),
          );
        }
      }

      // Проверяем фланговый раунд 4-4-2 (LM + RM) и 4-2-1-3 (LB + RB)
      if (formation === '4-4-2') {
        const wideMidRound = pack.rounds.find(
          (r) => r.positions.includes('LM') && r.positions.includes('RM') && r.positions.length === 2,
        );
        expect(wideMidRound).toBeDefined();
        for (const tier of TIER_COSTS) {
          const tierCards = wideMidRound!.cards.filter((c) => c.tierCost === tier);
          const lmCount = tierCards.filter((c) => c.effectiveGgrPosition === 'LM').length;
          const rmCount = tierCards.filter((c) => c.effectiveGgrPosition === 'RM').length;
          expect(lmCount).toBeGreaterThanOrEqual(2);
          expect(rmCount).toBeGreaterThanOrEqual(2);
          expect(lmCount + rmCount).toBe(5);
        }
      }
    }
  });

  it('передаёт effectiveGgr/effectiveGgrPosition в publicSnapshot, не сливает словарь ggrByPosition и держит снапшот < 50 КБ', () => {
    const pack = generateDraftPack('4-2-1-3', { seed: 777 }, realCards);
    const state = createInitialDraftState({
      settings: { formationId: '4-2-1-3', appMode: 'ONLINE', initialControlMode: 'PLAYERS' },
      pack,
      seed: 777,
    });

    const snapshot = buildPublicDraftSnapshot(state, {
      roomId: 'POSGGR01',
      stateVersion: 1,
      spectatorCount: 2,
    });
    const bytes = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
    expect(bytes).toBeLessThan(50_000);

    const currentRound = snapshot.draft!.rounds[snapshot.draft!.currentRoundIndex]!;
    expect(currentRound.cards).toHaveLength(30);
    for (const snapCard of currentRound.cards) {
      expect(snapCard.effectiveGgr).toBeTypeOf('number');
      expect(snapCard.effectiveGgrPosition).toBeDefined();
      expect('ggrByPosition' in snapCard).toBe(false);
    }
  });

  it('сохраняет ggrByPosition при обновлении R2 и при применении локального кэша', () => {
    const deJong = realCards.find((card) => card.id === '50560350')!;
    const ratings = decodeColumns({
      ggRatings: { v: 1, id0: 50560350, d: [], sc: [9410], pos: [14] },
      coreData: { roles: [{ position: 14, positionName: 'CM' }] },
    });
    const prices = new Map([['50560350', 410000]]);
    const r2 = mergeR2Data([deJong], ratings, prices);
    expect(r2.cards[0]!.ggRating).toBe(94.1);
    expect(r2.cards[0]!.ggrByPosition?.CM).toBe(94.1);
    // Остальные позиции не затёрты новым глобальным рейтингом!
    expect(r2.cards[0]!.ggrByPosition?.RB).toBe(86.82);
    expect(r2.cards[0]!.ggrByPosition?.CB).toBe(87.59);

    // Восстановление из кэша, если карта пришла после пересборки без ggrByPosition
    const stripped = { ...deJong, ggrByPosition: undefined };
    const cache = new Map<string, Partial<Record<Position, number>>>([
      ['50560350', { CM: 93.84, RB: 86.82, CB: 87.59 }],
    ]);
    const restored = applyPositionalGgrCache([stripped], cache);
    expect(restored[0]!.ggrByPosition).toEqual({ CM: 93.84, RB: 86.82, CB: 87.59 });
  });

  it('корректно ранжирует корзины ggBuckets по позиционному рейтингу выбранной позиции', () => {
    const deJong = realCards.find((card) => card.id === '50560350')!;
    const rbBuckets = ggBuckets([deJong], { ...BALANCED_GRADING, thresholds: [90, 87, 84, 81, 78] }, false, ['RB']);
    const cmBuckets = ggBuckets([deJong], { ...BALANCED_GRADING, thresholds: [90, 87, 84, 81, 78] }, false, ['CM']);
    // В RB корзине De Jong (86.82) попадает в тир 3 (индекс 2 -> 10 PTS), а в CM (93.84) — в тир 1 (индекс 0 -> 15 PTS)
    expect(cmBuckets[0]).toHaveLength(1);
    expect(rbBuckets[0]).toHaveLength(0);
    expect(rbBuckets[2]).toHaveLength(1);
  });
});
