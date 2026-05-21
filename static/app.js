'use strict';

// ─── Formatting helpers ──────────────────────────────────────────────────────

const NL_TZ = 'Europe/Amsterdam';

function fmtTime(isoStr) {
  return new Date(isoStr).toLocaleTimeString('nl-NL', {
    hour: '2-digit', minute: '2-digit', timeZone: NL_TZ,
  });
}

function fmtDateTime(isoStr) {
  return new Date(isoStr).toLocaleString('nl-NL', {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', timeZone: NL_TZ,
  });
}

// ─── Tide info builder (pure computation — no fetch) ────────────────────────

/**
 * Build the tideInfo object consumed by the template, given a flow series and
 * pre-fetched astronomical extremes.
 *
 * Mirrors the logic of main.py /api/tide/info.
 *
 * @param {string} locationId
 * @param {Array<{time: string, value: number|null}>} flowSeries
 * @param {Array<{time: string, type: string, height_cm: number, source: string}>} extremes
 * @returns {object}  tideInfo
 */
function _buildTideInfoFromData(locationId, flowSeries, extremes) {
  const now = new Date();

  // ── 1. Dive windows from actual flow rate data ──────────────────────────
  const diveWindows = findDiveWindowsFromFlow(flowSeries);
  associateDiveWindows(diveWindows, extremes);

  // ── 2. Current dive-safety status ──────────────────────────────────────
  const status = getDiveStatus(diveWindows, extremes);

  // ── 3. Current flow speed (most recent value at or just before now) ─────
  let currentFlowMs = null;
  const cutoffMs = now.getTime() + 600_000;  // allow 10 min ahead
  for (let i = flowSeries.length - 1; i >= 0; i--) {
    const pt = flowSeries[i];
    if (pt.value != null && new Date(pt.time).getTime() <= cutoffMs) {
      currentFlowMs = pt.value;
      break;
    }
  }

  // ── 4. Peak flow speed (for sinusoidal estimates) ───────────────────────
  const flowValues = flowSeries.filter(p => p.value != null).map(p => p.value);
  const vmaxMs = flowValues.length ? Math.max(...flowValues) : 0.60;

  // ── 5. Flow-window map: extreme_time → window ────────────────────────────
  //       Flow-data windows take priority; gaps filled with sinusoidal estimates.
  const flowWindowMap = {};
  for (const w of diveWindows) {
    if (w.associated_extreme_time) flowWindowMap[w.associated_extreme_time] = w;
  }

  const estimated = calculateDivingWindows(extremes, vmaxMs);
  for (let i = 0; i < extremes.length; i++) {
    const e  = extremes[i];
    const ew = estimated[i];
    if (!flowWindowMap[e.time]) {
      flowWindowMap[e.time] = {
        window_start:            ew.window_start,
        window_end:              ew.window_end,
        duration_min:            Math.round(
          (new Date(ew.window_end) - new Date(ew.window_start)) / 60_000
        ),
        threshold_ms:            0.20,
        basis:                   'estimated',
        associated_extreme_time: e.time,
        associated_extreme_type: e.type,
        associated_height_cm:    e.height_cm ?? null,
      };
    }
  }

  // ── 6. Unified upcoming events (extremes ≥ now − 2 h, each with window) ─
  const cutoff = new Date(now.getTime() - 2 * 3_600_000);
  const upcoming = [];
  for (const e of extremes) {
    if (new Date(e.time) < cutoff) continue;
    const w = flowWindowMap[e.time] ?? null;
    upcoming.push({
      time:         e.time,
      type:         e.type,
      height_cm:    e.height_cm ?? null,
      source:       e.source ?? 'astronomisch',
      window_start: w?.window_start ?? null,
      window_end:   w?.window_end   ?? null,
      duration_min: w?.duration_min ?? null,
      basis:        w?.basis        ?? null,
    });
  }

  return {
    location:        locationId,
    tide_station:    RWS.TIDE_STATION,
    extremes,
    dive_windows:    diveWindows,
    status,
    current_flow_ms: currentFlowMs,
    vmax_ms:         vmaxMs,
    upcoming,
  };
}

