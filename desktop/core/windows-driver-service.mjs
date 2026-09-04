import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { runCommand } from "./command-runner.mjs";
import { requireReadableFile } from "./validators.mjs";

const GOOGLE_USB_INSTALL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$archive = $env:LSADH_GOOGLE_DRIVER_ARCHIVE
$destination = $env:LSADH_GOOGLE_DRIVER_DEST
Expand-Archive -LiteralPath $archive -DestinationPath $destination -Force
$inf = Join-Path $destination 'usb_driver\android_winusb.inf'
if (-not (Test-Path -LiteralPath $inf)) { throw 'Google USB Driver 压缩包中缺少 android_winusb.inf' }
$pnputil = Join-Path $env:SystemRoot 'System32\pnputil.exe'
$arguments = @('/add-driver', ('"{0}"' -f $inf), '/install')
$process = Start-Process -FilePath $pnputil -ArgumentList $arguments -Verb RunAs -Wait -PassThru
if ($process.ExitCode -ne 0) { exit $process.ExitCode }
`;

const DRIVER_PACKAGE_INSTALL_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$package = $env:LSADH_DRIVER_PACKAGE
$extension = [System.IO.Path]::GetExtension($package).ToLowerInvariant()
if ($extension -eq '.exe') {
  $process = Start-Process -FilePath $package -Verb RunAs -Wait -PassThru
} elseif ($extension -eq '.msi') {
  $msiexec = Join-Path $env:SystemRoot 'System32\msiexec.exe'
  $arguments = @('/i', ('"{0}"' -f $package))
  $process = Start-Process -FilePath $msiexec -ArgumentList $arguments -Verb RunAs -Wait -PassThru
} else {
  throw '仅允许安装 .exe 或 .msi 驱动包'
}
$exitCode = [int]$process.ExitCode
if ($exitCode -eq 1641 -or $exitCode -eq 3010) {
  Write-Output 'LSADH_REBOOT_REQUIRED=1'
  exit 0
}
if ($exitCode -ne 0) { exit $exitCode }
`;

export function googleUsbDriverPowerShellCommand() {
  return Buffer.from(GOOGLE_USB_INSTALL_SCRIPT, "utf16le").toString("base64");
}

export function driverPackagePowerShellCommand() {
  return Buffer.from(DRIVER_PACKAGE_INSTALL_SCRIPT, "utf16le").toString("base64");
}

export class WindowsDriverService {
  constructor({ platform = process.platform, runner = runCommand, temporaryRoot = os.tmpdir() } = {}) {
    this.platform = platform;
    this.runner = runner;
    this.temporaryRoot = temporaryRoot;
  }

  async installGoogleUsbDriver(archivePath) {
    if (this.platform !== "win32") throw new Error("Google USB Driver 自动安装仅支持 Windows 11");
    const archive = await requireReadableFile(archivePath, [".zip"]);
    const temporaryDirectory = await mkdtemp(path.join(this.temporaryRoot, "lsadh-google-usb-driver-"));
    try {
      const result = await this.runner("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        googleUsbDriverPowerShellCommand(),
      ], {
        timeoutMs: 10 * 60_000,
        env: {
          LSADH_GOOGLE_DRIVER_ARCHIVE: archive.path,
          LSADH_GOOGLE_DRIVER_DEST: temporaryDirectory,
        },
      });
      return {
        installed: true,
        archivePath: archive.path,
        output: `${result.stdout}\n${result.stderr}`.trim(),
        message: "Google USB Driver 安装流程已完成；若设备仍未识别，请改用设备厂商驱动",
      };
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  async installDriverPackage(packagePath) {
    if (this.platform !== "win32") throw new Error("驱动安装器自动安装仅支持 Windows 11");
    const driverPackage = await requireReadableFile(packagePath, [".exe", ".msi"]);
    const result = await this.runner("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      driverPackagePowerShellCommand(),
    ], {
      timeoutMs: 2 * 60 * 60_000,
      env: { LSADH_DRIVER_PACKAGE: driverPackage.path },
    });
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const rebootRequired = output.includes("LSADH_REBOOT_REQUIRED=1");
    return {
      installed: true,
      packagePath: driverPackage.path,
      rebootRequired,
      output,
      message: rebootRequired
        ? "驱动安装流程已完成；安装器提示需要重启系统，请在所有设备任务结束后手动重启"
        : "驱动安装流程已完成",
    };
  }
}
