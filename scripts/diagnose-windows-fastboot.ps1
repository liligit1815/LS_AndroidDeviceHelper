param([string]$InstallDirectory, [string]$OutputDirectory, [switch]$NoOpen)

$ErrorActionPreference = 'Stop'
$report = New-Object System.Collections.Generic.List[string]
function Add-Report([string]$Text) { $report.Add($Text) }

function Capture-Tool([string]$Executable, [string]$Arguments) {
  Add-Report "`r`n> $Executable $Arguments"
  $process = New-Object System.Diagnostics.Process
  $process.StartInfo.FileName = $Executable
  $process.StartInfo.Arguments = $Arguments
  $process.StartInfo.UseShellExecute = $false
  $process.StartInfo.CreateNoWindow = $true
  $process.StartInfo.RedirectStandardOutput = $true
  $process.StartInfo.RedirectStandardError = $true
  try {
    [void]$process.Start()
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (-not $process.WaitForExit(10000)) {
      $process.Kill()
      [void]$process.WaitForExit(3000)
      Add-Report '结果：工具扫描超过 10 秒，已结束本次诊断进程。'
    } else {
      Add-Report "退出码：$($process.ExitCode)"
    }
    if ($stdout.IsCompleted) { Add-Report "标准输出：$($stdout.Result)" }
    if ($stderr.IsCompleted) { Add-Report "错误输出：$($stderr.Result)" }
  } catch { Add-Report "无法执行：$($_.Exception.Message)" }
  finally { $process.Dispose() }
}

Add-Report 'AndroidDrviceHelper — Fastboot 设备识别诊断'
Add-Report "时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
Add-Report '本工具只查询设备与驱动状态，不重启手机、不刷写、不安装驱动。'

try {
  $system = Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 15
  Add-Report "系统：$($system.Caption) / $($system.Version) / $($system.OSArchitecture)"
} catch { Add-Report "系统查询失败：$($_.Exception.Message)" }

$roots = New-Object System.Collections.Generic.List[string]
if ($InstallDirectory) { $roots.Add((Join-Path $InstallDirectory 'tool')) }
if ($env:LS_ADH_TOOL_DIR) { $roots.Add($env:LS_ADH_TOOL_DIR) }
foreach ($appName in @('ls-android-device-helper', 'AndroidDrviceHelper')) {
  $settingsPath = Join-Path $env:APPDATA "$appName/settings.json"
  if (Test-Path -LiteralPath $settingsPath) {
    try {
      $settings = Get-Content -LiteralPath $settingsPath -Raw | ConvertFrom-Json
      if ($settings.toolRoot) { $roots.Add([string]$settings.toolRoot) }
    } catch { Add-Report "无法读取工具目录设置：$settingsPath" }
  }
}
foreach ($key in @('HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*', 'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*')) {
  Get-ItemProperty $key -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -eq 'AndroidDrviceHelper' } | ForEach-Object {
    if ($_.InstallLocation) { $roots.Add((Join-Path $_.InstallLocation 'tool')) }
  }
}
Get-Process -Name AndroidDrviceHelper -ErrorAction SilentlyContinue | ForEach-Object {
  if ($_.Path) { $roots.Add((Join-Path (Split-Path $_.Path) 'tool')) }
}
if ($PSScriptRoot) {
  $roots.Add((Join-Path $PSScriptRoot 'tool'))
  $roots.Add((Join-Path $PSScriptRoot 'win-unpacked/tool'))
}
$validRoots = @($roots | Select-Object -Unique | Where-Object { Test-Path -LiteralPath (Join-Path $_ 'win32-x64/platform-tools/fastboot.exe') })
if ($validRoots.Count -eq 0) {
  Add-Type -AssemblyName System.Windows.Forms
  $picker = New-Object System.Windows.Forms.FolderBrowserDialog
  $picker.Description = '请选择 AndroidDrviceHelper 的安装文件夹（里面应有 tool 文件夹）'
  if ($picker.ShowDialog() -eq 'OK') {
    $validRoots = @((Join-Path $picker.SelectedPath 'tool'))
  }
  $picker.Dispose()
}
foreach ($toolRoot in $validRoots) {
  $fastboot = Join-Path $toolRoot 'win32-x64/platform-tools/fastboot.exe'
  if (-not (Test-Path -LiteralPath $fastboot)) { Add-Report "找不到 Fastboot：$fastboot"; continue }
  Capture-Tool $fastboot '--version'
  Capture-Tool $fastboot 'devices -l'
  Capture-Tool $fastboot 'devices'
}
if ($validRoots.Count -eq 0) { Add-Report '未找到程序工具目录，本报告未执行 Fastboot 扫描。' }

Add-Report "`r`nWindows 当前 USB 设备与驱动："
try {
  $usb = @(Get-CimInstance Win32_PnPEntity -Filter 'PNPDeviceID LIKE "USB%"' -OperationTimeoutSec 15 | Where-Object {
    $_.Present -ne $false -and ($_.PNPDeviceID -match 'VID_(05C6|18D1|19D2|2C3F)' -or $_.Name -match 'Android|ADB|Fastboot|Bootloader|Qualcomm|QUSB|QHUSB|ZTE|Nubia|REDMAGIC|红魔|中兴')
  })
  if ($usb.Count -eq 0) { Add-Report 'Windows 未枚举到匹配的 Android USB 设备。' }
  else { Add-Report ($usb | Select-Object Name,PNPDeviceID,PNPClass,Service,Status,ConfigManagerErrorCode | Format-List | Out-String -Width 240) }
  $ids = @($usb | ForEach-Object { $_.PNPDeviceID })
  if ($ids.Count -gt 0) {
    $drivers = Get-CimInstance Win32_PnPSignedDriver -Filter 'DeviceID LIKE "USB%"' -OperationTimeoutSec 15 | Where-Object { $ids -contains $_.DeviceID }
    Add-Report ($drivers | Select-Object DeviceName,DeviceID,DriverProviderName,DriverVersion,InfName,IsSigned | Format-List | Out-String -Width 240)
  }
} catch { Add-Report "USB 驱动查询失败：$($_.Exception.Message)" }

Add-Report "`r`n当前 Fastboot 进程："
Add-Report (Get-Process -Name fastboot -ErrorAction SilentlyContinue | Select-Object Id,Path | Format-Table | Out-String -Width 240)
if (-not $OutputDirectory) { $OutputDirectory = [Environment]::GetFolderPath('Desktop') }
if (-not $OutputDirectory) { $OutputDirectory = $env:TEMP }
[void][System.IO.Directory]::CreateDirectory($OutputDirectory)
$destination = Join-Path $OutputDirectory ('Fastboot识别诊断-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.txt')
$report | Set-Content -LiteralPath $destination -Encoding UTF8
Write-Output "诊断报告已保存：$destination"
if (-not $NoOpen) { Start-Process -FilePath notepad.exe -ArgumentList ('"' + $destination + '"') }
