using Common.Models;
using Microsoft.EntityFrameworkCore;
using SensorApi.Data;
using SensorApi.Services;

var builder = WebApplication.CreateBuilder(args);

// Cấu hình Database SQLite
var connectionString = builder.Configuration.GetConnectionString("DefaultConnection") 
    ?? "Data Source=iot_sensor.db";
builder.Services.AddDbContext<SensorDbContext>(options =>
    options.UseSqlite(connectionString));

// Cấu hình CORS để Web Dashboard có thể gọi API từ bất kỳ cổng nào
builder.Services.AddCors(options =>
{
    options.AddDefaultPolicy(policy =>
    {
        policy.AllowAnyOrigin().AllowAnyHeader().AllowAnyMethod();
    });
});

// Đăng ký RabbitMQ Producer
builder.Services.AddSingleton<RabbitMqProducer>();

var app = builder.Build();

app.UseCors();

// Tự động tạo Database và bật chế độ WAL mode
using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<SensorDbContext>();
    db.Database.EnsureCreated();
    db.EnableWalMode();
}

// ============================================================== //
//                        MINIMAL API ROUTES                      //
// ============================================================== //

// Health Check (Yêu cầu mở rộng HUONG-DAN-CHUNG.md)
app.MapGet("/health", () => Results.Ok(new { status = "healthy", service = "SensorApi", timestamp = DateTime.UtcNow }));

static string ResolveZone(string? requestedZone, string type)
{
    if (requestedZone is "A" or "B" or "C") return requestedZone;
    return type.ToLowerInvariant() switch
    {
        "gas" => "B",
        "light" => "C",
        _ => "A"
    };
}

/**
 * 1. POST /sensors: Đăng ký thông tin cảm biến mới hoặc cập nhật cấu hình ngưỡng
 */
app.MapPost("/sensors", async (CreateSensorRequest req, SensorDbContext db, ILogger<Program> logger) =>
{
    if (string.IsNullOrWhiteSpace(req.Id) || string.IsNullOrWhiteSpace(req.Name) || string.IsNullOrWhiteSpace(req.Type))
    {
        return Results.BadRequest(new { error = "Mã cảm biến (Id), Tên (Name) và Loại (Type) là bắt buộc" });
    }

    if (req.MinThreshold.HasValue && req.MaxThreshold.HasValue && req.MinThreshold.Value >= req.MaxThreshold.Value)
    {
        return Results.BadRequest(new { error = "Ngưỡng tối thiểu (MinThreshold) phải nhỏ hơn ngưỡng tối đa (MaxThreshold)" });
    }

    var zone = ResolveZone(req.Zone, req.Type);
    var existing = await db.Sensors.FindAsync(req.Id.Trim());
    if (existing != null)
    {
        existing.Name = req.Name.Trim();
        existing.Type = req.Type.Trim();
        existing.Zone = zone;
        existing.Unit = req.Unit.Trim();
        existing.MinThreshold = req.MinThreshold;
        existing.MaxThreshold = req.MaxThreshold;
        existing.Description = req.Description ?? "";
        logger.LogInformation("🔄 Đã cập nhật cấu hình cảm biến [{SensorId}]", req.Id);
    }
    else
    {
        var sensor = new Sensor
        {
            Id = req.Id.Trim(),
            Name = req.Name.Trim(),
            Type = req.Type.Trim(),
            Zone = zone,
            Unit = req.Unit.Trim(),
            MinThreshold = req.MinThreshold,
            MaxThreshold = req.MaxThreshold,
            Description = req.Description ?? "",
            CreatedAt = DateTime.UtcNow
        };
        db.Sensors.Add(sensor);
        logger.LogInformation("✅ Đã đăng ký cảm biến mới [{SensorId}]: {Name}", req.Id, req.Name);
    }

    await db.SaveChangesAsync();
    return Results.Created($"/sensors/{req.Id.Trim()}", req);
});

/**
 * 1b. PUT /sensors/{id}: Cập nhật thông tin và ngưỡng cảnh báo của cảm biến
 */
