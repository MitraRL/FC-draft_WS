import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  isGoalkeeperCard,
  sortOfferCardsGoalkeepersFirst,
  sortRoundCardsByTierGoalkeepersFirst,
} from '../shared/cardOrder';
import { generateDraftPack } from '../shared/data/mockCards';
import { applyDraftAction, createInitialDraftState } from '../shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import { TIER_COSTS, type DraftCard, type Position, type TierCost } from '../shared/types';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

function makeCard(id: string, positions: readonly string[], tierCost: TierCost = 15): DraftCard {
  return {
    id,
    basePlayerId: `base-${id}`,
    name: `Card ${id}`,
    ovr: 86,
    positions: positions as Position[],
    clubId: 'c1',
    clubName: 'FC Test',
    leagueId: 'l1',
    leagueName: 'League',
    nationId: 'n1',
    nationName: 'Spain',
    cardType: 'STANDARD',
    tierCost,
    coinPrice: 50000,
    isTradeable: true,
    ggRating: 85,
  };
}

describe('Сортировка линии пика: вратари (GK / ВРТ) всегда первыми (слева)', () => {
  it('0 вратарей в линии — исходный порядок карт не меняется', () => {
    const line = [
      makeCard('cb-1', ['CB']),
      makeCard('cb-2', ['CB', 'LB']),
      makeCard('cdm-1', ['CDM']),
      makeCard('st-1', ['ST']),
      makeCard('lw-1', ['LW']),
    ];

    const sorted = sortOfferCardsGoalkeepersFirst(line);
    expect(sorted.map((c) => c.id)).toEqual(['cb-1', 'cb-2', 'cdm-1', 'st-1', 'lw-1']);
  });

  it('1 вратарь в середине или в конце — переходит на индекс 0, порядок полевых сохраняется', () => {
    const middleGk = [
      makeCard('cb-a', ['CB']),
      makeCard('cb-b', ['CB']),
      makeCard('gk-mid', ['GK']),
      makeCard('cb-c', ['CB']),
      makeCard('cb-d', ['CB']),
    ];
    expect(sortOfferCardsGoalkeepersFirst(middleGk).map((c) => c.id)).toEqual([
      'gk-mid',
      'cb-a',
      'cb-b',
      'cb-c',
      'cb-d',
    ]);

    const endGk = [
      makeCard('cb-1', ['CB']),
      makeCard('cb-2', ['CB']),
      makeCard('cb-3', ['CB']),
      makeCard('cb-4', ['CB']),
      makeCard('gk-end', ['ВРТ']),
    ];
    expect(sortOfferCardsGoalkeepersFirst(endGk).map((c) => c.id)).toEqual([
      'gk-end',
      'cb-1',
      'cb-2',
      'cb-3',
      'cb-4',
    ]);
  });

  it('2 вратаря вразброс — оба уходят на позиции 0 и 1 со стабильным порядком вратарей и полевых', () => {
    const scattered = [
      makeCard('cb-first', ['CB']),
      makeCard('gk-first', ['GK']),
      makeCard('cb-second', ['CB']),
      makeCard('gk-second', ['GK']),
      makeCard('cb-third', ['CB']),
    ];

    const sorted = sortOfferCardsGoalkeepersFirst(scattered);
    expect(sorted.map((c) => c.id)).toEqual([
      'gk-first',
      'gk-second',
      'cb-first',
      'cb-second',
      'cb-third',
    ]);
  });

  it('обеспечивает 100% одинаковый порядок (ВРТ слева) у хоста, гостя 1v1 и наблюдателя и корректную работу банов/пиков по ID', () => {
    const pack = generateDraftPack('4-2-1-3', { seed: 31415 }, realCards);
    const round1 = pack.rounds[0]!;

    // В каждом 5-карточном тире раунда 1 все GK идут строго подряд начиная с индекса 0
    for (const tier of TIER_COSTS) {
      const tierLine = round1.cards.filter((c) => c.tierCost === tier);
      expect(tierLine).toHaveLength(5);
      let seenOutfield = false;
      for (const card of tierLine) {
        if (isGoalkeeperCard(card)) {
          expect(seenOutfield).toBe(false);
        } else {
          seenOutfield = true;
        }
      }
    }

    // Даже если передать кастомный несортированный пак, createInitialDraftState и buildPublicDraftSnapshot гарантируют порядок ВРТ слева
    const unsortedRound1 = {
      ...round1,
      cards: [...round1.cards].reverse(),
    };
    const hostState = createInitialDraftState({
      settings: { formationId: '4-2-1-3', appMode: 'ONLINE', initialControlMode: 'PLAYERS', roundIntroMs: 0 },
      pack: { ...pack, rounds: [unsortedRound1, ...pack.rounds.slice(1)] },
      seed: 31415,
    });

    const hostRound1Ids = hostState.rounds[0]!.cards.map((c) => c.id);
    const snapshot = buildPublicDraftSnapshot(hostState, {
      roomId: 'GKSORT01',
      stateVersion: 1,
      spectatorCount: 2,
    });
    const hydratedClient = hydratePublicSnapshotToRoomSnapshot(snapshot);
    const clientRound1Ids = hydratedClient.draft!.rounds[0]!.cards.map((c) => c.id);

    // 100% одинаковый порядок у хоста, соперника и наблюдателей
    expect(clientRound1Ids).toEqual(hostRound1Ids);

    // Проверка на каждом тире у клиента
    for (const tier of TIER_COSTS) {
      const clientTierLine = hydratedClient.draft!.rounds[0]!.cards.filter((c) => c.tierCost === tier);
      const gkCount = clientTierLine.filter((c) => isGoalkeeperCard(c)).length;
      expect(clientTierLine.slice(0, gkCount).every((c) => isGoalkeeperCard(c))).toBe(true);
      expect(clientTierLine.slice(gkCount).every((c) => !isGoalkeeperCard(c))).toBe(true);
    }

    // Проверка sortRoundCardsByTierGoalkeepersFirst на кастомной раздаче + бан/пик по card.id
    const mixedRoundCards = [
      makeCard('t15-cb1', ['CB'], 15),
      makeCard('t15-gk1', ['GK'], 15),
      makeCard('t15-cb2', ['CB'], 15),
      makeCard('t15-gk2', ['GK'], 15),
      makeCard('t15-cb3', ['CB'], 15),
      makeCard('t12-cb1', ['CB'], 12),
      makeCard('t12-cb2', ['CB'], 12),
      makeCard('t12-gk1', ['GK'], 12),
      makeCard('t12-cb3', ['CB'], 12),
      makeCard('t12-cb4', ['CB'], 12),
    ];
    const normalizedRound = sortRoundCardsByTierGoalkeepersFirst(mixedRoundCards);
    expect(normalizedRound.filter((c) => c.tierCost === 15).map((c) => c.id)).toEqual([
      't15-gk1',
      't15-gk2',
      't15-cb1',
      't15-cb2',
      't15-cb3',
    ]);
    expect(normalizedRound.filter((c) => c.tierCost === 12).map((c) => c.id)).toEqual([
      't12-gk1',
      't12-cb1',
      't12-cb2',
      't12-cb3',
      't12-cb4',
    ]);

    // Бан первой карты (вратаря на индексе 0) корректно проходит по ID
    const firstCard = hostState.rounds[0]!.cards[0]!;
    expect(isGoalkeeperCard(firstCard)).toBe(true);
    const banResult = applyDraftAction(
      hostState,
      { type: 'BAN_CARD', cardId: firstCard.id },
      { isHost: true, actorSide: 'RED' },
    );
    expect(banResult.ok).toBe(true);
    if (banResult.ok) {
      expect(banResult.state.rounds[0]!.bannedCardIds).toContain(firstCard.id);
    }
  });
});
