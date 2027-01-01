import type { FormationId, FormationPreset } from './types';

/**
 * Пресеты тактических схем EA FC 27 с координатами позиций на поле (x, y в %)
 * и разбивкой на 4 или 5 раундов.
 * В каждой схеме ровно 11 слотов, а в раунде 1 первый пик строго вратарь (GK).
 */
export const FORMATIONS: Record<FormationId, FormationPreset> = {
  '4-2-1-3': {
    id: '4-2-1-3',
    name: '4-2-1-3',
    description: 'Мета-схема с двумя опорниками, атакующим полузащитником и быстрым трио в атаке (4 раунда).',
    slots: [
      { slotId: 'GK', position: 'GK', label: 'GK', x: 50, y: 89, roundIndex: 0 },
      { slotId: 'CB_1', position: 'CB', label: 'CB', x: 37, y: 74, roundIndex: 0 },
      { slotId: 'CB_2', position: 'CB', label: 'CB', x: 63, y: 74, roundIndex: 0 },
      { slotId: 'LB', position: 'LB', label: 'LB', x: 14, y: 70, roundIndex: 1 },
      { slotId: 'RB', position: 'RB', label: 'RB', x: 86, y: 70, roundIndex: 1 },
      { slotId: 'CDM_1', position: 'CDM', label: 'CDM', x: 37, y: 55, roundIndex: 2 },
      { slotId: 'CDM_2', position: 'CDM', label: 'CDM', x: 63, y: 55, roundIndex: 2 },
      { slotId: 'CAM', position: 'CAM', label: 'CAM', x: 50, y: 38, roundIndex: 2 },
      { slotId: 'LW', position: 'LW', label: 'LW', x: 18, y: 22, roundIndex: 3 },
      { slotId: 'ST', position: 'ST', label: 'ST', x: 50, y: 15, roundIndex: 3 },
      { slotId: 'RW', position: 'RW', label: 'RW', x: 82, y: 22, roundIndex: 3 },
    ],
    rounds: [
      {
        roundNumber: 1,
        title: 'Раунд 1: Вратарь и центр обороны',
        slotIds: ['GK', 'CB_1', 'CB_2'],
        positions: ['GK', 'CB', 'CB'],
        requireGkFirstPick: true,
      },
      {
        roundNumber: 2,
        title: 'Раунд 2: Фланги обороны',
        slotIds: ['LB', 'RB'],
        positions: ['LB', 'RB'],
      },
      {
        roundNumber: 3,
        title: 'Раунд 3: Опорная зона и плеймейкер',
        slotIds: ['CDM_1', 'CDM_2', 'CAM'],
        positions: ['CDM', 'CDM', 'CAM'],
      },
      {
        roundNumber: 4,
        title: 'Раунд 4: Тройка нападения',
        slotIds: ['LW', 'ST', 'RW'],
        positions: ['LW', 'ST', 'RW'],
      },
    ],
  },

  '4-4-2': {
    id: '4-4-2',
    name: '4-4-2',
    description: 'Классический баланс с двумя линиями по четыре и связкой двух форвардов (5 раундов).',
    slots: [
      { slotId: 'GK', position: 'GK', label: 'GK', x: 50, y: 89, roundIndex: 0 },
      { slotId: 'CB_1', position: 'CB', label: 'CB', x: 37, y: 74, roundIndex: 0 },
      { slotId: 'CB_2', position: 'CB', label: 'CB', x: 63, y: 74, roundIndex: 0 },
      { slotId: 'LB', position: 'LB', label: 'LB', x: 14, y: 70, roundIndex: 1 },
      { slotId: 'RB', position: 'RB', label: 'RB', x: 86, y: 70, roundIndex: 1 },
      { slotId: 'CM_1', position: 'CM', label: 'CM', x: 37, y: 49, roundIndex: 2 },
      { slotId: 'CM_2', position: 'CM', label: 'CM', x: 63, y: 49, roundIndex: 2 },
      { slotId: 'LM', position: 'LM', label: 'LM', x: 15, y: 44, roundIndex: 3 },
      { slotId: 'RM', position: 'RM', label: 'RM', x: 85, y: 44, roundIndex: 3 },
      { slotId: 'ST_1', position: 'ST', label: 'ST', x: 38, y: 18, roundIndex: 4 },
      { slotId: 'ST_2', position: 'ST', label: 'ST', x: 62, y: 18, roundIndex: 4 },
    ],
    rounds: [
      {
        roundNumber: 1,
        title: 'Раунд 1: Вратарь и центр обороны',
        slotIds: ['GK', 'CB_1', 'CB_2'],
        positions: ['GK', 'CB', 'CB'],
        requireGkFirstPick: true,
      },
      {
        roundNumber: 2,
        title: 'Раунд 2: Фланги обороны',
        slotIds: ['LB', 'RB'],
        positions: ['LB', 'RB'],
      },
      {
        roundNumber: 3,
        title: 'Раунд 3: Центр полузащиты',
        slotIds: ['CM_1', 'CM_2'],
        positions: ['CM', 'CM'],
      },
      {
        roundNumber: 4,
        title: 'Раунд 4: Фланги полузащиты',
        slotIds: ['LM', 'RM'],
        positions: ['LM', 'RM'],
      },
      {
        roundNumber: 5,
        title: 'Раунд 5: Дуэт форвардов',
        slotIds: ['ST_1', 'ST_2'],
        positions: ['ST', 'ST'],
      },
    ],
  },

  '4-3-3 (4)': {
    id: '4-3-3 (4)',
    name: '4-3-3 (4)',
    description: 'Атакующая 4-3-3 с «десяткой» под нападающим и двумя бокс-ту-бокс полузащитниками (4 раунда).',
    slots: [
      { slotId: 'GK', position: 'GK', label: 'GK', x: 50, y: 89, roundIndex: 0 },
      { slotId: 'CB_1', position: 'CB', label: 'CB', x: 37, y: 74, roundIndex: 0 },
      { slotId: 'CB_2', position: 'CB', label: 'CB', x: 63, y: 74, roundIndex: 0 },
      { slotId: 'LB', position: 'LB', label: 'LB', x: 14, y: 70, roundIndex: 1 },
      { slotId: 'RB', position: 'RB', label: 'RB', x: 86, y: 70, roundIndex: 1 },
      { slotId: 'CM_1', position: 'CM', label: 'CM', x: 34, y: 53, roundIndex: 2 },
      { slotId: 'CM_2', position: 'CM', label: 'CM', x: 66, y: 53, roundIndex: 2 },
      { slotId: 'CAM', position: 'CAM', label: 'CAM', x: 50, y: 37, roundIndex: 2 },
      { slotId: 'LW', position: 'LW', label: 'LW', x: 18, y: 22, roundIndex: 3 },
      { slotId: 'ST', position: 'ST', label: 'ST', x: 50, y: 15, roundIndex: 3 },
      { slotId: 'RW', position: 'RW', label: 'RW', x: 82, y: 22, roundIndex: 3 },
    ],
    rounds: [
      {
        roundNumber: 1,
        title: 'Раунд 1: Вратарь и центр обороны',
        slotIds: ['GK', 'CB_1', 'CB_2'],
        positions: ['GK', 'CB', 'CB'],
        requireGkFirstPick: true,
      },
      {
        roundNumber: 2,
        title: 'Раунд 2: Фланги обороны',
        slotIds: ['LB', 'RB'],
        positions: ['LB', 'RB'],
      },
      {
        roundNumber: 3,
        title: 'Раунд 3: Треугольник полузащиты',
        slotIds: ['CM_1', 'CM_2', 'CAM'],
        positions: ['CM', 'CM', 'CAM'],
      },
      {
        roundNumber: 4,
        title: 'Раунд 4: Тройка нападения',
        slotIds: ['LW', 'ST', 'RW'],
        positions: ['LW', 'ST', 'RW'],
      },
    ],
  },

  '4-2-3-1': {
    id: '4-2-3-1',
    name: '4-2-3-1',
    description: 'Сбалансированная 4-2-3-1 с парой опорников, «десяткой» и флангами LM/RM под форвардом (4 раунда).',
    slots: [
      { slotId: 'GK', position: 'GK', label: 'GK', x: 50, y: 89, roundIndex: 0 },
      { slotId: 'CB_1', position: 'CB', label: 'CB', x: 37, y: 74, roundIndex: 0 },
      { slotId: 'CB_2', position: 'CB', label: 'CB', x: 63, y: 74, roundIndex: 0 },
      { slotId: 'LB', position: 'LB', label: 'LB', x: 14, y: 70, roundIndex: 1 },
      { slotId: 'RB', position: 'RB', label: 'RB', x: 86, y: 70, roundIndex: 1 },
      { slotId: 'CDM_1', position: 'CDM', label: 'CDM', x: 37, y: 56, roundIndex: 2 },
      { slotId: 'CDM_2', position: 'CDM', label: 'CDM', x: 63, y: 56, roundIndex: 2 },
      { slotId: 'CAM', position: 'CAM', label: 'CAM', x: 50, y: 38, roundIndex: 2 },
      { slotId: 'LM', position: 'LM', label: 'LM', x: 18, y: 34, roundIndex: 3 },
      { slotId: 'ST', position: 'ST', label: 'ST', x: 50, y: 15, roundIndex: 3 },
      { slotId: 'RM', position: 'RM', label: 'RM', x: 82, y: 34, roundIndex: 3 },
    ],
    rounds: [
      {
        roundNumber: 1,
        title: 'Раунд 1: Вратарь и центр обороны',
        slotIds: ['GK', 'CB_1', 'CB_2'],
        positions: ['GK', 'CB', 'CB'],
        requireGkFirstPick: true,
      },
      {
        roundNumber: 2,
        title: 'Раунд 2: Фланги обороны',
        slotIds: ['LB', 'RB'],
        positions: ['LB', 'RB'],
      },
      {
        roundNumber: 3,
        title: 'Раунд 3: Опорная зона и плеймейкер',
        slotIds: ['CDM_1', 'CDM_2', 'CAM'],
        positions: ['CDM', 'CDM', 'CAM'],
      },
      {
        roundNumber: 4,
        title: 'Раунд 4: Фланги и форвард',
        slotIds: ['LM', 'ST', 'RM'],
        positions: ['LM', 'ST', 'RM'],
      },
    ],
  },

  '3-5-2': {
    id: '3-5-2',
    name: '3-5-2',
    description: 'Три центральных защитника, насыщенная середина поля и пара нападающих (4 раунда).',
    slots: [
      { slotId: 'GK', position: 'GK', label: 'GK', x: 50, y: 89, roundIndex: 0 },
      { slotId: 'CB_1', position: 'CB', label: 'CB', x: 25, y: 71, roundIndex: 0 },
      { slotId: 'CB_2', position: 'CB', label: 'CB', x: 50, y: 72, roundIndex: 0 },
      { slotId: 'CB_3', position: 'CB', label: 'CB', x: 75, y: 71, roundIndex: 0 },
      { slotId: 'LM', position: 'LM', label: 'LM', x: 14, y: 43, roundIndex: 1 },
      { slotId: 'RM', position: 'RM', label: 'RM', x: 86, y: 43, roundIndex: 1 },
      { slotId: 'CDM_1', position: 'CDM', label: 'CDM', x: 37, y: 55, roundIndex: 2 },
      { slotId: 'CDM_2', position: 'CDM', label: 'CDM', x: 63, y: 55, roundIndex: 2 },
      { slotId: 'CAM', position: 'CAM', label: 'CAM', x: 50, y: 37, roundIndex: 2 },
      { slotId: 'ST_1', position: 'ST', label: 'ST', x: 38, y: 17, roundIndex: 3 },
      { slotId: 'ST_2', position: 'ST', label: 'ST', x: 62, y: 17, roundIndex: 3 },
    ],
    rounds: [
      {
        roundNumber: 1,
        title: 'Раунд 1: Вратарь и три центральных защитника',
        slotIds: ['GK', 'CB_1', 'CB_2', 'CB_3'],
        positions: ['GK', 'CB', 'CB', 'CB'],
        requireGkFirstPick: true,
      },
      {
        roundNumber: 2,
        title: 'Раунд 2: Фланговые латерали',
        slotIds: ['LM', 'RM'],
        positions: ['LM', 'RM'],
      },
      {
        roundNumber: 3,
        title: 'Раунд 3: Центр поля (опорники и ЦАП)',
        slotIds: ['CDM_1', 'CDM_2', 'CAM'],
        positions: ['CDM', 'CDM', 'CAM'],
      },
      {
        roundNumber: 4,
        title: 'Раунд 4: Пара форвардов',
        slotIds: ['ST_1', 'ST_2'],
        positions: ['ST', 'ST'],
      },
    ],
  },
};

