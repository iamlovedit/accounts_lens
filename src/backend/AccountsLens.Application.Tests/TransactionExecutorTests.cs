using System.Data;
using System.Data.Common;
using System.Transactions;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.EntityFrameworkCore.Storage;
using Microsoft.Extensions.DependencyInjection;
using Npgsql;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Application.Persistence.Transactions;
using AccountsLens.Application.Services;
using AccountsLens.Application.Tests.Support;
using AccountsLens.Contracts;
using IsolationLevel = System.Data.IsolationLevel;

namespace AccountsLens.Application.Tests;

public class TransactionExecutorTests
{
    [PostgresFact]
    public async Task StandaloneSavesDoNotReplayAfterLosingAcknowledgement()
    {
        foreach (var synchronous in new[] { false, true })
        {
            await using var database = await TestDatabase.CreateAsync();
            var interceptor = new LostAcknowledgement();
            await using var services = await CreateServicesAsync(database, interceptor);
            await using var scope = services.CreateAsyncScope();
            var work = scope.ServiceProvider.GetRequiredService<TransactionWork>();
            await work.AuditUserAsync(Guid.CreateVersion7(), default);

            var error = synchronous
                ? Assert.Throws<DbUpdateException>(() => work.Db.SaveChanges())
                : await Assert.ThrowsAsync<DbUpdateException>(() => work.Db.SaveChangesAsync());

            Assert.Same(interceptor.Failure, error.InnerException);
            Assert.Equal(1, interceptor.Attempts);
            Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM audit_logs"));
        }
    }

