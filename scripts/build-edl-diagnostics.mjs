import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let script = (await readFile(path.join(root, "scripts/diagnose-windows-fastboot.ps1"), "utf8")).replace(/^\uFEFF/, "");
function replaceRequired(before, after) {
  if (!script.includes(before)) throw new Error(`Diagnostic template changed: ${before}`);
  script = script.replace(before, after);
}
replaceRequired("$ErrorActionPreference = 'Stop'", `$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Utility/Microsoft.PowerShell.Utility.psd1') -ErrorAction Stop
Import-Module (Join-Path $PSHOME 'Modules/CimCmdlets/CimCmdlets.psd1') -ErrorAction Stop`);
replaceRequired("$process.StartInfo.UseShellExecute = $false", "$process.StartInfo.WorkingDirectory = Split-Path -Parent $Executable\n  $process.StartInfo.UseShellExecute = $false");
replaceRequired('WaitForExit(10000)', 'WaitForExit(60000)');
replaceRequired('超过 10 秒', '超过 60 秒');
replaceRequired("Get-Content -LiteralPath $settingsPath -Raw", "Get-Content -LiteralPath $settingsPath -Raw -Encoding UTF8");
replaceRequired('  Capture-Tool $fastboot \'--version\'\n', '');
replaceRequired("  Capture-Tool $fastboot 'devices -l'\n  Capture-Tool $fastboot 'devices'", "  Capture-Tool $fastboot '--devices'");
script = script.replaceAll('win32-x64/platform-tools/fastboot.exe', 'win32-x64/qil/qil.exe')
  .replaceAll('$fastboot', '$qil').replaceAll('Fastboot', '9008').replaceAll('Get-Process -Name fastboot', 'Get-Process -Name qil');
replaceRequired("$report = New-Object System.Collections.Generic.List[string]", "$report = New-Object System.Collections.Generic.List[string]");
replaceRequired('  if ($usb.Count -eq 0)', `  if ($usb.Count -eq 0)`);
replaceRequired("if (-not $OutputDirectory) { $OutputDirectory = [Environment]::GetFolderPath('Desktop') }", `Add-Report "\n驱动自动安装记录："
$driverLog = Join-Path $env:LOCALAPPDATA 'AndroidDrviceHelper/driver-install.log'
if (Test-Path -LiteralPath $driverLog) {
  try { Add-Report (Get-Content -LiteralPath $driverLog -Encoding UTF8 -Tail 250 | Out-String -Width 240) }
  catch { Add-Report "无法读取安装记录：$($_.Exception.Message)" }
} else { Add-Report "未找到安装记录：$driverLog" }
if (-not $OutputDirectory) { $OutputDirectory = [Environment]::GetFolderPath('Desktop') }`);
replaceRequired("Add-Report 'AndroidDrviceHelper — 9008 设备识别诊断'", "Add-Report 'AndroidDrviceHelper — 9008 设备识别诊断 v1（用于 1.0.1 安装包排查）'");
const bootstrap = `$text = [IO.File]::ReadAllText($env:LSADH_DIAG_SELF); $encoded = ($text -split ':LSADH_PAYLOAD_BEGIN\\r?\\n', 2)[1].Trim(); & ([ScriptBlock]::Create([Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded))))`;
const payload = Buffer.from(script, 'utf16le').toString('base64');
const command = [
  '@echo off',
  'set "LSADH_DIAG_SELF=%~f0"',
  'echo Reading 9008 USB drivers and QIL status. This can take a minute...',
  `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand ${Buffer.from(bootstrap, 'utf16le').toString('base64')}`,
  'if errorlevel 1 pause', 'exit /b', ':LSADH_PAYLOAD_BEGIN', ...payload.match(/.{1,120}/g), '',
].join('\r\n');
await mkdir(path.join(root, 'release'), { recursive: true });
await writeFile(path.join(root, 'release/diagnose-windows-edl.ps1'), `\uFEFF${script}`);
const output = path.join(root, 'release/9008设备识别诊断-v1.cmd');
await writeFile(output, command, 'ascii');
console.log(output);
