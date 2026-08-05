---
# Project Kernel — TideMon
description: Always-loaded context. Priority-ordered, non-derivable truths only.
---

# Project Kernel — TideMon

## Critical (read first)
- **Dual implementation, still the top risk.** The tide logic exists in BOTH `api/tide_utils.py` (Python, canonical) AND `static/tide-utils.js` (JS mirror for the static GitHub Pages deploy). They can silently drift — a change to one usually must land in both. Do not assume one is authoritative without checking both. [why: dual-implementation.md](dual-implementation.md)
- **No automated tests exist.** This is timezone+float-heavy code; any change before the test baseline (epic-01) is a regression landmine.
- **Repo push hit GitHub's size limit** on a large asset. Needs Git LFS or pruning before any large push. See [deployment.md](deployment.md).

## Commands
- Run dev server: `./run.sh` → `.venv/bin/uvicorn main:app --reload` on `:8000`
- Install deps: `pip install -r requirements.txt` (fastapi, uvicorn[standard], httpx)

## Domain constants & invariants (kept in sync in Python + JS)
- Safe-diving current threshold = **0.20 m/s** (`CURRENT_THRESHOLD_MS`).
- Nominal half-period fallback = **372.6 min** (~6.21 h; M2 ≈ 12.42 h) — used when adjacent extremes unavailable.
- Default peak current `vmax` = **0.60 m/s** (spring-tide mid-estuary value).
- Per-spot `offset_minutes` (tidal propagation delay) and `spot_vmax` in the `LOCATIONS` catalogue.

## Timezone
- RWS returns **Amsterdam-zone** strings (`+02:00` / `+01:00`); code treats them as such, not UTC. Do not assume UTC.

## Conventions
- Fallback chain priority: **real flow-data windows > sinusoidal estimates > astronomical** beyond forecast horizon. Flow-data windows always win.
- Extreme/locale maths duplicated in `tide_utils.py` and `tide-utils.js` — mirror any change.

## Documentation
- Canonical BMAD artifacts live in `docs/` (PRD: `prd.md`, contract: `SPEC.md`, decisions: `ARCHITECTURE-SPINE.md`, work: `epics/`, context: this kernel + `index.md`).

