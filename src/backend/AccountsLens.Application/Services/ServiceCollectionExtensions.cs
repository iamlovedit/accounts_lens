using AccountsLens.Application.Options;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Repositories;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace AccountsLens.Application.Services;

public static class ServiceCollectionExtensions
{
    /// <summary>
    /// 注册应用服务。
    /// 生命周期为 Scoped，与仓储和 DbContext 一致。
    /// </summary>
    public static IServiceCollection AddApplicationServices(this IServiceCollection services)
    {
        services.AddScoped<IEventService, EventService>();
        services.TryAddSingleton(TimeProvider.System);
        services.AddSingleton<VaultCryptography>();
        services.AddScoped<LoginTotpService>();
        services.AddScoped<AuthService>();
        services.AddScoped<IAuthService>(sp => sp.GetRequiredService<AuthService>());
        services.AddScoped<IProfileRepository, ProfileRepository>();
        services.AddScoped<ProfileService>();
        return services;
    }

    internal static void AddPasskeys(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddSingleton(new PasskeySite(configuration["Passkeys:Origin"]));
        services.AddScoped<PasskeyRepository>();
        services.AddScoped<PasskeyChallenges>();
        services.AddScoped<PasskeyService>();
    }

    internal static IServiceCollection AddVault(this IServiceCollection services, IConfiguration configuration)
    {
        services.AddOptions<VaultOptions>().Bind(configuration.GetSection(VaultOptions.SectionName))
            .Validate(options => options.HasValidKey(), "Vault:Key must contain 32 bytes encoded as Base64.")
            .ValidateOnStart();
        services.AddScoped<VaultRepository>();
        services.AddScoped<VaultService>();
        services.AddScoped<VaultWriteService>();
        services.AddScoped<VaultCredentialService>();
        services.AddScoped<VaultUnlockService>();
        return services;
    }
}
