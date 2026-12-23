// IoT Ultra Command Center - SignalR Client Logic (.NET 10)
const API_BASE = "http://localhost:5000";

const connection = new signalR.HubConnectionBuilder()
  .withUrl("/sensorHub")
  .withAutomaticReconnect([0, 2000, 5000, 10000])
  .build();

let sensorsMap = {};
let currentChartSensorId = null;
let realtimeChart = null;
let subCharts = {};
let isChartPaused = false;
let audioAlertEnabled = true;
let voiceAlertEnabled = true;
let totalReadingsCount = 0;
let packetLogsCount = 0;
let lastQueriedHistory = [];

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
    gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.4);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + 0.4);
  } catch (e) {}
}

let cachedViVoice = null;
function loadVietnameseVoice() {
  if (!window.speechSynthesis) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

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
  document.getElementById('audioToggleBtn').classList.toggle('active', audioAlertEnabled);
}

function toggleVoiceAlert() {
  voiceAlertEnabled = !voiceAlertEnabled;
  document.getElementById('voiceToggleBtn').classList.toggle('active', voiceAlertEnabled);
  if (voiceAlertEnabled) {
    speakAlert('Đã bật cảnh báo giọng nói tiếng Việt');
  } else if (window.speechSynthesis) {
    window.speechSynthesis.cancel();
  }
}

// ================= SIGNALR EVENTS ================= //
connection.onreconnecting(() => {
  document.getElementById('socketStatusText').innerText = 'Đang kết nối lại...';
});

connection.onreconnected(() => {
  document.getElementById('socketStatusText').innerText = 'SignalR Online';
});

connection.onclose(() => {
  document.getElementById('socketStatusText').innerText = 'Mất kết nối';
});

connection.on("ReadingUpdate", (data) => {
  totalReadingsCount++;
  updateKpiCounts();

  const normalized = {
    sensor_id: data.sensorId || data.SensorId,
    sensor_name: data.sensorName || data.SensorName,
    value: data.value !== undefined ? data.value : data.Value,
    min_threshold: data.minThreshold || data.MinThreshold,
    max_threshold: data.maxThreshold || data.MaxThreshold,
    timestamp: data.timestamp || data.Timestamp
  };

  updateSensorCard(normalized);
  updateFloorplanNode(normalized);
  appendPacketInspectorLog(normalized);
  updateSubCharts(normalized);

  if (normalized.sensor_id === currentChartSensorId && !isChartPaused) {
    addPointToChart(normalized);
  }
});

connection.on("SensorAlert", (data) => {
  playAlertBeep();
  const alert = {
    sensor_id: data.sensorId || data.SensorId,
    sensor_name: data.sensorName || data.SensorName,
    value: data.value !== undefined ? data.value : data.Value,
    unit: data.unit || data.Unit,
    alert_message: data.alertMessage || data.AlertMessage,
    timestamp: data.timestamp || data.Timestamp
  };

  speakAlert(`Cảnh báo! Cảm biến ${alert.sensor_name} đã ${alert.alert_message}`);
  showLiveAlert(alert);
  appendAlertToList(alert);
  markFloorplanNodeAlert(alert.sensor_id, true);
  showToast(`🚨 CẢNH BÁO: ${alert.sensor_name} (${alert.alert_message})`, 'danger');
  updateKpiCounts();
});

document.addEventListener("DOMContentLoaded", async () => {
  initMainChart();
  initSubCharts();
  await startSignalR();
  await loadSensors();
});

async function startSignalR() {
  try {
    await connection.start();
    document.getElementById('socketStatusText').innerText = 'SignalR Online';
  } catch (err) {
    setTimeout(startSignalR, 3000);
  }
}

async function loadSensors() {
  try {
    const res = await fetch(`${API_BASE}/sensors`);
    if (!res.ok) return;
    const sensors = await res.json();
    sensorsMap = {};
    sensors.forEach((s) => {
      sensorsMap[s.id] = s;
    });

    populateSensorDropdowns();
    renderSensorCards();
    updateKpiCounts();

    if (sensors.length > 0) {
      currentChartSensorId = sensors[0].id;
      document.getElementById('sensorSelectChart').value = currentChartSensorId;
      document.getElementById('historySensorId').value = currentChartSensorId;
      loadChartHistory(currentChartSensorId);
    }
  } catch (err) {}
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
    default: return 'fa-microchip';
  }
}

