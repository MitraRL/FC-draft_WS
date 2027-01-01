import { PublicTunnel } from './publicTunnel';
import type { PublicProvider } from '../shared/types';
import crypto from 'node:crypto';
import { gzipSync } from 'node:zlib';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Server as SocketIOServer, type Socket } from 'socket.io';
import { sortRoundCardsByTierGoalkeepersFirst } from '../shared/cardOrder';
import {
  DEFAULT_DRAFT_SETTINGS,
  applyDraftAction,
  canOpenPandora,
  resolvePickAccess,
  createInitialDraftState,
  getOppositeSide,
  isRoundIntroActive,
  normalizeDraftFormationSettings,
} from '../shared/engine/draftEngine';
import { FORMATIONS } from '../shared/formations';
import type {
  ActionActor,
  ConnectedParticipant,
  ControlMode,
  DraftAction,
  DraftCard,
  DraftSettings,
  DraftState,
  FormationId,
  GeneratedDraftPack,
  JoinRoomAck,
  JoinRoomPayload,
  LobbyState,
  NetworkAddressOption,
  PlayerDraftState,
  PlayerSide,
  PublicRoomMeta,
  RoomSnapshot,
  SocketDraftActionAck,
  SocketSimpleAck,
  StartOnlineRoomRequest,
  StartOnlineRoomResponse,
  TunnelState,
  WatchRoomAck,
  WatchRoomPayload,
} from '../shared/types';
import { CardImageCache } from './cardImageCache';
import { DEFAULT_FUTDB_CONFIG, FutDbAssetCache, type FutDbAssetKind } from './futdbSync';

export const DEFAULT_SERVER_PORT = 3742;

export const CLOUDFLARED_DOWNLOAD_URL =
  'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe';


export interface DraftRoomServerOptions {
  /** Путь к собранному фронтенду Vite (dist/) */
  distDir: string;
  /** Директории с локальными изображениями карт (раздаются по /cards/) */
  cardsDirs: string[];
  /** Общий ленивый кэш картинок карточек (cards_cache/<eaId>.<ext>) для маршрута GET /api/card-image/:eaId */
  cardImageCache?: CardImageCache;
  /** Общий ленивый кэш FUT-DB (players/clubs/nations/leagues) для маршрутов GET /api/futdb/*-image/:id */
  futDbAssetCache?: FutDbAssetCache;
  /** Директории приоритетного поиска cloudflared.exe рядом с приложением */
  cloudflaredSearchDirs: string[];
  /** Папка, которую показываем в инструкции, куда положить cloudflared.exe */
  recommendedCloudflaredDir: string;
  /** Коллбэк уведомления main-процесса Electron об обновлении статуса туннеля */
  onTunnelUpdated?: (tunnel: TunnelState) => void;
  /** Источник актуальной локальной базы карт (для генерации раундов после фазы вето схем) */
  getSourceCards?: () => readonly DraftCard[] | undefined;
}

/** Генерирует случайный 4-значный PIN комнаты (1000..9999) */
export function generateRoomPin(): string {
  return String(crypto.randomInt(1000, 10000));
}

/** Генерирует независимый 8-символьный код наблюдателя (отдельный от PIN и hostToken) */
export function generateSpectatorCode(): string {
  return crypto.randomBytes(5).toString('hex').toUpperCase().slice(0, 8);
}

const PLAYERS_ROOM = 'room:players';
const SPECTATORS_ROOM = 'room:spectators';

/** Удаляет тяжёлые серверные URL-поля карты перед отправкой по сети */
export function compactCardForNetwork(card: DraftCard): DraftCard {
  const {
    sourceImageUrl: _sourceImageUrl,
    clubSourceImageUrl: _clubSourceImageUrl,
    nationSourceImageUrl: _nationSourceImageUrl,
    leagueSourceImageUrl: _leagueSourceImageUrl,
    dynamicImageUrl: _dynamicImageUrl,
    ...rest
  } = card;
  return rest;
}

function compactPlayerForNetwork(player: PlayerDraftState): PlayerDraftState {
  const slots: Record<string, DraftCard | null> = {};
  for (const [slotId, card] of Object.entries(player.slots)) {
    slots[slotId] = card ? compactCardForNetwork(card) : null;
  }
  return {
    ...player,
    slots,
    pandoraCard: player.pandoraCard ? compactCardForNetwork(player.pandoraCard) : null,
    optimalSquad: {
      ...player.optimalSquad,
      benchedCard: player.optimalSquad.benchedCard
        ? compactCardForNetwork(player.optimalSquad.benchedCard)
        : null,
      startingAssignments: player.optimalSquad.startingAssignments.map((assignment) => ({
        ...assignment,
        card: assignment.card ? compactCardForNetwork(assignment.card) : null,
      })),
    },
  };
}

/**
 * Компактный сетевой снимок драфта:
 * - только 30 карт активного раунда (будущие/прошлые раунды без массивов карт);
 * - без pandoraPool, history, future и без тяжёлых серверных sourceImageUrl;
 * - для наблюдателей дополнительно скрываются флаги управления (canUndo/canRedo/remotePandoraAvailable).
 */
