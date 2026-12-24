import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');
const devServerUrl = 'http://localhost:5173';
const isWindows = process.platform === 'win32';

function waitForUrl(url, timeoutMs = 30000) {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const req = http.get(url, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() - startedAt > timeoutMs) {
          reject(new Error(`Не удалось дождаться запуска Vite на ${url}`));
          return;
        }
        setTimeout(check, 250);
      });
    };
    check();
  });
}

function runCommand(command, args, extraEnv = {}) {
  return spawn(command, args, {
    cwd: rootDir,
    stdio: 'inherit',
    shell: isWindows,
    env: {
      ...process.env,
      ...extraEnv,
    },
  });
}

async function main() {
  // 1. Собираем main.cjs и preload.cjs перед стартом Electron
  const buildProc = runCommand(process.execPath, [path.resolve(__dirname, 'build-electron.mjs')]);
  const buildExitCode = await new Promise((resolve) => buildProc.on('exit', resolve));
  if (buildExitCode !== 0) {
    process.exit(buildExitCode ?? 1);
  }

  // 2. Запускаем Vite dev-сервер
  const viteBin = isWindows ? 'npx.cmd' : 'npx';
  const viteProc = runCommand(viteBin, ['vite', '--port', '5173', '--strictPort']);

  const cleanup = () => {
    if (!viteProc.killed) {
      viteProc.kill();
    }
  };

  process.on('SIGINT', () => {
    cleanup();
    process.exit(0);
  });
  process.on('SIGTERM', () => {
    cleanup();
    process.exit(0);
  });

  await waitForUrl(devServerUrl);

  // 3. Запускаем Electron с URL dev-сервера
  const electronBin = isWindows ? 'npx.cmd' : 'npx';
  const electronProc = runCommand(electronBin, ['electron', '.'], {
    VITE_DEV_SERVER_URL: devServerUrl,
  });

  electronProc.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
}

main().catch((error) => {
  console.error('[dev-electron] Ошибка запуска dev-режима:', error);
  process.exit(1);
});