function renderSensorCards() {
  const grid = document.getElementById('sensorCardsGrid');
  const sensors = Object.values(sensorsMap);
  if (sensors.length === 0) return;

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
          <span class="gauge-percent-text" id="gaugePct-${s.id}">0%</span>
        </div>

        <div class="scada-val-block">
          <div class="val-number" id="val-${s.id}">--</div>
          <div class="val-unit">${s.unit}</div>
          <div class="val-status-note" id="note-${s.id}">Đang kết nối...</div>
        </div>
      </div>

      <div class="scada-card-foot">
        <div class="threshold-indicator">
          Ngưỡng: <span>${s.minThreshold ?? '-'}</span> ~ <span>${s.maxThreshold ?? '-'} ${s.unit}</span>
        </div>
        <div class="scada-time" id="time-${s.id}">--:--:--</div>
      </div>
    `;
    grid.appendChild(card);
    loadLatestReading(s.id);
  });
}

async function loadLatestReading(sensorId) {
  try {
    const res = await fetch(`${API_BASE}/sensors/${sensorId}/readings/latest`);
    if (res.ok) {
      const data = await res.json();
      updateSensorCard({
        sensor_id: data.sensorId || data.SensorId,
        value: data.value ?? data.Value,
        timestamp: data.timestamp ?? data.Timestamp,
        is_alert: data.isAlert ?? data.IsAlert
      });
    }
  } catch (e) {}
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

  if (valEl && data.value !== undefined) valEl.innerText = Number(data.value).toFixed(1);
  if (timeEl && data.timestamp) timeEl.innerText = new Date(data.timestamp).toLocaleTimeString();

  if (gaugeBar && sensor) {
    let min = sensor.minThreshold !== null ? sensor.minThreshold : 0;
    let max = sensor.maxThreshold !== null ? sensor.maxThreshold : 100;
    let ratio = Math.min(1, Math.max(0, (data.value - min) / (max - min || 1)));
    let percent = Math.round(ratio * 100);

    const circumference = 251.2;
    gaugeBar.style.strokeDashoffset = circumference - (ratio * circumference);
    if (gaugePct) gaugePct.innerText = `${percent}%`;
    gaugeBar.classList.toggle('alert', !!data.is_alert);
  }

  if (data.is_alert) {
    if (cardEl) cardEl.classList.add('crisis');
    if (badgeEl) {
      badgeEl.className = 'scada-badge badge-danger';
      badgeEl.innerText = 'VƯỢT NGƯỠNG';
    }
    if (noteEl) noteEl.innerHTML = '<span class="text-red">Báo động</span>';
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

// ================= CHARTS ================= //
function initMainChart() {
  const ctx = document.getElementById('realtimeChart').getContext('2d');
  const gradient = ctx.createLinearGradient(0, 0, 0, 300);
  gradient.addColorStop(0, 'rgba(0, 210, 255, 0.45)');
  gradient.addColorStop(1, 'rgba(0, 210, 255, 0.0)');

  realtimeChart = new Chart(ctx, {
    type: 'line',
    data: {
      labels: [],
      datasets: [
        { label: 'Số đo', borderColor: '#00d2ff', backgroundColor: gradient, fill: true, tension: 0.35, data: [] },
        { label: 'Max', borderColor: '#ff3366', borderDash: [6, 6], fill: false, data: [] },
        { label: 'Min', borderColor: '#ffaa00', borderDash: [6, 6], fill: false, data: [] }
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
    { id: 'subChartTemp', color: '#00d2ff' },
    { id: 'subChartHum', color: '#38bdf8' },
    { id: 'subChartGas', color: '#ff3366' },
    { id: 'subChartLight', color: '#ffaa00' }
  ];

  configs.forEach((cfg) => {
    const el = document.getElementById(cfg.id);
    if (!el) return;
    subCharts[cfg.id] = new Chart(el.getContext('2d'), {
      type: 'line',
      data: { labels: [], datasets: [{ borderColor: cfg.color, fill: false, data: [] }] },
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
    const res = await fetch(`${API_BASE}/sensors/${sensorId}/readings?limit=25`);
    if (!res.ok) return;
    const history = await res.json();

    realtimeChart.data.labels = [];
    realtimeChart.data.datasets[0].data = [];
    realtimeChart.data.datasets[1].data = [];
    realtimeChart.data.datasets[2].data = [];

    history.forEach((item) => {
      const timeStr = new Date(item.timestamp || item.Timestamp).toLocaleTimeString();
      realtimeChart.data.labels.push(timeStr);
      realtimeChart.data.datasets[0].data.push(item.value ?? item.Value);
      realtimeChart.data.datasets[1].data.push(item.maxThreshold ?? item.MaxThreshold);
      realtimeChart.data.datasets[2].data.push(item.minThreshold ?? item.MinThreshold);
    });
    realtimeChart.update();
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

function appendAlertToList(alert) {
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
    <span class="term-badge tb-amqp">SIGNALR::EVENT</span>
    <span class="term-json">{ sensor: "${data.sensor_id}", val: ${data.value} }</span>
  `;
  box.insertBefore(line, box.firstChild);
  if (box.children.length > 50) box.removeChild(box.lastChild);
}

function clearPacketInspector() {
  document.getElementById('packetLogsBox').innerHTML = '<div class="term-line term-dim">Đã làm trống dòng log gói tin...</div>';
  packetLogsCount = 0;
  document.getElementById('terminalLogCount').innerText = '0 messages';
}

