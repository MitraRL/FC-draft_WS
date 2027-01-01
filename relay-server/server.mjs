import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import { Server as SocketIOServer } from 'socket.io';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 часов
const ROOM_CLEANUP_INTERVAL_MS = 10 * 60 * 1000; // раз в 10 минут
const PENDING_ACTION_TTL_MS = 30 * 1000; // 30 секунд буфера при кратком отвале хоста
const MAX_PENDING_ACTIONS = 64;
const MAX_HTTP_BUFFER_SIZE = 2 * 1024 * 1024; // 2 МБ
const IMAGE_PROXY_TIMEOUT_MS = 3500; // 3.5 секунды — быстрый таймаут с мгновенным серверным фолбэком
const MAX_IMAGE_PROXY_BYTES = 2 * 1024 * 1024; // 2 МБ
const MAX_IMAGE_PROXY_REDIRECTS = 2;
const IMAGE_PROXY_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 дней для горячего кэша
const IMAGE_PROXY_FALLBACK_TRANSIENT_TTL_MS = 5 * 60 * 1000; // 5 минут для фолбэка при сетевой ошибке
const IMAGE_PROXY_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const IMAGE_PROXY_TRANSIENT_CACHE_CONTROL = 'public, max-age=300';
const DEFAULT_MAX_IMAGE_CACHE_ITEMS = 2000; // В WebP ~15 КБ/портрет и ~2 КБ/иконка
const DEFAULT_MAX_IMAGE_CACHE_BYTES = 32 * 1024 * 1024; // ~32 МБ RAM LRU (бережно к RAM контейнера Amvera)
const DEFAULT_MAX_DISK_CACHE_BYTES = 300 * 1024 * 1024; // ~300 МБ постоянного кэша (/data/img-cache -> 15 000+ WebP карт)
const DISK_CACHE_PRUNE_EVERY_WRITES = 200;
const DISK_CACHE_PRUNE_MIN_INTERVAL_MS = 60 * 1000;
const MAX_CONCURRENT_SHARP = Math.max(1, Math.min(4, Number(process.env.SHARP_CONCURRENCY) || 2));
const DEFAULT_PREWARM_CONCURRENCY = 12;
const IMAGE_PROXY_USER_AGENT = 'FC27DraftImageProxy/1.0';
const PUBLIC_DYNAMIC_IMAGE_BASE_URL =
  'https://game-assets.fut.gg/cdn-cgi/image/quality=85,format=auto,width=300/2027/player-item/';

export const ALLOWED_IMAGE_PROXY_WIDTHS = new Set([64, 280, 400]);

let cachedSharpPromise = null;
async function loadDefaultSharp() {
  if (!cachedSharpPromise) {
    cachedSharpPromise = import('sharp')
      .then((mod) => {
        const fn = mod?.default ?? mod;
        if (typeof fn === 'function') {
          try {
            const conc = Number(process.env.SHARP_CONCURRENCY) || 2;
            fn.concurrency?.(Math.max(1, Math.min(4, conc)));
            fn.cache?.({ memory: 32, files: 0, items: 64 });
          } catch {
            // ignore sharp tuning errors
          }
          return fn;
        }
        return null;
      })
      .catch(() => null);
  }
  return cachedSharpPromise;
}

export function parseProxyImageWidth(rawWidth) {
  if (rawWidth === null || rawWidth === undefined || String(rawWidth).trim() === '') {
    return { ok: true, width: null };
  }
  const str = String(rawWidth).trim();
  if (!/^\d{2,3}$/.test(str)) {
    return { ok: false, status: 400, error: 'INVALID_WIDTH' };
  }
  const num = Number(str);
  if (!ALLOWED_IMAGE_PROXY_WIDTHS.has(num)) {
    return { ok: false, status: 400, error: 'INVALID_WIDTH' };
  }
  return { ok: true, width: num };
}

export function buildImageCacheKey(url, width) {
  return width ? `${url}#w=${width}:webp` : `${url}#orig:webp`;
}

function isSafeStaticSvgBuffer(buffer) {
  try {
    const text = buffer.toString('utf8');
    if (!/<svg[\s>]/i.test(text)) return false;
    // Блокируем любой активный контент в SVG ради исключения XSS на домене релея
    if (/<script\b|\bon[a-z]+\s*=|javascript\s*:|<foreignObject\b|<iframe\b|<object\b|<embed\b/i.test(text)) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Извлекает все уникальные цели прогрева изображений из компактного или полного снапшота комнаты:
 * - портреты карт текущего раунда, составов и Пандоры (`w=280` + серверный `fallbackUrl`);
 * - логотипы клубов, лиг и флаги наций (`w=64`).
 */
export function extractSnapshotImageTargets(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return [];
  const imageBaseUrl =
    typeof snapshot.imageBaseUrl === 'string' && snapshot.imageBaseUrl.trim()
      ? snapshot.imageBaseUrl.trim()
      : PUBLIC_DYNAMIC_IMAGE_BASE_URL;

  const cards = [];
  const collectCards = (list) => {
    if (!Array.isArray(list)) return;
    for (const c of list) {
      if (c && typeof c === 'object') cards.push(c);
    }
  };

  const draft = snapshot.draft && typeof snapshot.draft === 'object' ? snapshot.draft : null;
  if (draft) {
    if (Array.isArray(draft.rounds)) {
      for (const r of draft.rounds) {
        collectCards(r?.cards);
      }
    }
    for (const side of ['RED', 'BLUE']) {
      const player = draft.players?.[side];
      if (!player || typeof player !== 'object') continue;
      if (player.slots && typeof player.slots === 'object') {
        for (const c of Object.values(player.slots)) {
          if (c && typeof c === 'object') cards.push(c);
        }
      }
      if (player.pandoraCard && typeof player.pandoraCard === 'object') {
        cards.push(player.pandoraCard);
      }
      if (player.benchedCard && typeof player.benchedCard === 'object') {
        cards.push(player.benchedCard);
      }
    }
  }

  const seen = new Map();
  const addTarget = (url, width, fallbackUrl) => {
    if (!url || typeof url !== 'string') return;
    const valid = validateProxyImageUrl(url);
    if (!valid.ok) return;
    let validFb = null;
    if (fallbackUrl && typeof fallbackUrl === 'string' && fallbackUrl !== valid.url) {
      const fbCheck = validateProxyImageUrl(fallbackUrl);
      if (fbCheck.ok && fbCheck.url !== valid.url) {
        validFb = fbCheck.url;
      }
    }
    const key = buildImageCacheKey(valid.url, width);
    if (!seen.has(key)) {
      seen.set(key, { url: valid.url, width, fallbackUrl: validFb });
    }
  };

  const numericId = (val) => {
    if (val === undefined || val === null) return null;
    const s = String(val).trim();
    return /^\d{1,12}$/.test(s) && Number(s) > 0 ? s : null;
  };

  for (const card of cards) {
    const baseId = numericId(card.basePlayerId);
    const eaPortrait = baseId
      ? `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${baseId}.webp`
      : null;
    const futwizFace = baseId
      ? `https://cdn.futwiz.com/assets/img/fc27/faces/${baseId}.png`
      : null;
    const dynamicFromPath =
      typeof card.imgPath === 'string' && card.imgPath.trim()
        ? `${imageBaseUrl}${card.imgPath.trim()}`
        : null;
    const dynamicUrl =
      dynamicFromPath ||
      (typeof card.dynamicImageUrl === 'string' && /^https:\/\//i.test(card.dynamicImageUrl)
        ? card.dynamicImageUrl
        : null);
    const explicitImage =
      typeof card.imageUrl === 'string' && /^https:\/\//i.test(card.imageUrl)
        ? card.imageUrl
        : null;
    const explicitSource =
      typeof card.sourceImageUrl === 'string' && /^https:\/\//i.test(card.sourceImageUrl)
        ? card.sourceImageUrl
        : null;

    if (card.specialImageIsDynamic) {
      const primaryPortrait = dynamicUrl || explicitImage || explicitSource || eaPortrait;
      const fallbackPortrait = explicitSource || eaPortrait || futwizFace;
      addTarget(primaryPortrait, 280, fallbackPortrait);
    } else {
      const primaryPortrait = explicitImage || eaPortrait || dynamicUrl;
      const fallbackPortrait = dynamicUrl || explicitSource || futwizFace;
      addTarget(primaryPortrait, 280, fallbackPortrait);
    }

    // Эмблемы (w=64): нация, лига, клуб (для ICON/HERO клубный герб — локальный SVG)
    const nationId = numericId(card.futdbNationId) ?? numericId(card.nationId);
    const futwizNation = nationId
      ? `https://cdn.futwiz.com/assets/img/fc27/flags/${nationId}.png`
      : null;
    addTarget(card.nationImageUrl || futwizNation, 64, futwizNation);

    const isIconOrHero = card.cardType === 'ICON' || card.cardType === 'HERO';
    if (!isIconOrHero) {
      const clubId = numericId(card.futdbClubId) ?? numericId(card.clubId);
      const futwizClub = clubId
        ? `https://cdn.futwiz.com/assets/img/fc27/badges/${clubId}.png`
        : null;
      addTarget(card.clubImageUrl || futwizClub, 64, futwizClub);
    }

    const leagueId = numericId(card.futdbLeagueId) ?? numericId(card.leagueId);
    const futwizLeague = leagueId
      ? `https://cdn.futwiz.com/assets/img/fc27/leagues/${leagueId}.png`
      : null;
    addTarget(card.leagueImageUrl || futwizLeague, 64, futwizLeague);
  }

  return Array.from(seen.values());
}
const DEFAULT_DB_MANIFEST_TTL_MS = 15 * 60 * 1000; // 15 минут TTL кэша манифеста БД
const DEFAULT_DB_UPSTREAM_TIMEOUT_MS = 20 * 1000; // 20 секунд таймаут на GitHub Releases
const MAX_DB_BUNDLE_BYTES = 16 * 1024 * 1024; // 16 МБ верхний предел безопасности
const DEFAULT_DB_UPSTREAM_MANIFEST_URL =
  process.env.DB_UPSTREAM_MANIFEST_URL ||
  'https://github.com/MitraRL/FC-draft_WS/releases/download/db-latest/db-manifest.json';
const DEFAULT_DB_UPSTREAM_BUNDLE_URL =
  process.env.DB_UPSTREAM_BUNDLE_URL ||
  'https://github.com/MitraRL/FC-draft_WS/releases/download/db-latest/db-bundle.json.gz';

function resolveDefaultDbCacheDir() {
  const envDir = typeof process.env.DB_CACHE_DIR === 'string' ? process.env.DB_CACHE_DIR.trim() : '';
  if (envDir) return path.resolve(envDir);
  if (process.platform !== 'win32') {
    try {
      fs.accessSync('/data', fs.constants.W_OK);
      return '/data/db-cache';
    } catch {
      // /data недоступна — используем локальную папку .cache/db-cache
    }
  }
  return path.join(__dirname, '.cache', 'db-cache');
}

function isValidDbManifestObject(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
  if (typeof obj.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(obj.sha256)) return false;
  if (typeof obj.updatedAt !== 'string' || !obj.updatedAt.trim()) return false;
  if (typeof obj.cardsCount !== 'number' || !Number.isFinite(obj.cardsCount) || obj.cardsCount <= 0) {
    return false;
  }
  return true;
}

function formatDbManifestEtag(sha256) {
  return `"db-${String(sha256).toLowerCase().slice(0, 32)}"`;
}

function resolveDefaultImageCacheDir() {
  const envDir = typeof process.env.IMAGE_CACHE_DIR === 'string' ? process.env.IMAGE_CACHE_DIR.trim() : '';
  if (envDir) return path.resolve(envDir);
  if (process.platform !== 'win32') {
    try {
      fs.accessSync('/data', fs.constants.W_OK);
      return '/data/img-cache';
    } catch {
      // /data недоступна — используем локальную папку .cache/img-cache
    }
  }
  return path.join(__dirname, '.cache', 'img-cache');
}

function hashImageCacheKey(urlKey) {
  return crypto.createHash('sha256').update(urlKey).digest('hex');
}

function computeImageEtag(buffer) {
  const digest = crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 24);
  return `"${digest}"`;
}

function matchesIfNoneMatch(headerVal, etag) {
  if (typeof headerVal !== 'string' || !headerVal.trim() || !etag) return false;
  const trimmed = headerVal.trim();
  if (trimmed === '*') return true;
  const normalize = (tag) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return trimmed.split(',').some((part) => normalize(part) === target);
}

/**
 * Строгий белый список CDN-хостов футбольных изображений (портреты, эмблемы клубов, флаги, лиги).
 * Синхронизирован с `shared/imageProxy.ts`.
 */
export const ALLOWED_IMAGE_PROXY_HOSTS = new Set([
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

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return true;
  }
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
  if (a === 169 && b === 254) return true; // Link-local / cloud metadata 169.254.0.0/16
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 198 && (b === 18 || b === 19)) return true; // Benchmark 198.18.0.0/15
  if (a === 198 && b === 51 && c === 100) return true;
  if (a === 203 && b === 0 && c === 113) return true;
  if (a >= 224) return true; // Multicast & reserved
  return false;
}

