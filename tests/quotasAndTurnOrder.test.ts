import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { generateDraftPack } from '../shared/data/mockCards';
import {
  applyDraftAction,
  buildRoundTurnTape,
  createInitialDraftState,
  getMaxAllowedPickCost,
} from '../shared/engine/draftEngine';
import { buildLeagueFilterFromPreset, matchesLeagueFilter } from '../shared/engine/leagueFilter';
import { FORMATIONS } from '../shared/formations';
import { getCardEffectiveGgr } from '../shared/engine/positionalGgr';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import {
  TIER_COSTS,
  type DraftCard,
  type FormationId,
  type PlayerSide,
  type Position,
  type TurnStep,
} from '../shared/types';
import { EventTape } from '../src/components/EventTape';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

/** Форматирует шаг turnTape как 'A:BAN' | 'B:PICK' относительно стартовой стороны раунда A */
function formatTurnSequence(steps: readonly TurnStep[], firstSide: PlayerSide): string[] {
  return steps.map((step) => `${step.side === firstSide ? 'A' : 'B'}:${step.type}`);
}

/** Считает количество назначенных ролей (`effectiveGgrPosition`) в 5-карточном тире */
function countRoles(cards: readonly DraftCard[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const card of cards) {
    const role = card.effectiveGgrPosition ?? card.positions[0]!;
    counts[role] = (counts[role] ?? 0) + 1;
  }
  return counts;
}

/** Проверяет общие инварианты 30-карточного раунда: уникальность, позиционный GGR, группировка и монотонность */
function assertRoundInvariants(
  roundCards: readonly DraftCard[],
  expectedRoleOrder?: readonly Position[],
  requireCrossRoleGlobalMonotonicity = true,
): void {
  expect(roundCards).toHaveLength(30);
  expect(new Set(roundCards.map((c) => c.id)).size).toBe(30);
  expect(new Set(roundCards.map((c) => c.basePlayerId)).size).toBe(30);

  const scoreOf = (c: DraftCard) => c.effectiveGgr ?? c.ggRating ?? -1;

  for (let ti = 0; ti < TIER_COSTS.length; ti += 1) {
    const tier = TIER_COSTS[ti]!;
    const tierCards = roundCards.filter((c) => c.tierCost === tier);
    expect(tierCards).toHaveLength(5);

    // 1. Строгое соответствие квоте и позиционному GGR
    for (const card of tierCards) {
      const role = card.effectiveGgrPosition;
      expect(role).toBeDefined();
      expect(card.positions).toContain(role);
      expect(card.effectiveGgr).toBe(getCardEffectiveGgr(card, [role!]));
    }

    // 2. Единообразная группировка по ролям (и убывание позиционного GG внутри каждой роли)
    const seenRoles: Position[] = [];
    let prevRole: Position | null = null;
    let prevScore = Infinity;
    for (const card of tierCards) {
      const role = card.effectiveGgrPosition!;
      if (role !== prevRole) {
        expect(seenRoles).not.toContain(role);
        seenRoles.push(role);
        prevRole = role;
        prevScore = scoreOf(card);
      } else {
        expect(scoreOf(card)).toBeLessThanOrEqual(prevScore);
        prevScore = scoreOf(card);
      }
    }

    if (expectedRoleOrder) {
      const orderIndices = seenRoles.map((r) => expectedRoleOrder.indexOf(r));
      expect(orderIndices.every((idx) => idx >= 0)).toBe(true);
      expect(orderIndices).toEqual([...orderIndices].sort((a, b) => a - b));
    }

    // 3. Межтировая монотонность позиционного GG:
    // - внутри каждой роли min(Tier i, role) >= max(Tier i+1, role) выполняется ВСЕГДА;
    // - в полной базе выполняется и глобальная межролевая монотонность min(Tier i) >= max(Tier i+1).
    if (ti < TIER_COSTS.length - 1) {
      const nextTierCards = roundCards.filter((c) => c.tierCost === TIER_COSTS[ti + 1]);
      if (requireCrossRoleGlobalMonotonicity) {
        expect(Math.min(...tierCards.map(scoreOf))).toBeGreaterThanOrEqual(
          Math.max(...nextTierCards.map(scoreOf)),
        );
      }
      for (const role of seenRoles) {
        const curRoleScores = tierCards
          .filter((c) => c.effectiveGgrPosition === role)
          .map(scoreOf);
        const nextRoleScores = nextTierCards
          .filter((c) => c.effectiveGgrPosition === role)
          .map(scoreOf);
        if (curRoleScores.length > 0 && nextRoleScores.length > 0) {
          expect(Math.min(...curRoleScores)).toBeGreaterThanOrEqual(Math.max(...nextRoleScores));
        }
      }
    }
  }
}

