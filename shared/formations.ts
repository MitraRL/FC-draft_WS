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
    description: 'Контроль центра поля с двумя опорниками и тройкой атакующих полузащитников (5 раундов).',
    slots: [
      { slotId: 'GK', position: 'GK', label: 'GK', x: 50, y: 89, roundIndex: 0 },
      { slotId: 'CB_1', position: 'CB', label: 'CB', x: 37, y: 74, roundIndex: 0 },
      { slotId: 'CB_2', position: 'CB', label: 'CB', x: 63, y: 74, roundIndex: 0 },
      { slotId: 'LB', position: 'LB', label: 'LB', x: 14, y: 70, roundIndex: 1 },
      { slotId: 'RB', position: 'RB', label: 'RB', x: 86, y: 70, roundIndex: 1 },
      { slotId: 'CDM_1', position: 'CDM', label: 'CDM', x: 37, y: 56, roundIndex: 2 },
      { slotId: 'CDM_2', position: 'CDM', label: 'CDM', x: 63, y: 56, roundIndex: 2 },
      { slotId: 'CAM_1', position: 'CAM', label: 'LCAM', x: 22, y: 36, roundIndex: 3 },
      { slotId: 'CAM_2', position: 'CAM', label: 'CAM', x: 50, y: 38, roundIndex: 3 },
      { slotId: 'CAM_3', position: 'CAM', label: 'RCAM', x: 78, y: 36, roundIndex: 4 },
      { slotId: 'ST', position: 'ST', label: 'ST', x: 50, y: 15, roundIndex: 4 },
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
        title: 'Раунд 3: Пара опорников',
        slotIds: ['CDM_1', 'CDM_2'],
        positions: ['CDM', 'CDM'],
      },
      {
        roundNumber: 4,
        title: 'Раунд 4: Левый и центральный ЦАП',
        slotIds: ['CAM_1', 'CAM_2'],
        positions: ['CAM', 'CAM'],
      },
      {
        roundNumber: 5,
        title: 'Раунд 5: Правый ЦАП и форвард',
        slotIds: ['CAM_3', 'ST'],
        positions: ['CAM', 'ST'],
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
      { slotId: 'CB_3', position: 'CB', label: 'CB', x: 75, y: 71, roundIndex: 1 },
      { slotId: 'CDM_1', position: 'CDM', label: 'CDM', x: 37, y: 55, roundIndex: 1 },
      { slotId: 'CDM_2', position: 'CDM', label: 'CDM', x: 63, y: 55, roundIndex: 1 },
      { slotId: 'LM', position: 'LM', label: 'LM', x: 14, y: 43, roundIndex: 2 },
      { slotId: 'CAM', position: 'CAM', label: 'CAM', x: 50, y: 37, roundIndex: 2 },
      { slotId: 'RM', position: 'RM', label: 'RM', x: 86, y: 43, roundIndex: 2 },
      { slotId: 'ST_1', position: 'ST', label: 'ST', x: 38, y: 17, roundIndex: 3 },
      { slotId: 'ST_2', position: 'ST', label: 'ST', x: 62, y: 17, roundIndex: 3 },
    ],
    rounds: [
      {
        roundNumber: 1,
        title: 'Раунд 1: Вратарь и основа защиты',
        slotIds: ['GK', 'CB_1', 'CB_2'],
        positions: ['GK', 'CB', 'CB'],
        requireGkFirstPick: true,
      },
      {
        roundNumber: 2,
        title: 'Раунд 2: Третий защитник и опорники',
        slotIds: ['CB_3', 'CDM_1', 'CDM_2'],
        positions: ['CB', 'CDM', 'CDM'],
      },
      {
        roundNumber: 3,
        title: 'Раунд 3: Латерали и плеймейкер',
        slotIds: ['LM', 'CAM', 'RM'],
        positions: ['LM', 'CAM', 'RM'],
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
