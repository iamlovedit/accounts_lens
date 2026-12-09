using AccountsLens.Application.Api;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Events;
using AccountsLens.Application.Extensions;
using AccountsLens.Application.Options;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Transactions;
using AccountsLens.Application.Services;
using AccountsLens.Contracts;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using StackExchange.Redis;

namespace AccountsLens.Application.Setup;

internal sealed class SetupDatabase(IHostEnvironment environment, SetupStore store)
{
    public static async Task CheckPostgres(string connection, CancellationToken ct)
    {
        try
        {
            var options = new NpgsqlConnectionStringBuilder(connection) { Pooling = false, Timeout = 5 };
            await using var db = new NpgsqlConnection(options.ConnectionString);
            await db.OpenAsync(ct);
            if (db.PostgreSqlVersion.Major < 17) throw new SetupError("需要 PostgreSQL 17 或更高版本。");
            await using var query = new NpgsqlCommand("SELECT to_regclass('users') IS NOT NULL", db);
            if (await query.ExecuteScalarAsync(ct) is true)
            {
                query.CommandText = "SELECT EXISTS (SELECT FROM users)";
                if (await query.ExecuteScalarAsync(ct) is true) throw AlreadyUsed();
            }
        }
        catch (Exception e) when (e is not SetupError)
        {
            throw new SetupError("无法检查 PostgreSQL，请核对连接信息、版本和权限。");
        }
    }

    private static SetupError AlreadyUsed() => new("数据库已有用户，不能再次创建初始管理员。请使用原配置启动。");

    public static async Task CheckRedis(string connection)
    {
        try
        {
            var options = ConfigurationOptions.Parse(connection);
            options.ConnectTimeout = 5000;
            options.ConnectRetry = 0;
            options.AbortOnConnectFail = true;
            using var redis = await ConnectionMultiplexer.ConnectAsync(options);
            var db = redis.GetDatabase();
            var key = "accounts-lens:setup:" + Guid.NewGuid().ToString("N");
            await db.StringSetAsync(key, "1", TimeSpan.FromSeconds(30));
            if (await db.StringGetAsync(key) != "1" || !await db.KeyDeleteAsync(key))
                throw new InvalidOperationException();
        }
        catch (Exception) { throw new SetupError("Redis 读写测试失败，请核对地址、认证、库编号和权限。"); }
    }

    private ServiceProvider Services(IConfiguration config)
    {
        var services = new ServiceCollection();
        services.AddLogging();
        services.AddPersistence(config, environment);
        services.AddHttpContextAccessor();
        services.AddScoped<ICurrentUser, HttpContextCurrentUser>();
        services.AddScoped<IEventService, EventService>();
        services.AddSingleton(TimeProvider.System);
        return services.BuildServiceProvider();
    }

    public async Task Install(SetupRequest request, IConfiguration config, Dictionary<string, string?> settings,
        CancellationToken ct)
    {
        var email = request.AdminEmail();
        if (string.IsNullOrWhiteSpace(config["Vault:Key"]) || !new VaultOptions { Key = config["Vault:Key"] }.HasValidKey())
            throw new SetupError("请检查外部凭据库密钥配置。");
        using var protector = new TransportKeyProtector(config);
        _ = new PasskeySite(config["Passkeys:Origin"]);
        await CheckPostgres(config.GetConnectionString("Postgres")!, ct);
        await CheckRedis(config.GetConnectionString("Redis")!);
        await using var services = Services(config);
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
        var connection = new NpgsqlConnectionStringBuilder(db.Database.GetConnectionString())
            { Pooling = false, Multiplexing = false };
        db.Database.SetConnectionString(connection.ConnectionString);
        await db.Database.MigrateAsync(ct);
        var now = DateTimeOffset.UtcNow;
        var user = new UserEntity
        {
            Email = email, DisplayName = "管理员", PasswordHash = PasswordHasher.Hash(request.Password!),
            Role = UserRole.PlatformAdmin, CreatedAt = now, UpdatedAt = now
        };
        var transaction = scope.ServiceProvider.GetRequiredService<ITransactionExecutor>();
        store.Stage(new Installation(user.Id, settings));
        await transaction.ExecuteAsync<IServiceProvider>(async (provider, token) =>
        {
            var context = provider.GetRequiredService<AccountsLensDbContext>();
            await LockUsers(context, token);
            if (await context.Set<UserEntity>().AnyAsync(token)) throw AlreadyUsed();
            context.Add(user);
            await provider.GetRequiredService<IEventService>().AuditAsync(AuditAction.UserCreated,
                AuditResourceType.User, user.Id.ToString(), EventResult.Success, actorUserId: user.Id,
                actorRole: user.Role.ToString(), cancellationToken: token);
        }, cancellationToken: ct);
        store.Finish();
    }

    private static Task LockUsers(AccountsLensDbContext db, CancellationToken ct) =>
        db.Database.ExecuteSqlRawAsync("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE", ct);

    // A crash can separate PostgreSQL COMMIT from the local rename. Wait for the
    // original transaction before deciding whether its exact administrator exists.
    public async Task Recover(IConfiguration config, Guid id)
    {
        await using var services = Services(config);
        await using var scope = services.CreateAsyncScope();
        var transaction = scope.ServiceProvider.GetRequiredService<ITransactionExecutor>();
        var committed = await transaction.ExecuteAsync<AccountsLensDbContext, bool>(async (db, ct) =>
        {
            await LockUsers(db, ct);
            return await db.Set<UserEntity>().AnyAsync(u => u.Id == id, ct);
        });
        if (committed) store.Finish();
        else store.DiscardPending();
    }
}
