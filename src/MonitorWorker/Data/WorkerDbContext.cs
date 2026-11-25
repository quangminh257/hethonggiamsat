using Common.Models;
using Microsoft.EntityFrameworkCore;

namespace MonitorWorker.Data;

public class WorkerDbContext : DbContext
{
    public WorkerDbContext(DbContextOptions<WorkerDbContext> options) : base(options) { }

    public DbSet<Sensor> Sensors => Set<Sensor>();
    public DbSet<SensorReading> Readings => Set<SensorReading>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Sensor>().HasKey(s => s.Id);
        modelBuilder.Entity<SensorReading>().HasKey(r => r.Id);
        modelBuilder.Entity<SensorReading>()
            .HasIndex(r => new { r.SensorId, r.Timestamp });
    }

    public void EnableWalMode()
    {
        try
        {
            Database.ExecuteSqlRaw("PRAGMA journal_mode=WAL;");
            Database.ExecuteSqlRaw("PRAGMA busy_timeout=5000;");
            Database.ExecuteSqlRaw("PRAGMA synchronous=NORMAL;");
        }
        catch { }
    }
}
