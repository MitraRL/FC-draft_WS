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
