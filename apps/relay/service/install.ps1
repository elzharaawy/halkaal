#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Installs (or upgrades) the Tably Relay as a Windows service that starts on boot and restarts if it stops.

.DESCRIPTION
  Run from the release folder made by `pnpm --filter @tably/relay package` (it holds relay\, apps\ and service\),
  in an administrator PowerShell:

    powershell -ExecutionPolicy Bypass -File .\service\install.ps1 -ApiUrl https://api.tably.app

  It:
    1. copies the Relay and the terminal, kitchen screen and console apps to C:\Program Files\Tably\Relay;
    2. compiles the service wrapper (TablyRelayService.cs) with the C# compiler that ships with Windows;
    3. creates C:\ProgramData\Tably\Relay (the SQLite file, logs and .env) readable only by the service, SYSTEM
       and administrators;
    4. registers the "TablyRelay" service: automatic start, running as the virtual account NT SERVICE\TablyRelay,
       restarted 5 s, 15 s, then 60 s after each failure;
    5. allows the tablet port through Windows Firewall on Private networks only, and starts the service.

  Running it again upgrades the program files and keeps the data folder and its .env.
#>
param(
  # The Tably cloud API the Relay syncs with.
  [Parameter(Mandatory = $true)] [string] $ApiUrl,
  # The release folder (the parent of this script's folder).
  [string] $Source = (Split-Path -Parent $PSScriptRoot),
  # node.exe (Node 22.18 or newer); by default the one on PATH.
  [string] $Node = '',
  # The port tablets use (HTTPS).
  [int] $Port = 4100,
  # The console's plain-HTTP port on 127.0.0.1 (this PC only).
  [int] $ConsolePort = 4101
)

$ErrorActionPreference = 'Stop'
$Name = 'TablyRelay'
$Account = "NT SERVICE\$Name"
$App = Join-Path $env:ProgramFiles 'Tably\Relay'
$Data = Join-Path $env:ProgramData 'Tably\Relay'
$Rule = 'Tably Relay (tablets)'

function Step($text) { Write-Host "==> $text" -ForegroundColor Cyan }

# --- checks -------------------------------------------------------------------
if (-not $Node) { $Node = (Get-Command node -ErrorAction Stop).Source }
$version = [version](& $Node -p 'process.versions.node')
if ($version -lt [version]'22.18.0') { throw "Node $version is too old: the Relay needs 22.18 or newer ($Node)." }
if ($Node.StartsWith($env:USERPROFILE, [StringComparison]::OrdinalIgnoreCase)) {
  throw "node.exe is in a user folder ($Node), which the service account cannot read. Install Node for all users."
}
foreach ($part in 'relay\main.js', 'relay\migrations', 'apps\terminal\index.html', 'apps\kds\index.html', 'apps\console\index.html', 'service\TablyRelayService.cs') {
  if (-not (Test-Path (Join-Path $Source $part))) { throw "$part is missing from $Source. Build the release with: pnpm build; pnpm --filter @tably/relay package" }
}
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { throw "The .NET Framework 4 C# compiler was not found ($csc)." }

# --- program files ------------------------------------------------------------
$existing = Get-Service -Name $Name -ErrorAction SilentlyContinue
if ($existing -and $existing.Status -ne 'Stopped') {
  Step 'Stopping the running Relay for the upgrade'
  Stop-Service -Name $Name
  (Get-Service -Name $Name).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
}

Step "Copying the Relay to $App"
if (Test-Path $App) { Remove-Item -Recurse -Force $App }
New-Item -ItemType Directory -Force $App | Out-Null
Copy-Item -Recurse (Join-Path $Source 'relay') (Join-Path $App 'relay')
Copy-Item -Recurse (Join-Path $Source 'apps') (Join-Path $App 'apps')

