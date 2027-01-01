import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { generateDraftPack } from '../shared/data/mockCards';
import { applyDraftAction, createInitialDraftState } from '../shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
  sanitizeCardForPublicSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, DraftState, FormationId } from '../shared/types';
import { DraftStage } from '../src/components/DraftStage';
import { DraftSummary } from '../src/components/DraftSummary';
import { ErrorBoundary } from '../src/components/ErrorBoundary';
import { LobbyScreen } from '../src/components/LobbyScreen';
import { resolveCardEmblemUrls } from '../src/components/FutCard';
import type { DraftSessionController } from '../src/hooks/useDraftSession';

const realDb = JSON.parse(
  fs.readFileSync('public/data/fc27_cards_db.json', 'utf8'),
) as { cards: DraftCard[] };
const realCards = realDb.cards;

const FORBIDDEN_PATH_RE =
  /(?:file:\/\/|fc-card:\/\/|fc-asset:\/\/|\/api\/|\/data\/|\/cards\/|\.\/cards\/|\.\/cache\/|cards_cache|[A-Za-z]:\\|data:image\/)/i;

function assertStrictHttpsCardUrls(card: DraftCard, context: string): void {
  const urlFields: Array<[string, string | undefined]> = [
    ['imageUrl', card.imageUrl],
    ['sourceImageUrl', card.sourceImageUrl],
    ['dynamicImageUrl', card.dynamicImageUrl],
    ['clubImageUrl', card.clubImageUrl],
    ['clubSourceImageUrl', card.clubSourceImageUrl],
    ['nationImageUrl', card.nationImageUrl],
    ['nationSourceImageUrl', card.nationSourceImageUrl],
    ['leagueImageUrl', card.leagueImageUrl],
    ['leagueSourceImageUrl', card.leagueSourceImageUrl],
  ];

  for (const [field, value] of urlFields) {
    if (value === undefined) continue;
    expect(value, `${context} ${card.name} (${card.id}) ${field}`).toMatch(/^https:\/\//i);
    expect(value, `${context} ${card.name} (${card.id}) ${field}`).not.toMatch(FORBIDDEN_PATH_RE);
  }
}

function playMatchToCompletion(formationId: FormationId, seed: number): DraftState {
  const pack = generateDraftPack(formationId, { seed }, realCards);
  let state = createInitialDraftState({
    settings: {
      formationId,
      appMode: 'ONLINE',
      initialControlMode: 'PLAYERS',
      startingBudget: 120,
      redName: 'HostRed',
      blueName: 'FriendBlue',
      timeoutDebuffMode: 'only_cost_1',
      roundIntroMs: 0,
    },
    pack,
    seed,
  });

  let guard = 0;
  while (state.status === 'IN_PROGRESS' && guard < 240) {
    guard += 1;
    const turn = state.currentTurn!;
    const round = state.rounds[state.currentRoundIndex]!;
    if (turn.type === 'PICK' && !state.players[turn.side].pandoraUsed) {
      const pRes = applyDraftAction(
        state,
        { type: 'OPEN_PANDORA' },
        { isHost: true, actorSide: turn.side },
        1_000_000 + guard * 1000,
      );
      if (pRes.ok) state = pRes.state;
    }
    const available = round.cards.filter(
      (c) => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id],
    );
    if (turn.type === 'BAN') {
      const res = applyDraftAction(
        state,
        { type: 'BAN_CARD', cardId: available[0]!.id },
        { isHost: true, actorSide: turn.side },
        1_000_000 + guard * 1000,
      );
      if (res.ok) state = res.state;
    } else {
      let picked = false;
      for (const candidate of available) {
        const res = applyDraftAction(
          state,
          { type: 'PICK_CARD', cardId: candidate.id },
          { isHost: true, actorSide: turn.side },
          1_000_000 + guard * 1000,
        );
        if (res.ok) {
          state = res.state;
          if (state.pendingSlotSelection) {
            const slotRes = applyDraftAction(
              state,
              { type: 'SELECT_SLOT', slotId: state.pendingSlotSelection.eligibleSlotIds[0]! },
              { isHost: true, actorSide: turn.side },
              1_000_000 + guard * 1000,
            );
            if (slotRes.ok) state = slotRes.state;
          }
          picked = true;
          break;
        }
      }
      if (!picked) break;
    }
  }
  return state;
}

