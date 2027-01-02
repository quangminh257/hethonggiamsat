const API_BASE = window.location.protocol.startsWith('http')
  ? `${window.location.protocol}//${window.location.hostname}:5000`
  : 'http://localhost:5000';
const STORAGE_KEY = 'iot_command_center_sensors_dotnet10_v1';

const SOURCE_LABELS = {
  SIMULATOR: 'Chạy thử tự động',
  RABBITMQ_WORKER: 'RabbitMQ & Worker (.NET 10)',
  CRISIS_INJECTION: 'Bấm thử báo động',
  RECOVERY_CMD: 'Bấm về mức an toàn'
};

const DEFAULT_SENSORS = [
  {
    id: 'TEMP_ROOM_101',
    name: 'Cảm biến nhiệt độ phòng Server',
    type: 'temperature',
    zone: 'A',
    unit: '°C',
    minThreshold: 18.0,
    maxThreshold: 32.0,
    description: 'Giám sát nhiệt độ phòng máy chủ',
    value: 25.0,
    prevValue: 25.0,
    scaleMax: 50,
    history: []
  },
  {
    id: 'HUM_ROOM_101',
    name: 'Cảm biến độ ẩm phòng Server',
    type: 'humidity',
    zone: 'A',
    unit: '%',
    minThreshold: 40.0,
    maxThreshold: 75.0,
    description: 'Giám sát độ ẩm không khí phòng máy chủ',
    value: 55.0,
    prevValue: 55.0,
    scaleMax: 100,
    history: []
  },
  {
    id: 'GAS_KITCHEN_01',
    name: 'Cảm biến nồng độ khí Gas / Khói',
    type: 'gas',
    zone: 'B',
    unit: 'ppm',
    minThreshold: 0,
    maxThreshold: 250.0,
    description: 'Phát hiện rò rỉ khí gas',
    value: 120.0,
    prevValue: 120.0,
    scaleMax: 1000,
    history: []
  },
  {
    id: 'LIGHT_GARDEN_02',
    name: 'Cảm biến cường độ ánh sáng',
    type: 'light',
    zone: 'C',
    unit: 'lux',
    minThreshold: 100.0,
    maxThreshold: 1000.0,
    description: 'Đo cường độ ánh sáng khu vực thí nghiệm',
    value: 480.0,
    prevValue: 480.0,
    scaleMax: 1200,
    history: []
  }
];

const state = {
  sensors: [],
  readingsLog: [],
  alertsLog: [],
  packetLogs: [],
  lastQueriedRows: [],
  backendConnected: false,
  hubConnection: null,
  simTimer: null,
  simIntervalMs: 2000,
  isSimulating: false,
  audioEnabled: true,
  voiceEnabled: true,
  packetPaused: false,
  showRawJson: false,
  packetFilter: 'all',
  scadaFilter: 'all',
  lastVoiceAlertAt: 0,
  packetCount: 0,
  alertCount: 0,
  packetsInLastSec: 0,
  mainChart: null,
  subCharts: {}
};

document.addEventListener('click', () => {
  if ('speechSynthesis' in window) window.speechSynthesis.getVoices();
}, { once: true });

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeModal('sensorModal');
});

// ==================== KHỞI TẠO HỆ THỐNG ====================
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  loadSensorsFromStorageOrDefault();
  populateSensorSelectors();
  initMainChart();
  rebuildMultiCharts();
  renderAllViews();
  await initBackendAndSignalR();

  setInterval(() => {
    setTextIfExists('kpiPacketRate', `${state.packetsInLastSec} tin/giây`);
    state.packetsInLastSec = 0;
  }, 1000);

  if (!state.backendConnected && !state.isSimulating) {
    toggleWebSimulator();
  }
});

function hasVal(v) {
  return v !== null && v !== undefined && v !== '';
}

function loadSensorsFromStorageOrDefault() {
  let loaded = null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.length > 0) loaded = parsed;
    }
  } catch (_) {}

  state.sensors = (loaded || JSON.parse(JSON.stringify(DEFAULT_SENSORS))).map((s) => normalizeSensor(s));

  const now = Date.now();
  state.sensors.forEach((s) => {
    if (!s.history || s.history.length === 0) {
      s.history = [];
      for (let i = 9; i >= 0; i--) {
        const ts = new Date(now - i * 2000);
        const span = (s.maxThreshold ?? 100) - (s.minThreshold ?? 0);
        const jitter = (Math.random() - 0.5) * span * 0.14;
        const val = Number(Math.max(0, s.value + jitter).toFixed(1));
        s.history.push({ time: formatTime(ts), value: val, rawTime: ts.toISOString() });
      }
      s.value = s.history[s.history.length - 1].value;
      s.prevValue = s.history[s.history.length - 2]?.value ?? s.value;
    }
  });
}

function saveSensorsToStorage() {
  try {
    const slim = state.sensors.map(({ history, ...meta }) => meta);
    localStorage.setItem(STORAGE_KEY, JSON.stringify(slim));
  } catch (_) {}
}

function setConnectionStatus(text, isWarning = false) {
  setTextIfExists('socketStatusText', text);
  const icon = document.getElementById('statusDotIcon');
  if (icon) {
    icon.className = isWarning ? 'fa-solid fa-circle-exclamation text-amber' : 'fa-solid fa-circle-check text-green';
  }
}

async function initBackendAndSignalR() {
  try {
    const res = await fetch(`${API_BASE}/sensors`);
    if (res.ok) {
      const data = await res.json();
      const list = Array.isArray(data) ? data : data.sensors || [];
      if (list.length > 0) {
        const normalizedSensors = list.map((item) => normalizeSensor(item));
        await Promise.all(
          normalizedSensors.map(async (sensor) => {
            try {
              const histRes = await fetch(`${API_BASE}/sensors/${encodeURIComponent(sensor.id)}/readings?limit=25`);
              if (histRes.ok) {
                const rows = await histRes.json();
                if (Array.isArray(rows) && rows.length > 0) {
                  sensor.history = rows.map((r) => {
                    const d = new Date(r.timestamp || r.recordedAt || Date.now());
                    return { time: formatTime(d), value: Number(r.value), rawTime: d.toISOString() };
                  });
                  sensor.value = sensor.history[sensor.history.length - 1].value;
                  sensor.prevValue = sensor.history[sensor.history.length - 2]?.value ?? sensor.value;
                }
              }
            } catch (_) {}
          })
        );
        state.sensors = normalizedSensors;
        populateSensorSelectors();
        rebuildMultiCharts();
        renderAllViews();
      }
      state.backendConnected = true;

      try {
        const alertRes = await fetch(`${API_BASE}/api/alerts?limit=20`);
        if (alertRes.ok) {
          const alerts = await alertRes.json();
          if (Array.isArray(alerts) && alerts.length > 0) {
            state.alertsLog = alerts.map((a) => ({
              title: `Vượt ngưỡng • ${a.sensor_name || a.sensor_id} (${a.sensor_id})`,
              time: formatTime(new Date(a.timestamp || Date.now())),
              text: a.alert_message || `${a.sensor_name || a.sensor_id}: ${a.value} ${a.unit || ''}`
            }));
            state.alertCount = Math.max(state.alertCount, alerts.length);
            updateSystemKpis();
            renderAlarmFeed();
          }
        }
      } catch (_) {}
    }
  } catch (_) {
    state.backendConnected = false;
  }

  if (typeof signalR !== 'undefined') {
    try {
      const connection = new signalR.HubConnectionBuilder()
        .withUrl('/sensorHub')
        .withAutomaticReconnect([0, 2000, 5000, 10000])
        .build();

      state.hubConnection = connection;

      connection.onreconnecting(() => {
        setConnectionStatus('Đang kết nối lại SignalR...', true);
      });

      connection.onreconnected(() => {
        state.backendConnected = true;
        setConnectionStatus('SignalR Online');
      });

      connection.onclose(() => {
        setConnectionStatus('Mất kết nối SignalR', true);
      });

      connection.on('ReadingUpdate', (payload) => {
        const id = payload.sensorId || payload.SensorId || payload.sensor_id;
        const rawVal = payload.value !== undefined ? payload.value : payload.Value;
        const val = Number(rawVal);
        if (!id || Number.isNaN(val)) return;

        if (!state.sensors.some((s) => s.id === id)) {
          const added = normalizeSensor({
            id,
            name: payload.sensorName || payload.SensorName || id,
            type: payload.sensorType || payload.SensorType || 'other',
            unit: payload.unit || payload.Unit || '',
            minThreshold: payload.minThreshold ?? payload.MinThreshold ?? null,
            maxThreshold: payload.maxThreshold ?? payload.MaxThreshold ?? null,
            value: val
          });
          state.sensors.unshift(added);
          populateSensorSelectors();
          rebuildMultiCharts();
        }

        processIncomingReading({
          sensorId: id,
          value: val,
          timestamp: payload.timestamp || payload.Timestamp || new Date().toISOString(),
          source: 'RABBITMQ_WORKER'
        });
      });

      connection.on('SensorAlert', () => {
        setConnectionStatus('SignalR Online');
      });

      await connection.start();
      state.backendConnected = true;
      setConnectionStatus('SignalR Online');
      showToast('Đã kết nối thành công SignalR Hub & RabbitMQ (.NET 10)!');
    } catch (_) {
      if (!state.backendConnected) {
        setConnectionStatus('Chế độ chạy thử trên máy', true);
      }
    }
  } else if (!state.backendConnected) {
    setConnectionStatus('Chế độ chạy thử trên máy', true);
  }
}

