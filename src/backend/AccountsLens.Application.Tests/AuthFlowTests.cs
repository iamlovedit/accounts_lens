using System.Net;
using System.Net.Http.Json;
using System.Text.Json;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Application.Services;
using AccountsLens.Application.Tests.Support;
using AccountsLens.Contracts.Auth;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.TestHost;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace AccountsLens.Application.Tests;

/// <summary>
/// 认证授权 HTTP 端到端测试：TestServer + EF InMemory + 内存会话存储。
/// 对应 specs/backend/api-design.md「认证与会话」「统一响应」、specs/backend/logging-security.md「审计与安全事件受控值」 与 specs/frontend/auth.md「浏览器 Cookie Session」。
/// </summary>
public class AuthFlowTests
{
    private sealed class FixedClock : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.UnixEpoch.AddYears(60);
    }

    [Fact]
    public async Task LoginSessionAndSecurityEventUseTheApplicationClock()
    {
        var clock = new FixedClock();
        await using var app = await AuthTestHost.CreateAsync(clock: clock);
        using var client = app.GetTestClient();
        using var login = await LoginAsync(client);
        var cache = app.Services.GetRequiredService<ICacheRepository>();
        var session = await cache.GetAsync<AuthSession>(RedisSessionStore.Key(ExtractSessionCookieValue(login)));
        Assert.Equal(clock.GetUtcNow(), session!.CreatedAt);
        Assert.Equal(clock.GetUtcNow().ToUnixTimeMilliseconds(), session.LastActiveAtUnixMs);
        await using var scope = app.Services.CreateAsyncScope();
        var events = scope.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        Assert.Equal(clock.GetUtcNow(), Assert.Single(await events.ListAsync()).OccurredAt);
    }

    private const string Email = AuthTestHost.Email;
    private const string Password = AuthTestHost.Password;
    private const string CookieName = AuthTestHost.CookieName;
    private const string TrustedOrigin = AuthTestHost.TrustedOrigin;
    private const string NewPassword = "  New passphrase  ";

    [Fact]
    public async Task LoginSucceedsWithSecureCookieAndEnvelope()
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();

        using var response = await LoginAsync(client);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.Equal("no-store", response.Headers.CacheControl?.ToString());

        var setCookie = ExtractSessionSetCookie(response);
        Assert.Contains("httponly", setCookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("secure", setCookie, StringComparison.OrdinalIgnoreCase);
        Assert.Contains("samesite=lax", setCookie, StringComparison.OrdinalIgnoreCase);

        using var envelope = await ReadEnvelopeAsync(response);
        Assert.True(envelope.RootElement.GetProperty("succeed").GetBoolean());
        Assert.Equal(Email, envelope.RootElement.GetProperty("data").GetProperty("email").GetString());
        Assert.Equal("platformAdmin",
            envelope.RootElement.GetProperty("data").GetProperty("role").GetString());
        Assert.False(string.IsNullOrWhiteSpace(envelope.RootElement.GetProperty("traceId").GetString()));
    }

    [Fact]
    public async Task SessionIdNeverAppearsInLoginResponseBody()
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();

        using var response = await LoginAsync(client);
        var sessionId = ExtractSessionCookieValue(response);
        var body = await response.Content.ReadAsStringAsync();

        Assert.False(string.IsNullOrWhiteSpace(sessionId));
        Assert.DoesNotContain(sessionId, body);
        Assert.DoesNotContain(Password, body);
    }

    [Fact]
    public async Task LoginServiceReturnsNoIdentityAfterPersistingCredentialFailure()
    {
        await using var app = await CreateApplicationAsync();
        await using (var scope = app.Services.CreateAsyncScope())
        {
            var service = scope.ServiceProvider.GetRequiredService<IAuthService>();
            var result = await service.LoginAsync(new LoginRequest(Email, "wrong-password"));
            Assert.Null(result);
        }

        await using var verification = app.Services.CreateAsyncScope();
        var events = verification.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        var entry = Assert.Single(await events.ListAsync());
        Assert.Equal("LOGIN_FAILED", entry.EventType);
        Assert.Equal("DENIED", entry.Result);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task InvalidCredentialsReturnSame401AndWriteSecurityEvent(bool seedUser)
    {
        await using var app = await CreateApplicationAsync(seedUser: seedUser);
        using var client = app.GetTestClient();

        using var response = await LoginAsync(client, password: "wrong-password");

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        Assert.False(response.Headers.Contains("Set-Cookie"));
        using var envelope = await ReadEnvelopeAsync(response);
        Assert.False(envelope.RootElement.GetProperty("succeed").GetBoolean());
        Assert.Equal("INVALID_CREDENTIALS", envelope.RootElement.GetProperty("code").GetString());
        Assert.Equal("邮箱或密码错误", envelope.RootElement.GetProperty("message").GetString());
        Assert.False(string.IsNullOrWhiteSpace(envelope.RootElement.GetProperty("traceId").GetString()));

        await using var scope = app.Services.CreateAsyncScope();
        var events = scope.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        var entries = await events.ListAsync();
        var entry = Assert.Single(entries);
        Assert.Equal("LOGIN_FAILED", entry.EventType);
        Assert.Equal("DENIED", entry.Result);
        Assert.Equal("Unknown", entry.ActorRole);
        Assert.Null(entry.ActorUserId);
    }

    [Fact]
    public async Task LoginExceedingConfiguredRateLimitReturns429EnvelopeAndRetryAfter()
    {
        await using var app = await CreateApplicationAsync(
            settings: new Dictionary<string, string?>
            {
                ["RateLimit:LoginPermitLimit"] = "2",
                ["RateLimit:LoginWindowSeconds"] = "60"
            }, seedUser: true);
        using var client = app.GetTestClient();

        using var first = await LoginAsync(client, password: "wrong-password");
        using var second = await LoginAsync(client, password: "wrong-password");
        using var rejected = await LoginAsync(client, password: "wrong-password");

        Assert.Equal(HttpStatusCode.Unauthorized, first.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, second.StatusCode);
        Assert.Equal(HttpStatusCode.TooManyRequests, rejected.StatusCode);
        Assert.Equal("60", rejected.Headers.RetryAfter?.ToString());
        using var envelope = await ReadEnvelopeAsync(rejected);
        Assert.False(envelope.RootElement.GetProperty("succeed").GetBoolean());
        Assert.Equal("RATE_LIMIT_EXCEEDED", envelope.RootElement.GetProperty("code").GetString());

        using var me = await client.GetAsync("/api/v1/auth/me");
        Assert.Equal(HttpStatusCode.Unauthorized, me.StatusCode);
    }

    [Fact]
    public async Task LoginSucceedsWritesSecurityEventWithActor()
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();

        using var response = await LoginAsync(client);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);

        await using var scope = app.Services.CreateAsyncScope();
        var events = scope.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        var entries = await events.ListAsync();
        var entry = Assert.Single(entries);
        Assert.Equal("LOGIN_SUCCEEDED", entry.EventType);
        Assert.Equal("SUCCESS", entry.Result);
        Assert.Equal("PlatformAdmin", entry.ActorRole);
        Assert.NotNull(entry.ActorUserId);
    }

    [Theory]
    [InlineData("not-an-email")]
    [InlineData("")]
    public async Task LoginWithMalformedInputReturns400(string email)
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();

        using var response = await LoginAsync(client, email: email);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var envelope = await ReadEnvelopeAsync(response);
        Assert.Equal("INVALID_REQUEST", envelope.RootElement.GetProperty("code").GetString());
    }

    [Theory]
    [InlineData(null)]
    [InlineData("https://evil.example")]
    public async Task StateChangingRequestsWithMissingOrUntrustedOriginReturn403(string? origin)
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();

        using var response = await LoginAsync(client, origin: origin);

        Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
        using var envelope = await ReadEnvelopeAsync(response);
        Assert.Equal("INVALID_ORIGIN", envelope.RootElement.GetProperty("code").GetString());
    }

    [Fact]
    public async Task ConfiguredTrustedOriginIsAccepted()
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();

        using var response = await LoginAsync(client, origin: TrustedOrigin);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task MeWithoutSessionReturns401()
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();

        using var response = await client.GetAsync("/api/v1/auth/me");

        // GET 是安全方法，不经 Origin 校验；无会话直接 401。
        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
        using var envelope = await ReadEnvelopeAsync(response);
        Assert.Equal("AUTHENTICATION_REQUIRED", envelope.RootElement.GetProperty("code").GetString());
    }

    [Fact]
    public async Task MeWithSessionRestoresIdentity()
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();
        using var loginResponse = await LoginAsync(client);
        var cookie = ExtractSessionCookieHeader(loginResponse);

        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/v1/auth/me");
        request.Headers.Add("Cookie", cookie);
        using var response = await client.SendAsync(request);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var envelope = await ReadEnvelopeAsync(response);
        var data = envelope.RootElement.GetProperty("data");
        Assert.Equal(Email, data.GetProperty("email").GetString());
        Assert.Equal("platformAdmin", data.GetProperty("role").GetString());
    }

    [Fact]
    public async Task LogoutWithSameIdempotencyKeyRevokesEachSession()
    {
        await using var app = await CreateApplicationAsync();
        using var client = app.GetTestClient();
        using var first = await LoginAsync(client);
        using var second = await LoginAsync(client);
        foreach (var login in new[] { first, second })
        {
            var cookie = ExtractSessionCookieHeader(login);
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/auth/logout");
            request.Headers.Add("Origin", "http://localhost");
            request.Headers.Add("Cookie", cookie);
            request.Headers.Add("Idempotency-Key", "shared");
            using var response = await client.SendAsync(request);
            Assert.Equal(HttpStatusCode.OK, response.StatusCode);
            Assert.False(response.Headers.Contains("Idempotency-Replayed"));
            Assert.Equal(HttpStatusCode.Unauthorized, await SessionStatusAsync(client, cookie));
        }
    }

    [Fact]
    public async Task LogoutRevokesSessionAndClearsCookie()
    {
        await using var app = await CreateApplicationAsync(seedUser: true);
        using var client = app.GetTestClient();
        using var loginResponse = await LoginAsync(client);
        var cookie = ExtractSessionCookieHeader(loginResponse);

        using var logoutRequest = new HttpRequestMessage(HttpMethod.Post, "/api/v1/auth/logout");
        logoutRequest.Headers.Add("Origin", "http://localhost");
        logoutRequest.Headers.Add("Cookie", cookie);
        using var logoutResponse = await client.SendAsync(logoutRequest);

        Assert.Equal(HttpStatusCode.OK, logoutResponse.StatusCode);
        Assert.Equal("no-store", logoutResponse.Headers.CacheControl?.ToString());
        var cleared = ExtractSessionSetCookie(logoutResponse);
        Assert.Contains("expires=", cleared, StringComparison.OrdinalIgnoreCase);
        foreach (var attribute in new[] { "path=/", "secure", "httponly", "samesite=lax" })
            Assert.Contains(attribute, cleared, StringComparison.OrdinalIgnoreCase);

        using var meRequest = new HttpRequestMessage(HttpMethod.Get, "/api/v1/auth/me");
        meRequest.Headers.Add("Cookie", cookie);
        using var meResponse = await client.SendAsync(meRequest);
        Assert.Equal(HttpStatusCode.Unauthorized, meResponse.StatusCode);

        await using var scope = app.Services.CreateAsyncScope();
        var events = scope.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        var entries = await events.ListAsync();
        Assert.Contains(entries, e => e.EventType == "LOGOUT" && e.Result == "SUCCESS");
    }

    [Fact]
    public async Task PasswordChangeUsesTheNewPasswordAndKeepsOnlyTheCurrentSession()
    {
        await using var app = await CreateApplicationAsync();
        using var client = app.GetTestClient();
        using var login = await LoginAsync(client);
        using var otherLogin = await LoginAsync(client);
        var cookie = ExtractSessionCookieHeader(login);
        var otherCookie = ExtractSessionCookieHeader(otherLogin);

        using var wrong = await ChangePasswordAsync(client, cookie, "wrong-password", NewPassword, NewPassword);
        Assert.Equal(HttpStatusCode.Forbidden, wrong.StatusCode);
        using var denied = await ReadEnvelopeAsync(wrong);
        Assert.Equal("INVALID_CREDENTIALS", denied.RootElement.GetProperty("code").GetString());
        Assert.Equal("当前密码错误", denied.RootElement.GetProperty("message").GetString());
        Assert.Equal(HttpStatusCode.OK, await SessionStatusAsync(client, otherCookie));

        using var changed = await ChangePasswordAsync(client, cookie, Password, NewPassword, NewPassword);
        Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        Assert.True(changed.Headers.CacheControl?.NoStore);
        Assert.False(changed.Headers.Contains("Set-Cookie"));
        var body = await changed.Content.ReadAsStringAsync();
        Assert.DoesNotContain(Password, body);
        Assert.DoesNotContain(NewPassword, body);
        using var changedEnvelope = JsonDocument.Parse(body);
        Assert.Equal(1, changedEnvelope.RootElement.GetProperty("data").GetProperty("revokedCount").GetInt32());

        using var oldLogin = await LoginAsync(client);
        using var trimmedLogin = await LoginAsync(client, password: NewPassword.Trim());
        using var newLogin = await LoginAsync(client, password: NewPassword);
        Assert.Equal(HttpStatusCode.Unauthorized, oldLogin.StatusCode);
        Assert.Equal(HttpStatusCode.Unauthorized, trimmedLogin.StatusCode);
        Assert.Equal(HttpStatusCode.OK, newLogin.StatusCode);

        Assert.Equal(HttpStatusCode.OK, await SessionStatusAsync(client, cookie));
        Assert.Equal(HttpStatusCode.Unauthorized, await SessionStatusAsync(client, otherCookie));

        await using var scope = app.Services.CreateAsyncScope();
        var events = scope.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        var entries = await events.ListAsync();
        var successEvent = Assert.Single(entries, e => e.EventType == "PASSWORD_CHANGED");
        var deniedEvent = Assert.Single(entries, e => e.EventType == "PASSWORD_CHANGE_FAILED");
        Assert.Equal("SUCCESS", successEvent.Result);
        Assert.Equal("DENIED", deniedEvent.Result);
        Assert.NotNull(successEvent.ActorUserId);
        Assert.Equal(successEvent.ActorUserId, deniedEvent.ActorUserId);
        Assert.Null(successEvent.Details);
        Assert.Null(deniedEvent.Details);
        var revokedEvent = Assert.Single(entries, e => e.EventType == "OTHER_SESSIONS_REVOKED");
        Assert.Equal("SUCCESS", revokedEvent.Result);
        using var revocationDetails = JsonDocument.Parse(revokedEvent.Details!);
        Assert.Equal(1, revocationDetails.RootElement.GetProperty("revokedCount").GetInt32());
    }

    [Fact]
    public async Task PasswordChangeReportsIncompleteRevocationAndTheCurrentSessionCanRetryIt()
    {
        await using var app = await CreateApplicationAsync();
        using var client = app.GetTestClient();
        using var login = await LoginAsync(client);
        using var otherLogin = await LoginAsync(client);
        var current = ExtractSessionCookieHeader(login);
        var other = ExtractSessionCookieHeader(otherLogin);
        var cache = (InMemoryCacheRepository)app.Services.GetRequiredService<ICacheRepository>();

        cache.FailIndexRead = true;
        using var partial = await ChangePasswordAsync(client, current, Password, NewPassword, NewPassword);
        Assert.Equal(HttpStatusCode.ServiceUnavailable, partial.StatusCode);
        Assert.True(partial.Headers.CacheControl?.NoStore);
        using var envelope = await ReadEnvelopeAsync(partial);
        Assert.Equal("SESSION_REVOCATION_INCOMPLETE", envelope.RootElement.GetProperty("code").GetString());
        using var oldLogin = await LoginAsync(client);
        Assert.Equal(HttpStatusCode.Unauthorized, oldLogin.StatusCode);
        Assert.Equal(HttpStatusCode.OK, await SessionStatusAsync(client, current));
        Assert.Equal(HttpStatusCode.OK, await SessionStatusAsync(client, other));

        cache.FailIndexRead = false;
        using var revoke = new HttpRequestMessage(HttpMethod.Post, "/api/v1/auth/sessions/revoke-others");
        revoke.Headers.Add("Origin", "http://localhost");
        revoke.Headers.Add("Cookie", current);
        using var retried = await client.SendAsync(revoke);
        Assert.Equal(HttpStatusCode.OK, retried.StatusCode);
        Assert.Equal(HttpStatusCode.OK, await SessionStatusAsync(client, current));
        Assert.Equal(HttpStatusCode.Unauthorized, await SessionStatusAsync(client, other));
    }

    [Fact]
    public async Task LoginWithOldPasswordCannotRegisterAfterThePasswordChangeRevokesSessions()
    {
        await using var app = await CreateApplicationAsync();
        using var client = app.GetTestClient();
        using var login = await LoginAsync(client);
        var current = ExtractSessionCookieHeader(login);
        var cache = (InMemoryCacheRepository)app.Services.GetRequiredService<ICacheRepository>();
        var beforeIndexWrite = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        cache.BeforeIndexWriteAsync = () =>
        {
            cache.BeforeIndexWriteAsync = null;
            beforeIndexWrite.TrySetResult();
            return release.Task;
        };

        var pendingLogin = LoginAsync(client);
        try
        {
            await beforeIndexWrite.Task.WaitAsync(TimeSpan.FromSeconds(5));
            using var changed = await ChangePasswordAsync(client, current, Password, NewPassword, NewPassword);
            Assert.Equal(HttpStatusCode.OK, changed.StatusCode);
        }
        finally
        {
            release.TrySetResult();
        }

        using var rejected = await pendingLogin;
        Assert.Equal(HttpStatusCode.Unauthorized, rejected.StatusCode);
        Assert.False(rejected.Headers.Contains("Set-Cookie"));
        Assert.Equal(HttpStatusCode.OK, await SessionStatusAsync(client, current));
        await using var scope = app.Services.CreateAsyncScope();
        var events = scope.ServiceProvider.GetRequiredService<IRepository<SecurityEventEntity, Guid>>();
        var entries = await events.ListAsync();
        Assert.Single(entries, e => e.EventType == "LOGIN_SUCCEEDED");
        Assert.Single(entries, e => e.EventType == "LOGIN_FAILED");
    }

    [Theory]
    [InlineData("", NewPassword, NewPassword, "currentPassword")]
    [InlineData(Password, "short", "short", "newPassword")]
    [InlineData(Password, NewPassword, "mismatch-passphrase", "confirmNewPassword")]
    public async Task PasswordChangeRejectsInvalidFields(string current, string next, string confirmation,
        string invalidField)
    {
        await using var app = await CreateApplicationAsync();
        using var client = app.GetTestClient();
        using var login = await LoginAsync(client);
        using var response = await ChangePasswordAsync(client, ExtractSessionCookieHeader(login), current, next,
            confirmation);
        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        using var envelope = await ReadEnvelopeAsync(response);
        Assert.Equal("INVALID_REQUEST", envelope.RootElement.GetProperty("code").GetString());
        Assert.True(envelope.RootElement.GetProperty("details").GetProperty("errors").TryGetProperty(invalidField, out _));
        using var unchanged = await LoginAsync(client);
        Assert.Equal(HttpStatusCode.OK, unchanged.StatusCode);
    }

    [Fact]
    public async Task PasswordChangeRequiresSessionAndTrustedOriginAndLimitsAttemptsAcrossSessions()
    {
        await using var app = await CreateApplicationAsync();
        using var client = app.GetTestClient();
        using var login = await LoginAsync(client);
        using var otherLogin = await LoginAsync(client);
        var cookie = ExtractSessionCookieHeader(login);
        using var anonymous = await ChangePasswordAsync(client, null, Password, NewPassword, NewPassword);
        using var untrusted = await ChangePasswordAsync(client, cookie, Password, NewPassword, NewPassword,
            "https://untrusted.example");
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        Assert.Equal(HttpStatusCode.Forbidden, untrusted.StatusCode);
        using var denied = await ReadEnvelopeAsync(untrusted);
        Assert.Equal("INVALID_ORIGIN", denied.RootElement.GetProperty("code").GetString());

        for (var index = 0; index < 5; index++)
        {
            using var wrong = await ChangePasswordAsync(client, cookie, "wrong-password", NewPassword, NewPassword);
            Assert.Equal(HttpStatusCode.Forbidden, wrong.StatusCode);
        }

        using var limited = await ChangePasswordAsync(client, ExtractSessionCookieHeader(otherLogin), Password,
            NewPassword, NewPassword);
        Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
        Assert.Equal(TimeSpan.FromMinutes(1), limited.Headers.RetryAfter?.Delta);
    }

    [PostgresFact]
    public async Task PasswordChangeFromAnOutdatedHashCannotOverwriteTheFirstChangeOrPersistASuccessEvent()
    {
        await using var database = await TestDatabase.CreateAsync();
        var user = new UserEntity
        {
            Email = Email,
            DisplayName = "Test admin",
            PasswordHash = PasswordHasher.Hash(Password),
            CreatedAt = DateTimeOffset.UtcNow,
            UpdatedAt = DateTimeOffset.UtcNow
        };
        await using var services = PersistenceTestServices.Create(settings: new Dictionary<string, string?>
        {
            ["ConnectionStrings:Postgres"] = database.ConnectionString
        }, configureServices: collection =>
        {
            collection.AddApplicationServices();
            collection.AddSingleton<ICurrentUser>(new PasswordTestUser(user.Id));
            collection.AddSingleton<ICacheRepository, InMemoryCacheRepository>();
            collection.AddSingleton<ISessionStore, RedisSessionStore>();
        });
        await using (var setup = services.CreateAsyncScope())
        {
            var db = setup.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
            await db.Database.MigrateAsync();
            db.Set<UserEntity>().Add(user);
            await db.SaveChangesAsync();
        }

        await using var first = services.CreateAsyncScope();
        await using var second = services.CreateAsyncScope();
        var firstAuth = first.ServiceProvider.GetRequiredService<AuthService>();
        var secondAuth = second.ServiceProvider.GetRequiredService<AuthService>();
        // Both requests have already loaded the same hash before either commits.
        Assert.NotNull(await first.ServiceProvider.GetRequiredService<IRepository<UserEntity, Guid>>().FindAsync(user.Id));
        Assert.NotNull(await second.ServiceProvider.GetRequiredService<IRepository<UserEntity, Guid>>().FindAsync(user.Id));
        Assert.Equal(new PasswordChangeResult(PasswordChangeStatus.Changed, 0),
            await firstAuth.ChangePasswordAsync(new ChangePasswordRequest(Password, NewPassword, NewPassword), default));
        const string differentPassword = "Another passphrase";
        await Assert.ThrowsAsync<DbUpdateConcurrencyException>(() => secondAuth.ChangePasswordAsync(
            new ChangePasswordRequest(Password, differentPassword, differentPassword), default));

        await using var verify = services.CreateAsyncScope();
        var dbAfter = verify.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
        var stored = await dbAfter.Set<UserEntity>().SingleAsync();
        Assert.True(PasswordHasher.Verify(NewPassword, stored.PasswordHash));
        Assert.False(PasswordHasher.Verify(differentPassword, stored.PasswordHash));
        Assert.Equal("PASSWORD_CHANGED", (await dbAfter.Set<SecurityEventEntity>().SingleAsync()).EventType);
    }

    private sealed record PasswordTestUser(Guid Id) : ICurrentUser
    {
        public Guid? UserId => Id;
        public string? Email => AuthFlowTests.Email;
        public string SessionId => "password-test-current";
        public string Role => "PlatformAdmin";
    }

    private static async Task<HttpResponseMessage> ChangePasswordAsync(HttpClient client, string? cookie,
        string current, string next, string confirmation, string origin = "http://localhost")
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/auth/password")
        {
            Content = JsonContent.Create(new ChangePasswordRequest(current, next, confirmation))
        };
        request.Headers.Add("Origin", origin);
        request.Headers.Add("Idempotency-Key", "same-password-change-key");
        if (cookie is not null) request.Headers.Add("Cookie", cookie);
        return await client.SendAsync(request);
    }

    private static async Task<HttpStatusCode> SessionStatusAsync(HttpClient client, string cookie)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/v1/auth/me");
        request.Headers.Add("Cookie", cookie);
        using var response = await client.SendAsync(request);
        return response.StatusCode;
    }

    private static Task<WebApplication> CreateApplicationAsync(
        IDictionary<string, string?>? settings = null, bool seedUser = true)
    {
        return AuthTestHost.CreateAsync(settings, seedUser);
    }

    private static async Task<HttpResponseMessage> LoginAsync(HttpClient client,
        string email = Email, string password = Password, string? origin = "http://localhost")
    {
        var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/auth/login");
        if (origin is not null)
        {
            request.Headers.Add("Origin", origin);
        }

        request.Content = JsonContent.Create(new { email, password });
        return await client.SendAsync(request);
    }

    private static string ExtractSessionSetCookie(HttpResponseMessage response)
    {
        return response.Headers.GetValues("Set-Cookie")
            .Single(value => value.StartsWith($"{CookieName}=", StringComparison.Ordinal));
    }

    private static string ExtractSessionCookieValue(HttpResponseMessage response)
    {
        var setCookie = ExtractSessionSetCookie(response);
        return setCookie[$"{CookieName}=".Length..].Split(';')[0];
    }

    private static string ExtractSessionCookieHeader(HttpResponseMessage response)
    {
        return $"{CookieName}={ExtractSessionCookieValue(response)}";
    }

    private static async Task<JsonDocument> ReadEnvelopeAsync(HttpResponseMessage response)
    {
        var body = await response.Content.ReadAsStringAsync();
        return JsonDocument.Parse(body);
    }
}
