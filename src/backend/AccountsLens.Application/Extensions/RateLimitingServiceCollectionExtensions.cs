using System.Threading.RateLimiting;
using AccountsLens.Application.Api;
using AccountsLens.Application.Options;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Extensions;

public static class RateLimitingServiceCollectionExtensions
{
    public const string LoginPolicyName = "login";
    internal const string LoginTotpPolicyName = "login-totp";

    public static IServiceCollection AddApplicationRateLimiting(this IServiceCollection services,
        IConfiguration configuration)
    {
        services.AddOptions<RateLimitOptions>()
            .Bind(configuration.GetSection(RateLimitOptions.SectionName))
            .ValidateDataAnnotations()
            .ValidateOnStart();

        // Separate from endpoint policies so rejected requests never read a body or touch Redis.
        services.AddSingleton<PartitionedRateLimiter<string>>(provider =>
        {
            var limit = provider.GetRequiredService<IOptions<RateLimitOptions>>().Value.TransportPermitLimit;
            return PartitionedRateLimiter.Create<string, string>(ip =>
                RateLimitPartition.GetFixedWindowLimiter(ip, _ => new FixedWindowRateLimiterOptions
                {
                    PermitLimit = limit,
                    QueueLimit = 0,
                    Window = TimeSpan.FromMinutes(1)
                }));
        });

        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            foreach (var policy in new[] { LoginPolicyName, LoginTotpPolicyName, "passkey-options", "passkey-finish", "transport" })
                options.AddPolicy(policy, context =>
                {
                    var settings = context.RequestServices.GetRequiredService<IOptions<RateLimitOptions>>().Value;
                    var partitionKey = context.Connection.RemoteIpAddress?.ToString() ?? "unknown";
                    return RateLimitPartition.GetFixedWindowLimiter(partitionKey, _ =>
                        new FixedWindowRateLimiterOptions
                        {
                            AutoReplenishment = true,
                            PermitLimit = settings.LoginPermitLimit * (policy is "passkey-options" or "transport" ? 4 : 1),
                            QueueLimit = 0,
                            Window = TimeSpan.FromSeconds(settings.LoginWindowSeconds)
                        });
                });
            options.OnRejected = async (context, cancellationToken) =>
            {
                var settings = context.HttpContext.RequestServices
                    .GetRequiredService<IOptions<RateLimitOptions>>().Value;
                await ApiResults.WriteRateLimitAsync(context.HttpContext, TimeSpan.FromSeconds(settings.LoginWindowSeconds),
                    "登录请求过于频繁，请稍后再试");
            };
        });

        return services;
    }
}
