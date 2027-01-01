import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardImageCache } from '../electron/cardImageCache';
import {
  Fc27DatabaseSyncService,
  loadLocalFc27Database,
  mapEaOfficialPlayerToDraftCard,
  saveLocalFc27Database,
} from '../electron/fc27Sync';
import { DraftRoomServer } from '../electron/server';
import { MOCK_CARDS, generateDraftPack } from '../shared/data/mockCards';
import {
  applyDraftAction,
  createInitialDraftState,
  getCardPickability,
} from '../shared/engine/draftEngine';
import {
  applyPromoPatch,
  createPromoCardFromBase,
  parsePromoPatchJson,
} from '../shared/promoPatch';
import {
  DEFAULT_TIER_THRESHOLDS,
  assignTierCost,
  enforceHardMinOvr75,
  recalculateDatabaseTiers,
} from '../shared/tierEngine';
import type { DraftCard } from '../shared/types';
import { isForbiddenLegacyCard, validateCardsDb } from '../shared/validateCardsDb';
import { parseExternalCardsDatabase } from '../src/utils/storage';

const tempDirs: string[] = [];
const activeServers: DraftRoomServer[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc27-draft-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const srv of activeServers.splice(0)) {
    await srv.stop();
  }
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Игнорируем временную блокировку Windows
    }
  }
});

