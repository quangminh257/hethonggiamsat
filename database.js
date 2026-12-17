const sqlite3 = require('sqlite3').verbose();
const path = require('path');

const dbPath = path.join(__dirname, 'iot_sensor.db');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('❌ Lỗi kết nối SQLite:', err.message);
  } else {
    console.log('✅ Đã kết nối cơ sở dữ liệu SQLite (iot_sensor.db)');
  }
});

// Khởi tạo bảng dữ liệu
db.serialize(() => {
  // Bảng cảm biến (sensors): lưu thông tin cấu hình và ngưỡng
  db.run(`
    CREATE TABLE IF NOT EXISTS sensors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      zone TEXT DEFAULT 'A',
      unit TEXT NOT NULL,
      min_threshold REAL,
      max_threshold REAL,
      description TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Bổ sung cột zone nếu database đã tồn tại từ phiên bản trước
  db.all(`PRAGMA table_info(sensors)`, [], (err, cols) => {
    if (!err && Array.isArray(cols) && !cols.some((c) => c.name === 'zone')) {
      db.run(`ALTER TABLE sensors ADD COLUMN zone TEXT DEFAULT 'A'`);
    }
  });

  // Bảng dữ liệu đo (readings): lưu giá trị, thời điểm, trạng thái cảnh báo
  db.run(`
    CREATE TABLE IF NOT EXISTS readings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      sensor_id TEXT NOT NULL,
      value REAL NOT NULL,
      min_threshold REAL,
      max_threshold REAL,
      is_alert INTEGER DEFAULT 0,
      alert_message TEXT,
      timestamp DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (sensor_id) REFERENCES sensors(id)
    )
  `);

  // Tạo index tăng tốc truy vấn theo sensor_id và timestamp
  db.run(`CREATE INDEX IF NOT EXISTS idx_readings_sensor_time ON readings(sensor_id, timestamp)`);
});

// ================= CÁC HÀM XỬ LÝ SENSORS ================= //

// 1. Đăng ký / thêm cảm biến mới
function createSensor(sensor, callback) {
  const { id, name, type, zone, unit, min_threshold, max_threshold, description } = sensor;
  const sql = `
    INSERT OR REPLACE INTO sensors (id, name, type, zone, unit, min_threshold, max_threshold, description)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const resolvedZone = zone || 'A';
  db.run(sql, [id, name, type, resolvedZone, unit, min_threshold, max_threshold, description || ''], function (err) {
    if (callback) callback(err, { id, ...sensor, zone: resolvedZone });
  });
}

// 2. Lấy danh sách tất cả cảm biến
function getAllSensors(callback) {
  db.all(`SELECT * FROM sensors ORDER BY created_at DESC`, [], callback);
}

// 3. Lấy thông tin 1 cảm biến theo ID
function getSensorById(id, callback) {
  db.get(`SELECT * FROM sensors WHERE id = ?`, [id], callback);
}

// 3b. Cập nhật cấu hình cảm biến theo ID
function updateSensor(id, sensor, callback) {
  const { name, type, zone, unit, min_threshold, max_threshold, description } = sensor;
  const sql = `
    UPDATE sensors
    SET name = ?, type = ?, zone = ?, unit = ?, min_threshold = ?, max_threshold = ?, description = ?
    WHERE id = ?
  `;
  const resolvedZone = zone || 'A';
  db.run(sql, [name, type, resolvedZone, unit, min_threshold, max_threshold, description || '', id], function (err) {
    if (err) return callback && callback(err);
    if (this.changes === 0) return callback && callback(null, null);
    getSensorById(id, callback);
  });
}

// 3c. Xóa cảm biến và lịch sử đo liên quan
function deleteSensor(id, callback) {
  db.serialize(() => {
    db.run(`DELETE FROM readings WHERE sensor_id = ?`, [id], (readErr) => {
      if (readErr) return callback && callback(readErr);
      db.run(`DELETE FROM sensors WHERE id = ?`, [id], function (err) {
        if (err) return callback && callback(err);
        if (callback) callback(null, this.changes > 0);
      });
    });
  });
}

// ================= CÁC HÀM XỬ LÝ READINGS ================= //

// 4. Lưu bản ghi đo cảm biến (kèm đánh giá ngưỡng cảnh báo)
function saveReading(reading, callback) {
  const { sensor_id, value, min_threshold, max_threshold, is_alert, alert_message, timestamp } = reading;
  const sql = `
    INSERT INTO readings (sensor_id, value, min_threshold, max_threshold, is_alert, alert_message, timestamp)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `;
  const time = timestamp || new Date().toISOString();
  db.run(sql, [sensor_id, value, min_threshold, max_threshold, is_alert ? 1 : 0, alert_message || null, time], function (err) {
    if (callback) {
      callback(err, {
        id: this ? this.lastID : null,
        ...reading,
        timestamp: time
      });
    }
  });
}

// 5. Lấy dữ liệu gần nhất của 1 cảm biến
function getLatestReading(sensor_id, callback) {
  const sql = `
    SELECT r.*, s.name as sensor_name, s.unit
    FROM readings r
    JOIN sensors s ON r.sensor_id = s.id
    WHERE r.sensor_id = ?
    ORDER BY r.timestamp DESC, r.id DESC
    LIMIT 1
  `;
  db.get(sql, [sensor_id], callback);
}

// 6. Lấy lịch sử dữ liệu của cảm biến (hỗ trợ lọc theo khoảng thời gian from - to, và limit)
function getReadingsHistory(sensor_id, options = {}, callback) {
  const { from, to, limit = 100 } = options;
  let sql = `
    SELECT r.*, s.name as sensor_name, s.unit
    FROM readings r
    JOIN sensors s ON r.sensor_id = s.id
    WHERE r.sensor_id = ?
  `;
  const params = [sensor_id];

  if (from) {
    sql += ` AND r.timestamp >= ?`;
    params.push(from);
  }
  if (to) {
    sql += ` AND r.timestamp <= ?`;
    params.push(to);
  }

  sql += ` ORDER BY r.timestamp DESC LIMIT ?`;
  params.push(Number(limit));

  db.all(sql, params, (err, rows) => {
    if (err) return callback(err);
    // Trả về theo thứ tự thời gian tăng dần để vẽ biểu đồ thuận tiện
    callback(null, rows.reverse());
  });
}

// 6b. Lấy lịch sử dữ liệu của tất cả cảm biến (phục vụ lọc "Tất cả cảm biến")
function getAllReadingsHistory(options = {}, callback) {
  const { from, to, limit = 100 } = options;
  let sql = `
    SELECT r.*, s.name as sensor_name, s.unit
    FROM readings r
    JOIN sensors s ON r.sensor_id = s.id
    WHERE 1=1
  `;
  const params = [];

  if (from) {
    sql += ` AND r.timestamp >= ?`;
    params.push(from);
  }
  if (to) {
    sql += ` AND r.timestamp <= ?`;
    params.push(to);
  }

  sql += ` ORDER BY r.timestamp DESC, r.id DESC LIMIT ?`;
  params.push(Number(limit));

  db.all(sql, params, callback);
}

// 7. Lấy danh sách các cảnh báo gần nhất
function getRecentAlerts(limit = 20, callback) {
  const sql = `
    SELECT r.*, s.name as sensor_name, s.unit
    FROM readings r
    JOIN sensors s ON r.sensor_id = s.id
    WHERE r.is_alert = 1
    ORDER BY r.timestamp DESC, r.id DESC
    LIMIT ?
  `;
  db.all(sql, [limit], callback);
}

module.exports = {
  db,
  createSensor,
  getAllSensors,
  getSensorById,
  updateSensor,
  deleteSensor,
  saveReading,
  getLatestReading,
  getReadingsHistory,
  getAllReadingsHistory,
  getRecentAlerts
};
