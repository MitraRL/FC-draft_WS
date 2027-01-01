import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { isGoalkeeperCard } from '../shared/cardOrder';
import { generateDraftPack } from '../shared/data/mockCards';
import {
  applyDraftAction,
  createInitialDraftState,
  getEffectiveTurnChooserSide,
  getMaxAllowedPickCost,
} from '../shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, DraftState, TimeoutDebuffMode } from '../shared/types';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

/** Создаёт состояние на первом шаге PICK (GK) Раунда 1 с заданным режимом дебаффа */
function createRound1PickState(mode: TimeoutDebuffMode, redTimeMs = 2000, redBudget = 100): DraftState {
  const pack = generateDraftPack('4-2-1-3', { seed: 7070 }, realCards);
  let state = createInitialDraftState({
    settings: {
      formationId: '4-2-1-3',
      appMode: 'ONLINE',
      initialControlMode: 'PLAYERS',
      timeoutDebuffMode: mode,
      startingBudget: 100,
      // A=BLUE, B=RED -> по новому turnOrder после 4 банов шаг 5 = B:PICK (RED), шаг 6 = A:PICK (BLUE)
      firstTurnSide: 'BLUE',
      roundIntroMs: 0,
    },
    pack,
    seed: 7070,
  });

  // Проходим 4 стартовых бана (2 RED + 2 BLUE) по дорогим CB-картам, не трогая 1 PT GK
  const cbCards = state.rounds[0]!.cards.filter((c) => !isGoalkeeperCard(c) && c.tierCost >= 12);
  for (let i = 0; i < 4; i += 1) {
    const turnSide = state.currentTurn!.side;
    const res = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: cbCards[i]!.id },
      { isHost: turnSide === 'RED', actorSide: turnSide },
    );
    expect(res.ok).toBe(true);
    if (res.ok) state = res.state;
  }

  expect(state.currentTurn?.type).toBe('PICK');
  expect(state.currentTurn?.side).toBe('RED');

  return {
    ...state,
    players: {
      ...state.players,
      RED: {
        ...state.players.RED,
        timeRemainingMs: redTimeMs,
        budget: redBudget,
      },
    },
  };
}