export function compactDraftForNetwork(draft: DraftState, isSpectator: boolean): DraftState {
  const activeRoundIndex =
    draft.status === 'FINISHED'
      ? Math.max(0, draft.rounds.length - 1)
      : Math.max(0, Math.min(draft.currentRoundIndex, draft.rounds.length - 1));

  const now = Date.now();
  const introActive = isRoundIntroActive(draft, now);
  const frozen = Boolean(resolvePickAccess(draft)?.forcedOpponentPickReason) || introActive;
  const calcRem = (side: PlayerSide): number => {
    const base = Math.max(0, Math.round(draft.players[side].timeRemainingMs));
    if (
      draft.status !== 'IN_PROGRESS' ||
      draft.isPaused || frozen ||
      draft.currentTurn?.side !== side ||
      typeof draft.clockAtMs !== 'number'
    ) {
      return base;
    }
    return Math.max(0, Math.round(base - Math.max(0, now - draft.clockAtMs)));
  };
  const pausedRemainingMs: Record<PlayerSide, number> = {
    RED: calcRem('RED'),
    BLUE: calcRem('BLUE'),
  };
  const isVeto = draft.status === 'FORMATION_VETO';
  const turnSide = isVeto ? null : (draft.currentTurn?.side ?? null);
  const turnEndsAt =
    draft.status === 'IN_PROGRESS' && !draft.isPaused && turnSide && !frozen
      ? now + pausedRemainingMs[turnSide]
      : null;

  return {
    ...draft,
    roundIntroUntil: introActive ? (draft.roundIntroUntil ?? null) : null,
    rounds: isVeto
      ? []
      : draft.rounds.map((round, idx) => ({
          ...round,
          cards:
            idx === activeRoundIndex
              ? sortRoundCardsByTierGoalkeepersFirst(round.cards.map(compactCardForNetwork))
              : [],
        })),
    currentTurn: isVeto ? null : draft.currentTurn,
    players: {
      RED: { ...compactPlayerForNetwork(draft.players.RED), timeRemainingMs: pausedRemainingMs.RED },
      BLUE: { ...compactPlayerForNetwork(draft.players.BLUE), timeRemainingMs: pausedRemainingMs.BLUE },
    },
    turnEndsAt,
    pausedRemainingMs,
    history: [],
    future: [],
    pandoraPool: { good: [], weak: [] },
    canUndo: isSpectator ? false : (draft.canUndo ?? draft.history.length > 0),
    canRedo: isSpectator ? false : (draft.canRedo ?? draft.future.length > 0),
    lastActionLabel: isSpectator ? undefined : draft.lastActionLabel,
    remotePandoraAvailable:
      isSpectator || isVeto || introActive
        ? false
        : Boolean(draft.currentTurn && canOpenPandora(draft, draft.currentTurn.side, now).allowed),
  };
}

function isVpnInterface(ip: string, ifaceName: string): boolean {
  if (ip.startsWith('26.') || ip.startsWith('25.')) {
    return true;
  }
  if (ip.startsWith('100.')) {
    const secondOctet = Number(ip.split('.')[1]);
    if (secondOctet >= 64 && secondOctet <= 127) {
      return true;
    }
  }
  return /radmin|vpn|tailscale|zerotier|hamachi|wireguard|tun|tap/i.test(ifaceName);
}

function isLinkLocalIpv4(ip: string): boolean {
  return ip.startsWith('169.254.');
}

/**
 * Автоматически находит IPv4-адреса машины (приоритет: Radmin VPN 26.x -> другие VPN -> LAN 192.168.x -> прочие -> localhost)
 * и сразу вшивает 4-значный PIN в пригласительную ссылку (?pin=XXXX).
 */
export function discoverNetworkAddresses(
  port: number,
  pin: string,
  spectatorCode?: string,
): NetworkAddressOption[] {
  const interfaces = os.networkInterfaces();
  const discovered: NetworkAddressOption[] = [];
  const seenIps = new Set<string>();

  for (const [ifaceName, entries] of Object.entries(interfaces)) {
    if (!entries) {
      continue;
    }
    for (const entry of entries) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      if (isLinkLocalIpv4(entry.address) || seenIps.has(entry.address)) {
        continue;
      }
      seenIps.add(entry.address);

      const vpn = isVpnInterface(entry.address, ifaceName);
      let label: string;
      if (entry.address.startsWith('26.')) {
        label = `Radmin VPN (${entry.address})`;
      } else if (vpn) {
        label = `VPN · ${ifaceName} (${entry.address})`;
      } else if (entry.address.startsWith('192.168.')) {
        label = `Локальная сеть · ${ifaceName} (${entry.address})`;
      } else {
        label = `Сеть · ${ifaceName} (${entry.address})`;
      }

      discovered.push({
        label,
        interfaceName: ifaceName,
        ip: entry.address,
        url: `http://${entry.address}:${port}/?pin=${pin}`,
        watchUrl: spectatorCode ? `http://${entry.address}:${port}/?watch=${spectatorCode}` : undefined,
        kind: vpn ? 'vpn' : 'lan',
      });
    }
  }

  const rank = (option: NetworkAddressOption): number => {
    if (option.ip.startsWith('26.')) return 0;
    if (option.kind === 'vpn') return 1;
    if (option.ip.startsWith('192.168.')) return 2;
    return 3;
  };

  discovered.sort((a, b) => rank(a) - rank(b) || a.ip.localeCompare(b.ip));

  discovered.push({
    label: `Этот ПК (localhost:${port})`,
    interfaceName: 'loopback',
    ip: '127.0.0.1',
    url: `http://localhost:${port}/?pin=${pin}`,
    watchUrl: spectatorCode ? `http://localhost:${port}/?watch=${spectatorCode}` : undefined,
    kind: 'localhost',
  });

  return discovered;
}

/** Пытается поднять HTTP-сервер на желаемом порту, при занятости перебирает соседние свободные порты */
async function listenOnAvailablePort(
  server: http.Server,
  preferredPort: number,
): Promise<number> {
  const tryListen = (port: number): Promise<number> =>
    new Promise((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.removeListener('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.removeListener('error', onError);
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          resolve(addr.port);
        } else {
          resolve(port);
        }
      };

      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '0.0.0.0');
    });

  if (preferredPort === 0) {
    return tryListen(0);
  }

  for (let offset = 0; offset <= 20; offset += 1) {
    const candidatePort = preferredPort + offset;
    try {
      return await tryListen(candidatePort);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EADDRINUSE') {
        throw error;
      }
    }
  }

  return tryListen(0);
}

/**
 * Авторитарный встроенный сервер комнаты EA FC 27 Fantasy Draft (Express + Socket.IO + cloudflared).
 */
export class DraftRoomServer {
  private readonly options: DraftRoomServerOptions;
  private readonly imageCache: CardImageCache;
  private readonly futDbAssetCache: FutDbAssetCache;
  private httpServer: http.Server | null = null;
  private io: SocketIOServer | null = null;
  private readonly publicTunnel: PublicTunnel;
  private tunnelGeneration = 0;
  private timerInterval: NodeJS.Timeout | null = null;
  private introEndTimer: NodeJS.Timeout | null = null;

  private hostToken = '';
  private spectatorCode = '';
  private spectatorSocketIds = new Set<string>();
  private stateVersion = 0;
  private spectatorSnapshotCache: { version: number; snapshot: RoomSnapshot } | null = null;
  private lobbyState: LobbyState | null = null;
  private draftState: DraftState | null = null;
  private customPack: GeneratedDraftPack | null = null;

