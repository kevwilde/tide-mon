---
title: TideMon — Oosterschelde Diving-Tide Monitor
created: 2026-08-05
updated: 2026-08-05
---

# PRD: TideMon
*Oosterschelde (NL) tide + current monitor for scuba divers.*

## 0. Document Purpose
This PRD is the product source of truth for TideMon. It serves Kevin (PM + sole stakeholder), Hermes (the dev team), and every downstream workflow in this repo (`SPEC.md`, `ARCHITECTURE-SPINE.md`, `epics/`). It is grounded in an existing working PoC (v3.0.0 at `github.com/kevwilde/tide-mon`); it documents the *product*, not a rebuild. Vocabulary is defined in §3 Glossary and used verbatim throughout.

## 1. Vision
TideMon tells scuba divers, out in the field on a phone, **exactly when tidal current is safe to enter the water** at Oosterschelde dive spots. Tidal current in the Oosterschelde is driven by the semi-diurnal M2 tide: **Hoogwater (HW)** and **Laagwater (LW)** alternate roughly every ~6.2 hours, and current is near-zero at each turning point (slack water) before building toward a mid-tide peak. Divers time their entries to slack water.

TideMon pulls **real current-speed and tide data from Rijkswaterstaat (RWS)** and computes, per chosen dive spot, the *safe diving window* around each turn — the interval where current stays ≤ 0.20 m/s — plus a live **safe / caution / danger** status so a diver knows at a glance whether it's safe to get in the water now. It degrades gracefully to astronomical predictions beyond the forecast horizon.

## 2. Target User

### 2.1 Jobs To Be Done
- "When I arrive at the shore, tell me if I can safely get in the water right now." (functional)
- "Plan the day's dives around the slack turns." (functional, planning)
- "Have it work on my phone without fiddling — I'm in a wet/dirty environment." (contextual)

### 2.3 Key User Journeys
- **UJ-1. Jan checks a spot before getting dressed.**
  Jan, a recreational diver, parks at Yerseke, opens TideMon on his phone, and picks a spot. The app shows a live status light (safe/caution/danger), the next HW/LW and its safe window. **Edge case:** spot is beyond RWS forecast horizon → the app switches to Astronomical fallback and displays *"Actual conditions may vary."*

- **UJ-2. Marie plans tomorrow's dives at home.**
  Marie opens the dashboard and scans the upcoming HW/LW list with windows for the next few days from astronomical data.

## 3. Glossary
- **Hoogwater (HW)** — high-water turning point; one of the two slack moments per tidal cycle.
- **Laagwater (LW)** — low-water turning point; the other slack moment.
- **Slack (slack water)** — the period of near-zero current around a turning point.
- **Safe diving window** — contiguous time interval where current ≤ **0.20 m/s** threshold; derived from real flow data or estimated.
- **Extreme** — a detected HW/LW event (time, type, height_cm, source).
- **Dive spot** — a named Oosterschelde location with its own tide propagation offset and peak current.
- **Station / gauge** — an RWS tide-gauge catalogue entry (e.g. Yerseke, Stavenisse).
- **Current speed** — stream velocity in m/s from RWS RWsOS (`SG_SOF_6.1.ms`).
- **Flow data** — real observed/forecast current-speed series.
- **Astronomical** — prediction source for HW/LW beyond the flow-data forecast horizon.

## 4. Features

### 4.1 Spot selection and live status
**Description:** User picks a dive spot; the app resolves the nearest tide gauge, fetches data, and shows a live **safe/caution/danger** status. Realizes UJ-1.

**Functional Requirements:**

#### FR-1: Select a dive spot
The diver can select from a list of Oosterschelde dive spots and see a tide/current view for it. Realizes UJ-1, UJ-2.
**Consequences (testable):**
- A spot selector is available; selecting a spot updates the view.

#### FR-2: Show live safety status
The system computes and displays a live status: **safe** (inside a slack window), **caution** (window opens within 30 min), or **danger** (otherwise). Realizes UJ-1.
**Consequences (testable):**
- Status reflects `get_dive_status` semantics in `api/tide_utils.py`.

### 4.2 HW/LW extremes and safe windows
**Description:** Displays upcoming Hoogwater/Laagwater times and each turn's safe diving window. Realizes UJ-1, UJ-2.

**Functional Requirements:**

#### FR-3: Report HW/LW extremes
The system returns astronomical HW/LW extremes for a station (up to 400 days, chunked 90-day fetches, deduped). Realizes UJ-2.
**Consequences (testable):**
- `GET /api/tide/extremes?station=&days=` returns a sorted, deduped extreme list.

#### FR-4: Compute safe diving windows
The system derives a safe window per turn — from real flow data where available, else sinusoidal estimate. Realizes UJ-1, UJ-2.
**Consequences (testable):**
- `GET /api/tide/info?location=` returns `dive_windows` with `basis` of `flow_data` or `estimated`.

### 4.3 Flow chart and timeline
**Description:** Visualizes current-speed series with HW/LW markers, a "now" line, green window bands, and the 0.20 threshold line. Realizes UJ-1.

**Functional Requirements:**

#### FR-5: Render flow chart
The frontend renders a Chart.js chart of current speed with dive-window markers.

### 4.4 Graceful fallback
**Description:** Beyond the forecast horizon or on fetch failure, degrade to astronomical predictions with a user-facing warning. Realizes UJ-1 edge case.

**Functional Requirements:**

#### FR-6: Astronomical fallback
When flow data is absent/expired, the system falls back to **Astronomical** data and shows *"Actual conditions may vary due to wind/weather."*

## 5. Non-Goals (Explicit)
- Multi-user accounts, auth, and social features.
- Non-Oosterschelde regions.
- Push notifications (deferred).
- Official offline/PWA support (deferred).

## 6. MVP Scope

### 6.1 In Scope
- Live status + spot selector + HW/LW + safe windows + flow chart + astronomical fallback (the working PoC core).

### 6.2 Out of Scope for MVP
- Tests/CI — **not** a product feature but the immediate engineering priority ([see ephemeral work item]). Deferred to v2: PWA/offline, push notifications, expanding the `LOCATIONS` catalogue.

## 7. Success Metrics
- **SM-1**: A diver can, from spot selection, get a reliable safe/caution/danger answer within ~5s of load. Validates FR-1, FR-2.
- **SM-2 (hobby)**: Kevin uses it for actual dives and doesn't abandon it after a month.

## 8. Open Questions
1. Is the **FastAPI backend** the real product, the **static client-side app**, or both? (drives AD-1)
2. Do we keep the **JS mirror** of the tide logic, or consolidate to one source of truth?
3. Priority: development vs. hardening (tests/CI) first?

## 9. Assumptions Index
- Assumed the safe threshold stays 0.20 m/s (confirmed in code).
- Assumed static GitHub Pages deployment must keep working (drives the JS mirror).
- Assumed Netherlands/EU timezone awareness matters (RWS returns Amsterdam-zone strings).
