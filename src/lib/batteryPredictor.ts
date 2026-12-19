/**
 * Empirical, per-device battery life predictor for Folio Reader.
 *
 * Mirrors the exact Lua implementation in `source/main.lua` (`battery.*`):
 *   - Never guesses before real discharge data is observed across many page turns.
 *   - Persists learned drain rates (`pctPerHour` and `pctPer100Pages`) plus the
 *     active discharge window so even short reading sittings calibrate naturally.
 *   - Filters charging/USB sessions, ADC +/-0.7% jitter, and multi-day standby outliers.
 *   - Adapts continuously via recency-weighted EMA (adapting slightly faster when
 *     drain worsens as the battery ages over months/years).
 *   - Errs on the side of caution: reserves the bottom 5% of charge, takes the
 *     more conservative of time-based vs page-turn-based projections, applies a
 *     0.75x-0.80x safety factor, and always rounds displayed time down.
 */

export interface BatteryModelState {
  pctPerHour: number | null;
  pctPer100Pages: number | null;
  totalDropPct: number;
  totalPages: number;
  totalActiveSec: number;
  windowCount: number;
  winStartPct: number | null;
  winPages: number;
  winActiveSec: number;
  lastTurnEpochSec: number | null;
}

export interface BatteryTurnSample {
  batteryPct: number;
  isCharging: boolean;
  /** Elapsed awake seconds since the previous page turn (from monotonic clock). */
  dwellSec: number;
  /** Optional wall-clock epoch seconds (used to detect long standby gaps). */
  epochSec?: number | null;
}

export interface BatteryPrediction {
  status: 'charging' | 'low' | 'calibrating' | 'ready';
  label: string;
  conservativeHours: number | null;
  pctPerHour: number | null;
  pctPer100Pages: number | null;
  sampleWindows: number;
}

export const BATTERY_PREDICTOR_CONSTANTS = {
  WINDOW_MIN_DROP_PCT: 2.0,
  WINDOW_MIN_PAGES: 15,
  WINDOW_MIN_ACTIVE_SEC: 180,
  CALIBRATION_MIN_WINDOWS: 2,
  CALIBRATION_MIN_DROP_PCT: 4.0,
  CALIBRATION_MIN_PAGES: 30,
  MIN_DWELL_SEC: 0.5,
  MAX_DWELL_SEC: 180,
  LONG_SLEEP_GAP_SEC: 12 * 3600,
  CHARGE_RISE_THRESHOLD_PCT: 0.8,
  MIN_VALID_PCT_PER_HOUR: 0.3,
  MAX_VALID_PCT_PER_HOUR: 30.0,
  RESERVE_BOTTOM_PCT: 5.0,
  EARLY_SAFETY_FACTOR: 0.75,
  STEADY_SAFETY_FACTOR: 0.80,
  STEADY_WINDOW_THRESHOLD: 6,
  EMA_ALPHA_WORSE: 0.25,
  EMA_ALPHA_BETTER: 0.15,
  MAX_DISPLAY_HOURS: 99,
} as const;

export function createInitialBatteryState(): BatteryModelState {
  return {
    pctPerHour: null,
    pctPer100Pages: null,
    totalDropPct: 0,
    totalPages: 0,
    totalActiveSec: 0,
    windowCount: 0,
    winStartPct: null,
    winPages: 0,
    winActiveSec: 0,
    lastTurnEpochSec: null,
  };
}

function resetOpenWindow(st: BatteryModelState, anchorPct: number | null, epochSec: number | null): void {
  st.winStartPct = anchorPct;
  st.winPages = 0;
  st.winActiveSec = 0;
  st.lastTurnEpochSec = epochSec;
}

/**
 * Records one real page turn and updates the empirical discharge model in place
 * (returns a new immutable snapshot for TypeScript ergonomics).
 */