  constructor(options: DraftRoomServerOptions) {
    this.options = options;
    this.publicTunnel = new PublicTunnel(options.recommendedCloudflaredDir, () => {
      if (this.lobbyState?.tunnel.status === 'ACTIVE') {
        this.updateTunnelState({ ...this.lobbyState.tunnel, status: 'ERROR', url: undefined,
          watchUrl: undefined, rawUrl: undefined, error: 'Ссылка отключена. Нажмите «Переподключить».' });
      }
    });
    this.imageCache =
      options.cardImageCache ??
      new CardImageCache(path.join(options.recommendedCloudflaredDir, 'cards_cache'));
    this.futDbAssetCache =
      options.futDbAssetCache ??
      new FutDbAssetCache({
        cacheRootDir: this.imageCache.getCacheDir(),
        fallbackPortraitCache: this.imageCache,
        getConfig: () => DEFAULT_FUTDB_CONFIG,
      });
  }

  public isRunning(): boolean {
    return this.httpServer !== null && this.lobbyState !== null;
  }

  public getRoomStartInfo(): StartOnlineRoomResponse | null {
    if (!this.lobbyState) {
      return null;
    }
    return {
      port: this.lobbyState.port,
      roomPin: this.lobbyState.roomPin,
      spectatorCode: this.spectatorCode,
      hostToken: this.hostToken,
      localUrl: `http://127.0.0.1:${this.lobbyState.port}`,
      primaryLanUrl: this.lobbyState.primaryLanUrl,
      primaryLanWatchUrl:
        this.lobbyState.primaryLanWatchUrl ??
        `http://localhost:${this.lobbyState.port}/?watch=${this.spectatorCode}`,
      addresses: [...this.lobbyState.addresses],
      tunnel: { ...this.lobbyState.tunnel },
    };
  }

  public setCustomPack(pack: GeneratedDraftPack | null): void {
    this.customPack = pack ?? null;
    this.registerPackImages(this.customPack);
    if (this.lobbyState) {
      this.lobbyState.hasCustomPack = Boolean(this.customPack);
      this.broadcastSnapshot();
    }
  }

  public getSpectatorCount(): number {
    return this.spectatorSocketIds.size;
  }

  public getSnapshot(): RoomSnapshot | null {
    if (!this.lobbyState) {
      return null;
    }
    return {
      lobby: {
        ...this.lobbyState,
        spectatorCode: this.spectatorCode,
        spectatorCount: this.spectatorSocketIds.size,
        participants: this.lobbyState.participants.map((p) => ({ ...p })),
        addresses: this.lobbyState.addresses.map((a) => ({ ...a })),
        tunnel: { ...this.lobbyState.tunnel },
      },
      draft: this.draftState ? compactDraftForNetwork(this.draftState, false) : null,
      serverTime: Date.now(),
    };
  }

  /**
   * Публичный компактный снимок для наблюдателей (кэшируется по stateVersion).
   * Строго без roomPin, spectatorCode, hostToken, clientId/socketId, ?pin= ссылок и undoStack.
   */
  public getSpectatorSnapshot(): RoomSnapshot | null {
    if (!this.lobbyState) {
      return null;
    }
    if (this.spectatorSnapshotCache && this.spectatorSnapshotCache.version === this.stateVersion) {
      return {
        ...this.spectatorSnapshotCache.snapshot,
        serverTime: Date.now(),
      };
    }

    const sanitizedSnapshot: RoomSnapshot = {
      lobby: {
        ...this.lobbyState,
        roomPin: '',
        spectatorCode: undefined,
        spectatorCount: this.spectatorSocketIds.size,
        addresses: [],
        primaryLanUrl: '',
        primaryLanWatchUrl: undefined,
        tunnel: {
          status: this.lobbyState.tunnel.status,
          provider: this.lobbyState.tunnel.provider,
          downloadUrl: '',
          recommendedDir: '',
        },
        participants: this.lobbyState.participants.map((p) => ({
          clientId: '',
          socketId: '',
          name: p.name,
          role: p.role,
          side: p.side,
          ready: p.ready,
          connected: p.connected,
          connectedAt: p.connectedAt,
        })),
      },
      draft: this.draftState ? compactDraftForNetwork(this.draftState, true) : null,
      serverTime: Date.now(),
    };

    this.spectatorSnapshotCache = {
      version: this.stateVersion,
      snapshot: sanitizedSnapshot,
    };
    return sanitizedSnapshot;
  }

  private registerPackImages(pack: GeneratedDraftPack | null | undefined): void {
    if (!pack) return;
    for (const round of pack.rounds) {
      this.imageCache.registerCards(round.cards);
      this.futDbAssetCache.registerCards(round.cards);
    }
    this.imageCache.registerCards(pack.pandoraPool.good);
    this.imageCache.registerCards(pack.pandoraPool.weak);
    this.futDbAssetCache.registerCards(pack.pandoraPool.good);
    this.futDbAssetCache.registerCards(pack.pandoraPool.weak);
  }

  /** Поднимает Express + Socket.IO сервер и инициализирует лобби */
  public async start(request: StartOnlineRoomRequest): Promise<StartOnlineRoomResponse> {
    if (this.isRunning()) {
      await this.stop();
    }

    const app = express();
    app.use((_req, res, next) => {
      res.setHeader('Referrer-Policy', 'no-referrer');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
      next();
    });

    // Ленивый прокси-кэш портретов карточек для хоста и друга
    app.get('/api/card-image/:eaId', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const rawEaId = Array.isArray(req.params.eaId) ? req.params.eaId[0] : req.params.eaId;
      const eaId = decodeURIComponent(String(rawEaId ?? '')).trim();
      if (!eaId) {
        res.status(400).end();
        return;
      }

      const cached = await this.imageCache.getOrFetch(eaId);
      if (!cached) {
        res.status(404).end();
        return;
      }

      res.setHeader('Content-Type', cached.contentType);
      res.setHeader('X-Card-Cache', cached.fromCache ? 'HIT' : 'MISS');
      res.setHeader('X-Card-Image-Kind', cached.kind ?? 'portrait');
      res.send(cached.buffer);
    });

    // Ленивые прокси-маршруты FUT-DB.com с постоянным дисковым кэшем (players / clubs / nations / leagues)
    const registerFutDbAssetRoute = (routePath: string, kind: FutDbAssetKind, paramKey: string) => {
      app.get(routePath, async (req, res) => {
        const rawParam = req.params[paramKey];
        const assetId = decodeURIComponent(
          String(Array.isArray(rawParam) ? rawParam[0] : rawParam ?? ''),
        ).trim();
        if (!assetId) {
          res.status(400).end();
          return;
        }

        const cached = await this.futDbAssetCache.getOrFetch(kind, assetId);
        if (!cached) {
          if (kind === 'league') res.setHeader('Cache-Control', 'no-store');
          res.status(404).end();
          return;
        }

        res.setHeader('Content-Type', cached.contentType);
        res.setHeader('Cache-Control', kind === 'league' ? 'public, max-age=86400' : 'public, max-age=2592000');
        res.setHeader('X-Card-Cache', cached.fromCache ? 'HIT' : 'MISS');
        res.send(cached.buffer);
      });
    };

