using System.Net;
using AccountsLens.Application.Api;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Extensions;
using AccountsLens.Application.Idempotency;
using AccountsLens.Application.Options;
using AccountsLens.Application.Services;
using AccountsLens.Contracts;
using AccountsLens.Contracts.Auth;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Endpoints;

/// <summary>
/// 认证端点（/api/v1/auth/*）。登录/登出响应携带 Cache-Control: no-store；
/// 会话标识只经 HttpOnly Cookie 传递，不出现在响应体。
/// </summary>
public static class AuthEndpoints
{
    public static RouteGroupBuilder MapAuthEndpoints(this RouteGroupBuilder versionGroup)
    {
        var group = versionGroup.MapGroup("/auth").WithTags("Auth");
        group.MapPost("/login", LoginAsync)
            .WithMetadata(new SensitiveResponse(), new IdempotencyMiddleware.Bypass())
            .AllowAnonymous()
            .WithRequestValidation<LoginRequest>()
            .RequireRateLimiting(RateLimitingServiceCollectionExtensions.LoginPolicyName);
        group.MapPost("/logout", LogoutAsync).RequireAuthorization().WithMetadata(new EndTransport())
            .WithMetadata(new IdempotencyMiddleware.Bypass());
        group.MapGet("/me", MeAsync).RequireAuthorization();
        group.MapGet("/profile", ProfileAsync).RequireAuthorization().WithMetadata(new SensitiveResponse());
        group.MapPost("/password", ChangePasswordAsync).RequireAuthorization()
            .WithMetadata(new SensitiveResponse(), new IdempotencyMiddleware.Bypass())
            .WithRequestValidation<ChangePasswordRequest>();
        var sessions = group.MapGroup("/sessions").RequireAuthorization()
            .WithMetadata(new SensitiveResponse(), new IdempotencyMiddleware.Bypass());
        sessions.MapGet("", ListSessionsAsync);
        sessions.MapPost("/revoke", RevokeSessionAsync).WithRequestValidation<RevokeSessionRequest>();
        sessions.MapPost("/revoke-others", RevokeOtherSessionsAsync);
        group.MapLoginTotp();
        return versionGroup;
    }

    internal static async Task<IResult> LoginAsync(LoginRequest request, HttpContext httpContext,
        IAuthService authService, IOptions<AuthOptions> authOptions,
        CancellationToken cancellationToken)
    {
        var result = await authService.LoginAsync(request, cancellationToken, httpContext.Connection.RemoteIpAddress,
            SessionClient.Identify(httpContext.Request.Headers.UserAgent.ToString()));
        if (result is null)
        {
            throw new ApiException(HttpStatusCode.Unauthorized, ErrorCode.InvalidCredentials,
                "邮箱或密码错误");
        }

        return result.Challenge is { } challenge
            ? ApiResults.Accepted(challenge)
            : SignedIn(result.Session!, httpContext, authOptions.Value);
    }

    private static CookieOptions SessionCookie() => new()
    {
        HttpOnly = true,
        Secure = true,
        SameSite = SameSiteMode.Lax,
        Path = "/"
    };

    internal static IResult SignedIn(LoginResult result, HttpContext httpContext, AuthOptions options)
    {
        httpContext.Response.Cookies.Append(options.CookieName, result.SessionId, SessionCookie());
        httpContext.Response.Headers.CacheControl = "no-store";
        return ApiResults.Ok(result.User);
    }

    private static async Task<IResult> LogoutAsync(HttpContext httpContext, ICurrentUser currentUser,
        IAuthService authService, IOptions<AuthOptions> authOptions,
        CancellationToken cancellationToken)
    {
        if (currentUser.SessionId is { } sessionId)
        {
            await authService.LogoutAsync(sessionId, cancellationToken);
        }

        var options = authOptions.Value;
        httpContext.Response.Cookies.Delete(options.CookieName, SessionCookie());
        httpContext.Response.Headers.CacheControl = "no-store";
        return ApiResults.Ok<object?>(null);
    }

    private static async Task<IResult> MeAsync(IAuthService authService,
        CancellationToken cancellationToken)
    {
        var user = await authService.GetCurrentUserAsync(cancellationToken);
        if (user is null)
        {
            throw new ApiException(HttpStatusCode.Unauthorized, ErrorCode.AuthenticationRequired,
                "未登录或会话已过期");
        }

        return ApiResults.Ok(user);
    }

    private static async Task<IResult> ProfileAsync(ProfileService profileService,
        CancellationToken cancellationToken)
    {
        var profile = await profileService.GetAsync(cancellationToken);
        if (profile is null)
        {
            throw new ApiException(HttpStatusCode.Unauthorized, ErrorCode.AuthenticationRequired,
                "未登录或会话已过期");
        }

        return ApiResults.Ok(profile);
    }

    private static async Task<IResult> ChangePasswordAsync(ChangePasswordRequest request,
        IAuthService authService, CancellationToken cancellationToken)
    {
        var result = await authService.ChangePasswordAsync(request, cancellationToken);
        return result.Status switch
        {
            PasswordChangeStatus.Changed => ApiResults.Ok(new ChangePasswordResponse(result.RevokedCount)),
            PasswordChangeStatus.SessionRevocationIncomplete => throw new ApiException(
                HttpStatusCode.ServiceUnavailable, ErrorCode.SessionRevocationIncomplete,
                "登录密码已修改，请到登录会话重试退出所有其他会话"),
            PasswordChangeStatus.IncorrectPassword => throw new ApiException(HttpStatusCode.Forbidden,
                ErrorCode.InvalidCredentials, "当前密码错误"),
            _ => throw new ApiException(HttpStatusCode.Unauthorized, ErrorCode.AuthenticationRequired,
                "未登录或会话已过期")
        };
    }

    private static async Task<IResult> ListSessionsAsync(ICurrentUser current, IAuthService authService,
        CancellationToken cancellationToken) =>
        ApiResults.Ok(await authService.ListActiveSessionsAsync(
            current.UserId!.Value, current.SessionId!, cancellationToken));

    private static async Task<IResult> RevokeSessionAsync(RevokeSessionRequest request, ICurrentUser current,
        IAuthService authService, CancellationToken cancellationToken)
    {
        var result = await authService.RevokeOtherSessionAsync(
            current.UserId!.Value, current.SessionId!, request.Id, cancellationToken);
        return result switch
        {
            SessionRevocation.Revoked => ApiResults.Ok<object?>(null),
            SessionRevocation.CurrentSession => throw new ApiException(HttpStatusCode.Forbidden,
                ErrorCode.PermissionDenied, "请使用退出登录结束当前会话"),
            _ => throw new ApiException(HttpStatusCode.NotFound, ErrorCode.SessionNotFound,
                "该会话已失效或不存在")
        };
    }

    private static async Task<IResult> RevokeOtherSessionsAsync(ICurrentUser current, IAuthService authService,
        CancellationToken cancellationToken)
    {
        var revokedCount = await authService.RevokeOtherSessionsAsync(
            current.UserId!.Value, current.SessionId!, cancellationToken);
        return ApiResults.Ok(new RevokeOtherSessionsResponse(revokedCount));
    }
}