app.MapPut("/sensors/{id}", async (string id, UpdateSensorRequest req, SensorDbContext db, ILogger<Program> logger) =>
{
    if (string.IsNullOrWhiteSpace(req.Name) || string.IsNullOrWhiteSpace(req.Type))
    {
        return Results.BadRequest(new { error = "Tên (Name) và Loại (Type) là bắt buộc" });
    }

    if (req.MinThreshold.HasValue && req.MaxThreshold.HasValue && req.MinThreshold.Value >= req.MaxThreshold.Value)
    {
        return Results.BadRequest(new { error = "Ngưỡng tối thiểu (MinThreshold) phải nhỏ hơn ngưỡng tối đa (MaxThreshold)" });
    }

    var existing = await db.Sensors.FindAsync(id);
    if (existing == null)
    {
        return Results.NotFound(new { error = $"Không tìm thấy cảm biến [{id}]" });
    }

    existing.Name = req.Name.Trim();
    existing.Type = req.Type.Trim();
    existing.Zone = ResolveZone(req.Zone, req.Type);
    existing.Unit = req.Unit.Trim();
    existing.MinThreshold = req.MinThreshold;
    existing.MaxThreshold = req.MaxThreshold;
    existing.Description = req.Description ?? "";

    await db.SaveChangesAsync();
    logger.LogInformation("✏️ Đã cập nhật cảm biến [{SensorId}]", id);
    return Results.Ok(existing);
});

/**
 * 1c. DELETE /sensors/{id}: Xóa cảm biến và lịch sử đo liên quan
 */
app.MapDelete("/sensors/{id}", async (string id, SensorDbContext db, ILogger<Program> logger) =>
{
    var existing = await db.Sensors.FindAsync(id);
    if (existing == null)
    {
        return Results.NotFound(new { error = $"Không tìm thấy cảm biến [{id}]" });
    }

    var readings = db.Readings.Where(r => r.SensorId == id);
    db.Readings.RemoveRange(readings);
    db.Sensors.Remove(existing);
    await db.SaveChangesAsync();

    logger.LogInformation("🗑️ Đã xóa cảm biến [{SensorId}]", id);
    return Results.Ok(new { message = "Đã xóa cảm biến thành công", id });
});

/**
 * 2. GET /sensors: Lấy danh sách tất cả cảm biến
 */
app.MapGet("/sensors", async (SensorDbContext db) =>
{
    var list = await db.Sensors.AsNoTracking().OrderByDescending(s => s.CreatedAt).ToListAsync();
    return Results.Ok(list);
});

/**
 * 3. GET /sensors/{id}: Tra cứu thông tin một cảm biến theo ID
 */
app.MapGet("/sensors/{id}", async (string id, SensorDbContext db) =>
{
    var sensor = await db.Sensors.FindAsync(id);
    return sensor is not null ? Results.Ok(sensor) : Results.NotFound(new { error = $"Không tìm thấy cảm biến [{id}]" });
});

/**
 * 4. POST /sensors/{id}/readings: Tiếp nhận số đo từ cảm biến giả lập, đẩy vào hàng đợi RabbitMQ
 */
app.MapPost("/sensors/{id}/readings", async (string id, SendReadingRequest req, SensorDbContext db, RabbitMqProducer producer, ILogger<Program> logger) =>
{
    var sensor = await db.Sensors.FindAsync(id);
    if (sensor == null)
    {
        return Results.NotFound(new { error = $"Cảm biến [{id}] chưa được đăng ký trong hệ thống" });
    }

    var correlationId = Guid.NewGuid().ToString();
    var readingEvent = new SensorReadingEvent
    {
        SensorId = sensor.Id,
        SensorName = sensor.Name,
        SensorType = sensor.Type,
        Unit = sensor.Unit,
        Value = req.Value,
        MinThreshold = sensor.MinThreshold,
        MaxThreshold = sensor.MaxThreshold,
        Timestamp = req.Timestamp ?? DateTime.UtcNow,
        CorrelationId = correlationId
    };

    // Đưa dữ liệu đo vào hàng đợi RabbitMQ để xử lý bất đồng bộ (Chức năng 3)
    var published = producer.PublishReading(readingEvent);
    if (!published)
    {
        return Results.StatusCode(StatusCodes.Status503ServiceUnavailable);
    }

    return Results.Accepted($"/sensors/{id}/readings", new
    {
        status = "queued",
        message = "Dữ liệu đo đã được đưa vào hàng đợi RabbitMQ để xử lý",
        correlationId = correlationId,
        reading = readingEvent
    });
});

