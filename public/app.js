// ============================================================
//   IoT ULTRA COMMAND CENTER - BULLETPROOF CLIENT SCRIPT
// ============================================================

const socketUrl = (typeof window !== 'undefined' && window.location.protocol.startsWith('http')) 
  ? window.location.origin 
  : 'http://localhost:3000';

let socket = null;
try {
  if (typeof io !== 'undefined') {
    socket = io(socketUrl, { timeout: 3000, reconnectionAttempts: 3 });
  }
} catch (e) {
  console.warn('Chạy ở chế độ Standalone.');
}

// Default Seed Sensors
const DEFAULT_SENSORS = [
  { id: 'TEMP_ROOM_101', name: 'Nhiệt độ phòng Server', type: 'temperature', unit: '°C', min_threshold: 18.0, max_threshold: 32.0, value: 26.5 },
  { id: 'HUM_ROOM_101', name: 'Độ ẩm phòng Server', type: 'humidity', unit: '%', min_threshold: 40.0, max_threshold: 75.0, value: 58.0 },
  { id: 'GAS_KITCHEN_01', name: 'Nồng độ Khí Gas / Khói', type: 'gas', unit: 'ppm', min_threshold: 0.0, max_threshold: 250.0, value: 125.0 },
  { id: 'LIGHT_GARDEN_02', name: 'Cường độ Ánh sáng', type: 'light', unit: 'lux', min_threshold: 100.0, max_threshold: 1000.0, value: 480.0 }
];

let sensorsMap = {};
let currentChartSensorId = 'TEMP_ROOM_101';
let realtimeChart = null;
let subCharts = {};
let isChartPaused = false;
let audioAlertEnabled = true;
let voiceAlertEnabled = true;
let totalReadingsCount = 42;
let packetLogsCount = 0;
let lastQueriedHistory = [];
let localSimInterval = null;

// ================= SPEECH & AUDIO ALERT ENGINE ================= //
let audioCtx = null;
function playAlertBeep() {
  if (!audioAlertEnabled) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(950, audioCtx.currentTime);
    gain.gain.setValueAtTime(0.2, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.35);
  } catch (e) {}
}

let cachedViVoice = null;
function loadVietnameseVoice() {
  if (!window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

  // Ưu tiên giọng Tiếng Việt tự nhiên (Edge Natural / Google Tiếng Việt)
  cachedViVoice =
    voices.find(v => v.lang.toLowerCase().startsWith('vi') && (v.name.includes('Natural') || v.name.includes('Google') || v.name.includes('HoaiMy') || v.name.includes('NamMinh'))) ||
    voices.find(v => v.lang.toLowerCase().includes('vi')) ||
    voices.find(v => v.name.toLowerCase().includes('vietnam') || v.name.toLowerCase().includes('tiếng việt')) ||
    null;

  return cachedViVoice;
}

if (typeof window !== 'undefined' && window.speechSynthesis) {
  loadVietnameseVoice();
  window.speechSynthesis.onvoiceschanged = loadVietnameseVoice;
}

function formatVietnameseSpeech(text) {
  return String(text)
    .replace(/°C/g, ' độ C')
    .replace(/%/g, ' phần trăm')
    .replace(/\bppm\b/gi, ' pê pê em')
    .replace(/\blux\b/gi, ' lắc')
    .replace(/\bhPa\b/gi, ' héc tô pát can')
    .replace(/>/g, ' lớn hơn ')
    .replace(/</g, ' nhỏ hơn ');
}

function speakAlert(text) {
  if (!voiceAlertEnabled || !window.speechSynthesis) return;
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(formatVietnameseSpeech(text));
    const viVoice = cachedViVoice || loadVietnameseVoice();
    if (viVoice) {
      utter.voice = viVoice;
    }
    utter.lang = 'vi-VN';
    utter.rate = 1.0;
    utter.pitch = 1.0;
    window.speechSynthesis.speak(utter);
  } catch (e) {}
}

