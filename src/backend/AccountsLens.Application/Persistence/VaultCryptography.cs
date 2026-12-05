using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using AccountsLens.Application.Services;
using AccountsLens.Application.Options;
using AccountsLens.Application.Persistence.Models;
using AccountsLens.Contracts.Vault;
using Microsoft.Extensions.Options;

namespace AccountsLens.Application.Persistence;

internal sealed class VaultCryptography(IOptions<VaultOptions> options)
{
    private const int NonceSize = 12;
    private const int TagSize = 16;
    private readonly byte[]? _key = options.Value.Key is { } key ? Convert.FromBase64String(key) : null;

    public bool Available => _key is not null;

    public byte[] Protect(ReadOnlySpan<byte> plaintext, string context)
    {
        using var aes = new AesGcm(_key ?? throw VaultErrors.Unavailable(), TagSize);
        var payload = new byte[NonceSize + plaintext.Length + TagSize];
        var nonce = payload.AsSpan(0, NonceSize);
        RandomNumberGenerator.Fill(nonce);

        aes.Encrypt(nonce, plaintext, payload.AsSpan(NonceSize, plaintext.Length),
            payload.AsSpan(NonceSize + plaintext.Length), Encoding.UTF8.GetBytes(context));
        return payload;
    }

    public byte[] Unprotect(byte[] payload, string context)
    {
        using var aes = new AesGcm(_key ?? throw VaultErrors.Unavailable(), TagSize);
        if (payload.Length < NonceSize + TagSize)
        {
            throw new CryptographicException("Invalid vault ciphertext.");
        }

        var plaintext = new byte[payload.Length - NonceSize - TagSize];
        aes.Decrypt(payload.AsSpan(0, NonceSize), payload.AsSpan(NonceSize, plaintext.Length),
            payload.AsSpan(NonceSize + plaintext.Length), plaintext, Encoding.UTF8.GetBytes(context));
        return plaintext;
    }

    public static string CredentialContext(VaultCredentialVersion version, Guid ownerId) =>
        CredentialContext(ownerId, version.AccountId, version.Kind, version.Id, version.Revision);

    public static string SshPublicKeyContext(Guid ownerId, Guid accountId, Guid versionId, long revision) =>
        CredentialContext(ownerId, accountId, CredentialKind.SshKeyPair, versionId, revision) + ":public";

    private static string CredentialContext(Guid ownerId, Guid accountId, CredentialKind kind, Guid versionId,
        long revision) =>
        string.Create(CultureInfo.InvariantCulture,
            $"vault:credential:1:{ownerId:N}:{accountId:N}:{kind}:{versionId:N}:{revision}");
}