/** Массив всех доступных пресетов схем */
export const FORMATION_LIST: readonly FormationPreset[] = Object.values(FORMATIONS);

/** Получить пресет схемы по ID или вернуть переданный объект */
export function resolveFormation(formation: FormationPreset | FormationId): FormationPreset {
  if (typeof formation === 'string') {
    return FORMATIONS[formation];
  }
  return formation;
}

/** Максимально возможное нечётное число схем в пуле вето (не меньше 1, для 5 схем -> 5) */
export function getMaxOddFormationVetoPoolSize(availableCount = FORMATION_LIST.length): number {
  const safeCount = Math.max(1, Math.floor(availableCount));
  return safeCount % 2 === 1 ? safeCount : Math.max(1, safeCount - 1);
}

/** Доступные строго нечётные размеры пула схем для вето (из 3, 5, 7, 9 в пределах базы схем) */
export function getAvailableVetoPoolSizes(availableCount = FORMATION_LIST.length): number[] {
  const maxOdd = getMaxOddFormationVetoPoolSize(availableCount);
  const candidates = [3, 5, 7, 9].filter((n) => n <= maxOdd);
  if (candidates.length > 0) {
    return candidates;
  }
  return [maxOdd];
}

/** Размер пула вето по умолчанию (5, либо максимально доступное нечётное >= 3) */
export function getDefaultVetoPoolSize(availableCount = FORMATION_LIST.length): number {
  const available = getAvailableVetoPoolSizes(availableCount);
  if (available.includes(5)) {
    return 5;
  }
  return available[available.length - 1] ?? 3;
}

