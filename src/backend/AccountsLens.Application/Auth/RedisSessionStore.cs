using System.Buffers.Text;
using System.Security.Cryptography;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Contracts.Auth;

namespace AccountsLens.Application.Auth;

/// <summary>
/// 基于 <see cref="ICacheRepository"/> 的 Redis 会话存储；键自动带全局 KeyPrefix。
/// </summary>
public sealed class RedisSessionStore(ICacheRepository cache, TimeProvider clock, ILogger<RedisSessionStore>? logger = null) : ISessionStore
{
    private const int SessionBatchSize = 128;
    private const string SessionPrefix = "session:";
    internal const string IndexPrefix = "session-index:";
    private const string IndexInitializedKey = "session-index:v2:initialized";

    public async Task<string> CreateAsync(AuthSession session, TimeSpan ttl)
    {
        var sessionId = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
        try
        {
            await cache.CreateSessionAsync(sessionId, session, ttl);
            return sessionId;
        }
        catch
        {
            // Redis may have applied the write before the connection failed.
            try { await RemoveAsync(sessionId); }
            catch (Exception) { logger?.LogError("Failed to revoke a newly created session after a cache failure"); }
            throw;
        }
    }

    public Task<AuthSession?> GetAndRefreshAsync(string sessionId, TimeSpan ttl, SessionClient? client = null) =>
        cache.RefreshSessionAsync(sessionId, ttl, client);

    public Task<bool> RemoveAsync(string sessionId) => cache.RemoveSessionAsync(sessionId);

    public async Task<IReadOnlyList<ActiveSessionInfo>> ListActiveAsync(Guid userId, string currentSessionId,
        CancellationToken cancellationToken)
    {
        var members = await cache.ListIndexAsync(Index(userId));
        var active = new List<ActiveSessionInfo>(members.Length);
        foreach (var batch in members.Chunk(SessionBatchSize))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var sessions = await Task.WhenAll(batch.Select(async sessionId =>
            {
                var time = clock.GetUtcNow();
                var entry = await cache.GetExpiringAsync<AuthSession>(Key(sessionId));
                if (entry is not { Value: { } session, Ttl: var ttl } || session.UserId != userId)
                {
                    return null;
                }

                DateTimeOffset? lastActiveAt = session.LastActiveAtUnixMs is { } millis
                    ? DateTimeOffset.FromUnixTimeMilliseconds(millis)
                    : null;
                return new ActiveSessionInfo(ManagementId(sessionId), session.CreatedAt, time.Add(ttl),
                    sessionId == currentSessionId, session.Method, session.SourceNetwork,
                    session.Device, session.Browser, lastActiveAt);
            }));
            active.AddRange(sessions.OfType<ActiveSessionInfo>());
        }

        return [
            .. active.OrderByDescending(session => session.IsCurrent)
                .ThenByDescending(session => session.CreatedAt)
                .ThenByDescending(session => session.Id)
        ];
    }

    public async Task<SessionRevocation> RevokeOtherAsync(Guid userId, string currentSessionId, Guid id,
        CancellationToken cancellationToken)
    {
        if (id == ManagementId(currentSessionId))
        {
            return SessionRevocation.CurrentSession;
        }

        var members = await cache.ListIndexAsync(Index(userId));
        var target = members.FirstOrDefault(sessionId => ManagementId(sessionId) == id);
        if (target is null)
        {
            return SessionRevocation.NotFound;
        }

        cancellationToken.ThrowIfCancellationRequested();
        return await RemoveOwnedAsync(userId, target) ? SessionRevocation.Revoked : SessionRevocation.NotFound;
    }

    public async Task<int> RevokeOthersAsync(Guid userId, string currentSessionId, CancellationToken cancellationToken)
    {
        var members = await cache.ListIndexAsync(Index(userId));
        var others = members.Where(sessionId => sessionId != currentSessionId);
        var revokedCount = 0;
        foreach (var batch in others.Chunk(SessionBatchSize))
        {
            cancellationToken.ThrowIfCancellationRequested();
            var removed = await Task.WhenAll(batch.Select(sessionId => RemoveOwnedAsync(userId, sessionId)));
            revokedCount += removed.Count(revoked => revoked);
        }

        return revokedCount;
    }

    private async Task<bool> RemoveOwnedAsync(Guid userId, string sessionId)
    {
        var entry = await cache.GetExpiringAsync<AuthSession>(Key(sessionId));
        // The bearer key is never reassigned, and refresh cannot recreate a removed key.
        return entry?.Value.UserId == userId && await RemoveAsync(sessionId);
    }

    internal async Task InitializeIndexAsync(CancellationToken cancellationToken)
    {
        if (await cache.ExistsAsync(IndexInitializedKey))
        {
            return;
        }

        await foreach (var key in cache.ScanKeysAsync(SessionPrefix, cancellationToken))
        {
            await cache.IndexExistingSessionAsync(key[SessionPrefix.Length..]);
        }

        await cache.SetAsync(IndexInitializedKey, true);
    }

    // The digest is a management reference, independent of the bearer value accepted by authentication.
    private static Guid ManagementId(string sessionId) =>
        new(Fingerprint.Hash(sessionId).AsSpan(0, 16));

    internal static string Index(Guid userId) => $"{IndexPrefix}{userId:N}";

    internal static string Key(string sessionId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(sessionId);
        return SessionPrefix + sessionId;
    }
}
