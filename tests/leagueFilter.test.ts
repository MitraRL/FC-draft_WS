import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDraftPack, isLeftFullbackCard, isRightFullbackCard } from '../shared/data/mockCards';
import { getCardChemistryType } from '../shared/engine/chemistryEngine';
import { applyDraftAction, createInitialDraftState } from '../shared/engine/draftEngine';
import {
  ICONS_LEAGUE_ID,
  TOP5_MEN_LEAGUE_IDS,
  WOMEN_LEAGUE_IDS,
  buildLeagueCatalog,
  buildLeagueFilterFromPreset,
  evaluateLeaguePool,
  filterCardsByLeagueConfig,
  formatLeaguePoolLabel,
  isWomenLeague,
  matchesLeagueFilter,
  resolveCardNumericLeagueId,
} from '../shared/engine/leagueFilter';
import { buildPublicDraftSnapshot, hydratePublicSnapshotToRoomSnapshot } from '../shared/publicSnapshot';
import { TIER_COSTS, type DraftCard, type LeagueFilterConfig } from '../shared/types';

const realCards: DraftCard[] = (() => {
  const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/fc27_cards_db.json'), 'utf8'));
  return Array.isArray(raw) ? raw : raw.cards;
})();

const TOP5_SET = new Set<number>(TOP5_MEN_LEAGUE_IDS);

