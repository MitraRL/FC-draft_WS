import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { build } from 'esbuild';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const outDir = path.resolve(rootDir, 'dist-electron');

mkdirSync(outDir, { recursive: true });

const sharedConfig = {
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  packages: 'external',
  sourcemap: true,
  logLevel: 'info',
};

async function run() {
  await Promise.all([
    build({
      ...sharedConfig,
      entryPoints: [path.resolve(rootDir, 'electron/main.ts')],
      outfile: path.resolve(outDir, 'main.cjs'),
    }),
    build({
      ...sharedConfig,
      entryPoints: [path.resolve(rootDir, 'electron/preload.ts')],
      outfile: path.resolve(outDir, 'preload.cjs'),
    }),
  ]);
  console.log('[build-electron] Сборка main.cjs и preload.cjs завершена.');
}

run().catch((error) => {
  console.error('[build-electron] Ошибка сборки Electron:', error);
  process.exit(1);
});
