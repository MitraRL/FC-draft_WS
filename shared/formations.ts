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
 * вплотную под щитом (0.082) ≈ 1.425.
 */
export const SUMMARY_PITCH_CARD_ASPECT = 1.425;

/** Максимальная доля ширины поля на одну карту (cqw), чтобы карты в 4- и 3-игроковых линиях не касались */
export function getSummaryPitchMaxWidthRatio(maxCols: number): number {
  return maxCols >= 4 ? 0.22 : 0.24;
}

/**
 * Точные симметричные раскладки для экрана итогов (`DraftSummary`):
 * равномерное распределение 5 рядов на y = [10, 30, 50, 70, 90]% (rowStep = 0.200)
 * и 4 рядов на y = [12.5, 37.5, 62.5, 87.5]% (rowStep = 0.250),
 * со строгим совпадением Y у парных позиций и чистыми зазорами по горизонтали и вертикали.
 */
const SUMMARY_PITCH_PRESETS: Record<FormationId, Omit<SummaryPitchLayout, 'formationId'>> = {
  '4-2-1-3': {
    lineCount: 5,
    maxCols: 4,
    rowStep: 0.2,
    slots: {
      GK: { x: 50, y: 90 },
      LB: { x: 12.5, y: 70 },
      CB_1: { x: 37.5, y: 70 },
      CB_2: { x: 62.5, y: 70 },
      RB: { x: 87.5, y: 70 },
      CDM_1: { x: 35, y: 50 },
      CDM_2: { x: 65, y: 50 },
      CAM: { x: 50, y: 30 },
      LW: { x: 17, y: 10 },
      ST: { x: 50, y: 10 },
      RW: { x: 83, y: 10 },
    },
  },
  '4-4-2': {
    lineCount: 4,
    maxCols: 4,
    rowStep: 0.25,
    slots: {
      GK: { x: 50, y: 87.5 },
      LB: { x: 12.5, y: 62.5 },
      CB_1: { x: 37.5, y: 62.5 },
      CB_2: { x: 62.5, y: 62.5 },
      RB: { x: 87.5, y: 62.5 },
      LM: { x: 12.5, y: 37.5 },
      CM_1: { x: 37.5, y: 37.5 },
      CM_2: { x: 62.5, y: 37.5 },
      RM: { x: 87.5, y: 37.5 },
      ST_1: { x: 35, y: 12.5 },
      ST_2: { x: 65, y: 12.5 },
    },
  },
  '4-3-3 (4)': {
    lineCount: 5,
    maxCols: 4,
    rowStep: 0.2,
    slots: {
      GK: { x: 50, y: 90 },
      LB: { x: 12.5, y: 70 },
      CB_1: { x: 37.5, y: 70 },
      CB_2: { x: 62.5, y: 70 },
      RB: { x: 87.5, y: 70 },
      CM_1: { x: 33, y: 50 },
      CM_2: { x: 67, y: 50 },
      CAM: { x: 50, y: 30 },
      LW: { x: 17, y: 10 },
      ST: { x: 50, y: 10 },
      RW: { x: 83, y: 10 },
    },
  },
  '4-2-3-1': {
    lineCount: 5,
    maxCols: 4,
    rowStep: 0.2,
    slots: {
      GK: { x: 50, y: 90 },
      LB: { x: 12.5, y: 70 },
      CB_1: { x: 37.5, y: 70 },
      CB_2: { x: 62.5, y: 70 },
      RB: { x: 87.5, y: 70 },
      CDM_1: { x: 35, y: 50 },
      CDM_2: { x: 65, y: 50 },
      LM: { x: 17, y: 30 },
      CAM: { x: 50, y: 30 },
      RM: { x: 83, y: 30 },
      ST: { x: 50, y: 10 },
    },
  },
  '3-5-2': {
    lineCount: 5,
    maxCols: 3,
    rowStep: 0.2,
    slots: {
      GK: { x: 50, y: 90 },
      CB_1: { x: 22, y: 70 },
      CB_2: { x: 50, y: 70 },
      CB_3: { x: 78, y: 70 },
      CDM_1: { x: 35, y: 50 },
      CDM_2: { x: 65, y: 50 },
      LM: { x: 14, y: 30 },
      CAM: { x: 50, y: 30 },
      RM: { x: 86, y: 30 },
      ST_1: { x: 35, y: 10 },
      ST_2: { x: 65, y: 10 },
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
 * Масштабирует щит до ~18.2–18.4cqh (5 рядов) и ~22.9–23.1cqh (4 ряда) без искусственного потолка 104px,
 * ограничивая ширину через cqw (<=22% при 4 слотах, <=24% при 3) для 0 пересечений и полного вписывания в поле.
 */
export function computeSummaryPitchCardSize(
  pitchWidth: number,
  pitchHeight: number,
  layout: Pick<SummaryPitchLayout, 'rowStep' | 'maxCols'>,
): { width: number; height: number } {
  const rowGap = Math.max(2, Math.min(5, pitchHeight * 0.0055));
  const widthByHeight = (pitchHeight * layout.rowStep - rowGap) / SUMMARY_PITCH_CARD_ASPECT;
  const maxCqw = getSummaryPitchMaxWidthRatio(layout.maxCols);
  const widthByWidth = Math.min(
    pitchWidth * maxCqw,
    (pitchWidth - 16) / Math.max(1, layout.maxCols) - 8,
  );
  const width = Math.max(34, Math.min(168, Math.min(widthByHeight, widthByWidth)));
  const height = width * SUMMARY_PITCH_CARD_ASPECT;
  return { width, height };
}
