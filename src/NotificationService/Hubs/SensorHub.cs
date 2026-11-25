using Microsoft.AspNetCore.SignalR;

namespace NotificationService.Hubs;

public class SensorHub : Hub
{
    private readonly ILogger<SensorHub> _logger;

    public SensorHub(ILogger<SensorHub> logger)
    {
        _logger = logger;
    }

    public override async Task OnConnectedAsync()
    {
        _logger.LogInformation("🔌 Client SignalR đã kết nối: [{ConnectionId}]", Context.ConnectionId);
        await base.OnConnectedAsync();
    }

    public override async Task OnDisconnectedAsync(Exception? exception)
    {
        _logger.LogInformation("🔌 Client SignalR đã ngắt kết nối: [{ConnectionId}]", Context.ConnectionId);
        await base.OnDisconnectedAsync(exception);
    }
}