async function triggerSimulatedCrisis() {
  showToast('⚠️ Đang kích hoạt sự cố quá nhiệt phòng máy chủ!', 'danger');
  const temp = sensorsMap['TEMP_ROOM_101'] || Object.values(sensorsMap)[0];
  if (temp) {
    await fetch(`${API_BASE}/sensors/${temp.id}/readings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ value: (temp.maxThreshold || 32) + 7.5, timestamp: new Date().toISOString() })
    });
  }
}

// History & CSV
async function searchHistory(e) {
  e.preventDefault();
  const sensorId = document.getElementById('historySensorId').value;
  const from = document.getElementById('historyFrom').value;
  const to = document.getElementById('historyTo').value;
  const limit = document.getElementById('historyLimit').value;
  const filterAlertOnly = document.getElementById('historyFilterAlertOnly').value;
  const tbody = document.getElementById('historyTableBody');

  if (!sensorId) return alert('Vui lòng chọn cảm biến');
  tbody.innerHTML = '<tr><td colspan="7" class="text-center-dim">Đang tải...</td></tr>';

  let url = `${API_BASE}/sensors/${sensorId}/readings?limit=${limit}`;
  if (from) url += `&from=${encodeURIComponent(new Date(from).toISOString())}`;
  if (to) url += `&to=${encodeURIComponent(new Date(to).toISOString())}`;

  try {
    const res = await fetch(url);
    let data = await res.json();
    if (filterAlertOnly === 'alert') data = data.filter(r => (r.isAlert ?? r.IsAlert) === true);
    lastQueriedHistory = data;

    if (data.length === 0) {
      tbody.innerHTML = '<tr><td colspan="7" class="text-center-dim">Không có dữ liệu</td></tr>';
      return;
    }

    tbody.innerHTML = '';
    data.forEach((row) => {
      const isAlert = (row.isAlert ?? row.IsAlert) === true;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td style="font-family: var(--font-mono)">#${row.id || row.Id}</td>
        <td>${new Date(row.timestamp || row.Timestamp).toLocaleString()}</td>
        <td style="font-family: var(--font-mono); color: #00d2ff">${row.sensorId || row.SensorId}</td>
        <td><strong>${row.sensorId || row.SensorId}</strong></td>
        <td><strong>${row.value ?? row.Value}</strong></td>
        <td>${row.minThreshold ?? '-'} ~ ${row.maxThreshold ?? '-'}</td>
        <td><span class="scada-badge ${isAlert ? 'badge-danger' : 'badge-safe'}">${isAlert ? 'CẢNH BÁO' : 'BÌNH THƯỜNG'}</span></td>
      `;
      tbody.appendChild(tr);
    });
  } catch (e) {
    tbody.innerHTML = `<tr><td colspan="7" class="text-center-dim text-red">Lỗi tải dữ liệu</td></tr>`;
  }
}

function exportToCSV() {
  if (!lastQueriedHistory.length) return alert('Vui lòng tra cứu trước khi xuất CSV');
  let csv = 'data:text/csv;charset=utf-8,ID,Time,Sensor,Value,Min,Max,Status\r\n';
  lastQueriedHistory.forEach(r => {
    csv += `${r.id || r.Id},"${new Date(r.timestamp || r.Timestamp).toLocaleString()}",${r.sensorId || r.SensorId},${r.value ?? r.Value},${r.minThreshold ?? ''},${r.maxThreshold ?? ''},${(r.isAlert ?? r.IsAlert) ? 'ALERT' : 'OK'}\r\n`;
  });
  const link = document.createElement('a');
  link.setAttribute('href', encodeURI(csv));
  link.setAttribute('download', `iot_report_${Date.now()}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
}

async function handleCreateSensor(e) {
  e.preventDefault();
  const payload = {
    id: document.getElementById('sensorId').value.trim(),
    name: document.getElementById('sensorName').value.trim(),
    type: document.getElementById('sensorType').value,
    unit: document.getElementById('sensorUnit').value.trim(),
    minThreshold: document.getElementById('sensorMin').value !== '' ? Number(document.getElementById('sensorMin').value) : null,
    maxThreshold: document.getElementById('sensorMax').value !== '' ? Number(document.getElementById('sensorMax').value) : null,
    description: document.getElementById('sensorDesc')?.value?.trim() || ''
  };

  try {
    const res = await fetch(`${API_BASE}/sensors`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    if (!res.ok) throw new Error('Thất bại');
    showToast(`Đã thêm cảm biến [${payload.id}]`, 'info');
    document.getElementById('addSensorForm').reset();
    closeModal('addSensorModal');
    await loadSensors();
  } catch (e) { alert(e.message); }
}

function populateSensorDropdowns() {
  const chartSelect = document.getElementById('sensorSelectChart');
  const historySelect = document.getElementById('historySensorId');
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
  const t = document.createElement('div');
  t.className = `toast-msg ${type === 'danger' ? 'danger' : ''}`;
  t.innerHTML = `<i class="fa-solid ${type === 'danger' ? 'fa-triangle-exclamation' : 'fa-circle-info'}"></i> <span>${msg}</span>`;
  area.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; setTimeout(() => t.remove(), 300); }, 4000);
}
