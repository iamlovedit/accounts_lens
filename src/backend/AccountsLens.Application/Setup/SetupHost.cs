using System.Security.Cryptography;
using System.Text;
using System.Threading.RateLimiting;
using AccountsLens.Application.Extensions;
using Microsoft.AspNetCore.RateLimiting;
using Serilog;

namespace AccountsLens.Application.Setup;

internal static class SetupHost
{
    public static async Task<bool> Initialize(WebApplicationBuilder builder, string[] args)
    {
        var config = builder.Configuration;
        if (string.IsNullOrWhiteSpace(config["Setup:Directory"])) return true;
        var directory = Path.GetFullPath(config["Setup:Directory"]!);
        var store = new SetupStore(directory);
        var existing = config.GetValue<bool>("Setup:UseExisting");
        var externalKeys = config["Vault:Key"] != null || config["Transport:WrappingKey"] != null;
        var externalPostgres = Environment.GetEnvironmentVariable("ConnectionStrings__Postgres") != null;
        var externalRedis = Environment.GetEnvironmentVariable("ConnectionStrings__Redis") != null;
        var external = externalKeys || externalPostgres || externalRedis;
        if (!store.HasState && external && !existing) return true;

        using var lease = store.Lock();
        var database = new SetupDatabase(builder.Environment, store);
        while (!store.Installed)
        {
            if (store.HasPending)
            {
                var pending = store.Read(pending: true);
                await database.Recover(Merge(config, pending.Settings), pending.AdminId);
                if (store.Installed) break;
            }
            if (external && !existing)
                throw new InvalidOperationException("An incomplete installation exists. Restore its original setup configuration.");
            Log.Information("First installation at /setup. Read setup.token in {Directory} on the server", directory);
            await Run(args, config, store, database, existing);
            if (!store.Installed && !store.HasPending) return false;
        }
        var settings = store.Read().Settings;
        if (settings.Count > 0 && externalKeys)
            throw new InvalidOperationException("Conflicting external credentials and installed settings. Restore the original configuration.");
        // Permit endpoint and password rotation without replacing the vault encryption key.
        if (externalPostgres) settings.Remove("ConnectionStrings:Postgres");
        if (externalRedis) settings.Remove("ConnectionStrings:Redis");
        if (config["Passkeys:Origin"] != null) settings.Remove("Passkeys:Origin");
        config.AddInMemoryCollection(settings);
        return true;
    }

    private static IConfigurationRoot Merge(IConfiguration config, Dictionary<string, string?> settings) =>
        new ConfigurationBuilder().AddConfiguration(config).AddInMemoryCollection(settings).Build();

    private static async Task Run(string[] args, IConfiguration config, SetupStore store, SetupDatabase database, bool existing)
    {
        var token = Encoding.UTF8.GetBytes(store.Prepare());
        using var gate = new SemaphoreSlim(1);
        var builder = WebApplication.CreateBuilder(args);
        builder.WebHost.ConfigureKestrel(options => options.Limits.MaxRequestBodySize = 16384);
        builder.Services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = 429;
            options.AddFixedWindowLimiter("setup", limiter =>
            {
                limiter.PermitLimit = 30;
                limiter.Window = TimeSpan.FromMinutes(1);
                limiter.QueueLimit = 0;
            });
        });
        await using var app = builder.Build();
        app.Use(async (context, next) =>
        {
            context.Response.Headers.CacheControl = "no-store";
            context.Response.Headers.ContentSecurityPolicy = "frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
            await next();
        });
        app.UseRouting();
        app.UseRateLimiter();
        app.MapGet("/", () => Results.Redirect("/setup"));
        app.MapGet("/health/live", () => Results.Ok());
        app.MapGet("/health/ready", () => Results.StatusCode(503));
        app.MapPost("/setup/{action}", async (string action, HttpContext context) =>
        {
            var headers = context.Request.Headers;
            if (!Uri.TryCreate(headers.Origin.ToString(), UriKind.Absolute, out var origin) ||
                !string.Equals(origin.Authority, context.Request.Host.Value, StringComparison.OrdinalIgnoreCase) ||
                !(origin.Scheme == "https" || origin.Scheme == "http" && origin.IsLoopback) ||
                headers["Sec-Fetch-Site"].ToString() is not ("" or "same-origin"))
                return Results.Json(new { message = "请通过 HTTPS 或本机地址访问，并检查代理是否保留 Host。" }, statusCode: 403);
            if (!CryptographicOperations.FixedTimeEquals(token, Encoding.UTF8.GetBytes(headers["X-Setup-Token"].ToString())))
                return Results.Json(new { message = "安装凭证无效，请从部署服务器重新读取。" }, statusCode: 403);
            if (!await gate.WaitAsync(0)) return Results.Conflict();
            try
            {
                if (store.Installed || store.HasPending) return Results.Conflict();
                if (action == "verify") return Results.Ok(new { existing });
                var ct = context.RequestAborted;
                var request = await context.Request.ReadFromJsonAsync<SetupRequest>(ct) ?? throw new SetupError("请求无效。");
                switch (action)
                {
                    case "postgres" when !existing:
                        await SetupDatabase.CheckPostgres(request.Postgres(), ct);
                        break;
                    case "redis" when !existing:
                        await SetupDatabase.CheckRedis(request.Redis());
                        break;
                    case "install":
                        var settings = existing ? new Dictionary<string, string?>() : request.Settings();
                        await database.Install(request, Merge(config, settings), settings, ct);
                        break;
                    default: return Results.NotFound();
                }
                return Results.Ok(new { success = true });
            }
            catch (Exception error)
            {
                var message = error is SetupError ? error.Message : "安装未完成，请检查配置、数据库迁移权限和数据目录写入权限。";
                Log.Warning("Setup operation failed ({ErrorType})", error.GetType().Name);
                return Results.Json(new { message }, statusCode: 400);
            }
            finally
            {
                if (store.Installed || store.HasPending)
                    context.Response.OnCompleted(() => { app.Lifetime.StopApplication(); return Task.CompletedTask; });
                gate.Release();
            }
        }).RequireRateLimiting("setup");
        app.Use(async (context, next) =>
        {
            if (context.Request.Path != "/setup" && !context.Request.Path.StartsWithSegments("/assets") &&
                context.GetEndpoint() is null)
            {
                context.Response.StatusCode = 404;
                return;
            }
            await next();
        });
        app.UseFrontend();
        await app.RunAsync();
    }
}
