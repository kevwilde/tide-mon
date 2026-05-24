'use strict';

// ─── Port of api/tide_utils.py ───────────────────────────────────────────────

const TIDE_THRESHOLD_MS       = 0.20;
const NOMINAL_HALF_PERIOD_MIN = 372.6;  // M2 semi-diurnal half-period (min)

// ─── Peak / trough detection ─────────────────────────────────────────────────

/**
 * Detect HW/LW turning points from a 10-min water-height series.
 * Uses 5-point moving average + sign-change in first difference.
 *
 * @param {Array<{time: string, height_cm: number}>} series  sorted ascending
 * @returns {Array<{time: string, type: 'hoogwater'|'laagwater', height_cm: number}>}
 */
function detectExtremes(series) {
  if (series.length < 5) return [];

  const heights = series.map(s => s.height_cm);
  const times   = series.map(s => s.time);

  // 5-point moving average
  const smooth = heights.map((_, i) => {
    const lo    = Math.max(0, i - 2);
    const hi    = Math.min(heights.length, i + 3);
    const slice = heights.slice(lo, hi);
    return slice.reduce((a, b) => a + b, 0) / slice.length;
  });

  const raw = [];
  for (let i = 1; i < smooth.length - 1; i++) {
    const pd = smooth[i] - smooth[i - 1];
    const nd = smooth[i + 1] - smooth[i];
    if (pd > 0 && nd < 0) raw.push({ time: times[i], type: 'hoogwater', height_cm: heights[i] });
    else if (pd < 0 && nd > 0) raw.push({ time: times[i], type: 'laagwater', height_cm: heights[i] });
  }

  // Merge extremes within 30 minutes of each other, keeping the more extreme value
  const merged = [];
  for (const e of raw) {
    if (merged.length > 0) {
      const last   = merged[merged.length - 1];
      const diffMs = new Date(e.time) - new Date(last.time);
      if (diffMs < 30 * 60_000) {
        if (e.type === 'hoogwater' && e.height_cm > last.height_cm) merged[merged.length - 1] = e;
        else if (e.type === 'laagwater' && e.height_cm < last.height_cm) merged[merged.length - 1] = e;
        continue;
      }
    }
    merged.push(e);
  }

  // Post-process: enforce strict HW/LW alternation.
  // The sign-change detector can miss flat LW troughs (M4/M6 distortion);
  // _enforceAlternation recovers the missing extreme from the raw series.
  return _enforceAlternation(merged, series);
}

/**
 * Enforce strict HW/LW alternation
 * When two consecutive same-type events appear (e.g. HW, HW), the raw
 * series between them is searched for the most extreme point of the
 * missing type and inserted.
 *
 * This catches LWs/HWs that the smoothed sign-change detector missed
 * (flat troughs/peaks due to M4/M6 harmonic distortion at STAV).
 *
 * @param {Array<{time, type, height_cm}>} extremes  output of detectExtremes merge step
 * @param {Array<{time, height_cm}>}       series    original raw series
 * @returns {Array<{time, type, height_cm}>}
 */
function _enforceAlternation(extremes, series) {
  if (extremes.length < 2) return extremes;

  const out = [extremes[0]];
  for (let i = 1; i < extremes.length; i++) {
    const prev = out[out.length - 1];
    const curr = extremes[i];

    if (curr.type !== prev.type) {
      // Types already alternate — keep as-is
      out.push(curr);
      continue;
    }

    // Same type twice in a row — find missing intermediate extreme in raw series
    const t0 = new Date(prev.time).getTime();
    const t1 = new Date(curr.time).getTime();
    const between = series.filter(s => {
      const t = new Date(s.time).getTime();
      return t > t0 && t < t1;
    });

    if (between.length === 0) {
      // No raw data between them — just keep current, skip insertion
      out.push(curr);
      continue;
    }

    if (curr.type === 'hoogwater') {
      // Two HW → need a LW in between → find minimum
      const min = between.reduce((a, b) => b.height_cm < a.height_cm ? b : a);
      out.push({ time: min.time, type: 'laagwater', height_cm: min.height_cm });
    } else {
      // Two LW → need a HW in between → find maximum
      const max = between.reduce((a, b) => b.height_cm > a.height_cm ? b : a);
      out.push({ time: max.time, type: 'hoogwater', height_cm: max.height_cm });
    }
    out.push(curr);
  }

  return out;
}

// ─── Dive window calculator (sinusoidal current model) ───────────────────────

function _halfPeriodMin(timeA, timeB) {
  return Math.abs(new Date(timeB) - new Date(timeA)) / 60_000;
}

