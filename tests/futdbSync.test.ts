import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CardImageCache } from '../electron/cardImageCache';
import { Fc27DatabaseSyncService } from '../electron/fc27Sync';
import {
  FutDbSyncService,
  mapFutDbPlayerToDraftCard,
  type FutDbMetaDictionaries,
  type FutDbPlayerRaw,
} from '../electron/futdbSync';
import { DraftRoomServer } from '../electron/server';
import { DEFAULT_OVR_TIER_THRESHOLDS, resolveKnownClubId } from '../shared/tierEngine';
import type { DraftCard } from '../shared/types';
import { getShortPlayerName } from '../src/components/FutCard';

const tempDirs: string[] = [];
const activeServers: DraftRoomServer[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fc27-futdb-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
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

const SAMPLE_META: FutDbMetaDictionaries = {
  updatedAt: '2026-12-21T12:00:00Z',
  clubs: {
    '243': 'Real Madrid',
    '112658': 'ICON',
    '10': 'Manchester City',
  },
  leagues: {
    '53': 'LALIGA EA SPORTS',
    '2118': 'ICONS',
    '13': 'Premier League',
  },
  nations: {
    '18': 'France',
    '27': 'Italy',
    '36': 'Norway',
  },
  rarities: {
    '1': 'Gold Rare',
    '3': 'TOTW',
    '12': 'Icon',
    '72': 'Hero',
    '99': 'Winter Wildcards',
  },
};

describe('FUT-DB.com бесплатный REST API v27 — маппер, квота и ленивый дисковый кэш', () => {
  it('маппит полевых и вратарей, отсеивает <75 OVR, подставляет null-статы от базового игрока и назначает тиры по OVR', () => {
    // 1. Серебряная карта 74 OVR строго отбрасывается
    const silverRaw: FutDbPlayerRaw = {
      id: 9001,
      resourceId: 9001,
      resourceBaseId: 9001,
      commonName: 'Silver Star',
      rating: 74,
      position: 'ST',
      rarity: 99,
      club: 243,
      league: 53,
      nation: 18,
    };
    expect(mapFutDbPlayerToDraftCard(silverRaw, SAMPLE_META)).toBeNull();

    // 2. Базовый золотой Mbappé (91 OVR) с полными 6 статами
    const baseMbappeRaw: FutDbPlayerRaw = {
      id: 101,
      resourceId: 231747,
      resourceBaseId: 231747,
      commonName: 'Kylian Mbappé',
      rating: 91,
      position: 'ST',
      positionAlternatives: ['LW'],
      rarity: 1,
      club: 243,
      league: 53,
      nation: 18,
      pace: 97,
      shooting: 90,
      passing: 81,
      dribbling: 93,
      defending: 37,
      physicality: 77,
    };
    const baseMapped = mapFutDbPlayerToDraftCard(baseMbappeRaw, SAMPLE_META, {
      ovrThresholds: DEFAULT_OVR_TIER_THRESHOLDS,
    });
    expect(baseMapped).not.toBeNull();
    expect(baseMapped!.card.id).toBe('231747');
    expect(baseMapped!.card.basePlayerId).toBe('231747');
    expect(baseMapped!.card.positions).toEqual(['ST', 'LW']);
    expect(baseMapped!.card.cardType).toBe('STANDARD');
    expect(baseMapped!.card.tierCost).toBe(15);
    expect(baseMapped!.card.stats).toEqual({
      pac: 97,
      sho: 90,
      pas: 81,
      dri: 93,
      def: 37,
      phy: 77,
    });
    expect(baseMapped!.card.imageUrl).toBe('/api/futdb/player-image/101');
    expect(baseMapped!.card.clubImageUrl).toBe('/api/futdb/club-image/243');
    expect(baseMapped!.card.nationImageUrl).toBe('/api/futdb/nation-image/18');
    expect(baseMapped!.card.leagueImageUrl).toBe('/api/futdb/league-image/53');

    // 3. Спецкарта Mbappé Winter Wildcards (93 OVR) с null-полями passing/defending на бесплатном тарифе
    const baseIndex = new Map<string, DraftCard>([[baseMapped!.card.basePlayerId, baseMapped!.card]]);
    const wwMbappeRaw: FutDbPlayerRaw = {
      id: 505,
      resourceId: 50563395,
      resourceBaseId: 231747,
      commonName: 'Kylian Mbappé',
      rating: 93,
      position: 'ST',
      positionAlternatives: ['LW', 'RW'],
      rarity: 99,
      club: 243,
      league: 53,
      nation: 18,
      pace: 99,
      shooting: 93,
      passing: null,
      dribbling: 95,
      defending: null,
      physicality: 80,
    };
    const wwMapped = mapFutDbPlayerToDraftCard(wwMbappeRaw, SAMPLE_META, {
      basePlayerByResourceBaseId: baseIndex,
      ovrThresholds: DEFAULT_OVR_TIER_THRESHOLDS,
    });
    expect(wwMapped).not.toBeNull();
    expect(wwMapped!.usedStatFallback).toBe(true);
    expect(wwMapped!.card.id).toBe('50563395');
    // Запрет дубликатов: одинаковый basePlayerId с базовой картой!
    expect(wwMapped!.card.basePlayerId).toBe('231747');
    expect(wwMapped!.card.cardType).toBe('PROMO');
    expect(wwMapped!.card.cardShell).toBe('winter_wildcards');
    expect(wwMapped!.card.tierCost).toBe(15);
    // Для спецверсии неполный набор остаётся неизвестным до импорта метаданных.
    expect(wwMapped!.card.stats).toBeUndefined();

    // 4. Вратарь (GK) маппит diving/handling/kicking/reflexes/speed/positioning
    const gkRaw: FutDbPlayerRaw = {
      id: 202,
      resourceId: 230621,
      resourceBaseId: 230621,
      commonName: 'Gianluigi Donnarumma',
      rating: 90,
      position: 'GK',
      rarity: 3,
      club: 10,
      league: 13,
      nation: 27,
      diving: 91,
      handling: 86,
      kicking: 79,
      reflexes: 92,
      speed: 55,
      positioning: 89,
    };
    const gkMapped = mapFutDbPlayerToDraftCard(gkRaw, SAMPLE_META);
    expect(gkMapped).not.toBeNull();
    expect(gkMapped!.card.cardType).toBe('TOTW');
    expect(gkMapped!.card.cardShell).toBe('totw');
    expect(gkMapped!.card.stats).toEqual({
      pac: 91, // DIV
      sho: 86, // HAN
      pas: 79, // KIC
      dri: 92, // REF
      def: 55, // SPD
      phy: 89, // POS
    });
  });

  it('кэширует справочники 1 раз, ставит автопаузу при x-ratelimit-remaining < 20 и продолжает со следующей страницы', async () => {
    const dir = makeTempDir();
    const dbPath = path.join(dir, 'data', 'fc27_cards_db.json');
    const configPath = path.join(dir, 'data', 'futdb_config.json');
    const metaPath = path.join(dir, 'data', 'futdb_meta.json');
    const cacheDir = path.join(dir, 'cards_cache');

    const dbService = new Fc27DatabaseSyncService({
      savePath: dbPath,
      searchPaths: [{ filePath: dbPath, writable: true, fallbackLabel: 'Test DB' }],
    });
    const portraitCache = new CardImageCache(cacheDir);

    const calledUrls: string[] = [];
    let simulatedRemaining = 24; // 4 мета-запроса (23,22,21,20) + 1 страница игроков (19 < 20 => автопауза!)

    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      calledUrls.push(url);

      // Проверяем строгое соблюдение авторизации X-AUTH-TOKEN и отсутствие платных эндпоинтов
      const headersObj = (init?.headers ?? {}) as Record<string, string>;
      expect(headersObj['X-AUTH-TOKEN']).toBe('test-free-token');
      expect(url).not.toContain('/price');
      expect(url).not.toContain('/search');
      expect(url).not.toContain('/latest');
      expect(url).not.toContain('/rarities/');

      simulatedRemaining -= 1;
      const respHeaders = new Headers({
        'content-type': 'application/json',
        'x-ratelimit-limit': '1000',
        'x-ratelimit-remaining': String(simulatedRemaining),
      });

      if (url.includes('/api/rarities')) {
        return new Response(
          JSON.stringify({
            pagination: { pageCurrent: 1, pageTotal: 1, countTotal: 2 },
            items: [
              { id: 1, name: 'Gold Rare' },
              { id: 12, name: 'Icon' },
            ],
          }),
          { status: 200, headers: respHeaders },
        );
      }
      if (url.includes('/api/nations')) {
        return new Response(
          JSON.stringify({
            pagination: { pageCurrent: 1, pageTotal: 1 },
            items: [{ id: 18, name: 'France' }],
          }),
          { status: 200, headers: respHeaders },
        );
      }
      if (url.includes('/api/leagues')) {
        return new Response(
          JSON.stringify({
            pagination: { pageCurrent: 1, pageTotal: 1 },
            items: [
              { id: 53, name: 'LALIGA EA SPORTS' },
              { id: 2118, name: 'ICONS' },
            ],
          }),
          { status: 200, headers: respHeaders },
        );
      }
      if (url.includes('/api/clubs')) {
        return new Response(
          JSON.stringify({
            pagination: { pageCurrent: 1, pageTotal: 1 },
            items: [
              { id: 243, name: 'Real Madrid' },
              { id: 112658, name: 'ICON' },
            ],
          }),
          { status: 200, headers: respHeaders },
        );
      }
      if (url.includes('/api/players?page=1')) {
        return new Response(
          JSON.stringify({
            pagination: { pageCurrent: 1, pageTotal: 2, countTotal: 3 },
            items: [
              {
                id: 101,
                resourceId: 231747,
                resourceBaseId: 231747,
                commonName: 'Kylian Mbappé',
                rating: 91,
                position: 'ST',
                rarity: 1,
                club: 243,
                league: 53,
                nation: 18,
                pace: 97,
                shooting: 90,
                passing: 81,
                dribbling: 93,
                defending: 37,
                physicality: 77,
              },
              {
                id: 102,
                resourceId: 999999,
                resourceBaseId: 999999,
                commonName: 'Bronze Youth',
                rating: 63,
                position: 'CB',
                rarity: 1,
                club: 243,
                league: 53,
                nation: 18,
              },
            ],
          }),
          { status: 200, headers: respHeaders },
        );
      }
      if (url.includes('/api/players?page=2')) {
        return new Response(
          JSON.stringify({
            pagination: { pageCurrent: 2, pageTotal: 2, countTotal: 3 },
            items: [
              {
                id: 201,
                resourceId: 192985,
                resourceBaseId: 192985,
                commonName: 'Zinedine Zidane',
                rating: 94,
                position: 'CAM',
                positionAlternatives: ['CM'],
                rarity: 12,
                club: 112658,
                league: 2118,
                nation: 18,
                pace: 85,
                shooting: 91,
                passing: 95,
                dribbling: 95,
                defending: 75,
                physicality: 86,
              },
            ],
          }),
          { status: 200, headers: respHeaders },
        );
      }

      return new Response('Not found', { status: 404 });
    };

    const service = new FutDbSyncService({
      paths: { configPath, metaPath, cacheRootDir: cacheDir },
      dbService,
      fallbackPortraitCache: portraitCache,
      fetchImpl: mockFetch,
    });

    // Запуск 1: скачивает справочники + стр. 1, видит remaining=19 (<20) -> автопауза с сохранением!
    const run1 = await service.runSync({
      apiKey: 'test-free-token',
      requestDelayMs: 50,
      quotaSafetyBuffer: 20,
    });
    expect(run1.ok).toBe(true);
    if (!run1.ok) return;
    expect(run1.pausedByQuota).toBe(true);
    expect(run1.lastDownloadedPage).toBe(1);
    expect(run1.totalPages).toBe(2);
    expect(run1.cards).toHaveLength(1);
    expect(run1.cards[0]!.name).toBe('Kylian Mbappé');
    expect(run1.droppedBelow75).toBe(1);
    expect(fs.existsSync(metaPath)).toBe(true);

    // Имитируем следующий день: суточная квота обновилась до 1000
    simulatedRemaining = 1000;
    service.saveConfig({ rateLimitRemaining: 1000 });
    const urlsBeforeResume = calledUrls.length;

    // Запуск 2 (продолжение): НЕ должен перекачивать справочники и стр. 1 — сразу идёт на page=2!
    const run2 = await service.runSync({
      apiKey: 'test-free-token',
      requestDelayMs: 50,
    });
    expect(run2.ok).toBe(true);
    if (!run2.ok) return;
    expect(run2.pausedByQuota).toBe(false);
    expect(run2.completedAllPages).toBe(true);
    expect(run2.lastDownloadedPage).toBe(2);
    expect(run2.cards).toHaveLength(2);
    expect(run2.cards.some((c) => c.name === 'Zinedine Zidane' && c.cardType === 'ICON')).toBe(
      true,
    );

    const resumedCalls = calledUrls.slice(urlsBeforeResume);
    expect(resumedCalls).toEqual(['https://api.fut-db.com/api/players?page=2']);
  });

  it('отдаёт лениво закэшированные картинки игрока, клуба, нации и лиги с диска по /api/futdb/*-image/:id (X-Card-Cache: HIT)', async () => {
    const dir = makeTempDir();
    const cacheDir = path.join(dir, 'cards_cache');
    const fakePng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(220, 0xcd),
    ]);

    for (const [sub, file] of [
      ['players', '101.png'],
      ['clubs', '243.png'],
      ['nations', '18.png'],
      ['v27/leagues', '53.png'],
    ] as const) {
      const subDir = path.join(cacheDir, sub);
      fs.mkdirSync(subDir, { recursive: true });
      fs.writeFileSync(path.join(subDir, file), fakePng);
    }

    const server = new DraftRoomServer({
      distDir: path.resolve(process.cwd(), 'dist'),
      cardsDirs: [],
      cardImageCache: new CardImageCache(cacheDir),
      cloudflaredSearchDirs: [],
      recommendedCloudflaredDir: dir,
    });
    activeServers.push(server);

    const started = await server.start({ hostName: 'FutDbHost', port: 0 });

    for (const endpoint of [
      '/api/futdb/player-image/101',
      '/api/futdb/club-image/243',
      '/api/futdb/nation-image/18',
      '/api/futdb/league-image/53',
    ]) {
      const res = await fetch(`${started.localUrl}${endpoint}`);
      expect(res.ok).toBe(true);
      expect(res.headers.get('content-type')).toContain('image/png');
      expect(res.headers.get('x-card-cache')).toBe('HIT');
      const buf = Buffer.from(await res.arrayBuffer());
      expect(buf.length).toBe(fakePng.length);
    }

    // Компактный WebP-флаг Германии (96 байт < 120 байт) не отбрасывается кэшем (MIN_VALID_ASSET_BYTES = 48)
    const tinyWebpFlag = Buffer.concat([
      Buffer.from('RIFF\x58\x00\x00\x00WEBP', 'binary'),
      Buffer.alloc(84, 0xaa),
    ]);
    fs.writeFileSync(path.join(cacheDir, 'nations', '21.webp'), tinyWebpFlag);
    const gerRes = await fetch(`${started.localUrl}/api/futdb/nation-image/21`);
    expect(gerRes.ok).toBe(true);
    expect(gerRes.headers.get('content-type')).toContain('image/webp');
    expect(gerRes.headers.get('x-card-cache')).toBe('HIT');
  });

  it('корректно сокращает составные фамилии и распознаёт дополнительные эмблемы клубов', () => {
    expect(getShortPlayerName('Micky van de Ven')).toBe('van de Ven');
    expect(getShortPlayerName('Edwin van der Sar')).toBe('van der Sar');
    expect(getShortPlayerName('Alexis Mac Allister')).toBe('Mac Allister');
    expect(getShortPlayerName('Kim Min Jae')).toBe('Min Jae');
    expect(getShortPlayerName('David De Gea')).toBe('De Gea');
    expect(getShortPlayerName('Gianluigi Buffon')).toBe('Buffon');

    expect(resolveKnownClubId('TSG Hoffenheim')).toBe(10029);
    expect(resolveKnownClubId('Leverkusen')).toBe(32);
    expect(resolveKnownClubId('Man Utd')).toBe(11);
  });
});
