import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import {
  DEFAULT_OVR_TIER_THRESHOLDS,
  DEFAULT_TIER_THRESHOLDS,
  computeCardsDatabaseStats,
  enforceHardMinOvr75,
  normalizeOvrTierThresholds,
  normalizeTierThresholds,
} from '../shared/tierEngine';
import { isForbiddenLegacyCard } from '../shared/validateCardsDb';
import {
  HARD_MIN_OVR,
  type CardsDatabaseStats,
  type DbBundleManifest,
  type DbBundleRollbackResult,
  type DbBundleStatus,
  type DbBundleUpdateResult,
  type DraftCard,
  type OvrTierThresholds,
  type TierPriceThresholds,
} from '../shared/types';

const gunzipAsync = promisify(zlib.gunzip);
const gzipAsync = promisify(zlib.gzip);

export const DEFAULT_PRIMARY_DB_MANIFEST_URL =
  'https://draft-mitrael.msk1.amvera.tech/api/db/manifest';
export const DEFAULT_PRIMARY_DB_BUNDLE_URL =
  'https://draft-mitrael.msk1.amvera.tech/api/db/bundle.gz';
export const DEFAULT_FALLBACK_DB_MANIFEST_URL =
  'https://github.com/MitraRL/FC-draft_WS/releases/download/db-latest/db-manifest.json';
export const DEFAULT_FALLBACK_DB_BUNDLE_URL =
  'https://github.com/MitraRL/FC-draft_WS/releases/download/db-latest/db-bundle.json.gz';

const DEFAULT_REMOTE_TIMEOUT_MS = 18_000;
const MAX_BUNDLE_GZIP_BYTES = 16 * 1024 * 1024;
const MIN_CARDS_ABSOLUTE = 30;
const MIN_CARDS_RATIO = 0.9;

export interface DbBundleSeedLocation {
  bundlePath: string;
  manifestPath: string;
}

export interface LoadedDbBundle {
  cards: DraftCard[];
  stats: CardsDatabaseStats;
  tierThresholds: TierPriceThresholds;
  ovrThresholds: OvrTierThresholds;
  droppedBelow75: number;
  filePath: string;
  loadTimeMs: number;
  manifest: DbBundleManifest;
  source: 'bundle_gz' | 'seed_gz';
}

export interface DbBundleManagerOptions {
  /** Записываемая внешняя папка `data/` рядом с `.exe` (или `userData/data`) */
  dataDir: string;
  /** Стартовые read-only пути предсобранного бандла (внутри ресурсов/проекта) */
  seedLocations?: DbBundleSeedLocation[];
  primaryManifestUrl?: string;
  primaryBundleUrl?: string;
  fallbackManifestUrl?: string;
  fallbackBundleUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  onLog?: (line: string) => void;
  onUpdated?: (event: {
    status: DbBundleStatus;
    pendingApply: boolean;
    cards?: DraftCard[];
    stats?: CardsDatabaseStats;
  }) => void;
}

interface ParsedBundleFile {
  version?: number;
  updatedAt?: string;
  sourceLabel?: string;
  minGoldOvr?: number;
  premergedPositionalGgr?: boolean;
  tierThresholds?: TierPriceThresholds;
  ovrThresholds?: OvrTierThresholds;
  cards: DraftCard[];
}

function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex').toLowerCase();
}

function isValidManifest(obj: unknown): obj is DbBundleManifest {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  const m = obj as Record<string, unknown>;
  if (typeof m.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(m.sha256)) return false;
  if (typeof m.updatedAt !== 'string' || !m.updatedAt.trim()) return false;
  if (typeof m.cardsCount !== 'number' || !Number.isFinite(m.cardsCount) || m.cardsCount <= 0) {
    return false;
  }
  return true;
}

function hasValidSixStats(card: DraftCard): boolean {
  const s = card.stats;
  if (!s || typeof s !== 'object') return false;
  for (const key of ['pac', 'sho', 'pas', 'dri', 'def', 'phy'] as const) {
    const val = s[key];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 1 || val > 99) {
      return false;
    }
  }
  return true;
}

function countValidGgr(cards: readonly DraftCard[]): number {
  let count = 0;
  for (const card of cards) {
    const hasGlobal = typeof card.ggRating === 'number' && Number.isFinite(card.ggRating) && card.ggRating > 0;
    const hasPos = Boolean(
      card.ggrByPosition &&
        typeof card.ggrByPosition === 'object' &&
        Object.values(card.ggrByPosition).some((v) => typeof v === 'number' && Number.isFinite(v) && v > 0),
    );
    if (hasGlobal || hasPos) {
      count += 1;
    }
  }
  return count;
}

