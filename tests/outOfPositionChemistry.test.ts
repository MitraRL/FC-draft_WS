import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  assignCardsToFormationSlots,
  calculateTeamChemistry,
  evaluateSlottedSquadChemistry,
  getCardChemistryType,
  isCardInSlotPosition,
  previewCardImpact,
} from '../shared/engine/chemistryEngine';
import {
  applyDraftAction,
  createInitialDraftState,
  getCardPickability,
} from '../shared/engine/draftEngine';
import { FORMATIONS } from '../shared/formations';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import { authorizeCloudPlayerAction } from '../shared/cloudRealtime';
import type { DraftCard, DraftState, FormationSlot, Position } from '../shared/types';
import { TacticalPitch } from '../src/components/TacticalPitch';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

function makeCard(
  overrides: Partial<DraftCard> & { id: string; positions: Position[] },
): DraftCard {
  return {
    id: overrides.id,
    basePlayerId: overrides.basePlayerId ?? `base_${overrides.id}`,
    name: overrides.name ?? overrides.id,
    ovr: overrides.ovr ?? 85,
    positions: overrides.positions,
    clubId: overrides.clubId ?? 'club_real',
    clubName: overrides.clubName ?? 'Real Madrid',
    leagueId: overrides.leagueId ?? 'league_laliga',
    leagueName: overrides.leagueName ?? 'LALIGA EA SPORTS',
    nationId: overrides.nationId ?? 'nation_fr',
    nationName: overrides.nationName ?? 'France',
    cardType: overrides.cardType ?? 'STANDARD',
    tierCost: overrides.tierCost ?? 5,
    coinPrice: overrides.coinPrice ?? 50_000,
    isTradeable: true,
    rarityId: overrides.rarityId,
    rarityName: overrides.rarityName,
    chemType: overrides.chemType,
  };
}

function getSlot(formationId: '4-2-1-3' | '4-4-2', slotId: string): FormationSlot {
  return FORMATIONS[formationId].slots.find((s) => s.slotId === slotId)!;
}

