using AccountsLens.Contracts;

namespace AccountsLens.Application.Services;

// Only public messages may cross the API boundary.
internal sealed class BusinessException(ErrorCode code, string message) : Exception(message)
{
    public ErrorCode Code { get; } = code;
}
