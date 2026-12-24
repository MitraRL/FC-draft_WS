import { describe, expect, it } from 'vitest';
import {
  calculateLineupChemistry,
  findOptimalSquadChemistry,
  previewCardImpact,
} from '../shared/engine/chemistryEngine';
import { FORMATIONS } from '../shared/formations';
import type { DraftCard, Position, SlotAssignment } from '../shared/types';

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

describe('chemistryEngine — Иконы, Герои, вне позиции и авто-тренер', () => {
  it('считает химию Иконы в позиции (3 химии, +2 нация, +1 ко ВСЕМ лигам) и обнуляет вне позиции', () => {
    const iconZidane = makeCard({
      id: 'icon-zidane',
      name: 'Zidane',
      ovr: 94,
      positions: ['CAM'],
      clubId: 'icon',
      clubName: 'ICON',
      leagueId: 'icons',
      leagueName: 'ICONS',
      nationId: 'fr',
      nationName: 'Франция',
      cardType: 'ICON',
    });

    // 2 игрока Premier League (разные клубы, не Франция) + 2 игрока LaLiga (1 француз + 1 испанец)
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

    // Сценарий 1: Икона в родной позиции CAM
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
    // Икона имеет 3 химии
    expect(byId.get('icon-zidane')?.chemistry).toBe(3);
    // EPL: 2 + 1 (от Иконы ко всем лигам) = 3 -> +1 лиги каждому игроку EPL
    expect(inPosResult.leagueCounts.epl).toBe(3);
    expect(byId.get('epl-1')?.chemistry).toBe(1);
    expect(byId.get('epl-2')?.chemistry).toBe(1);
    // LaLiga: 2 + 1 (от Иконы) = 3 -> +1 лиги; Нация FR: 1 + 2 (от Иконы) = 3 -> +1 нации
    expect(inPosResult.leagueCounts.laliga).toBe(3);
    expect(inPosResult.nationCounts.fr).toBe(3);
    expect(byId.get('laliga-fr')?.chemistry).toBe(2);
    expect(byId.get('laliga-es')?.chemistry).toBe(1);
    expect(inPosResult.totalChemistry).toBe(3 + 1 + 1 + 2 + 1);

    // Сценарий 2: та же Икона поставлена ВНЕ позиции (на слот LB)
    const outPosResult = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'LB', card: iconZidane },
        { slotId: 'GK', card: epl1 },
        { slotId: 'CB_1', card: epl2 },
        { slotId: 'ST', card: laligaFr },
        { slotId: 'RW', card: laligaEs },
      ]),
    );

    const outById = new Map(outPosResult.cards.map((c) => [c.cardId, c]));
    // Вне позиции: 0 химии и 0 вклада в счётчики наций и лиг
    expect(outById.get('icon-zidane')?.chemistry).toBe(0);
    expect(outById.get('icon-zidane')?.inPosition).toBe(false);
    expect(outPosResult.leagueCounts.epl).toBe(2);
    expect(outPosResult.leagueCounts.laliga).toBe(2);
    expect(outPosResult.nationCounts.fr).toBe(1);
    expect(outPosResult.totalChemistry).toBe(0);
  });

  it('считает химию Героя в позиции (3 химии, +2 лига, +1 нация) и обнуляет вне позиции', () => {
    const heroLucio = makeCard({
      id: 'hero-lucio',
      name: 'Lúcio',
      ovr: 92,
      positions: ['CB'],
      clubId: 'hero_bundesliga',
      clubName: 'FUT Hero',
      leagueId: 'bundesliga',
      leagueName: 'Bundesliga',
      nationId: 'br',
      nationName: 'Бразилия',
      cardType: 'HERO',
    });

    const bundesligaDe = makeCard({
      id: 'bl-de',
      positions: ['GK'],
      clubId: 'bay',
      leagueId: 'bundesliga',
      nationId: 'de',
    });

    const eplBr = makeCard({
      id: 'epl-br',
      positions: ['ST'],
      clubId: 'ars',
      leagueId: 'epl',
      nationId: 'br',
    });

    const inPos = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'CB_1', card: heroLucio },
        { slotId: 'GK', card: bundesligaDe },
        { slotId: 'ST', card: eplBr },
      ]),
    );

    const byId = new Map(inPos.cards.map((c) => [c.cardId, c]));
    expect(byId.get('hero-lucio')?.chemistry).toBe(3);
    // Bundesliga = 1 + 2 (Герой) = 3 -> +1 лиги для игрока Бундеслиги
    expect(inPos.leagueCounts.bundesliga).toBe(3);
    expect(byId.get('bl-de')?.chemistry).toBe(1);
    // Бразилия = 1 + 1 (Герой) = 2 -> +1 нации для бразильца из другой лиги
    expect(inPos.nationCounts.br).toBe(2);
    expect(byId.get('epl-br')?.chemistry).toBe(1);
    expect(inPos.totalChemistry).toBe(5);

    // Герой вне позиции (поставлен на ST, бразилец на LW)
    const outPos = calculateLineupChemistry(
      assignToFormation([
        { slotId: 'ST', card: heroLucio },
        { slotId: 'GK', card: bundesligaDe },
        { slotId: 'LW', card: makeCard({ ...eplBr, positions: ['LW'] }) },
      ]),
    );
    expect(outPos.totalChemistry).toBe(0);
    expect(outPos.leagueCounts.bundesliga).toBe(1);
    expect(outPos.nationCounts.br).toBe(1);
  });

  it('авто-тренер подбирает оптимальную пару (лига + нация) с учётом потолка 3 химии на карту', () => {
    // Два игрока EPL из одного клуба Arsenal (клуб=2 -> +1 каждому) и один из них — Франция (1), второй — Испания (1).
    // Третий игрок — из LaLiga, нация Бразилия (1), без связей.
    // Если тренер даст EPL (+1 -> лига=3 -> +1 обоим игрокам Arsenal), у них станет по 2 химии.
    // Если тренер даст нацию: Франция даст +1 (до 3) одному, ИЛИ Бразилия даст +1 третьему.
    // Проверим более сильный кейс: два игрока уже имеют 2 химии (клуб=2 + нация=2), и +1 лига доведёт обоих до 3,
    // а нацию тренер должен отдать третьему игроку (который иначе на 0), чтобы получить +3 вместо +2!
    const p1 = makeCard({
      id: 'p1',
      positions: ['CB'],
      clubId: 'rma',
      leagueId: 'laliga',
      leagueName: 'LALIGA',
      nationId: 'fr',
      nationName: 'Франция',
    });
    const p2 = makeCard({
      id: 'p2',
      positions: ['CDM'],
      clubId: 'rma',
      leagueId: 'laliga',
      leagueName: 'LALIGA',
      nationId: 'fr',
      nationName: 'Франция',
    });
    const p3 = makeCard({
      id: 'p3',
      positions: ['ST'],
      clubId: 'mci',
      leagueId: 'epl',
      leagueName: 'Premier League',
      nationId: 'no',
      nationName: 'Норвегия',
    });

    const assignments = assignToFormation([
      { slotId: 'CB_1', card: p1 },
      { slotId: 'CDM_1', card: p2 },
      { slotId: 'ST', card: p3 },
    ]);

    const withoutManager = calculateLineupChemistry(assignments, { useOptimalManager: false });
    // Без тренера: p1 = 2 (клуб+нация), p2 = 2 (клуб+нация), p3 = 0 -> итого 4
    expect(withoutManager.totalChemistry).toBe(4);

    const withAutoManager = calculateLineupChemistry(assignments, { useOptimalManager: true });
    // С авто-тренером (LALIGA + Норвегия): p1=3, p2=3, p3=1 -> итого 7 (+3 химии!)
    expect(withAutoManager.totalChemistry).toBe(7);
    expect(withAutoManager.appliedManager?.leagueId).toBe('laliga');
    expect(withAutoManager.appliedManager?.nationId).toBe('no');
  });
});