function normalizeSensor(raw) {
  const type = (raw.type || raw.Type || 'other').toLowerCase();
  const rawMax = raw.maxThreshold ?? raw.MaxThreshold ?? raw.max_threshold;
  const rawMin = raw.minThreshold ?? raw.MinThreshold ?? raw.min_threshold;
  const maxVal = hasVal(rawMax) ? Number(rawMax) : null;
  const minVal = hasVal(rawMin) ? Number(rawMin) : null;
  const defaultScale = { temperature: 50, humidity: 100, gas: 1000, light: 1200, pressure: 1100 }[type] || 100;
  const initialVal = raw.value !== undefined ? Number(raw.value) : Number((((minVal ?? 0) + (maxVal ?? defaultScale * 0.5)) / 2).toFixed(1));
  const rawZone = raw.zone || raw.Zone;

  return {
    id: raw.id || raw.Id || raw.sensorId || raw.sensor_id,
    name: raw.name || raw.Name || raw.id || raw.Id,
    type,
    zone: ['A', 'B', 'C'].includes(rawZone) ? rawZone : (type === 'gas' ? 'B' : type === 'light' ? 'C' : 'A'),
    unit: raw.unit || raw.Unit || '',
    minThreshold: minVal,
    maxThreshold: maxVal,
    description: raw.description || raw.Description || 'Theo dõi trực tuyến',
    value: initialVal,
    prevValue: raw.prevValue !== undefined ? Number(raw.prevValue) : initialVal,
    scaleMax: maxVal ? Math.max(defaultScale, maxVal * 1.35) : defaultScale,
    history: Array.isArray(raw.history) ? raw.history : []
  };
}

// ==================== CHUYỂN TRANG & HỘP THOẠI ====================
function switchTab(tabId) {
  document.querySelectorAll('.tab-pane').forEach((el) => el.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabId);
  });

  const target = document.getElementById(tabId);
  if (target) target.classList.add('active');

  if (tabId === 'tab-multicharts') {
    Object.values(state.subCharts).forEach((ch) => ch && ch.resize());
  }
  if (tabId === 'tab-overview' && state.mainChart) {
    state.mainChart.resize();
  }
  if (tabId === 'tab-history') {
    searchHistory();
  }
}

function openModal(modalId) {
  document.getElementById(modalId)?.classList.add('show');
}

function closeModal(modalId) {
  document.getElementById(modalId)?.classList.remove('show');
}

function handleModalBackdrop(e) {
  if (e.target.id === 'sensorModal') closeModal('sensorModal');
}

function dismissBanner() {
  document.getElementById('liveAlertBanner')?.classList.add('hidden');
}

function focusSensorFromMap(sensorId) {
  switchTab('tab-overview');
  const sel = document.getElementById('mainChartSensorSelect');
  const s = state.sensors.find((item) => item.id === sensorId);
  if (sel && s) {
    sel.value = sensorId;
    updateMainChart();
    document.getElementById('mainRealtimeChart')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    showToast(`Đang xem biểu đồ của: ${s.name}`);
  }
}

// ==================== CHẠY THỬ, TỐC ĐỘ, THỬ BÁO ĐỘNG & KHÔI PHỤC ====================
function toggleWebSimulator() {
  const btn = document.getElementById('btnToggleSim');
  if (state.isSimulating) {
    clearInterval(state.simTimer);
    state.isSimulating = false;
    btn.classList.remove('active');
    btn.innerHTML = '<i class="fa-solid fa-play"></i> Bắt đầu chạy thử';
    showToast('Đã tạm dừng chế độ chạy thử.');
  } else {
    state.isSimulating = true;
    btn.classList.add('active');
    btn.innerHTML = '<i class="fa-solid fa-pause"></i> Đang chạy thử';
    tickSimulator();
    state.simTimer = setInterval(tickSimulator, state.simIntervalMs);
  }
}

function changeSimSpeed() {
  state.simIntervalMs = Number(document.getElementById('simSpeedSelect').value) || 2000;
  if (state.isSimulating) {
    clearInterval(state.simTimer);
    state.simTimer = setInterval(tickSimulator, state.simIntervalMs);
    showToast(`Đã đổi tốc độ cập nhật thành mỗi ${state.simIntervalMs / 1000} giây.`);
  }
}

function tickSimulator() {
  const nowIso = new Date().toISOString();
  state.sensors.forEach((s) => {
    const low = hasVal(s.minThreshold) ? s.minThreshold : 0;
    const high = hasVal(s.maxThreshold) ? s.maxThreshold : s.scaleMax * 0.7;
    const mid = (low + high) / 2;
    const noise = (Math.random() - 0.5) * (high - low) * 0.16;
    const nextVal = Number((s.value * 0.72 + (mid + noise) * 0.28).toFixed(1));

    processIncomingReading({
      sensorId: s.id,
      value: nextVal,
      timestamp: nowIso,
      source: 'SIMULATOR'
    });
  });

  setTextIfExists('brokerLatency', `${Math.floor(7 + Math.random() * 10)} ms`);
  const loadBar = document.getElementById('brokerLoadBar');
  if (loadBar) loadBar.style.width = `${Math.floor(26 + Math.random() * 28)}%`;
}

