namespace Common.Models;

public class Sensor
{
    public string Id { get; set; } = string.Empty;
    public string Name { get; set; } = string.Empty;
    public string Type { get; set; } = string.Empty; // temperature, humidity, gas, light, etc.
    public string Zone { get; set; } = "A"; // A, B, C
    public string Unit { get; set; } = string.Empty; // °C, %, ppm, lux
    public double? MinThreshold { get; set; }
    public double? MaxThreshold { get; set; }
    public string Description { get; set; } = string.Empty;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
