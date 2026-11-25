require('dotenv').config();

const API_BASE_URL = process.env.API_BASE_URL || `http://localhost:${process.env.PORT || 3000}`;

// Danh sách các cảm biến mẫu sẽ giả lập
const DEFAULT_SENSORS = [
  {
    id: 'TEMP_ROOM_101',
    name: 'Cảm biến nhiệt độ phòng Server',
    type: 'temperature',
    unit: '°C',
    min_threshold: 18.0,
    max_threshold: 32.0,
    baseValue: 26.0,
    variance: 4.0,
    description: 'Giám sát nhiệt độ phòng máy chủ'
  },
  {
    id: 'HUM_ROOM_101',
    name: 'Cảm biến độ ẩm phòng Server',
    type: 'humidity',
    unit: '%',
    min_threshold: 40.0,
    max_threshold: 75.0,
    baseValue: 55.0,
    variance: 15.0,
    description: 'Giám sát độ ẩm không khí phòng máy chủ'
  },
  {
    id: 'GAS_KITCHEN_01',
    name: 'Cảm biến nồng độ khí Gas/Khói',
    type: 'gas',
    unit: 'ppm',
    min_threshold: 0.0,
    max_threshold: 250.0,
    baseValue: 120.0,
    variance: 100.0,
    description: 'Phát hiện rò rỉ khí gas và khói'
  },
  {
    id: 'LIGHT_GARDEN_02',
    name: 'Cảm biến cường độ ánh sáng',
    type: 'light',
    unit: 'lux',
    min_threshold: 100.0,
    max_threshold: 1000.0,
    baseValue: 450.0,
    variance: 300.0,
    description: 'Đo cường độ ánh sáng khu vực thí nghiệm'
  }
];

// Hàm hỗ trợ gửi HTTP Request (sử dụng fetch có sẵn trong Node.js 18+)
async function registerSensors() {
  console.log('📡 Đang đăng ký các cảm biến với Sensor API...');
  for (const sensor of DEFAULT_SENSORS) {
    try {
      const res = await fetch(`${API_BASE_URL}/sensors`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(sensor)
      });
      const data = await res.json();
      if (res.ok) {
        console.log(`  ✅ Đã đăng ký cảm biến: [${sensor.id}] - ${sensor.name} (Ngưỡng: ${sensor.min_threshold} - ${sensor.max_threshold} ${sensor.unit})`);
      } else {
        console.warn(`  ⚠️ Cảm biến [${sensor.id}] phản hồi:`, data);
      }
    } catch (err) {
      console.error(`  ❌ Không thể kết nối tới Server API tại ${API_BASE_URL}. Hãy chắc chắn rằng bạn đã chạy 'npm start' trước!`);
      process.exit(1);
    }
  }
}

// Hàm sinh giá trị giả lập ngẫu nhiên
function generateSensorValue(sensor, round) {
  // Thỉnh thoảng (mỗi ~6 vòng) tạo một giá trị vượt ngưỡng để test chức năng cảnh báo
  const forceAlert = round % 6 === 0;

  if (forceAlert) {
    // 50% vượt max, 50% tụt dưới min
    if (Math.random() > 0.5 && sensor.max_threshold !== null) {
      return Number((sensor.max_threshold + 2 + Math.random() * 5).toFixed(1));
    } else if (sensor.min_threshold !== null) {
      return Number((sensor.min_threshold - 2 - Math.random() * 5).toFixed(1));
    }
  }

  // Giá trị bình thường dao động quanh baseValue
  const offset = (Math.random() - 0.5) * 2 * sensor.variance;
  const val = Math.max(0, sensor.baseValue + offset);
  return Number(val.toFixed(1));
}

// Vòng lặp gửi dữ liệu đo định kỳ
async function startSimulation() {
  await registerSensors();

  console.log('\n======================================================');
  console.log('🚀 Bắt đầu gửi dữ liệu đo giả lập định kỳ mỗi 2.5 giây...');
  console.log('   (Dữ liệu gửi từ Sensor Client -> Sensor API -> RabbitMQ -> Worker -> DB/Socket.io)');
  console.log('======================================================\n');

  let round = 1;

  setInterval(async () => {
    for (const sensor of DEFAULT_SENSORS) {
      const val = generateSensorValue(sensor, round);

      try {
        const res = await fetch(`${API_BASE_URL}/sensors/${sensor.id}/readings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            value: val,
            timestamp: new Date().toISOString()
          })
        });

        const resData = await res.json();
        const isExceeded = (sensor.max_threshold !== null && val > sensor.max_threshold) ||
                           (sensor.min_threshold !== null && val < sensor.min_threshold);

        const alertIcon = isExceeded ? '🚨 [VƯỢT NGƯỠNG]' : '📊';
        console.log(`${alertIcon} [${sensor.id}] Đo được: ${val} ${sensor.unit} (Queue status: ${resData.status || 'OK'})`);
      } catch (err) {
        console.error(`❌ Lỗi gửi số đo cho [${sensor.id}]:`, err.message);
      }
    }
    round++;
  }, 2500);
}

startSimulation();