async function publishOrSimulateReading(sensorId, value, source) {
  const nowIso = new Date().toISOString();
  if (state.backendConnected && API_BASE) {
    try {
      const res = await fetch(`${API_BASE}/sensors/${encodeURIComponent(sensorId)}/readings`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ value, timestamp: nowIso })
      });
      if (res.ok) return;
    } catch (_) {}
  }
  processIncomingReading({ sensorId, value, timestamp: nowIso, source });
}

function triggerSimulatedCrisis(specificSensorId = null) {
  if (state.sensors.length === 0) return;
  const target = specificSensorId
    ? state.sensors.find((s) => s.id === specificSensorId)
    : state.sensors[Math.floor(Math.random() * state.sensors.length)];
  if (!target) return;

  let spikeValue;
  if (hasVal(target.maxThreshold)) {
    spikeValue = Number((target.maxThreshold * (1.22 + Math.random() * 0.14)).toFixed(1));
  } else if (hasVal(target.minThreshold)) {
    spikeValue = Number((target.minThreshold * 0.65).toFixed(1));
  } else {
    spikeValue = Number((target.value * 1.35 + 10).toFixed(1));
  }

  publishOrSimulateReading(target.id, spikeValue, 'CRISIS_INJECTION');
  showToast(`Thử báo động: ${target.name} nhảy lên ${spikeValue} ${target.unit}!`, true);
}

function recoverAllSensors() {
  state.sensors.forEach((s) => {
    const low = hasVal(s.minThreshold) ? s.minThreshold : 0;
    const high = hasVal(s.maxThreshold) ? s.maxThreshold : s.scaleMax * 0.6;
    const nominal = Number(((low + high) / 2).toFixed(1));
    publishOrSimulateReading(s.id, nominal, 'RECOVERY_CMD');
  });
  dismissBanner();
  showToast('Đã đưa toàn bộ cảm biến về mức bình thường.');
}

// ==================== XỬ LÝ DỮ LIỆU MỚI NHẬN ====================
function isSensorAlert(sensor, val = sensor.value) {
  const overMax = hasVal(sensor.maxThreshold) && val > sensor.maxThreshold;
  const underMin = hasVal(sensor.minThreshold) && val < sensor.minThreshold;
  return overMax || underMin;
}

function processIncomingReading({ sensorId, value, timestamp, source }) {
  const sensor = state.sensors.find((s) => s.id === sensorId);
  if (!sensor) return;

  const dateObj = timestamp ? new Date(timestamp) : new Date();
  const timeStr = formatTime(dateObj);

  sensor.prevValue = sensor.value;
  sensor.value = value;
  sensor.history.push({ time: timeStr, value, rawTime: dateObj.toISOString() });
  if (sensor.history.length > 25) sensor.history.shift();

  const isAlert = isSensorAlert(sensor, value);

  state.packetCount++;
  state.packetsInLastSec++;
  setTextIfExists('terminalLogCount', `${state.packetCount} bản tin`);
  setTextIfExists('sidebarPacketCount', state.packetCount);
  setTextIfExists('lastUpdateText', timeStr);

  recordPacketLog({ sensor, value, timeStr, isAlert, source });

  state.readingsLog.unshift({
    id: state.packetCount,
    recordedAt: dateObj.toISOString(),
    timeDisplay: dateObj.toLocaleString('vi-VN'),
    sensorId: sensor.id,
    sensorName: sensor.name,
    value,
    unit: sensor.unit,
    minThreshold: sensor.minThreshold,
    maxThreshold: sensor.maxThreshold,
    isAlert
  });
  if (state.readingsLog.length > 1000) state.readingsLog.pop();

  if (isAlert) {
    state.alertCount++;
    triggerEmergencyAlert(sensor, value, timeStr);
  }

  updateSystemKpis();
  renderScadaCards();
  renderFloorplan();
  updateMainChart();
  updateMultiCharts();
}

function triggerEmergencyAlert(sensor, value, timeStr) {
  const thresholdLabel = formatThresholdText(sensor);
  const message = `${sensor.name} đo được ${value} ${sensor.unit} — vượt mức cho phép (${thresholdLabel}).`;

  const banner = document.getElementById('liveAlertBanner');
  if (banner) {
    setTextIfExists('bannerDetails', message);
    setTextIfExists('bannerTime', timeStr);
    banner.classList.remove('hidden');
  }

  state.alertsLog.unshift({
    title: `Vượt ngưỡng • ${sensor.name}`,
    time: timeStr,
    text: message
  });
  if (state.alertsLog.length > 50) state.alertsLog.pop();
  renderAlarmFeed();

  if (state.audioEnabled) playBeepSound();
  if (state.voiceEnabled) {
    speakVietnamese(`Cảnh báo! ${sensor.name} vượt mức cho phép, hiện tại là ${value} ${formatUnitForSpeech(sensor.unit)}`);
  }
}

// ==================== HIỂN THỊ CÁC THÀNH PHẦN ====================
function renderAllViews() {
  updateSystemKpis();
  renderScadaCards();
  renderFloorplan();
  renderAlarmFeed();
  renderPacketLogs();
  updateMainChart();
  updateMultiCharts();
}

function updateSystemKpis() {
  const total = state.sensors.length;
  const alertNow = state.sensors.filter((s) => isSensorAlert(s)).length;
  const safeNow = total - alertNow;

  setTextIfExists('kpiTotalSensors', total);
  setTextIfExists('kpiSafeSensors', `${safeNow}/${total}`);
  setTextIfExists('kpiSafeDesc', alertNow > 0 ? `Có ${alertNow} cảm biến đang báo động!` : 'Tất cả đều trong mức cho phép');
  setTextIfExists('kpiAlertCount', state.alertCount);

  const safeEl = document.getElementById('kpiSafeSensors');
  if (safeEl) {
    safeEl.className = `kpi-val ${alertNow > 0 ? 'text-amber' : 'text-green'}`;
  }

  const navBadge = document.getElementById('navAlertBadge');
  if (navBadge) {
    navBadge.textContent = alertNow;
    navBadge.classList.toggle('hidden', alertNow === 0);
  }

  const safeRate = state.packetCount > 0
    ? Math.max(0, Math.round(((state.packetCount - state.alertCount) / state.packetCount) * 100))
    : 100;
  setTextIfExists('sidebarSafeRate', `${safeRate}%`);
}

function setScadaFilter(filter) {
  state.scadaFilter = filter;
  document.querySelectorAll('.toolbar-row .pill-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.filter === filter);
  });
  renderScadaCards();
}

