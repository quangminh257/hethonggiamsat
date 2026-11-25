namespace Common.Models;

public class SensorReading
{
    public int Id { get; set; }
    public string SensorId { get; set; } = string.Empty;
    public double Value { get; set; }
    public double? MinThreshold { get; set; }
    public double? MaxThreshold { get; set; }
    public bool IsAlert { get; set; }
    public string? AlertMessage { get; set; }
    public DateTime Timestamp { get; set; } = DateTime.UtcNow;

    // Navigation property
    public Sensor? Sensor { get; set; }
}