function toggleAudioAlert() {
  audioAlertEnabled = !audioAlertEnabled;
  document.getElementById('audioToggleBtn')?.classList.toggle('active', audioAlertEnabled);
  showToast(audioAlertEnabled ? 'Đã bật âm thanh Beep' : 'Đã tắt âm thanh Beep', 'info');
}

function toggleVoiceAlert() {
  voiceAlertEnabled = !voiceAlertEnabled;
  document.getElementById('voiceToggleBtn').classList.toggle('active', voiceAlertEnabled);
  showToast(voiceAlertEnabled ? 'Đã bật giọng nói cảnh báo tiếng Việt' : 'Đã tắt giọng nói cảnh báo', 'info');
  if (voiceAlertEnabled) {
    speakAlert('Đã bật cảnh báo giọng nói tiếng Việt');
  } else if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

// ================= SOCKET.IO REALTIME EVENTS ================= //
if (socket) {
  socket.on('connect', () => {
    const text = document.getElementById('socketStatusText');
    if (text) text.innerText = 'WebSocket Online';
    if (localSimInterval) clearInterval(localSimInterval);
  });

  socket.on('disconnect', () => {
    const text = document.getElementById('socketStatusText');
    if (text) text.innerText = 'Mất Kết Nối';
  });

  socket.on('reading_update', (data) => {
    handleIncomingReading(data);
  });

  socket.on('sensor_alert', (alert) => {
    handleIncomingAlert(alert);
  });

  socket.on('sensor_created', (sensor) => {
    sensorsMap[sensor.id] = sensor;
    renderSensorCards();
    populateSensorDropdowns();
    updateKpiCounts();
    showToast(`Đã thêm cảm biến mới: [${sensor.id}] ${sensor.name}`, 'info');
  });
}

function handleIncomingReading(data) {
  totalReadingsCount++;
  updateKpiCounts();
  updateSensorCard(data);
  updateFloorplanNode(data);
  appendPacketInspectorLog(data);
  updateSubCharts(data);

  if (data.sensor_id === currentChartSensorId && !isChartPaused) {
    addPointToChart(data);
  }
}

function handleIncomingAlert(alert) {
  playAlertBeep();
  speakAlert(`Cảnh báo! Cảm biến ${alert.sensor_name || alert.sensor_id} đã ${alert.alert_message}`);
  showLiveAlert(alert);
  appendAlertToList(alert);
  markFloorplanNodeAlert(alert.sensor_id, true);
  showToast(`🚨 CẢNH BÁO: ${alert.sensor_name} (${alert.alert_message})`, 'danger');
  updateKpiCounts();
}

// ================= KHỞI TẠO ================= //
document.addEventListener('DOMContentLoaded', async () => {
  initMainChart();
  initSubCharts();
  await loadSensors();
  await loadRecentAlerts();

  // Khởi động Demo Ticker nếu mở qua file:/// hoặc chưa kết nối server
  startDemoAutoTicker();
});

async function loadSensors() {
  try {
    const res = await fetch('/sensors');
    if (res.ok) {
      const sensors = await res.json();
      sensorsMap = {};
      sensors.forEach(s => { sensorsMap[s.id] = s; });
    } else {
      throw new Error('API offline');
    }
  } catch (err) {
    // Sử dụng bộ cảm biến mặc định
    sensorsMap = {};
    DEFAULT_SENSORS.forEach(s => { sensorsMap[s.id] = { ...s }; });
  }

  populateSensorDropdowns();
  renderSensorCards();
  updateKpiCounts();

  if (Object.keys(sensorsMap).length > 0) {
    currentChartSensorId = Object.keys(sensorsMap)[0];
    document.getElementById('sensorSelectChart').value = currentChartSensorId;
    document.getElementById('historySensorId').value = currentChartSensorId;
    loadChartHistory(currentChartSensorId);
  }
}

function updateKpiCounts() {
  const sensors = Object.values(sensorsMap);
  const total = sensors.length;
  let alertCount = 0;

  sensors.forEach((s) => {
    const card = document.getElementById(`scada-${s.id}`);
    if (card && card.classList.contains('crisis')) alertCount++;
  });

  document.getElementById('kpiTotalSensors').innerText = total;
  document.getElementById('kpiNormalSensors').innerText = Math.max(0, total - alertCount);
  document.getElementById('kpiAlertSensors').innerText = alertCount;
  document.getElementById('kpiTotalReadings').innerText = totalReadingsCount;
  document.getElementById('kpiPacketCount').innerText = totalReadingsCount;
}

function getSensorIcon(type) {
  switch ((type || '').toLowerCase()) {
    case 'temperature': return 'fa-temperature-half';
    case 'humidity': return 'fa-droplet';
    case 'gas': return 'fa-biohazard';
    case 'light': return 'fa-sun';
    case 'pressure': return 'fa-gauge-high';
    default: return 'fa-microchip';
  }
}

// Vẽ thẻ SCADA
function renderSensorCards() {
  const grid = document.getElementById('sensorCardsGrid');
  const sensors = Object.values(sensorsMap);
  if (!grid || sensors.length === 0) return;

  grid.innerHTML = '';
  sensors.forEach((s) => {
    const card = document.createElement('div');
    card.id = `scada-${s.id}`;
    card.className = 'scada-card';
    const iconClass = getSensorIcon(s.type);

    card.innerHTML = `
      <div class="scada-card-head">
        <div class="sensor-meta">
          <div class="type-icon-box"><i class="fa-solid ${iconClass}"></i></div>
          <div class="sensor-names">
            <h4>${s.name}</h4>
            <span class="sensor-id-tag">${s.id}</span>
          </div>
        </div>
        <span id="badge-${s.id}" class="scada-badge badge-safe">BÌNH THƯỜNG</span>
      </div>

      <div class="scada-gauge-body">
        <div class="scada-gauge-canvas-box">
          <svg class="radial-svg" viewBox="0 0 100 100">
            <circle class="gauge-bg" cx="50" cy="50" r="40" />
            <circle class="gauge-bar" id="gauge-${s.id}" cx="50" cy="50" r="40" />
          </svg>
          <span class="gauge-percent-text" id="gaugePct-${s.id}">50%</span>
        </div>

        <div class="scada-val-block">
          <div class="val-number" id="val-${s.id}">${s.value ?? '--'}</div>
          <div class="val-unit">${s.unit}</div>
          <div class="val-status-note" id="note-${s.id}"><span class="text-green">An toàn</span></div>
        </div>
      </div>

      <div class="scada-card-foot">
        <div class="threshold-indicator">
          Ngưỡng: <span>${s.min_threshold ?? '-'}</span> ~ <span>${s.max_threshold ?? '-'} ${s.unit}</span>
        </div>
        <div class="scada-time" id="time-${s.id}">${new Date().toLocaleTimeString()}</div>
      </div>
    `;
    grid.appendChild(card);

    if (s.value !== undefined) {
      updateSensorCard({ sensor_id: s.id, value: s.value, timestamp: new Date().toISOString(), is_alert: 0 });
    } else {
      loadLatestReading(s.id);
    }
  });
}

async function loadLatestReading(sensorId) {
  try {
    const res = await fetch(`/sensors/${sensorId}/readings/latest`);
    if (res.ok) {
      const data = await res.json();
      updateSensorCard(data);
      updateFloorplanNode(data);
    }
  } catch (err) {}
}

function updateSensorCard(data) {
  const valEl = document.getElementById(`val-${data.sensor_id}`);
  const timeEl = document.getElementById(`time-${data.sensor_id}`);
  const cardEl = document.getElementById(`scada-${data.sensor_id}`);
  const badgeEl = document.getElementById(`badge-${data.sensor_id}`);
  const gaugeBar = document.getElementById(`gauge-${data.sensor_id}`);
  const gaugePct = document.getElementById(`gaugePct-${data.sensor_id}`);
  const noteEl = document.getElementById(`note-${data.sensor_id}`);
  const sensor = sensorsMap[data.sensor_id];

  if (valEl) valEl.innerText = Number(data.value).toFixed(1);
  if (timeEl) timeEl.innerText = new Date(data.timestamp).toLocaleTimeString();

  if (gaugeBar && sensor) {
    let min = sensor.min_threshold !== null ? sensor.min_threshold : 0;
    let max = sensor.max_threshold !== null ? sensor.max_threshold : 100;
    let ratio = Math.min(1, Math.max(0, (data.value - min) / (max - min || 1)));
    let percent = Math.round(ratio * 100);

    const circumference = 251.2;
    gaugeBar.style.strokeDashoffset = circumference - (ratio * circumference);
    if (gaugePct) gaugePct.innerText = `${percent}%`;

    if (data.is_alert) {
      gaugeBar.classList.add('alert');
    } else {
      gaugeBar.classList.remove('alert');
    }
  }

  if (data.is_alert) {
    if (cardEl) cardEl.classList.add('crisis');
    if (badgeEl) {
      badgeEl.className = 'scada-badge badge-danger';
      badgeEl.innerText = 'VƯỢT NGƯỠNG';
    }
    if (noteEl) noteEl.innerHTML = `<span class="text-red">${data.alert_message || 'Báo động'}</span>`;
  } else {
    if (cardEl) cardEl.classList.remove('crisis');
    if (badgeEl) {
      badgeEl.className = 'scada-badge badge-safe';
      badgeEl.innerText = 'BÌNH THƯỜNG';
    }
    if (noteEl) noteEl.innerHTML = '<span class="text-green">An toàn</span>';
  }
}

function updateFloorplanNode(data) {
  const node = document.getElementById(`node-${data.sensor_id}`);
  const val = document.getElementById(`nodeVal-${data.sensor_id}`);
  const sensor = sensorsMap[data.sensor_id];

  if (val) val.innerText = `${Number(data.value).toFixed(1)} ${sensor ? sensor.unit : ''}`;
  if (node) node.classList.toggle('alert', !!data.is_alert);
}

function markFloorplanNodeAlert(sensorId, isAlert) {
  const node = document.getElementById(`node-${sensorId}`);
  if (node) node.classList.toggle('alert', isAlert);
}

function focusSensor(sensorId) {
  switchTab('tab-overview');
  const card = document.getElementById(`scada-${sensorId}`);
  if (card) {
    card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    card.style.transform = 'scale(1.05)';
    setTimeout(() => { card.style.transform = ''; }, 1000);
  }
}

// ================= CHART ENGINE ================= //
function initMainChart() {
  const el = document.getElementById('realtimeChart');
  if (!el) return;
  const ctx = el.getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 300);
  gradient.addColorStop(0, 'rgba(0, 210, 255, 0.45)');
  gradient.addColorStop(1, 'rgba(0, 210, 255, 0.0)');

  // Dữ liệu mẫu ban đầu
  const initialLabels = ['08:00', '08:05', '08:10', '08:15', '08:20', '08:25', '08:30'];
  const initialData = [24.5, 25.2, 26.0, 25.8, 26.5, 27.1, 26.8];

  realtimeChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: initialLabels,
      datasets: [
        { label: 'Số đo', borderColor: '#00d2ff', backgroundColor: gradient, fill: true, tension: 0.35, data: initialData, pointRadius: 3 },
        { label: 'Max', borderColor: '#ff3366', borderDash: [6, 6], fill: false, data: Array(7).fill(32) },
        { label: 'Min', borderColor: '#ffaa00', borderDash: [6, 6], fill: false, data: Array(7).fill(18) }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { grid: { color: 'rgba(255, 255, 255, 0.05)' }, ticks: { color: '#64748b' } },
        y: { grid: { color: 'rgba(255, 255, 255, 0.05)' }, ticks: { color: '#64748b' } }
      }
    }
  });
}