function makeSpectatorSession(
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
    watchCodeFromUrl: 'TESTWATCH1',
    isBusy: false,
    isHost: false,
    isWatchSpectator: true,
    spectatorCount: 4,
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

describe('Онлайн веб-клиент: publicSnapshot HTTPS-ассеты (< 50 КБ) и режим наблюдателя (?watch=)', () => {
  it('убирает все локальные пути (file://, fc-asset://, /api/, E:\\, ./cache/) и даёт только https:// в publicSnapshot', () => {
    const poisonedCard: DraftCard = {
      ...realCards.find((c) => c.specialImageIsDynamic && c.cardType === 'PROMO')!,
      imageUrl: 'file:///E:/AI/FC Draft/cards_cache/p123.webp',
      clubImageUrl: 'E:\\AI\\FC Draft\\cards_cache\\club_241.png',
      nationImageUrl: './cache/nation_45.png',
      leagueImageUrl: 'fc-asset://league/53',
      clubSourceImageUrl: '/data/club_241.png',
      nationSourceImageUrl: 'fc-card://futdb-nation/45',
    };

    const sanitized = sanitizeCardForPublicSnapshot(poisonedCard);
    assertStrictHttpsCardUrls(sanitized, 'poisonedCard');
    expect(sanitized.imageUrl).toMatch(/^https:\/\//);
    expect(sanitized.clubImageUrl).toMatch(/^https:\/\/cdn\.futwiz\.com\/assets\/img\/fc27\/badges\/\d+\.png$/);
    expect(sanitized.nationImageUrl).toMatch(/^https:\/\/cdn\.futwiz\.com\/assets\/img\/fc27\/flags\/\d+\.png$/);
    expect(sanitized.leagueImageUrl).toMatch(/^https:\/\//);

    // Также проверяем фоллбэк-цепочку в resolveCardEmblemUrls для веб-клиента
    const emblems = resolveCardEmblemUrls(sanitized);
    expect(emblems.clubUrl).toMatch(/^https:\/\//);
    expect(emblems.nationUrl).toMatch(/^https:\/\//);
    expect(emblems.leagueUrl).toMatch(/^https:\/\//);
  });

  it('держит publicSnapshot строго < 50 КБ и без локальных путей как во время драфта, так и на экране итогов (FINISHED)', () => {
    // 1. Этап драфта (Раунд 1 с реальной базой)
    const pack = generateDraftPack('4-2-1-3', { seed: 202701 }, realCards);
    const initial = createInitialDraftState({
      settings: { formationId: '4-2-1-3', appMode: 'ONLINE', initialControlMode: 'PLAYERS' },
      pack,
      seed: 202701,
    });
    const draftSnap = buildPublicDraftSnapshot(initial, {
      roomId: 'WEBTEST1',
      stateVersion: 1,
      spectatorCount: 6,
    });
    const draftBytes = Buffer.byteLength(JSON.stringify(draftSnap), 'utf8');
    expect(draftBytes).toBeLessThan(50_000);
    for (const card of draftSnap.draft!.rounds[0]!.cards) {
      assertStrictHttpsCardUrls(card, 'R1 board');
    }

    // 2. Экран итогов (FINISHED: 22 игрока + 2 Пандоры + 30 карт финального раунда)
    const finished = playMatchToCompletion('4-2-1-3', 424242);
    expect(finished.status).toBe('FINISHED');

    const finishedSnap = buildPublicDraftSnapshot(finished, {
      roomId: 'WEBTEST2',
      stateVersion: 99,
      spectatorCount: 8,
    });
    const finishedJson = JSON.stringify(finishedSnap);
    const finishedBytes = Buffer.byteLength(finishedJson, 'utf8');
    expect(finishedBytes).toBeLessThan(50_000);
    expect(finishedJson).not.toMatch(FORBIDDEN_PATH_RE);

    // Гидратация полностью восстанавливает все 11+1 карт обеих сторон, химию и резервный sourceImageUrl для динамических карт
    const hydrated = hydratePublicSnapshotToRoomSnapshot(finishedSnap);
    expect(hydrated.draft).not.toBeNull();
    const hDraft = hydrated.draft!;
    for (const side of ['RED', 'BLUE'] as const) {
      const player = hDraft.players[side];
      expect(player.optimalSquad.startingAssignments.filter((a) => a.card)).toHaveLength(11);
      expect(player.optimalSquad.totalChemistry).toBe(finished.players[side].optimalSquad.totalChemistry);
      for (const slotCard of Object.values(player.slots)) {
        if (slotCard) assertStrictHttpsCardUrls(slotCard, `FINISHED ${side} slot`);
      }
      if (player.pandoraCard) {
        assertStrictHttpsCardUrls(player.pandoraCard, `FINISHED ${side} pandora`);
      }
    }
    const lastRound = hDraft.rounds[hDraft.rounds.length - 1]!;
    expect(lastRound.cards).toHaveLength(30);
    for (const boardCard of lastRound.cards) {
      assertStrictHttpsCardUrls(boardCard, 'FINISHED last round board');
      if (boardCard.specialImageIsDynamic) {
        expect(boardCard.sourceImageUrl).toMatch(/^https:\/\/ratings-images-prod\.pulse\.ea\.com\/FC27\/components\/players\/p\d+\.webp$/);
      }
    }
  });

  it('рендерит режим наблюдателя (?watch=) без исключений и обращений к window.electronAPI во всех фазах (ожидание, драфт с дебаффом, 3-5-2, итоги)', () => {
    expect((globalThis as Record<string, unknown>).window).toBeUndefined();

    // 1. Ожидание первого снапшота (канал уже CONNECTED, но lobby ещё null) — НЕ показывает ложную ошибку!
    const pack = generateDraftPack('3-5-2', { seed: 35200 }, realCards);
    const waitingSession = makeSpectatorSession({
      phase: 'START',
      connectionStatus: 'CONNECTED',
      lobby: null,
      draft: null,
      errorMessage: null,
      isBusy: true,
    });
    const waitingHtml = renderToStaticMarkup(
      React.createElement(LobbyScreen, {
        session: waitingSession,
        studioSettings: createInitialDraftState({ settings: { formationId: '3-5-2' }, pack }).settings,
        cardDatabase: [],
        draftPack: pack,
        historyCount: 0,
        onOpenSettings: () => {},
        onOpenHistory: () => {},
      }),
    );
    expect(waitingHtml).toContain('Подключаемся к трансляции');
    expect(waitingHtml).not.toContain('Трансляция недоступна');

    // 2. Активный драфт 3-5-2 (3 CB) + активный дебафф таймера only_cost_1 через гидрированный publicSnapshot
    let state352 = createInitialDraftState({
      settings: {
        formationId: '3-5-2',
        appMode: 'ONLINE',
        initialControlMode: 'PLAYERS',
        timeoutDebuffMode: 'only_cost_1',
        roundIntroMs: 0,
      },
      pack,
      seed: 35200,
    });
    // Проводим стартовые баны, чтобы перейти к фазе пика, и активируем дебафф 00:00
    let banIdx = 0;
    while (state352.currentTurn?.type === 'BAN' && banIdx < 10) {
      const turn = state352.currentTurn;
      const cardId = state352.rounds[0]!.cards[banIdx]!.id;
      const r = applyDraftAction(
        state352,
        { type: 'BAN_CARD', cardId },
        { isHost: true, actorSide: turn.side },
        1_000_000 + banIdx * 1000,
      );
      if (r.ok) state352 = r.state;
      banIdx += 1;
    }
    expect(state352.currentTurn?.type).toBe('PICK');
    const tickRes = applyDraftAction(
      {
        ...state352,
        players: {
          ...state352.players,
          [state352.currentTurn!.side]: {
            ...state352.players[state352.currentTurn!.side],
            timeRemainingMs: 1000,
          },
        },
        clockAtMs: 1_002_000,
      },
      { type: 'TICK_TIMER', deltaMs: 0 },
      { isHost: true },
      1_005_000,
    );
    expect(tickRes.ok).toBe(true);
    if (tickRes.ok) state352 = tickRes.state;
    expect(state352.timeoutDebuff?.type).toBe('only_cost_1');

    const debuffSnap = buildPublicDraftSnapshot(state352, {
      roomId: 'SPEC352',
      stateVersion: 12,
      spectatorCount: 9,
    });
    expect(Buffer.byteLength(JSON.stringify(debuffSnap), 'utf8')).toBeLessThan(50_000);

    const hydrated352 = hydratePublicSnapshotToRoomSnapshot(debuffSnap);
    const stageSession = makeSpectatorSession({
      phase: 'DRAFTING',
      lobby: hydrated352.lobby,
      draft: hydrated352.draft,
      spectatorCount: 9,
    });

    const stageHtml = renderToStaticMarkup(
      React.createElement(DraftStage, {
        session: stageSession,
        onOpenSettings: () => {},
      }),
    );
    expect(stageHtml).toContain('3-5-2');
    expect(stageHtml).toContain('Только за 1');
    expect(stageHtml).toMatch(/referrerpolicy="no-referrer"/i);
    // Ни одного корневого пути /shells/ или /assets/ (сломались бы на GitHub Pages /FC-draft_WS/)
    expect(stageHtml).not.toMatch(/src="\/(?:shells|assets|cards)\//);

    // 3. Экран итогов (FINISHED) для наблюдателя с реальной базой
    const finished = playMatchToCompletion('4-2-1-3', 77711);
    const finishedSnap = buildPublicDraftSnapshot(finished, {
      roomId: 'SPECEND',
      stateVersion: 88,
      spectatorCount: 5,
    });
    const hydratedFinished = hydratePublicSnapshotToRoomSnapshot(finishedSnap);

    const summaryHtml = renderToStaticMarkup(
      React.createElement(DraftSummary, {
        draft: hydratedFinished.draft!,
        mySide: 'RED',
        isHost: false,
        isOnline: true,
        isWatchSpectator: true,
        spectatorCount: 5,
        history: [],
        onSaveMatchHistory: () => {},
        onDeleteHistoryEntry: () => {},
        onUndo: () => {},
        onInspectBoard: () => {},
        onReturnToLobby: () => {},
      }),
    );
    expect(summaryHtml).toContain('НАБЛЮДАТЕЛЬ');
    expect(summaryHtml).toContain('data-summary-role="SPECTATOR"');
    expect(summaryHtml).not.toContain('Чек-лист сборки в EA FC 27');
    expect(summaryHtml).not.toContain('data-testid="summary-bottom-panel"');
    expect(summaryHtml).not.toMatch(/src="\/(?:shells|assets|cards)\//);
  });

  it('ErrorBoundary корректно формирует fallback-состояние из рантайм-ошибки', () => {
    const derived = ErrorBoundary.getDerivedStateFromError(new TypeError('Test spectator crash'));
    expect(derived).toEqual({
      hasError: true,
      errorMessage: 'Test spectator crash',
    });

    const boundary = new ErrorBoundary({ children: null });
    boundary.state = derived;
    const html = renderToStaticMarkup(boundary.render() as React.ReactElement);
    expect(html).toContain('Произошла ошибка отображения');
    expect(html).toContain('Test spectator crash');
    expect(html).toContain('Переподключиться / Обновить');
  });
});
