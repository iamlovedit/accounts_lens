using System.Security.Cryptography;
using AccountsLens.Application.Idempotency;

namespace AccountsLens.Application.Api;

internal sealed class KeyExchange;
internal sealed class EndTransport;
internal sealed record ClientKey(byte[] PublicKey);
internal sealed record TransportKeys(byte[] Request, byte[] Response) : IDisposable
{
    public void Dispose()
    {
        CryptographicOperations.ZeroMemory(Request);
        CryptographicOperations.ZeroMemory(Response);
    }
}

internal static class TransportHandshake
{
    public static void MapTransportKeys(this RouteGroupBuilder group) =>
        group.MapPost("/transport/keys", ExchangeAsync)
            .WithMetadata(new KeyExchange(), new SensitiveResponse(), new IdempotencyMiddleware.Bypass())
            .AllowAnonymous().RequireRateLimiting("transport");

    private static async Task<IResult> ExchangeAsync(ClientKey input, TransportKeyStore store, TimeProvider clock)
    {
        if (input.PublicKey is not { Length: 65 } point || point[0] != 4)
            return Results.BadRequest();

        using var local = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        byte[] secret;
        try
        {
            using var peer = ECDiffieHellman.Create(new ECParameters
            {
                Curve = ECCurve.NamedCurves.nistP256,
                Q = new ECPoint { X = point[1..33], Y = point[33..] }
            });
            secret = local.DeriveRawSecretAgreement(peer.PublicKey);
        }
        catch (Exception ex) when (ex is CryptographicException or ArgumentException)
        {
            return Results.BadRequest();
        }

        var salt = RandomNumberGenerator.GetBytes(16);
        var keyId = Convert.ToBase64String(salt);
        TransportKeys keys;
        try
        {
            keys = new TransportKeys(
                HKDF.DeriveKey(HashAlgorithmName.SHA256, secret, 32, salt, "al-v1/request"u8.ToArray()),
                HKDF.DeriveKey(HashAlgorithmName.SHA256, secret, 32, salt, "al-v1/response"u8.ToArray()));
        }
        finally
        {
            CryptographicOperations.ZeroMemory(secret);
        }

        var expiresIn = store.LifetimeSeconds;
        using (keys) await store.SaveAsync(keyId, keys);
        var q = local.ExportParameters(false).Q;
        byte[] publicKey = [4, .. q.X!, .. q.Y!];
        return Results.Json(new { publicKey, keyId, serverTime = clock.GetUtcNow().ToUnixTimeSeconds(), expiresIn });
    }
}
