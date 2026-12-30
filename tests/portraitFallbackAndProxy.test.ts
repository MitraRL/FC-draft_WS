import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error ESM-сервер релея без d.ts
import { createRelayServer, ALLOWED_IMAGE_PROXY_HOSTS, isPrivateOrReservedIp, validateProxyImageUrl } from '../relay-server/server.mjs';
import { generateDraftPack } from '../shared/data/mockCards';
import { createInitialDraftState } from '../shared/engine/draftEngine';
import { ALLOWED_IMAGE_PROXY_HOSTS as CLIENT_ALLOWED_HOSTS, buildRelayImageProxyUrl } from '../shared/imageProxy';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
  sanitizeCardForPublicSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, FormationId } from '../shared/types';
import { buildCardPortraitCandidates, resolveCardEmblemUrls } from '../src/components/FutCard';
import {
  clearResolvedImageCaches,
  rememberResolvedPortrait,
  rememberResolvedUrl,
  resolveEmblemCandidateUrls,
  resolvedUrlCache,
} from '../src/utils/imageResolver';

const realDb = JSON.parse(
  fs.readFileSync(path.resolve('public/data/fc27_cards_db.json'), 'utf8'),
) as { cards: DraftCard[] };
const realCards = realDb.cards;

const TARGET_8_CARD_SPECS: ReadonlyArray<{
  id: string;
  label: string;
  basePlayerId: string;
  expectDynamic: boolean;
}> = [
  { id: '50562269', label: 'Donnarumma 90 (TOTW)', basePlayerId: '230621', expectDynamic: true },
  { id: '67371523', label: 'Atubolu 81 (TOTW)', basePlayerId: '262659', expectDynamic: true },
  { id: '50521556', label: 'Skorupski 83 (TOTW)', basePlayerId: '189908', expectDynamic: true },
  { id: '50547170', label: 'Schlager 80 (TOTW)', basePlayerId: '215522', expectDynamic: true },
  { id: '50576397', label: 'Aguerd 85 (TOTW)', basePlayerId: '244749', expectDynamic: true },
  { id: '50603566', label: 'Risser 85 (Future Stars)', basePlayerId: '271918', expectDynamic: true },
  { id: '119152', label: 'Kolo Touré 86 (Base Hero)', basePlayerId: '119152', expectDynamic: false },
  { id: '50608873', label: 'Jon Martín 85 (Future Stars)', basePlayerId: '277225', expectDynamic: true },
  { id: '50501369', label: 'Micah Richards 87 (Hall of FUT)', basePlayerId: '169721', expectDynamic: true },
];

const FORBIDDEN_LOCAL_RE = /(?:^file:\/\/|^fc-card:\/\/|^fc-asset:\/\/|^\/api\/|^\.?\/cards\/|^[A-Za-z]:\\)/i;

const runningRelays: Array<{ close: () => Promise<void> }> = [];
const tempDirs: string[] = [];