export function recordBatteryPageTurn(
  prev: BatteryModelState,
  sample: BatteryTurnSample
): BatteryModelState {
  const C = BATTERY_PREDICTOR_CONSTANTS;
  const st: BatteryModelState = { ...prev };
  const pct = Math.max(0, Math.min(100, sample.batteryPct));
  const epoch = sample.epochSec ?? null;

  if (sample.isCharging) {
    resetOpenWindow(st, null, epoch);
    return st;
  }

  // First clean reading or resumed after charging: establish anchor
  if (st.winStartPct === null) {
    resetOpenWindow(st, pct, epoch);
    return st;
  }

  // Detect recharge since last turn (ignore minor <= 0.7% ADC bounce)
  if (pct >= st.winStartPct + C.CHARGE_RISE_THRESHOLD_PCT) {
    resetOpenWindow(st, pct, epoch);
    return st;
  }

  // Detect multi-hour/multi-day sleep with standby drain so shelf drain does not
  // falsely masquerade as active page-turn reading drain.
  if (
    epoch !== null &&
    st.lastTurnEpochSec !== null &&
    epoch - st.lastTurnEpochSec > C.LONG_SLEEP_GAP_SEC
  ) {
    const gapDrop = st.winStartPct - pct;
    if (gapDrop >= C.WINDOW_MIN_DROP_PCT && st.winPages < C.WINDOW_MIN_PAGES) {
      resetOpenWindow(st, pct, epoch);
      return st;
    }
  }

  st.winPages += 1;
  if (sample.dwellSec >= C.MIN_DWELL_SEC && sample.dwellSec <= C.MAX_DWELL_SEC) {
    st.winActiveSec += sample.dwellSec;
  }
  st.lastTurnEpochSec = epoch;

  const dropPct = st.winStartPct - pct;
  if (
    dropPct >= C.WINDOW_MIN_DROP_PCT &&
    st.winPages >= C.WINDOW_MIN_PAGES &&
    st.winActiveSec >= C.WINDOW_MIN_ACTIVE_SEC
  ) {
    const winHours = st.winActiveSec / 3600;
    const winPctPerHour = dropPct / winHours;
    const winPctPer100Pages = (dropPct / st.winPages) * 100;

    if (
      winPctPerHour >= C.MIN_VALID_PCT_PER_HOUR &&
      winPctPerHour <= C.MAX_VALID_PCT_PER_HOUR &&
      winPctPer100Pages > 0 &&
      winPctPer100Pages <= 150
    ) {
      st.windowCount += 1;
      st.totalDropPct += dropPct;
      st.totalPages += st.winPages;
      st.totalActiveSec += st.winActiveSec;

      if (st.pctPerHour === null || st.pctPer100Pages === null || st.windowCount === 1) {
        st.pctPerHour = winPctPerHour;
        st.pctPer100Pages = winPctPer100Pages;
      } else if (st.windowCount <= 4) {
        const alpha = 1 / st.windowCount;
        st.pctPerHour = st.pctPerHour * (1 - alpha) + winPctPerHour * alpha;
        st.pctPer100Pages = st.pctPer100Pages * (1 - alpha) + winPctPer100Pages * alpha;
      } else {
        // Asymmetric EMA: adapt faster when drain increases (aging battery / heavier use),
        // slower when drain drops, erring on the side of caution.
        const alphaHr =
          winPctPerHour > st.pctPerHour ? C.EMA_ALPHA_WORSE : C.EMA_ALPHA_BETTER;
        const alphaPg =
          winPctPer100Pages > st.pctPer100Pages ? C.EMA_ALPHA_WORSE : C.EMA_ALPHA_BETTER;
        st.pctPerHour = st.pctPerHour * (1 - alphaHr) + winPctPerHour * alphaHr;
        st.pctPer100Pages = st.pctPer100Pages * (1 - alphaPg) + winPctPer100Pages * alphaPg;
      }
    }

    // Start next clean window seamlessly from current battery reading
    resetOpenWindow(st, pct, epoch);
  }

  return st;
}

export function isBatteryModelCalibrated(st: BatteryModelState): boolean {
  const C = BATTERY_PREDICTOR_CONSTANTS;
  return (
    st.pctPerHour !== null &&
    st.pctPer100Pages !== null &&
    st.windowCount >= C.CALIBRATION_MIN_WINDOWS &&
    st.totalDropPct >= C.CALIBRATION_MIN_DROP_PCT &&
    st.totalPages >= C.CALIBRATION_MIN_PAGES &&
    st.totalActiveSec >= C.WINDOW_MIN_ACTIVE_SEC
  );
}

export function formatConservativeHours(safeHours: number): string {
  const C = BATTERY_PREDICTOR_CONSTANTS;
  const clamped = Math.max(0, Math.min(C.MAX_DISPLAY_HOURS, safeHours));
  if (clamped >= 10) {
    return `~${Math.floor(clamped)}h left`;
  }
  if (clamped >= 1) {
    const halfHours = Math.floor(clamped * 2);
    const hrs = Math.floor(halfHours / 2);
    const mins = (halfHours % 2) * 30;
    return mins > 0 ? `~${hrs}h ${mins}m left` : `~${hrs}h left`;
  }
  const mins = Math.floor((clamped * 60) / 15) * 15;
  if (mins < 15) {
    return '<15m left';
  }
  return `~${mins}m left`;
}

/**
 * Computes a conservative remaining-time display for the Playdate pause menu.
 */
export function predictBatteryRemaining(
  st: BatteryModelState,
  currentPct: number,
  isCharging: boolean
): BatteryPrediction {
  const C = BATTERY_PREDICTOR_CONSTANTS;
  if (isCharging) {
    return {
      status: 'charging',
      label: 'Charging',
      conservativeHours: null,
      pctPerHour: st.pctPerHour,
      pctPer100Pages: st.pctPer100Pages,
      sampleWindows: st.windowCount,
    };
  }

  if (currentPct <= C.RESERVE_BOTTOM_PCT) {
    return {
      status: 'low',
      label: 'Low',
      conservativeHours: 0,
      pctPerHour: st.pctPerHour,
      pctPer100Pages: st.pctPer100Pages,
      sampleWindows: st.windowCount,
    };
  }

  if (!isBatteryModelCalibrated(st) || st.pctPerHour === null || st.pctPer100Pages === null) {
    return {
      status: 'calibrating',
      label: 'Learning...',
      conservativeHours: null,
      pctPerHour: st.pctPerHour,
      pctPer100Pages: st.pctPer100Pages,
      sampleWindows: st.windowCount,
    };
  }

  const usablePct = Math.max(0, currentPct - C.RESERVE_BOTTOM_PCT);
  const hoursByTime = usablePct / Math.max(C.MIN_VALID_PCT_PER_HOUR, st.pctPerHour);

  const avgPagesPerHour = Math.max(
    10,
    Math.min(300, (st.totalPages / Math.max(1, st.totalActiveSec)) * 3600)
  );
  const pagesLeft = usablePct / Math.max(0.01, st.pctPer100Pages / 100);
  const hoursByPages = pagesLeft / avgPagesPerHour;

  const rawHours = Math.min(hoursByTime, hoursByPages);
  const safetyFactor =
    st.windowCount >= C.STEADY_WINDOW_THRESHOLD
      ? C.STEADY_SAFETY_FACTOR
      : C.EARLY_SAFETY_FACTOR;
  const safeHours = rawHours * safetyFactor;

  return {
    status: 'ready',
    label: formatConservativeHours(safeHours),
    conservativeHours: safeHours,
    pctPerHour: st.pctPerHour,
    pctPer100Pages: st.pctPer100Pages,
    sampleWindows: st.windowCount,
  };
}
