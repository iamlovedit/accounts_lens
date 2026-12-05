using System.Security.Cryptography;
using System.Text;

namespace AccountsLens.Application.Auth;

internal static class Fingerprint
{
    public static byte[] Hash(string value) => SHA256.HashData(Encoding.UTF8.GetBytes(value));

    public static string Hex(string value) => Convert.ToHexString(Hash(value));
}
