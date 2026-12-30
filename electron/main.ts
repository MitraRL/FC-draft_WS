import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { app, BrowserWindow, dialog, ipcMain, protocol, shell } from 'electron';
import type {
  DraftCard,
  Fc27SyncProgress,
  Fc27SyncRequest,
  FutDbConfig,
  FutDbSyncProgress,
  FutDbSyncRequest,
  OvrTierThresholds,
  PersistedAppData,
  SpecialCardsSyncRequest,
  StartOnlineRoomRequest,
  TierPriceThresholds,
  TunnelState,
} from '../shared/types';
import { CardImageCache } from './cardImageCache';
import {
  DbBundleManager,
  type DbBundleSeedLocation,
  type LoadedDbBundle,
} from './dbBundleManager';
import { Fc27DatabaseSyncService, type Fc27DbPaths, type LoadedFc27Db } from './fc27Sync';
import { FutDbSyncService, type FutDbAssetKind } from './futdbSync';
import { DraftRoomServer } from './server';
import { getFutggR2SyncStatus, syncFutggR2Data } from './futggR2Sync';
import { SpecialCardsSyncService } from './specialCardsSync';
import { mergeGgRatings, readGgRatingsMap } from './ggRatingsImport';

// Регистрируем протокол fc-card:// для мгновенного ленивого дискового кэша портретов, эмблем и флагов в Electron (даже в локальном режиме)
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'fc-card',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

let mainWindow: BrowserWindow | null = null;
let roomServer: DraftRoomServer | null = null;
let cardImageCache: CardImageCache | null = null;
let dbBundleManager: DbBundleManager | null = null;
let initialBundleLoadPromise: Promise<LoadedDbBundle | null> | null = null;
let fc27SyncService: Fc27DatabaseSyncService | null = null;
let specialCardsSyncService: SpecialCardsSyncService | null = null;
let futDbSyncService: FutDbSyncService | null = null;

const MAX_ONLINE_SYNC_LOG_LINES = 300;
let onlineSyncLogLines: string[] = [];

function getOnlineSyncLogPath(): string {
  return path.join(resolveAppBaseDir(), 'online_sync.log');
}

