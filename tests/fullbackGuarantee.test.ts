import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  MOCK_CARDS,
  generateDraftPack,
  generateFullbackTierPick,
  getPrimaryFullbackSide,
  isLeftFullbackCard,
  isRightFullbackCard,
} from '../shared/data/mockCards';
import { createInitialDraftState } from '../shared/engine/draftEngine';
import { buildPublicDraftSnapshot } from '../shared/publicSnapshot';
import { TIER_COSTS, type DraftCard, type Position } from '../shared/types';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

function makeFullback(
  id: string,
  positions: readonly string[],
  tierCost: (typeof TIER_COSTS)[number] = 5,
  ggRating = 80,
): DraftCard {
  return {
    id,
    basePlayerId: `base-${id}`,
    name: `Player ${id}`,
    ovr: 84,
    positions: positions as Position[],
    clubId: 'club-1',
    clubName: 'Test FC',
    leagueId: 'league-1',
    leagueName: 'Premier League',
    nationId: 'nation-1',
    nationName: 'England',
    cardType: 'STANDARD',
    tierCost,
    coinPrice: 25000,
    isTradeable: true,
    ggRating,
  };
}

describe('Гарант 2 ЛЗ + 2 ПЗ + 1 случайная в раздаче крайних защитников', () => {
  it('в 120 прогонах generateDraftPack на реальной базе каждый 5-карточный тир раунда крайков содержит 2+ ЛЗ, 2+ ПЗ и варьирует 5-ю карту', () => {
    let threeLbTiers = 0;
    let threeRbTiers = 0;

    for (let run = 0; run < 120; run += 1) {
      const pack = generateDraftPack('4-2-1-3', { seed: 10_000 + run }, realCards);
      const fullbackRound = pack.rounds[1]!;
      expect(fullbackRound.positions).toEqual(['LB', 'RB']);
      expect(fullbackRound.cards).toHaveLength(30);
      expect(new Set(fullbackRound.cards.map((c) => c.basePlayerId)).size).toBe(30);

      // Проверяем межтировую монотонность позиционного GG (min тира i >= max тира i+1)
      // и убывание позиционного GG внутри сгруппированных блоков [LB..., RB...] в каждом тире
      const scoreOf = (c: DraftCard) => c.effectiveGgr ?? c.ggRating ?? -1;
      for (let ti = 0; ti < TIER_COSTS.length; ti += 1) {
        const tCards = fullbackRound.cards.filter((c) => c.tierCost === TIER_COSTS[ti]);
        const lbBlock = tCards.filter((c) => c.effectiveGgrPosition === 'LB');
        const rbBlock = tCards.filter((c) => c.effectiveGgrPosition === 'RB');
        expect(tCards).toEqual([...lbBlock, ...rbBlock]);
        expect(lbBlock.map(scoreOf)).toEqual([...lbBlock.map(scoreOf)].sort((a, b) => b - a));
        expect(rbBlock.map(scoreOf)).toEqual([...rbBlock.map(scoreOf)].sort((a, b) => b - a));
        if (ti < TIER_COSTS.length - 1) {
          const nextTCards = fullbackRound.cards.filter((c) => c.tierCost === TIER_COSTS[ti + 1]);
          expect(Math.min(...tCards.map(scoreOf))).toBeGreaterThanOrEqual(
            Math.max(...nextTCards.map(scoreOf)),
          );
        }
      }

      for (const tier of TIER_COSTS) {
        const tierCards = fullbackRound.cards.filter((c) => c.tierCost === tier);
        expect(tierCards).toHaveLength(5);
        expect(new Set(tierCards.map((c) => c.basePlayerId)).size).toBe(5);

        const primaryLbCount = tierCards.filter((c) => getPrimaryFullbackSide(c) === 'LB').length;
        const primaryRbCount = tierCards.filter((c) => getPrimaryFullbackSide(c) === 'RB').length;
        const capableLbCount = tierCards.filter((c) => isLeftFullbackCard(c)).length;
        const capableRbCount = tierCards.filter((c) => isRightFullbackCard(c)).length;

        expect(capableLbCount).toBeGreaterThanOrEqual(2);
        expect(capableRbCount).toBeGreaterThanOrEqual(2);
        expect(primaryLbCount).toBeGreaterThanOrEqual(2);
        expect(primaryRbCount).toBeGreaterThanOrEqual(2);
        expect(primaryLbCount + primaryRbCount).toBe(5);

        if (primaryLbCount === 3 && primaryRbCount === 2) threeLbTiers += 1;
        else if (primaryLbCount === 2 && primaryRbCount === 3) threeRbTiers += 1;
      }
    }

    // 720 тиров: 5-я карта реально и сбалансированно варьируется между ЛЗ и ПЗ
    expect(threeLbTiers + threeRbTiers).toBe(120 * TIER_COSTS.length);
    expect(threeLbTiers).toBeGreaterThan(200);
    expect(threeRbTiers).toBeGreaterThan(200);
  }, 30_000);

  it('в 120 прогонах generateFullbackTierPick учитывает исключения (задрафченные/забаненные), бюджет и коды LWB/RWB', () => {
    const excludedBase = new Set<string>(
      realCards
        .filter((c) => isLeftFullbackCard(c) || isRightFullbackCard(c))
        .slice(0, 12)
        .map((c) => c.basePlayerId),
    );
    const excludedIds = new Set<string>(
      realCards
        .filter((c) => isLeftFullbackCard(c) || isRightFullbackCard(c))
        .slice(12, 20)
        .map((c) => c.id),
    );

    let threeLb = 0;
    let threeRb = 0;

    for (let run = 0; run < 120; run += 1) {
      const pick = generateFullbackTierPick(realCards, {
        seed: 50_000 + run,
        excludedBasePlayerIds: excludedBase,
        excludedCardIds: excludedIds,
        maxTierCost: 10,
      });

      expect(pick).toHaveLength(5);
      expect(new Set(pick.map((c) => c.basePlayerId)).size).toBe(5);

      for (const card of pick) {
        expect(excludedBase.has(card.basePlayerId)).toBe(false);
        expect(excludedIds.has(card.id)).toBe(false);
        expect(card.tierCost).toBeLessThanOrEqual(10);
      }

      const lb = pick.filter((c) => getPrimaryFullbackSide(c) === 'LB').length;
      const rb = pick.filter((c) => getPrimaryFullbackSide(c) === 'RB').length;
      expect(lb).toBeGreaterThanOrEqual(2);
      expect(rb).toBeGreaterThanOrEqual(2);
      expect(lb + rb).toBe(5);

      if (lb === 3) threeLb += 1;
      if (rb === 3) threeRb += 1;
    }

    expect(threeLb).toBeGreaterThan(25);
    expect(threeRb).toBeGreaterThan(25);

    // Поддержка кодов LWB / RWB
    const wingbackPool = [
      makeFullback('lwb-1', ['LWB']),
      makeFullback('lwb-2', ['LWB']),
      makeFullback('lwb-3', ['LWB']),
      makeFullback('rwb-1', ['RWB']),
      makeFullback('rwb-2', ['RWB']),
      makeFullback('rwb-3', ['RWB']),
    ];
    const wbPick = generateFullbackTierPick(wingbackPool, { seed: 7 });
    expect(wbPick).toHaveLength(5);
    expect(wbPick.filter((c) => isLeftFullbackCard(c)).length).toBeGreaterThanOrEqual(2);
    expect(wbPick.filter((c) => isRightFullbackCard(c)).length).toBeGreaterThanOrEqual(2);
  });

  it('безопасно обрабатывает edge cases (меньше 2 свободных ЛЗ или ПЗ, узкий пул) без зависаний и дубликатов', () => {
    // Только 1 свободный ЛЗ и 6 ПЗ
    const scarceLbPool = [
      makeFullback('lb-only-1', ['LB']),
      makeFullback('rb-1', ['RB']),
      makeFullback('rb-2', ['RB']),
      makeFullback('rb-3', ['RB']),
      makeFullback('rb-4', ['RB']),
      makeFullback('rb-5', ['RB']),
      makeFullback('rb-6', ['RB']),
    ];
    const pick1 = generateFullbackTierPick(scarceLbPool, { seed: 101 });
    expect(pick1).toHaveLength(5);
    expect(new Set(pick1.map((c) => c.basePlayerId)).size).toBe(5);
    expect(pick1.filter((c) => isLeftFullbackCard(c)).length).toBe(1);
    expect(pick1.filter((c) => isRightFullbackCard(c)).length).toBe(4);

    // 0 свободных ПЗ и 6 ЛЗ
    const zeroRbPool = Array.from({ length: 6 }, (_, i) => makeFullback(`lb-${i}`, ['LB']));
    const pick2 = generateFullbackTierPick(zeroRbPool, { seed: 202 });
    expect(pick2).toHaveLength(5);
    expect(new Set(pick2.map((c) => c.basePlayerId)).size).toBe(5);
    expect(pick2.filter((c) => isLeftFullbackCard(c)).length).toBe(5);

    // Физически всего 3 крайних защитника в пуле
    const tinyPool = [
      makeFullback('t-lb-1', ['LB']),
      makeFullback('t-rb-1', ['RB']),
      makeFullback('t-rb-2', ['RB']),
    ];
    const pick3 = generateFullbackTierPick(tinyPool, { seed: 303 });
    expect(pick3).toHaveLength(3);
    expect(new Set(pick3.map((c) => c.basePlayerId)).size).toBe(3);
  });

  it('работает в ценовом режиме (PRICE), безопасно фоллбэчит на узком MOCK_CARDS и сохраняет гарант в облачном снапшоте', () => {
    const pricePack = generateDraftPack('4-2-1-3', { seed: 4242, tierCriteria: 'PRICE' }, realCards);
    const priceFbRound = pricePack.rounds[1]!;
    for (const tier of TIER_COSTS) {
      const tierCards = priceFbRound.cards.filter((c) => c.tierCost === tier);
      expect(tierCards).toHaveLength(5);
      expect(tierCards.filter((c) => isLeftFullbackCard(c)).length).toBeGreaterThanOrEqual(2);
      expect(tierCards.filter((c) => isRightFullbackCard(c)).length).toBeGreaterThanOrEqual(2);
    }

    // Минимальный MOCK_CARDS (< 12 уникальных ЛЗ) отрабатывает без зависаний и дубликатов
    const mockPack = generateDraftPack('4-2-1-3', { seed: 4242, tierCriteria: 'PRICE' }, MOCK_CARDS);
    expect(mockPack.rounds[1]!.cards).toHaveLength(30);
    expect(new Set(mockPack.rounds[1]!.cards.map((c) => c.basePlayerId)).size).toBe(30);

    // Проверяем облачный снапшот на активном раунде крайков (раунд 2, index 1)
    const realPack = generateDraftPack('4-2-1-3', { seed: 9999 }, realCards);
    const draftState = createInitialDraftState({
      settings: { formationId: '4-2-1-3', appMode: 'ONLINE', initialControlMode: 'PLAYERS' },
      pack: realPack,
      seed: 9999,
    });
    const round2State = { ...draftState, currentRoundIndex: 1 };
    const snap = buildPublicDraftSnapshot(round2State, { roomId: 'FBTEST01', stateVersion: 2, spectatorCount: 3 });

    expect(Buffer.byteLength(JSON.stringify(snap))).toBeLessThan(100_000);
    const snapFbCards = snap.draft!.rounds[1]!.cards;
    expect(snapFbCards).toHaveLength(30);
    for (const tier of TIER_COSTS) {
      const tierCards = snapFbCards.filter((c) => c.tierCost === tier);
      expect(tierCards).toHaveLength(5);
      expect(tierCards.filter((c) => getPrimaryFullbackSide(c) === 'LB').length).toBeGreaterThanOrEqual(2);
      expect(tierCards.filter((c) => getPrimaryFullbackSide(c) === 'RB').length).toBeGreaterThanOrEqual(2);
    }
  });
});
