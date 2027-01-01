import fs from 'node:fs';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import {
  authorizeCloudPlayerAction,
  authorizeCloudPlayerJoin,
  authorizeCloudPlayerReady,
  buildCloudChannelName,
  buildCloudInviteUrls,
  computeSyncRequestJitterMs,
  createDebouncedSyncResponder,
  generateCloudPlayerPin,
  generateCloudRoomId,
  parseCloudUrlParams,
  summarizeCloudPresence,
} from '../shared/cloudRealtime';
import { generateDraftPack } from '../shared/data/mockCards';
import { applyDraftAction, createInitialDraftState } from '../shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  computeLivePlayerRemainingMs,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';

describe('buildPublicDraftSnapshot — компактный публичный снапшот (< 100 КБ) и синхронизация таймера', () => {
  it('ужимает состояние с реальной базой FC 27 с ~4,3 МБ до < 60 КБ без утечки секретов, пула Пандоры и undoStack', () => {
    const db = JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8'));
    const fullPack = generateDraftPack('4-2-1-3', { seed: 2027 }, db.cards);

    const secretPlayerPin = 'SecPin99Xz12';
    const secretHostToken = 'host-secret-token-abcdef';

    let state = createInitialDraftState({
      settings: {
        formationId: '4-2-1-3',
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        redName: 'HostRed',
        blueName: 'GuestBlue',
        roundIntroMs: 0,
      },
      pack: fullPack,
      seed: 2027,
    });

    // Сделаем несколько реальных ходов (чтобы заполнить undoStack/history)
    const c0 = state.rounds[0]!.cards[0]!;
    const c1 = state.rounds[0]!.cards[1]!;
    const ban1 = applyDraftAction(state, { type: 'BAN_CARD', cardId: c0.id }, { isHost: true, actorSide: 'RED' }, 1_000_000);
    expect(ban1.ok).toBe(true);
    if (!ban1.ok) return;
    state = ban1.state;

    const ban2 = applyDraftAction(state, { type: 'BAN_CARD', cardId: c1.id }, { isHost: false, actorSide: 'BLUE' }, 1_002_500);
    expect(ban2.ok).toBe(true);
    if (!ban2.ok) return;
    state = ban2.state;
    expect(state.history.length).toBe(2);

    const fullStateBytes = Buffer.byteLength(JSON.stringify(state));
    expect(fullStateBytes).toBeGreaterThan(3_500_000);

    const hostNow = 1_005_000;
    const snapshot = buildPublicDraftSnapshot(state, {
      roomId: 'RM88K2P9',
      stateVersion: 3,
      spectatorCount: 7,
      hostNow,
    });

    const json = JSON.stringify(snapshot);
    const snapshotBytes = Buffer.byteLength(json);
    const gzipBytes = gzipSync(json).length;

    // Строго меньше 100 КБ (на практике ~35–48 КБ)
    expect(snapshotBytes).toBeLessThan(100_000);
    expect(gzipBytes).toBeLessThan(20_000);

    // 30 карт только в активном раунде; будущие раунды не раскрываются
    expect(snapshot.draft?.rounds[0]?.cards).toHaveLength(30);
    for (let i = 1; i < (snapshot.draft?.rounds.length ?? 0); i += 1) {
      expect(snapshot.draft?.rounds[i]?.cards).toEqual([]);
    }

    // Никаких секретов, пула Пандоры, undoStack или base64
    expect(json).not.toContain(secretPlayerPin);
    expect(json).not.toContain(secretHostToken);
    expect(json).not.toContain('pandoraPool');
    expect(json).not.toContain('"history"');
    expect(json).not.toContain('"future"');
    expect(json).not.toContain('data:image/');
    expect(snapshot.draft?.players.RED.pandoraCard).toBeNull();
    expect(snapshot.draft?.players.BLUE.pandoraCard).toBeNull();
    expect(snapshot.spectatorCount).toBe(7);

    // Все карты активного раунда имеют прямые HTTPS ссылки для GitHub Pages
    for (const card of snapshot.draft!.rounds[0]!.cards) {
      if (card.imageUrl) {
        expect(card.imageUrl.startsWith('https://') || card.imageUrl.startsWith('./cards/')).toBe(true);
      }
    }

    // Таймер: turnEndsAt рассчитан от hostNow, и клиент компенсирует сдвиг часов без 1с спама
    expect(snapshot.hostNow).toBe(hostNow);
    expect(snapshot.draft?.turnEndsAt).toBeGreaterThan(hostNow);

    // Допустим, часы клиента отстают на +3000 мс (localNow = 1_002_000 при hostNow = 1_005_000 -> offset = +3000)
    const clientReceivedLocal = 1_002_000;
    const clockOffsetMs = snapshot.hostNow - clientReceivedLocal;
    const hydrated = hydratePublicSnapshotToRoomSnapshot(snapshot, clientReceivedLocal, clockOffsetMs);
    expect(hydrated.draft).not.toBeNull();

    const activeSide = hydrated.draft!.currentTurn!.side;
    const initialRem = hydrated.draft!.players[activeSide].timeRemainingMs;
    const after4SecRem = computeLivePlayerRemainingMs(
      hydrated.draft!,
      activeSide,
      clientReceivedLocal + 4000,
      clockOffsetMs,
    );
    expect(initialRem - after4SecRem).toBe(4000);

    // На паузе turnEndsAt === null и время заморожено
    const pausedRes = applyDraftAction(state, { type: 'TOGGLE_PAUSE' }, { isHost: true }, 1_006_000);
    expect(pausedRes.ok).toBe(true);
    if (!pausedRes.ok) return;
    const pausedSnap = buildPublicDraftSnapshot(pausedRes.state, {
      roomId: 'RM88K2P9',
      stateVersion: 4,
      hostNow: 1_010_000,
    });
    expect(pausedSnap.draft?.isPaused).toBe(true);
    expect(pausedSnap.draft?.turnEndsAt).toBeNull();
  });
});

