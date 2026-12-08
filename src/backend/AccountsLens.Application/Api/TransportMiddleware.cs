using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using AccountsLens.Application.Idempotency;
using AccountsLens.Application.Persistence.Caching;
using Microsoft.AspNetCore.Http.Features;
using StackExchange.Redis;

namespace AccountsLens.Application.Api;

/// <summary>Wrap the entire business pipeline, including authorization, exception mapping and replayed receipts.</summary>
internal sealed class TransportMiddleware(RequestDelegate next)
{
    private const int MaxWireBytes = 1024 * 1024;

    public async Task InvokeAsync(HttpContext context, ICacheRepository cache, TransportKeyStore store, TimeProvider clock)
    {
        var endpoint = context.GetEndpoint();
        var request = context.Request;
        var response = context.Response;
        if (!request.Path.StartsWithSegments("/api") || endpoint is null)
        {
            await next(context);
            return;
        }

        response.Headers.CacheControl = "no-store";
        if (endpoint.Metadata.GetMetadata<KeyExchange>() is not null)
        {
            LimitBody(context, 2048);
            await next(context);
            return;
        }

        var id = request.Headers["X-AL-Key"].ToString();
        var time = request.Headers["X-AL-Time"].ToString();
        var nonceText = request.Headers["X-AL-Nonce"].ToString();
        if (Decode(id, 16) is null || Decode(nonceText, 12) is not { } nonce ||
            Decode(request.Headers["X-AL-Tag"].ToString(), 16) is not { } tag ||
            !long.TryParse(time, NumberStyles.None, CultureInfo.InvariantCulture, out var timestamp))
        {
            response.StatusCode = 400;
            return;
        }

        byte[] cipher;
        try
        {
            cipher = await ReadCipherAsync(context);
        }
        catch (BadHttpRequestException ex)
        {
            response.StatusCode = ex.StatusCode;
            return;
        }
        catch (JsonException)
        {
            response.StatusCode = 400;
            return;
        }

        // Check lifetime after reading the body so slow uploads cannot extend a key's lifetime.
        var now = clock.GetUtcNow().ToUnixTimeSeconds();
        if (timestamp < now - 60 || timestamp > now + 60)
        {
            response.Headers["X-AL-Clock-Skew"] = "1";
            response.StatusCode = 400;
            return;
        }

        var target = context.Features.Get<IHttpRequestFeature>()!.RawTarget;
        var aad = $"al-v1\n{id}\n{time}\n{nonceText}\n{request.Method}\n{target}\n{request.Headers[IdempotencyMiddleware.HeaderName]}";
        TransportKeys? keys;
        try
        {
            keys = await store.LoadAsync(id);
        }
        catch (RedisException)
        {
            response.StatusCode = 503;
            return;
        }
        if (keys is null)
        {
            response.Headers["X-AL-Expired"] = "1";
            response.StatusCode = 400;
            return;
        }

        using var ownedKeys = keys;
        var plain = new byte[cipher.Length];
        try
        {
            try
            {
                using var aes = new AesGcm(keys.Request, 16);
                aes.Decrypt(nonce, cipher, tag, plain, Encoding.UTF8.GetBytes(aad));
                // Cover both sides of the clock window. Never run on an uncertain claim.
                if (!await cache.TryAddAsync($"transport:used:{id}:{nonceText}", true, TimeSpan.FromSeconds(125)))
                {
                    response.StatusCode = 409;
                    return;
                }
            }
            catch (AuthenticationTagMismatchException)
            {
                response.StatusCode = 400;
                return;
            }
            catch (RedisException)
            {
                response.StatusCode = 503;
                return;
            }

            await InvokeEncryptedAsync(context, plain, keys.Response, aad);
            if (endpoint.Metadata.GetMetadata<EndTransport>() is not null && response.StatusCode is >= 200 and < 300)
            {
                try
                {
                    await store.RemoveAsync(id);
                }
                catch (RedisException)
                {
                    // Logout has completed. The independent transport key still expires at its original TTL.
                    context.RequestServices.GetRequiredService<ILogger<TransportMiddleware>>()
                        .LogWarning("Could not retire the transport key after logout");
                }
            }
        }
        finally
        {
            CryptographicOperations.ZeroMemory(plain);
        }
    }

    private static void LimitBody(HttpContext context, long bytes)
    {
        if (context.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit &&
            (limit.MaxRequestBodySize is null || limit.MaxRequestBodySize > bytes))
            limit.MaxRequestBodySize = bytes;
    }

    // Canonical encoding prevents aliases for the same replay key.
    private static byte[]? Decode(string value, int length)
    {
        var bytes = new byte[length];
        return Convert.TryFromBase64String(value, bytes, out var count) && count == length &&
               Convert.ToBase64String(bytes) == value ? bytes : null;
    }

    private static async Task<byte[]> ReadCipherAsync(HttpContext context)
    {
        var request = context.Request;
        LimitBody(context, MaxWireBytes);
        if (request.ContentLength > MaxWireBytes)
            throw new BadHttpRequestException("Payload too large", 413);
        if (context.Features.Get<IHttpRequestBodyDetectionFeature>() is { CanHaveBody: false } ||
            request.ContentLength == 0)
            return [];
        if (!request.HasJsonContentType())
            throw new BadHttpRequestException("Expected JSON", 415);
        return await JsonSerializer.DeserializeAsync<byte[]>(request.Body, cancellationToken: context.RequestAborted)
               ?? throw new JsonException();
    }

    private async Task InvokeEncryptedAsync(HttpContext context, byte[] plain, byte[] key, string aad)
    {
        var request = context.Request;
        var response = context.Response;
        var input = request.Body;
        var length = request.ContentLength;
        var contentType = request.ContentType;
        var output = response.Body;
        using var body = new MemoryStream(plain, writable: false);
        using var buffer = new MemoryStream();
        request.Body = body;
        request.ContentLength = plain.Length;
        if (plain.Length > 0) request.ContentType = "application/json";
        response.Body = buffer;
        try
        {
            await next(context);
        }
        finally
        {
            request.Body = input;
            request.ContentLength = length;
            request.ContentType = contentType;
            response.Body = output;
        }

        var nonce = RandomNumberGenerator.GetBytes(12);
        var tag = new byte[16];
        var cipher = new byte[buffer.Length];
        using var aes = new AesGcm(key, 16);
        var bytes = buffer.GetBuffer().AsSpan(0, cipher.Length);
        aes.Encrypt(nonce, bytes, cipher, tag, Encoding.UTF8.GetBytes($"{aad}\n{response.StatusCode}"));
        CryptographicOperations.ZeroMemory(bytes);
        response.Headers["X-AL-Nonce"] = Convert.ToBase64String(nonce);
        response.Headers["X-AL-Tag"] = Convert.ToBase64String(tag);
        response.Headers.CacheControl = "no-store";
        response.ContentLength = null;
        if (cipher.Length > 0)
            await response.WriteAsJsonAsync(cipher, context.RequestAborted);
    }
}
