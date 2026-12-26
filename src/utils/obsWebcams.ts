export const OBS_WEBCAMS_STORAGE_KEY = 'fc27_draft_obs_webcams';
export const SUMMARY_BOTTOM_COLLAPSED_KEY = 'fc27_draft_summary_bottom_collapsed';

export function loadObsWebcamsFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(OBS_WEBCAMS_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveObsWebcamsFlag(enabled: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(OBS_WEBCAMS_STORAGE_KEY, enabled ? '1' : '0');
  } catch {
    // Игнорируем ограничения локального хранилища
  }
}

export function loadSummaryBottomCollapsedFlag(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(SUMMARY_BOTTOM_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

export function saveSummaryBottomCollapsedFlag(collapsed: boolean): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(SUMMARY_BOTTOM_COLLAPSED_KEY, collapsed ? '1' : '0');
  } catch {
    // Игнорируем ограничения локального хранилища
  }
}

export interface ObsWebcamRect {
  top: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

export interface ObsWebcamGeometry {
  headerHeight: number;
  shellPadX: number;
  shellPadY: number;
  shellGap: number;
  colPad: number;
  boardColWidth: number;
  sideColWidth: number;
  webcamOuterWidth: number;
  webcamInnerWidth: number;
  webcamHeight: number;
  redFrame: ObsWebcamRect;
  blueFrame: ObsWebcamRect;
}

function clamp(min: number, val: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/**
 * Точный аналитический расчёт геометрии слотов вебок OBS (зеркалит CSS-переменные
 * из `src/styles/broadcastWebcams.css` для десктопных экранов >= 1024px).
 * Используется в unit-тестах для проверки совпадения координат DraftStage <-> DraftSummary.
 */
export function computeObsWebcamGeometry(viewportWidth: number, viewportHeight: number): ObsWebcamGeometry {
  const isWide = viewportWidth >= 1440;
  const headerHeight = 48;
  const shellPadY = isWide ? 6 : 5;
  const shellPadX = isWide ? 8 : 6;
  const shellGap = isWide ? 6 : 5;
  const colPad = clamp(5, viewportHeight * 0.0055, 7);
  const colBorder = 1;
  const webcamBorder = 1;

  const boardCardGap = clamp(5, viewportWidth * 0.0055, 10);
  const boardBadgeW = clamp(32, viewportWidth * 0.0215, 40);
  const boardRowH = (viewportHeight - 92) / 6;
  const boardCardW = clamp(
    64,
    Math.min((boardRowH - 6) / 1.35, (viewportWidth - 500) / 5.9),
    120,
  );
  const boardColWidth = boardCardW * 5 + boardBadgeW + boardCardGap * 5 + 14;
  const gridGap = clamp(6, viewportWidth * 0.0055, 10);

  const sideColWidth = (viewportWidth - shellPadX * 2 - boardColWidth - gridGap * 2) / 2;
  const webcamOuterWidth = sideColWidth - (colPad + colBorder) * 2;
  const webcamInnerWidth = webcamOuterWidth - webcamBorder * 2;
  const webcamHeight = clamp(158, Math.min(webcamOuterWidth * 0.5625, viewportHeight * 0.272), 312);

  const top = shellPadY + headerHeight + shellGap + colBorder + colPad + webcamBorder;
  const insetX = shellPadX + colBorder + colPad + webcamBorder;

  return {
    headerHeight,
    shellPadX,
    shellPadY,
    shellGap,
    colPad,
    boardColWidth,
    sideColWidth,
    webcamOuterWidth,
    webcamInnerWidth,
    webcamHeight,
    redFrame: {
      top,
      left: insetX,
      right: insetX + webcamInnerWidth,
      width: webcamInnerWidth,
      height: webcamHeight,
    },
    blueFrame: {
      top,
      left: viewportWidth - insetX - webcamInnerWidth,
      right: viewportWidth - insetX,
      width: webcamInnerWidth,
      height: webcamHeight,
    },
  };
}