describe('Новые позиционные квоты 5-карточных рядов для 4-3-3 (4), 4-2-1-3, 3-5-2 и 4-2-3-1', () => {
  const pools = [
    { label: 'полная база FC 27', filters: {}, strictGlobalMono: true },
    {
      label: 'пресет top5_men_icons',
      filters: { leagueFilter: buildLeagueFilterFromPreset('top5_men_icons', realCards) },
      strictGlobalMono: false,
    },
  ];

  for (const { label, filters, strictGlobalMono } of pools) {
    it(`4-3-3 (4) [${label}]: Р1 2 GK + 3 CB, Р2 2 LB + 2 RB + 1, Р3 2 CAM + 3 CM, Р4 2 ST + 1 LW + 1 RW + 1 LW/RW`, () => {
      let extraLw = 0;
      let extraRw = 0;

      for (let run = 0; run < 12; run += 1) {
        const pack = generateDraftPack('4-3-3 (4)', { ...filters, seed: 43300 + run }, realCards);
        expect(pack.rounds).toHaveLength(4);

        // Р1: GK + 2 CB -> 2 GK (слева) + 3 CB в каждом ряду
        const r1 = pack.rounds[0]!;
        assertRoundInvariants(r1.cards, ['GK', 'CB'], strictGlobalMono);
        for (const tier of TIER_COSTS) {
          const tc = r1.cards.filter((c) => c.tierCost === tier);
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'GK')).toBe(true);
          expect(tc.slice(2).every((c) => c.effectiveGgrPosition === 'CB')).toBe(true);
        }

        // Р2: LB + RB -> 2 LB + 2 RB + 1 random
        const r2 = pack.rounds[1]!;
        assertRoundInvariants(r2.cards, ['LB', 'RB']);
        for (const tier of TIER_COSTS) {
          const roles = countRoles(r2.cards.filter((c) => c.tierCost === tier));
          expect(roles.LB ?? 0).toBeGreaterThanOrEqual(2);
          expect(roles.RB ?? 0).toBeGreaterThanOrEqual(2);
          expect((roles.LB ?? 0) + (roles.RB ?? 0)).toBe(5);
        }

        // Р3: 2 CM + CAM -> строго 2 CAM + 3 CM в каждом ряду
        const r3 = pack.rounds[2]!;
        assertRoundInvariants(r3.cards, ['CAM', 'CM']);
        for (const tier of TIER_COSTS) {
          const tc = r3.cards.filter((c) => c.tierCost === tier);
          expect(countRoles(tc)).toEqual({ CAM: 2, CM: 3 });
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'CAM')).toBe(true);
          expect(tc.slice(2).every((c) => c.effectiveGgrPosition === 'CM')).toBe(true);
        }

        // Р4: LW + ST + RW -> строго 2 ST + 1 LW + 1 RW + 1 random (LW/RW) в каждом ряду
        const r4 = pack.rounds[3]!;
        assertRoundInvariants(r4.cards, ['ST', 'LW', 'RW']);
        for (const tier of TIER_COSTS) {
          const tc = r4.cards.filter((c) => c.tierCost === tier);
          const roles = countRoles(tc);
          expect(roles.ST).toBe(2);
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'ST')).toBe(true);
          expect(roles.LW ?? 0).toBeGreaterThanOrEqual(1);
          expect(roles.RW ?? 0).toBeGreaterThanOrEqual(1);
          expect((roles.LW ?? 0) + (roles.RW ?? 0)).toBe(3);
          if (roles.LW === 2) extraLw += 1;
          if (roles.RW === 2) extraRw += 1;
        }
      }

      expect(extraLw).toBeGreaterThan(10);
      expect(extraRw).toBeGreaterThan(10);
    }, 20_000);

    it(`4-2-1-3 [${label}]: Р1 2 GK + 3 CB, Р2 2 LB + 2 RB + 1, Р3 2 CAM + 3 CDM, Р4 2 ST + 1 LW + 1 RW + 1 LW/RW`, () => {
      for (let run = 0; run < 8; run += 1) {
        const pack = generateDraftPack('4-2-1-3', { ...filters, seed: 42130 + run }, realCards);
        expect(pack.rounds).toHaveLength(4);

        const r1 = pack.rounds[0]!;
        assertRoundInvariants(r1.cards, ['GK', 'CB'], strictGlobalMono);
        for (const tier of TIER_COSTS) {
          const tc = r1.cards.filter((c) => c.tierCost === tier);
          expect(countRoles(tc)).toEqual({ GK: 2, CB: 3 });
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'GK')).toBe(true);
        }

        const r2 = pack.rounds[1]!;
        assertRoundInvariants(r2.cards, ['LB', 'RB']);
        for (const tier of TIER_COSTS) {
          const roles = countRoles(r2.cards.filter((c) => c.tierCost === tier));
          expect(roles.LB ?? 0).toBeGreaterThanOrEqual(2);
          expect(roles.RB ?? 0).toBeGreaterThanOrEqual(2);
          expect((roles.LB ?? 0) + (roles.RB ?? 0)).toBe(5);
        }

        // Р3: строго 2 CAM + 3 CDM
        const r3 = pack.rounds[2]!;
        assertRoundInvariants(r3.cards, ['CAM', 'CDM']);
        for (const tier of TIER_COSTS) {
          const tc = r3.cards.filter((c) => c.tierCost === tier);
          expect(countRoles(tc)).toEqual({ CAM: 2, CDM: 3 });
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'CAM')).toBe(true);
          expect(tc.slice(2).every((c) => c.effectiveGgrPosition === 'CDM')).toBe(true);
        }

        // Р4: строго 2 ST + 1 LW + 1 RW + 1 random (LW/RW)
        const r4 = pack.rounds[3]!;
        assertRoundInvariants(r4.cards, ['ST', 'LW', 'RW']);
        for (const tier of TIER_COSTS) {
          const tc = r4.cards.filter((c) => c.tierCost === tier);
          const roles = countRoles(tc);
          expect(roles.ST).toBe(2);
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'ST')).toBe(true);
          expect(roles.LW ?? 0).toBeGreaterThanOrEqual(1);
          expect(roles.RW ?? 0).toBeGreaterThanOrEqual(1);
          expect((roles.LW ?? 0) + (roles.RW ?? 0)).toBe(3);
        }
      }
    });

    it(`3-5-2 [${label}]: Р1 (GK+3CB) 2 GK + 3 CB, Р2 2 LM + 2 RM + 1, Р3 3 CDM + 2 CAM, Р4 5 ST`, () => {
      for (let run = 0; run < 8; run += 1) {
        const pack = generateDraftPack('3-5-2', { ...filters, seed: 35200 + run }, realCards);
        expect(pack.rounds).toHaveLength(4);
        expect(pack.rounds[0]!.positions).toEqual(['GK', 'CB', 'CB', 'CB']);
        expect(pack.rounds[1]!.positions).toEqual(['LM', 'RM']);
        expect(pack.rounds[2]!.positions).toEqual(['CDM', 'CDM', 'CAM']);
        expect(pack.rounds[3]!.positions).toEqual(['ST', 'ST']);

        // Р1: строго 2 GK (слева) + 3 CB
        const r1 = pack.rounds[0]!;
        assertRoundInvariants(r1.cards, ['GK', 'CB'], strictGlobalMono);
        for (const tier of TIER_COSTS) {
          const tc = r1.cards.filter((c) => c.tierCost === tier);
          expect(countRoles(tc)).toEqual({ GK: 2, CB: 3 });
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'GK')).toBe(true);
          expect(tc.slice(2).every((c) => c.effectiveGgrPosition === 'CB')).toBe(true);
        }

        // Р2: строго 2 LM + 2 RM + 1 random (LM/RM)
        const r2 = pack.rounds[1]!;
        assertRoundInvariants(r2.cards, ['LM', 'RM']);
        for (const tier of TIER_COSTS) {
          const roles = countRoles(r2.cards.filter((c) => c.tierCost === tier));
          expect(roles.LM ?? 0).toBeGreaterThanOrEqual(2);
          expect(roles.RM ?? 0).toBeGreaterThanOrEqual(2);
          expect((roles.LM ?? 0) + (roles.RM ?? 0)).toBe(5);
        }

        // Р3: строго 3 CDM + 2 CAM
        const r3 = pack.rounds[2]!;
        assertRoundInvariants(r3.cards, ['CDM', 'CAM']);
        for (const tier of TIER_COSTS) {
          const tc = r3.cards.filter((c) => c.tierCost === tier);
          expect(countRoles(tc)).toEqual({ CDM: 3, CAM: 2 });
          expect(tc.slice(0, 3).every((c) => c.effectiveGgrPosition === 'CDM')).toBe(true);
          expect(tc.slice(3).every((c) => c.effectiveGgrPosition === 'CAM')).toBe(true);
        }

        // Р4: 5 ST
        const r4 = pack.rounds[3]!;
        assertRoundInvariants(r4.cards, ['ST']);
        for (const tier of TIER_COSTS) {
          expect(countRoles(r4.cards.filter((c) => c.tierCost === tier))).toEqual({ ST: 5 });
        }
      }
    });

    it(`4-2-3-1 [${label}]: Р1 2 GK + 3 CB, Р2 2 LB + 2 RB + 1, Р3 3 CDM + 2 CAM, Р4 2 ST + 1 LM + 1 RM + 1 LM/RM`, () => {
      let extraLm = 0;
      let extraRm = 0;

      for (let run = 0; run < 12; run += 1) {
        const pack = generateDraftPack('4-2-3-1', { ...filters, seed: 42310 + run }, realCards);
        expect(pack.rounds).toHaveLength(4);
        expect(pack.rounds[0]!.positions).toEqual(['GK', 'CB', 'CB']);
        expect(pack.rounds[1]!.positions).toEqual(['LB', 'RB']);
        expect(pack.rounds[2]!.positions).toEqual(['CDM', 'CDM', 'CAM']);
        expect(pack.rounds[3]!.positions).toEqual(['LM', 'ST', 'RM']);

        const r1 = pack.rounds[0]!;
        assertRoundInvariants(r1.cards, ['GK', 'CB'], strictGlobalMono);
        for (const tier of TIER_COSTS) {
          const tc = r1.cards.filter((c) => c.tierCost === tier);
          expect(countRoles(tc)).toEqual({ GK: 2, CB: 3 });
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'GK')).toBe(true);
        }

        const r2 = pack.rounds[1]!;
        assertRoundInvariants(r2.cards, ['LB', 'RB']);
        for (const tier of TIER_COSTS) {
          const roles = countRoles(r2.cards.filter((c) => c.tierCost === tier));
          expect(roles.LB ?? 0).toBeGreaterThanOrEqual(2);
          expect(roles.RB ?? 0).toBeGreaterThanOrEqual(2);
          expect((roles.LB ?? 0) + (roles.RB ?? 0)).toBe(5);
        }

        // Р3: строго 3 CDM + 2 CAM
        const r3 = pack.rounds[2]!;
        assertRoundInvariants(r3.cards, ['CDM', 'CAM']);
        for (const tier of TIER_COSTS) {
          const tc = r3.cards.filter((c) => c.tierCost === tier);
          expect(countRoles(tc)).toEqual({ CDM: 3, CAM: 2 });
          expect(tc.slice(0, 3).every((c) => c.effectiveGgrPosition === 'CDM')).toBe(true);
          expect(tc.slice(3).every((c) => c.effectiveGgrPosition === 'CAM')).toBe(true);
        }

        // Р4: строго 2 ST + 1 LM + 1 RM + 1 random (LM/RM)
        const r4 = pack.rounds[3]!;
        assertRoundInvariants(r4.cards, ['ST', 'LM', 'RM']);
        for (const tier of TIER_COSTS) {
          const tc = r4.cards.filter((c) => c.tierCost === tier);
          const roles = countRoles(tc);
          expect(roles.ST).toBe(2);
          expect(tc.slice(0, 2).every((c) => c.effectiveGgrPosition === 'ST')).toBe(true);
          expect(roles.LM ?? 0).toBeGreaterThanOrEqual(1);
          expect(roles.RM ?? 0).toBeGreaterThanOrEqual(1);
          expect((roles.LM ?? 0) + (roles.RM ?? 0)).toBe(3);
          if (roles.LM === 2) extraLm += 1;
          if (roles.RM === 2) extraRm += 1;
        }
      }

      expect(extraLm).toBeGreaterThan(10);
      expect(extraRm).toBeGreaterThan(10);
    }, 20_000);
  }

  it('безопасный фоллбэк на узком фильтре (только 1 лига без Кумиров): без падений, пустых слотов, дубликатов и утечек чужих лиг', () => {
    const singleLeagueFilter = {
      mode: 'custom' as const,
      presetId: 'custom' as const,
      selectedLeagueIds: [13], // Только Premier League, без Кумиров
      includeIcons: false,
    };

    const formations: FormationId[] = ['4-3-3 (4)', '4-2-1-3', '3-5-2', '4-2-3-1'];
    for (const formationId of formations) {
      const pack = generateDraftPack(
        formationId,
        { leagueFilter: singleLeagueFilter, seed: 9911 },
        realCards,
      );
      expect(pack.rounds).toHaveLength(FORMATIONS[formationId].rounds.length);
      for (const round of pack.rounds) {
        expect(round.cards).toHaveLength(30);
        expect(new Set(round.cards.map((c) => c.id)).size).toBe(30);
        expect(new Set(round.cards.map((c) => c.basePlayerId)).size).toBe(30);
        for (const tier of TIER_COSTS) {
          expect(round.cards.filter((c) => c.tierCost === tier)).toHaveLength(5);
        }
        // Ни одна карта из запрещённых лиг не утекла в раунд
        for (const card of round.cards) {
          expect(matchesLeagueFilter(card, singleLeagueFilter)).toBe(true);
        }
      }
    }
  });
});

