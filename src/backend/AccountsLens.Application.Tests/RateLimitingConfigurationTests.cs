using AccountsLens.Application.Extensions;
using AccountsLens.Application.Options;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Tests;

public class RateLimitingConfigurationTests
{
    [Theory]
    [InlineData("TransportPermitLimit", "0")]
    [InlineData("TransportPermitLimit", "100001")]
    [InlineData("LoginPermitLimit", "0")]
    [InlineData("LoginPermitLimit", "1001")]
    [InlineData("LoginWindowSeconds", "0")]
    [InlineData("LoginWindowSeconds", "3601")]
    public void InvalidRateLimitSettingsFailValidation(string setting, string value)
    {
        var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [$"RateLimit:{setting}"] = value
        }).Build();
        var services = new ServiceCollection();
        services.AddApplicationRateLimiting(configuration);
        using var provider = services.BuildServiceProvider();

        Assert.Throws<OptionsValidationException>(() =>
            provider.GetRequiredService<IOptions<RateLimitOptions>>().Value);
    }

    [Fact]
    public void RateLimitSettingsUseSafeDefaults()
    {
        var configuration = new ConfigurationBuilder().Build();
        var services = new ServiceCollection();
        services.AddApplicationRateLimiting(configuration);
        using var provider = services.BuildServiceProvider();
        var options = provider.GetRequiredService<IOptions<RateLimitOptions>>().Value;

        Assert.Equal(300, options.TransportPermitLimit);
        Assert.Equal(5, options.LoginPermitLimit);
        Assert.Equal(60, options.LoginWindowSeconds);
    }
}
