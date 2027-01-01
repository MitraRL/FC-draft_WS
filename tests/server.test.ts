import fs from 'node:fs';
import { generateDraftPack } from '../shared/data/mockCards';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { io, type Socket } from 'socket.io-client';
import {
  DraftRoomServer,
  discoverNetworkAddresses,
  generateRoomPin,
} from '../electron/server';
import type {
  JoinRoomAck,
  JoinRoomPayload,
  PublicRoomMeta,
  RoomSnapshot,
  SocketDraftActionAck,
  SocketSimpleAck,
  WatchRoomAck,
} from '../shared/types';
import { getWatchCodeFromCurrentUrl, parseInviteUrl } from '../src/utils/inviteUrl';

const activeServers: DraftRoomServer[] = [];
const activeSockets: Socket[] = [];

function createTestServer(overrides?: { cloudflaredSearchDirs?: string[] }): DraftRoomServer {
  const server = new DraftRoomServer({
    distDir: path.resolve(process.cwd(), 'dist'),
    cardsDirs: [path.resolve(process.cwd(), 'public', 'cards')],
    cloudflaredSearchDirs: overrides?.cloudflaredSearchDirs ?? [],
    recommendedCloudflaredDir: process.cwd(),
  });
  activeServers.push(server);
  return server;
}

function connectSocket(url: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = io(url, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 5000,
    });
    activeSockets.push(socket);
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', (err) => reject(err));
  });
}

function emitWithAck<TRes>(socket: Socket, event: string, payload?: unknown): Promise<TRes> {
  return new Promise((resolve) => {
    if (payload === undefined) {
      socket.emit(event, (res: TRes) => resolve(res));
    } else {
      socket.emit(event, payload, (res: TRes) => resolve(res));
    }
  });
}

function waitForSnapshot(
  socket: Socket,
  predicate: (snapshot: RoomSnapshot) => boolean,
  timeoutMs = 3000,
): Promise<RoomSnapshot> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off('room:snapshot', onSnapshot);
      reject(new Error('Таймаут ожидания room:snapshot'));
    }, timeoutMs);

    const onSnapshot = (snapshot: RoomSnapshot) => {
      if (predicate(snapshot)) {
        clearTimeout(timer);
        socket.off('room:snapshot', onSnapshot);
        resolve(snapshot);
      }
    };

    socket.on('room:snapshot', onSnapshot);
  });
}

afterEach(async () => {
  for (const sock of activeSockets.splice(0)) {
    sock.removeAllListeners();
    sock.disconnect();
  }
  for (const srv of activeServers.splice(0)) {
    await srv.stop();
  }
});

describe('parseInviteUrl & сетевые утилиты', () => {
  it('корректно разбирает LAN/VPN ссылки, trycloudflare.com и ручной PIN', () => {
    expect(parseInviteUrl('http://26.14.55.10:3742/?pin=4829')).toEqual({
      ok: true,
      serverUrl: 'http://26.14.55.10:3742',
      pin: '4829',
    });

    expect(parseInviteUrl('https://cool-draft.trycloudflare.com/?pin=1234')).toEqual({
      ok: true,
      serverUrl: 'https://cool-draft.trycloudflare.com',
      pin: '1234',
    });

    expect(parseInviteUrl('192.168.1.44:3742?pin=9090')).toEqual({
      ok: true,
      serverUrl: 'http://192.168.1.44:3742',
      pin: '9090',
    });

    expect(parseInviteUrl('cool-draft.trycloudflare.com', '7777')).toEqual({
      ok: true,
      serverUrl: 'https://cool-draft.trycloudflare.com',
      pin: '7777',
    });

    expect(parseInviteUrl('http://192.168.1.44:3742').ok).toBe(false);
    expect(parseInviteUrl('').ok).toBe(false);
  });

  it('генерирует 4-значный PIN и вшивает его во все обнаруженные адреса', () => {
    const pin = generateRoomPin();
    expect(pin).toMatch(/^\d{4}$/);

    const addresses = discoverNetworkAddresses(3742, pin);
    expect(addresses.length).toBeGreaterThanOrEqual(1);
    expect(addresses.some((a) => a.kind === 'localhost')).toBe(true);
    for (const addr of addresses) {
      expect(addr.url).toContain(`?pin=${pin}`);
    }
  });
});

