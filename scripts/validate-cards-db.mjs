import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

async function headStatus(url) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const resp = await fetch(url, {
      method: 'HEAD',
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    clearTimeout(timer);
    return resp.status;
  } catch {
    return 0;
  }
}

async function runLiveUrlChecks(cards, sampleSize) {
  const step = Math.max(1, Math.floor(cards.length / sampleSize));
  const sample = [];
  for (let i = 0; i < cards.length && sample.length < sampleSize; i += step) {
    sample.push(cards[i]);
  }

  let brokenPortraits = 0;
  let rookieFallbackPortraits = 0;
  let brokenClubEmblems = 0;
  let brokenNationFlags = 0;
  const brokenSamples = [];

  const uniqueClubs = new Map();
  const uniqueNations = new Map();

  for (const card of sample) {
    if (card.clubSourceImageUrl) uniqueClubs.set(card.clubId, { name: card.clubName, url: card.clubSourceImageUrl });
    if (card.nationSourceImageUrl) uniqueNations.set(card.nationId, { name: card.nationName, url: card.nationSourceImageUrl });
  }

  // Проверяем портреты батчами по 8
  for (let i = 0; i < sample.length; i += 8) {
    const batch = sample.slice(i, i + 8);
    await Promise.all(
      batch.map(async (card) => {
        if (!card.sourceImageUrl) {
          brokenPortraits += 1;
          brokenSamples.push(`NO_URL portrait: ${card.id} ${card.name}`);
          return;
        }
        const st = await headStatus(card.sourceImageUrl);
        if (st >= 200 && st < 300) return;

        // Проверяем официальный EA FC 27 .webp для новичков FC 27 по тому же точному EA ID
        if (card.sourceImageUrl.includes('ratings-images-prod.pulse.ea.com') && /^\d{2,10}$/.test(card.basePlayerId)) {
          const fallbackUrl = `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${card.basePlayerId}.webp`;
          const st2 = await headStatus(fallbackUrl);
          if (st2 >= 200 && st2 < 300) {
            rookieFallbackPortraits += 1;
            return;
          }
        }
        brokenPortraits += 1;
        brokenSamples.push(`HTTP ${st} portrait: ${card.id} ${card.name}`);
      }),
    );
  }

  // Проверяем эмблемы клубов
  const clubEntries = Array.from(uniqueClubs.values());
  for (let i = 0; i < clubEntries.length; i += 8) {
    await Promise.all(
      clubEntries.slice(i, i + 8).map(async (entry) => {
        const st = await headStatus(entry.url);
        if (st < 200 || st >= 300) {
          brokenClubEmblems += 1;
          brokenSamples.push(`HTTP ${st} club: ${entry.name}`);
        }
      }),
    );
  }

  // Проверяем флаги наций
  const nationEntries = Array.from(uniqueNations.values());
  for (let i = 0; i < nationEntries.length; i += 8) {
    await Promise.all(
      nationEntries.slice(i, i + 8).map(async (entry) => {
        const st = await headStatus(entry.url);
        if (st < 200 || st >= 300) {
          brokenNationFlags += 1;
          brokenSamples.push(`HTTP ${st} nation: ${entry.name}`);
        }
      }),
    );
  }

  return {
    checkedPortraits: sample.length,
    brokenPortraits,
    rookieFallbackPortraits,
    checkedClubs: clubEntries.length,
    brokenClubEmblems,
    checkedNations: nationEntries.length,
    brokenNationFlags,
    brokenSamples,
  };
}

async function main() {
  const dbPath = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(rootDir, 'public', 'data', 'fc27_cards_db.json');
  const skipOnline = process.argv.includes('--offline');

  if (!fs.existsSync(dbPath)) {
    console.error(`[validate-db] Файл базы не найден: ${dbPath}`);
    process.exit(1);
  }

  const result = await esbuild.build({
    entryPoints: [path.join(rootDir, 'shared', 'validateCardsDb.ts')],
    write: false,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    logLevel: 'silent',
  });
  const { createRequire } = await import('node:module');
  const module = { exports: {} };
  const load = new Function('module', 'exports', 'require', result.outputFiles[0].text);
  load(module, module.exports, createRequire(import.meta.url));
  const { validateCardsDb } = module.exports;

  const raw = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  const cards = Array.isArray(raw) ? raw : Array.isArray(raw?.cards) ? raw.cards : [];
  const report = validateCardsDb(cards);

  console.log('=== ВАЛИДАЦИЯ БАЗЫ EA FC 27 (validateCardsDb) ===');
  console.log(`Файл: ${dbPath}`);
  console.log(`Источник: ${raw.sourceLabel ?? '—'} | Версия: v${raw.version ?? '?'} | Обновлено: ${raw.updatedAt ?? '—'}`);
  console.log(
    `Всего карт 75+: ${report.totalCards} (Золото=${report.goldCount}, Кумиры=${report.iconCount}, Герои=${report.heroCount}, Промо=${report.promoCount}, TOTW=${report.totwCount})`,
  );
  console.log(
    `Проверки целостности: <75 OVR=${report.below75Count}, Дубли ID=${report.duplicateIdCount}, Удалённые/синтетические=${report.removedOrSyntheticIds.length}, Без фото=${report.missingPortraitIds.length}, Без клуба/герба=${report.missingClubOrEmblemIds.length}, Без нации/флага=${report.missingNationOrFlagIds.length}, Без статов=${report.missingStatsIds.length}`,
  );
  console.log('\nКонтрольная сверка трансферных игроков сезона 2026/27:');
  for (const t of report.transferChecks) {
    if (!t.found) {
      console.log(`  [MISS] ${t.queryName}`);
    } else {
      console.log(
        `  [OK] ${t.name} (${t.ovr} OVR · id=${t.cardId}) -> ${t.clubName} (${t.leagueName}) | photo=${t.hasPortraitUrl} clubImg=${t.hasClubImageUrl} natImg=${t.hasNationImageUrl}`,
      );
    }
  }

  if (report.issues.length > 0) {
    console.log('\nПроблемы структуры:');
    for (const issue of report.issues) console.log(`  - ${issue}`);
  }

  let onlineOk = true;
  if (!skipOnline && cards.length > 0) {
    console.log('\nЖивая HTTP-проверка URL фото, эмблем клубов и флагов наций (выборка 60 карт)...');
    const live = await runLiveUrlChecks(cards, 60);
    console.log(
      `  Портреты: проверено ${live.checkedPortraits}, битых ${live.brokenPortraits} (из них новички FC 27 через официальный FC27 .webp: ${live.rookieFallbackPortraits})`,
    );
    console.log(`  Эмблемы клубов: проверено ${live.checkedClubs}, битых ${live.brokenClubEmblems}`);
    console.log(`  Флаги наций: проверено ${live.checkedNations}, битых ${live.brokenNationFlags}`);
    if (live.brokenSamples.length > 0) {
      console.log('  Примеры битых URL:', live.brokenSamples.slice(0, 10));
      onlineOk = false;
    }
  }

  if (!report.valid || !onlineOk) {
    console.error('\n[validate-db] Валидация завершилась с ошибками!');
    process.exit(1);
  }
  console.log('\n[validate-db] БАЗА ПОЛНОСТЬЮ ВАЛИДНА (0 ошибок).');
}

main().catch((err) => {
  console.error('[validate-db] Критическая ошибка:', err);
  process.exit(1);
});