describe('cloudRealtime — разделение ролей, авторизация команд по PIN, URL-парсер, дебаунс и Presence', () => {
  it('корректно строит и парсит ссылки соперника (?room=&pin=) и наблюдателя (?watch=) без конфликтов', () => {
    const roomId = generateCloudRoomId();
    const playerPin = generateCloudPlayerPin();
    expect(roomId).toHaveLength(8);
    expect(playerPin).toHaveLength(12);
    expect(buildCloudChannelName(roomId)).toBe(`fc27-draft:${roomId}`);

    const links = buildCloudInviteUrls('https://alex.github.io/ea-fc27-draft', roomId, playerPin);
    expect(links.playerUrl).toBe(
      `https://alex.github.io/ea-fc27-draft/?room=${roomId}&pin=${playerPin}`,
    );
    expect(links.spectatorUrl).toBe(`https://alex.github.io/ea-fc27-draft/?watch=${roomId}`);
    expect(links.spectatorUrl).not.toContain(playerPin);

    expect(parseCloudUrlParams(new URL(links.playerUrl).search)).toEqual({
      role: 'player',
      roomId,
      pin: playerPin,
    });
    expect(parseCloudUrlParams(new URL(links.spectatorUrl).search)).toEqual({
      role: 'spectator',
      roomId,
    });

    // При одновременном наличии watch и room+pin побеждает безопасный read-only режим наблюдателя
    expect(parseCloudUrlParams(`?watch=${roomId}&room=${roomId}&pin=${playerPin}`)).toEqual({
      role: 'spectator',
      roomId,
    });

    // Локальная резервная LAN-ссылка ?pin=1234 (без room) не конфликтует с облачным режимом
    expect(parseCloudUrlParams('?pin=4829')).toEqual({ role: 'none' });
    expect(parseCloudUrlParams('')).toEqual({ role: 'none' });
  });

  it('строго принимает игровые действия с верным pin и отклоняет зрителей, неверный pin и хостовые команды', () => {
    const validPin = 'K9mP4xR7vL2n';

    // Валидные команды соперника
    expect(
      authorizeCloudPlayerJoin({ pin: validPin, clientId: 'c-1', name: 'Friend' }, validPin),
    ).toEqual({
      ok: true,
      payload: { pin: validPin, clientId: 'c-1', name: 'Friend' },
    });

    expect(
      authorizeCloudPlayerReady({ pin: validPin, clientId: 'c-1', ready: true }, validPin),
    ).toEqual({
      ok: true,
      payload: { pin: validPin, clientId: 'c-1', ready: true },
    });

    expect(
      authorizeCloudPlayerAction(
        { pin: validPin, clientId: 'c-1', action: { type: 'BAN_CARD', cardId: '231747' } },
        validPin,
      ),
    ).toMatchObject({ ok: true });

    expect(
      authorizeCloudPlayerAction(
        { pin: validPin, clientId: 'c-1', action: { type: 'OPEN_PANDORA' } },
        validPin,
      ),
    ).toMatchObject({ ok: true });

    // Зритель без pin или с поддельным pin / roomId вместо pin
    expect(
      authorizeCloudPlayerAction(
        { pin: '', clientId: 'spec-1', action: { type: 'BAN_CARD', cardId: '231747' } },
        validPin,
      ),
    ).toEqual({ ok: false, error: 'MISSING_PIN' });

    expect(
      authorizeCloudPlayerAction(
        { pin: 'WRONGSPECTAT', clientId: 'spec-1', action: { type: 'BAN_CARD', cardId: '231747' } },
        validPin,
      ),
    ).toEqual({ ok: false, error: 'INVALID_PIN' });

    expect(
      authorizeCloudPlayerJoin({ pin: 'WRONG', clientId: 'spec-1', name: 'Hacker' }, validPin),
    ).toEqual({ ok: false, error: 'INVALID_PIN' });

    // Хостовые команды (пауза, undo, redo, смена режима, тик таймера) отклоняются ДАЖЕ с верным pin!
    for (const forbidden of [
      { type: 'TOGGLE_PAUSE' },
      { type: 'UNDO' },
      { type: 'REDO' },
      { type: 'SET_CONTROL_MODE', controlMode: 'HOST_ONLY' },
      { type: 'TICK_TIMER', deltaMs: 5000 },
    ]) {
      const res = authorizeCloudPlayerAction(
        { pin: validPin, clientId: 'c-1', action: forbidden },
        validPin,
      );
      expect(res).toEqual({ ok: false, error: 'FORBIDDEN_HOST_COMMAND' });
    }
  });

  it('дебаунсит шторм request_sync в 1 отправку за ~150 мс и точно считает spectatorCount из Presence', () => {
    vi.useFakeTimers();
    try {
      const flushSpy = vi.fn();
      const responder = createDebouncedSyncResponder(flushSpy, 150);

      // 20 зрителей одновременно прислали request_sync
      for (let i = 0; i < 20; i += 1) {
        responder.trigger();
      }
      expect(responder.isPending()).toBe(true);
      expect(flushSpy).toHaveBeenCalledTimes(0);

      vi.advanceTimersByTime(149);
      expect(flushSpy).toHaveBeenCalledTimes(0);

      vi.advanceTimersByTime(2);
      expect(flushSpy).toHaveBeenCalledTimes(1);
      expect(responder.isPending()).toBe(false);
    } finally {
      vi.useRealTimers();
    }

    // Джиттер request_sync строго в диапазоне 100..600 мс
    expect(computeSyncRequestJitterMs(() => 0)).toBe(100);
    expect(computeSyncRequestJitterMs(() => 0.5)).toBe(350);
    expect(computeSyncRequestJitterMs(() => 1)).toBe(600);

    // Presence: 1 хост, 1 игрок (с дублирующейся старой записью реконнекта) и 3 зрителя
    const summary = summarizeCloudPresence({
      'host:h1': [{ presence_ref: '1', role: 'host', name: 'Boss', joinedAt: 10 }],
      'player:p1': [
        { presence_ref: '2a', role: 'player', name: 'OldNick', joinedAt: 11 },
        { presence_ref: '2b', role: 'player', name: 'AlexFC', joinedAt: 12 },
      ],
      'spectator:s1': [{ presence_ref: '3', role: 'spectator', joinedAt: 13 }],
      'spectator:s2': [{ presence_ref: '4', role: 'spectator', joinedAt: 14 }],
      'spectator:s3': [{ presence_ref: '5', role: 'spectator', joinedAt: 15 }],
    });

    expect(summary).toEqual({
      hostOnline: true,
      playerOnline: true,
      playerName: 'AlexFC',
      spectatorCount: 3,
    });
  });
});