/** Нормализует размер пула вето до строго нечётного числа в допустимых границах (минимум 3) */
export function normalizeVetoPoolSize(
  raw: number | undefined,
  availableCount = FORMATION_LIST.length,
): number {
  const maxOdd = getMaxOddFormationVetoPoolSize(availableCount);
  const minOdd = Math.min(3, maxOdd);
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return getDefaultVetoPoolSize(availableCount);
  }
  let value = Math.round(raw);
  if (value > maxOdd) value = maxOdd;
  if (value < minOdd) value = minOdd;
  if (value % 2 === 0) {
    value = value - 1 >= minOdd ? value - 1 : Math.min(maxOdd, value + 1);
  }
  return value;
}

/** Короткая сводка линий и ключевых раундов формации для карточки вето */
export function getFormationLineSummary(formationInput: FormationPreset | FormationId): {
  defendersCount: number;
  midfieldersCount: number;
  attackersCount: number;
  roundsCount: number;
  flankTag: string;
  compactSummary: string;
} {
  const preset = resolveFormation(formationInput);
  const counts = new Map<string, number>();
  for (const slot of preset.slots) {
    counts.set(slot.position, (counts.get(slot.position) ?? 0) + 1);
  }

  const cb = counts.get('CB') ?? 0;
  const lb = counts.get('LB') ?? 0;
  const rb = counts.get('RB') ?? 0;
  const cdm = counts.get('CDM') ?? 0;
  const cm = counts.get('CM') ?? 0;
  const cam = counts.get('CAM') ?? 0;
  const lm = counts.get('LM') ?? 0;
  const rm = counts.get('RM') ?? 0;
  const lw = counts.get('LW') ?? 0;
  const rw = counts.get('RW') ?? 0;
  const st = counts.get('ST') ?? 0;

  const defendersCount = cb + lb + rb;
  const midfieldersCount = cdm + cm + cam + lm + rm;
  const attackersCount = lw + rw + st;

  const backLine = `GK+${cb}CB`;
  const flankTag = lb > 0 && rb > 0 ? 'LB+RB' : lm > 0 && rm > 0 ? 'LM+RM' : 'Центр';

  const midParts: string[] = [];
  if (cdm > 0) midParts.push(cdm > 1 ? `${cdm} CDM` : 'CDM');
  if (cm > 0) midParts.push(cm > 1 ? `${cm} CM` : 'CM');
  if (cam > 0) midParts.push(cam > 1 ? `${cam} CAM` : 'CAM');

  const attParts: string[] = [];
  if (lw > 0 && rw > 0) {
    attParts.push(st > 1 ? `LW+${st}ST+RW` : 'LW+ST+RW');
  } else if (st > 0) {
    attParts.push(st > 1 ? `${st} ФРВ` : '1 ФРВ');
  }

  const parts = [backLine, flankTag, ...midParts.slice(0, 2), ...attParts];

  return {
    defendersCount,
    midfieldersCount,
    attackersCount,
    roundsCount: preset.rounds.length,
    flankTag,
    compactSummary: parts.join(' · '),
  };
}

