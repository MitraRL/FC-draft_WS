import { expect, it } from 'vitest';
import { applyDraftAction, createInitialDraftState, getCardPickability } from '../shared/engine/draftEngine';
import type { DraftAction, DraftState } from '../shared/types';

const host = { isHost: true };
const start = () => createInitialDraftState({
  seed: 53, now: new Date(1000).toISOString(),
  settings: { initialControlMode: 'HOST_ONLY', initialTimerSeconds: 60, startingBudget: 200, roundIntroMs: 0 },
});

function act(state: DraftState, action: DraftAction, now?: number) {
  const result = applyDraftAction(state, action, host, now);
  expect(result.ok).toBe(true);
  return result.state;
}

function advance(state: DraftState) {
  const round = state.rounds[state.currentRoundIndex]!;
  if (state.currentTurn?.type === 'BAN') {
    const card = round.cards.find(c => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id])!;
    return act(state, { type: 'BAN_CARD', cardId: card.id });
  }
  for (const card of round.cards) {
    const pick = getCardPickability(state, card.id);
    if (pick.allowed) return act(state, { type: 'PICK_CARD', cardId: card.id, slotId: pick.candidateSlots![0]!.slotId });
  }
  throw new Error('Нет доступного пика');
}

it('фиксирует миллисекунды между тиками, блокирует игру и продолжает без списания паузы', () => {
  const initial = start();
  const side = initial.currentTurn!.side;
  const paused = act(initial, { type: 'TOGGLE_PAUSE' }, 1375);
  expect(paused.players[side].timeRemainingMs).toBe(59625);
  for (const action of [{ type: 'BAN_CARD', cardId: 'x' }, { type: 'PICK_CARD', cardId: 'x' },
    { type: 'OPEN_PANDORA' }, { type: 'SELECT_SLOT', slotId: 'GK' }, { type: 'CANCEL_SLOT_SELECTION' }] as const) {
    expect(applyDraftAction(paused, action, host, 9000)).toMatchObject({ ok: false, error: 'DRAFT_PAUSED' });
  }
  const resumed = act(paused, { type: 'TOGGLE_PAUSE' }, 10000);
  const ticked = act(resumed, { type: 'TICK_TIMER', deltaMs: 0 }, 10425);
  expect(ticked.players[side].timeRemainingMs).toBe(59200);
});

it('откатывает три бана на паузе, восстанавливает таймер и защищает пустой стек', () => {
  let state = advance(advance(advance(start())));
  expect(state.lastActionLabel).toContain('Бан:');
  state = act(state, { type: 'TOGGLE_PAUSE' });
  for (let i = 2; i >= 0; i--) {
    state = act(state, { type: 'UNDO' });
    expect(state.isPaused).toBe(true);
    expect(state.players[state.currentTurn!.side].timeRemainingMs).toBe(60000);
    expect(state.rounds[0]!.bannedCardIds).toHaveLength(i);
  }
  expect(applyDraftAction(state, { type: 'UNDO' }, host)).toMatchObject({ ok: false, error: 'NOTHING_TO_UNDO' });
});

it('восстанавливает Пандору, бюджет, слоты и сыгранность после пика', () => {
  let state = start();
  while (state.currentTurn?.type === 'BAN') state = advance(state);
  const side = state.currentTurn!.side;
  const pandora = act(state, { type: 'OPEN_PANDORA' });
  const pick = advance(pandora);
  expect(pick.players[side].budget).toBeLessThan(pandora.players[side].budget);
  const restored = act(pick, { type: 'UNDO' });
  expect(restored.players[side]).toEqual(pandora.players[side]);
  expect(restored.rounds).toEqual(pandora.rounds);
  const before = act(restored, { type: 'UNDO' });
  expect(before.players[side]).toEqual(state.players[side]);
  expect(before.usedPandoraCardIds).toEqual([]);
  expect(before.rngState).toBe(state.rngState);
});

it('возвращает предыдущий раунд и последний ход из итогов, ограничивает историю', () => {
  let state = start();
  let crossed = false;
  while (state.status === 'IN_PROGRESS') {
    const next = advance(state);
    if (next.currentRoundIndex !== state.currentRoundIndex || next.status === 'FINISHED') {
      const undone = act(next, { type: 'UNDO' });
      expect(undone.status).toBe('IN_PROGRESS');
      expect(undone.currentTurn).toEqual(state.currentTurn);
      expect(undone.currentRoundIndex).toBe(state.currentRoundIndex);
      expect(undone.rounds).toEqual(state.rounds);
      expect(undone.players).toEqual(state.players);
      crossed = true;
    }
    state = next;
  }
  expect(crossed).toBe(true);
  expect(state.history).toHaveLength(25);
  expect(state.history[0]).not.toHaveProperty('history');
  expect(state.history[0]!.rounds[0]!.cards[0]).not.toBe(state.rounds[0]!.cards[0]);
});
