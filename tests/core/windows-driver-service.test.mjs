import test from "node:test";
import assert from "node:assert/strict";
import { access, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WindowsDriverService, driverPackagePowerShellCommand, googleUsbDriverPowerShellCommand } from "../../desktop/core/windows-driver-service.mjs";

test("Google USB Driver uses a separate elevated pnputil process and cleans its staging directory", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "adh-driver-test-"));
  const archivePath = path.join(temporaryRoot, "google driver.zip");
  await writeFile(archivePath, "zip-placeholder");
  let invocation = null;
  const service = new WindowsDriverService({
    platform: "win32",
    temporaryRoot,
    runner: async (executable, args, options) => {
      invocation = { executable, args, options };
      return { stdout: "driver installed", stderr: "", exitCode: 0 };
    },
  });
  try {
    const result = await service.installGoogleUsbDriver(archivePath);
    assert.equal(result.installed, true);
    assert.equal(invocation.executable, "powershell.exe");
    assert.ok(invocation.args.includes("-EncodedCommand"));
    assert.equal(invocation.options.env.LSADH_GOOGLE_DRIVER_ARCHIVE, archivePath);
    await assert.rejects(access(invocation.options.env.LSADH_GOOGLE_DRIVER_DEST));

    const script = Buffer.from(googleUsbDriverPowerShellCommand(), "base64").toString("utf16le");
    assert.match(script, /Expand-Archive -LiteralPath/);
    assert.match(script, /android_winusb\.inf/);
    assert.match(script, /Start-Process[\s\S]*-Verb RunAs -Wait -PassThru/);
    assert.match(script, /pnputil\.exe/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("Google USB Driver automatic installation fails closed outside Windows", async () => {
  const service = new WindowsDriverService({ platform: "linux" });
  await assert.rejects(service.installGoogleUsbDriver("driver.zip"), /仅支持 Windows 11/);
});

test("EXE and MSI driver packages use a separate elevated installer and remain supervised until exit", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "adh-vendor-driver-test-"));
  const executablePath = path.join(temporaryRoot, "vendor setup.exe");
  const msiPath = path.join(temporaryRoot, "vendor driver.msi");
  await writeFile(executablePath, "exe-placeholder");
  await writeFile(msiPath, "msi-placeholder");
  const invocations = [];
  const service = new WindowsDriverService({
    platform: "win32",
    runner: async (executable, args, options) => {
      invocations.push({ executable, args, options });
      return { stdout: invocations.length === 2 ? "LSADH_REBOOT_REQUIRED=1" : "driver installed", stderr: "", exitCode: 0 };
    },
  });
  try {
    const executableResult = await service.installDriverPackage(executablePath);
    const msiResult = await service.installDriverPackage(msiPath);
    assert.equal(executableResult.installed, true);
    assert.equal(executableResult.rebootRequired, false);
    assert.equal(msiResult.rebootRequired, true);
    assert.match(msiResult.message, /手动重启/);
    assert.deepEqual(invocations.map((entry) => entry.options.env.LSADH_DRIVER_PACKAGE), [executablePath, msiPath]);
    assert.ok(invocations.every((entry) => entry.executable === "powershell.exe"));
    assert.ok(invocations.every((entry) => entry.options.timeoutMs === 2 * 60 * 60_000));

    const script = Buffer.from(driverPackagePowerShellCommand(), "base64").toString("utf16le");
    assert.match(script, /\.exe/);
    assert.match(script, /msiexec\.exe/);
    assert.match(script, /Start-Process[\s\S]*-Verb RunAs -Wait -PassThru/);
    assert.match(script, /1641[\s\S]*3010/);
    assert.match(script, /LSADH_REBOOT_REQUIRED=1/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test("vendor driver automatic installation fails closed outside Windows and rejects archives", async () => {
  const service = new WindowsDriverService({ platform: "linux" });
  await assert.rejects(service.installDriverPackage("driver.exe"), /仅支持 Windows 11/);

  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "adh-driver-archive-test-"));
  const archivePath = path.join(temporaryRoot, "driver.zip");
  await writeFile(archivePath, "zip-placeholder");
  try {
    await assert.rejects(new WindowsDriverService({ platform: "win32" }).installDriverPackage(archivePath), /不支持的文件格式/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});