    registerFutDbAssetRoute('/api/futdb/player-image/:playerId', 'player', 'playerId');
    registerFutDbAssetRoute('/api/futdb/club-image/:clubId', 'club', 'clubId');
    registerFutDbAssetRoute('/api/futdb/nation-image/:nationId', 'nation', 'nationId');
    registerFutDbAssetRoute('/api/futdb/league-image/:leagueId', 'league', 'leagueId');

    // Раздача локальных изображений карт (/cards/)
    for (const cardsDir of this.options.cardsDirs) {
      if (fs.existsSync(cardsDir)) {
        app.use('/cards', express.static(cardsDir));
      }
    }

    // Публичные метаданные комнаты без раскрытия PIN-кода
    app.get('/api/room-meta', (_req, res) => {
      if (!this.lobbyState) {
        res.status(404).json({ active: false });
        return;
      }
      const guest = this.lobbyState.participants.find((p) => p.role === 'GUEST');
      const meta: PublicRoomMeta = {
        appName: 'EA FC 27 Fantasy Draft',
        active: true,
        requiresPin: true,
        hostName: this.lobbyState.hostName,
        phase: this.lobbyState.phase,
        formationId: this.lobbyState.formationId,
        controlMode: this.lobbyState.controlMode,
        guestConnected: Boolean(guest?.connected),
        spectatorCount: this.spectatorSocketIds.size,
      };
      res.json(meta);
    });

    app.get('/api/health', (_req, res) => {
      res.json({
        ok: true,
        port: this.lobbyState?.port ?? null,
      });
    });

    // Раздача собранного фронтенда Vite (dist/) для подключения друга из любого браузера
    if (fs.existsSync(this.options.distDir)) {
      const assets = new Map<string, Buffer>();
      const assetsDir = path.join(this.options.distDir, 'assets');
      if (fs.existsSync(assetsDir)) {
        for (const name of fs.readdirSync(assetsDir)) {
          if (!/\.(?:js|css)$/.test(name)) continue;
          assets.set('/assets/' + name, gzipSync(fs.readFileSync(path.join(assetsDir, name))));
        }
      }
      app.use((req, res, next) => {
        const compressed = assets.get(req.path);
        if (!compressed || !req.acceptsEncodings('gzip')) return next();
        res.vary('Accept-Encoding');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        res.type(path.extname(req.path)).send(compressed);
      });
      app.use(express.static(this.options.distDir));
    }

    // SPA fallback (работает одинаково в Express 4 и Express 5)
    app.use((req, res, next) => {
      if (
        req.method !== 'GET' ||
        req.path.startsWith('/api') ||
        req.path.startsWith('/socket.io') ||
        req.path.startsWith('/cards')
      ) {
        next();
        return;
      }
      const indexHtmlPath = path.join(this.options.distDir, 'index.html');
      if (fs.existsSync(indexHtmlPath)) {
        res.type('html').send(fs.readFileSync(indexHtmlPath, 'utf8').replace('<head>', '<head><base href="/">'));
        return;
      }
      res
        .status(503)
        .type('html')
        .send(
          '<!doctype html><html lang="ru"><meta charset="utf-8"><body style="background:#080c16;color:#e2e8f0;font-family:sans-serif;padding:40px"><h2>Фронтенд не собран</h2><p>Запустите <code>npm run build</code> на ПК хоста, чтобы раздавать веб-интерфейс клиентам по сети.</p></body></html>',
        );
    });

    const httpServer = http.createServer(app);
    const io = new SocketIOServer(httpServer, {
      cors: {
        origin: true,
        credentials: true,
      },
      // Пакет хоста содержит все карты Пандоры и превышает стандартный лимит 1 МБ.
      maxHttpBufferSize: 8 * 1024 * 1024,
      perMessageDeflate: true,
      pingInterval: 10000,
      pingTimeout: 60000,
    });

    const preferredPort = request.port ?? DEFAULT_SERVER_PORT;
    const boundPort = await listenOnAvailablePort(httpServer, preferredPort);

    const roomPin = generateRoomPin();
    const spectatorCode = generateSpectatorCode();
    const hostToken = crypto.randomBytes(16).toString('hex');
    const hostName = request.hostName.trim() || 'Хост';
    const formationId: FormationId =
      request.formationId && request.formationId in FORMATIONS ? request.formationId : '4-2-1-3';
    const controlMode: ControlMode = request.controlMode ?? 'PLAYERS';
    const hostSide: PlayerSide = request.hostSide ?? 'RED';

    const addresses = discoverNetworkAddresses(boundPort, roomPin, spectatorCode);
    const primaryLanUrl = addresses[0]?.url ?? `http://localhost:${boundPort}/?pin=${roomPin}`;
    const primaryLanWatchUrl =
      addresses[0]?.watchUrl ?? `http://localhost:${boundPort}/?watch=${spectatorCode}`;

    const initialTunnel: TunnelState = {
      status: 'IDLE',
      downloadUrl: CLOUDFLARED_DOWNLOAD_URL,
      recommendedDir: this.options.recommendedCloudflaredDir,
    };

    const settings = normalizeDraftFormationSettings(
      {
        ...DEFAULT_DRAFT_SETTINGS,
        ...request.settings,
        formationId,
        appMode: 'ONLINE' as const,
        initialControlMode: controlMode,
      },
      formationId,
    );

    this.httpServer = httpServer;
    this.io = io;
    this.hostToken = hostToken;
    this.spectatorCode = spectatorCode;
    this.spectatorSocketIds.clear();
    this.stateVersion = 1;
    this.spectatorSnapshotCache = null;
    this.draftState = null;
    this.customPack = request.customPack ?? null;
    this.registerPackImages(this.customPack);
    this.lobbyState = {
      phase: 'LOBBY',
      roomPin,
      spectatorCode,
      spectatorCount: 0,
      port: boundPort,
      appMode: 'ONLINE',
      controlMode,
      formationId,
      hostSide,
      hostName,
      guestName: null,
      participants: [],
      addresses,
      primaryLanUrl,
      primaryLanWatchUrl,
      tunnel: initialTunnel,
      settings,
      hasCustomPack: Boolean(this.customPack),
    };