export interface SummaryPitchSlotCoord {
  x: number;
  y: number;
}

export interface SummaryPitchLayout {
  formationId: FormationId;
  lineCount: number;
  maxCols: number;
  /** Минимальный вертикальный шаг между соседними линиями (в долях высоты поля, 0..1) */
  rowStep: number;
  /** Строго симметричные координаты центров слотов (в % от размеров поля) */
  slots: Record<string, SummaryPitchSlotCoord>;
}

/**
 * Полный визуальный коэффициент высоты карты FutCard[size="pitch"] относительно её ширины
 * на итоговом поле: щит (462 / 344 ≈ 1.343) + компактная капсула ромбов сыгранности
 * вплотную под щитом (0.062) ≈ 1.405.
 */
export const SUMMARY_PITCH_CARD_ASPECT = 1.405;

/** Максимальная доля ширины поля на одну карту (cqw), чтобы карты в 5-, 4- и 3-игроковых линиях не касались */
export function getSummaryPitchMaxWidthRatio(maxCols: number): number {
  if (maxCols >= 5) return 0.182;
  if (maxCols >= 4) return 0.22;
  return 0.24;
}

/**
 * Точные симметричные тактические раскладки для экрана итогов (`DraftSummary`):
 * используем всю ширину газона и естественное эшелонирование линий полузащиты
 * (треугольник CAM + 2 CM/CDM в 4-3-3/4-2-1-3 и 5-полосная полузащита в 4-2-3-1/3-5-2),
 * что позволяет увеличить карты на ~25–35% без единого пересечения и обрезки во всех схемах.
 */
