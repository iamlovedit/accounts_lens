using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Contracts;

namespace AccountsLens.Application.Services;

internal static class VerificationAttempts
{
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(1);

    public static async Task CheckAttemptsAsync(this ICacheRepository cache, string purpose, Guid userId,
        string message = "验证请求过于频繁，请稍后再试")
    {
        if (await cache.IncrementAsync($"{purpose}:{userId:N}", Window) > 5)
            throw new BusinessException(ErrorCode.RateLimitExceeded, message);
    }
}