function sanitizeOnlineSyncLogLine(raw: string): string {
  return String(raw ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/([?&]pin=)[^&\s]+/gi, '$1***')
    .replace(/("(?:playerPin|roomPin|hostToken|supabaseAnonKey|pin|apikey|authorization)"\s*:\s*")[^"]*(")/gi, '$1***$2')
    .replace(/\b(pin|playerPin|hostToken|apikey)\s*[:=]\s*[^\s,;]+/gi, '$1=***')
    .replace(/\beyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{8,}\b/g, '[jwt-redacted]')
    .trim()
    .slice(0, 400);
}

function flushOnlineSyncLog(): void {
  try {
    const filePath = getOnlineSyncLogPath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, `${onlineSyncLogLines.join('\n')}\n`, 'utf8');
  } catch {
    // Не роняем хост при недоступности диска
  }
}

function resetOnlineSyncLog(reason = 'startup'): void {
  onlineSyncLogLines = [
    `# EA FC 27 Fantasy Draft — online_sync.log (${reason}, ${new Date().toISOString()})`,
  ];
  flushOnlineSyncLog();
}

function appendOnlineSyncLogLine(rawLine: string): void {
  const clean = sanitizeOnlineSyncLogLine(rawLine);
  if (!clean) return;
  if (onlineSyncLogLines.length === 0) {
    onlineSyncLogLines.push(
      `# EA FC 27 Fantasy Draft — online_sync.log (init, ${new Date().toISOString()})`,
    );
  }
  onlineSyncLogLines.push(clean);
  if (onlineSyncLogLines.length > MAX_ONLINE_SYNC_LOG_LINES) {
    const header = onlineSyncLogLines[0]!;
    const tail = onlineSyncLogLines.slice(-(MAX_ONLINE_SYNC_LOG_LINES - 1));
    onlineSyncLogLines = [header, ...tail];
  }
  flushOnlineSyncLog();
}

function isDirWritable(dirPath: string): boolean {
  try {
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveAppBaseDir(): string {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  if (portableDir) {
    return portableDir;
  }
  if (!app.isPackaged) {
    return process.cwd();
  }
  const execDir = path.dirname(process.execPath);
  if (isDirWritable(execDir)) {
    return execDir;
  }
  return app.getPath('userData');
}

function getCardImageCache(): CardImageCache {
  if (!cardImageCache) {
    const cacheDir = path.join(resolveAppBaseDir(), 'cards_cache');
    cardImageCache = new CardImageCache(cacheDir);
  }
  return cardImageCache;
}

function resolveFc27DbPaths(): Fc27DbPaths {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const execDir = path.dirname(process.execPath);
  const distDir = path.join(__dirname, '../dist');
  const projectRoot = path.join(__dirname, '..');
  const appPath = app.getAppPath();
  const resourcesDir = process.resourcesPath;
  const baseDir = resolveAppBaseDir();

  const savePath = !app.isPackaged
    ? path.join(process.cwd(), 'public', 'data', 'fc27_cards_db.json')
    : path.join(baseDir, 'data', 'fc27_cards_db.json');

  const rawSearchPaths: Fc27DbPaths['searchPaths'] = [
    ...(portableDir
      ? [
          {
            filePath: path.join(portableDir, 'data', 'fc27_cards_db.json'),
            writable: true,
            fallbackLabel: 'EA FC 27 (75+ OVR · локальная рядом с .exe)',
          },
          {
            filePath: path.join(portableDir, 'fc27_cards_db.json'),
            writable: true,
            fallbackLabel: 'EA FC 27 (75+ OVR · локальная рядом с .exe)',
          },
        ]
      : []),
    {
      filePath: path.join(execDir, 'data', 'fc27_cards_db.json'),
      writable: isDirWritable(execDir),
      fallbackLabel: 'EA FC 27 (75+ OVR · локальная база)',
    },
    {
      filePath: path.join(app.getPath('userData'), 'data', 'fc27_cards_db.json'),
      writable: true,
      fallbackLabel: 'EA FC 27 (75+ OVR · локальная база)',
    },
    ...(resourcesDir
      ? [
          {
            filePath: path.join(resourcesDir, 'data', 'fc27_cards_db.json'),
            writable: false,
            fallbackLabel: 'EA FC 27 (75+ OVR · ресурсы приложения)',
          },
        ]
      : []),
    {
      filePath: path.join(process.cwd(), 'data', 'fc27_cards_db.json'),
      writable: !app.isPackaged,
      fallbackLabel: 'EA FC 27 (75+ OVR · локальная база)',
    },
    {
      filePath: path.join(process.cwd(), 'public', 'data', 'fc27_cards_db.json'),
      writable: !app.isPackaged,
      fallbackLabel: 'EA FC 27 (75+ OVR · база проекта)',
    },
    {
      filePath: path.join(distDir, 'data', 'fc27_cards_db.json'),
      writable: false,
      fallbackLabel: 'EA FC 27 (75+ OVR · встроенная база)',
    },
    {
      filePath: path.join(appPath, 'dist', 'data', 'fc27_cards_db.json'),
      writable: false,
      fallbackLabel: 'EA FC 27 (75+ OVR · встроенная база)',
    },
    {
      filePath: path.join(appPath, 'public', 'data', 'fc27_cards_db.json'),
      writable: false,
      fallbackLabel: 'EA FC 27 (75+ OVR · встроенная база)',
    },
    {
      filePath: path.join(projectRoot, 'public', 'data', 'fc27_cards_db.json'),
      writable: !app.isPackaged,
      fallbackLabel: 'EA FC 27 (75+ OVR · встроенная база)',
    },
  ];

  const seen = new Set<string>();
  const searchPaths: Fc27DbPaths['searchPaths'] = [];
  for (const entry of rawSearchPaths) {
    const key = path.resolve(entry.filePath).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    searchPaths.push(entry);
  }

  return { savePath, searchPaths };
}

function logDatabaseLoadResult(
  stage: 'warmup' | 'ipc',
  loaded: LoadedFc27Db | null,
  diagnostics: string[],
): void {
  if (loaded) {
    appendOnlineSyncLogLine(
      `[DB:${stage}] loaded ${loaded.cards.length} cards (icons=${loaded.stats.iconCount}, heroes=${loaded.stats.heroCount}, promo=${loaded.stats.promoCount}, totw=${loaded.stats.totwCount}) from ${loaded.filePath}`,
    );
    return;
  }
  const summary = `[DB:${stage}] FAILED to load fc27_cards_db.json (fallback to 80 MOCK_CARDS). Checked: ${diagnostics.join(' | ')}`;
  console.warn(summary);
  appendOnlineSyncLogLine(summary);
}

function getFc27SyncService(): Fc27DatabaseSyncService {
  if (!fc27SyncService) {
    fc27SyncService = new Fc27DatabaseSyncService(resolveFc27DbPaths());
  }
  return fc27SyncService;
}

function resolveDbBundleSeeds(): DbBundleSeedLocation[] {
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const execDir = path.dirname(process.execPath);
  const distDir = path.join(__dirname, '../dist');
  const projectRoot = path.join(__dirname, '..');
  const appPath = app.getAppPath();
  const resourcesDir = process.resourcesPath;

  const candidateDirs = [
    ...(portableDir ? [path.join(portableDir, 'data')] : []),
    path.join(execDir, 'data'),
    ...(resourcesDir ? [path.join(resourcesDir, 'data')] : []),
    path.join(process.cwd(), 'public', 'data'),
    path.join(distDir, 'data'),
    path.join(appPath, 'dist', 'data'),
    path.join(appPath, 'public', 'data'),
    path.join(projectRoot, 'public', 'data'),
  ];

  const seen = new Set<string>();
  const seeds: DbBundleSeedLocation[] = [];
  for (const dir of candidateDirs) {
    const key = path.resolve(dir).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    seeds.push({
      bundlePath: path.join(dir, 'db-bundle.json.gz'),
      manifestPath: path.join(dir, 'db-manifest.json'),
    });
  }
  return seeds;
}

function getDbBundleManager(): DbBundleManager {
  if (!dbBundleManager) {
    const dataDir = path.join(resolveAppBaseDir(), 'data');
    dbBundleManager = new DbBundleManager({
      dataDir,
      seedLocations: resolveDbBundleSeeds(),
      onLog: (line) => appendOnlineSyncLogLine(line),
      onUpdated: (payload) => {
        if (payload.cards) {
          registerCardsInCaches(payload.cards);
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('cards:dbBundleUpdated', payload);
        }
      },
    });
  }
  return dbBundleManager;
}

function getFutDbSyncService(): FutDbSyncService {
  if (!futDbSyncService) {
    const baseDir = resolveAppBaseDir();
    const dataDir = path.join(baseDir, 'data');
    futDbSyncService = new FutDbSyncService({
      paths: {
        configPath: path.join(dataDir, 'futdb_config.json'),
        metaPath: path.join(dataDir, 'futdb_meta.json'),
        cacheRootDir: getCardImageCache().getCacheDir(),
      },
      dbService: getFc27SyncService(),
      fallbackPortraitCache: getCardImageCache(),
      onConfigUpdated: (config: FutDbConfig) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('futdb:configUpdated', config);
        }
      },
    });
  }
  return futDbSyncService;
}

function registerCardsInCaches(cards: readonly DraftCard[]): void {
  getCardImageCache().registerCards(cards);
  getFutDbSyncService().getAssetCache().registerCards(cards);
}

function resolveServerPaths() {
  const distDir = path.join(__dirname, '../dist');
  const portableDir = process.env.PORTABLE_EXECUTABLE_DIR;
  const execDir = path.dirname(process.execPath);
  const projectRoot = path.join(__dirname, '..');

  const recommendedCloudflaredDir = path.join(app.getPath('userData'), 'bin');

  const cloudflaredSearchDirs = [
    ...(portableDir ? [portableDir] : []),
    execDir,
    process.cwd(),
    projectRoot,
    app.getAppPath(),
  ];

  const cardsDirs = [
    ...(portableDir ? [path.join(portableDir, 'public', 'cards')] : []),
    path.join(execDir, 'public', 'cards'),
    path.join(process.cwd(), 'public', 'cards'),
    path.join(projectRoot, 'public', 'cards'),
    path.join(distDir, 'cards'),
  ];

  return {
    distDir,
    cardsDirs,
    cloudflaredSearchDirs,
    recommendedCloudflaredDir,
  };
}

function getPersistedFilePath(): string {
  const baseDir = resolveAppBaseDir();
  if (app.isPackaged && isDirWritable(baseDir)) {
    return path.join(baseDir, 'fc27-draft-data.json');
  }
  return path.join(app.getPath('userData'), 'fc27-draft-data.json');
}

function getOrCreateRoomServer(): DraftRoomServer {
  if (!roomServer) {
    const paths = resolveServerPaths();
    roomServer = new DraftRoomServer({
      ...paths,
      cardImageCache: getCardImageCache(),
      futDbAssetCache: getFutDbSyncService().getAssetCache(),
      getSourceCards: () => getDbBundleManager().getCachedCards() ?? getFc27SyncService().loadLocal()?.cards,
      onTunnelUpdated: (tunnel: TunnelState) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('tunnel:updated', tunnel);
        }
      },
    });
  }
  return roomServer;
}