const SUMMARY_PITCH_PRESETS: Record<FormationId, Omit<SummaryPitchLayout, 'formationId'>> = {
  '4-2-1-3': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.228,
    slots: {
      GK: { x: 50, y: 88.1 },
      LB: { x: 12.5, y: 65.0 },
      CB_1: { x: 37.5, y: 65.0 },
      CB_2: { x: 62.5, y: 65.0 },
      RB: { x: 87.5, y: 65.0 },
      CDM_1: { x: 24, y: 41.5 },
      CDM_2: { x: 76, y: 41.5 },
      CAM: { x: 50, y: 36.2 },
      LW: { x: 17, y: 13.0 },
      ST: { x: 50, y: 12.2 },
      RW: { x: 83, y: 13.0 },
    },
  },
  '4-4-2': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.242,
    slots: {
      GK: { x: 50, y: 87.4 },
      LB: { x: 12.5, y: 62.6 },
      CB_1: { x: 37.5, y: 62.6 },
      CB_2: { x: 62.5, y: 62.6 },
      RB: { x: 87.5, y: 62.6 },
      LM: { x: 12.5, y: 37.5 },
      CM_1: { x: 37.5, y: 37.5 },
      CM_2: { x: 62.5, y: 37.5 },
      RM: { x: 87.5, y: 37.5 },
      ST_1: { x: 35, y: 12.6 },
      ST_2: { x: 65, y: 12.6 },
    },
  },
  '4-3-3 (4)': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.228,
    slots: {
      GK: { x: 50, y: 88.1 },
      LB: { x: 12.5, y: 65.0 },
      CB_1: { x: 37.5, y: 65.0 },
      CB_2: { x: 62.5, y: 65.0 },
      RB: { x: 87.5, y: 65.0 },
      CM_1: { x: 24, y: 41.5 },
      CM_2: { x: 76, y: 41.5 },
      CAM: { x: 50, y: 36.2 },
      LW: { x: 17, y: 13.0 },
      ST: { x: 50, y: 12.2 },
      RW: { x: 83, y: 13.0 },
    },
  },
  '4-2-3-1': {
    lineCount: 4,
    maxCols: 5,
    rowStep: 0.222,
    slots: {
      GK: { x: 50, y: 88.2 },
      LB: { x: 12.5, y: 65.8 },
      CB_1: { x: 37.5, y: 65.8 },
      CB_2: { x: 62.5, y: 65.8 },
      RB: { x: 87.5, y: 65.8 },
      CDM_1: { x: 30.5, y: 43.2 },
      CDM_2: { x: 69.5, y: 43.2 },
      LM: { x: 11.0, y: 35.0 },
      CAM: { x: 50, y: 34.4 },
      RM: { x: 89.0, y: 35.0 },
      ST: { x: 50, y: 11.8 },
    },
  },
  '3-5-2': {
    lineCount: 4,
    maxCols: 5,
    rowStep: 0.222,
    slots: {
      GK: { x: 50, y: 88.2 },
      CB_1: { x: 22, y: 65.8 },
      CB_2: { x: 50, y: 65.8 },
      CB_3: { x: 78, y: 65.8 },
      CDM_1: { x: 30.5, y: 43.2 },
      CDM_2: { x: 69.5, y: 43.2 },
      LM: { x: 11.0, y: 36.0 },
      CAM: { x: 50, y: 34.4 },
      RM: { x: 89.0, y: 36.0 },
      ST_1: { x: 33, y: 11.8 },
      ST_2: { x: 67, y: 11.8 },
    },
  },
};

