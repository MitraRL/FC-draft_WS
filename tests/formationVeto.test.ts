import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { authorizeCloudPlayerAction } from '../shared/cloudRealtime';
import { isLeftFullbackCard, isRightFullbackCard } from '../shared/data/mockCards';
import {
  DEFAULT_DRAFT_SETTINGS,
  applyDraftAction,
  createInitialDraftState,
} from '../shared/engine/draftEngine';
import {
  FORMATION_LIST,
  FORMATIONS,
  getAvailableVetoPoolSizes,
  normalizeVetoPoolSize,
} from '../shared/formations';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, FormationId } from '../shared/types';
import { FormationVetoStage } from '../src/components/FormationVetoStage';
import type { DraftSessionController } from '../src/hooks/useDraftSession';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

function makeSpectatorSessionForVeto(
  overrides: Partial<DraftSessionController> = {},
): DraftSessionController {
  return {
    phase: 'DRAFTING',
    appMode: 'ONLINE',
    isElectron: false,
    isCloudConfigured: true,
    resolvedCloudConfig: {
      publicWebUrl: 'https://mitrarl.github.io/FC-draft_WS/',
      supabaseUrl: 'https://example.supabase.co',
      supabaseAnonKey: 'anon-key-placeholder-0123456789abcdef',
    },
    cloudJoinPending: null,
    connectionStatus: 'CONNECTED',
    errorMessage: null,
    clearError: () => {},
    identity: {
      clientId: '',
      name: 'Наблюдатель',
      isHost: false,
      side: 'RED',
      role: 'SPECTATOR',
    },
    lobby: null,
    draft: null,
    publicRoomMeta: null,
    invitePinFromUrl: '',
    watchCodeFromUrl: 'VETOWATCH',
    isBusy: false,
    isHost: false,
    isWatchSpectator: true,
    spectatorCount: 7,
    myParticipant: null,
    opponentParticipant: null,
    canActNow: false,
    isSpectatorNow: true,
    retryWatch: async () => true,
    createOnlineRoom: async () => false,
    activateReserveLanRoom: async () => false,
    joinOnlineRoom: async () => false,
    completeCloudGuestJoin: async () => false,
    startLocalDraft: () => {},
    toggleReady: async () => {},
    setHostSide: async () => {},
    randomizeSides: async () => {},
    setControlMode: async () => {},
    setFormation: async () => {},
    updateLobbyConfig: async () => {},
    startOnlineDraft: async () => {},
    returnToLobby: async () => {},
    startTunnel: async () => {},
    stopTunnel: async () => {},
    openExternalUrl: async () => {},
    dispatchDraftAction: async () => ({ ok: false, error: 'UNAUTHORIZED_ACTION' }),
    leaveSession: async () => {},
    ...overrides,
  };
}

