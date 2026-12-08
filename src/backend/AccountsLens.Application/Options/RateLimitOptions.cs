using System.ComponentModel.DataAnnotations;

namespace AccountsLens.Application.Options;

/// <summary>
/// 登录接口限流配置（specs/backend/api-design.md「认证与会话」）。非法参数阻止启动。
/// </summary>
public sealed class RateLimitOptions
{
    public const string SectionName = "RateLimit";

    [Range(1, 100_000)] public int TransportPermitLimit { get; init; } = 300;

    /// <summary>同一客户端 IP 在一个窗口内允许的登录请求数。</summary>
    [Range(1, 1_000)]
    public int LoginPermitLimit { get; init; } = 5;

    /// <summary>登录限流窗口长度（秒）。</summary>
    [Range(1, 3_600)]
    public int LoginWindowSeconds { get; init; } = 60;
}
