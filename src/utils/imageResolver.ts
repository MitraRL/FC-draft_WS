import {
  EMBLEM_PROXY_WIDTH,
  PORTRAIT_PROXY_WIDTH,
  buildRelayImageProxyUrl,
  resolveWebImageProxyBase,
  type ProxyImageWidth,
} from '@shared/imageProxy';
import { getSpecialDynamicImageUrl } from '@shared/specialCardDetails';
import {
  buildEaOfficialAvatarUrl,
  buildEaPortraitUrl,
  buildFutwizFaceUrl,
  buildLazyCardImageUrl,
  migrateEaCardPortrait,
  resolveCardShellId,
} from '@shared/tierEngine';
import type { DraftCard } from '@shared/types';

export interface ResolvedPortraitEntry {
  src: string;
  isDynamic: boolean;
}

export interface PortraitCandidate {
  src: string;
  isDynamic: boolean;
  /** Прямой запрос к внешнему CDN с защитой от «тихого» зависания TCP/Cloudflare */
  stallGuard?: boolean;
}

/**
 * Глобальный клиентский кэш успешно загруженных URL в памяти (`rawUrl/key -> workingUrl`).
 * Не использует React state, поэтому запись при `onLoad` вызывает 0 ререндеров сетки,
 * а вновь монтируемые окна предпросмотра, поле состава и баны сразу рендерят рабочий URL за 0 мс из кэша браузера.
 */
export const resolvedUrlCache = new Map<string, string>();
export const resolvedPortraitCache = new Map<string, ResolvedPortraitEntry>();

const preloadedUrls = new Set<string>();
const decodedAssetUrls = new Set<string>();
const MAX_RESOLVED_CACHE_ENTRIES = 6000;

function trimMapIfNeeded<K, V>(map: Map<K, V>, maxSize = MAX_RESOLVED_CACHE_ENTRIES): void {
  if (map.size <= maxSize) return;
  const excess = map.size - maxSize;
  let removed = 0;
  for (const key of map.keys()) {
    map.delete(key);
    removed += 1;
    if (removed >= excess) break;
  }
}

export function rememberResolvedUrl(keys: string | readonly (string | undefined)[], workingUrl: string): void {
  if (!workingUrl) return;
  const list = typeof keys === 'string' ? [keys] : keys;
  for (const key of list) {
    if (!key) continue;
    resolvedUrlCache.set(key, workingUrl);
  }
  trimMapIfNeeded(resolvedUrlCache);
}

export function getResolvedUrl(keys: string | readonly (string | undefined)[]): string | undefined {
  const list = typeof keys === 'string' ? [keys] : keys;
  for (const key of list) {
    if (!key) continue;
    const hit = resolvedUrlCache.get(key);
    if (hit) return hit;
  }
  return undefined;
}

export function forgetResolvedUrl(
  keys: string | readonly (string | undefined)[],
  failedUrl?: string,
): void {
  const list = typeof keys === 'string' ? [keys] : keys;
  for (const key of list) {
    if (!key) continue;
    if (!failedUrl || resolvedUrlCache.get(key) === failedUrl) {
      resolvedUrlCache.delete(key);
    }
  }
}

export function rememberResolvedPortrait(
  keys: readonly (string | undefined)[],
  entry: ResolvedPortraitEntry,
): void {
  if (!entry.src) return;
  for (const key of keys) {
    if (!key) continue;
    resolvedPortraitCache.set(key, { src: entry.src, isDynamic: entry.isDynamic });
    resolvedUrlCache.set(key, entry.src);
  }
  trimMapIfNeeded(resolvedPortraitCache);
  trimMapIfNeeded(resolvedUrlCache);
}

export function getResolvedPortrait(
  keys: readonly (string | undefined)[],
): ResolvedPortraitEntry | undefined {
  for (const key of keys) {
    if (!key) continue;
    const hit = resolvedPortraitCache.get(key);
    if (hit) return hit;
  }
  return undefined;
}

