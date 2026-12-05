using System.Text.Json;
using AccountsLens.Application.Auth;
using StackExchange.Redis;

namespace AccountsLens.Application.Persistence.Caching;

public sealed partial class RedisCacheRepository
{
    private readonly bool _isCluster = multiplexer.GetServers().Any(server => server.ServerType == ServerType.Cluster);

    // Redis does not roll back earlier script writes on error. Publish the index first
    // and use the same absolute deadline for the member and the session.
    private const string SessionFunctions = """
        local function now()
            local time = redis.call('time')
            return time[1] * 1000 + math.floor(time[2] / 1000)
        end

        local function indexKey(prefix, session)
            return prefix .. string.lower(string.gsub(session.userId, '-', ''))
        end

        local function register(index, id, millis, expires)
            redis.call('zremrangebyscore', index, '-inf', millis)
            redis.call('zadd', index, 'GT', expires, id)
            if redis.call('pttl', index) < expires - millis then
                redis.call('pexpireat', index, expires)
            end
        end

        local function refresh(key, session, client, millis, expires)
            session.lastActiveAtUnixMs = math.max(tonumber(session.lastActiveAtUnixMs) or 0, millis)
            for name, value in pairs(cjson.decode(client)) do
                if session[name] == nil or session[name] == cjson.null then session[name] = value end
            end
            local updated = cjson.encode(session)
            if redis.call('set', key, updated, 'PXAT', expires, 'XX') then return updated end
        end

        """;

    public async Task CreateSessionAsync(string id, AuthSession session, TimeSpan ttl)
    {
        var key = Prefix(RedisSessionStore.Key(id));
        var index = Prefix(RedisSessionStore.Index(session.UserId));
        var value = JsonSerializer.Serialize(session, SerializerOptions);
        var milliseconds = Milliseconds(ttl);
        if (_isCluster)
        {
            var expires = await RegisterAsync(index, id, milliseconds);
            var deadline = DateTimeOffset.FromUnixTimeMilliseconds(expires).UtcDateTime;
            await Database.StringSetAsync(key, value, (Expiration)deadline);
            return;
        }

        const string script = SessionFunctions + """
            local millis = now()
            local expires = millis + tonumber(ARGV[2])
            register(KEYS[2], ARGV[1], millis, expires)
            return redis.call('set', KEYS[1], ARGV[3], 'PXAT', expires)
            """;
        await Database.ScriptEvaluateAsync(script, [key, index], [id, milliseconds, value]);
    }

    public async Task<AuthSession?> RefreshSessionAsync(string id, TimeSpan ttl, SessionClient? client)
    {
        var key = Prefix(RedisSessionStore.Key(id));
        var defaults = client is null ? "{}" : JsonSerializer.Serialize(client, SerializerOptions);
        var milliseconds = Milliseconds(ttl);
        if (_isCluster)
            return await RefreshClusterSessionAsync(key, id, milliseconds, defaults);

        const string script = SessionFunctions + """
            local value = redis.call('get', KEYS[1])
            if not value then return nil end
            local session = cjson.decode(value)
            local millis = now()
            local expires = millis + tonumber(ARGV[2])
            register(indexKey(ARGV[3], session), ARGV[1], millis, expires)
            return refresh(KEYS[1], session, ARGV[4], millis, expires)
            """;
        var result = await Database.ScriptEvaluateAsync(script,
            [key], [id, milliseconds, Prefix(RedisSessionStore.IndexPrefix), defaults]);
        return ReadSession(result);
    }

    public async Task<bool> RemoveSessionAsync(string id)
    {
        var key = RedisSessionStore.Key(id);
        if (_isCluster)
        {
            var session = await TakeAsync<AuthSession>(key);
            if (session is null) return false;
            await Database.SortedSetRemoveAsync(Prefix(RedisSessionStore.Index(session.UserId)), id);
            return true;
        }

        const string script = SessionFunctions + """
            local value = redis.call('getdel', KEYS[1])
            if not value then return 0 end
            redis.call('zrem', indexKey(ARGV[1], cjson.decode(value)), ARGV[2])
            return 1
            """;
        return (long)await Database.ScriptEvaluateAsync(script,
            [Prefix(key)], [Prefix(RedisSessionStore.IndexPrefix), id]) == 1;
    }

    public async Task IndexExistingSessionAsync(string id)
    {
        var key = RedisSessionStore.Key(id);
        if (_isCluster)
        {
            if (await GetExpiringAsync<AuthSession>(key) is { } entry)
            {
                var index = Prefix(RedisSessionStore.Index(entry.Value.UserId));
                await RegisterAsync(index, id, Milliseconds(entry.Ttl));
                if (!await ExistsAsync(key)) await Database.SortedSetRemoveAsync(index, id);
            }
            return;
        }

        const string script = SessionFunctions + """
            local ttl = redis.call('pttl', KEYS[1])
            if ttl <= 0 then return end
            local session = cjson.decode(redis.call('get', KEYS[1]))
            local millis = now()
            register(indexKey(ARGV[1], session), ARGV[2], millis, millis + ttl)
            """;
        await Database.ScriptEvaluateAsync(script, [Prefix(key)], [Prefix(RedisSessionStore.IndexPrefix), id]);
    }

    // Legacy cluster keys can occupy different slots. Reserve coverage before extending
    // the bearer key, and re-read it inside the script so logout always wins.
    private async Task<AuthSession?> RefreshClusterSessionAsync(string key, string id, long milliseconds, string defaults)
    {
        var session = await GetAsync<AuthSession>(RedisSessionStore.Key(id));
        if (session is null) return null;
        var index = Prefix(RedisSessionStore.Index(session.UserId));
        var expires = await RegisterAsync(index, id, milliseconds);
        const string script = SessionFunctions + """
            local value = redis.call('get', KEYS[1])
            local millis = now()
            local expires = tonumber(ARGV[1])
            if not value or expires <= millis then return nil end
            return refresh(KEYS[1], cjson.decode(value), ARGV[2], millis, expires)
            """;
        var result = await Database.ScriptEvaluateAsync(script, [key], [expires, defaults]);
        if (result.IsNull && !await Database.KeyExistsAsync(key))
            await Database.SortedSetRemoveAsync(index, id);
        return ReadSession(result);
    }

    private async Task<long> RegisterAsync(string index, string id, long milliseconds)
    {
        const string script = SessionFunctions + """
            local millis = now()
            local expires = millis + tonumber(ARGV[2])
            register(KEYS[1], ARGV[1], millis, expires)
            return expires
            """;
        return (long)await Database.ScriptEvaluateAsync(script, [index], [id, milliseconds]);
    }

    private static AuthSession? ReadSession(RedisResult result) =>
        (string?)result is { } json ? JsonSerializer.Deserialize<AuthSession>(json, SerializerOptions) : null;

    private static long Milliseconds(TimeSpan ttl)
    {
        ArgumentOutOfRangeException.ThrowIfLessThan(ttl, TimeSpan.FromMilliseconds(1));
        return ttl.Ticks / TimeSpan.TicksPerMillisecond;
    }
}
