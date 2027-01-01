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
  gridGap: number;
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
 * Точный аналитический расчёт единой геометрии окон OBS CAM · 16:9
 * (зеркалит CSS-переменные `src/styles/broadcastWebcams.css` для десктопных экранов >= 1024px).
 * Используется в тестах для проверки 0.00px дельты между Вето ↔ Драфт ↔ Итоги.
 */
export function computeObsWebcamGeometry(viewportWidth: number, _viewportHeight: number): ObsWebcamGeometry {
  const isWide = viewportWidth >= 1440;
  const headerHeight = 48;
  const shellPadY = isWide ? 6 : 5;
  const shellPadX = isWide ? 8 : 6;
  const shellGap = isWide ? 6 : 5;
  const colPad = isWide ? 6 : 5;
  const colBorder = 1;
  const webcamBorder = 1;
  const gridGap = clamp(6, viewportWidth * 0.0055, 10);

  // Единый строгий 16:9 размер окна OBS CAM: --obs-cam-w = clamp(320px, 24vw, 460px)
  const webcamInnerWidth = clamp(320, viewportWidth * 0.24, 460);
  const webcamHeight = (webcamInnerWidth * 9) / 16;
  const webcamOuterWidth = webcamInnerWidth + webcamBorder * 2;

  const sideColWidth = webcamOuterWidth + (colPad + colBorder) * 2;
  const boardColWidth = viewportWidth - shellPadX * 2 - sideColWidth * 2 - gridGap * 2;

  const top = shellPadY + headerHeight + shellGap + colBorder + colPad + webcamBorder;
  const insetX = shellPadX + colBorder + colPad + webcamBorder;

  return {
    headerHeight,
    shellPadX,
    shellPadY,
    shellGap,
    colPad,
    gridGap,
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
