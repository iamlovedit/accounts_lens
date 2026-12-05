using System.Buffers.Text;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Tests.Support;
using AccountsLens.Contracts.Auth;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using StackExchange.Redis;

namespace AccountsLens.Application.Tests;

public class SessionManagementTests
{
    private const string Path = "/api/v1/auth/sessions";
    private const string OwnerEmail = "session-owner@example.test";
    private const string OtherEmail = "session-other@example.test";
    private const string EdgeAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0";
    private const string SafariAgent = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) " +
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1";

    [RedisFact]
    public async Task IndexFailureCannotExtendSessionAndConcurrentLogoutRemovesMembership()
    {
        var prefix = $"session-test:{Guid.NewGuid():N}:";
        await using var services = RedisTestServices.Create(new Dictionary<string, string?>
        {
            ["ConnectionStrings:Redis"] = Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS"),
            ["Redis:KeyPrefix"] = prefix
        });
        var db = services.GetRequiredService<IConnectionMultiplexer>().GetDatabase();
        var store = new RedisSessionStore(services.GetRequiredService<ICacheRepository>(), TimeProvider.System);
        var session = new AuthSession(Guid.NewGuid(), OwnerEmail, "PlatformAdmin", DateTimeOffset.UtcNow);
        var id = await store.CreateAsync(session, TimeSpan.FromMinutes(2));
        var key = prefix + "session:" + id;
        var index = $"{prefix}session-index:{session.UserId:N}";
        var before = await db.StringGetAsync(key);
        await db.StringSetAsync(index, "wrong-type", TimeSpan.FromMinutes(2));
        await Assert.ThrowsAsync<RedisServerException>(() => store.CreateAsync(session, TimeSpan.FromHours(1)));
        await Assert.ThrowsAsync<RedisServerException>(() => store.GetAndRefreshAsync(id, TimeSpan.FromHours(1)));
        Assert.Equal(before, await db.StringGetAsync(key));
        Assert.True(await db.KeyTimeToLiveAsync(key) <= TimeSpan.FromMinutes(2));
        await db.KeyDeleteAsync(index);
        Assert.NotNull(await store.GetAndRefreshAsync(id, TimeSpan.FromHours(1)));
        Assert.NotNull(await db.SortedSetScoreAsync(index, id));
        var indexTtl = await db.KeyTimeToLiveAsync(index);
        var sessionTtl = await db.KeyTimeToLiveAsync(key);
        Assert.True(sessionTtl > TimeSpan.FromMinutes(59));
        Assert.True(indexTtl >= sessionTtl);
        var reads = Enumerable.Range(0, 12).Select(_ => store.GetAndRefreshAsync(id, TimeSpan.FromHours(1))).ToArray();
        Assert.True(await store.RemoveAsync(id));
        await Task.WhenAll(reads);
        Assert.Null(await store.GetAndRefreshAsync(id, TimeSpan.FromHours(1)));
        Assert.Null(await db.SortedSetScoreAsync(index, id));
    }

    [PostgresFact]
    public async Task ListsOnlyLiveOwnedSessionsAndRevokesOnlyAnotherOwnedSession()
    {
        await using var database = await TestDatabase.CreateAsync();
        using var redis = await ConnectionMultiplexer.ConnectAsync(
            Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379");
        var cache = redis.GetDatabase();
        var prefix = $"session-management:{Guid.NewGuid():N}:";
        var ownerId = Guid.NewGuid();
        var legacyToken = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
        var legacyKey = prefix + "session:" + legacyToken;
        var legacySession = new
        {
            userId = ownerId,
            email = OwnerEmail,
            role = "PlatformAdmin",
            createdAt = DateTimeOffset.UtcNow.AddDays(-1)
        };
        // An upgraded installation can already have the old marker but lack a live session's index entry.
        await cache.StringSetAsync(prefix + "session-index:v1:initialized", "true");
        await cache.StringSetAsync(legacyKey, JsonSerializer.Serialize(legacySession), TimeSpan.FromMinutes(3));

        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides:
            new Dictionary<string, string> { ["Redis__KeyPrefix"] = prefix });
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, ownerId, OwnerEmail);
        await AddUserAsync(database, Guid.NewGuid(), OtherEmail);

        var current = await LoginAsync(app, OwnerEmail, EdgeAgent);
        var secondary = await LoginAsync(app, OwnerEmail, SafariAgent);
        var expired = await LoginAsync(app, OwnerEmail);
        var foreign = await LoginAsync(app, OtherEmail);
        await cache.KeyExpireAsync(prefix + "session:" + CookieValue(expired), TimeSpan.Zero);

        using var anonymous = await SendAsync(app, HttpMethod.Get, Path);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        Assert.True(anonymous.Headers.CacheControl?.NoStore);

        var owned = await ListAsync(app, current);
        Assert.Equal(3, owned.Length);
        Assert.True(owned[0].IsCurrent);
        Assert.Single(owned, session => session.IsCurrent);
        Assert.All(owned, session => Assert.True(session.ExpiresAt > DateTimeOffset.UtcNow));
        Assert.Equal(LoginMethod.Password, owned[0].Method);
        Assert.Equal("Windows 电脑", owned[0].Device);
        Assert.Equal("Microsoft Edge", owned[0].Browser);
        Assert.NotNull(owned[0].LastActiveAt);
        var legacy = Assert.Single(owned, session => session.Method is null);
        Assert.Equal(legacySession.createdAt, legacy.CreatedAt);
        Assert.False(legacy.IsCurrent);
        Assert.Null(legacy.Device);
        Assert.Null(legacy.Browser);
        Assert.Null(legacy.LastActiveAt);
        Assert.InRange((await cache.KeyTimeToLiveAsync(legacyKey))!.Value,
            TimeSpan.FromMinutes(1), TimeSpan.FromMinutes(3));

        var target = Assert.Single(await ListAsync(app, secondary), session => session.IsCurrent);
        Assert.Contains(owned, session => session.Id == target.Id && !session.IsCurrent);
        Assert.Equal("iPhone", target.Device);
        Assert.Equal("Safari", target.Browser);
        Assert.NotNull(target.LastActiveAt);

        var legacyCookie = $"{AuthTestHost.CookieName}={legacyToken}";
        using var legacyRequest = await SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", legacyCookie,
            userAgent: "Mozilla/5.0 (X11; Linux x86_64; rv:131.0) Gecko/20100101 Firefox/131.0");
        Assert.Equal(HttpStatusCode.OK, legacyRequest.StatusCode);
        var refreshed = await ListAsync(app, current);
        var refreshedLegacy = Assert.Single(refreshed, session => session.Id == legacy.Id);
        Assert.Equal("Linux 电脑", refreshedLegacy.Device);
        Assert.Equal("Firefox", refreshedLegacy.Browser);
        Assert.True(refreshedLegacy.LastActiveAt > legacy.CreatedAt);
        Assert.Equal(target.LastActiveAt,
            Assert.Single(refreshed, session => session.Id == target.Id).LastActiveAt);
        var outsider = Assert.Single(await ListAsync(app, foreign));
        Assert.DoesNotContain(owned, session => session.Id == outsider.Id);

        using var csrf = await RevokeAsync(app, current, target.Id, "https://foreign.example.test");
        Assert.Equal(HttpStatusCode.Forbidden, csrf.StatusCode);
        using var revokeSelf = await RevokeAsync(app, current, owned[0].Id);
        Assert.Equal(HttpStatusCode.Forbidden, revokeSelf.StatusCode);
        using var revokeForeign = await RevokeAsync(app, current, outsider.Id);
        Assert.Equal(HttpStatusCode.NotFound, revokeForeign.StatusCode);
        using var invalid = await RevokeAsync(app, current, Guid.Empty);
        Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);

        var requests = new[]
        {
            RevokeAsync(app, current, target.Id),
            RevokeAsync(app, current, target.Id)
        };
        var responses = await Task.WhenAll(requests);
        using var first = responses[0];
        using var second = responses[1];
        Assert.Single(responses, response => response.StatusCode == HttpStatusCode.OK);
        Assert.Single(responses, response => response.StatusCode == HttpStatusCode.NotFound);
        Assert.All(responses, response => Assert.True(response.Headers.CacheControl?.NoStore));
        Assert.All(responses, response => Assert.False(response.Headers.Contains("Set-Cookie")));

        using var revoked = await SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", secondary);
        Assert.Equal(HttpStatusCode.Unauthorized, revoked.StatusCode);
        using var stillSignedIn = await SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", current);
        Assert.Equal(HttpStatusCode.OK, stillSignedIn.StatusCode);
        using var foreignStillSignedIn = await SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", foreign);
        Assert.Equal(HttpStatusCode.OK, foreignStillSignedIn.StatusCode);
        Assert.DoesNotContain(await ListAsync(app, current), session => session.Id == target.Id);
        Assert.Equal(1L, await database.ScalarAsync(
            "SELECT count(*) FROM security_events WHERE event_type = 'SESSION_REVOKED' AND details IS NULL"));
    }

    [PostgresFact]
    public async Task BulkRevocationKeepsTheCallerAndForeignSessionsAndCanBeRetried()
    {
        await using var database = await TestDatabase.CreateAsync();
        var prefix = $"session-management:{Guid.NewGuid():N}:";
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides:
            new Dictionary<string, string> { ["Redis__KeyPrefix"] = prefix });
        await app.WaitUntilListeningAsync();

        var ownerId = Guid.NewGuid();
        await AddUserAsync(database, ownerId, OwnerEmail);
        await AddUserAsync(database, Guid.NewGuid(), OtherEmail);
        var current = await LoginAsync(app, OwnerEmail, EdgeAgent);
        var secondary = await LoginAsync(app, OwnerEmail, SafariAgent);
        var tertiary = await LoginAsync(app, OwnerEmail);
        var foreign = await LoginAsync(app, OtherEmail);
        var currentId = Assert.Single(await ListAsync(app, current), session => session.IsCurrent).Id;

        const string revokeOthersPath = Path + "/revoke-others";
        using var anonymous = await SendAsync(app, HttpMethod.Post, revokeOthersPath);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        using var csrf = await SendAsync(app, HttpMethod.Post, revokeOthersPath, current,
            origin: "https://foreign.example.test");
        Assert.Equal(HttpStatusCode.Forbidden, csrf.StatusCode);
        Assert.Equal(3, (await ListAsync(app, current)).Length);

        // Even an incorrect index entry must never make another user's session eligible.
        using var redis = await ConnectionMultiplexer.ConnectAsync(
            Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379");
        await redis.GetDatabase().SortedSetAddAsync($"{prefix}session-index:{ownerId:N}", CookieValue(foreign),
            DateTimeOffset.UtcNow.AddMinutes(5).ToUnixTimeMilliseconds());

        var refreshing = SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", secondary);
        using var success = await SendAsync(app, HttpMethod.Post, revokeOthersPath, current);
        Assert.Equal(HttpStatusCode.OK, success.StatusCode);
        Assert.True(success.Headers.CacheControl?.NoStore);
        Assert.False(success.Headers.Contains("Set-Cookie"));
        var bulkResult = await success.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(2, bulkResult.GetProperty("data").GetProperty("revokedCount").GetInt32());
        using var inFlight = await refreshing;
        Assert.Contains(inFlight.StatusCode, new[] { HttpStatusCode.OK, HttpStatusCode.Unauthorized });

        foreach (var cookie in new[] { secondary, tertiary })
        {
            using var revoked = await SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", cookie);
            Assert.Equal(HttpStatusCode.Unauthorized, revoked.StatusCode);
        }

        var retained = Assert.Single(await ListAsync(app, current));
        Assert.True(retained.IsCurrent);
        Assert.Equal(currentId, retained.Id);
        Assert.True(Assert.Single(await ListAsync(app, foreign)).IsCurrent);

        using var repeated = await SendAsync(app, HttpMethod.Post, revokeOthersPath, current);
        Assert.Equal(HttpStatusCode.OK, repeated.StatusCode);
        var repeatResult = await repeated.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(0, repeatResult.GetProperty("data").GetProperty("revokedCount").GetInt32());
        Assert.Equal(1L, await database.ScalarAsync("""
            SELECT count(*) FROM security_events WHERE event_type = 'OTHER_SESSIONS_REVOKED'
            """));
        Assert.Equal("2", await database.ScalarAsync("""
            SELECT details::jsonb ->> 'revokedCount' FROM security_events WHERE event_type = 'OTHER_SESSIONS_REVOKED'
            """));
    }

    [PostgresFact]
    public async Task PasswordChangeInvalidatesOtherCookiesInRedisAndPreservesTheCallerAndOtherUsers()
    {
        await using var database = await TestDatabase.CreateAsync();
        var prefix = $"session-management:{Guid.NewGuid():N}:";
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides:
            new Dictionary<string, string> { ["Redis__KeyPrefix"] = prefix });
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, Guid.NewGuid(), OwnerEmail);
        await AddUserAsync(database, Guid.NewGuid(), OtherEmail);
        var current = await LoginAsync(app, OwnerEmail);
        var secondary = await LoginAsync(app, OwnerEmail);
        var tertiary = await LoginAsync(app, OwnerEmail);
        var foreign = await LoginAsync(app, OtherEmail);
        var currentId = Assert.Single(await ListAsync(app, current), entry => entry.IsCurrent).Id;

        const string next = "A new test passphrase";
        using var changed = await SendAsync(app, HttpMethod.Post, "/api/v1/auth/password", current,
            new ChangePasswordRequest(AuthTestHost.Password, next, next));
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        Assert.False(changed.Headers.Contains("Set-Cookie"));
        var result = await changed.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(2, result.GetProperty("data").GetProperty("revokedCount").GetInt32());

        using var revoked = await SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", secondary);
        using var alsoRevoked = await SendAsync(app, HttpMethod.Get, "/api/v1/auth/me", tertiary);
        Assert.Equal(HttpStatusCode.Unauthorized, revoked.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, alsoRevoked.StatusCode);
        Assert.Equal(currentId, Assert.Single(await ListAsync(app, current)).Id);
        Assert.True(Assert.Single(await ListAsync(app, foreign)).IsCurrent);
        using var redis = await ConnectionMultiplexer.ConnectAsync(
            Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379");
        Assert.False(await redis.GetDatabase().KeyExistsAsync(prefix + "session:" + CookieValue(secondary)));
        const string final = "Another test passphrase";
        using var changedAgain = await SendAsync(app, HttpMethod.Post, "/api/v1/auth/password", current,
            new ChangePasswordRequest(next, final, final));
        Assert.Equal(HttpStatusCode.OK, changedAgain.StatusCode);
        var secondResult = await changedAgain.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal(0, secondResult.GetProperty("data").GetProperty("revokedCount").GetInt32());
        Assert.Equal(currentId, Assert.Single(await ListAsync(app, current)).Id);
        Assert.Equal(1L, await database.ScalarAsync("""
            SELECT count(*) FROM security_events WHERE event_type = 'OTHER_SESSIONS_REVOKED'
            """));
        Assert.Equal("2", await database.ScalarAsync("""
            SELECT details::jsonb ->> 'revokedCount' FROM security_events WHERE event_type = 'OTHER_SESSIONS_REVOKED'
            """));
    }

    private static string CookieValue(string cookie) => cookie.Split('=', 2)[1];

    private static async Task<ActiveSessionInfo[]> ListAsync(ApplicationProcess app, string cookie)
    {
        using var response = await SendAsync(app, HttpMethod.Get, Path, cookie);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.True(response.Headers.CacheControl?.NoStore);
        var body = await response.Content.ReadAsStringAsync();
        Assert.False(body.Contains(CookieValue(cookie), StringComparison.Ordinal),
            "The response must not contain a session bearer.");
        using var json = JsonDocument.Parse(body);
        return json.RootElement.GetProperty("data").Deserialize<ActiveSessionInfo[]>(AccountsLens.Contracts.ContractJson.Options)!;
    }

    private static async Task<string> LoginAsync(ApplicationProcess app, string email, string? userAgent = null)
    {
        using var response = await SendAsync(app, HttpMethod.Post, "/api/v1/auth/login",
            body: new LoginRequest(email, AuthTestHost.Password), userAgent: userAgent);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return response.Headers.GetValues("Set-Cookie").Single().Split(';', 2)[0];
    }

    private static Task<HttpResponseMessage> RevokeAsync(ApplicationProcess app, string cookie, Guid id,
        string? origin = null) =>
        SendAsync(app, HttpMethod.Post, Path + "/revoke", cookie, new RevokeSessionRequest(id), origin);

    private static async Task<HttpResponseMessage> SendAsync(ApplicationProcess app, HttpMethod method, string path,
        string? cookie = null, object? body = null, string? origin = null, string? userAgent = null)
    {
        using var request = new HttpRequestMessage(method, path);
        if (cookie is not null) request.Headers.Add("Cookie", cookie);
        if (userAgent is not null) request.Headers.Add("User-Agent", userAgent);
        if (method == HttpMethod.Post)
        {
            request.Headers.Add("Origin", origin ?? app.Client.BaseAddress!.GetLeftPart(UriPartial.Authority));
        }
        if (body is not null) request.Content = JsonContent.Create(body);
        return await app.Client.SendAsync(request);
    }

    private static async Task AddUserAsync(TestDatabase database, Guid id, string email)
    {
        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand("""
            INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
            VALUES (@id, @email, 'Session tester', @hash, 'PlatformAdmin', now(), now())
            """, connection);
        command.Parameters.AddWithValue("id", id);
        command.Parameters.AddWithValue("email", email);
        command.Parameters.AddWithValue("hash", PasswordHasher.Hash(AuthTestHost.Password));
        await command.ExecuteNonQueryAsync();
    }
}
