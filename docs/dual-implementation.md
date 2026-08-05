---
type: landmine
title: Dual Python/JS implementation
description: Tide logic exists in tide_utils.py and tide-utils.js; must change in both
tags: [risk, maintenance, architecture]
verified: 2026-08-05
sources: [api/tide_utils.py, static/tide-utils.js, main.py]
---

The same tide logic is implemented **twice**:

- `api/tide_utils.py` — canonical Python: `detect_extremes_from_series`, `calculate_diving_windows` (sinusoidal model), `find_dive_windows_from_flow` (flow-data windows with linear-interpolated crossings), `get_dive_status` / `get_current_status`.
- `static/tide-utils.js` — client-side mirror (`findDiveWindowsFromFlow`, `calculateDivingWindows`, `getDiveStatus`), required because the **static GitHub Pages deploy has no Python backend**.

This is the single biggest maintenance risk: the status/window math can drift between the two over time. Decision pending (see `ARCHITECTURE-SPINE.md` AD-1). Until it's decided, **any change to the tide math must be mirrored in both files** and ideally covered by tests in both.
