import fs from 'node:fs';
import { expect, it, vi } from 'vitest';
import { CloudClientTransport, CloudHostTransport } from '../shared/cloudRealtime';
import { applyDraftAction, getCardPickability, createInitialDraftState, DEFAULT_DRAFT_SETTINGS } from '../shared/engine/draftEngine';
import { buildPublicDraftSnapshot, hydratePublicSnapshotToRoomSnapshot } from '../shared/publicSnapshot';
import type { DraftState, PlayerSide, RoomSnapshot } from '../shared/types';

const bus = vi.hoisted(() => ({
  listeners: new Map<string, Set<(payload: unknown) => void>>(),
  drop: '',
  loseReply: false,
}));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    realtime: { disconnect() {} },
    removeChannel: async () => {},
    channel: () => {
      const own = new Map<string, (payload: unknown) => void>();
      return {
        on(_kind: string, filter: { event: string }, callback: (payload: unknown) => void) {
          own.set(filter.event, callback);
          if (!bus.listeners.has(filter.event)) bus.listeners.set(filter.event, new Set());
          bus.listeners.get(filter.event)!.add(callback);
          return this;
        },
        subscribe(callback: (status: string) => void) { callback('SUBSCRIBED'); },
        track: async () => {}, untrack: async () => {}, presenceState: () => ({}),
        async send(message: { event: string; payload: unknown }) {
          if (bus.loseReply && ['state_snapshot', 'ACTION_ACK'].includes(message.event)) return 'ok';
          if (bus.drop === message.event) { bus.drop = ''; return 'ok'; }
          for (const listener of bus.listeners.get(message.event) ?? []) {
            if (listener !== own.get(message.event)) listener(JSON.parse(JSON.stringify({ payload: message.payload })));
          }
          return 'ok';
        },
      };
    },
  }),
}));

const cards = JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')).cards;
const config = { publicWebUrl: 'https://example.org/', supabaseUrl: 'https://example.supabase.co', supabaseAnonKey: 'test' };
const roomId = 'VETO1234';
const pin = 'TestPin12345';

