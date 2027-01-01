import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { generateDraftPack } from '../shared/data/mockCards';
import { applyDraftAction, createInitialDraftState } from '../shared/engine/draftEngine';
import {
  buildLeagueFilterFromPreset,
  evaluateDraftPool,
  filterCardsByLeagueConfig,
  matchesLeagueFilter,
} from '../shared/engine/leagueFilter';
import {
  filterCardsByPace,
  formatPaceFilterBadge,
  getCardPace,
  getEffectiveMinPaceForRound,
  isGoalkeeperCard,
  matchesPaceFilter,
} from '../shared/engine/paceFilter';
import { FORMATIONS } from '../shared/formations';
import { isMarketEligibleCard } from '../shared/marketEligibility';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import { TIER_COSTS, type DraftCard, type FormationId, type PaceFilterConfig } from '../shared/types';
import { PaceFilterPanel } from '../src/components/PaceFilterPanel';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

const marketCards = realCards.filter((c) => c.ovr >= 75 && isMarketEligibleCard(c, true));

function countRoles(cards: readonly DraftCard[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const card of cards) {
    const role = card.effectiveGgrPosition ?? card.positions[0]!;
    counts[role] = (counts[role] ?? 0) + 1;
  }
  return counts;
}

describe('Фильтр скорости (PAC) на реальной базе public/data/fc27_cards_db.json', () => {
  it('getCardPace / isGoalkeeperCard корректно читают PAC полевых карт и никогда не отсеивают вратарей (GK)', () => {
    const outfield = marketCards.filter((c) => !isGoalkeeperCard(c));
    const gks = marketCards.filter((c) => isGoalkeeperCard(c));
    expect(outfield.length).toBeGreaterThan(2500);
    expect(gks.length).toBeGreaterThan(200);

    // У всех рыночных полевых карт базы есть валидный числовой PAC
    for (const card of outfield) {
      const pac = getCardPace(card);
      expect(typeof pac).toBe('number');
      expect(pac).toBeGreaterThan(0);
      expect(pac).toBeLessThanOrEqual(99);
    }

    // Вратари всегда проходят фильтр скорости даже при экстремальном пороге 95+
    for (const gk of gks) {
      expect(isGoalkeeperCard(gk)).toBe(true);
      expect(getCardPace(gk)).toBeNull();
      expect(matchesPaceFilter(gk, 95)).toBe(true);
      expect(matchesPaceFilter(gk, 99, { targetPosition: 'GK' })).toBe(true);
    }

    // Пул 65+ строго шире пула 75+, а 75+ строго шире 80+, и при 65+ все полевые имеют PAC >= 65
    const pool65 = filterCardsByPace(marketCards, 65);
    const pool75 = filterCardsByPace(marketCards, 75);
    const pool80 = filterCardsByPace(marketCards, 80);

    expect(pool65.length).toBeGreaterThan(pool75.length);
    expect(pool75.length).toBeGreaterThan(pool80.length);
    expect(pool65.filter((c) => isGoalkeeperCard(c)).length).toBe(gks.length);
    expect(pool75.filter((c) => isGoalkeeperCard(c)).length).toBe(gks.length);
    expect(pool80.filter((c) => isGoalkeeperCard(c)).length).toBe(gks.length);

    for (const card of pool65) {
      if (!isGoalkeeperCard(card)) {
        expect(getCardPace(card)!).toBeGreaterThanOrEqual(65);
      }
    }
  });

  it('при minPace: 75 ни один полевой игрок всех раундов не имеет PAC < 75, а вратари в GK+2CB и GK+3CB присутствуют в полной квоте', () => {
    const paceFilter: PaceFilterConfig = { minPace: 75 };

    for (const formationId of ['4-2-1-3', '3-5-2'] as const) {
      const pack = generateDraftPack(formationId, { paceFilter, seed: 7501 }, realCards);
      expect(pack.rounds).toHaveLength(4);

      for (const round of pack.rounds) {
        expect(round.cards).toHaveLength(30);
        expect(new Set(round.cards.map((c) => c.basePlayerId)).size).toBe(30);

        for (const card of round.cards) {
          if (!isGoalkeeperCard(card)) {
            expect(getCardPace(card)!).toBeGreaterThanOrEqual(75);
          }
        }
      }

      // В Раунде 1 (GK + 2 CB / GK + 3 CB) в каждом из 6 тиров ровно 2 GK слева и 3 CB (все CB >= 75 PAC)
      const r1 = pack.rounds[0]!;
      for (const tier of TIER_COSTS) {
        const tierCards = r1.cards.filter((c) => c.tierCost === tier);
        expect(tierCards).toHaveLength(5);
        const gks = tierCards.filter((c) => isGoalkeeperCard(c));
        const cbs = tierCards.filter((c) => !isGoalkeeperCard(c));
        expect(gks).toHaveLength(2);
        expect(cbs).toHaveLength(3);
        expect(tierCards.slice(0, 2)).toEqual(gks);
        for (const cb of cbs) {
          expect(getCardPace(cb)!).toBeGreaterThanOrEqual(75);
        }
      }
    }
  });

  it('переопределение по раундам (perRoundMinPace: Р1 = 65, общий = 70, Р4 = 80) применяет свой порог к каждому раунду', () => {
    const paceFilter: PaceFilterConfig = {
      minPace: 70,
      perRoundMinPace: {
        0: 65,
        3: 80,
      },
    };

    expect(getEffectiveMinPaceForRound(paceFilter, 0)).toBe(65);
    expect(getEffectiveMinPaceForRound(paceFilter, 1)).toBe(70);
    expect(getEffectiveMinPaceForRound(paceFilter, 2)).toBe(70);
    expect(getEffectiveMinPaceForRound(paceFilter, 3)).toBe(80);
    expect(formatPaceFilterBadge(paceFilter)).toBe('PAC 65–80+');
    expect(formatPaceFilterBadge(paceFilter, 0)).toBe('PAC 65+');
    expect(formatPaceFilterBadge(paceFilter, 3)).toBe('PAC 80+');

    const pack = generateDraftPack('4-2-1-3', { paceFilter, seed: 6580 }, realCards);

    // Р1 (GK + CB): полевые >= 65 PAC, вратари без ограничений
    const r1Outfield = pack.rounds[0]!.cards.filter((c) => !isGoalkeeperCard(c));
    expect(r1Outfield).toHaveLength(18);
    expect(r1Outfield.every((c) => getCardPace(c)! >= 65)).toBe(true);

    // Р2 и Р3: наследуют общий порог 70+
    for (const rIdx of [1, 2]) {
      const out = pack.rounds[rIdx]!.cards.filter((c) => !isGoalkeeperCard(c));
      expect(out).toHaveLength(30);
      expect(out.every((c) => getCardPace(c)! >= 70)).toBe(true);
    }

    // Р4 (LW + ST + RW): все атакующие >= 80 PAC
    const r4Outfield = pack.rounds[3]!.cards.filter((c) => !isGoalkeeperCard(c));
    expect(r4Outfield).toHaveLength(30);
    expect(r4Outfield.every((c) => getCardPace(c)! >= 80)).toBe(true);
  });

  it('Ящик Пандоры уважает общий paceFilter.minPace (и в пуле пака, и при OPEN_PANDORA)', () => {
    const paceFilter: PaceFilterConfig = { minPace: 78 };
    const pack = generateDraftPack('4-2-1-3', { paceFilter, seed: 7800 }, realCards);
    const allPandora = [...pack.pandoraPool.good, ...pack.pandoraPool.weak];
    expect(allPandora.length).toBeGreaterThan(20);
    for (const card of allPandora) {
      if (!isGoalkeeperCard(card)) {
        expect(getCardPace(card)!).toBeGreaterThanOrEqual(78);
      }
    }

    // Симулируем открытие Пандоры в 10 разных партиях
    for (let i = 0; i < 10; i += 1) {
      let state = createInitialDraftState({
        settings: {
          formationId: '4-2-1-3',
          paceFilter,
          initialControlMode: 'HOST_ONLY',
          startingBudget: 100,
          roundIntroMs: 0,
        },
        sourceCards: realCards,
        seed: 7810 + i,
      });
      // Проходим 4 стартовых бана до фазы пика
      for (let b = 0; b < 4; b += 1) {
        const banTarget = state.rounds[0]!.cards[25 + b]!;
        state = applyDraftAction(state, { type: 'BAN_CARD', cardId: banTarget.id }, { isHost: true }).state;
      }
      const openSide = state.currentTurn!.side;
      const openRes = applyDraftAction(state, { type: 'OPEN_PANDORA' }, { isHost: true });
      expect(openRes.ok).toBe(true);
      const drawn = openRes.state.players[openSide].pandoraCard!;
      expect(drawn).toBeDefined();
      if (!isGoalkeeperCard(drawn)) {
        expect(getCardPace(drawn)!).toBeGreaterThanOrEqual(78);
      }
    }
  });

  it('комбинация «Топ-5 мужских + Кумиры» + minPace: 75 корректно собирает 4 раунда со всеми квотами для 4-3-3 (4), 4-2-1-3, 3-5-2 и 4-2-3-1', () => {
    const leagueFilter = buildLeagueFilterFromPreset('top5_men_icons', realCards);
    const paceFilter: PaceFilterConfig = { minPace: 75 };

    // Оценка пула с двумя фильтрами сразу выдаёт ok и актуальное число карт
    const evalRes = evaluateDraftPool(realCards, leagueFilter, {
      formationOrVeto: 'veto',
      paceFilter,
    });
    expect(evalRes.status).toBe('ok');
    expect(evalRes.totalCards).toBe(
      filterCardsByPace(filterCardsByLeagueConfig(marketCards, leagueFilter), 75).length,
    );

    const formations: FormationId[] = ['4-3-3 (4)', '4-2-1-3', '3-5-2', '4-2-3-1'];
    for (const formationId of formations) {
      const pack = generateDraftPack(
        formationId,
        { leagueFilter, paceFilter, seed: 5575 },
        realCards,
      );
      expect(pack.rounds).toHaveLength(FORMATIONS[formationId].rounds.length);

      for (const round of pack.rounds) {
        expect(round.cards).toHaveLength(30);
        expect(new Set(round.cards.map((c) => c.basePlayerId)).size).toBe(30);
        for (const card of round.cards) {
          expect(matchesLeagueFilter(card, leagueFilter)).toBe(true);
          if (!isGoalkeeperCard(card)) {
            expect(getCardPace(card)!).toBeGreaterThanOrEqual(75);
          }
        }
      }

      // Проверяем ключевые позиционные квоты по тирам для каждой схемы
      for (const tier of TIER_COSTS) {
        // Р1: всегда 2 GK (слева) + 3 CB
        const r1Tier = pack.rounds[0]!.cards.filter((c) => c.tierCost === tier);
        expect(countRoles(r1Tier)).toEqual({ GK: 2, CB: 3 });
        expect(r1Tier.slice(0, 2).every((c) => isGoalkeeperCard(c))).toBe(true);

        // Р2: фланги 2+2+1
        const r2Roles = countRoles(pack.rounds[1]!.cards.filter((c) => c.tierCost === tier));
        if (formationId === '3-5-2') {
          expect(r2Roles.LM ?? 0).toBeGreaterThanOrEqual(2);
          expect(r2Roles.RM ?? 0).toBeGreaterThanOrEqual(2);
          expect((r2Roles.LM ?? 0) + (r2Roles.RM ?? 0)).toBe(5);
        } else {
          expect(r2Roles.LB ?? 0).toBeGreaterThanOrEqual(2);
          expect(r2Roles.RB ?? 0).toBeGreaterThanOrEqual(2);
          expect((r2Roles.LB ?? 0) + (r2Roles.RB ?? 0)).toBe(5);
        }

        // Р3: центр поля
        const r3Roles = countRoles(pack.rounds[2]!.cards.filter((c) => c.tierCost === tier));
        if (formationId === '4-3-3 (4)') {
          expect(r3Roles).toEqual({ CAM: 2, CM: 3 });
        } else if (formationId === '4-2-1-3') {
          expect(r3Roles).toEqual({ CAM: 2, CDM: 3 });
        } else {
          expect(r3Roles).toEqual({ CDM: 3, CAM: 2 });
        }

        // Р4: атака
        const r4Roles = countRoles(pack.rounds[3]!.cards.filter((c) => c.tierCost === tier));
        if (formationId === '3-5-2') {
          expect(r4Roles).toEqual({ ST: 5 });
        } else if (formationId === '4-2-3-1') {
          expect(r4Roles.ST).toBe(2);
          expect(r4Roles.LM ?? 0).toBeGreaterThanOrEqual(1);
          expect(r4Roles.RM ?? 0).toBeGreaterThanOrEqual(1);
          expect((r4Roles.LM ?? 0) + (r4Roles.RM ?? 0)).toBe(3);
        } else {
          expect(r4Roles.ST).toBe(2);
          expect(r4Roles.LW ?? 0).toBeGreaterThanOrEqual(1);
          expect(r4Roles.RW ?? 0).toBeGreaterThanOrEqual(1);
          expect((r4Roles.LW ?? 0) + (r4Roles.RW ?? 0)).toBe(3);
        }
      }
    }
  });

  it('безопасный фоллбэк при жёстком комбо (1 лига + minPace = 88): предупреждает в evaluateDraftPool, не падает, не оставляет пустых слотов и не нарушает фильтр лиг', () => {
    const eplOnly = {
      mode: 'custom' as const,
      presetId: 'custom' as const,
      selectedLeagueIds: [13],
      includeIcons: false,
    };
    const extremePace: PaceFilterConfig = { minPace: 88 };

    const evalRes = evaluateDraftPool(realCards, eplOnly, {
      formationOrVeto: '4-2-1-3',
      paceFilter: extremePace,
    });
    // Пул АПЛ сам по себе достаточен, но высокий порог PAC выдаёт предупреждение
    expect(evalRes.status).toBe('warning');
    expect(evalRes.issues.some((msg) => msg.includes('PAC'))).toBe(true);

    const pack = generateDraftPack(
      '4-2-1-3',
      { leagueFilter: eplOnly, paceFilter: extremePace, seed: 8813 },
      realCards,
    );
    expect(pack.rounds).toHaveLength(4);
    for (const round of pack.rounds) {
      expect(round.cards).toHaveLength(30);
      expect(new Set(round.cards.map((c) => c.basePlayerId)).size).toBe(30);
      for (const card of round.cards) {
        expect(matchesLeagueFilter(card, eplOnly)).toBe(true);
      }
    }
  });

  it('publicSnapshot передаёт activeMinPace / paceLabel, гидратируется на клиенте и весит < 50 КБ; PaceFilterPanel рендерится без ошибок', () => {
    const paceFilter: PaceFilterConfig = { minPace: 75, perRoundMinPace: { 0: 68 } };
    const leagueFilter = buildLeagueFilterFromPreset('top5_men_icons', realCards);
    const state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        appMode: 'ONLINE',
        leagueFilter,
        paceFilter,
      },
      sourceCards: realCards,
      seed: 9175,
    });

    const snap = buildPublicDraftSnapshot(state, {
      roomId: 'PACE0001',
      stateVersion: 1,
      spectatorCount: 2,
    });
    const bytes = Buffer.byteLength(JSON.stringify(snap), 'utf8');
    expect(bytes).toBeLessThan(50_000);
    expect(snap.draft?.activeMinPace).toBe(68);
    expect(snap.draft?.paceLabel).toBe('PAC 68–75+');
    expect(snap.lobby.paceLabel).toBe('PAC 68–75+');

    const hydrated = hydratePublicSnapshotToRoomSnapshot(snap);
    expect(hydrated.draft?.settings.paceLabel).toBe('PAC 68–75+');
    expect(getEffectiveMinPaceForRound(hydrated.draft?.settings.paceFilter, 0)).toBe(68);
    expect(getEffectiveMinPaceForRound(hydrated.draft?.settings.paceFilter, 3)).toBe(75);

    const panelHtml = renderToStaticMarkup(
      React.createElement(PaceFilterPanel, {
        cards: realCards,
        value: paceFilter,
        leagueFilter,
        formationOrVeto: '4-2-1-3',
      }),
    );
    expect(panelHtml).toContain('Мин. скорость (PAC)');
    expect(panelHtml).toContain('не влияет на ВРТ');
    expect(panelHtml).toContain('PAC 68–75+');
  });
});
