# Windows PowerShell 5.1. No elevation, registry edits, PATH changes or npm.
param([string]$Action = 'start')
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
if ($Action -notin @('start', 'check', 'stop', 'uninstall') -or $args.Count) {
    Write-Host 'Usage: .\install.cmd [start|check|stop|uninstall]'
    exit 2
}
if (-not $env:LOCALAPPDATA -or -not [IO.Path]::IsPathRooted($env:LOCALAPPDATA)) {
    Write-Host 'Session Graph needs a writable Windows user profile (LOCALAPPDATA).'
    exit 2
}
$homeDir = Join-Path $env:LOCALAPPDATA 'SessionGraph-Standalone'
$runtime = $homeDir + '.runtime'
$portable = Join-Path $runtime 'node.exe'
$receipt = Join-Path $runtime 'installed-by-session-graph.txt'
$version = '24.20.0'
$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
# https://nodejs.org/dist/v24.20.0/SHASUMS256.txt
$pins = @{
    AMD64 = @('x64', '6cac9ffbca8f6a47091e4b5c772e0606049c3871cb67d900c0cedde630e545ba', '5c976096e04e5c2c1f091938926234cc9fbebfe9787ddd149351b3b0ecc707b5')
    ARM64 = @('arm64', '31c6799744de8a54601643098040c68c3697e56c94e407d61d0e5fa5f34191d7', '92949e7764e56e305cb84ea3d575912e822c79e85599362e8d408b04b9ffd326')
}
$pin = $pins[$arch]
function Assert-PlainPath([string]$Path) {
    if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) {
        throw 'Session Graph will not follow a link or junction in its installation.'
    }
}
function Assert-PortableNode {
    Assert-PlainPath $runtime
    Assert-PlainPath $receipt
    Assert-PlainPath $portable
    if (-not $pin -or [IO.File]::ReadAllText($receipt) -ne "session-graph-v1 $($pin[2])" -or
        (Get-FileHash -LiteralPath $portable -Algorithm SHA256).Hash -ne $pin[2]) {
        throw 'Portable Node was changed or belongs to another installation. It was left untouched.'
    }
}
function Remove-PortableNode {
    Assert-PortableNode
    # The service releases its database before acknowledging stop. On
    # Windows a running executable can stay locked briefly during exit.
    for ($i = 0; ; $i++) {
        try { [IO.File]::Delete($portable); break }
        catch [UnauthorizedAccessException], [IO.IOException] {
            if ($i -ge 20) { throw 'Portable Node is still in use. Wait a few seconds and rerun .\install.cmd uninstall.' }
            Start-Sleep -Milliseconds 150
            Assert-PortableNode
        }
    }
    [IO.File]::Delete($receipt)
    if (-not [IO.Directory]::GetFileSystemEntries($runtime).Length) { [IO.Directory]::Delete($runtime) }
    Write-Host '[OK] Removed the verified portable Node runtime.'
}
function Install-PortableNode {
    if (-not $pin) { throw 'On this CPU, install Node.js 24 from nodejs.org and rerun .\install.cmd.' }
    if ($env:SG_OFFLINE -eq '1') {
        throw 'Offline mode: Node.js 24 is missing. Install Node.js 24 locally or unset SG_OFFLINE and rerun .\install.cmd with internet access.'
    }
    $name = "node-v$version-win-$($pin[0])"
    $url = "https://nodejs.org/dist/v$version/$name.zip"
    Write-Host "Downloading portable Node.js $version from nodejs.org for this user only..."
    $stage = $runtime + '.' + [Guid]::NewGuid().ToString('N')
    $archive = Join-Path $stage 'node.zip'
    $exe = Join-Path $stage 'node.exe'
    $proof = Join-Path $stage 'installed-by-session-graph.txt'
    [void][IO.Directory]::CreateDirectory($stage)
    try {
        Add-Type -AssemblyName System.Net.Http
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $http = [Net.Http.HttpClient]::new()
        $http.Timeout = [TimeSpan]::FromSeconds(120)
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            $bytes = $http.GetByteArrayAsync($url).GetAwaiter().GetResult()
        } catch {
            throw 'Cannot download Node.js from nodejs.org. Check your internet connection or proxy, or install Node.js 24 offline and rerun .\install.cmd.'
        } finally { $http.Dispose() }
        [IO.File]::WriteAllBytes($archive, $bytes)
        if ((Get-FileHash -LiteralPath $archive).Hash -ne $pin[1]) { throw 'Node.js archive checksum mismatch. Nothing was run.' }
        $zip = [IO.Compression.ZipFile]::OpenRead($archive)
        try { [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry("$name/node.exe"), $exe) }
        finally { $zip.Dispose() }
        [IO.File]::Delete($archive)
        if ((Get-FileHash -LiteralPath $exe).Hash -ne $pin[2]) { throw 'Node.js executable checksum mismatch. Nothing was run.' }
        [IO.File]::WriteAllText($proof, "session-graph-v1 $($pin[2])")
        [IO.Directory]::Move($stage, $runtime)
        Write-Host '[OK] Verified SHA-256 for both the Node archive and node.exe.'
    } finally {
        if ([IO.Directory]::Exists($stage)) {
            Assert-PlainPath $stage
            foreach ($item in @($archive, $exe, $proof)) { [IO.File]::Delete($item) }
            [IO.Directory]::Delete($stage)
        }
    }
}