it.each(['RED', 'BLUE'] as const)('облачное лобби, вето, откат, раунд и итог, хост %s', async hostSide => {
  vi.useFakeTimers();
  bus.listeners.clear();
  const guestSide: PlayerSide = hostSide === 'RED' ? 'BLUE' : 'RED';
  const settings = { ...DEFAULT_DRAFT_SETTINGS, appMode: 'ONLINE' as const, initialControlMode: 'PLAYERS' as const,
    formationSelectionMode: 'veto' as const, formationVetoPoolSize: 5, formationVetoFirstBan: hostSide, roundIntroMs: 0 };
  const participants = [
    { role: 'HOST' as const, name: 'Host', side: hostSide, ready: false, connected: true },
    { role: 'GUEST' as const, name: 'Guest', side: guestSide, ready: false, connected: false },
  ];
  let state: DraftState | null = null;
  let revision = 1;
  let guest: RoomSnapshot | undefined;
  let spectator: RoomSnapshot | undefined;
  let pending = false;
  const publish = () => { revision++; host.broadcastSnapshot(true); };
  const host = new CloudHostTransport({ config, roomId, playerPin: pin, hostName: 'Host', hostClientId: 'host',
    callbacks: {
      buildSnapshot: hostNow => {
        const snap = buildPublicDraftSnapshot(state, { roomId, hostNow, stateVersion: revision,
          lobby: { hostSide, hostName: 'Host', guestName: 'Guest', participants, settings,
            formationId: state?.formation.id ?? settings.formationId, controlMode: 'PLAYERS' } });
        const wire = JSON.stringify(snap);
        expect(Buffer.byteLength(wire)).toBeLessThan(50000);
        expect(wire).not.toContain('ggrByPosition');
        expect(wire).not.toContain(pin);
        return snap;
      },
      onPresenceChanged() {},
      onPlayerJoin: () => { participants[1]!.connected = true; publish(); },
      onPlayerReady: ({ ready }) => { participants[1]!.ready = ready; publish(); },
      onPlayerAction: ({ action }) => {
        const result = applyDraftAction(state!, action, { isHost: false, actorSide: guestSide }, Date.now(), { sourceCards: cards });
        if (!result.ok) return result.message;
        state = result.state;
        publish();
      },
    },
  });
  const client = new CloudClientTransport({ config, roomId, role: 'player', clientId: 'guest', pin, playerName: 'Guest',
    callbacks: { onRoomClosed() {}, onStatusChanged() {}, onPending: value => { pending = value; },
      onSnapshot: snap => { guest = hydratePublicSnapshotToRoomSnapshot(snap); } } });
  const watch = new CloudClientTransport({ config, roomId, role: 'spectator', clientId: 'watch',
    callbacks: { onRoomClosed() {}, onStatusChanged() {},
      onSnapshot: snap => { spectator = hydratePublicSnapshotToRoomSnapshot(snap); } } });
  try {
    await vi.advanceTimersByTimeAsync(1000);
    expect(guest?.lobby.phase).toBe('LOBBY');
    expect(participants[1]!.connected).toBe(true);
    participants[0]!.ready = true;
    publish();
    expect(guest?.lobby.participants[0]?.ready).toBe(true);
    bus.drop = 'player_ready';
    client.sendPlayerReady(true);
    expect(pending).toBe(true);
    bus.drop = 'player_ready';
    publish();
    expect(pending).toBe(true);
    await vi.advanceTimersByTimeAsync(2151);
    expect(pending).toBe(false);
    client.sendPlayerReady(true);
    expect(participants.every(p => p.ready)).toBe(true);
    state = createInitialDraftState({ settings, seed: 777 });
    bus.drop = 'state_snapshot';
    publish();
    expect(guest?.lobby.phase).toBe('LOBBY');
    await vi.advanceTimersByTimeAsync(6200);
    expect(guest?.draft?.formationVeto?.currentTurnSide).toBe(hostSide);
    const pool = guest!.draft!.formationVeto!.pool;
    expect(pool).toHaveLength(5);
    client.sendPlayerAction({ type: 'BAN_FORMATION', formationId: pool[0]! });
    expect(pending).toBe(false);
    expect(state.formationVeto!.bans).toHaveLength(0);
    const applyHost = (action: Parameters<typeof applyDraftAction>[1]) => {
      const result = applyDraftAction(state!, action, { isHost: true, actorSide: hostSide }, Date.now(), { sourceCards: cards });
      expect(result.ok).toBe(true);
      state = result.state;
      publish();
    };
    applyHost({ type: 'BAN_FORMATION', formationId: pool[0]! });
    let rejoined: RoomSnapshot | undefined;
    const refreshed = new CloudClientTransport({ config, roomId, role: 'player', clientId: 'guest', pin, playerName: 'Guest',
      callbacks: { onRoomClosed() {}, onStatusChanged() {},
        onSnapshot: snap => { rejoined = hydratePublicSnapshotToRoomSnapshot(snap); } } });
    try {
      await vi.advanceTimersByTimeAsync(1000);
      expect(rejoined?.draft?.formationVeto?.currentTurnSide).toBe(guestSide);
      refreshed.sendPlayerAction({ type: 'BAN_FORMATION', formationId: pool[1]! });
    } finally {
      await refreshed.disconnect();
    }
    expect(guest?.draft?.formationVeto?.bans).toHaveLength(2);
    applyHost({ type: 'UNDO' });
    expect(spectator?.draft?.formationVeto?.bans).toHaveLength(1);
    bus.drop = 'player_action';
    client.sendPlayerAction({ type: 'BAN_FORMATION', formationId: pool[1]! });
    expect(pending).toBe(true);
    await vi.advanceTimersByTimeAsync(1001);
    expect(pending).toBe(false);
    expect(state.formationVeto!.bans).toHaveLength(2);
    applyHost({ type: 'BAN_FORMATION', formationId: pool[2]! });
    bus.loseReply = true;
    client.sendPlayerAction({ type: 'BAN_FORMATION', formationId: pool[3]! });
    expect(pending).toBe(true);
    expect(state.formationVeto!.bans).toHaveLength(4);
    bus.loseReply = false;
    await vi.advanceTimersByTimeAsync(1001);
    expect(pending).toBe(false);
    expect(state.formationVeto!.bans).toHaveLength(4);
    expect(guest?.draft?.formationVeto?.selectedFormationId).toBe(pool[4]);
    expect(spectator?.draft?.formationVeto?.selectedFormationId).toBe(pool[4]);
    await vi.advanceTimersByTimeAsync(1800);
    applyHost({ type: 'START_DRAFT_AFTER_VETO' });
    expect(guest?.draft?.rounds[0]?.cards).toHaveLength(30);
    expect(spectator?.draft?.status).toBe('IN_PROGRESS');
    const cardId = guest!.draft!.rounds[0]!.cards[0]!.id;
    if (state.currentTurn!.side === hostSide) applyHost({ type: 'BAN_CARD', cardId });
    else client.sendPlayerAction({ type: 'BAN_CARD', cardId });
    expect(spectator?.draft?.rounds[0]?.bannedCardIds).toEqual([cardId]);
    for (let step = 0; state.currentTurn && step < 100; step++) {
      const round = state.rounds[state.currentRoundIndex]!;
      const picking = state.currentTurn.type === 'PICK';
      const next = round.cards.find(c => !round.bannedCardIds.includes(c.id) &&
        !round.pickedCardIds[c.id] && (!picking || getCardPickability(state!, c.id).allowed))!;
      const action = picking
        ? { type: 'PICK_CARD' as const, cardId: next.id, slotId: getCardPickability(state, next.id).candidateSlots![0]!.slotId }
        : { type: 'BAN_CARD' as const, cardId: next.id };
      if (state.currentTurn.side === hostSide) applyHost(action);
      else client.sendPlayerAction(action);
    }
    expect(guest?.draft?.status).toBe('FINISHED');
  } finally {
    bus.loseReply = false;
    await watch.disconnect();
    await client.disconnect();
    await host.closeRoom();
    vi.useRealTimers();
  }
});
