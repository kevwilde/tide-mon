'use strict';

// ─── RWS Data Client (browser, no backend required) ────────────────────────
// Fetches directly from rwsos.rws.nl — CORS: Access-Control-Allow-Origin: *
//
//  RWS.fetchLocations()                   → [{id, name, lat, lon}]
//  RWS.fetchFlowSeries(loc, start, end)   → [{time, value}]
//  RWS.fetchTideExtremes(loc, start, end) → [{time, type, height_cm, source}]
//
// Depends on tide-utils.js (must be loaded first — provides detectExtremes).

const RWS = (() => {
  const BASE           = 'https://rwsos.rws.nl/wb-api/dd/2.0';
  const FLOW_OBS_TYPE  = 'SG_SOF_6.1.ms';  // Scaldis-Oost stroomsnelheid, m/s
  const TIDE_OBS_TYPE  = 'WT';             // Waterhoogte, cm NAP
  const TIDE_SOURCE_ID = 'S_4';            // astronomisch bron
  const TIDE_STATION   = 'STAV';           // Stavenisse tide gauge
  const CHUNK_MS       = 90 * 86_400_000;  // 90-day fetch window

  // ── Formatting ───────────────────────────────────────────────────────────

  /** UTC ISO string without milliseconds, e.g. "2026-05-21T10:00:00Z" */
  function _isoZ(date) {
    return date.toISOString().slice(0, 19) + 'Z';
  }

  // ── Low-level GET ────────────────────────────────────────────────────────

  async function _get(params) {
    const url = new URL(`${BASE}/timeseries`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    const resp = await fetch(url.toString());
    if (!resp.ok) throw new Error(`HTTP ${resp.status} – ${url}`);
    return resp.json();
  }

  // ── Locations ─────────────────────────────────────────────────────────────

  /**
   * Return all locations that have Scaldis-Oost current-speed data.
   * @returns {Promise<Array<{id: string, name: string, lat: number, lon: number}>>}
   */
  async function fetchLocations() {
    const data = await _get({ observationTypeId: FLOW_OBS_TYPE });
    const seen = new Set();
    const out  = [];
    for (const r of data.results ?? []) {
      const props = r.location?.properties ?? {};
      const geom  = r.location?.geometry   ?? {};
      const id    = props.locationId ?? '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      const [lon, lat] = geom.coordinates ?? [null, null];
      out.push({ id, name: props.locationName ?? id, lat, lon });
    }
    out.sort((a, b) => a.name.localeCompare(b.name, 'nl'));
    return out;
  }

  // ── Flow series ───────────────────────────────────────────────────────────

  /**
   * Return Scaldis-Oost current-speed time-series for a flow location.
   * @param {string} locationCode
   * @param {Date}   start
   * @param {Date}   end
   * @returns {Promise<Array<{time: string, value: number|null}>>}
   */
  async function fetchFlowSeries(locationCode, start, end) {
    const data = await _get({
      locationCode,
      observationTypeId: FLOW_OBS_TYPE,
      startTime: _isoZ(start),
      endTime:   _isoZ(end),
    });
    const events = [];
    for (const r of data.results ?? []) {
      for (const ev of r.events ?? []) {
        events.push({ time: ev.timeStamp, value: ev.value ?? null });
      }
    }
    // Drop trailing nulls (beyond model horizon)
    while (events.length && events[events.length - 1].value === null) events.pop();
    events.sort((a, b) => a.time.localeCompare(b.time));
    return events;
  }

  // ── Tide series (raw chunks) ──────────────────────────────────────────────

  /**
   * Fetch one 90-day chunk of astronomical water-height series.
   * Filters to source S_4 (astronomisch) only.
   * @returns {Promise<Array<{time: string, height_cm: number}>>}
   */
  async function _fetchTideChunk(locationCode, start, end) {
    const data = await _get({
      locationCode,
      observationTypeId: TIDE_OBS_TYPE,
      startTime: _isoZ(start),
      endTime:   _isoZ(end),
    });
    const events = [];
    for (const r of data.results ?? []) {
      if (r.source?.id !== TIDE_SOURCE_ID) continue;  // astronomical only
      for (const ev of r.events ?? []) {
        if (ev.value != null) {
          events.push({ time: ev.timeStamp, height_cm: ev.value });
        }
      }
    }
    return events;
  }

  // ── Tide extremes ─────────────────────────────────────────────────────────

  /**
   * Fetch astronomical HW/LW extremes.
   *
   * Strategy:
   *   1. Determine 90-day chunk boundaries across [start, end].
   *   2. Fetch all chunks in parallel (rwsos has open CORS, no aggressive rate-limit).
   *   3. Merge, deduplicate, sort.
   *   4. Run detectExtremes() once on the full merged series to avoid
   *      boundary-miss issues.
   *
   * @param {string} [locationCode=TIDE_STATION]
   * @param {Date}   [start]  defaults to now − 1 h
   * @param {Date}   [end]    defaults to now + 365 d
   * @returns {Promise<Array<{time: string, type: string, height_cm: number, source: string}>>}
   */
  async function fetchTideExtremes(locationCode, start, end) {
    const now    = new Date();
    locationCode = locationCode ?? TIDE_STATION;
    start        = start ?? new Date(now.getTime() - 3_600_000);
    end          = end   ?? new Date(now.getTime() + 365 * 86_400_000);

    // Build chunk boundaries
    const chunkRanges = [];
    let cs = new Date(start);
    while (cs < end) {
      const ce = new Date(Math.min(cs.getTime() + CHUNK_MS, end.getTime()));
      chunkRanges.push([new Date(cs), ce]);
      cs = ce;
    }

    // Fetch all chunks in parallel
    const chunkArrays = await Promise.all(
      chunkRanges.map(([s, e]) => _fetchTideChunk(locationCode, s, e))
    );
    const allEvents = chunkArrays.flat();

    // Deduplicate and sort
    const seen   = new Set();
    const unique = allEvents.filter(ev => {
      if (seen.has(ev.time)) return false;
      seen.add(ev.time);
      return true;
    });
    unique.sort((a, b) => a.time.localeCompare(b.time));

    // Detect HW/LW on the full merged series (avoids boundary-miss issues)
    const extremes = detectExtremes(unique);
    for (const e of extremes) e.source = 'astronomisch';
    return extremes;
  }

  // ── Public API ────────────────────────────────────────────────────────────

  return {
    TIDE_STATION,
    fetchLocations,
    fetchFlowSeries,
    fetchTideExtremes,
  };
})();