    [Fact]
    public async Task StandaloneSaveRejectsAnOuterRetryLoop()
    {
        using var services = PersistenceTestServices.Create();
        await using var scope = services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            db.Database.CreateExecutionStrategy().ExecuteAsync(() => db.SaveChangesAsync()));
    }

    private sealed class LostAcknowledgement : DbCommandInterceptor
    {
        public int Attempts { get; private set; }
        public Exception Failure { get; } = TransientFailure();

        public override DbDataReader ReaderExecuted(DbCommand command, CommandExecutedEventData eventData,
            DbDataReader result)
        {
            Attempts++;
            result.Dispose();
            throw Failure;
        }

        public override ValueTask<DbDataReader> ReaderExecutedAsync(DbCommand command,
            CommandExecutedEventData eventData, DbDataReader result, CancellationToken cancellationToken = default)
        {
            return ValueTask.FromResult(ReaderExecuted(command, eventData, result));
        }
    }

    [PostgresFact]
    public async Task SingleSaveAcrossRepositoriesRollsBackAuditWhenUserConstraintFails()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();
        var work = scope.ServiceProvider.GetRequiredService<TransactionWork>();
        await work.AddUserAndSaveAsync(Guid.CreateVersion7(), default);
        var duplicate = NewUser(Guid.CreateVersion7());
        await work.AuditUserAsync(duplicate.Id, default);
        await work.Users.AddAsync(duplicate);

        await Assert.ThrowsAsync<DbUpdateException>(() => work.Users.SaveChangesAsync());
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM audit_logs"));
    }

    [PostgresFact]
    public async Task MultipleRepositorySavesAndRemainingChangesCommitTogetherAndReturnResult()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();
        var callerContext = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
        var executor = scope.ServiceProvider.GetRequiredService<ITransactionExecutor>();
        var id = Guid.CreateVersion7();

        var result = await executor.ExecuteAsync<TransactionWork, Guid>(async (work, token) =>
        {
            Assert.NotSame(callerContext, work.Db);
            await work.AddUserAndSaveAsync(id, token);
            await work.AuditUserAsync(id, token);
            return id;
        });

        Assert.Equal(id, result);
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM audit_logs"));
    }

    [PostgresFact]
    public async Task BodyFailureRollsBackPriorSavesAndPreservesOriginalException()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();
        var expected = new InvalidOperationException("Simulated business failure");
        var attempts = 0;

        var actual = await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
            .ExecuteAsync<TransactionWork>(async (work, token) =>
            {
                attempts++;
                await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                await work.AuditUserAsync(Guid.CreateVersion7(), token);
                await work.Db.SaveChangesAsync(token);
                throw expected;
            }));

        Assert.Same(expected, actual);
        Assert.Equal(1, attempts);
        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM audit_logs"));
    }

    [PostgresFact]
    public async Task AutomaticFinalSaveFailureRollsBackEarlierSave()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();

        await Assert.ThrowsAsync<DbUpdateException>(() => Executor(scope)
            .ExecuteAsync<TransactionWork>(async (work, token) =>
            {
                await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                await work.Users.AddAsync(NewUser(Guid.CreateVersion7()), token);
            }));

        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
    }

    [PostgresFact]
    public async Task CancellationAfterSaveRollsBackWithoutRetrying()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();
        using var cancellation = new CancellationTokenSource();
        var attempts = 0;

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Executor(scope)
            .ExecuteAsync<TransactionWork>(async (work, token) =>
            {
                attempts++;
                Assert.Equal(cancellation.Token, token);
                await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                cancellation.Cancel();
                token.ThrowIfCancellationRequested();
            }, cancellationToken: cancellation.Token));

        Assert.Equal(1, attempts);
        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
    }

    [PostgresFact]
    public async Task TransientFailureReplaysUsingFreshServiceAndContextWithoutDuplicatingWrites()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();
        var attempts = new List<TransactionWork>();
        var id = Guid.CreateVersion7();

        var result = await Executor(scope).ExecuteAsync<TransactionWork, Guid>(async (work, token) =>
        {
            attempts.Add(work);
            await work.AddUserAndSaveAsync(id, token);
            await work.AuditUserAsync(id, token);
            await work.Db.SaveChangesAsync(token);
            if (attempts.Count == 1)
            {
                throw TransientFailure();
            }
            return id;
        });

        Assert.Equal(id, result);
        Assert.Equal(2, attempts.Count);
        Assert.NotSame(attempts[0], attempts[1]);
        Assert.NotSame(attempts[0].Db, attempts[1].Db);
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
        Assert.Equal(1L, await database.ScalarAsync("SELECT COUNT(*) FROM audit_logs"));
    }

    [PostgresFact]
    public async Task RetryLimitAndDisabledRetriesAreHonoredAndAllAttemptsRollBack()
    {
        foreach (var retryCount in new[] { 2, 0 })
        {
            await using var database = await TestDatabase.CreateAsync();
            await using var services = await CreateServicesAsync(database, retryCount: retryCount);
            await using var scope = services.CreateAsyncScope();
            var attempts = 0;

            await Assert.ThrowsAsync<RetryLimitExceededException>(() => Executor(scope)
                .ExecuteAsync<TransactionWork>(async (work, token) =>
                {
                    attempts++;
                    await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                    throw TransientFailure();
                }));

            Assert.Equal(retryCount + 1, attempts);
            Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
        }
    }

    [PostgresFact]
    public async Task CommitFailuresBeforeOrAfterPersistenceNeverReplayTheCallback()
    {
        foreach (var afterCommit in new[] { false, true })
        {
            await using var database = await TestDatabase.CreateAsync();
            var failure = TransientFailure();
            var interceptor = new CommitFailureInterceptor(failure, afterCommit);
            await using var services = await CreateServicesAsync(database, interceptor);
            await using var scope = services.CreateAsyncScope();
            var attempts = 0;

            var actual = await Assert.ThrowsAsync<NpgsqlException>(() => Executor(scope)
                .ExecuteAsync<TransactionWork>(async (work, token) =>
                {
                    attempts++;
                    await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                }));

            Assert.Same(failure, actual);
            Assert.Equal(1, attempts);
            Assert.Equal(afterCommit ? 1L : 0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
        }
    }

    [PostgresFact]
    public async Task RequestedIsolationLevelReachesTheActualTransaction()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();

        var isolation = await Executor(scope).ExecuteAsync<TransactionWork, string>((work, token) =>
            work.Db.Database.SqlQueryRaw<string>("SELECT current_setting('transaction_isolation') AS \"Value\"")
                .SingleAsync(token), IsolationLevel.Serializable);

        Assert.Equal("serializable", isolation);
    }

    [PostgresFact]
    public async Task NestedExecutorIsRejectedAndOuterChangesRollBack()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();

        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
            .ExecuteAsync<TransactionWork>(async (work, token) =>
            {
                await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                await work.Transactions.ExecuteAsync<TransactionWork>((_, _) => Task.CompletedTask);
            }));

        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
    }

    [PostgresFact]
    public async Task RollbackCleanupFailureDoesNotReplaceTheBusinessException()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database, new RollbackFailureInterceptor());
        await using var scope = services.CreateAsyncScope();
        var expected = new InvalidOperationException("Business failure");

        var actual = await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
            .ExecuteAsync<TransactionWork>(async (work, token) =>
            {
                await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                throw expected;
            }));

        Assert.Same(expected, actual);
        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
    }

    [PostgresFact]
    public async Task ScopeDisposalFailurePreservesBusinessExceptionOrSuccessfulCommitWithoutReplay()
    {
        foreach (var succeeds in new[] { false, true })
        {
            await using var database = await TestDatabase.CreateAsync();
            await using var services = await CreateServicesAsync(database);
            await using var scope = services.CreateAsyncScope();
            var id = Guid.CreateVersion7();
            var expected = new InvalidOperationException("Business failure before disposal");
            var attempts = 0;

            async Task<Guid> Operation(DisposalFailureWork service, CancellationToken token)
            {
                attempts++;
                await service.Work.AddUserAndSaveAsync(id, token);
                if (!succeeds)
                {
                    throw expected;
                }
                return id;
            }

            if (succeeds)
            {
                Assert.Equal(id, await Executor(scope).ExecuteAsync<DisposalFailureWork, Guid>(Operation));
            }
            else
            {
                var actual = await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
                    .ExecuteAsync<DisposalFailureWork, Guid>(Operation));
                Assert.Same(expected, actual);
            }

            Assert.Equal(1, attempts);
            Assert.Equal(succeeds ? 1L : 0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
        }
    }

    [Fact]
    public async Task UnsavedCallerChangesAreRejectedWithoutRunningTheCallback()
    {
        using var services = PersistenceTestServices.Create();
        await using var scope = services.CreateAsyncScope();
        scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>().Add(NewUser(Guid.CreateVersion7()));
        var called = false;

        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
            .ExecuteAsync<object>((_, _) => { called = true; return Task.CompletedTask; }));

        Assert.False(called);
    }

    [Fact]
    public async Task AmbientTransactionIsRejectedBeforeOpeningAConnection()
    {
        using var services = PersistenceTestServices.Create();
        await using var scope = services.CreateAsyncScope();
        using var transaction = new TransactionScope(TransactionScopeAsyncFlowOption.Enabled);

        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
            .ExecuteAsync<object>((_, _) => Task.CompletedTask));
    }

    [PostgresFact]
    public async Task ExistingCallerTransactionIsRejectedAndRemainsOwnedByTheCaller()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database);
        await using var scope = services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
        await using var transaction = await context.Database.BeginTransactionAsync();
        var called = false;

        await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
            .ExecuteAsync<TransactionWork>((_, _) => { called = true; return Task.CompletedTask; }));

        Assert.False(called);
        Assert.Same(transaction, context.Database.CurrentTransaction);
    }

    [PostgresFact]
    public async Task ExplicitEnlistedTransactionIsRejectedEvenWhenRetriesAreDisabled()
    {
        await using var database = await TestDatabase.CreateAsync();
        await using var services = await CreateServicesAsync(database, retryCount: 0);
        await using var scope = services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();
        await context.Database.OpenConnectionAsync();
        using var transaction = new CommittableTransaction();
        context.Database.EnlistTransaction(transaction);
        var called = false;

        try
        {
            await Assert.ThrowsAsync<InvalidOperationException>(() => Executor(scope)
                .ExecuteAsync<TransactionWork>(async (work, token) =>
                {
                    called = true;
                    await work.AddUserAndSaveAsync(Guid.CreateVersion7(), token);
                }));
            Assert.False(called);
        }
        finally
        {
            transaction.Rollback();
        }

        Assert.Equal(0L, await database.ScalarAsync("SELECT COUNT(*) FROM users"));
    }

    [Fact]
    public async Task ExternalExecutionStrategyCannotReplayTheExecutorAfterAnUnknownCommit()
    {
        using var services = PersistenceTestServices.Create();
        await using var scope = services.CreateAsyncScope();
        var context = scope.ServiceProvider.GetRequiredService<AccountsLensDbContext>();

        await Assert.ThrowsAsync<InvalidOperationException>(() => context.Database.CreateExecutionStrategy()
            .ExecuteAsync(() => Executor(scope).ExecuteAsync<object>((_, _) => Task.CompletedTask)));
    }

    [Fact]
    public async Task InvalidIsolationAndAlreadyCanceledRequestsDoNotRunCallback()
    {
        using var services = PersistenceTestServices.Create();
        await using var scope = services.CreateAsyncScope();
        var called = false;
        Task Operation(object _, CancellationToken token) { called = true; return Task.CompletedTask; }

        await Assert.ThrowsAsync<ArgumentOutOfRangeException>(() => Executor(scope)
            .ExecuteAsync<object>(Operation, IsolationLevel.Snapshot));
        using var cancellation = new CancellationTokenSource();
        cancellation.Cancel();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => Executor(scope)
            .ExecuteAsync<object>(Operation, cancellationToken: cancellation.Token));

        Assert.False(called);
    }

    private static ITransactionExecutor Executor(AsyncServiceScope scope) =>
        scope.ServiceProvider.GetRequiredService<ITransactionExecutor>();

    private static async Task<ServiceProvider> CreateServicesAsync(TestDatabase database,
        IInterceptor? interceptor = null, int retryCount = 2)
    {
        var settings = new Dictionary<string, string?>
        {
            ["ConnectionStrings:Postgres"] = database.ConnectionString,
            ["Database:MaxRetryCount"] = retryCount.ToString(),
            ["Database:MaxRetryDelaySeconds"] = "1"
        };
        // 故障注入只作用于待测事务，不影响建表的内部事务。
        await using (var setup = PersistenceTestServices.Create(settings: settings))
        {
            await using var setupScope = setup.CreateAsyncScope();
            await setupScope.ServiceProvider.GetRequiredService<AccountsLensDbContext>().Database.EnsureCreatedAsync();
        }
        return PersistenceTestServices.Create(settings: settings, configureServices: collection =>
        {
            collection.AddScoped<TransactionWork>();
            collection.AddScoped<DisposalFailureWork>();
            collection.AddSingleton(TimeProvider.System);
            collection.AddScoped<IEventService, EventService>();
            collection.AddHttpContextAccessor();
            collection.AddScoped<ICurrentUser, HttpContextCurrentUser>();
            if (interceptor is not null)
            {
                collection.AddDbContext<AccountsLensDbContext>(options => options.AddInterceptors(interceptor));
            }
        });
    }

    private static UserEntity NewUser(Guid id) => new()
    {
        Id = id,
        Email = "transaction@example.com",
        DisplayName = "Transaction test",
        PasswordHash = "test-only-hash",
        Role = UserRole.PlatformAdmin,
        CreatedAt = DateTimeOffset.UtcNow,
        UpdatedAt = DateTimeOffset.UtcNow
    };

    private static NpgsqlException TransientFailure() => new("Simulated transient failure", new TimeoutException());

    public sealed class TransactionWork(AccountsLensDbContext db, IRepository<UserEntity, Guid> users,
        IEventService events, ITransactionExecutor transactions)
    {
        public AccountsLensDbContext Db { get; } = db;
        public IRepository<UserEntity, Guid> Users { get; } = users;
        public ITransactionExecutor Transactions { get; } = transactions;

        public async Task AddUserAndSaveAsync(Guid id, CancellationToken token)
        {
            await Users.AddAsync(NewUser(id), token);
            await Users.SaveChangesAsync(token);
        }

        public Task AuditUserAsync(Guid id, CancellationToken token) => events.AuditAsync(
            AuditAction.UserCreated, AuditResourceType.User, id.ToString(), EventResult.Success,
            cancellationToken: token);
    }

    public sealed class DisposalFailureWork(TransactionWork work) : IAsyncDisposable
    {
        public TransactionWork Work { get; } = work;
        public ValueTask DisposeAsync() => ValueTask.FromException(TransientFailure());
    }

    private sealed class CommitFailureInterceptor(Exception failure, bool afterCommit) : DbTransactionInterceptor
    {
        public override ValueTask<InterceptionResult> TransactionCommittingAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default) =>
            afterCommit ? ValueTask.FromResult(result) : ValueTask.FromException<InterceptionResult>(failure);

        public override Task TransactionCommittedAsync(DbTransaction transaction, TransactionEndEventData eventData,
            CancellationToken cancellationToken = default) =>
            afterCommit ? Task.FromException(failure) : Task.CompletedTask;
    }

    private sealed class RollbackFailureInterceptor : DbTransactionInterceptor
    {
        public override ValueTask<InterceptionResult> TransactionRollingBackAsync(DbTransaction transaction,
            TransactionEventData eventData, InterceptionResult result, CancellationToken cancellationToken = default) =>
            ValueTask.FromException<InterceptionResult>(new InvalidOperationException("Simulated rollback failure"));
    }
}
