import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  calculateLineupChemistry,
  findOptimalSquadChemistry,
  getCardChemistryProfile,
  getCardChemistryType,
  getCardLinkTypes,
  previewCardImpact,
} from '../shared/engine/chemistryEngine';
import { createInitialDraftState } from '../shared/engine/draftEngine';
import { FORMATIONS } from '../shared/formations';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
  sanitizeCardForPublicSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, Position, SlotAssignment } from '../shared/types';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

function makeCard(overrides: Partial<DraftCard> & Pick<DraftCard, 'id' | 'positions'>): DraftCard {
  return {
    basePlayerId: overrides.basePlayerId ?? overrides.id,
    name: overrides.name ?? overrides.id,
    ovr: overrides.ovr ?? 86,
    clubId: overrides.clubId ?? 'club_default',
    clubName: overrides.clubName ?? 'Club Default',
    leagueId: overrides.leagueId ?? 'league_default',
    leagueName: overrides.leagueName ?? 'League Default',
    nationId: overrides.nationId ?? 'nation_default',
    nationName: overrides.nationName ?? 'Nation Default',
    cardType: overrides.cardType ?? 'STANDARD',
    tierCost: overrides.tierCost ?? 5,
    coinPrice: overrides.coinPrice ?? 50000,
    ...overrides,
  };
}

function assignToFormation(
  entries: Array<{ slotId: string; card: DraftCard }>,
): SlotAssignment[] {
  const formation = FORMATIONS['4-2-1-3'];
  const bySlot = new Map(entries.map((entry) => [entry.slotId, entry.card]));
  return formation.slots.map((slot) => ({
    slot,
    card: bySlot.get(slot.slotId) ?? null,
  }));
}

