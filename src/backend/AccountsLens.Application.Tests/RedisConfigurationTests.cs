using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Options;
using AccountsLens.Application.Tests.Support;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Tests;

public class RedisConfigurationTests
{
    [RedisFact]
    public async Task OnlyCurrentTokenCanReleaseReacquiredLease()
    {
        await using var services = RedisTestServices.Create(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Redis"] = Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS"),
            ["Redis:KeyPrefix"] = $"lease-test:{Guid.NewGuid():N}:"
        });
        var cache = services.GetRequiredService<ICacheRepository>();
        var ttl = TimeSpan.FromMinutes(1);
        Assert.True(await cache.TryAddAsync("lease", "first", ttl));
        Assert.False(await cache.TryAddAsync("lease", "second", ttl));
        Assert.True(await cache.CompareExchangeAsync("lease", "first", null, ttl));
        Assert.True(await cache.TryAddAsync("lease", "second", ttl));
        Assert.False(await cache.CompareExchangeAsync("lease", "first", null, ttl));
        Assert.Equal("second", await cache.GetAsync<string>("lease"));
        Assert.True(await cache.CompareExchangeAsync("lease", "second", null, ttl));
    }

    [Fact]
    public void MissingConnectionStringFailsFast()
    {
        Assert.Throws<InvalidOperationException>(() =>
        {
            using var services = RedisTestServices.Create(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Redis"] = null
            });
        });
    }

    [Theory]
    [InlineData("localhost:99999,password=secret-password")]
    [InlineData("localhost:not-a-port,password=secret-password")]
    public void InvalidConnectionStringsDoNotExposeTheirValues(string connectionString)
    {
        var exception = Assert.Throws<InvalidOperationException>(() =>
        {
            using var services = RedisTestServices.Create(new Dictionary<string, string?>
            {
                ["ConnectionStrings:Redis"] = connectionString
            });
        });
        Assert.DoesNotContain("secret-password", exception.ToString());
        Assert.DoesNotContain(connectionString, exception.ToString());
    }

    [Theory]
    [InlineData("ConnectTimeoutSeconds", "0")]
    [InlineData("ConnectTimeoutSeconds", "61")]
    [InlineData("SyncTimeoutSeconds", "0")]
    [InlineData("KeyPrefix", "")]
    public void InvalidRedisSettingsFailValidation(string setting, string value)
    {
        using var services = RedisTestServices.Create(new Dictionary<string, string?>
        {
            [$"Redis:{setting}"] = value
        });
        Assert.Throws<OptionsValidationException>(() =>
            services.GetRequiredService<IOptions<RedisOptions>>().Value);
    }

    [Fact]
    public void RedisSettingsBindWithDefaultsAndOverrides()
    {
        using var defaults = RedisTestServices.Create();
        var defaultOptions = defaults.GetRequiredService<IOptions<RedisOptions>>().Value;
        Assert.Equal("accounts-lens:", defaultOptions.KeyPrefix);
        Assert.Equal(5, defaultOptions.ConnectTimeoutSeconds);
        Assert.Equal(5, defaultOptions.SyncTimeoutSeconds);

        using var overridden = RedisTestServices.Create(new Dictionary<string, string?>
        {
            ["Redis:KeyPrefix"] = "tests:",
            ["Redis:ConnectTimeoutSeconds"] = "7",
            ["Redis:SyncTimeoutSeconds"] = "11"
        });
        var options = overridden.GetRequiredService<IOptions<RedisOptions>>().Value;
        Assert.Equal("tests:", options.KeyPrefix);
        Assert.Equal(7, options.ConnectTimeoutSeconds);
        Assert.Equal(11, options.SyncTimeoutSeconds);
    }
}
