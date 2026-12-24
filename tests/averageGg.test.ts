import { expect, it } from 'vitest';
import { averageGg } from '../shared/engine/averageGg';

const starters = Array.from({ length: 11 }, (_, i) => ({ card: { ggRating: 84.44 + i } }));

it('пустой состав', () => expect(averageGg([])).toBeNull());
it('округляет среднее 11 игроков', () => expect(averageGg(starters)).toBe(89.4));
it('исключает запасного Пандоры', () => {
  const squad = { startingAssignments: starters, benchedCard: { ggRating: 60 } };
  expect(averageGg(squad.startingAssignments)).toBe(89.4);
});
it('пропускает отсутствующий рейтинг и пустые слоты', () => {
  expect(averageGg([{ card: {} }, { card: null }, { card: { ggRating: 87.6 } }])).toBe(87.6);
});
