import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_DRAFT_SETTINGS,
  ROUND_INTRO_MS,
  applyDraftAction,
  canActorPerformTurnAction,
  canOpenPandora,
  createInitialDraftState,
  getCardPickability,
  isRoundIntroActive,
} from '@shared/engine/draftEngine';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '@shared/publicSnapshot';
import type { DraftCard, DraftState } from '@shared/types';
import { resolveCardEmblemUrls, resolveCardImageUrl } from '../src/components/FutCard';
import {
  clearResolvedImageCaches,
  getResolvedPortrait,
  getResolvedUrl,
  preloadRoundAssets,
  type RoundPreloadProgress,
} from '../src/utils/imageResolver';

function completeCurrentRound(initial: DraftState, startNowMs: number): { state: DraftState; nowMs: number } {
  let state = initial;
  let now = startNowMs;
  const startRoundIdx = state.currentRoundIndex;
  let guard = 0;

  while (state.status === 'IN_PROGRESS' && state.currentRoundIndex === startRoundIdx && guard < 40) {
    guard += 1;
    // Если активна шторка интро — проматываем время ровно до её окончания
    if (typeof state.roundIntroUntil === 'number' && now < state.roundIntroUntil) {
      now = state.roundIntroUntil;
      const tick = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 0 }, { isHost: true }, now);
      expect(tick.ok).toBe(true);
      state = tick.state;
    }

    const turn = state.currentTurn!;
    const round = state.rounds[state.currentRoundIndex]!;
    now += 250;

    if (turn.type === 'BAN') {
      const card = round.cards.find(
        (c) => !round.bannedCardIds.includes(c.id) && !round.pickedCardIds[c.id],
      )!;
      const res = applyDraftAction(
        state,
        { type: 'BAN_CARD', cardId: card.id },
        { isHost: true, actorSide: turn.side },
        now,
      );
      expect(res.ok).toBe(true);
      state = res.state;
    } else {
      const pickable = round.cards.find((c) => getCardPickability(state, c.id, undefined, now).allowed)!;
      const pickability = getCardPickability(state, pickable.id, undefined, now);
      const slotId = pickability.representativeSlotIds?.[0];
      const res = applyDraftAction(
        state,
        { type: 'PICK_CARD', cardId: pickable.id, slotId },
        { isHost: true, actorSide: turn.side },
        now,
      );
      expect(res.ok).toBe(true);
      state = res.state;
    }
  }

  return { state, nowMs: now };
}

