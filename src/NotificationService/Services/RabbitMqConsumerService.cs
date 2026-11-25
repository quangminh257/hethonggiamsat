using System.Text;
using System.Text.Json;
using Common.Models;
using Microsoft.AspNetCore.SignalR;
using NotificationService.Hubs;
using RabbitMQ.Client;
using RabbitMQ.Client.Events;

namespace NotificationService.Services;

public class RabbitMqConsumerService : BackgroundService
{
    private readonly ILogger<RabbitMqConsumerService> _logger;
    private readonly IHubContext<SensorHub> _hubContext;
    private readonly IConfiguration _config;
    private IConnection? _connection;
    private IModel? _channel;
    private readonly JsonSerializerOptions _jsonOptions = new() { PropertyNameCaseInsensitive = true };

    public RabbitMqConsumerService(ILogger<RabbitMqConsumerService> logger, IHubContext<SensorHub> hubContext, IConfiguration config)
    {
        _logger = logger;
        _hubContext = hubContext;
        _config = config;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        while (!stoppingToken.IsCancellationRequested)
        {
            try
            {
                InitRabbitMQ();
                break;
            }
            catch (Exception ex)
            {
                _logger.LogWarning("⏳ NotificationService chưa kết nối được RabbitMQ ({Message}). Đang thử lại sau 5s...", ex.Message);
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

        // 1. Lắng nghe các số đo mới từ Exchange
        var readingsExchange = _config["RabbitMQ:Exchange"] ?? "sensor_readings_exchange";
        _channel.ExchangeDeclare(readingsExchange, ExchangeType.Fanout, durable: true);
        var notifQueue = _channel.QueueDeclare().QueueName;
        _channel.QueueBind(notifQueue, readingsExchange, routingKey: "");

        var readingConsumer = new AsyncEventingBasicConsumer(_channel);
        readingConsumer.Received += async (sender, ea) =>
        {
            try
            {
                var json = Encoding.UTF8.GetString(ea.Body.ToArray());
                var reading = JsonSerializer.Deserialize<SensorReadingEvent>(json, _jsonOptions);
                if (reading != null)
                {
                    // Phát realtime qua SignalR Hub tới tất cả Dashboard Clients (Chức năng 6)
                    await _hubContext.Clients.All.SendAsync("ReadingUpdate", reading);
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Lỗi broadcast số đo qua SignalR");
            }
        };
        _channel.BasicConsume(queue: notifQueue, autoAck: true, consumer: readingConsumer);

        // 2. Lắng nghe các cảnh báo vượt ngưỡng từ Monitor Worker
        var alertsExchange = _config["RabbitMQ:AlertsExchange"] ?? "sensor_alerts_exchange";
        _channel.ExchangeDeclare(alertsExchange, ExchangeType.Fanout, durable: true);
        var alertQueue = _channel.QueueDeclare().QueueName;
        _channel.QueueBind(alertQueue, alertsExchange, routingKey: "");

        var alertConsumer = new AsyncEventingBasicConsumer(_channel);
        alertConsumer.Received += async (sender, ea) =>
        {
            try
            {
                var json = Encoding.UTF8.GetString(ea.Body.ToArray());
                var alert = JsonSerializer.Deserialize<SensorAlertEvent>(json, _jsonOptions);
                if (alert != null)
                {
                    // Phát cảnh báo khẩn cấp qua SignalR Hub (Chức năng 6)
                    _logger.LogWarning("🚨 [SignalR Broadcast] Cảnh báo tới client: {SensorName} - {Msg}", alert.SensorName, alert.AlertMessage);
                    await _hubContext.Clients.All.SendAsync("SensorAlert", alert);
                }
            }
            catch (Exception ex)
            {
                _logger.LogError(ex, "Lỗi broadcast cảnh báo qua SignalR");
            }
        };
        _channel.BasicConsume(queue: alertQueue, autoAck: true, consumer: alertConsumer);

        _logger.LogInformation("✅ NotificationService đã gắn kết nối RabbitMQ và SignalR Hub thành công.");
    }

    public override void Dispose()
    {
        _channel?.Dispose();
        _connection?.Dispose();
        base.Dispose();
    }
}
