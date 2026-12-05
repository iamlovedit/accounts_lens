using System.Buffers.Binary;
using System.Linq.Expressions;
using System.Security.Cryptography;
using System.Text;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Contracts.Vault;
using Microsoft.EntityFrameworkCore;

namespace AccountsLens.Application.Persistence.Repositories;

internal sealed class VaultRepository(AccountsLensDbContext database)
{
    private static readonly Expression<Func<VaultAccount, VaultAccountSummary>> Summary = account =>
        new VaultAccountSummary(account.Id, account.Provider, account.DisplayName, account.MaskedLoginName,
            account.HasPassword, account.HasTotp, account.IsStarred, account.Revision, account.CreatedAt,
            account.UpdatedAt, account.Kind, account.SshFingerprint, account.Note);

    private DbSet<VaultAccount> Accounts => database.Set<VaultAccount>();
    private DbSet<VaultCredentialVersion> Versions => database.Set<VaultCredentialVersion>();
    private DbSet<VaultWriteReceipt> Receipts => database.Set<VaultWriteReceipt>();

    public async Task<PagedResult<VaultAccountSummary>> ListAsync(Guid ownerId, int page, int pageSize,
        CancellationToken cancellationToken)
    {
        var accounts = Accounts.AsNoTracking().Where(account => account.OwnerId == ownerId);
        var total = await accounts.CountAsync(cancellationToken);
        var summaries = await accounts.OrderByDescending(account => account.UpdatedAt)
            .ThenByDescending(account => account.Id).Skip((page - 1) * pageSize).Take(pageSize)
            .Select(Summary).ToListAsync(cancellationToken);
        return new PagedResult<VaultAccountSummary>(summaries, page, pageSize, total);
    }

    public Task<VaultAccountSummary?> FindSummaryAsync(Guid ownerId, Guid accountId,
        CancellationToken cancellationToken) =>
        OwnedAccount(ownerId, accountId).AsNoTracking().Select(Summary).SingleOrDefaultAsync(cancellationToken);

    public Task<VaultAccount?> FindTrackedAccountAsync(Guid ownerId, Guid accountId,
        CancellationToken cancellationToken) =>
        OwnedAccount(ownerId, accountId).SingleOrDefaultAsync(cancellationToken);

    public Task<bool> AccountExistsAsync(Guid ownerId, Guid accountId, CancellationToken cancellationToken) =>
        OwnedAccount(ownerId, accountId).AnyAsync(cancellationToken);

    public async Task<PagedResult<VaultHistoryEntry>?> FindHistoryAsync(Guid ownerId, Guid accountId, int page,
        int pageSize, bool currentOnly, CredentialKind? kind, CancellationToken cancellationToken)
    {
        if (currentOnly)
            return await FindCurrentAsync(ownerId, accountId, page, pageSize, kind, cancellationToken);

        var history = Versions.AsNoTracking().Where(version => version.AccountId == accountId)
            .Select(version => new
            {
                Version = version,
                IsCurrent = !Versions.Any(newer => newer.AccountId == version.AccountId &&
                    newer.Kind == version.Kind && newer.Revision > version.Revision)
            });
        if (kind.HasValue)
        {
            history = history.Where(item => item.Version.Kind == kind.Value);
        }

        var total = await OwnedAccount(ownerId, accountId)
            .Select(account => (int?)history.Count(item => item.Version.AccountId == account.Id))
            .SingleOrDefaultAsync(cancellationToken);
        if (total is null)
        {
            return null;
        }

        var entries = await history.OrderByDescending(item => item.Version.Revision)
            .ThenByDescending(item => item.Version.Id).Skip((page - 1) * pageSize).Take(pageSize)
            .Select(item => new VaultHistoryEntry(item.Version.Id, item.Version.Kind, item.Version.Change,
                item.Version.Revision, item.Version.ChangedAt, item.Version.ChangedByUserId, item.IsCurrent))
            .ToListAsync(cancellationToken);
        return new PagedResult<VaultHistoryEntry>(entries, page, pageSize, total.Value);
    }

    private async Task<PagedResult<VaultHistoryEntry>?> FindCurrentAsync(Guid ownerId, Guid accountId,
        int page, int pageSize, CredentialKind? kind, CancellationToken cancellationToken)
    {
        // One reverse index lookup per kind. Project before UNION ALL to exclude both encrypted payloads.
        var kinds = kind.HasValue ? [kind.Value] : Enum.GetValues<CredentialKind>();
        var latest = kinds.Select(type => Versions
                .Where(version => version.AccountId == accountId && version.Kind == type)
                .OrderByDescending(version => version.Revision).Take(1)
                .Select(version => new
                {
                    version.AccountId, Id = (Guid?)version.Id, version.Kind, version.Change, version.Revision,
                    version.ChangedAt, version.ChangedByUserId
                }))
            .Aggregate((left, right) => left.Concat(right));

        // An empty left join distinguishes an owned account with no matching version from a missing account.
        var rows = await (from account in OwnedAccount(ownerId, accountId)
                          join version in latest on account.Id equals version.AccountId into matches
                          from version in matches.DefaultIfEmpty()
                          orderby version.Revision descending, version.Id descending
                          select version.Id == null ? null : new VaultHistoryEntry(version.Id.Value, version.Kind,
                              version.Change, version.Revision, version.ChangedAt, version.ChangedByUserId, true))
            .ToListAsync(cancellationToken);
        if (rows.Count == 0) return null;

        var entries = rows.OfType<VaultHistoryEntry>().ToArray();
        return new PagedResult<VaultHistoryEntry>(entries.Skip((page - 1) * pageSize).Take(pageSize).ToArray(),
            page, pageSize, entries.Length);
    }

