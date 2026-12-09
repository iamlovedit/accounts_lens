using AccountsLens.Application.Setup;
using AccountsLens.Application.Api;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Endpoints;
using AccountsLens.Application.Extensions;
using AccountsLens.Application.HealthChecks;
using AccountsLens.Application.Idempotency;
using AccountsLens.Application.Services;
using Serilog;

var builder = WebApplication.CreateBuilder(args);
Log.Logger = new LoggerConfiguration()
    .ReadFrom.Configuration(builder.Configuration)
    .CreateLogger();

try
{
    var startupLogger = Log.ForContext("SourceContext", "AccountsLens.Application.Startup");
    startupLogger.Information("Starting {ApplicationName}", builder.Environment.ApplicationName);
    startupLogger.Information("Hosting environment: {EnvironmentName}", builder.Environment.EnvironmentName);
    startupLogger.Information("Content root path: {ContentRootPath}", builder.Environment.ContentRootPath);

    if (!await SetupHost.Initialize(builder, args)) return;

    var services = builder.Services;
    var configuration = builder.Configuration;
    services.AddSerilog();
    services.AddPersistence(configuration, builder.Environment);
    services.AddRedisCache(configuration);
    services.AddApplicationServices();
    services.AddApplicationValidation();
    services.AddApplicationReverseProxy(configuration);
    services.AddApplicationHealthChecks(configuration);
    services.AddApplicationApiVersioning();
    services.AddApplicationAuth(configuration);
    services.AddApplicationRateLimiting(configuration);
    services.AddApplicationIdempotency(configuration);
    services.AddVault(configuration);
    services.AddPasskeys(configuration);
    services.AddSingleton<TransportKeyProtector>();
    services.AddSingleton<TransportKeyStore>();
    await using var app = builder.Build();
    _ = app.Services.GetRequiredService<TransportKeyProtector>();
    app.UseApplicationForwardedHeaders();
    app.UseSerilogRequestLogging();
    app.UseRouting();
    app.UseMiddleware<TransportRateLimitMiddleware>();
    app.UseMiddleware<TransportMiddleware>();
    app.UseMiddleware<ApiExceptionMiddleware>();
    app.UseSensitiveResponseCachePolicy();
    app.UseMiddleware<OriginValidationMiddleware>();
    app.UseRateLimiter();
    app.UseAuthentication();
    app.UseAuthorization();
    app.UseMiddleware<VaultRequestMiddleware>();
    app.UseMiddleware<IdempotencyMiddleware>();

    var api = app.MapGroup("/api");
    var v1 = api.MapApiVersion(1);
    v1.MapTransportKeys();
    v1.MapAuthEndpoints();
    v1.MapPasskeys();
    v1.MapVaultEndpoints();

    app.MapApplicationHealthChecks();
    app.MapApplicationApiDocumentation();
    app.MapGet("/setup", () => Results.Redirect("/"));
    app.UseFrontend();

    await using var startedRegistration = app.Lifetime.ApplicationStarted.Register(() =>
    {
        startupLogger.Information("Application started. Press Ctrl+C to shut down.");
        foreach (var address in app.Urls)
        {
            startupLogger.Information("Now listening on: {Address}", address);
        }
    });
    await using var stoppingRegistration = app.Lifetime.ApplicationStopping.Register(() =>
        startupLogger.Information("Application is shutting down..."));

    startupLogger.Information("Initializing database");
    await app.InitializeDatabaseAsync();
    await app.SeedDevelopmentDataAsync();
    startupLogger.Information("Database initialization completed");
    startupLogger.Information("Initializing Redis");
    await app.InitializeRedisAsync();
    startupLogger.Information("Redis initialization completed");
    await app.RunAsync();
}
catch (Exception exception)
{
    Log.Fatal(exception, "Application terminated unexpectedly");
    Environment.ExitCode = 1;
}
finally
{
    await Log.CloseAndFlushAsync();
}
