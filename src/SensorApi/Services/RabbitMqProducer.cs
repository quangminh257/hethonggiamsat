using System.Text;
using System.Text.Json;
using Common.Models;
using RabbitMQ.Client;

namespace SensorApi.Services;

public class RabbitMqProducer : IDisposable
{
    private IConnection? _connection;
    private IModel? _channel;
    private readonly IConfiguration _config;
    private readonly string _queueName;
    private readonly string _exchangeName;
    private readonly ILogger<RabbitMqProducer> _logger;
    private readonly object _syncLock = new();

    public RabbitMqProducer(IConfiguration config, ILogger<RabbitMqProducer> logger)
    {
        _config = config;
        _logger = logger;
        _queueName = config["RabbitMQ:Queue"] ?? "sensor_readings_queue";
        _exchangeName = config["RabbitMQ:Exchange"] ?? "sensor_readings_exchange";

        TryConnect();
    }

    private bool TryConnect()
    {
        lock (_syncLock)
        {
            if (_channel is { IsOpen: true } && _connection is { IsOpen: true })
            {
                return true;
            }

            try
            {
                _channel?.Dispose();
                _connection?.Dispose();

                var factory = new ConnectionFactory
                {
                    HostName = _config["RabbitMQ:Host"] ?? "localhost",
                    Port = int.TryParse(_config["RabbitMQ:Port"], out var port) ? port : 5672,
                    UserName = _config["RabbitMQ:UserName"] ?? "guest",
                    Password = _config["RabbitMQ:Password"] ?? "guest",
                    DispatchConsumersAsync = true,
                    AutomaticRecoveryEnabled = true
                };

                // Hỗ trợ kết nối qua CloudAMQP URI nếu có
                var uri = _config["RabbitMQ:Uri"];
                if (!string.IsNullOrEmpty(uri))
                {
                    factory.Uri = new Uri(uri);
                }

                _connection = factory.CreateConnection();
                _channel = _connection.CreateModel();

                // Khai báo Exchange loại fanout để hỗ trợ nhiều Worker/Service
                _channel.ExchangeDeclare(_exchangeName, ExchangeType.Fanout, durable: true);
                _channel.QueueDeclare(_queueName, durable: true, exclusive: false, autoDelete: false);
                _channel.QueueBind(_queueName, _exchangeName, routingKey: "");

                _logger.LogInformation("✅ RabbitMQ Producer đã kết nối thành công. Queue: [{Queue}]", _queueName);
                return true;
            }
            catch (Exception ex)
            {
                _logger.LogWarning("⚠️ Không thể kết nối RabbitMQ Broker ({Message}). Sẽ tự động thử lại khi nhận số đo mới.", ex.Message);
                return false;
            }
        }
    }

    public bool PublishReading(SensorReadingEvent readingEvent)
    {
        if (!TryConnect() || _channel == null || _channel.IsClosed)
        {
            _logger.LogWarning("RabbitMQ channel chưa sẵn sàng. Bỏ qua gửi queue cho [{SensorId}].", readingEvent.SensorId);
            return false;
        }

        var json = JsonSerializer.Serialize(readingEvent);
        var body = Encoding.UTF8.GetBytes(json);

        lock (_syncLock)
        {
            if (_channel == null || _channel.IsClosed) return false;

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
            return true;
        }
    }

    public void Dispose()
    {
        _channel?.Dispose();
        _connection?.Dispose();
    }
}
