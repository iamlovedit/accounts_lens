using System.Text.Json;
using System.Text.Json.Serialization;
using AccountsLens.Application.Auth;
using AccountsLens.Application.Persistence.Caching;
using AccountsLens.Contracts.Auth;

namespace AccountsLens.Application.Services;

internal enum PasskeyPurpose { Login, Unlock, Register, VaultDelete }

internal sealed class PasskeyChallenges(ICacheRepository cache, ICurrentUser current)
{
    internal sealed record VaultDeletion(Guid AccountId, long Revision);
    internal sealed record Challenge(string Options, string? Name,
        [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] VaultDeletion? Deletion = null);
    private static readonly TimeSpan Lifetime = TimeSpan.FromMinutes(5);

    private string Key(PasskeyPurpose purpose, Guid id, Guid? accountId)
    {
        var prefix = $"passkey:{purpose}:{id:N}";
        if (purpose == PasskeyPurpose.Login) return prefix;
        var session = current.SessionId ?? throw new InvalidOperationException("Session required.");
        var key = $"{prefix}:{current.UserId:N}:{Fingerprint.Hex(session)}";
        return accountId is null ? key : $"{key}:{accountId:N}";
    }

    public async Task<PasskeyOptions> IssueAsync(PasskeyPurpose purpose, string options, string? name = null,
        VaultDeletion? deletion = null)
    {
        var id = Guid.NewGuid();
        await cache.SetAsync(Key(purpose, id, deletion?.AccountId), new Challenge(options, name, deletion), Lifetime);
        return new PasskeyOptions(id, JsonSerializer.Deserialize<JsonElement>(options));
    }

    public Task<Challenge?> TakeAsync(PasskeyPurpose purpose, Guid id, Guid? accountId = null) =>
        cache.TakeAsync<Challenge>(Key(purpose, id, accountId));
}
