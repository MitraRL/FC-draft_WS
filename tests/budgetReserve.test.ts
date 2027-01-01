import { describe, expect, it } from 'vitest';
import {
  MOCK_CARDS,
  ensureAffordableCardInOffer,
  generateDraftPack,
  generateFullbackTierPick,
} from '../shared/data/mockCards';
import {
  MIN_PICK_COST,
  applyDraftAction,
  createInitialDraftState,
  getCardPickability,
  getMaxAllowedPickCost,
  getRemainingPicksAfterCurrent,
} from '../shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, DraftState, Position, TierCost } from '../shared/types';

function makeTestCard(
  id: string,
  positions: Position[],
  tierCost: TierCost,
): DraftCard {
  return {
    id,
    basePlayerId: `base-${id}`,
    name: `Player ${id}`,
    ovr: 85,
    positions,
    clubId: 'c1',
    clubName: 'FC Test',
    leagueId: 'l1',
    leagueName: 'League',
    nationId: 'n1',
    nationName: 'France',
    cardType: 'STANDARD',
    tierCost,
    coinPrice: 20000,
    isTradeable: true,
    ggRating: 82,
  };
}

/** Создаёт состояние на фазе PICK последнего раунда (4-2-1-3: LW, ST, RW) с заданным числом пустых слотов и бюджетом */
function buildPickStateForRed(remainingEmptySlots: number, budget: number): DraftState {
  const pack = generateDraftPack('4-2-1-3', { seed: 2027, tierCriteria: 'PRICE' }, MOCK_CARDS);
  const baseState = createInitialDraftState({
    settings: {
      formationId: '4-2-1-3',
      appMode: 'ONLINE',
      initialControlMode: 'PLAYERS',
      startingBudget: 100,
      roundIntroMs: 0,
    },
    pack,
    seed: 2027,
  });

  // 4-2-1-3: слоты 0..7 из раундов 1..3, слоты 8..10 (LW, ST, RW) из раунда 4 (index 3)
  const redSlots = { ...baseState.players.RED.slots };
  const slotIds = baseState.players.RED.formation.slots.map((s) => s.slotId);
  const filledCount = Math.max(0, slotIds.length - remainingEmptySlots);

  for (let i = 0; i < slotIds.length; i += 1) {
    const slotId = slotIds[i]!;
    const slotPos = baseState.players.RED.formation.slots[i]!.position;
    redSlots[slotId] = i < filledCount ? makeTestCard(`filled-${slotId}`, [slotPos], 1) : null;
  }

  const testCards: DraftCard[] = [
    makeTestCard('pick-cost-5', ['ST'], 5),
    // Кастомная проверка цены 4 (через приведение типа TierCost, чтобы проверить строгую границу > 3)
    makeTestCard('pick-cost-4', ['ST'], 4 as unknown as TierCost),
    makeTestCard('pick-cost-3', ['ST'], 3),
    makeTestCard('pick-cost-2', ['ST'], 2 as unknown as TierCost),
    makeTestCard('pick-cost-1', ['ST'], 1),
  ];

  const rounds = baseState.rounds.map((r, idx) =>
    idx === 3 ? { ...r, cards: [...testCards, ...r.cards.slice(5)] } : r,
  );
  const pickStep = rounds[3]!.turnTape.find((s) => s.type === 'PICK' && s.side === 'RED')!;

  return {
    ...baseState,
    rounds,
    currentRoundIndex: 3,
    currentStepIndex: pickStep.stepIndex,
    currentTurn: pickStep,
    players: {
      ...baseState.players,
      RED: {
        ...baseState.players.RED,
        budget,
        slots: redSlots,
      },
    },
  };
}

