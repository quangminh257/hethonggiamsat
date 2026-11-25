using Microsoft.EntityFrameworkCore;
using MonitorWorker;
using MonitorWorker.Data;

var builder = Host.CreateApplicationBuilder(args);

var connectionString = builder.Configuration.GetConnectionString("DefaultConnection") 
    ?? "Data Source=iot_sensor.db";

builder.Services.AddDbContext<WorkerDbContext>(options =>
    options.UseSqlite(connectionString));

builder.Services.AddHostedService<Worker>();

var host = builder.Build();

host.Run();
