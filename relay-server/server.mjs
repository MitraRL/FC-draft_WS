import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Server as SocketIOServer } from 'socket.io';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // 6 часов
const ROOM_CLEANUP_INTERVAL_MS = 10 * 60 * 1000; // раз в 10 минут
const PENDING_ACTION_TTL_MS = 30 * 1000; // 30 секунд буфера при кратком отвале хоста
const MAX_PENDING_ACTIONS = 64;
const MAX_HTTP_BUFFER_SIZE = 2 * 1024 * 1024; // 2 МБ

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
  if (!normalized || normalized === 'index.html' || normalized === 'version.json') {
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');
    return;
  }
  if (normalized.startsWith('assets/')) {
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
  const startedAtMs = Date.now();
  const rooms = new Map();

  const httpServer = http.createServer((req, res) => {
    const method = (req.method || 'GET').toUpperCase();
    const parsedUrl = new URL(req.url || '/', 'http://localhost');
    const pathname = parsedUrl.pathname;

    // Socket.IO обрабатывает /socket.io/* самостоятельно
    if (pathname.startsWith('/socket.io/')) {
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
    transports: ['websocket', 'polling'],
    pingInterval: 15000,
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
