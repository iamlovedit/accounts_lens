using AccountsLens.Application.Auth;
using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Contracts;
using AccountsLens.Contracts.Vault;

namespace AccountsLens.Application.Services;

internal sealed class VaultUnlockService(ICacheRepository cache, ICurrentUser currentUser,
    VaultRepository repository, AccountsLensDbContext database, IEventService events, TimeProvider timeProvider)
{
    private static readonly TimeSpan UnlockLifetime = TimeSpan.FromMinutes(5);

    public async Task<VaultUnlockResult> UnlockAsync(UnlockVault request, CancellationToken cancellationToken)
    {
        var valid = await VerifyPasswordAsync(request.Password, cancellationToken);
        return await CompleteAsync(valid, "本站登录密码错误", cancellationToken);
    }

    public async Task<bool> VerifyPasswordAsync(string password, CancellationToken cancellationToken)
    {
        await CheckLimitAsync();
        var hash = await repository.FindPasswordHashAsync(currentUser.UserId!.Value, cancellationToken);
        return PasswordHasher.Verify(password, hash ?? PasswordHasher.DummyHash) && hash is not null;
    }

    internal Task CheckLimitAsync() =>
        cache.CheckAttemptsAsync("vault-unlock-attempts", currentUser.UserId!.Value);

    internal async Task<VaultUnlockResult> CompleteAsync(bool valid, string failure, CancellationToken cancellationToken)
    {
        await events.SecurityAsync(valid ? SecurityEventType.VaultUnlockSucceeded : SecurityEventType.VaultUnlockFailed,
            valid ? EventResult.Success : EventResult.Denied, cancellationToken: cancellationToken);
        await database.SaveChangesAsync(cancellationToken);

        if (!valid)
        {
            throw new BusinessException(ErrorCode.VaultUnlockFailed, failure);
        }

        var expiresAt = timeProvider.GetUtcNow().Add(UnlockLifetime);
        await cache.SetAsync(GrantKey(), expiresAt, UnlockLifetime);
        return new VaultUnlockResult(expiresAt);
    }

    public async Task<bool> IsUnlockedAsync()
    {
        var expiresAt = await cache.GetAsync<DateTimeOffset>(GrantKey());
        return expiresAt > timeProvider.GetUtcNow();
    }

    internal async Task RequireUnlockedAsync(Guid ownerId, Guid accountId, CancellationToken cancellationToken)
    {
        if (await IsUnlockedAsync())
        {
            return;
        }

        if (!await repository.AccountExistsAsync(ownerId, accountId, cancellationToken))
        {
            throw VaultErrors.AccountNotFound();
        }

        throw VaultErrors.Locked();
    }

    private string GrantKey()
    {
        var sessionId = currentUser.SessionId ?? throw new BusinessException(ErrorCode.AuthenticationRequired, "未登录或会话已过期");
        var sessionHash = Fingerprint.Hex(sessionId);
        return $"vault-unlock:{currentUser.UserId:N}:{sessionHash}";
    }
}
