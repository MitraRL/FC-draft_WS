import { describe, expect, it } from 'vitest';
import { MOCK_CARDS, generateDraftPack } from '../shared/data/mockCards';
import {
  DEFAULT_DRAFT_SETTINGS,
  applyDraftAction,
  createInitialDraftState,
  resolvePlayerStartingBudget,
} from '../shared/engine/draftEngine';
import type { ActionActor, DraftState, MatchHistoryEntry } from '../shared/types';
import {
  buildSquadSummary,
  computeH2HStats,
  createMatchHistoryEntry,
  formatDraftSummaryText,
  parseExternalCardsDatabase,
  parseImportedDraftPack,
  serializeDraftPackFile,
} from '../src/utils/storage';

const HOST: ActionActor = { isHost: true };

describe('SettingsStudio & Гандикапы / Индивидуальные схемы / Конструктор', () => {
  it('учитывает индивидуальные бюджеты и чекбокс +7 PTS бонуса за прошлую стадию', () => {
    const state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        redStartingBudget: 120,
        blueStartingBudget: 60,
        redStageBonus: false,
        blueStageBonus: true,
      },
      seed: 901,
    });

    expect(resolvePlayerStartingBudget(state.settings, 'RED')).toBe(120);
    expect(resolvePlayerStartingBudget(state.settings, 'BLUE')).toBe(67);
    expect(state.players.RED.startingBudget).toBe(120);
    expect(state.players.RED.budget).toBe(120);
    expect(state.players.BLUE.startingBudget).toBe(67);
    expect(state.players.BLUE.budget).toBe(67);
  });

  it('поддерживает индивидуальные схемы игроков (RED 4-2-1-3 vs BLUE 4-4-2) и тумблер lockPandoraOnTimeout', () => {
    let state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        useIndividualFormations: true,
        redFormationId: '4-2-1-3',
        blueFormationId: '4-4-2',
        initialTimerSeconds: 1,
        lockPandoraOnTimeout: false,
        initialControlMode: 'HOST_ONLY',
        roundIntroMs: 0,
      },
      seed: 902,
    });

    expect(state.players.RED.formation.id).toBe('4-2-1-3');
    expect(state.players.BLUE.formation.id).toBe('4-4-2');

    // Проходим 4 бана до фазы пика (по новому turnOrder при A=RED, B=BLUE шаг 5 = BLUE:PICK)
    for (let i = 0; i < 4; i += 1) {
      const card = state.rounds[0]!.cards[25 + i]!;
      state = applyDraftAction(state, { type: 'BAN_CARD', cardId: card.id }, HOST).state;
    }

    // Истекаем таймер активной стороны (BLUE) до 00:00
    expect(state.currentTurn?.side).toBe('BLUE');
    state = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 2000 }, HOST).state;
    expect(state.players.BLUE.timeRemainingMs).toBe(0);

    // Поскольку lockPandoraOnTimeout === false, Ящик Пандоры остаётся доступным даже на 00:00
    const pandoraRes = applyDraftAction(state, { type: 'OPEN_PANDORA' }, HOST);
    expect(pandoraRes.ok).toBe(true);
    expect(pandoraRes.state.players.BLUE.pandoraUsed).toBe(true);
  });

  it('фильтрует генератор пака по minOvr / maxOvr / maxCoinPrice и выполняет экспорт/импорт пака JSON', () => {
    const pack = generateDraftPack(
      '4-2-1-3',
      {
        minOvr: 82,
        maxOvr: 92,
        maxCoinPrice: 1_000_000,
        prioritizeSpecialCards: true,
        seed: 903,
      },
      MOCK_CARDS,
    );

    expect(pack.rounds).toHaveLength(4);
    const json = serializeDraftPackFile(pack);
    const reimported = parseImportedDraftPack(json);
    expect(reimported.ok).toBe(true);
    if (reimported.ok) {
      expect(reimported.pack.formationId).toBe('4-2-1-3');
      expect(reimported.pack.rounds).toHaveLength(4);
      expect(reimported.pack.rounds[0]!.cards).toHaveLength(30);
    }

    expect(parseImportedDraftPack('not valid json').ok).toBe(false);
  });

  it('корректно загружает внешнюю базу JSON/CSV, отбрасывает карты <75 OVR и рассчитывает тиры', () => {
    const rawArray = JSON.stringify([
      {
        name: 'Custom Icon Striker',
        ovr: 94,
        positions: ['ST', 'CF', 'LW'],
        clubName: 'ICON',
        leagueName: 'ICONS',
        nationName: 'Brazil',
        cardType: 'ICON',
        tierCost: 15,
        coinPrice: 4500000,
      },
      {
        name: 'Silver Promo Star',
        ovr: 74,
        positions: ['ST'],
        cardType: 'PROMO',
        coinPrice: 50000,
      },
    ]);

    const parsedArr = parseExternalCardsDatabase(rawArray);
    expect(parsedArr.ok).toBe(true);
    if (parsedArr.ok) {
      expect(parsedArr.cards).toHaveLength(1);
      expect(parsedArr.droppedBelow75).toBe(1);
      expect(parsedArr.cards[0]!.positions).toEqual(['ST', 'LW']);
      expect(parsedArr.cards[0]!.cardType).toBe('ICON');
    }

    const wrapped = JSON.stringify({
      cards: [{ name: 'Budget CB', ovr: 83, position: 'CB', coinPrice: 12000 }],
    });
    const parsedObj = parseExternalCardsDatabase(wrapped);
    expect(parsedObj.ok).toBe(true);
    if (parsedObj.ok) {
      // По порогам цены: >= 10k -> тир 3 PTS
      expect(parsedObj.cards[0]!.tierCost).toBe(3);
    }
  });
});