Step 'Compiling the service wrapper'
$exe = Join-Path $App 'TablyRelayService.exe'
& $csc -nologo -target:exe "-out:$exe" -reference:System.ServiceProcess.dll (Join-Path $Source 'service\TablyRelayService.cs')
if ($LASTEXITCODE -ne 0) { throw 'Compiling TablyRelayService.cs failed.' }

# --- the service --------------------------------------------------------------
$binary = "`"$exe`" `"$Node`" `"$(Join-Path $App 'relay\main.js')`" `"$Data`""
if ($existing) {
  Step 'Updating the TablyRelay service'
  & sc.exe config $Name binPath= $binary start= auto obj= $Account | Out-Null
} else {
  Step 'Registering the TablyRelay service'
  New-Service -Name $Name -BinaryPathName $binary -DisplayName 'Tably Relay' -StartupType Automatic `
    -Description 'Runs the Tably POS for this venue on the local network and syncs it with Tably cloud.' | Out-Null
  & sc.exe config $Name obj= $Account | Out-Null
}
if ($LASTEXITCODE -ne 0) { throw "sc.exe config failed ($LASTEXITCODE)." }
# Restart after a failure: 5 s, 15 s, then every 60 s; the failure count resets after a day without one.
& sc.exe failure $Name reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null
& sc.exe failureflag $Name 1 | Out-Null

# --- data folder: only the service, SYSTEM and administrators -----------------
Step "Preparing $Data"
New-Item -ItemType Directory -Force (Join-Path $Data 'data'), (Join-Path $Data 'logs') | Out-Null
$envFile = Join-Path $Data '.env'
$slash = { param($p) $p.Replace('\', '/') }
if (-not (Test-Path $envFile)) {
  @(
    '# Tably Relay settings (written by install.ps1; edit and restart the service to change them).'
    'NODE_ENV=production'
    "RELAY_API_URL=$ApiUrl"
    "RELAY_PORT=$Port"
    "RELAY_CONSOLE_PORT=$ConsolePort"
    "RELAY_DB_PATH=$(& $slash (Join-Path $Data 'data\relay.sqlite'))"
    "RELAY_TERMINAL_DIST=$(& $slash (Join-Path $App 'apps\terminal'))"
    "RELAY_KDS_DIST=$(& $slash (Join-Path $App 'apps\kds'))"
    "RELAY_CONSOLE_DIST=$(& $slash (Join-Path $App 'apps\console'))"
    '# The address tablets use, if the Relay picks the wrong network card:'
    '# RELAY_LAN_ADDRESS=192.168.1.20'
  ) | Set-Content -Encoding ascii $envFile
} else {
  Write-Host "    keeping the existing $envFile"
}
# No inherited access (Users could read it otherwise): the Relay's SQLite file holds PIN hashes.
& icacls $Data /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' "${Account}:(OI)(CI)M" /T /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Setting the permissions of $Data failed." }

# --- firewall: tablets on Private networks only -------------------------------
Step "Allowing TCP $Port on Private networks"
Get-NetFirewallRule -DisplayName $Rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
New-NetFirewallRule -DisplayName $Rule -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port `
  -Profile Private -Program $Node | Out-Null

# --- start and check ----------------------------------------------------------
Step 'Starting the Relay'
Start-Service -Name $Name
$healthy = $false
for ($i = 0; $i -lt 60; $i++) {
  try {
    $health = Invoke-RestMethod "http://127.0.0.1:$ConsolePort/health" -TimeoutSec 2
    if ($health.service -eq 'tably-relay') { $healthy = $true; break }
  } catch { Start-Sleep -Milliseconds 500 }
}
if (-not $healthy) {
  throw "The service started but the Relay does not answer on port $ConsolePort. See $(Join-Path $Data 'logs\relay.log')."
}
Write-Host ''
Write-Host "The Relay is running as the TablyRelay service (starts on boot, restarts after a failure)." -ForegroundColor Green
Write-Host "Console on this PC: http://127.0.0.1:$ConsolePort/console/"
Write-Host "Log: $(Join-Path $Data 'logs\relay.log')"