describe('Новая система пиков и банов (turnOrder) для 2 / 3 / 4 пиков', () => {
  const EXPECTED_2_PICKS = [
    'A:BAN',
    'B:BAN',
    'A:BAN',
    'B:BAN',
    'B:PICK',
    'A:PICK',
    'B:BAN',
    'A:BAN',
    'A:PICK',
    'B:PICK',
  ];

  const EXPECTED_3_PICKS = [
    'A:BAN',
    'B:BAN',
    'A:BAN',
    'B:BAN',
    'B:PICK',
    'A:PICK',
    'B:BAN',
    'A:BAN',
    'A:PICK',
    'B:PICK',
    'A:PICK',
    'B:PICK',
  ];

  const EXPECTED_4_PICKS = [
    'A:BAN',
    'B:BAN',
    'A:BAN',
    'B:BAN',
    'B:PICK',
    'A:PICK',
    'B:BAN',
    'A:BAN',
    'A:PICK',
    'B:PICK',
    'A:PICK',
    'B:PICK',
    'A:PICK',
    'B:PICK',
  ];

  it('строит точный пошаговый массив turnOrder для 2 (10 ходов), 3 (12 ходов) и 4 (14 ходов) пиков при A=RED и A=BLUE', () => {
    for (const firstSide of ['RED', 'BLUE'] as const) {
      const secondSide: PlayerSide = firstSide === 'RED' ? 'BLUE' : 'RED';

      const tape2 = buildRoundTurnTape(1, { slotIds: ['LB', 'RB'] }, firstSide);
      expect(tape2).toHaveLength(10);
      expect(formatTurnSequence(tape2, firstSide)).toEqual(EXPECTED_2_PICKS);
      expect(tape2[4]).toMatchObject({ side: secondSide, type: 'PICK', phase: 'PICK_PHASE_1' });
      expect(tape2[5]).toMatchObject({ side: firstSide, type: 'PICK', phase: 'PICK_PHASE_1' });
      expect(tape2[6]).toMatchObject({ side: secondSide, type: 'BAN', phase: 'BAN_PHASE_2' });
      expect(tape2[7]).toMatchObject({ side: firstSide, type: 'BAN', phase: 'BAN_PHASE_2' });
      expect(tape2[8]).toMatchObject({ side: firstSide, type: 'PICK', phase: 'PICK_PHASE_2' });
      expect(tape2[9]).toMatchObject({ side: secondSide, type: 'PICK', phase: 'PICK_PHASE_2' });

      const tape3 = buildRoundTurnTape(
        0,
        { slotIds: ['GK', 'CB_1', 'CB_2'], requireGkFirstPick: true },
        firstSide,
      );
      expect(tape3).toHaveLength(12);
      expect(formatTurnSequence(tape3, firstSide)).toEqual(EXPECTED_3_PICKS);
      expect(tape3[4]).toMatchObject({ side: secondSide, type: 'PICK', requiredPosition: 'GK' });
      expect(tape3[5]).toMatchObject({ side: firstSide, type: 'PICK', requiredPosition: 'GK' });

      const tape4 = buildRoundTurnTape(
        0,
        { slotIds: ['GK', 'CB_1', 'CB_2', 'CB_3'], requireGkFirstPick: true },
        firstSide,
      );
      expect(tape4).toHaveLength(14);
      expect(formatTurnSequence(tape4, firstSide)).toEqual(EXPECTED_4_PICKS);
      expect(tape4[4]).toMatchObject({ side: secondSide, type: 'PICK', requiredPosition: 'GK' });
      expect(tape4[5]).toMatchObject({ side: firstSide, type: 'PICK', requiredPosition: 'GK' });

      // В каждом типе раунда ровно по 3 бана на сторону
      for (const tape of [tape2, tape3, tape4]) {
        const bansA = tape.filter((s) => s.type === 'BAN' && s.side === firstSide);
        const bansB = tape.filter((s) => s.type === 'BAN' && s.side === secondSide);
        expect(bansA).toHaveLength(3);
        expect(bansB).toHaveLength(3);
      }
    }
  });

  it('проводит полный 14-ходовый Раунд 1 в 3-5-2 (GK+3CB) с 3 банами/сторону, резервом бюджета, Undo/Redo, EventTape и publicSnapshot < 50 КБ', () => {
    let state = createInitialDraftState({
      settings: {
        formationId: '3-5-2',
        startingBudget: 100,
        firstTurnSide: 'RED',
        initialControlMode: 'PLAYERS',
        roundIntroMs: 0,
      },
      sourceCards: realCards,
      seed: 35214,
    });

    const r1 = state.rounds[0]!;
    expect(r1.turnTape).toHaveLength(14);
    expect(formatTurnSequence(r1.turnTape, 'RED')).toEqual(EXPECTED_4_PICKS);

    // EventTape с 14 шагами рендерится без ошибок и выводит ровно 14 плиток
    const tapeHtml = renderToStaticMarkup(
      React.createElement(EventTape, {
        steps: r1.turnTape,
        currentStepIndex: 4,
        isDraftFinished: false,
        orientation: 'horizontal',
      }),
    );
    expect((tapeHtml.match(/Шаг \d+:/g) ?? []).length).toBe(14);

    // Проходим все 14 ходов Раунда 1
    for (let stepIdx = 0; stepIdx < 14; stepIdx += 1) {
      const turn = state.currentTurn!;
      expect(turn.stepIndex).toBe(stepIdx);
      const actor = { isHost: turn.side === 'RED', actorSide: turn.side };
      const available = state.rounds[0]!.cards.filter(
        (c) =>
          !state.rounds[0]!.bannedCardIds.includes(c.id) &&
          !state.rounds[0]!.pickedCardIds[c.id],
      );

      if (turn.type === 'BAN') {
        // Баним CB из дорогих тиров, чтобы GK не закончились
        const target = available.find((c) => !c.positions.includes('GK'))!;
        const res = applyDraftAction(state, { type: 'BAN_CARD', cardId: target.id }, actor);
        expect(res.ok).toBe(true);
        state = res.state;
      } else {
        const maxCost = getMaxAllowedPickCost(state, turn.side);
        const target = turn.requiredPosition === 'GK'
          ? available.find((c) => c.positions.includes('GK') && c.tierCost <= maxCost)!
          : available.find((c) => c.positions.includes('CB') && !c.positions.includes('GK') && c.tierCost <= maxCost)!;
        const res = applyDraftAction(state, { type: 'PICK_CARD', cardId: target.id }, actor);
        expect(res.ok).toBe(true);
        state = res.state;
      }
    }

    // После 14 ходов Р1 завершён: у каждой стороны GK + 3 CB (4 карты), ровно 6 банов (3+3), стартовал Р2 (LM+RM, 10 ходов)
    expect(state.currentRoundIndex).toBe(1);
    expect(state.rounds[0]!.bannedCardIds).toHaveLength(6);
    expect(Object.values(state.players.RED.slots).filter(Boolean)).toHaveLength(4);
    expect(Object.values(state.players.BLUE.slots).filter(Boolean)).toHaveLength(4);
    expect(state.rounds[1]!.turnTape).toHaveLength(10);
    // При ALTERNATING второй раунд начинает BLUE (A=BLUE, B=RED)
    expect(formatTurnSequence(state.rounds[1]!.turnTape, 'BLUE')).toEqual(EXPECTED_2_PICKS);

    // Проверяем UNDO -> возврат на последний ход Р1 (шаг 13, B:PICK = BLUE) и REDO -> обратно в Р2
    const undoRes = applyDraftAction(state, { type: 'UNDO' }, { isHost: true });
    expect(undoRes.ok).toBe(true);
    expect(undoRes.state.currentRoundIndex).toBe(0);
    expect(undoRes.state.currentTurn).toMatchObject({ stepIndex: 13, side: 'BLUE', type: 'PICK' });

    const redoRes = applyDraftAction(undoRes.state, { type: 'REDO' }, { isHost: true });
    expect(redoRes.ok).toBe(true);
    expect(redoRes.state.currentRoundIndex).toBe(1);

    // Проверяем компактность publicSnapshot (< 50 КБ) для 3-5-2 и 4-2-3-1
    for (const formationId of ['3-5-2', '4-2-3-1'] as const) {
      const s = formationId === '3-5-2'
        ? state
        : createInitialDraftState({
            settings: { formationId, startingBudget: 100, firstTurnSide: 'RED' },
            sourceCards: realCards,
            seed: 423199,
          });
      const snap = buildPublicDraftSnapshot(s, {
        roomId: 'QUOTA001',
        stateVersion: 15,
        spectatorCount: 2,
      });
      const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
      expect(bytes).toBeLessThan(50_000);
      const hydrated = hydratePublicSnapshotToRoomSnapshot(snap);
      expect(hydrated.draft?.rounds[hydrated.draft.currentRoundIndex]!.turnTape).toEqual(
        s.rounds[s.currentRoundIndex]!.turnTape,
      );
    }
  });
});
