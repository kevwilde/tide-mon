"""
Tide Monitor – FastAPI application (v3: current-speed + HW/LW + dive windows)
==============================================================================
Serves:
  • GET  /                      → static/index.html (via StaticFiles html=True)
  • GET  /dashboard             → static/dashboard.html
  • GET  /*                     → static/* assets
  • GET  /api/flow/locations    → all locations with current-speed data
  • GET  /api/flow/timeseries   → SG_SOF_6.1.ms speed series for a location
  • GET  /api/tide/info         → HW/LW (astronomical) + flow-based dive windows
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from api.flow import fetch_flow_locations, fetch_flow_timeseries
from api.rws import LOCATIONS, fetch_tide_extremes
from api.tide_utils import (
    calculate_diving_windows,
    find_dive_windows_from_flow,
    get_dive_status,
    parse_iso,
)

logging.basicConfig(level=logging.INFO)
log = logging.getLogger(__name__)

app = FastAPI(title="Tide Monitor – Oosterschelde Stroming", version="3.0.0")

STATIC_DIR = Path(__file__).parent / "static"


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _find_nearest_gauge(flow_loc: dict | None) -> str:
    """
    Map a flow location (with lat/lon from RWsOS) to the nearest tide
    gauge code in the DDAPI20 catalogue.  Falls back to 'yerseke'.
    """
    if (
        not flow_loc
        or flow_loc.get("lat") is None
        or flow_loc.get("lon") is None
    ):
        return "yerseke"

    lat, lon = float(flow_loc["lat"]), float(flow_loc["lon"])
    best: str = "yerseke"
    best_dist = float("inf")
    for code, info in LOCATIONS.items():
        dlat = lat - info["lat"]
        dlon = lon - info["lon"]
        dist = dlat * dlat + dlon * dlon  # squared Euclidean, fine for small area
        if dist < best_dist:
            best_dist = dist
            best = code
    return best


# ---------------------------------------------------------------------------
# API routes – flow
# ---------------------------------------------------------------------------

@app.get("/api/flow/locations")
async def api_flow_locations() -> JSONResponse:
    """Return all locations that have current-speed (SG_SOF_6.1.ms) data."""
    locations = await fetch_flow_locations()
    if not locations:
        raise HTTPException(status_code=503, detail="Could not fetch locations from RWsOS API.")
    return JSONResponse(locations)


@app.get("/api/flow/timeseries")
async def api_flow_timeseries(
    location: str = Query(..., description="Location code, e.g. 'stvwemew'"),
) -> JSONResponse:
    """
    Return current-speed time-series for *location* from now until
    the end of the model forecast (typically ~3 days).
    """
    now = datetime.now(tz=timezone.utc)
    start = now - timedelta(minutes=30)
    end = now + timedelta(days=7)

    series = await fetch_flow_timeseries(location, start, end)

    if not series:
        raise HTTPException(
            status_code=503,
            detail=f"No current-speed data returned for location '{location}'.",
        )

    return JSONResponse(
        {
            "location": location,
            "unit": "m/s",
            "series": series,
        }
    )


# ---------------------------------------------------------------------------
# API routes – tide (HW/LW + dive windows)
# ---------------------------------------------------------------------------

@app.get("/api/tide/extremes")
async def api_tide_extremes(
    station: str = Query("stavenisse", description="Tide gauge station code"),
    days: int = Query(14, ge=1, le=400, description="Days ahead to fetch"),
) -> JSONResponse:
    """
    Return astronomical HW/LW extremes for a tide gauge station.

    Response::

        {
            "station":       "stavenisse",
            "station_label": "Stavenisse",
            "extremes": [
                {"time": "...", "type": "hoogwater", "height_cm": 187.0,
                 "source": "astronomisch"},
                ...
            ]
        }
    """
    if station not in LOCATIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unknown station '{station}'. Valid: {list(LOCATIONS.keys())}",
        )

    now = datetime.now(tz=timezone.utc)
    range_start = now - timedelta(hours=1)
    range_end   = now + timedelta(days=days)

    # Fetch in 90-day chunks to stay within RWS API limits
    CHUNK_DAYS = 90
    all_extremes: list[dict] = []
    chunk_start = range_start
    while chunk_start < range_end:
        chunk_end = min(chunk_start + timedelta(days=CHUNK_DAYS), range_end)
        chunk = await fetch_tide_extremes(station, chunk_start, chunk_end)
        all_extremes.extend(chunk)
        chunk_start = chunk_end

    # Deduplicate (chunk boundaries may overlap by 1 event) and sort
    seen: set[str] = set()
    unique: list[dict] = []
    for e in all_extremes:
        if e["time"] not in seen:
            seen.add(e["time"])
            unique.append(e)
    unique.sort(key=lambda x: x["time"])

    return JSONResponse(
        {
            "station": station,
            "station_label": LOCATIONS[station]["label"],
            "extremes": unique,
        }
    )


@app.get("/api/tide/info")
async def api_tide_info(
    location: str = Query(..., description="RWsOS flow location code"),
) -> JSONResponse:
    """
    Return HW/LW times (from RWS astronomical tide data) and flow-based
    dive windows (where current ≤ 0.20 m/s) for *location*.

    Response::

        {
            "location":     "stvwemew",
            "tide_station": "yerseke",
            "extremes": [
                {"time": "...", "type": "hoogwater", "height_cm": 185.0,
                 "source": "astronomisch"},
                ...
            ],
            "dive_windows": [
                {"window_start": "...", "window_end": "...",
                 "duration_min": 48, "threshold_ms": 0.20,
                 "basis": "flow_data",
                 "associated_extreme_type": "hoogwater",
                 "associated_extreme_time": "...",
                 "associated_height_cm": 185.0},
                ...
            ],
            "status": {
                "status": "safe"|"caution"|"danger",
                "label": "...",
                "in_window": bool,
                "active_window": {...} | null,
                "next_window": {...} | null,
                "next_extreme": {...} | null
            }
        }
    """
    now = datetime.now(tz=timezone.utc)

    # 1. Resolve nearest tide gauge
    all_locs = await fetch_flow_locations()
    flow_loc = next((l for l in all_locs if l["id"] == location), None)
    tide_station = _find_nearest_gauge(flow_loc)

    # 2. Fetch in parallel: astronomical HW/LW extremes + flow speed series
    ext_start = now - timedelta(hours=6)   # include the most recent past extreme
    ext_end = now + timedelta(days=5)
    flow_start = now - timedelta(minutes=30)
    flow_end = now + timedelta(days=7)

    extremes, flow_series = await asyncio.gather(
        fetch_tide_extremes(tide_station, ext_start, ext_end),
        fetch_flow_timeseries(location, flow_start, flow_end),
    )

    # 3. Calculate dive windows from actual flow rate data
    dive_windows = find_dive_windows_from_flow(flow_series, threshold_ms=0.20)

    # 4. Associate each dive window with its nearest HW/LW extreme
    for w in dive_windows:
        ws = parse_iso(w["window_start"])
        we = parse_iso(w["window_end"])
        w_center = ws + (we - ws) / 2

        nearest: dict | None = None
        nearest_dist = float("inf")
        for e in extremes:
            e_time = parse_iso(e["time"])
            dist = abs((e_time - w_center).total_seconds())
            if dist < nearest_dist:
                nearest_dist = dist
                nearest = e

        if nearest:
            w["associated_extreme_time"] = nearest["time"]
            w["associated_extreme_type"] = nearest["type"]
            w["associated_height_cm"] = nearest.get("height_cm")

    # 5. Compute current dive-safety status
    status = get_dive_status(dive_windows, extremes, now)

    # 6. Current flow speed – most recent series value at or just before now
    current_flow_ms: float | None = None
    for point in reversed(flow_series):
        val = point.get("value")
        if val is not None:
            pt_ts = parse_iso(point["time"]).timestamp()
            if pt_ts <= now.timestamp() + 600:   # allow up to 10 min ahead
                current_flow_ms = val
                break

    # 7. Peak flow speed from observed series (used for estimated windows)
    flow_values = [p["value"] for p in flow_series if p.get("value") is not None]
    vmax_ms: float = max(flow_values) if flow_values else 0.60

    # 8. Build flow_window_map: extreme_time_str → window dict
    #    Flow-data windows take priority; fill gaps with sinusoidal estimates.
    flow_window_map: dict[str, dict] = {}
    for w in dive_windows:
        aet = w.get("associated_extreme_time")
        if aet:
            flow_window_map[aet] = w

    # Sinusoidal estimates for any extreme not covered by real flow data
    all_estimated = calculate_diving_windows(extremes, vmax_ms=vmax_ms, threshold_ms=0.20)
    for ew, e in zip(all_estimated, extremes):
        if e["time"] not in flow_window_map:
            flow_window_map[e["time"]] = {
                "window_start": ew["window_start"].isoformat(),
                "window_end": ew["window_end"].isoformat(),
                "duration_min": round(
                    (ew["window_end"] - ew["window_start"]).total_seconds() / 60
                ),
                "threshold_ms": 0.20,
                "basis": "estimated",
                "associated_extreme_time": e["time"],
                "associated_extreme_type": e["type"],
                "associated_height_cm": e.get("height_cm"),
            }

    # 9. Unified upcoming list (extremes ≥ 2 h ago, each with its dive window)
    cutoff = now - timedelta(hours=2)
    upcoming: list[dict] = []
    for e in extremes:
        if parse_iso(e["time"]) < cutoff:
            continue
        w = flow_window_map.get(e["time"])
        upcoming.append(
            {
                "time": e["time"],
                "type": e["type"],
                "height_cm": e.get("height_cm"),
                "source": e.get("source", "astronomisch"),
                "window_start": w["window_start"] if w else None,
                "window_end": w["window_end"] if w else None,
                "duration_min": w.get("duration_min") if w else None,
                "basis": w.get("basis") if w else None,
            }
        )

    return JSONResponse(
        {
            "location": location,
            "tide_station": tide_station,
            "extremes": extremes,
            "dive_windows": dive_windows,
            "status": status,
            "current_flow_ms": current_flow_ms,
            "vmax_ms": vmax_ms,
            "upcoming": upcoming,
        }
    )


# ---------------------------------------------------------------------------
# Static file serving (must be last — API routes take priority)
# ---------------------------------------------------------------------------

@app.get("/", include_in_schema=False)
async def root() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "index.html"))


@app.get("/dashboard", include_in_schema=False)
async def dashboard() -> FileResponse:
    return FileResponse(str(STATIC_DIR / "dashboard.html"))


app.mount("/", StaticFiles(directory=str(STATIC_DIR), html=True), name="static")
