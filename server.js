require('dotenv').config();
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const path = require('path');

const db = require('./database');
const { publishSensorReading, startMonitorWorker } = require('./rabbitmq');

const app = express();
const server = http.createServer(app);

// Cấu hình Socket.io cho phép kết nối thời gian thực
const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  }
});

// Middleware
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ============================================================== //
//                        REST API ROUTES                         //
// ============================================================== //

/**
 * 1. POST /sensors
 * Đăng ký thông tin cảm biến mới hoặc cập nhật cấu hình ngưỡng
 * Body: { id, name, type, unit, min_threshold, max_threshold, description }
 */
app.post('/sensors', (req, res) => {
  const { id, name, type, unit, min_threshold, max_threshold, description } = req.body;

  if (!id || !name || !type || !unit) {
    return res.status(400).json({
      error: 'Thiếu thông tin bắt buộc: id, name, type, unit'
    });
  }

  const sensor = {
    id: String(id).trim(),
    name: String(name).trim(),
    type: String(type).trim(),
    unit: String(unit).trim(),
    min_threshold: min_threshold !== undefined && min_threshold !== '' ? Number(min_threshold) : null,
    max_threshold: max_threshold !== undefined && max_threshold !== '' ? Number(max_threshold) : null,
    description: description || ''
  };

  db.createSensor(sensor, (err, created) => {
    if (err) {
      console.error('Lỗi khi tạo cảm biến:', err.message);
      return res.status(500).json({ error: 'Không thể lưu thông tin cảm biến' });
    }
    // Thông báo realtime cho Dashboard có cảm biến mới
    io.emit('sensor_created', created);
    return res.status(201).json({
      message: 'Đăng ký cảm biến thành công',
      data: created
    });
  });
});

/**
 * 2. GET /sensors
 * Lấy danh sách tất cả cảm biến đã đăng ký trong hệ thống
 */
app.get('/sensors', (req, res) => {
  db.getAllSensors((err, sensors) => {
    if (err) {
      return res.status(500).json({ error: 'Không thể tải danh sách cảm biến' });
    }
    res.json(sensors);
  });
});

/**
 * 3. GET /sensors/:id
 * Lấy thông tin chi tiết một cảm biến
 */
app.get('/sensors/:id', (req, res) => {
  db.getSensorById(req.params.id, (err, sensor) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!sensor) return res.status(404).json({ error: 'Không tìm thấy cảm biến' });
    res.json(sensor);
  });
});

/**
 * 4. POST /sensors/:id/readings
 * Tiếp nhận dữ liệu đo từ cảm biến giả lập, đẩy vào hàng đợi RabbitMQ
 * Body: { value, timestamp }
 */
app.post('/sensors/:id/readings', async (req, res) => {
  const sensorId = req.params.id;
  const { value, timestamp } = req.body;

  if (value === undefined || isNaN(Number(value))) {
    return res.status(400).json({ error: 'Giá trị đo (value) không hợp lệ' });
  }

  // Kiểm tra cảm biến đã được đăng ký hay chưa
  db.getSensorById(sensorId, async (err, sensor) => {
    if (err) return res.status(500).json({ error: 'Lỗi truy vấn cơ sở dữ liệu' });
    if (!sensor) {
      return res.status(404).json({
        error: `Cảm biến với ID [${sensorId}] chưa được đăng ký trong hệ thống`
      });
    }

    // Đóng gói payload gửi vào hàng đợi RabbitMQ
    const readingPayload = {
      sensor_id: sensor.id,
      sensor_name: sensor.name,
      sensor_type: sensor.type,
      unit: sensor.unit,
      value: Number(value),
      min_threshold: sensor.min_threshold,
      max_threshold: sensor.max_threshold,
      timestamp: timestamp || new Date().toISOString()
    };

    try {
      // Đưa dữ liệu đo vào hàng đợi RabbitMQ để xử lý bất đồng bộ
      await publishSensorReading(readingPayload);

      return res.status(202).json({
        status: 'queued',
        message: 'Dữ liệu đo đã được đưa vào hàng đợi RabbitMQ để xử lý',
        reading: readingPayload
      });
    } catch (publishErr) {
      return res.status(503).json({
        error: 'Hệ thống hàng đợi RabbitMQ hiện không sẵn sàng',
        details: publishErr.message
      });
    }
  });
});

/**
 * 5. GET /sensors/:id/readings/latest
 * Tra cứu dữ liệu đo gần nhất của một cảm biến
 */
