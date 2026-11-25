const amqp = require('amqplib');

let connection = null;
let channel = null;
let isConnected = false;
let monitorWorkerCallback = null;
const memoryQueue = []; // Hàng đợi dự phòng trong bộ nhớ khi RabbitMQ chưa sẵn sàng

const QUEUE_NAME = process.env.RABBITMQ_QUEUE || 'sensor_readings_queue';
const RABBITMQ_URL = process.env.RABBITMQ_URL || 'amqp://localhost';

// Kết nối RabbitMQ Broker
async function connectRabbitMQ() {
  if (channel && isConnected) return channel;
  try {
    console.log(`📡 Đang thử kết nối RabbitMQ Broker tại [${RABBITMQ_URL.split('@').pop()}]...`);
    connection = await amqp.connect(RABBITMQ_URL);
    channel = await connection.createChannel();
    await channel.assertQueue(QUEUE_NAME, { durable: true });

    isConnected = true;
    console.log(`✅ Đã kết nối RabbitMQ Broker thành công! Queue: [${QUEUE_NAME}]`);

    // Xử lý các tin nhắn còn tồn đọng trong memoryQueue nếu có
    while (memoryQueue.length > 0) {
      const pendingData = memoryQueue.shift();
      channel.sendToQueue(QUEUE_NAME, Buffer.from(JSON.stringify(pendingData)), { persistent: true });
    }

    // Nếu đã đăng ký worker trước đó thì kích hoạt consume
    if (monitorWorkerCallback) {
      consumeFromRabbitMQ(monitorWorkerCallback);
    }

    connection.on('error', (err) => {
      console.warn('⚠️ Mất kết nối RabbitMQ:', err.message);
      channel = null;
      connection = null;
      isConnected = false;
    });

    connection.on('close', () => {
      console.warn('⚠️ Kết nối RabbitMQ đóng. Đang chuyển sang hàng đợi dự phòng và thử kết nối lại sau 5s...');
      channel = null;
      connection = null;
      isConnected = false;
      setTimeout(connectRabbitMQ, 5000);
    });

    return channel;
  } catch (err) {
    console.warn(`ℹ️ RabbitMQ Broker chưa sẵn sàng (${err.message}). Hệ thống tự động kích hoạt Hàng Đợi Bất Đồng Bộ (In-Memory Queue) để đảm bảo API và Giao diện hoạt động trơn tru.`);
    isConnected = false;
    setTimeout(connectRabbitMQ, 8000); // Thử lại sau 8s
    return null;
  }
}

// Producer: Gửi dữ liệu đo vào hàng đợi
async function publishSensorReading(data) {
  try {
    if (isConnected && channel) {
      const message = Buffer.from(JSON.stringify(data));
      channel.sendToQueue(QUEUE_NAME, message, { persistent: true });
      return true;
    } else {
      // Đưa vào hàng đợi bất đồng bộ trong bộ nhớ để Worker xử lý ngay
      memoryQueue.push(data);
      processMemoryQueue();
      return true;
    }
  } catch (error) {
    console.error('❌ Lỗi khi gửi dữ liệu:', error.message);
    memoryQueue.push(data);
    processMemoryQueue();
    return true;
  }
}

// Xử lý tin nhắn trong hàng đợi bộ nhớ (bất đồng bộ)
function processMemoryQueue() {
  if (!monitorWorkerCallback || memoryQueue.length === 0) return;
  setImmediate(async () => {
    while (memoryQueue.length > 0) {
      const item = memoryQueue.shift();
      try {
        await monitorWorkerCallback(item);
      } catch (e) {
        console.error('Lỗi Worker xử lý dữ liệu:', e.message);
      }
    }
  });
}

// Lắng nghe từ RabbitMQ Broker thật
function consumeFromRabbitMQ(onReadingReceived) {
  if (!channel) return;
  channel.prefetch(1);
  console.log(`👷 Monitor Worker đã bắt đầu lắng nghe hàng đợi [${QUEUE_NAME}]...`);

  channel.consume(QUEUE_NAME, async (msg) => {
    if (msg !== null) {
      try {
        const payload = JSON.parse(msg.content.toString());
        if (onReadingReceived) {
          await onReadingReceived(payload);
        }
        channel.ack(msg);
      } catch (err) {
        console.error('❌ Lỗi xử lý message trong Worker:', err.message);
        channel.nack(msg, false, false);
      }
    }
  });
}

// Khởi chạy Worker
async function startMonitorWorker(onReadingReceived) {
  monitorWorkerCallback = onReadingReceived;
  await connectRabbitMQ();
  // Nếu có tin nhắn đang chờ sẵn trong memoryQueue thì xử lý ngay
  processMemoryQueue();
}

module.exports = {
  connectRabbitMQ,
  publishSensorReading,
  startMonitorWorker,
  QUEUE_NAME
};