describe('Synchronized 6.5s Round Intro Curtain', () => {
  afterEach(() => {
    clearResolvedImageCaches();
    vi.restoreAllMocks();
  });

  it('activates 6.5s roundIntroUntil on Round 1 start with all 30 cards in snapshot at t=0 and clock-skew-safe hydration', () => {
    const t0 = Date.parse('2027-01-10T12:00:00.000Z');
    const state = createInitialDraftState({
      seed: 202701,
      now: new Date(t0).toISOString(),
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationId: '4-2-1-3',
        formationSelectionMode: 'fixed',
      },
    });

    expect(ROUND_INTRO_MS).toBe(6500);
    expect(state.status).toBe('IN_PROGRESS');
    expect(state.roundIntroUntil).toBe(t0 + 6500);
    expect(state.clockAtMs).toBeNull();
    expect(isRoundIntroActive(state, t0)).toBe(true);
    expect(isRoundIntroActive(state, t0 + 6499)).toBe(true);
    expect(isRoundIntroActive(state, t0 + 6500)).toBe(false);

    // Сразу в t = 0 снапшот содержит все 30 карт Раунда 1, компактный (< 20 КБ), с паузой таймера
    const pub = buildPublicDraftSnapshot(state, {
      roomId: 'INTRO1',
      hostNow: t0 + 500,
      stateVersion: 1,
    });
    const bytes = Buffer.byteLength(JSON.stringify(pub), 'utf8');
    expect(bytes).toBeLessThan(20_000);
    expect(pub.draft?.rounds[0]?.cards.length).toBe(30);
    expect(pub.draft?.roundIntroUntil).toBe(t0 + 6500);
    expect(pub.draft?.roundIntroRemainingMs).toBe(6000);
    expect(pub.draft?.turnEndsAt).toBeNull();
    expect(pub.draft?.remotePandoraAvailable).toBe(false);
    expect(pub.draft?.pausedRemainingMs.RED).toBe(600_000);
    expect(pub.draft?.pausedRemainingMs.BLUE).toBe(600_000);

    // Даже если системные часы гостя спешат на +120 секунд, остаток интро гидрируется ровно ~6000 мс
    const guestLocalNow = t0 + 500 + 120_000;
    const hydrated = hydratePublicSnapshotToRoomSnapshot(pub, guestLocalNow, -120_000);
    expect(hydrated.draft?.roundIntroUntil).toBe(guestLocalNow + 6000);
    expect(hydrated.draft?.turnEndsAt).toBeNull();
    expect(hydrated.draft?.rounds[0]?.cards.length).toBe(30);
    expect(isRoundIntroActive(hydrated.draft, guestLocalNow)).toBe(true);
  });

  it('pauses timers and rejects BAN/PICK/PANDORA during intro, then cleanly unlocks at 6.5s with zero time lost', () => {
    const t0 = Date.parse('2027-01-10T12:10:00.000Z');
    const state = createInitialDraftState({
      seed: 202702,
      now: new Date(t0).toISOString(),
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationId: '4-2-1-3',
        formationSelectionMode: 'fixed',
        initialTimerSeconds: 600,
      },
    });
    const firstTurn = state.currentTurn!;
    const firstCard = state.rounds[0]!.cards[0]!;

    // Внутри 6.5с: таймер стоит, все игровые действия отклоняются с ROUND_INTRO_ACTIVE
    const midNow = t0 + 3200;
    const tickMid = applyDraftAction(state, { type: 'TICK_TIMER', deltaMs: 1000 }, { isHost: true }, midNow);
    expect(tickMid.ok).toBe(true);
    expect(tickMid.state.players.RED.timeRemainingMs).toBe(600_000);
    expect(tickMid.state.players.BLUE.timeRemainingMs).toBe(600_000);
    expect(tickMid.state.roundIntroUntil).toBe(t0 + 6500);

    const authMid = canActorPerformTurnAction(state, { isHost: true, actorSide: firstTurn.side }, midNow);
    expect(authMid.allowed).toBe(false);
    expect(authMid.reason).toBe('ROUND_INTRO_ACTIVE');

    const banDuringIntro = applyDraftAction(
      state,
      { type: 'BAN_CARD', cardId: firstCard.id },
      { isHost: true, actorSide: firstTurn.side },
      midNow,
    );
    expect(banDuringIntro.ok).toBe(false);
    if (!banDuringIntro.ok) {
      expect(banDuringIntro.error).toBe('ROUND_INTRO_ACTIVE');
    }

    const pandoraCheck = canOpenPandora(state, firstTurn.side, midNow);
    expect(pandoraCheck.allowed).toBe(false);
    expect(pandoraCheck.reason).toBe('ROUND_INTRO_ACTIVE');

    // Ровно в t0 + 6500: интро снимается, время игроков по-прежнему полное (600_000 мс), clockAtMs стартует
    const endIntroNow = t0 + 6500;
    const tickUnlock = applyDraftAction(
      state,
      { type: 'TICK_TIMER', deltaMs: 0 },
      { isHost: true },
      endIntroNow,
    );
    expect(tickUnlock.ok).toBe(true);
    expect(tickUnlock.state.roundIntroUntil).toBeNull();
    expect(tickUnlock.state.clockAtMs).toBe(endIntroNow);
    expect(tickUnlock.state.players.RED.timeRemainingMs).toBe(600_000);
    expect(tickUnlock.state.players.BLUE.timeRemainingMs).toBe(600_000);

    // Через 1 секунду после открытия доски списывается ровно 1000 мс
    const tickAfter1s = applyDraftAction(
      tickUnlock.state,
      { type: 'TICK_TIMER', deltaMs: 0 },
      { isHost: true },
      endIntroNow + 1000,
    );
    expect(tickAfter1s.ok).toBe(true);
    expect(tickAfter1s.state.players[firstTurn.side].timeRemainingMs).toBe(599_000);

    // После окончания интро BAN_CARD успешно принимается
    const banAfterIntro = applyDraftAction(
      tickAfter1s.state,
      { type: 'BAN_CARD', cardId: firstCard.id },
      { isHost: true, actorSide: firstTurn.side },
      endIntroNow + 1200,
    );
    expect(banAfterIntro.ok).toBe(true);
    expect(banAfterIntro.state.rounds[0]!.bannedCardIds).toContain(firstCard.id);
  });

  it('triggers 6.5s roundIntroUntil after formation veto AND on transition from Round 1 to Round 2 with 30 new cards ready', () => {
    const t0 = Date.parse('2027-01-10T13:00:00.000Z');
    let state = createInitialDraftState({
      seed: 202703,
      now: new Date(t0).toISOString(),
      settings: {
        ...DEFAULT_DRAFT_SETTINGS,
        formationSelectionMode: 'veto',
        formationVetoPoolSize: 3,
      },
    });
    expect(state.status).toBe('FORMATION_VETO');
    expect(state.roundIntroUntil).toBeNull();

    // Баним 2 из 3 схем
    let now = t0 + 1000;
    for (let i = 0; i < 2; i += 1) {
      const veto = state.formationVeto!;
      const nextTarget = veto.pool.find((id) => !veto.bans.some((b) => b.formationId === id))!;
      const res = applyDraftAction(
        state,
        { type: 'BAN_FORMATION', formationId: nextTarget },
        { isHost: true, actorSide: veto.currentTurnSide },
        now,
      );
      expect(res.ok).toBe(true);
      state = res.state;
      now += 1000;
    }

    // Старт Раунда 1 после вето -> запускает 6.5с интро
    const startR1 = applyDraftAction(state, { type: 'START_DRAFT_AFTER_VETO' }, { isHost: true }, now);
    expect(startR1.ok).toBe(true);
    state = startR1.state;
    expect(state.status).toBe('IN_PROGRESS');
    expect(state.currentRoundIndex).toBe(0);
    expect(state.roundIntroUntil).toBe(now + ROUND_INTRO_MS);
    expect(state.rounds[0]!.cards.length).toBe(30);

    // Проходим весь Раунд 1 до перехода в Раунд 2
    const afterR1 = completeCurrentRound(state, now);
    expect(afterR1.state.status).toBe('IN_PROGRESS');
    expect(afterR1.state.currentRoundIndex).toBe(1);
    expect(afterR1.state.roundIntroUntil).toBe(afterR1.nowMs + ROUND_INTRO_MS);
    expect(afterR1.state.clockAtMs).toBeNull();

    // В t = 0 Раунда 2 снапшот УЖЕ содержит 30 карт нового раунда для фоновой предзагрузки
    const r2Pub = buildPublicDraftSnapshot(afterR1.state, {
      roomId: 'INTRO2',
      hostNow: afterR1.nowMs,
      stateVersion: 20,
    });
    expect(r2Pub.draft?.currentRoundIndex).toBe(1);
    expect(r2Pub.draft?.rounds[1]?.cards.length).toBe(30);
    expect(r2Pub.draft?.roundIntroUntil).toBe(afterR1.nowMs + ROUND_INTRO_MS);
    expect(r2Pub.draft?.roundIntroRemainingMs).toBe(ROUND_INTRO_MS);
    expect(r2Pub.draft?.turnEndsAt).toBeNull();

    // UNDO не должен повторно запирать игроков в интро-шторке
    const undone = applyDraftAction(afterR1.state, { type: 'UNDO' }, { isHost: true }, afterR1.nowMs + 500);
    expect(undone.ok).toBe(true);
    expect(undone.state.roundIntroUntil).toBeNull();
  });

  it('preloadRoundAssets tracks progress, deduplicates shared assets, caches resolved URLs, and never hangs on failed images', async () => {
    clearResolvedImageCaches();

    const makeCard = (idx: number, overrides: Partial<DraftCard> = {}): DraftCard => ({
      id: `test-card-${idx}`,
      basePlayerId: `${200000 + idx}`,
      name: `Player ${idx}`,
      ovr: 85 + (idx % 5),
      positions: idx === 0 ? ['GK'] : ['CB'],
      cardType: 'STANDARD',
      rarityId: 1,
      tierCost: 10,
      coinPrice: 25000,
      clubId: '243',
      clubName: 'Real Madrid',
      leagueId: '53',
      leagueName: 'LALIGA EA SPORTS',
      nationId: '18',
      nationName: 'France',
      imageUrl: `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${200000 + idx}.webp`,
      sourceImageUrl: `https://ratings-images-prod.pulse.ea.com/FC27/components/players/p${200000 + idx}.webp`,
      ...overrides,
    });

    const cards: DraftCard[] = [
      makeCard(0),
      makeCard(1),
      makeCard(2, {
        // Симулируем недоступный внешний портрет (все кандидаты портрета вернут false)
        basePlayerId: '999999',
        imageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p999999.webp',
        sourceImageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p999999.webp',
      }),
    ];

    const requestedUrls: string[] = [];
    const progressSnapshots: RoundPreloadProgress[] = [];

    const result = await preloadRoundAssets(
      cards,
      { resolveCardImageUrl, resolveCardEmblemUrls },
      {
        isElectron: false,
        proxyBase: '',
        concurrency: 4,
        onProgress: (p) => progressSnapshots.push({ ...p }),
        imageLoader: async (url) => {
          requestedUrls.push(url);
          if (url.includes('999999')) {
            return false; // Имитация упавшей внешней картинки
          }
          return true;
        },
      },
    );

    // 1. Все 3 карты делят 1 щит, 1 клуб, 1 лигу, 1 флаг + 3 уникальных портрета = 7 уникальных ассетов (дедупликация)
    expect(result.total).toBe(7);
    expect(result.loaded).toBe(7);
    expect(result.failed).toBe(1); // Упавший портрет 999999 учтён, но не заблокировал завершение
    expect(result.cardsTotal).toBe(3);
    expect(result.cardsReady).toBe(3);
    expect(result.done).toBe(true);

    // 2. Прогресс монотонно рос от 0 до total и завершился done: true
    expect(progressSnapshots.length).toBeGreaterThanOrEqual(2);
    expect(progressSnapshots[0]!.loaded).toBe(0);
    expect(progressSnapshots[0]!.done).toBe(false);
    expect(progressSnapshots[progressSnapshots.length - 1]!.done).toBe(true);
    expect(progressSnapshots[progressSnapshots.length - 1]!.cardsReady).toBe(3);

    // 3. Рабочие URL записаны в глобальный кэш для 0 мс рендера при открытии доски
    expect(getResolvedUrl('shell:1|gold_rare')).toContain('shells/rarity-1.webp');
    expect(getResolvedPortrait(['portrait:test-card-0:r0:p'])?.src).toContain('/api/img?u=');
    expect(requestedUrls.some((u) => u.includes('w=280'))).toBe(true);
    expect(requestedUrls.some((u) => u.includes('w=64'))).toBe(true);
  });

  it('preloadRoundAssets default browser loader calls img.decode() and settles even if decode() rejects or image errors', async () => {
    clearResolvedImageCaches();

    let decodeCalls = 0;
    const originalImage = (globalThis as unknown as { Image?: unknown }).Image;

    class MockBrowserImage {
      referrerPolicy = '';
      decoding = '';
      fetchPriority = '';
      complete = false;
      naturalWidth = 0;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      private _src = '';

      get src() {
        return this._src;
      }

      set src(value: string) {
        this._src = value;
        queueMicrotask(() => {
          if (value.includes('fail-portrait')) {
            this.onerror?.();
          } else {
            this.complete = true;
            this.naturalWidth = 280;
            this.onload?.();
          }
        });
      }

      decode(): Promise<void> {
        decodeCalls += 1;
        if (this._src.includes('rarity-1')) {
          return Promise.reject(new Error('decode unsupported'));
        }
        return Promise.resolve();
      }
    }

    (globalThis as unknown as { Image?: unknown }).Image = MockBrowserImage;
    try {
      const card: DraftCard = {
        id: 'decode-test-1',
        basePlayerId: '250001',
        name: 'Decode Tester',
        ovr: 88,
        positions: ['CB'],
        cardType: 'STANDARD',
        rarityId: 1,
        tierCost: 10,
        coinPrice: 50000,
        clubId: '243',
        clubName: 'Real Madrid',
        leagueId: '53',
        leagueName: 'LALIGA EA SPORTS',
        nationId: '18',
        nationName: 'France',
        imageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p250001.webp',
        sourceImageUrl: 'https://ratings-images-prod.pulse.ea.com/FC27/components/players/p250001.webp',
      };

      const res = await preloadRoundAssets(
        [card],
        { resolveCardImageUrl, resolveCardEmblemUrls },
        { isElectron: false, proxyBase: '', concurrency: 4 },
      );

      expect(res.done).toBe(true);
      expect(res.cardsReady).toBe(1);
      expect(res.failed).toBe(0);
      expect(decodeCalls).toBeGreaterThanOrEqual(4);
    } finally {
      (globalThis as unknown as { Image?: unknown }).Image = originalImage;
    }
  });
});