/**
 * 5. GET /sensors/{id}/readings/latest: Tra cứu dữ liệu gần nhất của từng cảm biến (Chức năng 7)
 */
app.MapGet("/sensors/{id}/readings/latest", async (string id, SensorDbContext db) =>
{
    var latest = await db.Readings
        .AsNoTracking()
        .Include(r => r.Sensor)
        .Where(r => r.SensorId == id)
        .OrderByDescending(r => r.Timestamp)
        .ThenByDescending(r => r.Id)
        .FirstOrDefaultAsync();

    return latest is not null ? Results.Ok(latest) : Results.NotFound(new { message = "Chưa có dữ liệu đo nào cho cảm biến này" });
});

/**
 * 6. GET /sensors/{id}/readings: Tra cứu lịch sử dữ liệu theo khoảng thời gian (Chức năng 8)
 */
app.MapGet("/sensors/{id}/readings", async (string id, DateTime? from, DateTime? to, int? limit, SensorDbContext db) =>
{
    var query = db.Readings
        .AsNoTracking()
        .Include(r => r.Sensor)
        .Where(r => r.SensorId == id);

    if (from.HasValue) query = query.Where(r => r.Timestamp >= from.Value);
    if (to.HasValue) query = query.Where(r => r.Timestamp <= to.Value);

    var maxLimit = Math.Min(limit ?? 50, 500);
    var list = await query
        .OrderByDescending(r => r.Timestamp)
        .Take(maxLimit)
        .ToListAsync();

    list.Reverse(); // Đảo ngược theo thứ tự thời gian tăng dần để vẽ biểu đồ
    return Results.Ok(list);
});

/**
 * 6b. GET /api/readings: Tra cứu lịch sử dữ liệu của tất cả cảm biến
 */
app.MapGet("/api/readings", async (DateTime? from, DateTime? to, int? limit, SensorDbContext db) =>
{
    var query = db.Readings
        .AsNoTracking()
        .Include(r => r.Sensor)
        .AsQueryable();

    if (from.HasValue) query = query.Where(r => r.Timestamp >= from.Value);
    if (to.HasValue) query = query.Where(r => r.Timestamp <= to.Value);

    var maxLimit = Math.Min(limit ?? 50, 500);
    var list = await query
        .OrderByDescending(r => r.Timestamp)
        .ThenByDescending(r => r.Id)
        .Take(maxLimit)
        .ToListAsync();

    return Results.Ok(list);
});

/**
 * 7. GET /api/alerts: Lấy danh sách lịch sử cảnh báo vi phạm ngưỡng
 */
app.MapGet("/api/alerts", async (int? limit, SensorDbContext db) =>
{
    var maxLimit = Math.Min(limit ?? 30, 200);
    var alerts = await db.Readings
        .AsNoTracking()
        .Include(r => r.Sensor)
        .Where(r => r.IsAlert)
        .OrderByDescending(r => r.Timestamp)
        .Take(maxLimit)
        .Select(r => new
        {
            r.Id,
            sensor_id = r.SensorId,
            sensor_name = r.Sensor != null ? r.Sensor.Name : r.SensorId,
            value = r.Value,
            unit = r.Sensor != null ? r.Sensor.Unit : "",
            min_threshold = r.MinThreshold,
            max_threshold = r.MaxThreshold,
            alert_message = r.AlertMessage,
            timestamp = r.Timestamp
        })
        .ToListAsync();

    return Results.Ok(alerts);
});

app.Run();