    this.registerSocketHandlers(io);

    return this.getRoomStartInfo()!;
  }

  public async startTunnel(provider: PublicProvider = 'auto'): Promise<TunnelState> {
    const room = this.lobbyState;
    const base = { downloadUrl: CLOUDFLARED_DOWNLOAD_URL, recommendedDir: this.options.recommendedCloudflaredDir };
    if (!room) return { ...base, status: 'ERROR', error: 'Сначала создайте комнату.' };
    const generation = ++this.tunnelGeneration;
    this.updateTunnelState({ ...base, status: 'STARTING', provider });
    let next: TunnelState;
    try {
      const result = await this.publicTunnel.startPublicTunnel(room.port, provider);
      next = {
        ...base,
        status: 'ACTIVE',
        provider: result.provider,
        rawUrl: result.url,
        url: result.url + '/?pin=' + room.roomPin,
        watchUrl: result.url + '/?watch=' + this.spectatorCode,
      };
    } catch (error) {
      next = { ...base, status: 'ERROR', error: error instanceof Error ? error.message : 'Ошибка подключения' };
    }
    if (generation === this.tunnelGeneration) this.updateTunnelState(next);
    return this.lobbyState?.tunnel ?? next;
  }

  public stopTunnel(): TunnelState {
    ++this.tunnelGeneration;
    this.publicTunnel.stopPublicTunnel();
    const idle: TunnelState = { status: 'IDLE', downloadUrl: CLOUDFLARED_DOWNLOAD_URL,
      recommendedDir: this.options.recommendedCloudflaredDir };
    this.updateTunnelState(idle);
    return idle;
  }

  /** Полностью останавливает сервер, таймер и туннель */
  public async stop(): Promise<void> {
    this.stopTimerLoop();
    await this.stopTunnel();

    if (this.io) {
      this.io.emit('room:closed', { reason: 'Хост закрыл комнату.' });
      await new Promise<void>((resolve) => {
        this.io?.close(() => resolve());
      });
      this.io = null;
    }

    if (this.httpServer) {
      await new Promise<void>((resolve) => {
        this.httpServer?.close(() => resolve());
      });
      this.httpServer = null;
    }

    this.lobbyState = null;
    this.draftState = null;
    this.customPack = null;
    this.hostToken = '';
    this.spectatorCode = '';
    this.spectatorSocketIds.clear();
    this.stateVersion = 0;
    this.spectatorSnapshotCache = null;
  }

  private updateTunnelState(nextTunnel: TunnelState): void {
    if (!this.lobbyState) {
      return;
    }
    this.lobbyState = {
      ...this.lobbyState,
      tunnel: nextTunnel,
    };
    this.options.onTunnelUpdated?.(nextTunnel);
    this.broadcastSnapshot();
  }

  private broadcastSnapshot(): void {
    this.scheduleIntroEndIfNeeded();
    this.stateVersion += 1;
    this.spectatorSnapshotCache = null;
    if (!this.io || !this.lobbyState) {
      return;
    }
    const playerSnapshot = this.getSnapshot();
    if (playerSnapshot) {
      this.io.to(PLAYERS_ROOM).emit('room:snapshot', playerSnapshot);
    }
    if (this.spectatorSocketIds.size > 0) {
      const spectatorSnapshot = this.getSpectatorSnapshot();
      if (spectatorSnapshot) {
        this.io.to(SPECTATORS_ROOM).emit('room:snapshot', spectatorSnapshot);
      }
    }
  }

  private scheduleIntroEndIfNeeded(): void {
    if (this.introEndTimer) {
      clearTimeout(this.introEndTimer);
      this.introEndTimer = null;
    }
    const draft = this.draftState;
    if (!draft || !isRoundIntroActive(draft, Date.now())) {
      return;
    }
    const delayMs = Math.max(15, draft.roundIntroUntil! - Date.now() + 20);
    this.introEndTimer = setTimeout(() => {
      this.introEndTimer = null;
      if (!this.lobbyState || this.lobbyState.phase !== 'DRAFTING' || !this.draftState) {
        return;
      }
      if (!this.draftState.roundIntroUntil) return;
      const result = applyDraftAction(
        this.draftState,
        { type: 'TICK_TIMER', deltaMs: 0 },
        { isHost: true },
        Date.now(),
      );
      if (result.ok && result.state !== this.draftState) {
        this.draftState = result.state;
        this.broadcastSnapshot();
      }
    }, delayMs);
  }

  private startTimerLoop(): void {
    this.stopTimerLoop();
    let tickCount = 0;
    this.timerInterval = setInterval(() => {
      if (!this.lobbyState || this.lobbyState.phase !== 'DRAFTING' || !this.draftState) {
        return;
      }
      if (this.draftState.status !== 'IN_PROGRESS' || this.draftState.isPaused) {
        return;
      }
      const prevSide = this.draftState.currentTurn?.side;
      const prevRemaining = prevSide ? this.draftState.players[prevSide].timeRemainingMs : 0;
      const prevDebuff = this.draftState.timeoutDebuff ?? null;
      const prevIntroUntil = this.draftState.roundIntroUntil ?? null;
      const result = applyDraftAction(
        this.draftState,
        { type: 'TICK_TIMER', deltaMs: 0 },
        { isHost: true }, Date.now(),
      );
      if (result.ok && result.state !== this.draftState) {
        this.draftState = result.state;
        const introJustEnded = Boolean(prevIntroUntil) && !result.state.roundIntroUntil;
        if (introJustEnded) {
          this.broadcastSnapshot();
          return;
        }
        tickCount += 1;
        const { id, players, currentTurn } = result.state;
        const nowRemaining = currentTurn ? players[currentTurn.side].timeRemainingMs : 0;
        const justExpired = prevRemaining > 0 && nowRemaining === 0;
        const debuffTriggered = !prevDebuff && Boolean(result.state.timeoutDebuff);
        // При срабатывании дебаффа немедленно рассылаем полный компактный снапшот
        if (debuffTriggered) {
          this.broadcastSnapshot();
          return;
        }
        // Шлём синхронизацию часов только раз в 10 сек (heartbeat) или в момент 00:00 — без 1-секундного спама
        if (currentTurn && (tickCount % 10 === 0 || justExpired)) {
          this.io?.volatile.emit('draft:clock', {
            id,
            side: currentTurn.side,
            remaining: nowRemaining,
            hostNow: Date.now(),
            turnEndsAt: Date.now() + nowRemaining,
          });
        }
      }
    }, 1000);
  }

  private stopTimerLoop(): void {
    if (this.introEndTimer) {
      clearTimeout(this.introEndTimer);
      this.introEndTimer = null;
    }
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  private getParticipantBySocket(socket: Socket): ConnectedParticipant | undefined {
    if (!this.lobbyState || socket.data.role === 'SPECTATOR') {
      return undefined;
    }
    const clientId = socket.data.clientId as string | undefined;
    if (!clientId) {
      return undefined;
    }
    return this.lobbyState.participants.find(
      (p) => p.clientId === clientId && p.socketId === socket.id && p.role === socket.data.role,
    );
  }

  private registerSocketHandlers(io: SocketIOServer): void {
    io.on('connection', (socket) => {
      socket.on('room:watch', (payload: WatchRoomPayload, ack?: (res: WatchRoomAck) => void) => {
        const respond = (response: WatchRoomAck) => {
          if (typeof ack === 'function') {
            ack(response);
          }
        };

        if (!this.lobbyState || !this.spectatorCode) {
          respond({ ok: false, error: 'ROOM_CLOSED', message: 'Комната уже закрыта.' });
          return;
        }

        if (socket.data.role && socket.data.role !== 'SPECTATOR') {
          respond({ ok: false, error: 'ROOM_CLOSED', message: 'Сокет уже подключён как игрок.' });
          return;
        }

        const watchCode = String(payload?.watchCode ?? '').trim().toUpperCase();
        if (!watchCode || watchCode !== this.spectatorCode.toUpperCase()) {
          respond({
            ok: false,
            error: 'INVALID_WATCH_CODE',
            message: 'Неверный код наблюдателя или ссылка устарела.',
          });
          return;
        }

        socket.data.role = 'SPECTATOR';
        socket.data.clientId = '';
        void socket.join(SPECTATORS_ROOM);
        this.spectatorSocketIds.add(socket.id);
        this.broadcastSnapshot();

        const snapshot = this.getSpectatorSnapshot()!;
        respond({
          ok: true,
          identity: {
            clientId: '',
            name: 'Наблюдатель',
            isHost: false,
            side: 'RED',
            role: 'SPECTATOR',
          },
          snapshot,
        });
      });

      socket.on('room:join', (payload: JoinRoomPayload, ack?: (res: JoinRoomAck) => void) => {
        const respond = (response: JoinRoomAck) => {
          if (typeof ack === 'function') {
            ack(response);
          }
        };

        if (!this.lobbyState) {
          respond({ ok: false, error: 'ROOM_CLOSED', message: 'Комната уже закрыта.' });
          return;
        }

        const pin = String(payload?.pin ?? '').trim();
        if (pin !== this.lobbyState.roomPin) {
          respond({
            ok: false,
            error: 'INVALID_PIN',
            message: 'Неверный 4-значный PIN-код комнаты.',
          });
          return;
        }

        const cleanName = String(payload?.name ?? '').trim();
        const isHost = Boolean(payload?.hostToken && payload.hostToken === this.hostToken);
        if (socket.data.role || (payload?.hostToken && !isHost)) {
          respond({ ok: false, error: 'ROOM_CLOSED', message: 'Недействительное приглашение.' });
          return;
        }
        if (!cleanName && !isHost) {
          respond({
            ok: false,
            error: 'INVALID_NAME',
            message: 'Введите ваш игровой ник перед входом.',
          });
          return;
        }

        const clientId = String(payload?.clientId ?? '').trim() || socket.id;
        const now = new Date().toISOString();

        if (isHost) {
          const resolvedHostName = cleanName || this.lobbyState.hostName || 'Хост';
          this.lobbyState.hostName = resolvedHostName;
          const existingHost = this.lobbyState.participants.find((p) => p.role === 'HOST');

          if (existingHost) {
            const previousSocketId = existingHost.socketId;
            existingHost.clientId = clientId;
            existingHost.socketId = socket.id;
            existingHost.name = resolvedHostName;
            existingHost.connected = true;
            existingHost.side = this.lobbyState.hostSide;

            if (previousSocketId && previousSocketId !== socket.id) {
              io.sockets.sockets.get(previousSocketId)?.disconnect(true);
            }
          } else {
            this.lobbyState.participants.push({
              clientId,
              socketId: socket.id,
              name: resolvedHostName,
              role: 'HOST',
              side: this.lobbyState.hostSide,
              ready: false,
              connected: true,
              connectedAt: now,
            });
          }

          socket.data.clientId = clientId;
          socket.data.role = 'HOST';
          void socket.join(PLAYERS_ROOM);

          const snapshot = this.getSnapshot()!;
          respond({
            ok: true,
            identity: {
              clientId,
              name: resolvedHostName,
              isHost: true,
              side: this.lobbyState.hostSide,
              role: 'HOST',
            },
            snapshot,
          });
          this.broadcastSnapshot();
          return;
        }

        // Подключение / переподключение (F5) гостя
        const guestSide = getOppositeSide(this.lobbyState.hostSide);
        const existingGuest = this.lobbyState.participants.find((p) => p.role === 'GUEST');

        if (existingGuest) {
          const sameClient = existingGuest.clientId === clientId;
          if (!sameClient && existingGuest.connected) {
            respond({
              ok: false,
              error: 'ROOM_FULL',
              message: 'В комнате уже подключён второй игрок (2/2).',
            });
            return;
          }

          const previousSocketId = existingGuest.socketId;
          existingGuest.clientId = clientId;
          existingGuest.socketId = socket.id;
          existingGuest.name = cleanName || existingGuest.name;
          existingGuest.connected = true;
          existingGuest.side = guestSide;
          this.lobbyState.guestName = existingGuest.name;

          if (previousSocketId && previousSocketId !== socket.id) {
            io.sockets.sockets.get(previousSocketId)?.disconnect(true);
          }

          socket.data.clientId = clientId;
          socket.data.role = 'GUEST';
          void socket.join(PLAYERS_ROOM);

          const snapshot = this.getSnapshot()!;
          respond({
            ok: true,
            identity: {
              clientId,
              name: existingGuest.name,
              isHost: false,
              side: existingGuest.side,
              role: 'GUEST',
            },
            snapshot,
          });
          this.broadcastSnapshot();
          return;
        }

        const newGuest: ConnectedParticipant = {
          clientId,
          socketId: socket.id,
          name: cleanName,
          role: 'GUEST',
          side: guestSide,
          ready: false,
          connected: true,
          connectedAt: now,
        };
        this.lobbyState.participants.push(newGuest);
        this.lobbyState.guestName = cleanName;

        socket.data.clientId = clientId;
        socket.data.role = 'GUEST';
        void socket.join(PLAYERS_ROOM);

        const snapshot = this.getSnapshot()!;
        respond({
          ok: true,
          identity: {
            clientId,
            name: cleanName,
            isHost: false,
            side: guestSide,
            role: 'GUEST',
          },
          snapshot,
        });
        this.broadcastSnapshot();
      });

      socket.on(
        'lobby:setReady',
        (payload: { ready: boolean }, ack?: (res: SocketSimpleAck) => void) => {
          const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant) {
            respond({ ok: false, error: 'UNAUTHORIZED', message: 'Вы не авторизованы в комнате.' });
            return;
          }
          if (this.lobbyState.phase !== 'LOBBY') {
            respond({ ok: false, error: 'ALREADY_STARTED', message: 'Драфт уже запущен.' });
            return;
          }
          participant.ready = Boolean(payload?.ready);
          this.broadcastSnapshot();
          respond({ ok: true });
        },
      );

      socket.on(
        'lobby:updateName',
        (payload: { name: string }, ack?: (res: SocketSimpleAck) => void) => {
          const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant) {
            respond({ ok: false, error: 'UNAUTHORIZED', message: 'Вы не авторизованы в комнате.' });
            return;
          }
          const cleanName = String(payload?.name ?? '').trim();
          if (!cleanName) {
            respond({ ok: false, error: 'INVALID_NAME', message: 'Имя не может быть пустым.' });
            return;
          }
          participant.name = cleanName;
          if (participant.role === 'HOST') {
            this.lobbyState.hostName = cleanName;
          } else if (participant.role === 'GUEST') {
            this.lobbyState.guestName = cleanName;
          }
          this.broadcastSnapshot();
          respond({ ok: true });
        },
      );

      socket.on(
        'lobby:setSide',
        (payload: { hostSide: PlayerSide }, ack?: (res: SocketSimpleAck) => void) => {
          const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant || participant.role !== 'HOST') {
            respond({
              ok: false,
              error: 'UNAUTHORIZED',
              message: 'Выбирать стороны может только хост.',
            });
            return;
          }
          if (this.lobbyState.phase !== 'LOBBY') {
            respond({ ok: false, error: 'ALREADY_STARTED', message: 'Драфт уже запущен.' });
            return;
          }
          const side: PlayerSide = payload?.hostSide === 'BLUE' ? 'BLUE' : 'RED';
          this.applyHostSide(side);
          this.broadcastSnapshot();
          respond({ ok: true, hostSide: side });
        },
      );

      socket.on('lobby:randomizeSides', (ack?: (res: SocketSimpleAck) => void) => {
        const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
        const participant = this.getParticipantBySocket(socket);
        if (!this.lobbyState || !participant || participant.role !== 'HOST') {
          respond({
            ok: false,
            error: 'UNAUTHORIZED',
            message: 'Проводить жребий сторон может только хост.',
          });
          return;
        }
        if (this.lobbyState.phase !== 'LOBBY') {
          respond({ ok: false, error: 'ALREADY_STARTED', message: 'Драфт уже запущен.' });
          return;
        }
        const side: PlayerSide = crypto.randomInt(0, 2) === 0 ? 'RED' : 'BLUE';
        this.applyHostSide(side);
        this.broadcastSnapshot();
        respond({ ok: true, hostSide: side });
      });

      socket.on(
        'lobby:setControlMode',
        (payload: { controlMode: ControlMode }, ack?: (res: SocketSimpleAck) => void) => {
          const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant || participant.role !== 'HOST') {
            respond({
              ok: false,
              error: 'UNAUTHORIZED',
              message: 'Менять режим управления может только хост.',
            });
            return;
          }
          const nextMode: ControlMode =
            payload?.controlMode === 'HOST_ONLY' ? 'HOST_ONLY' : 'PLAYERS';
          this.lobbyState.controlMode = nextMode;
          this.lobbyState.settings = {
            ...this.lobbyState.settings,
            initialControlMode: nextMode,
          };

          if (this.lobbyState.phase === 'DRAFTING' && this.draftState) {
            const res = applyDraftAction(
              this.draftState,
              { type: 'SET_CONTROL_MODE', controlMode: nextMode },
              { isHost: true, actorSide: participant.side }, Date.now(),
            );
            if (res.ok) {
              this.draftState = res.state;
            }
          }

          this.broadcastSnapshot();
          respond({ ok: true });
        },
      );

      socket.on(
        'lobby:setFormation',
        (payload: { formationId: FormationId }, ack?: (res: SocketSimpleAck) => void) => {
          const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant || participant.role !== 'HOST') {
            respond({
              ok: false,
              error: 'UNAUTHORIZED',
              message: 'Менять тактическую схему может только хост.',
            });
            return;
          }
          if (this.lobbyState.phase !== 'LOBBY') {
            respond({ ok: false, error: 'ALREADY_STARTED', message: 'Драфт уже запущен.' });
            return;
          }
          if (!payload?.formationId || !(payload.formationId in FORMATIONS)) {
            respond({ ok: false, error: 'INVALID_FORMATION', message: 'Неизвестная схема.' });
            return;
          }
          this.lobbyState.formationId = payload.formationId;
          this.lobbyState.settings = {
            ...this.lobbyState.settings,
            formationId: payload.formationId,
            useIndividualFormations: false,
            redFormationId: payload.formationId,
            blueFormationId: payload.formationId,
          };
          if (this.customPack && this.customPack.formationId !== payload.formationId) {
            this.customPack = null;
            this.lobbyState.hasCustomPack = false;
          }
          this.broadcastSnapshot();
          respond({ ok: true });
        },
      );

      socket.on(
        'lobby:updateConfig',
        (
          payload: { settings?: Partial<DraftSettings>; customPack?: GeneratedDraftPack | null },
          ack?: (res: SocketSimpleAck) => void,
        ) => {
          const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant || participant.role !== 'HOST') {
            respond({
              ok: false,
              error: 'UNAUTHORIZED',
              message: 'Изменять настройки комнаты может только хост.',
            });
            return;
          }
          if (this.lobbyState.phase !== 'LOBBY') {
            respond({ ok: false, error: 'ALREADY_STARTED', message: 'Драфт уже запущен.' });
            return;
          }

          if (payload?.settings) {
            const merged = normalizeDraftFormationSettings({
              ...this.lobbyState.settings,
              ...payload.settings,
              appMode: 'ONLINE',
            });
            this.lobbyState.settings = merged;
            this.lobbyState.formationId = merged.formationId;
            this.lobbyState.controlMode = merged.initialControlMode;
          }

          if (payload && 'customPack' in payload) {
            this.customPack = payload.customPack ?? null;
            this.registerPackImages(this.customPack);
            this.lobbyState.hasCustomPack = Boolean(this.customPack);
          }

          this.broadcastSnapshot();
          respond({ ok: true });
        },
      );

      socket.on(
        'lobby:startDraft',
        (
          payload: { seed?: number; customPack?: GeneratedDraftPack | null } | undefined,
          ack?: (res: SocketSimpleAck) => void,
        ) => {
          const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant || participant.role !== 'HOST') {
            respond({
              ok: false,
              error: 'UNAUTHORIZED',
              message: 'Запускать драфт может только хост.',
            });
            return;
          }

          const hostParticipant = this.lobbyState.participants.find((p) => p.role === 'HOST');
          const guestParticipant = this.lobbyState.participants.find((p) => p.role === 'GUEST');

          const hostLabel = hostParticipant?.name ?? this.lobbyState.hostName;
          const guestLabel =
            guestParticipant?.name ??
            this.lobbyState.guestName ??
            (this.lobbyState.hostSide === 'RED' ? 'Синий' : 'Красный');

          const redName = this.lobbyState.hostSide === 'RED' ? hostLabel : guestLabel;
          const blueName = this.lobbyState.hostSide === 'BLUE' ? hostLabel : guestLabel;

          const activePack =
            payload?.customPack !== undefined ? payload.customPack : this.customPack;
          this.registerPackImages(activePack);

          const startSettings = normalizeDraftFormationSettings(
            {
              ...this.lobbyState.settings,
              formationId: this.lobbyState.formationId,
              initialControlMode: this.lobbyState.controlMode,
              appMode: 'ONLINE',
              redName,
              blueName,
            },
            this.lobbyState.formationId,
          );
          const validatedPack =
            activePack && activePack.formationId === startSettings.formationId
              ? activePack
              : undefined;

          this.draftState = createInitialDraftState({
            settings: startSettings,
            pack: startSettings.formationSelectionMode === 'veto' ? undefined : validatedPack,
            sourceCards: this.options.getSourceCards?.(),
            seed: payload?.seed ?? Date.now() % 1000000,
          });
          this.lobbyState.phase = 'DRAFTING';
          this.startTimerLoop();
          this.broadcastSnapshot();
          respond({ ok: true });
        },
      );

      socket.on('lobby:returnToLobby', (ack?: (res: SocketSimpleAck) => void) => {
        const respond = (res: SocketSimpleAck) => typeof ack === 'function' && ack(res);
        const participant = this.getParticipantBySocket(socket);
        if (!this.lobbyState || !participant || participant.role !== 'HOST') {
          respond({
            ok: false,
            error: 'UNAUTHORIZED',
            message: 'Возвращаться в лобби может только хост.',
          });
          return;
        }
        this.stopTimerLoop();
        this.lobbyState.phase = 'LOBBY';
        this.draftState = null;
        for (const member of this.lobbyState.participants) {
          member.ready = false;
        }
        this.broadcastSnapshot();
        respond({ ok: true });
      });

      socket.on(
        'draft:action',
        (action: DraftAction, ack?: (res: SocketDraftActionAck) => void) => {
          const respond = (res: SocketDraftActionAck) => typeof ack === 'function' && ack(res);
          const participant = this.getParticipantBySocket(socket);
          if (!this.lobbyState || !participant) {
            respond({
              ok: false,
              error: 'UNAUTHORIZED_ACTION',
              message: 'Вы не авторизованы в комнате.',
            });
            return;
          }
          if (this.lobbyState.phase !== 'DRAFTING' || !this.draftState) {
            respond({
              ok: false,
              error: 'NO_ACTIVE_DRAFT',
              message: 'Активный драфт не запущен.',
            });
            return;
          }

          const actor: ActionActor = {
            isHost: participant.role === 'HOST',
            actorSide: participant.side,
          };

          if (action.type === 'TICK_TIMER') {
            respond({ ok: false, error: 'UNAUTHORIZED_ACTION', message: 'Таймер управляется сервером.' });
            return;
          }
          const hadRoundsBefore = this.draftState.rounds.length > 0;
          const applyOptions =
            this.draftState.status === 'FORMATION_VETO'
              ? { sourceCards: this.options.getSourceCards?.() }
              : undefined;
          const result = applyDraftAction(this.draftState, action, actor, Date.now(), applyOptions);
          if (!result.ok) {
            respond({
              ok: false,
              error: result.error,
              message: result.message,
            });
            return;
          }

          if (!hadRoundsBefore && result.state.rounds.length > 0) {
            for (const round of result.state.rounds) {
              this.imageCache.registerCards(round.cards);
              this.futDbAssetCache.registerCards(round.cards);
            }
            this.imageCache.registerCards(result.state.pandoraPool.good);
            this.imageCache.registerCards(result.state.pandoraPool.weak);
            this.futDbAssetCache.registerCards(result.state.pandoraPool.good);
            this.futDbAssetCache.registerCards(result.state.pandoraPool.weak);
          }

          this.draftState = result.state;
          this.lobbyState.controlMode = result.state.controlMode;
          if (result.state.formation.id !== this.lobbyState.formationId) {
            this.lobbyState.formationId = result.state.formation.id;
            this.lobbyState.settings = result.state.settings;
          }
          this.broadcastSnapshot();
          respond({
            ok: true,
            awaitingSlotSelection: result.awaitingSlotSelection,
          });
        },
      );

      socket.on('disconnect', () => {
        if (!this.lobbyState) {
          return;
        }
        if (this.spectatorSocketIds.delete(socket.id)) {
          this.broadcastSnapshot();
          return;
        }
        const participant = this.lobbyState.participants.find((p) => p.socketId === socket.id);
        if (participant) {
          participant.connected = false;
          this.broadcastSnapshot();
        }
      });
    });
  }

  private applyHostSide(hostSide: PlayerSide): void {
    if (!this.lobbyState) {
      return;
    }
    this.lobbyState.hostSide = hostSide;
    const guestSide = getOppositeSide(hostSide);
    for (const participant of this.lobbyState.participants) {
      if (participant.role === 'HOST') {
        participant.side = hostSide;
      } else if (participant.role === 'GUEST') {
        participant.side = guestSide;
      }
    }
  }
}