describe('Защита бюджета и минимальный резерв на пики (getMaxAllowedPickCost)', () => {
  it('при балансе 5 и 3 оставшихся пиках (включая текущий) разрешает максимум 3 балла и отклоняет 4 и 5', () => {
    expect(MIN_PICK_COST).toBe(1);
    const state = buildPickStateForRed(3, 5);

    expect(getRemainingPicksAfterCurrent(state, 'RED')).toBe(2);
    expect(getMaxAllowedPickCost(state, 'RED')).toBe(3);

    // Карта за 5 баллов (оставила бы 0 на 2 будущих пика) — строго отклонена
    const pick5 = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: 'pick-cost-5' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(pick5.ok).toBe(false);
    if (!pick5.ok) {
      expect(pick5.error).toBe('OUT_OF_BUDGET');
      expect(pick5.message).toContain('Макс. цена сейчас: 3');
    }

    // Карта за 4 балла (оставила бы 1 на 2 будущих пика) — строго отклонена
    const pick4 = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: 'pick-cost-4' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(pick4.ok).toBe(false);
    if (!pick4.ok) {
      expect(pick4.error).toBe('OUT_OF_BUDGET');
    }

    // Карта за 3 балла — разрешена, после пика остаётся 2 балла на 2 оставшихся пика
    const pick3 = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: 'pick-cost-3' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(pick3.ok).toBe(true);
    if (pick3.ok) {
      expect(pick3.state.players.RED.budget).toBe(2);
      expect(getRemainingPicksAfterCurrent(pick3.state, 'RED')).toBe(1);
      expect(getMaxAllowedPickCost(pick3.state, 'RED')).toBe(1);
    }
  });

  it('на предпоследнем пике нельзя потратить баланс в 0 — должен остаться минимум 1 балл', () => {
    // 2 оставшихся пика (предпоследний ход), баланс 3 -> макс. цена 2 (карту за 3 взять нельзя!)
    const state = buildPickStateForRed(2, 3);
    expect(getRemainingPicksAfterCurrent(state, 'RED')).toBe(1);
    expect(getMaxAllowedPickCost(state, 'RED')).toBe(2);

    expect(getCardPickability(state, 'pick-cost-3')).toMatchObject({
      allowed: false,
      reason: 'OUT_OF_BUDGET',
    });

    const denied = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: 'pick-cost-3' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(denied.ok).toBe(false);

    // Карта за 2 балла разрешена — на финальный ход остаётся ровно 1 балл
    const allowed = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: 'pick-cost-2' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.state.players.RED.budget).toBe(1);
      expect(getRemainingPicksAfterCurrent(allowed.state, 'RED')).toBe(0);
      expect(getMaxAllowedPickCost(allowed.state, 'RED')).toBe(1);
    }
  });

  it('на последнем пике (remainingPicksAfterCurrent === 0) разрешено потратить остаток баланса в 0', () => {
    const state3 = buildPickStateForRed(1, 3);
    expect(getRemainingPicksAfterCurrent(state3, 'RED')).toBe(0);
    expect(getMaxAllowedPickCost(state3, 'RED')).toBe(3);

    const finalPick3 = applyDraftAction(
      state3,
      { type: 'PICK_CARD', cardId: 'pick-cost-3' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(finalPick3.ok).toBe(true);
    if (finalPick3.ok) {
      expect(finalPick3.state.players.RED.budget).toBe(0);
    }

    // И при балансе 1 на финальном ходе карта за 1 балл тратит баланс ровно в 0
    const state1 = buildPickStateForRed(1, 1);
    expect(getMaxAllowedPickCost(state1, 'RED')).toBe(1);
    const finalPick1 = applyDraftAction(
      state1,
      { type: 'PICK_CARD', cardId: 'pick-cost-1' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(finalPick1.ok).toBe(true);
    if (finalPick1.ok) {
      expect(finalPick1.state.players.RED.budget).toBe(0);
    }
  });

  it('генератор раздачи при maxAllowedCost === 1 гарантированно выдаёт минимум 1 карту за 1 балл (защита от софтлока)', () => {
    const expensiveOnlyPool: DraftCard[] = [
      makeTestCard('lb-15', ['LB'], 15),
      makeTestCard('lb-12', ['LB'], 12),
      makeTestCard('lb-10', ['LB'], 10),
      makeTestCard('rb-15', ['RB'], 15),
      makeTestCard('rb-12', ['RB'], 12),
      makeTestCard('rb-5', ['RB'], 5),
    ];

    // 1. В пуле есть 1-балльная карта -> генератор подтягивает именно её
    const poolWithOnePt: DraftCard[] = [
      ...expensiveOnlyPool,
      makeTestCard('rb-1pt', ['RB'], 1),
    ];
    const offer1 = generateFullbackTierPick(poolWithOnePt, {
      seed: 123,
      maxAllowedCost: 1,
    });
    expect(offer1).toHaveLength(5);
    expect(offer1.some((c) => c.tierCost <= 1)).toBe(true);
    expect(new Set(offer1.map((c) => c.basePlayerId)).size).toBe(5);

    // 2. Даже если в пуле физически не осталось карт за 1 балл -> защита от софтлока гарантирует карту за 1 PT
    const offer2 = ensureAffordableCardInOffer(expensiveOnlyPool.slice(0, 5), expensiveOnlyPool, 1);
    expect(offer2).toHaveLength(5);
    expect(offer2.some((c) => c.tierCost <= 1)).toBe(true);

    // 3. В полном раунде generateDraftPack всегда есть доступные карты за 1 PT
    const pack = generateDraftPack('4-2-1-3', { seed: 77 }, MOCK_CARDS);
    for (const round of pack.rounds) {
      expect(round.cards.filter((c) => c.tierCost === 1).length).toBeGreaterThanOrEqual(5);
    }
  });

  it('сохраняет идентичный расчёт резерва на клиенте и у наблюдателей через компактный publicSnapshot без лишних полей', () => {
    const state = buildPickStateForRed(3, 5);
    const snap = buildPublicDraftSnapshot(state, { roomId: 'RESRV001', stateVersion: 5, spectatorCount: 4 });
    const hydrated = hydratePublicSnapshotToRoomSnapshot(snap);

    expect(hydrated.draft).not.toBeNull();
    expect(getMaxAllowedPickCost(hydrated.draft!, 'RED')).toBe(3);
    expect(getRemainingPicksAfterCurrent(hydrated.draft!, 'RED')).toBe(2);
    expect(getCardPickability(hydrated.draft!, 'pick-cost-5')).toMatchObject({
      allowed: false,
      reason: 'OUT_OF_BUDGET',
    });
    expect(getCardPickability(hydrated.draft!, 'pick-cost-3').allowed).toBe(true);
  });
});
