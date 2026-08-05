---
type: domain
title: Diving-window model
description: Sinusoidal current model used to estimate safe windows when real flow data is absent
tags: [domain, model, math]
verified: 2026-08-05
sources: [api/tide_utils.py]
---

Safe window estimate uses a **sinusoidal current model**:

```
v(t) = Vmax * sin(π * dt / T_half)
```

- `dt` = time since/until the turning point, `T_half` = time between consecutive HW/LW turning points.
- Solving `v(dt) = threshold` → `dt_safe = T_half * arcsin(threshold / Vmax) / π`.
- **Per-side half-periods**: the before/after sides use their own half-period, correctly handling Oosterschelde's asymmetric ebb/flood.
- Applied to each extreme with its per-spot offset and vmax; `always_safe` when `threshold ≥ Vmax`.

Priority: real flow-data windows (`find_dive_windows_from_flow`) take precedence; the sinusoidal estimate fills gaps for extremes not covered by real data.
