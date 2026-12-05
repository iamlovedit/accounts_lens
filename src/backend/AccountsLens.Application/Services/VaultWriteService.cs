using System.Security.Cryptography;
using System.Text.Json;
using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Contracts;
using AccountsLens.Contracts.Vault;

namespace AccountsLens.Application.Services;

// Resolved inside each transaction attempt. All writes share its repository and audit scope.
internal sealed class VaultWriteService(VaultRepository repository, VaultCredentialService credentials,
    VaultCryptography cryptography, IEventService events)
{
    public async Task<VaultAccountReceipt> WithReceiptAsync(VaultOperation? operation,
        Func<VaultWriteService, CancellationToken, Task<VaultAccountReceipt>> write, CancellationToken cancellationToken)
    {
        if (operation is null)
        {
            return await write(this, cancellationToken);
        }

        var saved = await repository.LockAndFindReceiptAsync(operation.Scope, cancellationToken);
        var context = $"vault:receipt:1:{operation.Scope}";
        if (saved is not null)
        {
            var original = cryptography.Unprotect(saved.Fingerprint, context);
            try
            {
                if (!CryptographicOperations.FixedTimeEquals(original, operation.Fingerprint))
                {
                    throw new BusinessException(ErrorCode.IdempotencyKeyReused,
                        "幂等键已用于不同请求");
                }
            }
            finally
            {
                CryptographicOperations.ZeroMemory(original);
            }

            return new VaultAccountReceipt(saved.AccountId, saved.Revision);
        }

        var result = await write(this, cancellationToken);
        repository.Add(new VaultWriteReceipt
        {
            Scope = operation.Scope,
            Fingerprint = cryptography.Protect(operation.Fingerprint, context),
            AccountId = result.Id,
            Revision = result.Revision
        });
        return result;
    }

    public async Task<VaultAccountReceipt> CreateAsync(Guid accountId, Guid ownerId, CreateVaultAccount request,
        RevisionIds ids, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var account = new VaultAccount
        {
            Id = accountId,
            OwnerId = ownerId,
            Kind = request.Kind,
            Provider = request.Provider,
            DisplayName = request.DisplayName.Trim(),
            Note = NormalizeNote(request.Note),
            MaskedLoginName = request.LoginName is { } loginName ? Mask(loginName) : null,
            HasPassword = request.Password is not null,
            HasTotp = request.Totp is not null,
            Revision = 1,
            CreatedAt = now,
            UpdatedAt = now
        };
        repository.Add(account);

        List<Guid> changed = [];
        if (request.SshKey is { } pair)
        {
            changed.Add(credentials.AppendSshKeyPair(account, ids.SshKeyPair, pair, false));
        }
        else
        {
            changed.Add(credentials.AppendText(account, ids.LoginName, CredentialKind.LoginName, request.LoginName, false));
            if (request.Password is not null)
            {
                changed.Add(credentials.AppendText(account, ids.Password, CredentialKind.Password, request.Password, false));
            }

            if (request.Totp is not null)
            {
                changed.Add(credentials.AppendTotp(account, ids.Totp, request.Totp, false));
            }
        }

        await AuditWriteAsync(AuditAction.VaultAccountCreated, accountId, changed, cancellationToken);
        return new VaultAccountReceipt(accountId, account.Revision);
    }

    public async Task<VaultAccountReceipt> UpdateAsync(Guid ownerId, Guid accountId, UpdateVaultAccount request,
        RevisionIds ids, DateTimeOffset now, CancellationToken cancellationToken)
    {
        var account = await repository.FindTrackedAccountAsync(ownerId, accountId, cancellationToken)
            ?? throw VaultErrors.AccountNotFound();
        RequireRevision(account.Revision, request.ExpectedRevision);

        var websiteFields = request.Provider is not null || request.LoginName is not null ||
            request.Password is not null || request.Totp is not null;
        if (account.Kind == VaultAccountKind.SshKey ? websiteFields : request.SshKey is not null)
        {
            throw VaultErrors.InvalidAccountFields();
        }

        account.IsStarred = request.IsStarred ?? account.IsStarred;
        account.Provider = request.Provider ?? account.Provider;
        account.DisplayName = request.DisplayName?.Trim() ?? account.DisplayName;
        if (request.Note is not null)
        {
            account.Note = NormalizeNote(request.Note);
        }

        account.MaskedLoginName = request.LoginName is null ? account.MaskedLoginName : Mask(request.LoginName);
        account.Revision++;
        account.UpdatedAt = now;

        List<Guid> changed = [];
        if (request.LoginName is not null)
        {
            changed.Add(credentials.AppendText(account, ids.LoginName, CredentialKind.LoginName, request.LoginName, true));
        }

        if (request.Password is { } password && (password.Value is not null || account.HasPassword))
        {
            changed.Add(credentials.AppendText(account, ids.Password, CredentialKind.Password, password.Value, account.HasPassword));
            account.HasPassword = password.Value is not null;
        }

        if (request.Totp is { } totp && (totp.Value is not null || account.HasTotp))
        {
            changed.Add(credentials.AppendTotp(account, ids.Totp, totp.Value, account.HasTotp));
            account.HasTotp = totp.Value is not null;
        }

        if (request.SshKey is { } pair)
        {
            changed.Add(credentials.AppendSshKeyPair(account, ids.SshKeyPair, pair, true));
        }

        await AuditWriteAsync(AuditAction.VaultAccountUpdated, accountId, changed, cancellationToken);
        return new VaultAccountReceipt(account.Id, account.Revision);
    }

    public async Task<VaultAccountReceipt> PurgeAsync(Guid ownerId, Guid accountId, Guid versionId,
        CancellationToken cancellationToken)
    {
        var target = await repository.FindPurgeTargetAsync(ownerId, accountId, versionId, cancellationToken)
            ?? throw VaultErrors.AccountNotFound();
        if (target.VersionId is null)
        {
            throw VaultErrors.CredentialNotFound();
        }

        if (!target.HasNewer)
        {
            throw new BusinessException(ErrorCode.VaultCredentialInUse, "当前版本不能清除");
        }

        var deleted = await repository.DeleteVersionAsync(accountId, versionId, cancellationToken);
        if (deleted == 0)
        {
            throw VaultErrors.RevisionConflict();
        }

        await events.AuditAsync(AuditAction.VaultHistoryPurged, AuditResourceType.VaultCredentialVersion,
            versionId.ToString(), EventResult.Success, cancellationToken: cancellationToken);
        return new VaultAccountReceipt(accountId, target.Revision);
    }

    private Task AuditWriteAsync(AuditAction action, Guid accountId, List<Guid> versions,
        CancellationToken cancellationToken)
    {
        return events.AuditAsync(action, AuditResourceType.VaultAccount, accountId.ToString(), EventResult.Success,
            JsonSerializer.Serialize(new { versionIds = versions }), cancellationToken: cancellationToken);
    }

    internal static void RequireRevision(long actual, long expected)
    {
        if (actual != expected)
        {
            throw VaultErrors.RevisionConflict();
        }
    }

    private static string? NormalizeNote(string? note) =>
        string.IsNullOrWhiteSpace(note) ? null : note.Trim().ReplaceLineEndings("\n");

    private static string Mask(string loginName)
    {
        var characters = loginName.EnumerateRunes();
        characters.MoveNext();
        var first = characters.Current;
        return characters.MoveNext() ? $"{first}***" : "***";
    }
}

internal sealed record VaultOperation(string Scope, byte[] Fingerprint);

// Plan IDs before entering the retryable transaction. Omitted fields need no version.
internal readonly record struct RevisionIds(Guid LoginName, Guid Password, Guid Totp, Guid SshKeyPair)
{
    public static RevisionIds For(CreateVaultAccount request) =>
        new(Id(request.LoginName), Id(request.Password), Id(request.Totp), Id(request.SshKey));

    public static RevisionIds For(UpdateVaultAccount request) =>
        new(Id(request.LoginName), Id(request.Password), Id(request.Totp), Id(request.SshKey));

    private static Guid Id(object? change) => change is null ? Guid.Empty : Guid.CreateVersion7();
}
