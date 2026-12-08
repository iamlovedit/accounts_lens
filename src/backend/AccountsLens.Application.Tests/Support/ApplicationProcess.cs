using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using AccountsLens.Application.Persistence;

namespace AccountsLens.Application.Tests.Support;

public sealed class ApplicationProcess : IAsyncDisposable
{
    private static readonly string WrappingKey = Convert.ToBase64String(System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));
    private readonly Process _process;
    private readonly ConcurrentQueue<string> _output = new();
    private readonly TaskCompletionSource _listening = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public HttpClient Client { get; }
    public HttpClient RawClient { get; }
    public bool HasStartedListening => _listening.Task.IsCompletedSuccessfully;
    public string Output => string.Join(Environment.NewLine, _output);

    public ApplicationProcess(string connectionString, string environment = "Production",
        IDictionary<string, string>? environmentOverrides = null)
    {
        var root = new DirectoryInfo(AppContext.BaseDirectory);
        while (root is not null && !File.Exists(Path.Combine(root.FullName, "src/backend/AccountsLens.slnx")))
        {
            root = root.Parent;
        }

        if (root is null)
        {
            throw new InvalidOperationException("Cannot locate the backend solution for process tests.");
        }

        var configuration = typeof(AccountsLensDbContext).Assembly
            .GetCustomAttribute<AssemblyConfigurationAttribute>()!.Configuration;
        var applicationDirectory = Path.Combine(root.FullName, "src/backend/AccountsLens.Application");
        var assemblyPath = Path.Combine(applicationDirectory, "bin", configuration, "net10.0/AccountsLens.Application.dll");
        using var portReservation = new TcpListener(IPAddress.Loopback, 0);
        portReservation.Start();
        var port = ((IPEndPoint)portReservation.LocalEndpoint).Port;
        portReservation.Stop();
        var address = $"http://127.0.0.1:{port}";
        RawClient = new HttpClient { BaseAddress = new Uri(address), Timeout = TimeSpan.FromSeconds(10) };
        RawClient.DefaultRequestHeaders.Add("Origin", address);
        Client = new HttpClient(new EncryptedHandler(RawClient))
        {
            BaseAddress = RawClient.BaseAddress, Timeout = RawClient.Timeout
        };

        var startInfo = new ProcessStartInfo("dotnet")
        {
            WorkingDirectory = applicationDirectory,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false
        };
        startInfo.ArgumentList.Add(assemblyPath);
        startInfo.Environment["ASPNETCORE_ENVIRONMENT"] = environment;
        startInfo.Environment["DOTNET_ENVIRONMENT"] = environment;
        startInfo.Environment["ASPNETCORE_URLS"] = address;
        startInfo.Environment["Transport__WrappingKey"] = WrappingKey;
        startInfo.Environment["ConnectionStrings__Postgres"] = connectionString;
        startInfo.Environment["ConnectionStrings__Redis"] =
            Environment.GetEnvironmentVariable("ACCOUNTS_LENS_TEST_REDIS") ?? "localhost:6379";
        startInfo.Environment["DevelopmentSeed__RunOnStartup"] = "false";
        startInfo.Environment["Database__ConnectionTimeoutSeconds"] = "1";
        startInfo.Environment["Database__CommandTimeoutSeconds"] = "2";
        startInfo.Environment["Database__MaxRetryCount"] = "0";
        startInfo.Environment["HealthChecks__TimeoutSeconds"] = "2";
        if (environmentOverrides is not null)
        {
            foreach (var setting in environmentOverrides)
            {
                startInfo.Environment[setting.Key] = setting.Value;
            }
        }
        _process = new Process { StartInfo = startInfo, EnableRaisingEvents = true };
        _process.OutputDataReceived += (_, args) => Capture(args.Data);
        _process.ErrorDataReceived += (_, args) => Capture(args.Data);
        _process.Start();
        _process.BeginOutputReadLine();
        _process.BeginErrorReadLine();
    }

    public async Task WaitUntilListeningAsync()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        var exit = _process.WaitForExitAsync(timeout.Token);
        var completed = await Task.WhenAny(_listening.Task, exit).WaitAsync(timeout.Token);
        if (completed == exit)
        {
            throw new InvalidOperationException($"Application exited before listening. {Output}");
        }
    }

    public async Task<int> WaitForExitAsync()
    {
        using var timeout = new CancellationTokenSource(TimeSpan.FromSeconds(20));
        await _process.WaitForExitAsync(timeout.Token);
        return _process.ExitCode;
    }

    public async ValueTask DisposeAsync()
    {
        if (!_process.HasExited)
        {
            _process.Kill(entireProcessTree: true);
            await _process.WaitForExitAsync();
        }

        Client.Dispose();
        RawClient.Dispose();
        _process.Dispose();
    }

    private void Capture(string? line)
    {
        if (line is null)
        {
            return;
        }

        _output.Enqueue(line);
        if (line.Contains("Now listening on:", StringComparison.Ordinal))
        {
            _listening.TrySetResult();
        }
    }
}