describe('chemistryEngine — актуальные правила EA FC 27 (без авто-тренера, Hall of FUT, Hero, Icon)', () => {
  it('строго без авто-тренера: состав из 11 обычных игроков разных клубов, лиг и наций даёт ровно 0/33', () => {
    const formation = FORMATIONS['4-2-1-3'];
    const diverseEleven = formation.slots.map((slot, idx) => ({
      slot,
      card: makeCard({
        id: `std-${idx}`,
        positions: [slot.position],
        clubId: `club_${idx}`,
        clubName: `Club ${idx}`,
        leagueId: `league_${idx}`,
        leagueName: `League ${idx}`,
        nationId: `nation_${idx}`,
        nationName: `Nation ${idx}`,
        cardType: 'STANDARD',
      }),
    }));

    const result = calculateLineupChemistry(diverseEleven);
    expect(result.totalChemistry).toBe(0);
    expect(result.inPositionCount).toBe(11);
    expect(result.appliedManager).toBeNull();
    expect(result.cards.every((c) => c.chemistry === 0)).toBe(true);

    const optimal = findOptimalSquadChemistry(
      diverseEleven.map((e) => e.card),
      formation,
    );
    expect(optimal.totalChemistry).toBe(0);
    expect(optimal.chemistry.appliedManager).toBeNull();
  });

  it('распознаёт все реальные карты Hall of FUT, Icons и Heroes в fc27_cards_db.json без ложных срабатываний', () => {
    const counts = { icon: 0, hero: 0, hall_of_fut: 0, standard: 0 };
    for (const card of realCards) {
      counts[getCardChemistryType(card)] += 1;
    }

    const expectedIcons = realCards.filter((c) => c.cardType === 'ICON').length;
    const expectedHeroes = realCards.filter((c) => c.cardType === 'HERO').length;

    expect(counts.hall_of_fut).toBeGreaterThanOrEqual(20);
    expect(counts.icon).toBeGreaterThanOrEqual(200);
    expect(counts.icon).toBe(expectedIcons);
    expect(counts.hero).toBeGreaterThanOrEqual(121);
    expect(counts.hero).toBe(expectedHeroes);
    expect(counts.standard).toBe(
      realCards.length - counts.hall_of_fut - counts.icon - counts.hero,
    );

    // Игроки TSG Hoffenheim не должны ошибочно попадать в hall_of_fut
    const hoffenheim = realCards.filter((c) => /hoffenheim/i.test(c.clubName));
    expect(hoffenheim.length).toBeGreaterThan(0);
    for (const card of hoffenheim) {
      expect(getCardChemistryType(card)).toBe('standard');
    }

    // Проверка профиля реальной карты Hall of FUT: 3/3 на позиции, +1 лига, +1 нация, 0 клуб
    const walcott = realCards.find((c) => c.id === '50496507')!;
    expect(walcott.rarityId).toBe(10);
    expect(walcott.rarityName).toBe('Hall of FUT: Unleashed');
    expect(getCardChemistryProfile(walcott)).toEqual({
      chemistryType: 'hall_of_fut',
      isAlwaysFullChemOnPosition: true,
      guaranteedChemistry: 3,
      clubLinkWeight: 0,
      leagueLinkWeight: 1,
      nationLinkWeight: 1,
      allLeaguesBonus: 0,
    });
  });

  it('Hall of FUT (реальные карты из БД): 3/3 на своей позиции, 0/3 вне позиции, вклад ровно +1 лига и +1 нация (без старого +2)', () => {
    // Theo Walcott: Hall of FUT: Unleashed (Premier League, England, RW/RM)
    const hofWalcott = realCards.find((c) => c.id === '50496507')!;
    // Hulk: Hall of FUT: Unleashed (Liga Portugal, Brazil)
    const hofHulk = realCards.find((c) => c.id === '50521010')!;
    expect(getCardChemistryType(hofWalcott)).toBe('hall_of_fut');
    expect(getCardChemistryType(hofHulk)).toBe('hall_of_fut');

    // 1. В одиночку на своей позиции (RW) -> 3/3 химии даже без совпадений
    const soloInPos = calculateLineupChemistry(
      assignToFormation([{ slotId: 'RW', card: hofWalcott }]),
    );
    expect(soloInPos.totalChemistry).toBe(3);
    expect(soloInPos.cards[0]?.chemistry).toBe(3);

    // 2. Граничный кейс лиги: 1 Hall of FUT (Premier League) + 1 обычный игрок Premier League (другой клуб/нация)
    //    Суммарно 2 по лиге -> порог 3 НЕ пробит -> у обычного игрока 0 химии (а НЕ +1, как при старом +2)
    const eplRegular1 = makeCard({
      id: 'epl-reg-1',
      positions: ['GK'],
      clubId: '1',
      clubName: 'Arsenal',
      leagueId: hofWalcott.leagueId,
      leagueName: hofWalcott.leagueName,
      nationId: '52',
      nationName: 'Argentina',
    });
    const twoEplResult = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'RW', card: hofWalcott },
        { slotId: 'GK', card: eplRegular1 },
      ]),
    );
    const twoEplById = new Map(twoEplResult.cards.map((c) => [c.cardId, c]));
    expect(twoEplResult.leagueCounts[hofWalcott.leagueId]).toBe(2);
    expect(twoEplById.get(hofWalcott.id)?.chemistry).toBe(3);
    expect(twoEplById.get('epl-reg-1')?.chemistry).toBe(0);
    expect(twoEplResult.totalChemistry).toBe(3);

    // 3. Граничный кейс лиги + нации: 1 Hall of FUT + 2 обычных игрока Premier League + 1 англичанин из другой лиги
    //    Лига: 1 (HoF) + 2 = 3 -> +1 лиги обоим EPL игрокам; Нация England: 1 (HoF) + 1 = 2 -> +1 нации англичанину
    const eplRegular2 = makeCard({
      id: 'epl-reg-2',
      positions: ['CB'],
      clubId: '9',
      clubName: 'Liverpool',
      leagueId: hofWalcott.leagueId,
      leagueName: hofWalcott.leagueName,
      nationId: '34',
      nationName: 'Netherlands',
    });
    const engOtherLeague = makeCard({
      id: 'eng-bl',
      positions: ['ST'],
      clubId: '21',
      clubName: 'FC Bayern München',
      leagueId: 'bundesliga',
      leagueName: 'Bundesliga',
      nationId: hofWalcott.nationId,
      nationName: hofWalcott.nationName,
    });
    const threeEplResult = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'RW', card: hofWalcott },
        { slotId: 'GK', card: eplRegular1 },
        { slotId: 'CB_1', card: eplRegular2 },
        { slotId: 'ST', card: engOtherLeague },
      ]),
    );
    const threeEplById = new Map(threeEplResult.cards.map((c) => [c.cardId, c]));
    expect(threeEplResult.leagueCounts[hofWalcott.leagueId]).toBe(3);
    expect(threeEplResult.nationCounts[hofWalcott.nationId]).toBe(2);
    expect(threeEplById.get(hofWalcott.id)?.chemistry).toBe(3);
    expect(threeEplById.get('epl-reg-1')?.chemistry).toBe(1);
    expect(threeEplById.get('epl-reg-2')?.chemistry).toBe(1);
    expect(threeEplById.get('eng-bl')?.chemistry).toBe(1);
    expect(threeEplResult.totalChemistry).toBe(6);

    // 4. Отличие от обычной золотой карты той же лиги/нации: золотая карта в одиночку даёт 0/3, а Hall of FUT — 3/3
    const regularSameAttrs = makeCard({
      id: 'gold-epl-eng',
      positions: ['RW'],
      clubId: '9999',
      clubName: 'Other Club',
      leagueId: hofWalcott.leagueId,
      leagueName: hofWalcott.leagueName,
      nationId: hofWalcott.nationId,
      nationName: hofWalcott.nationName,
    });
    const goldSolo = calculateLineupChemistry(
      assignToFormation([{ slotId: 'RW', card: regularSameAttrs }]),
    );
    expect(goldSolo.totalChemistry).toBe(0);
    expect(soloInPos.totalChemistry - goldSolo.totalChemistry).toBe(3);

    // 5. Две карты Hall of FUT НЕ дают клубный линк между собой по фиктивному клубу HALL OF FUT (132794)
    expect(getCardLinkTypes(hofWalcott, hofHulk)).toEqual([]);

    // 6. Hall of FUT вне позиции (на слоте GK) -> 0/3 и никакого вклада в лигу и нацию
    const outOfPos = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'GK', card: hofWalcott },
        { slotId: 'CB_1', card: eplRegular2 },
        { slotId: 'CB_2', card: makeCard({ ...eplRegular1, id: 'epl-reg-1b', positions: ['CB'] }) },
        { slotId: 'ST', card: engOtherLeague },
      ]),
    );
    const outById = new Map(outOfPos.cards.map((c) => [c.cardId, c]));
    expect(outById.get(hofWalcott.id)?.inPosition).toBe(false);
    expect(outById.get(hofWalcott.id)?.chemistry).toBe(0);
    expect(outOfPos.leagueCounts[hofWalcott.leagueId]).toBe(2);
    expect(outOfPos.nationCounts[hofWalcott.nationId]).toBe(1);
    expect(outOfPos.totalChemistry).toBe(0);
  });

  it('Icon по EA FC 27: 3/3 себе, +1 ко всем лигам состава и +1 к своей нации (1 Icon + 1 игрок той же нации = 2, а НЕ 3)', () => {
    const iconZidane = makeCard({
      id: 'icon-zidane',
      name: 'Zidane',
      ovr: 94,
      positions: ['CAM'],
      clubId: '112658',
      clubName: 'ICON',
      leagueId: 'icons',
      leagueName: 'Icons',
      nationId: 'fr',
      nationName: 'Франция',
      cardType: 'ICON',
      rarityId: 12,
    });

    const epl1 = makeCard({
      id: 'epl-1',
      positions: ['GK'],
      clubId: 'ars',
      leagueId: 'epl',
      leagueName: 'Premier League',
      nationId: 'en',
    });
    const epl2 = makeCard({
      id: 'epl-2',
      positions: ['CB'],
      clubId: 'liv',
      leagueId: 'epl',
      leagueName: 'Premier League',
      nationId: 'nl',
    });
    const laligaFr = makeCard({
      id: 'laliga-fr',
      positions: ['ST'],
      clubId: 'rma',
      leagueId: 'laliga',
      leagueName: 'LALIGA',
      nationId: 'fr',
      nationName: 'Франция',
    });
    const laligaEs = makeCard({
      id: 'laliga-es',
      positions: ['RW'],
      clubId: 'bar',
      leagueId: 'laliga',
      leagueName: 'LALIGA',
      nationId: 'es',
    });

    const inPosResult = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'CAM', card: iconZidane },
        { slotId: 'GK', card: epl1 },
        { slotId: 'CB_1', card: epl2 },
        { slotId: 'ST', card: laligaFr },
        { slotId: 'RW', card: laligaEs },
      ]),
    );

    const byId = new Map(inPosResult.cards.map((c) => [c.cardId, c]));
    expect(byId.get('icon-zidane')?.chemistry).toBe(3);
    // EPL: 2 + 1 (от Иконы ко всем лигам) = 3 -> +1 лиги каждому игроку EPL
    expect(inPosResult.leagueCounts.epl).toBe(3);
    expect(byId.get('epl-1')?.chemistry).toBe(1);
    expect(byId.get('epl-2')?.chemistry).toBe(1);
    // LaLiga: 2 + 1 (от Иконы) = 3 -> +1 лиги; Нация FR (EA FC 27): 1 + 1 (от Иконы) = 2 (НЕ 3!) -> +1 нации
    expect(inPosResult.leagueCounts.laliga).toBe(3);
    expect(inPosResult.nationCounts.fr).toBe(2);
    expect(byId.get('laliga-fr')?.chemistry).toBe(2);
    expect(byId.get('laliga-es')?.chemistry).toBe(1);
    expect(inPosResult.totalChemistry).toBe(3 + 1 + 1 + 2 + 1);

    // Проверка порога 5 для нации: 1 Icon FR + 3 игрока FR = 4 (порог 5 НЕ пробит, т.к. Icon даёт +1, а не +2)
    const fourFr = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'CAM', card: iconZidane },
        { slotId: 'ST', card: laligaFr },
        { slotId: 'GK', card: makeCard({ id: 'fr2', positions: ['GK'], clubId: 'c2', leagueId: 'l2', nationId: 'fr' }) },
        { slotId: 'CB_1', card: makeCard({ id: 'fr3', positions: ['CB'], clubId: 'c3', leagueId: 'l3', nationId: 'fr' }) },
      ]),
    );
    expect(fourFr.nationCounts.fr).toBe(4);
    expect(fourFr.cards.find((c) => c.cardId === 'fr2')?.nationPoints).toBe(1);

    // Икона вне позиции (LB): 0 химии и 0 вклада в лиги и нации
    const outPosResult = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'LB', card: iconZidane },
        { slotId: 'GK', card: epl1 },
        { slotId: 'CB_1', card: epl2 },
        { slotId: 'ST', card: laligaFr },
        { slotId: 'RW', card: laligaEs },
      ]),
    );
    expect(outPosResult.cards.find((c) => c.cardId === 'icon-zidane')?.chemistry).toBe(0);
    expect(outPosResult.leagueCounts.epl).toBe(2);
    expect(outPosResult.leagueCounts.laliga).toBe(2);
    expect(outPosResult.nationCounts.fr).toBe(1);
    expect(outPosResult.totalChemistry).toBe(0);
  });

  it('Hero по EA FC 27: 3/3 себе, +1 к своей лиге (без старого +2) и +1 к своей нации; вне позиции — 0', () => {
    const heroLucio = makeCard({
      id: 'hero-lucio',
      name: 'Lúcio',
      ovr: 92,
      positions: ['CB'],
      clubId: '114605',
      clubName: 'HERO',
      leagueId: 'bundesliga',
      leagueName: 'Bundesliga',
      nationId: 'br',
      nationName: 'Бразилия',
      cardType: 'HERO',
      rarityId: 72,
    });

    const bundesligaDe1 = makeCard({
      id: 'bl-de-1',
      positions: ['GK'],
      clubId: 'bay',
      leagueId: 'bundesliga',
      nationId: 'de',
    });
    const bundesligaDe2 = makeCard({
      id: 'bl-de-2',
      positions: ['CDM'],
      clubId: 'bvb',
      leagueId: 'bundesliga',
      nationId: 'at',
    });
    const eplBr = makeCard({
      id: 'epl-br',
      positions: ['ST'],
      clubId: 'ars',
      leagueId: 'epl',
      nationId: 'br',
    });

    // С 1 игроком Бундеслиги: Hero (+1) + bl-de-1 (+1) = 2 -> порог лиги (3) НЕ пробит; Бразилия = 2 -> +1 нации
    const withOneBl = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'CB_1', card: heroLucio },
        { slotId: 'GK', card: bundesligaDe1 },
        { slotId: 'ST', card: eplBr },
      ]),
    );
    const byId1 = new Map(withOneBl.cards.map((c) => [c.cardId, c]));
    expect(byId1.get('hero-lucio')?.chemistry).toBe(3);
    expect(withOneBl.leagueCounts.bundesliga).toBe(2);
    expect(byId1.get('bl-de-1')?.chemistry).toBe(0);
    expect(withOneBl.nationCounts.br).toBe(2);
    expect(byId1.get('epl-br')?.chemistry).toBe(1);
    expect(withOneBl.totalChemistry).toBe(4);

    // С 2 игроками Бундеслиги: Hero (+1) + 2 = 3 -> +1 лиги обоим игрокам Бундеслиги
    const withTwoBl = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'CB_1', card: heroLucio },
        { slotId: 'GK', card: bundesligaDe1 },
        { slotId: 'CDM_1', card: bundesligaDe2 },
        { slotId: 'ST', card: eplBr },
      ]),
    );
    const byId2 = new Map(withTwoBl.cards.map((c) => [c.cardId, c]));
    expect(withTwoBl.leagueCounts.bundesliga).toBe(3);
    expect(byId2.get('bl-de-1')?.chemistry).toBe(1);
    expect(byId2.get('bl-de-2')?.chemistry).toBe(1);
    expect(byId2.get('epl-br')?.chemistry).toBe(1);
    expect(withTwoBl.totalChemistry).toBe(6);

    // Герой вне позиции (ST) -> 0 химии и 0 вклада
    const outPos = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'ST', card: heroLucio },
        { slotId: 'GK', card: bundesligaDe1 },
        { slotId: 'CDM_1', card: bundesligaDe2 },
        { slotId: 'LW', card: makeCard({ ...eplBr, positions: ['LW'] }) },
      ]),
    );
    expect(outPos.totalChemistry).toBe(0);
    expect(outPos.leagueCounts.bundesliga).toBe(2);
    expect(outPos.nationCounts.br).toBe(1);
  });

  it('publicSnapshot сохраняет chemType для Hall of FUT / Icon / Hero, считает 100% идентичную химию на клиенте и весит < 50 КБ', () => {
    const hofWalcott = realCards.find((c) => c.id === '50496507')!;
    const iconCard = realCards.find((c) => getCardChemistryType(c) === 'icon' && c.positions.includes('CB'))!;
    const heroCard = realCards.find((c) => getCardChemistryType(c) === 'hero' && c.positions.includes('ST'))!;

    expect(sanitizeCardForPublicSnapshot(hofWalcott).chemType).toBe('hall_of_fut');
    expect(sanitizeCardForPublicSnapshot(iconCard).chemType).toBe('icon');
    expect(sanitizeCardForPublicSnapshot(heroCard).chemType).toBe('hero');

    const draft = createInitialDraftState({
      settings: { formationId: '4-2-1-3', appMode: 'ONLINE' },
      sourceCards: realCards,
      seed: 27027,
    });
    // Помещаем реальных Hall of FUT, Icon и Hero в состав RED и пересчитываем optimalSquad на хосте
    draft.players.RED.slots.RW = hofWalcott;
    draft.players.RED.slots.CB_1 = iconCard;
    draft.players.RED.slots.ST = heroCard;
    draft.players.RED.optimalSquad = findOptimalSquadChemistry(
      [hofWalcott, iconCard, heroCard],
      draft.players.RED.formation,
    );
    expect(draft.players.RED.optimalSquad.totalChemistry).toBe(9);
    expect(draft.players.RED.optimalSquad.chemistry.appliedManager).toBeNull();

    const snapshot = buildPublicDraftSnapshot(draft, {
      roomId: 'CHEMFC27',
      stateVersion: 2,
      spectatorCount: 3,
    });
    expect(Buffer.byteLength(JSON.stringify(snapshot), 'utf8')).toBeLessThan(50 * 1024);
    expect((snapshot.lobby.settings as unknown as Record<string, unknown>).useOptimalManager).toBeUndefined();

    const hydrated = hydratePublicSnapshotToRoomSnapshot(snapshot);
    expect(hydrated.draft!.players.RED.optimalSquad.totalChemistry).toBe(9);
    expect(hydrated.draft!.players.RED.optimalSquad.chemistry.appliedManager).toBeNull();
    expect(getCardChemistryType(hydrated.draft!.players.RED.slots.RW!)).toBe('hall_of_fut');
  });
});

