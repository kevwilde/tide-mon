"""
Tide analysis utilities.

- detect_extremes_from_series: find HW/LW turning points from a time-series
- calculate_diving_windows: build safe-window objects around each turning point
- get_current_status: live status for the status indicator
"""

from __future__ import annotations

import math
from datetime import datetime, timedelta, timezone
from typing import Any

# ---------------------------------------------------------------------------
# Physical constants
# ---------------------------------------------------------------------------

# Diving is considered safe when tidal current < this threshold (m/s).
# Standard value used by Dutch recreational dive clubs.
CURRENT_THRESHOLD_MS = 0.20

# Nominal tidal half-period fallback (minutes) when adjacent extremes are
# unavailable.  M2 semi-diurnal period ≈ 12.42 h → half ≈ 6.21 h.
NOMINAL_HALF_PERIOD_MIN = 372.6


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------


def parse_iso(ts: str) -> datetime:
    """Parse an ISO-8601 string (with +HH:MM offset or Z) to an aware datetime."""
    ts_clean = ts.replace("Z", "+00:00")
    try:
        return datetime.fromisoformat(ts_clean)
    except ValueError:
        # Fall back: strip fractional seconds
        parts = ts_clean.split(".")
        if len(parts) == 2:
            frac_and_tz = parts[1]
            for sep in ("+", "-"):
                idx = frac_and_tz.rfind(sep)
                if idx > 0:
                    tz_part = frac_and_tz[idx:]
                    ts_no_frac = parts[0] + tz_part
                    return datetime.fromisoformat(ts_no_frac)
        raise


# Keep private alias for internal use throughout this module
_parse_iso = parse_iso


# ---------------------------------------------------------------------------
# Peak / trough detection
# ---------------------------------------------------------------------------


def detect_extremes_from_series(series: list[dict]) -> list[dict]:
    """
    Given a list of {"time": str, "height_cm": float, ...} sorted by time,
    return a list of HW/LW turning points.

    Uses a smoothed second-difference approach:
      - Smooth with a 5-point running average to suppress noise.
      - Detect sign change in first difference → turning point.
    """
    if len(series) < 5:
        return []

    heights = [s["height_cm"] for s in series]
    times = [s["time"] for s in series]

    # 5-point moving average
    smooth: list[float] = []
    for i in range(len(heights)):
        lo = max(0, i - 2)
        hi = min(len(heights), i + 3)
        smooth.append(sum(heights[lo:hi]) / (hi - lo))

    extremes = []
    for i in range(1, len(smooth) - 1):
        prev_diff = smooth[i] - smooth[i - 1]
        next_diff = smooth[i + 1] - smooth[i]

        if prev_diff > 0 and next_diff < 0:
            # Local maximum → hoogwater
            extremes.append(
                {
                    "time": times[i],
                    "type": "hoogwater",
                    "height_cm": heights[i],
                }
            )
        elif prev_diff < 0 and next_diff > 0:
            # Local minimum → laagwater
            extremes.append(
                {
                    "time": times[i],
                    "type": "laagwater",
                    "height_cm": heights[i],
                }
            )

    # Remove duplicates that are within 30 minutes of each other
    merged: list[dict] = []
    for e in extremes:
        if merged:
            last = _parse_iso(merged[-1]["time"])
            curr = _parse_iso(e["time"])
            if (curr - last).total_seconds() < 30 * 60:
                # Keep the more extreme one
                if (
                    e["type"] == "hoogwater"
                    and e["height_cm"] > merged[-1]["height_cm"]
                ):
                    merged[-1] = e
                elif (
                    e["type"] == "laagwater"
                    and e["height_cm"] < merged[-1]["height_cm"]
                ):
                    merged[-1] = e
                continue
        merged.append(e)

    return merged


# ---------------------------------------------------------------------------
# Diving window calculator  (sinusoidal current model)
# ---------------------------------------------------------------------------

# Nominal peak current speed (m/s) used as fallback when no per-spot value
# is supplied.  Typical mid-Oosterschelde spring-tide value.
DEFAULT_VMAX_MS = 0.60


def _half_period_min(t_a: datetime, t_b: datetime) -> float:
    """Return the absolute number of minutes between two turning-point times."""
    return abs((t_b - t_a).total_seconds()) / 60.0


