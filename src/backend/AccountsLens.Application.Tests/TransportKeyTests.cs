using System.Security.Cryptography;
using AccountsLens.Application.Api;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Tests.Support;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;

namespace AccountsLens.Application.Tests;

public class TransportKeyTests
{
    private static string RandomKey() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32));

    private static TransportKeyProtector Create(string? key, string? vault = null, string lifetime = "90") =>
        new(new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            ["Transport:WrappingKey"] = key,
            ["Transport:LifetimeSeconds"] = lifetime,
            ["Vault:Key"] = vault
        }).Build());

    [Fact]
    public void RejectsMissingInvalidOrReusedKeysAndInvalidLifetimesWithoutEchoingSecrets()
    {
        var key = RandomKey();
        Assert.Throws<InvalidOperationException>(() => Create(null));
        Assert.Throws<InvalidOperationException>(() => Create("bad"));
        Assert.Throws<InvalidOperationException>(() => Create(Convert.ToBase64String(new byte[31])));
        var error = Assert.Throws<InvalidOperationException>(() => Create(key, " " + key));
        Assert.DoesNotContain(key, error.Message);
        Assert.Throws<InvalidOperationException>(() => Create(key, lifetime: "29"));
        Assert.Throws<InvalidOperationException>(() => Create(key, lifetime: "86401"));
    }

    [Fact]
    public void CiphertextIsRandomizedAndBoundToTheKeyIdAndWrappingKey()
    {
        using var protector = Create(RandomKey());
        using var rotated = Create(RandomKey());
        using var keys = new TransportKeys(RandomNumberGenerator.GetBytes(32), RandomNumberGenerator.GetBytes(32));
        var packed = protector.Protect("one", keys);
        Assert.NotEqual(packed, protector.Protect("one", keys));
        Assert.Null(protector.Unprotect("two", packed));
        Assert.Null(rotated.Unprotect("one", packed));
        Assert.Null(protector.Unprotect("one", packed[..^1]));
        packed[^1] ^= 1;
        Assert.Null(protector.Unprotect("one", packed));
    }

    [RedisFact]
    public async Task RedisStoresOnlyWrappedKeysWithFixedLifetimeAndRejectsLegacyOrCorruptValues()
    {
        await using var services = RedisTestServices.Create(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Redis"] = Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS"),
            ["Redis:KeyPrefix"] = $"transport-test:{Guid.NewGuid():N}:"
        });
        var cache = services.GetRequiredService<ICacheRepository>();
        using var protector = Create(RandomKey());
        var store = new TransportKeyStore(protector, cache);
        using var keys = new TransportKeys(RandomNumberGenerator.GetBytes(32), RandomNumberGenerator.GetBytes(32));
        const string name = "transport:wrapped:v1:one";
        await store.SaveAsync("one", keys);
        var record = await cache.GetExpiringAsync<byte[]>(name);
        Assert.NotNull(record);
        Assert.InRange(record.Value.Ttl.TotalSeconds, 1, 90);
        Assert.True(record.Value.Value.AsSpan().IndexOf(keys.Request) < 0);
        Assert.True(record.Value.Value.AsSpan().IndexOf(keys.Response) < 0);
        using var recovered = await store.LoadAsync("one");
        Assert.NotNull(recovered);
        Assert.True(CryptographicOperations.FixedTimeEquals(keys.Request, recovered.Request));
        Assert.True(CryptographicOperations.FixedTimeEquals(keys.Response, recovered.Response));
        await cache.SetAsync(name, new { request = "legacy", response = "legacy" }, TimeSpan.FromSeconds(30));
        Assert.Null(await store.LoadAsync("one"));
        await store.RemoveAsync("one");
        Assert.Null(await store.LoadAsync("one"));
    }
}