export function forgetResolvedPortrait(
  keys: readonly (string | undefined)[],
  failedSrc?: string,
): void {
  for (const key of keys) {
    if (!key) continue;
    const existing = resolvedPortraitCache.get(key);
    if (existing && (!failedSrc || existing.src === failedSrc)) {
      resolvedPortraitCache.delete(key);
    }
    if (!failedSrc || resolvedUrlCache.get(key) === failedSrc) {
      resolvedUrlCache.delete(key);
    }
  }
}

export function clearResolvedImageCaches(): void {
  resolvedUrlCache.clear();
  resolvedPortraitCache.clear();
  preloadedUrls.clear();
  decodedAssetUrls.clear();
}

/** Строит путь к локальному ассету public/ с учётом Vite BASE_URL (работает и на GitHub Pages /FC-draft_WS/) */
export function resolvePublicAssetUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  const base = (import.meta as ImportMeta & { env?: { BASE_URL?: string } }).env?.BASE_URL || './';
  if (base !== '/' && base !== './' && base !== '.') {
    return `${base.replace(/\/?$/, '/')}${clean}`;
  }
  return `./${clean}`;
}

/**
 * Формирует детерминированную цепочку URL для WebP-рамки (щита) карты.
 * Первым возвращает уже проверенный кэшированный щит (0 мс без повторных 404).
 */
export function resolveCardShellCandidates(card: DraftCard): {
  shellId: ReturnType<typeof resolveCardShellId>;
  cacheKey: string;
  candidates: string[];
} {
  const shellId = resolveCardShellId(card);
  const cacheKey = `shell:${card.rarityId ?? ''}|${shellId}`;
  const candidates: string[] = [];
  const pushUnique = (url: string | undefined) => {
    if (!url) return;
    if (!candidates.includes(url)) candidates.push(url);
  };

  const cached = getResolvedUrl(cacheKey);
  if (cached) {
    pushUnique(cached);
  }
  if (card.rarityId !== undefined) {
    pushUnique(resolvePublicAssetUrl(`shells/rarity-${card.rarityId}.webp`));
  }
  pushUnique(resolvePublicAssetUrl(`shells/${shellId}.webp`));

  return { shellId, cacheKey, candidates };
}

