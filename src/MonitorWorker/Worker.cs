using System.Text;
using System.Text.Json;
using Common.Models;
using Microsoft.EntityFrameworkCore;
using MonitorWorker.Data;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;

namespace MonitorWorker;

public class Worker : BackgroundService
{
    private readonly ILogger<Worker> _logger;
    private readonly IServiceProvider _serviceProvider;
    private readonly IConfiguration _config;
    private IConnection? _connection;
    private IModel? _channel;
    private readonly string _readingsQueue;
    private readonly string _alertsExchange;
    private readonly JsonSerializerOptions _jsonOptions = new() { PropertyNameCaseInsensitive = true };

    public Worker(ILogger<Worker> logger, IServiceProvider serviceProvider, IConfiguration config)
    {
        _logger = logger;
        _serviceProvider = serviceProvider;
        _config = config;
        _readingsQueue = _config["RabbitMQ:Queue"] ?? "sensor_readings_queue";
        _alertsExchange = _config["RabbitMQ:AlertsExchange"] ?? "sensor_alerts_exchange";
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        _logger.LogInformation("🚀 Monitor Worker Service đang khởi động...");

        // Khởi tạo WAL mode cho SQLite
        using (var scope = _serviceProvider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WorkerDbContext>();
            db.Database.EnsureCreated();
            db.EnableWalMode();
        }

        // Vòng lặp kết nối và phục hồi tự động (Resilience / Reconnect)
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                InitRabbitMQ();
                break;
            }
            catch (Exception ex)
            {
                _logger.LogWarning("⏳ Chưa thể kết nối RabbitMQ Broker ({Message}). Đang thử lại sau 5 giây...", ex.Message);
                await Task.Delay(5000, stoppingToken);
            }
        }

        while (!stoppingToken.IsCancellationRequested)
        {
            await Task.Delay(1000, stoppingToken);
        }
    }

    private void InitRabbitMQ()
    {
        var factory = new ConnectionFactory
        {
            HostName = _config["RabbitMQ:Host"] ?? "localhost",
            Port = int.TryParse(_config["RabbitMQ:Port"], out var port) ? port : 5672,
            UserName = _config["RabbitMQ:UserName"] ?? "guest",
            Password = _config["RabbitMQ:Password"] ?? "guest",
            DispatchConsumersAsync = true
        };

        var uri = _config["RabbitMQ:Uri"];
        if (!string.IsNullOrEmpty(uri)) factory.Uri = new Uri(uri);

        _connection = factory.CreateConnection();
        _channel = _connection.CreateModel();

        // Khai báo hàng đợi nhận dữ liệu đo (Durable)
        _channel.QueueDeclare(_readingsQueue, durable: true, exclusive: false, autoDelete: false);

        // Khai báo Exchange phát cảnh báo ra ngoài (Fanout)
        _channel.ExchangeDeclare(_alertsExchange, ExchangeType.Fanout, durable: true);

        _channel.BasicQos(0, prefetchCount: 1, false);

        var consumer = new AsyncEventingBasicConsumer(_channel);
        consumer.Received += OnMessageReceivedAsync;

        _channel.BasicConsume(queue: _readingsQueue, autoAck: false, consumer: consumer);
        _logger.LogInformation("👷 Monitor Worker đã bắt đầu tiêu thụ thông điệp từ [{Queue}]...", _readingsQueue);
    }

    private async Task OnMessageReceivedAsync(object sender, BasicDeliverEventArgs ea)
    {
        try
        {
            var body = ea.Body.ToArray();
            var json = Encoding.UTF8.GetString(body);
            var readingEvent = JsonSerializer.Deserialize<SensorReadingEvent>(json, _jsonOptions);

            if (readingEvent != null)
            {
                // Giữ lại correlation ID từ header hoặc event
                readingEvent.CorrelationId ??= ea.BasicProperties?.CorrelationId ?? Guid.NewGuid().ToString();
                await ProcessReadingAsync(readingEvent);
            }

            _channel?.BasicAck(ea.DeliveryTag, multiple: false);
        }
        catch (Exception ex)
        {
            _logger.LogError(ex, "❌ Lỗi khi xử lý bản ghi đo trong Monitor Worker");
            _channel?.BasicNack(ea.DeliveryTag, multiple: false, requeue: false);
        }
    }

    private async Task ProcessReadingAsync(SensorReadingEvent item)
    {
        bool isAlert = false;
        string? alertMsg = null;

        // 1. Kiểm tra dữ liệu theo ngưỡng cảnh báo (Chức năng 4)
        if (item.MaxThreshold.HasValue && item.Value > item.MaxThreshold.Value)
        {
            isAlert = true;
            alertMsg = $"Vượt ngưỡng tối đa ({item.Value} {item.Unit} > {item.MaxThreshold.Value} {item.Unit})";
        }
        else if (item.MinThreshold.HasValue && item.Value < item.MinThreshold.Value)
        {
            isAlert = true;
            alertMsg = $"Thấp hơn ngưỡng tối thiểu ({item.Value} {item.Unit} < {item.MinThreshold.Value} {item.Unit})";
        }

        // 2. Lưu vào Database SQLite (Chức năng 4)
        using (var scope = _serviceProvider.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<WorkerDbContext>();
            var readingRecord = new SensorReading
            {
                SensorId = item.SensorId,
                Value = item.Value,
                MinThreshold = item.MinThreshold,
                MaxThreshold = item.MaxThreshold,
                IsAlert = isAlert,
                AlertMessage = alertMsg,
                Timestamp = item.Timestamp
            };

            db.Readings.Add(readingRecord);
            await db.SaveChangesAsync();
        }

        _logger.LogInformation("💾 [CorrelationId: {CorrId}] Đã lưu số đo [{SensorId}]: {Value} {Unit}. Cảnh báo: {IsAlert}",
            item.CorrelationId, item.SensorId, item.Value, item.Unit, isAlert);

        // 3. Phát sự kiện khi có giá trị vượt ngưỡng (Chức năng 5)
        if (isAlert)
        {
            _logger.LogWarning("🚨 [CẢNH BÁO VƯỢT NGƯỠNG] {SensorName} ({SensorId}): {AlertMsg}",
                item.SensorName, item.SensorId, alertMsg);

            var alertEvent = new SensorAlertEvent
            {
                SensorId = item.SensorId,
                SensorName = item.SensorName,
                SensorType = item.SensorType,
                Unit = item.Unit,
                Value = item.Value,
                MinThreshold = item.MinThreshold,
                MaxThreshold = item.MaxThreshold,
                AlertMessage = alertMsg ?? "Vượt ngưỡng an toàn",
                Timestamp = item.Timestamp
            };

            var alertJson = JsonSerializer.Serialize(alertEvent);
            var alertBody = Encoding.UTF8.GetBytes(alertJson);

            var props = _channel?.CreateBasicProperties();
            if (props != null)
            {
                props.CorrelationId = item.CorrelationId;
                props.Persistent = true;
            }

            _channel?.BasicPublish(
                exchange: _alertsExchange,
                routingKey: "",
                basicProperties: props,
                body: alertBody
            );
        }
    }

    public override void Dispose()
    {
        _channel?.Dispose();
        _connection?.Dispose();
        base.Dispose();
    }
}
