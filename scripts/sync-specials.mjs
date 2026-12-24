import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const tempBundle = path.join(rootDir, 'dist-electron', '_sync_specials_cli.cjs');

async function main() {
  const platform = process.argv[2] === 'pc' ? 'pc' : 'console';
  const entrySource = `
    export { Fc27DatabaseSyncService } from './electron/fc27Sync';
    export { SpecialCardsSyncService } from './electron/specialCardsSync';
  `;

  fs.mkdirSync(path.dirname(tempBundle), { recursive: true });
  await esbuild.build({
    stdin: { contents: entrySource, resolveDir: rootDir, loader: 'ts' },
    outfile: tempBundle,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'cjs',
    logLevel: 'silent',
  });

  const { createRequire } = await import('node:module');
  const require = createRequire(import.meta.url);
  const { Fc27DatabaseSyncService, SpecialCardsSyncService } = require(tempBundle);

  const savePath = path.join(rootDir, 'public', 'data', 'fc27_cards_db.json');
  const dbService = new Fc27DatabaseSyncService({
    savePath,
    searchPaths: [{ filePath: savePath, writable: true, fallbackLabel: 'EA FC 27 (75+ OVR)' }],
  });
  const specialsService = new SpecialCardsSyncService(dbService);

  const res = await specialsService.runSync({ platform }, (p) => {
    if (p.phase === 'CONNECTING' || p.phase === 'SAVING' || p.phase === 'DONE') {
      console.log(`[sync-specials] [${p.percent}%] ${p.message}`);
    }
  });

  try {
    fs.rmSync(tempBundle, { force: true });
  } catch {
    // ignore
  }

  if (!res.ok) {
    console.error('[sync-specials] Ошибка:', res.error);
    process.exit(1);
  }

  console.log('[sync-specials] === ИТОГ БАЗЫ EA FC 27 ===');
  console.log(
    `[sync-specials] Всего: ${res.stats.total} | Золото 75+: ${res.stats.goldCount} | TOTW: ${res.stats.totwCount} | Промо: ${res.stats.promoCount} | Герои: ${res.stats.heroCount} | Кумиры: ${res.stats.iconCount}`,
  );
  console.log(`[sync-specials] Загружено продаваемых спецкарт (${res.platform}): ${res.loadedSpecials}`);
  const sampleSpecials = res.cards.filter((c) => c.cardType !== 'STANDARD').slice(0, 8);
  console.log(
    '[sync-specials] Топ спецкарты:',
    sampleSpecials
      .map((c) => `${c.name} (${c.ovr} ${c.positions[0]} · ${c.cardType}/${c.rarityName} · ${c.coinPrice.toLocaleString()} coins · ${c.tierCost} PT)`)
      .join(' | '),
  );
}

main().catch((err) => {
  console.error('[sync-specials] Критическая ошибка:', err);
  process.exit(1);
});