function createTempDiskCacheDir(prefix: string): string {
  const root = path.resolve('.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  clearResolvedImageCaches();
  while (runningRelays.length > 0) {
    const relay = runningRelays.pop();
    if (relay) {
      await relay.close();
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Портреты, эмблемы в wireCompact, единый imageResolver и resolvedUrlCache', () => {
  it('сохраняет портрет, резервный headshot и студийный fallback для всех 8 проблемных карт и Richards 87 (proxy-first на Amvera)', () => {
    const targetCards = TARGET_8_CARD_SPECS.map((spec) => {
      const card = realCards.find((c) => c.id === spec.id);
      expect(card, `Карта ${spec.label} не найдена в fc27_cards_db.json`).toBeDefined();
      return card!;
    });

    const pack = generateDraftPack('4-2-1-3', { seed: 202788 }, realCards);
    const state = createInitialDraftState({
      settings: { formationId: '4-2-1-3', appMode: 'ONLINE', initialControlMode: 'PLAYERS' },
      pack,
      seed: 202788,
    });
    state.rounds[0]!.cards = [...targetCards, ...state.rounds[0]!.cards.slice(targetCards.length)];

    const pub = buildPublicDraftSnapshot(state, { roomId: 'IMGCHK', stateVersion: 1 });
    expect(pub.wireCompact).toBe(1);
    const hydrated = hydratePublicSnapshotToRoomSnapshot(pub);
    const roundCards = hydrated.draft!.rounds[0]!.cards;

    for (const spec of TARGET_8_CARD_SPECS) {
      const card = roundCards.find((c) => c.id === spec.id);
      expect(card, `Гидрированная карта ${spec.label}`).toBeDefined();
      expect(card!.imageUrl).toMatch(/^https:\/\//);
      expect(card!.sourceImageUrl).toBe(
        `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${spec.basePlayerId}.webp`,
      );
      expect(card!.dynamicImageUrl).toMatch(/^https:\/\/game-assets\.fut\.gg\/.*\/2027\/player-item\//);

      // На домене Amvera (proxyBase === '') внешние CDN идут СРАЗУ через /api/img?u=...
      const { portraitCandidates } = buildCardPortraitCandidates(card!, {
        isElectron: false,
        proxyBase: '',
      });
      const srcs = portraitCandidates.map((c) => c.src);
      expect(new Set(srcs).size).toBe(srcs.length);

      if (spec.expectDynamic) {
        // 1-й шаг на Amvera: динамический портрет сразу через /api/img?u=...
        expect(portraitCandidates[0]!.isDynamic).toBe(true);
        expect(portraitCandidates[0]!.src).toBe(
          `/api/img?u=${encodeURIComponent(card!.dynamicImageUrl!)}`,
        );
        // 2-й шаг: базовый headshot EA FC27 через /api/img?u=... со снятием isDynamic
        const eaProxyIdx = portraitCandidates.findIndex(
          (c) =>
            c.src === `/api/img?u=${encodeURIComponent(card!.sourceImageUrl!)}` &&
            c.isDynamic === false,
        );
        expect(eaProxyIdx).toBeGreaterThan(0);
        // Прямой динамический URL и прямой EA headshot сохранены как резерв
        expect(srcs).toContain(card!.dynamicImageUrl);
        expect(srcs).toContain(card!.sourceImageUrl);
      } else {
        // Kolo Touré 86 (Base Hero, EA 403): обязан иметь студийный FUT.GG и FutWiz через /api/img и напрямую
        expect(portraitCandidates.every((c) => c.isDynamic === false)).toBe(true);
        expect(srcs).toContain(`/api/img?u=${encodeURIComponent(card!.dynamicImageUrl!)}`);
        expect(srcs).toContain(card!.dynamicImageUrl);
        const futwizUrl = `https://cdn.futwiz.com/assets/img/fc27/faces/${spec.basePlayerId}.png`;
        expect(srcs).toContain(`/api/img?u=${encodeURIComponent(futwizUrl)}`);
        expect(srcs).toContain(futwizUrl);
      }
    }
  });

  it('resolvedUrlCache мгновенно отдаёт рабочий URL на индексе 0 при повторном рендере (окно предпросмотра / поле / эмблемы)', () => {
    const donnarumma = realCards.find((c) => c.id === '50562269')!;
    const toure = realCards.find((c) => c.id === '119152')!;

    // 1. Портрет: имитируем, что на доске Donnarumma 90 сфолбэчился на базовый headshot (isDynamic: false)
    const firstPass = buildCardPortraitCandidates(donnarumma, { isElectron: false, proxyBase: '' });
    const baseHeadshotProxy = `/api/img?u=${encodeURIComponent(donnarumma.sourceImageUrl!)}`;
    expect(firstPass.portraitCandidates[0]!.src).not.toBe(baseHeadshotProxy);

    rememberResolvedPortrait(firstPass.cacheKeys, { src: baseHeadshotProxy, isDynamic: false });
    expect(resolvedUrlCache.get(firstPass.cacheKeys[0]!)).toBe(baseHeadshotProxy);

    // Повторный рендер (например, открытие окна предпросмотра size="preview"):
    // мгновенно ставит рабочий URL на индекс 0 без повторного прохода по сломанному URL!
    const previewPass = buildCardPortraitCandidates(donnarumma, { isElectron: false, proxyBase: '' });
    expect(previewPass.portraitCandidates[0]).toEqual({
      src: baseHeadshotProxy,
      isDynamic: false,
    });

    // 2. Kolo Touré 86 (EA 403 -> FUT.GG студийный портрет через /api/img)
    const toureFirst = buildCardPortraitCandidates(toure, { isElectron: false, proxyBase: '' });
    const toureWorking = `/api/img?u=${encodeURIComponent(toure.dynamicImageUrl!)}`;
    rememberResolvedPortrait(toureFirst.cacheKeys, { src: toureWorking, isDynamic: false });
    const tourePreview = buildCardPortraitCandidates(toure, { isElectron: false, proxyBase: '' });
    expect(tourePreview.portraitCandidates[0]).toEqual({ src: toureWorking, isDynamic: false });

    // 3. Эмблемы клуба, лиги и нации: сразу используют /api/img на Amvera и кэшируются в resolvedUrlCache
    const clubRaw = 'https://cdn.futwiz.com/assets/img/fc27/badges/10.png';
    const clubAlt = 'https://game-assets.fut.gg/2027/club/10.png';
    const emblemFirst = resolveEmblemCandidateUrls(clubRaw, clubAlt, {
      isElectron: false,
      proxyBase: '',
    });
    expect(emblemFirst.candidates[0]).toBe(`/api/img?u=${encodeURIComponent(clubRaw)}`);
    const altWorking = `/api/img?u=${encodeURIComponent(clubAlt)}`;
    rememberResolvedUrl(emblemFirst.cacheKeys, altWorking);

    const emblemPreview = resolveEmblemCandidateUrls(clubRaw, clubAlt, {
      isElectron: false,
      proxyBase: '',
    });
    expect(emblemPreview.candidates[0]).toBe(altWorking);
  });

  it('ВСЕ домены портретов, клубов, лиг и наций из fc27_cards_db.json входят в белый список /api/img, а Р1 < 20 КБ', () => {
    const discoveredHosts = new Set<string>();
    const checkUrlAllowed = (url: string | undefined, label: string) => {
      if (!url || !/^https:\/\//i.test(url)) return;
      const host = new URL(url).hostname.toLowerCase();
      discoveredHosts.add(host);
      const res = validateProxyImageUrl(url);
      expect(res.ok, `Домен ${host} (${label}: ${url}) отсутствует в белом списке /api/img`).toBe(true);
    };

    for (const card of realCards) {
      // Проверяем сырые HTTPS-поля в базе
      checkUrlAllowed(card.sourceImageUrl, `${card.id}:raw.sourceImageUrl`);
      checkUrlAllowed(card.dynamicImageUrl, `${card.id}:raw.dynamicImageUrl`);
      checkUrlAllowed(card.clubSourceImageUrl, `${card.id}:raw.clubSourceImageUrl`);
      checkUrlAllowed(card.nationSourceImageUrl, `${card.id}:raw.nationSourceImageUrl`);
      checkUrlAllowed(card.leagueSourceImageUrl, `${card.id}:raw.leagueSourceImageUrl`);

      // Проверяем очищенные публичные поля (портрет, клуб, нация, лига)
      const sanitized = sanitizeCardForPublicSnapshot(card);
      expect(sanitized.imageUrl, `Пустой imageUrl у ${card.id} ${card.name}`).toMatch(/^https:\/\//);
      for (const [fieldName, field] of [
        ['imageUrl', sanitized.imageUrl],
        ['sourceImageUrl', sanitized.sourceImageUrl],
        ['dynamicImageUrl', sanitized.dynamicImageUrl],
        ['clubImageUrl', sanitized.clubImageUrl],
        ['nationImageUrl', sanitized.nationImageUrl],
        ['leagueImageUrl', sanitized.leagueImageUrl],
      ] as const) {
        if (!field) continue;
        expect(field, `Локальный путь у ${card.id}: ${field}`).not.toMatch(FORBIDDEN_LOCAL_RE);
        checkUrlAllowed(field, `${card.id}:sanitized.${fieldName}`);
      }

      // Проверяем итоговые URL эмблем, которые рендерит FutCard
      const emblems = resolveCardEmblemUrls(sanitized);
      checkUrlAllowed(emblems.clubUrl, `${card.id}:emblem.club`);
      checkUrlAllowed(emblems.clubFallbackUrl, `${card.id}:emblem.clubFallback`);
      checkUrlAllowed(emblems.nationUrl, `${card.id}:emblem.nation`);
      checkUrlAllowed(emblems.nationFallbackUrl, `${card.id}:emblem.nationFallback`);
      checkUrlAllowed(emblems.leagueUrl, `${card.id}:emblem.league`);
      checkUrlAllowed(emblems.leagueFallbackUrl, `${card.id}:emblem.leagueFallback`);
    }

    // Убеждаемся, что реальная проверка покрыла все ключевые домены
    expect(discoveredHosts.has('game-assets.fut.gg')).toBe(true);
    expect(discoveredHosts.has('ratings-images-prod.pulse.ea.com')).toBe(true);
    expect(discoveredHosts.has('cdn.futwiz.com')).toBe(true);

    const formations: FormationId[] = ['4-2-1-3', '4-4-2', '4-3-3 (4)', '4-2-3-1', '3-5-2'];
    for (const formationId of formations) {
      const pack = generateDraftPack(formationId, { seed: 202799 }, realCards);
      const state = createInitialDraftState({
        settings: { formationId, appMode: 'ONLINE', initialControlMode: 'PLAYERS' },
        pack,
        seed: 202799,
      });
      const pub = buildPublicDraftSnapshot(state, { roomId: 'SIZECHK', stateVersion: 1 });
      const bytes = Buffer.byteLength(JSON.stringify(pub), 'utf8');
      expect(bytes, `Снапшот Р1 для ${formationId} превысил 20 КБ: ${bytes}`).toBeLessThan(20_000);
    }
  });

  it('белый список хостов синхронизирован между shared/imageProxy.ts и relay-server/server.mjs', () => {
    expect([...CLIENT_ALLOWED_HOSTS].sort()).toEqual([...ALLOWED_IMAGE_PROXY_HOSTS].sort());
    expect(buildRelayImageProxyUrl('https://game-assets.fut.gg/2027/player-item/a.webp', '')).toBe(
      '/api/img?u=https%3A%2F%2Fgame-assets.fut.gg%2F2027%2Fplayer-item%2Fa.webp',
    );
    expect(buildRelayImageProxyUrl('https://evil.example.com/x.png', '')).toBeUndefined();
    expect(buildRelayImageProxyUrl('http://127.0.0.1/x.png', '')).toBeUndefined();
    expect(buildRelayImageProxyUrl('https://game-assets.fut.gg/a.webp', null)).toBeUndefined();
  });
});

describe('Ускоренный image-proxy GET /api/img в relay-server/server.mjs (SSRF, inFlight, RAM + диск, ETag/304)', () => {
  it('валидирует URL, блокирует SSRF / приватные IP / неразрешённые хосты и отсекает редиректы на чужой домен', async () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.5')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('104.18.12.34')).toBe(false);

    expect(validateProxyImageUrl('https://game-assets.fut.gg/2027/player-item/x.webp').ok).toBe(true);
    expect(validateProxyImageUrl('http://game-assets.fut.gg/2027/player-item/x.webp')).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(validateProxyImageUrl('https://game-assets.fut.gg:8443/x.webp')).toMatchObject({
      ok: false,
      status: 403,
    });
    expect(validateProxyImageUrl('https://user:pass@game-assets.fut.gg/x.webp')).toMatchObject({
      ok: false,
      status: 403,
    });

    let fetchCalls = 0;
    const relay = createRelayServer({
      imageCacheDir: null,
      imageProxyDnsLookup: async (hostname: string) => {
        if (hostname === 'futmcp.com') {
          return [{ address: '127.0.0.1', family: 4 }];
        }
        return [{ address: '104.18.12.34', family: 4 }];
      },
      imageProxyFetch: async (url: string) => {
        fetchCalls += 1;
        if (url.includes('redirect-evil')) {
          return new Response(null, {
            status: 302,
            headers: { location: 'https://evil.example.com/pwn.png' },
          });
        }
        if (url.includes('html-body')) {
          return new Response('<html>blocked</html>', {
            status: 200,
            headers: { 'content-type': 'text/html; charset=utf-8' },
          });
        }
        if (url.includes('svg-xss')) {
          return new Response('<svg onload="alert(1)"></svg>', {
            status: 200,
            headers: { 'content-type': 'image/svg+xml' },
          });
        }
        if (url.includes('too-big')) {
          return new Response(new Uint8Array(2 * 1024 * 1024 + 64), {
            status: 200,
            headers: { 'content-type': 'image/png' },
          });
        }
        return new Response('not found', { status: 404 });
      },
    });
    runningRelays.push(relay);
    const { port } = await relay.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;

    for (const badUrl of [
      'https://evil.example.com/pic.png',
      'https://game-assets.fut.gg.evil.com/pic.png',
      'http://127.0.0.1/admin',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/secret',
      'https://localhost/secret',
      'http://ratings-images-prod.pulse.ea.com/FC27/components/players/p230621.webp',
      'https://futmcp.com/private-dns.png',
    ]) {
      const res = await fetch(`${base}/api/img?u=${encodeURIComponent(badUrl)}`);
      expect(res.status, `Ожидали 403 для ${badUrl}`).toBe(403);
    }
    expect(fetchCalls).toBe(0);

    expect((await fetch(`${base}/api/img`)).status).toBe(400);
    expect(
      (await fetch(`${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/redirect-evil.webp')}`)).status,
    ).toBe(403);
    expect(
      (await fetch(`${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/html-body.webp')}`)).status,
    ).toBe(415);
    expect(
      (await fetch(`${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/svg-xss.svg')}`)).status,
    ).toBe(415);
    expect(
      (await fetch(`${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/too-big.png')}`)).status,
    ).toBe(413);
  });

  it('дедуплицирует 5 одновременных запросов в 1 upstream fetch, поддерживает двухуровневый кэш (RAM + диск) и ETag/304', async () => {
    const diskDir = createTempDiskCacheDir('img-cache-');
    const fakeBadge = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00BADGE1234567');
    let upstreamFetchCount = 0;
    const receivedHeaders: Array<Record<string, string>> = [];

    const relay1 = createRelayServer({
      imageCacheDir: diskDir,
      maxImageCacheItems: 10,
      imageProxyDnsLookup: async () => [{ address: '104.18.12.34', family: 4 }],
      imageProxyFetch: async (_url: string, init?: RequestInit) => {
        upstreamFetchCount += 1;
        receivedHeaders.push({ ...((init?.headers ?? {}) as Record<string, string>) });
        // Небольшая задержка, чтобы все 5 параллельных запросов попали в inFlight одновременно
        await new Promise((r) => setTimeout(r, 60));
        return new Response(fakeBadge, {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        });
      },
    });
    runningRelays.push(relay1);
    const { port: port1 } = await relay1.listen(0, '127.0.0.1');
    const targetUrl = 'https://cdn.futwiz.com/assets/img/fc27/badges/10.png';
    const proxyEndpoint1 = `http://127.0.0.1:${port1}/api/img?u=${encodeURIComponent(targetUrl)}`;

    // 1. 5 одновременных запросов к одному URL -> ровно 1 внешний fetch!
    const concurrentResponses = await Promise.all(
      Array.from({ length: 5 }, () =>
        fetch(proxyEndpoint1, {
          headers: { Referer: 'https://draft-mitrael.msk1.amvera.tech/' },
        }),
      ),
    );
    expect(upstreamFetchCount).toBe(1);
    expect(receivedHeaders[0]!['Referer']).toBeUndefined();
    expect(receivedHeaders[0]!['User-Agent']).toBe('FC27DraftImageProxy/1.0');

    let savedEtag = '';
    for (const res of concurrentResponses) {
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe('image/webp');
      expect(res.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      const etag = res.headers.get('etag');
      expect(etag).toMatch(/^"[a-f0-9]{24}"$/);
      savedEtag = etag!;
      expect(Buffer.from(await res.arrayBuffer()).equals(fakeBadge)).toBe(true);
    }

    // 2. Повторный запрос в том же процессе -> RAM HIT + проверка If-None-Match -> 304 Not Modified
    const ramHit = await fetch(proxyEndpoint1);
    expect(ramHit.status).toBe(200);
    expect(ramHit.headers.get('x-image-proxy-cache')).toBe('HIT');
    expect(upstreamFetchCount).toBe(1);

    const notModified = await fetch(proxyEndpoint1, {
      headers: { 'If-None-Match': savedEtag },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get('etag')).toBe(savedEtag);
    expect(notModified.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');

    // Проверяем, что файл реально записан на диск (<hash>.bin + <hash>.json)
    const diskFiles = fs.readdirSync(diskDir);
    expect(diskFiles.some((f) => f.endsWith('.bin'))).toBe(true);
    expect(diskFiles.some((f) => f.endsWith('.json'))).toBe(true);

    // 3. Имитируем рестарт контейнера Amvera: закрываем relay1, поднимаем relay2 с тем же diskDir
    // и пустым RAM-кэшем -> отдаёт картинку с диска (DISK) с 0 внешних запросов!
    await relay1.close();
    runningRelays.pop();

    let relay2UpstreamCalls = 0;
    const relay2 = createRelayServer({
      imageCacheDir: diskDir,
      imageProxyDnsLookup: async () => [{ address: '104.18.12.34', family: 4 }],
      imageProxyFetch: async () => {
        relay2UpstreamCalls += 1;
        return new Response('should not be called', { status: 500 });
      },
    });
    runningRelays.push(relay2);
    const { port: port2 } = await relay2.listen(0, '127.0.0.1');
    const proxyEndpoint2 = `http://127.0.0.1:${port2}/api/img?u=${encodeURIComponent(targetUrl)}`;

    const diskHit = await fetch(proxyEndpoint2);
    expect(diskHit.status).toBe(200);
    expect(diskHit.headers.get('x-image-proxy-cache')).toBe('DISK');
    expect(diskHit.headers.get('etag')).toBe(savedEtag);
    expect(Buffer.from(await diskHit.arrayBuffer()).equals(fakeBadge)).toBe(true);
    expect(relay2UpstreamCalls).toBe(0);

    // После промоута с диска следующий запрос уже летит из RAM (HIT)
    const promotedRamHit = await fetch(proxyEndpoint2);
    expect(promotedRamHit.status).toBe(200);
    expect(promotedRamHit.headers.get('x-image-proxy-cache')).toBe('HIT');
    expect(relay2UpstreamCalls).toBe(0);
  });

  it('корректно применяет RAM LRU-вытеснение и возвращает быстрый 404 при 404 от CDN', async () => {
    const fake1 = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00012345678901');
    const fake2 = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00ABCDEFGHIJKL');
    const fake3 = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00MNOPQRSTUVWX');

    const relay = createRelayServer({
      imageCacheDir: null,
      maxImageCacheItems: 2,
      imageProxyDnsLookup: async () => [{ address: '104.18.12.34', family: 4 }],
      imageProxyFetch: async (url: string) => {
        if (url.includes('missing.webp')) {
          return new Response('Not Found', { status: 404 });
        }
        const body = url.endsWith('1.webp') ? fake1 : url.endsWith('2.webp') ? fake2 : fake3;
        return new Response(body, { status: 200, headers: { 'content-type': 'image/webp' } });
      },
    });
    runningRelays.push(relay);
    const { port } = await relay.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;

    const u1 = 'https://game-assets.fut.gg/2027/player-item/1.webp';
    const u2 = 'https://game-assets.fut.gg/2027/player-item/2.webp';
    const u3 = 'https://game-assets.fut.gg/2027/player-item/3.webp';

    expect((await fetch(`${base}/api/img?u=${encodeURIComponent(u1)}`)).headers.get('x-image-proxy-cache')).toBe('MISS');
    expect((await fetch(`${base}/api/img?u=${encodeURIComponent(u2)}`)).headers.get('x-image-proxy-cache')).toBe('MISS');
    expect((await fetch(`${base}/api/img?u=${encodeURIComponent(u1)}`)).headers.get('x-image-proxy-cache')).toBe('HIT');
    expect((await fetch(`${base}/api/img?u=${encodeURIComponent(u3)}`)).headers.get('x-image-proxy-cache')).toBe('MISS');
    expect(relay.imageCache.size).toBe(2);
    expect(relay.imageCache.has(u1)).toBe(true);
    expect(relay.imageCache.has(u3)).toBe(true);
    expect(relay.imageCache.has(u2)).toBe(false);

    const missing = await fetch(
      `${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/2027/player-item/missing.webp')}`,
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get('cache-control')).toBe('no-store');
  });
});