describe('chemistryEngine — Поиск лучших 11 из 12 и previewCardImpact', () => {
  it('переставляет мультипозиционного игрока (CDM/CAM) ради 12-й карты и оставляет слабого на скамейке', () => {
    const formation = FORMATIONS['4-2-1-3'];

    const baseSquad: DraftCard[] = [
      makeCard({ id: 'gk', positions: ['GK'], clubId: 'ars', leagueId: 'epl', nationId: 'en', ovr: 86 }),
      makeCard({ id: 'cb1', positions: ['CB'], clubId: 'ars', leagueId: 'epl', nationId: 'en', ovr: 88 }),
      makeCard({ id: 'cb2', positions: ['CB'], clubId: 'mci', leagueId: 'epl', nationId: 'en', ovr: 88 }),
      makeCard({ id: 'lb', positions: ['LB'], clubId: 'liv', leagueId: 'epl', nationId: 'en', ovr: 87 }),
      makeCard({ id: 'rb', positions: ['RB'], clubId: 'mci', leagueId: 'epl', nationId: 'en', ovr: 87 }),
      makeCard({ id: 'cdm1', positions: ['CDM'], clubId: 'ars', leagueId: 'epl', nationId: 'en', ovr: 89 }),
      makeCard({
        id: 'multi-cdm-cam',
        positions: ['CDM', 'CAM'],
        clubId: 'che',
        leagueId: 'epl',
        nationId: 'en',
        ovr: 90,
      }),
      makeCard({ id: 'lw', positions: ['LW'], clubId: 'mci', leagueId: 'epl', nationId: 'en', ovr: 89 }),
      makeCard({ id: 'st', positions: ['ST'], clubId: 'avl', leagueId: 'epl', nationId: 'en', ovr: 88 }),
      makeCard({ id: 'rw', positions: ['RW'], clubId: 'ars', leagueId: 'epl', nationId: 'en', ovr: 89 }),
    ];

    const weakCam = makeCard({
      id: 'weak-cam',
      positions: ['CAM'],
      clubId: 'mls_club',
      leagueId: 'mls',
      nationId: 'jp',
      ovr: 81,
    });

    const pandoraCdm = makeCard({
      id: 'pandora-cdm',
      positions: ['CDM'],
      clubId: 'mci',
      leagueId: 'epl',
      nationId: 'en',
      ovr: 92,
    });

    const result11 = findOptimalSquadChemistry([...baseSquad, weakCam], formation);
    const result12 = findOptimalSquadChemistry([...baseSquad, weakCam, pandoraCdm], formation);

    expect(result12.benchedCard?.id).toBe('weak-cam');
    expect(result12.inPositionCount).toBe(11);
    expect(result12.totalChemistry).toBeGreaterThan(result11.totalChemistry);
    expect(result12.totalChemistry).toBe(33);

    const camAssignment = result12.startingAssignments.find((a) => a.slot.slotId === 'CAM');
    const cdmCardIds = result12.startingAssignments
      .filter((a) => a.slot.position === 'CDM')
      .map((a) => a.card?.id);

    expect(camAssignment?.card?.id).toBe('multi-cdm-cam');
    expect(cdmCardIds).toContain('pandora-cdm');
    expect(cdmCardIds).toContain('cdm1');
  });

  it('соблюдает тай-брейкеры при 12 картах: макс. химия -> макс. в позиции -> макс. сумма OVR', () => {
    const formation = FORMATIONS['4-2-1-3'];
    const positions: Position[] = ['GK', 'CB', 'CB', 'LB', 'RB', 'CDM', 'CDM', 'CAM', 'LW', 'ST', 'RW'];

    const base11 = positions.map((pos, idx) =>
      makeCard({
        id: `base-${idx}`,
        positions: [pos],
        clubId: 'rma',
        leagueId: 'laliga',
        nationId: 'es',
        ovr: pos === 'ST' ? 85 : 86,
      }),
    );

    const strongerSt = makeCard({
      id: 'stronger-st',
      positions: ['ST'],
      clubId: 'rma',
      leagueId: 'laliga',
      nationId: 'es',
      ovr: 94,
    });

    const result = findOptimalSquadChemistry([...base11, strongerSt], formation);
    expect(result.totalChemistry).toBe(33);
    expect(result.inPositionCount).toBe(11);
    expect(result.benchedCard?.id).toBe('base-9');
    expect(result.totalOvr).toBe(86 * 10 + 94);
  });

  it('previewCardImpact возвращает связанные cardId (club/league/nation/icon) и точную дельту химии по FC 27', () => {
    const formation = FORMATIONS['4-2-1-3'];

    const existingClubMate = makeCard({
      id: 'rma-fr-cb',
      positions: ['CB'],
      clubId: 'rma',
      leagueId: 'laliga',
      nationId: 'fr',
    });
    const existingLeagueMate = makeCard({
      id: 'bar-es-gk',
      positions: ['GK'],
      clubId: 'bar',
      leagueId: 'laliga',
      nationId: 'es',
    });
    const existingIcon = makeCard({
      id: 'icon-henry',
      positions: ['LW'],
      clubId: '112658',
      leagueId: 'icons',
      nationId: 'fr',
      cardType: 'ICON',
    });
    const unrelatedCard = makeCard({
      id: 'bay-de-rb',
      positions: ['RB'],
      clubId: 'bay',
      leagueId: 'bundesliga',
      nationId: 'de',
    });

    const candidateSt = makeCard({
      id: 'rma-fr-st',
      positions: ['ST'],
      clubId: 'rma',
      leagueId: 'laliga',
      nationId: 'fr',
    });

    const preview = previewCardImpact(
      [existingClubMate, existingLeagueMate, existingIcon, unrelatedCard],
      candidateSt,
      formation,
    );

    expect(preview.linkedCardIds).toEqual(['rma-fr-cb', 'bar-es-gk', 'icon-henry']);

    const linksById = new Map(preview.links.map((item) => [item.cardId, item.linkTypes]));
    expect(linksById.get('rma-fr-cb')).toEqual(['club', 'league', 'nation']);
    expect(linksById.get('bar-es-gk')).toEqual(['league']);
    expect(linksById.get('icon-henry')).toEqual(['icon', 'nation']);
    expect(linksById.has('bay-de-rb')).toBe(false);

    // До кандидата (по правилам FC 27: Icon = +1 всем лигам, +1 к нации):
    //   icon-henry = 3;
    //   rma-fr-cb: club=1(0), laliga=2+1(icon)=3(+1), fr=1+1(icon)=2(+1) -> 2;
    //   bar-es-gk: laliga=3(+1) -> 1;
    //   bay-de-rb: bl=1+1(icon)=2(0) -> 0;
    //   Итого oldChem = 6.
    // После кандидата rma-fr-st:
    //   icon-henry = 3;
    //   rma-fr-cb: club=2(+1), laliga=3+1(icon)=4(+1), fr=2+1(icon)=3(+1) -> 3;
    //   rma-fr-st: club=2(+1), laliga=4(+1), fr=3(+1) -> 3;
    //   bar-es-gk: laliga=4(+1) -> 1;
    //   bay-de-rb: 0;
    //   Итого newChem = 10 -> дельта = +4!
    expect(preview.oldChemistry).toBe(6);
    expect(preview.newChemistry).toBe(10);
    expect(preview.chemistryDelta).toBe(4);
  });
});