def calculate_diving_windows(
    extremes: list[dict],
    spot_name: str = "",
    offset_minutes: int = 0,
    vmax_ms: float = DEFAULT_VMAX_MS,
    threshold_ms: float = CURRENT_THRESHOLD_MS,
) -> list[dict]:
    """
    Build a list of safe diving-window dicts around each tidal turning point.

    Model
    -----
    Tidal current in an estuary channel follows (approximately) a sinusoid
    that is zero at every HW/LW turning point and peaks at mid-tide::

        v(t) = Vmax * sin(π * dt / T_half)

    where
      ``dt``     = time elapsed since (or until) the turning point,
      ``T_half`` = half-period = time between consecutive turning points.

    Setting v(dt) = threshold and solving::

        dt_safe = T_half * arcsin(threshold / Vmax) / π

    The safe window extends ``dt_safe`` on each side of the turning point.
    The before/after sides use the half-period of their respective intervals,
    which handles the Oosterschelde's asymmetric ebb/flood timing correctly.

    Parameters
    ----------
    extremes : list of extreme dicts from fetch_tide_extremes()
    spot_name : dive-spot name (informational only)
    offset_minutes : tidal propagation delay from the gauge to the spot
    vmax_ms : peak tidal current speed (m/s) at this spot during spring tide
    threshold_ms : safe-diving current threshold (default 0.20 m/s)

    Returns
    -------
    Each window dict::

        {
            "extreme_time"          : aware datetime (adjusted for offset),
            "window_start"          : aware datetime,
            "window_end"            : aware datetime,
            "type"                  : "hoogwater" | "laagwater",
            "height_cm"             : float,
            "source"                : str,
            "vmax_ms"               : float,
            "threshold_ms"          : float,
            "window_half_before_min": int,
            "window_half_after_min" : int,
            "always_safe"           : bool,
        }
    """
    ratio = threshold_ms / vmax_ms if vmax_ms > 0 else 0.0
    always_safe = ratio >= 1.0  # current never exceeds threshold

    windows: list[dict] = []
    for i, e in enumerate(extremes):
        turn = _parse_iso(e["time"])
        turn_adj = turn + timedelta(minutes=offset_minutes)

        # --- Half-period on the "before" side ---
        if i > 0:
            T_before = _half_period_min(
                _parse_iso(extremes[i - 1]["time"]), turn
            )
        elif i < len(extremes) - 1:
            # First extreme: mirror the "after" side
            T_before = _half_period_min(
                turn, _parse_iso(extremes[i + 1]["time"])
            )
        else:
            T_before = NOMINAL_HALF_PERIOD_MIN

        # --- Half-period on the "after" side ---
        if i < len(extremes) - 1:
            T_after = _half_period_min(
                turn, _parse_iso(extremes[i + 1]["time"])
            )
        elif i > 0:
            # Last extreme: mirror the "before" side
            T_after = _half_period_min(
                _parse_iso(extremes[i - 1]["time"]), turn
            )
        else:
            T_after = NOMINAL_HALF_PERIOD_MIN

        if always_safe:
            dt_before_min = T_before / 2.0
            dt_after_min = T_after / 2.0
        else:
            # dt = T_half * arcsin(threshold / Vmax) / π
            dt_before_min = T_before * math.asin(min(ratio, 1.0)) / math.pi
            dt_after_min = T_after * math.asin(min(ratio, 1.0)) / math.pi

        windows.append(
            {
                "extreme_time": turn_adj,
                "window_start": turn_adj - timedelta(minutes=dt_before_min),
                "window_end": turn_adj + timedelta(minutes=dt_after_min),
                "type": e["type"],
                "height_cm": e.get("height_cm", 0.0),
                "source": e.get("source", "unknown"),
                "vmax_ms": vmax_ms,
                "threshold_ms": threshold_ms,
                "window_half_before_min": round(dt_before_min),
                "window_half_after_min": round(dt_after_min),
                "always_safe": always_safe,
            }
        )
    return windows


# ---------------------------------------------------------------------------
# Current status
# ---------------------------------------------------------------------------

_STATUS_SAFE = "safe"
_STATUS_CAUTION = "caution"
_STATUS_DANGER = "danger"


