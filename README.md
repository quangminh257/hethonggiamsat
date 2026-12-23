# Đề tài 06 – Hệ thống giám sát cảm biến IoT
> **Học phần**: Phát triển ứng dụng phân tán  
> **Nền tảng**: C# / .NET 10, ASP.NET Core Minimal API, RabbitMQ, SignalR, SQLite, Docker & Docker Compose.

---

## 📌 1. Bảng đối chiếu yêu cầu kỹ thuật (Theo HUONG-DAN-CHUNG.md)

| Tiêu chuẩn yêu cầu | Triển khai trong đề tài | Trạng thái |
| :--- | :--- | :---: |
| **Ngôn ngữ & Nền tảng** | C#, .NET 10 | ✅ Đạt |
| **Kiểu API** | ASP.NET Core Minimal API (`SensorApi`) | ✅ Đạt |
| **Cơ chế Realtime** | SignalR Hub (`NotificationService`) | ✅ Đạt |
| **Hàng đợi thông điệp** | RabbitMQ Broker (`RabbitMQ.Client`) | ✅ Đạt |
| **Cơ sở dữ liệu** | SQLite với Entity Framework Core | ✅ Đạt |
| **Kiến trúc dịch vụ** | Các service chạy độc lập (`SensorApi`, `MonitorWorker`, `NotificationService`, `SensorSimulator`) | ✅ Đạt |
| **Đóng gói container** | Dockerfile độc lập cho từng service | ✅ Đạt |
| **Điều phối container** | `docker-compose.yml` khởi chạy toàn bộ hệ thống | ✅ Đạt |
| **Tách biệt cấu hình** | Cấu hình qua `appsettings.json` và biến môi trường Docker | ✅ Đạt |
| **Khả năng phục hồi** | Cơ chế tự động kết nối lại RabbitMQ (Auto Reconnect & Resilience) | ✅ Đạt |

---

## 🏗️ 2. Sơ đồ kiến trúc phân tán

```
[ Sensor Simulator ] (Console Client)
         │
         ▼  (HTTP POST /sensors/{id}/readings)
[ Sensor API ] (ASP.NET Core Minimal API - Port 5000)
         │
         ▼  (Đẩy số đo vào Exchange)
[ RabbitMQ Message Broker ] (Port 5672, Dashboard: 15672)
         ├──► [ Monitor Worker ] (Background Service)
         │           ├── Kiểm tra ngưỡng cảnh báo (Min / Max Threshold)
         │           ├── Lưu trữ lịch sử đo vào Database (SQLite)
         │           └── Phát sự kiện cảnh báo khi vượt ngưỡng
         │
         └──► [ Notification Service ] (Port 5002)
                     ├── Lắng nghe sự kiện từ RabbitMQ
                     ├── SignalR Hub (/sensorHub)
                     └── Web Dashboard Client (UI hiển thị biểu đồ & cảnh báo)
```

---

## 📋 3. Danh sách API Endpoint (`SensorApi` - Port 5000)

| Phương thức | Endpoint | Chức năng |
| :--- | :--- | :--- |
| `POST` | `/sensors` | Đăng ký thông tin cảm biến (ID, Name, Type, Zone, Unit, Min/Max Threshold) |
| `GET` | `/sensors` | Lấy danh sách tất cả cảm biến đã đăng ký |
| `GET` | `/sensors/{id}` | Lấy chi tiết thông tin cấu hình của 1 cảm biến |
| `PUT` | `/sensors/{id}` | Cập nhật thông tin và ngưỡng cảnh báo của cảm biến |
| `DELETE` | `/sensors/{id}` | Xóa cảm biến và lịch sử đo liên quan |
| `POST` | `/sensors/{id}/readings` | Tiếp nhận số đo từ cảm biến, đẩy vào hàng đợi RabbitMQ |
| `GET` | `/sensors/{id}/readings/latest` | Tra cứu dữ liệu gần nhất của từng cảm biến |
| `GET` | `/sensors/{id}/readings` | Tra cứu lịch sử dữ liệu theo khoảng thời gian (`from`, `to`, `limit`) |
| `GET` | `/api/readings` | Tra cứu lịch sử dữ liệu của tất cả cảm biến |
| `GET` | `/api/alerts` | Lấy danh sách lịch sử cảnh báo vượt ngưỡng |
| `GET` | `/health` | Kiểm tra tình trạng sức khỏe của service |

---

## 🚀 4. Hướng dẫn khởi chạy hệ thống

### Cách 1: Khởi chạy toàn bộ hệ thống bằng Docker Compose (Khuyến nghị cho chấm bài)

Yêu cầu máy đã cài **Docker Desktop**:
```bash
docker compose up --build
```
Hệ thống sẽ tự động build và khởi động 5 containers:
1. `iot-rabbitmq`: Message Broker (Giao diện quản lý: http://localhost:15672 - user: `guest`, pass: `guest`).
2. `iot-sensor-api`: Minimal API tại http://localhost:5000.
3. `iot-monitor-worker`: Background worker lưu dữ liệu và kiểm tra ngưỡng.
4. `iot-notification-service`: Web Dashboard & SignalR Hub tại **http://localhost:5002**.
5. `iot-sensor-simulator`: Tự động gửi dữ liệu mô phỏng liên tục.

Truy cập Web Dashboard tại: **http://localhost:5002**

---

### Cách 2: Chạy trực tiếp qua .NET CLI cục bộ

Nếu bạn chạy RabbitMQ cục bộ (hoặc CloudAMQP):

1. **Khởi chạy Sensor API:**
   ```bash
   dotnet run --project src/SensorApi
   ```
2. **Khởi chạy Monitor Worker:**
   ```bash
   dotnet run --project src/MonitorWorker
   ```
3. **Khởi chạy Notification Service & Web UI:**
   ```bash
   dotnet run --project src/NotificationService
   ```
   Mở trình duyệt: **http://localhost:5002**
4. **Khởi chạy Simulator:**
   ```bash
   dotnet run --project src/SensorSimulator
   ```

---

## 📦 5. Hướng dẫn Commit và Đẩy lên GitHub

Để nộp tiến độ bài tập lớn theo yêu cầu hàng tuần của giảng viên:

```bash
# 1. Khởi tạo Git repository (nếu chưa khởi tạo)
git init

# 2. Thêm tất cả mã nguồn vào Git
git add .

# 3. Tạo commit
git commit -m "feat: hoàn thiện kiến trúc phân tán Đề tài 06 theo HUONG-DAN-CHUNG (.NET 8, Minimal API, RabbitMQ, SignalR, Docker)"

# 4. Thiết lập nhánh chính
git branch -M main

# 5. Liên kết tới GitHub Repository của bạn
git remote add origin https://github.com/<tai-khoan-cua-ban>/<ten-repo>.git

# 6. Đẩy mã nguồn lên GitHub
git push -u origin main
```
