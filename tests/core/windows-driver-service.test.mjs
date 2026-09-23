import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { WindowsDriverService, driverPackagePowerShellCommand } from "../../desktop/core/windows-driver-service.mjs";

test("OPLUS settings entry uses the same verified wrapper and propagates failures and reboot", async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), "adh-oplus-driver-test-"));
  try {
    await mkdir(path.join(temporaryRoot, "automatic"));
    const wrapper = path.join(temporaryRoot, "automatic/install-drivers.ps1");
    await writeFile(wrapper, "# test only");
    for (const code of [0, 3010, 1, 1223]) {
      const service = new WindowsDriverService({ platform: "win32", runner: async (_exe, args) => {
        assert.ok(args.includes(wrapper));
        if (code) throw Object.assign(new Error("mock failure"), { exitCode: code });
        return { exitCode: 0, stdout: "", stderr: "" };
      } });
      if (code === 0 || code === 3010) assert.equal((await service.installOplusDriver(temporaryRoot)).rebootRequired, code === 3010);
      else await assert.rejects(() => service.installOplusDriver(temporaryRoot), /mock failure/);
    }
    await assert.rejects(() => new WindowsDriverService({ platform: "linux" }).installOplusDriver(temporaryRoot), /仅支持 Windows 11/);
  } finally {
    assert.equal(path.dirname(temporaryRoot), path.resolve(os.tmpdir()));
    assert.ok(path.basename(temporaryRoot).startsWith("adh-oplus-driver-test-"));
    await rm(temporaryRoot, { recursive: true, force: true });
  }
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
