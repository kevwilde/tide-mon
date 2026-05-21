"""
RWS DDAPI20 WaterWebservices client.

Endpoint: https://ddapi20-waterwebservices.rijkswaterstaat.nl/
- GETETBRKD2 grouping  → HW/LW times + heights (mux pair, cm NAP)
- WATHTE + ProcesType  → 10-min time-series
  ProcesType values: "meting" (live), "verwachting" (forecast ~3 days),
                     "astronomisch" (years ahead, pure astronomical)
"""

from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Any

import httpx

log = logging.getLogger(__name__)

BASE_URL = "https://ddapi20-waterwebservices.rijkswaterstaat.nl"
TIMEOUT = 20.0

# ---------------------------------------------------------------------------
# Location catalogue
# ---------------------------------------------------------------------------

LOCATIONS: dict[str, dict[str, Any]] = {
    "yerseke": {
        "label": "Yerseke",
        "ddapi_code": "yerseke",
        "description": "Yerseke – Oosterschelde midden-oost",
        "lat": 51.5062,
        "lon": 4.0751,
        "dive_spots": [
            "Wemeldinge – De Hoek",
            "Zeelandbrug (pijler 1–7)",
            "Galjoen Wemeldinge",
            "Yerseke plaatrand",
        ],
        # Minutes offset from this station's turning time (positive = later).
        # Accounts for tidal propagation delay between the gauge and the dive spot.
        "spot_offsets": {
            "Wemeldinge – De Hoek": 10,
            "Zeelandbrug (pijler 1–7)": 5,
            "Galjoen Wemeldinge": 10,
            "Yerseke plaatrand": 0,
        },
        # Peak tidal current speed (m/s) at each dive spot during average spring tide.
        # Used to compute the safe diving window: the period where v < CURRENT_THRESHOLD.
        # Sources: published Oosterschelde stroming data + local dive-club knowledge.
        "spot_vmax": {
            "Wemeldinge – De Hoek": 0.90,   # strong funnel current at Wemeldinge narrows
            "Zeelandbrug (pijler 1–7)": 0.75, # moderate pier-accelerated current
            "Galjoen Wemeldinge": 0.85,
            "Yerseke plaatrand": 0.60,
        },
    },
    "stavenisse": {
        "label": "Stavenisse",
        "ddapi_code": "stavenisse",
        "description": "Stavenisse – Oosterschelde midden-west",
        "lat": 51.5833,
        "lon": 4.0000,
        "dive_spots": [
            "Stavenisse steiger",
            "Roompot – Oesterput",
            "Bergse Diepsluis",
            "Schelphoek",
        ],
        "spot_offsets": {
            "Stavenisse steiger": 0,
            "Roompot – Oesterput": -5,
            "Bergse Diepsluis": 5,
            "Schelphoek": 8,
        },
        "spot_vmax": {
            "Stavenisse steiger": 0.65,
            "Roompot – Oesterput": 0.55,
            "Bergse Diepsluis": 0.50,
            "Schelphoek": 0.45,
        },
    },
}

# Diving is considered safe below this current speed threshold (m/s).
# Standard value used by Dutch dive clubs; can be overridden per request.
CURRENT_THRESHOLD_MS = 0.20


def _amsterdam_tz() -> timezone:
    """Return UTC+1 (CET) timezone for RWS API timestamps."""
    return timezone(timedelta(hours=1))


def _fmt(dt: datetime) -> str:
    """Format a datetime for the RWS API request body."""
    tz = _amsterdam_tz()
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=tz)
    dt_local = dt.astimezone(tz)
    return dt_local.strftime("%Y-%m-%dT%H:%M:%S.000+01:00")


# ---------------------------------------------------------------------------
# Low-level POST helper
# ---------------------------------------------------------------------------

async def _post(client: httpx.AsyncClient, path: str, body: dict) -> dict | None:
    url = f"{BASE_URL}/{path}"
    try:
        resp = await client.post(url, json=body, timeout=TIMEOUT)
        if resp.status_code == 204:
            return None          # No content – empty result set
        resp.raise_for_status()
        return resp.json()
    except httpx.HTTPStatusError as exc:
        log.warning("RWS API HTTP %s for %s: %s", exc.response.status_code, url, exc.response.text[:200])
        return None
    except Exception as exc:
        log.warning("RWS API error for %s: %s", url, exc)
        return None


# ---------------------------------------------------------------------------
# Public helpers
# ---------------------------------------------------------------------------

async def forecast_available(location_code: str, start: datetime) -> bool:
    """
    Return True if 'verwachting' (forecast) WATHTE data exists for *start*.
    Uses CheckWaarnemingenAanwezig — no fallback to other process types.
    """
    body = {
        "LocatieLijst": [{"Code": location_code}],
        "AquoMetadataLijst": [
            {
                "Compartiment": {"Code": "OW"},
                "Grootheid": {"Code": "WATHTE"},
                "ProcesType": "verwachting",
            }
        ],
        "Periode": {
            "Begindatumtijd": _fmt(start),
            "Einddatumtijd": _fmt(start + timedelta(hours=6)),
        },
    }
    async with httpx.AsyncClient() as client:
        data = await _post(
            client, "ONLINEWAARNEMINGENSERVICES/CheckWaarnemingenAanwezig", body
        )
    if not data:
        return False
    return data.get("WaarnemingenAanwezig", "false") == "true"


