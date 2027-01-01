import { describe, expect, it } from 'vitest';
import { generateDraftPack } from '../shared/data/mockCards';
import {
  applyDraftAction,
  createInitialDraftState,
  getCardPickability,
  getMaxPickCost,
} from '../shared/engine/draftEngine';
import { FORMATION_LIST, FORMATIONS } from '../shared/formations';
import {
  CARDS_PER_ROUND,
  CARDS_PER_TIER,
  TIER_COSTS,
  type ActionActor,
  type DraftCard,
  type DraftState,
  type GeneratedDraftPack,
  type TierCost,
} from '../shared/types';

const HOST_RED: ActionActor = { isHost: true, actorSide: 'RED' };
const GUEST_BLUE: ActionActor = { isHost: false, actorSide: 'BLUE' };
const HOST_ONLY_ACTOR: ActionActor = { isHost: true };

/** Вспомогательный прогон первых 4 банов раунда (2+2 бана) */
function completeInitialFourBans(state: DraftState): DraftState {
  let current = state;
  const round = current.rounds[current.currentRoundIndex]!;
  // Баним последние 4 карты раунда (чтобы не трогать нужных GK/тестовые карты в начале списка)
  const banCandidates = round.cards.slice(-4);
  for (const card of banCandidates) {
    const side = current.currentTurn!.side;
    const actor: ActionActor = side === 'RED' ? HOST_RED : GUEST_BLUE;
    const res = applyDraftAction(current, { type: 'BAN_CARD', cardId: card.id }, actor);
    expect(res.ok).toBe(true);
    current = res.state;
  }
  return current;
}

describe('generateDraftPack — генератор паков для всех 5 схем', () => {
  it('генерирует ровно 30 карт на раунд (по 5 на каждый из 6 тиров) и пул Ящика Пандоры', () => {
    for (const formation of FORMATION_LIST) {
      const pack = generateDraftPack(formation.id, { seed: 2027999 });
      expect(pack.rounds.length).toBeGreaterThanOrEqual(4);
      expect(pack.rounds.length).toBeLessThanOrEqual(5);

      const totalSlots = pack.rounds.reduce((sum, round) => sum + round.slotIds.length, 0);
      expect(totalSlots).toBe(11);

      for (const round of pack.rounds) {
        expect(round.cards).toHaveLength(CARDS_PER_ROUND);

        const uniqueIds = new Set(round.cards.map((c) => c.id));
        expect(uniqueIds.size).toBe(CARDS_PER_ROUND);

        for (const tier of TIER_COSTS) {
          const inTier = round.cards.filter((c) => c.tierCost === tier);
          expect(inTier).toHaveLength(CARDS_PER_TIER);
        }
      }

      expect(pack.pandoraPool.good.length).toBeGreaterThan(0);
      expect(pack.pandoraPool.weak.length).toBeGreaterThan(0);
    }
  });
});

