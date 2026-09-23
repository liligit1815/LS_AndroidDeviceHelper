import path from "node:path";
import { runCommand } from "./command-runner.mjs";
import { requireReadableFile } from "./validators.mjs";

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

export function driverPackagePowerShellCommand() {
  return Buffer.from(DRIVER_PACKAGE_INSTALL_SCRIPT, "utf16le").toString("base64");
}

export class WindowsDriverService {
  constructor({ platform = process.platform, runner = runCommand } = {}) {
    this.platform = platform;
    this.runner = runner;
  }

  async installOplusDriver(driverRoot) {
    if (this.platform !== "win32") throw new Error("OPLUS 驱动自动安装仅支持 Windows 11");
    const wrapper = await requireReadableFile(path.join(driverRoot, "automatic/install-drivers.ps1"), [".ps1"]);
    let result;
    try {
      result = await this.runner("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", wrapper.path], { timeoutMs: 2 * 60 * 60_000 });
    } catch (error) {
      if (error.exitCode !== 3010) throw error;
      result = { ...error, exitCode: 3010 };
    }
    const rebootRequired = result.exitCode === 3010;
    return {
      installed: true, rebootRequired,
      output: `${result.stdout || ""}\n${result.stderr || ""}`.trim(),
      message: rebootRequired ? "OPLUS 驱动安装流程已完成，请手动重启电脑后测试设备" : "OPLUS 驱动安装流程已完成，请重新连接设备并刷新",
    };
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
