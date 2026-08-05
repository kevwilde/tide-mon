---
type: reference
title: RWS data sources
description: The two Rijkswaterstaat APIs TideMon integrates with and their roles
tags: [integrations, rws, data]
verified: 2026-08-05
sources: [api/flow.py, api/rws.py, main.py]
---

Two public RWS APIs, used for two complementary jobs:

1. **RWsOS current-speed** (`api/flow.py`) — `https://rwsos.rws.nl/wb-api/dd/2.0/timeseries`, observation type `SG_SOF_6.1.ms` (stream speed m/s). Per-location timeseries, ~3-day model horizon. `fetch_flow_locations()`, `fetch_flow_timeseries()`. Source of **real flow data** (dive windows where current ≤ threshold).

2. **DDAPI20 / WaterWebservices** (`api/rws.py`) — `https://ddapi20-waterwebservices.rijkswaterstaat.nl`.
   - `GETETBRKD2` grouping → HW/LW times + heights (`mux type` + cm).
   - `WATHTE` ProcesType → 10-min water-height series with `meting`/`verwachting`/`astronomisch`.
   - `fetch_tide_extremes()` prefers direct extremes, falls back to peak-detection from the series.
   - `LOCATIONS` catalogue: gauge stations (**Yerseke**, **Stavenisse**), each with a dive-spot list, per-spot `spot_offsets` (propagation delay, min) and `spot_vmax` (peak m/s).

External schema can change silently → isolate fetches behind tested adapters (no tests yet → epic-01).
