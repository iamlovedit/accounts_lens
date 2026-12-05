using System.Net;
using System.Text.Json;
using AccountsLens.Application.Api;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Extensions;
using AccountsLens.Application.Idempotency;
using AccountsLens.Application.Services;
using AccountsLens.Contracts;
using AccountsLens.Contracts.Auth;
using AccountsLens.Contracts.Vault;
using Microsoft.AspNetCore.Mvc;

namespace AccountsLens.Application.Endpoints;

internal static class VaultEndpoints
{
    public static RouteGroupBuilder MapVaultEndpoints(this RouteGroupBuilder versionGroup)
    {
        var group = versionGroup.MapGroup("/accounts").WithTags("Vault").RequireAuthorization()
            .WithMetadata(new VaultEndpoint(), new SensitiveResponse(), new IdempotencyMiddleware.Bypass());
        group.MapPost("", CreateAsync).WithRequestValidation<CreateVaultAccount>()
            .Produces(StatusCodes.Status201Created)
            .WithMetadata(new VaultWriteEndpoint());
        group.MapGet("", ListAsync);
        group.MapGet("/{id:guid}", GetAsync);
        group.MapPatch("/{id:guid}", UpdateAsync).WithRequestValidation<UpdateVaultAccount>()
            .WithMetadata(new VaultWriteEndpoint());
        group.MapDelete("/{id:guid}", DeleteAsync).WithRequestValidation<DeleteVaultAccount>();
        var passkeyDelete = group.MapGroup("/{id:guid}/delete/passkey").AddEndpointFilter<PasskeyRequestFilter>();
        passkeyDelete.MapPost("/options", DeletePasskeyOptionsAsync).WithRequestValidation<StartVaultAccountDeletion>();
        passkeyDelete.MapPost("/finish", DeletePasskeyFinishAsync).WithRequestValidation<FinishPasskey>();
        group.MapGet("/{id:guid}/history", HistoryAsync);
        group.MapPost("/unlock", UnlockAsync).WithRequestValidation<UnlockVault>();
        group.MapPost("/{id:guid}/credentials/{versionId:guid}/reveal", RevealAsync);
        group.MapGet("/{id:guid}/credentials/{versionId:guid}/ssh-public-key", GetSshPublicKeyAsync);
        group.MapPost("/{id:guid}/totp/code", CodeAsync);
        group.MapDelete("/{id:guid}/history/{versionId:guid}", PurgeAsync)
            .WithMetadata(new VaultWriteEndpoint());
        return versionGroup;
    }

    private static async Task<IResult> CreateAsync(CreateVaultAccount request, HttpContext context,
        ICurrentUser user, VaultService service, CancellationToken cancellationToken) =>
        ApiResults.Created(await service.CreateAsync(user.UserId!.Value, request,
            VaultRequestMiddleware.GetOperation(context), cancellationToken));

    private static async Task<IResult> UpdateAsync(Guid id, UpdateVaultAccount request, HttpContext context,
        ICurrentUser user, VaultService service, CancellationToken cancellationToken) =>
        ApiResults.Ok(await service.UpdateAsync(user.UserId!.Value, id, request,
            VaultRequestMiddleware.GetOperation(context), cancellationToken));

    private static async Task<IResult> DeleteAsync(Guid id, [FromBody] DeleteVaultAccount request,
        ICurrentUser user, VaultService service, CancellationToken cancellationToken)
    {
        await service.DeleteAsync(user.UserId!.Value, id, request, cancellationToken);
        return ApiResults.Ok<object?>(null);
    }

    private static async Task<IResult> GetAsync(Guid id, ICurrentUser user, VaultService service,
        CancellationToken cancellationToken) =>
        ApiResults.Ok(await service.GetAsync(user.UserId!.Value, id, cancellationToken));

    private static async Task<IResult> DeletePasskeyOptionsAsync(Guid id, StartVaultAccountDeletion request,
        ICurrentUser user, VaultService service, CancellationToken cancellationToken) =>
        ApiResults.Ok(await service.DeletePasskeyOptionsAsync(user.UserId!.Value, id, request, cancellationToken));

    private static async Task<IResult> DeletePasskeyFinishAsync(Guid id, FinishPasskey request, ICurrentUser user,
        VaultService service, CancellationToken cancellationToken)
    {
        await service.DeleteWithPasskeyAsync(user.UserId!.Value, id, request, cancellationToken);
        return ApiResults.Ok<object?>(null);
    }

    private static async Task<IResult> ListAsync(int? page, int? pageSize, ICurrentUser user,
        VaultService service, CancellationToken cancellationToken)
    {
        var (number, size) = Pagination(page, pageSize);
        return ApiResults.Ok(await service.ListAsync(user.UserId!.Value, number, size, cancellationToken));
    }

    private static async Task<IResult> HistoryAsync(Guid id, int? page, int? pageSize, bool? currentOnly,
        string? kind, ICurrentUser user,
        VaultService service, CancellationToken cancellationToken)
    {
        var (number, size) = Pagination(page, pageSize);
        CredentialKind? filter = null;
        if (kind is not null)
        {
            if (!Enum.TryParse<CredentialKind>(kind, true, out var parsed) || !Enum.IsDefined(parsed) ||
                JsonNamingPolicy.CamelCase.ConvertName(parsed.ToString()) != kind)
            {
                throw new ApiException(HttpStatusCode.BadRequest, ErrorCode.InvalidRequest, "凭据类型无效");
            }

            filter = parsed;
        }

        return ApiResults.Ok(await service.HistoryAsync(user.UserId!.Value, id, number, size,
            currentOnly ?? false, filter, cancellationToken));
    }

    private static async Task<IResult> UnlockAsync(UnlockVault request, VaultUnlockService unlock,
        CancellationToken cancellationToken) =>
        ApiResults.Ok(await unlock.UnlockAsync(request, cancellationToken));

    private static async Task<IResult> RevealAsync(Guid id, Guid versionId, ICurrentUser user, VaultCredentialService service,
        CancellationToken cancellationToken) =>
        ApiResults.Ok(await service.RevealAsync(user.UserId!.Value, id, versionId, cancellationToken));

    private static async Task<IResult> GetSshPublicKeyAsync(Guid id, Guid versionId, ICurrentUser user,
        VaultCredentialService service, CancellationToken cancellationToken) =>
        ApiResults.Ok(await service.GetSshPublicKeyAsync(user.UserId!.Value, id, versionId, cancellationToken));

    private static async Task<IResult> CodeAsync(Guid id, ICurrentUser user, VaultCredentialService service,
        CancellationToken cancellationToken) =>
        ApiResults.Ok(await service.GenerateTotpAsync(user.UserId!.Value, id, cancellationToken));

    private static async Task<IResult> PurgeAsync(Guid id, Guid versionId, HttpContext context, ICurrentUser user,
        VaultService service, CancellationToken cancellationToken) =>
        ApiResults.Ok(await service.PurgeAsync(user.UserId!.Value, id, versionId,
            VaultRequestMiddleware.GetOperation(context), cancellationToken));

    private static (int Page, int Size) Pagination(int? page, int? pageSize)
    {
        if (page is < 1 or > 1_000_000 || pageSize is < 1 or > 100)
        {
            throw new ApiException(HttpStatusCode.BadRequest, ErrorCode.InvalidRequest, "分页参数超出范围");
        }

        return (page ?? 1, pageSize ?? 20);
    }
}
