using System.Data.Common;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Application.Services;
using AccountsLens.Application.Tests.Support;
using AccountsLens.Contracts.Vault;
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

    [PostgresFact]
    public async Task VaultPagesPreserveTotalsOwnershipAndCurrentFlagsWithoutReadingCiphertext()
    {
        await using var database = await TestDatabase.CreateAsync();
        var commands = new ReadCommands();
        await using var services = PersistenceTestServices.Create(settings: new Dictionary<string, string?>
        {
            ["ConnectionStrings:Postgres"] = database.ConnectionString
        }, configureServices: collection =>
            collection.AddDbContext<AccountsLensDbContext>(options => options.AddInterceptors(commands)));
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
        await db.Database.EnsureCreatedAsync();
        var repository = new VaultRepository(db);
        var (owner, account, original) = await SeedVaultAsync(db);
        commands.Sql.Clear();

        Assert.Equal(3, (await repository.ListAsync(owner, 1, 100, default)).TotalCount);
        Assert.DoesNotContain("count(", commands.AssertSingleProjection());
        var first = await repository.ListAsync(owner, 1, 2, default);
        Assert.Equal(3, first.TotalCount);
        Assert.Equal(2, first.Items.Count);
        Assert.Equal(2, commands.Sql.Count);
        commands.Sql.Clear();
        var last = await repository.ListAsync(owner, 2, 2, default);
        Assert.Single(last.Items);
        Assert.Equal(3, last.TotalCount);
        Assert.DoesNotContain("count(", commands.AssertSingleProjection());
        Assert.Equal(3, (await repository.ListAsync(owner, 3, 2, default)).TotalCount);
        commands.Sql.Clear();
        Assert.Equal(0, (await repository.ListAsync(Guid.NewGuid(), 1, 2, default)).TotalCount);
        Assert.DoesNotContain("count(", commands.AssertSingleProjection());

        async Task<PagedResult<VaultHistoryEntry>?> History(Guid user, int page)
        {
            var result = await repository.FindHistoryAsync(user, account, page, 1, false, CredentialKind.Password, default);
            Assert.DoesNotContain("payload", commands.AssertSingleProjection());
            return result;
        }

        var all = await repository.FindHistoryAsync(owner, account, 1, 20, false, null, default);
        Assert.DoesNotContain("payload", commands.AssertSingleProjection());
        Assert.Equal(3, all!.TotalCount);
        Assert.Equal(2, all.Items.Count(item => item.IsCurrent));
        Assert.Equal(all.Items.OrderByDescending(item => item.Revision).ThenByDescending(item => item.Id), all.Items);

        var removed = Assert.Single((await History(owner, 1))!.Items);
        Assert.True(removed.IsCurrent);
        Assert.Equal(CredentialChange.Removed, removed.Change);
        var previous = Assert.Single((await History(owner, 2))!.Items);
        Assert.Equal(original, previous.Id);
        Assert.False(previous.IsCurrent);
        var past = await History(owner, 3);
        Assert.Empty(past!.Items);
        Assert.Equal(2, past.TotalCount);
        Assert.Null(await History(Guid.NewGuid(), 1));

        var credential = await repository.FindVersionAsync(owner, account, original, default);
        Assert.Equal(new byte[] { 1 }, credential!.Version!.Payload);
        Assert.DoesNotContain("ssh_public_key_payload", commands.AssertSingleProjection());
        Assert.Null((await repository.FindLatestTotpAsync(owner, account, default))!.Version);
        Assert.DoesNotContain("ssh_public_key_payload", commands.AssertSingleProjection());
    }

    private static async Task<(Guid Owner, Guid Account, Guid Original)> SeedVaultAsync(AccountsLensDbContext db)
    {
        var owner = Guid.NewGuid();
        var now = DateTimeOffset.UtcNow;
        db.Add(new UserEntity { Id = owner, Email = "pages@example.test", CreatedAt = now, UpdatedAt = now });
        var account = Guid.NewGuid();
        foreach (var id in new[] { account, Guid.NewGuid(), Guid.NewGuid() })
        {
            db.Add(new VaultAccount
            {
                Id = id, OwnerId = owner, DisplayName = "Test", Provider = "test", MaskedLoginName = "***",
                Revision = 2, CreatedAt = now, UpdatedAt = now
            });
        }
        var original = Guid.NewGuid();
        db.Add(new VaultCredentialVersion
        {
            Id = original, AccountId = account, Kind = CredentialKind.Password, Revision = 1,
            Change = CredentialChange.Added, Payload = [1], ChangedAt = now, ChangedByUserId = owner
        });
        db.Add(new VaultCredentialVersion
        {
            Id = Guid.NewGuid(), AccountId = account, Kind = CredentialKind.Password, Revision = 2,
            Change = CredentialChange.Removed, ChangedAt = now, ChangedByUserId = owner
        });
        db.Add(new VaultCredentialVersion
        {
            Id = Guid.NewGuid(), AccountId = account, Kind = CredentialKind.LoginName, Revision = 1,
            Change = CredentialChange.Added, Payload = [2], ChangedAt = now, ChangedByUserId = owner
        });
        await db.SaveChangesAsync();
        db.ChangeTracker.Clear();
        return (owner, account, original);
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
