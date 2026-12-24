import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const tempBundle = path.join(rootDir, 'dist-electron', '_sync_cli.cjs');

async function main() {
  const minGoldArg = Number(process.argv[2] ?? 75);
  const minGoldOvr = Number.isFinite(minGoldArg) ? Math.max(75, Math.min(88, Math.round(minGoldArg))) : 75;

  fs.mkdirSync(path.dirname(tempBundle), { recursive: true });
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'electron', 'fc27Sync.ts')],
    outfile: tempBundle,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    logLevel: 'silent',
  });

  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { Fc27DatabaseSyncService } = require(tempBundle);

  const savePath = path.join(rootDir, 'public', 'data', 'fc27_cards_db.json');
  const legacyPath = path.join(rootDir, 'public', 'data', 'cards_db.json');
  if (fs.existsSync(legacyPath)) {
    fs.rmSync(legacyPath, { force: true });
    console.log('[sync-fc27] Удалена старая база FC 25: public/data/cards_db.json');
  }

  const service = new Fc27DatabaseSyncService({
    savePath,
    searchPaths: [{ filePath: savePath, writable: true, fallbackLabel: 'EA FC 27 (75+ OVR)' }],
  });

  const result = await service.runSync(
    { mode: 'FULL', minGoldOvr },
    (p) => {
      if (p.phase === 'DONE' || p.phase === 'CONNECTING' || p.phase === 'SAVING') {
        console.log(`[sync-fc27] [${p.percent}%] ${p.message}`);
      }
    },
  );

  try {
    fs.rmSync(tempBundle, { force: true });
  } catch {
    // Игнорируем ошибку удаления временного бандла
  }

  if (!result.ok) {
    console.error('[sync-fc27] Ошибка:', result.error);
    process.exit(1);
  }

  const below75 = result.cards.filter((c) => c.ovr < 75);
  console.log('[sync-fc27] === ПРОВЕРКА ИТОГОВОЙ БАЗЫ ===');
  console.log('[sync-fc27] Файл:', result.savedPath);
  console.log('[sync-fc27] Всего карт:', result.stats.total);
  console.log(
    `[sync-fc27] Состав: Золото 75+ = ${result.stats.goldCount}, Промо = ${result.stats.promoCount}, Кумиры = ${result.stats.iconCount}, Герои = ${result.stats.heroCount}`,
  );
  console.log('[sync-fc27] Карт с ovr < 75:', below75.length);
  console.log('[sync-fc27] Пропущено/отброшено < порога:', result.droppedBelow75);
  console.log(
    '[sync-fc27] Топ-5 карт:',
    result.cards
      .slice(0, 5)
      .map((c) => `${c.name} (${c.ovr} ${c.positions.join('/')} · ${c.cardType} · ${c.tierCost} PT · ${c.clubName})`)
      .join(' | '),
  );

  if (below75.length > 0) {
    console.error('[sync-fc27] НАРУШЕНИЕ ИНВАРИАНТА: найдены карты ниже 75 OVR!');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[sync-fc27] Критическая ошибка:', err);
  process.exit(1);
});