function initSubCharts() {
  const configs = [
    { id: 'subChartTemp', color: '#00d2ff', val: 26.5 },
    { id: 'subChartHum', color: '#38bdf8', val: 58 },
    { id: 'subChartGas', color: '#ff3366', val: 120 },
    { id: 'subChartLight', color: '#ffaa00', val: 450 }
  ];

  configs.forEach((cfg) => {
    const el = document.getElementById(cfg.id);
    if (!el) return;
    subCharts[cfg.id] = new Chart(el.getContext('2d'), {
      type: 'line',
      data: {
        labels: ['1', '2', '3', '4', '5'],
        datasets: [{ borderColor: cfg.color, fill: false, tension: 0.3, data: [cfg.val - 2, cfg.val + 1, cfg.val - 1, cfg.val + 2, cfg.val] }]
      },
      options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false } }, scales: { x: { display: false } } }
    });
  });
}

function updateSubCharts(data) {
  const chartMap = {
    'TEMP_ROOM_101': 'subChartTemp',
    'HUM_ROOM_101': 'subChartHum',
    'GAS_KITCHEN_01': 'subChartGas',
    'LIGHT_GARDEN_02': 'subChartLight'
  };
  const c = subCharts[chartMap[data.sensor_id]];
  if (c) {
    c.data.labels.push(new Date(data.timestamp).toLocaleTimeString());
    c.data.datasets[0].data.push(data.value);
    if (c.data.labels.length > 20) { c.data.labels.shift(); c.data.datasets[0].data.shift(); }
    c.update('none');
  }
}

