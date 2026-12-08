using System.Globalization;
using System.Threading.RateLimiting;

namespace AccountsLens.Application.Api;

internal sealed class TransportRateLimitMiddleware(RequestDelegate next, PartitionedRateLimiter<string> limiter)
{
    public Task InvokeAsync(HttpContext context)
    {
        if (!context.Request.Path.StartsWithSegments("/api")) return next(context);

        var ip = context.Connection.RemoteIpAddress;
        var partition = (ip?.IsIPv4MappedToIPv6 == true ? ip.MapToIPv4() : ip)?.ToString() ?? "unknown";
        using var lease = limiter.AttemptAcquire(partition);
        if (lease.IsAcquired) return next(context);

        var seconds = lease.TryGetMetadata(MetadataName.RetryAfter, out var delay)
            ? Math.Max(1, (int)Math.Ceiling(delay.TotalSeconds)) : 60;
        context.Response.StatusCode = StatusCodes.Status429TooManyRequests;
        context.Response.Headers.RetryAfter = seconds.ToString(CultureInfo.InvariantCulture);
        context.Response.Headers.CacheControl = "no-store";
        return Task.CompletedTask;
    }
}
