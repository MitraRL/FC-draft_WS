import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { authorizeCloudPlayerAction } from '../shared/cloudRealtime';
import { generateDraftPack } from '../shared/data/mockCards';
import { applyDraftAction, getCardPickability, resolvePickAccess, createInitialDraftState } from '../shared/engine/draftEngine';
import { buildPublicDraftSnapshot, hydratePublicSnapshotToRoomSnapshot } from '../shared/publicSnapshot';
import type { DraftCard, DraftState } from '../shared/types';

const cards: DraftCard[] = JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')).cards;
const host = { isHost: true, actorSide: 'RED' as const };
const blue = { isHost: false, actorSide: 'BLUE' as const };

function lastRound(): DraftState {
  const pack = generateDraftPack('3-5-2', { seed: 777 }, cards);
  let state = createInitialDraftState({
    settings: { formationId: '3-5-2', appMode: 'ONLINE', initialControlMode: 'PLAYERS',
      firstTurnSide: 'RED', roundStarterRule: 'ALTERNATE', startingBudget: 100, roundIntroMs: 0 },
    pack, seed: 777,
  });
  while (state.currentRoundIndex < 3 || state.currentStepIndex < 9) {
    const turn = state.currentTurn!;
    const round = state.rounds[state.currentRoundIndex]!;
    const picking = turn.type === 'PICK';
    const candidates = picking && state.currentRoundIndex < 3 ? [...round.cards].reverse() : round.cards;
    const card = candidates.find(c => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id] &&
      (state.currentRoundIndex !== 3 || c.tierCost === 1 || state.currentStepIndex >= 5) &&
      (!picking || getCardPickability(state, c.id).allowed))!;
    const result = applyDraftAction(state, picking
      ? { type: 'PICK_CARD', cardId: card.id, slotId: getCardPickability(state, card.id).candidateSlots![0]!.slotId }
      : { type: 'BAN_CARD', cardId: card.id }, { isHost: turn.side === 'RED', actorSide: turn.side });
    if (!result.ok) throw new Error(result.message);
    state = result.state;
  }
  expect(state.currentTurn).toMatchObject({ type: 'PICK', side: 'RED' });
  expect(state.rounds[3]!.positions).toEqual(['ST', 'ST']);
  return state;
}

const count = (state: DraftState, side: 'RED' | 'BLUE') => Object.values(state.players[side].slots).filter(Boolean).length;

describe('Передача пика при нехватке PTS', () => {
  it.each([2, 0])('Р4, 2 ST, остаток %i PTS: Синий выбирает за Красного, Undo и Redo', budget => {
    const state = lastRound();
    const round = state.rounds[3]!;
    state.players.RED.budget = budget;
    expect(count(state, 'RED')).toBe(10);
    expect(count(state, 'BLUE')).toBe(11);
    expect(round.cards.filter(c => c.tierCost === 1 && (round.bannedCardIds.includes(c.id) || round.pickedCardIds[c.id]))).toHaveLength(5);
    const access = resolvePickAccess(state)!;
    expect(access).toMatchObject({ targetSide: 'RED', actingSide: 'BLUE', minAvailableCost: 3,
      forcedOpponentPickReason: 'insufficient_budget', maxAllowedPickCost: null });
    expect(access.availableCards).toHaveLength(21);
    for (const card of access.availableCards) expect(getCardPickability(state, card.id).allowed).toBe(true);
    const card = access.availableCards.find(c => c.tierCost === 15)!;
    const command = authorizeCloudPlayerAction({ pin: 'pin123', clientId: 'blue',
      action: { type: 'PICK_CARD', cardId: card.id } }, 'pin123');
    if (!command.ok) throw new Error(command.error);
    const action = command.payload.action;
    expect(applyDraftAction(state, action, host)).toMatchObject({ ok: false, error: 'WRONG_TURN_SIDE' });
    const tick = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 2000 }, host);
    expect(tick.state.players.RED.timeRemainingMs).toBe(state.players.RED.timeRemainingMs);
    const wire = JSON.stringify(buildPublicDraftSnapshot(state, { hostNow: state.clockAtMs! + 2000 }));
    expect(Buffer.byteLength(wire)).toBeLessThan(50000);
    const snapshot = JSON.parse(wire);
    expect(snapshot.draft).toMatchObject({ actingSide: 'BLUE', forcedOpponentPickReason: 'insufficient_budget', turnEndsAt: null });
    const remote = hydratePublicSnapshotToRoomSnapshot(snapshot).draft!;
    expect(resolvePickAccess(remote)?.actingSide).toBe('BLUE');
    expect(remote.players.RED.timeRemainingMs).toBe(state.players.RED.timeRemainingMs);

    const result = applyDraftAction(state, action, blue, state.clockAtMs! + 3000);
    expect(result.ok).toBe(true);
    expect(result.state.status).toBe('FINISHED');
    expect(result.state.players.RED.budget).toBe(0);
    expect(result.state.players.BLUE.budget).toBe(state.players.BLUE.budget);
    expect(result.state.players.RED.timeRemainingMs).toBe(state.players.RED.timeRemainingMs);
    expect(count(result.state, 'RED')).toBe(11);
    expect(count(result.state, 'BLUE')).toBe(11);
    expect(result.state.rounds[3]!.pickedCardIds[card.id]).toBe('RED');
    const undone = applyDraftAction(result.state, { type: 'UNDO' }, host).state;
    expect(count(undone, 'RED')).toBe(10);
    expect(undone.players.RED.budget).toBe(budget);
    expect(resolvePickAccess(undone)?.actingSide).toBe('BLUE');
    expect(applyDraftAction(undone, { type: 'REDO' }, host).state.status).toBe('FINISHED');
    expect(applyDraftAction({ ...state, controlMode: 'HOST_ONLY' }, action, host).ok).toBe(true);
  });

  it('при 3 PTS и ещё одном будущем пике открывается только минимальная цена', () => {
    const state = lastRound();
    state.players.RED.budget = 3;
    state.players.RED.slots.ST_1 = null;
    expect(resolvePickAccess(state)).toMatchObject({ actingSide: 'RED', maxAllowedPickCost: 3, forcedOpponentPickReason: null });
    const cards = resolvePickAccess(state)!.availableCards;
    const cheap = cards.find(c => c.tierCost === 3)!;
    const expensive = cards.find(c => c.tierCost === 5)!;
    expect(getCardPickability(state, expensive.id).allowed).toBe(false);
    expect(applyDraftAction(state, { type: 'PICK_CARD', cardId: cheap.id }, host).ok).toBe(true);
  });

  it('при нулевом балансе бан остаётся у своей стороны', () => {
    const state = lastRound();
    state.players.RED.budget = 0;
    state.currentStepIndex = 6;
    state.currentTurn = state.rounds[3]!.turnTape[6]!;
    expect(state.currentTurn.side).toBe('RED');
    expect(resolvePickAccess(state)).toBeNull();
    const card = state.rounds[3]!.cards.find(c => !state.rounds[3]!.bannedCardIds.includes(c.id) && !state.rounds[3]!.pickedCardIds[c.id])!;
    expect(applyDraftAction(state, { type: 'BAN_CARD', cardId: card.id }, host).ok).toBe(true);
  });
});
