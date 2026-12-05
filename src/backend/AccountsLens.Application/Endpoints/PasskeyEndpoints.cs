using System.Net;
using AccountsLens.Contracts;
using AccountsLens.Application.Api;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Extensions;
using AccountsLens.Application.Idempotency;
using AccountsLens.Application.Options;
using AccountsLens.Application.Services;
using AccountsLens.Contracts.Auth;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Endpoints;

internal static class PasskeyEndpoints
{
    internal static void MapPasskeys(this RouteGroupBuilder version)
    {
        var group = version.MapGroup("/auth/passkeys").WithTags("Passkeys")
            .WithMetadata(new IdempotencyMiddleware.Bypass(), new SensitiveResponse()).RequireAuthorization();
        group.AddEndpointFilter<PasskeyRequestFilter>();
        group.MapGet("/status", (PasskeySite site) => ApiResults.Ok(new { enabled = site.Provider != null }))
            .AllowAnonymous();
        group.MapGet("/", async (PasskeyService service, CancellationToken ct) =>
            ApiResults.Ok(await service.ListAsync(ct)));
        group.MapPost("/login/options", async (PasskeyService service, CancellationToken ct) =>
            ApiResults.Ok(await service.OptionsAsync(PasskeyPurpose.Login, ct)))
            .AllowAnonymous().RequireRateLimiting("passkey-options");
        group.MapPost("/login/finish", async (FinishPasskey request, PasskeyService service,
            HttpContext http, IOptions<AuthOptions> options, CancellationToken ct) =>
            AuthEndpoints.SignedIn(await service.LoginAsync(request, http.Connection.RemoteIpAddress,
                    SessionClient.Identify(http.Request.Headers.UserAgent.ToString()), ct)
                ?? throw new ApiException(HttpStatusCode.Unauthorized, ErrorCode.InvalidCredentials,
                    PasskeyService.VerificationFailed),
                http, options.Value))
            .WithRequestValidation<FinishPasskey>().AllowAnonymous().RequireRateLimiting("passkey-finish");

        var unlock = group.MapGroup("/unlock").WithMetadata(new VaultEndpoint());
        unlock.MapPost("/options", async (PasskeyService service, CancellationToken ct) =>
            ApiResults.Ok(await service.OptionsAsync(PasskeyPurpose.Unlock, ct)));
        unlock.MapPost("/finish", async (FinishPasskey request, PasskeyService service, CancellationToken ct) =>
            ApiResults.Ok(await service.UnlockAsync(request, ct))).WithRequestValidation<FinishPasskey>();
        group.MapPost("/register/options", async (RegisterPasskey request, PasskeyService service, CancellationToken ct) =>
            ApiResults.Ok(await service.RegisterOptionsAsync(request, ct))).WithRequestValidation<RegisterPasskey>();
        group.MapPost("/register/finish", async (FinishPasskey request, PasskeyService service, CancellationToken ct) =>
        {
            await service.RegisterAsync(request, ct);
            return ApiResults.Ok<object?>(null);
        }).WithRequestValidation<FinishPasskey>();
        group.MapPatch("/{id:guid}", async (Guid id, RenamePasskey request, PasskeyService service, CancellationToken ct) =>
        {
            await service.RenameAsync(id, request, ct);
            return ApiResults.Ok<object?>(null);
        }).WithRequestValidation<RenamePasskey>();
        group.MapPost("/{id:guid}/delete", async (Guid id, DeletePasskey request, PasskeyService service, CancellationToken ct) =>
        {
            await service.DeleteAsync(id, request, ct);
            return ApiResults.Ok<object?>(null);
        }).WithRequestValidation<DeletePasskey>();
    }
}
