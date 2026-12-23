using System.Net.Http.Json;
using Common.Models;

Console.OutputEncoding = System.Text.Encoding.UTF8;
Console.WriteLine("===================================================================");
Console.WriteLine("🚀 Sensor Simulator (.NET 10): Đang khởi tạo bộ giả lập cảm biến...");
Console.WriteLine("===================================================================");

var apiBaseUrl = Environment.GetEnvironmentVariable("SENSOR_API_URL") ?? "http://localhost:5000";
using var httpClient = new HttpClient { BaseAddress = new Uri(apiBaseUrl) };

var sampleSensors = new List<CreateSensorRequest>
{
    new("TEMP_ROOM_101", "Cảm biến nhiệt độ phòng Server", "temperature", "°C", 18.0, 32.0, "Giám sát nhiệt độ phòng máy chủ"),
    new("HUM_ROOM_101", "Cảm biến độ ẩm phòng Server", "humidity", "%", 40.0, 75.0, "Giám sát độ ẩm không khí phòng máy chủ"),
    new("GAS_KITCHEN_01", "Cảm biến nồng độ khí Gas / Khói", "gas", "ppm", 0.0, 250.0, "Phát hiện rò rỉ khí gas"),
    new("LIGHT_GARDEN_02", "Cảm biến cường độ ánh sáng", "light", "lux", 100.0, 1000.0, "Đo cường độ ánh sáng khu vực thí nghiệm")
};

// Đăng ký cảm biến
Console.WriteLine($"📡 Đang kết nối tới Sensor API tại: {apiBaseUrl}...");
foreach (var s in sampleSensors)
{
    bool registered = false;
    while (!registered)
    {
        try
        {
            var res = await httpClient.PostAsJsonAsync("/sensors", s);
            if (res.IsSuccessStatusCode)
            {
                Console.WriteLine($"  ✅ Đã đăng ký cảm biến: [{s.Id}] - {s.Name} (Ngưỡng: {s.MinThreshold} ~ {s.MaxThreshold} {s.Unit})");
                registered = true;
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"  ⏳ Chờ Sensor API sẵn sàng... ({ex.Message})");
            await Task.Delay(3000);
        }
    }
}

Console.WriteLine("\n🚀 Bắt đầu gửi dữ liệu đo ngẫu nhiên định kỳ mỗi 2.5 giây...\n");
var random = new Random();
int round = 1;

while (true)
{
    foreach (var s in sampleSensors)
    {
        double val;
        bool forceAlert = (round % 6 == 0); // Kích hoạt cảnh báo ngẫu nhiên để kiểm thử

        if (forceAlert && s.MaxThreshold.HasValue)
        {
            val = Math.Round(s.MaxThreshold.Value + 2.0 + random.NextDouble() * 5.0, 1);
        }
        else
        {
            // Giá trị thông thường
            double baseVal = s.Type switch
            {
                "temperature" => 25.0 + (random.NextDouble() - 0.5) * 8.0,
                "humidity" => 55.0 + (random.NextDouble() - 0.5) * 20.0,
                "gas" => 120.0 + (random.NextDouble() - 0.5) * 80.0,
                _ => 500.0 + (random.NextDouble() - 0.5) * 300.0
            };
            val = Math.Round(Math.Max(0, baseVal), 1);
        }

        try
        {
            var req = new SendReadingRequest(val, DateTime.UtcNow);
            var res = await httpClient.PostAsJsonAsync($"/sensors/{s.Id}/readings", req);
            if (res.IsSuccessStatusCode)
            {
                bool isExceeded = (s.MaxThreshold.HasValue && val > s.MaxThreshold.Value) ||
                                  (s.MinThreshold.HasValue && val < s.MinThreshold.Value);
                var icon = isExceeded ? "🚨 [VƯỢT NGƯỠNG]" : "📊";
                Console.WriteLine($"{icon} [{s.Id}] Đo được: {val} {s.Unit} -> HTTP {res.StatusCode} (Queued to RabbitMQ)");
            }
        }
        catch (Exception ex)
        {
            Console.WriteLine($"❌ Lỗi gửi số đo cho [{s.Id}]: {ex.Message}");
        }
    }

    round++;
    await Task.Delay(2500);
}
