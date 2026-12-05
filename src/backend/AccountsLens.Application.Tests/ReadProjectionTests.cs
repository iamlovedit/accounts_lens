using System.Data.Common;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Application.Services;
using AccountsLens.Application.Tests.Support;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.DependencyInjection;

namespace AccountsLens.Application.Tests;

public class ReadProjectionTests
{
    [PostgresFact]
    public async Task IdentityStatusAssertionsAndCurrentVersionsUseOneNarrowQueryEach()
    {
        await using var database = await TestDatabase.CreateAsync();
        var commands = new ReadCommands();
        var owner = Guid.NewGuid();
        await using var services = PersistenceTestServices.Create(settings: new Dictionary<string, string?>
        {
            ["ConnectionStrings:Postgres"] = database.ConnectionString
        }, configureServices: collection =>
        {
            collection.AddDbContext<AccountsLensDbContext>(options => options.AddInterceptors(commands));
            collection.AddApplicationServices();
            collection.AddSingleton<ICurrentUser>(new CurrentUser(owner));
            collection.AddSingleton<ICacheRepository, InMemoryCacheRepository>();
            collection.AddSingleton<ISessionStore, RedisSessionStore>();
        });
        await using var scope = services.CreateAsyncScope();
        var provider = scope.ServiceProvider;
        var db = provider.GetRequiredService<AccountsLensDbContext>();
        await db.Database.EnsureCreatedAsync();
        var accountId = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        db.Add(new UserEntity { Id = owner, Email = "owner@example.test", CreatedAt = now, UpdatedAt = now });
        db.Add(new VaultAccount
        {
            Id = accountId, OwnerId = owner, DisplayName = "Test", Provider = "test", MaskedLoginName = "***",
            Revision = 1, CreatedAt = now, UpdatedAt = now
        });
        byte[] credentialId = [1, 2, 3];
        db.Add(new Passkey
        {
            UserId = owner, Name = "Test", CredentialId = credentialId, PublicKey = [4], CreatedAt = now
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        commands.Sql.Clear();

        var identity = await provider.GetRequiredService<IAuthService>().GetCurrentUserAsync();
        Assert.Equal(owner, identity!.Id);
        commands.AssertSingleProjection();

        var status = await provider.GetRequiredService<LoginTotpService>().StatusAsync(default);
        Assert.False(status.Enabled);
        commands.AssertSingleProjection();

        var keys = new PasskeyRepository(db);
        var login = await keys.FindAssertionAsync(credentialId, null, default);
        Assert.Equal(identity, login!.Identity);
        commands.AssertSingleProjection();
        var unlock = await keys.FindAssertionAsync(credentialId, owner, default);
        Assert.NotNull(unlock);
        Assert.Null(unlock.Identity);
        Assert.DoesNotContain("users", commands.AssertSingleProjection());
        Assert.Empty(db.ChangeTracker.Entries<UserEntity>());
        Assert.Single(db.ChangeTracker.Entries<Passkey>());

        var history = await new VaultRepository(db).FindHistoryAsync(owner, accountId, 1, 20, true, null, default);
        Assert.Empty(history!.Items);
        Assert.DoesNotContain("payload", commands.AssertSingleProjection());
    }

    private sealed record CurrentUser(Guid? UserId) : ICurrentUser
    {
        public string? Email => null;
        public string? SessionId => null;
        public string Role => "Unknown";
    }

    private sealed class ReadCommands : DbCommandInterceptor
    {
        public List<string> Sql { get; } = [];

        public override ValueTask<InterceptionResult<DbDataReader>> ReaderExecutingAsync(DbCommand command,
            CommandEventData eventData, InterceptionResult<DbDataReader> result, CancellationToken cancellationToken = default)
        {
            Sql.Add(command.CommandText);
            return ValueTask.FromResult(result);
        }

        public string AssertSingleProjection()
        {
            var sql = Assert.Single(Sql);
            Sql.Clear();
            Assert.DoesNotContain("password_hash", sql);
            Assert.DoesNotContain("login_totp_ciphertext", sql);
            return sql;
        }
    }
}
