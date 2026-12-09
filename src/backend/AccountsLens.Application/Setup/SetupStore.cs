using System.Security.Cryptography;
using System.Text.Json;

namespace AccountsLens.Application.Setup;

internal sealed record Installation(Guid AdminId, Dictionary<string, string?> Settings);

internal sealed class SetupStore(string directory)
{
    private string PathFor(string name) => Path.Combine(directory, name);
    private string Key => PathFor("master.key");
    private string Token => PathFor("setup.token");
    private string Pending => PathFor("installation.pending");
    private string Completed => PathFor("installation.enc");
    public bool Installed => File.Exists(Completed);
    public bool HasPending => File.Exists(Pending);
    public bool HasState => Installed || HasPending || File.Exists(Key) || File.Exists(Token);

    public IDisposable Lock()
    {
        if (OperatingSystem.IsWindows()) Directory.CreateDirectory(directory);
        else Directory.CreateDirectory(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return new FileStream(PathFor("setup.lock"), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
    }

    private static void Write(string path, byte[] bytes)
    {
        var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        var temp = path + "." + Guid.NewGuid().ToString("N");
        using (var file = new FileStream(temp, options))
        {
            file.Write(bytes);
            file.Flush(true);
        }
        File.Move(temp, path);
    }

    public string Prepare()
    {
        if (Installed || HasPending) throw new InvalidOperationException("Installation already started.");
        if (!File.Exists(Token))
        {
            if (File.Exists(Key)) throw new InvalidOperationException("Missing installation files. Restore the data directory.");
            Write(Token, System.Text.Encoding.ASCII.GetBytes(Convert.ToHexString(RandomNumberGenerator.GetBytes(32)) + "\n"));
        }
        if (!File.Exists(Key)) Write(Key, RandomNumberGenerator.GetBytes(32));
        var token = File.ReadAllText(Token).Trim();
        if (token.Length != 64) throw new InvalidOperationException("Invalid setup token file.");
        return token;
    }

    public void Stage(Installation installation)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(installation);
        var nonce = RandomNumberGenerator.GetBytes(12);
        var tag = new byte[16];
        var cipher = new byte[bytes.Length];
        using var aes = new AesGcm(File.ReadAllBytes(Key), tag.Length);
        aes.Encrypt(nonce, bytes, cipher, tag, "accounts-lens/setup/v1"u8);
        Write(Pending, [.. nonce, .. tag, .. cipher]);
    }

    public Installation Read(bool pending = false)
    {
        var data = File.ReadAllBytes(pending ? Pending : Completed);
        var bytes = new byte[data.Length - 28];
        using var aes = new AesGcm(File.ReadAllBytes(Key), 16);
        aes.Decrypt(data.AsSpan(0, 12), data.AsSpan(28), data.AsSpan(12, 16), bytes, "accounts-lens/setup/v1"u8);
        return JsonSerializer.Deserialize<Installation>(bytes)!;
    }

    public void Finish()
    {
        File.Move(Pending, Completed);
        File.Delete(Token);
    }

    public void DiscardPending() => File.Delete(Pending);
}