// ─── Chart singleton ────────────────────────────────────────────────────────

let _flowChart = null;

/**
 * Build (or rebuild) the flow-speed chart.
 *
 * @param {Array}  series    - [{time, value}] flow speed data
 * @param {Object} tideInfo  - optional tideInfo object
 */
function buildOrUpdateFlowChart(series, tideInfo = null) {
  const canvas = document.getElementById('flowChart');
  if (!canvas) return;

  const data = series
    .filter(p => p.value !== null && p.value !== undefined)
    .map(p => ({ x: new Date(p.time), y: p.value }));

  if (data.length === 0) {
    if (_flowChart) { _flowChart.destroy(); _flowChart = null; }
    return;
  }

  const extremes    = tideInfo?.extremes    || [];
  const diveWindows = tideInfo?.dive_windows || [];

  // ── Initial x-axis window: 1 h back → 36 h ahead ────────────────────────
  const H         = 3_600_000;
  const nowMs     = Date.now();
  const dataStart = data[0].x.getTime();
  const dataEnd   = data[data.length - 1].x.getTime();
  const xMin      = Math.max(dataStart, nowMs - H);
  const xMax      = Math.min(dataEnd,   nowMs + 36 * H);

  // ── Plugin: "Nu" vertical line ───────────────────────────────────────────
  const nowPlugin = {
    id: 'nowLine',
    afterDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      if (!chartArea) return;
      const nowPx = scales.x.getPixelForValue(Date.now());
      if (nowPx < chartArea.left || nowPx > chartArea.right) return;
      ctx.save();
      ctx.strokeStyle = 'rgba(251,191,36,0.75)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.beginPath();
      ctx.moveTo(nowPx, chartArea.top);
      ctx.lineTo(nowPx, chartArea.bottom);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(251,191,36,0.85)';
      ctx.font = '10px monospace';
      ctx.fillText('Nu', nowPx + 4, chartArea.top + 12);
      ctx.restore();
    },
  };

  // ── Plugin: safe dive-window shading (green bands) ──────────────────────
  const diveWindowPlugin = {
    id: 'diveWindows',
    beforeDatasetsDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      if (!chartArea || !diveWindows.length) return;
      ctx.save();
      ctx.fillStyle = 'rgba(34,197,94,0.13)';
      for (const w of diveWindows) {
        const x1 = scales.x.getPixelForValue(new Date(w.window_start));
        const x2 = scales.x.getPixelForValue(new Date(w.window_end));
        if (x2 < chartArea.left || x1 > chartArea.right) continue;
        const cx1 = Math.max(x1, chartArea.left);
        const cx2 = Math.min(x2, chartArea.right);
        ctx.fillRect(cx1, chartArea.top, cx2 - cx1, chartArea.bottom - chartArea.top);
      }
      ctx.restore();
    },
  };

  // ── Plugin: HW/LW vertical marker lines ─────────────────────────────────
  const hwlwPlugin = {
    id: 'hwlwMarkers',
    afterDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      if (!chartArea || !extremes.length) return;
      ctx.save();
      for (const e of extremes) {
        const x = scales.x.getPixelForValue(new Date(e.time));
        if (x < chartArea.left || x > chartArea.right) continue;
        const isHW = e.type === 'hoogwater';
        ctx.strokeStyle = isHW
          ? 'rgba(96,165,250,0.55)'
          : 'rgba(251,191,36,0.55)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = isHW ? 'rgba(96,165,250,0.9)' : 'rgba(251,191,36,0.9)';
        ctx.font = 'bold 9px monospace';
        ctx.textAlign = 'center';
        ctx.fillText(isHW ? 'HW' : 'LW', x, chartArea.top + 10);
        ctx.textAlign = 'left';
      }
      ctx.restore();
    },
  };

  // ── Plugin: 0.20 m/s threshold horizontal line ───────────────────────────
  const thresholdPlugin = {
    id: 'thresholdLine',
    afterDraw(chart) {
      const { ctx, chartArea, scales } = chart;
      if (!chartArea) return;
      const yPx = scales.y.getPixelForValue(0.20);
      if (yPx < chartArea.top || yPx > chartArea.bottom) return;
      ctx.save();
      ctx.strokeStyle = 'rgba(239,68,68,0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(chartArea.left, yPx);
      ctx.lineTo(chartArea.right, yPx);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(239,68,68,0.75)';
      ctx.font = '9px monospace';
      ctx.fillText('0.20 m/s', chartArea.left + 4, yPx - 3);
      ctx.restore();
    },
  };

  const config = {
    type: 'line',
    data: {
      datasets: [
        {
          label: 'Stroomsnelheid (m/s)',
          data,
          borderColor: 'rgb(56,189,248)',
          backgroundColor: 'rgba(56,189,248,0.07)',
          borderWidth: 2,
          pointRadius: 0,
          fill: true,
          tension: 0.3,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { display: false },
        tooltip: {
          backgroundColor: 'rgba(7,89,133,0.95)',
          titleColor: '#bae6fd',
          bodyColor: '#e0f2fe',
          callbacks: {
            title: items => fmtDateTime(new Date(items[0].parsed.x).toISOString()),
            label: item => ` ${item.parsed.y.toFixed(2)} m/s`,
          },
        },
        zoom: {
          pan:  { enabled: true, mode: 'x' },
          zoom: {
            wheel: { enabled: true },
            pinch: { enabled: true },
            mode: 'x',
          },
          limits: {
            x: { min: dataStart, max: dataEnd, minRange: 2 * H },
          },
        },
      },
      scales: {
        x: {
          type: 'time',
          min: xMin,
          max: xMax,
          time: { displayFormats: { hour: 'HH:mm', day: 'dd MMM' } },
          ticks: { color: 'rgb(100,116,139)', maxTicksLimit: 10, font: { size: 10 } },
          grid: { color: 'rgba(30,58,138,0.25)' },
        },
        y: {
          min: 0,
          ticks: {
            color: 'rgb(100,116,139)',
            callback: v => v.toFixed(2) + ' m/s',
            font: { size: 10 },
            maxTicksLimit: 7,
          },
          grid: { color: 'rgba(30,58,138,0.25)' },
          title: {
            display: true, text: 'm/s',
            color: 'rgb(100,116,139)', font: { size: 10 },
          },
        },
      },
    },
    plugins: [diveWindowPlugin, nowPlugin, hwlwPlugin, thresholdPlugin],
  };

  if (_flowChart) { _flowChart.destroy(); _flowChart = null; }
  _flowChart = new Chart(canvas, config);
}

