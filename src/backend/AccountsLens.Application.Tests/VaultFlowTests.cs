using AccountsLens.Application.Services;
using System.Buffers.Binary;
using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Tests.Support;
using AccountsLens.Contracts.Vault;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using StackExchange.Redis;

namespace AccountsLens.Application.Tests;

public class VaultFlowTests
{
    [Fact]
    public void MetadataNeedsNoVersionIdsAndExplicitRemovalsStillReceiveDistinctIds()
    {
        Assert.Equal(default, RevisionIds.For(new UpdateVaultAccount(1, IsStarred: true)));
        var ids = RevisionIds.For(new UpdateVaultAccount(1, Password: new PasswordUpdate(null), Totp: new TotpUpdate(null)));
        Assert.Equal(Guid.Empty, ids.LoginName);
        Assert.Equal(Guid.Empty, ids.SshKeyPair);
        Assert.NotEqual(Guid.Empty, ids.Password);
        Assert.NotEqual(Guid.Empty, ids.Totp);
        Assert.NotEqual(ids.Password, ids.Totp);
        var created = RevisionIds.For(new CreateVaultAccount("site", "Example", "account"));
        Assert.NotEqual(Guid.Empty, created.LoginName);
        Assert.Equal(Guid.Empty, created.Password);
    }

    private const string UserPassword = "Test-platform-password-2026";
    private const string OldPassword = " test-external-old-password ";
    private const string NewPassword = " test-external-new-password ";
    // RFC 6238 test keys, encoded as Base32.
    private const string FirstSeed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    private const string SecondSeed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA";
    private const string LoginName = "private-identity@example.test";

