import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '..');

const distWebDir = path.join(projectRoot, 'dist-web');
const distDir = path.join(projectRoot, 'dist');
const sourceDir = fs.existsSync(path.join(distWebDir, 'index.html')) ? distWebDir : distDir;
const targetDir = path.join(projectRoot, 'relay-server', 'public');

if (!fs.existsSync(path.join(sourceDir, 'index.html'))) {
  console.error(`[build-relay] Не найден собранный веб-клиент (${sourceDir}/index.html). Сначала запустите npm run build:web.`);
  process.exit(1);
}

function copyFilteredDir(src, dest, relPrefix = '') {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    // Не копируем локальную базу карт (4.8 МБ) и системный мусор Windows/Drive в веб-раздачу релея
    if (
      relPath === 'data' ||
      relPath.startsWith('data/') ||
      entry.name.toLowerCase() === 'desktop.ini' ||
      entry.name === '.DS_Store' ||
      entry.name === 'Thumbs.db'
    ) {
      continue;
    }
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyFilteredDir(srcPath, destPath, relPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

fs.rmSync(targetDir, { recursive: true, force: true });
copyFilteredDir(sourceDir, targetDir);

let buildId = 'unknown';
try {
  const versionRaw = JSON.parse(fs.readFileSync(path.join(targetDir, 'version.json'), 'utf8'));
  if (versionRaw?.buildId) buildId = String(versionRaw.buildId);
} catch {
  // ignore
}

console.log(`[build-relay] Готово: ${sourceDir} -> ${targetDir} (buildId=${buildId}, без data/)`);