// ─── Alpine.js component ────────────────────────────────────────────────────

function flowApp() {
  return {
    // ── state ────────────────────────────────────────────────────────
    locations: [],
    selectedLocation: null,
    search: '',
    sidebarOpen: false,

    loadingLocations: false,
    loadingChart: false,
    loadingTide: false,
    error: null,
    series: [],
    tideInfo: null,

    clockTime: '',
    clockDate: '',
    _clockInterval: null,

    // ── computed ──────────────────────────────────────────────────────
    get filteredLocations() {
      const q = this.search.trim().toLowerCase();
      if (!q) return this.locations;
      return this.locations.filter(l =>
        l.name.toLowerCase().includes(q) || l.id.toLowerCase().includes(q)
      );
    },

    get selectedName() {
      const loc = this.locations.find(l => l.id === this.selectedLocation);
      return loc ? loc.name : '';
    },

    get seriesEnd() {
      if (!this.series.length) return '';
      const last = this.series[this.series.length - 1];
      if (!last) return '';
      return fmtDateTime(last.time);
    },

    get diveStatus() {
      return this.tideInfo?.status || null;
    },

    get statusLabel() {
      const s = this.diveStatus?.status;
      if (s === 'safe')    return 'Veilig';
      if (s === 'caution') return 'Let op';
      return 'Niet veilig';
    },

    get statusColor() {
      const s = this.diveStatus?.status;
      if (s === 'safe')    return 'bg-green-600/20 border-green-500/40 text-green-300';
      if (s === 'caution') return 'bg-amber-600/20 border-amber-500/40 text-amber-300';
      return                      'bg-red-700/20   border-red-600/40   text-red-300';
    },

    get statusDot() {
      const s = this.diveStatus?.status;
      if (s === 'safe')    return 'bg-green-400';
      if (s === 'caution') return 'bg-amber-400';
      return                      'bg-red-500';
    },

    get statusTextColor() {
      const s = this.diveStatus?.status;
      if (s === 'safe')    return 'text-green-400';
      if (s === 'caution') return 'text-amber-400';
      return                      'text-red-400';
    },

    get nowFlowStr() {
      const f = this.tideInfo?.current_flow_ms;
      if (f === null || f === undefined) return null;
      return f.toFixed(2);
    },

    get upcomingEvents() {
      if (!this.tideInfo?.upcoming) return [];
      const now = Date.now();
      return this.tideInfo.upcoming
        .filter(e => {
          if (e.window_end) return new Date(e.window_end).getTime() > now;
          return new Date(e.time).getTime() > now - 3_600_000;
        })
        .slice(0, 12);
    },

    // ── formatting helpers (called from template) ─────────────────────
    fmtTime,
    fmtDateTime,

    fmtExtremeClass(type) {
      return type === 'hoogwater'
        ? 'text-blue-400 font-bold'
        : 'text-amber-400 font-bold';
    },

    fmtHeight(cm) {
      if (cm === null || cm === undefined) return '—';
      const sign = cm >= 0 ? '+' : '';
      return `${sign}${Math.round(cm)} cm`;
    },

    fmtBasis(basis) {
      return basis === 'estimated' ? '~' : '';
    },

    // ── lifecycle ────────────────────────────────────────────────────
    async init() {
      this.startClock();
      await this.loadLocations();
      const params = new URLSearchParams(window.location.search);
      const locId = params.get('location');
      if (locId) await this.selectLocation(locId);
    },

    startClock() {
      const tick = () => {
        const now = new Date();
        this.clockTime = now.toLocaleTimeString('nl-NL', {
          hour: '2-digit', minute: '2-digit', second: '2-digit',
        });
        this.clockDate = now.toLocaleDateString('nl-NL', {
          weekday: 'long', day: 'numeric', month: 'long',
        });
      };
      tick();
      this._clockInterval = setInterval(tick, 1000);
    },

    // ── data fetching ────────────────────────────────────────────────

    async loadLocations() {
      this.loadingLocations = true;
      try {
        this.locations = await RWS.fetchLocations();
      } catch (e) {
        this.error = `Locaties laden mislukt: ${e.message}`;
      } finally {
        this.loadingLocations = false;
      }
    },

    async selectLocation(id) {
      this.selectedLocation = id;
      this.error  = null;
      this.loadingChart = true;
      this.loadingTide  = true;
      this.series   = [];
      this.tideInfo = null;

      const now      = new Date();
      const flowStart = new Date(now.getTime() - 30 * 60_000);      // 30 min ago
      const flowEnd   = new Date(now.getTime() + 7 * 86_400_000);   // 7 days ahead
      const extStart  = new Date(now.getTime() - 6 * 3_600_000);    // 6 h ago
      const extEnd    = new Date(now.getTime() + 5 * 86_400_000);   // 5 days ahead

      // Fetch flow series and tide extremes in parallel
      const [flowResult, extremesResult] = await Promise.allSettled([
        RWS.fetchFlowSeries(id, flowStart, flowEnd),
        RWS.fetchTideExtremes(RWS.TIDE_STATION, extStart, extEnd),
      ]);

      // Handle flow data
      if (flowResult.status === 'fulfilled') {
        this.series = flowResult.value;
      } else {
        this.error = `Stroomdata laden mislukt: ${flowResult.reason?.message}`;
      }
      this.loadingChart = false;

      // Build tideInfo locally (non-fatal if extremes failed)
      try {
        const extremes = extremesResult.status === 'fulfilled'
          ? extremesResult.value
          : [];
        this.tideInfo = _buildTideInfoFromData(id, this.series, extremes);
      } catch (e) {
        console.warn('Tide info build failed:', e);
      } finally {
        this.loadingTide = false;
      }

      // Render chart
      this.$nextTick(() => {
        buildOrUpdateFlowChart(this.series, this.tideInfo);
      });
    },
  };
}