/**
 * Compute safe dive-window intervals around each tidal turning point.
 *   v(t) = Vmax × sin(π × dt / T_half)
 *   dt_safe = T_half × arcsin(threshold / Vmax) / π
 *
 * @param {Array<{time, type, height_cm}>} extremes
 * @param {number} vmaxMs    Peak current speed (m/s)
 * @param {number} [thresholdMs=0.20]
 * @returns {Array<object>}
 */
function calculateDivingWindows(extremes, vmaxMs, thresholdMs = TIDE_THRESHOLD_MS) {
  const ratio      = vmaxMs > 0 ? thresholdMs / vmaxMs : 0;
  const alwaysSafe = ratio >= 1.0;

  return extremes.map((e, i) => {
    const turn = new Date(e.time);

    const T_before = i > 0
      ? _halfPeriodMin(extremes[i - 1].time, e.time)
      : (i < extremes.length - 1 ? _halfPeriodMin(e.time, extremes[i + 1].time) : NOMINAL_HALF_PERIOD_MIN);

    const T_after = i < extremes.length - 1
      ? _halfPeriodMin(e.time, extremes[i + 1].time)
      : (i > 0 ? _halfPeriodMin(extremes[i - 1].time, e.time) : NOMINAL_HALF_PERIOD_MIN);

    const asinRatio  = Math.asin(Math.min(ratio, 1.0));
    const dtBefore   = alwaysSafe ? T_before / 2 : T_before * asinRatio / Math.PI;
    const dtAfter    = alwaysSafe ? T_after  / 2 : T_after  * asinRatio / Math.PI;

    const wStart = new Date(turn.getTime() - dtBefore * 60_000);
    const wEnd   = new Date(turn.getTime() + dtAfter  * 60_000);

    return {
      extreme_time:            turn.toISOString(),
      window_start:            wStart.toISOString(),
      window_end:              wEnd.toISOString(),
      type:                    e.type,
      height_cm:               e.height_cm,
      source:                  e.source ?? 'astronomisch',
      vmax_ms:                 vmaxMs,
      threshold_ms:            thresholdMs,
      window_half_before_min:  Math.round(dtBefore),
      window_half_after_min:   Math.round(dtAfter),
      always_safe:             alwaysSafe,
    };
  });
}

// ─── Dive windows from actual flow series ────────────────────────────────────

/**
 * Linear interpolation of the exact moment a value crosses *threshold*.
 * Returns an ISO timestamp clamped between t0 and t1.
 *
 * @param {string} t0
 * @param {number} v0
 * @param {string} t1
 * @param {number} v1
 * @param {number} threshold
 * @returns {string} ISO timestamp
 */
function _interpolateCrossing(t0, v0, t1, v1, threshold) {
  if (v1 === v0) return t0;
  const dtMs = new Date(t1) - new Date(t0);
  const frac = (threshold - v0) / (v1 - v0);
  return new Date(new Date(t0).getTime() + frac * dtMs).toISOString();
}

/**
 * Find contiguous intervals where current speed ≤ threshold.
 * Entry and exit times are linearly interpolated between the bracketing
 * 10-minute samples for ~5-minute accuracy.
 *
 * @param {Array<{time: string, value: number|null}>} series
 * @param {number} [thresholdMs=0.20]
 * @returns {Array<object>}
 */
function findDiveWindowsFromFlow(series, thresholdMs = TIDE_THRESHOLD_MS) {
  const windows = [];
  let inWindow = false, wStart = null, wEnd = null, wEndVal = null;
  let prevTime = null, prevVal = null;

  for (const { time, value } of series) {
    if (value != null && value <= thresholdMs) {
      if (!inWindow) {
        inWindow = true;
        // Interpolate exact entry crossing
        wStart = (prevVal != null && prevVal > thresholdMs)
          ? _interpolateCrossing(prevTime, prevVal, time, value, thresholdMs)
          : time;
      }
      wEnd = time;
      wEndVal = value;
    } else if (inWindow) {
      inWindow = false;
      // Interpolate exact exit crossing
      const actualEnd = (value != null && wEndVal != null)
        ? _interpolateCrossing(wEnd, wEndVal, time, value, thresholdMs)
        : wEnd;
      windows.push(_makeFlowWindow(wStart, actualEnd, thresholdMs));
    }
    if (value != null) { prevTime = time; prevVal = value; }
  }
  if (inWindow && wStart && wEnd) windows.push(_makeFlowWindow(wStart, wEnd, thresholdMs));

  return windows;
}

