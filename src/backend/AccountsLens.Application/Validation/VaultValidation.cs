using AccountsLens.Application.Auth;
using AccountsLens.Contracts.Vault;
using FluentValidation;

namespace AccountsLens.Application.Validation;

internal static class VaultValidation
{
    public static IRuleBuilderOptions<T, string?> ValidDisplayName<T>(this IRuleBuilder<T, string?> rule) =>
        rule.Must(IsPrintable).MaximumLength(120)
            .WithMessage("请输入有效的显示名称");

    public static IRuleBuilderOptions<T, string?> ValidNote<T>(this IRuleBuilder<T, string?> rule) =>
        rule
            .MaximumLength(1000).WithMessage("备注不能超过 1000 个字符")
            .Must(IsNoteText).WithMessage("备注包含无效字符");

    public static IRuleBuilderOptions<T, string?> ValidProvider<T>(this IRuleBuilder<T, string?> rule) =>
        rule.NotEmpty().MaximumLength(48).Matches(ProviderPattern)
            .WithMessage("平台代码只能包含小写字母、数字和连字符");

    public static IRuleBuilderOptions<T, string?> ValidLoginName<T>(this IRuleBuilder<T, string?> rule) =>
        rule.Must(IsPrintable).MaximumLength(320)
            .WithMessage("请输入有效的登录名");

    private const string ProviderPattern = @"\A[a-z0-9]+(?:-[a-z0-9]+)*\z";

    private static bool IsPrintable(string? value) =>
        !string.IsNullOrWhiteSpace(value) && !value.Any(char.IsControl);

    private static bool IsNoteText(string? value) =>
        value is null || value.All(character => !char.IsControl(character) || character is '\r' or '\n' or '\t');
}

internal sealed class CreateVaultAccountValidator : AbstractValidator<CreateVaultAccount>
{
    public CreateVaultAccountValidator()
    {
        RuleFor(request => request.DisplayName).ValidDisplayName();
        RuleFor(request => request.Note).ValidNote();
        RuleFor(request => request.Kind).IsInEnum();
        When(request => request.Kind == VaultAccountKind.Website, () =>
        {
            RuleFor(request => request.SshKey).Null().WithMessage("网站账号不能保存 SSH 密钥");
            RuleFor(request => request.Provider).ValidProvider();
            RuleFor(request => request.LoginName).ValidLoginName();
            RuleFor(request => request.Password).Length(1, 4096).When(request => request.Password is not null);
            RuleFor(request => request.Totp!).SetValidator(new TotpCredentialValidator());
        });
        When(request => request.Kind == VaultAccountKind.SshKey, () =>
        {
            RuleFor(request => request.SshKey!).NotNull().WithMessage("请提交 SSH 公钥和私钥")
                .SetValidator(new SshKeyPairValidator());
            RuleFor(request => request).Must(request => request.Provider is null && request.LoginName is null &&
                request.Password is null && request.Totp is null)
                .OverridePropertyName("kind").WithMessage("SSH 密钥条目不能包含网站账号字段");
        });
    }
}

internal sealed class UpdateVaultAccountValidator : AbstractValidator<UpdateVaultAccount>
{
    public UpdateVaultAccountValidator()
    {
        RuleFor(request => request.ExpectedRevision).GreaterThan(0);
        RuleFor(request => request.Provider).ValidProvider().When(request => request.Provider is not null);
        RuleFor(request => request.DisplayName).ValidDisplayName().When(request => request.DisplayName is not null);
        RuleFor(request => request.Note).ValidNote();
        RuleFor(request => request.LoginName).ValidLoginName().When(request => request.LoginName is not null);
        RuleFor(request => request.Password!.Value).Length(1, 4096)
            .When(request => request.Password?.Value is not null);
        RuleFor(request => request.Totp!.Value!).SetValidator(new TotpCredentialValidator())
            .When(request => request.Totp?.Value is not null);
        RuleFor(request => request.SshKey!).SetValidator(new SshKeyPairValidator());
        RuleFor(request => request).Must(request => request.Provider is not null || request.DisplayName is not null ||
            request.LoginName is not null || request.Password is not null || request.Totp is not null ||
            request.IsStarred is not null || request.SshKey is not null || request.Note is not null)
            .OverridePropertyName("changes").WithMessage("请提交至少一项修改");
    }
}

internal sealed class SshKeyPairValidator : AbstractValidator<SshKeyPair>
{
    public SshKeyPairValidator()
    {
        RuleFor(pair => pair.PublicKey).NotEmpty().MaximumLength(8192)
            .WithMessage("SSH 公钥长度不能超过 8192 个字符");
        RuleFor(pair => pair.PrivateKey).NotEmpty().MaximumLength(32768)
            .WithMessage("SSH 私钥长度不能超过 32768 个字符");
    }
}

internal sealed class TotpCredentialValidator : AbstractValidator<TotpCredential>
{
    public TotpCredentialValidator()
    {
        RuleFor(credential => credential.Secret).Must(VaultTotp.IsValidSecret)
            .WithMessage("请输入有效的 Base32 种子，解码后至少 16 字节");
        RuleFor(credential => credential.Algorithm).IsInEnum();
        RuleFor(credential => credential.Digits).Must(digits => digits is 6 or 8)
            .WithMessage("验证码位数必须是 6 或 8");
        RuleFor(credential => credential.PeriodSeconds).InclusiveBetween(15, 120);
    }
}

internal sealed class DeleteVaultAccountValidator : AbstractValidator<DeleteVaultAccount>
{
    public DeleteVaultAccountValidator()
    {
        RuleFor(request => request.ExpectedRevision).GreaterThan(0);
        RuleFor(request => request.CurrentPassword)
            .Must(password => !string.IsNullOrEmpty(password) && password.Length <= 4096)
            .WithMessage("请输入本站登录密码");
    }
}

internal sealed class StartVaultAccountDeletionValidator : AbstractValidator<StartVaultAccountDeletion>
{
    public StartVaultAccountDeletionValidator() => RuleFor(request => request.ExpectedRevision).GreaterThan(0);
}

internal sealed class UnlockVaultValidator : AbstractValidator<UnlockVault>
{
    public UnlockVaultValidator()
    {
        RuleFor(request => request.Password).NotEmpty().MaximumLength(4096)
            .WithMessage("请输入本站登录密码");
    }
}