def get_current_status(
    windows: list[dict],
    now: datetime | None = None,
) -> dict[str, Any]:
    """
    Return the dive-safety status for *now*.

    Returns:
        {
            "status":   "safe" | "caution" | "danger",
            "label":    human-readable string,
            "minutes_to_next_turn": int | None,
            "next_extreme": dict | None,
            "in_window": bool,
            "window": dict | None,   # active window if in_window
        }
    """
    if now is None:
        now = datetime.now(tz=timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    # Find the next turning point
    future_windows = [w for w in windows if w["extreme_time"] > now]
    past_windows = [w for w in windows if w["extreme_time"] <= now]
    future_windows.sort(key=lambda w: w["extreme_time"])

    # Check if we are inside a safe window
    active_window = None
    for w in windows:
        if w["window_start"] <= now <= w["window_end"]:
            active_window = w
            break

    next_window = future_windows[0] if future_windows else None
    minutes_to_next: int | None = None
    if next_window:
        delta = (next_window["extreme_time"] - now).total_seconds()
        minutes_to_next = int(delta / 60)

    if active_window:
        # Inside a slack window
        mins_left = int(
            (active_window["window_end"] - now).total_seconds() / 60
        )
        label = f"Slack water – {mins_left} min remaining"
        status = _STATUS_SAFE
    elif next_window and minutes_to_next is not None:
        mins_to_open = int(
            (next_window["window_start"] - now).total_seconds() / 60
        )
        if mins_to_open <= 0:
            # Window start is in the past but extreme is in future – inside
            label = f"Slack water – {minutes_to_next} min to turn"
            status = _STATUS_SAFE
        elif mins_to_open <= 30:
            label = f"Window opens in {mins_to_open} min"
            status = _STATUS_CAUTION
        else:
            type_str = "HW" if next_window["type"] == "hoogwater" else "LW"
            label = (
                f"Next {type_str} in {minutes_to_next} min – not safe to enter"
            )
            status = _STATUS_DANGER
    else:
        label = "No upcoming data"
        status = _STATUS_DANGER

    return {
        "status": status,
        "label": label,
        "minutes_to_next_turn": minutes_to_next,
        "next_extreme": (
            {
                "time": (
                    next_window["extreme_time"].isoformat()
                    if next_window
                    else None
                ),
                "type": next_window["type"] if next_window else None,
                "height_cm": next_window["height_cm"] if next_window else None,
            }
            if next_window
            else None
        ),
        "in_window": active_window is not None,
        "window": (
            {
                "start": active_window["window_start"].isoformat(),
                "end": active_window["window_end"].isoformat(),
                "type": active_window["type"],
            }
            if active_window
            else None
        ),
    }


# ---------------------------------------------------------------------------
# Dive windows derived directly from a flow-speed time series
# ---------------------------------------------------------------------------


def _interpolate_crossing(
    t0: str, v0: float, t1: str, v1: float, threshold: float
) -> str:
    """Return ISO timestamp of the moment a linearly-changing value crosses *threshold*.

    Performs linear interpolation between (t0, v0) and (t1, v1).  The result is
    clamped to [t0, t1] by construction (frac ∈ [0, 1]).
    """
    if v1 == v0:
        return t0
    dt_s = (_parse_iso(t1) - _parse_iso(t0)).total_seconds()
    frac = (threshold - v0) / (v1 - v0)
    crossing = _parse_iso(t0) + timedelta(seconds=frac * dt_s)
    return crossing.isoformat()


def find_dive_windows_from_flow(
    series: list[dict],
    threshold_ms: float = CURRENT_THRESHOLD_MS,
) -> list[dict]:
    """
    Find contiguous intervals in a current-speed series where speed ≤ threshold.

    Parameters
    ----------
    series : list of {"time": ISO str, "value": float | None}
              Sorted ascending by time (as returned by the RWsOS API).
    threshold_ms : safe-diving current threshold (default 0.20 m/s)

    Returns
    -------
    list of dicts::

        {
            "window_start" : ISO str,
            "window_end"   : ISO str,
            "duration_min" : int,
            "threshold_ms" : float,
            "basis"        : "flow_data",
            # populated later by the caller:
            "associated_extreme_time"  : str | None,
            "associated_extreme_type"  : str | None,
            "associated_height_cm"     : float | None,
        }
    """
    if not series:
        return []

    windows: list[dict] = []
    in_window = False
    w_start: str | None = None
    w_end: str | None = None
    w_end_val: float | None = (
        None  # speed value at w_end (for exit interpolation)
    )
    prev_t: str | None = None
    prev_val: float | None = None

    def _flush(actual_end: str) -> None:
        assert w_start
        dur = round(
            (_parse_iso(actual_end) - _parse_iso(w_start)).total_seconds() / 60
        )
        windows.append(
            {
                "window_start": w_start,
                "window_end": actual_end,
                "duration_min": dur,
                "threshold_ms": threshold_ms,
                "basis": "flow_data",
                "associated_extreme_time": None,
                "associated_extreme_type": None,
                "associated_height_cm": None,
            }
        )

    for point in series:
        val = point.get("value")
        t = point["time"]

        if val is not None and val <= threshold_ms:
            if not in_window:
                in_window = True
                # Interpolate exact entry crossing when previous point was above threshold
                if (
                    prev_val is not None
                    and prev_val > threshold_ms
                    and prev_t is not None
                ):
                    w_start = _interpolate_crossing(
                        prev_t, prev_val, t, val, threshold_ms
                    )
                else:
                    w_start = t
            w_end = t
            w_end_val = val
        else:
            if in_window:
                in_window = False
                assert w_end is not None
                # Interpolate exact exit crossing when current point is above threshold
                if val is not None and w_end_val is not None:
                    actual_end = _interpolate_crossing(
                        w_end, w_end_val, t, val, threshold_ms
                    )
                else:
                    actual_end = w_end
                _flush(actual_end)

        if val is not None:
            prev_t = t
            prev_val = val

    # Close any open window at end of series
    if in_window and w_end is not None:
        _flush(w_end)

    return windows


# ---------------------------------------------------------------------------
# Status engine (flow-data windows + astronomical extremes)
# ---------------------------------------------------------------------------


def get_dive_status(
    dive_windows: list[dict],
    extremes: list[dict],
    now: datetime | None = None,
) -> dict[str, Any]:
    """
    Compute the current dive-safety status from flow-based windows and
    astronomical HW/LW extremes.

    Extremes are used to name the next HW/LW even when the flow model
    horizon has been exceeded (astronomisch data covers years ahead).

    Returns a dict with the same shape as get_current_status().
    """
    if now is None:
        now = datetime.now(tz=timezone.utc)
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)

    # Active dive window?
    active_window: dict | None = None
    for w in dive_windows:
        ws = _parse_iso(w["window_start"])
        we = _parse_iso(w["window_end"])
        if ws <= now <= we:
            active_window = w
            break

    # Next upcoming dive window
    future_windows = sorted(
        [w for w in dive_windows if _parse_iso(w["window_start"]) > now],
        key=lambda w: _parse_iso(w["window_start"]),
    )
    next_window = future_windows[0] if future_windows else None

    # Next upcoming astronomical extreme (goes far beyond flow model horizon)
    future_extremes = sorted(
        [e for e in extremes if _parse_iso(e["time"]) > now],
        key=lambda e: _parse_iso(e["time"]),
    )
    next_extreme = future_extremes[0] if future_extremes else None

    # Build status label (Dutch)
    if active_window:
        mins_left = int(
            (_parse_iso(active_window["window_end"]) - now).total_seconds() / 60
        )
        ext_type = active_window.get("associated_extreme_type", "")
        type_suffix = (
            " HW"
            if ext_type == "hoogwater"
            else " LW" if ext_type == "laagwater" else ""
        )
        label = f"Kentering{type_suffix} – {mins_left} min resterend"
        status = _STATUS_SAFE

    elif next_window:
        mins_to_open = int(
            (_parse_iso(next_window["window_start"]) - now).total_seconds() / 60
        )
        if mins_to_open <= 0:
            # window_start is past but window_end is future
            mins_left = int(
                (_parse_iso(next_window["window_end"]) - now).total_seconds()
                / 60
            )
            label = f"Kentering – {mins_left} min resterend"
            status = _STATUS_SAFE
        elif mins_to_open <= 30:
            label = f"Venster opent in {mins_to_open} min"
            status = _STATUS_CAUTION
        else:
            if next_extreme:
                mins_to_ext = int(
                    (_parse_iso(next_extreme["time"]) - now).total_seconds()
                    / 60
                )
                type_str = "HW" if next_extreme["type"] == "hoogwater" else "LW"
                label = (
                    f"Volgende {type_str} in {mins_to_ext} min – niet veilig"
                )
            else:
                label = f"Venster opent in {mins_to_open} min – niet veilig"
            status = _STATUS_DANGER

    elif next_extreme:
        # No flow-data dive windows, but astronomical data knows the next HW/LW
        mins_to_ext = int(
            (_parse_iso(next_extreme["time"]) - now).total_seconds() / 60
        )
        type_str = "HW" if next_extreme["type"] == "hoogwater" else "LW"
        label = f"Volgende {type_str} in {mins_to_ext} min (geen stroomdata)"
        status = _STATUS_CAUTION

    else:
        label = "Geen komende data beschikbaar"
        status = _STATUS_DANGER

    return {
        "status": status,
        "label": label,
        "in_window": active_window is not None,
        "active_window": (
            {
                "window_start": active_window["window_start"],
                "window_end": active_window["window_end"],
                "associated_extreme_type": active_window.get(
                    "associated_extreme_type"
                ),
            }
            if active_window
            else None
        ),
        "next_window": (
            {
                "window_start": next_window["window_start"],
                "window_end": next_window["window_end"],
                "duration_min": next_window.get("duration_min"),
                "associated_extreme_type": next_window.get(
                    "associated_extreme_type"
                ),
            }
            if next_window
            else None
        ),
        "next_extreme": (
            {
                "time": next_extreme["time"],
                "type": next_extreme["type"],
                "height_cm": next_extreme.get("height_cm"),
            }
            if next_extreme
            else None
        ),
    }