export function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string') return true;
  const cleaned = rawIp.trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
  const ipVersion = net.isIP(cleaned);
  if (ipVersion === 4) {
    return isPrivateOrReservedIpv4(cleaned);
  }
  if (ipVersion === 6) {
    if (cleaned === '::' || cleaned === '::1') return true;
    const mappedDotted = cleaned.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mappedDotted) {
      return isPrivateOrReservedIpv4(mappedDotted[1]);
    }
    const mappedHex = cleaned.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      const ipv4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateOrReservedIpv4(ipv4);
    }
    const firstHextet = cleaned.split(':')[0] || '';
    const firstNum = parseInt(firstHextet, 16);
    if (Number.isFinite(firstNum)) {
      if ((firstNum & 0xfe00) === 0xfc00) return true; // Unique local fc00::/7
      if ((firstNum & 0xffc0) === 0xfe80) return true; // Link-local fe80::/10
      if ((firstNum & 0xff00) === 0xff00) return true; // Multicast ff00::/8
    }
    return false;
  }
  return true;
}

export function validateProxyImageUrl(rawUrl) {
  if (typeof rawUrl !== 'string') {
    return { ok: false, status: 400, error: 'MISSING_URL' };
  }
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 2048) {
    return { ok: false, status: 400, error: 'INVALID_URL' };
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, status: 400, error: 'INVALID_URL' };
  }
  if (parsed.protocol !== 'https:') {
    return { ok: false, status: 403, error: 'FORBIDDEN_PROTOCOL' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, status: 403, error: 'FORBIDDEN_CREDENTIALS' };
  }
  if (parsed.port && parsed.port !== '443') {
    return { ok: false, status: 403, error: 'FORBIDDEN_PORT' };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host || net.isIP(host) !== 0) {
    return { ok: false, status: 403, error: 'FORBIDDEN_HOST' };
  }
  if (!ALLOWED_IMAGE_PROXY_HOSTS.has(host)) {
    return { ok: false, status: 403, error: 'FORBIDDEN_HOST' };
  }
  return { ok: true, url: parsed.href, hostname: host };
}

function isAllowedImageContentType(rawContentType) {
  if (typeof rawContentType !== 'string') return null;
  const mime = rawContentType.split(';')[0].trim().toLowerCase();
  if (!mime.startsWith('image/')) return null;
  return mime;
}

async function readResponseBufferWithLimit(response, maxBytes) {
  const declaredLen = Number(response.headers?.get?.('content-length') ?? NaN);
  if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
    try {
      await response.body?.cancel?.();
    } catch {
      // ignore cancel errors
    }
    return { ok: false, status: 413, error: 'IMAGE_TOO_LARGE' };
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        total += value.byteLength;
        if (total > maxBytes) {
          try {
            await reader.cancel();
          } catch {
            // ignore cancel errors
          }
          return { ok: false, status: 413, error: 'IMAGE_TOO_LARGE' };
        }
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      }
    } finally {
      try {
        reader.releaseLock();
      } catch {
        // ignore release errors
      }
    }
    const buffer = Buffer.concat(chunks, total);
    if (buffer.length === 0) {
      return { ok: false, status: 502, error: 'EMPTY_IMAGE' };
    }
    return { ok: true, buffer };
  }

  const rawBuf = Buffer.from(await response.arrayBuffer());
  if (rawBuf.length === 0) {
    return { ok: false, status: 502, error: 'EMPTY_IMAGE' };
  }
  if (rawBuf.length > maxBytes) {
    return { ok: false, status: 413, error: 'IMAGE_TOO_LARGE' };
  }
  return { ok: true, buffer: rawBuf };
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

function normalizeRoomCode(raw) {
  return String(raw ?? '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '').slice(0, 32);
}

function readPublicBuildId(publicDir) {
  try {
    const versionPath = path.join(publicDir, 'version.json');
    if (fs.existsSync(versionPath)) {
      const parsed = JSON.parse(fs.readFileSync(versionPath, 'utf8'));
      if (parsed && typeof parsed.buildId === 'string' && parsed.buildId.trim()) {
        return parsed.buildId.trim();
      }
    }
  } catch {
    // ignore invalid version.json
  }
  return String(process.env.BUILD_ID ?? 'dev').trim() || 'dev';
}

function summarizeRoomPresence(room) {
  let playerOnline = false;
  let playerName = null;
  let spectatorCount = 0;

  for (const client of room.clients.values()) {
    if (client.role === 'player') {
      playerOnline = true;
      if (client.name) {
        playerName = client.name;
      }
    } else if (client.role === 'spectator') {
      spectatorCount += 1;
    }
  }

  return {
    hostOnline: Boolean(room.hostSocketId),
    playerOnline,
    playerName,
    spectatorCount,
  };
}

function pruneExpiredPendingActions(room, now = Date.now()) {
  if (!room.pendingActions.length) return;
  room.pendingActions = room.pendingActions.filter((entry) => now - entry.receivedAt <= PENDING_ACTION_TTL_MS);
}

function resolveStaticFilePath(publicDir, rawPathname) {
  let decodedPath = '/';
  try {
    decodedPath = decodeURIComponent(rawPathname || '/');
  } catch {
    return null;
  }
  const cleanRel = decodedPath.replace(/^\/+/, '').replace(/\\/g, '/');
  const rootResolved = path.resolve(publicDir);
  const candidate = path.resolve(rootResolved, cleanRel || 'index.html');
  if (candidate !== rootResolved && !candidate.startsWith(rootResolved + path.sep)) {
    return null;
  }
  return candidate;
}

function applyCacheHeaders(res, relUrlPath) {
  const normalized = String(relUrlPath || '/').replace(/^\/+/, '');
  if (!normalized || normalized === 'index.html' || normalized === 'version.json' || normalized === 'sw.js') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    return;
  }
  if (normalized.startsWith('assets/') || normalized.startsWith('shells/')) {
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return;
  }
  res.setHeader('Cache-Control', 'public, max-age=3600');
}