/**
 * Возвращает симметричную раскладку слотов и параметры адаптивного масштабирования карт
 * на итоговом поле (`DraftSummary`) с учётом числа вертикальных линий схемы.
 */
export function getSummaryPitchLayout(formationInput: FormationPreset | FormationId): SummaryPitchLayout {
  const preset = resolveFormation(formationInput);
  const custom = SUMMARY_PITCH_PRESETS[preset.id];
  if (custom) {
    return {
      formationId: preset.id,
      ...custom,
    };
  }

  // Универсальный фоллбэк на случай добавления новых кастомных схем
  const sortedByY = [...preset.slots].sort((a, b) => a.y - b.y);
  const lines: typeof sortedByY[] = [];
  for (const slot of sortedByY) {
    const prev = lines[lines.length - 1];
    if (prev && Math.abs(slot.y - prev[0]!.y) <= 10) {
      prev.push(slot);
    } else {
      lines.push([slot]);
    }
  }
  const lineCount = Math.max(1, lines.length);
  const topY = lineCount >= 5 ? 10 : 12.5;
  const bottomY = lineCount >= 5 ? 90 : 87.5;
  const stepPct = lineCount > 1 ? (bottomY - topY) / (lineCount - 1) : 0;
  const slots: Record<string, SummaryPitchSlotCoord> = {};
  let maxCols = 1;
  lines.forEach((line, idx) => {
    maxCols = Math.max(maxCols, line.length);
    const y = Number((topY + idx * stepPct).toFixed(2));
    for (const slot of line) {
      slots[slot.slotId] = { x: slot.x, y };
    }
  });

  return {
    formationId: preset.id,
    lineCount,
    maxCols,
    rowStep: Number(((stepPct || 20) / 100).toFixed(4)),
    slots,
  };
}