function registerCardImageProtocol(): void {
  const FUTDB_HOST_KIND: Record<string, FutDbAssetKind> = {
    'futdb-player': 'player',
    'futdb-club': 'club',
    'futdb-nation': 'nation',
    'futdb-league': 'league',
  };

  protocol.handle('fc-card', async (request) => {
    try {
      const parsed = new URL(request.url);
      const host = parsed.hostname.toLowerCase();
      const rawId = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).trim();
      if (!rawId) {
        return new Response('Missing asset id', { status: 400 });
      }

      const futDbKind = FUTDB_HOST_KIND[host];
      const cached = futDbKind
        ? await getFutDbSyncService().getAssetCache().getOrFetch(futDbKind, rawId)
        : await getCardImageCache().getOrFetch(rawId);

      if (!cached) {
        return new Response('Not found', { status: 404 });
      }

      return new Response(new Uint8Array(cached.buffer), {
        status: 200,
        headers: {
          'Content-Type': cached.contentType,
          'X-Card-Image-Kind': 'kind' in cached && cached.kind === 'dynamic' ? 'dynamic' : 'portrait',
          'Cache-Control': futDbKind ? 'public, max-age=2592000' : 'no-store',
        },
      });
    } catch {
      return new Response('Error', { status: 500 });
    }
  });
}

