using Microsoft.EntityFrameworkCore;
using Npgsql;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Application.Services;
using AccountsLens.Contracts;
using Serilog;

namespace AccountsLens.Application.Extensions;

public static class DevelopmentSeedExtensions
{
    /// <summary>
    /// Development 专属种子（specs/backend/infrastructure.md「启动时数据库初始化」）：migration 完成后同步开发账号，
    /// DevelopmentSeed:RunOnStartup=false 可关闭；Staging/Production 一律跳过。
    /// 账号凭据来自 DevelopmentSeed:AdminEmail/AdminPassword（本机 User Secrets），
    /// 未配置时跳过并告警；种子执行失败向外抛错阻止启动。
    /// </summary>
    public static async Task SeedDevelopmentDataAsync(this WebApplication app,
        CancellationToken cancellationToken = default)
    {
        if (!app.Environment.IsDevelopment())
        {
            return;
        }

        var section = app.Configuration.GetSection("DevelopmentSeed");
        if (!section.GetValue("RunOnStartup", true))
        {
            return;
        }

        var logger = Log.ForContext("SourceContext", "AccountsLens.Application.Startup");
        var email = section["AdminEmail"];
        var password = section["AdminPassword"];
        if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(password))
        {
            logger.Warning(
                "Development seed skipped: configure DevelopmentSeed:AdminEmail and " +
                "DevelopmentSeed:AdminPassword via user secrets to create a dev admin account");
            return;
        }

        await using var scope = app.Services.CreateAsyncScope();
        var users = scope.ServiceProvider.GetRequiredService<IRepository<UserEntity, Guid>>();
        var events = scope.ServiceProvider.GetRequiredService<IEventService>();

        var normalizedEmail = email.Trim().ToLowerInvariant();
        if (await users.AnyAsync(u => u.Email == normalizedEmail, cancellationToken))
        {
            return;
        }

        var now = scope.ServiceProvider.GetRequiredService<TimeProvider>().GetUtcNow();
        var user = new UserEntity
        {
            Email = normalizedEmail,
            DisplayName = section["AdminDisplayName"] ?? "开发管理员",
            PasswordHash = PasswordHasher.Hash(password),
            Role = UserRole.PlatformAdmin,
            CreatedAt = now,
            UpdatedAt = now
        };
        await users.AddAsync(user, cancellationToken);
        await events.AuditAsync(AuditAction.UserCreated, AuditResourceType.User, user.Id.ToString(),
            EventResult.Success, actorUserId: user.Id, actorRole: user.Role.ToString(),
            cancellationToken: cancellationToken);
        try
        {
            await users.SaveChangesAsync(cancellationToken);
        }
        catch (DbUpdateException error) when (error.InnerException is PostgresException
               { SqlState: PostgresErrorCodes.UniqueViolation, TableName: "users", ConstraintName: "ix_users_email" })
        {
            // 并发实例可能已提交。用独立作用域确认，避免复用本次失败的待保存变更。
            await using var check = app.Services.CreateAsyncScope();
            var persisted = check.ServiceProvider.GetRequiredService<IRepository<UserEntity, Guid>>();
            if (!await persisted.AnyAsync(u => u.Email == normalizedEmail, cancellationToken))
            {
                throw;
            }

            return;
        }

        logger.Information("Development seed created admin user {UserId}", user.Id);
    }
}