function renderScadaCards() {
  const container = document.getElementById('scadaCardsGrid');
  if (!container) return;

  const keyword = (document.getElementById('scadaSearchInput')?.value || '').trim().toLowerCase();
  const filtered = state.sensors.filter((s) => {
    const alert = isSensorAlert(s);
    if (state.scadaFilter === 'alert' && !alert) return false;
    if (state.scadaFilter === 'safe' && alert) return false;
    if (keyword) {
      const hay = `${s.id} ${s.name} ${s.description} khu ${s.zone}`.toLowerCase();
      if (!hay.includes(keyword)) return false;
    }
    return true;
  });

  if (filtered.length === 0) {
    container.innerHTML = `
      <div style="grid-column:1/-1;text-align:center;padding:38px;background:#fff;border:1px dashed var(--border-strong);border-radius:var(--radius-lg);color:var(--text-muted);">
        <i class="fa-solid fa-magnifying-glass" style="font-size:26px;margin-bottom:8px;display:block;"></i>
        Không tìm thấy cảm biến nào phù hợp.
      </div>`;
    return;
  }

  const circumference = 251.33;
  const iconMap = {
    temperature: 'fa-temperature-half',
    humidity: 'fa-droplet',
    gas: 'fa-fire-flame-curved',
    light: 'fa-sun',
    pressure: 'fa-gauge-high',
    other: 'fa-satellite-dish'
  };

  container.innerHTML = filtered
    .map((s) => {
      const isAlert = isSensorAlert(s);
      const pct = Math.min(100, Math.max(0, Math.round((s.value / (s.scaleMax || 100)) * 100)));
      const offset = circumference - (pct / 100) * circumference;
      const iconClass = iconMap[s.type] || 'fa-microchip';

      const delta = Number((s.value - (s.prevValue ?? s.value)).toFixed(1));
      const trendHtml =
        delta > 0
          ? `<span class="trend-chip trend-up"><i class="fa-solid fa-arrow-trend-up"></i> Tăng +${delta}</span>`
          : delta < 0
          ? `<span class="trend-chip trend-down"><i class="fa-solid fa-arrow-trend-down"></i> Giảm ${delta}</span>`
          : `<span class="trend-chip">Không đổi</span>`;

      const vals = s.history.length > 0 ? s.history.map((h) => h.value) : [s.value];
      const minV = Math.min(...vals).toFixed(1);
      const maxV = Math.max(...vals).toFixed(1);
      const avgV = (vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1);

      return `
        <div class="sensor-card ${isAlert ? 'crisis' : ''}">
          <div class="sensor-card-head">
            <div class="sensor-meta">
              <div class="type-icon-box type-${escapeAttr(s.type)}"><i class="fa-solid ${iconClass}"></i></div>
              <div class="sensor-names">
                <h3 title="${escapeHtml(s.description)}">${escapeHtml(s.name)}</h3>
                <span class="sensor-id-tag">Mã: ${escapeHtml(s.id)} • Khu ${escapeHtml(s.zone)}</span>
              </div>
            </div>
            <span class="status-badge ${isAlert ? 'badge-danger' : 'badge-safe'}">
              ${isAlert ? 'Báo động!' : 'Bình thường'}
            </span>
          </div>

          <div class="gauge-body">
            <div class="gauge-wrap" title="Tỷ lệ so với thang đo tối đa của cảm biến">
              <svg class="radial-svg" viewBox="0 0 100 100">
                <circle class="gauge-bg" cx="50" cy="50" r="40"></circle>
                <circle class="gauge-bar ${isAlert ? 'alert' : ''}" cx="50" cy="50" r="40"
                        style="stroke-dashoffset: ${offset};"></circle>
              </svg>
              <span class="gauge-percent">${pct}%</span>
            </div>

            <div class="val-block">
              <div>
                <span class="val-number">${s.value}</span>
                <span class="val-unit">${escapeHtml(s.unit)}</span>
              </div>
              ${trendHtml}
            </div>
          </div>

          <div class="mini-stats-strip">
            <div class="mini-stat-cell"><span>Thấp nhất</span><strong>${minV}</strong></div>
            <div class="mini-stat-cell"><span>Trung bình</span><strong>${avgV}</strong></div>
            <div class="mini-stat-cell"><span>Cao nhất</span><strong>${maxV}</strong></div>
          </div>

          <div class="sensor-card-foot">
            <div class="threshold-text">Mức cho phép: <strong>${formatThresholdText(s)}</strong></div>
            <div class="card-action-group">
              <button class="card-btn spike" onclick="triggerSimulatedCrisis('${escapeAttr(s.id)}')" title="Thử kích hoạt báo động cho cảm biến này">
                <i class="fa-solid fa-bell"></i> Thử
              </button>
              <button class="card-btn" onclick="openEditSensorModal('${escapeAttr(s.id)}')" title="Sửa thông tin và ngưỡng cảnh báo">
                <i class="fa-solid fa-pen"></i> Sửa
              </button>
              <button class="card-btn del" onclick="deleteSensor('${escapeAttr(s.id)}')" title="Xóa cảm biến này">
                <i class="fa-solid fa-trash-can"></i> Xóa
              </button>
            </div>
          </div>
        </div>
      `;
    })
    .join('');
}

function renderFloorplan() {
  const iconMap = {
    temperature: 'fa-temperature-half',
    humidity: 'fa-droplet',
    gas: 'fa-fire-flame-curved',
    light: 'fa-sun',
    pressure: 'fa-gauge-high',
    other: 'fa-satellite-dish'
  };

  ['A', 'B', 'C'].forEach((zone) => {
    const container = document.getElementById(`zoneNodes-${zone}`);
    if (!container) return;

    const zoneSensors = state.sensors.filter((s) => s.zone === zone);
    if (zoneSensors.length === 0) {
      container.innerHTML = `<span style="font-size:0.86rem;color:var(--text-muted);">Chưa lắp đặt cảm biến nào tại Khu ${zone}</span>`;
      return;
    }

    container.innerHTML = zoneSensors
      .map((s) => {
        const alert = isSensorAlert(s);
        const icon = iconMap[s.type] || 'fa-microchip';
        return `
          <div class="map-node-card ${alert ? 'alert' : ''}" onclick="focusSensorFromMap('${escapeAttr(s.id)}')" title="Bấm để xem biểu đồ chi tiết">
            <div class="node-circle type-${escapeAttr(s.type)}">
              <i class="fa-solid ${icon}"></i>
            </div>
            <div class="node-name">${escapeHtml(s.name)}</div>
            <div class="node-value">${s.value} ${escapeHtml(s.unit)}</div>
          </div>
        `;
      })
      .join('');
  });
}

function renderAlarmFeed() {
  const box = document.getElementById('alarmFeedList');
  if (!box) return;

  if (state.alertsLog.length === 0) {
    box.innerHTML = `
      <div class="alarm-empty">
        <i class="fa-solid fa-shield-halved"></i>
        <p>Mọi thứ đang an toàn</p>
        <span>Chưa có cảm biến nào vượt quá mức cho phép</span>
      </div>`;
    return;
  }

  box.innerHTML = state.alertsLog
    .map(
      (a) => `
      <div class="alarm-row">
        <i class="fa-solid fa-triangle-exclamation al-icon"></i>
        <div class="al-body">
          <div class="al-header">
            <span class="al-title">${escapeHtml(a.title)}</span>
            <span class="al-time">${escapeHtml(a.time)}</span>
          </div>
          <div class="al-text">${escapeHtml(a.text)}</div>
        </div>
      </div>`
    )
    .join('');
}

function clearAlarms() {
  state.alertsLog = [];
  state.alertCount = 0;
  dismissBanner();
  updateSystemKpis();
  renderAlarmFeed();
  showToast('Đã xóa hết danh sách cảnh báo.');
}

// ==================== BIỂU ĐỒ CHART.JS ====================
function initMainChart() {
  const canvas = document.getElementById('mainRealtimeChart');
  if (!canvas || typeof Chart === 'undefined') return;

  const s = state.sensors[0];
  state.mainChart = new Chart(canvas.getContext('2d'), {
    type: 'line',
    data: {
      labels: s ? s.history.map((h) => h.time) : [],
      datasets: [
        {
          label: s ? `${s.name} (${s.unit})` : 'Số đo thực tế',
          data: s ? s.history.map((h) => h.value) : [],
          borderColor: '#2563eb',
          backgroundColor: 'rgba(37, 99, 235, 0.1)',
          borderWidth: 2.5,
          tension: 0.35,
          fill: true,
          pointRadius: 3.5,
          pointBackgroundColor: '#2563eb'
        },
        {
          label: 'Mức tối đa cho phép',
          data: s ? s.history.map(() => s.maxThreshold) : [],
          borderColor: '#dc2626',
          borderDash: [6, 5],
          borderWidth: 1.8,
          pointRadius: 0
        },
        {
          label: 'Mức tối thiểu cho phép',
          data: s ? s.history.map(() => s.minThreshold) : [],
          borderColor: '#d97706',
          borderDash: [6, 5],
          borderWidth: 1.8,
          pointRadius: 0
        }
      ]
    },
    options: buildChartOptions(true)
  });
}

