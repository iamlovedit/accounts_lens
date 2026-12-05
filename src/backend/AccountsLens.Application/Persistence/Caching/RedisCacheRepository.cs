using System.Runtime.CompilerServices;
using System.Text.Json;
using System.Text.Json.Serialization;
using AccountsLens.Application.Options;
using Microsoft.Extensions.Options;
using StackExchange.Redis;

namespace AccountsLens.Application.Persistence.Caching;

public sealed partial class RedisCacheRepository(IConnectionMultiplexer multiplexer, IOptions<RedisOptions> options)
    : ICacheRepository
{
    private static readonly JsonSerializerOptions SerializerOptions = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull
    };

    private const string IncrementScript = """
                                           local count = redis.call("incr", KEYS[1])
                                           if count == 1 then
                                               redis.call("pexpire", KEYS[1], ARGV[1])
                                           end
                                           return count
                                           """;

    private readonly string _keyPrefix = options.Value.KeyPrefix;

    private IDatabase Database { get; } = multiplexer.GetDatabase();

    public Task<bool> TryAddAsync<T>(string key, T value, TimeSpan expiry) =>
        Database.StringSetAsync(Prefix(key), JsonSerializer.Serialize(value, SerializerOptions),
            (Expiration)expiry, When.NotExists);

    public async Task<bool> CompareExchangeAsync<T>(string key, T expected, T? replacement, TimeSpan expiry)
        where T : class
    {
        const string script = """
            if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end
            if #ARGV == 1 then return redis.call('del', KEYS[1]) end
            redis.call('psetex', KEYS[1], ARGV[3], ARGV[2])
            return 1
            """;
        var current = JsonSerializer.Serialize(expected, SerializerOptions);
        RedisValue[] args = replacement is null
            ? [current]
            : [current, JsonSerializer.Serialize(replacement, SerializerOptions), (long)expiry.TotalMilliseconds];
        return (long)await Database.ScriptEvaluateAsync(script, [Prefix(key)], args) == 1;
    }

    public async Task<T?> GetAsync<T>(string key)
    {
        var value = await Database.StringGetAsync(Prefix(key));
        return value.HasValue ? JsonSerializer.Deserialize<T>(value.ToString(), SerializerOptions) : default;
    }

    public Task SetAsync<T>(string key, T value, TimeSpan? expiry = null)
    {
        var serialized = JsonSerializer.Serialize(value, SerializerOptions);
        return Database.StringSetAsync(Prefix(key), serialized, ToExpiration(expiry));
    }

    public Task<bool> RemoveAsync(string key)
    {
        return Database.KeyDeleteAsync(Prefix(key));
    }

    public Task<bool> ExistsAsync(string key)
    {
        return Database.KeyExistsAsync(Prefix(key));
    }

    public async Task<T?> TakeAsync<T>(string key) where T : class
    {
        var value = await Database.StringGetDeleteAsync(Prefix(key));
        return value.HasValue ? JsonSerializer.Deserialize<T>(value.ToString(), SerializerOptions) : null;
    }

    public async Task<(T Value, TimeSpan Ttl)?> GetExpiringAsync<T>(string key) where T : class
    {
        var result = await Database.StringGetWithExpiryAsync(Prefix(key));
        return result.Expiry is { Ticks: > 0 } ttl && result.Value.HasValue &&
            JsonSerializer.Deserialize<T>(result.Value.ToString(), SerializerOptions) is { } value
            ? (value, ttl)
            : null;
    }

    public async Task<string[]> ListIndexAsync(string index)
    {
        const string script = """
            local now = redis.call('time')
            local millis = now[1] * 1000 + math.floor(now[2] / 1000)
            redis.call('zremrangebyscore', KEYS[1], '-inf', millis)
            return redis.call('zrange', KEYS[1], 0, -1)
            """;
        return (string[])(await Database.ScriptEvaluateAsync(script, [Prefix(index)]))!;
    }

    public async IAsyncEnumerable<string> ScanKeysAsync(string prefix,
        [EnumeratorCancellation] CancellationToken cancellationToken)
    {
        var pattern = Prefix(prefix).Replace("\\", "\\\\").Replace("*", "\\*")
            .Replace("?", "\\?").Replace("[", "\\[").Replace("]", "\\]") + "*";
        var database = Database.Database;
        foreach (var server in Database.Multiplexer.GetServers()
                     .Where(server => !server.IsReplica && server.ServerType is ServerType.Standalone or ServerType.Cluster))
        {
            await foreach (var key in server.KeysAsync(database, pattern).WithCancellation(cancellationToken))
            {
                yield return key.ToString()[_keyPrefix.Length..];
            }
        }
    }

    public async Task<long> IncrementAsync(string key, TimeSpan expiry)
    {
        var result = await Database.ScriptEvaluateAsync(IncrementScript,
            [Prefix(key)], [checked((long)expiry.TotalMilliseconds)]);
        return (long)result;
    }

    private string Prefix(string key)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(key);
        return _keyPrefix + key;
    }

    /// <summary>
    /// SE.Redis 3.x 使用 <see cref="Expiration"/> 表达过期；null 映射为 Default（写入时不设置过期）。
    /// </summary>
    private static Expiration ToExpiration(TimeSpan? expiry)
    {
        return expiry.HasValue ? (Expiration)expiry.Value : Expiration.Default;
    }
}