describe('Настраиваемый дебафф при истечении таймера хода (only_cost_1 и opponent_picks)', () => {
  it('only_cost_1: на 00:00 фиксируется на 0, блокирует карты > 1 PT и снимает дебафф после пика за 1 PT', () => {
    const state = createRound1PickState('only_cost_1', 1500, 100);

    // Истечение таймера
    const tick1 = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 2000 }, { isHost: true });
    expect(tick1.ok).toBe(true);
    if (!tick1.ok) return;

    const expired = tick1.state;
    expect(expired.players.RED.timeRemainingMs).toBe(0);
    expect(expired.timeoutDebuff).toEqual({
      type: 'only_cost_1',
      victimSide: 'RED',
      chooserSide: 'RED',
      effectiveMaxCost: 1,
    });

    // Повторный TICK_TIMER не триггерит дебафф бесконечно повторно
    const logLenBefore = expired.actionLog.length;
    const tick2 = applyDraftAction(expired, { type: 'TICK_TIMER', deltaMs: 1000 }, { isHost: true });
    expect(tick2.ok).toBe(true);
    if (tick2.ok) {
      expect(tick2.state.actionLog.length).toBe(logLenBefore);
    }

    // Карта вратаря дороже 1 PT строго отклоняется
    const expensiveGk = expired.rounds[0]!.cards.find((c) => isGoalkeeperCard(c) && c.tierCost > 1)!;
    const denied = applyDraftAction(
      expired,
      { type: 'PICK_CARD', cardId: expensiveGk.id },
      { isHost: true, actorSide: 'RED' },
    );
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error).toBe('TIMER_EXPIRED_ONLY_1PT');
    }

    // Карта вратаря за 1 PT разрешена и сбрасывает дебафф
    const cheapGk = expired.rounds[0]!.cards.find((c) => isGoalkeeperCard(c) && c.tierCost === 1)!;
    const allowed = applyDraftAction(
      expired,
      { type: 'PICK_CARD', cardId: cheapGk.id },
      { isHost: true, actorSide: 'RED' },
    );
    expect(allowed.ok).toBe(true);
    if (allowed.ok) {
      expect(allowed.state.players.RED.slots.GK?.id).toBe(cheapGk.id);
      expect(allowed.state.players.RED.budget).toBe(99);
      expect(allowed.state.timeoutDebuff).toBeNull();
      expect(allowed.state.currentTurn?.side).toBe('BLUE');
    }
  });

  it('only_cost_1 fallback против софтлока: если на доске нет 1 PT карт, подставляет валидную 1 PT карту или открывает минимально доступную', () => {
    let state = createRound1PickState('only_cost_1', 1000, 100);

    // Имитируем ситуацию, когда все 1 PT вратари на доске уже забанены
    const onePtGkIds = state.rounds[0]!.cards
      .filter((c) => isGoalkeeperCard(c) && c.tierCost === 1)
      .map((c) => c.id);
    expect(onePtGkIds.length).toBeGreaterThan(0);

    state = {
      ...state,
      rounds: state.rounds.map((r, i) =>
        i === 0 ? { ...r, bannedCardIds: [...r.bannedCardIds, ...onePtGkIds] } : r,
      ),
    };

    // 1. При наличии резервного пула Пандоры хост подставляет новую 1 PT карту GK с сортировкой ВРТ слева
    const tickRes = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 1500 }, { isHost: true });
    expect(tickRes.ok).toBe(true);
    if (!tickRes.ok) return;

    const afterFallback = tickRes.state;
    expect(afterFallback.timeoutDebuff?.type).toBe('only_cost_1');
    expect(afterFallback.timeoutDebuff?.effectiveMaxCost).toBe(1);

    const injectedOnePtGk = afterFallback.rounds[0]!.cards.find(
      (c) =>
        isGoalkeeperCard(c) &&
        c.tierCost === 1 &&
        !afterFallback.rounds[0]!.bannedCardIds.includes(c.id),
    );
    expect(injectedOnePtGk).toBeDefined();
    // Сортировка ВРТ слева сохранена на тире 1 PT
    const tier1Cards = afterFallback.rounds[0]!.cards.filter((c) => c.tierCost === 1);
    expect(isGoalkeeperCard(tier1Cards[0]!)).toBe(true);

    const pickInjected = applyDraftAction(
      afterFallback,
      { type: 'PICK_CARD', cardId: injectedOnePtGk!.id },
      { isHost: true, actorSide: 'RED' },
    );
    expect(pickInjected.ok).toBe(true);

    // 2. Предельный случай: резервный пул тоже пуст -> разблокируется самая дешёвая допустимая карта по бюджету (3 PT)
    const emptyPoolState: DraftState = {
      ...state,
      pandoraPool: { good: [], weak: [] },
    };
    const tickEmptyPool = applyDraftAction(
      emptyPoolState,
      { type: 'TICK_TIMER', deltaMs: 1500 },
      { isHost: true },
    );
    expect(tickEmptyPool.ok).toBe(true);
    if (!tickEmptyPool.ok) return;
    expect(tickEmptyPool.state.timeoutDebuff?.effectiveMaxCost).toBe(3);

    const cheapestGk = tickEmptyPool.state.rounds[0]!.cards.find(
      (c) => isGoalkeeperCard(c) && c.tierCost === 3 && !tickEmptyPool.state.rounds[0]!.bannedCardIds.includes(c.id),
    )!;
    const expensiveGk = tickEmptyPool.state.rounds[0]!.cards.find(
      (c) => isGoalkeeperCard(c) && c.tierCost === 15 && !tickEmptyPool.state.rounds[0]!.bannedCardIds.includes(c.id),
    )!;
    expect(
      applyDraftAction(tickEmptyPool.state, { type: 'PICK_CARD', cardId: expensiveGk.id }, { isHost: true, actorSide: 'RED' }).ok,
    ).toBe(false);
    expect(
      applyDraftAction(tickEmptyPool.state, { type: 'PICK_CARD', cardId: cheapestGk.id }, { isHost: true, actorSide: 'RED' }).ok,
    ).toBe(true);
  });

  it('opponent_picks: право выбора переходит сопернику, карта и списание идут жертве, соблюдается резерв жертвы, работают publicSnapshot и Undo/Redo', () => {
    // У RED (жертвы) осталось 11 пустых слотов и бюджет 13 PTS -> maxAllowedCost = 13 - 10 = 3 PTS!
    const state = createRound1PickState('opponent_picks', 1000, 13);
    expect(getMaxAllowedPickCost(state, 'RED')).toBe(3);

    const tickRes = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 1500 }, { isHost: true });
    expect(tickRes.ok).toBe(true);
    if (!tickRes.ok) return;

    const debuffed = tickRes.state;
    expect(debuffed.timeoutDebuff).toEqual({
      type: 'opponent_picks',
      victimSide: 'RED',
      chooserSide: 'BLUE',
    });
    expect(getEffectiveTurnChooserSide(debuffed)).toBe('BLUE');

    // Проверка компактного publicSnapshot (< 50 КБ) и гидрации для 1v1 гостя и наблюдателя
    const pubSnap = buildPublicDraftSnapshot(debuffed, {
      roomId: 'DEBUFF01',
      stateVersion: 9,
      spectatorCount: 4,
    });
    const snapBytes = Buffer.byteLength(JSON.stringify(pubSnap));
    expect(snapBytes).toBeLessThan(50_000);
    expect(pubSnap.draft?.timeoutDebuff).toEqual({
      type: 'opponent_picks',
      victimSide: 'RED',
      chooserSide: 'BLUE',
    });
    const hydrated = hydratePublicSnapshotToRoomSnapshot(pubSnap);
    expect(hydrated.draft?.timeoutDebuff).toEqual(debuffed.timeoutDebuff);
    expect(getEffectiveTurnChooserSide(hydrated.draft!)).toBe('BLUE');

    const gkCost3 = debuffed.rounds[0]!.cards.find(
      (c) => isGoalkeeperCard(c) && c.tierCost === 3 && !debuffed.rounds[0]!.bannedCardIds.includes(c.id),
    )!;
    const gkCost10 = debuffed.rounds[0]!.cards.find(
      (c) => isGoalkeeperCard(c) && c.tierCost === 10 && !debuffed.rounds[0]!.bannedCardIds.includes(c.id),
    )!;

    // 1. Сама жертва (RED) не может кликнуть во время opponent_picks
    const victimClick = applyDraftAction(
      debuffed,
      { type: 'PICK_CARD', cardId: gkCost3.id },
      { isHost: true, actorSide: 'RED' },
    );
    expect(victimClick.ok).toBe(false);
    if (!victimClick.ok) {
      expect(victimClick.error).toBe('WRONG_TURN_SIDE');
    }

    // 2. Соперник (BLUE) НЕ может нарушить резерв жертвы (карта за 10 PTS при лимите жертвы 3 PTS отклонена!)
    const overReservePick = applyDraftAction(
      debuffed,
      { type: 'PICK_CARD', cardId: gkCost10.id },
      { isHost: false, actorSide: 'BLUE' },
    );
    expect(overReservePick.ok).toBe(false);
    if (!overReservePick.ok) {
      expect(overReservePick.error).toBe('OUT_OF_BUDGET');
    }

    // 3. Соперник (BLUE) выбирает карту за 3 PTS -> она уходит в состав RED, 3 PTS списываются с RED, BLUE не тратит ничего!
    const blueBudgetBefore = debuffed.players.BLUE.budget;
    const oppPick = applyDraftAction(
      debuffed,
      { type: 'PICK_CARD', cardId: gkCost3.id },
      { isHost: false, actorSide: 'BLUE' },
    );
    expect(oppPick.ok).toBe(true);
    if (!oppPick.ok) return;

    expect(oppPick.state.players.RED.slots.GK?.id).toBe(gkCost3.id);
    expect(oppPick.state.players.RED.budget).toBe(10); // 13 - 3 = 10 (резерв по 1 на 10 оставшихся пиков!)
    expect(oppPick.state.players.BLUE.budget).toBe(blueBudgetBefore);
    expect(oppPick.state.players.BLUE.slots.GK).toBeNull();
    expect(oppPick.state.timeoutDebuff).toBeNull();
    expect(oppPick.state.currentTurn?.side).toBe('BLUE');

    // 4. UNDO и REDO корректно восстанавливают и переприменяют дебафф opponent_picks
    const undone = applyDraftAction(oppPick.state, { type: 'UNDO' }, { isHost: true });
    expect(undone.ok).toBe(true);
    if (!undone.ok) return;
    expect(undone.state.timeoutDebuff).toEqual({
      type: 'opponent_picks',
      victimSide: 'RED',
      chooserSide: 'BLUE',
    });
    expect(undone.state.players.RED.slots.GK).toBeNull();
    expect(undone.state.players.RED.budget).toBe(13);

    const redone = applyDraftAction(undone.state, { type: 'REDO' }, { isHost: true });
    expect(redone.ok).toBe(true);
    if (!redone.ok) return;
    expect(redone.state.players.RED.slots.GK?.id).toBe(gkCost3.id);
    expect(redone.state.timeoutDebuff).toBeNull();
  });

  it('истечение таймера на фазе бана не ломает ход бана, а дебафф включается на следующем пике', () => {
    const pack = generateDraftPack('4-2-1-3', { seed: 8080 }, realCards);
    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        timeoutDebuffMode: 'opponent_picks',
        roundIntroMs: 0,
      },
      pack,
      seed: 8080,
    });

    // RED на фазе бана с 500 мс на таймере
    state = {
      ...state,
      players: {
        ...state.players,
        RED: { ...state.players.RED, timeRemainingMs: 500 },
      },
    };

    const ticked = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 1000 }, { isHost: true });
    expect(ticked.ok).toBe(true);
    if (!ticked.ok) return;
    expect(ticked.state.players.RED.timeRemainingMs).toBe(0);
    // На фазе бана дебафф пика не активируется, RED спокойно завершает свой бан
    expect(ticked.state.timeoutDebuff).toBeNull();

    let cur = ticked.state;
    const cbs = cur.rounds[0]!.cards.filter((c) => !isGoalkeeperCard(c));
    for (let i = 0; i < 4; i += 1) {
      const side = cur.currentTurn!.side;
      const r = applyDraftAction(
        cur,
        { type: 'BAN_CARD', cardId: cbs[i]!.id },
        { isHost: side === 'RED', actorSide: side },
      );
      expect(r.ok).toBe(true);
      if (r.ok) cur = r.state;
    }

    // По новому turnOrder (A=RED, B=BLUE): после 4 банов шаг 5 = BLUE:PICK (у BLUE таймер не истёк — дебаффа нет),
    // затем на шаге 6 = RED:PICK (у которого 00:00) дебафф opponent_picks включается автоматически!
    expect(cur.currentTurn?.type).toBe('PICK');
    expect(cur.currentTurn?.side).toBe('BLUE');
    expect(cur.timeoutDebuff).toBeNull();

    const blueGk = cur.rounds[0]!.cards.find(
      (c) => isGoalkeeperCard(c) && !cur.rounds[0]!.bannedCardIds.includes(c.id),
    )!;
    const bluePickRes = applyDraftAction(
      cur,
      { type: 'PICK_CARD', cardId: blueGk.id },
      { isHost: false, actorSide: 'BLUE' },
    );
    expect(bluePickRes.ok).toBe(true);
    if (!bluePickRes.ok) return;
    cur = bluePickRes.state;

    expect(cur.currentTurn?.type).toBe('PICK');
    expect(cur.currentTurn?.side).toBe('RED');
    expect(cur.timeoutDebuff).toEqual({
      type: 'opponent_picks',
      victimSide: 'RED',
      chooserSide: 'BLUE',
    });
  });
});
