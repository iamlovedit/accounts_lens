using System.Net;
using AccountsLens.Application.Services;
using System.Text.Json;
using FluentValidation;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using AccountsLens.Contracts;

namespace AccountsLens.Application.Api;

/// <summary>
/// 全局异常边界：校验/绑定错误返回 4xx，持久化冲突返回 409，未分类异常返回 500。
/// 客户端取消不写正文；响应已开始时传播异常，避免追加无效 envelope。
/// 注册在请求日志之后、业务中间件之前，包裹整条后端管线。
/// </summary>
public sealed class ApiExceptionMiddleware(RequestDelegate next, ILogger<ApiExceptionMiddleware> logger)
{
    public async Task InvokeAsync(HttpContext context)
    {
        try
        {
            await next(context);
            // 路由的媒体类型匹配器直接返回空 415，不经过异常或端点过滤器。
            if (context.Request.Path.StartsWithSegments("/api") &&
                context.Response.StatusCode == StatusCodes.Status415UnsupportedMediaType &&
                !context.Response.HasStarted && string.IsNullOrEmpty(context.Response.ContentType) &&
                context.Response.ContentLength is null or 0)
            {
                context.Response.ContentLength = null;
                await ApiResults.WriteErrorAsync(context, HttpStatusCode.UnsupportedMediaType,
                    ErrorCode.InvalidRequest, "请求媒体类型不受支持");
            }
        }
        catch (OperationCanceledException) when (context.RequestAborted.IsCancellationRequested)
        {
            if (!context.Response.HasStarted)
            {
                context.Response.StatusCode = StatusCodes.Status499ClientClosedRequest;
            }
        }
        catch (Exception) when (context.Response.HasStarted)
        {
            throw;
        }
        catch (ValidationException exception)
        {
            var errors = exception.Errors.GroupBy(failure => string.Join('.',
                    failure.PropertyName.Split('.').Select(JsonNamingPolicy.CamelCase.ConvertName)))
                .ToDictionary(group => group.Key,
                    group => group.Select(failure => failure.ErrorMessage).Distinct().ToArray());
            await ApiResults.WriteErrorAsync(context, HttpStatusCode.BadRequest, ErrorCode.InvalidRequest,
                "请求参数校验失败", new { errors });
        }
        catch (BadHttpRequestException exception)
        {
            await ApiResults.WriteErrorAsync(context, (HttpStatusCode)exception.StatusCode,
                ErrorCode.InvalidRequest, "请求格式不正确");
        }
        catch (BusinessException exception) when (exception.Code == ErrorCode.RateLimitExceeded)
        {
            await ApiResults.WriteRateLimitAsync(context, VerificationAttempts.Window, exception.Message);
        }
        catch (BusinessException exception)
        {
            var status = exception.Code switch
            {
                ErrorCode.InvalidRequest => HttpStatusCode.BadRequest,
                ErrorCode.AuthenticationRequired => HttpStatusCode.Unauthorized,
                ErrorCode.InvalidCredentials or ErrorCode.InvalidTotpCode or ErrorCode.VaultLocked
                    or ErrorCode.VaultUnlockFailed => HttpStatusCode.Forbidden,
                ErrorCode.VaultAccountNotFound or ErrorCode.VaultCredentialNotFound => HttpStatusCode.NotFound,
                ErrorCode.ConcurrencyConflict or ErrorCode.VaultCredentialInUse or ErrorCode.IdempotencyKeyReused
                    or ErrorCode.TotpFlowInvalid => HttpStatusCode.Conflict,
                ErrorCode.VaultUnavailable or ErrorCode.LoginTotpUnavailable => HttpStatusCode.ServiceUnavailable,
                _ => HttpStatusCode.InternalServerError
            };
            if (status == HttpStatusCode.InternalServerError)
            {
                logger.LogError("Unmapped business error {Code}", exception.Code);
                await ApiResults.WriteErrorAsync(context, status, ErrorCode.InternalError, "服务器内部错误");
                return;
            }
            await ApiResults.WriteErrorAsync(context, status, exception.Code, exception.Message);
        }
        catch (ApiException exception)
        {
            await ApiResults.WriteErrorAsync(context, exception.Status, exception.Code,
                exception.Message, exception.Details);
        }
        catch (DbUpdateConcurrencyException)
        {
            await ApiResults.WriteErrorAsync(context, HttpStatusCode.Conflict, ErrorCode.ConcurrencyConflict,
                "数据已被其他请求修改，请刷新后重试");
        }
        catch (DbUpdateException exception) when (
            exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.UniqueViolation })
        {
            await ApiResults.WriteErrorAsync(context, HttpStatusCode.Conflict, ErrorCode.DataConflict,
                "数据已存在，请检查后重试");
        }
        catch (DbUpdateException exception) when (
            exception.InnerException is PostgresException { SqlState: PostgresErrorCodes.ForeignKeyViolation })
        {
            await ApiResults.WriteErrorAsync(context, HttpStatusCode.Conflict, ErrorCode.ReferenceConflict,
                "关联数据不存在或仍被引用，请刷新后重试");
        }
        catch (Exception exception)
        {
            logger.LogError(exception, "Unhandled exception. TraceId={TraceId}",
                ApiResults.ResolveTraceId(context));
            await ApiResults.WriteErrorAsync(context, HttpStatusCode.InternalServerError,
                ErrorCode.InternalError, "服务器内部错误");
        }
    }
}