function resolveWindowIconPath(): string | undefined {
  const projectRoot = path.join(__dirname, '..');
  const iconNames =
    process.platform === 'win32' ? ['icon.ico', 'icon.png'] : ['icon.png', 'icon.ico'];
  const searchDirs = [
    process.resourcesPath,
    path.join(projectRoot, 'build'),
    path.join(app.getAppPath(), 'build'),
    path.join(process.cwd(), 'build'),
  ];
  for (const dir of searchDirs) {
    if (!dir) continue;
    for (const name of iconNames) {
      const candidate = path.join(dir, name);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return undefined;
}

function createMainWindow(): BrowserWindow {
  const windowIcon = resolveWindowIconPath();
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1200,
    minHeight: 700,
    title: 'EA FC 27 Fantasy Draft',
    ...(windowIcon ? { icon: windowIcon } : {}),
    backgroundColor: '#080c16',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  const devServerUrl = process.env.VITE_DEV_SERVER_URL;
  if (devServerUrl) {
    void win.loadURL(devServerUrl);
    if (process.env.OPEN_DEVTOOLS === '1') {
      win.webContents.openDevTools({ mode: 'detach' });
    }
  } else {
    const indexHtmlPath = path.join(__dirname, '../dist/index.html');
    void win.loadFile(indexHtmlPath);
  }

  win.on('closed', () => {
    if (mainWindow === win) {
      mainWindow = null;
    }
  });

  return win;
}

function registerIpcHandlers(): void {
  ipcMain.handle('cards:syncSpecial', async (event, request: SpecialCardsSyncRequest = {}, selectMetadataFile = false) => {
    specialCardsSyncService ??= new SpecialCardsSyncService(getFc27SyncService());
    const stored = path.join(resolveAppBaseDir(), 'data', 'futgg_fc27_dump.json');
    let file = fs.existsSync(stored) ? stored : path.join(resolveAppBaseDir(), 'futgg_fc27_dump.json');
    if (selectMetadataFile) {
      const picked = await dialog.showOpenDialog({
        title: 'Импортировать базу метаданных FC 27',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }],
      });
      if (picked.canceled || !picked.filePaths[0]) return null;
      file = picked.filePaths[0];
    }
    if (!fs.existsSync(file)) {
      return { ok: false as const, error: 'Дамп FC 27 не найден. Выберите его кнопкой импорта JSON.' };
    }
    const storedGg = path.join(resolveAppBaseDir(), 'data', 'futgg_ggr_map.json');
    const rootGg = path.join(resolveAppBaseDir(), 'futgg_ggr_map.json');
    const ggFile = fs.existsSync(storedGg) ? storedGg : fs.existsSync(rootGg) ? rootGg : undefined;
    const result = await specialCardsSyncService.runLocalMetadataSync(file, request, (progress) => {
      if (!event.sender.isDestroyed()) event.sender.send('cards:specialSyncProgress', progress);
    }, ggFile);
    if (result.ok) {
      if (selectMetadataFile && path.resolve(file) !== path.resolve(stored)) {
        fs.mkdirSync(path.dirname(stored), { recursive: true });
        fs.copyFileSync(file, stored);
      }
      getCardImageCache().resetSpecialMisses();
      registerCardsInCaches(result.cards);
      void getDbBundleManager()
        .persistCardsToBundleAsync({
          cards: result.cards,
          sourceLabel: result.stats.sourceLabel,
          minGoldOvr: result.stats.minGoldOvr,
          updatedAt: result.stats.updatedAt ?? undefined,
        })
        .catch(() => undefined);
    }
    return result;
  });
  ipcMain.handle('cards:importGgRatings', async () => {
    const picked = await dialog.showOpenDialog({
      title: 'Импортировать GG-рейтинги FC 27',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }],
    });
    if (picked.canceled || !picked.filePaths[0]) return null;
    try {
      const ratings = await readGgRatingsMap(picked.filePaths[0]);
      const db = getFc27SyncService().loadLocal(true);
      if (!db) return { ok: false as const, error: 'Локальная база карт ещё не создана.' };
      const merged = mergeGgRatings(db.cards, ratings);
      const saved = getFc27SyncService().saveLocal({
        cards: merged.cards,
        sourceLabel: `${db.stats.sourceLabel} + GG`,
        minGoldOvr: db.stats.minGoldOvr,
        tierThresholds: db.tierThresholds,
        ovrThresholds: db.ovrThresholds,
      });
      void getDbBundleManager()
        .persistCardsToBundleAsync({
          cards: saved.cards,
          sourceLabel: saved.stats.sourceLabel,
          minGoldOvr: saved.stats.minGoldOvr,
          tierThresholds: db.tierThresholds,
          ovrThresholds: db.ovrThresholds,
          updatedAt: saved.stats.updatedAt ?? undefined,
        })
        .catch(() => undefined);
      const stored = path.join(resolveAppBaseDir(), 'data', 'futgg_ggr_map.json');
      if (path.resolve(picked.filePaths[0]) !== path.resolve(stored)) {
        fs.mkdirSync(path.dirname(stored), { recursive: true });
        fs.copyFileSync(picked.filePaths[0], stored);
      }
      return { ok: true as const, cards: saved.cards, stats: saved.stats,
        matched: merged.matched, newlyExcluded: merged.newlyExcluded,
        sbcHints: merged.sbcHints, objectiveHints: merged.objectiveHints };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : 'Ошибка импорта GG.' };
    }
  });
  ipcMain.handle('cards:stopSpecialSync', () => ({ ok: specialCardsSyncService?.stop() ?? false }));
  ipcMain.handle('cards:clearPortraitCache', async (event) => {
    getCardImageCache().clear();
    await event.sender.session.clearCache();
  });
  ipcMain.handle('app:getInfo', () => ({
    name: app.getName(),
    version: app.getVersion(),
    platform: process.platform,
    isPackaged: app.isPackaged,
  }));

  ipcMain.handle('room:start', async (_event, payload: StartOnlineRoomRequest) => {
    const server = getOrCreateRoomServer();
    return server.start(payload);
  });

  ipcMain.handle('room:stop', async () => {
    if (roomServer) {
      await roomServer.stop();
    }
    return { ok: true };
  });

  ipcMain.handle('room:getInfo', () => {
    return roomServer?.getRoomStartInfo() ?? null;
  });

  ipcMain.handle('room:setPack', (_event, customPack: import('../shared/types').GeneratedDraftPack | null) => {
    if (!roomServer) {
      return { ok: false };
    }
    roomServer.setCustomPack(customPack);
    return { ok: true };
  });

  ipcMain.handle('tunnel:status', () => roomServer?.getRoomStartInfo()?.tunnel ?? null);
  ipcMain.handle('tunnel:start', async (_event, provider: import('../shared/types').PublicProvider) => {
    if (!['auto', 'localhost.run', 'pinggy', 'cloudflared'].includes(provider)) throw new Error('Неизвестный провайдер');
    const server = getOrCreateRoomServer();
    return server.startTunnel(provider);
  });

  ipcMain.handle('tunnel:stop', async () => {
    const server = getOrCreateRoomServer();
    return server.stopTunnel();
  });

  ipcMain.handle('app:openExternal', async (_event, url: string) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.handle('storage:read', (): PersistedAppData | null => {
    try {
      const filePath = getPersistedFilePath();
      if (!fs.existsSync(filePath)) {
        return null;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      return JSON.parse(raw) as PersistedAppData;
    } catch {
      return null;
    }
  });

  ipcMain.handle('storage:write', (_event, data: PersistedAppData) => {
    try {
      const filePath = getPersistedFilePath();
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
      return { ok: true };
    } catch {
      return { ok: false };
    }
  });

  // Чтение локальной базы fc27_cards_db.json (строго 75+ OVR)
  let pendingR2: Promise<import('../shared/types').FutggR2SyncResult> | undefined;
  ipcMain.handle('cards:r2Status', () => {
    const db = getFc27SyncService().loadLocal();
    return db ? getFutggR2SyncStatus(db.filePath) : null;
  });
  ipcMain.handle('cards:r2Sync', (_event, automatic = false) => {
    if (pendingR2) return pendingR2;
    pendingR2 = (async () => {
      const service = getFc27SyncService();
      const db = service.loadLocal();
      if (!db) throw new Error('Локальная база FC 27 не найдена.');
      const current = getFutggR2SyncStatus(db.filePath);
      if (automatic && current && Date.now() - Date.parse(current.lastR2SyncAt) < 12 * 3600000) {
        return { ok: true as const, status: current, cards: db.cards, stats: db.stats };
      }
      const base = resolveAppBaseDir();
      const projectRoot = path.basename(path.dirname(base)) === 'release'
        ? path.dirname(path.dirname(base)) : base;
      const status = await syncFutggR2Data(db.filePath, fetch, service.databasePath, path.join(projectRoot, '.tmp'));
      const updated = service.loadLocal(true);
      if (!updated) throw new Error('Не удалось открыть обновлённую базу.');
      registerCardsInCaches(updated.cards);
      void getDbBundleManager()
        .persistCardsToBundleAsync({
          cards: updated.cards,
          sourceLabel: updated.stats.sourceLabel,
          minGoldOvr: updated.stats.minGoldOvr,
          tierThresholds: updated.tierThresholds,
          ovrThresholds: updated.ovrThresholds,
          updatedAt: updated.stats.updatedAt ?? undefined,
        })
        .catch(() => undefined);
      return { ok: true as const, status, cards: updated.cards, stats: updated.stats };
    })().catch(error => {
      console.warn('FUT.GG:', error);
      return { ok: false as const, error: error instanceof Error ? error.message : 'Ошибка обновления FUT.GG.' };
    }).finally(() => { pendingR2 = undefined; });
    return pendingR2;
  });

  // Еженедельный сжатый бандл базы карточек (`db-bundle.json.gz`) + SWR фоновое обновление + откат `.bak`
  ipcMain.handle('cards:dbBundleStatus', () => getDbBundleManager().getStatus());
  ipcMain.handle('cards:dbBundleCheckUpdate', (_event, options?: { isDraftActive?: boolean }) =>
    getDbBundleManager().checkAndUpdate({
      manual: true,
      isDraftActive: Boolean(options?.isDraftActive),
    }),
  );
  ipcMain.handle('cards:dbBundleApplyPending', () => getDbBundleManager().applyPendingUpdate());
  ipcMain.handle('cards:dbBundleRollback', () => getDbBundleManager().rollbackToBackup());

  ipcMain.handle('cards:readLocalDb', async () => {
    const manager = getDbBundleManager();
    const bundleLoaded = await (initialBundleLoadPromise ?? manager.loadLocalAsync());
    if (bundleLoaded) {
      registerCardsInCaches(bundleLoaded.cards);
      return {
        ok: true as const,
        cards: bundleLoaded.cards,
        stats: bundleLoaded.stats,
        tierThresholds: bundleLoaded.tierThresholds,
        ovrThresholds: bundleLoaded.ovrThresholds,
        droppedBelow75: bundleLoaded.droppedBelow75,
        filePath: bundleLoaded.filePath,
        loadTimeMs: bundleLoaded.loadTimeMs,
        bundleStatus: manager.getStatus(),
      };
    }

    const t0 = performance.now();
    const service = getFc27SyncService();
    let loaded = service.loadLocal();
    if (!loaded) {
      loaded = service.loadLocal(true);
    }
    const loadTimeMs = Math.max(1, Math.round(performance.now() - t0));
    const diagnostics = service.getLastLoadDiagnostics();
    logDatabaseLoadResult('ipc', loaded, diagnostics);
    if (!loaded) {
      return {
        ok: false as const,
        error: diagnostics.join(' | '),
      };
    }
    manager.recordLegacyJsonLoaded(loaded.cards, loaded.stats, loadTimeMs, loaded.filePath);
    registerCardsInCaches(loaded.cards);
    return {
      ok: true as const,
      cards: loaded.cards,
      stats: loaded.stats,
      tierThresholds: loaded.tierThresholds,
      ovrThresholds: loaded.ovrThresholds,
      droppedBelow75: loaded.droppedBelow75,
      filePath: loaded.filePath,
      loadTimeMs,
      bundleStatus: manager.getStatus(),
    };
  });

  // Сохранение базы fc27_cards_db.json на диск
  ipcMain.handle(
    'cards:saveLocalDb',
    (
      _event,
      payload: {
        cards: DraftCard[];
        sourceLabel: string;
        minGoldOvr?: number;
        tierThresholds?: TierPriceThresholds;
        ovrThresholds?: OvrTierThresholds;
      },
    ) => {
      try {
        const saved = getFc27SyncService().saveLocal(payload);
        registerCardsInCaches(saved.cards);
        void getDbBundleManager()
          .persistCardsToBundleAsync({
            cards: saved.cards,
            sourceLabel: saved.stats.sourceLabel,
            minGoldOvr: saved.stats.minGoldOvr,
            tierThresholds: payload.tierThresholds,
            ovrThresholds: payload.ovrThresholds,
            updatedAt: saved.stats.updatedAt ?? undefined,
          })
          .catch(() => undefined);
        return {
          ok: true as const,
          stats: saved.stats,
          droppedBelow75: saved.droppedBelow75,
        };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : 'Ошибка записи fc27_cards_db.json',
        };
      }
    },
  );

  // Встроенный синхронизатор открытой резервной базы EA FC 27 (75+ OVR)
  ipcMain.handle('cards:syncFc27', async (_event, request: Fc27SyncRequest) => {
    const result = await getFc27SyncService().runSync(request, (progress: Fc27SyncProgress) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('cards:syncProgress', progress);
      }
    });
    if (result.ok) {
      registerCardsInCaches(result.cards);
      void getDbBundleManager()
        .persistCardsToBundleAsync({
          cards: result.cards,
          sourceLabel: result.stats.sourceLabel,
          minGoldOvr: result.stats.minGoldOvr,
          tierThresholds: result.tierThresholds,
          ovrThresholds: request.ovrThresholds,
          updatedAt: result.stats.updatedAt ?? undefined,
        })
        .catch(() => undefined);
    }
    return result;
  });

  ipcMain.handle('cards:stopSyncFc27', () => {
    return { ok: getFc27SyncService().stop() };
  });

  // Мгновенный локальный пересчёт тиров (15/12/10/5/3/1 PTS) по OVR и/или рыночной цене
  ipcMain.handle(
    'cards:recalculateTiers',
    (
      _event,
      payload: {
        cards: DraftCard[];
        tierThresholds: TierPriceThresholds;
        ovrThresholds?: OvrTierThresholds;
        sourceLabel?: string;
        minGoldOvr?: number;
      },
    ) => {
      try {
        const result = getFc27SyncService().recalculateTiers(payload);
        registerCardsInCaches(result.cards);
        void getDbBundleManager()
          .persistCardsToBundleAsync({
            cards: result.cards,
            sourceLabel: result.stats.sourceLabel,
            minGoldOvr: result.stats.minGoldOvr,
            tierThresholds: payload.tierThresholds,
            ovrThresholds: payload.ovrThresholds,
            updatedAt: result.stats.updatedAt ?? undefined,
          })
          .catch(() => undefined);
        return {
          ok: true as const,
          cards: result.cards,
          stats: result.stats,
          droppedBelow75: result.droppedBelow75,
        };
      } catch (error) {
        return {
          ok: false as const,
          error: error instanceof Error ? error.message : 'Ошибка пересчёта тиров',
        };
      }
    },
  );

  // Обычный открытый GET-запрос текстового JSON/CSV файла (например, raw.githubusercontent.com)
  ipcMain.handle('cards:fetchOpenUrl', async (_event, rawUrl: string) => {
    const cleanUrl = String(rawUrl ?? '').trim();
    if (!/^https?:\/\//i.test(cleanUrl)) {
      return { ok: false as const, error: 'Укажите корректную ссылку http:// или https://.' };
    }
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      const resp = await fetch(cleanUrl, {
        signal: controller.signal,
        headers: { Accept: 'application/json, text/csv, text/plain, */*' },
      });
      clearTimeout(timer);

      if (!resp.ok) {
        return {
          ok: false as const,
          error: `Сервер вернул HTTP ${resp.status}. Используйте прямую открытую ссылку на JSON/CSV (например, raw.githubusercontent.com).`,
        };
      }

      const contentType = (resp.headers.get('content-type') ?? '').toLowerCase();
      const text = await resp.text();
      if (contentType.includes('text/html') || /^\s*<!doctype\s+html/i.test(text)) {
        return {
          ok: false as const,
          error:
            'По этой ссылке вернулась HTML-страница вместо JSON/CSV. Укажите прямую raw-ссылку на файл.',
        };
      }
      return { ok: true as const, text };
    } catch (error) {
      return {
        ok: false as const,
        error:
          error instanceof Error
            ? `Ошибка загрузки по ссылке: ${error.message}`
            : 'Не удалось загрузить файл по ссылке.',
      };
    }
  });

  // ==================== БЕСПЛАТНЫЙ ОФИЦИАЛЬНЫЙ REST API FUT-DB.com (EA FC 27) ====================
  ipcMain.handle('futdb:getConfig', () => {
    return getFutDbSyncService().getConfig();
  });

  ipcMain.handle('futdb:saveConfig', (_event, patch: Partial<FutDbConfig>) => {
    return getFutDbSyncService().saveConfig(patch ?? {});
  });

  ipcMain.handle('futdb:testKey', async (_event, apiKey?: string) => {
    return getFutDbSyncService().testConnection(apiKey);
  });

  ipcMain.handle('futdb:sync', async (_event, request: FutDbSyncRequest) => {
    const result = await getFutDbSyncService().runSync(
      request ?? {},
      (progress: FutDbSyncProgress) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('futdb:syncProgress', progress);
        }
      },
    );
    if (result.ok) {
      registerCardsInCaches(result.cards);
    }
    return result;
  });

  ipcMain.handle('futdb:stopSync', () => {
    return { ok: getFutDbSyncService().stop() };
  });

  ipcMain.handle('futdb:resetProgress', () => {
    return getFutDbSyncService().resetProgress();
  });

  ipcMain.handle('onlineLog:append', (_event, line: string) => {
    appendOnlineSyncLogLine(line);
  });

  ipcMain.handle('onlineLog:reset', (_event, reason?: string) => {
    resetOnlineSyncLog(typeof reason === 'string' && reason.trim() ? reason.trim() : 'reset');
  });

  ipcMain.handle('onlineLog:getPath', () => {
    return getOnlineSyncLogPath();
  });
}

