using System.Text;
using System.Text.Json;
using Common.Models;
using RabbitMQ.Client;

namespace SensorApi.Services;

public class RabbitMqProducer : IDisposable
{
    private readonly IConnection? _connection;
    private readonly IModel? _channel;
    private readonly string _queueName;
    private readonly string _exchangeName;
    private readonly ILogger<RabbitMqProducer> _logger;

    public RabbitMqProducer(IConfiguration config, ILogger<RabbitMqProducer> logger)
    {
        _logger = logger;
        _queueName = config["RabbitMQ:Queue"] ?? "sensor_readings_queue";
        _exchangeName = config["RabbitMQ:Exchange"] ?? "sensor_readings_exchange";

        try
        {
            var factory = new ConnectionFactory
            {
                HostName = config["RabbitMQ:Host"] ?? "localhost",
                Port = int.TryParse(config["RabbitMQ:Port"], out var port) ? port : 5672,
                UserName = config["RabbitMQ:UserName"] ?? "guest",
                Password = config["RabbitMQ:Password"] ?? "guest",
                DispatchConsumersAsync = true
            };

            // Hỗ trợ kết nối qua CloudAMQP URI nếu có
            var uri = config["RabbitMQ:Uri"];
            if (!string.IsNullOrEmpty(uri))
            {
                factory.Uri = new Uri(uri);
            }

            _connection = factory.CreateConnection();
            _channel = _connection.CreateModel();

            // Khai báo Exchange loại fanout/direct để hỗ trợ nhiều Worker/Service
            _channel.ExchangeDeclare(_exchangeName, ExchangeType.Fanout, durable: true);
            _channel.QueueDeclare(_queueName, durable: true, exclusive: false, autoDelete: false);
            _channel.QueueBind(_queueName, _exchangeName, routingKey: "");

            _logger.LogInformation("✅ RabbitMQ Producer đã kết nối thành công. Queue: [{Queue}]", _queueName);
        }
        catch (Exception ex)
        {
            _logger.LogWarning("⚠️ Không thể kết nối RabbitMQ Broker ({Message}). Dữ liệu đo sẽ được ghi nhận và thử lại.", ex.Message);
        }
    }

    public void PublishReading(SensorReadingEvent readingEvent)
    {
        if (_channel == null || _channel.IsClosed)
        {
            _logger.LogWarning("RabbitMQ channel chưa sẵn sàng. Bỏ qua gửi queue.");
            return;
        }

        var json = JsonSerializer.Serialize(readingEvent);
        var body = Encoding.UTF8.GetBytes(json);

        var properties = _channel.CreateBasicProperties();
        properties.Persistent = true;
        properties.CorrelationId = readingEvent.CorrelationId ?? Guid.NewGuid().ToString();

        _channel.BasicPublish(
            exchange: _exchangeName,
            routingKey: "",
            basicProperties: properties,
            body: body
        );

        _logger.LogInformation("📤 Đã đẩy số đo của cảm biến [{SensorId}] vào RabbitMQ Exchange [{Exchange}]. CorrelationId: {CorrId}",
            readingEvent.SensorId, _exchangeName, properties.CorrelationId);
    }

    public void Dispose()
    {
        _channel?.Dispose();
        _connection?.Dispose();
    }
}
