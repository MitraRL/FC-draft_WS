import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  FORMATION_LIST,
  FORMATIONS,
  computeSummaryPitchCardSize,
  getSummaryPitchLayout,
} from '../shared/formations';
import { applyDraftAction, createInitialDraftState } from '../shared/engine/draftEngine';
import { MOCK_CARDS, generateDraftPack } from '../shared/data/mockCards';
import { DraftSummary } from '../src/components/DraftSummary';
import type { DraftCard, DraftState, FormationId } from '../shared/types';

const realCards: DraftCard[] = (() => {
  try {
    const raw = JSON.parse(readFileSync(resolve(process.cwd(), 'public/data/fc27_cards_db.json'), 'utf8'));
    return Array.isArray(raw) ? raw : Array.isArray(raw?.cards) ? raw.cards : MOCK_CARDS;
  } catch {
    return MOCK_CARDS;
  }
})();

interface Rect {
  slotId: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function buildSlotRects(formationId: FormationId, pitchW: number, pitchH: number): Rect[] {
  const preset = FORMATIONS[formationId];
  const layout = getSummaryPitchLayout(preset);
  const { width, height } = computeSummaryPitchCardSize(pitchW, pitchH, layout);

  return preset.slots.map((slot) => {
    const coord = layout.slots[slot.slotId]!;
    const cx = (coord.x / 100) * pitchW;
    const cy = (coord.y / 100) * pitchH;
    return {
      slotId: slot.slotId,
      left: cx - width / 2,
      right: cx + width / 2,
      top: cy - height / 2,
      bottom: cy + height / 2,
    };
  });
}

function rectsOverlap(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

function buildFinishedDraft(formationId: FormationId): DraftState {
  const seed = 20261225;
  const pack = generateDraftPack(formationId, { seed }, realCards);
  let state = createInitialDraftState({
    pack,
    seed,
    settings: {
      formationId,
      formationSelectionMode: 'fixed',
      appMode: 'LOCAL',
      redName: 'Красный',
      blueName: 'Синий',
      startingBudget: 120,
    },
  });

  // Быстро проигрываем все шаги драфта до статуса FINISHED
  let guard = 0;
  while (state.status === 'IN_PROGRESS' && guard < 240) {
    guard += 1;
    const turn = state.currentTurn;
    const round = state.rounds[state.currentRoundIndex];
    if (!round || !turn) break;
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
      else break;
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

describe('Summary pitch geometry & symmetry (all formations)', () => {
  it('центрирует GK строго на x=50 и выравнивает симметричные пары по Y и X для всех 5 схем', () => {
    for (const formation of FORMATION_LIST) {
      const layout = getSummaryPitchLayout(formation);
      const gk = layout.slots.GK;
      expect(gk).toBeDefined();
      expect(gk!.x).toBe(50);
      expect(gk!.y).toBeGreaterThanOrEqual(87);

      // Все 11 слотов присутствуют
      expect(Object.keys(layout.slots)).toHaveLength(11);

      // Проверка зеркальных пар
      const mirrorPairs: Array<[string, string]> = [
        ['LB', 'RB'],
        ['CM_1', 'CM_2'],
        ['CDM_1', 'CDM_2'],
        ['LW', 'RW'],
        ['LM', 'RM'],
        ['CAM_1', 'CAM_3'],
        ['ST_1', 'ST_2'],
      ];

      for (const [leftId, rightId] of mirrorPairs) {
        const left = layout.slots[leftId];
        const right = layout.slots[rightId];
        if (left && right) {
          expect(left.y, `${formation.id}: ${leftId}.y === ${rightId}.y`).toBe(right.y);
          expect(left.x + right.x, `${formation.id}: ${leftId}.x + ${rightId}.x === 100`).toBe(100);
        }
      }

      // Проверка линии ЦЗ (2 CB или 3 CB)
      if (layout.slots.CB_3) {
        expect(layout.slots.CB_1!.y).toBe(layout.slots.CB_2!.y);
        expect(layout.slots.CB_2!.y).toBe(layout.slots.CB_3!.y);
        expect(layout.slots.CB_2!.x).toBe(50);
        expect(layout.slots.CB_1!.x + layout.slots.CB_3!.x).toBe(100);
      } else {
        expect(layout.slots.CB_1!.y).toBe(layout.slots.CB_2!.y);
        expect(layout.slots.CB_1!.x + layout.slots.CB_2!.x).toBe(100);
      }

      // Центральные позиции строго на x=50
      for (const centerId of ['ST', 'CAM', 'CAM_2']) {
        if (layout.slots[centerId]) {
          expect(layout.slots[centerId]!.x, `${formation.id}: ${centerId}.x === 50`).toBe(50);
        }
      }
    }
  });

  it('гарантирует 0 пересечений карт и 0 выходов за границы поля на 1920×1080, 1366×768 и 1366×700', () => {
    // Реалистичные размеры одного поля в 2-колоночном макете с узким 12-м слотом
    const pitchViewports = [
      { label: '1920x1080', width: 825, height: 704 },
      { label: '1440x900', width: 604, height: 560 },
      { label: '1366x768', width: 562, height: 444 },
      { label: '1366x700-windowed', width: 562, height: 388 },
    ];

    for (const vp of pitchViewports) {
      for (const formation of FORMATION_LIST) {
        const rects = buildSlotRects(formation.id, vp.width, vp.height);

        // Каждая карта целиком внутри границ поля с запасом >= 4px
        for (const rect of rects) {
          expect(rect.left, `${vp.label} ${formation.id} ${rect.slotId} left`).toBeGreaterThanOrEqual(4);
          expect(rect.right, `${vp.label} ${formation.id} ${rect.slotId} right`).toBeLessThanOrEqual(
            vp.width - 4,
          );
          expect(rect.top, `${vp.label} ${formation.id} ${rect.slotId} top`).toBeGreaterThanOrEqual(4);
          expect(rect.bottom, `${vp.label} ${formation.id} ${rect.slotId} bottom`).toBeLessThanOrEqual(
            vp.height - 4,
          );
        }

        // Ни одна пара карт не пересекается и сохраняет чистый зазор
        for (let i = 0; i < rects.length; i += 1) {
          for (let j = i + 1; j < rects.length; j += 1) {
            const a = rects[i]!;
            const b = rects[j]!;
            expect(
              rectsOverlap(a, b),
              `${vp.label} ${formation.id}: ${a.slotId} пересекается с ${b.slotId}`,
            ).toBe(false);

            // Если карты пересекаются по X (находятся в одном вертикальном столбце), вертикальный зазор >= 6px
            const xOverlap = a.left < b.right && a.right > b.left;
            if (xOverlap) {
              const vGap = Math.max(a.top - b.bottom, b.top - a.bottom);
              expect(
                vGap,
                `${vp.label} ${formation.id}: зазор ${a.slotId}<->${b.slotId} слишком мал (${vGap.toFixed(1)}px)`,
              ).toBeGreaterThanOrEqual(6);
            }
          }
        }
      }
    }
  });

  it('рендерит DraftSummary с объединённой шапкой, раздельными OVR/Ср. GG, 11 слотами и формой H2H для 4-3-3 (4), 4-2-3-1 и 3-5-2', () => {
    for (const formationId of ['4-3-3 (4)', '4-2-3-1', '3-5-2'] as const) {
      const draft = buildFinishedDraft(formationId);
      expect(draft.status).toBe('FINISHED');

      const html = renderToStaticMarkup(
        createElement(DraftSummary, {
          draft,
          mySide: 'RED',
          isHost: true,
          isOnline: false,
          history: [],
          onSaveMatchHistory: () => {},
          onDeleteHistoryEntry: () => {},
          onUndo: () => {},
          onInspectBoard: () => {},
          onReturnToLobby: () => {},
        }),
      );

      expect(html).toContain('data-testid="draft-summary-root"');
      expect(html).toContain(`data-formation-id="${formationId}"`);
      expect(html).toContain('data-line-count="5"');
      // Нет старого тройного дублирования заголовка «Потрачено PTS» / «Цена в монетах» / авто-тренера
      expect(html).not.toContain('Потрачено PTS');
      expect(html).not.toContain('Авто-тренер');
      // Раздельные пилюли OVR и Ср. GG
      expect(html).toContain('summary-metric-pill__label">OVR</span>');
      expect(html).toContain('Ср. GG');
      // Присутствуют нижние блоки
      expect(html).toContain('Чек-лист сборки в EA FC 27');
      expect(html).toContain('data-testid="summary-save-h2h"');
      // Ровно 22 слота на двух полях
      const slotMatches = html.match(/data-pitch-slot="/g) ?? [];
      expect(slotMatches).toHaveLength(22);
    }
  });
});