describe('Предматчевая фаза «Бан схем (Вето)» (formation_veto)', () => {
  it('формирует строго нечётный пул схем без дубликатов и корректно ограничивает размеры по базе схем', () => {
    expect(getAvailableVetoPoolSizes(5)).toEqual([3, 5]);
    expect(getAvailableVetoPoolSizes(7)).toEqual([3, 5, 7]);
    expect(getAvailableVetoPoolSizes(9)).toEqual([3, 5, 7, 9]);

    expect(normalizeVetoPoolSize(2, 5)).toBe(3);
    expect(normalizeVetoPoolSize(4, 5)).toBe(3);
    expect(normalizeVetoPoolSize(6, 5)).toBe(5);
    expect(normalizeVetoPoolSize(9, 5)).toBe(5);
    expect(normalizeVetoPoolSize(7, 9)).toBe(7);

    for (const requestedSize of [3, 4, 5, 7, 9]) {
      for (const seed of [101, 202, 303, 404]) {
        const state = createInitialDraftState({
          settings: {
            ...DEFAULT_DRAFT_SETTINGS,
            formationSelectionMode: 'veto',
            formationVetoPoolSize: requestedSize,
            formationVetoFirstBan: 'RANDOM',
          },
          seed,
        });

        expect(state.status).toBe('FORMATION_VETO');
        expect(state.formationVeto).not.toBeNull();
        const pool = state.formationVeto!.pool;
        expect(pool.length % 2).toBe(1);
        expect(pool.length).toBeGreaterThanOrEqual(3);
        expect(pool.length).toBeLessThanOrEqual(FORMATION_LIST.length);
        expect(new Set(pool).size).toBe(pool.length);
        expect(state.rounds).toHaveLength(0);
        expect(state.clockAtMs).toBeNull();
      }
    }
  });

  it('чередует ходы RED/BLUE, отклоняет повторные/чужие/невалидные баны, не тикает таймеры и проверяет авторизацию гостя', () => {
    let state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        initialTimerSeconds: 600,
        formationSelectionMode: 'veto',
        formationVetoPoolSize: 5,
        formationVetoFirstBan: 'RED',
      },
      seed: 7001,
    });

    expect(state.formationVeto!.currentTurnSide).toBe('RED');
    const pool = state.formationVeto!.pool;

    // 1. Таймеры во время вето НЕ идут даже при TICK_TIMER и сдвиге nowMs на +60с
    const tickRes = applyDraftAction(
      state,
      { type: 'TICK_TIMER', deltaMs: 60_000 },
      { isHost: true },
      Date.now() + 60_000,
    );
    expect(tickRes.ok).toBe(true);
    expect(tickRes.state.players.RED.timeRemainingMs).toBe(600_000);
    expect(tickRes.state.players.BLUE.timeRemainingMs).toBe(600_000);

    // 2. Попытка бана от неактивной стороны (BLUE в ход RED) отклоняется
    const wrongSideRes = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[0]! },
      { isHost: false, actorSide: 'BLUE' },
      1_000_000,
    );
    expect(wrongSideRes.ok).toBe(false);
    if (!wrongSideRes.ok) {
      expect(wrongSideRes.error).toBe('WRONG_TURN_SIDE');
    }

    // 3. Попытка забанить несуществующую схему отклоняется
    const invalidRes = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: '9-9-9' as FormationId },
      { isHost: true, actorSide: 'RED' },
      1_000_000,
    );
    expect(invalidRes.ok).toBe(false);
    if (!invalidRes.ok) {
      expect(invalidRes.error).toBe('INVALID_FORMATION');
    }

    // 4. RED банит первую схему -> ход переходит BLUE
    const ban1 = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[0]! },
      { isHost: true, actorSide: 'RED' },
      1_001_000,
      { sourceCards: realCards },
    );
    expect(ban1.ok).toBe(true);
    if (ban1.ok) state = ban1.state;
    expect(state.formationVeto!.currentTurnSide).toBe('BLUE');
    expect(state.formationVeto!.bans).toEqual([{ formationId: pool[0]!, by: 'RED' }]);
    expect(state.players.RED.timeRemainingMs).toBe(600_000);

    // 5. Повторный бан уже забаненной схемы отклоняется
    const duplicateBan = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[0]! },
      { isHost: false, actorSide: 'BLUE' },
      1_005_000,
      { sourceCards: realCards },
    );
    expect(duplicateBan.ok).toBe(false);
    if (!duplicateBan.ok) {
      expect(duplicateBan.error).toBe('FORMATION_ALREADY_BANNED');
    }

    // 6. Проверка облачной авторизации: гость с валидным PIN может отправить BAN_FORMATION,
    // но без PIN или на START_DRAFT_AFTER_VETO получает отказ
    const authOk = authorizeCloudPlayerAction(
      { pin: 'SecretPin123', clientId: 'guest-1', action: { type: 'BAN_FORMATION', formationId: pool[1]! } },
      'SecretPin123',
    );
    expect(authOk.ok).toBe(true);

    const authNoPin = authorizeCloudPlayerAction(
      { pin: '', clientId: 'spec-1', action: { type: 'BAN_FORMATION', formationId: pool[1]! } },
      'SecretPin123',
    );
    expect(authNoPin.ok).toBe(false);

    const authForbiddenHostCmd = authorizeCloudPlayerAction(
      { pin: 'SecretPin123', clientId: 'guest-1', action: { type: 'START_DRAFT_AFTER_VETO' } },
      'SecretPin123',
    );
    expect(authForbiddenHostCmd.ok).toBe(false);
    if (!authForbiddenHostCmd.ok) {
      expect(authForbiddenHostCmd.error).toBe('FORBIDDEN_HOST_COMMAND');
    }

    // 7. BLUE банит вторую схему -> ход возвращается RED
    const ban2 = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[1]! },
      { isHost: false, actorSide: 'BLUE' },
      1_010_000,
      { sourceCards: realCards },
    );
    expect(ban2.ok).toBe(true);
    if (ban2.ok) state = ban2.state;
    expect(state.formationVeto!.currentTurnSide).toBe('RED');
    expect(state.formationVeto!.bans).toHaveLength(2);
    expect(state.players.RED.timeRemainingMs).toBe(600_000);
    expect(state.players.BLUE.timeRemainingMs).toBe(600_000);
  });

  it('после N-1 банов фиксирует победившую 3-CB схему (3-5-2) и строит Раунд 1 и 11 слотов строго под неё', () => {
    let state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationSelectionMode: 'veto',
        formationVetoPoolSize: 5,
        formationVetoFirstBan: 'RED',
        initialTimerSeconds: 600,
      },
      seed: 35201,
    });

    const targetWinner: FormationId = '3-5-2';
    const toBan = state.formationVeto!.pool.filter((id) => id !== targetWinner);
    expect(toBan).toHaveLength(4);

    toBan.forEach((fid, idx) => {
      const side = state.formationVeto!.currentTurnSide;
      const res = applyDraftAction(
        state,
        { type: 'BAN_FORMATION', formationId: fid },
        { isHost: side === 'RED', actorSide: side },
        2_000_000 + idx * 1500,
        { sourceCards: realCards },
      );
      expect(res.ok).toBe(true);
      if (res.ok) state = res.state;
    });

    expect(state.status).toBe('FORMATION_VETO');
    expect(state.formationVeto!.selectedFormationId).toBe('3-5-2');
    expect(state.formation.id).toBe('3-5-2');
    expect(state.players.RED.formation.id).toBe('3-5-2');
    expect(state.players.BLUE.formation.id).toBe('3-5-2');
    expect(Object.keys(state.players.RED.slots)).toEqual(FORMATIONS['3-5-2'].slots.map((s) => s.slotId));
    expect(state.rounds).toHaveLength(FORMATIONS['3-5-2'].rounds.length);
    expect(state.rounds[0]!.positions).toEqual(FORMATIONS['3-5-2'].rounds[0]!.positions);
    expect(state.rounds[0]!.cards).toHaveLength(30);
    expect(state.rounds[0]!.cards.every((c) => typeof c.effectiveGgr === 'number')).toBe(true);

    // Плавный переход хоста в Раунд 1 запускает IN_PROGRESS с полными таймерами
    const startRes = applyDraftAction(
      state,
      { type: 'START_DRAFT_AFTER_VETO' },
      { isHost: true, actorSide: 'RED' },
      2_010_000,
    );
    expect(startRes.ok).toBe(true);
    if (startRes.ok) state = startRes.state;
    expect(state.status).toBe('IN_PROGRESS');
    expect(state.formation.id).toBe('3-5-2');
    expect(state.currentTurn?.type).toBe('BAN');
    expect(state.players.RED.timeRemainingMs).toBe(600_000);
    expect(state.players.BLUE.timeRemainingMs).toBe(600_000);
  });

  it('после N-1 банов фиксирует победившую 4-CB схему (4-4-2) и сохраняет гарант 2 ЛЗ + 2 ПЗ в раунде крайков', () => {
    let state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationSelectionMode: 'veto',
        formationVetoPoolSize: 5,
        formationVetoFirstBan: 'BLUE',
      },
      seed: 44209,
    });

    expect(state.formationVeto!.currentTurnSide).toBe('BLUE');
    const targetWinner: FormationId = '4-4-2';
    const toBan = state.formationVeto!.pool.filter((id) => id !== targetWinner);

    toBan.forEach((fid, idx) => {
      const side = state.formationVeto!.currentTurnSide;
      const res = applyDraftAction(
        state,
        { type: 'BAN_FORMATION', formationId: fid },
        { isHost: side === 'RED', actorSide: side },
        3_000_000 + idx * 1000,
        { sourceCards: realCards },
      );
      expect(res.ok).toBe(true);
      if (res.ok) state = res.state;
    });

    expect(state.formationVeto!.selectedFormationId).toBe('4-4-2');
    expect(state.formation.id).toBe('4-4-2');
    expect(state.rounds).toHaveLength(5);
    expect(state.rounds[0]!.positions).toEqual(['GK', 'CB', 'CB']);
    expect(state.rounds[1]!.positions).toEqual(['LB', 'RB']);

    // Проверяем гарант 2 ЛЗ + 2 ПЗ в каждом из 6 тиров Раунда 2 (LB + RB)
    const fbRound = state.rounds[1]!;
    for (const tier of [15, 12, 10, 5, 3, 1] as const) {
      const tierCards = fbRound.cards.filter((c) => c.tierCost === tier);
      expect(tierCards).toHaveLength(5);
      expect(tierCards.filter(isLeftFullbackCard).length).toBeGreaterThanOrEqual(2);
      expect(tierCards.filter(isRightFullbackCard).length).toBeGreaterThanOrEqual(2);
    }

    const startRes = applyDraftAction(
      state,
      { type: 'START_DRAFT_AFTER_VETO' },
      { isHost: true, actorSide: 'RED' },
      3_010_000,
    );
    expect(startRes.ok).toBe(true);
    expect(startRes.state.status).toBe('IN_PROGRESS');
  });

  it('UNDO во время вето (в том числе после финального бана) возвращает схему в пул и возвращает ход', () => {
    let state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationSelectionMode: 'veto',
        formationVetoPoolSize: 3,
        formationVetoFirstBan: 'RED',
      },
      seed: 9191,
    });

    const pool = state.formationVeto!.pool;
    expect(pool).toHaveLength(3);

    // Бан #1 (RED)
    const r1 = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[0]! },
      { isHost: true, actorSide: 'RED' },
      4_000_000,
      { sourceCards: realCards },
    );
    expect(r1.ok).toBe(true);
    if (r1.ok) state = r1.state;
    expect(state.formationVeto!.currentTurnSide).toBe('BLUE');

    // UNDO бана #1 -> схема возвращается в пул, ход снова у RED
    const undo1 = applyDraftAction(state, { type: 'UNDO' }, { isHost: true }, 4_001_000);
    expect(undo1.ok).toBe(true);
    if (undo1.ok) state = undo1.state;
    expect(state.status).toBe('FORMATION_VETO');
    expect(state.formationVeto!.bans).toHaveLength(0);
    expect(state.formationVeto!.currentTurnSide).toBe('RED');
    expect(state.formationVeto!.selectedFormationId).toBeNull();

    // Повторно баним #1 (RED) и финальный #2 (BLUE)
    state = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[0]! },
      { isHost: true, actorSide: 'RED' },
      4_002_000,
      { sourceCards: realCards },
    ).state;
    state = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[1]! },
      { isHost: false, actorSide: 'BLUE' },
      4_003_000,
      { sourceCards: realCards },
    ).state;
    expect(state.formationVeto!.selectedFormationId).toBe(pool[2]);
    expect(state.rounds.length).toBeGreaterThanOrEqual(4);

    // UNDO финального бана #2 -> отменяет победителя, очищает prebuilt rounds и возвращает ход BLUE
    const undo2 = applyDraftAction(state, { type: 'UNDO' }, { isHost: true }, 4_004_000);
    expect(undo2.ok).toBe(true);
    if (undo2.ok) state = undo2.state;
    expect(state.status).toBe('FORMATION_VETO');
    expect(state.formationVeto!.selectedFormationId).toBeNull();
    expect(state.formationVeto!.bans).toHaveLength(1);
    expect(state.formationVeto!.currentTurnSide).toBe('BLUE');
    expect(state.rounds).toHaveLength(0);
  });

  it('publicSnapshot в фазе formation_veto весит < 50 КБ, восстанавливается по F5 и рендерится у наблюдателя (?watch=) без ошибок', () => {
    expect((globalThis as Record<string, unknown>).window).toBeUndefined();

    let state = createInitialDraftState({
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        formationSelectionMode: 'veto',
        formationVetoPoolSize: 5,
        formationVetoFirstBan: 'RED',
        redName: 'RedHost',
        blueName: 'BlueFriend',
      },
      seed: 55112,
    });

    const pool = state.formationVeto!.pool;
    // Делаем 2 бана (RED -> BLUE)
    state = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[0]! },
      { isHost: true, actorSide: 'RED' },
      5_000_000,
      { sourceCards: realCards },
    ).state;
    state = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[1]! },
      { isHost: false, actorSide: 'BLUE' },
      5_001_000,
      { sourceCards: realCards },
    ).state;

    const snapMid = buildPublicDraftSnapshot(state, {
      roomId: 'VETO1234',
      phase: 'DRAFTING',
      stateVersion: 4,
      spectatorCount: 7,
    });
    const midBytes = Buffer.byteLength(JSON.stringify(snapMid), 'utf8');
    expect(midBytes).toBeLessThan(50 * 1024);
    expect(snapMid.draft?.status).toBe('FORMATION_VETO');
    expect(snapMid.draft?.turnEndsAt).toBeNull();
    expect(snapMid.draft?.formationVeto?.bans).toHaveLength(2);

    // Имитация F5 у наблюдателя
    const hydratedMid = hydratePublicSnapshotToRoomSnapshot(snapMid);
    expect(hydratedMid.draft?.status).toBe('FORMATION_VETO');
    expect(hydratedMid.draft?.formationVeto?.pool).toEqual(pool);
    expect(hydratedMid.draft?.formationVeto?.bans).toHaveLength(2);

    const spectatorMidHtml = renderToStaticMarkup(
      React.createElement(FormationVetoStage, {
        session: makeSpectatorSessionForVeto({
          lobby: hydratedMid.lobby,
          draft: hydratedMid.draft,
        }),
      }),
    );
    expect(spectatorMidHtml).toContain('БАН СХЕМ · ОСТАЛОСЬ 3 ИЗ 5');
    expect(spectatorMidHtml).toContain('КРАСНЫЙ БАНИТ СХЕМУ');
    expect(spectatorMidHtml).toContain('НАБЛЮДАТЕЛЬ');
    expect(spectatorMidHtml).toContain('БАН · КРАСНЫЙ #1');
    expect(spectatorMidHtml).toContain('БАН · СИНИЙ #2');
    // Все кнопки карточек для наблюдателя отключены (read-only)
    expect(spectatorMidHtml).not.toContain('ЗАБАНИТЬ');
    // Логи «Забаненные схемы» / «Пока нет банов» и строка сводки позиций над кнопкой полностью удалены
    expect(spectatorMidHtml).not.toContain('Забаненные схемы');
    expect(spectatorMidHtml).not.toContain('Пока нет банов');
    expect(spectatorMidHtml).not.toContain('GK+2CB ·');
    expect(spectatorMidHtml).not.toContain('GK+3CB ·');

    // Завершаем вето (ещё 2 бана) и проверяем рендер победителя у наблюдателя
    state = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[2]! },
      { isHost: true, actorSide: 'RED' },
      5_002_000,
      { sourceCards: realCards },
    ).state;
    state = applyDraftAction(
      state,
      { type: 'BAN_FORMATION', formationId: pool[3]! },
      { isHost: false, actorSide: 'BLUE' },
      5_003_000,
      { sourceCards: realCards },
    ).state;

    const snapDone = buildPublicDraftSnapshot(state, {
      roomId: 'VETO1234',
      phase: 'DRAFTING',
      stateVersion: 6,
      spectatorCount: 7,
    });
    expect(Buffer.byteLength(JSON.stringify(snapDone), 'utf8')).toBeLessThan(50 * 1024);

    const hydratedDone = hydratePublicSnapshotToRoomSnapshot(snapDone);
    const spectatorDoneHtml = renderToStaticMarkup(
      React.createElement(FormationVetoStage, {
        session: makeSpectatorSessionForVeto({
          lobby: hydratedDone.lobby,
          draft: hydratedDone.draft,
        }),
      }),
    );
    expect(spectatorDoneHtml).toContain(`ВЫБРАНА СХЕМА: ${FORMATIONS[pool[4]!].name}`);
    expect(spectatorDoneHtml).toContain('ВЫБРАНА СХЕМА');
    expect(spectatorDoneHtml).not.toContain('Начать драфт сейчас');
  });
});
