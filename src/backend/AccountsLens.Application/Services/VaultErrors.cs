using AccountsLens.Contracts;

namespace AccountsLens.Application.Services;

internal static class VaultErrors
{
    public static BusinessException Unavailable() =>
        new(ErrorCode.VaultUnavailable, "凭据库密钥不可用");

    public static BusinessException Locked() =>
        new(ErrorCode.VaultLocked, "请先验证本站登录密码");

    public static BusinessException AccountNotFound() =>
        new(ErrorCode.VaultAccountNotFound, "账号不存在");

    public static BusinessException CredentialNotFound() =>
        new(ErrorCode.VaultCredentialNotFound, "凭据版本不存在或不可读取");

    public static BusinessException RevisionConflict() =>
        new(ErrorCode.ConcurrencyConflict, "账号已修改，请刷新后重试");

    public static BusinessException InvalidSshKeyPair() =>
        new(ErrorCode.InvalidRequest, "请输入有效且配对的 SSH 公钥和私钥");

    public static BusinessException InvalidAccountFields() =>
        new(ErrorCode.InvalidRequest, "提交的字段与条目类型不符");
}
