using System.Buffers.Binary;
using System.Buffers.Text;
using System.Formats.Cbor;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AccountsLens.Application.Tests.Support;
using Npgsql;
using StackExchange.Redis;

namespace AccountsLens.Application.Tests;

public class PasskeyFlowTests
{
    private const string Root = "/api/v1/auth/passkeys";
    private const string Origin = "https://accounts.example.test";

    [PostgresFact]
    public async Task RegistrationRequiresPasswordAndChallengesAreScopedAndConsumedOnce()
    {
        await using var database = await TestDatabase.CreateAsync();
        var prefix = $"passkey-test:{Guid.NewGuid():N}:";
        await using var app = new ApplicationProcess(database.ConnectionString, "Development", Settings(prefix));
        await app.WaitUntilListeningAsync();
        using var redis = await ConnectionMultiplexer.ConnectAsync(
            Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379");
        var cache = redis.GetDatabase();

        async Task<HttpResponseMessage> Post(string path, object body, HttpStatusCode status,
            string? cookie = null, string origin = Origin)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(body) };
            request.Headers.Add("Origin", origin);
            if (cookie != null) request.Headers.Add("Cookie", cookie);
            var response = await app.Client.SendAsync(request);
            Assert.Equal(status, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            return response;
        }

        async Task<string> Login()
        {
            using var response = await Post("/api/v1/auth/login",
                new { email = AuthTestHost.Email, password = AuthTestHost.Password }, HttpStatusCode.OK);
            return response.Headers.GetValues("Set-Cookie").Single().Split(';')[0];
        }

        var owner = await Login();
        var otherSession = await Login();
        var register = new { name = "Laptop", password = AuthTestHost.Password };
        await Post(Root + "/register/options", register, HttpStatusCode.Unauthorized);
        await Post(Root + "/register/options", new { name = "Laptop", password = "incorrect" },
            HttpStatusCode.Forbidden, owner);
        await Post(Root + "/login/options", new { }, HttpStatusCode.Forbidden, origin:
            app.Client.BaseAddress!.GetLeftPart(UriPartial.Authority));
        using var options = await Post(Root + "/register/options", register, HttpStatusCode.OK, owner);
        var data = (await options.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("data");
        var selection = data.GetProperty("publicKey").GetProperty("authenticatorSelection");
        Assert.Equal("required", selection.GetProperty("residentKey").GetString());
        Assert.Equal("required", selection.GetProperty("userVerification").GetString());
        var flowId = data.GetProperty("flowId").GetGuid();
        var key = Assert.Single(redis.GetServer(redis.GetEndPoints().First())
            .Keys(pattern: prefix + $"passkey:Register:{flowId:N}:*"));
        Assert.InRange((await cache.KeyTimeToLiveAsync(key))!.Value, TimeSpan.Zero, TimeSpan.FromMinutes(5));
        var incomplete = new { flowId, credential = new { } };
        await Post(Root + "/register/finish", incomplete, HttpStatusCode.Forbidden, otherSession);
        await Post(Root + "/login/finish", incomplete, HttpStatusCode.Unauthorized);
        Assert.True(await cache.KeyExistsAsync(key));
        await Post(Root + "/register/finish", incomplete, HttpStatusCode.Forbidden, owner);
        Assert.False(await cache.KeyExistsAsync(key));
        await Post(Root + "/register/finish", incomplete, HttpStatusCode.Forbidden, owner);

        for (var i = 0; i < 5; i++)
            await Post(Root + "/unlock/finish", incomplete, HttpStatusCode.Forbidden, owner);
        using var limited = await Post("/api/v1/accounts/unlock", new { password = AuthTestHost.Password },
            HttpStatusCode.TooManyRequests, otherSession);
        Assert.Equal(TimeSpan.FromMinutes(1), limited.Headers.RetryAfter?.Delta);
        using var passkeyLimited = await Post(Root + "/unlock/finish", incomplete,
            HttpStatusCode.TooManyRequests, owner);
        Assert.Equal(TimeSpan.FromMinutes(1), passkeyLimited.Headers.RetryAfter?.Delta);
        var error = await passkeyLimited.Content.ReadFromJsonAsync<JsonElement>();
        Assert.Equal("RATE_LIMIT_EXCEEDED", error.GetProperty("code").GetString());
    }

    [PostgresFact]
    public async Task ConcurrentPasskeyLoginConsumesOneChallengeAndUnlockPersistsCounter()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var app = new ApplicationProcess(database.ConnectionString, "Development",
            Settings($"passkey-test:{Guid.NewGuid():N}:"));
        await app.WaitUntilListeningAsync();
        var userId = (Guid)(await database.ScalarAsync("SELECT id FROM users"))!;
        using var authenticator = new TestAuthenticator(userId);
        await authenticator.AddAsync(database.ConnectionString);

        async Task<HttpResponseMessage> Post(string path, object? body = null, string? cookie = null)
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, Root + path);
            request.Headers.Add("Origin", Origin);
            if (cookie is not null) request.Headers.Add("Cookie", cookie);
            if (body is not null) request.Content = JsonContent.Create(body);
            return await app.Client.SendAsync(request);
        }

        async Task<object> Sign(string path, uint counter, string? cookie = null)
        {
            using var options = await Post(path, cookie: cookie);
            options.EnsureSuccessStatusCode();
            var data = (await options.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("data");
            return authenticator.Sign(data, counter);
        }

        var assertion = await Sign("/login/options", 1);
        var responses = await Task.WhenAll(Post("/login/finish", assertion), Post("/login/finish", assertion));
        using var success = Assert.Single(responses, response => response.StatusCode == HttpStatusCode.OK);
        using var denied = Assert.Single(responses, response => response.StatusCode == HttpStatusCode.Unauthorized);
        Assert.False(denied.Headers.Contains("Set-Cookie"));
        var identity = (await success.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("data");
        Assert.Equal(userId, identity.GetProperty("id").GetGuid());
        Assert.Equal(AuthTestHost.Email, identity.GetProperty("email").GetString());
        Assert.Equal(1L, await database.ScalarAsync("SELECT sign_count FROM passkeys"));

        var cookie = success.Headers.GetValues("Set-Cookie").Single().Split(';')[0];
        using var unlock = await Post("/unlock/finish", await Sign("/unlock/options", 2, cookie), cookie);
        Assert.Equal(HttpStatusCode.OK, unlock.StatusCode);
        Assert.Equal(2L, await database.ScalarAsync("SELECT sign_count FROM passkeys"));
    }

    [PostgresFact]
    public async Task VaultDeletionVerifiesAnAssertionForOnlyTheConfirmedAccountAndRevision()
    {
        await using var database = await TestDatabase.CreateAsync();
        var prefix = $"passkey-delete-test:{Guid.NewGuid():N}:";
        await using var app = new ApplicationProcess(database.ConnectionString, "Development", Settings(prefix));
        await app.WaitUntilListeningAsync();
        using var redis = await ConnectionMultiplexer.ConnectAsync(
            Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379");
        var cache = redis.GetDatabase();
        var server = redis.GetServer(redis.GetEndPoints().Single());
        const string accounts = "/api/v1/accounts";

        async Task<HttpResponseMessage> Send(HttpMethod method, string path, HttpStatusCode status,
            string? cookie = null, object? body = null, string origin = Origin)
        {
            using var request = new HttpRequestMessage(method, path);
            request.Headers.Add("Origin", origin);
            if (cookie is not null) request.Headers.Add("Cookie", cookie);
            if (body is not null) request.Content = JsonContent.Create(body);
            if (path.EndsWith("/finish", StringComparison.Ordinal)) request.Headers.Add("Idempotency-Key", "fixture");
            var response = await app.Client.SendAsync(request);
            Assert.Equal(status, response.StatusCode);
            Assert.True(response.Headers.CacheControl?.NoStore);
            return response;
        }

        async Task<JsonElement> Data(HttpResponseMessage response)
        {
            using (response)
            {
                return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("data");
            }
        }

        async Task Finish(string path, object assertion, string cookie, HttpStatusCode status)
        {
            using var response = await Send(HttpMethod.Post, path, status, cookie, assertion);
        }

        var login = new { email = AuthTestHost.Email, password = AuthTestHost.Password };
        using var session = await Send(HttpMethod.Post, "/api/v1/auth/login", HttpStatusCode.OK, body: login);
        var owner = session.Headers.GetValues("Set-Cookie").Single().Split(';')[0];
        var userId = (await Data(session)).GetProperty("id").GetGuid();
        using var otherSession = await Send(HttpMethod.Post, "/api/v1/auth/login", HttpStatusCode.OK, body: login);
        var secondCookie = otherSession.Headers.GetValues("Set-Cookie").Single().Split(';')[0];
        using var authenticator = new TestAuthenticator(userId);
        await authenticator.AddAsync(database.ConnectionString);

        async Task<string> Create(string displayName)
        {
            var data = await Data(await Send(HttpMethod.Post, accounts, HttpStatusCode.Created, owner,
                new { provider = "github", displayName, loginName = "vault-test" }));
            return $"{accounts}/{data.GetProperty("id").GetGuid()}";
        }

        var target = await Create("Target");
        var kept = await Create("Kept");
        async Task<JsonElement> Start(string path, long revision) =>
            await Data(await Send(HttpMethod.Post, path + "/delete/passkey/options", HttpStatusCode.OK, owner,
                new { expectedRevision = revision }));

        using var rejectedOrigin = await Send(HttpMethod.Post, target + "/delete/passkey/options", HttpStatusCode.Forbidden,
            owner, new { expectedRevision = 1 }, app.Client.BaseAddress!.GetLeftPart(UriPartial.Authority));
        using var anonymous = await Send(HttpMethod.Post, target + "/delete/passkey/options", HttpStatusCode.Unauthorized,
            body: new { expectedRevision = 1 });
        var options = await Start(target, 1);
        var publicKey = options.GetProperty("publicKey");
        Assert.Equal("required", publicKey.GetProperty("userVerification").GetString());
        Assert.Equal(authenticator.CredentialId, Assert.Single(publicKey.GetProperty("allowCredentials").EnumerateArray())
            .GetProperty("id").GetString());
        var flowId = options.GetProperty("flowId").GetGuid();
        var challengeKey = Assert.Single(server.Keys(pattern: prefix + $"passkey:VaultDelete:{flowId:N}:*"));
        var assertion = authenticator.Sign(options, 1);
        await Finish(kept + "/delete/passkey/finish", assertion, owner, HttpStatusCode.Forbidden);
        await Finish(target + "/delete/passkey/finish", assertion, secondCookie, HttpStatusCode.Forbidden);
        await Finish(Root + "/unlock/finish", assertion, owner, HttpStatusCode.Forbidden);
        Assert.True(await cache.KeyExistsAsync(challengeKey));
        await Finish(target + "/delete/passkey/finish", assertion, owner, HttpStatusCode.OK);
        Assert.False(await cache.KeyExistsAsync(challengeKey));
        await Finish(target + "/delete/passkey/finish", assertion, owner, HttpStatusCode.Forbidden);
        using var gone = await Send(HttpMethod.Get, target + "/history", HttpStatusCode.NotFound, owner);
        using var limited = await Send(HttpMethod.Delete, kept, HttpStatusCode.TooManyRequests, owner,
            new { expectedRevision = 1, currentPassword = AuthTestHost.Password });
        Assert.Equal(TimeSpan.FromMinutes(1), limited.Headers.RetryAfter?.Delta);
        Assert.Equal(1L, await database.ScalarAsync("SELECT sign_count FROM passkeys"));

        await cache.KeyDeleteAsync(prefix + $"vault-unlock-attempts:{userId:N}");
        var stale = authenticator.Sign(await Start(kept, 1), 2);
        using var edit = await Send(HttpMethod.Patch, kept, HttpStatusCode.OK, owner,
            new { expectedRevision = 1, displayName = "Updated" });
        await Finish(kept + "/delete/passkey/finish", stale, owner, HttpStatusCode.Conflict);

        var expired = await Start(kept, 2);
        var expiredId = expired.GetProperty("flowId").GetGuid();
        var expiredKey = Assert.Single(server.Keys(pattern: prefix + $"passkey:VaultDelete:{expiredId:N}:*"));
        Assert.True(await cache.KeyExpireAsync(expiredKey, TimeSpan.Zero));
        await Finish(kept + "/delete/passkey/finish", authenticator.Sign(expired, 3), owner, HttpStatusCode.Forbidden);

        await database.ScalarAsync("""
            ALTER TABLE audit_logs ADD CONSTRAINT ck_test_passkey_delete_failure
            CHECK (action <> 'VAULT_ACCOUNT_DELETED') NOT VALID
            """);
        await Finish(kept + "/delete/passkey/finish", authenticator.Sign(await Start(kept, 2), 4), owner,
            HttpStatusCode.InternalServerError);
        var history = await Data(await Send(HttpMethod.Get, kept + "/history", HttpStatusCode.OK, owner));
        var currentVersion = Assert.Single(history.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid();
        await Finish($"{kept}/credentials/{currentVersion}/reveal", new { }, owner, HttpStatusCode.Forbidden);
        Assert.Equal(1L, await database.ScalarAsync("SELECT sign_count FROM passkeys"));
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM audit_logs WHERE action = 'VAULT_ACCOUNT_DELETED'"));
    }

    private static Dictionary<string, string> Settings(string prefix) => new()
    {
        ["Passkeys__Origin"] = Origin,
        ["Auth__TrustedOrigins__0"] = Origin,
        ["Redis__KeyPrefix"] = prefix,
        ["DevelopmentSeed__RunOnStartup"] = "true",
        ["DevelopmentSeed__AdminEmail"] = AuthTestHost.Email,
        ["DevelopmentSeed__AdminPassword"] = AuthTestHost.Password,
        ["Vault__Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
    };

    private sealed class TestAuthenticator(Guid userId) : IDisposable
    {
        private readonly byte[] id = RandomNumberGenerator.GetBytes(32);
        private readonly ECDsa signingKey = ECDsa.Create(ECCurve.NamedCurves.nistP256);

        public string CredentialId => Base64Url.EncodeToString(id);

        public async Task AddAsync(string connectionString)
        {
            var point = signingKey.ExportParameters(false).Q;
            var key = new CborWriter();
            key.WriteStartMap(5);
            key.WriteInt32(1);  // Key type: EC2
            key.WriteInt32(2);
            key.WriteInt32(3);  // Algorithm: ES256
            key.WriteInt32(-7);
            key.WriteInt32(-1); // Curve: P-256
            key.WriteInt32(1);
            key.WriteInt32(-2);
            key.WriteByteString(point.X!);
            key.WriteInt32(-3);
            key.WriteByteString(point.Y!);
            key.WriteEndMap();

            await using var connection = new NpgsqlConnection(connectionString);
            await connection.OpenAsync();
            await using var command = new NpgsqlCommand("""
                INSERT INTO passkeys (id, user_id, name, credential_id, public_key, sign_count, created_at)
                VALUES (@id, @userId, 'Virtual authenticator', @credentialId, @publicKey, 0, now())
                """, connection);
            command.Parameters.AddWithValue("id", Guid.NewGuid());
            command.Parameters.AddWithValue("userId", userId);
            command.Parameters.AddWithValue("credentialId", id);
            command.Parameters.AddWithValue("publicKey", key.Encode());
            await command.ExecuteNonQueryAsync();
        }

        public object Sign(JsonElement options, uint counter)
        {
            var rpId = new Uri(Origin).Host;
            var authData = new byte[37];
            SHA256.HashData(Encoding.UTF8.GetBytes(rpId), authData.AsSpan(0, 32));
            authData[32] = 0x05; // User present and verified.
            BinaryPrimitives.WriteUInt32BigEndian(authData.AsSpan(33), counter);
            var clientData = JsonSerializer.SerializeToUtf8Bytes(new
            {
                type = "webauthn.get",
                challenge = options.GetProperty("publicKey").GetProperty("challenge").GetString(),
                origin = Origin,
                crossOrigin = false
            });
            byte[] signedData = [.. authData, .. SHA256.HashData(clientData)];
            var signature = signingKey.SignData(signedData, HashAlgorithmName.SHA256, DSASignatureFormat.Rfc3279DerSequence);
            return new
            {
                flowId = options.GetProperty("flowId").GetGuid(),
                credential = new
                {
                    id = CredentialId,
                    rawId = CredentialId,
                    type = "public-key",
                    clientExtensionResults = new { },
                    response = new
                    {
                        authenticatorData = Base64Url.EncodeToString(authData),
                        clientDataJSON = Base64Url.EncodeToString(clientData),
                        signature = Base64Url.EncodeToString(signature),
                        userHandle = Base64Url.EncodeToString(userId.ToByteArray())
                    }
                }
            };
        }

        public void Dispose() => signingKey.Dispose();
    }
}
