function Get-VerifiedOplusInstaller([string]$DriverRoot) {
  $expectedHash = 'cb88a39dae1111d6283cd7ab8f117315f9654d4d828c52d1c0995463897f11cb'
  $manifest = Get-Content -LiteralPath (Join-Path $DriverRoot 'manifest.json') -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($manifest.version -ne 2 -or $manifest.installer -ne 'OPLUS-Driver-3.2.1.exe' -or $manifest.sha256 -ne $expectedHash) { throw 'OPLUS 驱动清单无效' }
  $installer = Join-Path (Split-Path -Parent $DriverRoot) $manifest.installer
  if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $expectedHash) { throw 'OPLUS 驱动文件校验失败' }
  $signature = Get-AuthenticodeSignature -LiteralPath $installer
  if ($signature.Status -ne 'Valid') { throw 'OPLUS 驱动签名验证失败' }
  return $installer
}

function Install-OplusDriver([string]$Installer, [string]$LogPath, [scriptblock]$InvokeInstaller) {
  $vendorLog = Join-Path (Split-Path -Parent $LogPath) 'oplus-install.log'
  $arguments = @('/SP-', '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/RESTARTEXITCODE=3010', ('/LOG="' + $vendorLog + '"'))
  try {
    $code = & $InvokeInstaller $Installer $arguments
    "OPLUS 原厂安装器退出码：$code；详细记录：$vendorLog" | Add-Content -LiteralPath $LogPath -Encoding UTF8
    if ($code -eq 3010) { return 3010 }
    if ($code -ne 0) { return 1 }
    return 0
  } catch {
    "OPLUS 安装失败：$($_.Exception.Message)" | Add-Content -LiteralPath $LogPath -Encoding UTF8
    return 1
  }
}