function sendFileResponse(res, filePath, relUrlPath, method) {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    const ext = path.extname(filePath).toLowerCase();
    res.statusCode = 200;
    res.setHeader('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.setHeader('Content-Length', String(stat.size));
    applyCacheHeaders(res, relUrlPath);
    if (method === 'HEAD') {
      res.end();
      return true;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Internal Server Error');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
    return true;
  } catch {
    return false;
  }
}

/**
 * Создаёт и настраивает изолированный релей-сервер EA FC 27 Fantasy Draft (HTTP + Socket.IO).
 */
export function createRelayServer(options = {}) {
  const publicDir = path.resolve(options.publicDir ?? path.join(__dirname, 'public'));
  const roomTtlMs = typeof options.roomTtlMs === 'number' ? options.roomTtlMs : ROOM_TTL_MS;
  const maxImageCacheItems =
    typeof options.maxImageCacheItems === 'number' && options.maxImageCacheItems > 0
      ? Math.floor(options.maxImageCacheItems)
      : DEFAULT_MAX_IMAGE_CACHE_ITEMS;
  const maxImageCacheBytes =
    typeof options.maxImageCacheBytes === 'number' && options.maxImageCacheBytes > 0
      ? Math.floor(options.maxImageCacheBytes)
      : DEFAULT_MAX_IMAGE_CACHE_BYTES;
  const maxDiskCacheBytes =
    typeof options.maxDiskCacheBytes === 'number' && options.maxDiskCacheBytes > 0
      ? Math.floor(options.maxDiskCacheBytes)
      : DEFAULT_MAX_DISK_CACHE_BYTES;
  const imageCacheDir =
    options.imageCacheDir === null
      ? null
      : typeof options.imageCacheDir === 'string' && options.imageCacheDir.trim()
        ? path.resolve(options.imageCacheDir.trim())
        : resolveDefaultImageCacheDir();
  const imageProxyTimeoutMs =
    typeof options.imageProxyTimeoutMs === 'number' && options.imageProxyTimeoutMs > 0
      ? Math.floor(options.imageProxyTimeoutMs)
      : IMAGE_PROXY_TIMEOUT_MS;
  const imageProxyFetch =
    typeof options.imageProxyFetch === 'function' ? options.imageProxyFetch : globalThis.fetch;
  const imageProxyDnsLookup =
    typeof options.imageProxyDnsLookup === 'function'
      ? options.imageProxyDnsLookup
      : (hostname) => dns.lookup(hostname, { all: true });
  const prewarmConcurrency =
    typeof options.prewarmConcurrency === 'number' && options.prewarmConcurrency > 0
      ? Math.min(24, Math.floor(options.prewarmConcurrency))
      : DEFAULT_PREWARM_CONCURRENCY;
  const enableSnapshotPrewarm = options.enableSnapshotPrewarm !== false;
  const disableSharp = Boolean(options.disableSharp);
  const customSharpImpl = typeof options.sharpImpl === 'function' ? options.sharpImpl : null;
  let isServerClosed = false;

  const resolveSharp = async () => {
    if (disableSharp) return null;
    if (customSharpImpl) return customSharpImpl;
    return loadDefaultSharp();
  };

  // Настройки быстрого кэш-зеркала базы карточек (GitHub Release db-latest -> /data/db-cache)
  const dbCacheDir =
    options.dbCacheDir === null
      ? null
      : typeof options.dbCacheDir === 'string' && options.dbCacheDir.trim()
        ? path.resolve(options.dbCacheDir.trim())
        : resolveDefaultDbCacheDir();
  const dbManifestTtlMs =
    typeof options.dbManifestTtlMs === 'number' && options.dbManifestTtlMs >= 0
      ? Math.floor(options.dbManifestTtlMs)
      : DEFAULT_DB_MANIFEST_TTL_MS;
  const dbUpstreamManifestUrl =
    typeof options.dbUpstreamManifestUrl === 'string' && options.dbUpstreamManifestUrl.trim()
      ? options.dbUpstreamManifestUrl.trim()
      : DEFAULT_DB_UPSTREAM_MANIFEST_URL;
  const dbUpstreamBundleUrl =
    typeof options.dbUpstreamBundleUrl === 'string' && options.dbUpstreamBundleUrl.trim()
      ? options.dbUpstreamBundleUrl.trim()
      : DEFAULT_DB_UPSTREAM_BUNDLE_URL;
  const dbUpstreamTimeoutMs =
    typeof options.dbUpstreamTimeoutMs === 'number' && options.dbUpstreamTimeoutMs > 0
      ? Math.floor(options.dbUpstreamTimeoutMs)
      : DEFAULT_DB_UPSTREAM_TIMEOUT_MS;
  const dbFetch = typeof options.dbFetch === 'function' ? options.dbFetch : globalThis.fetch;

  const startedAtMs = Date.now();
  const rooms = new Map();
  const imageCache = new Map();
  let imageCacheBytes = 0;
  let diskCacheEnabled = Boolean(imageCacheDir);
  let diskCacheWritesSincePrune = 0;
  let lastDiskCachePruneMs = 0;
  let isDiskCachePruning = false;
  let activeSharpJobs = 0;
  const sharpWaitQueue = [];
  const inFlightImages = new Map();

  const runWithSharpSlot = async (fn) => {
    if (activeSharpJobs >= MAX_CONCURRENT_SHARP) {
      await new Promise((resolve) => {
        sharpWaitQueue.push(resolve);
      });
    }
    activeSharpJobs += 1;
    try {
      return await fn();
    } finally {
      activeSharpJobs = Math.max(0, activeSharpJobs - 1);
      const next = sharpWaitQueue.shift();
      if (next) next();
    }
  };

  let dbDiskCacheEnabled = Boolean(dbCacheDir);
  if (dbDiskCacheEnabled && dbCacheDir) {
    try {
      fs.mkdirSync(dbCacheDir, { recursive: true });
      fs.accessSync(dbCacheDir, fs.constants.W_OK | fs.constants.R_OK);
    } catch {
      dbDiskCacheEnabled = false;
    }
  }

  let cachedDbManifest = null;
  let cachedDbBundleMem = null; // { sha256, buffer } — резерв, если дисковый кэш отключён
  let inFlightDbManifest = null;
  let inFlightDbBundle = null;

  const dbManifestFilePath = dbCacheDir ? path.join(dbCacheDir, 'db-manifest.json') : null;
  const dbManifestMetaPath = dbCacheDir ? path.join(dbCacheDir, 'db-manifest.meta.json') : null;
  const dbBundleFilePath = dbCacheDir ? path.join(dbCacheDir, 'db-bundle.json.gz') : null;
  const dbBundleMetaPath = dbCacheDir ? path.join(dbCacheDir, 'db-bundle.meta.json') : null;

  // Гидрация кэша манифеста с диска при старте сервера (чтобы пережить рестарт контейнера)
  if (dbDiskCacheEnabled && dbManifestFilePath && fs.existsSync(dbManifestFilePath)) {
    try {
      const rawJson = fs.readFileSync(dbManifestFilePath, 'utf8');
      const parsed = JSON.parse(rawJson);
      if (isValidDbManifestObject(parsed)) {
        let fetchedAt = 0;
        if (dbManifestMetaPath && fs.existsSync(dbManifestMetaPath)) {
          try {
            const meta = JSON.parse(fs.readFileSync(dbManifestMetaPath, 'utf8'));
            if (typeof meta?.fetchedAt === 'number' && Number.isFinite(meta.fetchedAt)) {
              fetchedAt = meta.fetchedAt;
            }
          } catch {
            // ignore meta read errors
          }
        }
        cachedDbManifest = {
          manifest: parsed,
          rawJson,
          etag: formatDbManifestEtag(parsed.sha256),
          fetchedAt,
        };
      }
    } catch {
      // ignore corrupted startup cache
    }
  }

  const writeAtomicFile = (targetPath, content) => {
    const tmpPath = `${targetPath}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.writeFileSync(tmpPath, content);
      fs.renameSync(tmpPath, targetPath);
      return true;
    } catch {
      try {
        fs.rmSync(tmpPath, { force: true });
      } catch {
        // ignore
      }
      return false;
    }
  };

  const fetchDbUpstreamWithTimeout = async (url, acceptHeader) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), dbUpstreamTimeoutMs);
    try {
      return await dbFetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal,
        headers: {
          'User-Agent': 'FC27DraftRelay/1.0',
          Accept: acceptHeader,
        },
      });
    } finally {
      clearTimeout(timer);
    }
  };

  const resolveDbManifest = async () => {
    const now = Date.now();
    if (cachedDbManifest && now - cachedDbManifest.fetchedAt < dbManifestTtlMs) {
      return { ok: true, entry: cachedDbManifest, cacheState: 'HIT' };
    }

    if (inFlightDbManifest) {
      return inFlightDbManifest;
    }

    inFlightDbManifest = (async () => {
      try {
        const resp = await fetchDbUpstreamWithTimeout(dbUpstreamManifestUrl, 'application/json');
        if (!resp.ok) {
          if (cachedDbManifest) {
            return { ok: true, entry: cachedDbManifest, cacheState: 'STALE' };
          }
          return {
            ok: false,
            status: resp.status === 404 ? 404 : 502,
            error: `DB_MANIFEST_UPSTREAM_${resp.status}`,
          };
        }
        const rawText = await resp.text();
        let parsed;
        try {
          parsed = JSON.parse(rawText);
        } catch {
          if (cachedDbManifest) {
            return { ok: true, entry: cachedDbManifest, cacheState: 'STALE' };
          }
          return { ok: false, status: 502, error: 'DB_MANIFEST_INVALID_JSON' };
        }
        if (!isValidDbManifestObject(parsed)) {
          if (cachedDbManifest) {
            return { ok: true, entry: cachedDbManifest, cacheState: 'STALE' };
          }
          return { ok: false, status: 502, error: 'DB_MANIFEST_INVALID_SCHEMA' };
        }
        const normalizedRaw = JSON.stringify(parsed, null, 2);
        const entry = {
          manifest: parsed,
          rawJson: normalizedRaw,
          etag: formatDbManifestEtag(parsed.sha256),
          fetchedAt: Date.now(),
        };
        cachedDbManifest = entry;
        if (dbDiskCacheEnabled && dbManifestFilePath && dbManifestMetaPath) {
          writeAtomicFile(dbManifestFilePath, normalizedRaw);
          writeAtomicFile(
            dbManifestMetaPath,
            JSON.stringify({ fetchedAt: entry.fetchedAt, sha256: parsed.sha256 }),
          );
        }
        return { ok: true, entry, cacheState: 'MISS' };
      } catch {
        if (cachedDbManifest) {
          return { ok: true, entry: cachedDbManifest, cacheState: 'STALE' };
        }
        return { ok: false, status: 502, error: 'DB_MANIFEST_FETCH_FAILED' };
      }
    })().finally(() => {
      inFlightDbManifest = null;
    });

    return inFlightDbManifest;
  };

  const readCachedDbBundleOnDisk = (expectedSha256) => {
    if (!dbDiskCacheEnabled || !dbBundleFilePath || !dbBundleMetaPath) return null;
    try {
      if (!fs.existsSync(dbBundleFilePath) || !fs.existsSync(dbBundleMetaPath)) return null;
      const meta = JSON.parse(fs.readFileSync(dbBundleMetaPath, 'utf8'));
      if (String(meta?.sha256 || '').toLowerCase() !== expectedSha256) return null;
      const stat = fs.statSync(dbBundleFilePath);
      if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_DB_BUNDLE_BYTES) return null;
      return { filePath: dbBundleFilePath, size: stat.size, sha256: expectedSha256 };
    } catch {
      return null;
    }
  };

  const ensureDbBundleCached = async (manifestEntry) => {
    const expectedSha = String(manifestEntry.manifest.sha256).toLowerCase();

    const onDisk = readCachedDbBundleOnDisk(expectedSha);
    if (onDisk) {
      return { ok: true, ...onDisk, cacheState: 'HIT' };
    }
    if (!dbDiskCacheEnabled && cachedDbBundleMem && cachedDbBundleMem.sha256 === expectedSha) {
      return {
        ok: true,
        buffer: cachedDbBundleMem.buffer,
        size: cachedDbBundleMem.buffer.length,
        sha256: expectedSha,
        cacheState: 'HIT',
      };
    }

    if (inFlightDbBundle && inFlightDbBundle.sha256 === expectedSha) {
      return inFlightDbBundle.promise;
    }

    const promise = (async () => {
      try {
        const resp = await fetchDbUpstreamWithTimeout(
          dbUpstreamBundleUrl,
          'application/gzip, application/octet-stream, */*',
        );
        if (!resp.ok) {
          return {
            ok: false,
            status: resp.status === 404 ? 404 : 502,
            error: `DB_BUNDLE_UPSTREAM_${resp.status}`,
          };
        }
        const arrBuf = await resp.arrayBuffer();
        const buffer = Buffer.from(arrBuf);
        if (buffer.length === 0 || buffer.length > MAX_DB_BUNDLE_BYTES) {
          return { ok: false, status: 502, error: 'DB_BUNDLE_INVALID_SIZE' };
        }
        const actualSha = crypto.createHash('sha256').update(buffer).digest('hex').toLowerCase();
        if (actualSha !== expectedSha) {
          return { ok: false, status: 502, error: 'DB_BUNDLE_SHA256_MISMATCH' };
        }
        if (dbDiskCacheEnabled && dbBundleFilePath && dbBundleMetaPath) {
          const wroteBundle = writeAtomicFile(dbBundleFilePath, buffer);
          const wroteMeta = writeAtomicFile(
            dbBundleMetaPath,
            JSON.stringify({
              sha256: actualSha,
              version: manifestEntry.manifest.version,
              updatedAt: manifestEntry.manifest.updatedAt,
              gzipBytes: buffer.length,
              savedAt: Date.now(),
            }),
          );
          if (wroteBundle && wroteMeta) {
            return {
              ok: true,
              filePath: dbBundleFilePath,
              size: buffer.length,
              sha256: actualSha,
              cacheState: 'MISS',
            };
          }
        }
        cachedDbBundleMem = { sha256: actualSha, buffer };
        return {
          ok: true,
          buffer,
          size: buffer.length,
          sha256: actualSha,
          cacheState: 'MISS',
        };
      } catch {
        return { ok: false, status: 502, error: 'DB_BUNDLE_FETCH_FAILED' };
      }
    })().finally(() => {
      if (inFlightDbBundle && inFlightDbBundle.sha256 === expectedSha) {
        inFlightDbBundle = null;
      }
    });

    inFlightDbBundle = { sha256: expectedSha, promise };
    return promise;
  };

  const applyDbCorsHeaders = (res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-None-Match');
    res.setHeader('Access-Control-Expose-Headers', 'ETag, X-Db-Cache, X-Db-Sha256');
  };

  const handleDbManifestRequest = async (req, res, method) => {
    applyDbCorsHeaders(res);
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Method Not Allowed');
      return;
    }

    const result = await resolveDbManifest();
    if (res.writableEnded) return;
    if (!result.ok) {
      res.statusCode = result.status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(method === 'HEAD' ? undefined : JSON.stringify({ ok: false, error: result.error }));
      return;
    }

    const { entry, cacheState } = result;
    res.setHeader('ETag', entry.etag);
    res.setHeader('X-Db-Cache', cacheState);
    res.setHeader('X-Db-Sha256', entry.manifest.sha256);
    res.setHeader('Cache-Control', 'public, max-age=300');

    if (matchesIfNoneMatch(req.headers['if-none-match'], entry.etag)) {
      res.statusCode = 304;
      res.end();
      return;
    }

    const body = Buffer.from(entry.rawJson, 'utf8');
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Length', String(body.length));
    res.end(method === 'HEAD' ? undefined : body);
  };

  const handleDbBundleRequest = async (req, res, method) => {
    applyDbCorsHeaders(res);
    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Method Not Allowed');
      return;
    }

    const manifestRes = await resolveDbManifest();
    if (res.writableEnded) return;
    if (!manifestRes.ok) {
      res.statusCode = manifestRes.status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        method === 'HEAD' ? undefined : JSON.stringify({ ok: false, error: manifestRes.error }),
      );
      return;
    }

    const { entry } = manifestRes;
    if (matchesIfNoneMatch(req.headers['if-none-match'], entry.etag)) {
      res.statusCode = 304;
      res.setHeader('ETag', entry.etag);
      res.setHeader('X-Db-Cache', 'NOT_MODIFIED');
      res.setHeader('X-Db-Sha256', entry.manifest.sha256);
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.end();
      return;
    }

    const bundleRes = await ensureDbBundleCached(entry);
    if (res.writableEnded) return;
    if (!bundleRes.ok) {
      res.statusCode = bundleRes.status;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        method === 'HEAD' ? undefined : JSON.stringify({ ok: false, error: bundleRes.error }),
      );
      return;
    }

    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', 'inline; filename="db-bundle.json.gz"');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.setHeader('ETag', entry.etag);
    res.setHeader('X-Db-Cache', bundleRes.cacheState);
    res.setHeader('X-Db-Sha256', bundleRes.sha256);
    res.setHeader('Content-Length', String(bundleRes.size));

    if (method === 'HEAD') {
      res.end();
      return;
    }

    if (bundleRes.filePath) {
      const stream = fs.createReadStream(bundleRes.filePath);
      stream.on('error', () => {
        if (!res.headersSent) {
          res.statusCode = 500;
          res.end('Internal Server Error');
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
      return;
    }

    res.end(bundleRes.buffer);
  };

  if (diskCacheEnabled && imageCacheDir) {
    try {
      fs.mkdirSync(imageCacheDir, { recursive: true });
      fs.accessSync(imageCacheDir, fs.constants.W_OK | fs.constants.R_OK);
    } catch {
      diskCacheEnabled = false;
    }
  }

  const getCachedImage = (urlKey) => {
    const entry = imageCache.get(urlKey);
    if (!entry) return null;
    const ttlMs = typeof entry.ttlMs === 'number' && entry.ttlMs > 0 ? entry.ttlMs : IMAGE_PROXY_CACHE_TTL_MS;
    if (Date.now() - entry.cachedAt > ttlMs) {
      imageCache.delete(urlKey);
      imageCacheBytes = Math.max(0, imageCacheBytes - entry.buffer.length);
      return null;
    }
    // Обновляем позицию в LRU (перемещаем в конец Map)
    imageCache.delete(urlKey);
    imageCache.set(urlKey, entry);
    return entry;
  };

  const putCachedImage = (
    urlKey,
    contentType,
    buffer,
    etag = computeImageEtag(buffer),
    metaOpts = {},
  ) => {
    const ttlMs =
      typeof metaOpts.ttlMs === 'number' && metaOpts.ttlMs > 0
        ? metaOpts.ttlMs
        : IMAGE_PROXY_CACHE_TTL_MS;
    const source = metaOpts.source === 'fallback' ? 'fallback' : 'primary';
    const entry = { contentType, buffer, etag, cachedAt: Date.now(), ttlMs, source };
    if (buffer.length > maxImageCacheBytes) return entry;
    const prev = imageCache.get(urlKey);
    if (prev) {
      imageCache.delete(urlKey);
      imageCacheBytes = Math.max(0, imageCacheBytes - prev.buffer.length);
    }
    imageCache.set(urlKey, entry);
    imageCacheBytes += buffer.length;
    while (imageCache.size > maxImageCacheItems || imageCacheBytes > maxImageCacheBytes) {
      const oldestKey = imageCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = imageCache.get(oldestKey);
      imageCache.delete(oldestKey);
      if (oldest) {
        imageCacheBytes = Math.max(0, imageCacheBytes - oldest.buffer.length);
      }
    }
    return entry;
  };

  const hasValidDiskCachedImage = async (urlKey) => {
    if (!diskCacheEnabled || !imageCacheDir) return false;
    const hash = hashImageCacheKey(urlKey);
    const binPath = path.join(imageCacheDir, `${hash}.bin`);
    const metaPath = path.join(imageCacheDir, `${hash}.json`);
    try {
      const [metaRaw] = await Promise.all([
        fs.promises.readFile(metaPath, 'utf8'),
        fs.promises.access(binPath, fs.constants.R_OK),
      ]);
      const meta = JSON.parse(metaRaw);
      const ttlMs = typeof meta?.ttlMs === 'number' && meta.ttlMs > 0 ? meta.ttlMs : IMAGE_PROXY_CACHE_TTL_MS;
      const savedAt = typeof meta?.savedAt === 'number' ? meta.savedAt : 0;
      if (savedAt > 0 && Date.now() - savedAt > ttlMs) return false;
      return true;
    } catch {
      return false;
    }
  };

  const readDiskCachedImage = async (urlKey) => {
    if (!diskCacheEnabled || !imageCacheDir) return null;
    const hash = hashImageCacheKey(urlKey);
    const binPath = path.join(imageCacheDir, `${hash}.bin`);
    const metaPath = path.join(imageCacheDir, `${hash}.json`);
    try {
      const [metaRaw, buffer] = await Promise.all([
        fs.promises.readFile(metaPath, 'utf8'),
        fs.promises.readFile(binPath),
      ]);
      const meta = JSON.parse(metaRaw);
      const contentType = isAllowedImageContentType(meta?.contentType);
      if (!contentType) return null;
      const ttlMs = typeof meta?.ttlMs === 'number' && meta.ttlMs > 0 ? meta.ttlMs : IMAGE_PROXY_CACHE_TTL_MS;
      const savedAt = typeof meta?.savedAt === 'number' ? meta.savedAt : 0;
      if (savedAt > 0 && Date.now() - savedAt > ttlMs) {
        return null;
      }
      if (!buffer || buffer.length === 0 || buffer.length > MAX_IMAGE_PROXY_BYTES) return null;
      const etag = typeof meta.etag === 'string' && meta.etag ? meta.etag : computeImageEtag(buffer);
      const source = meta?.source === 'fallback' ? 'fallback' : 'primary';
      return { contentType, buffer, etag, ttlMs, source };
    } catch {
      return null;
    }
  };

  const pruneDiskCacheIfNeeded = async () => {
    if (!diskCacheEnabled || !imageCacheDir || isDiskCachePruning || isServerClosed) return;
    isDiskCachePruning = true;
    lastDiskCachePruneMs = Date.now();
    try {
      const entries = await fs.promises.readdir(imageCacheDir, { withFileTypes: true });
      const binFiles = [];
      let totalBytes = 0;
      // Выполняем stat асинхронно маленькими пачками, чтобы никогда не блокировать event loop / /health на сетевом PVC
      const STAT_BATCH = 32;
      const onlyBins = entries.filter((d) => d.isFile() && d.name.endsWith('.bin'));
      for (let i = 0; i < onlyBins.length; i += STAT_BATCH) {
        if (isServerClosed) return;
        const slice = onlyBins.slice(i, i + STAT_BATCH);
        const stats = await Promise.all(
          slice.map(async (d) => {
            const fullPath = path.join(imageCacheDir, d.name);
            try {
              const st = await fs.promises.stat(fullPath);
              return { name: d.name, fullPath, size: st.size, mtimeMs: st.mtimeMs };
            } catch {
              return null;
            }
          }),
        );
        for (const item of stats) {
          if (!item) continue;
          totalBytes += item.size;
          binFiles.push(item);
        }
      }
      if (totalBytes <= maxDiskCacheBytes) return;
      const targetBytes = Math.floor(maxDiskCacheBytes * 0.85);
      binFiles.sort((a, b) => a.mtimeMs - b.mtimeMs);
      for (const file of binFiles) {
        if (totalBytes <= targetBytes || isServerClosed) break;
        const metaPath = file.fullPath.replace(/\.bin$/, '.json');
        try {
          await Promise.all([
            fs.promises.rm(file.fullPath, { force: true }),
            fs.promises.rm(metaPath, { force: true }),
          ]);
          totalBytes -= file.size;
        } catch {
          // ignore cleanup errors
        }
      }
    } catch {
      // ignore directory errors
    } finally {
      isDiskCachePruning = false;
    }
  };

  const writeDiskCachedImage = async (urlKey, contentType, buffer, etag, metaOpts = {}) => {
    if (!diskCacheEnabled || !imageCacheDir) return;
    if (!buffer || buffer.length === 0 || buffer.length > maxDiskCacheBytes) return;
    const ttlMs =
      typeof metaOpts.ttlMs === 'number' && metaOpts.ttlMs > 0
        ? metaOpts.ttlMs
        : IMAGE_PROXY_CACHE_TTL_MS;
    const source = metaOpts.source === 'fallback' ? 'fallback' : 'primary';
    const hash = hashImageCacheKey(urlKey);
    const binPath = path.join(imageCacheDir, `${hash}.bin`);
    const metaPath = path.join(imageCacheDir, `${hash}.json`);
    const suffix = `${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
    const tmpBin = `${binPath}.tmp-${suffix}`;
    const tmpMeta = `${metaPath}.tmp-${suffix}`;
    try {
      await Promise.all([
        fs.promises.writeFile(tmpBin, buffer),
        fs.promises.writeFile(
          tmpMeta,
          JSON.stringify({ contentType, etag, size: buffer.length, savedAt: Date.now(), ttlMs, source }),
          'utf8',
        ),
      ]);
      await Promise.all([
        fs.promises.rename(tmpBin, binPath),
        fs.promises.rename(tmpMeta, metaPath),
      ]);
      diskCacheWritesSincePrune += 1;
      const nowMs = Date.now();
      const shouldPrune =
        !isDiskCachePruning &&
        ((diskCacheWritesSincePrune >= DISK_CACHE_PRUNE_EVERY_WRITES &&
          nowMs - lastDiskCachePruneMs >= DISK_CACHE_PRUNE_MIN_INTERVAL_MS) ||
          buffer.length * 2 > maxDiskCacheBytes);
      if (shouldPrune) {
        diskCacheWritesSincePrune = 0;
        setImmediate(() => {
          void pruneDiskCacheIfNeeded();
        });
      }
    } catch {
      try {
        await Promise.all([
          fs.promises.rm(tmpBin, { force: true }),
          fs.promises.rm(tmpMeta, { force: true }),
        ]);
      } catch {
        // ignore
      }
    }
  };

  const optimizeProxiedImageBuffer = async (buffer, contentType, targetWidth) => {
    if (contentType === 'image/svg+xml') {
      return { contentType, buffer };
    }
    // Если ресайз не запрошен и исходник уже WebP — отдаём как есть (без лишней перекодировки)
    if (!targetWidth && contentType === 'image/webp') {
      return { contentType, buffer };
    }
    const sharpFn = await resolveSharp();
    if (!sharpFn) {
      return { contentType, buffer };
    }
    return runWithSharpSlot(async () => {
      try {
        let pipeline = sharpFn(buffer, { failOn: 'none', limitInputPixels: 25_000_000 });
        if (targetWidth) {
          pipeline = pipeline.resize({
            width: targetWidth,
            withoutEnlargement: true,
            fit: 'inside',
          });
        }
        const webpOptions =
          targetWidth === 64
            ? { quality: 82, alphaQuality: 92, effort: 4 }
            : targetWidth === 280
              ? { quality: 80, alphaQuality: 90, effort: 4 }
              : { quality: 82, alphaQuality: 92, effort: 4 };
        const converted = await pipeline.webp(webpOptions).toBuffer();
        if (converted && converted.length > 0) {
          return { contentType: 'image/webp', buffer: converted };
        }
      } catch {
        // Мягкий фолбэк на исходный буфер при ошибке декодирования sharp
      }
      return { contentType, buffer };
    });
  };

  const verifyPublicDns = async (hostname) => {
    try {
      const records = await imageProxyDnsLookup(hostname);
      const list = Array.isArray(records) ? records : records ? [records] : [];
      if (list.length === 0) {
        return { ok: false, status: 502, error: 'DNS_EMPTY' };
      }
      for (const rec of list) {
        const addr = typeof rec === 'string' ? rec : rec?.address;
        if (isPrivateOrReservedIp(addr)) {
          return { ok: false, status: 403, error: 'FORBIDDEN_PRIVATE_IP' };
        }
      }
      return { ok: true };
    } catch {
      return { ok: false, status: 502, error: 'DNS_FAILED' };
    }
  };

  const fetchProxiedImage = async (initialUrl, targetWidth = null) => {
    let currentUrl = initialUrl;
    for (let redirectCount = 0; redirectCount <= MAX_IMAGE_PROXY_REDIRECTS; redirectCount += 1) {
      const validated = validateProxyImageUrl(currentUrl);
      if (!validated.ok) {
        return validated;
      }
      const dnsCheck = await verifyPublicDns(validated.hostname);
      if (!dnsCheck.ok) {
        return dnsCheck;
      }

      const signal =
        typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
          ? AbortSignal.timeout(imageProxyTimeoutMs)
          : (() => {
              const controller = new AbortController();
              const id = setTimeout(() => controller.abort(), imageProxyTimeoutMs);
              if (typeof id.unref === 'function') id.unref();
              return controller.signal;
            })();
      let upstream;
      try {
        upstream = await imageProxyFetch(validated.url, {
          method: 'GET',
          redirect: 'manual',
          signal,
          headers: {
            'User-Agent': IMAGE_PROXY_USER_AGENT,
            Accept: 'image/webp,image/png,image/jpeg,image/avif,*/*;q=0.8',
          },
        });
      } catch (err) {
        const isTimeout =
          err && (err.name === 'AbortError' || err.name === 'TimeoutError' || String(err).includes('abort'));
        return {
          ok: false,
          status: isTimeout ? 504 : 502,
          error: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_FETCH_FAILED',
          transient: true,
        };
      }

      if (
        upstream.status === 301 ||
        upstream.status === 302 ||
        upstream.status === 303 ||
        upstream.status === 307 ||
        upstream.status === 308
      ) {
        try {
          await upstream.body?.cancel?.();
        } catch {
          // ignore
        }
        const location = upstream.headers?.get?.('location');
        if (!location || redirectCount >= MAX_IMAGE_PROXY_REDIRECTS) {
          return { ok: false, status: 502, error: 'TOO_MANY_REDIRECTS', transient: true };
        }
        try {
          currentUrl = new URL(location, validated.url).href;
        } catch {
          return { ok: false, status: 403, error: 'FORBIDDEN_REDIRECT_HOST' };
        }
        continue;
      }

      if (!upstream.ok) {
        try {
          await upstream.body?.cancel?.();
        } catch {
          // ignore
        }
        const mappedStatus = upstream.status === 404 ? 404 : 502;
        return {
          ok: false,
          status: mappedStatus,
          error: `UPSTREAM_HTTP_${upstream.status}`,
          transient: upstream.status !== 404 && upstream.status !== 410,
        };
      }

      const contentType = isAllowedImageContentType(upstream.headers?.get?.('content-type'));
      if (!contentType) {
        try {
          await upstream.body?.cancel?.();
        } catch {
          // ignore
        }
        return { ok: false, status: 415, error: 'UNSUPPORTED_CONTENT_TYPE' };
      }

      try {
        const bodyRes = await readResponseBufferWithLimit(upstream, MAX_IMAGE_PROXY_BYTES);
        if (!bodyRes.ok) return bodyRes;

        if (contentType === 'image/svg+xml' && !isSafeStaticSvgBuffer(bodyRes.buffer)) {
          return { ok: false, status: 415, error: 'UNSAFE_SVG_CONTENT' };
        }

        const optimized = await optimizeProxiedImageBuffer(bodyRes.buffer, contentType, targetWidth);
        const etag = computeImageEtag(optimized.buffer);
        return {
          ok: true,
          contentType: optimized.contentType,
          buffer: optimized.buffer,
          etag,
        };
      } catch (err) {
        const isTimeout =
          err && (err.name === 'AbortError' || err.name === 'TimeoutError' || String(err).includes('abort'));
        return {
          ok: false,
          status: isTimeout ? 504 : 502,
          error: isTimeout ? 'UPSTREAM_TIMEOUT' : 'UPSTREAM_READ_FAILED',
          transient: true,
        };
      }
    }
    return { ok: false, status: 502, error: 'TOO_MANY_REDIRECTS', transient: true };
  };

  /**
   * Забирает, оптимизирует в WebP (с ресайзом `width`) и кэширует картинку по ключу `(url, width, webp)`.
   * Если основной `primaryUrl` вернул ошибку/404/таймаут и передан валидный `fallbackUrl`,
   * мгновенно забирает `fallbackUrl` в том же запросе и кэширует под ключом `(primaryUrl, width)`.
   */
  const resolveOrFetchProxiedImage = async (primaryUrl, targetWidth = null, fallbackUrl = null) => {
    const cacheKey = buildImageCacheKey(primaryUrl, targetWidth);
    const cached = getCachedImage(cacheKey);
    if (cached) {
      return { ok: true, entry: cached, cacheState: 'HIT' };
    }

    const diskHit = await readDiskCachedImage(cacheKey);
    if (diskHit) {
      const promoted = putCachedImage(cacheKey, diskHit.contentType, diskHit.buffer, diskHit.etag, {
        ttlMs: diskHit.ttlMs,
        source: diskHit.source,
      });
      return { ok: true, entry: promoted, cacheState: 'DISK' };
    }

    let pending = inFlightImages.get(cacheKey);
    const isOriginator = !pending;
    if (!pending) {
      pending = (async () => {
        const primaryRes = await fetchProxiedImage(primaryUrl, targetWidth);
        if (primaryRes.ok) {
          const entry = putCachedImage(
            cacheKey,
            primaryRes.contentType,
            primaryRes.buffer,
            primaryRes.etag,
            { ttlMs: IMAGE_PROXY_CACHE_TTL_MS, source: 'primary' },
          );
          await writeDiskCachedImage(
            cacheKey,
            primaryRes.contentType,
            primaryRes.buffer,
            primaryRes.etag,
            { ttlMs: IMAGE_PROXY_CACHE_TTL_MS, source: 'primary' },
          );
          return { ok: true, entry };
        }

        // Серверный фолбэк в одном запросе (без второго круга из браузера)
        if (fallbackUrl && fallbackUrl !== primaryUrl) {
          const fbRes = await fetchProxiedImage(fallbackUrl, targetWidth);
          if (fbRes.ok) {
            const ttlMs =
              primaryRes.status === 404
                ? IMAGE_PROXY_CACHE_TTL_MS
                : IMAGE_PROXY_FALLBACK_TRANSIENT_TTL_MS;
            const entry = putCachedImage(cacheKey, fbRes.contentType, fbRes.buffer, fbRes.etag, {
              ttlMs,
              source: 'fallback',
            });
            await writeDiskCachedImage(cacheKey, fbRes.contentType, fbRes.buffer, fbRes.etag, {
              ttlMs,
              source: 'fallback',
            });
            return { ok: true, entry };
          }
        }

        return primaryRes;
      })().finally(() => {
        inFlightImages.delete(cacheKey);
      });
      inFlightImages.set(cacheKey, pending);
    }

    const result = await pending;
    if (!result.ok) {
      return result;
    }
    return {
      ok: true,
      entry: result.entry,
      cacheState: isOriginator ? 'MISS' : 'COALESCED',
    };
  };

  /**
   * Асинхронный фоновый прогрев массива целей `{ url, width, fallbackUrl }` пулом воркеров (10–12).
   * Не блокирует рассылку снапшотов и мгновенно пропускает уже закэшированные (RAM/диск) картинки.
   */
  const prewarmImageTargets = async (targets) => {
    if (!Array.isArray(targets) || targets.length === 0 || isServerClosed) {
      return { total: 0, warmed: 0, cached: 0, failed: 0 };
    }
    let idx = 0;
    let warmed = 0;
    let cachedCount = 0;
    let failed = 0;
    const workerCount = Math.max(1, Math.min(prewarmConcurrency, targets.length));

    const worker = async () => {
      while (!isServerClosed) {
        const current = idx;
        idx += 1;
        if (current >= targets.length) break;
        const item = targets[current];
        if (!item?.url) continue;
        const key = buildImageCacheKey(item.url, item.width ?? null);
        if (getCachedImage(key) || (await hasValidDiskCachedImage(key))) {
          cachedCount += 1;
          continue;
        }
        try {
          const res = await resolveOrFetchProxiedImage(
            item.url,
            item.width ?? null,
            item.fallbackUrl ?? null,
          );
          if (res.ok) {
            if (res.cacheState === 'HIT' || res.cacheState === 'DISK') {
              cachedCount += 1;
            } else {
              warmed += 1;
            }
          } else {
            failed += 1;
          }
        } catch {
          failed += 1;
        }
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return { total: targets.length, warmed, cached: cachedCount, failed };
  };

  const scheduleSnapshotImagePrewarm = (snapshot) => {
    if (!enableSnapshotPrewarm || isServerClosed) return;
    setImmediate(() => {
      if (isServerClosed) return;
      const targets = extractSnapshotImageTargets(snapshot);
      if (targets.length === 0) return;
      void prewarmImageTargets(targets).catch(() => undefined);
    });
  };

  const handleImageProxyRequest = async (req, res, parsedUrl, method) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, If-None-Match');
    res.setHeader('Access-Control-Expose-Headers', 'ETag, X-Image-Proxy-Cache, X-Image-Proxy-Source');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (method === 'OPTIONS') {
      res.statusCode = 204;
      res.end();
      return;
    }
    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Method Not Allowed');
      return;
    }

    const rawTarget = parsedUrl.searchParams.get('u');
    const validated = validateProxyImageUrl(rawTarget);
    if (!validated.ok) {
      res.statusCode = validated.status;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(validated.error);
      return;
    }

    const parsedWidth = parseProxyImageWidth(parsedUrl.searchParams.get('w'));
    if (!parsedWidth.ok) {
      res.statusCode = parsedWidth.status;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(parsedWidth.error);
      return;
    }

    let validatedFallbackUrl = null;
    const rawFallback = parsedUrl.searchParams.get('fb');
    if (rawFallback !== null && rawFallback.trim() !== '') {
      const fbCheck = validateProxyImageUrl(rawFallback);
      if (!fbCheck.ok) {
        res.statusCode = fbCheck.status;
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(`FALLBACK_${fbCheck.error}`);
        return;
      }
      if (fbCheck.url !== validated.url) {
        validatedFallbackUrl = fbCheck.url;
      }
    }

    const sendImageEntry = (entry, cacheState) => {
      const isTransient =
        typeof entry.ttlMs === 'number' && entry.ttlMs < IMAGE_PROXY_CACHE_TTL_MS;
      res.setHeader(
        'Cache-Control',
        isTransient ? IMAGE_PROXY_TRANSIENT_CACHE_CONTROL : IMAGE_PROXY_CACHE_CONTROL,
      );
      res.setHeader('ETag', entry.etag);
      res.setHeader('X-Image-Proxy-Cache', cacheState);
      res.setHeader('X-Image-Proxy-Source', entry.source || 'primary');
      if (entry.contentType === 'image/svg+xml') {
        res.setHeader('Content-Security-Policy', 'sandbox');
      }
      if (matchesIfNoneMatch(req.headers['if-none-match'], entry.etag)) {
        res.statusCode = 304;
        res.end();
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', entry.contentType);

      if (entry.contentType === 'image/svg+xml' && method !== 'HEAD') {
        const acceptEncoding = String(req.headers['accept-encoding'] || '').toLowerCase();
        if (acceptEncoding.includes('br')) {
          const compressed = zlib.brotliCompressSync(entry.buffer);
          res.setHeader('Content-Encoding', 'br');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(compressed.length));
          res.end(compressed);
          return;
        }
        if (acceptEncoding.includes('gzip')) {
          const compressed = zlib.gzipSync(entry.buffer);
          res.setHeader('Content-Encoding', 'gzip');
          res.setHeader('Vary', 'Accept-Encoding');
          res.setHeader('Content-Length', String(compressed.length));
          res.end(compressed);
          return;
        }
      }

      res.setHeader('Content-Length', String(entry.buffer.length));
      res.end(method === 'HEAD' ? undefined : entry.buffer);
    };

    const result = await resolveOrFetchProxiedImage(
      validated.url,
      parsedWidth.width,
      validatedFallbackUrl,
    );
    if (res.writableEnded) return;
    if (!result.ok) {
      res.statusCode = result.status;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end(result.error);
      return;
    }

    sendImageEntry(result.entry, result.cacheState);
  };

  const httpServer = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    // Socket.IO обрабатывает /socket.io/* самостоятельно
    if (pathname.startsWith('/socket.io/')) {
      return;
    }

    // Безопасный image-proxy для портретов и эмблем футбольных CDN
    if (pathname === '/api/img') {
      void handleImageProxyRequest(req, res, parsedUrl, method).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('IMAGE_PROXY_ERROR');
        } else {
          res.destroy();
        }
      });
      return;
    }

    // Быстрое кэш-зеркало еженедельной базы карточек EA FC 27 (GitHub Release db-latest -> /data/db-cache)
    if (pathname === '/api/db/manifest') {
      void handleDbManifestRequest(req, res, method).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: 'DB_MANIFEST_INTERNAL_ERROR' }));
        } else {
          res.destroy();
        }
      });
      return;
    }

    if (pathname === '/api/db/bundle.gz') {
      void handleDbBundleRequest(req, res, method).catch(() => {
        if (!res.headersSent) {
          res.statusCode = 502;
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.end(JSON.stringify({ ok: false, error: 'DB_BUNDLE_INTERNAL_ERROR' }));
        } else {
          res.destroy();
        }
      });
      return;
    }

    // Разрешаем CORS на /health и /version.json (для проверки связи из Electron file://)
    if (pathname === '/health' || pathname === '/version.json') {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      if (method === 'OPTIONS') {
        res.statusCode = 204;
        res.end();
        return;
      }
    }

    if (pathname === '/health') {
      const payload = JSON.stringify({
        ok: true,
        rooms: rooms.size,
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
        buildId: readPublicBuildId(publicDir),
        imgCacheItems: imageCache.size,
        rssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      res.end(method === 'HEAD' ? undefined : payload);
      return;
    }

    if (method !== 'GET' && method !== 'HEAD') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Method Not Allowed');
      return;
    }

    const staticCandidate = resolveStaticFilePath(publicDir, pathname);
    if (staticCandidate && fs.existsSync(staticCandidate)) {
      try {
        const stat = fs.statSync(staticCandidate);
        if (stat.isFile()) {
          const relPath = pathname.replace(/^\/+/, '') || 'index.html';
          if (sendFileResponse(res, staticCandidate, relPath, method)) {
            return;
          }
        }
      } catch {
        // fallback below
      }
    }

    // SPA fallback для маршрутов без расширения файла (или корневого '/')
    const hasFileExtension = path.extname(pathname).length > 0;
    const indexPath = path.join(publicDir, 'index.html');
    if (!hasFileExtension && fs.existsSync(indexPath)) {
      if (sendFileResponse(res, indexPath, 'index.html', method)) {
        return;
      }
    }

    if (!fs.existsSync(indexPath) && (pathname === '/' || !hasFileExtension)) {
      const body = JSON.stringify({
        ok: true,
        service: 'fc27-draft-relay',
        webClientBuilt: false,
        hint: 'Run "npm run build:relay" to populate relay-server/public/',
      });
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
      res.end(method === 'HEAD' ? undefined : body);
      return;
    }

    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end('Not Found');
  });

  const io = new SocketIOServer(httpServer, {
    maxHttpBufferSize: MAX_HTTP_BUFFER_SIZE,
    transports: ['polling', 'websocket'],
    pingInterval: 10000,
    pingTimeout: 20000,
    cors: {
      origin: true,
      methods: ['GET', 'POST'],
      credentials: false,
    },
  });

  const emitPresence = (roomCode, room) => {
    const summary = summarizeRoomPresence(room);
    io.to(roomCode).emit('room:presence', { roomCode, ...summary });
    return summary;
  };

  const flushPendingActionsToHost = (room) => {
    if (!room.hostSocketId) return;
    const hostSocket = io.sockets.sockets.get(room.hostSocketId);
    if (!hostSocket || !hostSocket.connected) return;
    pruneExpiredPendingActions(room);
    if (!room.pendingActions.length) return;
    const queued = room.pendingActions.splice(0, room.pendingActions.length);
    for (const item of queued) {
      hostSocket.emit('host:client_action', {
        roomCode: room.roomCode,
        actionId: item.actionId,
        event: item.event,
        payload: item.payload,
        queued: true,
      });
    }
  };

  io.on('connection', (socket) => {
    socket.data.memberships = new Set();

    // ==================== ХОСТ: РЕГИСТРАЦИЯ И ПУБЛИКАЦИЯ СНАПШОТА ====================
    socket.on('host:publish', (rawPayload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const hostSecret = typeof data?.hostSecret === 'string' ? data.hostSecret.trim() : '';
      const snapshot = data?.snapshot && typeof data.snapshot === 'object' ? data.snapshot : null;

      if (!roomCode || hostSecret.length < 8 || !snapshot) {
        reply({ ok: false, error: 'INVALID_HOST_PUBLISH_PAYLOAD' });
        return;
      }

      const now = Date.now();
      let room = rooms.get(roomCode);
      if (room) {
        if (room.hostSecret !== hostSecret) {
          reply({ ok: false, error: 'INVALID_HOST_SECRET' });
          return;
        }
      } else {
        room = {
          roomCode,
          rev: -1,
          phase: 'lobby',
          hostBuildId: 'dev',
          hostSecret,
          snapshot: null,
          updatedAt: now,
          hostSocketId: null,
          pendingActions: [],
          clients: new Map(),
        };
        rooms.set(roomCode, room);
      }

      const nextRev =
        typeof data.rev === 'number' && Number.isFinite(data.rev)
          ? data.rev
          : typeof snapshot.rev === 'number'
            ? snapshot.rev
            : typeof snapshot.stateVersion === 'number'
              ? snapshot.stateVersion
              : Math.max(1, room.rev + 1);
      const nextPhase =
        typeof data.phase === 'string' && data.phase.trim()
          ? data.phase.trim().toLowerCase()
          : String(snapshot.draft?.status ?? snapshot.phase ?? 'lobby').toLowerCase();
      const nextBuildId =
        typeof data.hostBuildId === 'string' && data.hostBuildId.trim()
          ? data.hostBuildId.trim()
          : typeof snapshot.hostBuildId === 'string' && snapshot.hostBuildId.trim()
            ? snapshot.hostBuildId.trim()
            : room.hostBuildId;

      room.hostSocketId = socket.id;
      room.rev = nextRev;
      room.phase = nextPhase;
      room.hostBuildId = nextBuildId;
      room.snapshot = snapshot;
      room.updatedAt = now;

      socket.join(roomCode);
      socket.data.memberships.add(roomCode);

      const presence = emitPresence(roomCode, room);
      socket.to(roomCode).emit('room:snapshot', {
        roomCode,
        rev: room.rev,
        phase: room.phase,
        hostBuildId: room.hostBuildId,
        snapshot: room.snapshot,
      });

      reply({
        ok: true,
        rev: room.rev,
        phase: room.phase,
        presence,
      });

      flushPendingActionsToHost(room);
      // Фоновый неблокирующий прогрев всех уникальных портретов (w=280) и эмблем (w=64) текущего пула в /data/img-cache
      scheduleSnapshotImagePrewarm(room.snapshot);
    });

    socket.on('host:toast', (rawPayload) => {
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const hostSecret = typeof data?.hostSecret === 'string' ? data.hostSecret.trim() : '';
      const room = rooms.get(roomCode);
      if (!room || room.hostSecret !== hostSecret || !data?.toast) return;
      room.updatedAt = Date.now();
      socket.to(roomCode).emit('room:toast', data.toast);
    });

    socket.on('host:ack', (rawPayload) => {
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const hostSecret = typeof data?.hostSecret === 'string' ? data.hostSecret.trim() : '';
      const room = rooms.get(roomCode);
      if (!room || room.hostSecret !== hostSecret) return;
      room.updatedAt = Date.now();
      socket.to(roomCode).emit('room:action_result', {
        roomCode,
        clientId: data?.clientId,
        actionId: data?.actionId,
        ok: Boolean(data?.ok),
        error: data?.error ?? null,
        hostBuildId: data?.hostBuildId ?? room.hostBuildId,
      });
    });

    socket.on('host:player_joined', (rawPayload) => {
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const hostSecret = typeof data?.hostSecret === 'string' ? data.hostSecret.trim() : '';
      const room = rooms.get(roomCode);
      if (!room || room.hostSecret !== hostSecret) return;
      room.updatedAt = Date.now();
      socket.to(roomCode).emit('room:player_joined', {
        roomCode,
        clientId: data?.clientId,
      });
    });

    socket.on('host:close', (rawPayload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const hostSecret = typeof data?.hostSecret === 'string' ? data.hostSecret.trim() : '';
      const room = rooms.get(roomCode);
      if (!room || room.hostSecret !== hostSecret) {
        reply({ ok: false, error: 'INVALID_ROOM_OR_SECRET' });
        return;
      }
      const reason =
        typeof data?.reason === 'string' && data.reason.trim()
          ? data.reason.trim()
          : 'Хост закрыл комнату.';
      socket.to(roomCode).emit('room:closed', { roomCode, reason, at: Date.now() });
      rooms.delete(roomCode);
      socket.leave(roomCode);
      socket.data.memberships.delete(roomCode);
      reply({ ok: true });
    });

    // ==================== КЛИЕНТ (ГОСТЬ ИЛИ НАБЛЮДАТЕЛЬ): ВХОД И СИНХРОНИЗАЦИЯ ====================
    socket.on('client:join', (rawPayload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const role = data?.role === 'spectator' ? 'spectator' : 'player';
      const clientId = typeof data?.clientId === 'string' ? data.clientId.trim().slice(0, 64) : '';
      const name = typeof data?.name === 'string' ? data.name.trim().slice(0, 32) : '';

      if (!roomCode) {
        reply({ ok: false, error: 'INVALID_ROOM_CODE' });
        return;
      }

      socket.join(roomCode);
      socket.data.memberships.add(roomCode);

      const room = rooms.get(roomCode);
      if (!room) {
        reply({
          ok: true,
          roomFound: false,
          roomCode,
          rev: -1,
          phase: null,
          hostBuildId: null,
          snapshot: null,
          presence: {
            hostOnline: false,
            playerOnline: role === 'player',
            playerName: role === 'player' && name ? name : null,
            spectatorCount: role === 'spectator' ? 1 : 0,
          },
        });
        return;
      }

      room.clients.set(socket.id, { role, clientId, name });
      room.updatedAt = Date.now();
      const presence = emitPresence(roomCode, room);

      reply({
        ok: true,
        roomFound: Boolean(room.snapshot),
        roomCode,
        rev: room.rev,
        phase: room.phase,
        hostBuildId: room.hostBuildId,
        snapshot: room.snapshot,
        presence,
      });
    });

    socket.on('client:request_sync', (rawPayload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const room = rooms.get(roomCode);
      if (!room || !room.snapshot) {
        reply({ ok: false, roomFound: false, error: 'ROOM_NOT_FOUND' });
        return;
      }
      room.updatedAt = Date.now();
      if (room.hostSocketId) {
        const hostSocket = io.sockets.sockets.get(room.hostSocketId);
        hostSocket?.emit('host:request_sync', {
          roomCode,
          role: data?.role === 'spectator' ? 'spectator' : 'player',
          lastVersion: typeof data?.lastVersion === 'number' ? data.lastVersion : -1,
        });
      }
      reply({
        ok: true,
        roomFound: true,
        rev: room.rev,
        phase: room.phase,
        hostBuildId: room.hostBuildId,
        snapshot: room.snapshot,
      });
    });

    socket.on('client:action', (rawPayload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const event =
        data?.event === 'player_join' ||
        data?.event === 'player_ready' ||
        data?.event === 'player_action'
          ? data.event
          : '';
      const payload = data?.payload && typeof data.payload === 'object' ? data.payload : null;
      const actionId = typeof data?.actionId === 'string' && data.actionId.trim()
        ? data.actionId.trim().slice(0, 96)
        : undefined;

      if (!roomCode || !event || !payload) {
        reply({ ok: false, error: 'INVALID_CLIENT_ACTION' });
        return;
      }

      const room = rooms.get(roomCode);
      if (!room) {
        reply({ ok: false, error: 'ROOM_NOT_FOUND' });
        return;
      }

      // Обновим имя игрока в presence при player_join
      if (event === 'player_join' && typeof payload.name === 'string' && payload.name.trim()) {
        const existing = room.clients.get(socket.id);
        room.clients.set(socket.id, {
          role: 'player',
          clientId: typeof payload.clientId === 'string' ? payload.clientId : existing?.clientId ?? '',
          name: payload.name.trim().slice(0, 32),
        });
        emitPresence(roomCode, room);
      }

      room.updatedAt = Date.now();
      const hostSocket = room.hostSocketId ? io.sockets.sockets.get(room.hostSocketId) : null;
      if (hostSocket && hostSocket.connected) {
        hostSocket.emit('host:client_action', {
          roomCode,
          actionId,
          event,
          payload,
          queued: false,
        });
        reply({ ok: true, delivered: true, queued: false });
        return;
      }

      // Хост временно отвалился — буферизуем действие на 30 секунд до реконнекта хоста
      pruneExpiredPendingActions(room);
      const isDup = actionId && room.pendingActions.some((item) => item.actionId === actionId);
      if (!isDup) {
        room.pendingActions.push({
          actionId,
          event,
          payload,
          receivedAt: Date.now(),
        });
        if (room.pendingActions.length > MAX_PENDING_ACTIONS) {
          room.pendingActions.shift();
        }
      }
      reply({ ok: true, delivered: false, queued: true });
    });

    socket.on('client:diag', (rawPayload) => {
      const data = rawPayload && typeof rawPayload === 'object' ? rawPayload : null;
      const roomCode = normalizeRoomCode(data?.roomCode);
      const room = rooms.get(roomCode);
      if (!room || !room.hostSocketId || !data?.diag) return;
      const hostSocket = io.sockets.sockets.get(room.hostSocketId);
      hostSocket?.emit('host:client_diag', data.diag);
    });

    socket.on('disconnect', () => {
      for (const roomCode of socket.data.memberships) {
        const room = rooms.get(roomCode);
        if (!room) continue;
        let changed = false;
        if (room.hostSocketId === socket.id) {
          room.hostSocketId = null;
          changed = true;
        }
        if (room.clients.delete(socket.id)) {
          changed = true;
        }
        if (changed) {
          emitPresence(roomCode, room);
        }
      }
      socket.data.memberships.clear();
    });
  });

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [roomCode, room] of rooms.entries()) {
      pruneExpiredPendingActions(room, now);
      if (now - room.updatedAt > roomTtlMs) {
        rooms.delete(roomCode);
      }
    }
  }, ROOM_CLEANUP_INTERVAL_MS);
  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  return {
    httpServer,
    io,
    rooms,
    imageCache,
    getImageCacheBytes: () => imageCacheBytes,
    prewarmImageTargets,
    listen(port = Number(process.env.PORT) || 80, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        const onError = (err) => {
          httpServer.off('listening', onListening);
          reject(err);
        };
        const onListening = () => {
          httpServer.off('error', onError);
          const addr = httpServer.address();
          const actualPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve({ port: actualPort, host });
        };
        httpServer.once('error', onError);
        httpServer.once('listening', onListening);
        httpServer.listen(port, host);
      });
    },
    async close() {
      isServerClosed = true;
      clearInterval(cleanupTimer);
      await new Promise((resolve) => {
        io.close(() => resolve());
      });
      if (httpServer.listening) {
        await new Promise((resolve) => {
          httpServer.close(() => resolve());
        });
      }
    },
  };
}

// Прямой запуск: `node relay-server/server.mjs`
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  const port = Number(process.env.PORT) || 80;
  const host = process.env.HOST || '0.0.0.0';
  const relay = createRelayServer();
  relay
    .listen(port, host)
    .then(({ port: actualPort }) => {
      console.log(
        `[fc27-draft-relay] listening on http://${host}:${actualPort} (health: /health, build: ${readPublicBuildId(path.join(__dirname, 'public'))})`,
      );
    })
    .catch((err) => {
      console.error('[fc27-draft-relay] failed to start:', err);
      process.exit(1);
    });
}