export function validateBundleSanity(
  cards: readonly DraftCard[],
  previousCardsCount = 0,
): { ok: true; ggrCount: number } | { ok: false; error: string } {
  if (!Array.isArray(cards) || cards.length < MIN_CARDS_ABSOLUTE) {
    return {
      ok: false,
      error: `Слишком мало карт в бандле: ${Array.isArray(cards) ? cards.length : 0} (минимум ${MIN_CARDS_ABSOLUTE}).`,
    };
  }
  if (previousCardsCount >= MIN_CARDS_ABSOLUTE) {
    const minRequired = Math.floor(previousCardsCount * MIN_CARDS_RATIO);
    if (cards.length < minRequired) {
      return {
        ok: false,
        error: `Количество карт упало ниже 90% от текущей базы: ${cards.length} < ${minRequired} (было ${previousCardsCount}).`,
      };
    }
  }

  let below75 = 0;
  let forbidden = 0;
  let badStats = 0;
  for (const card of cards) {
    if (!card || typeof card !== 'object' || typeof card.ovr !== 'number' || card.ovr < HARD_MIN_OVR) {
      below75 += 1;
    }
    if (card && isForbiddenLegacyCard(card)) {
      forbidden += 1;
    }
    if (!card || !hasValidSixStats(card)) {
      badStats += 1;
    }
  }
  if (below75 > 0) {
    return { ok: false, error: `Обнаружено ${below75} карт с OVR < ${HARD_MIN_OVR}.` };
  }
  if (forbidden > 0) {
    return { ok: false, error: `Обнаружено ${forbidden} устаревших запрещённых карт.` };
  }
  if (badStats > 0) {
    return { ok: false, error: `Обнаружено ${badStats} карт с некорректными статами.` };
  }

  const ggrCount = countValidGgr(cards);
  if (ggrCount <= 0) {
    return { ok: false, error: 'В бандле полностью отсутствует GG-рейтинг.' };
  }
  if (cards.length >= 200 && ggrCount < Math.floor(cards.length * 0.5)) {
    return {
      ok: false,
      error: `Слишком мало карт с GG-рейтингом: ${ggrCount} из ${cards.length}.`,
    };
  }

  return { ok: true, ggrCount };
}

async function writeFileAtomicallyAsync(targetPath: string, data: Buffer | string): Promise<void> {
  await fs.promises.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await fs.promises.writeFile(tmpPath, data);
    await fs.promises.rename(tmpPath, targetPath);
  } catch (error) {
    await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
    throw error;
  }
}