app.setName('EA FC 27 Fantasy Draft');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.eafc27.fantasydraft');
}

void app.whenReady().then(() => {
  resetOnlineSyncLog('app_launch');
  registerCardImageProtocol();
  registerIpcHandlers();
  mainWindow = createMainWindow();

  // Асинхронная неблокирующая распаковка db-bundle.json.gz при старте (UI открывается мгновенно, без ожидания сети)
  const bundleManager = getDbBundleManager();
  initialBundleLoadPromise = bundleManager.loadLocalAsync();
  void initialBundleLoadPromise.then((loaded) => {
    if (loaded) {
      registerCardsInCaches(loaded.cards);
    } else {
      const t0 = performance.now();
      const service = getFc27SyncService();
      const preloaded = service.warmUp();
      logDatabaseLoadResult('warmup', preloaded, service.getLastLoadDiagnostics());
      if (preloaded) {
        bundleManager.recordLegacyJsonLoaded(
          preloaded.cards,
          preloaded.stats,
          performance.now() - t0,
          preloaded.filePath,
        );
        registerCardsInCaches(preloaded.cards);
      }
    }
    // Stale-While-Revalidate: тихо проверяем обновления на Amvera (фолбэк GitHub Release db-latest) в фоне
    setTimeout(() => {
      void bundleManager.checkAndUpdate({ manual: false });
    }, 1500);
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow();
    }
  });
});

app.on('will-quit', () => { roomServer?.stopTunnel(); });
app.on('before-quit', () => {
  roomServer?.stopTunnel();
  specialCardsSyncService?.stop();
  fc27SyncService?.stop();
  futDbSyncService?.stop();
  if (roomServer) {
    void roomServer.stop();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
