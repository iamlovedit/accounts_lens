using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AccountsLens.Application.Tests.Support;

namespace AccountsLens.Application.Tests;

public class InfrastructurePipelineTests
{
    [PostgresFact]
    public async Task ProductionProcessAppliesValidationAndTrustedClientLimitsWithRealDependencies()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides:
            new Dictionary<string, string>
            {
                ["Auth__TrustedOrigins__0"] = "https://portal.example",
                ["ReverseProxy__Enabled"] = "true",
                ["ReverseProxy__KnownProxies__0"] = "127.0.0.1",
                ["RateLimit__LoginPermitLimit"] = "2"
            });
        await app.WaitUntilListeningAsync();
        app.Client.DefaultRequestHeaders.Add("Origin", "https://portal.example");
        app.Client.DefaultRequestHeaders.Add("X-Forwarded-Proto", "https");

        using var health = await app.Client.GetAsync("/health/ready");
        Assert.Equal(HttpStatusCode.OK, health.StatusCode);
        app.Client.DefaultRequestHeaders.Add("X-Forwarded-For", "198.51.100.1");
        using var invalid = await app.Client.PostAsJsonAsync("/api/v1/auth/login",
            new { email = "invalid", password = "" });
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        using var body = JsonDocument.Parse(await invalid.Content.ReadAsStringAsync());
        Assert.Equal("INVALID_REQUEST", body.RootElement.GetProperty("code").GetString());
        Assert.NotEmpty(body.RootElement.GetProperty("details").GetProperty("errors")
            .GetProperty("email").EnumerateArray());

        using var wrong = await LoginAsync(app.Client);
        Assert.Equal(HttpStatusCode.Unauthorized, wrong.StatusCode);
        using var rejected = await LoginAsync(app.Client);
        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);

        app.Client.DefaultRequestHeaders.Remove("X-Forwarded-For");
        app.Client.DefaultRequestHeaders.Add("X-Forwarded-For", "198.51.100.2");
        using var otherClient = await LoginAsync(app.Client);
        Assert.Equal(HttpStatusCode.Unauthorized, otherClient.StatusCode);
        app.Client.DefaultRequestHeaders.Remove("X-Forwarded-For");
        app.Client.DefaultRequestHeaders.Add("X-Forwarded-For", "198.51.100.3");
        using var malformed = await app.Client.PostAsync("/api/v1/auth/login",
            new StringContent("{bad-json", Encoding.UTF8, "application/json"));
        Assert.Equal(HttpStatusCode.BadRequest, malformed.StatusCode);
        using var malformedBody = JsonDocument.Parse(await malformed.Content.ReadAsStringAsync());
        Assert.Equal("INVALID_REQUEST", malformedBody.RootElement.GetProperty("code").GetString());
        using var swagger = await app.Client.GetAsync("/openapi/v1.json");
        Assert.Equal(HttpStatusCode.NotFound, swagger.StatusCode);
    }

    private static Task<HttpResponseMessage> LoginAsync(HttpClient client) =>
        client.PostAsJsonAsync("/api/v1/auth/login", new { email = "admin@example.com", password = "wrong-password" });

    [PostgresFact]
    public async Task RejectsPlaintextTamperingStaleRequestsAndConcurrentReplay()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var app = new ApplicationProcess(database.ConnectionString);
        await app.WaitUntilListeningAsync();
        await using var replica = new ApplicationProcess(database.ConnectionString);
        await replica.WaitUntilListeningAsync();
        var http = app.RawClient;
        const string path = "/api/v1/auth/me";
        Assert.Equal(HttpStatusCode.BadRequest, (await http.GetAsync(path)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest,
            (await http.PostAsJsonAsync("/api/v1/auth/login", new { password = "plaintext" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await http.GetAsync("/api/v1.0/auth/me")).StatusCode);
        using var invalidPoint = await http.PostAsJsonAsync("/api/v1/transport/keys",
            new { publicKey = new byte[65] });
        Assert.Equal(HttpStatusCode.BadRequest, invalidPoint.StatusCode);
        var client = await EncryptedClient.ConnectAsync(http);
        using var unknown = client.Seal(HttpMethod.Get, path).Request;
        unknown.Headers.Remove("X-AL-Key");
        unknown.Headers.Add("X-AL-Key", Convert.ToBase64String(RandomNumberGenerator.GetBytes(16)));
        using var expired = await http.SendAsync(unknown);
        Assert.Equal(HttpStatusCode.BadRequest, expired.StatusCode);
        Assert.True(expired.Headers.Contains("X-AL-Expired"));
        using var changedKey = client.Seal(HttpMethod.Get, path).Request;
        changedKey.Headers.Add("Idempotency-Key", "modified");
        Assert.Equal(HttpStatusCode.BadRequest, (await http.SendAsync(changedKey)).StatusCode);
        using var stale = client.Seal(HttpMethod.Get, path, age: 120).Request;
        using var skew = await http.SendAsync(stale);
        Assert.Equal(HttpStatusCode.BadRequest, skew.StatusCode);
        Assert.True(skew.Headers.Contains("X-AL-Clock-Skew"));
        using var changed = client.Seal(HttpMethod.Get, path).Request;
        changed.RequestUri = new Uri(path + "?changed=true", UriKind.Relative);
        Assert.Equal(HttpStatusCode.BadRequest, (await http.SendAsync(changed)).StatusCode);
        using var altered = client.Seal(HttpMethod.Post, "/api/v1/auth/login", "{}").Request;
        altered.Content = JsonContent.Create(new byte[] { 1, 2 });
        Assert.Equal(HttpStatusCode.BadRequest, (await http.SendAsync(altered)).StatusCode);
        var nonce = RandomNumberGenerator.GetBytes(12);
        using var first = client.Seal(HttpMethod.Get, path, nonce: nonce).Request;
        using var second = client.Seal(HttpMethod.Get, path, nonce: nonce).Request;
        var results = await Task.WhenAll(http.SendAsync(first), replica.RawClient.SendAsync(second));
        Assert.True(Assert.Single(results, r => r.StatusCode == HttpStatusCode.Unauthorized)
            .Headers.Contains("X-AL-Tag"));
        Assert.Single(results, r => r.StatusCode == HttpStatusCode.Conflict);
        foreach (var result in results) result.Dispose();
    }

    [PostgresFact]
    public async Task EarlyLimitUsesTrustedIpAndDoesNotConsumeTheRejectedNonce()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides:
            new Dictionary<string, string>
            {
                ["ReverseProxy__Enabled"] = "true",
                ["ReverseProxy__KnownProxies__0"] = "127.0.0.1",
                ["RateLimit__TransportPermitLimit"] = "1",
                ["Transport__LifetimeSeconds"] = "90"
            });
        await app.WaitUntilListeningAsync();
        var http = app.RawClient;
        http.DefaultRequestHeaders.Add("X-Forwarded-For", "198.51.100.4");
        var client = await EncryptedClient.ConnectAsync(http);
        var nonce = RandomNumberGenerator.GetBytes(12);
        using var first = client.Seal(HttpMethod.Get, "/api/v1/auth/me", nonce: nonce).Request;
        using var rejected = await http.SendAsync(first);
        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.NotNull(rejected.Headers.RetryAfter);
        Assert.True(rejected.Headers.CacheControl?.NoStore);
        Assert.Empty(await rejected.Content.ReadAsByteArrayAsync());
        Assert.Equal(HttpStatusCode.OK, (await http.GetAsync("/health/ready")).StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, (await http.GetAsync("/api/v1/auth/me")).StatusCode);
        http.DefaultRequestHeaders.Remove("X-Forwarded-For");
        http.DefaultRequestHeaders.Add("X-Forwarded-For", "198.51.100.5");
        using var second = client.Seal(HttpMethod.Get, "/api/v1/auth/me", nonce: nonce).Request;
        using var accepted = await http.SendAsync(second);
        Assert.Equal(HttpStatusCode.Unauthorized, accepted.StatusCode);
        Assert.True(accepted.Headers.Contains("X-AL-Tag"));
    }
}