describe('chemistryEngine — Поиск лучших 11 из 12 и previewCardImpact', () => {
  it('переставляет мультипозиционного игрока (CDM/CAM) ради 12-й карты и оставляет слабого на скамейке', () => {
    const formation = FORMATIONS['4-2-1-3'];

    // Базовые 10 карт на уникальных позициях (все из Premier League / Англия)
    const baseSquad: DraftCard[] = [
      makeCard({ id: 'gk', positions: ['GK'], clubId: 'ars', leagueId: 'epl', nationId: 'en', ovr: 86 }),
      makeCard({ id: 'cb1', positions: ['CB'], clubId: 'ars', leagueId: 'epl', nationId: 'en', ovr: 88 }),
      makeCard({ id: 'cb2', positions: ['CB'], clubId: 'mci', leagueId: 'epl', nationId: 'en', ovr: 88 }),
      makeCard({ id: 'lb', positions: ['LB'], clubId: 'liv', leagueId: 'epl', nationId: 'en', ovr: 87 }),
      makeCard({ id: 'rb', positions: ['RB'], clubId: 'mci', leagueId: 'epl', nationId: 'en', ovr: 87 }),
      makeCard({ id: 'cdm1', positions: ['CDM'], clubId: 'ars', leagueId: 'epl', nationId: 'en', ovr: 89 }),
      // Мультипозиционный игрок: основная CDM, альтернативная CAM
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

    // 11-й игрок: слабый CAM без общих линков (другая лига, другая нация, низкий OVR)
    const weakCam = makeCard({
      id: 'weak-cam',
      positions: ['CAM'],
      clubId: 'mls_club',
      leagueId: 'mls',
      nationId: 'jp',
      ovr: 81,
    });

    // 12-й игрок (из Ящика Пандоры): чистый топовый CDM из EPL/Англии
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

    // Проверяем, что multi-cdm-cam был автоматически переставлен на слот CAM, а pandora-cdm занял CDM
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

    // 11 одинаковых по линкам игроков (у всех 33 химии), ST с OVR 85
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

    // 12-й игрок — точно такой же ST по линкам, но с OVR 94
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

  it('previewCardImpact возвращает связанные cardId (club/league/nation/icon) и точную дельту химии', () => {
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
      clubId: 'icon',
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
      false,
    );

    // Связи: с rma-fr-cb (club, league, nation), с bar-es-gk (league), с icon-henry (icon, nation); с bay-de-rb связей нет
    expect(preview.linkedCardIds).toEqual(['rma-fr-cb', 'bar-es-gk', 'icon-henry']);

    const linksById = new Map(preview.links.map((item) => [item.cardId, item.linkTypes]));
    expect(linksById.get('rma-fr-cb')).toEqual(['club', 'league', 'nation']);
    expect(linksById.get('bar-es-gk')).toEqual(['league']);
    expect(linksById.get('icon-henry')).toEqual(['icon', 'nation']);
    expect(linksById.has('bay-de-rb')).toBe(false);

    // Проверяем точность дельты химии:
    // До кандидата:
    //   icon-henry = 3;
    //   rma-fr-cb: club=1(0), laliga=2+1(icon)=3(+1), fr=1+2(icon)=3(+1) -> 2;
    //   bar-es-gk: laliga=3(+1) -> 1;
    //   bay-de-rb: bl=1+1(icon)=2(0) -> 0;
    //   Итого oldChem = 6.
    // После кандидата rma-fr-st:
    //   icon-henry = 3;
    //   rma-fr-cb: club=2(+1), laliga=3+1(icon)=4(+1), fr=2+2(icon)=4(+1) -> 3;
    //   rma-fr-st: club=2(+1), laliga=4(+1), fr=4(+1) -> 3;
    //   bar-es-gk: laliga=4(+1) -> 1;
    //   bay-de-rb: 0;
    //   Итого newChem = 10 -> дельта = +4!
    expect(preview.oldChemistry).toBe(6);
    expect(preview.newChemistry).toBe(10);
    expect(preview.chemistryDelta).toBe(4);
  });
});