async function loadChartHistory(sensorId) {
  if (!sensorId) return;
  try {
    const res = await fetch(`/sensors/${sensorId}/readings?limit=25`);
    if (res.ok) {
      const history = await res.json();
      realtimeChart.data.labels = [];
      realtimeChart.data.datasets[0].data = [];
      realtimeChart.data.datasets[1].data = [];
      realtimeChart.data.datasets[2].data = [];

      history.forEach((item) => {
        const timeStr = new Date(item.timestamp).toLocaleTimeString();
        realtimeChart.data.labels.push(timeStr);
        realtimeChart.data.datasets[0].data.push(item.value);
        realtimeChart.data.datasets[1].data.push(item.max_threshold);
        realtimeChart.data.datasets[2].data.push(item.min_threshold);
      });
      realtimeChart.update();
    }
  } catch (e) {}
}

function addPointToChart(data) {
  if (!realtimeChart) return;
  const timeStr = new Date(data.timestamp).toLocaleTimeString();
  realtimeChart.data.labels.push(timeStr);
  realtimeChart.data.datasets[0].data.push(data.value);
  realtimeChart.data.datasets[1].data.push(data.max_threshold);
  realtimeChart.data.datasets[2].data.push(data.min_threshold);
  if (realtimeChart.data.labels.length > 25) {
    realtimeChart.data.labels.shift();
    realtimeChart.data.datasets[0].data.shift();
    realtimeChart.data.datasets[1].data.shift();
    realtimeChart.data.datasets[2].data.shift();
  }
  realtimeChart.update('none');
}

