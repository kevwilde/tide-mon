---
companion-of: SPEC-tidemon
title: TideMon — SPEC companion (implementation mapping)
created: 2026-08-05
---

# SPEC Companion — TideMon

Detail for the canonical contract (`docs/SPEC.md`). Maps capabilities to code and notes test/review expectations.

## Capability → implementation map

| Capability | Backend endpoint / module | Frontend surface |
| --- | --- | --- |
| CAP-1 Spot + live status | `GET /api/tide/info` → `status` (built by `get_dive_status` in `api/tide_utils.py`) | `static/app.js` Alpine component, status light |
| CAP-2 HW/LW extremes | `GET /api/tide/extremes` → `api/rws.py` `fetch_tide_extremes` (90-day chunking in `main.py`) | tide table / markers |
| CAP-3 Dive windows | `find_dive_windows_from_flow` (real) + `calculate_diving_windows` (estimate) | green window bands |
| CAP-4 Flow chart | `GET /api/flow/timeseries` → `api/flow.py` | Chart.js in `static/app.js` |
| CAP-5 Astronomical fallback | source `astronomisch` + frontend warning copy | caveat banner |

## Test expectations (epic-01)
- `api/tide_utils.py`: `detect_extremes_from_series`, `calculate_diving_windows` (ebb/flood asymmetry, `always_safe`), `find_dive_windows_from_flow` (linear interpolation), `get_dive_status`.
- `api/rws.py`: mocked `httpx` for the direct-extremes → series-peak-detection fallback path; 90-day chunking in `main.py`.

## Notes
- The JS mirror (`static/tide-utils.js`) is not covered by the Python test suite; until AD-1 is decided, treat parity as a manual/JS-test concern.
