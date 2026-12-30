import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { DraftCard } from '../shared/types';
import { DbBundleManager } from '../electron/dbBundleManager';
import {
  SanityCheckError,
  buildDbBundleBuffers,
  computeSha256,
  isCloudflareChallenge,
  mergePositionalGgrIntoCards,
  unpackAndVerifyBundleBuffer,
  validateBundleSanity,
  writeBundleAtomically,
  // @ts-expect-error ESM script module without .d.ts
} from '../scripts/build-db-bundle.mjs';
// @ts-expect-error ESM relay server module without .d.ts
import { createRelayServer } from '../relay-server/server.mjs';

const TMP_ROOT = path.resolve(process.cwd(), '.tmp', 'vitest-db-bundle');
const createdDirs: string[] = [];

function makeTempDir(prefix: string): string {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, `${prefix}-`));
  createdDirs.push(dir);
  return dir;
}

function makeSampleCard(index: number, overrides: Partial<DraftCard> = {}): DraftCard {
  const eaId = 200000 + index;
  const ovr = 76 + (index % 16);
  const ggr = Number((75 + (index % 18) + 0.4).toFixed(1));
  return {
    id: `card-${eaId}`,
    basePlayerId: `base-${eaId}`,
    futdbPlayerId: eaId,
    resourceId: String(eaId),
    name: `Player ${index}`,
    ovr,
    ggRating: ggr,
    ggrByPosition: { CM: ggr, CDM: Number((ggr - 1.5).toFixed(1)) },
    positions: ['CM', 'CDM'],
    clubId: '10',
    clubName: 'Test FC',
    leagueId: '13',
    leagueName: 'Premier League',
    nationId: '14',
    nationName: 'England',
    cardType: 'STANDARD',
    rarityName: 'Rare Gold',
    tierCost: 3,
    coinPrice: 2500 + index * 100,
    stats: {
      pac: 75 + (index % 20),
      sho: 72 + (index % 20),
      pas: 76 + (index % 18),
      dri: 77 + (index % 18),
      def: 70 + (index % 20),
      phy: 73 + (index % 20),
    },
    ...overrides,
  };
}

function makeSampleCards(count: number, versionTag = 'v1'): DraftCard[] {
  return Array.from({ length: count }, (_, idx) =>
    makeSampleCard(idx + 1, {
      name: `Player ${versionTag} #${idx + 1}`,
    }),
  );
}

