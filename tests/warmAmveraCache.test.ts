import { describe, expect, it } from 'vitest';
import {
  createRpsPacer,
  fetchWithRetry,
  parseArgs,
  parseRetryAfterMs,
  // @ts-expect-error ESM CLI script without d.ts
} from '../scripts/warm-amvera-cache.mjs';

describe('warm-amvera-cache rate limiter & HTTP 429 retry', () => {
  it('парсит --rps (по умолчанию 13), --concurrency, --max-retries и --offset', () => {
    const defaults = parseArgs([]);
    expect(defaults.rps).toBe(13);
    expect(defaults.concurrency).toBe(6);
    expect(defaults.maxRetries).toBe(6);
    expect(defaults.offset).toBe(0);

    const custom = parseArgs(['--preset=all', '--rps=9.5', '--concurrency=4', '--max-retries=8', '--offset=1700']);
    expect(custom.preset).toBe('all');
    expect(custom.rps).toBe(9.5);
    expect(custom.concurrency).toBe(4);
    expect(custom.maxRetries).toBe(8);
    expect(custom.offset).toBe(1700);
  });

  it('разбирает Retry-After в секундах, HTTP-дате и дефолтный 18с+ бэкофф', () => {
    expect(parseRetryAfterMs('15', 1)).toBe(15_500);
    const now = Date.UTC(2027, 0, 1, 12, 0, 0);
    const httpDate = new Date(now + 20_000).toUTCString();
    expect(parseRetryAfterMs(httpDate, 1, now)).toBe(20_500);
    expect(parseRetryAfterMs(null, 1)).toBe(18_000);
    expect(parseRetryAfterMs(null, 2)).toBe(22_000);
  });

  it('ограничивает скорость через createRpsPacer и ставит глобальную паузу через pauseFor', async () => {
    const pacer = createRpsPacer(50); // интервал 20ms
    const t0 = performance.now();
    await Promise.all([pacer.acquire(), pacer.acquire(), pacer.acquire(), pacer.acquire()]);
    expect(performance.now() - t0).toBeGreaterThanOrEqual(45);

    const tPause = performance.now();
    pacer.pauseFor(60);
    await pacer.acquire();
    expect(performance.now() - tPause).toBeGreaterThanOrEqual(45);
  });

  it('при HTTP 429 ждёт по Retry-After и повторно запрашивает тот же URL до 200 OK', async () => {
    const requestedUrls: string[] = [];
    const pausedCalls: number[] = [];
    const fakePacer = {
      async acquire() {},
      pauseFor(ms: number) {
        pausedCalls.push(ms);
      },
    };
    const counters = { retries429: 0, retriesOther: 0 };

    const targetUrl = 'https://draft-mitrael.msk1.amvera.tech/api/img?u=https%3A%2F%2Fcdn.futwiz.com%2F1.png&w=64';
    const fakeFetch = async (url: string) => {
      requestedUrls.push(url);
      if (requestedUrls.length === 1) {
        return new Response(JSON.stringify({ error: 'too many requests' }), {
          status: 429,
          headers: { 'retry-after': '16', 'content-type': 'application/json' },
        });
      }
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'image/webp', 'x-image-proxy-cache': 'MISS' },
      });
    };

    const res = await fetchWithRetry(
      targetUrl,
      { maxRetries: 3, timeoutMs: 5000 },
      fakePacer,
      counters,
      fakeFetch,
    );

    expect(res.ok).toBe(true);
    expect(requestedUrls).toEqual([targetUrl, targetUrl]);
    expect(counters.retries429).toBe(1);
    expect(counters.retriesOther).toBe(0);
    expect(pausedCalls).toEqual([16_500]);
  });
});
