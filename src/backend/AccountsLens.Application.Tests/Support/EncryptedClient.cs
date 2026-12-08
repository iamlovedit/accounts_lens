using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace AccountsLens.Application.Tests.Support;

// Independent wire client for tests against the production HTTP pipeline.
internal sealed class EncryptedClient(string id, byte[] send, byte[] receive)
{
    public static async Task<EncryptedClient> ConnectAsync(HttpClient http)
    {
        using var local = ECDiffieHellman.Create(ECCurve.NamedCurves.nistP256);
        var q = local.ExportParameters(false).Q;
        byte[] publicKey = [4, .. q.X!, .. q.Y!];
        using var response = await http.PostAsJsonAsync("/api/v1/transport/keys", new { publicKey });
        response.EnsureSuccessStatusCode();
        var data = await response.Content.ReadFromJsonAsync<JsonElement>();
        var id = data.GetProperty("keyId").GetString()!;
        var point = data.GetProperty("publicKey").GetBytesFromBase64();
        using var peer = ECDiffieHellman.Create(new ECParameters
        {
            Curve = ECCurve.NamedCurves.nistP256,
            Q = new ECPoint { X = point[1..33], Y = point[33..] }
        });
        var secret = local.DeriveRawSecretAgreement(peer.PublicKey);
        byte[] Key(string direction) => HKDF.DeriveKey(HashAlgorithmName.SHA256, secret, 32,
            Convert.FromBase64String(id), Encoding.UTF8.GetBytes("al-v1/" + direction));
        return new EncryptedClient(id, Key("request"), Key("response"));
    }

    public (HttpRequestMessage Request, string Aad) Seal(HttpMethod method, string path, string json = "",
        byte[]? nonce = null, int age = 0, string idempotency = "")
    {
        nonce ??= RandomNumberGenerator.GetBytes(12);
        var time = (DateTimeOffset.UtcNow.ToUnixTimeSeconds() - age).ToString();
        var encoded = Convert.ToBase64String(nonce);
        var aad = $"al-v1\n{id}\n{time}\n{encoded}\n{method}\n{path}\n{idempotency}";
        var plain = Encoding.UTF8.GetBytes(json);
        var cipher = new byte[plain.Length];
        var tag = new byte[16];
        using var aes = new AesGcm(send, 16);
        aes.Encrypt(nonce, plain, cipher, tag, Encoding.UTF8.GetBytes(aad));
        var request = new HttpRequestMessage(method, path);
        request.Headers.Add("X-AL-Key", id);
        request.Headers.Add("X-AL-Time", time);
        request.Headers.Add("X-AL-Nonce", encoded);
        request.Headers.Add("X-AL-Tag", Convert.ToBase64String(tag));
        if (cipher.Length > 0)
            request.Content = new StringContent(JsonSerializer.Serialize(cipher), Encoding.UTF8, "application/json");
        return (request, aad);
    }

    public async Task OpenAsync(HttpResponseMessage response, string aad)
    {
        Assert.True(response.Headers.CacheControl?.NoStore);
        var text = await response.Content.ReadAsStringAsync();
        var cipher = text.Length == 0 ? [] : JsonSerializer.Deserialize<byte[]>(text)!;
        byte[] Header(string name) => Convert.FromBase64String(response.Headers.GetValues(name).Single());
        var plain = new byte[cipher.Length];
        using var aes = new AesGcm(receive, 16);
        aes.Decrypt(Header("X-AL-Nonce"), cipher, Header("X-AL-Tag"), plain,
            Encoding.UTF8.GetBytes($"{aad}\n{(int)response.StatusCode}"));
        response.Content.Dispose();
        response.Content = new StringContent(Encoding.UTF8.GetString(plain), Encoding.UTF8, "application/json");
    }
}

internal sealed class EncryptedHandler(HttpClient handshake) : DelegatingHandler(new HttpClientHandler())
{
    private readonly Lock _gate = new();
    private Task<EncryptedClient>? _keys;

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
    {
        var uri = request.RequestUri!;
        if (!uri.AbsolutePath.StartsWith("/api/v1/", StringComparison.Ordinal))
            return await base.SendAsync(request, token);

        Task<EncryptedClient> negotiation;
        lock (_gate) negotiation = _keys ??= EncryptedClient.ConnectAsync(handshake);
        var client = await negotiation.WaitAsync(token);
        var json = request.Content is null ? "" : await request.Content.ReadAsStringAsync(token);
        var key = request.Headers.TryGetValues("Idempotency-Key", out var values) ? values.Single() : "";
        var (wire, aad) = client.Seal(request.Method, uri.PathAndQuery, json, idempotency: key);
        using var owned = wire;
        wire.RequestUri = uri;
        foreach (var header in request.Headers)
            wire.Headers.TryAddWithoutValidation(header.Key, header.Value);
        var response = await base.SendAsync(wire, token);
        await client.OpenAsync(response, aad);
        if (uri.AbsolutePath.EndsWith("/auth/logout", StringComparison.Ordinal) && response.IsSuccessStatusCode)
            lock (_gate) _keys = null;
        return response;
    }
}