function isHttpsAssetUrl(url: string | undefined): url is string {
  return Boolean(url && /^https:\/\//i.test(url));
}

function isNumericAssetId(val: string | number | undefined): string | undefined {
  if (val === undefined || val === null) return undefined;
  const s = String(val).trim();
  return /^\d{1,12}$/.test(s) && Number(s) > 0 ? s : undefined;
}

function isFutggImageUrl(url: string | undefined): boolean {
  if (!url || !/^https:\/\//i.test(url)) return false;
  try {
    return new URL(url).hostname.toLowerCase() === 'game-assets.fut.gg';
  } catch {
    return false;
  }
}

/**
 * Единая стратегия маршрутизации внешнего URL в веб-версии:
 * - На домене Amvera / релея (`proxyBase !== null`) внешние футбольные CDN направляются
 *   СРАЗУ через `/api/img?u=...` (HTTP/2 с одного домена + RAM/диск `/data/img-cache` без 20с пауз на Cloudflare),
 *   а прямой URL остаётся запасным вариантом.
 * - В Electron и на статическом GitHub Pages без релея (`proxyBase === null`) используется прямой URL.
 */
export function buildProxiedAndDirectUrls(
  rawUrl: string | undefined,
  options: {
    isElectron?: boolean;
    proxyBase?: string | null;
    width?: ProxyImageWidth;
    fallbackUrl?: string;
  } = {},
): string[] {
  if (!rawUrl) return [];
  const isElectron =
    options.isElectron ??
    (typeof window !== 'undefined' && Boolean((window as unknown as { electronBridge?: unknown }).electronBridge));
  if (isElectron) return [rawUrl];

  const proxyBase =
    options.proxyBase !== undefined ? options.proxyBase : resolveWebImageProxyBase();
  const proxied = buildRelayImageProxyUrl(rawUrl, proxyBase, {
    width: options.width,
    fallbackUrl: options.fallbackUrl,
  });
  if (proxied) {
    return [proxied, rawUrl];
  }
  return [rawUrl];
}

/**
 * Формирует детерминированную конечную цепочку URL для логотипов клубов, лиг и флагов наций.
 * Всегда использует единую каноническую ширину `w=64` (WebP) и серверный фолбэк `&fb=...`,
 * чтобы при открытии предпросмотра / поля / банов картинка отдавалась за 0 мс из memory cache.
 */
export function resolveEmblemCandidateUrls(
  src?: string,
  fallbackSrc?: string,
  options: { isElectron?: boolean; proxyBase?: string | null } = {},
): { cacheKeys: string[]; candidates: string[] } {
  const isElectron =
    options.isElectron ??
    (typeof window !== 'undefined' && Boolean((window as unknown as { electronBridge?: unknown }).electronBridge));
  const proxyBase = isElectron
    ? null
    : options.proxyBase !== undefined
      ? options.proxyBase
      : resolveWebImageProxyBase();

  const cacheKeys: string[] = [];
  if (src) cacheKeys.push(src);
  if (fallbackSrc && fallbackSrc !== src) cacheKeys.push(fallbackSrc);

  const candidates: string[] = [];
  const pushUnique = (u: string | undefined) => {
    if (!u) return;
    if (!candidates.includes(u)) candidates.push(u);
  };

  // 1. Сначала мгновенный хит из глобального кэша (0 мс при открытии предпросмотра / поля / банов)
  const cached = getResolvedUrl(cacheKeys);
  if (cached) {
    pushUnique(cached);
  }

  // 2. В вебе на релее (Amvera): прокси WebP w=64 с серверным &fb= идёт ПЕРВЫМ, затем запасные варианты
  if (!isElectron && proxyBase !== null) {
    const proxiedPrimary = buildRelayImageProxyUrl(src, proxyBase, {
      width: EMBLEM_PROXY_WIDTH,
      fallbackUrl: fallbackSrc,
    });
    const proxiedFallback = buildRelayImageProxyUrl(fallbackSrc, proxyBase, {
      width: EMBLEM_PROXY_WIDTH,
    });
    pushUnique(proxiedPrimary);
    pushUnique(proxiedFallback);
    pushUnique(src);
    pushUnique(fallbackSrc);
  } else {
    pushUnique(src);
    pushUnique(fallbackSrc);
  }

  return { cacheKeys, candidates };
}

/**
 * Формирует единую конечную цепочку кандидатов портрета игрока для всех размеров карты
 * (сетка, окно предпросмотра, поле состава, баны, Пандора).
 */
export function resolvePortraitCandidateList(
  card: DraftCard,
  resolveRawUrl: (imageUrl?: string, sourceImageUrl?: string) => string | undefined,
  options: {
    isElectron?: boolean;
    portraitRevision?: number;
    proxyBase?: string | null;
  } = {},
): {
  portraitCard: DraftCard;
  versionedPrimaryUrl: string | undefined;
  cacheKeys: string[];
  portraitCandidates: PortraitCandidate[];
} {
  const isElectron =
    options.isElectron ??
    (typeof window !== 'undefined' && Boolean((window as unknown as { electronBridge?: unknown }).electronBridge));
  const portraitRevision = options.portraitRevision ?? 0;
  const proxyBase = isElectron
    ? null
    : options.proxyBase !== undefined
      ? options.proxyBase
      : resolveWebImageProxyBase();
  const useProxyFirst = !isElectron && proxyBase !== null;

  const pCard = migrateEaCardPortrait(card);
  const specialPortraitUrl = getSpecialDynamicImageUrl(pCard);
  const dynamicCandidateUrl =
    pCard.specialImageIsDynamic === true
      ? (specialPortraitUrl ?? (isHttpsAssetUrl(pCard.imageUrl) ? pCard.imageUrl : undefined))
      : undefined;
  // Студийный портрет из FUT.GG для базовых Кумиров/Героев (выручает, если EA Pulse отдаёт 403, как у Kolo Touré 86)
  const staticSpecialPortraitUrl =
    pCard.specialImageIsDynamic !== true ? specialPortraitUrl : undefined;

  const useEaPortraitProxy =
    pCard.imageUrl?.startsWith('/api/futdb/player-image/') &&
    pCard.imageKind === 'PORTRAIT' &&
    pCard.sourceImageUrl?.startsWith('https://ratings-images-prod.pulse.ea.com/FC27/');
  const primaryResolvedUrl = resolveRawUrl(
    useEaPortraitProxy ? buildLazyCardImageUrl(card.id) : pCard.imageUrl,
    pCard.sourceImageUrl,
  );
  const versionedPrimary =
    primaryResolvedUrl &&
    /^(?:fc-card:\/\/(?:image|futdb-player)\/|\/api\/(?:card-image|futdb\/player-image)\/)/.test(
      primaryResolvedUrl,
    )
      ? `${primaryResolvedUrl}?v=fc27&r=${portraitRevision}`
      : primaryResolvedUrl;

  const primaryCanonicalKey = dynamicCandidateUrl ?? versionedPrimary;
  const cacheKeys: string[] = [
    `portrait:${card.id}:r${portraitRevision}:${useProxyFirst ? 'p' : 'd'}`,
    ...(primaryCanonicalKey ? [`portrait-url:${primaryCanonicalKey}:${useProxyFirst ? 'p' : 'd'}`] : []),
  ];

  const candidates: PortraitCandidate[] = [];
  const pushCandidate = (src: string | undefined, isDynamic: boolean, stallGuard = false) => {
    if (!src) return;
    if (!candidates.some((entry) => entry.src === src)) {
      candidates.push(stallGuard ? { src, isDynamic, stallGuard: true } : { src, isDynamic });
    }
  };

  // На Amvera (/api/img доступен) идём СРАЗУ через /api/img?u=... (минуя тормозящий Cloudflare),
  // а прямой URL остаётся запасным; без прокси — сразу прямой URL (с stallGuard для game-assets.fut.gg).
  const pushRouted = (src: string | undefined, isDynamic: boolean) => {
    if (!src) return;
    const proxied = useProxyFirst ? buildRelayImageProxyUrl(src, proxyBase) : undefined;
    if (proxied) {
      pushCandidate(proxied, isDynamic, false);
      pushCandidate(src, isDynamic, isFutggImageUrl(src));
    } else {
      pushCandidate(src, isDynamic, !isElectron && isFutggImageUrl(src));
    }
  };

  // 0. Мгновенный хит из глобального кэша (0 мс при открытии окна предпросмотра / поля / банов)
  const cachedPortrait = getResolvedPortrait(cacheKeys);
  if (cachedPortrait) {
    pushCandidate(cachedPortrait.src, cachedPortrait.isDynamic, false);
  }

  const baseEaId = isNumericAssetId(card.basePlayerId);
  const eaFc27Url = baseEaId ? buildEaPortraitUrl(baseEaId) : undefined;
  const futwizFaceUrl = baseEaId ? buildFutwizFaceUrl(baseEaId) : undefined;
  const eaFc25Url = baseEaId ? buildEaOfficialAvatarUrl(baseEaId) : undefined;
  const httpsSource = isHttpsAssetUrl(pCard.sourceImageUrl) ? pCard.sourceImageUrl : undefined;

  if (isElectron) {
    pushCandidate(versionedPrimary, Boolean(dynamicCandidateUrl));
    pushCandidate(httpsSource, false);
    pushCandidate(eaFc27Url, false);
    pushCandidate(staticSpecialPortraitUrl, false);
    pushCandidate(futwizFaceUrl, false);
    pushCandidate(eaFc25Url, false);
  } else if (useProxyFirst) {
    // На домене Amvera: единая каноническая ширина w=280 (WebP) для ВСЕХ размеров карт
    // (сетка, предпросмотр, поле, баны -> 0 мс из memory cache) + серверный &fb= в одном запросе
    const serverFallbackForDynamic = httpsSource ?? eaFc27Url ?? futwizFaceUrl;
    const serverFallbackForStatic = staticSpecialPortraitUrl ?? httpsSource ?? futwizFaceUrl ?? eaFc25Url;

    if (dynamicCandidateUrl) {
      pushCandidate(
        buildRelayImageProxyUrl(dynamicCandidateUrl, proxyBase, {
          width: PORTRAIT_PROXY_WIDTH,
          fallbackUrl: serverFallbackForDynamic,
        }),
        true,
      );
      if (versionedPrimary && versionedPrimary !== dynamicCandidateUrl) {
        pushCandidate(
          buildRelayImageProxyUrl(versionedPrimary, proxyBase, {
            width: PORTRAIT_PROXY_WIDTH,
            fallbackUrl: futwizFaceUrl,
          }),
          false,
        );
      }
    } else {
      pushCandidate(
        buildRelayImageProxyUrl(versionedPrimary, proxyBase, {
          width: PORTRAIT_PROXY_WIDTH,
          fallbackUrl: serverFallbackForStatic,
        }),
        false,
      );
    }
    pushCandidate(
      buildRelayImageProxyUrl(httpsSource, proxyBase, {
        width: PORTRAIT_PROXY_WIDTH,
        fallbackUrl: staticSpecialPortraitUrl ?? futwizFaceUrl,
      }),
      false,
    );
    pushCandidate(
      buildRelayImageProxyUrl(eaFc27Url, proxyBase, {
        width: PORTRAIT_PROXY_WIDTH,
        fallbackUrl: staticSpecialPortraitUrl ?? futwizFaceUrl,
      }),
      false,
    );
    pushCandidate(
      buildRelayImageProxyUrl(staticSpecialPortraitUrl, proxyBase, {
        width: PORTRAIT_PROXY_WIDTH,
        fallbackUrl: futwizFaceUrl,
      }),
      false,
    );
    pushCandidate(
      buildRelayImageProxyUrl(futwizFaceUrl, proxyBase, { width: PORTRAIT_PROXY_WIDTH }),
      false,
    );
    pushCandidate(
      buildRelayImageProxyUrl(eaFc25Url, proxyBase, { width: PORTRAIT_PROXY_WIDTH }),
      false,
    );

    // Прямые URL как последний резерв, если сам /api/img временно недоступен
    if (dynamicCandidateUrl) {
      pushCandidate(dynamicCandidateUrl, true, isFutggImageUrl(dynamicCandidateUrl));
      if (versionedPrimary && versionedPrimary !== dynamicCandidateUrl) {
        pushCandidate(versionedPrimary, false, isFutggImageUrl(versionedPrimary));
      }
    } else {
      pushCandidate(versionedPrimary, false, isFutggImageUrl(versionedPrimary));
    }
    pushCandidate(httpsSource, false);
    pushCandidate(eaFc27Url, false);
    pushCandidate(staticSpecialPortraitUrl, false, isFutggImageUrl(staticSpecialPortraitUrl));
    pushCandidate(futwizFaceUrl, false);
    pushCandidate(eaFc25Url, false);
  } else {
    // Статический веб-клиент без релея (GitHub Pages): прямой URL -> базовые фолбэки
    if (dynamicCandidateUrl) {
      pushRouted(dynamicCandidateUrl, true);
      if (versionedPrimary && versionedPrimary !== dynamicCandidateUrl) {
        pushRouted(versionedPrimary, false);
      }
    } else {
      pushRouted(versionedPrimary, false);
    }
    pushRouted(httpsSource, false);
    pushRouted(eaFc27Url, false);
    pushRouted(staticSpecialPortraitUrl, false);
    pushRouted(futwizFaceUrl, false);
    pushRouted(eaFc25Url, false);
  }

  return {
    portraitCard: pCard,
    versionedPrimaryUrl: versionedPrimary,
    cacheKeys,
    portraitCandidates: candidates,
  };
}

/**
 * Фоновый прогрев уникальных эмблем клубов, лиг и флагов наций текущего раунда
 * сразу при получении снапшота (чтобы к моменту наведения они уже лежали в memory cache браузера).
 */
export function preloadRoundCardEmblems(
  cards: readonly DraftCard[],
  resolveEmblems: (card: DraftCard) => {
    nationUrl?: string;
    nationFallbackUrl?: string;
    clubUrl?: string;
    clubFallbackUrl?: string;
    leagueUrl?: string;
    leagueFallbackUrl?: string;
  },
): void {
  if (typeof window === 'undefined' || typeof Image === 'undefined') return;
  if ((window as unknown as { electronBridge?: unknown }).electronBridge) return;
  if (!Array.isArray(cards) || cards.length === 0) return;

  const uniqueTargets = new Map<string, string[]>();
  const enqueue = (src?: string, fallbackSrc?: string) => {
    if (!src && !fallbackSrc) return;
    const { cacheKeys, candidates } = resolveEmblemCandidateUrls(src, fallbackSrc);
    const first = candidates[0];
    if (!first || preloadedUrls.has(first)) return;
    if (getResolvedUrl(cacheKeys)) return;
    uniqueTargets.set(first, cacheKeys);
  };

  for (const card of cards) {
    const emblems = resolveEmblems(card);
    enqueue(emblems.nationUrl, emblems.nationFallbackUrl);
    enqueue(emblems.leagueUrl, emblems.leagueFallbackUrl);
    enqueue(emblems.clubUrl, emblems.clubFallbackUrl);
  }

  for (const [url, cacheKeys] of uniqueTargets.entries()) {
    preloadedUrls.add(url);
    try {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      img.onload = () => {
        rememberResolvedUrl(cacheKeys, url);
      };
      img.src = url;
    } catch {
      // ignore environments with stubbed Image
    }
  }
}

export interface RoundPreloadProgress {
  /** Завершённые уникальные ассеты (рамки, портреты, эмблемы) */
  loaded: number;
  /** Общее число уникальных ассетов раунда */
  total: number;
  /** Сколько ассетов завершились ошибкой/таймаутом без доступного фолбэка */
  failed: number;
  /** Сколько карточек раунда полностью готовы (все их ассеты завершили загрузку/декодирование) */
  cardsReady: number;
  /** Общее число карточек в раунде */
  cardsTotal: number;
  /** true после завершения предзагрузки всех ассетов (или по таймауту) */
  done: boolean;
}

export interface RoundPreloadResolvers {
  resolveCardImageUrl: (imageUrl?: string, sourceImageUrl?: string) => string | undefined;
  resolveCardEmblemUrls: (card: DraftCard) => {
    nationUrl?: string;
    nationFallbackUrl?: string;
    clubUrl?: string;
    clubFallbackUrl?: string;
    leagueUrl?: string;
    leagueFallbackUrl?: string;
  };
}

export interface PreloadRoundAssetsOptions {
  isElectron?: boolean;
  proxyBase?: string | null;
  portraitRevision?: number;
  concurrency?: number;
  perAttemptTimeoutMs?: number;
  maxAttemptsPerAsset?: number;
  signal?: AbortSignal;
  onProgress?: (progress: RoundPreloadProgress) => void;
  /** Внедряемый загрузчик для детерминированных юнит-тестов (должен вызывать decode и возвращать ok) */
  imageLoader?: (url: string, timeoutMs: number) => Promise<boolean>;
}

function defaultBrowserImageLoader(url: string, timeoutMs: number): Promise<boolean> {
  if (typeof Image === 'undefined') {
    return Promise.resolve(false);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      resolve(ok);
    };

    try {
      const img = new Image();
      img.referrerPolicy = 'no-referrer';
      img.decoding = 'async';
      try {
        (img as HTMLImageElement & { fetchPriority?: string }).fetchPriority = 'high';
      } catch {
        // Старые браузеры без поддержки fetchPriority
      }

      if (timeoutMs > 0) {
        timer = setTimeout(() => {
          img.onload = null;
          img.onerror = null;
          finish(false);
        }, timeoutMs);
      }

      const completeWithDecode = () => {
        if (typeof img.decode === 'function') {
          img
            .decode()
            .catch(() => undefined)
            .finally(() => finish(true));
        } else {
          finish(true);
        }
      };

      img.onload = completeWithDecode;
      img.onerror = () => finish(false);
      img.src = url;

      if (img.complete && img.naturalWidth > 0) {
        completeWithDecode();
      }
    } catch {
      finish(false);
    }
  });
}

