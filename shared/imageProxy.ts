/**
 * Белый список CDN-хостов футбольных ассетов (портреты, эмблемы клубов, флаги, лиги),
 * синхронизированный с прокси `GET /api/img?u=...` в `relay-server/server.mjs`.
 */
export const ALLOWED_IMAGE_PROXY_HOSTS: ReadonlySet<string> = new Set([
  'game-assets.fut.gg',
  'ratings-images-prod.pulse.ea.com',
  'cdn.futwiz.com',
  'drop-assets.ea.com',
  'media.contentapi.ea.com',
  'www.ea.com',
  'futmcp.com',
  'media.api-sports.io',
  'toppserien.no',
]);

export function isAllowedImageProxyUrl(rawUrl: string | undefined): rawUrl is string {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!/^https:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    if (parsed.port && parsed.port !== '443') return false;
    return ALLOWED_IMAGE_PROXY_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function normalizeProxyOrigin(raw: string | null | undefined): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Определяет origin релей-сервера с `/api/img?u=...` для веб-клиента:
 * - `''` (same-origin `/api/img?u=...`), если веб-клиент открыт напрямую с релей-сервера (Amvera / локальный релей);
 * - `https://...`, если передан `?relay=...` (например, с GitHub Pages);
 * - `null`, если приложение запущено в Electron, на Vite dev `:5173` или статическом GitHub Pages без релея.
 */
export function resolveWebImageProxyBase(): string | null {
  if (typeof window === 'undefined') return null;
  if ((window as unknown as { electronBridge?: unknown }).electronBridge) return null;

  const { protocol, hostname, port, search } = window.location;
  if (protocol !== 'http:' && protocol !== 'https:') return null;

  try {
    const params = new URLSearchParams(search);
    const explicitRelay = normalizeProxyOrigin(params.get('relay'));
    if (explicitRelay) {
      return explicitRelay === window.location.origin ? '' : explicitRelay;
    }
  } catch {
    // ignore malformed query string
  }

  // Статический GitHub Pages и Vite dev-сервер не имеют эндпоинта /api/img
  if (hostname.endsWith('.github.io') || port === '5173') {
    return null;
  }

  // Сам домен релей-сервера (Amvera `*.amvera.tech`, собственный домен, локальный `localhost:3001`)
  return '';
}

/**
 * Строит URL через безопасный image-proxy релея (`/api/img?u=...`).
 * `proxyBase === ''` означает same-origin (`/api/img?u=...`), `proxyBase === null` отключает прокси.
 */
export function buildRelayImageProxyUrl(
  remoteUrl: string | undefined,
  proxyBase?: string | null,
): string | undefined {
  if (!isAllowedImageProxyUrl(remoteUrl)) return undefined;
  const resolvedBase = proxyBase === undefined ? resolveWebImageProxyBase() : proxyBase;
  if (resolvedBase === null) return undefined;
  const cleanBase = resolvedBase.replace(/\/+$/, '');
  return `${cleanBase}/api/img?u=${encodeURIComponent(remoteUrl)}`;
}
