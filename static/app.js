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

function fmtDayTime(isoStr) {
  return new Date(isoStr).toLocaleString('nl-NL', {
    weekday: 'short', day: 'numeric', month: 'short',
    hour: '2-digit', minute: '2-digit', timeZone: NL_TZ,
  });
}

// ─── Chart singleton ────────────────────────────────────────────────────────

let _flowChart = null;

/**
 * Build (or rebuild) the flow-speed chart.
 *
 * @param {Array}  series    - [{time, value}] flow speed data
 * @param {Object} tideInfo  - optional /api/tide/info response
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
  const H          = 3_600_000;
  const nowMs      = Date.now();
  const dataStart  = data[0].x.getTime();
  const dataEnd    = data[data.length - 1].x.getTime();
  const xMin       = Math.max(dataStart, nowMs - H);
  const xMax       = Math.min(dataEnd,   nowMs + 36 * H);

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
        // Vertical dashed line
        ctx.strokeStyle = isHW
          ? 'rgba(96,165,250,0.55)'   // blue-400 for HW
          : 'rgba(251,191,36,0.55)';  // amber-400 for LW
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 4]);
        ctx.beginPath();
        ctx.moveTo(x, chartArea.top);
        ctx.lineTo(x, chartArea.bottom);
        ctx.stroke();
        ctx.setLineDash([]);
        // Label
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
          pan: {
            enabled: true,
            mode: 'x',
          },
          zoom: {
            wheel: { enabled: true },
            pinch: { enabled: true },
            mode: 'x',
          },
          limits: {
            x: {
              min: dataStart,
              max: dataEnd,
              minRange: 2 * H,   // can't zoom tighter than 2 h
            },
          },
        },
      },
      scales: {
        x: {
          type: 'time',
          min: xMin,
          max: xMax,
          time: {
            displayFormats: { hour: 'HH:mm', day: 'dd MMM' },
          },
          ticks: {
            color: 'rgb(100,116,139)',
            maxTicksLimit: 10,
            font: { size: 10 },
          },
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
            display: true,
            text: 'm/s',
            color: 'rgb(100,116,139)',
            font: { size: 10 },
          },
        },
      },
    },
    plugins: [diveWindowPlugin, nowPlugin, hwlwPlugin, thresholdPlugin],
  };

  if (_flowChart) {
    _flowChart.destroy();
    _flowChart = null;
  }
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
        l.name.toLowerCase().includes(q) ||
        l.id.toLowerCase().includes(q)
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

    /** Short Dutch badge label for the Now card */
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

    /** Current flow speed as formatted string (e.g. "0.15") */
    get nowFlowStr() {
      const f = this.tideInfo?.current_flow_ms;
      if (f === null || f === undefined) return null;
      return f.toFixed(2);
    },

    /** Unified upcoming events (HW/LW + dive window per item) */
    get upcomingEvents() {
      if (!this.tideInfo?.upcoming) return [];
      const now = Date.now();
      return this.tideInfo.upcoming
        .filter(e => {
          // If we have a window, only show it while the window hasn't ended yet.
          if (e.window_end) return new Date(e.window_end).getTime() > now;
          // No window data: show extremes that haven't passed more than 1 h ago.
          return new Date(e.time).getTime() > now - 3600_000;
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

    /** Height in cm → pretty string */
    fmtHeight(cm) {
      if (cm === null || cm === undefined) return '—';
      const sign = cm >= 0 ? '+' : '';
      return `${sign}${Math.round(cm)} cm`;
    },

    /** Prefix for estimated window times */
    fmtBasis(basis) {
      return basis === 'estimated' ? '~' : '';
    },

    // ── lifecycle ────────────────────────────────────────────────────
    async init() {
      this.startClock();
      await this.loadLocations();
      // Auto-select location from ?location= URL param (used by map → dashboard links)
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
        const resp = await fetch('/api/flow/locations');
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        this.locations = await resp.json();
      } catch (e) {
        this.error = `Locaties laden mislukt: ${e.message}`;
      } finally {
        this.loadingLocations = false;
      }
    },

    async selectLocation(id) {
      this.selectedLocation = id;
      this.error = null;
      this.loadingChart = true;
      this.loadingTide = true;
      this.series = [];
      this.tideInfo = null;

      // Fetch flow data and tide info in parallel
      const [flowResult, tideResult] = await Promise.allSettled([
        fetch(`/api/flow/timeseries?location=${encodeURIComponent(id)}`),
        fetch(`/api/tide/info?location=${encodeURIComponent(id)}`),
      ]);

      // Handle flow data
      try {
        if (flowResult.status === 'fulfilled' && flowResult.value.ok) {
          const data = await flowResult.value.json();
          this.series = data.series || [];
        } else {
          const msg = flowResult.status === 'rejected'
            ? flowResult.reason?.message
            : `HTTP ${flowResult.value.status}`;
          this.error = `Stroomdata laden mislukt: ${msg}`;
        }
      } catch (e) {
        this.error = `Stroomdata laden mislukt: ${e.message}`;
      } finally {
        this.loadingChart = false;
      }

      // Handle tide info (non-fatal if missing)
      try {
        if (tideResult.status === 'fulfilled' && tideResult.value.ok) {
          this.tideInfo = await tideResult.value.json();
        }
      } catch (_) {
        // tideInfo stays null; chart still works
      } finally {
        this.loadingTide = false;
      }

      // Build chart with both datasets
      this.$nextTick(() => {
        buildOrUpdateFlowChart(this.series, this.tideInfo);
      });
    },
  };
}