function onSelectSensorForChart() {
  currentChartSensorId = document.getElementById('sensorSelectChart').value;
  loadChartHistory(currentChartSensorId);
}

function toggleChartPause() {
  isChartPaused = !isChartPaused;
  document.getElementById('chartPauseBtn').innerHTML = isChartPaused ? '<i class="fa-solid fa-play"></i>' : '<i class="fa-solid fa-pause"></i>';
}

function showLiveAlert(alert) {
  const banner = document.getElementById('liveAlertBanner');
  document.getElementById('bannerDetails').innerText = `CẢNH BÁO: ${alert.sensor_name || alert.sensor_id} - ${alert.alert_message} (${alert.value} ${alert.unit || ''})`;
  document.getElementById('bannerTime').innerText = new Date(alert.timestamp).toLocaleTimeString();
  banner.classList.remove('hidden');
}

function dismissBanner() { document.getElementById('liveAlertBanner').classList.add('hidden'); }

async function loadRecentAlerts() {
  try {
    const res = await fetch('/api/alerts?limit=15');
    if (res.ok) {
      const alerts = await res.json();
      const container = document.getElementById('alertsList');
      if (alerts && alerts.length > 0) {
        container.innerHTML = '';
        alerts.forEach(item => appendAlertToList(item, false));
      }
    }
  } catch (err) {}
}