/**
 * Чистый расчёт габаритов карты на итоговом поле (идентичен CSS container-query формуле в DraftSummary.css).
 * Масштабирует щит до ~21.0–23.0cqh без искусственного потолка, ограничивая ширину через cqw
 * (<=18.2% при 5-полосной полузащите, <=22% при 4 слотах, <=24% при 3) для 0 пересечений и полного вписывания.
 */
export function computeSummaryPitchCardSize(
  pitchWidth: number,
  pitchHeight: number,
  layout: Pick<SummaryPitchLayout, 'rowStep' | 'maxCols'>,
): { width: number; height: number } {
  const rowGap = Math.max(2, Math.min(4, pitchHeight * 0.005));
  const widthByHeight = (pitchHeight * layout.rowStep - rowGap) / SUMMARY_PITCH_CARD_ASPECT;
  const maxCqw = getSummaryPitchMaxWidthRatio(layout.maxCols);
  const widthByWidth = Math.min(
    pitchWidth * maxCqw,
    (pitchWidth - 14) / Math.max(1, layout.maxCols) - 6,
  );
  const width = Math.max(34, Math.min(188, Math.min(widthByHeight, widthByWidth)));
  const height = width * SUMMARY_PITCH_CARD_ASPECT;
  return { width, height };
}

/**
 * Оптимизированные симметричные раскладки для высокого бокового поля на экране сборки (`DraftStage`,
 * соотношение сторон ~462×702px с вебками OBS и ~462×960px без вебок):
 * - Максимизирует размер всех 11 карт (~100–104px на 1920×1080 с вебками, +25–35% против старых 78px);
 * - Гарантирует 0 пересечений между картами (включая ромбы химии);
 * - Оставляет чистые нижние углы под слоты «Пандора» (слева) и «★ ЗАПАС» (справа) рядом с GK,
 *   а также верхний левый угол под компактный HUD схемы.
 */
