using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Domain;
using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Contracts;
using AccountsLens.Contracts.Vault;

namespace AccountsLens.Application.Services;

internal sealed class VaultCredentialService(VaultRepository repository, AccountsLensDbContext database,
    VaultCryptography cryptography, IEventService events, VaultUnlockService unlock, TimeProvider clock)
{
    public async Task<VaultCredentialValue> RevealAsync(Guid ownerId, Guid accountId, Guid versionId,
        CancellationToken cancellationToken)
    {
        await unlock.RequireUnlockedAsync(ownerId, accountId, cancellationToken);
        var version = RequireCredential(await repository.FindVersionAsync(ownerId, accountId, versionId,
            cancellationToken));
        var result = ReadCredential(version, ownerId, accountId);
        await AuditDisclosureAsync(AuditAction.VaultCredentialRevealed, version.Id, cancellationToken);
        return result;
    }

    public async Task<VaultCredentialValue> GetSshPublicKeyAsync(Guid ownerId, Guid accountId, Guid versionId,
        CancellationToken cancellationToken)
    {
        var key = await repository.FindSshPublicKeyAsync(ownerId, accountId, versionId, cancellationToken)
            ?? throw VaultErrors.CredentialNotFound();
        var plaintext = cryptography.Unprotect(key.Payload,
            VaultCryptography.SshPublicKeyContext(ownerId, accountId, versionId, key.Revision));
        try
        {
            return new VaultCredentialValue(CredentialKind.SshKeyPair, Encoding.UTF8.GetString(plaintext));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plaintext);
        }
    }

    public async Task<VaultTotpCode> GenerateTotpAsync(Guid ownerId, Guid accountId, CancellationToken cancellationToken)
    {
        await unlock.RequireUnlockedAsync(ownerId, accountId, cancellationToken);
        var version = RequireCredential(await repository.FindLatestTotpAsync(ownerId, accountId, cancellationToken));
        var totp = ReadCredential(version, ownerId, accountId).Totp!;
        var result = VaultTotp.Generate(totp, clock.GetUtcNow());
        await AuditDisclosureAsync(AuditAction.VaultTotpGenerated, version.Id, cancellationToken);
        return result;
    }

    private static VaultRepository.CredentialPayload RequireCredential(VaultRepository.CredentialLookup? match)
    {
        var ownedAccount = match ?? throw VaultErrors.AccountNotFound();
        return ownedAccount.Version ?? throw VaultErrors.CredentialNotFound();
    }

    private async Task AuditDisclosureAsync(AuditAction action, Guid versionId, CancellationToken cancellationToken)
    {
        await events.AuditAsync(action, AuditResourceType.VaultCredentialVersion, versionId.ToString(),
            EventResult.Success, cancellationToken: cancellationToken);
        await database.SaveChangesAsync(cancellationToken);
    }

    public Guid AppendText(VaultAccount account, Guid id, CredentialKind kind, string? value, bool existed) =>
        AppendVersion(account, id, kind, value is null ? null : Encoding.UTF8.GetBytes(value), existed);

    public Guid AppendTotp(VaultAccount account, Guid id, TotpCredential? totp, bool existed) =>
        AppendVersion(account, id, CredentialKind.Totp,
            totp is null ? null : JsonSerializer.SerializeToUtf8Bytes(totp, ContractJson.Options), existed);

    public Guid AppendSshKeyPair(VaultAccount account, Guid id, SshKeyPair pair, bool existed)
    {
        account.SshFingerprint = SshKeyFormat.Fingerprint(pair.PublicKey, pair.PrivateKey)
            ?? throw VaultErrors.InvalidSshKeyPair();
        var publicKey = Protect(Encoding.UTF8.GetBytes(pair.PublicKey),
            VaultCryptography.SshPublicKeyContext(account.OwnerId, account.Id, id, account.Revision));
        return AppendVersion(account, id, CredentialKind.SshKeyPair, Encoding.UTF8.GetBytes(pair.PrivateKey),
            existed, publicKey);
    }

    private byte[] Protect(byte[] plaintext, string context)
    {
        try
        {
            return cryptography.Protect(plaintext, context);
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plaintext);
        }
    }

    private Guid AppendVersion(VaultAccount account, Guid id, CredentialKind kind, byte[]? plaintext, bool existed,
        byte[]? sshPublicKeyPayload = null)
    {
        var version = new VaultCredentialVersion
        {
            Id = id,
            AccountId = account.Id,
            Kind = kind,
            Revision = account.Revision,
            SshPublicKeyPayload = sshPublicKeyPayload,
            Change = plaintext is null ? CredentialChange.Removed :
                existed ? CredentialChange.Replaced : CredentialChange.Added,
            ChangedAt = account.UpdatedAt,
            ChangedByUserId = account.OwnerId
        };

        if (plaintext is not null)
        {
            version.Payload = Protect(plaintext,
                VaultCryptography.CredentialContext(account.OwnerId, account.Id, kind, id, account.Revision));
        }

        repository.Add(version);
        return id;
    }

    private VaultCredentialValue ReadCredential(VaultRepository.CredentialPayload version, Guid ownerId, Guid accountId)
    {
        if (version.Payload is null)
        {
            throw VaultErrors.CredentialNotFound();
        }

        var plaintext = cryptography.Unprotect(version.Payload,
            VaultCryptography.CredentialContext(ownerId, accountId, version.Kind, version.Id, version.Revision));
        try
        {
            return version.Kind == CredentialKind.Totp
                ? new VaultCredentialValue(version.Kind,
                    Totp: JsonSerializer.Deserialize<TotpCredential>(plaintext, ContractJson.Options))
                : new VaultCredentialValue(version.Kind, Encoding.UTF8.GetString(plaintext));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plaintext);
        }
    }
}
