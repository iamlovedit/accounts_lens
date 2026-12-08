using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AccountsLens.Application.Persistence.Caching;

namespace AccountsLens.Application.Api;

/// <summary>Only authenticated ciphertext crosses the Redis boundary, including for AOF and replicas.</summary>
internal sealed class TransportKeyProtector : IDisposable
{
    private const int NonceSize = 12, TagSize = 16, PairSize = 64;
    private readonly byte[] _wrappingKey = new byte[32];
    public int LifetimeSeconds { get; }

    public TransportKeyProtector(IConfiguration configuration)
    {
        LifetimeSeconds = configuration.GetValue("Transport:LifetimeSeconds", 900);
        if (LifetimeSeconds is < 30 or > 86400)
            throw new InvalidOperationException("Transport:LifetimeSeconds must be between 30 and 86400.");

        Span<byte> vault = stackalloc byte[32];
        try
        {
            if (!Convert.TryFromBase64String(configuration["Transport:WrappingKey"] ?? "", _wrappingKey, out var size)
                || size != _wrappingKey.Length)
                throw new InvalidOperationException("Transport:WrappingKey must contain 32 bytes encoded as Base64.");
            if (Convert.TryFromBase64String(configuration["Vault:Key"] ?? "", vault, out size) &&
                size == vault.Length && CryptographicOperations.FixedTimeEquals(vault, _wrappingKey))
                throw new InvalidOperationException("Transport:WrappingKey must be independent of Vault:Key.");
        }
        catch
        {
            Dispose();
            throw;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(vault);
        }
    }

    public byte[] Protect(string name, TransportKeys keys)
    {
        var packed = new byte[NonceSize + PairSize + TagSize];
        var nonce = packed.AsSpan(0, NonceSize);
        RandomNumberGenerator.Fill(nonce);
        Span<byte> plain = stackalloc byte[PairSize];
        try
        {
            keys.Request.CopyTo(plain);
            keys.Response.CopyTo(plain[32..]);
            using var aes = new AesGcm(_wrappingKey, TagSize);
            aes.Encrypt(nonce, plain, packed.AsSpan(NonceSize, PairSize), packed.AsSpan(NonceSize + PairSize),
                Encoding.UTF8.GetBytes(name));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
        return packed;
    }

    public TransportKeys? Unprotect(string name, byte[]? packed)
    {
        if (packed?.Length != NonceSize + PairSize + TagSize) return null;

        Span<byte> plain = stackalloc byte[PairSize];
        try
        {
            using var aes = new AesGcm(_wrappingKey, TagSize);
            aes.Decrypt(packed.AsSpan(0, NonceSize), packed.AsSpan(NonceSize, PairSize),
                packed.AsSpan(NonceSize + PairSize), plain, Encoding.UTF8.GetBytes(name));
            return new TransportKeys(plain[..32].ToArray(), plain[32..].ToArray());
        }
        catch (AuthenticationTagMismatchException)
        {
            return null;
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    public void Dispose() => CryptographicOperations.ZeroMemory(_wrappingKey);
}

internal sealed class TransportKeyStore(TransportKeyProtector protector, ICacheRepository cache)
{
    // Never read or migrate legacy plaintext records.
    private static string Name(string id) => "transport:wrapped:v1:" + id;
    public int LifetimeSeconds => protector.LifetimeSeconds;

    public Task SaveAsync(string id, TransportKeys keys) =>
        cache.SetAsync(Name(id), protector.Protect(Name(id), keys), TimeSpan.FromSeconds(LifetimeSeconds));

    public async Task<TransportKeys?> LoadAsync(string id)
    {
        try
        {
            return protector.Unprotect(Name(id), await cache.GetAsync<byte[]>(Name(id)));
        }
        catch (JsonException)
        {
            return null;
        }
    }

    public Task RemoveAsync(string id) => cache.RemoveAsync(Name(id));
}
