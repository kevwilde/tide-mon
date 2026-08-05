---
name: TideMon
type: architecture-spine
purpose: build-substrate
altitude: feature
paradigm: layered (api / core-logic / static-frontend)
scope: Oosterschelde tide + current monitoring web utility
status: draft
created: 2026-08-05
updated: 2026-08-05
binds: [CAP-1, CAP-2, CAP-3, CAP-4, CAP-5]
sources: [docs/SPEC.md, docs/prd.md]
companions: [docs/specs/spec-tidemon/spec-tidemon.md]
---

# Architecture Spine — TideMon

## Design Paradigm

**Layered.** Three cooperating layers, mapped to code:

- `api/` — fetch adapters (RWS/RWsOS) + tide core logic.
  - `api/flow.py` — current-speed client (RWsOS).
  - `api/rws.py` — tide/extremes client (DDAPI20) + `LOCATIONS` catalogue.
  - `api/tide_utils.py` — domain engine: extreme detection, dive-window math, status.
- `main.py` — FastAPI composition root; owns routing, chunking, orchestration.
- `static/` — client-side frontend; on the static Pages deploy it re-implements the tide engine in JS.

Dependency direction: `main.py` → `api/*`; `static/` (client) is independent of the backend and may call either RWS directly (Pages) or the backend (local preview).

## Invariants & Rules

### AD-1 — Source of truth for tide logic (OPEN — needs Kevin)
- **Binds:** all tide math (CAP-3, CAP-4, CAP-1 status)
- **Prevents:** silent drift between the Python engine and the JS mirror producing diverging safe/caution/danger answers.
- **Rule:** Until decided, any change to tide math MUST be mirrored in both `api/tide_utils.py` and `static/tide-utils.js`, and every change considered under this decision. Options on the table: (a) accept + document dual impl; (b) FastAPI canonical, JS becomes a pass-through; (c) shared-spec/codegen. **Decision belongs to Kevin.**

### AD-2 — Safe threshold is a shared invariant
- **Binds:** CAP-3, all window math
- **Prevents:** threshold inconsistency between Python and JS.
- **Rule:** 0.20 m/s (`CURRENT_THRESHOLD_MS`) is the single safe-current value; it must never diverge between engines and is a named domain constant.

### AD-3 — Stateless, live-fetch only
- **Binds:** all
- **Prevents:** adding a database or caching layer that would complicate the static-only deployment.
- **Rule:** All data is fetched live from RWS per request; no persistence.

### AD-4 — Fallback chain priority
- **Binds:** CAP-3, CAP-5
- **Prevents:** showing estimated/astronomical data as if it were measured.
- **Rule:** flow-data windows > sinusoidal estimates > astronomical; astronomical mode carries the "actual may vary" caveat.

## Consistency Conventions

| Concern | Convention |
| --- | --- |
| Naming | `fetch_*` for API clients; `calculate_*`/`find_*`/`get_*_status` for engine; `{location}/{station}` lowercase ids |
| Data & formats | ISO-8601 timestamps (RWS Amsterdam-zone); heights in cm; speeds in m/s; `threshold_ms`/`vmax_ms` naming |
| State & cross-cutting | no auth; JSON responses; async `httpx`; logging via module logger |

## Stack

| Name | Version |
| --- | --- |
| Python | 3.11 |
| FastAPI + uvicorn[standard] | unpinned (requirements.txt) |
| httpx | unpinned |
| Frontend | vanilla JS + Alpine.js + Chart.js (no build step) |
| Deploy | GitHub Pages (static/ only); local dev via `./run.sh` |

## Structural Seed

```text
tide-mon/
  main.py            # FastAPI app + routing/orchestration
  api/
    flow.py          # RWsOS current-speed client
    rws.py           # DDAPI20 tide client + LOCATIONS catalogue
    tide_utils.py    # domain engine (extremes, windows, status)
  static/
    index.html / dashboard.html / style.css
    app.js           # Alpine app + Chart.js render
    rws.js           # client fetch
    tide-utils.js    # JS mirror of tide_utils.py
  .github/workflows/deploy.yml   # Pages deploy
  docs/              # canonical BMAD artifacts (this spine, PRD, SPEC, context)
```

## Capability → Architecture Map

| Capability / Area | Lives in | Governed by |
| --- | --- | --- |
| CAP-1 Status | `api/tide_utils.py` + `static/tide-utils.js` | AD-1, AD-2 |
| CAP-2 Extremes | `api/rws.py` + `main.py` (chunking) | AD-3 |
| CAP-3 Windows | `api/tide_utils.py` | AD-2, AD-4 |
| CAP-4 Chart | `static/app.js` | AD-1 |
| CAP-5 Fallback | `main.py` + frontend copy | AD-4 |

## Deferred
- Backend deployment (hosting FastAPI for reals) — decide after AD-1; today only static is on Pages.
- PWA/offline and push notifications — feature milestone, not yet.
- Expanding the `LOCATIONS` catalogue — product milestone.
- Git LFS / repo-size remediation — infrastructure follow-up (blocker on large pushes).
