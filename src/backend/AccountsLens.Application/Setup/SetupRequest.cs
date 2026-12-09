using System.ComponentModel.DataAnnotations;
using System.Security.Cryptography;
using AccountsLens.Application.Options;
using Npgsql;
using StackExchange.Redis;

namespace AccountsLens.Application.Setup;

internal sealed class SetupError(string message) : Exception(message);

internal sealed class SetupRequest
{
    public string? PgHost { get; init; }
    public int PgPort { get; init; }
    public string? Database { get; init; }
    public string? PgUser { get; init; }
    public string? PgPassword { get; init; }
    public bool PgTls { get; init; }
    public string? RedisHost { get; init; }
    public int RedisPort { get; init; }
    public int RedisDb { get; init; }
    public string? RedisUser { get; init; }
    public string? RedisPassword { get; init; }
    public bool RedisTls { get; init; }
    public string? Origin { get; init; }
    public string? Email { get; init; }
    public string? Password { get; init; }
    public string? Confirm { get; init; }

    public string AdminEmail()
    {
        var email = Email?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(email) || email.Length > 256 || !new EmailAddressAttribute().IsValid(email)
            || email.Any(char.IsWhiteSpace)) throw new SetupError("请填写有效邮箱。");
        if (string.IsNullOrWhiteSpace(Password) || Password.Length is < 12 or > 128 || Password != Confirm)
            throw new SetupError("请两次输入相同的密码，长度为 12 至 128 个字符。");
        return email;
    }

    private static string Host(string? value, int port)
    {
        if (port is < 1 or > 65535 || Uri.CheckHostName(value) == UriHostNameType.Unknown)
            throw new SetupError("请检查主机名和端口。");
        return value!;
    }

    public string Postgres()
    {
        if (string.IsNullOrWhiteSpace(Database) || string.IsNullOrWhiteSpace(PgUser))
            throw new SetupError("请填写数据库名和用户名。");
        return new NpgsqlConnectionStringBuilder
        {
            Host = Host(PgHost, PgPort), Port = PgPort, Database = Database, Username = PgUser,
            Password = PgPassword, SslMode = PgTls ? SslMode.VerifyFull : SslMode.Prefer
        }.ConnectionString;
    }

    public string Redis()
    {
        if (RedisDb < 0 || RedisPassword?.Contains(',') == true || RedisUser?.Contains(',') == true)
            throw new SetupError("Redis 库编号不能为负数，用户名和密码不能包含逗号。");
        var options = new ConfigurationOptions
        {
            DefaultDatabase = RedisDb, Ssl = RedisTls,
            User = string.IsNullOrEmpty(RedisUser) ? null : RedisUser,
            Password = string.IsNullOrEmpty(RedisPassword) ? null : RedisPassword
        };
        options.EndPoints.Add(Host(RedisHost, RedisPort), RedisPort);
        return options.ToString(includePassword: true);
    }

    public Dictionary<string, string?> Settings()
    {
        var origin = Origin?.Trim();
        try { _ = new PasskeySite(origin); }
        catch (InvalidOperationException) { throw new SetupError("通行密钥需要 HTTPS 来源，不含路径或末尾斜杠。本机可用 http://localhost 加端口。"); }
        return new()
        {
            ["ConnectionStrings:Postgres"] = Postgres(), ["ConnectionStrings:Redis"] = Redis(),
            ["Vault:Key"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
            ["Transport:WrappingKey"] = Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)),
            ["Passkeys:Origin"] = origin
        };
    }
}
