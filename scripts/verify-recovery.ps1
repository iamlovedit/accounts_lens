# Run after a Debug build. Only pause containers created by this invocation.
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $true
$app = Join-Path $PSScriptRoot '../src/backend/AccountsLens.Application'
$assembly = Join-Path $app 'bin/Debug/net10.0/AccountsLens.Application.dll'
if (!(Test-Path $assembly)) { throw 'Build the backend first.' }
$containers = @()
$previousPassword = $env:POSTGRES_PASSWORD
$process = $null

function Wait-Health([string]$path, [int]$expected) {
    $deadline = [DateTime]::UtcNow.AddSeconds(40)
    do {
        if ($process.HasExited) { throw 'API exited during recovery check.' }
        try {
            $response = Invoke-WebRequest "$url$path" -SkipHttpErrorCheck -TimeoutSec 5 -NoProxy
            if ($response.StatusCode -eq $expected) { return }
        }
        catch { }
        Start-Sleep -Milliseconds 250
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "$path did not return $expected"
}

try {
    $env:POSTGRES_PASSWORD = [Guid]::NewGuid().ToString('N')
    $pg = docker run -d --rm -e POSTGRES_PASSWORD -p 127.0.0.1::5432 postgres:17-alpine
    $containers += $pg
    $redis = docker run -d --rm -p 127.0.0.1::6379 redis:7-alpine
    $containers += $redis
    $port = (docker port $pg 5432/tcp).Split(':')[-1]
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    $listener.Start()
    $url = "http://127.0.0.1:$($listener.LocalEndpoint.Port)"
    $listener.Stop()
    $start = [Diagnostics.ProcessStartInfo]::new('dotnet')
    $start.ArgumentList.Add($assembly)
    $start.WorkingDirectory = $app
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $start.Environment['ASPNETCORE_URLS'] = $url
    $start.Environment['ASPNETCORE_ENVIRONMENT'] = 'Production'
    $start.Environment['DOTNET_ENVIRONMENT'] = 'Production'
    $start.Environment['ConnectionStrings__Postgres'] = "Host=127.0.0.1;Port=$port;Database=postgres;Username=postgres;Password=$env:POSTGRES_PASSWORD"
    $start.Environment['Transport__WrappingKey'] = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    $start.Environment['ConnectionStrings__Redis'] = docker port $redis 6379/tcp
    $start.Environment['HealthChecks__TimeoutSeconds'] = '1'
    $start.Environment['Database__ConnectionTimeoutSeconds'] = '2'
    $start.Environment['Database__CommandTimeoutSeconds'] = '2'
    $start.Environment['Database__MaxRetryCount'] = '0'
    $deadline = [DateTime]::UtcNow.AddSeconds(40)
    while ($true) {
        $ready = docker exec $pg sh -c 'pg_isready -h 127.0.0.1 -U postgres || true'
        if ($ready -match 'accepting connections') { break }
        if ([DateTime]::UtcNow -gt $deadline) { throw 'PostgreSQL startup timed out.' }
        Start-Sleep -Milliseconds 250
    }
    $process = [Diagnostics.Process]::Start($start)
    $process.BeginOutputReadLine()
    $process.BeginErrorReadLine()
    Wait-Health '/health/ready' 200
    foreach ($container in $containers) {
        docker pause $container | Out-Null
        try {
            Wait-Health '/health/ready' 503
            Wait-Health '/health' 503
            Wait-Health '/health/live' 200
        }
        finally { docker unpause $container | Out-Null }
        Wait-Health '/health/ready' 200
        Wait-Health '/health' 200
    }
    Write-Host 'PostgreSQL and Redis readiness recovered without restarting the API.'
}
finally {
    $env:POSTGRES_PASSWORD = $previousPassword
    if ($process) {
        if (!$process.HasExited) { $process.Kill($true) }
        $process.WaitForExit()
        $process.Dispose()
    }
    foreach ($container in $containers) { docker rm -fv $container | Out-Null }
}
