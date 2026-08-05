---
stepsCompleted: []
inputDocuments: [docs/SPEC.md, docs/ARCHITECTURE-SPINE.md, docs/prd.md]
---

# TideMon — Epic Breakdown

## Overview

Breakdown of TideMon's work into implementable epics and stories, derived from `docs/SPEC.md` (capabilities), `docs/ARCHITECTURE-SPINE.md` (decisions), and `docs/prd.md`. This is an **established working PoC**; the product core (CAP-1..5) already exists in code. These epics formalize verification, resolve the open architecture decision, and staff the next features.

## Epic 1: Verification baseline (tests + CI)

The PoC has **no automated tests**. This epic builds the regression net that every later change needs — highest value, lowest risk.

### Story 1.1: Unit-test the tide engine
As a maintainer,
I want tests for `api/tide_utils.py`,
So that the timezone/float-heavy window math is protected from regression.

**Acceptance Criteria:**
- **Given** a normal HW/LW extreme series, **When** `calculate_diving_windows` runs, **Then** it returns a valid window per extreme with start/end/duration/threshold.
- **Given** an ebb/flood asymmetric series, **Then** before/after half-periods differ and match the asymmetric model.
- **Given** `threshold ≥ vmax`, **Then** the window is marked `always_safe`.
- **Given** a flow series crossing the threshold, **Then** `find_dive_windows_from_flow` returns linearly-interpolated start/end.
- **Given** a time inside/outside/approaching a window, **Then** `get_dive_status` returns safe/caution/danger respectively.

### Story 1.2: Unit-test RWS fetch fallbacks (mocked)
As a maintainer,
I want mocked-`httpx` tests for `api/rws.py`,
So that the direct-extremes → series-peak-detection fallback and the 90-day chunking are verified without live network.

**Acceptance Criteria:**
- **Given** mocked valid HTTP responses, **Then** `fetch_tide_extremes` returns parsed extremes.
- **Given** a mocked empty/failed direct request, **Then** it falls back to peak-detection correctly.
- **Given** a `days>90` request, **Then** `main.py` fetches in 90-day chunks and dedupes.

### Story 1.3: CI runs tests on push
As a maintainer,
I want a GitHub Actions job that installs deps and runs pytest on push,
So that regressions are caught automatically.

**Acceptance Criteria:**
- **Given** a push to master/main, **Then** CI installs deps (`requirements.txt` + dev) and runs the full pytest suite.
- **Then** the workflow reports pass/fail as a status check.

## Epic 2: Resolve the source-of-truth decision (AD-1)

The same tide logic lives in Python and JS. Requires a Kevin decision on the direction — no build until chosen.

### Story 2.1: Decide dual-implementation direction
As the PM (Kevin),
I want to choose among (a) accept+document dual impl, (b) backend canonical + JS pass-through, (c) shared-spec/codegen,
So that the maintenance risk is resolved consciously.

**Acceptance Criteria:**
- **Given** the three options with cost/benefit, **When** Kevin decides, **Then** the choice is recorded in `ARCHITECTURE-SPINE.md` AD-1 (status → final).

## Epic 3: Feature development (next product milestone)

Once Epics 1–2 land. Candidate backlog (from PRD), staffed at its gate.

### Story 3.1: Astronomical fallback UX hardening
As a diver,
I want a clear "Astronomical – actual conditions may vary" experience past the forecast horizon,
So that I trust the data source and don't misread estimates as measured.

**Acceptance Criteria:**
- **Given** a date beyond the RWS forecast window, **Then** the UI shows astronomical data with the caveat banner.
- **Then** the data source is labeled visibly.

### Story 3.2: PWA / offline (field use)
As a diver,
I want the app to work offline / as an installed PWA,
So that it functions with poor mobile connectivity at the shore.

**Acceptance Criteria:**
- **Given** the site loaded once, **Then** it is installable and serves a cached shell offline.
- (Depends on AD-1: an offline client needs the tide engine reachable client-side.)

## Epic 4: Deploy the FastAPI backend
*Conditional on AD-1 → direction (b).* Today only `static/` is hosted on Pages. If the backend becomes canonical, stand it up for real.

### Story 4.1: Host the FastAPI backend
As a maintainer,
I want the FastAPI backend deployed with HTTPS,
So that the client can call one canonical source of truth.

**Acceptance Criteria:**
- **Given** the backend is deployed, **Then** `/api/tide/info` is reachable over HTTPS.
- **Then** the static client can point at it (pass-through instead of JS mirror).

## Notes / placeholders
- **Git LFS / repo-size**: a large-asset push previously hit the GitHub size limit. Blocking follow-up, tracked in `docs/deployment.md`; should be resolved before large pushes (Epic 3+).
- Effort: Epic 1 = S (one focused session); Epic 2 = S (decision); Epic 3/4 = M-sized, staffed at gate.
