using AccountsLens.Application.Api;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Extensions;
using AccountsLens.Application.Idempotency;
using AccountsLens.Application.Options;
using AccountsLens.Application.Services;
using AccountsLens.Contracts.Auth;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Endpoints;

internal static class LoginTotpEndpoints
{
    public static void MapLoginTotp(this RouteGroupBuilder auth)
    {
        var login = auth.MapGroup("/login").WithMetadata(new SensitiveResponse(), new IdempotencyMiddleware.Bypass());
        login.MapPost("/totp", CompleteLoginAsync).AllowAnonymous()
            .WithRequestValidation<CompleteTotpLoginRequest>()
            .RequireRateLimiting(RateLimitingServiceCollectionExtensions.LoginTotpPolicyName);

        var settings = auth.MapGroup("/totp").RequireAuthorization()
            .WithMetadata(new SensitiveResponse(), new IdempotencyMiddleware.Bypass());
        settings.MapGet("", async (LoginTotpService service, CancellationToken ct) =>
            ApiResults.Ok(await service.StatusAsync(ct)));
        settings.MapPost("/setup", async (StartTotpSetupRequest request, LoginTotpService service, CancellationToken ct) =>
            ApiResults.Ok(await service.StartAsync(request, ct))).WithRequestValidation<StartTotpSetupRequest>();
        settings.MapPost("/enable", async (EnableLoginTotpRequest request, LoginTotpService service, CancellationToken ct) =>
            ApiResults.Ok(await service.EnableAsync(request, ct))).WithRequestValidation<EnableLoginTotpRequest>();
        settings.MapPost("/disable", async (DisableLoginTotpRequest request, LoginTotpService service, CancellationToken ct) =>
            ApiResults.Ok(await service.DisableAsync(request, ct))).WithRequestValidation<DisableLoginTotpRequest>();
    }

    private static async Task<IResult> CompleteLoginAsync(CompleteTotpLoginRequest request, IAuthService auth,
        HttpContext http, IOptions<AuthOptions> options, CancellationToken ct)
    {
        var result = await auth.CompleteTotpLoginAsync(request, http.Connection.RemoteIpAddress,
            SessionClient.Identify(http.Request.Headers.UserAgent.ToString()), ct);
        return AuthEndpoints.SignedIn(result, http, options.Value);
    }
}