function appendAlertToList(alert, prepend = true) {
  const container = document.getElementById('alertsList');
  if (container.querySelector('.alarm-empty')) container.innerHTML = '';
  const item = document.createElement('div');
  item.className = 'alarm-feed-row';
  item.innerHTML = `
    <div class="al-icon"><i class="fa-solid fa-triangle-exclamation"></i></div>
    <div class="al-body">
      <div class="al-header">
        <span class="al-title">${alert.sensor_name || alert.sensor_id}</span>
        <span class="al-time">${new Date(alert.timestamp).toLocaleTimeString()}</span>
      </div>
      <div class="al-text">Số đo: <strong>${alert.value} ${alert.unit || ''}</strong> • ${alert.alert_message}</div>
    </div>
  `;
  container.insertBefore(item, container.firstChild);
}

function clearAlertsList() {
  document.getElementById('alertsList').innerHTML = '<div class="alarm-empty"><i class="fa-solid fa-circle-check"></i><p>Nhật ký đã được làm trống</p></div>';
}

function appendPacketInspectorLog(data) {
  const box = document.getElementById('packetLogsBox');
  if (!box) return;
  packetLogsCount++;
  document.getElementById('terminalLogCount').innerText = `${packetLogsCount} messages`;
  if (box.querySelector('.term-dim')) box.innerHTML = '';

  const line = document.createElement('div');
  line.className = 'term-line';
  line.innerHTML = `
    <span class="term-time">[${new Date().toISOString().substring(11, 19)}]</span>
    <span class="term-badge tb-amqp">AMQP::MSG</span>
    <span class="term-json">{ sensor: "${data.sensor_id}", val: ${data.value}, is_alert: ${data.is_alert || false} }</span>
  `;
  box.insertBefore(line, box.firstChild);
  if (box.children.length > 50) box.removeChild(box.lastChild);
}

function clearPacketInspector() {
  document.getElementById('packetLogsBox').innerHTML = '<div class="term-line term-dim">Đã làm trống dòng log gói tin...</div>';
  packetLogsCount = 0;
  document.getElementById('terminalLogCount').innerText = '0 messages';
}

// ================= LIVE DEMO TICKER KHI OFFLINE / FILE:// ================= //
function startDemoAutoTicker() {
  localSimInterval = setInterval(() => {
    Object.values(sensorsMap).forEach(s => {
      let offset = (Math.random() - 0.5) * 1.5;
      let cur = s.value !== undefined ? s.value : (s.min_threshold + s.max_threshold) / 2;
      let nextVal = Number((cur + offset).toFixed(1));
      s.value = nextVal;

      let isAlert = (s.max_threshold && nextVal > s.max_threshold) || (s.min_threshold && nextVal < s.min_threshold);
      handleIncomingReading({
        sensor_id: s.id,
        sensor_name: s.name,
        value: nextVal,
        min_threshold: s.min_threshold,
        max_threshold: s.max_threshold,
        is_alert: isAlert ? 1 : 0,
        alert_message: isAlert ? 'Vượt ngưỡng an toàn' : null,
        timestamp: new Date().toISOString()
      });
    });
  }, 2500);
}

// Nút Phát Số Đo
function toggleWebSimulator() {
  const btn = document.getElementById('btnToggleSim');
  if (localSimInterval) {
    clearInterval(localSimInterval);
    localSimInterval = null;
    btn.classList.remove('active');
    btn.innerHTML = '<i class="fa-solid fa-play"></i> Phát Số Đo';
    showToast('Đã dừng phát dữ liệu', 'warning');
  } else {
    btn.classList.add('active');
    btn.innerHTML = '<i class="fa-solid fa-stop"></i> Đang Phát...';
    startDemoAutoTicker();
    showToast('🚀 Đang truyền số đo liên tục mỗi 2.5s', 'info');
  }
}