    [PostgresFact]
    public async Task SshKeyPairRotatesAtomicallyAndOnlyThePrivateKeyRequiresUnlock()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, _) = Settings();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        await AddUserAsync(database, "other@example.test");
        var owner = await LoginAsync(app, "owner@example.test");
        var other = await LoginAsync(app, "other@example.test");
        var secondSession = await LoginAsync(app, "owner@example.test");
        var first = CreateSshKeyFixture();
        var second = CreateSshKeyFixture();
        const string accounts = "/api/v1/accounts";
        var create = new { kind = "sshKey", displayName = "Workstation", sshKey = first.Pair, note = "办公设备" };
        await AssertErrorAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.BadRequest, "INVALID_REQUEST",
            new { create.kind, create.displayName, sshKey = new { publicKey = first.Pair.PublicKey } });
        await AssertErrorAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.BadRequest, "INVALID_REQUEST",
            new { create.kind, create.displayName, sshKey = new { first.Pair.PublicKey, privateKey = "invalid" } });
        await AssertErrorAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.BadRequest, "INVALID_REQUEST",
            new { create.kind, create.displayName, create.sshKey, provider = "github" });
        var created = await SendAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.Created, create, "ssh-create");
        var replay = await SendAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.Created, create, "ssh-create");
        Assert.Equal(created.GetRawText(), replay.GetRawText());
        var account = $"{accounts}/{created.GetProperty("id").GetGuid()}";
        var summary = (await SendAsync(app, owner, HttpMethod.Get, accounts, HttpStatusCode.OK)).GetProperty("items")[0];
        Assert.Equal("sshKey", summary.GetProperty("kind").GetString());
        Assert.Equal(first.Fingerprint, summary.GetProperty("sshFingerprint").GetString());
        Assert.Equal(create.note, summary.GetProperty("note").GetString());
        Assert.False(summary.TryGetProperty("provider", out _));
        Assert.False(summary.TryGetProperty("maskedLoginName", out _));
        Assert.DoesNotContain("ssh-rsa", summary.GetRawText());
        Assert.DoesNotContain("PRIVATE KEY", summary.GetRawText());

        var initial = Assert.Single(await HistoryAsync(app, owner, account));
        Assert.True(HasKind(initial, "sshKeyPair"));
        var initialPrivate = VersionPath(account, initial);
        var initialPublic = initialPrivate.Replace("/reveal", "/ssh-public-key");
        Assert.Equal(first.Pair.PublicKey, (await SendAsync(app, owner, HttpMethod.Get, initialPublic,
            HttpStatusCode.OK)).GetProperty("value").GetString());
        await AssertErrorAsync(app, other, HttpMethod.Get, initialPublic, HttpStatusCode.NotFound,
            "VAULT_CREDENTIAL_NOT_FOUND");
        await AssertErrorAsync(app, owner, HttpMethod.Post, initialPrivate, HttpStatusCode.Forbidden, "VAULT_LOCKED");
        await UnlockAsync(app, owner);
        await AssertErrorAsync(app, secondSession, HttpMethod.Post, initialPrivate, HttpStatusCode.Forbidden, "VAULT_LOCKED");
        await AssertErrorAsync(app, other, HttpMethod.Post, initialPrivate, HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND");
        Assert.True(first.Pair.PrivateKey == (await SendAsync(app, owner, HttpMethod.Post, initialPrivate,
            HttpStatusCode.OK)).GetProperty("value").GetString());
        await AssertErrorAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.BadRequest, "INVALID_REQUEST",
            new { expectedRevision = 1, loginName = "website-only" });
        var rotate = new { expectedRevision = 1, sshKey = second.Pair, note = "已轮换" };
        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK, rotate, "ssh-rotate");
        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK, rotate, "ssh-rotate");
        await AssertErrorAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.Conflict,
            "CONCURRENCY_CONFLICT", rotate);
        var current = Assert.Single(await HistoryAsync(app, owner, account), item => item.GetProperty("isCurrent").GetBoolean());
        Assert.Equal("replaced", current.GetProperty("change").GetString());
        var detail = await SendAsync(app, owner, HttpMethod.Get, account, HttpStatusCode.OK);
        Assert.Equal(second.Fingerprint, detail.GetProperty("sshFingerprint").GetString());
        Assert.Equal(rotate.note, detail.GetProperty("note").GetString());
        Assert.True(second.Pair.PrivateKey == (await SendAsync(app, owner, HttpMethod.Post, VersionPath(account, current),
            HttpStatusCode.OK)).GetProperty("value").GetString());
        Assert.Equal(first.Pair.PublicKey, (await SendAsync(app, owner, HttpMethod.Get, initialPublic,
            HttpStatusCode.OK)).GetProperty("value").GetString());

        Assert.Equal(2L, await database.ScalarAsync("""
            SELECT COUNT(*) FROM vault_credential_versions WHERE kind = 'SshKeyPair'
              AND payload IS NOT NULL AND ssh_public_key_payload IS NOT NULL
              AND position(convert_to('PRIVATE KEY', 'UTF8') in payload) = 0
              AND position(convert_to('ssh-rsa', 'UTF8') in ssh_public_key_payload) = 0
            """));
        await AssertErrorAsync(app, owner, HttpMethod.Delete, PurgePath(account, current), HttpStatusCode.Conflict,
            "VAULT_CREDENTIAL_IN_USE");
        await SendAsync(app, owner, HttpMethod.Delete, PurgePath(account, initial), HttpStatusCode.OK);
        await AssertErrorAsync(app, owner, HttpMethod.Get, initialPublic, HttpStatusCode.NotFound,
            "VAULT_CREDENTIAL_NOT_FOUND");
        await AssertErrorAsync(app, owner, HttpMethod.Post, initialPrivate, HttpStatusCode.NotFound,
            "VAULT_CREDENTIAL_NOT_FOUND");
        await SendAsync(app, secondSession, HttpMethod.Delete, account, HttpStatusCode.OK,
            new { expectedRevision = 2, currentPassword = UserPassword });
        await AssertErrorAsync(app, owner, HttpMethod.Get, account, HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND");
        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_credential_versions"));
        Assert.DoesNotContain("PRIVATE KEY", app.Output);
        Assert.DoesNotContain(first.Pair.PublicKey.Trim(), app.Output);
    }

    [PostgresFact]
    public async Task AccountNotesCanBeEditedAndClearedByTheOwnerWithoutAddingCredentialVersions()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, _) = Settings();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        await AddUserAsync(database, "other@example.test");
        var owner = await LoginAsync(app, "owner@example.test");
        var other = await LoginAsync(app, "other@example.test");
        const string accounts = "/api/v1/accounts";
        var created = await SendAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.Created,
            new { provider = "github", displayName = "Work", loginName = LoginName, note = "  常用账号\r\n工作项目  " });
        var path = $"{accounts}/{created.GetProperty("id").GetGuid()}";
        var list = await SendAsync(app, owner, HttpMethod.Get, accounts, HttpStatusCode.OK);
        Assert.Equal("常用账号\n工作项目", list.GetProperty("items")[0].GetProperty("note").GetString());

        var change = new { expectedRevision = 1, note = new string('备', 1000) };
        await AssertErrorAsync(app, other, HttpMethod.Get, path, HttpStatusCode.NotFound, "VAULT_ACCOUNT_NOT_FOUND");
        await AssertErrorAsync(app, other, HttpMethod.Patch, path, HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND", change);
        await AssertErrorAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.BadRequest,
            "INVALID_REQUEST", new { change.expectedRevision, note = change.note + "注" });
        await AssertErrorAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.BadRequest,
            "INVALID_REQUEST", new { change.expectedRevision, note = "备注\0内容" });
        var updated = await SendAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.OK, change);
        Assert.Equal(2L, updated.GetProperty("revision").GetInt64());
        await AssertErrorAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.Conflict,
            "CONCURRENCY_CONFLICT", new { expectedRevision = 1, note = "" });

        await SendAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.OK,
            new { expectedRevision = 2, isStarred = true });
        var detail = await SendAsync(app, owner, HttpMethod.Get, path, HttpStatusCode.OK);
        Assert.Equal(change.note, detail.GetProperty("note").GetString());
        await SendAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.OK,
            new { expectedRevision = 3, note = "" });
        detail = await SendAsync(app, owner, HttpMethod.Get, path, HttpStatusCode.OK);
        Assert.False(detail.TryGetProperty("note", out _));
        Assert.Single(await HistoryAsync(app, owner, path));
        Assert.DoesNotContain("常用账号", app.Output);
    }

    [PostgresFact]
    public async Task StarsPersistAcrossSessionsAndRespectOwnershipAndRevisionWithoutAddingVersions()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, _) = Settings();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        await AddUserAsync(database, "other@example.test");
        var owner = await LoginAsync(app, "owner@example.test");
        var other = await LoginAsync(app, "other@example.test");
        var created = await SendAsync(app, owner, HttpMethod.Post, "/api/v1/accounts", HttpStatusCode.Created,
            new { provider = "github", displayName = "Work", loginName = LoginName });
        var path = $"/api/v1/accounts/{created.GetProperty("id").GetGuid()}";
        Assert.False((await SendAsync(app, owner, HttpMethod.Get, path, HttpStatusCode.OK))
            .GetProperty("isStarred").GetBoolean());
        var star = new { expectedRevision = 1, isStarred = true };
        await AssertErrorAsync(app, other, HttpMethod.Patch, path, HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND", star);
        await SendAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.OK, star, "star");
        await SendAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.OK, star, "star");
        await AssertErrorAsync(app, owner, HttpMethod.Patch, path, HttpStatusCode.Conflict,
            "CONCURRENCY_CONFLICT", star);
        var second = await LoginAsync(app, "owner@example.test");
        var list = await SendAsync(app, second, HttpMethod.Get, "/api/v1/accounts", HttpStatusCode.OK);
        Assert.True(list.GetProperty("items")[0].GetProperty("isStarred").GetBoolean());
        Assert.Single(await HistoryAsync(app, owner, path));
        await SendAsync(app, second, HttpMethod.Patch, path, HttpStatusCode.OK,
            new { expectedRevision = 2, isStarred = false });
        Assert.False((await SendAsync(app, owner, HttpMethod.Get, path, HttpStatusCode.OK))
            .GetProperty("isStarred").GetBoolean());
    }

    [PostgresFact]
    public async Task DeletingAnAccountRequiresItsOwnerToVerifyTheSitePasswordAndRemovesAllVersions()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, _) = Settings();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        await AddUserAsync(database, "other@example.test");
        var owner = await LoginAsync(app, "owner@example.test");
        var lockedSession = await LoginAsync(app, "owner@example.test");
        var other = await LoginAsync(app, "other@example.test");
        const string accounts = "/api/v1/accounts";
        var create = new { provider = "github", displayName = "Work", loginName = LoginName, password = OldPassword,
            totp = new { secret = FirstSeed } };
        var deleted = await SendAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.Created, create, "create");
        var account = $"{accounts}/{deleted.GetProperty("id").GetGuid()}";
        var kept = await SendAsync(app, owner, HttpMethod.Post, accounts, HttpStatusCode.Created,
            new { create.provider, displayName = "Personal", create.loginName });
        var keptAccount = $"{accounts}/{kept.GetProperty("id").GetGuid()}";
        var keptVersion = VersionPath(keptAccount, Assert.Single(await HistoryAsync(app, owner, keptAccount)));
        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK,
            new { expectedRevision = 1, password = new { value = NewPassword } }, "update");
        Assert.Equal(4, (await HistoryAsync(app, owner, account)).Length);

        var delete = new { expectedRevision = 2, currentPassword = UserPassword };
        await AssertErrorAsync(app, null, HttpMethod.Delete, account, HttpStatusCode.Unauthorized,
            "AUTHENTICATION_REQUIRED", delete);
        using (var request = new HttpRequestMessage(HttpMethod.Delete, account) { Content = JsonContent.Create(delete) })
        {
            request.Headers.Add("Cookie", owner);
            request.Headers.Add("Origin", "https://foreign.example.test");
            using var response = await app.Client.SendAsync(request);
            Assert.Equal(HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Contains("INVALID_ORIGIN", await response.Content.ReadAsStringAsync());
        }
        await AssertErrorAsync(app, other, HttpMethod.Delete, account, HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND", delete);
        await AssertErrorAsync(app, owner, HttpMethod.Delete, account, HttpStatusCode.BadRequest,
            "INVALID_REQUEST", new { delete.expectedRevision });
        await AssertErrorAsync(app, owner, HttpMethod.Delete, account, HttpStatusCode.Conflict,
            "CONCURRENCY_CONFLICT", new { expectedRevision = 1, delete.currentPassword });
        await UnlockAsync(app, owner);
        await AssertErrorAsync(app, owner, HttpMethod.Delete, account, HttpStatusCode.Forbidden,
            "INVALID_CREDENTIALS", new { delete.expectedRevision, currentPassword = OldPassword });
        Assert.Equal(4, (await HistoryAsync(app, owner, account)).Length);
        Assert.Equal(2L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_write_receipts"));
        Assert.Equal(1L, await database.ScalarAsync("""
            SELECT COUNT(*) FROM security_events WHERE event_type = 'VAULT_ACCOUNT_DELETE_FAILED' AND result = 'DENIED'
            """));

        var first = SendRawAsync(app, lockedSession, HttpMethod.Delete, account, delete, "delete-key");
        var concurrent = SendRawAsync(app, lockedSession, HttpMethod.Delete, account, delete, "delete-key");
        await Task.WhenAll(first, concurrent);
        using var firstResponse = await first;
        using var concurrentResponse = await concurrent;
        var statuses = new[] { firstResponse.StatusCode, concurrentResponse.StatusCode };
        Assert.Single(statuses, status => status == HttpStatusCode.OK);
        Assert.Single(statuses, status => status is HttpStatusCode.Conflict or HttpStatusCode.NotFound);
        Assert.True(firstResponse.Headers.CacheControl?.NoStore);
        Assert.True(concurrentResponse.Headers.CacheControl?.NoStore);
        await AssertErrorAsync(app, lockedSession, HttpMethod.Delete, account, HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND", delete, "delete-key");
        await AssertErrorAsync(app, owner, HttpMethod.Get, account + "/history", HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND");
        await AssertErrorAsync(app, lockedSession, HttpMethod.Post, keptVersion, HttpStatusCode.Forbidden, "VAULT_LOCKED");
        var remaining = await SendAsync(app, owner, HttpMethod.Get, accounts, HttpStatusCode.OK);
        Assert.Equal(kept.GetProperty("id").GetGuid(), remaining.GetProperty("items")[0].GetProperty("id").GetGuid());
        Assert.Equal(1, remaining.GetProperty("totalCount").GetInt32());
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_credential_versions"));
        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_write_receipts"));
        Assert.Equal(1L, await database.ScalarAsync(
            "SELECT COUNT(*) FROM audit_logs WHERE action = 'VAULT_ACCOUNT_DELETED' AND resource_type = 'VaultAccount'"));
        Assert.DoesNotContain(UserPassword, app.Output);
        Assert.DoesNotContain(OldPassword, app.Output);
    }

    [PostgresFact]
    public async Task CredentialsAreVersionedEncryptedAndVisibleOnlyInTheUnlockedOwnerSession()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, prefix) = Settings();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        await AddUserAsync(database, "other@example.test");
        var owner = await LoginAsync(app, "owner@example.test");
        var other = await LoginAsync(app, "other@example.test");
        var secondSession = await LoginAsync(app, "owner@example.test");

        var create = new
        {
            provider = "github", displayName = "Work", loginName = LoginName, password = OldPassword,
            totp = new { secret = FirstSeed }
        };
        var created = await SendAsync(app, owner, HttpMethod.Post, "/api/v1/accounts",
            HttpStatusCode.Created, create, "create-github");
        var account = $"/api/v1/accounts/{created.GetProperty("id").GetGuid()}";
        var replay = await SendAsync(app, owner, HttpMethod.Post, "/api/v1/accounts", HttpStatusCode.Created,
            new { create.loginName, create.password, create.displayName, create.totp, create.provider }, "create-github");
        Assert.Equal(created.GetProperty("id").GetGuid(), replay.GetProperty("id").GetGuid());

        var list = await SendAsync(app, owner, HttpMethod.Get, "/api/v1/accounts", HttpStatusCode.OK);
        Assert.Equal(1, list.GetProperty("totalCount").GetInt32());
        Assert.Equal("p***", list.GetProperty("items")[0].GetProperty("maskedLoginName").GetString());
        Assert.DoesNotContain(LoginName, list.GetRawText());
        Assert.DoesNotContain(OldPassword, list.GetRawText());
        Assert.Equal(0, (await SendAsync(app, other, HttpMethod.Get, "/api/v1/accounts?pageSize=1",
            HttpStatusCode.OK)).GetProperty("totalCount").GetInt32());

        var history = await HistoryAsync(app, owner, account);
        Assert.Equal(3, history.Length);
        var oldVersion = VersionPath(account, history.Single(item => HasKind(item, "password")));
        var firstTotp = VersionPath(account, history.Single(item => HasKind(item, "totp")));
        await AssertErrorAsync(app, owner, HttpMethod.Post, oldVersion, HttpStatusCode.Forbidden, "VAULT_LOCKED");
        await AssertErrorAsync(app, other, HttpMethod.Get, account + "/history", HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND");
        await AssertErrorAsync(app, other, HttpMethod.Post, oldVersion, HttpStatusCode.NotFound, "VAULT_ACCOUNT_NOT_FOUND");
        await AssertErrorAsync(app, owner, HttpMethod.Post, "/api/v1/accounts/unlock",
            HttpStatusCode.Forbidden, "VAULT_UNLOCK_FAILED", new { password = "wrong" });
        await UnlockAsync(app, owner);
        await AssertErrorAsync(app, secondSession, HttpMethod.Post, oldVersion, HttpStatusCode.Forbidden, "VAULT_LOCKED");
        var old = await SendAsync(app, owner, HttpMethod.Post, oldVersion, HttpStatusCode.OK, key: "ignore-reveal-key");
        Assert.Equal(OldPassword, old.GetProperty("value").GetString());
        Assert.Equal(FirstSeed, (await SendAsync(app, owner, HttpMethod.Post, firstTotp, HttpStatusCode.OK))
            .GetProperty("totp").GetProperty("secret").GetString());

        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK,
            new { expectedRevision = 1, password = new { value = NewPassword } }, "change-password");
        history = await HistoryAsync(app, owner, account);
        Assert.Equal(4, history.Length);
        var latest = history.Single(item => item.GetProperty("revision").GetInt64() == 2);
        Assert.True(HasKind(latest, "password"));
        Assert.Equal("replaced", latest.GetProperty("change").GetString());
        var latestPath = VersionPath(account, latest);
        Assert.Equal(NewPassword, (await SendAsync(app, owner, HttpMethod.Post, latestPath, HttpStatusCode.OK,
            key: "ignore-reveal-key")).GetProperty("value").GetString());

        var oldCode = await SendAsync(app, owner, HttpMethod.Post, account + "/totp/code", HttpStatusCode.OK);
        AssertTotpCode(oldCode, "12345678901234567890", HashAlgorithmName.SHA1, 6, 30);
        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK, new
        {
            expectedRevision = 2,
            totp = new { value = new { secret = SecondSeed, algorithm = "sha256", digits = 8, periodSeconds = 45 } }
        });
        var newCode = await SendAsync(app, owner, HttpMethod.Post, account + "/totp/code", HttpStatusCode.OK);
        AssertTotpCode(newCode, "12345678901234567890123456789012", HashAlgorithmName.SHA256, 8, 45);

        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK,
            new { expectedRevision = 3, totp = new { value = (object?)null } });
        await AssertErrorAsync(app, owner, HttpMethod.Post, account + "/totp/code",
            HttpStatusCode.NotFound, "VAULT_CREDENTIAL_NOT_FOUND");
        var removed = (await HistoryAsync(app, owner, account)).Single(item => item.GetProperty("revision").GetInt64() == 4);
        Assert.True(removed.GetProperty("isCurrent").GetBoolean());
        var current = await SendAsync(app, owner, HttpMethod.Get, account + "/history?currentOnly=true",
            HttpStatusCode.OK);
        var filtered = await SendAsync(app, owner, HttpMethod.Get,
            account + "/history?kind=password&page=2&pageSize=1", HttpStatusCode.OK);
        Assert.Equal(2, filtered.GetProperty("totalCount").GetInt32());
        var older = Assert.Single(filtered.GetProperty("items").EnumerateArray());
        Assert.True(HasKind(older, "password"));
        Assert.False(older.GetProperty("isCurrent").GetBoolean());
        var currentTotp = await SendAsync(app, owner, HttpMethod.Get,
            account + "/history?kind=totp&currentOnly=true", HttpStatusCode.OK);
        Assert.Equal("removed", Assert.Single(currentTotp.GetProperty("items").EnumerateArray())
            .GetProperty("change").GetString());
        await AssertErrorAsync(app, other, HttpMethod.Get, account + "/history?kind=loginName",
            HttpStatusCode.NotFound, "VAULT_ACCOUNT_NOT_FOUND");
        await AssertErrorAsync(app, owner, HttpMethod.Get, account + "/history?kind=1",
            HttpStatusCode.BadRequest, "INVALID_REQUEST");
        var currentPage = await SendAsync(app, owner, HttpMethod.Get,
            account + "/history?currentOnly=true&page=2&pageSize=1", HttpStatusCode.OK);
        Assert.Equal(3, currentPage.GetProperty("totalCount").GetInt32());
        Assert.Equal(current.GetProperty("items")[1].GetProperty("id").GetGuid(),
            Assert.Single(currentPage.GetProperty("items").EnumerateArray()).GetProperty("id").GetGuid());
        var empty = await SendAsync(app, owner, HttpMethod.Get,
            account + "/history?currentOnly=true&kind=sshKeyPair", HttpStatusCode.OK);
        Assert.Equal(0, empty.GetProperty("totalCount").GetInt32());
        Assert.Empty(empty.GetProperty("items").EnumerateArray());
        await AssertErrorAsync(app, other, HttpMethod.Get, account + "/history?currentOnly=true",
            HttpStatusCode.NotFound, "VAULT_ACCOUNT_NOT_FOUND");
        Assert.Equal(3, current.GetProperty("totalCount").GetInt32());
        Assert.All(current.GetProperty("items").EnumerateArray(), item =>
            Assert.True(item.GetProperty("isCurrent").GetBoolean()));
        Assert.False(history.Single(item => HasKind(item, "password") && item.GetProperty("revision").GetInt64() == 1)
            .GetProperty("isCurrent").GetBoolean());
        await AssertErrorAsync(app, owner, HttpMethod.Delete, PurgePath(account, removed),
            HttpStatusCode.Conflict, "VAULT_CREDENTIAL_IN_USE");

        Assert.Equal(2L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_write_receipts"));
        Assert.Equal(5L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_credential_versions WHERE payload IS NOT NULL"));
        Assert.Equal(0L, await database.ScalarAsync("""
            SELECT count(*) FROM vault_credential_versions
            WHERE position(convert_to('test-external', 'UTF8') in payload) > 0
               OR position(convert_to('private-identity', 'UTF8') in payload) > 0
               OR position(convert_to('GEZDGNBV', 'UTF8') in payload) > 0
            """));

        var oldPasswordVersion = history.Single(item => HasKind(item, "password") &&
            item.GetProperty("revision").GetInt64() == 1);
        await SendAsync(app, owner, HttpMethod.Delete, PurgePath(account, oldPasswordVersion),
            HttpStatusCode.OK, key: "purge-old");
        await SendAsync(app, owner, HttpMethod.Delete, PurgePath(account, oldPasswordVersion),
            HttpStatusCode.OK, key: "purge-old");
        await AssertErrorAsync(app, owner, HttpMethod.Post, oldVersion, HttpStatusCode.NotFound, "VAULT_CREDENTIAL_NOT_FOUND");
        Assert.Equal(1L, await database.ScalarAsync(
            "SELECT COUNT(*) FROM audit_logs WHERE action = 'VAULT_HISTORY_PURGED'"));

        var redisConnection = Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379";
        using var redis = await ConnectionMultiplexer.ConnectAsync(redisConnection);
        var redisServer = redis.GetServer(redis.GetEndPoints().Single());
        var redisDatabase = redis.GetDatabase();
        await using (var grants = redisServer.KeysAsync(pattern: prefix + "vault-unlock:*").GetAsyncEnumerator())
        {
            Assert.True(await grants.MoveNextAsync());
            Assert.True(await redisDatabase.KeyExpireAsync(grants.Current, TimeSpan.Zero));
        }

        await AssertErrorAsync(app, owner, HttpMethod.Post, latestPath, HttpStatusCode.Forbidden, "VAULT_LOCKED");
        await UnlockAsync(app, owner);

        using (var request = new HttpRequestMessage(HttpMethod.Post, latestPath))
        {
            request.Headers.Add("Cookie", owner);
            using var rejected = await app.Client.SendAsync(request);
            Assert.Equal(HttpStatusCode.Forbidden, rejected.StatusCode);
            Assert.True(rejected.Headers.CacheControl?.NoStore);
            Assert.Contains("INVALID_ORIGIN", await rejected.Content.ReadAsStringAsync());
        }

        for (var attempt = 0; attempt < 2; attempt++)
        {
            await AssertErrorAsync(app, owner, HttpMethod.Post, "/api/v1/accounts/unlock",
                HttpStatusCode.Forbidden, "VAULT_UNLOCK_FAILED", new { password = "wrong" });
        }

        using (var limited = await SendRawAsync(app, secondSession, HttpMethod.Post, "/api/v1/accounts/unlock",
                   new { password = UserPassword }))
        {
            Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
            Assert.Equal(TimeSpan.FromMinutes(1), limited.Headers.RetryAfter?.Delta);
        }
        using (var limited = await SendRawAsync(app, secondSession, HttpMethod.Delete, account,
                   new { expectedRevision = 4, currentPassword = UserPassword }))
        {
            Assert.Equal(HttpStatusCode.TooManyRequests, limited.StatusCode);
            Assert.Equal(TimeSpan.FromMinutes(1), limited.Headers.RetryAfter?.Delta);
        }

        await SendAsync(app, owner, HttpMethod.Post, "/api/v1/auth/logout", HttpStatusCode.OK);
        await AssertErrorAsync(app, owner, HttpMethod.Post, latestPath, HttpStatusCode.Unauthorized,
            "AUTHENTICATION_REQUIRED");

        await UnlockAsync(app, other);
        await AssertErrorAsync(app, other, HttpMethod.Post, latestPath, HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND");
        await AssertErrorAsync(app, other, HttpMethod.Post, account + "/totp/code", HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND");
        await AssertErrorAsync(app, other, HttpMethod.Delete, PurgePath(account, removed), HttpStatusCode.NotFound,
            "VAULT_ACCOUNT_NOT_FOUND", key: "foreign-purge");

        await foreach (var key in redisServer.KeysAsync(pattern: prefix + "*"))
        {
            Assert.DoesNotContain("idem:", key.ToString());
            RedisValue[] values = await redisDatabase.KeyTypeAsync(key) == RedisType.SortedSet
                ? await redisDatabase.SortedSetRangeByRankAsync(key)
                : [await redisDatabase.StringGetAsync(key)];
            Assert.All(values, value =>
            {
                Assert.DoesNotContain(NewPassword, value.ToString());
                Assert.DoesNotContain(SecondSeed, value.ToString());
            });
        }

        Assert.DoesNotContain(NewPassword, app.Output);
        Assert.DoesNotContain(FirstSeed, app.Output);
        Assert.DoesNotContain(LoginName, app.Output);
    }

    [PostgresFact]
    public async Task VaultSchemaMigrationPreservesCredentialsAndConcurrentWriteReceipts()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, _) = Settings();
        string account;
        string oldVersion;
        string owner;
        var create = new
        {
            provider = "custom-platform", displayName = "First", loginName = "external-login", password = OldPassword,
            totp = new { secret = FirstSeed }
        };
        await using (var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings))
        {
            await app.WaitUntilListeningAsync();
            await AddUserAsync(database, "owner@example.test");
            owner = await LoginAsync(app, "owner@example.test");
            await AssertErrorAsync(app, owner, HttpMethod.Post, "/api/v1/accounts", HttpStatusCode.BadRequest,
                "INVALID_REQUEST", new { provider = "bad code", displayName = "", loginName = "", totp = new { secret = "x" } });

            using var duplicateRequest = new HttpRequestMessage(HttpMethod.Post, "/api/v1/accounts");
            duplicateRequest.Headers.Add("Cookie", owner);
            duplicateRequest.Headers.Add("Origin", app.Client.BaseAddress!.GetLeftPart(UriPartial.Authority));
            duplicateRequest.Headers.Add("Idempotency-Key", "ambiguous");
            duplicateRequest.Content = new StringContent(
                """{"provider":"github","loginName":"test","displayName":"one","DisplayName":"two"}""",
                System.Text.Encoding.UTF8, "application/json");
            using var duplicate = await app.Client.SendAsync(duplicateRequest);
            Assert.Equal(HttpStatusCode.BadRequest, duplicate.StatusCode);

            var results = await Task.WhenAll(Enumerable.Range(0, 2).Select(_ =>
                SendAsync(app, owner, HttpMethod.Post, "/api/v1/accounts", HttpStatusCode.Created, create, "same-key")));
            var id = results[0].GetProperty("id").GetGuid();
            Assert.Equal(id, results[1].GetProperty("id").GetGuid());
            account = $"/api/v1/accounts/{id}";
            var original = await HistoryAsync(app, owner, account);
            oldVersion = VersionPath(account, original.Single(item => HasKind(item, "password")));

            var updates = await Task.WhenAll(
                SendRawAsync(app, owner, HttpMethod.Patch, account, new { expectedRevision = 1, loginName = "new-a" }),
                SendRawAsync(app, owner, HttpMethod.Patch, account, new { expectedRevision = 1, loginName = "new-b" }));
            try
            {
                Assert.Single(updates, response => response.StatusCode == HttpStatusCode.OK);
                var conflict = Assert.Single(updates, response => response.StatusCode == HttpStatusCode.Conflict);
                Assert.Contains("CONCURRENCY_CONFLICT", await conflict.Content.ReadAsStringAsync());
            }
            finally
            {
                foreach (var response in updates)
                {
                    response.Dispose();
                }
            }

            Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_accounts"));
            Assert.Equal(1L, await database.ScalarAsync(
                "SELECT COUNT(*) FROM audit_logs WHERE action = 'VAULT_ACCOUNT_UPDATED'"));
            Assert.Equal(4, (await HistoryAsync(app, owner, account)).Length);

            await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK,
                new { expectedRevision = 2, password = new { value = (string?)null } });
        }

        // Put the populated vault back on the old schema, then exercise the real startup upgrade.
        await using (var services = PersistenceTestServices.Create(settings: new Dictionary<string, string?>
        {
            ["ConnectionStrings:Postgres"] = database.ConnectionString
        }))
        await using (var scope = services.CreateAsyncScope())
        {
            var context = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
            await context.Database.MigrateAsync("20261204124325_AddProfileLoginHistory");
        }

        await database.ScalarAsync("UPDATE vault_credential_versions SET key_id = 'legacy-v1' WHERE key_id IS NOT NULL");
        await database.ScalarAsync("UPDATE vault_write_receipts SET key_id = 'legacy-v1'");
        Assert.Equal(1L, await database.ScalarAsync(
            "SELECT COUNT(*) FROM vault_credential_versions WHERE change = 'Removed' AND key_id IS NULL"));
        await using var restarted = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await restarted.WaitUntilListeningAsync();
        Assert.Equal(0L, await database.ScalarAsync("""
            SELECT COUNT(*) FROM information_schema.columns
            WHERE table_schema = 'public' AND column_name = 'key_id'
                AND table_name IN ('vault_credential_versions', 'vault_write_receipts')
            """));
        var invalidPayload = await Assert.ThrowsAsync<PostgresException>(() => database.ScalarAsync(
            "UPDATE vault_credential_versions SET payload = NULL WHERE change = 'Added'"));
        Assert.Equal("ck_vault_credential_versions_payload", invalidPayload.ConstraintName);
        Assert.Equal(1L, await database.ScalarAsync(
            "SELECT COUNT(*) FROM vault_credential_versions WHERE change = 'Removed' AND payload IS NULL"));
        var replay = await SendAsync(restarted, owner, HttpMethod.Post, "/api/v1/accounts", HttpStatusCode.Created,
            create, "same-key");
        Assert.Equal(account, $"/api/v1/accounts/{replay.GetProperty("id").GetGuid()}");
        var migrated = await SendAsync(restarted, owner, HttpMethod.Get, account, HttpStatusCode.OK);
        Assert.Equal("website", migrated.GetProperty("kind").GetString());
        Assert.Equal(create.provider, migrated.GetProperty("provider").GetString());
        Assert.False(migrated.TryGetProperty("note", out _));
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_accounts"));
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_write_receipts"));
        await AssertErrorAsync(restarted, owner, HttpMethod.Post, "/api/v1/accounts", HttpStatusCode.Conflict,
            "IDEMPOTENCY_KEY_REUSED",
            new { create.provider, create.displayName, create.loginName, create.totp, password = NewPassword },
            "same-key");

        await SendAsync(restarted, owner, HttpMethod.Patch, account + "?tag=a%26mode%3Db", HttpStatusCode.OK,
            new { expectedRevision = 3, password = new { value = NewPassword } }, "update-key");
        await AssertErrorAsync(restarted, owner, HttpMethod.Patch, account + "?tag=a&mode=b", HttpStatusCode.Conflict,
            "IDEMPOTENCY_KEY_REUSED", new { expectedRevision = 3, password = new { value = NewPassword } }, "update-key");
        await AssertErrorAsync(restarted, owner, HttpMethod.Patch, $"/api/v1/accounts/{Guid.NewGuid()}?tag=a%26mode%3Db",
            HttpStatusCode.Conflict, "IDEMPOTENCY_KEY_REUSED",
            new { expectedRevision = 3, password = new { value = NewPassword } }, "update-key");

        await UnlockAsync(restarted, owner);
        var latest = (await HistoryAsync(restarted, owner, account)).Single(item => item.GetProperty("revision").GetInt64() == 4);
        Assert.Equal(OldPassword, (await SendAsync(restarted, owner, HttpMethod.Post, oldVersion, HttpStatusCode.OK))
            .GetProperty("value").GetString());
        var code = await SendAsync(restarted, owner, HttpMethod.Post, account + "/totp/code", HttpStatusCode.OK);
        AssertTotpCode(code, "12345678901234567890", HashAlgorithmName.SHA1, 6, 30);
        Assert.Equal(NewPassword, (await SendAsync(restarted, owner, HttpMethod.Post, VersionPath(account, latest),
            HttpStatusCode.OK)).GetProperty("value").GetString());
    }

    [PostgresFact]
    public async Task KeyedWritesReplayAcrossBodyFramingAndRejectOversizedBodies()
    {
        const int limit = 64 * 1024;
        await using var database = await TestDatabase.CreateAsync();
        var (settings, _) = Settings();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        var owner = await LoginAsync(app, "owner@example.test");

        const string json = """{"provider":"github","displayName":"Fixture","loginName":"external","password":"test"}""";
        const string reordered = """{"password":"test","loginName":"external","displayName":"Fixture","provider":"github"}""";
        var id = (await SubmitAsync(json.PadRight(limit), false, "boundary", HttpStatusCode.Created, "?tag=a&tag=b"))
            .GetProperty("data").GetProperty("id").GetGuid();
        var replay = await SubmitAsync(reordered, true, "boundary", HttpStatusCode.Created, "?tag=b&tag=a");
        Assert.Equal(id, replay.GetProperty("data").GetProperty("id").GetGuid());

        foreach (var chunked in new[] { false, true })
        {
            var rejected = await SubmitAsync(json.PadRight(limit + 1), chunked, "oversized",
                HttpStatusCode.RequestEntityTooLarge);
            Assert.Equal("INVALID_REQUEST", rejected.GetProperty("code").GetString());
        }

        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_write_receipts"));
        await SubmitAsync(json, true, "oversized", HttpStatusCode.Created);
        Assert.Equal(2L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_accounts"));

        async Task<JsonElement> SubmitAsync(string body, bool chunked, string key, HttpStatusCode expected,
            string query = "")
        {
            using var request = new HttpRequestMessage(HttpMethod.Post, "/api/v1/accounts" + query);
            request.Headers.Add("Cookie", owner);
            request.Headers.Add("Origin", app.Client.BaseAddress!.GetLeftPart(UriPartial.Authority));
            request.Headers.Add("Idempotency-Key", key);
            request.Headers.TransferEncodingChunked = chunked;
            request.Content = new StringContent(body, System.Text.Encoding.UTF8, "application/json");
            using var response = await app.Client.SendAsync(request);
            var envelope = await response.Content.ReadFromJsonAsync<JsonElement>();
            Assert.True(expected == response.StatusCode, $"Expected {expected}, received {response.StatusCode} {envelope}");
            Assert.True(response.Headers.CacheControl?.NoStore);
            return envelope;
        }
    }

    [PostgresFact]
    public async Task AuditFailureRollsBackCredentialUpdateAndDeletions()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, _) = Settings();
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        var owner = await LoginAsync(app, "owner@example.test");
        var created = await SendAsync(app, owner, HttpMethod.Post, "/api/v1/accounts", HttpStatusCode.Created,
            new { provider = "github", displayName = "Fixture", loginName = LoginName, password = OldPassword });
        var account = $"/api/v1/accounts/{created.GetProperty("id").GetGuid()}";
        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK,
            new { expectedRevision = 1, password = new { value = NewPassword } });
        await UnlockAsync(app, owner);
        var original = (await HistoryAsync(app, owner, account)).Single(item => HasKind(item, "password") &&
            item.GetProperty("revision").GetInt64() == 1);
        var purge = PurgePath(account, original);
        var update = new { expectedRevision = 2, loginName = "retry@example.test", password = new { value = "new-version" } };

        await database.ScalarAsync("""
            ALTER TABLE audit_logs ADD CONSTRAINT ck_test_audit_failure
            CHECK (action NOT IN ('VAULT_ACCOUNT_UPDATED', 'VAULT_HISTORY_PURGED', 'VAULT_ACCOUNT_DELETED')) NOT VALID
            """);

        await AssertErrorAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.InternalServerError,
            "INTERNAL_ERROR", update, "update-once");
        await AssertErrorAsync(app, owner, HttpMethod.Delete, purge, HttpStatusCode.InternalServerError,
            "INTERNAL_ERROR", key: "purge-once");
        await AssertErrorAsync(app, owner, HttpMethod.Delete, account, HttpStatusCode.InternalServerError,
            "INTERNAL_ERROR", new { expectedRevision = 2, currentPassword = UserPassword });

        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_write_receipts"));
        Assert.Equal(3, (await HistoryAsync(app, owner, account)).Length);
        Assert.Equal(2, (await SendAsync(app, owner, HttpMethod.Get, account, HttpStatusCode.OK))
            .GetProperty("revision").GetInt64());
        Assert.Equal(OldPassword, (await SendAsync(app, owner, HttpMethod.Post, VersionPath(account, original),
            HttpStatusCode.OK)).GetProperty("value").GetString());

        await database.ScalarAsync("ALTER TABLE audit_logs DROP CONSTRAINT ck_test_audit_failure");
        await SendAsync(app, owner, HttpMethod.Patch, account, HttpStatusCode.OK, update, "update-once");
        await SendAsync(app, owner, HttpMethod.Delete, purge, HttpStatusCode.OK, key: "purge-once");

        Assert.Equal(2L, await database.ScalarAsync("SELECT COUNT(*) FROM vault_write_receipts"));
        Assert.Equal(4, (await HistoryAsync(app, owner, account)).Length);
        await AssertErrorAsync(app, owner, HttpMethod.Post, VersionPath(account, original), HttpStatusCode.NotFound,
            "VAULT_CREDENTIAL_NOT_FOUND");
    }

    [PostgresFact]
    public async Task VaultRequiresOneValidKeyAndInvalidKeyConfigurationPreventsStartup()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using (var app = new ApplicationProcess(database.ConnectionString))
        {
            await app.WaitUntilListeningAsync();
            await AddUserAsync(database, "owner@example.test");
            var owner = await LoginAsync(app, "owner@example.test");
            await AssertErrorAsync(app, owner, HttpMethod.Get, "/api/v1/accounts",
                HttpStatusCode.ServiceUnavailable, "VAULT_UNAVAILABLE");
        }

        var (settings, _) = Settings();
        foreach (var key in new[] { "not-base64", Convert.ToBase64String(new byte[31]) })
        {
            settings["Vault__Key"] = key;
            await using var invalid = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
            Assert.NotEqual(0, await invalid.WaitForExitAsync());
            Assert.False(invalid.HasStartedListening);
            Assert.Contains("Vault:Key must contain 32 bytes encoded as Base64.", invalid.Output);
        }
    }

    [PostgresFact]
    public async Task CookieAuthenticationRefreshesRedisTtlAndConcurrentReadsCannotRestoreLoggedOutSession()
    {
        await using var database = await TestDatabase.CreateAsync();
        var (settings, prefix) = Settings();
        settings["Auth__SessionIdleTimeoutHours"] = "2";
        await using var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await app.WaitUntilListeningAsync();
        await AddUserAsync(database, "owner@example.test");
        var owner = await LoginAsync(app, "owner@example.test");

        var redisConnection = Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379";
        using var redis = await ConnectionMultiplexer.ConnectAsync(redisConnection);
        var cache = redis.GetDatabase();
        var key = prefix + "session:" + owner.Split('=', 2)[1];
        var original = JsonNode.Parse((await cache.StringGetAsync(key)).ToString())!.AsObject();
        var previousActivity = DateTimeOffset.UtcNow.AddMinutes(-1).ToUnixTimeMilliseconds();
        original["lastActiveAtUnixMs"] = previousActivity;
        await cache.StringSetAsync(key, original.ToJsonString(), TimeSpan.FromMinutes(1));

        await SendAsync(app, owner, HttpMethod.Get, "/api/v1/accounts", HttpStatusCode.OK);
        var renewed = await cache.KeyTimeToLiveAsync(key);
        Assert.NotNull(renewed);
        Assert.InRange(renewed.Value, TimeSpan.FromMinutes(115), TimeSpan.FromHours(2));
        var refreshed = JsonNode.Parse((await cache.StringGetAsync(key)).ToString())!.AsObject();
        Assert.True(refreshed["lastActiveAtUnixMs"]!.GetValue<long>() > previousActivity);
        original.Remove("lastActiveAtUnixMs");
        refreshed.Remove("lastActiveAtUnixMs");
        Assert.True(JsonNode.DeepEquals(original, refreshed), "Renewal must preserve other stored session fields.");

        var requests = Enumerable.Range(0, 8)
            .Select(_ => SendRawAsync(app, owner, HttpMethod.Get, "/api/v1/accounts")).ToArray();
        await SendAsync(app, owner, HttpMethod.Post, "/api/v1/auth/logout", HttpStatusCode.OK);
        foreach (var response in await Task.WhenAll(requests))
        {
            using (response)
            {
                Assert.Contains(response.StatusCode, new[] { HttpStatusCode.OK, HttpStatusCode.Unauthorized });
            }
        }

        Assert.False(await cache.KeyExistsAsync(key));
        await AssertErrorAsync(app, owner, HttpMethod.Get, "/api/v1/accounts", HttpStatusCode.Unauthorized,
            "AUTHENTICATION_REQUIRED");

        var expiring = await LoginAsync(app, "owner@example.test");
        var expiringKey = prefix + "session:" + expiring.Split('=', 2)[1];
        Assert.True(await cache.KeyExpireAsync(expiringKey, TimeSpan.Zero));
        await AssertErrorAsync(app, expiring, HttpMethod.Get, "/api/v1/accounts", HttpStatusCode.Unauthorized,
            "AUTHENTICATION_REQUIRED");
        Assert.False(await cache.KeyExistsAsync(expiringKey));
    }

    [Fact]
    public async Task SlidingRenewalCannotRestoreARemovedSession()
    {
        var sessions = new RedisSessionStore(new InMemoryCacheRepository(), TimeProvider.System);
        var ttl = TimeSpan.FromMinutes(1);
        var sessionId = await sessions.CreateAsync(new AuthSession(Guid.NewGuid(), "test@example.test",
            "PlatformAdmin", DateTimeOffset.UtcNow), ttl);
        Assert.NotNull(await sessions.GetAndRefreshAsync(sessionId, ttl));
        Assert.True(await sessions.RemoveAsync(sessionId));
        Assert.Null(await sessions.GetAndRefreshAsync(sessionId, ttl));
    }

    private static (Dictionary<string, string> Settings, string Prefix) Settings()
    {
        var prefix = $"vault-test:{Guid.NewGuid():N}:";
        return (new Dictionary<string, string>
        {
            ["Redis__KeyPrefix"] = prefix,
            ["Vault__Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
        }, prefix);
    }

    private static async Task AddUserAsync(TestDatabase database, string email)
    {
        await using var connection = new NpgsqlConnection(database.ConnectionString);
        await connection.OpenAsync();
        await using var command = new NpgsqlCommand("""
            INSERT INTO users (id, email, display_name, password_hash, role, created_at, updated_at)
            VALUES (@id, @email, 'Vault tester', @hash, 'PlatformAdmin', now(), now())
            """, connection);
        command.Parameters.AddWithValue("id", Guid.NewGuid());
        command.Parameters.AddWithValue("email", email);
        command.Parameters.AddWithValue("hash", PasswordHasher.Hash(UserPassword));
        await command.ExecuteNonQueryAsync();
    }

    private static (SshKeyPair Pair, string Fingerprint) CreateSshKeyFixture()
    {
        using var rsa = RSA.Create(2048);
        using var data = new MemoryStream();
        var publicKey = rsa.ExportParameters(false);
        WriteField("ssh-rsa"u8);
        WriteMpint(publicKey.Exponent!);
        WriteMpint(publicKey.Modulus!);
        var blob = data.ToArray();
        return (new($"ssh-rsa {Convert.ToBase64String(blob)} integration-test\n",
                rsa.ExportRSAPrivateKeyPem() + "\n"),
            "SHA256:" + Convert.ToBase64String(SHA256.HashData(blob)).TrimEnd('='));

        void WriteField(ReadOnlySpan<byte> field)
        {
            Span<byte> length = stackalloc byte[sizeof(uint)];
            BinaryPrimitives.WriteUInt32BigEndian(length, (uint)field.Length);
            data.Write(length);
            data.Write(field);
        }

        void WriteMpint(byte[] number)
        {
            if ((number[0] & 0x80) != 0)
            {
                WriteField([0, .. number]);
            }
            else
            {
                WriteField(number);
            }
        }
    }

    private static async Task<string> LoginAsync(ApplicationProcess app, string email)
    {
        using var response = await SendRawAsync(app, null, HttpMethod.Post, "/api/v1/auth/login",
            new { email, password = UserPassword });
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return response.Headers.GetValues("Set-Cookie").Single().Split(';', 2)[0];
    }

    private static Task<JsonElement> UnlockAsync(ApplicationProcess app, string cookie) =>
        SendAsync(app, cookie, HttpMethod.Post, "/api/v1/accounts/unlock", HttpStatusCode.OK,
            new { password = UserPassword });

    private static async Task<JsonElement[]> HistoryAsync(ApplicationProcess app, string cookie, string account) =>
        (await SendAsync(app, cookie, HttpMethod.Get, account + "/history", HttpStatusCode.OK))
            .GetProperty("items").EnumerateArray().ToArray();

    private static bool HasKind(JsonElement entry, string kind) => entry.GetProperty("kind").GetString() == kind;

    private static string VersionPath(string account, JsonElement entry) =>
        $"{account}/credentials/{entry.GetProperty("id").GetGuid()}/reveal";

    private static string PurgePath(string account, JsonElement entry) =>
        $"{account}/history/{entry.GetProperty("id").GetGuid()}";

    private static async Task<JsonElement> SendAsync(ApplicationProcess app, string cookie, HttpMethod method,
        string path, HttpStatusCode status, object? body = null, string? key = null)
    {
        using var response = await SendRawAsync(app, cookie, method, path, body, key);
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(status == response.StatusCode, $"{method} {path}: {response.StatusCode} {json}");
        if (path.StartsWith("/api/v1/accounts", StringComparison.Ordinal))
        {
            Assert.True(response.Headers.CacheControl?.NoStore);
        }

        Assert.True(json.GetProperty("succeed").GetBoolean());
        return json.TryGetProperty("data", out var data) ? data : default;
    }

    private static async Task AssertErrorAsync(ApplicationProcess app, string? cookie, HttpMethod method, string path,
        HttpStatusCode status, string code, object? body = null, string? key = null)
    {
        using var response = await SendRawAsync(app, cookie, method, path, body, key);
        var json = await response.Content.ReadFromJsonAsync<JsonElement>();
        Assert.True(status == response.StatusCode, $"{method} {path}: {response.StatusCode} {json}");
        Assert.True(response.Headers.CacheControl?.NoStore);
        Assert.Equal(code, json.GetProperty("code").GetString());
    }

    private static async Task<HttpResponseMessage> SendRawAsync(ApplicationProcess app, string? cookie, HttpMethod method,
        string path, object? body = null, string? key = null)
    {
        using var request = new HttpRequestMessage(method, path);
        request.Headers.Add("Origin", app.Client.BaseAddress!.GetLeftPart(UriPartial.Authority));
        if (cookie is not null)
        {
            request.Headers.Add("Cookie", cookie);
        }

        if (key is not null)
        {
            request.Headers.Add("Idempotency-Key", key);
        }

        if (body is not null)
        {
            request.Content = JsonContent.Create(body);
        }

        return await app.Client.SendAsync(request);
    }

    private static void AssertTotpCode(JsonElement result, string secret, HashAlgorithmName algorithm,
        int digits, int period)
    {
        Assert.Equal(period, result.GetProperty("periodSeconds").GetInt32());
        var expires = result.GetProperty("expiresAt").GetDateTimeOffset();
        Assert.Equal(0, expires.ToUnixTimeSeconds() % period);
        Assert.InRange(expires, DateTimeOffset.UtcNow.AddSeconds(-2), DateTimeOffset.UtcNow.AddSeconds(period + 2));
        var counter = new byte[8];
        BinaryPrimitives.WriteInt64BigEndian(counter, expires.ToUnixTimeSeconds() / period - 1);
        using var hash = IncrementalHash.CreateHMAC(algorithm, System.Text.Encoding.ASCII.GetBytes(secret));
        hash.AppendData(counter);
        var hmac = hash.GetHashAndReset();
        var dynamicOffset = hmac[^1] & 15;
        var value = BinaryPrimitives.ReadUInt32BigEndian(hmac.AsSpan(dynamicOffset)) & 0x7fff_ffff;
        var expected = (value % (digits == 6 ? 1_000_000 : 100_000_000)).ToString($"D{digits}");
        Assert.Equal(expected, result.GetProperty("code").GetString());
    }
}