function updateMainChart() {
  if (!state.mainChart || state.sensors.length === 0) return;
  const sel = document.getElementById('mainChartSensorSelect');
  const s = state.sensors.find((item) => item.id === sel?.value) || state.sensors[0];
  if (!s) return;

  state.mainChart.data.labels = s.history.map((h) => h.time);
  state.mainChart.data.datasets[0].label = `${s.name} (${s.unit})`;
  state.mainChart.data.datasets[0].data = s.history.map((h) => h.value);
  state.mainChart.data.datasets[1].data = s.history.map(() => s.maxThreshold);
  state.mainChart.data.datasets[2].data = s.history.map(() => s.minThreshold);
  state.mainChart.update();
}

function resetCurrentChart() {
  const sel = document.getElementById('mainChartSensorSelect');
  const s = state.sensors.find((item) => item.id === sel?.value);
  if (s) s.history = [{ time: formatTime(new Date()), value: s.value, rawTime: new Date().toISOString() }];
  updateMainChart();
  updateMultiCharts();
  showToast('Đã làm mới biểu đồ.');
}

function rebuildMultiCharts() {
  Object.values(state.subCharts).forEach((chart) => chart && chart.destroy());
  state.subCharts = {};

  const grid = document.getElementById('multiChartsGrid');
  if (!grid || typeof Chart === 'undefined') return;

  const palette = {
    temperature: { border: '#2563eb', bg: 'rgba(37, 99, 235, 0.09)', icon: 'fa-temperature-half text-blue' },
    humidity: { border: '#0891b2', bg: 'rgba(8, 145, 178, 0.09)', icon: 'fa-droplet', iconStyle: 'color:#0891b2' },
    gas: { border: '#dc2626', bg: 'rgba(220, 38, 38, 0.09)', icon: 'fa-fire-flame-curved text-red' },
    light: { border: '#d97706', bg: 'rgba(217, 119, 6, 0.09)', icon: 'fa-sun text-amber' },
    pressure: { border: '#7c3aed', bg: 'rgba(124, 58, 237, 0.09)', icon: 'fa-gauge-high', iconStyle: 'color:#7c3aed' },
    other: { border: '#2563eb', bg: 'rgba(37, 99, 235, 0.09)', icon: 'fa-satellite-dish text-blue' }
  };

  grid.innerHTML = state.sensors
    .map((s) => {
      const style = palette[s.type] || palette.other;
      return `
        <div class="sub-chart-card">
          <div class="sub-chart-head">
            <h3><i class="fa-solid ${style.icon}" style="${style.iconStyle || ''}"></i> ${escapeHtml(s.name)}</h3>
            <span class="sub-chart-live" id="subLive-${escapeAttr(s.id)}">${s.value} ${escapeHtml(s.unit)}</span>
          </div>
          <div class="mini-chart-canvas"><canvas id="subCanvas-${escapeAttr(s.id)}"></canvas></div>
        </div>
      `;
    })
    .join('');

  state.sensors.forEach((s) => {
    const canvas = document.getElementById(`subCanvas-${s.id}`);
    if (!canvas) return;
    const style = palette[s.type] || palette.other;

    state.subCharts[s.id] = new Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: s.history.map((h) => h.time),
        datasets: [
          {
            label: `${s.name} (${s.unit})`,
            data: s.history.map((h) => h.value),
            borderColor: style.border,
            backgroundColor: style.bg,
            borderWidth: 2.2,
            tension: 0.35,
            fill: true,
            pointRadius: 2.5,
            pointBackgroundColor: style.border
          },
          {
            label: 'Mức tối đa',
            data: s.history.map(() => s.maxThreshold),
            borderColor: '#dc2626',
            borderDash: [5, 5],
            borderWidth: 1.5,
            pointRadius: 0
          }
        ]
      },
      options: buildChartOptions(false)
    });
  });
}

function updateMultiCharts() {
  state.sensors.forEach((s) => {
    setTextIfExists(`subLive-${s.id}`, `${s.value} ${s.unit}`);
    const chart = state.subCharts[s.id];
    if (!chart) return;
    chart.data.labels = s.history.map((h) => h.time);
    chart.data.datasets[0].data = s.history.map((h) => h.value);
    chart.data.datasets[1].data = s.history.map(() => s.maxThreshold);
    chart.update();
  });
}

function buildChartOptions(showGridX) {
  const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
  const tickColor = isDark ? '#94a3b8' : '#475569';
  const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : '#e2e8f0';

  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        enabled: true,
        backgroundColor: '#0f172a',
        titleColor: '#ffffff',
        bodyColor: '#f8fafc',
        padding: 10,
        cornerRadius: 8
      }
    },
    scales: {
      x: {
        ticks: { color: tickColor, font: { size: 11, family: 'Be Vietnam Pro' }, maxRotation: 0 },
        grid: { display: showGridX, color: gridColor }
      },
      y: {
        ticks: { color: tickColor, font: { size: 11, family: 'Be Vietnam Pro' } },
        grid: { color: gridColor }
      }
    }
  };
}

// ==================== LUỒNG TIN NHẬN VỀ ====================
function recordPacketLog({ sensor, value, timeStr, isAlert, source }) {
  if (state.packetPaused) return;

  const rawJson = JSON.stringify({
    exchange: 'sensor_readings_exchange',
    routingKey: `sensor.${sensor.type}.${sensor.id.toLowerCase()}`,
    payload: { sensorId: sensor.id, zone: sensor.zone, value, unit: sensor.unit, alert: isAlert, source }
  });

  state.packetLogs.unshift({
    timeStr,
    sensorName: sensor.name,
    sensorId: sensor.id,
    zone: sensor.zone,
    value,
    unit: sensor.unit,
    isAlert,
    sourceLabel: SOURCE_LABELS[source] || source,
    rawJson
  });

  if (state.packetLogs.length > 100) state.packetLogs.pop();
  renderPacketLogs();
}

function renderPacketLogs() {
  const box = document.getElementById('packetLogsBox');
  if (!box) return;

  const list = state.packetFilter === 'alert'
    ? state.packetLogs.filter((p) => p.isAlert)
    : state.packetLogs;

  if (list.length === 0) {
    box.innerHTML = `<div class="packet-empty">${
      state.packetFilter === 'alert'
        ? 'Chưa có bản tin báo động nào.'
        : 'Đang chờ bản tin mới từ cảm biến hoặc chế độ chạy thử...'
    }</div>`;
    return;
  }

  box.innerHTML = list
    .map(
      (p) => `
      <div class="packet-row ${p.isAlert ? 'alert' : ''}">
        <div class="packet-row-top">
          <span class="packet-time">[${escapeHtml(p.timeStr)}]</span>
          <span class="pk-badge ${p.isAlert ? 'pk-alert' : 'pk-normal'}">${p.isAlert ? 'Vượt ngưỡng' : 'Bình thường'}</span>
          <span class="pk-badge pk-ok">Đã nhận</span>
          <span><strong>${escapeHtml(p.sensorName)}</strong> (Khu ${escapeHtml(p.zone)}) gửi số đo: <strong>${p.value} ${escapeHtml(p.unit)}</strong> • Nguồn: ${escapeHtml(p.sourceLabel)}</span>
        </div>
        ${state.showRawJson ? `<div class="packet-raw">${escapeHtml(p.rawJson)}</div>` : ''}
      </div>`
    )
    .join('');
}

