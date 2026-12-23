using Common.Models;
using Microsoft.EntityFrameworkCore;

namespace SensorApi.Data;

public class SensorDbContext : DbContext
{
    public SensorDbContext(DbContextOptions<SensorDbContext> options) : base(options) { }

    public DbSet<Sensor> Sensors => Set<Sensor>();
    public DbSet<SensorReading> Readings => Set<SensorReading>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        modelBuilder.Entity<Sensor>().HasKey(s => s.Id);
        modelBuilder.Entity<SensorReading>().HasKey(r => r.Id);
        modelBuilder.Entity<SensorReading>()
            .HasIndex(r => new { r.SensorId, r.Timestamp });
    }

    // Tối ưu hóa SQLite: Bật WAL mode và thiết lập busy timeout để tránh database locking giữa nhiều service
    public void EnableWalMode()
    {
        try
        {
            Database.ExecuteSqlRaw("PRAGMA journal_mode=WAL;");
            Database.ExecuteSqlRaw("PRAGMA busy_timeout=5000;");
            Database.ExecuteSqlRaw("PRAGMA synchronous=NORMAL;");
        }
        catch { }

        // Bổ sung cột Zone nếu file SQLite cũ đã được tạo trước đó
        try
        {
            Database.ExecuteSqlRaw("ALTER TABLE Sensors ADD COLUMN Zone TEXT NOT NULL DEFAULT 'A';");
        }
        catch { }
    }
}
