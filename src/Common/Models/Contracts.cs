namespace Common.Models;

public class SensorReadingEvent
{
    public string SensorId { get; set; } = string.Empty;
    public string SensorName { get; set; } = string.Empty;
    public string SensorType { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public double Value { get; set; }
    public double? MinThreshold { get; set; }
    public double? MaxThreshold { get; set; }
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;
    public string? CorrelationId { get; set; }
}

public class SensorAlertEvent
{
    public string SensorId { get; set; } = string.Empty;
    public string SensorName { get; set; } = string.Empty;
    public string SensorType { get; set; } = string.Empty;
    public string Unit { get; set; } = string.Empty;
    public double Value { get; set; }
    public double? MinThreshold { get; set; }
    public double? MaxThreshold { get; set; }
    public string AlertMessage { get; set; } = string.Empty;
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;
}

public record CreateSensorRequest(
    string Id,
    string Name,
    string Type,
    string Unit,
    double? MinThreshold,
    double? MaxThreshold,
    string? Description,
    string? Zone = null
);

public record UpdateSensorRequest(
    string Name,
    string Type,
    string Unit,
    double? MinThreshold,
    double? MaxThreshold,
    string? Description,
    string? Zone = null
);

public record SendReadingRequest(
    double Value,
    DateTime? Timestamp
);