function setPacketFilter(mode) {
  state.packetFilter = mode;
  document.getElementById('btnPacketAll')?.classList.toggle('active', mode === 'all');
  document.getElementById('btnPacketAlertOnly')?.classList.toggle('active', mode === 'alert');
  renderPacketLogs();
}

function toggleRawJson() {
  state.showRawJson = !state.showRawJson;
  const btn = document.getElementById('btnToggleRawJson');
  if (btn) {
    btn.classList.toggle('btn-primary', state.showRawJson);
    btn.classList.toggle('btn-secondary', !state.showRawJson);
    btn.innerHTML = state.showRawJson
      ? '<i class="fa-solid fa-eye-slash"></i> Ẩn mã kỹ thuật'
      : '<i class="fa-solid fa-code"></i> Hiện mã kỹ thuật';
  }
  renderPacketLogs();
}

function togglePacketPause() {
  state.packetPaused = !state.packetPaused;
  const btn = document.getElementById('btnTogglePacketPause');
  if (btn) {
    btn.innerHTML = state.packetPaused
      ? '<i class="fa-solid fa-play"></i> Tiếp tục'
      : '<i class="fa-solid fa-pause"></i> Tạm dừng';
  }
}

function clearPacketInspector() {
  state.packetLogs = [];
  renderPacketLogs();
  showToast('Đã xóa danh sách bản tin.');
}

// ==================== TRA CỨU LỊCH SỬ & XUẤT TỆP ====================
function populateSensorSelectors() {
  const historySel = document.getElementById('historySensorId');
  if (historySel) {
    const prev = historySel.value;
    historySel.innerHTML = '<option value="ALL">Tất cả cảm biến</option>';
    state.sensors.forEach((s) => historySel.add(new Option(`${s.name} (${s.id})`, s.id)));
    historySel.value = prev && (prev === 'ALL' || state.sensors.some((s) => s.id === prev)) ? prev : 'ALL';
  }

  const chartSel = document.getElementById('mainChartSensorSelect');
  if (chartSel) {
    const prev = chartSel.value;
    chartSel.innerHTML = '';
    state.sensors.forEach((s) => chartSel.add(new Option(`${s.name} (${s.unit})`, s.id)));
    chartSel.value = prev && state.sensors.some((s) => s.id === prev) ? prev : (state.sensors[0]?.id || '');
  }
}

async function searchHistory(event) {
  if (event) event.preventDefault();

  const sensorId = document.getElementById('historySensorId')?.value || 'ALL';
  const fromVal = document.getElementById('historyFrom')?.value;
  const toVal = document.getElementById('historyTo')?.value;
  const limit = Number(document.getElementById('historyLimit')?.value) || 50;
  const filterMode = document.getElementById('historyFilterAlertOnly')?.value || 'all';

  let rows = [];

  if (state.backendConnected && API_BASE) {
    try {
      const params = new URLSearchParams({ limit: String(limit) });
      if (fromVal) params.append('from', new Date(fromVal).toISOString());
      if (toVal) params.append('to', new Date(toVal).toISOString());

      const endpoint = sensorId === 'ALL'
        ? `${API_BASE}/api/readings?${params.toString()}`
        : `${API_BASE}/sensors/${encodeURIComponent(sensorId)}/readings?${params.toString()}`;

      const res = await fetch(endpoint);
      if (res.ok) {
        const data = await res.json();
        const list = Array.isArray(data) ? data : data.readings || data.data || [];
        rows = list.map((r, idx) => {
          const sId = r.sensor_id || r.sensorId || r.SensorId || sensorId;
          const sensor = state.sensors.find((s) => s.id === sId);
          const val = Number(r.value ?? r.Value);
          const minT = r.min_threshold ?? r.minThreshold ?? r.MinThreshold ?? sensor?.minThreshold ?? null;
          const maxT = r.max_threshold ?? r.maxThreshold ?? r.MaxThreshold ?? sensor?.maxThreshold ?? null;
          const rawAlert = r.is_alert ?? r.isAlert ?? r.IsAlert;
          const alertFlag = rawAlert !== undefined ? Boolean(rawAlert) : (sensor ? isSensorAlert(sensor, val) : false);
          return {
            id: r.id || r.Id || idx + 1,
            recordedAt: r.recordedAt || r.timestamp || r.Timestamp || new Date().toISOString(),
            timeDisplay: new Date(r.recordedAt || r.timestamp || r.Timestamp || Date.now()).toLocaleString('vi-VN'),
            sensorId: sId,
            sensorName: r.sensor?.name || r.sensor_name || sensor?.name || sId,
            value: val,
            unit: r.sensor?.unit || r.unit || sensor?.unit || '',
            minThreshold: minT,
            maxThreshold: maxT,
            isAlert: alertFlag
          };
        });
      }
    } catch (_) {}
  }

  if (rows.length === 0) {
    const fromTime = fromVal ? new Date(fromVal).getTime() : null;
    const toTime = toVal ? new Date(toVal).getTime() : null;

    rows = state.readingsLog.filter((item) => {
      if (sensorId !== 'ALL' && item.sensorId !== sensorId) return false;
      const t = new Date(item.recordedAt).getTime();
      if (fromTime && t < fromTime) return false;
      if (toTime && t > toTime) return false;
      return true;
    });
  }

  if (filterMode === 'alert') rows = rows.filter((r) => r.isAlert);
  if (filterMode === 'safe') rows = rows.filter((r) => !r.isAlert);

  rows.sort((a, b) => new Date(b.recordedAt).getTime() - new Date(a.recordedAt).getTime());
  rows = rows.slice(0, limit);
  state.lastQueriedRows = rows;
  renderHistoryTable(rows);
}

function resetHistoryFilter() {
  document.getElementById('historySensorId').value = 'ALL';
  document.getElementById('historyFrom').value = '';
  document.getElementById('historyTo').value = '';
  document.getElementById('historyLimit').value = '50';
  document.getElementById('historyFilterAlertOnly').value = 'all';
  searchHistory();
}

function renderHistoryTable(rows) {
  const tbody = document.getElementById('historyTableBody');
  const total = rows.length;
  const alertCount = rows.filter((r) => r.isAlert).length;
  const safePct = total > 0 ? Math.round(((total - alertCount) / total) * 100) : 100;

  setTextIfExists('histCountTotal', total);
  setTextIfExists('histCountAlert', alertCount);
  setTextIfExists('histSafePct', `${safePct}%`);

  if (!tbody) return;
  if (total === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center-dim">Không có dữ liệu nào phù hợp với điều kiện tìm kiếm.</td></tr>`;
    return;
  }

  tbody.innerHTML = rows
    .map((r) => {
      const thresholdStr =
        hasVal(r.minThreshold) || hasVal(r.maxThreshold)
          ? `${hasVal(r.minThreshold) ? r.minThreshold : '—'} đến ${hasVal(r.maxThreshold) ? r.maxThreshold : '—'} ${r.unit}`
          : 'Không giới hạn';
      return `
        <tr>
          <td>#${r.id}</td>
          <td>${escapeHtml(r.timeDisplay)}</td>
          <td><strong>${escapeHtml(r.sensorId)}</strong></td>
          <td>${escapeHtml(r.sensorName)}</td>
          <td style="font-weight: 700; font-variant-numeric: tabular-nums;">${r.value} ${escapeHtml(r.unit)}</td>
          <td>${escapeHtml(thresholdStr)}</td>
          <td>
            <span class="status-badge ${r.isAlert ? 'badge-danger' : 'badge-safe'}">
              ${r.isAlert ? 'Vượt ngưỡng' : 'Bình thường'}
            </span>
          </td>
        </tr>`;
    })
    .join('');
}