function Start-GraphService([string]$NodeExe, [string]$Entry) {
    Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Launcher.cs')))
    $name = 'sg-ready-' + [Guid]::NewGuid().ToString('N')
    $arguments = '--disable-warning=ExperimentalWarning "' + $Entry + '" start ' + $name
    $allowed = @('SystemRoot','WINDIR','TEMP','TMP','LOCALAPPDATA','SG_PORT','SG_OFFLINE',
        'SG_MODEL','SG_MODEL_BASE_URL','SG_MODEL_API_KEY','SG_CAPTURE_CHATS')
    $variables = foreach ($key in ($allowed | Sort-Object)) {
        $val = [Environment]::GetEnvironmentVariable($key)
        if ($val) { "$key=$val" }
    }
    $pipe = [IO.Pipes.NamedPipeServerStream]::new($name, [IO.Pipes.PipeDirection]::In, 1,
        [IO.Pipes.PipeTransmissionMode]::Byte, [IO.Pipes.PipeOptions]::Asynchronous)
    $process = $null
    try {
        $connecting = $pipe.WaitForConnectionAsync()
        $process = [GraphLauncher]::Start($NodeExe, $arguments, $PSScriptRoot, $variables)
        $time = [Diagnostics.Stopwatch]::StartNew()
        while (-not $connecting.Wait(150)) {
            if ([GraphLauncher]::WaitForSingleObject($process, 0) -eq 0 -and -not $connecting.Wait(500)) {
                throw 'Session Graph exited early. Check Node.js 24 and extract the full repository.'
            }
            if ($time.Elapsed.TotalSeconds -ge 60) { throw 'Session Graph did not start in 60 seconds. Check folder access and retry.' }
        }
        $reader = [IO.StreamReader]::new($pipe, [Text.Encoding]::UTF8)
        $reading = $reader.ReadLineAsync()
        if (-not $reading.Wait(10000) -or -not $reading.Result) { throw 'No self-check result. Run .\install.cmd check.' }
        $reply = $reading.Result | ConvertFrom-Json
        foreach ($line in $reply.lines) { Write-Host $line }
        if (-not $reply.ok) {
            [void][GraphLauncher]::WaitForSingleObject($process, 5000)
            return 1
        }
        return 0
    } finally {
        $pipe.Dispose()
        if ($process) { $process.Dispose() }
    }
}

$result = 1
$installedNow = $false
$mutex = [Threading.Mutex]::new($false, 'Local\SessionGraphStandaloneSetup-v1')
$locked = $false
try {
    try { $locked = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (-not $locked) { throw 'Another Session Graph setup is in progress. Retry when it finishes.' }
    if (Test-Path -LiteralPath $runtime) {
        Assert-PortableNode
        $node = $portable
    } else {
        $node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        if ($node) {
            & $node --no-warnings -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 && !!require('node:sqlite').DatabaseSync ? 0 : 1)"
            if ($LASTEXITCODE -ne 0) { $node = $null }
        }
    }
    if (-not $node -and $Action -in @('stop','uninstall') -and -not (Test-Path -LiteralPath $homeDir)) {
        Write-Host '[OK] Nothing installed.'
        $result = 0
    } else {
        if (-not $node) {
            Write-Host 'Node.js 24 or newer was not found on PATH.'
            if ($Action -ne 'start') { throw 'Install Node.js 24 to manage this copy, or rerun .\install.cmd.' }
            Install-PortableNode
            $installedNow = $true
            $node = $portable
        }
        $entry = Join-Path $PSScriptRoot 'setup.mjs'
        if ($Action -eq 'start') {
            $result = Start-GraphService $node $entry
        } else {
            & $node --disable-warning=ExperimentalWarning $entry $Action.ToLowerInvariant()
            $result = $LASTEXITCODE
        }
        if (($result -eq 0 -and $Action -eq 'uninstall' -and $node -eq $portable) -or
            ($installedNow -and $result -ne 0 -and -not (Test-Path -LiteralPath $homeDir))) {
            Remove-PortableNode
        }
    }
} catch {
    Write-Host "[ERROR] $($_.Exception.Message)"
    $result = 1
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
exit $result