const BROADCAST_PITCH_PRESETS: Record<FormationId, Omit<SummaryPitchLayout, 'formationId'>> = {
  '4-2-1-3': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.224,
    slots: {
      GK: { x: 50, y: 88.8 },
      LB: { x: 12.5, y: 66.0 },
      CB_1: { x: 37.5, y: 66.0 },
      CB_2: { x: 62.5, y: 66.0 },
      RB: { x: 87.5, y: 66.0 },
      CDM_1: { x: 24, y: 42.6 },
      CDM_2: { x: 76, y: 42.6 },
      CAM: { x: 50, y: 36.8 },
      LW: { x: 16.5, y: 17.5 },
      ST: { x: 50, y: 12.4 },
      RW: { x: 83.5, y: 17.5 },
    },
  },
  '4-4-2': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.236,
    slots: {
      GK: { x: 50, y: 88.2 },
      LB: { x: 12.5, y: 63.6 },
      CB_1: { x: 37.5, y: 63.6 },
      CB_2: { x: 62.5, y: 63.6 },
      RB: { x: 87.5, y: 63.6 },
      LM: { x: 12.5, y: 39.0 },
      CM_1: { x: 37.5, y: 39.0 },
      CM_2: { x: 62.5, y: 39.0 },
      RM: { x: 87.5, y: 39.0 },
      ST_1: { x: 34, y: 15.0 },
      ST_2: { x: 66, y: 15.0 },
    },
  },
  '4-3-3 (4)': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.224,
    slots: {
      GK: { x: 50, y: 88.8 },
      LB: { x: 12.5, y: 66.0 },
      CB_1: { x: 37.5, y: 66.0 },
      CB_2: { x: 62.5, y: 66.0 },
      RB: { x: 87.5, y: 66.0 },
      CM_1: { x: 24, y: 42.6 },
      CM_2: { x: 76, y: 42.6 },
      CAM: { x: 50, y: 36.8 },
      LW: { x: 16.5, y: 17.5 },
      ST: { x: 50, y: 12.4 },
      RW: { x: 83.5, y: 17.5 },
    },
  },
  '4-2-3-1': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.212,
    slots: {
      GK: { x: 50, y: 88.8 },
      LB: { x: 12.5, y: 66.5 },
      CB_1: { x: 37.5, y: 66.5 },
      CB_2: { x: 62.5, y: 66.5 },
      RB: { x: 87.5, y: 66.5 },
      CDM_1: { x: 24, y: 44.5 },
      CDM_2: { x: 76, y: 44.5 },
      CAM: { x: 50, y: 35.5 },
      LM: { x: 14, y: 23.0 },
      ST: { x: 50, y: 11.8 },
      RM: { x: 86, y: 23.0 },
    },
  },
  '3-5-2': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.210,
    slots: {
      GK: { x: 50, y: 88.8 },
      CB_1: { x: 22, y: 67.2 },
      CB_2: { x: 50, y: 67.2 },
      CB_3: { x: 78, y: 67.2 },
      CDM_1: { x: 24, y: 45.6 },
      CDM_2: { x: 76, y: 45.6 },
      CAM: { x: 50, y: 34.8 },
      LM: { x: 12.5, y: 23.6 },
      RM: { x: 87.5, y: 23.6 },
      ST_1: { x: 35, y: 11.8 },
      ST_2: { x: 65, y: 11.8 },
    },
  },
};

export function getBroadcastPitchMaxWidthRatio(maxCols: number): number {
  if (maxCols >= 5) return 0.184;
  if (maxCols >= 4) return 0.218;
  return 0.24;
}

export function getBroadcastPitchLayout(formationInput: FormationPreset | FormationId): SummaryPitchLayout {
  const preset = resolveFormation(formationInput);
  const custom = BROADCAST_PITCH_PRESETS[preset.id];
  if (custom) {
    return {
      formationId: preset.id,
      ...custom,
    };
  }
  return getSummaryPitchLayout(preset);
}

/**
 * Чистый расчёт габаритов карты на высоком боковом поле экрана сборки (`DraftStage.css`).
 */
export function computeBroadcastPitchCardSize(
  pitchWidth: number,
  pitchHeight: number,
  layout: Pick<SummaryPitchLayout, 'rowStep' | 'maxCols'>,
): { width: number; height: number } {
  const rowGap = Math.max(2, Math.min(4, pitchHeight * 0.005));
  const widthByHeight = (pitchHeight * layout.rowStep - rowGap) / SUMMARY_PITCH_CARD_ASPECT;
  const maxCqw = getBroadcastPitchMaxWidthRatio(layout.maxCols);
  const widthByWidth = Math.min(
    pitchWidth * maxCqw,
    (pitchWidth - 10) / Math.max(1, layout.maxCols) - 5,
  );
  const width = Math.max(44, Math.min(118, Math.min(widthByHeight, widthByWidth)));
  const height = width * SUMMARY_PITCH_CARD_ASPECT;
  return { width, height };
}