async def fetch_tide_extremes(
    location_code: str,
    start: datetime,
    end: datetime,
) -> list[dict]:
    """
    Return a list of HW/LW extreme dicts for *location_code* between
    *start* and *end*.

    Each dict:
        {
            "time":   ISO-8601 string,
            "type":   "hoogwater" | "laagwater",
            "height_cm": float,   # cm relative to NAP
            "source": "astronomisch" | "meting" | "verwachting"
        }

    Strategy:
      1. Try GETETBRKD2 grouping (returns mux of type + height).
      2. If empty/error → derive from the WATHTE time-series (detect peaks).
    """
    async with httpx.AsyncClient() as client:
        result = await _fetch_extremes_direct(client, location_code, start, end)
        if result:
            return result
        # Fallback: derive from time-series
        log.info("No direct extremes for %s – deriving from WATHTE series", location_code)
        return await _fetch_extremes_from_series(client, location_code, start, end)


async def _fetch_extremes_direct(
    client: httpx.AsyncClient,
    location_code: str,
    start: datetime,
    end: datetime,
) -> list[dict]:
    body = {
        "Locatie": {"Code": location_code},
        "AquoPlusWaarnemingMetadata": {
            "AquoMetadata": {"Groepering": {"Code": "GETETBRKD2"}}
        },
        "Periode": {
            "Begindatumtijd": _fmt(start),
            "Einddatumtijd": _fmt(end),
        },
    }
    data = await _post(client, "ONLINEWAARNEMINGENSERVICES/OphalenWaarnemingen", body)
    if not data:
        return []

    series = data.get("WaarnemingenLijst", [])
    # The mux contains exactly 2 series: type (DIMSLS) and height (cm).
    type_series: list[dict] = []
    height_series: list[dict] = []
    for s in series:
        eenheid = s.get("AquoMetadata", {}).get("Eenheid", {}).get("Code", "")
        if eenheid == "DIMSLS":
            type_series = s.get("MetingenLijst", [])
        elif eenheid == "cm":
            height_series = s.get("MetingenLijst", [])

    if not type_series:
        return []

    source = series[0].get("AquoMetadata", {}).get("ProcesType", "astronomisch")

    # Build a timestamp→height lookup
    height_map: dict[str, float] = {
        m["Tijdstip"]: m["Meetwaarde"]["Waarde_Numeriek"]
        for m in height_series
    }

    results = []
    for m in type_series:
        ts = m["Tijdstip"]
        results.append(
            {
                "time": ts,
                "type": m["Meetwaarde"]["Waarde_Alfanumeriek"],  # hoogwater/laagwater
                "height_cm": height_map.get(ts, 0.0),
                "source": source,
            }
        )
    return results


async def _fetch_extremes_from_series(
    client: httpx.AsyncClient,
    location_code: str,
    start: datetime,
    end: datetime,
) -> list[dict]:
    """Derive HW/LW from the 10-min WATHTE time-series."""
    from api.tide_utils import detect_extremes_from_series

    # Prefer verwachting, fall back to astronomisch
    for proc in ("verwachting", "astronomisch", "meting"):
        ts = await _fetch_wathte_series(client, location_code, start, end, proc)
        if ts:
            extremes = detect_extremes_from_series(ts)
            for e in extremes:
                e["source"] = proc
            return extremes
    return []


async def fetch_wathte_timeseries(
    location_code: str,
    start: datetime,
    end: datetime,
    proc_type: str = "verwachting",
) -> list[dict]:
    """
    Return 10-min water-height time-series as list of
    {"time": ISO-str, "height_cm": float, "source": str}

    If proc_type is 'auto', tries verwachting → astronomisch → meting.
    """
    # 'auto' is resolved client-side; never passed to the RWS API
    if proc_type == "auto":
        for pt in ("verwachting", "astronomisch", "meting"):
            result = await fetch_wathte_timeseries(location_code, start, end, pt)
            if result:
                return result
        return []

    async with httpx.AsyncClient() as client:
        raw = await _fetch_wathte_series(client, location_code, start, end, proc_type)
        if raw:
            return raw
        # Try other process types as fallback
        for alt in ("astronomisch", "verwachting", "meting"):
            if alt == proc_type:
                continue
            raw = await _fetch_wathte_series(client, location_code, start, end, alt)
            if raw:
                return raw
    return []


async def _fetch_wathte_series(
    client: httpx.AsyncClient,
    location_code: str,
    start: datetime,
    end: datetime,
    proc_type: str,
) -> list[dict]:
    body = {
        "Locatie": {"Code": location_code},
        "AquoPlusWaarnemingMetadata": {
            "AquoMetadata": {
                "Compartiment": {"Code": "OW"},
                "Grootheid": {"Code": "WATHTE"},
                "ProcesType": proc_type,
            }
        },
        "Periode": {
            "Begindatumtijd": _fmt(start),
            "Einddatumtijd": _fmt(end),
        },
    }
    data = await _post(client, "ONLINEWAARNEMINGENSERVICES/OphalenWaarnemingen", body)
    if not data:
        return []

    results = []
    for wl in data.get("WaarnemingenLijst", []):
        actual_proc = wl.get("AquoMetadata", {}).get("ProcesType", proc_type)
        for m in wl.get("MetingenLijst", []):
            val = m["Meetwaarde"].get("Waarde_Numeriek")
            if val is not None:
                results.append(
                    {
                        "time": m["Tijdstip"],
                        "height_cm": val,
                        "source": actual_proc,
                    }
                )
    # Deduplicate by timestamp and sort
    seen: set[str] = set()
    unique = []
    for r in results:
        if r["time"] not in seen:
            seen.add(r["time"])
            unique.append(r)
    unique.sort(key=lambda x: x["time"])
    return unique
