import { getClientBuildId } from '@shared/buildInfo';

export const CACHE_RELOAD_STORAGE_KEY = 'fc27_cache_reloaded_build_id';
const VERSION_FETCH_TIMEOUT_MS = 3_000;

export interface VersionManifestPayload {
  buildId?: unknown;
}

export interface CacheBustCheckOptions {
  currentBuildId?: string;
  targetHintBuildId?: string | null;
  fetchImpl?: typeof fetch;
  locationObj?: { href: string; replace: (url: string) => void };
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  isElectron?: boolean;
  versionUrlBase?: string;
}

export interface CacheBustCheckResult {
  reloaded: boolean;
  serverBuildId: string | null;
  nextUrl?: string;
  skippedReason?: string;
}

/**
 * Формирует URL с обновлённым параметром `v=<targetBuildId>`, сохраняя все параметры комнаты (`room`, `pin`, `watch`) и хэш.
 */
export function buildVersionedReloadUrl(currentHref: string, targetBuildId: string): string {
  const cleanBuild = targetBuildId.trim();
  if (!cleanBuild) return currentHref;
  try {
    const parsed = new URL(currentHref);
    parsed.searchParams.set('v', cleanBuild);
    return parsed.toString();
  } catch {
    const sep = currentHref.includes('?') ? '&' : '?';
    return `${currentHref}${sep}v=${encodeURIComponent(cleanBuild)}`;
  }
}

export const IMAGE_SW_SCRIPT_NAME = 'sw.js';

/**
 * Удаляет любые устаревшие/сторонние регистрации Service Worker в веб-клиенте,
 * сохраняя только актуальный image-only `sw.js` (который НИКОГДА не кэширует HTML/JS/version.json).
 */
export async function unregisterStaleServiceWorkers(): Promise<number> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) {
    return 0;
  }
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    let count = 0;
    for (const reg of regs) {
      try {
        const scriptUrl =
          reg.active?.scriptURL ?? reg.waiting?.scriptURL ?? reg.installing?.scriptURL ?? '';
        const isCurrentImageSw =
          scriptUrl.endsWith(`/${IMAGE_SW_SCRIPT_NAME}`) ||
          scriptUrl.includes(`/${IMAGE_SW_SCRIPT_NAME}?`);
        if (isCurrentImageSw) {
          continue;
        }
        const ok = await reg.unregister();
        if (ok) count += 1;
      } catch {
        // Игнорируем ошибку отдельной регистрации
      }
    }
    return count;
  } catch {
    return 0;
  }
}

/**
 * Регистрирует лёгкий CacheFirst Service Worker (`./sw.js`) исключительно для картинок
 * (`/api/img?...`, `/shells/*.webp`), только в production веб-сборке (не в Electron и не в Vite dev).
 */
export async function registerImageCacheServiceWorker(): Promise<boolean> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  if ((window as Window & { electronBridge?: unknown }).electronBridge) return false;
  if (!('serviceWorker' in navigator)) return false;

  const { protocol, hostname, port } = window.location;
  if (protocol !== 'https:' && !(protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1'))) {
    return false;
  }
  // В Vite dev-сервере SW не нужен
  if (port === '5173') {
    return false;
  }

  try {
    await navigator.serviceWorker.register(`./${IMAGE_SW_SCRIPT_NAME}`, {
      updateViaCache: 'none',
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Проверяет `./version.json?t=...` (без кэша) и при наличии более свежей сборки на сервере
 * один раз перезагружает вкладку на тот же URL с обновлённым `?v=<serverBuildId>`.
 * Защита в `sessionStorage` гарантирует максимум 1 перезагрузку на конкретный `serverBuildId` (без циклов).
 */
export async function checkAndAutoReloadIfOutdated(
  options: CacheBustCheckOptions = {},
): Promise<CacheBustCheckResult> {
  const isElectron =
    options.isElectron ??
    (typeof window !== 'undefined' && Boolean((window as Window & { electronBridge?: unknown }).electronBridge));
  if (isElectron) {
    return { reloaded: false, serverBuildId: null, skippedReason: 'electron' };
  }

  const currentBuildId = (options.currentBuildId ?? getClientBuildId()).trim();
  if (!currentBuildId || currentBuildId === 'dev') {
    return { reloaded: false, serverBuildId: null, skippedReason: 'dev_build' };
  }

  const fetchImpl = options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : null);
  const locationObj =
    options.locationObj ?? (typeof window !== 'undefined' ? window.location : null);
  if (!fetchImpl || !locationObj) {
    return { reloaded: false, serverBuildId: null, skippedReason: 'no_browser_env' };
  }

  let storage: Pick<Storage, 'getItem' | 'setItem'> | null = null;
  if (options.storage !== undefined) {
    storage = options.storage;
  } else if (typeof window !== 'undefined') {
    try {
      storage = window.sessionStorage;
    } catch {
      storage = null;
    }
  }

  const base = options.versionUrlBase ?? './version.json';
  const sep = base.includes('?') ? '&' : '?';
  const url = `${base}${sep}t=${Date.now()}`;

  let serverBuildId: string | null = null;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), VERSION_FETCH_TIMEOUT_MS)
    : null;

  try {
    const resp = await fetchImpl(url, {
      cache: 'no-store',
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!resp.ok) {
      return { reloaded: false, serverBuildId: null, skippedReason: `http_${resp.status}` };
    }
    const data = (await resp.json()) as VersionManifestPayload | null;
    if (data && typeof data.buildId === 'string' && data.buildId.trim() && data.buildId.trim() !== 'dev') {
      serverBuildId = data.buildId.trim();
    }
  } catch {
    return { reloaded: false, serverBuildId: null, skippedReason: 'fetch_error' };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }

  if (!serverBuildId || serverBuildId === currentBuildId) {
    return { reloaded: false, serverBuildId, skippedReason: 'up_to_date' };
  }

  try {
    const alreadyReloaded = storage?.getItem(CACHE_RELOAD_STORAGE_KEY);
    if (alreadyReloaded === serverBuildId) {
      return { reloaded: false, serverBuildId, skippedReason: 'already_reloaded' };
    }
    storage?.setItem(CACHE_RELOAD_STORAGE_KEY, serverBuildId);
  } catch {
    // Если sessionStorage недоступен — не рискуем бесконечным циклом
    return { reloaded: false, serverBuildId, skippedReason: 'storage_unavailable' };
  }

  const nextUrl = buildVersionedReloadUrl(locationObj.href, serverBuildId);
  locationObj.replace(nextUrl);
  return { reloaded: true, serverBuildId, nextUrl };
}
