param([switch]$Elevated, [switch]$ValidateOnly, [string]$LogPath)
$ErrorActionPreference = 'Stop'
if (-not $LogPath) { $LogPath = Join-Path $env:LOCALAPPDATA 'AndroidDrviceHelper/driver-install.log' }
try {
  # A parent launched from PowerShell 7 can pass a module path that omits the
  # Windows PowerShell modules. Use the native built-in modules explicitly.
  Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
  Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1') -ErrorAction Stop
  [void][IO.Directory]::CreateDirectory((Split-Path -Parent $LogPath))
  . (Join-Path $PSScriptRoot 'driver-install-functions.ps1')
  $installer = Get-VerifiedOplusInstaller $PSScriptRoot
  if ($ValidateOnly) { Write-Output 'Driver integrity and signatures verified; no drivers installed.'; exit 0 }
  if ([Environment]::OSVersion.Version.Build -lt 22000 -or -not [Environment]::Is64BitOperatingSystem) { throw '驱动自动安装仅支持 Windows 11 x64' }
  $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
  if (-not $isAdmin) {
    if ($Elevated) { throw '未取得管理员权限' }
    $ps = Join-Path $env:SystemRoot 'System32/WindowsPowerShell/v1.0/powershell.exe'
    if (Test-Path (Join-Path $env:SystemRoot 'Sysnative/WindowsPowerShell/v1.0/powershell.exe')) { $ps = Join-Path $env:SystemRoot 'Sysnative/WindowsPowerShell/v1.0/powershell.exe' }
    $arguments = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-Elevated', '-LogPath', ('"' + $LogPath + '"'))
    try {
      $worker = Start-Process -FilePath $ps -ArgumentList $arguments -Verb RunAs -Wait -PassThru -WindowStyle Hidden
      exit $worker.ExitCode
    } catch {
      "管理员授权未完成，ADB / Fastboot / 9008 驱动未自动安装：$($_.Exception.Message)" | Set-Content -LiteralPath $LogPath -Encoding UTF8
      exit 1223
    }
  }
  "AndroidDrviceHelper 驱动安装 $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')" | Set-Content -LiteralPath $LogPath -Encoding UTF8
  $exitCode = Install-OplusDriver $installer $LogPath {
    param($Executable, $Arguments)
    $worker = Start-Process -FilePath $Executable -ArgumentList $Arguments -Wait -PassThru -WindowStyle Hidden
    return $worker.ExitCode
  }
  exit $exitCode
} catch {
  "驱动安装失败：$($_.Exception.Message)" | Add-Content -LiteralPath $LogPath -Encoding UTF8
  exit 1
}