describe('Фильтр пула по лигам и пресеты (реальная база fc27_cards_db.json)', () => {
  it('пресет top5_men_icons пропускает строго 5 мужских топ-лиг + Icons + их Heroes/Hall of FUT и 0 женских/прочих лиг', () => {
    const filter = buildLeagueFilterFromPreset('top5_men_icons', realCards);
    expect(filter.mode).toBe('custom');
    expect(filter.presetId).toBe('top5_men_icons');
    expect(filter.includeIcons).toBe(true);
    expect(filter.selectedLeagueIds).toEqual([13, 53, 19, 31, 16]);

    const totalIconsInDb = realCards.filter((c) => getCardChemistryType(c) === 'icon').length;
    const filtered = filterCardsByLeagueConfig(realCards, filter);
    expect(filtered.length).toBeGreaterThanOrEqual(1800);

    let iconCount = 0;
    let heroCount = 0;
    let hofCount = 0;
    let womenLeagueCount = 0;

    for (const card of filtered) {
      const chemType = getCardChemistryType(card);
      const lid = resolveCardNumericLeagueId(card);
      expect(lid).not.toBeNull();
      expect(WOMEN_LEAGUE_IDS.has(lid!)).toBe(false);
      expect(isWomenLeague(lid, card.leagueId, card.leagueName)).toBe(false);

      if (chemType === 'icon') {
        expect(lid).toBe(ICONS_LEAGUE_ID);
        iconCount += 1;
      } else {
        expect(TOP5_SET.has(lid!)).toBe(true);
        if (chemType === 'hero') heroCount += 1;
        if (chemType === 'hall_of_fut') hofCount += 1;
      }
      if (lid !== null && WOMEN_LEAGUE_IDS.has(lid)) {
        womenLeagueCount += 1;
      }
    }

    expect(iconCount).toBe(totalIconsInDb);
    expect(iconCount).toBeGreaterThanOrEqual(200);
    expect(heroCount).toBeGreaterThanOrEqual(94);
    expect(hofCount).toBeGreaterThanOrEqual(16);
    expect(womenLeagueCount).toBe(0);

    // Оценка рыночного пула
    const evalRes = evaluateLeaguePool(realCards, filter, { formationOrVeto: 'veto' });
    expect(evalRes.status).toBe('ok');
    expect(evalRes.totalCards).toBeGreaterThanOrEqual(1700);
    expect(evalRes.totalCards).toBeLessThanOrEqual(filtered.length);
    expect(evalRes.iconCards).toBeGreaterThanOrEqual(193);
    expect(evalRes.iconCards).toBeLessThanOrEqual(iconCount);
    expect(evalRes.heroAndHofCards).toBeGreaterThanOrEqual(102);
    expect(evalRes.womenCards).toBe(0);
  });

  it('пресет top5_men (includeIcons: false) пропускает ровно 0 Кумиров и 0 женских лиг', () => {
    const filterWithIcons = buildLeagueFilterFromPreset('top5_men_icons', realCards);
    const totalIconsInDb = realCards.filter((c) => getCardChemistryType(c) === 'icon').length;
    const filter = buildLeagueFilterFromPreset('top5_men', realCards);
    expect(filter.includeIcons).toBe(false);

    const filtered = filterCardsByLeagueConfig(realCards, filter);
    const filteredWithIcons = filterCardsByLeagueConfig(realCards, filterWithIcons);
    expect(filtered.length).toBeGreaterThanOrEqual(1600);
    expect(filtered.length + totalIconsInDb).toBe(filteredWithIcons.length);

    const icons = filtered.filter((c) => getCardChemistryType(c) === 'icon');
    const women = filtered.filter((c) => {
      const lid = resolveCardNumericLeagueId(c);
      return isWomenLeague(lid, c.leagueId, c.leagueName);
    });
    const heroesAndHof = filtered.filter((c) => {
      const t = getCardChemistryType(c);
      return t === 'hero' || t === 'hall_of_fut';
    });

    expect(icons).toHaveLength(0);
    expect(women).toHaveLength(0);
    expect(heroesAndHof.length).toBeGreaterThanOrEqual(110);
    for (const card of filtered) {
      expect(TOP5_SET.has(resolveCardNumericLeagueId(card)!)).toBe(true);
    }
  });

  it('пресет all_men_icons включает все мужские лиги + Кумиров и строго 0 карт из женских лиг', () => {
    const filter = buildLeagueFilterFromPreset('all_men_icons', realCards);
    expect(filter.mode).toBe('custom');
    expect(filter.includeIcons).toBe(true);
    expect(filter.selectedLeagueIds.length).toBeGreaterThanOrEqual(40);
    for (const lid of filter.selectedLeagueIds) {
      expect(WOMEN_LEAGUE_IDS.has(lid)).toBe(false);
    }

    const filtered = filterCardsByLeagueConfig(realCards, filter);
    const women = filtered.filter((c) => {
      const lid = resolveCardNumericLeagueId(c);
      return lid !== null && WOMEN_LEAGUE_IDS.has(lid);
    });
    expect(women).toHaveLength(0);
    expect(filtered.some((c) => getCardChemistryType(c) === 'icon')).toBe(true);
    expect(filtered.some((c) => resolveCardNumericLeagueId(c) === 350)).toBe(true); // Saudi League
    expect(filtered.some((c) => resolveCardNumericLeagueId(c) === 308)).toBe(true); // Liga Portugal
  });

  it('ручной выбор одной лиги (Bundesliga = 19) возвращает строго Бундеслигу (+ Кумиров при includeIcons: true) и строит полную доску', () => {
    const bundesligaOnly: LeagueFilterConfig = {
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: [19],
      includeIcons: false,
    };
    const totalIconsInDb = realCards.filter((c) => getCardChemistryType(c) === 'icon').length;
    const filteredOnly = filterCardsByLeagueConfig(realCards, bundesligaOnly);
    expect(filteredOnly.length).toBeGreaterThanOrEqual(258);
    expect(filteredOnly.every((c) => resolveCardNumericLeagueId(c) === 19)).toBe(true);
    expect(filteredOnly.filter((c) => getCardChemistryType(c) === 'icon')).toHaveLength(0);
    expect(filteredOnly.filter((c) => getCardChemistryType(c) === 'hero').length).toBeGreaterThanOrEqual(13);
    expect(filteredOnly.filter((c) => getCardChemistryType(c) === 'hall_of_fut').length).toBeGreaterThanOrEqual(2);

    const bundesligaWithIcons: LeagueFilterConfig = {
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: [19],
      includeIcons: true,
    };
    const filteredWithIcons = filterCardsByLeagueConfig(realCards, bundesligaWithIcons);
    expect(filteredWithIcons.length).toBe(filteredOnly.length + totalIconsInDb);
    expect(filteredWithIcons.filter((c) => getCardChemistryType(c) === 'icon')).toHaveLength(totalIconsInDb);
    expect(
      filteredWithIcons.every(
        (c) => getCardChemistryType(c) === 'icon' || resolveCardNumericLeagueId(c) === 19,
      ),
    ).toBe(true);

    // Генерация всех 4 раундов строго из Бундеслиги (без Кумиров) — все 6 тиров заполнены, 0 утечек
    const pack = generateDraftPack(
      '4-2-1-3',
      { leagueFilter: bundesligaOnly, seed: 42027 },
      realCards,
    );
    expect(pack.rounds).toHaveLength(4);
    for (const round of pack.rounds) {
      expect(round.cards).toHaveLength(30);
      for (const tier of TIER_COSTS) {
        expect(round.cards.filter((c) => c.tierCost === tier)).toHaveLength(5);
      }
      for (const card of round.cards) {
        expect(matchesLeagueFilter(card, bundesligaOnly)).toBe(true);
        expect(resolveCardNumericLeagueId(card)).toBe(19);
      }
    }
    for (const card of [...pack.pandoraPool.good, ...pack.pandoraPool.weak]) {
      expect(matchesLeagueFilter(card, bundesligaOnly)).toBe(true);
      expect(resolveCardNumericLeagueId(card)).toBe(19);
    }
  });

  it('генерирует полные 4 раунда + Пандору для top5_men_icons в 4-2-1-3 и 3-5-2 без ошибок, пустых тиров и нарушений правил', () => {
    const filter = buildLeagueFilterFromPreset('top5_men_icons', realCards);

    for (const formationId of ['4-2-1-3', '4-3-3 (4)', '3-5-2'] as const) {
      const pack = generateDraftPack(
        formationId,
        { leagueFilter: filter, seed: 77727 },
        realCards,
      );
      expect(pack.rounds).toHaveLength(4);

      for (const round of pack.rounds) {
        expect(round.cards).toHaveLength(30);
        for (const tier of TIER_COSTS) {
          const tierCards = round.cards.filter((c) => c.tierCost === tier);
          expect(tierCards).toHaveLength(5);
          // В раунде крайних защитников (4-back) сохраняется гарант 2 ЛЗ + 2 ПЗ
          if (formationId !== '3-5-2' && round.roundNumber === 2) {
            expect(tierCards.filter(isLeftFullbackCard).length).toBeGreaterThanOrEqual(2);
            expect(tierCards.filter(isRightFullbackCard).length).toBeGreaterThanOrEqual(2);
          }
          // ВРТ всегда первыми (слева) в тире
          let seenOutfield = false;
          for (const card of tierCards) {
            const isGk = card.positions.includes('GK');
            if (!isGk) seenOutfield = true;
            if (seenOutfield) expect(isGk).toBe(false);
          }
        }

        for (const card of round.cards) {
          expect(matchesLeagueFilter(card, filter)).toBe(true);
          const lid = resolveCardNumericLeagueId(card)!;
          expect(WOMEN_LEAGUE_IDS.has(lid)).toBe(false);
        }
      }

      // Проверяем Пандору (и реальное открытие OPEN_PANDORA в движке)
      expect(pack.pandoraPool.good.length).toBeGreaterThan(0);
      expect(pack.pandoraPool.weak.length).toBeGreaterThan(0);
      for (const card of [...pack.pandoraPool.good, ...pack.pandoraPool.weak]) {
        expect(matchesLeagueFilter(card, filter)).toBe(true);
        expect(WOMEN_LEAGUE_IDS.has(resolveCardNumericLeagueId(card)!)).toBe(false);
      }

      let state = createInitialDraftState({
        settings: {
          formationId,
          formationSelectionMode: 'fixed',
          leagueFilter: filter,
          startingBudget: 120,
          roundIntroMs: 0,
        },
        pack,
        sourceCards: realCards,
        seed: 77727,
      });

      // Проходим 4 бана до первого пика и открываем Пандору
      for (let step = 0; step < 6 && state.currentTurn?.type === 'BAN'; step += 1) {
        const r = state.rounds[state.currentRoundIndex]!;
        const avail = r.cards.find((c) => !r.bannedCardIds.includes(c.id))!;
        const res = applyDraftAction(
          state,
          { type: 'BAN_CARD', cardId: avail.id },
          { isHost: true, actorSide: state.currentTurn.side },
        );
        expect(res.ok).toBe(true);
        state = res.state;
      }

      const openRes = applyDraftAction(
        state,
        { type: 'OPEN_PANDORA' },
        { isHost: true, actorSide: state.currentTurn!.side },
      );
      expect(openRes.ok).toBe(true);
      const drawn = openRes.state.players[state.currentTurn!.side].pandoraCard;
      expect(drawn).not.toBeNull();
      expect(matchesLeagueFilter(drawn!, filter)).toBe(true);
      expect(WOMEN_LEAGUE_IDS.has(resolveCardNumericLeagueId(drawn!)!)).toBe(false);
    }
  });

  it('evaluateLeaguePool корректно блокирует слишком узкий пул (insufficient) и формирует короткие poolLabel + publicSnapshot < 50 КБ', () => {
    const emptyFilter: LeagueFilterConfig = {
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: [],
      includeIcons: false,
    };
    const emptyEval = evaluateLeaguePool(realCards, emptyFilter, { formationOrVeto: '4-2-1-3' });
    expect(emptyEval.status).toBe('insufficient');
    expect(emptyEval.summaryMessage).toBeTruthy();

    // Только Эредивизи (5 вратарей, 15 крайних защитников) -> insufficient
    const eredivisieOnly: LeagueFilterConfig = {
      mode: 'custom',
      presetId: 'custom',
      selectedLeagueIds: [10],
      includeIcons: false,
    };
    const eredEval = evaluateLeaguePool(realCards, eredivisieOnly, { formationOrVeto: '4-2-1-3' });
    expect(eredEval.status).toBe('insufficient');
    expect(eredEval.summaryMessage).toMatch(/вратар|крайн|раунд/i);

    // Проверка коротких меток и каталога лиг
    const catalog = buildLeagueCatalog(realCards);
    expect(catalog.filter((e) => e.isWomen)).toHaveLength(11);
    expect(catalog.filter((e) => e.isTop5Men)).toHaveLength(5);

    const top5Filter = buildLeagueFilterFromPreset('top5_men_icons', realCards);
    expect(formatLeaguePoolLabel(top5Filter, catalog)).toBe('Топ-5 мужских + Кумиры');
    expect(
      formatLeaguePoolLabel(
        { mode: 'custom', presetId: 'custom', selectedLeagueIds: [13, 19], includeIcons: true },
        catalog,
      ),
    ).toBe('АПЛ, Бундеслига + Кумиры');

    // Проверка publicSnapshot: передаёт poolLabel, НЕ раздувает пакет массивом selectedLeagueIds и весит < 50 КБ
    const allMenFilter = buildLeagueFilterFromPreset('all_men_icons', realCards);
    const state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        formationSelectionMode: 'fixed',
        leagueFilter: allMenFilter,
        poolLabel: formatLeaguePoolLabel(allMenFilter, catalog),
      },
      sourceCards: realCards,
      seed: 12345,
    });

    const snapshot = buildPublicDraftSnapshot(state, { roomId: 'TESTPOOL', stateVersion: 1 });
    const rawJson = JSON.stringify(snapshot);
    expect(Buffer.byteLength(rawJson, 'utf8')).toBeLessThan(50 * 1024);
    expect(snapshot.lobby.poolLabel).toBe('Все мужские + Кумиры');
    expect(snapshot.draft?.poolLabel).toBe('Все мужские + Кумиры');
    expect(snapshot.lobby.settings.leagueFilter).toBeUndefined();

    const hydrated = hydratePublicSnapshotToRoomSnapshot(snapshot);
    expect(hydrated.lobby.settings.poolLabel).toBe('Все мужские + Кумиры');
    expect(hydrated.draft?.settings.poolLabel).toBe('Все мужские + Кумиры');
  });
});