describe('draftEngine — права доступа PLAYERS / HOST_ONLY и переключение посреди раунда', () => {
  it('разграничивает права в PLAYERS, переключается в HOST_ONLY посреди раунда без сброса и возвращает обратно', () => {
    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        initialControlMode: 'PLAYERS',
        firstTurnSide: 'RED',
        roundIntroMs: 0,
      },
      seed: 101,
    });

    const round1Cards = state.rounds[0]!.cards;

    // Шаг 0: ход RED (BAN). Синий не может ходить в ход Красного.
    const blueWrongTurn = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: round1Cards[0]!.id },
      GUEST_BLUE,
    );
    expect(blueWrongTurn.ok).toBe(false);
    if (!blueWrongTurn.ok) {
      expect(blueWrongTurn.error).toBe('WRONG_TURN_SIDE');
    }

    // Красный делает 1-й бан
    const redBan1 = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: round1Cards[0]!.id },
      HOST_RED,
    );
    expect(redBan1.ok).toBe(true);
    state = redBan1.state;
    expect(state.currentTurn?.side).toBe('BLUE');

    // В режиме PLAYERS даже хост (играющий за RED) НЕ может ходить в ход BLUE
    const hostRedOnBlueTurn = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: round1Cards[1]!.id },
      HOST_RED,
    );
    expect(hostRedOnBlueTurn.ok).toBe(false);
    if (!hostRedOnBlueTurn.ok) {
      expect(hostRedOnBlueTurn.error).toBe('WRONG_TURN_SIDE');
    }

    // Гость (не хост) НЕ может переключать controlMode
    const guestSwitchAttempt = applyDraftAction(
      state,
      { type: 'SET_CONTROL_MODE', controlMode: 'HOST_ONLY' },
      GUEST_BLUE,
    );
    expect(guestSwitchAttempt.ok).toBe(false);
    if (!guestSwitchAttempt.ok) {
      expect(guestSwitchAttempt.error).toBe('UNAUTHORIZED_ACTION');
    }

    // Хост переключает режим на HOST_ONLY прямо посреди раунда (после 1-го бана)
    const switchToHost = applyDraftAction(
      state,
      { type: 'SET_CONTROL_MODE', controlMode: 'HOST_ONLY' },
      HOST_RED,
    );
    expect(switchToHost.ok).toBe(true);
    state = switchToHost.state;
    expect(state.controlMode).toBe('HOST_ONLY');
    // Состояние партии не сбросилось: бан сохранён, ход по-прежнему у BLUE
    expect(state.rounds[0]!.bannedCardIds).toEqual([round1Cards[0]!.id]);
    expect(state.currentTurn?.side).toBe('BLUE');

    // В режиме HOST_ONLY подключённый клиент BLUE переходит в наблюдателя и не может ходить даже в ход BLUE
    const blueSpectatorAttempt = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: round1Cards[1]!.id },
      GUEST_BLUE,
    );
    expect(blueSpectatorAttempt.ok).toBe(false);
    if (!blueSpectatorAttempt.ok) {
      expect(blueSpectatorAttempt.error).toBe('UNAUTHORIZED_ACTION');
    }

    // А хост теперь может ходить за BLUE и затем за RED
    const hostPlaysBlue = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: round1Cards[1]!.id },
      HOST_RED,
    );
    expect(hostPlaysBlue.ok).toBe(true);
    state = hostPlaysBlue.state;
    expect(state.currentTurn?.side).toBe('RED');

    const hostPlaysRed = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: round1Cards[2]!.id },
      HOST_ONLY_ACTOR,
    );
    expect(hostPlaysRed.ok).toBe(true);
    state = hostPlaysRed.state;
    expect(state.currentTurn?.side).toBe('BLUE');

    // Переключаем обратно в PLAYERS посреди раунда: BLUE клиент сразу снова может ходить
    const switchBack = applyDraftAction(
      state,
      { type: 'SET_CONTROL_MODE', controlMode: 'PLAYERS' },
      HOST_RED,
    );
    expect(switchBack.ok).toBe(true);
    state = switchBack.state;

    const blueBanAfterReturn = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: round1Cards[3]!.id },
      GUEST_BLUE,
    );
    expect(blueBanAfterReturn.ok).toBe(true);
    state = blueBanAfterReturn.state;
    // После 2+2 банов наступает фаза 1+1 пик с обязательным GK в Раунде 1
    expect(state.currentTurn?.type).toBe('PICK');
    expect(state.currentTurn?.requiredPosition).toBe('GK');
  });
});