    public Task<CredentialLookup?> FindVersionAsync(Guid ownerId, Guid accountId, Guid versionId,
        CancellationToken cancellationToken) =>
        FindCredentialAsync(ownerId, accountId, Versions.Where(item => item.Id == versionId), cancellationToken);

    public Task<SshPublicKeyLookup?> FindSshPublicKeyAsync(Guid ownerId, Guid accountId, Guid versionId,
        CancellationToken cancellationToken)
    {
        var query = from account in OwnedAccount(ownerId, accountId)
                    join version in Versions on account.Id equals version.AccountId
                    where version.Id == versionId && version.Kind == CredentialKind.SshKeyPair
                    select new SshPublicKeyLookup(version.Revision, version.SshPublicKeyPayload!);
        return query.SingleOrDefaultAsync(cancellationToken);
    }

    public Task<CredentialLookup?> FindLatestTotpAsync(Guid ownerId, Guid accountId,
        CancellationToken cancellationToken)
    {
        var latest = Versions.Where(item => item.Kind == CredentialKind.Totp)
            .OrderByDescending(item => item.Revision);
        return FindCredentialAsync(ownerId, accountId, latest, cancellationToken);
    }

    public Task<PurgeTarget?> FindPurgeTargetAsync(Guid ownerId, Guid accountId, Guid versionId,
        CancellationToken cancellationToken)
    {
        var query = from account in OwnedAccount(ownerId, accountId)
                    from version in Versions.Where(item => item.AccountId == account.Id && item.Id == versionId)
                        .DefaultIfEmpty()
                    select new PurgeTarget(account.Revision, (Guid?)version.Id,
                        Versions.Any(item => item.AccountId == account.Id
                            && item.Kind == version.Kind && item.Revision > version.Revision));
        return query.SingleOrDefaultAsync(cancellationToken);
    }

    public Task<int> DeleteVersionAsync(Guid accountId, Guid versionId, CancellationToken cancellationToken) =>
        Versions.Where(item => item.Id == versionId && item.AccountId == accountId)
            .ExecuteDeleteAsync(cancellationToken);

    public Task<string?> FindPasswordHashAsync(Guid userId, CancellationToken cancellationToken) =>
        database.Set<UserEntity>().Where(user => user.Id == userId)
            .Select(user => user.PasswordHash).SingleOrDefaultAsync(cancellationToken);

    public async Task<VaultWriteReceipt?> LockAndFindReceiptAsync(string scope, CancellationToken cancellationToken)
    {
        // The transaction lock also serializes the case where the receipt does not yet exist.
        var lockId = BinaryPrimitives.ReadInt64BigEndian(SHA256.HashData(Encoding.UTF8.GetBytes(scope)));
        await database.Database.ExecuteSqlInterpolatedAsync(
            $"SELECT pg_advisory_xact_lock({lockId})", cancellationToken);
        return await Receipts.FindAsync([scope], cancellationToken);
    }

    public void Add(VaultAccount account) => Accounts.Add(account);

    public void Remove(VaultAccount account) => Accounts.Remove(account);

    public void Add(VaultCredentialVersion version) => Versions.Add(version);

    public void Add(VaultWriteReceipt receipt) => Receipts.Add(receipt);

    private IQueryable<VaultAccount> OwnedAccount(Guid ownerId, Guid accountId) =>
        Accounts.Where(account => account.OwnerId == ownerId && account.Id == accountId);

    private Task<CredentialLookup?> FindCredentialAsync(Guid ownerId, Guid accountId,
        IQueryable<VaultCredentialVersion> candidates, CancellationToken cancellationToken)
    {
        var matching = candidates.Where(item => item.AccountId == accountId).Take(1);
        var query = from account in OwnedAccount(ownerId, accountId)
                    join version in matching on account.Id equals version.AccountId into matches
                    from version in matches.DefaultIfEmpty()
                    select new CredentialLookup(version);
        return query.AsNoTracking().SingleOrDefaultAsync(cancellationToken);
    }

    public sealed record CredentialLookup(VaultCredentialVersion? Version);

    public sealed record SshPublicKeyLookup(long Revision, byte[] Payload);

    public sealed record PurgeTarget(long Revision, Guid? VersionId, bool HasNewer);
}