describe('Строгая проверка позиции в сыгранности, свободный пик и ручной SWAP_SLOTS', () => {
  it('чистый LB на слоте RB получает строго 0/3 и даёт 0 вклада в клуб/лигу/нацию партнёров (граничный кейс клуба: 1 в позиции -> 0 бонуса)', () => {
    const formation = FORMATIONS['4-2-1-3'];
    const pureLb = makeCard({
      id: 'pure-lb-real-fr',
      positions: ['LB'],
      clubId: 'real_madrid',
      leagueId: 'laliga',
      nationId: 'fr',
    });
    const sameClubCb = makeCard({
      id: 'cb-real-fr',
      positions: ['CB'],
      clubId: 'real_madrid',
      leagueId: 'laliga',
      nationId: 'fr',
    });
    const extraLaLigaCb = makeCard({
      id: 'cb-barca-es',
      positions: ['CB'],
      clubId: 'barcelona',
      leagueId: 'laliga',
      nationId: 'es',
    });

    // Строгое совпадение позиций (без мягких совпадений LB/RB, LW/RW, LM/LW)
    expect(isCardInSlotPosition(pureLb, 'LB')).toBe(true);
    expect(isCardInSlotPosition(pureLb, 'RB')).toBe(false);
    expect(isCardInSlotPosition(makeCard({ id: 'lm', positions: ['LM'] }), 'LW')).toBe(false);
    expect(isCardInSlotPosition(makeCard({ id: 'lw', positions: ['LW'] }), 'RW')).toBe(false);

    // Ставим чистого LB на слот RB рядом с одноклубником и соотечественником CB + ещё одним игроком LaLiga
    const outRes = calculateTeamChemistry([
      { slot: getSlot('4-2-1-3', 'RB'), card: pureLb },
      { slot: getSlot('4-2-1-3', 'CB_1'), card: sameClubCb },
      { slot: getSlot('4-2-1-3', 'CB_2'), card: extraLaLigaCb },
    ]);

    const lbEntry = outRes.cards.find((c) => c.cardId === pureLb.id)!;
    const cbEntry = outRes.cards.find((c) => c.cardId === sameClubCb.id)!;

    // 1. Чистый LB на RB -> строго 0/3 и inPosition=false
    expect(lbEntry.inPosition).toBe(false);
    expect(lbEntry.chemistry).toBe(0);
    expect(lbEntry.clubPoints).toBe(0);
    expect(lbEntry.leaguePoints).toBe(0);
    expect(lbEntry.nationPoints).toBe(0);

    // 2. Вклад LB в счётчики команды строго 0:
    //    - Клуб real_madrid: только 1 игрок в позиции (CB_1), порог 2 НЕ достигнут -> clubPoints = 0!
    //    - Лига laliga: только 2 игрока в позиции (CB_1 + CB_2), порог 3 НЕ достигнут -> leaguePoints = 0!
    //    - Нация fr: только 1 игрок в позиции (CB_1), порог 2 НЕ достигнут -> nationPoints = 0!
    expect(outRes.clubCounts['real_madrid']).toBe(1);
    expect(outRes.leagueCounts['laliga']).toBe(2);
    expect(outRes.nationCounts['fr']).toBe(1);
    expect(cbEntry.inPosition).toBe(true);
    expect(cbEntry.clubPoints).toBe(0);
    expect(cbEntry.leaguePoints).toBe(0);
    expect(cbEntry.nationPoints).toBe(0);
    expect(cbEntry.chemistry).toBe(0);
    expect(outRes.totalChemistry).toBe(0);

    // Проверка evaluateSlottedSquadChemistry при пустом LB (НЕ подменяет RB на пустой LB!)
    const slottedWithEmptyLb = evaluateSlottedSquadChemistry(
      {
        LB: null,
        RB: pureLb,
        CB_1: sameClubCb,
        CB_2: extraLaLigaCb,
      },
      formation,
    );
    expect(slottedWithEmptyLb.totalChemistry).toBe(0);
    expect(slottedWithEmptyLb.inPositionCount).toBe(2);
    expect(slottedWithEmptyLb.chemistry.cards.find((c) => c.slotId === 'RB')?.inPosition).toBe(false);
    expect(slottedWithEmptyLb.chemistry.cards.find((c) => c.slotId === 'RB')?.chemistry).toBe(0);

    // А когда этот же LB встаёт на свой слот LB -> сразу появляются клуб (2 -> +1), лига (3 -> +1), нация (2 -> +1) = 3/3!
    const inRes = evaluateSlottedSquadChemistry(
      {
        LB: pureLb,
        RB: null,
        CB_1: sameClubCb,
        CB_2: extraLaLigaCb,
      },
      formation,
    );
    expect(inRes.chemistry.clubCounts['real_madrid']).toBe(2);
    expect(inRes.chemistry.leagueCounts['laliga']).toBe(3);
    expect(inRes.chemistry.nationCounts['fr']).toBe(2);
    expect(inRes.chemistry.cards.find((c) => c.slotId === 'LB')?.chemistry).toBe(3);
    expect(inRes.chemistry.cards.find((c) => c.slotId === 'CB_1')?.chemistry).toBe(3);
    expect(inRes.chemistry.cards.find((c) => c.slotId === 'CB_2')?.chemistry).toBe(1);
    expect(inRes.totalChemistry).toBe(7);
  });

  it('Icon, Hero и Hall of FUT вне своей позиции получают 0/3 и дают строго 0 линков партнёрам', () => {
    const iconLb = makeCard({
      id: 'icon-lb',
      positions: ['LB'],
      clubId: '112658',
      leagueId: 'icons',
      nationId: 'fr',
      cardType: 'ICON',
      rarityId: 12,
    });
    const heroLw = makeCard({
      id: 'hero-lw',
      positions: ['LW'],
      clubId: '114605',
      leagueId: 'epl',
      nationId: 'en',
      cardType: 'HERO',
      rarityId: 18,
    });
    const hofRw = makeCard({
      id: 'hof-rw',
      positions: ['RW'],
      clubId: '132794',
      leagueId: 'epl',
      nationId: 'en',
      cardType: 'PROMO',
      rarityId: 10,
      rarityName: 'Hall of FUT: Unleashed',
    });
    expect(getCardChemistryType(iconLb)).toBe('icon');
    expect(getCardChemistryType(heroLw)).toBe('hero');
    expect(getCardChemistryType(hofRw)).toBe('hall_of_fut');

    // Обычные партнёры в позиции: 1 француз + 1 англичанин из EPL
    const eplFrCb = makeCard({
      id: 'cb-epl-fr',
      positions: ['CB'],
      clubId: 'arsenal',
      leagueId: 'epl',
      nationId: 'fr',
    });
    const eplEnCb = makeCard({
      id: 'cb-epl-en',
      positions: ['CB'],
      clubId: 'liverpool',
      leagueId: 'epl',
      nationId: 'en',
    });

    // Все три спецкарты поставлены НЕ на свои позиции (LB -> RB, LW -> ST, RW -> LW)
    const outRes = calculateTeamChemistry([
      { slot: getSlot('4-2-1-3', 'RB'), card: iconLb },
      { slot: getSlot('4-2-1-3', 'ST'), card: heroLw },
      { slot: getSlot('4-2-1-3', 'LW'), card: hofRw },
      { slot: getSlot('4-2-1-3', 'CB_1'), card: eplFrCb },
      { slot: getSlot('4-2-1-3', 'CB_2'), card: eplEnCb },
    ]);

    for (const specialId of [iconLb.id, heroLw.id, hofRw.id]) {
      const entry = outRes.cards.find((c) => c.cardId === specialId)!;
      expect(entry.inPosition).toBe(false);
      expect(entry.chemistry).toBe(0);
    }

    // Ни одна из вне-позиционных спецкарт не дала ни +1 к лиге, ни +1 к нации, ни allLeaguesBonus!
    // В EPL в позиции только 2 игрока (CB_1 и CB_2 < 3), в FR только 1 (< 2), в EN только 1 (< 2) -> итог 0!
    expect(outRes.leagueCounts['epl']).toBe(2);
    expect(outRes.nationCounts['fr']).toBe(1);
    expect(outRes.nationCounts['en']).toBe(1);
    expect(outRes.totalChemistry).toBe(0);

    // Стоит поставить их на родные позиции — все 3 получают 3/3 и раздают +1 лиги / +1 нации по правилам EA FC 27
    const inRes = calculateTeamChemistry([
      { slot: getSlot('4-2-1-3', 'LB'), card: iconLb },
      { slot: getSlot('4-2-1-3', 'LW'), card: heroLw },
      { slot: getSlot('4-2-1-3', 'RW'), card: hofRw },
      { slot: getSlot('4-2-1-3', 'CB_1'), card: eplFrCb },
      { slot: getSlot('4-2-1-3', 'CB_2'), card: eplEnCb },
    ]);
    // EPL: 2 CB + Hero (+1) + HoF (+1) + Icon allLeagues (+1) = 5 -> +2 league points!
    // FR: CB_1 + Icon (+1) = 2 -> +1 nation; EN: CB_2 + Hero (+1) + HoF (+1) = 3 -> +1 nation!
    expect(inRes.leagueCounts['epl']).toBe(5);
    expect(inRes.nationCounts['fr']).toBe(2);
    expect(inRes.nationCounts['en']).toBe(3);
    expect(inRes.cards.find((c) => c.cardId === eplFrCb.id)?.chemistry).toBe(3);
    expect(inRes.cards.find((c) => c.cardId === eplEnCb.id)?.chemistry).toBe(3);
    expect(inRes.totalChemistry).toBe(15);
  });

  it('разрешает выбрать двух чистых LB в раунде LB + RB: первый встаёт на LB с химией, второй на RB с 0/3 и без линков', () => {
    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        startingBudget: 100,
        firstTurnSide: 'RED',
        initialControlMode: 'HOST_ONLY',
        roundIntroMs: 0,
      },
      sourceCards: realCards,
      seed: 2777,
    });

    // Быстро проходим Раунд 1 (12 ходов) до Раунда 2 (LB + RB)
    while (state.currentRoundIndex === 0 && state.currentTurn) {
      const round = state.rounds[0]!;
      const available = round.cards.filter(
        (c) => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id],
      );
      if (state.currentTurn.type === 'BAN') {
        const target = available.find((c) => !c.positions.includes('GK'))!;
        state = applyDraftAction(state, { type: 'BAN_CARD', cardId: target.id }, { isHost: true }).state;
      } else {
        const target = state.currentTurn.requiredPosition === 'GK'
          ? available.find((c) => c.positions.includes('GK'))!
          : available.find((c) => c.positions.includes('CB') && !c.positions.includes('GK'))!;
        state = applyDraftAction(state, { type: 'PICK_CARD', cardId: target.id }, { isHost: true }).state;
      }
    }

    expect(state.currentRoundIndex).toBe(1);
    expect(state.rounds[1]!.positions).toEqual(['LB', 'RB']);

    // Внедряем два чистых LB (одной нации и клуба с CB_1 RED для проверки отсутствия линков от 2-го LB)
    const redCb1 = state.players.RED.slots.CB_1!;
    const pureLb1 = makeCard({
      id: 'pure-lb-one',
      basePlayerId: 'pure_lb_one',
      name: 'Pure Left Back One',
      positions: ['LB'],
      clubId: redCb1.clubId,
      clubName: redCb1.clubName,
      leagueId: redCb1.leagueId,
      leagueName: redCb1.leagueName,
      nationId: redCb1.nationId,
      nationName: redCb1.nationName,
      tierCost: 5,
    });
    const pureLb2 = makeCard({
      id: 'pure-lb-two',
      basePlayerId: 'pure_lb_two',
      name: 'Pure Left Back Two',
      positions: ['LB'],
      clubId: redCb1.clubId,
      clubName: redCb1.clubName,
      leagueId: redCb1.leagueId,
      leagueName: redCb1.leagueName,
      nationId: redCb1.nationId,
      nationName: redCb1.nationName,
      tierCost: 5,
    });
    state = {
      ...state,
      rounds: state.rounds.map((r, idx) =>
        idx === 1
          ? { ...r, cards: [pureLb1, pureLb2, ...r.cards.slice(2)] }
          : r,
      ),
    };

    // Проходим 4 стартовых бана Р2 (не баним pureLb1 и pureLb2)
    for (let i = 0; i < 4; i += 1) {
      const banCard = state.rounds[1]!.cards[20 + i]!;
      state = applyDraftAction(state, { type: 'BAN_CARD', cardId: banCard.id }, { isHost: true }).state;
    }

    // Шаг 5 (B:PICK -> BLUE или RED в зависимости от ALTERNATING): доходим до пиков RED
    // При ALTERNATING Р2 начинает BLUE (A=BLUE, B=RED), поэтому шаг 5 = RED:PICK!
    expect(state.currentTurn?.type).toBe('PICK');
    const pickerSide = state.currentTurn!.side;

    // 1-й пик: чистый LB #1 -> встаёт на LB
    const pick1Check = getCardPickability(state, pureLb1.id);
    expect(pick1Check.allowed).toBe(true);
    const pick1Res = applyDraftAction(state, { type: 'PICK_CARD', cardId: pureLb1.id }, { isHost: true });
    expect(pick1Res.ok).toBe(true);
    state = pick1Res.state;
    expect(state.players[pickerSide].slots.LB?.id).toBe(pureLb1.id);

    // Ход соперника (пик 1) + 2 промежуточных бана -> наступает 2-й пик стороны pickerSide
    while (state.currentTurn && !(state.currentTurn.side === pickerSide && state.currentTurn.type === 'PICK')) {
      const r2 = state.rounds[1]!;
      const avail = r2.cards.filter(
        (c) =>
          c.id !== pureLb2.id &&
          !r2.bannedCardIds.includes(c.id) &&
          !r2.pickedCardIds[c.id],
      );
      const actType = state.currentTurn.type === 'BAN' ? 'BAN_CARD' : 'PICK_CARD';
      const res = applyDraftAction(state, { type: actType, cardId: avail[0]!.id }, { isHost: true });
      expect(res.ok).toBe(true);
      state = res.state;
      if (state.pendingSlotSelection) {
        state = applyDraftAction(
          state,
          { type: 'SELECT_SLOT', slotId: state.pendingSlotSelection.eligibleSlotIds[0]! },
          { isHost: true },
        ).state;
      }
    }

    // Превью наведения на 2-го чистого LB (когда LB уже занят чистым LB): дельта 0, 0 линков!
    const hoverPreview = previewCardImpact(
      Object.values(state.players[pickerSide].slots).filter((c): c is DraftCard => Boolean(c)),
      pureLb2,
      state.players[pickerSide].formation,
      {
        currentSlots: state.players[pickerSide].slots,
        roundSlotIds: state.rounds[1]!.slotIds,
      },
    );
    expect(hoverPreview.chemistryDelta).toBe(0);
    expect(hoverPreview.linkedCardIds).toHaveLength(0);

    // 2-й пик: второй чистый LB НЕ заблокирован — свободно выбирается и ставится на RB с 0/3 и без линков!
    const pick2Check = getCardPickability(state, pureLb2.id);
    expect(pick2Check.allowed).toBe(true);
    expect(pick2Check.isOutOfPosition).toBe(true);

    const pick2Res = applyDraftAction(state, { type: 'PICK_CARD', cardId: pureLb2.id }, { isHost: true });
    expect(pick2Res.ok).toBe(true);
    state = pick2Res.state;

    const player = state.players[pickerSide];
    expect(player.slots.LB?.id).toBe(pureLb1.id);
    expect(player.slots.RB?.id).toBe(pureLb2.id);

    const lbChem = player.optimalSquad.chemistry.cards.find((c) => c.slotId === 'LB')!;
    const rbChem = player.optimalSquad.chemistry.cards.find((c) => c.slotId === 'RB')!;
    expect(lbChem.cardId).toBe(pureLb1.id);
    expect(lbChem.inPosition).toBe(true);
    expect(lbChem.chemistry).toBeGreaterThan(0);

    expect(rbChem.cardId).toBe(pureLb2.id);
    expect(rbChem.inPosition).toBe(false);
    expect(rbChem.chemistry).toBe(0);

    // assignCardsToFormationSlots также ставит 1-го LB на LB (в позиции) и 2-го LB на RB (0/3, вне позиции)
    const assigned = assignCardsToFormationSlots([pureLb1, pureLb2], '4-2-1-3');
    expect(assigned.slots.LB).not.toBeNull();
    expect(assigned.optimalSquad.inPositionCount).toBe(1);
    const outCards = assigned.optimalSquad.chemistry.cards.filter((c) => !c.inPosition);
    expect(outCards).toHaveLength(1);
    expect(outCards[0]!.chemistry).toBe(0);

    // Рендер TacticalPitch показывает оранжево-красный маркер «!» и data-in-position="false" у карты вне позиции
    const pitchHtml = renderToStaticMarkup(
      React.createElement(TacticalPitch, {
        layout: 'broadcast',
        side: pickerSide,
        player,
        formation: player.formation,
        currentRoundSlotIds: [],
        isActiveTurn: false,
        isMySide: true,
        highlightedLinks: new Map(),
        hoveredCard: null,
      }),
    );
    expect(pitchHtml).toContain('data-out-of-position="true"');
    expect(pitchHtml).toContain('data-in-position="false"');
  });

  it('ручной SWAP_SLOTS (LB ↔ RB) мгновенно обнуляет химию и линки, обратный свап всё возвращает, а publicSnapshot (< 50 КБ) синхронизирует 1-в-1', () => {
    const pureLb = makeCard({
      id: 'swap-lb',
      positions: ['LB'],
      clubId: 'psg',
      leagueId: 'ligue1',
      nationId: 'pt',
    });
    const pureRb = makeCard({
      id: 'swap-rb',
      positions: ['RB'],
      clubId: 'psg',
      leagueId: 'ligue1',
      nationId: 'ma',
    });
    const psgCb = makeCard({
      id: 'swap-cb1',
      positions: ['CB'],
      clubId: 'psg',
      leagueId: 'ligue1',
      nationId: 'br',
    });
    const ptCb = makeCard({
      id: 'swap-cb2',
      positions: ['CB'],
      clubId: 'benfica',
      leagueId: 'liga_pt',
      nationId: 'pt',
    });

    const baseState: DraftState = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        firstTurnSide: 'RED',
      },
      sourceCards: realCards,
      seed: 7744,
    });

    // Заполняем слоты RED на родные позиции
    const seededRed = {
      ...baseState.players.RED,
      slots: {
        ...baseState.players.RED.slots,
        LB: pureLb,
        RB: pureRb,
        CB_1: psgCb,
        CB_2: ptCb,
      },
    };
    seededRed.optimalSquad = evaluateSlottedSquadChemistry(seededRed.slots, seededRed.formation);
    let state: DraftState = {
      ...baseState,
      players: { ...baseState.players, RED: seededRed },
    };

    // Исходно: 3 игрока PSG/Ligue 1 (LB, RB, CB_1) -> клуб +1, лига +1; 2 португальца (LB, CB_2) -> нация +1!
    // LB: 1(club)+1(league)+1(nation)=3, RB: 1+1=2, CB_1: 1+1=2, CB_2: 1(nation)=1 -> сумма = 8!
    expect(state.players.RED.optimalSquad.totalChemistry).toBe(8);
    expect(state.players.RED.optimalSquad.inPositionCount).toBe(4);

    // Чужой игрок (BLUE) не может переставлять слоты RED
    const forbiddenSwap = applyDraftAction(
      state,
      { type: 'SWAP_SLOTS', side: 'RED', fromSlotId: 'LB', toSlotId: 'RB' },
      { isHost: false, actorSide: 'BLUE' },
    );
    expect(forbiddenSwap.ok).toBe(false);
    if (!forbiddenSwap.ok) {
      expect(forbiddenSwap.error).toBe('UNAUTHORIZED_ACTION');
    }

    // Проверка авторизации SWAP_SLOTS в облачном протоколе для гостя
    const cloudAuth = authorizeCloudPlayerAction(
      {
        pin: '1234',
        clientId: 'guest-1',
        action: { type: 'SWAP_SLOTS', side: 'BLUE', fromSlotId: 'LB', toSlotId: 'RB' },
      },
      '1234',
    );
    expect(cloudAuth.ok).toBe(true);

    // Ручной свап LB ↔ RB на стороне RED -> оба крайка встают не на свои позиции!
    const swappedRes = applyDraftAction(
      state,
      { type: 'SWAP_SLOTS', side: 'RED', fromSlotId: 'LB', toSlotId: 'RB' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(swappedRes.ok).toBe(true);
    state = swappedRes.state;

    expect(state.players.RED.manualSlotArrangement).toBe(true);
    expect(state.players.RED.slots.LB?.id).toBe(pureRb.id);
    expect(state.players.RED.slots.RB?.id).toBe(pureLb.id);
    expect(state.players.RED.optimalSquad.inPositionCount).toBe(2);
    // У LB и RB химия 0/3 и 0 линков -> CB_1 остаётся единственным игроком PSG/Ligue 1 (0), CB_2 единственным PT (0) -> итог 0!
    expect(state.players.RED.optimalSquad.totalChemistry).toBe(0);
    expect(state.players.RED.optimalSquad.chemistry.cards.find((c) => c.slotId === 'LB')).toMatchObject({
      inPosition: false,
      chemistry: 0,
    });
    expect(state.players.RED.optimalSquad.chemistry.cards.find((c) => c.slotId === 'RB')).toMatchObject({
      inPosition: false,
      chemistry: 0,
    });

    // Проверяем publicSnapshot (< 50 КБ) и гидрацию для гостя и наблюдателя (?watch=)
    const pubSnap = buildPublicDraftSnapshot(state, {
      roomId: 'SWAP0001',
      stateVersion: 4,
      spectatorCount: 3,
    });
    expect(Buffer.byteLength(JSON.stringify(pubSnap), 'utf8')).toBeLessThan(50_000);
    const hydrated = hydratePublicSnapshotToRoomSnapshot(pubSnap);
    expect(hydrated.draft!.players.RED.manualSlotArrangement).toBe(true);
    expect(hydrated.draft!.players.RED.slots.LB?.id).toBe(pureRb.id);
    expect(hydrated.draft!.players.RED.slots.RB?.id).toBe(pureLb.id);
    expect(hydrated.draft!.players.RED.optimalSquad.totalChemistry).toBe(0);
    expect(
      hydrated.draft!.players.RED.optimalSquad.chemistry.cards.find((c) => c.slotId === 'RB')?.inPosition,
    ).toBe(false);

    // Обратный свап LB ↔ RB мгновенно возвращает химию 8/33 и все 4 игрока в позиции!
    const restoredRes = applyDraftAction(
      state,
      { type: 'SWAP_SLOTS', side: 'RED', fromSlotId: 'LB', toSlotId: 'RB' },
      { isHost: true, actorSide: 'RED' },
    );
    expect(restoredRes.ok).toBe(true);
    expect(restoredRes.state.players.RED.slots.LB?.id).toBe(pureLb.id);
    expect(restoredRes.state.players.RED.slots.RB?.id).toBe(pureRb.id);
    expect(restoredRes.state.players.RED.optimalSquad.inPositionCount).toBe(4);
    expect(restoredRes.state.players.RED.optimalSquad.totalChemistry).toBe(8);
  });
});