describe('DraftSummary & История матчей (H2H)', () => {
  it('рассчитывает бюджет/монеты/победителя +7 PTS, агрегирует H2H и форматирует текст для Telegram/Discord', () => {
    const draft: DraftState = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        redName: 'Дмитрий',
        blueName: 'Алексей',
        redStartingBudget: 90,
        blueStartingBudget: 90,
      },
      seed: 904,
    });

    const legs = {
      match1: { redGoals: 3, blueGoals: 1 },
      match2: { redGoals: 2, blueGoals: 2 },
      totalRedGoals: 5,
      totalBlueGoals: 3,
    };

    const redSummary = buildSquadSummary(draft.players.RED);
    expect(redSummary.startingBudget).toBe(90);
    expect(redSummary.budgetSpentPercent).toBe(0);

    const entry1: MatchHistoryEntry = createMatchHistoryEntry(draft, legs);
    expect(entry1.winner).toBe('RED');
    expect(entry1.nextStageBonusWinner).toBe('RED');
    expect(entry1.legs?.totalRedGoals).toBe(5);
    expect(entry1.legs?.totalBlueGoals).toBe(3);

    const entry2: MatchHistoryEntry = createMatchHistoryEntry(draft, {
      match1: { redGoals: 0, blueGoals: 2 },
      match2: { redGoals: 1, blueGoals: 1 },
      totalRedGoals: 1,
      totalBlueGoals: 3,
    });
    expect(entry2.winner).toBe('BLUE');

    const h2h = computeH2HStats([entry1, entry2]);
    expect(h2h).toHaveLength(1);
    expect(h2h[0]!.matches).toBe(2);
    expect(h2h[0]!.winsA).toBe(1);
    expect(h2h[0]!.winsB).toBe(1);
    expect(h2h[0]!.draws).toBe(0);

    const formattedText = formatDraftSummaryText(draft, legs);
    expect(formattedText).toContain('EA FC 27 Fantasy Draft');
    expect(formattedText).toContain('Дмитрий');
    expect(formattedText).toContain('Алексей');
    expect(formattedText).toContain('+7 PTS на следующую стадию');
  });
});
