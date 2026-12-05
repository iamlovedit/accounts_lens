using AccountsLens.Application.Persistence.Models;
using AccountsLens.Contracts.Auth;
using Microsoft.EntityFrameworkCore;

namespace AccountsLens.Application.Persistence.Repositories;

internal sealed class PasskeyRepository(AccountsLensDbContext db)
{
    private DbSet<Passkey> Keys => db.Set<Passkey>();

    public Task<List<PasskeyInfo>> ListAsync(Guid owner, CancellationToken ct) =>
        Keys.Where(k => k.UserId == owner).OrderByDescending(k => k.CreatedAt)
            .Select(k => new PasskeyInfo(k.Id, k.Name, k.CreatedAt, k.LastUsedAt)).ToListAsync(ct);

    public Task<List<byte[]>> IdsAsync(Guid owner, CancellationToken ct) =>
        Keys.Where(k => k.UserId == owner).Select(k => k.CredentialId).ToListAsync(ct);

    public Task<Passkey?> OwnedAsync(Guid owner, Guid id, CancellationToken ct) =>
        Keys.SingleOrDefaultAsync(k => k.UserId == owner && k.Id == id, ct);

    public Task<bool> ExistsAsync(byte[] id, CancellationToken ct) =>
        Keys.AnyAsync(key => key.CredentialId.SequenceEqual(id), ct);

    public sealed record AssertionKey(Passkey Key, CurrentUserResponse? Identity);

    public Task<AssertionKey?> FindAssertionAsync(byte[] id, Guid? owner, CancellationToken ct)
    {
        // Track the key so the caller commits its counter with the verified operation.
        var matching = Keys.Where(key => key.CredentialId.SequenceEqual(id));
        if (owner.HasValue)
            return matching.Where(key => key.UserId == owner.Value)
                .Select(key => new AssertionKey(key, null)).SingleOrDefaultAsync(ct);

        return (from key in matching
                join user in db.Set<UserEntity>() on key.UserId equals user.Id
                select new AssertionKey(key, new CurrentUserResponse(user.Id, user.Email, user.DisplayName, user.Role)))
            .SingleOrDefaultAsync(ct);
    }

    public sealed record RegistrationUser(string Email, string DisplayName, string PasswordHash)
    {
        public override string ToString() => nameof(RegistrationUser);
    }

    public Task<RegistrationUser?> UserAsync(Guid id, CancellationToken ct) =>
        db.Set<UserEntity>().Where(user => user.Id == id)
            .Select(user => new RegistrationUser(user.Email, user.DisplayName, user.PasswordHash))
            .SingleOrDefaultAsync(ct);

    public void Add(Passkey key) => Keys.Add(key);
    public void Remove(Passkey key) => Keys.Remove(key);
    public Task SaveAsync(CancellationToken ct) => db.SaveChangesAsync(ct);
}
