import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
// @ts-expect-error ESM-скрипт синхронизации без d.ts
import { AimdConcurrencyController, appendJournalEntry, buildSyncQueue, extractPositionalGgrFromHtml, extractPositionalGgrFromMetarankJson, mergeCacheIntoDbFile, parseRetryAfterMs, replayJournalIntoCache, writeJsonAtomicWithBackup } from '../scripts/sync-positional-ggr.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const root = path.resolve('.tmp');
  fs.mkdirSync(root, { recursive: true });
  const dir = fs.mkdtempSync(path.join(root, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('Турбо-пайплайн sync-positional-ggr.mjs', () => {
  it('delta-режим пропускает все уже закэшированные карты, не затирает старые записи и поддерживает --retry-missing / full', () => {
    const cards = [
      { id: '1', name: 'SinglePos', positions: ['GK'], ggRating: 88.5 },
      { id: '2', name: 'CachedComplete', positions: ['CM', 'CDM'], ggRating: 89.2 },
      { id: '3', name: 'CachedPartial', positions: ['LB', 'CB'], ggRating: 84.1 },
      { id: '4', name: 'BrandNew', positions: ['ST', 'RW'], ggRating: 86.0 },
    ];
    const byEaId: Record<string, Record<string, number>> = {
      '2': { CM: 89.2, CDM: 85.4 },
      '3': { LB: 84.1 }, // CB отсутствует (неполная запись)
    };
    const urlByEaId = new Map([
      ['2', '/players/2/27-2/'],
      ['3', '/players/3/27-3/'],
      ['4', '/players/4/27-4/'],
    ]);

    // 1. По умолчанию delta-режим: пропускает 2 (полную) и 3 (частичную без --retry-missing), ставит в очередь только 4
    const deltaPlan = buildSyncQueue({ cards, byEaId, urlByEaId, mode: 'delta', retryMissing: false });
    expect(deltaPlan.totalMulti).toBe(3);
    expect(deltaPlan.skippedFromCache).toBe(2);
    expect(deltaPlan.queue.map((q: { card: { id: string } }) => q.card.id)).toEqual(['4']);

    // 2. С --retry-missing: добирает неполную карту 3 и новую 4, полную 2 не трогает
    const retryPlan = buildSyncQueue({ cards, byEaId, urlByEaId, mode: 'delta', retryMissing: true });
    expect(retryPlan.skippedFromCache).toBe(1);
    expect(retryPlan.queue.map((q: { card: { id: string } }) => q.card.id)).toEqual(['3', '4']);

    // 3. В full-режиме ставятся все 3 мультипозиционные карты
    const fullPlan = buildSyncQueue({ cards, byEaId, urlByEaId, mode: 'full' });
    expect(fullPlan.skippedFromCache).toBe(0);
    expect(fullPlan.queue.map((q: { card: { id: string } }) => q.card.id)).toEqual(['2', '3', '4']);

    // 4. При вливании в БД старые валидные значения никогда не затираются, даже если новая запись частичная
    const dir = makeTempDir('ggr-merge-');
    const dbPath = path.join(dir, 'fc27_cards_db.json');
    fs.writeFileSync(
      dbPath,
      JSON.stringify({
        cards: [
          {
            id: '2',
            name: 'CachedComplete',
            positions: ['CM', 'CDM'],
            ggrByPosition: { CM: 89.2, CDM: 85.4 },
          },
        ],
      }),
      'utf8',
    );
    const mergedRes = mergeCacheIntoDbFile(dbPath, { '2': { CM: 90.1 } });
    expect(mergedRes.updated).toBe(1);
    const afterDb = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
    expect(afterDb.cards[0].ggrByPosition).toEqual({ CM: 90.1, CDM: 85.4 });
  });

  it('AIMD-лимитер режет параллельность вдвое на 429/403, соблюдает Retry-After/backoff и плавно разгоняется на +1 каждые 25 успехов', () => {
    let fakeNow = 100_000;
    const aimd = new AimdConcurrencyController({
      minConcurrency: 2,
      startConcurrency: 8,
      maxConcurrency: 14,
      rampUpAfterSuccesses: 25,
      backoffMs: [2000, 5000, 12000],
      nowFn: () => fakeNow,
    });

    expect(aimd.getCurrentConcurrency()).toBe(8);

    // 1-й 429 без Retry-After -> 8 -> 4, backoff 2000ms
    const pause1 = aimd.onThrottle(null);
    expect(pause1).toBe(2000);
    expect(aimd.getCurrentConcurrency()).toBe(4);
    expect(aimd.getPauseRemainingMs()).toBe(2000);
    expect(aimd.getStats().rateLimitHits).toBe(1);

    // 2-й 429 подряд -> 4 -> 2 (minConcurrency), backoff 5000ms
    fakeNow += 2000;
    const pause2 = aimd.onThrottle(null);
    expect(pause2).toBe(5000);
    expect(aimd.getCurrentConcurrency()).toBe(2);

    // 3-й 429 подряд с Retry-After: 7 -> остаётся на minConcurrency=2, пауза строго 7000ms
    fakeNow += 5000;
    const pause3 = aimd.onThrottle('7');
    expect(pause3).toBe(7000);
    expect(aimd.getCurrentConcurrency()).toBe(2);
    expect(parseRetryAfterMs('3')).toBe(3000);

    // 24 успеха -> ещё 2; 25-й успех -> плавный рост до 3
    fakeNow += 7000;
    for (let i = 0; i < 24; i += 1) aimd.onSuccess();
    expect(aimd.getCurrentConcurrency()).toBe(2);
    aimd.onSuccess();
    expect(aimd.getCurrentConcurrency()).toBe(3);

    // Ещё 12 * 25 успехов -> доходит строго до потолка maxConcurrency=14 и не превышает его
    for (let i = 0; i < 12 * 25; i += 1) aimd.onSuccess();
    expect(aimd.getCurrentConcurrency()).toBe(14);
  });

  it('восстанавливает прогресс из .ndjson-журнала (вкл. битую последнюю строку) и атомарно сохраняет JSON через .tmp и .bak', () => {
    const dir = makeTempDir('ggr-journal-');
    const journalPath = path.join(dir, 'progress.ndjson');
    const cachePath = path.join(dir, 'futgg_positional_ggr.json');

    // Исходный кэш на диске (должен сохраниться в .bak)
    fs.writeFileSync(
      cachePath,
      JSON.stringify({ updatedAt: '2026-12-01T00:00:00Z', byEaId: { '10': { ST: 90.0 } } }),
      'utf8',
    );

    // Пишем 2 валидные строки в .ndjson и имитируем обрыв питания на 3-й строке
    appendJournalEntry(journalPath, '50562269', { GK: 86.5 });
    appendJournalEntry(journalPath, '84076122', { CAM: 94.4, ST: 95.63, RW: 93.12 });
    fs.appendFileSync(journalPath, '{"eaId":"999999","ggrByPosition":{"CB":84.', 'utf8');

    const byEaId: Record<string, Record<string, number>> = { '10': { ST: 90.0 } };
    const recovered = replayJournalIntoCache(journalPath, byEaId);
    expect(recovered).toBe(2);
    expect(byEaId['10']).toEqual({ ST: 90.0 });
    expect(byEaId['50562269']).toEqual({ GK: 86.5 });
    expect(byEaId['84076122']).toEqual({ CAM: 94.4, ST: 95.63, RW: 93.12 });
    expect(byEaId['999999']).toBeUndefined();

    // Атомарная запись создаёт .bak со старой версией, обновляет основной JSON и не оставляет .tmp
    writeJsonAtomicWithBackup(cachePath, { updatedAt: '2026-12-31T00:00:00Z', byEaId });
    expect(fs.existsSync(`${cachePath}.bak`)).toBe(true);
    const bakData = JSON.parse(fs.readFileSync(`${cachePath}.bak`, 'utf8'));
    expect(bakData.byEaId).toEqual({ '10': { ST: 90.0 } });

    const newData = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    expect(newData.byEaId['84076122']).toEqual({ CAM: 94.4, ST: 95.63, RW: 93.12 });
    expect(fs.readdirSync(dir).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('парсер metarank JSON и SSR HTML возвращают идентичные попозиционные рейтинги и отклоняют чужой eaId', () => {
    const roleMap = new Map<number, string>([
      [1, 'ST'],
      [2, 'CAM'],
      [3, 'LW'],
    ]);
    const jsonResp = {
      data: {
        eaId: 84076122,
        scores: [
          { role: 1, chemistryStyle: 1, score: 94.1, rank: 5 },
          { role: 1, chemistryStyle: 4, score: 95.634, rank: 2 },
          { role: 2, chemistryStyle: 2, score: 94.4, rank: 4 },
          { role: 3, chemistryStyle: 3, score: 93.12, rank: 8 },
        ],
      },
    };
    const htmlSample =
      'prefix {eaId:84076122,scores:[{role:1,chemistryStyle:1,score:94.1,rank:5},{role:1,chemistryStyle:4,score:95.634,rank:2},{role:2,chemistryStyle:2,score:94.4,rank:4},{role:3,chemistryStyle:3,score:93.12,rank:8}]}},dataUpdateCount:1';

    const fromJson = extractPositionalGgrFromMetarankJson(jsonResp, '84076122', ['ST', 'CAM'], roleMap);
    const fromHtml = extractPositionalGgrFromHtml(htmlSample, '84076122', ['ST', 'CAM'], roleMap);
    expect(fromJson).toEqual({ ST: 95.63, CAM: 94.4 });
    expect(fromHtml).toEqual(fromJson);

    // Чужой eaId в JSON строго отклоняется
    expect(extractPositionalGgrFromMetarankJson(jsonResp, '999999', ['ST', 'CAM'], roleMap)).toBeNull();
  });
});
