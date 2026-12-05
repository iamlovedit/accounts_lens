using System.Security.Cryptography;
using AccountsLens.Contracts;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Events;
using AccountsLens.Application.Persistence;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Application.Persistence.Repositories;
using AccountsLens.Contracts.Auth;
using Microsoft.EntityFrameworkCore;

namespace AccountsLens.Application.Services;

internal sealed class LoginTotpService(
    IRepository<UserEntity, Guid> users,
    ICacheRepository cache,
    ICurrentUser current,
    VaultCryptography cryptography,
    IEventService events,
    TimeProvider clock)
{
    private static readonly TimeSpan FlowLifetime = TimeSpan.FromMinutes(5);

    public async Task<LoginTotpStatus> StatusAsync(CancellationToken ct)
    {
        var id = current.UserId ?? throw AuthenticationRequired();
        return await users.SelectSingleAsync(user => user.Id == id,
            user => new LoginTotpStatus(user.LoginTotpBindingId.HasValue), ct)
            ?? throw AuthenticationRequired();
    }

    public async Task<LoginTotpSetup> StartAsync(StartTotpSetupRequest request, CancellationToken ct)
    {
        var user = await CurrentUserAsync(ct);
        await CheckAttemptsAsync("setup", user.Id);
        RequirePassword(user, request.CurrentPassword);
        if (user.LoginTotpBindingId.HasValue)
            throw new BusinessException(ErrorCode.TotpFlowInvalid, "已启用两步验证，请刷新状态");

        var id = Guid.NewGuid();
        var key = RandomNumberGenerator.GetBytes(LoginTotp.SecretBytes);
        try
        {
            if (!cryptography.Available)
                throw Unavailable();

            var ciphertext = cryptography.Protect(key, SecretContext(user.Id, id));
            var setup = new SetupFlow(ciphertext, PasswordStamp(user), clock.GetUtcNow() + FlowLifetime);
            await cache.SetAsync(SetupKey(user.Id, id), setup, FlowLifetime);
            var secret = LoginTotp.EncodeSecret(key);
            var label = Uri.EscapeDataString(user.Email);
            return new LoginTotpSetup(id, secret,
                $"otpauth://totp/Accounts%20Lens:{label}?secret={secret}&issuer=Accounts%20Lens&algorithm=SHA1&digits=6&period=30");
        }
        finally
        {
            CryptographicOperations.ZeroMemory(key);
        }
    }

    public async Task<LoginTotpStatus> EnableAsync(EnableLoginTotpRequest request, CancellationToken ct)
    {
        var user = await CurrentUserAsync(ct);
        await CheckAttemptsAsync("setup", user.Id);
        var cacheKey = SetupKey(user.Id, request.SetupId);
        var setup = await cache.GetAsync<SetupFlow>(cacheKey);
        if (user.LoginTotpBindingId.HasValue || setup is null || setup.ExpiresAt <= clock.GetUtcNow() ||
            setup.PasswordStamp != PasswordStamp(user))
            throw InvalidFlow();

        var step = ValidateCode(user.Id, request.SetupId, setup.Ciphertext, request.Code);
        if (!await cache.CompareExchangeAsync(cacheKey, setup, null, FlowLifetime))
            throw InvalidFlow();

        user.LoginTotpBindingId = request.SetupId;
        user.LoginTotpCiphertext = setup.Ciphertext;
        user.LoginTotpLastStep = step;
        await SaveBindingAsync(SecurityEventType.LoginTotpEnabled, ct);
        return new LoginTotpStatus(true);
    }

    public async Task<LoginTotpStatus> DisableAsync(DisableLoginTotpRequest request, CancellationToken ct)
    {
        var user = await CurrentUserAsync(ct);
        await CheckAttemptsAsync("setup", user.Id);
        RequirePassword(user, request.CurrentPassword);
        if (!user.LoginTotpBindingId.HasValue)
            throw InvalidFlow();

        ValidateActiveCode(user, request.Code);
        user.LoginTotpBindingId = null;
        user.LoginTotpCiphertext = null;
        user.LoginTotpLastStep = null;
        await SaveBindingAsync(SecurityEventType.LoginTotpDisabled, ct);
        return new LoginTotpStatus(false);
    }

    public async Task<LoginTotpChallenge> IssueLoginAsync(UserEntity user, Guid bindingId)
    {
        var id = Guid.NewGuid();
        await cache.SetAsync(LoginKey(id),
            new LoginFlow(user.Id, bindingId, PasswordStamp(user), clock.GetUtcNow() + FlowLifetime), FlowLifetime);
        return new LoginTotpChallenge(id);
    }

    public async Task<UserEntity> AcceptLoginAsync(CompleteTotpLoginRequest request, CancellationToken ct)
    {
        var key = LoginKey(request.ChallengeId);
        var flow = await cache.GetAsync<LoginFlow>(key);
        if (flow is null || flow.ExpiresAt <= clock.GetUtcNow())
            throw InvalidFlow();

        await CheckAttemptsAsync("login", flow.UserId);
        var user = await users.FindAsync(flow.UserId, ct);
        if (user is null || user.LoginTotpBindingId != flow.BindingId || PasswordStamp(user) != flow.PasswordStamp)
            throw InvalidFlow();

        var step = ValidateActiveCode(user, request.Code);
        if (!await cache.CompareExchangeAsync(key, flow, null, FlowLifetime))
            throw InvalidFlow();

        // AuthService persists the consumed step with the successful sign-in event.
        user.LoginTotpLastStep = step;
        return user;
    }

    private async Task<UserEntity> CurrentUserAsync(CancellationToken ct)
    {
        if (current.UserId is { } id && await users.FindAsync(id, ct) is { } user)
            return user;
        throw AuthenticationRequired();
    }

    private async Task SaveBindingAsync(SecurityEventType type, CancellationToken ct)
    {
        await events.SecurityAsync(type, EventResult.Success, cancellationToken: ct);
        try
        {
            await users.SaveChangesAsync(ct);
        }
        catch (DbUpdateConcurrencyException)
        {
            throw InvalidFlow();
        }
    }

    private Task CheckAttemptsAsync(string purpose, Guid userId) =>
        cache.CheckAttemptsAsync($"login-totp:attempts:{purpose}", userId);

    private static BusinessException AuthenticationRequired() =>
        new(ErrorCode.AuthenticationRequired, "未登录或会话已过期");

    private static BusinessException Unavailable() =>
        new(ErrorCode.LoginTotpUnavailable, "两步验证暂不可用，请稍后再试");

    private static BusinessException InvalidCode() =>
        new(ErrorCode.InvalidTotpCode, "验证码错误或已使用，请输入新的验证码");

    internal static BusinessException InvalidFlow() =>
        new(ErrorCode.TotpFlowInvalid, "验证流程已失效，请重新开始");

    private static void RequirePassword(UserEntity user, string password)
    {
        if (!PasswordHasher.Verify(password, user.PasswordHash))
            throw new BusinessException(ErrorCode.InvalidCredentials, "当前密码错误");
    }

    private long ValidateActiveCode(UserEntity user, string code)
    {
        var step = ValidateCode(user.Id, user.LoginTotpBindingId!.Value, user.LoginTotpCiphertext, code);
        if (step <= user.LoginTotpLastStep)
            throw InvalidCode();
        return step;
    }

    private long ValidateCode(Guid userId, Guid bindingId, byte[]? ciphertext, string code)
    {
        if (!cryptography.Available || ciphertext is null)
            throw Unavailable();

        byte[] secret;
        try
        {
            secret = cryptography.Unprotect(ciphertext, SecretContext(userId, bindingId));
        }
        catch (CryptographicException)
        {
            throw Unavailable();
        }

        try
        {
            return LoginTotp.Match(secret, code, clock.GetUtcNow()) ??
                throw InvalidCode();
        }
        finally
        {
            CryptographicOperations.ZeroMemory(secret);
        }
    }

    private static string LoginKey(Guid id) => $"login-totp:login:{id:N}";

    private string SetupKey(Guid userId, Guid id) =>
        $"login-totp:setup:{userId:N}:{id:N}:{Fingerprint.Hex(current.SessionId!)}";

    private static string SecretContext(Guid userId, Guid bindingId) =>
        $"login-totp:secret:1:{userId:N}:{bindingId:N}";

    private static string PasswordStamp(UserEntity user) => Fingerprint.Hex(user.PasswordHash);

    private sealed record LoginFlow(Guid UserId, Guid BindingId, string PasswordStamp, DateTimeOffset ExpiresAt);
    private sealed record SetupFlow(byte[] Ciphertext, string PasswordStamp, DateTimeOffset ExpiresAt);
}
