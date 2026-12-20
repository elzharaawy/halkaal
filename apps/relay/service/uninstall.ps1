#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Removes the TablyRelay service, its program files and its firewall rule. Keeps the data folder unless asked.

.DESCRIPTION
    powershell -ExecutionPolicy Bypass -File .\service\uninstall.ps1              # keeps C:\ProgramData\Tably\Relay
    powershell -ExecutionPolicy Bypass -File .\service\uninstall.ps1 -RemoveData  # deletes it too

  -RemoveData refuses while changes are still waiting to upload (they would be lost), unless -Force is given.
  Before removing the data of a Relay that is being retired, revoke it in Tably HQ (Devices > Relay).
#>
param(
  [switch] $RemoveData,
  [switch] $Force,
  [int] $ConsolePort = 4101
)

$ErrorActionPreference = 'Stop'
$Name = 'TablyRelay'
$App = Join-Path $env:ProgramFiles 'Tably\Relay'
$Data = Join-Path $env:ProgramData 'Tably\Relay'
$Rule = 'Tably Relay (tablets)'

$service = Get-Service -Name $Name -ErrorAction SilentlyContinue
if ($RemoveData -and -not $Force -and $service -and $service.Status -eq 'Running') {
  # The outbox lives in the data folder: deleting it with changes queued loses sales the cloud never saw.
  $health = Invoke-RestMethod "http://127.0.0.1:$ConsolePort/health" -TimeoutSec 5
  if ($health.outbox.pending -gt 0) {
    throw "$($health.outbox.pending) changes have not reached Tably cloud yet. Connect the PC to the internet and wait for them, or use -Force to lose them."
  }
}

if ($service) {
  if ($service.Status -ne 'Stopped') {
    Write-Host '==> Stopping the Relay'
    Stop-Service -Name $Name
    (Get-Service -Name $Name).WaitForStatus('Stopped', [TimeSpan]::FromSeconds(30))
  }
  Write-Host '==> Removing the TablyRelay service'
  & sc.exe delete $Name | Out-Null
}
Get-NetFirewallRule -DisplayName $Rule -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if (Test-Path $App) {
  Write-Host "==> Removing $App"
  Remove-Item -Recurse -Force $App
}
if ($RemoveData -and (Test-Path $Data)) {
  Write-Host "==> Removing $Data"
  Remove-Item -Recurse -Force $Data
} elseif (Test-Path $Data) {
  Write-Host "Kept $Data (the Relay's data and settings). Use -RemoveData to delete it."
}
Write-Host 'The Tably Relay service is removed.' -ForegroundColor Green
