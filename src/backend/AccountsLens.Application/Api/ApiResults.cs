using System.Diagnostics;
using System.Globalization;
using System.Net;
using System.Text.Json;
using AccountsLens.Contracts;

namespace AccountsLens.Application.Api;

/// <summary>
/// 统一响应 envelope（specs/backend/api-design.md「统一响应」）：
/// 成功 { succeed, data, traceId }；失败 { succeed, code, message, traceId, details }。
/// 序列化使用 <see cref="ContractJson"/>（camelCase、忽略 null，null 的 data/details 不出现在响应体）。
/// </summary>
public static class ApiResults
{
    public static IResult Ok<T>(T data)
    {
        return new EnvelopeResult<T>(HttpStatusCode.OK, data);
    }

    public static IResult Accepted<T>(T data) =>
        new EnvelopeResult<T>(HttpStatusCode.Accepted, data);

    public static IResult Created<T>(T data)
    {
        return new EnvelopeResult<T>(HttpStatusCode.Created, data);
    }

    /// <summary>
    /// 直接向响应写入错误 envelope，供中间件与认证处理器在管线早期使用。
    /// </summary>
    public static Task WriteErrorAsync(HttpContext context, HttpStatusCode status, ErrorCode code,
        string message, object? details = null)
    {
        var envelope = new ErrorEnvelope(false, code, message, ResolveTraceId(context), details);
        return WriteJsonAsync(context, status, envelope);
    }

    internal static Task WriteRateLimitAsync(HttpContext context, TimeSpan window, string message)
    {
        context.Response.Headers.RetryAfter = window.TotalSeconds.ToString(CultureInfo.InvariantCulture);
        return WriteErrorAsync(context, HttpStatusCode.TooManyRequests, ErrorCode.RateLimitExceeded, message);
    }

    internal static string ResolveTraceId(HttpContext context)
    {
        return Activity.Current?.Id ?? context.TraceIdentifier;
    }

    internal static Task WriteJsonAsync(HttpContext context, HttpStatusCode status, object payload)
    {
        context.Response.StatusCode = (int)status;
        context.Response.ContentType = "application/json; charset=utf-8";
        return JsonSerializer.SerializeAsync(context.Response.Body, payload, ContractJson.Options);
    }

    private sealed record SuccessEnvelope<T>(bool Succeed, T Data, string TraceId);

    private sealed record ErrorEnvelope(bool Succeed, ErrorCode Code, string Message, string TraceId,
        object? Details);

    private sealed class EnvelopeResult<T>(HttpStatusCode status, T data) : IResult
    {
        public Task ExecuteAsync(HttpContext httpContext)
        {
            var envelope = new SuccessEnvelope<T>(true, data, ResolveTraceId(httpContext));
            return WriteJsonAsync(httpContext, status, envelope);
        }
    }
}
