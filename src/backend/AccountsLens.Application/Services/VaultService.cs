using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Configurations;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Application.Persistence.Transactions;
using AccountsLens.Contracts;
using AccountsLens.Contracts.Auth;
using AccountsLens.Contracts.Vault;
using Microsoft.EntityFrameworkCore;
using Npgsql;

namespace AccountsLens.Application.Services;

internal sealed class VaultService(VaultRepository repository, AccountsLensDbContext database,
    ITransactionExecutor transactions, IEventService events, TimeProvider clock, VaultUnlockService unlock,
    PasskeyService passkeys)
{
    public Task<VaultAccountReceipt> CreateAsync(Guid ownerId, CreateVaultAccount request,
        VaultOperation? operation, CancellationToken cancellationToken)
    {
        var accountId = Guid.CreateVersion7();
        var ids = RevisionIds.For(request);
        var now = clock.GetUtcNow();
        return WriteAsync(operation, (service, ct) =>
            service.CreateAsync(accountId, ownerId, request, ids, now, ct), cancellationToken);
    }

    public async Task<VaultAccountReceipt> UpdateAsync(Guid ownerId, Guid accountId, UpdateVaultAccount request,
        VaultOperation? operation, CancellationToken cancellationToken)
    {
        var ids = RevisionIds.For(request);
        var now = clock.GetUtcNow();
        try
        {
            return await WriteAsync(operation, (service, ct) =>
                service.UpdateAsync(ownerId, accountId, request, ids, now, ct), cancellationToken);
        }
        catch (DbUpdateException exception) when (exception.InnerException is PostgresException
        {
            SqlState: PostgresErrorCodes.UniqueViolation,
            ConstraintName: VaultCredentialVersionConfiguration.RevisionIndex
        })
        {
            // A concurrent update can claim the same credential revision before EF checks the account token.
            throw VaultErrors.RevisionConflict();
        }
    }

    public async Task DeleteAsync(Guid ownerId, Guid accountId, DeleteVaultAccount request,
        CancellationToken cancellationToken)
    {
        var account = await GetDeletionTargetAsync(ownerId, accountId, request.ExpectedRevision, cancellationToken);
        if (!await unlock.VerifyPasswordAsync(request.CurrentPassword, cancellationToken))
        {
            throw await RecordDeletionFailureAsync("本站登录密码错误", cancellationToken);
        }

        await DeleteVerifiedAsync(account, cancellationToken);
    }

    public async Task<PasskeyOptions> DeletePasskeyOptionsAsync(Guid ownerId, Guid accountId,
        StartVaultAccountDeletion request, CancellationToken cancellationToken)
    {
        var account = await GetAsync(ownerId, accountId, cancellationToken);
        VaultWriteService.RequireRevision(account.Revision, request.ExpectedRevision);
        return await passkeys.OptionsAsync(PasskeyPurpose.VaultDelete, cancellationToken,
            new PasskeyChallenges.VaultDeletion(accountId, account.Revision));
    }

    public async Task DeleteWithPasskeyAsync(Guid ownerId, Guid accountId, FinishPasskey request,
        CancellationToken cancellationToken)
    {
        var revision = await passkeys.VerifyVaultDeletionAsync(accountId, request, cancellationToken)
            ?? throw await RecordDeletionFailureAsync(PasskeyService.VerificationFailed, cancellationToken);
        var account = await GetDeletionTargetAsync(ownerId, accountId, revision, cancellationToken);
        await DeleteVerifiedAsync(account, cancellationToken);
    }

    private async Task<VaultAccount> GetDeletionTargetAsync(Guid ownerId, Guid accountId, long revision,
        CancellationToken cancellationToken)
    {
        var account = await repository.FindTrackedAccountAsync(ownerId, accountId, cancellationToken)
            ?? throw VaultErrors.AccountNotFound();
        VaultWriteService.RequireRevision(account.Revision, revision);
        return account;
    }

    private async Task<BusinessException> RecordDeletionFailureAsync(string message, CancellationToken cancellationToken)
    {
        await events.SecurityAsync(SecurityEventType.VaultAccountDeleteFailed, EventResult.Denied,
            cancellationToken: cancellationToken);
        await database.SaveChangesAsync(cancellationToken);
        return new BusinessException(ErrorCode.InvalidCredentials, message);
    }

    private async Task DeleteVerifiedAsync(VaultAccount account, CancellationToken cancellationToken)
    {
        repository.Remove(account);
        await events.AuditAsync(AuditAction.VaultAccountDeleted, AuditResourceType.VaultAccount,
            account.Id.ToString(), EventResult.Success, cancellationToken: cancellationToken);
        await database.SaveChangesAsync(cancellationToken);
    }

    public Task<PagedResult<VaultAccountSummary>> ListAsync(Guid ownerId, int page, int pageSize,
        CancellationToken cancellationToken) =>
        repository.ListAsync(ownerId, page, pageSize, cancellationToken);

    public async Task<VaultAccountSummary> GetAsync(Guid ownerId, Guid accountId, CancellationToken cancellationToken) =>
        await repository.FindSummaryAsync(ownerId, accountId, cancellationToken)
            ?? throw VaultErrors.AccountNotFound();

    public async Task<PagedResult<VaultHistoryEntry>> HistoryAsync(Guid ownerId, Guid accountId, int page,
        int pageSize, bool currentOnly, CredentialKind? kind, CancellationToken cancellationToken) =>
        await repository.FindHistoryAsync(ownerId, accountId, page, pageSize, currentOnly, kind, cancellationToken)
            ?? throw VaultErrors.AccountNotFound();

    public async Task<VaultAccountReceipt> PurgeAsync(Guid ownerId, Guid accountId, Guid versionId,
        VaultOperation? operation, CancellationToken cancellationToken)
    {
        await unlock.RequireUnlockedAsync(ownerId, accountId, cancellationToken);
        return await WriteAsync(operation, (service, ct) => service.PurgeAsync(ownerId, accountId, versionId, ct),
            cancellationToken);
    }

    private Task<VaultAccountReceipt> WriteAsync(VaultOperation? operation,
        Func<VaultWriteService, CancellationToken, Task<VaultAccountReceipt>> write, CancellationToken cancellationToken)
    {
        return transactions.ExecuteAsync<VaultWriteService, VaultAccountReceipt>(
            (service, ct) => service.WithReceiptAsync(operation, write, ct), cancellationToken: cancellationToken);
    }
}
