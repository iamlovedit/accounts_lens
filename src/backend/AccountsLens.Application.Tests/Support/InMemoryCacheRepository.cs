using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using System.Text.Json;
using AccountsLens.Application.Auth;
using System.Text.Json.Serialization;
using AccountsLens.Application.Persistence.Caching;

namespace AccountsLens.Application.Tests.Support;

/// <summary>
/// ICacheRepository 的内存实现，语义与 RedisCacheRepository 对齐
/// （过期惰性清除、锁令牌校验），供 TestServer 测试替代真实 Redis。
/// </summary>
public sealed class InMemoryCacheRepository : ICacheRepository
{
    private static readonly JsonSerializerOptions SerializerOptions = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private readonly ConcurrentDictionary<string, Entry> _entries = new();
    private readonly ConcurrentDictionary<string, ConcurrentDictionary<string, DateTimeOffset>> _indexes = new();

    public bool FailReservation { get; init; }

    public Task<bool> TryAddAsync<T>(string key, T value, TimeSpan expiry)
    {
        if (FailReservation) throw new IOException("Simulated cache outage");
        TryGetLive(key, out _);
        return Task.FromResult(_entries.TryAdd(key, new Entry(JsonSerializer.Serialize(value, SerializerOptions), ExpireAt(expiry))));
    }

    public bool FailCompareExchange { get; init; }

    public Task<bool> CompareExchangeAsync<T>(string key, T expected, T? replacement, TimeSpan expiry)
        where T : class
    {
        if (FailCompareExchange) throw new IOException("Simulated cache outage");
        if (!TryGetLive(key, out var entry) || entry.Value != JsonSerializer.Serialize(expected, SerializerOptions))
        {
            return Task.FromResult(false);
        }

        return Task.FromResult(replacement is null
            ? _entries.TryRemove(new KeyValuePair<string, Entry>(key, entry))
            : _entries.TryUpdate(key, new Entry(JsonSerializer.Serialize(replacement, SerializerOptions), ExpireAt(expiry)), entry));
    }

    public Task<T?> GetAsync<T>(string key)
    {
        if (!TryGetLive(key, out var entry))
        {
            return Task.FromResult(default(T));
        }

        return Task.FromResult(JsonSerializer.Deserialize<T>(entry.Value, SerializerOptions));
    }

    public Task SetAsync<T>(string key, T value, TimeSpan? expiry = null)
    {
        _entries[key] = new Entry(JsonSerializer.Serialize(value, SerializerOptions), ExpireAt(expiry));
        return Task.CompletedTask;
    }

    public Task<bool> RemoveAsync(string key)
    {
        return Task.FromResult(_entries.TryRemove(key, out _));
    }

    public Task<bool> ExistsAsync(string key)
    {
        return Task.FromResult(TryGetLive(key, out _));
    }

    public Task<T?> TakeAsync<T>(string key) where T : class =>
        Task.FromResult(TryGetLive(key, out var entry) && _entries.TryRemove(new KeyValuePair<string, Entry>(key, entry))
            ? JsonSerializer.Deserialize<T>(entry.Value, SerializerOptions)
            : null);

    private readonly object _sessionLock = new();

    public async Task CreateSessionAsync(string id, AuthSession session, TimeSpan ttl)
    {
        if (BeforeIndexWriteAsync is { } beforeWrite) await beforeWrite();
        lock (_sessionLock)
        {
            StoreSession(id, session, DateTimeOffset.UtcNow + ttl);
        }
    }

    private void StoreSession(string id, AuthSession session, DateTimeOffset expiry)
    {
        var members = _indexes.GetOrAdd(RedisSessionStore.Index(session.UserId), _ => new());
        members[id] = expiry;
        _entries[RedisSessionStore.Key(id)] = new Entry(JsonSerializer.Serialize(session, SerializerOptions), expiry);
    }