afterEach(() => {
  while (createdDirs.length > 0) {
    const dir = createdDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
  try {
    if (fs.existsSync(TMP_ROOT) && fs.readdirSync(TMP_ROOT).length === 0) {
      fs.rmdirSync(TMP_ROOT);
    }
  } catch {
    // ignore
  }
});

describe('DB bundle builder, compression, SHA-256 & sanity-check', () => {
  it('merges positional GG, builds gzip-9 bundle, verifies sha256 and rejects tampered bytes', () => {
    const cards = makeSampleCards(50, 'v1').map((c, idx) =>
      idx === 0 ? { ...c, ggrByPosition: undefined } : c,
    );
    const posCache = new Map<string, Record<string, number>>([
      [String(cards[0]!.futdbPlayerId), { CM: 89.2, CDM: 87.6 }],
    ]);

    const merged = mergePositionalGgrIntoCards(cards, posCache);
    expect(merged.cards[0]!.ggrByPosition).toEqual({ CM: 89.2, CDM: 87.6 });
    expect(merged.enrichedFromCache).toBe(1);

    const built = buildDbBundleBuffers({
      cards: merged.cards,
      updatedAt: '2026-12-26T04:00:00.000Z',
      sourceLabel: 'Test EA FC 27',
    });

    expect(built.gzipBuffer.length).toBeLessThan(built.manifest.rawBytes);
    expect(built.manifest.sha256).toBe(computeSha256(built.gzipBuffer));
    expect(built.manifest.cardsCount).toBe(50);
    expect(built.manifest.ggrCount).toBe(50);
    expect(built.manifest.gzipBytes).toBe(built.gzipBuffer.length);

    const outDir = makeTempDir('out');
    const written = writeBundleAtomically(outDir, built.gzipBuffer, built.manifest);
    expect(fs.existsSync(written.bundlePath)).toBe(true);
    expect(fs.existsSync(written.manifestPath)).toBe(true);

    const diskGz = fs.readFileSync(written.bundlePath);
    const unpacked = unpackAndVerifyBundleBuffer(diskGz, built.manifest.sha256);
    expect(unpacked.sha256).toBe(built.manifest.sha256);
    expect(unpacked.payload.premergedPositionalGgr).toBe(true);
    expect(unpacked.payload.cards).toHaveLength(50);
    expect(unpacked.payload.cards[0].ggrByPosition).toEqual({ CM: 89.2, CDM: 87.6 });

    // Портим один байт в архиве — проверка SHA-256 обязана отказать
    const tampered = Buffer.from(diskGz);
    tampered[tampered.length - 1] = (tampered[tampered.length - 1]! ^ 0xff) & 0xff;
    expect(() => unpackAndVerifyBundleBuffer(tampered, built.manifest.sha256)).toThrow(/sha-?256/i);
  });

  it('rejects broken sanity-check (<90% cards, OVR<75, empty GG, legacy card) without overwriting active bundle', () => {
    const outDir = makeTempDir('sanity');
    const goodCards = makeSampleCards(50, 'good');
    const goodBuilt = buildDbBundleBuffers({
      cards: goodCards,
      updatedAt: '2026-12-26T04:00:00.000Z',
    });
    const written = writeBundleAtomically(outDir, goodBuilt.gzipBuffer, goodBuilt.manifest);
    const originalSha = computeSha256(fs.readFileSync(written.bundlePath));

    // < 90% от предыдущей базы (40 < 45)
    expect(() =>
      validateBundleSanity(makeSampleCards(40, 'shrunk'), { previousCardsCount: 50 }),
    ).toThrow(SanityCheckError);

    // Карта с OVR < 75
    const withSilver = makeSampleCards(50, 'silver');
    withSilver[10] = makeSampleCard(11, { ovr: 74 });
    expect(() => validateBundleSanity(withSilver, { previousCardsCount: 50 })).toThrow(
      SanityCheckError,
    );

    // Пустой GG-рейтинг
    const noGg = makeSampleCards(50, 'nogg').map((c) => ({
      ...c,
      ggRating: undefined,
      ggrByPosition: undefined,
    }));
    expect(() => validateBundleSanity(noGg, { previousCardsCount: 50 })).toThrow(SanityCheckError);

    // Удалённая устаревшая карта (Лев Яшин)
    const withYashin = makeSampleCards(50, 'yashin');
    withYashin[3] = makeSampleCard(4, { name: 'Lev Yashin' });
    expect(() => validateBundleSanity(withYashin, { previousCardsCount: 50 })).toThrow(
      SanityCheckError,
    );

    // Рабочий файл на диске остался абсолютно нетронутым
    expect(computeSha256(fs.readFileSync(written.bundlePath))).toBe(originalSha);
  });

  it('detects Cloudflare 403 challenge accurately without false positives', () => {
    expect(
      isCloudflareChallenge(
        403,
        new Headers({ 'cf-mitigated': 'challenge', 'content-type': 'text/html' }),
        '<!DOCTYPE html><title>Just a moment...</title>',
      ),
    ).toBe(true);

    expect(
      isCloudflareChallenge(
        403,
        new Headers({ server: 'cloudflare' }),
        '<html>Attention Required! | Cloudflare</html>',
      ),
    ).toBe(true);

    expect(
      isCloudflareChallenge(200, new Headers({ 'content-type': 'application/json' }), '{"ok":true}'),
    ).toBe(false);
  });
});

describe('Amvera relay-server /api/db/manifest & /api/db/bundle.gz cache mirror', () => {
  it('caches manifest for TTL with ETag/304, caches bundle.gz on disk until sha256 changes, and falls back stale on error', async () => {
    const cacheDir = makeTempDir('relay-db-cache');
    const v1 = buildDbBundleBuffers({
      cards: makeSampleCards(45, 'v1'),
      updatedAt: '2026-12-20T04:00:00.000Z',
    });
    const v2 = buildDbBundleBuffers({
      cards: makeSampleCards(48, 'v2'),
      updatedAt: '2026-12-27T04:00:00.000Z',
    });

    let activeVersion = v1;
    let failUpstream = false;
    let manifestFetches = 0;
    let bundleFetches = 0;

    const mockFetch = async (url: string) => {
      if (failUpstream) {
        return new Response('Upstream unavailable', { status: 503 });
      }
      if (url.endsWith('db-manifest.json')) {
        manifestFetches += 1;
        return new Response(JSON.stringify(activeVersion.manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('db-bundle.json.gz')) {
        bundleFetches += 1;
        return new Response(activeVersion.gzipBuffer, {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const relay = createRelayServer({
      dbCacheDir: cacheDir,
      dbManifestTtlMs: 80, // короткий TTL для быстрого теста смены версии
      dbUpstreamManifestUrl: 'https://example.test/db-manifest.json',
      dbUpstreamBundleUrl: 'https://example.test/db-bundle.json.gz',
      dbFetch: mockFetch,
      imageCacheDir: null,
    });

    const { port } = await relay.listen(0, '127.0.0.1');
    const baseUrl = `http://127.0.0.1:${port}`;
    try {
      // 1. Первый запрос манифеста -> MISS
      const m1 = await fetch(`${baseUrl}/api/db/manifest`);
      expect(m1.status).toBe(200);
      expect(m1.headers.get('x-db-cache')).toBe('MISS');
      const etag1 = m1.headers.get('etag');
      expect(etag1).toBeTruthy();
      expect((await m1.json()).sha256).toBe(v1.manifest.sha256);
      expect(manifestFetches).toBe(1);

      // 2. Повторный запрос в пределах TTL -> HIT без обращения к GitHub
      const m2 = await fetch(`${baseUrl}/api/db/manifest`);
      expect(m2.status).toBe(200);
      expect(m2.headers.get('x-db-cache')).toBe('HIT');
      expect(manifestFetches).toBe(1);

      // 3. ETag If-None-Match -> 304 Not Modified
      const m304 = await fetch(`${baseUrl}/api/db/manifest`, {
        headers: { 'If-None-Match': etag1! },
      });
      expect(m304.status).toBe(304);

      // 4. Первый запрос bundle.gz -> качает с upstream, пишет на диск, отдаёт application/gzip + max-age=3600
      const b1 = await fetch(`${baseUrl}/api/db/bundle.gz`);
      expect(b1.status).toBe(200);
      expect(b1.headers.get('content-type')).toBe('application/gzip');
      expect(b1.headers.get('cache-control')).toBe('public, max-age=3600');
      expect(b1.headers.get('x-db-cache')).toBe('MISS');
      const buf1 = Buffer.from(await b1.arrayBuffer());
      expect(crypto.createHash('sha256').update(buf1).digest('hex')).toBe(v1.manifest.sha256);
      expect(bundleFetches).toBe(1);

      // 5. Повторный запрос bundle.gz -> HIT с диска, 0 скачиваний с upstream
      const b2 = await fetch(`${baseUrl}/api/db/bundle.gz`);
      expect(b2.status).toBe(200);
      expect(b2.headers.get('x-db-cache')).toBe('HIT');
      const buf2 = Buffer.from(await b2.arrayBuffer());
      expect(buf2.equals(buf1)).toBe(true);
      expect(bundleFetches).toBe(1);

      // 6. Истекает TTL и на GitHub появляется v2 с новым sha256 -> перекачивает 1 раз
      activeVersion = v2;
      await new Promise((r) => setTimeout(r, 110));

      const m3 = await fetch(`${baseUrl}/api/db/manifest`);
      expect(m3.status).toBe(200);
      expect((await m3.json()).sha256).toBe(v2.manifest.sha256);
      expect(manifestFetches).toBe(2);

      const b3 = await fetch(`${baseUrl}/api/db/bundle.gz`);
      expect(b3.status).toBe(200);
      expect(b3.headers.get('x-db-cache')).toBe('MISS');
      const buf3 = Buffer.from(await b3.arrayBuffer());
      expect(crypto.createHash('sha256').update(buf3).digest('hex')).toBe(v2.manifest.sha256);
      expect(bundleFetches).toBe(2);

      // 7. При падении upstream после истечения TTL отдаёт STALE-манифест из кэша
      failUpstream = true;
      await new Promise((r) => setTimeout(r, 110));
      const mStale = await fetch(`${baseUrl}/api/db/manifest`);
      expect(mStale.status).toBe(200);
      expect(mStale.headers.get('x-db-cache')).toBe('STALE');
      expect((await mStale.json()).sha256).toBe(v2.manifest.sha256);
    } finally {
      await relay.close();
    }
  });
});

describe('Electron DbBundleManager async load, SWR background update, deferred apply & .bak rollback', () => {
  it('loads seed asynchronously, updates via fallback on primary failure, saves .bak and rolls back cleanly', async () => {
    const seedDir = makeTempDir('seed');
    const dataDir = makeTempDir('data');

    const v1 = buildDbBundleBuffers({
      cards: makeSampleCards(50, 'v1'),
      updatedAt: '2026-12-20T04:00:00.000Z',
    });
    const v2 = buildDbBundleBuffers({
      cards: makeSampleCards(52, 'v2'),
      updatedAt: '2026-12-27T04:00:00.000Z',
    });

    const seeded = writeBundleAtomically(seedDir, v1.gzipBuffer, v1.manifest);

    // Primary (Amvera) отвечает 503 -> менеджер обязан автоматически откатиться на GitHub fallback
    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.includes('amvera.test')) {
        return new Response('Down', { status: 503 });
      }
      if (s.includes('github.test') && s.endsWith('db-manifest.json')) {
        return new Response(JSON.stringify(v2.manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (s.includes('github.test') && s.endsWith('db-bundle.json.gz')) {
        return new Response(v2.gzipBuffer, {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' },
        });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    const events: Array<{ pendingApply: boolean; cardsCount?: number }> = [];
    const manager = new DbBundleManager({
      dataDir,
      seedLocations: [{ bundlePath: seeded.bundlePath, manifestPath: seeded.manifestPath }],
      primaryManifestUrl: 'https://amvera.test/api/db/manifest',
      primaryBundleUrl: 'https://amvera.test/api/db/bundle.gz',
      fallbackManifestUrl: 'https://github.test/db-manifest.json',
      fallbackBundleUrl: 'https://github.test/db-bundle.json.gz',
      fetchImpl: mockFetch,
      onUpdated: (ev) => {
        events.push({ pendingApply: ev.pendingApply, cardsCount: ev.cards?.length });
      },
    });

    // 1. Быстрая асинхронная загрузка стартового seed-бандла
    const initial = await manager.loadLocalAsync();
    expect(initial).not.toBeNull();
    expect(initial!.cards).toHaveLength(50);
    expect(initial!.loadTimeMs).toBeGreaterThanOrEqual(1);
    // Подождём фоновое подсеивание в dataDir
    await new Promise((r) => setTimeout(r, 40));
    expect(fs.existsSync(manager.activeBundlePath)).toBe(true);

    // 2. SWR-обновление вне активного драфта -> hot-reload + создание .bak
    const upd = await manager.checkAndUpdate({ manual: false, isDraftActive: false });
    expect(upd.ok).toBe(true);
    if (!upd.ok) throw new Error('expected ok');
    expect(upd.updated).toBe(true);
    expect(upd.pendingApply).toBe(false);
    expect(upd.cards).toHaveLength(52);
    expect(upd.status.sha256).toBe(v2.manifest.sha256);
    expect(upd.status.hasBackup).toBe(true);
    expect(fs.existsSync(manager.backupBundlePath)).toBe(true);
    expect(manager.getCachedCards()).toHaveLength(52);
    expect(events).toEqual([{ pendingApply: false, cardsCount: 52 }]);

    // 3. Откат к резервной копии (.bak) восстанавливает v1 (50 карт)
    const rb = await manager.rollbackToBackup();
    expect(rb.ok).toBe(true);
    if (!rb.ok) throw new Error('expected rollback ok');
    expect(rb.cards).toHaveLength(50);
    expect(rb.status.sha256).toBe(v1.manifest.sha256);
    expect(rb.status.hasBackup).toBe(false);
    expect(manager.getCachedCards()).toHaveLength(50);
    expect(fs.existsSync(manager.backupBundlePath)).toBe(false);
    expect(computeSha256(fs.readFileSync(manager.activeBundlePath))).toBe(v1.manifest.sha256);
  });

  it('queues pendingApply during active draft and rejects corrupted sha256 without overwriting active DB', async () => {
    const dataDir = makeTempDir('pending');
    const v1 = buildDbBundleBuffers({
      cards: makeSampleCards(50, 'v1'),
      updatedAt: '2026-12-20T04:00:00.000Z',
    });
    const v2 = buildDbBundleBuffers({
      cards: makeSampleCards(54, 'v2'),
      updatedAt: '2026-12-27T04:00:00.000Z',
    });
    writeBundleAtomically(dataDir, v1.gzipBuffer, v1.manifest);

    let corruptBundle = true;
    const mockFetch = (async (url: string | URL) => {
      const s = String(url);
      if (s.endsWith('manifest') || s.endsWith('db-manifest.json')) {
        return new Response(JSON.stringify(v2.manifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (corruptBundle) {
        return new Response(zlib.gzipSync(Buffer.from('{"cards":[]}')), {
          status: 200,
          headers: { 'Content-Type': 'application/gzip' },
        });
      }
      return new Response(v2.gzipBuffer, {
        status: 200,
        headers: { 'Content-Type': 'application/gzip' },
      });
    }) as typeof fetch;

    const manager = new DbBundleManager({
      dataDir,
      primaryManifestUrl: 'https://amvera.test/api/db/manifest',
      primaryBundleUrl: 'https://amvera.test/api/db/bundle.gz',
      fallbackManifestUrl: 'https://github.test/db-manifest.json',
      fallbackBundleUrl: 'https://github.test/db-bundle.json.gz',
      fetchImpl: mockFetch,
    });

    await manager.loadLocalAsync();
    expect(manager.getCachedCards()).toHaveLength(50);

    // 1. Битый SHA-256 -> отказ, рабочая база v1 не тронута
    const bad = await manager.checkAndUpdate({ manual: true, isDraftActive: false });
    expect(bad.ok).toBe(false);
    expect(manager.getCachedCards()).toHaveLength(50);
    expect(computeSha256(fs.readFileSync(manager.activeBundlePath))).toBe(v1.manifest.sha256);

    // 2. Валидное обновление во время активного драфта -> pendingApply=true, в памяти остаётся v1
    corruptBundle = false;
    const queued = await manager.checkAndUpdate({ manual: false, isDraftActive: true });
    expect(queued.ok).toBe(true);
    if (!queued.ok) throw new Error('expected queued ok');
    expect(queued.updated).toBe(true);
    expect(queued.pendingApply).toBe(true);
    expect(manager.getCachedCards()).toHaveLength(50);
    expect(manager.getStatus().pendingApply).toBe(true);

    // 3. Драфт завершён -> applyPendingUpdate() мгновенно переключает память на v2 (54 карты)
    const applied = await manager.applyPendingUpdate();
    expect(applied.ok).toBe(true);
    if (!applied.ok) throw new Error('expected applied ok');
    expect(applied.updated).toBe(true);
    expect(applied.pendingApply).toBe(false);
    expect(applied.cards).toHaveLength(54);
    expect(manager.getCachedCards()).toHaveLength(54);
    expect(manager.getStatus().pendingApply).toBe(false);
  });
});