describe('EA FC 27 75+ OVR база, автотиры, Промо-патчи и автоочистка <75', () => {
  it('строго отсеивает бронзу (<=64), серебро (65-74) и низкорейтинговые промо (<75), автоочищает старый файл на диске', () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'fc27_cards_db.json');

    const dirtyLegacyDb: DraftCard[] = [
      {
        ...MOCK_CARDS[0]!, id: '238794', ovr: 90, cardType: 'STANDARD',
        leagueName: 'LALIGA EA SPORTS',
        leagueImageUrl: undefined,
        imageUrl: 'https://ratings-images-prod.pulse.ea.com/FC25/full/player-portraits/p238794.png?padding=0.7',
        sourceImageUrl: undefined,
      },
      { ...MOCK_CARDS[1]!, id: 'valid-gold-75', ovr: 75, cardType: 'STANDARD' },
      { ...MOCK_CARDS[0]!, id: '238380_FC27_ICON_92', basePlayerId: '238380', name: 'Lev Yashin', ovr: 92, cardType: 'ICON' },
      { ...MOCK_CARDS[1]!, id: '232363_TOTW14_84', basePlayerId: '232363', name: 'Milan Škriniar', ovr: 84, cardType: 'TOTW' },
      { ...MOCK_CARDS[2]!, id: 'silver-promo-74', ovr: 74, cardType: 'PROMO' },
      { ...MOCK_CARDS[3]!, id: 'silver-70', ovr: 70, cardType: 'STANDARD' },
      { ...MOCK_CARDS[4]!, id: 'bronze-62', ovr: 62, cardType: 'STANDARD' },
    ];
    fs.writeFileSync(dbPath, JSON.stringify(dirtyLegacyDb, null, 2), 'utf8');

    const loaded = loadLocalFc27Database({
      savePath: dbPath,
      searchPaths: [{ filePath: dbPath, writable: true, fallbackLabel: 'Тестовая база' }],
    });

    expect(loaded).not.toBeNull();
    expect(loaded!.cards).toHaveLength(2);
    expect(loaded!.droppedBelow75).toBe(3);
    expect(loaded!.cards.every((c) => c.ovr >= 75)).toBe(true);
    expect(loaded!.cards.some((c) => isForbiddenLegacyCard(c))).toBe(false);

    const reread = JSON.parse(fs.readFileSync(dbPath, 'utf8')) as { cards: DraftCard[] };
    expect(reread.cards).toHaveLength(2);
    expect(reread.cards.every((c) => c.ovr >= 75)).toBe(true);
    expect(reread.cards[0]).toMatchObject({
      imageUrl: '/api/card-image/238794',
      sourceImageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p238794.webp',
      leagueImageUrl: '/api/futdb/league-image/53',
    });
  });

  it('корректно назначает тиры 15/12/10/5/3/1 PTS по рыночной цене и по OVR + cardType (откалибровано под золото 75–91 EA FC 27)', () => {
    expect(assignTierCost(84, 'PROMO', 550_000, DEFAULT_TIER_THRESHOLDS)).toBe(15);
    expect(assignTierCost(84, 'STANDARD', 250_000, DEFAULT_TIER_THRESHOLDS)).toBe(12);
    expect(assignTierCost(84, 'STANDARD', 90_000, DEFAULT_TIER_THRESHOLDS)).toBe(10);
    expect(assignTierCost(84, 'STANDARD', 35_000, DEFAULT_TIER_THRESHOLDS)).toBe(5);
    expect(assignTierCost(84, 'STANDARD', 12_000, DEFAULT_TIER_THRESHOLDS)).toBe(3);
    expect(assignTierCost(84, 'STANDARD', 2_500, DEFAULT_TIER_THRESHOLDS)).toBe(1);

    expect(assignTierCost(91, 'ICON', 0)).toBe(15);
    expect(assignTierCost(90, 'HERO', 0)).toBe(12);
    expect(assignTierCost(87, 'TOTW', 0)).toBe(10);
    expect(assignTierCost(85, 'PROMO', 0)).toBe(5);
    expect(assignTierCost(83, 'TOTW', 0)).toBe(3);
    expect(assignTierCost(79, 'PROMO', 0)).toBe(1);

    expect(assignTierCost(91, 'STANDARD', 0)).toBe(15);
    expect(assignTierCost(88, 'STANDARD', 0)).toBe(15);
    expect(assignTierCost(86, 'STANDARD', 0)).toBe(12);
    expect(assignTierCost(84, 'STANDARD', 0)).toBe(10);
    expect(assignTierCost(82, 'STANDARD', 0)).toBe(5);
    expect(assignTierCost(79, 'STANDARD', 0)).toBe(3);
    expect(assignTierCost(75, 'STANDARD', 0)).toBe(1);

    const recalc = recalculateDatabaseTiers(
      [
        { ...MOCK_CARDS[0]!, ovr: 86, cardType: 'PROMO', coinPrice: 120_000, tierCost: 1 },
        { ...MOCK_CARDS[1]!, ovr: 72, cardType: 'STANDARD', coinPrice: 120_000, tierCost: 1 },
      ],
      { tier15: 100_000, tier12: 80_000, tier10: 50_000, tier5: 20_000, tier3: 5_000 },
    );
    expect(recalc.droppedBelow75).toBe(1);
    expect(recalc.cards).toHaveLength(1);
    expect(recalc.cards[0]!.tierCost).toBe(15);
  });

  it('парсит формат FUT.GG JSON (eaId, rarityEaId, futggCardImagePath, alternativePositionIds) и CSV строго 75+', () => {
    const futggSample = JSON.stringify({
      data: [
        {
          eaId: 192985,
          basePlayerEaId: 192985,
          commonName: 'Zinedine Zidane',
          overall: 94,
          position: 'CAM',
          alternativePositionIds: [14],
          club: { eaId: 112658, name: 'ICON' },
          league: { eaId: 2118, name: 'ICONS' },
          nation: { eaId: 18, name: 'France' },
          rarityEaId: 12,
          futggCardImagePath: '2027/futgg-cards/192985.webp',
          price: 1_800_000,
        },
        {
          eaId: 999001,
          basePlayerEaId: 999001,
          commonName: 'Silver Star Promo',
          overall: 74,
          position: 'ST',
          rarityEaId: 88,
          price: 40_000,
        },
      ],
    });

    const parsedJson = parseExternalCardsDatabase(futggSample);
    expect(parsedJson.ok).toBe(true);
    if (parsedJson.ok) {
      expect(parsedJson.cards).toHaveLength(1);
      expect(parsedJson.droppedBelow75).toBe(1);
      const card = parsedJson.cards[0]!;
      expect(card.id).toBe('192985');
      expect(card.basePlayerId).toBe('192985');
      expect(card.cardType).toBe('ICON');
      expect(card.positions).toEqual(['CAM', 'CM']);
      expect(card.tierCost).toBe(15);
      expect(card.imageUrl).toBe('/api/card-image/192985');
      expect(card.imageKind).toBe('FULL_CARD');
      expect(card.sourceImageUrl).toBe(
        'https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=300/2027/futgg-cards/192985.webp',
      );
    }

    const csvSample = [
      'player_id,common_name,first_name,last_name,overall_rating,position,alternate_positions,club,league,nationality',
      '239085,Erling Haaland,Erling,Haaland,91,ST,,Manchester City,Premier League,Norway',
      '299999,Youth Bronze,Youth,Bronze,64,ST,,Some Club,Some League,England',
    ].join('\n');

    const parsedCsv = parseExternalCardsDatabase(csvSample);
    expect(parsedCsv.ok).toBe(true);
    if (parsedCsv.ok) {
      expect(parsedCsv.cards).toHaveLength(1);
      expect(parsedCsv.droppedBelow75).toBe(1);
      expect(parsedCsv.cards[0]!.id).toBe('239085');
      expect(parsedCsv.cards[0]!.basePlayerId).toBe('239085');
      expect(parsedCsv.cards[0]!.ovr).toBe(91);
      expect(parsedCsv.cards[0]!.tierCost).toBe(15);
      expect(parsedCsv.cards[0]!.imageKind).toBe('PORTRAIT');
      expect(parsedCsv.cards[0]!.sourceImageUrl).toContain('/FC27/components/players/p239085.webp');
      expect(parsedCsv.cards[0]!.stats).toBeDefined();
    }
  });

  it('генератор пака строго не допускает карты <75 OVR, исключает пустые заглушки и никогда не выдумывает фейковые PROMO из золота', () => {
    const sourceWithJunk: DraftCard[] = [
      ...MOCK_CARDS,
      { ...MOCK_CARDS[0]!, id: 'bronze-gk', ovr: 61, positions: ['GK'], tierCost: 1 },
      { ...MOCK_CARDS[15]!, id: 'silver-cb', ovr: 73, positions: ['CB'], tierCost: 1 },
      {
        ...MOCK_CARDS[0]!,
        id: 'placeholder-no-img-99',
        basePlayerId: 'placeholder-no-img',
        name: 'Text Only Placeholder',
        ovr: 99,
        cardType: 'PROMO',
        tierCost: 15,
        imageUrl: undefined,
        sourceImageUrl: undefined,
      },
    ];

    const pack = generateDraftPack(
      '4-2-1-3',
      { minOvr: 50, prioritizeSpecialCards: true, seed: 202799 },
      sourceWithJunk,
    );

    const allPackCards = [
      ...pack.rounds.flatMap((r) => r.cards),
      ...pack.pandoraPool.good,
      ...pack.pandoraPool.weak,
    ];
    expect(allPackCards.every((c) => c.ovr >= 75)).toBe(true);
    expect(allPackCards.every((c) => Boolean(c.imageUrl))).toBe(true);
    expect(allPackCards.some((c) => c.id === 'placeholder-no-img-99')).toBe(false);
    // Поскольку в sourceWithJunk нет валидных спецкарт, генератор НЕ должен синтезировать фейковые PROMO из золота
    expect(allPackCards.every((c) => c.cardType === 'STANDARD')).toBe(true);

    const { droppedBelow75 } = enforceHardMinOvr75(allPackCards);
    expect(droppedBelow75).toBe(0);
  });

  it('маппит официальный JSON EA FC 27 из единого объекта (avatarUrl, team.imageUrl, nationality.imageUrl) и проверяет базу через validateCardsDb', () => {
    const skriniar = mapEaOfficialPlayerToDraftCard({
      id: 232363,
      overallRating: 81,
      firstName: 'Milan',
      lastName: 'Škriniar',
      commonName: null,
      leagueName: 'Trendyol Süper Lig',
      avatarUrl: 'https://ratings-images-prod.pulse.ea.com/FC25/full/player-portraits/p232363.png?padding=0.7',
      position: { shortLabel: 'CB' },
      alternatePositions: [],
      team: {
        id: 326,
        label: 'Fenerbahçe',
        imageUrl: 'https://drop-assets.ea.com/images/test/l326.png',
      },
      nationality: {
        id: 43,
        label: 'Slovakia',
        imageUrl: 'https://drop-assets.ea.com/images/test/f_43.png',
      },
      stats: {
        pac: { value: 64 },
        sho: { value: 44 },
        pas: { value: 63 },
        dri: { value: 64 },
        def: { value: 83 },
        phy: { value: 82 },
      },
    });

    expect(skriniar).not.toBeNull();
    expect(skriniar!.clubName).toBe('Fenerbahçe');
    expect(skriniar!.clubSourceImageUrl).toBe('https://drop-assets.ea.com/images/test/l326.png');
    expect(skriniar!.nationSourceImageUrl).toBe('https://drop-assets.ea.com/images/test/f_43.png');
    expect(skriniar!.sourceImageUrl).toBe(
      'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p232363.webp',
    );
    expect(skriniar!.stats).toEqual({ pac: 64, sho: 44, pas: 63, dri: 64, def: 83, phy: 82 });

    const cleanReport = validateCardsDb([skriniar!]);
    expect(cleanReport.valid).toBe(true);
    expect(cleanReport.removedOrSyntheticIds).toHaveLength(0);
    expect(cleanReport.transferChecks.find((t) => t.queryName === 'Milan Škriniar')?.clubName).toBe(
      'Fenerbahçe',
    );

    const dirtyReport = validateCardsDb([
      skriniar!,
      { ...skriniar!, id: '238380_FC27_ICON_92', basePlayerId: '238380', name: 'Lev Yashin', ovr: 92, cardType: 'ICON' },
    ]);
    expect(dirtyReport.valid).toBe(false);
    expect(dirtyReport.removedOrSyntheticIds).toHaveLength(1);
  });

  it('Промо-патч подтягивает портрет/клуб/лигу/нацию по basePlayerId и fuzzy baseName, отбрасывает <75 и сохраняет запрет дублей basePlayerId', () => {
    const baseDb: DraftCard[] = [
      {
        id: '231747',
        basePlayerId: '231747',
        name: 'Kylian Mbappé',
        ovr: 91,
        positions: ['ST', 'LW'],
        clubId: 'real-madrid',
        clubName: 'Real Madrid',
        leagueId: 'laliga',
        leagueName: 'LALIGA EA SPORTS',
        nationId: 'france',
        nationName: 'France',
        cardType: 'STANDARD',
        tierCost: 12,
        coinPrice: 0,
        imageUrl: '/api/card-image/231747',
        sourceImageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p231747.webp',
        imageKind: 'PORTRAIT',
      },
      {
        id: '277643',
        basePlayerId: '277643',
        name: 'Lamine Yamal',
        ovr: 89,
        positions: ['RW', 'RM'],
        clubId: 'fc-barcelona',
        clubName: 'FC Barcelona',
        leagueId: 'laliga',
        leagueName: 'LALIGA EA SPORTS',
        nationId: 'spain',
        nationName: 'Spain',
        cardType: 'STANDARD',
        tierCost: 10,
        coinPrice: 0,
        imageUrl: '/api/card-image/277643',
        sourceImageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p277643.webp',
        imageKind: 'PORTRAIT',
      },
    ];

    const patchJson = JSON.stringify([
      {
        baseName: 'Kylian Mbappe',
        basePlayerId: '231747',
        ovr: 94,
        promoName: 'TOTW',
        cardType: 'PROMO',
        positions: ['ST', 'LW'],
        tierCost: 15,
        coinPrice: 1_800_000,
      },
      {
        baseName: 'Yamal',
        ovr: 92,
        promoName: 'Winter Wildcards',
      },
      {
        baseName: 'Lamine Yamal',
        ovr: 74,
        promoName: 'Silver Stars',
      },
      {
        baseName: 'Nonexistent Fantasy Player',
        ovr: 90,
        promoName: 'TOTS',
      },
    ]);

    const parsed = parsePromoPatchJson(patchJson);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    const applied = applyPromoPatch(parsed.items, baseDb, DEFAULT_TIER_THRESHOLDS);
    expect(applied.matchedCount).toBe(2);
    expect(applied.droppedBelow75).toBe(1);
    expect(applied.unmatchedItems).toEqual(['Nonexistent Fantasy Player']);
    expect(applied.mergedDatabase).toHaveLength(4);

    const mbappeTotw = applied.createdCards.find((c) => c.id === '231747_TOTW_94');
    expect(mbappeTotw).toBeDefined();
    expect(mbappeTotw!.basePlayerId).toBe('231747');
    expect(mbappeTotw!.cardType).toBe('TOTW');
    expect(mbappeTotw!.clubName).toBe('Real Madrid');
    expect(mbappeTotw!.nationName).toBe('France');
    expect(mbappeTotw!.imageUrl).toBe('/api/card-image/231747');
    expect(mbappeTotw!.tierCost).toBe(15);

    const yamalWw = applied.createdCards.find((c) => c.id === '277643_WINTER_WILDCARDS_92');
    expect(yamalWw).toBeDefined();
    expect(yamalWw!.basePlayerId).toBe('277643');
    expect(yamalWw!.positions).toEqual(['RW', 'RM']);
    expect(yamalWw!.clubName).toBe('FC Barcelona');
    expect(yamalWw!.tierCost).toBe(15);

    expect(createPromoCardFromBase(baseDb[0]!, { ovr: 74, promoName: 'TOTW' })).toBeNull();

    const pack = generateDraftPack('4-2-1-3', { seed: 42 }, MOCK_CARDS);
    const r4 = pack.rounds[3]!;
    r4.cards[0] = { ...baseDb[0]!, tierCost: 15 };
    r4.cards[1] = { ...mbappeTotw!, tierCost: 15 };

    let state = createInitialDraftState({
      pack,
      settings: {
        formationId: '4-2-1-3',
        initialControlMode: 'HOST_ONLY',
        startingBudget: 120,
        redStartingBudget: 120,
        blueStartingBudget: 120,
        roundIntroMs: 0,
      },
    });
    const r4State = state.rounds[3]!;
    const stSlot = state.formation.slots.find((s) => s.position === 'ST')!;
    const firstPickTurn = r4State.turnTape.find((t) => t.type === 'PICK' && t.side === 'RED')!;
    state = {
      ...state,
      currentRoundIndex: 3,
      currentStepIndex: firstPickTurn.stepIndex,
      currentTurn: firstPickTurn,
      players: {
        ...state.players,
        RED: {
          ...state.players.RED,
          slots: { ...state.players.RED.slots, [stSlot.slotId]: baseDb[0]! },
        },
      },
    };

    const pickability = getCardPickability(state, mbappeTotw!.id);
    expect(pickability.allowed).toBe(false);
    expect(pickability.reason).toBe('DUPLICATE_BASE_PLAYER');

    const pickTotwResult = applyDraftAction(
      state,
      { type: 'PICK_CARD', cardId: mbappeTotw!.id },
      { actorSide: 'RED', isHost: true },
    );
    expect(pickTotwResult.ok).toBe(false);
    if (!pickTotwResult.ok) {
      expect(pickTotwResult.error).toBe('DUPLICATE_BASE_PLAYER');
    }
  });

  it('проксирует логотип лиги с сохранением в сезонный кэш без запроса к FUT-DB', async () => {
    const dir = makeTempDir();
    const cacheDir = path.join(dir, 'cards_cache');
    const upstreamUrl = 'https://cdn.futwiz.com/assets/img/fc27/leagues/53.png';
    const nativeFetch = globalThis.fetch;
    const upstream = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) === upstreamUrl) {
        return new Response(new Uint8Array(128), { headers: { 'Content-Type': 'image/png' } });
      }
      return nativeFetch(input, init);
    });
    const server = new DraftRoomServer({
      distDir: path.resolve(process.cwd(), 'dist'),
      cardsDirs: [],
      cardImageCache: new CardImageCache(cacheDir),
      cloudflaredSearchDirs: [],
      recommendedCloudflaredDir: dir,
    });
    activeServers.push(server);
    const { localUrl } = await server.start({ hostName: 'LeagueCacheHost', port: 0 });
    const url = `${localUrl}/api/futdb/league-image/53`;
    const miss = await fetch(url);
    expect(miss.status).toBe(200);
    expect(miss.headers.get('x-card-cache')).toBe('MISS');
    await miss.arrayBuffer();
    expect(fs.readdirSync(path.join(cacheDir, 'v27', 'leagues'))).toEqual(['ea27_53.png']);
    const hit = await fetch(url);
    expect(hit.headers.get('x-card-cache')).toBe('HIT');
    await hit.arrayBuffer();
    expect(upstream.mock.calls.filter(([input]) => String(input) === upstreamUrl)).toHaveLength(1);
  });

  it('отдаёт динамическое фото в приоритете и помнит 404 после перезапуска кэша', async () => {
    const dir = makeTempDir();
    const cacheDir = path.join(dir, 'cards_cache');
    const png = fs.readFileSync(path.resolve('public/favicon.png'));
    const basePortrait = 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p220901.webp';
    const dynamicRoot = 'https://ratings-images-prod.pulse.ea.com/FC27/components/players_dyn';
    const cards: DraftCard[] = ['50552549', '67329765'].map((id) => ({
      ...MOCK_CARDS[0]!, id, basePlayerId: '220901', cardType: 'TOTW', imageKind: 'PORTRAIT',
      sourceImageUrl: basePortrait, dynamicImageUrl: `${dynamicRoot}/p${id}.png`,
    }));
    const calls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      calls.push(url);
      if (url === cards[1]!.dynamicImageUrl) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } });
    });

    const cache = new CardImageCache(cacheDir);
    cache.registerCards(cards);
    expect(await cache.getOrFetch(cards[0]!.id)).toMatchObject({ kind: 'dynamic', fromCache: false });
    const fallback = await cache.getOrFetch(cards[1]!.id);
    expect(fallback?.kind).toBeUndefined();
    expect(fallback?.filePath).toContain(path.join('cards_cache', 'v27'));
    expect(fs.readdirSync(path.join(cacheDir, 'v27', 'dynamic')).map((file) => path.extname(file)).sort())
      .toEqual(['.missing', '.png']);

    const restarted = new CardImageCache(cacheDir);
    restarted.registerCards(cards);
    expect(await restarted.getOrFetch(cards[0]!.id)).toMatchObject({ kind: 'dynamic', fromCache: true });
    expect(await restarted.getOrFetch(cards[1]!.id)).toMatchObject({ fromCache: true });
    expect(calls).toEqual([cards[0]!.dynamicImageUrl, cards[1]!.dynamicImageUrl, basePortrait]);
  });

  it('заменяет старый портрет EA, разделяет кэш по источнику и перезагружает портрет после очистки', async () => {
    const dir = makeTempDir();
    const cacheDir = path.join(dir, 'cards_cache');
    fs.mkdirSync(cacheDir, { recursive: true });

    const fakePng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(320, 0xab),
    ]);
    const legacyPath = path.join(cacheDir, 'p231747.png');
    fs.writeFileSync(legacyPath, fakePng);
    const badgeDir = path.join(cacheDir, 'clubs');
    fs.mkdirSync(badgeDir);
    const badgePath = path.join(badgeDir, '243.png');
    fs.writeFileSync(badgePath, fakePng);

    const imageCache = new CardImageCache(cacheDir);
    expect(fs.existsSync(legacyPath)).toBe(false);
    imageCache.registerCards([{
      ...MOCK_CARDS[0]!,
      id: '231747',
      basePlayerId: '231747',
      imageKind: 'PORTRAIT',
      sourceImageUrl: 'https://ratings-images-prod.pulse.ea.com/FC25/full/player-portraits/p231747.png?padding=0.7',
    }]);
    const realFetch = globalThis.fetch;
    const eaFetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input).startsWith('https://ratings-images-prod.pulse.ea.com/')) {
        expect(String(input)).toBe('https://ratings-images-prod.pulse.ea.com/FC27/components/players/p231747.webp');
        return new Response(new Uint8Array(fakePng), { headers: { 'Content-Type': 'image/png' } });
      }
      return realFetch(input, init);
    });
    const server = new DraftRoomServer({
      distDir: path.resolve(process.cwd(), 'dist'),
      cardsDirs: [],
      cardImageCache: imageCache,
      cloudflaredSearchDirs: [],
      recommendedCloudflaredDir: dir,
    });
    activeServers.push(server);

    const started = await server.start({ hostName: 'CacheHost', port: 0 });

    const res = await fetch(`${started.localUrl}/api/card-image/231747`);
    expect(res.ok).toBe(true);
    expect(res.headers.get('content-type')).toContain('image/png');
    expect(res.headers.get('x-card-cache')).toBe('MISS');
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBe(fakePng.length);

    const promoRes = await fetch(`${started.localUrl}/api/card-image/231747_TOTW_94`);
    expect(promoRes.ok).toBe(true);
    expect(promoRes.headers.get('x-card-cache')).toBe('HIT');
    expect(imageCache.findCachedFile('231747')?.filePath).toContain(path.join('cards_cache', 'v27'));

    imageCache.clear();
    expect(fs.existsSync(badgePath)).toBe(true);
    const refreshed = await fetch(`${started.localUrl}/api/card-image/231747`);
    expect(refreshed.headers.get('x-card-cache')).toBe('MISS');
    expect(eaFetch.mock.calls.filter(([url]) => String(url).startsWith('https://ratings-images-prod.pulse.ea.com/'))).toHaveLength(2);

    const savePath = path.join(dir, 'saved_fc27.json');
    const saved = saveLocalFc27Database(savePath, {
      cards: [...MOCK_CARDS.slice(0, 5), { ...MOCK_CARDS[0]!, id: 'low-69', ovr: 69 }],
      sourceLabel: 'Test',
    });
    expect(saved.cards).toHaveLength(5);
    expect(saved.droppedBelow75).toBe(1);
  });

  it('Fc27DatabaseSyncService.loadLocal() не кеширует null навсегда при временной недоступности файла и собирает диагностику путей', () => {
    const dir = makeTempDir();
    const primaryPath = path.join(dir, 'data', 'fc27_cards_db.json');
    const missingBackupPath = path.join(dir, 'resources', 'data', 'fc27_cards_db.json');

    const service = new Fc27DatabaseSyncService({
      savePath: primaryPath,
      searchPaths: [
        { filePath: primaryPath, writable: true, fallbackLabel: 'Локальная база' },
        { filePath: missingBackupPath, writable: false, fallbackLabel: 'Ресурсы' },
      ],
    });

    // 1) При старте файла ещё нет / временно недоступен -> возвращается null, диагностика записана, но null НЕ залипает в кэше!
    expect(service.warmUp()).toBeNull();
    expect(service.getLastLoadDiagnostics().some((line) => line.startsWith('missing:'))).toBe(true);

    // 2) Файл появляется на диске -> повторный loadLocal() без forceReload обязан сразу загрузить полную базу
    saveLocalFc27Database(primaryPath, {
      cards: MOCK_CARDS.slice(0, 12),
      sourceLabel: 'EA FC 27 Test DB',
    });

    const loaded = service.loadLocal();
    expect(loaded).not.toBeNull();
    expect(loaded!.cards).toHaveLength(12);
    expect(loaded!.filePath).toBe(primaryPath);
    expect(service.getLastLoadDiagnostics().some((line) => line.startsWith('loaded:'))).toBe(true);
  });
});
