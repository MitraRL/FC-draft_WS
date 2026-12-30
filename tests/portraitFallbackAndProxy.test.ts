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
import { buildCardPortraitCandidates } from '../src/components/FutCard';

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

afterEach(async () => {
  while (runningRelays.length > 0) {
    const relay = runningRelays.pop();
    if (relay) {
      await relay.close();
    }
  }
});

describe('Портреты спецкарт в wireCompact и цепочка 4-шагового фолбэка FutCard', () => {
  it('сохраняет портрет, резервный базовый headshot и студийный fallback для всех 8 проблемных карт и Richards 87', () => {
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
    // Помещаем все 9 контрольных карт в активный раунд для полной проверки wireCompact -> hydrate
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

      // Проверяем 4-шаговую цепочку для веб-клиента на домене релея (proxyBase === '')
      const { portraitCandidates } = buildCardPortraitCandidates(card!, {
        isElectron: false,
        proxyBase: '',
      });
      const srcs = portraitCandidates.map((c) => c.src);
      // Никаких дубликатов (защита от бесконечных циклов)
      expect(new Set(srcs).size).toBe(srcs.length);

      if (spec.expectDynamic) {
        // Шаг 1: основной динамический портрет напрямую
        expect(portraitCandidates[0]!.isDynamic).toBe(true);
        expect(portraitCandidates[0]!.src).toBe(card!.dynamicImageUrl);
        expect(portraitCandidates[0]!.stallGuard).toBe(true);
        // Шаг 2: тот же URL через /api/img?u=...
        expect(portraitCandidates[1]!.isDynamic).toBe(true);
        expect(portraitCandidates[1]!.src).toBe(
          `/api/img?u=${encodeURIComponent(card!.dynamicImageUrl!)}`,
        );
        // Шаг 3: автоматическая подмена на базовый headshot (isDynamic: false) + прокси + FutWiz
        const eaDirectIdx = portraitCandidates.findIndex(
          (c) => c.src === card!.sourceImageUrl && c.isDynamic === false,
        );
        const eaProxyIdx = portraitCandidates.findIndex(
          (c) =>
            c.src === `/api/img?u=${encodeURIComponent(card!.sourceImageUrl!)}` &&
            c.isDynamic === false,
        );
        expect(eaDirectIdx).toBeGreaterThan(1);
        expect(eaProxyIdx).toBe(eaDirectIdx + 1);
      } else {
        // Kolo Touré 86 (Base Hero, EA 403): обязан иметь нединамический fallback на FUT.GG и FutWiz (+ /api/img)
        expect(portraitCandidates.every((c) => c.isDynamic === false)).toBe(true);
        expect(srcs).toContain(card!.dynamicImageUrl);
        expect(srcs).toContain(`/api/img?u=${encodeURIComponent(card!.dynamicImageUrl!)}`);
        const futwizUrl = `https://cdn.futwiz.com/assets/img/fc27/faces/${spec.basePlayerId}.png`;
        expect(srcs).toContain(futwizUrl);
        expect(srcs).toContain(`/api/img?u=${encodeURIComponent(futwizUrl)}`);
      }
    }
  });

  it('вся база fc27_cards_db.json сериализуется без пустых и локальных URL, а Р1 < 20 КБ во всех схемах', () => {
    for (const card of realCards) {
      const sanitized = sanitizeCardForPublicSnapshot(card);
      expect(sanitized.imageUrl, `Пустой imageUrl у ${card.id} ${card.name}`).toMatch(/^https:\/\//);
      for (const field of [
        sanitized.imageUrl,
        sanitized.sourceImageUrl,
        sanitized.dynamicImageUrl,
        sanitized.clubImageUrl,
        sanitized.nationImageUrl,
        sanitized.leagueImageUrl,
      ]) {
        if (!field) continue;
        expect(field, `Локальный путь у ${card.id} ${card.name}: ${field}`).not.toMatch(
          FORBIDDEN_LOCAL_RE,
        );
        expect(field).toMatch(/^https:\/\//);
      }
    }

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

describe('Безопасный image-proxy GET /api/img в relay-server/server.mjs', () => {
  it('валидирует URL, блокирует SSRF / приватные IP / неразрешённые хосты и отсекает редиректы на чужой домен', async () => {
    // Юнит-проверки валидаторов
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

    // Запрещённые хосты, протоколы и IP -> 403, upstream вообще не вызывается
    for (const badUrl of [
      'https://evil.example.com/pic.png',
      'https://game-assets.fut.gg.evil.com/pic.png',
      'http://127.0.0.1/admin',
      'https://169.254.169.254/latest/meta-data/',
      'https://[::1]/secret',
      'https://localhost/secret',
      'http://ratings-images-prod.pulse.ea.com/FC27/components/players/p230621.webp',
      'https://futmcp.com/private-dns.png', // DNS резолвится в 127.0.0.1
    ]) {
      const res = await fetch(`${base}/api/img?u=${encodeURIComponent(badUrl)}`);
      expect(res.status, `Ожидали 403 для ${badUrl}`).toBe(403);
    }
    expect(fetchCalls).toBe(0);

    // Отсутствует параметр u -> 400
    expect((await fetch(`${base}/api/img`)).status).toBe(400);

    // Редирект на неразрешённый домен -> 403
    const redirRes = await fetch(
      `${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/redirect-evil.webp')}`,
    );
    expect(redirRes.status).toBe(403);

    // Не-картинка (text/html и image/svg+xml) -> 415
    const htmlRes = await fetch(
      `${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/html-body.webp')}`,
    );
    expect(htmlRes.status).toBe(415);
    const svgRes = await fetch(
      `${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/svg-xss.svg')}`,
    );
    expect(svgRes.status).toBe(415);

    // Файл > 2 МБ -> 413
    const bigRes = await fetch(
      `${base}/api/img?u=${encodeURIComponent('https://game-assets.fut.gg/too-big.png')}`,
    );
    expect(bigRes.status).toBe(413);
  });

  it('проксирует валидную картинку без Referer с нейтральным UA, кэширует в LRU и выставляет заголовки', async () => {
    const receivedHeaders: Array<Record<string, string>> = [];
    const fakeWebp1 = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00012345678901');
    const fakeWebp2 = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00ABCDEFGHIJKL');
    const fakeWebp3 = Buffer.from('RIFF\x18\x00\x00\x00WEBPVP8 \x0c\x00\x00\x00MNOPQRSTUVWX');

    const relay = createRelayServer({
      maxImageCacheItems: 2,
      imageProxyDnsLookup: async () => [{ address: '104.18.12.34', family: 4 }],
      imageProxyFetch: async (url: string, init?: RequestInit) => {
        const hdrs = (init?.headers ?? {}) as Record<string, string>;
        receivedHeaders.push({ ...hdrs });
        const body = url.endsWith('1.webp') ? fakeWebp1 : url.endsWith('2.webp') ? fakeWebp2 : fakeWebp3;
        return new Response(body, {
          status: 200,
          headers: { 'content-type': 'image/webp' },
        });
      },
    });
    runningRelays.push(relay);
    const { port } = await relay.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;

    const u1 = 'https://game-assets.fut.gg/2027/player-item/1.webp';
    const u2 = 'https://game-assets.fut.gg/2027/player-item/2.webp';
    const u3 = 'https://game-assets.fut.gg/2027/player-item/3.webp';

    // 1-й запрос -> MISS + правильные заголовки + без Referer + нейтральный UA
    const r1 = await fetch(`${base}/api/img?u=${encodeURIComponent(u1)}`, {
      headers: { Referer: 'https://draft-mitrael.msk1.amvera.tech/' },
    });
    expect(r1.status).toBe(200);
    expect(r1.headers.get('content-type')).toBe('image/webp');
    expect(r1.headers.get('cache-control')).toBe('public, max-age=86400, immutable');
    expect(r1.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r1.headers.get('x-image-proxy-cache')).toBe('MISS');
    expect(Buffer.from(await r1.arrayBuffer()).equals(fakeWebp1)).toBe(true);
    expect(receivedHeaders).toHaveLength(1);
    expect(receivedHeaders[0]!['Referer']).toBeUndefined();
    expect(receivedHeaders[0]!['referer']).toBeUndefined();
    expect(receivedHeaders[0]!['User-Agent']).toBe('FC27DraftImageProxy/1.0');

    // 2-й запрос того же URL -> HIT из LRU без нового upstream fetch
    const r1Hit = await fetch(`${base}/api/img?u=${encodeURIComponent(u1)}`);
    expect(r1Hit.status).toBe(200);
    expect(r1Hit.headers.get('x-image-proxy-cache')).toBe('HIT');
    expect(receivedHeaders).toHaveLength(1);

    // Проверка LRU-вытеснения (maxImageCacheItems: 2)
    expect((await fetch(`${base}/api/img?u=${encodeURIComponent(u2)}`)).headers.get('x-image-proxy-cache')).toBe('MISS');
    // Обращение к u1 освежает его, затем u3 вытесняет u2
    expect((await fetch(`${base}/api/img?u=${encodeURIComponent(u1)}`)).headers.get('x-image-proxy-cache')).toBe('HIT');
    expect((await fetch(`${base}/api/img?u=${encodeURIComponent(u3)}`)).headers.get('x-image-proxy-cache')).toBe('MISS');
    expect(relay.imageCache.size).toBe(2);
    expect(relay.imageCache.has(u1)).toBe(true);
    expect(relay.imageCache.has(u3)).toBe(true);
    expect(relay.imageCache.has(u2)).toBe(false);
  });
});