function csvEscape(value) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`;
}

function exportToCSV() {
  const rows = state.lastQueriedRows.length > 0 ? state.lastQueriedRows : state.readingsLog.slice(0, 100);
  if (rows.length === 0) {
    showToast('Chưa có dữ liệu để tải bảng tính!', true);
    return;
  }

  const headers = ['So_thu_tu', 'Thoi_diem_do', 'Ma_cam_bien', 'Ten_cam_bien', 'Gia_tri', 'Don_vi', 'Trang_thai'];
  const csvLines = rows.map((r) =>
    [r.id, csvEscape(r.timeDisplay), csvEscape(r.sensorId), csvEscape(r.sensorName), r.value, csvEscape(r.unit), csvEscape(r.isAlert ? 'Vượt ngưỡng' : 'Bình thường')].join(',')
  );
  downloadBlob('\uFEFF' + [headers.join(','), ...csvLines].join('\n'), `bao_cao_cam_bien_${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8;');
  showToast(`Đã tải xuống ${rows.length} dòng dữ liệu (CSV).`);
}

function exportToJSON() {
  const rows = state.lastQueriedRows.length > 0 ? state.lastQueriedRows : state.readingsLog.slice(0, 100);
  if (rows.length === 0) {
    showToast('Chưa có dữ liệu để tải tệp JSON!', true);
    return;
  }
  downloadBlob(JSON.stringify(rows, null, 2), `du_lieu_cam_bien_${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
  showToast(`Đã tải xuống ${rows.length} bản ghi (JSON).`);
}

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ==================== THÊM / SỬA / XÓA CẢM BIẾN ====================
function openAddSensorModal() {
  document.getElementById('editingSensorId').value = '';
  document.getElementById('sensorModalTitle').textContent = 'Thêm cảm biến mới';
  document.getElementById('sensorSubmitBtn').innerHTML = '<i class="fa-solid fa-floppy-disk"></i> Lưu cảm biến';
  document.getElementById('sensorForm').reset();
  document.getElementById('sensorId').disabled = false;
  autoFillUnitAndThreshold();
  openModal('sensorModal');
}

function openEditSensorModal(sensorId) {
  const s = state.sensors.find((item) => item.id === sensorId);
  if (!s) return;

  document.getElementById('editingSensorId').value = s.id;
  document.getElementById('sensorModalTitle').textContent = `Sửa cảm biến: ${s.name}`;
  document.getElementById('sensorSubmitBtn').innerHTML = '<i class="fa-solid fa-check"></i> Lưu thay đổi';

  document.getElementById('sensorId').value = s.id;
  document.getElementById('sensorId').disabled = true;
  document.getElementById('sensorName').value = s.name;
  document.getElementById('sensorType').value = s.type;
  document.getElementById('sensorZone').value = s.zone;
  document.getElementById('sensorUnit').value = s.unit;
  document.getElementById('sensorDesc').value = s.description || '';
  document.getElementById('sensorMin').value = hasVal(s.minThreshold) ? s.minThreshold : '';
  document.getElementById('sensorMax').value = hasVal(s.maxThreshold) ? s.maxThreshold : '';

  openModal('sensorModal');
}

function autoFillUnitAndThreshold() {
  if (document.getElementById('editingSensorId').value) return;
  const type = document.getElementById('sensorType')?.value;
  const presets = {
    temperature: { unit: '°C', min: 15.0, max: 35.0, zone: 'A' },
    humidity: { unit: '%', min: 35.0, max: 75.0, zone: 'A' },
    gas: { unit: 'ppm', min: 0, max: 400.0, zone: 'B' },
    light: { unit: 'lux', min: 100.0, max: 850.0, zone: 'C' },
    pressure: { unit: 'hPa', min: 980.0, max: 1030.0, zone: 'B' },
    other: { unit: 'đơn vị', min: 0, max: 100.0, zone: 'C' }
  };
  const cfg = presets[type] || presets.other;
  document.getElementById('sensorUnit').value = cfg.unit;
  document.getElementById('sensorMin').value = cfg.min;
  document.getElementById('sensorMax').value = cfg.max;
  document.getElementById('sensorZone').value = cfg.zone;
}

async function handleSaveSensor(event) {
  event.preventDefault();

  const editingId = document.getElementById('editingSensorId').value;
  const id = (editingId || document.getElementById('sensorId').value).trim().toUpperCase();
  const name = document.getElementById('sensorName').value.trim();
  const type = document.getElementById('sensorType').value;
  const zone = document.getElementById('sensorZone').value;
  const unit = document.getElementById('sensorUnit').value.trim();
  const description = document.getElementById('sensorDesc').value.trim();
  const minRaw = document.getElementById('sensorMin').value;
  const maxRaw = document.getElementById('sensorMax').value;

  const minThreshold = minRaw !== '' ? Number(minRaw) : null;
  const maxThreshold = maxRaw !== '' ? Number(maxRaw) : null;

  if (minThreshold !== null && maxThreshold !== null && minThreshold >= maxThreshold) {
    showToast('Mức thấp nhất phải nhỏ hơn mức cao nhất!', true);
    return;
  }

  if (editingId) {
    const target = state.sensors.find((s) => s.id === editingId);
    if (!target) return;

    const updatePayload = {
      name,
      type,
      unit,
      minThreshold,
      maxThreshold,
      description,
      zone
    };

    if (state.backendConnected && API_BASE) {
      try {
        const res = await fetch(`${API_BASE}/sensors/${encodeURIComponent(editingId)}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(updatePayload)
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({}));
          showToast(err.error || err.message || 'Không cập nhật được cảm biến trên máy chủ!', true);
          return;
        }
      } catch (_) {}
    }

    Object.assign(target, {
      name,
      type,
      zone,
      unit,
      description,
      minThreshold,
      maxThreshold,
      scaleMax: maxThreshold ? Math.max(target.scaleMax, maxThreshold * 1.35) : target.scaleMax
    });

    saveSensorsToStorage();
    populateSensorSelectors();
    rebuildMultiCharts();
    renderAllViews();
    closeModal('sensorModal');
    showToast(`Đã lưu thay đổi cho cảm biến "${name}".`);
    return;
  }

  if (state.sensors.some((s) => s.id === id)) {
    showToast(`Mã cảm biến "${id}" đã có sẵn, vui lòng đặt mã khác!`, true);
    return;
  }

  const payload = {
    id,
    name,
    type,
    unit,
    minThreshold,
    maxThreshold,
    description,
    zone
  };

  if (state.backendConnected && API_BASE) {
    try {
      const res = await fetch(`${API_BASE}/sensors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || err.message || 'Không tạo được cảm biến trên máy chủ!', true);
        return;
      }
    } catch (_) {}
  }

  const newSensor = normalizeSensor(payload);
  newSensor.history.push({ time: formatTime(new Date()), value: newSensor.value, rawTime: new Date().toISOString() });
  state.sensors.push(newSensor);

  saveSensorsToStorage();
  populateSensorSelectors();
  rebuildMultiCharts();
  renderAllViews();
  closeModal('sensorModal');
  showToast(`Đã thêm thành công cảm biến "${name}".`);
}

async function deleteSensor(sensorId) {
  if (state.sensors.length <= 1) {
    showToast('Cần giữ lại ít nhất 1 cảm biến để theo dõi!', true);
    return;
  }
  const target = state.sensors.find((s) => s.id === sensorId);
  const displayName = target ? `${target.name} (${sensorId})` : sensorId;
  if (!confirm(`Bạn có chắc muốn xóa cảm biến "${displayName}" không?`)) return;

  if (state.backendConnected && API_BASE) {
    try {
      const res = await fetch(`${API_BASE}/sensors/${encodeURIComponent(sensorId)}`, { method: 'DELETE' });
      if (!res.ok && res.status !== 404) {
        const err = await res.json().catch(() => ({}));
        showToast(err.error || 'Không xóa được cảm biến trên máy chủ!', true);
        return;
      }
    } catch (_) {}
  }

  state.sensors = state.sensors.filter((s) => s.id !== sensorId);
  saveSensorsToStorage();
  populateSensorSelectors();
  rebuildMultiCharts();
  renderAllViews();
  showToast(`Đã xóa cảm biến "${displayName}".`);
}

// ==================== GIAO DIỆN SÁNG / TỐI, ÂM THANH & TIỆN ÍCH ====================
const THEME_KEY = 'iot_theme_mode';

function initTheme() {
  let saved = 'light';
  try {
    saved = localStorage.getItem(THEME_KEY) || 'light';
  } catch (_) {}
  applyTheme(saved);
}

function applyTheme(mode) {
  const isDark = mode === 'dark';
  document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');

  const btn = document.getElementById('themeToggleBtn');
  const icon = document.getElementById('themeIcon');
  const label = document.getElementById('themeLabel');

  if (btn) btn.classList.toggle('active', isDark);
  if (icon) icon.className = isDark ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
  if (label) label.textContent = isDark ? 'Giao diện Sáng' : 'Giao diện Tối';

  const tickColor = isDark ? '#94a3b8' : '#475569';
  const gridColor = isDark ? 'rgba(148, 163, 184, 0.14)' : '#e2e8f0';
  const allCharts = [state.mainChart, ...Object.values(state.subCharts)];
  allCharts.forEach((chart) => {
    if (!chart) return;
    chart.options.scales.x.ticks.color = tickColor;
    chart.options.scales.x.grid.color = gridColor;
    chart.options.scales.y.ticks.color = tickColor;
    chart.options.scales.y.grid.color = gridColor;
    chart.update('none');
  });
}

function toggleTheme() {
  const current = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  const next = current === 'dark' ? 'light' : 'dark';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch (_) {}
  applyTheme(next);
  showToast(next === 'dark' ? 'Đã chuyển sang giao diện Tối (Đen).' : 'Đã chuyển sang giao diện Sáng (Trắng).');
}

function toggleAudioAlert() {
  state.audioEnabled = !state.audioEnabled;
  document.getElementById('audioToggleBtn')?.classList.toggle('active', state.audioEnabled);
  const icon = document.getElementById('audioIcon');
  if (icon) icon.className = state.audioEnabled ? 'fa-solid fa-volume-high' : 'fa-solid fa-volume-xmark';
  showToast(state.audioEnabled ? 'Đã bật chuông báo động.' : 'Đã tắt chuông báo động.');
}

function toggleVoiceAlert() {
  state.voiceEnabled = !state.voiceEnabled;
  document.getElementById('voiceToggleBtn')?.classList.toggle('active', state.voiceEnabled);
  if (!state.voiceEnabled) {
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();
    showToast('Đã tắt giọng đọc cảnh báo.');
  } else {
    const viVoice = cachedViVoice || getVietnameseVoice();
    if (!viVoice) {
      showToast('Đã bật giọng đọc, nhưng máy chưa có giọng tiếng Việt (nên dùng Microsoft Edge hoặc cài gói giọng vi-VN).', true);
    } else {
      showToast(`Đã bật giọng đọc cảnh báo tiếng Việt (${viVoice.name}).`);
      speakVietnamese('Đã bật giọng đọc cảnh báo tiếng Việt.', { force: true });
    }
  }
}

function playBeepSound() {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(520, ctx.currentTime + 0.25);
    gain.gain.setValueAtTime(0.11, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.28);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.28);
  } catch (_) {}
}

let cachedViVoice = null;
function getVietnameseVoice() {
  if (!('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices() || [];
  if (voices.length === 0) return null;

  cachedViVoice =
    voices.find((v) => v.lang.toLowerCase().startsWith('vi') && /natural|google|hoaimy|namminh/i.test(v.name)) ||
    voices.find((v) => v.lang.toLowerCase().startsWith('vi')) ||
    voices.find((v) => /vietnam|tiếng việt/i.test(v.name)) ||
    null;

  return cachedViVoice;
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  getVietnameseVoice();
  window.speechSynthesis.onvoiceschanged = getVietnameseVoice;
}

function formatUnitForSpeech(unit) {
  const map = { '°C': 'độ C', '%': 'phần trăm', 'ppm': 'pê pê em', 'lux': 'lắc', 'hPa': 'héc tô pát can' };
  return map[unit] || unit;
}

function speakVietnamese(text, { force = false } = {}) {
  if (!('speechSynthesis' in window)) return;
  const now = Date.now();
  if (!force && now - state.lastVoiceAlertAt < 5500) return;
  state.lastVoiceAlertAt = now;

  const viVoice = cachedViVoice || getVietnameseVoice();
  window.speechSynthesis.cancel();

  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = 'vi-VN';
  utter.rate = 1.0;
  utter.pitch = 1.0;
  if (viVoice) {
    utter.voice = viVoice;
  }
  window.speechSynthesis.speak(utter);
}

function showToast(message, isDanger = false) {
  const area = document.getElementById('toastArea');
  if (!area) return;

  const toast = document.createElement('div');
  toast.className = `toast-msg ${isDanger ? 'danger' : ''}`;
  toast.innerHTML = `
    <i class="fa-solid ${isDanger ? 'fa-triangle-exclamation text-red' : 'fa-circle-info text-blue'}"></i>
    <span>${escapeHtml(message)}</span>
  `;
  area.appendChild(toast);
  setTimeout(() => toast.remove(), 4000);
}

function formatThresholdText(sensor) {
  const hasMin = hasVal(sensor.minThreshold);
  const hasMax = hasVal(sensor.maxThreshold);
  if (hasMin && hasMax) return `${sensor.minThreshold} – ${sensor.maxThreshold} ${sensor.unit}`;
  if (hasMax) return `tối đa ${sensor.maxThreshold} ${sensor.unit}`;
  if (hasMin) return `tối thiểu ${sensor.minThreshold} ${sensor.unit}`;
  return 'Không giới hạn';
}

function formatTime(date) {
  return date.toLocaleTimeString('vi-VN', { hour12: false });
}

function setTextIfExists(id, text) {
  const el = document.getElementById(id);
  if (el) el.textContent = text;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}