// Nút Tạo Sự Cố Vượt Ngưỡng (Crisis Simulation)
function triggerSimulatedCrisis() {
  showToast('🚨 KÍCH HOẠT SỰ CỐ: Quá nhiệt phòng máy chủ & Rò rỉ khí gas!', 'danger');
  const temp = sensorsMap['TEMP_ROOM_101'];
  const gas = sensorsMap['GAS_KITCHEN_01'];

  if (temp) {
    handleIncomingReading({
      sensor_id: temp.id,
      sensor_name: temp.name,
      value: (temp.max_threshold || 32) + 7.5,
      min_threshold: temp.min_threshold,
      max_threshold: temp.max_threshold,
      is_alert: 1,
      alert_message: 'Nhiệt độ vượt 39.5 °C!',
      timestamp: new Date().toISOString()
    });
    handleIncomingAlert({
      sensor_id: temp.id,
      sensor_name: temp.name,
      value: 39.5,
      unit: '°C',
      alert_message: 'Nhiệt độ vượt ngưỡng tới 39.5 °C!'
    });
  }

  if (gas) {
    handleIncomingReading({
      sensor_id: gas.id,
      sensor_name: gas.name,
      value: 380,
      min_threshold: gas.min_threshold,
      max_threshold: gas.max_threshold,
      is_alert: 1,
      alert_message: 'Khí gas đạt 380 ppm!',
      timestamp: new Date().toISOString()
    });
  }
}

// Tra cứu lịch sử & CSV
async function searchHistory(e) {
  e.preventDefault();
  const sensorId = document.getElementById('historySensorId').value;
  const tbody = document.getElementById('historyTableBody');
  if (!sensorId) return alert('Vui lòng chọn cảm biến');

  tbody.innerHTML = '<tr><td colspan="7" class="text-center-dim"><i class="fa-solid fa-spinner fa-spin"></i> Đang tải...</td></tr>';

  try {
    const res = await fetch(`/sensors/${sensorId}/readings?limit=30`);
    if (res.ok) {
      const data = await res.json();
      lastQueriedHistory = data;
      renderHistoryTable(data);
    } else throw new Error();
  } catch (err) {
    // Mock sample history if backend not running
    const s = sensorsMap[sensorId] || DEFAULT_SENSORS[0];
    const mock = [];
    for (let i = 0; i < 15; i++) {
      mock.push({
        id: 100 + i,
        timestamp: new Date(Date.now() - i * 60000).toISOString(),
        sensor_id: s.id,
        sensor_name: s.name,
        value: Number((s.value || 25 + (Math.random() - 0.5) * 4).toFixed(1)),
        unit: s.unit,
        min_threshold: s.min_threshold,
        max_threshold: s.max_threshold,
        is_alert: i % 4 === 0 ? 1 : 0,
        alert_message: i % 4 === 0 ? 'Vượt ngưỡng an toàn' : null
      });
    }
    lastQueriedHistory = mock;
    renderHistoryTable(mock);
  }
}