describe('draftEngine — анти-софтлок бюджета, дубликаты, таймер 00:00, Пандора, мультипозиции и UNDO', () => {
  it('строго требует GK на первом пике Р1 и применяет анти-софтлок бюджета на пик и Ящик Пандоры', () => {
    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        startingBudget: 15, // 11 пустых слотов -> макс. цена пика = 15 - (11 - 1) = 5 PTS!
        pandoraCost: 7, // 15 - 7 = 8 < 11 -> Пандора заблокирована анти-софтлоком!
        // A=BLUE, B=RED -> по новому turnOrder после 4 банов первым пикает B (RED)
        firstTurnSide: 'BLUE',
        roundIntroMs: 0,
      },
      seed: 202,
    });

    state = completeInitialFourBans(state);
    expect(state.currentTurn?.type).toBe('PICK');
    expect(state.currentTurn?.requiredPosition).toBe('GK');
    expect(getMaxPickCost(state.players.RED, state.formation)).toBe(5);

    const cards = state.rounds[0]!.cards.filter(
      (c) => !state.rounds[0]!.bannedCardIds.includes(c.id),
    );
    const cbCard5Pt = cards.find((c) => !c.positions.includes('GK') && c.tierCost === 5)!;
    const gkCard10Pt = cards.find((c) => c.positions.includes('GK') && c.tierCost === 10)!;
    const gkCard5Pt = cards.find((c) => c.positions.includes('GK') && c.tierCost === 5)!;

    // Попытка взять CB вместо GK на 1-м пике Р1 -> отказ GK_REQUIRED_FIRST
    const nonGkRes = applyDraftAction(state, { type: 'PICK_CARD', cardId: cbCard5Pt.id }, HOST_RED);
    expect(nonGkRes.ok).toBe(false);
    if (!nonGkRes.ok) {
      expect(nonGkRes.error).toBe('GK_REQUIRED_FIRST');
    }

    // Попытка взять GK за 10 PTS при лимите 5 PTS -> отказ OUT_OF_BUDGET
    const tooExpensiveRes = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: gkCard10Pt.id },
      HOST_RED,
    );
    expect(tooExpensiveRes.ok).toBe(false);
    if (!tooExpensiveRes.ok) {
      expect(tooExpensiveRes.error).toBe('OUT_OF_BUDGET');
    }

    // Ящик Пандоры за 7 PTS при бюджете 15 и 11 пустых слотах (15 - 7 = 8 < 11) -> отказ PANDORA_BUDGET_LOCKED
    const lockedPandora = applyDraftAction(state, { type: 'OPEN_PANDORA' }, HOST_RED);
    expect(lockedPandora.ok).toBe(false);
    if (!lockedPandora.ok) {
      expect(lockedPandora.error).toBe('PANDORA_BUDGET_LOCKED');
    }

    // Пик GK ровно на границе лимита (5 PTS) -> разрешён!
    const validGkPick = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: gkCard5Pt.id },
      HOST_RED,
    );
    expect(validGkPick.ok).toBe(true);
    expect(validGkPick.state.players.RED.budget).toBe(10);
    expect(validGkPick.state.players.RED.slots.GK?.id).toBe(gkCard5Pt.id);
    // После этого осталось 10 PTS и 10 пустых слотов -> новый лимит строго 1 PT
    expect(getMaxPickCost(validGkPick.state.players.RED, validGkPick.state.formation)).toBe(1);
  });

  it('запрещает дубликаты basePlayerId (включая 12-го игрока из Ящика Пандоры)', () => {
    const formation = FORMATIONS['4-2-1-3'];
    const basePack = generateDraftPack(formation, { seed: 303 });

    // Внедряем в раунд 1 две разные карточки одного и того же basePlayerId ('dup_cb')
    const dupCardA: DraftCard = {
      id: 'cb-dup-promo',
      basePlayerId: 'dup_cb',
      name: 'Virgil van Dijk Promo',
      ovr: 93,
      positions: ['CB'],
      clubId: 'liv',
      clubName: 'Liverpool',
      leagueId: 'epl',
      leagueName: 'Premier League',
      nationId: 'nl',
      nationName: 'Нидерланды',
      cardType: 'PROMO',
      tierCost: 15,
      coinPrice: 3000000,
    };
    const dupCardB: DraftCard = {
      id: 'cb-dup-std',
      basePlayerId: 'dup_cb',
      name: 'Virgil van Dijk Standard',
      ovr: 90,
      positions: ['CB'],
      clubId: 'liv',
      clubName: 'Liverpool',
      leagueId: 'epl',
      leagueName: 'Premier League',
      nationId: 'nl',
      nationName: 'Нидерланды',
      cardType: 'STANDARD',
      tierCost: 10,
      coinPrice: 450000,
    };
    const pandoraDupCard: DraftCard = {
      id: 'gk-pandora-dup',
      basePlayerId: 'courtois_dup',
      name: 'Courtois Pandora',
      ovr: 91,
      positions: ['GK'],
      clubId: 'rma',
      clubName: 'Real Madrid',
      leagueId: 'laliga',
      leagueName: 'LALIGA',
      nationId: 'be',
      nationName: 'Бельгия',
      cardType: 'PROMO',
      tierCost: 12,
      coinPrice: 700000,
    };
    const boardSameGk: DraftCard = {
      ...pandoraDupCard,
      id: 'gk-board-dup',
      tierCost: 10,
      ovr: 89,
      cardType: 'STANDARD',
    };

    const customPack: GeneratedDraftPack = {
      ...basePack,
      rounds: basePack.rounds.map((round, idx) => {
        if (idx !== 0) return round;
        const cards = [...round.cards];
        const gk10Idx = cards.findIndex((c) => c.positions.includes('GK') && c.tierCost === 10);
        const cb15Idx = cards.findIndex((c) => c.positions.includes('CB') && c.tierCost === 15);
        const cb10Idx = cards.findIndex((c) => c.positions.includes('CB') && c.tierCost === 10);
        if (gk10Idx >= 0) cards[gk10Idx] = boardSameGk;
        if (cb15Idx >= 0) cards[cb15Idx] = dupCardA;
        if (cb10Idx >= 0) cards[cb10Idx] = dupCardB;
        return { ...round, cards };
      }),
      pandoraPool: {
        good: [pandoraDupCard],
        weak: [pandoraDupCard],
      },
    };

    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        startingBudget: 100,
        pandoraCost: 7,
        pandoraGoodChance: 1,
        initialControlMode: 'HOST_ONLY',
        roundIntroMs: 0,
      },
      pack: customPack,
      seed: 303,
    });

    // Проходим 4 бана
    for (let i = 0; i < 4; i += 1) {
      const card = state.rounds[0]!.cards[25 + i]!;
      state = applyDraftAction(state, { type: 'BAN_CARD', cardId: card.id }, HOST_ONLY_ACTOR).state;
    }

    // По новому turnOrder (A=RED, B=BLUE): шаг 5 = BLUE (PICK GK).
    // Открываем Ящик Пандоры: BLUE получает courtois_dup как 12-го игрока, ход пика остаётся у BLUE!
    const pandoraRes = applyDraftAction(state, { type: 'OPEN_PANDORA' }, HOST_ONLY_ACTOR);
    expect(pandoraRes.ok).toBe(true);
    state = pandoraRes.state;
    expect(state.players.BLUE.pandoraCard?.basePlayerId).toBe('courtois_dup');
    expect(state.players.BLUE.budget).toBe(93);
    expect(state.currentTurn?.side).toBe('BLUE');
    expect(state.currentTurn?.type).toBe('PICK');

    // Повторное открытие Пандоры тем же игроком запрещено
    const secondPandora = applyDraftAction(state, { type: 'OPEN_PANDORA' }, HOST_ONLY_ACTOR);
    expect(secondPandora.ok).toBe(false);
    if (!secondPandora.ok) {
      expect(secondPandora.error).toBe('PANDORA_ALREADY_USED');
    }

    // Попытка BLUE пикнуть boardSameGk с тем же basePlayerId, что уже в Пандоре -> DUPLICATE_BASE_PLAYER!
    const dupWithPandora = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: boardSameGk.id },
      HOST_ONLY_ACTOR,
    );
    expect(dupWithPandora.ok).toBe(false);
    if (!dupWithPandora.ok) {
      expect(dupWithPandora.error).toBe('DUPLICATE_BASE_PLAYER');
    }

    // BLUE и RED пикают других вратарей, проходят 1+1 промежуточный бан (BLUE -> RED)
    const cleanGks = state.rounds[0]!.cards.filter(
      (c) =>
        c.positions.includes('GK') &&
        c.id !== boardSameGk.id &&
        !state.rounds[0]!.bannedCardIds.includes(c.id),
    );
    state = applyDraftAction(state, { type: 'PICK_CARD', cardId: cleanGks[0]!.id }, HOST_ONLY_ACTOR).state;
    state = applyDraftAction(state, { type: 'PICK_CARD', cardId: cleanGks[1]!.id }, HOST_ONLY_ACTOR).state;

    // 1+1 промежуточный бан (BLUE, RED)
    const banPool = state.rounds[0]!.cards.filter(
      (c) =>
        !state.rounds[0]!.bannedCardIds.includes(c.id) &&
        !state.rounds[0]!.pickedCardIds[c.id] &&
        c.id !== dupCardA.id &&
        c.id !== dupCardB.id,
    );
    state = applyDraftAction(state, { type: 'BAN_CARD', cardId: banPool[0]!.id }, HOST_ONLY_ACTOR).state;
    state = applyDraftAction(state, { type: 'BAN_CARD', cardId: banPool[1]!.id }, HOST_ONLY_ACTOR).state;

    // Добор пиков по новому turnOrder: A:PICK (RED = dupCardA) -> B:PICK (BLUE = blueCb) -> A:PICK (RED пытается dupCardB!)
    expect(state.currentTurn?.side).toBe('RED');
    const pickDupA = applyDraftAction(state, { type: 'PICK_CARD', cardId: dupCardA.id }, HOST_ONLY_ACTOR);
    expect(pickDupA.ok).toBe(true);
    state = pickDupA.state;

    expect(state.currentTurn?.side).toBe('BLUE');
    const blueCb = banPool.find(
      (c) => c.positions.includes('CB') && c.id !== banPool[0]!.id && c.id !== banPool[1]!.id,
    )!;
    state = applyDraftAction(state, { type: 'PICK_CARD', cardId: blueCb.id }, HOST_ONLY_ACTOR).state;

    // Следующий ход — A:PICK (RED, второй CB): попытка взять dupCardB с тем же basePlayerId отклоняется!
    expect(state.currentTurn?.side).toBe('RED');
    const pickDupB = applyDraftAction(state, { type: 'PICK_CARD', cardId: dupCardB.id }, HOST_ONLY_ACTOR);
    expect(pickDupB.ok).toBe(false);
    if (!pickDupB.ok) {
      expect(pickDupB.error).toBe('DUPLICATE_BASE_PLAYER');
    }
  });

  it('при таймере 00:00 блокирует все тиры кроме 1 PT и корректно откатывает состояние через UNDO/REDO', () => {
    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        startingBudget: 100,
        initialTimerSeconds: 5,
        // A=BLUE, B=RED -> по новому turnOrder после 4 банов шаг 5 = B:PICK (RED), шаг 6 = A:PICK (BLUE)
        firstTurnSide: 'BLUE',
        roundIntroMs: 0,
      },
      seed: 404,
    });

    state = completeInitialFourBans(state);
    expect(state.currentTurn?.side).toBe('RED');
    expect(state.currentTurn?.type).toBe('PICK');

    // Ставим паузу: тик таймера не должен списывать время
    state = applyDraftAction(state, { type: 'TOGGLE_PAUSE', paused: true }, HOST_RED).state;
    state = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 3000 }, HOST_RED).state;
    expect(state.players.RED.timeRemainingMs).toBe(5000);

    // Снимаем паузу и доводим таймер RED до 00:00 (время BLUE при этом не трогается)
    state = applyDraftAction(state, { type: 'TOGGLE_PAUSE', paused: false }, HOST_RED).state;
    state = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 5000 }, HOST_RED).state;
    expect(state.players.RED.timeRemainingMs).toBe(0);
    expect(state.players.BLUE.timeRemainingMs).toBe(5000);
    expect(getMaxPickCost(state.players.RED, state.formation)).toBe(1);

    const availableGks = state.rounds[0]!.cards.filter(
      (c) => c.positions.includes('GK') && !state.rounds[0]!.bannedCardIds.includes(c.id),
    );
    const higherTiers: TierCost[] = [15, 12, 10, 5, 3];
    for (const tier of higherTiers) {
      const card = availableGks.find((c) => c.tierCost === tier);
      if (!card) continue;
      const attempt = applyDraftAction(state, { type: 'PICK_CARD', cardId: card.id }, HOST_RED);
      expect(attempt.ok).toBe(false);
      if (!attempt.ok) {
        expect(attempt.error).toBe('TIMER_EXPIRED_ONLY_1PT');
      }
    }

    // А карточка за 1 PT при 00:00 выбирается без проблем
    const gk1Pt = availableGks.find((c) => c.tierCost === 1)!;
    const pick1Pt = applyDraftAction(state, { type: 'PICK_CARD', cardId: gk1Pt.id }, HOST_RED);
    expect(pick1Pt.ok).toBe(true);
    state = pick1Pt.state;
    expect(state.players.RED.budget).toBe(99);
    expect(state.players.RED.slots.GK?.id).toBe(gk1Pt.id);
    expect(state.currentTurn?.side).toBe('BLUE');

    // Не-хост не может вызывать UNDO
    const guestUndo = applyDraftAction(state, { type: 'UNDO' }, GUEST_BLUE);
    expect(guestUndo.ok).toBe(false);
    if (!guestUndo.ok) {
      expect(guestUndo.error).toBe('UNAUTHORIZED_ACTION');
    }

    // Хост откатывает пик через UNDO: бюджет, слот и очередь хода возвращаются
    const undoRes = applyDraftAction(state, { type: 'UNDO' }, HOST_RED);
    expect(undoRes.ok).toBe(true);
    state = undoRes.state;
    expect(state.players.RED.budget).toBe(100);
    expect(state.players.RED.slots.GK).toBeNull();
    expect(state.rounds[0]!.pickedCardIds[gk1Pt.id]).toBeUndefined();
    expect(state.currentTurn?.side).toBe('RED');

    // Хост возвращает действие через REDO
    const redoRes = applyDraftAction(state, { type: 'REDO' }, HOST_RED);
    expect(redoRes.ok).toBe(true);
    state = redoRes.state;
    expect(state.players.RED.budget).toBe(99);
    expect(state.players.RED.slots.GK?.id).toBe(gk1Pt.id);
    expect(state.currentTurn?.side).toBe('BLUE');
  });

  it('возвращает ожидание выбора слота (pendingSlotSelection) для мультипозиционной карты и завершает через SELECT_SLOT', () => {
    const formation = FORMATIONS['4-2-1-3'];
    const basePack = generateDraftPack(formation, { seed: 505 });

    const multiCard: DraftCard = {
      id: 'multi-cdm-cam-test',
      basePlayerId: 'multi_test_player',
      name: 'Hybrid Midfielder',
      ovr: 90,
      positions: ['CDM', 'CAM'],
      clubId: 'rma',
      clubName: 'Real Madrid',
      leagueId: 'laliga',
      leagueName: 'LALIGA',
      nationId: 'en',
      nationName: 'Англия',
      cardType: 'PROMO',
      tierCost: 10,
      coinPrice: 500000,
    };

    // Помещаем мультипозиционную карту в Раунд 3 (CDM + CDM + CAM)
    const customPack: GeneratedDraftPack = {
      ...basePack,
      rounds: basePack.rounds.map((round, idx) => {
        if (idx !== 2) return round;
        const cards = [...round.cards];
        cards[0] = multiCard;
        return { ...round, cards };
      }),
    };

    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        initialControlMode: 'HOST_ONLY',
        roundIntroMs: 0,
      },
      pack: customPack,
      seed: 505,
    });

    // Быстро доигрываем Раунды 1 и 2, используя getCardPickability
    while (state.currentRoundIndex < 2) {
      const round = state.rounds[state.currentRoundIndex]!;
      const turn = state.currentTurn!;
      if (turn.type === 'BAN') {
        const card = round.cards.find(
          (c) => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id],
        )!;
        const banRes = applyDraftAction(
          state,
          { type: 'BAN_CARD', cardId: card.id },
          HOST_ONLY_ACTOR,
        );
        expect(banRes.ok).toBe(true);
        state = banRes.state;
      } else {
        const card = [...round.cards]
          .sort((a, b) => a.tierCost - b.tierCost)
          .find((c) => getCardPickability(state, c.id).allowed)!;
        const pickRes = applyDraftAction(
          state,
          { type: 'PICK_CARD', cardId: card.id },
          HOST_ONLY_ACTOR,
        );
        expect(pickRes.ok).toBe(true);
        state = pickRes.state;
        if (pickRes.ok && pickRes.awaitingSlotSelection && state.pendingSlotSelection) {
          const selectSlotRes = applyDraftAction(
            state,
            { type: 'SELECT_SLOT', slotId: state.pendingSlotSelection.eligibleSlotIds[0]! },
            HOST_ONLY_ACTOR,
          );
          expect(selectSlotRes.ok).toBe(true);
          state = selectSlotRes.state;
        }
      }
    }

    // В Раунде 3 пропускаем 4 бана (не баним multiCard, она на индексе 0)
    for (let i = 0; i < 4; i += 1) {
      const banCard = state.rounds[2]!.cards[25 + i]!;
      state = applyDraftAction(state, { type: 'BAN_CARD', cardId: banCard.id }, HOST_ONLY_ACTOR).state;
    }

    expect(state.currentTurn?.type).toBe('PICK');
    const activeSide = state.currentTurn!.side;
    const budgetBefore = state.players[activeSide].budget;

    // Выбираем мультипозиционную карту CDM/CAM без указания slotId
    const multiPickRes = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: multiCard.id },
      HOST_ONLY_ACTOR,
    );
    expect(multiPickRes.ok).toBe(true);
    if (multiPickRes.ok) {
      expect(multiPickRes.awaitingSlotSelection).toBe(true);
    }
    state = multiPickRes.state;
    expect(state.pendingSlotSelection).not.toBeNull();
    expect(state.pendingSlotSelection?.eligibleSlotIds).toEqual(['CDM_1', 'CAM']);
    // Бюджет ещё не списан до подтверждения слота
    expect(state.players[activeSide].budget).toBe(budgetBefore);

    // Подтверждаем выбор слота CAM через SELECT_SLOT
    const selectRes = applyDraftAction(
      state,
      { type: 'SELECT_SLOT', slotId: 'CAM' },
      HOST_ONLY_ACTOR,
    );
    expect(selectRes.ok).toBe(true);
    state = selectRes.state;
    expect(state.pendingSlotSelection).toBeNull();
    expect(state.players[activeSide].slots.CAM?.id).toBe(multiCard.id);
    expect(state.players[activeSide].budget).toBe(budgetBefore - 10);
  });

  it('строго запрещает брать более одного вратаря (GK) и ставить второго GK в защиту (CB)', () => {
    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        initialControlMode: 'HOST_ONLY',
        roundIntroMs: 0,
      },
      seed: 606,
    });

    // Проходим 4 бана
    for (let i = 0; i < 4; i += 1) {
      const card = state.rounds[0]!.cards[25 + i]!;
      state = applyDraftAction(state, { type: 'BAN_CARD', cardId: card.id }, HOST_ONLY_ACTOR).state;
    }

    const availableGks = state.rounds[0]!.cards.filter(
      (c) => c.positions.includes('GK') && !state.rounds[0]!.bannedCardIds.includes(c.id),
    );
    expect(availableGks.length).toBeGreaterThanOrEqual(4);

    // 1-й пик RED = GK #1, 1-й пик BLUE = GK #2
    state = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: availableGks[0]!.id },
      HOST_ONLY_ACTOR,
    ).state;
    state = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: availableGks[1]!.id },
      HOST_ONLY_ACTOR,
    ).state;

    // Промежуточные 1+1 бан
    const banCandidates = state.rounds[0]!.cards.filter(
      (c) =>
        !state.rounds[0]!.bannedCardIds.includes(c.id) &&
        !state.rounds[0]!.pickedCardIds[c.id] &&
        !c.positions.includes('GK'),
    );
    state = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: banCandidates[0]!.id },
      HOST_ONLY_ACTOR,
    ).state;
    state = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: banCandidates[1]!.id },
      HOST_ONLY_ACTOR,
    ).state;

    // Теперь фаза добора CB (шаг 9 = A:PICK = RED, у которого слот GK уже занят): попытка взять ещё одного GK должна быть заблокирована!
    expect(state.currentTurn?.side).toBe('RED');
    expect(state.currentTurn?.type).toBe('PICK');
    const secondGkAttempt = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: availableGks[2]!.id },
      HOST_ONLY_ACTOR,
    );
    expect(secondGkAttempt.ok).toBe(false);
    if (!secondGkAttempt.ok) {
      expect(secondGkAttempt.error).toBe('GK_LIMIT_REACHED');
    }
    expect(getCardPickability(state, availableGks[2]!.id).allowed).toBe(false);
  });
});
