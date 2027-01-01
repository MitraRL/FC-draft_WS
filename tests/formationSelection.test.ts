import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { generateDraftPack, isFullbackRoundPositions } from '../shared/data/mockCards';
import {
  DEFAULT_DRAFT_SETTINGS,
  applyDraftAction,
  createInitialDraftState,
  normalizeDraftFormationSettings,
} from '../shared/engine/draftEngine';
import { FORMATIONS } from '../shared/formations';
import {
  buildPublicDraftSnapshot,
  hydratePublicSnapshotToRoomSnapshot,
} from '../shared/publicSnapshot';
import type { DraftCard, DraftSettings, FormationId } from '../shared/types';
import { mergeDraftSettings } from '../src/utils/storage';

const realCards = (
  JSON.parse(fs.readFileSync('public/data/fc27_cards_db.json', 'utf8')) as { cards: DraftCard[] }
).cards;

describe('Выбор тактической схемы (4-2-3-1, 4-4-2, 3-5-2, 4-3-3 (4), 4-2-1-3)', () => {
  const TARGET_FORMATIONS: FormationId[] = ['4-2-3-1', '4-4-2', '3-5-2', '4-3-3 (4)', '4-2-1-3'];

  it('сохраняет выбранную схему даже при старом useIndividualFormations=true со старой 4-2-1-3 и перегенерирует несовпавший пак', () => {
    const staleSavedSettings: DraftSettings = {
      ...DEFAULT_DRAFT_SETTINGS,
      formationId: '4-2-1-3',
      useIndividualFormations: true,
      redFormationId: '4-2-1-3',
      blueFormationId: '4-2-1-3',
    };
    const stalePack4213 = generateDraftPack('4-2-1-3', { seed: 4213 }, realCards);

    for (const target of TARGET_FORMATIONS) {
      const preset = FORMATIONS[target];

      // Симулируем выбор схемы в лобби/стартовом меню поверх старых настроек
      const draft = createInitialDraftState({
        settings: {
          ...staleSavedSettings,
          formationId: target,
        },
        pack: stalePack4213, // специально передаём устаревший пак от 4-2-1-3
        sourceCards: realCards,
        seed: 9001,
      });

      expect(draft.formation.id).toBe(target);
      expect(draft.players.RED.formation.id).toBe(target);
      expect(draft.players.BLUE.formation.id).toBe(target);
      expect(draft.settings.formationId).toBe(target);
      expect(draft.settings.useIndividualFormations).toBe(false);

      // Ровно 11 слотов, совпадающих со схемой
      const expectedSlotIds = preset.slots.map((s) => s.slotId);
      expect(Object.keys(draft.players.RED.slots)).toEqual(expectedSlotIds);
      expect(Object.keys(draft.players.BLUE.slots)).toEqual(expectedSlotIds);
      expect(draft.players.RED.formation.slots).toHaveLength(11);
      expect(draft.players.BLUE.formation.slots).toHaveLength(11);

      // Раунды и позиции раундов полностью соответствуют выбранной схеме
      expect(draft.rounds).toHaveLength(preset.rounds.length);
      draft.rounds.forEach((round, idx) => {
        expect(round.slotIds).toEqual(preset.rounds[idx]!.slotIds);
        expect(round.positions).toEqual(preset.rounds[idx]!.positions);
        expect(round.cards).toHaveLength(30);
      });
    }
  });

  it('корректно обрабатывает схему без крайних защитников (3-5-2) и схемы с крайками (4-4-2, 4-2-3-1)', () => {
    const pack352 = generateDraftPack('3-5-2', { seed: 3520 }, realCards);
    expect(pack352.formationId).toBe('3-5-2');
    expect(pack352.rounds).toHaveLength(4);
    // В 3-5-2 нет ни одного раунда крайних защитников
    for (const round of pack352.rounds) {
      expect(isFullbackRoundPositions(round.positions)).toBe(false);
      expect(round.cards).toHaveLength(30);
    }
    // Проверяем структуру 3-5-2: Р1 GK+3CB, Р2 LM+RM, Р3 2CDM+CAM, Р4 2ST
    expect(pack352.rounds[0]!.positions).toEqual(['GK', 'CB', 'CB', 'CB']);
    expect(pack352.rounds[1]!.positions).toEqual(['LM', 'RM']);
    expect(pack352.rounds[2]!.positions).toEqual(['CDM', 'CDM', 'CAM']);
    expect(pack352.rounds[3]!.positions).toEqual(['ST', 'ST']);

    // В 4-4-2 — 5 раундов, Р2 = LB+RB (гарант крайков активен), Р4 = LM+RM, Р5 = 2 ST
    const pack442 = generateDraftPack('4-4-2', { seed: 4420 }, realCards);
    expect(pack442.formationId).toBe('4-4-2');
    expect(pack442.rounds).toHaveLength(5);
    expect(isFullbackRoundPositions(pack442.rounds[1]!.positions)).toBe(true);
    expect(pack442.rounds[3]!.positions).toEqual(['LM', 'RM']);
    expect(pack442.rounds[4]!.positions).toEqual(['ST', 'ST']);

    // В 4-2-3-1 — 4 раунда: Р1 GK+2CB, Р2 LB+RB, Р3 2CDM+CAM, Р4 LM+ST+RM
    const pack4231 = generateDraftPack('4-2-3-1', { seed: 4231 }, realCards);
    expect(pack4231.formationId).toBe('4-2-3-1');
    expect(pack4231.rounds).toHaveLength(4);
    expect(isFullbackRoundPositions(pack4231.rounds[1]!.positions)).toBe(true);
    expect(pack4231.rounds[2]!.positions).toEqual(['CDM', 'CDM', 'CAM']);
    expect(pack4231.rounds[3]!.positions).toEqual(['LM', 'ST', 'RM']);
  });

  it('сохраняет индивидуальные разные схемы (Красный 4-4-2, Синий 3-5-2), но сбрасывает при явном выборе общей схемы', () => {
    const splitSettings: DraftSettings = {
      ...DEFAULT_DRAFT_SETTINGS,
      formationId: '4-4-2',
      useIndividualFormations: true,
      redFormationId: '4-4-2',
      blueFormationId: '3-5-2',
    };

    const splitDraft = createInitialDraftState({
      settings: splitSettings,
      sourceCards: realCards,
      seed: 1234,
    });
    expect(splitDraft.players.RED.formation.id).toBe('4-4-2');
    expect(splitDraft.players.BLUE.formation.id).toBe('3-5-2');

    // Если пользователь в лобби явно выбрал общую схему 4-2-3-1 — индивидуальный режим сбрасывается
    const unified = normalizeDraftFormationSettings(splitSettings, '4-2-3-1');
    expect(unified.formationId).toBe('4-2-3-1');
    expect(unified.useIndividualFormations).toBe(false);
    expect(unified.redFormationId).toBe('4-2-3-1');
    expect(unified.blueFormationId).toBe('4-2-3-1');

    // mergeDraftSettings не теряет выбранную схему при подгрузке сохранённых настроек
    const merged = mergeDraftSettings(DEFAULT_DRAFT_SETTINGS, {
      formationId: '3-5-2',
      useIndividualFormations: false,
      redFormationId: '3-5-2',
      blueFormationId: '3-5-2',
    });
    expect(merged.formationId).toBe('3-5-2');
    expect(merged.redFormationId).toBe('3-5-2');
    expect(merged.blueFormationId).toBe('3-5-2');
  });

  it('publicSnapshot корректно передаёт активную схему (4-2-3-1, 4-4-2, 3-5-2), работает после F5/Undo и весит < 50 КБ', () => {
    for (const target of ['4-2-3-1', '4-4-2', '3-5-2'] as FormationId[]) {
      let state = createInitialDraftState({
        settings: {
          ...DEFAULT_DRAFT_SETTINGS,
          formationId: target,
          appMode: 'ONLINE',
          initialControlMode: 'PLAYERS',
          roundIntroMs: 0,
        },
        sourceCards: realCards,
        seed: 5555,
      });

      // Выполняем бан и UNDO/REDO — проверяем, что схема не слетает
      const firstCardId = state.rounds[0]!.cards[0]!.id;
      const banRes = applyDraftAction(state, { type: 'BAN_CARD', cardId: firstCardId }, { isHost: true, actorSide: 'RED' });
      expect(banRes.ok).toBe(true);
      if (banRes.ok) state = banRes.state;

      const undoRes = applyDraftAction(state, { type: 'UNDO' }, { isHost: true, actorSide: 'RED' });
      expect(undoRes.ok).toBe(true);
      if (undoRes.ok) state = undoRes.state;
      expect(state.formation.id).toBe(target);
      expect(state.players.RED.formation.id).toBe(target);
      expect(state.players.BLUE.formation.id).toBe(target);

      const snapshot = buildPublicDraftSnapshot(state, {
        roomId: 'FORMTEST',
        phase: 'DRAFTING',
        stateVersion: 3,
        spectatorCount: 2,
      });

      const byteSize = Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
      expect(byteSize).toBeLessThan(50 * 1024);

      expect(snapshot.lobby.formationId).toBe(target);
      expect(snapshot.draft?.formationId).toBe(target);
      expect(snapshot.draft?.players.RED.formationId).toBe(target);
      expect(snapshot.draft?.players.BLUE.formationId).toBe(target);

      // Гидратация у гостя/наблюдателя (F5)
      const hydrated = hydratePublicSnapshotToRoomSnapshot(snapshot);
      expect(hydrated.lobby.formationId).toBe(target);
      expect(hydrated.draft?.formation.id).toBe(target);
      expect(hydrated.draft?.players.RED.formation.id).toBe(target);
      expect(hydrated.draft?.players.BLUE.formation.id).toBe(target);
      expect(hydrated.draft?.rounds).toHaveLength(FORMATIONS[target].rounds.length);
      expect(hydrated.draft?.players.RED.formation.slots.map((s) => s.slotId)).toEqual(
        FORMATIONS[target].slots.map((s) => s.slotId),
      );
    }
  });
});
