using AccountsLens.Application.Auth;

namespace AccountsLens.Application.Persistence.Caching;

/// <summary>
/// 封装 Redis 缓存、会话和原子操作。
/// 所有键自动附加 <see cref="Options.RedisOptions.KeyPrefix"/> 前缀，调用方只传业务键。
/// 值统一以 JSON 序列化（camelCase、忽略 null，与 API 契约一致）。
/// StackExchange.Redis 的 IDatabase 不支持 CancellationToken，方法均不接收取消令牌。
/// </summary>
public interface ICacheRepository
{
    /// <summary>仅在键不存在时写入。</summary>
    Task<bool> TryAddAsync<T>(string key, T value, TimeSpan expiry);

    /// <summary>原子比较序列化值。匹配时替换并刷新期限，replacement 为 null 时删除。</summary>
    Task<bool> CompareExchangeAsync<T>(string key, T expected, T? replacement, TimeSpan expiry) where T : class;

    /// <summary>
    /// 读取并反序列化缓存值；键不存在或已过期返回 default。
    /// </summary>
    Task<T?> GetAsync<T>(string key);

    /// <summary>
    /// 写入缓存值；expiry 为 null 时不过期。
    /// </summary>
    Task SetAsync<T>(string key, T value, TimeSpan? expiry = null);

    /// <summary>
    /// 删除键；返回是否实际删除了已存在的键。
    /// </summary>
    Task<bool> RemoveAsync(string key);

    Task<bool> ExistsAsync(string key);

    /// <summary>原子取出并删除一次性记录。</summary>
    Task<T?> TakeAsync<T>(string key) where T : class;

    Task CreateSessionAsync(string id, AuthSession session, TimeSpan ttl);
    Task<AuthSession?> RefreshSessionAsync(string id, TimeSpan ttl, SessionClient? client);
    Task<bool> RemoveSessionAsync(string id);
    Task IndexExistingSessionAsync(string id);

    /// <summary>读取有限期的值和剩余期限，不续期。</summary>
    Task<(T Value, TimeSpan Ttl)?> GetExpiringAsync<T>(string key) where T : class;

    /// <summary>清理已到期成员并读取剩余成员。</summary>
    Task<string[]> ListIndexAsync(string index);

    /// <summary>增量遍历指定业务键前缀，仅用于兼容已有缓存数据。</summary>
    IAsyncEnumerable<string> ScanKeysAsync(string prefix, CancellationToken cancellationToken);

    /// <summary>原子递增，首次递增设置过期时间，后续递增沿用原窗口。</summary>
    Task<long> IncrementAsync(string key, TimeSpan expiry);
}