interface PreloadAssetTask {
  key: string;
  kind: 'shell' | 'portrait' | 'emblem';
  cacheKeys: string[];
  candidates: Array<{ url: string; isDynamic?: boolean }>;
  cardIndices: number[];
}

/**
 * Реальная фоновая предзагрузка и декодирование всех уникальных изображений раунда
 * (рамки `shells/*.webp`, портреты игроков, клубы, лиги, флаги наций) по тем же каноническим URL,
 * которые использует `FutCard.tsx`.
 *
 * - Дедуплицирует общие ассеты (одинаковые щиты, флаги, клубы, лиги).
 * - Вызывает `img.decode().catch(() => {})` и сохраняет рабочий URL в `resolvedUrlCache` / `resolvedPortraitCache`.
 * - Никогда не бросает исключения и не блокирует открытие раунда, даже если часть внешних CDN недоступна.
 */
export async function preloadRoundAssets(
  cards: readonly DraftCard[],
  resolvers: RoundPreloadResolvers,
  options: PreloadRoundAssetsOptions = {},
): Promise<RoundPreloadProgress> {
  const cardsTotal = Array.isArray(cards) ? cards.length : 0;
  if (cardsTotal === 0) {
    const empty: RoundPreloadProgress = {
      loaded: 0,
      total: 0,
      failed: 0,
      cardsReady: 0,
      cardsTotal: 0,
      done: true,
    };
    options.onProgress?.(empty);
    return empty;
  }

  const isElectron =
    options.isElectron ??
    (typeof window !== 'undefined' && Boolean((window as unknown as { electronBridge?: unknown }).electronBridge));
  const proxyBase = isElectron
    ? null
    : options.proxyBase !== undefined
      ? options.proxyBase
      : resolveWebImageProxyBase();
  const portraitRevision = options.portraitRevision ?? 0;
  const concurrency = Math.max(1, Math.min(32, Math.round(options.concurrency ?? 16)));
  const perAttemptTimeoutMs = Math.max(200, Math.round(options.perAttemptTimeoutMs ?? 4000));
  const maxAttemptsPerAsset = Math.max(1, Math.min(6, Math.round(options.maxAttemptsPerAsset ?? 3)));
  const loader = options.imageLoader ?? defaultBrowserImageLoader;
  const signal = options.signal;

  const tasksByKey = new Map<string, PreloadAssetTask>();
  const remainingTasksByCard = new Int32Array(cardsTotal);

  const registerTask = (
    cardIdx: number,
    key: string,
    kind: PreloadAssetTask['kind'],
    cacheKeys: string[],
    candidates: Array<{ url: string; isDynamic?: boolean }>,
  ) => {
    if (candidates.length === 0) return;
    let existing = tasksByKey.get(key);
    if (!existing) {
      existing = {
        key,
        kind,
        cacheKeys: [...cacheKeys],
        candidates: candidates.slice(0, maxAttemptsPerAsset),
        cardIndices: [],
      };
      tasksByKey.set(key, existing);
    } else {
      for (const ck of cacheKeys) {
        if (ck && !existing.cacheKeys.includes(ck)) {
          existing.cacheKeys.push(ck);
        }
      }
    }
    if (!existing.cardIndices.includes(cardIdx)) {
      existing.cardIndices.push(cardIdx);
      remainingTasksByCard[cardIdx] = (remainingTasksByCard[cardIdx] ?? 0) + 1;
    }
  };

  for (let i = 0; i < cardsTotal; i += 1) {
    const card = cards[i]!;

    // 1. Статическая рамка (щит) WebP
    const shell = resolveCardShellCandidates(card);
    if (shell.candidates.length > 0) {
      registerTask(
        i,
        `shell:${shell.candidates[0]}`,
        'shell',
        [shell.cacheKey],
        shell.candidates.map((url) => ({ url })),
      );
    }

    // 2. Портрет игрока (канонический URL с w=280&fb= на Amvera или fc-card:// в Electron)
    const portrait = resolvePortraitCandidateList(card, resolvers.resolveCardImageUrl, {
      isElectron,
      portraitRevision,
      proxyBase,
    });
    if (portrait.portraitCandidates.length > 0) {
      registerTask(
        i,
        `portrait:${portrait.portraitCandidates[0]!.src}`,
        'portrait',
        portrait.cacheKeys,
        portrait.portraitCandidates.map((c) => ({ url: c.src, isDynamic: c.isDynamic })),
      );
    }

    // 3. Эмблемы (флаг нации, логотип лиги, эмблема клуба — с каноническим w=64&fb=)
    const emblems = resolvers.resolveCardEmblemUrls(card);
    const emblemEntries: Array<[string | undefined, string | undefined]> = [
      [emblems.nationUrl, emblems.nationFallbackUrl],
      [emblems.leagueUrl, emblems.leagueFallbackUrl],
      [emblems.clubUrl, emblems.clubFallbackUrl],
    ];
    for (const [src, fallbackSrc] of emblemEntries) {
      if (!src && !fallbackSrc) continue;
      const resolved = resolveEmblemCandidateUrls(src, fallbackSrc, { isElectron, proxyBase });
      if (resolved.candidates.length > 0) {
        registerTask(
          i,
          `emblem:${resolved.candidates[0]}`,
          'emblem',
          resolved.cacheKeys,
          resolved.candidates.map((url) => ({ url })),
        );
      }
    }
  }

  const allTasks = Array.from(tasksByKey.values());
  const total = allTasks.length;
  let loaded = 0;
  let failed = 0;
  let cardsReady = 0;
  for (let i = 0; i < cardsTotal; i += 1) {
    if (remainingTasksByCard[i] === 0) {
      cardsReady += 1;
    }
  }

  const emitProgress = (done: boolean): RoundPreloadProgress => {
    const snapshot: RoundPreloadProgress = {
      loaded,
      total,
      failed,
      cardsReady,
      cardsTotal,
      done,
    };
    if (!signal?.aborted) {
      options.onProgress?.(snapshot);
    }
    return snapshot;
  };

  if (total === 0) {
    return emitProgress(true);
  }

  emitProgress(false);

  const settleTask = (task: PreloadAssetTask, succeeded: boolean) => {
    loaded += 1;
    if (!succeeded) {
      failed += 1;
    }
    for (const cardIdx of task.cardIndices) {
      const nextRem = (remainingTasksByCard[cardIdx] ?? 0) - 1;
      remainingTasksByCard[cardIdx] = nextRem;
      if (nextRem === 0) {
        cardsReady += 1;
      }
    }
    emitProgress(loaded >= total);
  };

  const pendingTasks: PreloadAssetTask[] = [];
  for (const task of allTasks) {
    // Быстрый путь 0 мс: ассет уже декодирован в текущей сессии (используем только если нет кастомного imageLoader)
    const firstCandidate = task.candidates[0];
    if (!options.imageLoader && firstCandidate && decodedAssetUrls.has(firstCandidate.url)) {
      settleTask(task, true);
    } else {
      pendingTasks.push(task);
    }
  }

  if (pendingTasks.length === 0) {
    return emitProgress(true);
  }

  let cursor = 0;
  const runWorker = async () => {
    while (cursor < pendingTasks.length) {
      if (signal?.aborted) return;
      const task = pendingTasks[cursor++]!;
      let succeeded = false;
      for (const candidate of task.candidates) {
        if (signal?.aborted) return;
        let ok = false;
        try {
          ok = await loader(candidate.url, perAttemptTimeoutMs);
        } catch {
          ok = false;
        }
        if (ok) {
          succeeded = true;
          if (!options.imageLoader) {
            decodedAssetUrls.add(candidate.url);
            preloadedUrls.add(candidate.url);
          }
          if (task.kind === 'portrait') {
            rememberResolvedPortrait(task.cacheKeys, {
              src: candidate.url,
              isDynamic: Boolean(candidate.isDynamic),
            });
          } else {
            rememberResolvedUrl(task.cacheKeys, candidate.url);
          }
          break;
        }
      }
      if (signal?.aborted) return;
      settleTask(task, succeeded);
    }
  };

  const workerCount = Math.min(concurrency, pendingTasks.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return emitProgress(true);
}