async function fileExistsAsync(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.promises.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function parseBundleBufferAsync(
  gzBuffer: Buffer,
  filePath: string,
  source: 'bundle_gz' | 'seed_gz',
  manifestHint: DbBundleManifest | null,
  previousCardsCount: number,
  startedMs: number,
): Promise<LoadedDbBundle> {
  if (!gzBuffer || gzBuffer.length === 0 || gzBuffer.length > MAX_BUNDLE_GZIP_BYTES) {
    throw new Error(`Некорректный размер gzip-бандла (${gzBuffer?.length ?? 0} Б).`);
  }

  const actualSha = sha256Hex(gzBuffer);
  if (manifestHint && manifestHint.sha256.toLowerCase() !== actualSha) {
    throw new Error(
      `SHA-256 не совпадает (ожидали ${manifestHint.sha256.slice(0, 12)}, получили ${actualSha.slice(0, 12)}).`,
    );
  }

  const rawBuffer = await gunzipAsync(gzBuffer);
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBuffer.toString('utf8'));
  } catch (error) {
    throw new Error(
      `Повреждённый JSON внутри db-bundle.json.gz: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Некорректный корневой объект в db-bundle.json.gz.');
  }

  const payload = parsed as ParsedBundleFile;
  if (!Array.isArray(payload.cards)) {
    throw new Error('В db-bundle.json.gz отсутствует массив cards.');
  }

  const sanity = validateBundleSanity(payload.cards, previousCardsCount);
  if (!sanity.ok) {
    throw new Error(sanity.error);
  }

  const { cards: clean75, droppedBelow75 } = enforceHardMinOvr75(payload.cards);
  const tierThresholds = normalizeTierThresholds(payload.tierThresholds ?? DEFAULT_TIER_THRESHOLDS);
  const ovrThresholds = normalizeOvrTierThresholds(payload.ovrThresholds ?? DEFAULT_OVR_TIER_THRESHOLDS);
  const updatedAt =
    manifestHint?.updatedAt ??
    (typeof payload.updatedAt === 'string' && payload.updatedAt.trim() ? payload.updatedAt : new Date().toISOString());
  const sourceLabel =
    typeof payload.sourceLabel === 'string' && payload.sourceLabel.trim()
      ? payload.sourceLabel
      : 'EA FC 27 (75+ OVR · сжатый бандл)';

  const stats = computeCardsDatabaseStats(clean75, {
    updatedAt,
    sourceLabel,
    minGoldOvr: typeof payload.minGoldOvr === 'number' ? payload.minGoldOvr : HARD_MIN_OVR,
  });

  const manifest: DbBundleManifest = {
    version: manifestHint?.version ?? updatedAt.slice(0, 10).replace(/-/g, '.'),
    updatedAt,
    sha256: actualSha,
    cardsCount: clean75.length,
    ggrCount: sanity.ggrCount,
    gzipBytes: gzBuffer.length,
    rawBytes: rawBuffer.length,
    source: manifestHint?.source ?? sourceLabel,
  };

  const loadTimeMs = Math.max(1, Math.round(performance.now() - startedMs));

  return {
    cards: clean75,
    stats,
    tierThresholds,
    ovrThresholds,
    droppedBelow75,
    filePath,
    loadTimeMs,
    manifest,
    source,
  };
}

/**
 * Асинхронный менеджер сжатого бандла базы карт (`db-bundle.json.gz`):
 * - мгновенно и неблокирующе распаковывает локальный gzip-бандл при старте `.exe`;
 * - в фоне (Stale-While-Revalidate) проверяет обновления на Amvera (фолбэк GitHub Release `db-latest`);
 * - проверяет SHA-256 и sanity-check, сохраняет `.bak` и атомарно обновляет файлы;
 * - если идёт активный драфт, ставит обновление в очередь `pendingApply` до завершения партии;
 * - поддерживает мгновенный откат на `.bak`.
 */
export class DbBundleManager {
  private readonly dataDir: string;
  private readonly seedLocations: DbBundleSeedLocation[];
  private readonly primaryManifestUrl: string;
  private readonly primaryBundleUrl: string;
  private readonly fallbackManifestUrl: string;
  private readonly fallbackBundleUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly onLog?: (line: string) => void;
  private readonly onUpdated?: DbBundleManagerOptions['onUpdated'];

  private activeLoaded: LoadedDbBundle | null = null;
  private pendingLoaded: LoadedDbBundle | null = null;
  private inFlightLoad: Promise<LoadedDbBundle | null> | null = null;
  private inFlightUpdate: Promise<DbBundleUpdateResult> | null = null;
  private status: DbBundleStatus;

  constructor(options: DbBundleManagerOptions) {
    this.dataDir = path.resolve(options.dataDir);
    this.seedLocations = options.seedLocations ?? [];
    this.primaryManifestUrl = options.primaryManifestUrl ?? DEFAULT_PRIMARY_DB_MANIFEST_URL;
    this.primaryBundleUrl = options.primaryBundleUrl ?? DEFAULT_PRIMARY_DB_BUNDLE_URL;
    this.fallbackManifestUrl = options.fallbackManifestUrl ?? DEFAULT_FALLBACK_DB_MANIFEST_URL;
    this.fallbackBundleUrl = options.fallbackBundleUrl ?? DEFAULT_FALLBACK_DB_BUNDLE_URL;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REMOTE_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.onLog = options.onLog;
    this.onUpdated = options.onUpdated;

    this.status = {
      version: null,
      updatedAt: null,
      sha256: null,
      cardsCount: 0,
      ggrCount: 0,
      gzipBytes: 0,
      loadTimeMs: null,
      source: 'none',
      hasBackup: false,
      backupUpdatedAt: null,
      lastCheckAt: null,
      lastUpdateResult: 'idle',
      lastError: null,
      pendingApply: false,
    };
  }

  get activeBundlePath(): string {
    return path.join(this.dataDir, 'db-bundle.json.gz');
  }

  get activeManifestPath(): string {
    return path.join(this.dataDir, 'db-manifest.json');
  }

  get backupBundlePath(): string {
    return path.join(this.dataDir, 'db-bundle.json.gz.bak');
  }

  get backupManifestPath(): string {
    return path.join(this.dataDir, 'db-manifest.json.bak');
  }

  getCachedBundle(): LoadedDbBundle | null {
    return this.activeLoaded;
  }

  getCachedCards(): DraftCard[] | undefined {
    return this.activeLoaded?.cards;
  }

  getStatus(): DbBundleStatus {
    return { ...this.status };
  }

  private log(msg: string): void {
    this.onLog?.(`[DB:bundle] ${msg}`);
  }

  private async readBackupMetadataAsync(): Promise<{ hasBackup: boolean; backupUpdatedAt: string | null }> {
    const hasBackup = await fileExistsAsync(this.backupBundlePath);
    if (!hasBackup) {
      return { hasBackup: false, backupUpdatedAt: null };
    }
    try {
      const raw = await fs.promises.readFile(this.backupManifestPath, 'utf8');
      const parsed = JSON.parse(raw);
      if (isValidManifest(parsed)) {
        return { hasBackup: true, backupUpdatedAt: parsed.updatedAt };
      }
    } catch {
      // Файл манифеста резервной копии может отсутствовать
    }
    try {
      const st = await fs.promises.stat(this.backupBundlePath);
      return { hasBackup: true, backupUpdatedAt: st.mtime.toISOString() };
    } catch {
      return { hasBackup: true, backupUpdatedAt: null };
    }
  }

  private async syncStatusFromLoaded(loaded: LoadedDbBundle): Promise<void> {
    const backup = await this.readBackupMetadataAsync();
    this.status = {
      ...this.status,
      version: loaded.manifest.version,
      updatedAt: loaded.manifest.updatedAt,
      sha256: loaded.manifest.sha256,
      cardsCount: loaded.cards.length,
      ggrCount: loaded.manifest.ggrCount,
      gzipBytes: loaded.manifest.gzipBytes,
      loadTimeMs: loaded.loadTimeMs,
      source: loaded.source,
      filePath: loaded.filePath,
      hasBackup: backup.hasBackup,
      backupUpdatedAt: backup.backupUpdatedAt,
    };
  }

  /** Фиксирует метрики, если приложению пришлось откатиться на чтение legacy fc27_cards_db.json */
  recordLegacyJsonLoaded(cards: readonly DraftCard[], stats: CardsDatabaseStats, loadTimeMs: number, filePath: string): void {
    this.status = {
      ...this.status,
      updatedAt: stats.updatedAt,
      cardsCount: cards.length,
      ggrCount: countValidGgr(cards),
      loadTimeMs: Math.max(1, Math.round(loadTimeMs)),
      source: 'legacy_json',
      filePath,
    };
  }

  private async tryLoadLocationAsync(
    bundlePath: string,
    manifestPath: string,
    source: 'bundle_gz' | 'seed_gz',
  ): Promise<LoadedDbBundle | null> {
    if (!(await fileExistsAsync(bundlePath))) {
      return null;
    }
    const startedMs = performance.now();
    try {
      const gzBuffer = await fs.promises.readFile(bundlePath);
      let manifestHint: DbBundleManifest | null = null;
      if (await fileExistsAsync(manifestPath)) {
        try {
          const parsedManifest = JSON.parse(await fs.promises.readFile(manifestPath, 'utf8'));
          if (isValidManifest(parsedManifest)) {
            manifestHint = parsedManifest;
          }
        } catch {
          manifestHint = null;
        }
      }
      // Если локальный manifest.json рассинхронизирован с самим bundle.gz, не роняем старт — перечитываем без hint
      try {
        return await parseBundleBufferAsync(gzBuffer, bundlePath, source, manifestHint, 0, startedMs);
      } catch (firstErr) {
        if (manifestHint) {
          this.log(
            `манифест рядом с ${path.basename(bundlePath)} не совпал (${firstErr instanceof Error ? firstErr.message : String(firstErr)}), проверяем сам бандл`,
          );
          return await parseBundleBufferAsync(gzBuffer, bundlePath, source, null, 0, startedMs);
        }
        throw firstErr;
      }
    } catch (error) {
      this.log(
        `не удалось прочитать ${bundlePath}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /**
   * Асинхронная неблокирующая загрузка локального `db-bundle.json.gz` (или стартового seed).
   * Повторные вызовы разделяют один и тот же промис старта.
   */
  async loadLocalAsync(forceReload = false): Promise<LoadedDbBundle | null> {
    if (!forceReload && this.activeLoaded) {
      return this.activeLoaded;
    }
    if (!forceReload && this.inFlightLoad) {
      return this.inFlightLoad;
    }

    const promise = (async (): Promise<LoadedDbBundle | null> => {
      // 1. Основная внешняя папка data/ (записываемая, обновляется SWR)
      const active = await this.tryLoadLocationAsync(
        this.activeBundlePath,
        this.activeManifestPath,
        'bundle_gz',
      );
      if (active) {
        this.activeLoaded = active;
        await this.syncStatusFromLoaded(active);
        this.log(
          `loaded ${active.cards.length} cards (gg=${active.manifest.ggrCount}, gzip=${(active.manifest.gzipBytes / 1024).toFixed(1)}KB) in ${active.loadTimeMs}ms from ${active.filePath}`,
        );
        return active;
      }

      // 2. Стартовый seed-бандл из ресурсов поставки (при первом запуске асинхронно копируем в data/)
      for (const seed of this.seedLocations) {
        if (path.resolve(seed.bundlePath).toLowerCase() === path.resolve(this.activeBundlePath).toLowerCase()) {
          continue;
        }
        const loadedSeed = await this.tryLoadLocationAsync(
          seed.bundlePath,
          seed.manifestPath,
          'seed_gz',
        );
        if (loadedSeed) {
          this.activeLoaded = loadedSeed;
          await this.syncStatusFromLoaded(loadedSeed);
          this.log(
            `loaded seed ${loadedSeed.cards.length} cards in ${loadedSeed.loadTimeMs}ms from ${loadedSeed.filePath}`,
          );
          // Асинхронно переносим стартовый бандл во внешнюю папку data/, не задерживая показ UI
          void this.seedWritableDataDirAsync(seed.bundlePath, loadedSeed.manifest).catch(() => undefined);
          return loadedSeed;
        }
      }

      return null;
    })().finally(() => {
      this.inFlightLoad = null;
    });

    this.inFlightLoad = promise;
    return promise;
  }

  private async seedWritableDataDirAsync(seedBundlePath: string, manifest: DbBundleManifest): Promise<void> {
    if (await fileExistsAsync(this.activeBundlePath)) return;
    const rawGz = await fs.promises.readFile(seedBundlePath);
    await writeFileAtomicallyAsync(this.activeBundlePath, rawGz);
    await writeFileAtomicallyAsync(this.activeManifestPath, JSON.stringify(manifest, null, 2));
    if (this.activeLoaded && this.activeLoaded.source === 'seed_gz') {
      this.activeLoaded = {
        ...this.activeLoaded,
        filePath: this.activeBundlePath,
        source: 'bundle_gz',
      };
      await this.syncStatusFromLoaded(this.activeLoaded);
    }
  }

  /**
   * Синхронизирует ручные правки базы (FUT.GG R2, импорт GG, ручное сохранение) обратно в `db-bundle.json.gz`,
   * чтобы при следующем запуске `.exe` грузил актуальные карты из быстрого gzip-бандла.
   */
  async persistCardsToBundleAsync(payload: {
    cards: DraftCard[];
    sourceLabel: string;
    minGoldOvr?: number;
    tierThresholds?: TierPriceThresholds;
    ovrThresholds?: OvrTierThresholds;
    updatedAt?: string;
  }): Promise<void> {
    const sanity = validateBundleSanity(payload.cards, 0);
    if (!sanity.ok) return;
    const updatedAt = payload.updatedAt ?? new Date().toISOString();
    const doc: ParsedBundleFile = {
      version: 2,
      updatedAt,
      sourceLabel: payload.sourceLabel,
      minGoldOvr: payload.minGoldOvr ?? HARD_MIN_OVR,
      premergedPositionalGgr: true,
      tierThresholds: normalizeTierThresholds(payload.tierThresholds ?? DEFAULT_TIER_THRESHOLDS),
      ovrThresholds: normalizeOvrTierThresholds(payload.ovrThresholds ?? DEFAULT_OVR_TIER_THRESHOLDS),
      cards: payload.cards,
    };
    const rawBuf = Buffer.from(JSON.stringify(doc), 'utf8');
    const gzBuf = await gzipAsync(rawBuf, { level: 6 });
    const digest = sha256Hex(gzBuf);
    const manifest: DbBundleManifest = {
      version: updatedAt.slice(0, 10).replace(/-/g, '.'),
      updatedAt,
      sha256: digest,
      cardsCount: payload.cards.length,
      ggrCount: sanity.ggrCount,
      gzipBytes: gzBuf.length,
      rawBytes: rawBuf.length,
      source: payload.sourceLabel,
    };
    await writeFileAtomicallyAsync(this.activeBundlePath, gzBuf);
    await writeFileAtomicallyAsync(this.activeManifestPath, JSON.stringify(manifest, null, 2));

    const stats = computeCardsDatabaseStats(payload.cards, {
      updatedAt,
      sourceLabel: payload.sourceLabel,
      minGoldOvr: doc.minGoldOvr ?? HARD_MIN_OVR,
    });
    this.activeLoaded = {
      cards: payload.cards,
      stats,
      tierThresholds: doc.tierThresholds!,
      ovrThresholds: doc.ovrThresholds!,
      droppedBelow75: 0,
      filePath: this.activeBundlePath,
      loadTimeMs: this.status.loadTimeMs ?? 1,
      manifest,
      source: 'bundle_gz',
    };
    await this.syncStatusFromLoaded(this.activeLoaded);
  }

  private async fetchWithTimeout(url: string, accept: string): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      return await this.fetchImpl(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'FC27DraftDesktop/1.0',
          Accept: accept,
        },
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async fetchRemoteManifest(): Promise<{
    manifest: DbBundleManifest;
    preferredBundleUrls: string[];
    endpointName: 'amvera' | 'github';
  }> {
    const endpoints: Array<{
      name: 'amvera' | 'github';
      manifestUrl: string;
      bundleUrl: string;
    }> = [
      {
        name: 'amvera',
        manifestUrl: this.primaryManifestUrl,
        bundleUrl: this.primaryBundleUrl,
      },
      {
        name: 'github',
        manifestUrl: this.fallbackManifestUrl,
        bundleUrl: this.fallbackBundleUrl,
      },
    ];

    const errors: string[] = [];
    for (let i = 0; i < endpoints.length; i += 1) {
      const ep = endpoints[i]!;
      try {
        const resp = await this.fetchWithTimeout(ep.manifestUrl, 'application/json');
        if (!resp.ok) {
          errors.push(`${ep.name}: HTTP ${resp.status}`);
          continue;
        }
        const parsed = (await resp.json()) as unknown;
        if (!isValidManifest(parsed)) {
          errors.push(`${ep.name}: некорректный формат db-manifest.json`);
          continue;
        }
        const other = endpoints[1 - i]!;
        return {
          manifest: parsed,
          preferredBundleUrls: [ep.bundleUrl, other.bundleUrl],
          endpointName: ep.name,
        };
      } catch (error) {
        errors.push(`${ep.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    throw new Error(`Не удалось получить db-manifest.json (${errors.join('; ')})`);
  }

  private async downloadRemoteBundle(
    bundleUrls: readonly string[],
    expectedSha256: string,
  ): Promise<Buffer> {
    const errors: string[] = [];
    for (const url of bundleUrls) {
      try {
        const resp = await this.fetchWithTimeout(
          url,
          'application/gzip, application/octet-stream, */*',
        );
        if (!resp.ok) {
          errors.push(`${url}: HTTP ${resp.status}`);
          continue;
        }
        const buffer = Buffer.from(await resp.arrayBuffer());
        if (buffer.length === 0 || buffer.length > MAX_BUNDLE_GZIP_BYTES) {
          errors.push(`${url}: некорректный размер (${buffer.length} Б)`);
          continue;
        }
        const actualSha = sha256Hex(buffer);
        if (actualSha !== expectedSha256.toLowerCase()) {
          errors.push(
            `${url}: SHA-256 не совпал (${actualSha.slice(0, 12)} != ${expectedSha256.slice(0, 12)})`,
          );
          continue;
        }
        return buffer;
      } catch (error) {
        errors.push(`${url}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    throw new Error(`Не удалось скачать db-bundle.json.gz (${errors.join('; ')})`);
  }

  /**
   * Фоновая или ручная проверка обновлений (Stale-While-Revalidate):
   * проверяет манифест -> при новом sha256 качает во временный `.tmp`, валидирует SHA-256 и sanity-check,
   * сохраняет текущий бандл в `.bak` и атомарно заменяет активные файлы.
   */
  async checkAndUpdate(options: { manual?: boolean; isDraftActive?: boolean } = {}): Promise<DbBundleUpdateResult> {
    if (this.inFlightUpdate) {
      return this.inFlightUpdate;
    }

    const isDraftActive = Boolean(options.isDraftActive);
    const promise = (async (): Promise<DbBundleUpdateResult> => {
      const checkedAt = new Date().toISOString();
      try {
        const { manifest: remoteManifest, preferredBundleUrls, endpointName } =
          await this.fetchRemoteManifest();

        const remoteSha = remoteManifest.sha256.toLowerCase();
        const currentSha = this.status.sha256?.toLowerCase() ?? null;
        const pendingSha = this.pendingLoaded?.manifest.sha256.toLowerCase() ?? null;

        if (remoteSha === currentSha) {
          this.status = {
            ...this.status,
            lastCheckAt: checkedAt,
            lastUpdateResult: 'up_to_date',
            lastError: null,
          };
          this.log(`up-to-date (${remoteSha.slice(0, 12)}, via ${endpointName})`);
          return {
            ok: true,
            updated: false,
            pendingApply: this.status.pendingApply,
            status: this.getStatus(),
          };
        }

        if (pendingSha && remoteSha === pendingSha) {
          this.status = {
            ...this.status,
            lastCheckAt: checkedAt,
            lastUpdateResult: 'pending_apply',
            lastError: null,
            pendingApply: true,
          };
          return {
            ok: true,
            updated: false,
            pendingApply: true,
            status: this.getStatus(),
          };
        }

        // Скачиваем новый бандл и проверяем SHA-256
        const gzBuffer = await this.downloadRemoteBundle(preferredBundleUrls, remoteSha);

        // Записываем во временный .tmp на диск, проверяем распаковку и sanity-check ДО замены рабочей базы
        await fs.promises.mkdir(this.dataDir, { recursive: true });
        const tmpBundlePath = `${this.activeBundlePath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
        const tmpManifestPath = `${this.activeManifestPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;

        let parsedNewBundle: LoadedDbBundle;
        try {
          await fs.promises.writeFile(tmpBundlePath, gzBuffer);
          const previousCount = this.activeLoaded?.cards.length ?? this.status.cardsCount;
          parsedNewBundle = await parseBundleBufferAsync(
            gzBuffer,
            this.activeBundlePath,
            'bundle_gz',
            remoteManifest,
            previousCount,
            performance.now(),
          );
          await fs.promises.writeFile(
            tmpManifestPath,
            JSON.stringify(parsedNewBundle.manifest, null, 2),
            'utf8',
          );

          // Сохраняем .bak текущей рабочей версии перед заменой
          if (await fileExistsAsync(this.activeBundlePath)) {
            await fs.promises.copyFile(this.activeBundlePath, this.backupBundlePath);
            if (await fileExistsAsync(this.activeManifestPath)) {
              await fs.promises.copyFile(this.activeManifestPath, this.backupManifestPath);
            } else if (this.activeLoaded) {
              await fs.promises.writeFile(
                this.backupManifestPath,
                JSON.stringify(this.activeLoaded.manifest, null, 2),
                'utf8',
              );
            }
          }

          // Атомарно заменяем активный бандл и манифест
          await fs.promises.rename(tmpBundlePath, this.activeBundlePath);
          await fs.promises.rename(tmpManifestPath, this.activeManifestPath);
        } catch (stageError) {
          await fs.promises.rm(tmpBundlePath, { force: true }).catch(() => undefined);
          await fs.promises.rm(tmpManifestPath, { force: true }).catch(() => undefined);
          throw stageError;
        }

        const backup = await this.readBackupMetadataAsync();
        if (isDraftActive) {
          // Идёт активный драфт: диск уже обновлён, но текущую сессию в памяти не прерываем
          this.pendingLoaded = parsedNewBundle;
          this.status = {
            ...this.status,
            hasBackup: backup.hasBackup,
            backupUpdatedAt: backup.backupUpdatedAt,
            lastCheckAt: checkedAt,
            lastUpdateResult: 'pending_apply',
            lastError: null,
            pendingApply: true,
          };
          this.log(
            `downloaded ${parsedNewBundle.cards.length} cards (${remoteSha.slice(0, 12)}, via ${endpointName}) -> queued pendingApply`,
          );
          const snapshot = this.getStatus();
          this.onUpdated?.({ status: snapshot, pendingApply: true });
          return {
            ok: true,
            updated: true,
            pendingApply: true,
            status: snapshot,
          };
        }

        // Нет активного драфта — сразу подхватываем новую базу в памяти (hot-reload)
        this.activeLoaded = parsedNewBundle;
        this.pendingLoaded = null;
        await this.syncStatusFromLoaded(parsedNewBundle);
        this.status = {
          ...this.status,
          lastCheckAt: checkedAt,
          lastUpdateResult: 'updated',
          lastError: null,
          pendingApply: false,
        };
        this.log(
          `hot-reloaded ${parsedNewBundle.cards.length} cards (${remoteSha.slice(0, 12)}, via ${endpointName})`,
        );
        const snapshot = this.getStatus();
        this.onUpdated?.({
          status: snapshot,
          pendingApply: false,
          cards: parsedNewBundle.cards,
          stats: parsedNewBundle.stats,
        });
        return {
          ok: true,
          updated: true,
          pendingApply: false,
          status: snapshot,
          cards: parsedNewBundle.cards,
          stats: parsedNewBundle.stats,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Ошибка проверки обновления базы.';
        this.status = {
          ...this.status,
          lastCheckAt: checkedAt,
          lastUpdateResult: 'error',
          lastError: message,
        };
        this.log(`update check failed (${options.manual ? 'manual' : 'auto'}): ${message}`);
        return {
          ok: false,
          error: message,
          status: this.getStatus(),
        };
      }
    })().finally(() => {
      this.inFlightUpdate = null;
    });

    this.inFlightUpdate = promise;
    return promise;
  }

  /** Применяет ранее скачанное фоновое обновление после завершения активного драфта */
  async applyPendingUpdate(): Promise<DbBundleUpdateResult> {
    if (!this.pendingLoaded) {
      return {
        ok: true,
        updated: false,
        pendingApply: false,
        status: this.getStatus(),
      };
    }

    const next = this.pendingLoaded;
    this.activeLoaded = next;
    this.pendingLoaded = null;
    await this.syncStatusFromLoaded(next);
    this.status = {
      ...this.status,
      lastUpdateResult: 'updated',
      lastError: null,
      pendingApply: false,
    };
    const snapshot = this.getStatus();
    this.onUpdated?.({
      status: snapshot,
      pendingApply: false,
      cards: next.cards,
      stats: next.stats,
    });
    return {
      ok: true,
      updated: true,
      pendingApply: false,
      status: snapshot,
      cards: next.cards,
      stats: next.stats,
    };
  }

  /** Мгновенный откат активного бандла к резервной копии `.bak` */
  async rollbackToBackup(): Promise<DbBundleRollbackResult> {
    try {
      if (!(await fileExistsAsync(this.backupBundlePath))) {
        return {
          ok: false,
          error: 'Резервная копия базы (.bak) не найдена.',
          status: this.getStatus(),
        };
      }

      const startedMs = performance.now();
      const bakGz = await fs.promises.readFile(this.backupBundlePath);
      let bakManifest: DbBundleManifest | null = null;
      if (await fileExistsAsync(this.backupManifestPath)) {
        try {
          const parsed = JSON.parse(await fs.promises.readFile(this.backupManifestPath, 'utf8'));
          if (isValidManifest(parsed)) {
            bakManifest = parsed;
          }
        } catch {
          bakManifest = null;
        }
      }

      const restored = await parseBundleBufferAsync(
        bakGz,
        this.activeBundlePath,
        'bundle_gz',
        bakManifest,
        0,
        startedMs,
      );

      await writeFileAtomicallyAsync(this.activeBundlePath, bakGz);
      await writeFileAtomicallyAsync(
        this.activeManifestPath,
        JSON.stringify(restored.manifest, null, 2),
      );
      await fs.promises.rm(this.backupBundlePath, { force: true }).catch(() => undefined);
      await fs.promises.rm(this.backupManifestPath, { force: true }).catch(() => undefined);

      this.activeLoaded = restored;
      this.pendingLoaded = null;
      await this.syncStatusFromLoaded(restored);
      this.status = {
        ...this.status,
        hasBackup: false,
        backupUpdatedAt: null,
        lastUpdateResult: 'updated',
        lastError: null,
        pendingApply: false,
      };
      this.log(`rolled back to backup (${restored.cards.length} cards, sha=${restored.manifest.sha256.slice(0, 12)})`);

      const snapshot = this.getStatus();
      this.onUpdated?.({
        status: snapshot,
        pendingApply: false,
        cards: restored.cards,
        stats: restored.stats,
      });

      return {
        ok: true,
        status: snapshot,
        cards: restored.cards,
        stats: restored.stats,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось откатиться к резервной копии.';
      this.status = {
        ...this.status,
        lastError: message,
      };
      return {
        ok: false,
        error: message,
        status: this.getStatus(),
      };
    }
  }
}