function _makeFlowWindow(wStart, wEnd, thresholdMs) {
  return {
    window_start:            wStart,
    window_end:              wEnd,
    duration_min:            Math.round((new Date(wEnd) - new Date(wStart)) / 60_000),
    threshold_ms:            thresholdMs,
    basis:                   'flow_data',
    associated_extreme_time: null,
    associated_extreme_type: null,
    associated_height_cm:    null,
  };
}

// ─── Associate flow windows with nearest extreme ──────────────────────────────

/**
 * Mutates each dive window to link it to the nearest HW/LW extreme.
 */
function associateDiveWindows(diveWindows, extremes) {
  for (const w of diveWindows) {
    const wsMs   = new Date(w.window_start).getTime();
    const weMs   = new Date(w.window_end).getTime();
    const center = wsMs + (weMs - wsMs) / 2;

    let nearest = null, nearestDist = Infinity;
    for (const e of extremes) {
      const dist = Math.abs(new Date(e.time).getTime() - center);
      if (dist < nearestDist) { nearestDist = dist; nearest = e; }
    }
    if (nearest) {
      w.associated_extreme_time = nearest.time;
      w.associated_extreme_type = nearest.type;
      w.associated_height_cm    = nearest.height_cm ?? null;
    }
  }
}

// ─── Current dive-safety status ───────────────────────────────────────────────

/**
 * @param {Array<object>} diveWindows
 * @param {Array<object>} extremes
 * @param {Date} [now]
 * @returns {{status, label, in_window, active_window, next_window, next_extreme}}
 */
function getDiveStatus(diveWindows, extremes, now = new Date()) {
  const nowMs = now.getTime();

  let activeWindow = null;
  for (const w of diveWindows) {
    if (new Date(w.window_start).getTime() <= nowMs && nowMs <= new Date(w.window_end).getTime()) {
      activeWindow = w; break;
    }
  }

  const futureWindows  = diveWindows.filter(w => new Date(w.window_start).getTime() > nowMs)
                                    .sort((a, b) => a.window_start.localeCompare(b.window_start));
  const futureExtremes = extremes.filter(e => new Date(e.time).getTime() > nowMs)
                                 .sort((a, b) => a.time.localeCompare(b.time));

  const nextWindow  = futureWindows[0]  ?? null;
  const nextExtreme = futureExtremes[0] ?? null;

  let status, label;

  if (activeWindow) {
    const minsLeft = Math.round((new Date(activeWindow.window_end).getTime() - nowMs) / 60_000);
    const t = activeWindow.associated_extreme_type;
    const suffix = t === 'hoogwater' ? ' HW' : t === 'laagwater' ? ' LW' : '';
    label  = `Kentering${suffix} – ${minsLeft} min resterend`;
    status = 'safe';
  } else if (nextWindow) {
    const minsToOpen = Math.round((new Date(nextWindow.window_start).getTime() - nowMs) / 60_000);
    if (minsToOpen <= 0) {
      const minsLeft = Math.round((new Date(nextWindow.window_end).getTime() - nowMs) / 60_000);
      label  = `Kentering – ${minsLeft} min resterend`;
      status = 'safe';
    } else if (minsToOpen <= 30) {
      label  = `Venster opent in ${minsToOpen} min`;
      status = 'caution';
    } else {
      if (nextExtreme) {
        const mins    = Math.round((new Date(nextExtreme.time).getTime() - nowMs) / 60_000);
        const typeStr = nextExtreme.type === 'hoogwater' ? 'HW' : 'LW';
        label = `Volgende ${typeStr} in ${mins} min – niet veilig`;
      } else {
        label = `Venster opent in ${minsToOpen} min – niet veilig`;
      }
      status = 'danger';
    }
  } else if (nextExtreme) {
    const mins    = Math.round((new Date(nextExtreme.time).getTime() - nowMs) / 60_000);
    const typeStr = nextExtreme.type === 'hoogwater' ? 'HW' : 'LW';
    label  = `Volgende ${typeStr} in ${mins} min (geen stroomdata)`;
    status = 'caution';
  } else {
    label  = 'Geen komende data beschikbaar';
    status = 'danger';
  }

  return {
    status,
    label,
    in_window:    activeWindow !== null,
    active_window: activeWindow ? {
      window_start:            activeWindow.window_start,
      window_end:              activeWindow.window_end,
      associated_extreme_type: activeWindow.associated_extreme_type,
    } : null,
    next_window: nextWindow ? {
      window_start:            nextWindow.window_start,
      window_end:              nextWindow.window_end,
      duration_min:            nextWindow.duration_min,
      associated_extreme_type: nextWindow.associated_extreme_type,
    } : null,
    next_extreme: nextExtreme ? {
      time:      nextExtreme.time,
      type:      nextExtreme.type,
      height_cm: nextExtreme.height_cm,
    } : null,
  };
}