    public Task<AuthSession?> RefreshSessionAsync(string id, TimeSpan ttl, SessionClient? client)
    {
        lock (_sessionLock)
        {
            if (!TryGetLive(RedisSessionStore.Key(id), out var entry)) return Task.FromResult<AuthSession?>(null);
            var session = JsonSerializer.Deserialize<AuthSession>(entry.Value, SerializerOptions)!;
            var now = DateTimeOffset.UtcNow;
            var updated = session with
            {
                LastActiveAtUnixMs = Math.Max(session.LastActiveAtUnixMs ?? 0, now.ToUnixTimeMilliseconds()),
                Device = session.Device ?? client?.Device,
                Browser = session.Browser ?? client?.Browser
            };
            StoreSession(id, updated, now + ttl);
            return Task.FromResult<AuthSession?>(updated);
        }
    }

    public Task<bool> RemoveSessionAsync(string id)
    {
        lock (_sessionLock)
        {
            if (!_entries.TryRemove(RedisSessionStore.Key(id), out var entry)) return Task.FromResult(false);
            var session = JsonSerializer.Deserialize<AuthSession>(entry.Value, SerializerOptions)!;
            if (_indexes.TryGetValue(RedisSessionStore.Index(session.UserId), out var members))
                members.TryRemove(id, out _);
            return Task.FromResult(entry.ExpireAt > DateTimeOffset.UtcNow);
        }
    }

    public Task IndexExistingSessionAsync(string id)
    {
        lock (_sessionLock)
        {
            if (TryGetLive(RedisSessionStore.Key(id), out var entry) && entry.ExpireAt is { } expiry)
                StoreSession(id, JsonSerializer.Deserialize<AuthSession>(entry.Value, SerializerOptions)!, expiry);
        }
        return Task.CompletedTask;
    }

    public Task<(T Value, TimeSpan Ttl)?> GetExpiringAsync<T>(string key) where T : class
    {
        var now = DateTimeOffset.UtcNow;
        (T Value, TimeSpan Ttl)? result = TryGetLive(key, out var entry) &&
            entry.ExpireAt is { } expiry && expiry > now &&
            JsonSerializer.Deserialize<T>(entry.Value, SerializerOptions) is { } value
            ? (value, expiry - now)
            : null;
        return Task.FromResult(result);
    }

    public Func<Task>? BeforeIndexWriteAsync { get; set; }
    public bool FailIndexRead { get; set; }

    public Task<string[]> ListIndexAsync(string index)
    {
        if (FailIndexRead) throw new IOException("Simulated session index outage");
        var now = DateTimeOffset.UtcNow;
        return Task.FromResult(_indexes.TryGetValue(index, out var members)
            ? members.Where(entry => entry.Value > now).Select(entry => entry.Key).ToArray()
            : []);
    }

    public async IAsyncEnumerable<string> ScanKeysAsync(string prefix,
        [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        await Task.CompletedTask;
        foreach (var key in _entries.Keys.Where(key => key.StartsWith(prefix, StringComparison.Ordinal)))
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (TryGetLive(key, out _))
            {
                yield return key;
            }
        }
    }

    public Task<long> IncrementAsync(string key, TimeSpan expiry)
    {
        while (true)
        {
            if (TryGetLive(key, out var entry))
            {
                var value = JsonSerializer.Deserialize<long>(entry.Value) + 1;
                if (_entries.TryUpdate(key, entry with { Value = JsonSerializer.Serialize(value) }, entry))
                {
                    return Task.FromResult(value);
                }
            }
            else if (_entries.TryAdd(key, new Entry("1", ExpireAt(expiry))))
            {
                return Task.FromResult(1L);
            }
        }
    }

    private bool TryGetLive(string key, out Entry entry)
    {
        while (_entries.TryGetValue(key, out entry!))
        {
            if (entry.ExpireAt is null || entry.ExpireAt > DateTimeOffset.UtcNow)
            {
                return true;
            }

            if (_entries.TryRemove(new KeyValuePair<string, Entry>(key, entry)))
            {
                break;
            }
        }
        return false;
    }

    private static DateTimeOffset? ExpireAt(TimeSpan? expiry)
    {
        return expiry.HasValue ? DateTimeOffset.UtcNow.Add(expiry.Value) : null;
    }

    private sealed record Entry(string Value, DateTimeOffset? ExpireAt);
}