describe('DraftRoomServer — Express + Socket.IO, PIN-защита, переподключение (F5) и авторитарный драфт', () => {
  it('раздаёт /api/room-meta без PIN, проверяет PIN, проводит лобби, драфт и переподключение после F5', async () => {
    const server = createTestServer();
    const started = await server.start({
      hostName: 'HostBoss',
      formationId: '4-2-1-3',
      controlMode: 'PLAYERS',
      port: 0,
      settings: { roundIntroMs: 0 },
    });

    expect(started.port).toBeGreaterThan(0);
    expect(started.roomPin).toMatch(/^\d{4}$/);

    // 1. Проверяем HTTP endpoint /api/room-meta (PIN не должен утекать в JSON)
    const metaRes = await fetch(`${started.localUrl}/api/room-meta`);
    expect(metaRes.ok).toBe(true);
    const meta = (await metaRes.json()) as PublicRoomMeta;
    expect(meta.active).toBe(true);
    expect(meta.hostName).toBe('HostBoss');
    expect(meta.requiresPin).toBe(true);
    expect(JSON.stringify(meta)).not.toContain(started.roomPin);

    // 2. Проверяем защиту 4-значным PIN-кодом
    const intruder = await connectSocket(started.localUrl);
    const badJoin = await emitWithAck<JoinRoomAck>(intruder, 'room:join', {
      pin: started.roomPin === '0000' ? '9999' : '0000',
      name: 'Intruder',
      clientId: 'intruder-1',
    } satisfies JoinRoomPayload);
    expect(badJoin.ok).toBe(false);
    if (!badJoin.ok) {
      expect(badJoin.error).toBe('INVALID_PIN');
    }

    // 3. Хост и гость подключаются к комнате
    const hostSocket = await connectSocket(started.localUrl);
    const hostJoin = await emitWithAck<JoinRoomAck>(hostSocket, 'room:join', {
      pin: started.roomPin,
      name: 'HostBoss',
      clientId: 'host-client',
      hostToken: started.hostToken,
    } satisfies JoinRoomPayload);
    expect(hostJoin.ok).toBe(true);
    if (!hostJoin.ok) return;
    expect(hostJoin.identity.isHost).toBe(true);
    expect(hostJoin.identity.side).toBe('RED');

    const guestSocket = await connectSocket(started.localUrl);
    const guestJoin = await emitWithAck<JoinRoomAck>(guestSocket, 'room:join', {
      pin: started.roomPin,
      name: 'FriendAlex',
      clientId: 'guest-client-1',
    } satisfies JoinRoomPayload);
    expect(guestJoin.ok).toBe(true);
    if (!guestJoin.ok) return;
    expect(guestJoin.identity.isHost).toBe(false);
    expect(guestJoin.identity.side).toBe('BLUE');
    expect(JSON.stringify(guestJoin.snapshot)).not.toContain(started.hostToken);
    const deniedConfig = await emitWithAck<SocketSimpleAck>(guestSocket, 'lobby:updateConfig', {
      settings: { startingBudget: 500 }, hostToken: 'invalid',
    });
    expect(deniedConfig).toMatchObject({ ok: false, error: 'UNAUTHORIZED' });

    // Третий лишний игрок получает ROOM_FULL
    const thirdJoin = await emitWithAck<JoinRoomAck>(intruder, 'room:join', {
      pin: started.roomPin,
      name: 'ThirdWheel',
      clientId: 'third-client',
    } satisfies JoinRoomPayload);
    expect(thirdJoin.ok).toBe(false);
    if (!thirdJoin.ok) {
      expect(thirdJoin.error).toBe('ROOM_FULL');
    }

    // 4. Лобби: выбор стороны, готовность и запуск драфта
    const setSideRes = await emitWithAck<SocketSimpleAck>(hostSocket, 'lobby:setSide', {
      hostSide: 'RED',
    });
    expect(setSideRes.ok).toBe(true);

    expect(
      (await emitWithAck<SocketSimpleAck>(hostSocket, 'lobby:setReady', { ready: true })).ok,
    ).toBe(true);
    expect(
      (await emitWithAck<SocketSimpleAck>(guestSocket, 'lobby:setReady', { ready: true })).ok,
    ).toBe(true);

    const draftStartedPromise = waitForSnapshot(
      guestSocket,
      (snap) => snap.lobby.phase === 'DRAFTING' && snap.draft !== null,
    );
    const db = JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8'));
    const fullPack = generateDraftPack('4-2-1-3', { seed: 777 }, db.cards);
    expect(Buffer.byteLength(JSON.stringify(fullPack))).toBeGreaterThan(1_000_000);
    const startDraftRes = await emitWithAck<SocketSimpleAck>(hostSocket, 'lobby:startDraft', {
      customPack: fullPack,
      seed: 777,
    });
    expect(startDraftRes.ok).toBe(true);

    const startedSnap = await draftStartedPromise;
    expect(startedSnap.draft?.players.RED.name).toBe('HostBoss');
    expect(startedSnap.draft?.players.BLUE.name).toBe('FriendAlex');
    const card0 = startedSnap.draft!.rounds[0]!.cards[0]!;
    const card1 = startedSnap.draft!.rounds[0]!.cards[1]!;

    // 5. Авторитарная проверка хода в PLAYERS: сейчас ход RED -> гость (BLUE) получает отказ
    const guestEarlyBan = await emitWithAck<SocketDraftActionAck>(guestSocket, 'draft:action', {
      type: 'BAN_CARD',
      cardId: card0.id,
    });
    expect(guestEarlyBan.ok).toBe(false);
    if (!guestEarlyBan.ok) {
      expect(guestEarlyBan.error).toBe('WRONG_TURN_SIDE');
    }

    // Хост (RED) делает 1-й бан -> гость получает обновлённый стейт
    const afterBan1Promise = waitForSnapshot(
      guestSocket,
      (snap) => snap.draft?.rounds[0]?.bannedCardIds.includes(card0.id) === true,
    );
    const hostBan1 = await emitWithAck<SocketDraftActionAck>(hostSocket, 'draft:action', {
      type: 'BAN_CARD',
      cardId: card0.id,
    });
    expect(hostBan1.ok).toBe(true);
    const snapAfterBan1 = await afterBan1Promise;
    expect(snapAfterBan1.draft?.currentTurn?.side).toBe('BLUE');

    expect(snapAfterBan1.draft?.history).toEqual([]);
    expect(snapAfterBan1.draft?.canUndo).toBe(true);
    for (const type of ['TOGGLE_PAUSE', 'UNDO']) {
      const denied = await emitWithAck<SocketDraftActionAck>(guestSocket, 'draft:action', { type });
      expect(denied).toMatchObject({ ok: false, error: 'UNAUTHORIZED_ACTION' });
    }

    // 6. Симуляция F5 в браузере гостя + переключение на HOST_ONLY на лету
    guestSocket.disconnect();

    // Хост переключает режим в HOST_ONLY и делает ход за BLUE пока гость переподключается
    expect(
      (
        await emitWithAck<SocketSimpleAck>(hostSocket, 'lobby:setControlMode', {
          controlMode: 'HOST_ONLY',
        })
      ).ok,
    ).toBe(true);

    const hostPlaysBlue = await emitWithAck<SocketDraftActionAck>(hostSocket, 'draft:action', {
      type: 'BAN_CARD',
      cardId: card1.id,
    });
    expect(hostPlaysBlue.ok).toBe(true);

    // Гость открывает новое соединение после F5 с тем же clientId -> мгновенно получает актуальный стейт
    const pause = await emitWithAck<SocketDraftActionAck>(hostSocket, 'draft:action', { type: 'TOGGLE_PAUSE' });
    expect(pause.ok).toBe(true);
    const frozen = server.getSnapshot()?.draft?.players.RED.timeRemainingMs;
    const guestReconnected = await connectSocket(started.localUrl);
    const rejoinAck = await emitWithAck<JoinRoomAck>(guestReconnected, 'room:join', {
      pin: started.roomPin,
      name: 'FriendAlex',
      clientId: 'guest-client-1',
    } satisfies JoinRoomPayload);

    expect(rejoinAck.ok).toBe(true);
    if (!rejoinAck.ok) return;
    expect(rejoinAck.identity.side).toBe('BLUE');
    expect(rejoinAck.snapshot.lobby.phase).toBe('DRAFTING');
    expect(rejoinAck.snapshot.draft?.controlMode).toBe('HOST_ONLY');
    expect(rejoinAck.snapshot.draft?.rounds[0]?.bannedCardIds).toEqual([card0.id, card1.id]);

    expect(rejoinAck.snapshot.draft?.isPaused).toBe(true);
    expect(rejoinAck.snapshot.draft?.players.RED.timeRemainingMs).toBe(frozen);
    expect(rejoinAck.snapshot.draft?.history).toEqual([]);
    expect(rejoinAck.snapshot.draft?.lastActionLabel).toContain(card1.name);
    const resumed = await emitWithAck<SocketDraftActionAck>(hostSocket, 'draft:action', { type: 'TOGGLE_PAUSE' });
    expect(resumed.ok).toBe(true);
    const undone = await emitWithAck<SocketDraftActionAck>(hostSocket, 'draft:action', { type: 'UNDO' });
    expect(undone.ok).toBe(true);
    expect(server.getSnapshot()?.draft?.rounds[0]?.bannedCardIds).toEqual([card0.id]);
    // В режиме HOST_ONLY гость — наблюдатель и не может отправлять ходы
    const card2 = rejoinAck.snapshot.draft!.rounds[0]!.cards[2]!;
    const spectatorMove = await emitWithAck<SocketDraftActionAck>(
      guestReconnected,
      'draft:action',
      { type: 'BAN_CARD', cardId: card2.id },
    );
    expect(spectatorMove.ok).toBe(false);
    if (!spectatorMove.ok) {
      expect(spectatorMove.error).toBe('UNAUTHORIZED_ACTION');
    }
  });

  it('компактный снапшот (<< 250 КБ вместо 4+ МБ) и безопасный режим наблюдателя (?watch=CODE)', async () => {
    const db = JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8'));
    const fullPack = generateDraftPack('4-2-1-3', { seed: 901 }, db.cards);
    const fullPackBytes = Buffer.byteLength(JSON.stringify(fullPack));
    expect(fullPackBytes).toBeGreaterThan(1_000_000);

    const server = createTestServer();
    const started = await server.start({
      hostName: 'StreamHost',
      formationId: '4-2-1-3',
      controlMode: 'PLAYERS',
      port: 0,
      customPack: fullPack,
      settings: { roundIntroMs: 0 },
    });

    expect(started.spectatorCode).toMatch(/^[A-Z0-9]{8}$/);
    expect(started.spectatorCode).not.toBe(started.roomPin);
    expect(started.primaryLanWatchUrl).toContain(`?watch=${started.spectatorCode}`);

    const hostSocket = await connectSocket(started.localUrl);
    const hostJoin = await emitWithAck<JoinRoomAck>(hostSocket, 'room:join', {
      pin: started.roomPin,
      name: 'StreamHost',
      clientId: 'host-stream',
      hostToken: started.hostToken,
    } satisfies JoinRoomPayload);
    expect(hostJoin.ok).toBe(true);

    const guestSocket = await connectSocket(started.localUrl);
    const guestJoin = await emitWithAck<JoinRoomAck>(guestSocket, 'room:join', {
      pin: started.roomPin,
      name: 'GuestPlayer',
      clientId: 'guest-stream',
    } satisfies JoinRoomPayload);
    expect(guestJoin.ok).toBe(true);

    // 1. Защита кодов: неверный watchCode и PIN вместо watchCode отклоняются
    const badSpectator = await connectSocket(started.localUrl);
    const badWatch1 = await emitWithAck<WatchRoomAck>(badSpectator, 'room:watch', {
      watchCode: 'WRONGCOD',
    });
    expect(badWatch1).toMatchObject({ ok: false, error: 'INVALID_WATCH_CODE' });

    const badWatch2 = await emitWithAck<WatchRoomAck>(badSpectator, 'room:watch', {
      watchCode: started.roomPin,
    });
    expect(badWatch2).toMatchObject({ ok: false, error: 'INVALID_WATCH_CODE' });

    // spectatorCode нельзя использовать как PIN для room:join
    const crossJoin = await emitWithAck<JoinRoomAck>(badSpectator, 'room:join', {
      pin: started.spectatorCode,
      name: 'Sneaky',
      clientId: 'sneaky-1',
    });
    expect(crossJoin).toMatchObject({ ok: false, error: 'INVALID_PIN' });

    // 2. Валидное подключение наблюдателя увеличивает spectatorCount
    const hostSeesSpectator = waitForSnapshot(
      hostSocket,
      (snap) => snap.lobby.spectatorCount === 1,
    );
    const spectatorSocket = await connectSocket(started.localUrl);
    const watchAck = await emitWithAck<WatchRoomAck>(spectatorSocket, 'room:watch', {
      watchCode: started.spectatorCode,
    });
    expect(watchAck.ok).toBe(true);
    if (!watchAck.ok) return;
    expect(watchAck.identity.role).toBe('SPECTATOR');
    expect(watchAck.snapshot.lobby.spectatorCount).toBe(1);
    await hostSeesSpectator;

    const metaRes = await fetch(`${started.localUrl}/api/room-meta`);
    const meta = (await metaRes.json()) as PublicRoomMeta;
    expect(meta.spectatorCount).toBe(1);

    // 3. Запуск драфта (без передачи fullPack по Socket.IO — используется серверный customPack)
    const spectatorDraftStarted = waitForSnapshot(
      spectatorSocket,
      (snap) => snap.lobby.phase === 'DRAFTING' && snap.draft !== null,
    );
    const guestDraftStarted = waitForSnapshot(
      guestSocket,
      (snap) => snap.lobby.phase === 'DRAFTING' && snap.draft !== null,
    );
    const startRes = await emitWithAck<SocketSimpleAck>(hostSocket, 'lobby:startDraft', {
      seed: 901,
    });
    expect(startRes.ok).toBe(true);

    const [specSnap, guestSnap] = await Promise.all([spectatorDraftStarted, guestDraftStarted]);

    // 4. Проверяем размер компактного снапшота (цель: << 250 КБ) и отсутствие лишних данных
    const guestBytes = Buffer.byteLength(JSON.stringify(guestSnap));
    const specJson = JSON.stringify(specSnap);
    const specBytes = Buffer.byteLength(specJson);
    expect(guestBytes).toBeLessThan(200_000);
    expect(specBytes).toBeLessThan(200_000);

    // Активный раунд имеет 30 карт, будущие раунды — пустые массивы
    expect(specSnap.draft?.rounds[0]?.cards.length).toBe(30);
    for (let i = 1; i < (specSnap.draft?.rounds.length ?? 0); i += 1) {
      expect(specSnap.draft?.rounds[i]?.cards).toEqual([]);
    }
    expect(specSnap.draft?.pandoraPool).toEqual({ good: [], weak: [] });
    expect(specSnap.draft?.history).toEqual([]);
    expect(specSnap.draft?.future).toEqual([]);
    expect(specSnap.draft?.rounds[0]?.cards[0]?.sourceImageUrl).toBeUndefined();

    // 5. Безопасность: ноль утечек секретов в снапшоте наблюдателя
    expect(specJson).not.toContain(started.roomPin);
    expect(specJson).not.toContain(started.spectatorCode);
    expect(specJson).not.toContain(started.hostToken);
    expect(specJson).not.toContain('host-stream');
    expect(specJson).not.toContain('guest-stream');
    expect(specJson).not.toContain('?pin=');
    expect(specSnap.lobby.roomPin).toBe('');
    expect(specSnap.lobby.addresses).toEqual([]);

    // 6. Наблюдатель получает живой апдейт хода и НЕ может совершать мутации
    const card0 = specSnap.draft!.rounds[0]!.cards[0]!;
    const spectatorMutation1 = await emitWithAck<SocketDraftActionAck>(
      spectatorSocket,
      'draft:action',
      { type: 'BAN_CARD', cardId: card0.id },
    );
    expect(spectatorMutation1).toMatchObject({ ok: false, error: 'UNAUTHORIZED_ACTION' });

    const spectatorMutation2 = await emitWithAck<SocketSimpleAck>(
      spectatorSocket,
      'lobby:setReady',
      { ready: true },
    );
    expect(spectatorMutation2.ok).toBe(false);

    const spectatorMutation3 = await emitWithAck<JoinRoomAck>(spectatorSocket, 'room:join', {
      pin: started.roomPin,
      name: 'Hijack',
      clientId: 'hijack-1',
    });
    expect(spectatorMutation3.ok).toBe(false);

    const spectatorSeesBan = waitForSnapshot(
      spectatorSocket,
      (snap) => snap.draft?.rounds[0]?.bannedCardIds.includes(card0.id) === true,
    );
    const hostBan = await emitWithAck<SocketDraftActionAck>(hostSocket, 'draft:action', {
      type: 'BAN_CARD',
      cardId: card0.id,
    });
    expect(hostBan.ok).toBe(true);
    await spectatorSeesBan;

    // 7. Отключение наблюдателя уменьшает spectatorCount до 0
    const hostSeesZero = waitForSnapshot(
      hostSocket,
      (snap) => snap.lobby.spectatorCount === 0,
    );
    spectatorSocket.disconnect();
    await hostSeesZero;
    expect(server.getSpectatorCount()).toBe(0);
    expect(getWatchCodeFromCurrentUrl()).toBe('');
  });
});