app.get('/sensors/:id/readings/latest', (req, res) => {
  db.getLatestReading(req.params.id, (err, reading) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!reading) {
      return res.status(404).json({ message: 'Chưa có dữ liệu đo nào cho cảm biến này' });
    }
    res.json(reading);
  });
});

/**
 * 6. GET /sensors/:id/readings
 * Tra cứu lịch sử dữ liệu theo khoảng thời gian (Query: from, to, limit)
 */
app.get('/sensors/:id/readings', (req, res) => {
  const { from, to, limit } = req.query;
  db.getReadingsHistory(req.params.id, { from, to, limit }, (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(rows);
  });
});

/**
 * 7. GET /api/alerts
 * Lấy danh sách các cảnh báo vi phạm ngưỡng gần đây
 */
app.get('/api/alerts', (req, res) => {
  const limit = req.query.limit || 30;
  db.getRecentAlerts(limit, (err, alerts) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json(alerts);
  });
});

// ============================================================== //
//       MONITOR WORKER (Xử lý hàng đợi RabbitMQ -> Database)     //
// ============================================================== //

/**
 * Worker tiêu thụ message từ RabbitMQ:
 * 1. Kiểm tra ngưỡng cảnh báo (min_threshold, max_threshold).
 * 2. Lưu kết quả đo và cờ cảnh báo vào SQLite Database.
 * 3. Gửi thông báo / cảnh báo Realtime tới Dashboard Client qua Socket.io.
 */
async function processSensorReading(payload) {
  const { sensor_id, value, min_threshold, max_threshold, unit, sensor_name, timestamp } = payload;

  let isAlert = false;
  let alertMessage = null;

  // Kiểm tra ngưỡng cảnh báo
  if (max_threshold !== null && max_threshold !== undefined && value > max_threshold) {
    isAlert = true;
    alertMessage = `Vượt ngưỡng tối đa (${value} ${unit} > ${max_threshold} ${unit})`;
  } else if (min_threshold !== null && min_threshold !== undefined && value < min_threshold) {
    isAlert = true;
    alertMessage = `Thấp hơn ngưỡng tối thiểu (${value} ${unit} < ${min_threshold} ${unit})`;
  }

  const readingRecord = {
    sensor_id,
    value,
    min_threshold,
    max_threshold,
    is_alert: isAlert ? 1 : 0,
    alert_message: alertMessage,
    timestamp: timestamp || new Date().toISOString()
  };

  // Lưu vào Database
  db.saveReading(readingRecord, (err, savedRecord) => {
    if (err) {
      console.error('❌ Lỗi khi lưu bản ghi đo vào SQLite:', err.message);
      return;
    }

    const eventData = {
      ...savedRecord,
      sensor_name: sensor_name || sensor_id,
      unit: unit || ''
    };

    // 1. Phát sự kiện cập nhật dữ liệu đo cho Dashboard Client
    io.emit('reading_update', eventData);

    // 2. Phát sự kiện cảnh báo khẩn cấp khi giá trị vượt ngưỡng
    if (isAlert) {
      console.warn(`🚨 [CẢNH BÁO VƯỢT NGƯỠNG] ${sensor_name || sensor_id}: ${alertMessage}`);
      io.emit('sensor_alert', {
        id: savedRecord.id,
        sensor_id,
        sensor_name: sensor_name || sensor_id,
        value,
        unit,
        min_threshold,
        max_threshold,
        alert_message: alertMessage,
        timestamp: savedRecord.timestamp
      });
    }
  });
}

// Khởi động Monitor Worker
startMonitorWorker(processSensorReading);

// ============================================================== //
//                    SOCKET.IO CONNECTION                        //
// ============================================================== //
io.on('connection', (socket) => {
  console.log(`🔌 Client giám sát đã kết nối: [${socket.id}]`);

  socket.on('disconnect', () => {
    console.log(`🔌 Client giám sát đã ngắt kết nối: [${socket.id}]`);
  });
});

// ============================================================== //
//                        KHỞI CHẠY SERVER                        //
// ============================================================== //
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`====================================================`);
  console.log(`🚀 Hệ thống giám sát cảm biến IoT đang chạy tại:`);
  console.log(`🌐 Dashboard UI: http://localhost:${PORT}`);
  console.log(`📡 Sensor API:  http://localhost:${PORT}/sensors`);
  console.log(`====================================================`);
});
