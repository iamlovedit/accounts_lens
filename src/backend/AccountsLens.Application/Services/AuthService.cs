using System.Net;
using System.Text.Json;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Events;
using AccountsLens.Application.Options;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Contracts;
using AccountsLens.Contracts.Auth;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Services;

internal sealed class AuthService(
    IRepository<UserEntity, Guid> repository,
    ISessionStore sessions,
    LoginTotpService totp,
    ICacheRepository cache,
    IEventService events,
    ICurrentUser currentUser,
    IOptions<AuthOptions> options,
    TimeProvider clock,
    ILogger<AuthService> logger)
    : IAuthService
{
    public async Task<PasswordLoginResult?> LoginAsync(LoginRequest request, CancellationToken cancellationToken = default,
        IPAddress? remoteAddress = null, SessionClient? client = null)
    {
        var email = request.Email.Trim().ToLowerInvariant();
        var user = await repository.FirstOrDefaultAsync(u => u.Email == email, cancellationToken);

        // 用户不存在时仍以哑哈希完成一次校验，避免通过响应时序探测账号是否存在。
        var passwordValid = PasswordHasher.Verify(request.Password,
            user?.PasswordHash ?? PasswordHasher.DummyHash);
        if (user is null || !passwordValid)
        {
            await RecordLoginFailureAsync(cancellationToken);
            return null;
        }

        if (user.LoginTotpBindingId is { } bindingId)
            return new PasswordLoginResult(Challenge: await totp.IssueLoginAsync(user, bindingId));

        var session = await CreateSessionAsync(Map(user), user, remoteAddress, client, cancellationToken);
        return session is null ? null : new PasswordLoginResult(Session: session);
    }

    public async Task<LoginResult> CompleteTotpLoginAsync(CompleteTotpLoginRequest request,
        IPAddress? remoteAddress, SessionClient? client, CancellationToken cancellationToken)
    {
        try
        {
            var user = await totp.AcceptLoginAsync(request, cancellationToken);
            return await CreateSessionAsync(Map(user), user, remoteAddress, client, cancellationToken) ??
                throw LoginTotpService.InvalidFlow();
        }
        catch (BusinessException error) when (error.Code == ErrorCode.InvalidTotpCode)
        {
            await RecordLoginFailureAsync(cancellationToken);
            throw;
        }
        catch (DbUpdateConcurrencyException)
        {
            throw LoginTotpService.InvalidFlow();
        }
    }

    internal Task<LoginResult?> CreatePasskeySessionAsync(CurrentUserResponse user,
        IPAddress? remoteAddress, SessionClient client, CancellationToken cancellationToken) =>
        CreateSessionAsync(user, null, remoteAddress, client, cancellationToken);

    private async Task<LoginResult?> CreateSessionAsync(CurrentUserResponse user, UserEntity? passwordUser,
        IPAddress? remoteAddress, SessionClient? client, CancellationToken cancellationToken)
    {
        var method = passwordUser is null ? LoginMethod.Passkey : LoginMethod.Password;
        var source = LoginEventSource.From(method, remoteAddress);
        var now = clock.GetUtcNow();
        var session = new AuthSession(user.Id, user.Email, user.Role.ToString(),
            now, source.Method, source.Network, client?.Device, client?.Browser, now.ToUnixTimeMilliseconds());
        var sessionId = await sessions.CreateAsync(session,
            TimeSpan.FromHours(options.Value.SessionIdleTimeoutHours));
        try
        {
            // Recheck the password and factor binding before publishing a new password session.
            if (passwordUser is not null && !await repository.AnyAsync(
                    candidate => candidate.Id == user.Id && candidate.PasswordHash == passwordUser.PasswordHash &&
                        candidate.LoginTotpBindingId == passwordUser.LoginTotpBindingId,
                    cancellationToken))
            {
                await sessions.RemoveAsync(sessionId);
                await RecordLoginFailureAsync(cancellationToken);
                return null;
            }

            await events.SecurityAsync(SecurityEventType.LoginSucceeded, EventResult.Success,
                actorUserId: user.Id, actorRole: user.Role.ToString(),
                loginSource: source,
                cancellationToken: cancellationToken);
            await repository.SaveChangesAsync(cancellationToken);

            return new LoginResult(sessionId, user);
        }
        catch
        {
            // 清理独立于请求取消，保留原异常，不记录会话内容。
            try
            {
                await sessions.RemoveAsync(sessionId);
            }
            catch (Exception)
            {
                logger.LogError("Failed to revoke a new session after login failed");
            }

            throw;
        }
    }

    private async Task RecordLoginFailureAsync(CancellationToken cancellationToken)
    {
        await events.SecurityAsync(SecurityEventType.LoginFailed, EventResult.Denied,
            cancellationToken: cancellationToken);
        await repository.SaveChangesAsync(cancellationToken);
    }

    public async Task LogoutAsync(string sessionId, CancellationToken cancellationToken = default)
    {
        await sessions.RemoveAsync(sessionId);
        await events.SecurityAsync(SecurityEventType.Logout, EventResult.Success,
            cancellationToken: cancellationToken);
        await repository.SaveChangesAsync(cancellationToken);
    }

    public Task<IReadOnlyList<ActiveSessionInfo>> ListActiveSessionsAsync(Guid userId, string currentSessionId,
        CancellationToken cancellationToken) => sessions.ListActiveAsync(userId, currentSessionId, cancellationToken);

    public async Task<SessionRevocation> RevokeOtherSessionAsync(Guid userId, string currentSessionId, Guid id,
        CancellationToken cancellationToken)
    {
        var result = await sessions.RevokeOtherAsync(userId, currentSessionId, id, cancellationToken);
        if (result == SessionRevocation.Revoked)
        {
            await events.SecurityAsync(SecurityEventType.SessionRevoked, EventResult.Success,
                cancellationToken: cancellationToken);
            await repository.SaveChangesAsync(cancellationToken);
        }

        return result;
    }

    public async Task<int> RevokeOtherSessionsAsync(Guid userId, string currentSessionId, CancellationToken cancellationToken)
    {
        var revokedCount = await sessions.RevokeOthersAsync(userId, currentSessionId, cancellationToken);
        if (revokedCount > 0)
        {
            await events.SecurityAsync(SecurityEventType.OtherSessionsRevoked, EventResult.Success,
                details: JsonSerializer.Serialize(new { revokedCount }), cancellationToken: cancellationToken);
            await repository.SaveChangesAsync(cancellationToken);
        }

        return revokedCount;
    }

    public async Task<CurrentUserResponse?> GetCurrentUserAsync(
        CancellationToken cancellationToken = default)
    {
        if (currentUser.UserId is not { } userId)
        {
            return null;
        }

        return await repository.SelectSingleAsync(user => user.Id == userId,
            user => new CurrentUserResponse(user.Id, user.Email, user.DisplayName, user.Role), cancellationToken);
    }

    public async Task<PasswordChangeResult> ChangePasswordAsync(ChangePasswordRequest request,
        CancellationToken cancellationToken)
    {
        if (currentUser.UserId is not { } userId || currentUser.SessionId is not { } sessionId)
        {
            return new(PasswordChangeStatus.UserNotFound);
        }

        await cache.CheckAttemptsAsync("password-change-attempts", userId);

        var user = await repository.FindAsync(userId, cancellationToken);
        if (user is null)
        {
            return new(PasswordChangeStatus.UserNotFound);
        }

        if (!PasswordHasher.Verify(request.CurrentPassword, user.PasswordHash))
        {
            await events.SecurityAsync(SecurityEventType.PasswordChangeFailed, EventResult.Denied,
                cancellationToken: cancellationToken);
            await repository.SaveChangesAsync(cancellationToken);
            return new(PasswordChangeStatus.IncorrectPassword);
        }

        user.PasswordHash = PasswordHasher.Hash(request.NewPassword);
        user.UpdatedAt = clock.GetUtcNow();
        await events.SecurityAsync(SecurityEventType.PasswordChanged, EventResult.Success,
            cancellationToken: cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        // Once the write starts, complete it and revoke sessions independently of the HTTP request.
        await repository.SaveChangesAsync(CancellationToken.None);

        try
        {
            var revokedCount = await RevokeOtherSessionsAsync(userId, sessionId, CancellationToken.None);
            return new(PasswordChangeStatus.Changed, revokedCount);
        }
        catch (Exception exception)
        {
            logger.LogWarning("Could not complete session revocation after password change for user {UserId} ({ErrorType})",
                userId, exception.GetType().Name);
            return new(PasswordChangeStatus.SessionRevocationIncomplete);
        }
    }

    private static CurrentUserResponse Map(UserEntity user)
    {
        return new CurrentUserResponse(user.Id, user.Email, user.DisplayName, user.Role);
    }
}
