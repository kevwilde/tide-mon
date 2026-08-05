---
type: reference
title: Fallback chain
description: Priority order of data sources for dive windows, and the graceful-degradation rule
tags: [domain, fallback, data]
verified: 2026-08-05
sources: [main.py, api/tide_utils.py]
---

Dive-window derivation follows a strict priority order; a higher source always wins:

1. **Real flow-data windows** — contiguous intervals where observed current ≤ threshold (`find_dive_windows_from_flow`, linear-interpolated crossings).
2. **Sinusoidal estimates** — fill gaps for extremes not covered by real flow data.
3. **Astronomical HW/LW** — beyond the forecast horizon only (fallback; tell the user conditions may vary).

Graceful fallback requirement (from `objective.md`, mirrored in `main.py`): when the API returns 404/empty, or the requested date is outside the forecast window, switch to the astronomical engine and surface a warning that actual conditions may vary due to wind/weather.
