import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const releaseDir = path.resolve(rootDir, 'release');
const appFolderName = 'EA-FC-27-Fantasy-Draft';
const appDir = path.join(releaseDir, appFolderName);
const shortcutPath = path.join(releaseDir, 'EA FC 27 Fantasy Draft.lnk');
const isWindows = process.platform === 'win32';

const tempRoot = path.join(rootDir, '.tmp');
const portable = process.argv.includes('--portable');

function runElectronBuilder(outputDir) {
  const cli = path.join(rootDir, 'node_modules', 'electron-builder', 'cli.js');
  const args = [cli, '--win', portable ? 'portable' : 'dir', '--config.directories.output=' + outputDir];
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, args, { cwd: rootDir, stdio: 'inherit' });
    proc.once('error', reject);
    proc.once('exit', code => {
      if (code === 0) resolve();
      else reject(new Error('electron-builder завершился с кодом ' + code));
    });
  });
}

/** Создаёт удобный Windows-ярлык прямо в release/ для запуска в 1 клик */
function createWindowsShortcut(targetExePath) {
  if (!isWindows || !fs.existsSync(targetExePath)) {
    return;
  }
  const psScript = [
    '$ws = New-Object -ComObject WScript.Shell;',
    `$sc = $ws.CreateShortcut('${shortcutPath.replace(/'/g, "''")}');`,
    `$sc.TargetPath = '${targetExePath.replace(/'/g, "''")}';`,
    `$sc.WorkingDirectory = '${path.dirname(targetExePath).replace(/'/g, "''")}';`,
    `$sc.IconLocation = '${targetExePath.replace(/'/g, "''")},0';`,
    "$sc.Description = 'EA FC 27 Fantasy Draft — мгновенный запуск';",
    '$sc.Save();',
  ].join(' ');

  spawnSync('powershell', ['-NoProfile', '-Command', psScript], { stdio: 'ignore' });
}

async function main() {
  for (const dir of [tempRoot, releaseDir, appDir]) {
    if (fs.existsSync(dir) && fs.lstatSync(dir).isSymbolicLink()) {
      throw new Error('Путь сборки перенаправлен: ' + dir);
    }
  }
  fs.mkdirSync(tempRoot, { recursive: true });
  const stagingDir = fs.mkdtempSync(path.join(tempRoot, 'package-'));
  try {
    await runElectronBuilder(stagingDir);
    fs.mkdirSync(releaseDir, { recursive: true });
    if (portable) {
      const filename = 'EA-FC-27-Fantasy-Draft-portable.exe';
      fs.copyFileSync(path.join(stagingDir, filename), path.join(releaseDir, filename));
      return;
    }
    const source = path.join(stagingDir, 'win-unpacked');
    const exe = 'EA FC 27 Fantasy Draft.exe';
    if (!fs.existsSync(path.join(source, exe))) throw new Error('Исполняемый файл не найден.');
    // Обновляем только файлы поставки, сохраняя локальную базу, кэш и настройки.
    fs.mkdirSync(appDir, { recursive: true });
    for (const name of fs.readdirSync(source)) {
      const target = path.join(appDir, name);
      if (fs.existsSync(target) && fs.lstatSync(target).isSymbolicLink()) {
        throw new Error('Путь релиза перенаправлен: ' + target);
      }
      fs.cpSync(path.join(source, name), target, { recursive: true, force: true });
    }

    // Гарантируем наличие сжатого бандла + полной базы карт и кэша позиционных GG в data/ (не затирая свежие файлы пользователя)
    const releaseDataDir = path.join(appDir, 'data');
    fs.mkdirSync(releaseDataDir, { recursive: true });
    const seedPairs = [
      [path.join(rootDir, 'public', 'data', 'db-bundle.json.gz'), path.join(releaseDataDir, 'db-bundle.json.gz')],
      [path.join(rootDir, 'public', 'data', 'db-manifest.json'), path.join(releaseDataDir, 'db-manifest.json')],
      [path.join(rootDir, 'public', 'data', 'fc27_cards_db.json'), path.join(releaseDataDir, 'fc27_cards_db.json')],
      [path.join(rootDir, 'futgg_positional_ggr.json'), path.join(releaseDataDir, 'futgg_positional_ggr.json')],
    ];
    for (const [srcFile, dstFile] of seedPairs) {
      if (!fs.existsSync(dstFile) && fs.existsSync(srcFile)) {
        fs.copyFileSync(srcFile, dstFile);
        console.log('[build-exe] Подсеян отсутствующий файл данных: ' + path.basename(dstFile));
      }
    }
    const releaseBundlePath = path.join(releaseDataDir, 'db-bundle.json.gz');
    if (fs.existsSync(releaseBundlePath)) {
      const kb = (fs.statSync(releaseBundlePath).size / 1024).toFixed(1);
      console.log('[build-exe] Сжатый бандл в релизе проверен: ' + kb + ' КБ (' + releaseBundlePath + ')');
    }
    const releaseDbPath = path.join(releaseDataDir, 'fc27_cards_db.json');
    if (fs.existsSync(releaseDbPath)) {
      try {
        const db = JSON.parse(fs.readFileSync(releaseDbPath, 'utf8'));
        const count = Array.isArray(db?.cards) ? db.cards.length : Array.isArray(db) ? db.length : 0;
        console.log('[build-exe] База в релизе проверена: ' + count + ' карт (' + releaseDbPath + ')');
      } catch (err) {
        console.warn('[build-exe] Внимание: не удалось прочитать ' + releaseDbPath + ':', err);
      }
    }

    createWindowsShortcut(path.join(appDir, exe));
    console.log('[build-exe] Готово: ' + appDir);
  } finally {
    if (path.dirname(stagingDir) !== tempRoot || fs.realpathSync(stagingDir) !== stagingDir) {
      throw new Error('Не удалось подтвердить путь временной сборки.');
    }
    fs.rmSync(stagingDir, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch((error) => {
  console.error('[build-exe] Критическая ошибка:', error);
  process.exit(1);
});
