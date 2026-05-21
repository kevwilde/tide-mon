"""
RWsOS current-speed API client.

Endpoint: https://rwsos.rws.nl/wb-api/dd/2.0/timeseries
ObservationTypeId: SG_SOF_6.1.ms  (Stroomsnelheid Scaldis-Oost, m/s)
Source: compute (Scaldis-Oost model forecast)

Used by the viewer at:
  https://rwsos.rws.nl/viewer/embed/chart/oosterschelde/stroming/location/<locationCode>
"""

from __future__ import annotations

import logging
from datetime import datetime, timezone
from typing import Any

import httpx

log = logging.getLogger(__name__)

BASE_URL = "https://rwsos.rws.nl/wb-api/dd/2.0"
OBS_TYPE = "SG_SOF_6.1.ms"   # current speed m/s, Scaldis-Oost model
TIMEOUT = 20.0


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _iso(dt: datetime) -> str:
    utc = dt.astimezone(timezone.utc)
    return utc.strftime("%Y-%m-%dT%H:%M:%SZ")


async def _get(client: httpx.AsyncClient, path: str, params: dict) -> dict | None:
    url = f"{BASE_URL}/{path}"
    try:
        resp = await client.get(url, params=params, timeout=TIMEOUT)
        resp.raise_for_status()
        return resp.json()
    except Exception as exc:
        log.warning("Flow API error for %s: %s", url, exc)
        return None


# ---------------------------------------------------------------------------
# Public functions
# ---------------------------------------------------------------------------

async def fetch_flow_locations() -> list[dict]:
    """
    Return all locations that have current-speed data (SG_SOF_6.1.ms).

    Each dict:
        {
            "id":   "stvwemew",
            "name": "Stortvak Wemeldinge West (duiklocatie 64)",
            "lat":  51.53098,
            "lon":  3.96183
        }
    """
    async with httpx.AsyncClient() as client:
        data = await _get(client, "timeseries", {"observationTypeId": OBS_TYPE})
    if not data:
        return []

    results = []
    seen: set[str] = set()
    for r in data.get("results", []):
        loc = r.get("location", {}).get("properties", {})
        geo = r.get("location", {}).get("geometry", {})
        loc_id = loc.get("locationId", "")
        if not loc_id or loc_id in seen:
            continue
        seen.add(loc_id)
        coords = geo.get("coordinates", [None, None])
        results.append(
            {
                "id":   loc_id,
                "name": loc.get("locationName", loc_id),
                "lat":  coords[1],
                "lon":  coords[0],
            }
        )
    # Sort alphabetically by name
    results.sort(key=lambda x: x["name"])
    return results


async def fetch_flow_timeseries(
    location_code: str,
    start: datetime,
    end: datetime,
) -> list[dict]:
    """
    Return current-speed time-series for *location_code* between *start* and *end*.

    Each dict:
        {
            "time":  "2026-05-21T10:00:00Z",
            "value": 0.42      # m/s, None if missing
        }
    """
    params = {
        "locationCode":      location_code,
        "observationTypeId": OBS_TYPE,
        "startTime":         _iso(start),
        "endTime":           _iso(end),
    }
    async with httpx.AsyncClient() as client:
        data = await _get(client, "timeseries", params)
    if not data:
        return []

    events: list[dict] = []
    for r in data.get("results", []):
        for ev in r.get("events", []):
            val = ev.get("value")
            events.append({"time": ev["timeStamp"], "value": val})

    # Remove trailing None values (beyond model horizon)
    while events and events[-1]["value"] is None:
        events.pop()

    events.sort(key=lambda x: x["time"])
    return events
