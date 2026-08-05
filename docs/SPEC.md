---
id: SPEC-tidemon
companions: [docs/specs/spec-tidemon/spec-tidemon.md]
sources: [docs/prd.md, objective.md, main.py, api/tide_utils.py, api/flow.py, api/rws.py]
---

> **Canonical contract.** This SPEC and the files in `companions:` are the complete, preservation-validated contract for what to build, test, and validate. Source documents listed in frontmatter are for traceability — consult them only if you need narrative rationale or prose color this contract intentionally omits.

# TideMon — Oosterschelde Diving-Tide Monitor

## Why

A **pain to solve**: recreational scuba divers in the Oosterschelde (NL) need to time water entry to tidal slack water, because current is unsafe outside the ~≤0.20 m/s window around each HW/LW turn. The backdrop: real, field-ready, RWS-sourced tide/current data exists but is not packaged into a simple mobile-first "is it safe to dive now?" tool, and any forecast must degrade gracefully beyond the RWS horizon.

## Capabilities

- **CAP-1 — Select a dive spot and get live safety status**
  - **intent:** A diver can choose an Oosterschelde dive spot and read a live safe/caution/danger verdict for the current moment.
  - **success:** `GET /api/tide/info?location=<id>` returns `status.status` ∈ {safe, caution, danger} consistent with the flow-data/estimate engine.

- **CAP-2 — Report HW/LW extremes**
  - **intent:** A diver can see upcoming Hoogwater/Laagwater times for a station, sourced from RWS astronomical data.
  - **success:** `GET /api/tide/extremes?station=&days=` returns a time-sorted, deduped extreme list with type, height_cm, and source.

- **CAP-3 — Compute safe diving windows**
  - **intent:** A diver can see the contiguous interval around each turn where current stays ≤ 0.20 m/s.
  - **success:** `GET /api/tide/info` returns `dive_windows`, each with a `basis` of `flow_data` (real current series) or `estimated` (sinusoidal model) and a duration in minutes.

- **CAP-4 — Render flow chart with markers**
  - **intent:** A diver can visually read the current-speed series with HW/LW markers, a "now" line, safe-window bands, and the 0.20 m/s threshold.
  - **success:** The static frontend renders the Chart.js chart client-side.

- **CAP-5 — Graceful astronomical fallback**
  - **intent:** When flow data is absent/expired or a date is outside the forecast window, a diver still gets HW/LW times from astronomical prediction with a clear caveat.
  - **success:** The UI surfaces *"Actual conditions may vary due to wind/weather."* when in astronomical-fallback mode.

## Constraints

- **Static GitHub Pages deployment must keep working** — it serves `static/` only, with no Python backend, so the JS client must be able to build the picture itself (this is why the tide logic is mirrored in JS).
- **Safe-current threshold is fixed at 0.20 m/s**, and this value must stay consistent across the Python engine and the JS mirror.
- **External RWS APIs** (`rwsos.rws.nl`, `ddapi20-waterwebservices.rijkswaterstaat.nl`) are the only data sources; no paid tier, no database/persistence.
- **Timezone**: RWS returns Amsterdam-zone strings; the code must treat them as such and never assume UTC.

## Non-goals

- Multi-user accounts, auth, social features.
- Regions other than the Oosterschelde.
- Push notifications and official offline/PWA (deferred to a later milestone).

## Success signal

A diver picks a spot on mobile and, within a few seconds, gets a trustworthy safe/caution/danger answer plus the next HW/LW and its safe window; when the app runs past RWS's forecast horizon it still answers from astronomical data while clearly labeling the uncertainty. The full answer chain also passes an automated test suite (see epic-01) covering the window math and the extreme-fetch fallbacks.

## Assumptions

- Safe threshold 0.20 m/s and nominal half-period 372.6 min (M2 ≈ 12.42 h) are correct for Oosterschelde diving and match existing `LOCATIONS` spot offsets/vmax.

## Open Questions

- Is the FastAPI backend the real product, the static client-side app, or both? (governs AD-1)
- Keep the JS mirror of the tide logic, or consolidate to one source of truth?
- Priority of development vs. hardening (tests/CI) first?