function renderHistoryTable(data) {
  const tbody = document.getElementById('historyTableBody');
  if (data.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="text-center-dim">Không có dữ liệu</td></tr>';
    return;
  }
  tbody.innerHTML = '';
  data.forEach((row) => {
    const isAlert = row.is_alert === 1;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td style="font-family: var(--font-mono)">#${row.id}</td>
      <td>${new Date(row.timestamp).toLocaleString()}</td>
      <td style="font-family: var(--font-mono); color: #00d2ff">${row.sensor_id}</td>
      <td><strong>${row.sensor_name || row.sensor_id}</strong></td>
      <td><strong style="color: #ffffff">${row.value}</strong> <small style="color:#94a3b8">${row.unit || ''}</small></td>
      <td>${row.min_threshold !== null ? row.min_threshold : '-'} ~ ${row.max_threshold !== null ? row.max_threshold : '-'}</td>
      <td><span class="scada-badge ${isAlert ? 'badge-danger' : 'badge-safe'}">${isAlert ? row.alert_message || 'CẢNH BÁO' : 'BÌNH THƯỜNG'}</span></td>
    `;
    tbody.appendChild(tr);
  });
}

function exportToCSV() {
  if (!lastQueriedHistory.length) return alert('Vui lòng bấm Tra Cứu trước khi xuất CSV');
  let csv = 'data:text/csv;charset=utf-8,ID,Time,SensorID,Name,Value,Unit,Min,Max,Status\r\n';
  lastQueriedHistory.forEach(r => {
    csv += `${r.id},"${new Date(r.timestamp).toLocaleString()}",${r.sensor_id},"${r.sensor_name || ''}",${r.value},"${r.unit || ''}",${r.min_threshold ?? ''},${r.max_threshold ?? ''},${r.is_alert === 1 ? 'ALERT' : 'OK'}\r\n`;
  });
  const link = document.createElement('a');
  link.setAttribute('href', encodeURI(csv));
  link.setAttribute('download', `iot_report_${Date.now()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  showToast('Đã xuất báo cáo CSV thành công!', 'info');
}

async function handleCreateSensor(e) {
  e.preventDefault();
  const payload = {
    id: document.getElementById('sensorId').value.trim(),
    name: document.getElementById('sensorName').value.trim(),
    type: document.getElementById('sensorType').value,
    unit: document.getElementById('sensorUnit').value.trim(),
    min_threshold: document.getElementById('sensorMin').value !== '' ? Number(document.getElementById('sensorMin').value) : null,
    max_threshold: document.getElementById('sensorMax').value !== '' ? Number(document.getElementById('sensorMax').value) : null,
    description: document.getElementById('sensorDesc').value.trim(),
    value: 25.0
  };

  try {
    const res = await fetch('/sensors', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error();
  } catch (err) {
    sensorsMap[payload.id] = payload;
  }

  showToast(`Đã thêm cảm biến [${payload.id}]`, 'info');
  document.getElementById('addSensorForm').reset();
  closeModal('addSensorModal');
  renderSensorCards();
  populateSensorDropdowns();
  updateKpiCounts();
}

function populateSensorDropdowns() {
  const chartSelect = document.getElementById('sensorSelectChart');
  const historySelect = document.getElementById('historySensorId');
  if (!chartSelect || !historySelect) return;

  chartSelect.innerHTML = '';
  historySelect.innerHTML = '<option value="">-- Chọn cảm biến --</option>';

  Object.values(sensorsMap).forEach(s => {
    chartSelect.innerHTML += `<option value="${s.id}">${s.name} (${s.id})</option>`;
    historySelect.innerHTML += `<option value="${s.id}">${s.name} (${s.id})</option>`;
  });
}

function switchTab(tabId) {
  document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(b => b.classList.remove('active'));
  const target = document.getElementById(tabId);
  if (target) target.classList.add('active');
  const btn = Array.from(document.querySelectorAll('.nav-item')).find(b => b.getAttribute('onclick')?.includes(tabId));
  if (btn) btn.classList.add('active');
}

function openModal(id) { document.getElementById(id).classList.add('show'); }
function closeModal(id) { document.getElementById(id).classList.remove('show'); }

function showToast(msg, type = 'info') {
  const area = document.getElementById('toastArea');
  if (!area) return;
  const t = document.createElement('div');
  t.className = `toast-msg ${type === 'danger' ? 'danger' : ''}`;
  t.innerHTML = `<i class="fa-solid ${type === 'danger' ? 'fa-triangle-exclamation' : 'fa-circle-info'}"></i> <span>${msg}</span>`;
  area.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, 4000);
}
