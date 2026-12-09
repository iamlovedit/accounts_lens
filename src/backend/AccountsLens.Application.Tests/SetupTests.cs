using System.Net;
using System.Net.Http.Json;
using System.Security.Cryptography;
using AccountsLens.Application.Setup;
using AccountsLens.Application.Tests.Support;
using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.Configuration;

namespace AccountsLens.Application.Tests;

public sealed class SetupTests : IDisposable
{
    private readonly string directory = Directory.CreateTempSubdirectory().FullName;
    public void Dispose() => Directory.Delete(directory, true);

    [Fact]
    public void InstallationIsAuthenticatedAndCannotBeReopened()
    {
        var store = new SetupStore(directory);
        using var lease = store.Lock();
        var token = store.Prepare();
        Assert.Equal(token, store.Prepare());
        Assert.Throws<IOException>(() => store.Lock());
        var id = Guid.NewGuid();
        store.Stage(new Installation(id, new() { ["secret"] = "private-value" }));
        Assert.Equal(id, store.Read(true).AdminId);
        store.Finish();
        Assert.False(File.Exists(Path.Combine(directory, "setup.token")));
        Assert.Throws<InvalidOperationException>(() => store.Prepare());
        var path = Path.Combine(directory, "installation.enc");
        Assert.Equal("private-value", new SetupStore(directory).Read().Settings["secret"]);
        Assert.DoesNotContain("private-value", File.ReadAllText(path));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(path));
        var bytes = File.ReadAllBytes(path);
        bytes[^1] ^= 1;
        File.WriteAllBytes(path, bytes);
        Assert.Throws<AuthenticationTagMismatchException>(() => store.Read());
    }

    [Fact]
    public void SetupValidatesPasswordsAndGeneratesIndependentKeys()
    {
        var request = new SetupRequest
        {
            PgHost = "postgres", PgPort = 5432, Database = "lens", PgUser = "postgres", PgPassword = "a;b",
            RedisHost = "redis", RedisPort = 6379, RedisPassword = "example",
            Email = "a@example.test", Password = "example-password", Confirm = "different"
        };
        Assert.Throws<SetupError>(() => request.AdminEmail());
        var settings = request.Settings();
        Assert.NotEqual(settings["Vault:Key"], settings["Transport:WrappingKey"]);
        Assert.Equal("a;b", new Npgsql.NpgsqlConnectionStringBuilder(settings["ConnectionStrings:Postgres"]).Password);
        Assert.Equal("example", StackExchange.Redis.ConfigurationOptions.Parse(settings["ConnectionStrings:Redis"]!).Password);
        Assert.Throws<SetupError>(() => new SetupRequest { Origin = "http://example.org" }.Settings());
    }

    [PostgresFact]
    public async Task ExistingConfigurationCreatesOneAdministratorAndRecoversCommitBoundary()
    {
        await using var database = await TestDatabase.CreateAsync();
        var settings = new Dictionary<string, string>
        {
            ["Setup__Directory"] = directory, ["Setup__UseExisting"] = "true",
            ["Vault__Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32))
        };
        await using (var app = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings))
        {
            await app.WaitUntilListeningAsync();
            var client = app.RawClient;
            Assert.Equal(HttpStatusCode.ServiceUnavailable, (await client.GetAsync("/health/ready")).StatusCode);
            Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync("/setup/verify", new {})).StatusCode);
            var token = File.ReadAllText(Path.Combine(directory, "setup.token")).Trim();
            client.DefaultRequestHeaders.Add("X-Setup-Token", token);
            client.DefaultRequestHeaders.Add("Sec-Fetch-Site", "cross-site");
            Assert.Equal(HttpStatusCode.Forbidden, (await client.PostAsJsonAsync("/setup/verify", new {})).StatusCode);
            client.DefaultRequestHeaders.Remove("Sec-Fetch-Site");
            Assert.True((await client.PostAsJsonAsync("/setup/verify", new {})).IsSuccessStatusCode);
            var password = Guid.NewGuid().ToString();
            var responses = await Task.WhenAll(Enumerable.Range(0, 2).Select(i => client.PostAsJsonAsync("/setup/install",
                new { email = $"Admin{i}@example.test", password, confirm = password })));
            Assert.Single(responses, r => r.IsSuccessStatusCode);
            Assert.Single(responses, r => r.StatusCode == HttpStatusCode.Conflict);
            Assert.DoesNotContain(token, app.Output);
            Assert.DoesNotContain(password, app.Output);
        }
        Assert.Equal(1L, await database.ScalarAsync("SELECT count(*) FROM users WHERE role = 'PlatformAdmin'"));
        Assert.Equal(1L, await database.ScalarAsync("SELECT count(*) FROM audit_logs WHERE action = 'USER_CREATED'"));
        await Assert.ThrowsAsync<SetupError>(() => SetupDatabase.CheckPostgres(database.ConnectionString, default));
        File.Move(Path.Combine(directory, "installation.enc"), Path.Combine(directory, "installation.pending"));
        await using var restarted = new ApplicationProcess(database.ConnectionString, environmentOverrides: settings);
        await restarted.WaitUntilListeningAsync();
        Assert.True(new SetupStore(directory).Installed);
        Assert.Equal(HttpStatusCode.OK, (await restarted.RawClient.GetAsync("/health/ready")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await restarted.RawClient.PostAsJsonAsync("/setup/install", new {})).StatusCode);
    }

    [PostgresFact]
    public async Task RecoveryDiscardsUncommittedSettingsOnlyAfterCheckingDatabase()
    {
        await using var database = await TestDatabase.CreateAsync();
        await database.ScalarAsync("CREATE TABLE users (id uuid PRIMARY KEY)");
        var store = new SetupStore(directory);
        store.Prepare();
        var id = Guid.NewGuid();
        store.Stage(new Installation(id, new()));
        var builder = WebApplication.CreateBuilder();
        builder.Configuration["ConnectionStrings:Postgres"] = database.ConnectionString;
        await new SetupDatabase(builder.Environment, store).Recover(builder.Configuration, id);
        Assert.False(store.HasPending);
        Assert.False(store.Installed);
    }
}
