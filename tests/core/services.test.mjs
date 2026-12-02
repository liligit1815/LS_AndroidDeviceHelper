import test from "node:test";
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { linkDirectory, linkExternalFile } from "../helpers/link-fixture.mjs";
import os from "node:os";
import path from "node:path";
import { EventEmitter, once } from "node:events";
import { PassThrough } from "node:stream";
import { AdbService, parseAdbClientProtocolVersion, parseAndroidUsers, requireAdbInstallSuccess, requireAdbLaunchSuccess, requireAdbPushSuccess, requireAdbWirelessSuccess, resolveDownloadFilename } from "../../desktop/core/adb-service.mjs";
import { parseInstalledPackageOutput, selectInstalledApkPath } from "../../desktop/core/apk-service.mjs";
import { FastbootService, parseFastbootPartitionSize, requireFastbootCommandSuccess, resolveFlashTargets } from "../../desktop/core/fastboot-service.mjs";
import { buildScrcpyArgs, drainScrcpyOutput, ScrcpyService } from "../../desktop/core/scrcpy-service.mjs";
import { TaskConflictError, TaskCoordinator } from "../../desktop/core/task-coordinator.mjs";
import { buildToolMigrationPlan, migrateToolDirectory, renamedConflictPath } from "../../desktop/core/tool-migration-service.mjs";
import { listActiveCommands, startCommand, terminateAllCommands } from "../../desktop/core/command-runner.mjs";
import { ServiceRegistry } from "../../desktop/core/service-registry.mjs";

test("ADB install builds explicit argv without a host shell", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-adb-"));
  const apk = path.join(temp, "sample.apk");
  await writeFile(apk, "apk");
  const calls = [];
  const service = new AdbService({ executable: "/tool/adb", runner: async (exe, args) => {
    calls.push({ exe, args });
    return { exitCode: 0, stdout: "Success\n", stderr: "" };
  } });
  try {
    await service.installApk({
      serial: "ABC123",
      apkPath: apk,
      options: { replace: true, allowDowngrade: true, testPackage: true, grantRuntimePermissions: true, user: 0 },
    });
    assert.deepEqual(calls[0], {
      exe: "/tool/adb",
      args: ["-s", "ABC123", "install", "-r", "-d", "-t", "-g", "--user", "0", apk],
    });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB install rejects a textual failure even when the process exits successfully", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-adb-install-failure-"));
  const apk = path.join(temp, "sample.apk");
  await writeFile(apk, "apk");
  const calls = [];
  const service = new AdbService({ executable: "/tool/adb", runner: async (_exe, args) => {
    calls.push(args);
    return { exitCode: 0, stdout: "Performing Streamed Install\nFailure [INSTALL_FAILED_VERSION_DOWNGRADE]\n", stderr: "" };
  } });
  try {
    await assert.rejects(
      () => service.installApk({
        serial: "ABC123",
        apkPath: apk,
        options: { replace: true, autoLaunch: true },
        packageName: "com.example.app",
        launcherActivity: "com.example.app.MainActivity",
      }),
      (error) => error.code === "ADB_INSTALL_FAILED" && /INSTALL_FAILED_VERSION_DOWNGRADE/.test(error.message),
    );
    assert.equal(calls.length, 1, "failed installation must not auto-launch the app");
    assert.match(requireAdbInstallSuccess({ stdout: "Performing Streamed Install\nSuccess\n" }), /Success/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB file push requires a positive transfer summary and rejects exit-zero failure text", () => {
  assert.match(requireAdbPushSuccess({ exitCode: 0, stdout: "sample.bin: 1 file pushed, 0 skipped. 24.0 MB/s", stderr: "" }), /1 file pushed/);
  assert.throws(
    () => requireAdbPushSuccess({ exitCode: 0, stdout: "", stderr: "adb: error: failed to copy 'sample.bin'" }),
    (error) => error.code === "ADB_PUSH_FAILED" && /failed to copy/.test(error.output),
  );
  assert.throws(
    () => requireAdbPushSuccess({ exitCode: 0, stdout: "0 files pushed", stderr: "" }),
    (error) => error.code === "ADB_PUSH_FAILED",
  );
  assert.throws(
    () => requireAdbPushSuccess({ exitCode: 0, stdout: "transfer complete", stderr: "" }),
    (error) => error.code === "ADB_PUSH_FAILED" && /未返回明确成功结果/.test(error.message),
  );
});

test("ADB auto-launch starts the parsed component in the selected Android user", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-adb-launch-"));
  const apk = path.join(temp, "sample.apk");
  await writeFile(apk, "apk");
  const calls = [];
  const service = new AdbService({ executable: "/tool/adb", runner: async (_exe, args) => {
    calls.push(args);
    return { exitCode: 0, stdout: args.includes("install") ? "Success\n" : "Starting: Intent\nStatus: ok\n", stderr: "" };
  } });
  try {
    const result = await service.installApk({
      serial: "ABC123",
      apkPath: apk,
      options: { replace: true, user: 10, autoLaunch: true },
      packageName: "com.example.app",
      launcherActivity: "com.example.app.MainActivity",
    });
    assert.deepEqual(calls, [
      ["-s", "ABC123", "install", "-r", "--user", "10", apk],
      ["-s", "ABC123", "shell", "am", "start", "-W", "--user", "10", "-n", "com.example.app/com.example.app.MainActivity"],
    ]);
    assert.equal(result.launchMethod, "component");
    assert.equal(result.user, 10);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB auto-launch fallback still targets the selected Android user", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-adb-launch-"));
  const apk = path.join(temp, "sample.apk");
  await writeFile(apk, "apk");
  const calls = [];
  const service = new AdbService({ executable: "/tool/adb", runner: async (_exe, args) => {
    calls.push(args);
    return { exitCode: 0, stdout: args.includes("install") ? "Success\n" : "Events injected: 1\n", stderr: "" };
  } });
  try {
    const result = await service.installApk({
      serial: "ABC123",
      apkPath: apk,
      options: { user: 0, autoLaunch: true },
      packageName: "com.example.app",
    });
    assert.deepEqual(calls.at(-1), ["-s", "ABC123", "shell", "monkey", "--user", "0", "-p", "com.example.app", "1"]);
    assert.equal(result.launchMethod, "monkey");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB auto-launch reports a partial failure after a successful install", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-adb-launch-failure-"));
  const apk = path.join(temp, "sample.apk");
  await writeFile(apk, "apk");
  const service = new AdbService({ executable: "/tool/adb", runner: async (_exe, args) => ({
    exitCode: 0,
    stdout: args.includes("install") ? "Success\n" : "Starting: Intent\nStatus: timeout\n",
    stderr: "",
  }) });
  try {
    await assert.rejects(
      () => service.installApk({
        serial: "ABC123",
        apkPath: apk,
        options: { autoLaunch: true },
        packageName: "com.example.app",
        launcherActivity: "com.example.app.MainActivity",
      }),
      (error) => error.code === "ADB_AUTO_LAUNCH_FAILED" && /APK 已安装/.test(error.message),
    );
    assert.match(requireAdbLaunchSuccess("monkey", { stdout: "Events injected: 1\n" }), /Events injected/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB server restart requires explicit confirmation", async () => {
  const service = new AdbService({ executable: "adb", runner: async () => ({ stdout: "", stderr: "", exitCode: 0 }) });
  await assert.rejects(() => service.restartServer({ confirmed: false }), /必须取得用户确认/);
});

test("an app-owned ADB server uses a private log directory and is stopped and cleaned on shutdown", async () => {
  const calls = [];
  let runtimeDirectory = null;
  const service = new AdbService({
    executable: "/tool/adb",
    manageServerLogs: true,
    serverProbe: async () => ({ running: false, protocol: null, adb: false }),
    runner: async (_executable, args, options) => {
      calls.push(args);
      runtimeDirectory ||= options.env.TMPDIR;
      assert.equal(options.env.TMPDIR, options.env.TMP);
      assert.equal(options.env.TMPDIR, options.env.TEMP);
      if (args[0] === "devices") {
        const uid = typeof process.getuid === "function" ? process.getuid() : 1000;
        await writeFile(path.join(runtimeDirectory, process.platform === "win32" ? "adb.log" : `adb.${uid}.log`), "owned-server-log");
        return { exitCode: 0, stdout: "List of devices attached\n", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });
  await service.listDevices();
  assert.equal(service.ownsServer, true);
  const cleanup = await service.shutdown();
  assert.deepEqual(cleanup, { ownedServerStopped: true, logDirectoryRemoved: true });
  assert.deepEqual(calls.map((args) => args[0]), ["devices", "kill-server"]);
  await assert.rejects(() => readFile(runtimeDirectory), /ENOENT/);
});

test("ADB shutdown never terminates a compatible external server", async () => {
  const calls = [];
  const service = new AdbService({
    executable: "/tool/adb",
    manageServerLogs: true,
    serverProbe: async () => ({ running: true, protocol: "0029", adb: true }),
    runner: async (_executable, args) => {
      calls.push(args);
      return { exitCode: 0, stdout: "List of devices attached\n", stderr: "" };
    },
  });
  service.clientProtocol = "0029";
  await service.listDevices();
  assert.equal(service.ownsServer, false);
  const cleanup = await service.shutdown();
  assert.deepEqual(cleanup, { ownedServerStopped: false, logDirectoryRemoved: true });
  assert.deepEqual(calls.map((args) => args[0]), ["devices"]);
});

test("ADB protocol version is derived without starting the server", () => {
  assert.equal(parseAdbClientProtocolVersion("Android Debug Bridge version 1.0.41"), "0029");
});

test("Android user and installed package metadata are parsed", () => {
  assert.deepEqual(parseAndroidUsers("Users:\n\tUserInfo{0:Owner:13} running\n\tUserInfo{10:Work profile:30}"), [
    { id: 0, name: "Owner", flags: "13" },
    { id: 10, name: "Work profile", flags: "30" },
  ]);
  assert.deepEqual(parseInstalledPackageOutput("  versionCode=1042 minSdk=26 targetSdk=35\n  versionName=1.4.2\n"), {
    versionName: "1.4.2",
    versionCode: 1042,
  });
  assert.equal(selectInstalledApkPath("package:/data/app/example/split_config.arm64_v8a.apk\npackage:/data/app/example/base.apk\n"), "/data/app/example/base.apk");
  assert.equal(selectInstalledApkPath("package:/system/priv-app/Settings/Settings.apk\n"), "/system/priv-app/Settings/Settings.apk");
});

test("Download collisions expose the four decisions and use numbered auto-renames", () => {
  const existing = ["报告.pdf", "报告 (1).pdf", "报告 (2).pdf"];
  assert.deepEqual(resolveDownloadFilename("报告.pdf", existing, "overwrite"), { action: "push", filename: "报告.pdf", renamed: false });
  assert.deepEqual(resolveDownloadFilename("报告.pdf", existing, "rename"), { action: "push", filename: "报告 (3).pdf", renamed: true });
  assert.deepEqual(resolveDownloadFilename("报告.pdf", existing, "skip"), { action: "skip", filename: "报告.pdf", renamed: false });
  assert.deepEqual(resolveDownloadFilename("报告.pdf", existing, "cancel"), { action: "cancel", filename: "报告.pdf", renamed: false });
  assert.throws(() => resolveDownloadFilename("报告.pdf", existing), (error) => error.code === "DOWNLOAD_FILE_CONFLICT");
});

test("ADB Download push inspects collisions before writing and uses the chosen destination", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-push-"));
  const source = path.join(temp, "demo.txt");
  await writeFile(source, "payload");
  const calls = [];
  const service = new AdbService({ executable: "adb", runner: async (_exe, args) => {
    calls.push(args);
    if (args.includes("ls")) return { stdout: "demo.txt\ndemo (1).txt\n", stderr: "", exitCode: 0 };
    return { stdout: "1 file pushed", stderr: "", exitCode: 0 };
  } });
  try {
    const plan = await service.planDownloadPush({ serial: "ABC", filePath: source });
    assert.equal(plan.collision, true);
    const result = await service.pushToDownload({ serial: "ABC", filePath: source, decision: "rename" });
    assert.equal(result.destination, "/sdcard/Download/demo (2).txt");
    assert.deepEqual(calls.at(-1), ["-s", "ABC", "push", source, "/sdcard/Download/demo (2).txt"]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB Download push never treats a failed directory listing as an empty directory", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-push-list-failure-"));
  const source = path.join(temp, "demo.txt");
  await writeFile(source, "payload");
  let pushCalled = false;
  const service = new AdbService({ executable: "adb", runner: async (_exe, args) => {
    if (args.includes("ls")) throw new Error("device offline");
    pushCalled = true;
    return { stdout: "1 file pushed", stderr: "", exitCode: 0 };
  } });
  try {
    await assert.rejects(() => service.planDownloadPush({ serial: "ABC", filePath: source }), /device offline/);
    assert.equal(pushCalled, false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB Download push requires a new explicit decision when a collision appears after preview", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-push-race-"));
  const source = path.join(temp, "demo.txt");
  await writeFile(source, "payload");
  let pushCalled = false;
  const service = new AdbService({ executable: "adb", runner: async (_exe, args) => {
    if (args.includes("ls")) return { stdout: "demo.txt\n", stderr: "", exitCode: 0 };
    pushCalled = true;
    return { stdout: "1 file pushed", stderr: "", exitCode: 0 };
  } });
  try {
    await assert.rejects(
      () => service.pushToDownload({ serial: "ABC", filePath: source }),
      (error) => error.code === "DOWNLOAD_FILE_CONFLICT",
    );
    assert.equal(pushCalled, false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("ADB discovery blocks an incompatible external server before devices", async () => {
  const calls = [];
  const service = new AdbService({
    executable: "adb",
    serverProbe: async () => ({ running: true, adb: true, protocol: "0028" }),
    runner: async (_executable, args) => {
      calls.push(args);
      return { stdout: "Android Debug Bridge version 1.0.41", stderr: "", exitCode: 0 };
    },
  });
  await assert.rejects(() => service.listDevices(), (error) => error.category === "VERSION_CONFLICT");
  assert.deepEqual(calls, [["version"]]);
});

test("ADB discovery, pairing and wireless connection enforce the 30-second acceptance limit", async () => {
  const calls = [];
  const service = new AdbService({
    executable: "adb",
    serverProbe: async () => ({ running: false, adb: false, protocol: null }),
    runner: async (_executable, args, options) => {
      calls.push({ args, timeoutMs: options?.timeoutMs });
      const output = args[0] === "devices"
        ? "List of devices attached\n"
        : args[0] === "pair"
          ? "Successfully paired to 192.168.1.20:37123"
          : "connected to 192.168.1.20:5555";
      return { stdout: output, stderr: "", exitCode: 0 };
    },
  });
  await service.listDevices({ timeoutMs: 1234 });
  await service.pair({ host: "192.168.1.20", port: 37123, pairingCode: "123456" });
  await service.connect({ host: "192.168.1.20", port: 5555 });
  assert.deepEqual(calls.map((entry) => entry.args), [
    ["devices", "-l"],
    ["pair", "192.168.1.20:37123", "123456"],
    ["connect", "192.168.1.20:5555"],
  ]);
  assert.ok(calls[0].timeoutMs >= 1 && calls[0].timeoutMs <= 1234);
  assert.equal(calls[1].timeoutMs, 30_000);
  assert.equal(calls[2].timeoutMs, 30_000);
});

test("wireless ADB rejects textual failures even when adb exits successfully", () => {
  assert.equal(
    requireAdbWirelessSuccess("connect", "192.168.1.20:5555", { stdout: "already connected to 192.168.1.20:5555", stderr: "" }),
    "already connected to 192.168.1.20:5555",
  );
  assert.equal(
    requireAdbWirelessSuccess("disconnect", "192.168.1.20:5555", { stdout: "disconnected 192.168.1.20:5555", stderr: "" }),
    "disconnected 192.168.1.20:5555",
  );
  assert.throws(
    () => requireAdbWirelessSuccess("pair", "192.168.1.20:37123", { stdout: "Failed: Unable to start pairing client", stderr: "" }),
    (error) => error.code === "ADB_WIRELESS_FAILED" && /Unable to start pairing client/.test(error.message),
  );
  assert.throws(
    () => requireAdbWirelessSuccess("connect", "192.168.1.20:5555", { stdout: "failed to connect to 192.168.1.20:5555", stderr: "" }),
    (error) => error.code === "ADB_WIRELESS_FAILED" && error.endpoint === "192.168.1.20:5555",
  );
});

test("Fastboot discovery enforces the 30-second acceptance limit", async () => {
  const calls = [];
  const service = new FastbootService({ executable: "fastboot", runner: async (_executable, args, options) => {
    calls.push({ args, timeoutMs: options?.timeoutMs });
    return { stdout: "", stderr: "", exitCode: 0 };
  } });
  await service.listDevices({ timeoutMs: 1234 });
  assert.deepEqual(calls, [{ args: ["devices", "-l"], timeoutMs: 1234 }]);
});

test("Fastboot mode and device information parse the standard bootloader getvar stream", async () => {
  const values = {
    product: "NX809J",
    "current-slot": "a",
    unlocked: "no",
    secure: "yes",
    "is-userspace": "yes",
  };
  const calls = [];
  const service = new FastbootService({ executable: "fastboot", runner: async (_executable, args) => {
    calls.push(args);
    const name = args.at(-1);
    return { stdout: "", stderr: `(bootloader) ${name}: ${values[name]}\nFinished. Total time: 0.001s`, exitCode: 0 };
  } });
  assert.equal(await service.getMode("FAST123"), "fastbootd");
  assert.deepEqual(await service.getDeviceInfo("FAST123"), {
    serial: "FAST123",
    product: "NX809J",
    currentSlot: "A",
    bootloader: "locked",
    secure: "yes",
    mode: "fastbootd",
  });
  assert.deepEqual(calls[0], ["-s", "FAST123", "getvar", "is-userspace"]);
  assert.equal(calls.length, 6);
});

test("Fastboot restart exposes the four confirmed reboot targets", async () => {
  const calls = [];
  const service = new FastbootService({ executable: "fastboot", runner: async (_executable, args, options) => {
    calls.push({ args, timeoutMs: options.timeoutMs });
    return { stdout: "OKAY", stderr: "", exitCode: 0 };
  } });
  for (const target of ["system", "recovery", "bootloader", "fastbootd"]) await service.reboot("FAST123", target);
  assert.deepEqual(calls, [
    { args: ["-s", "FAST123", "reboot"], timeoutMs: 60_000 },
    { args: ["-s", "FAST123", "reboot", "recovery"], timeoutMs: 60_000 },
    { args: ["-s", "FAST123", "reboot", "bootloader"], timeoutMs: 60_000 },
    { args: ["-s", "FAST123", "reboot", "fastboot"], timeoutMs: 60_000 },
  ]);
  await assert.rejects(() => service.reboot("FAST123", "unsupported"), /不支持的 Fastboot 重启目标/);
});

test("Fastboot suffix disables slot expansion", () => {
  assert.deepEqual(resolveFlashTargets("boot_a", "both"), ["boot_a"]);
  assert.deepEqual(resolveFlashTargets("boot", "both"), ["boot_a", "boot_b"]);
  assert.deepEqual(resolveFlashTargets("efisp", "a"), ["efisp_a"]);
});

test("Fastboot partition size parser accepts bootloader hex and decimal output", () => {
  assert.equal(parseFastbootPartitionSize("(bootloader) partition-size:boot_a: 0x04000000", "boot_a"), 64 * 1024 * 1024);
  assert.equal(parseFastbootPartitionSize("partition-size:boot: 67108864", "boot"), 64 * 1024 * 1024);
  assert.equal(parseFastbootPartitionSize("FAILED (remote: unknown variable)", "boot"), null);
});

test("Fastboot rejects explicit failure output even when the process exits successfully", () => {
  assert.equal(requireFastbootCommandSuccess("刷写", { stdout: "Sending 'boot' OKAY\nWriting 'boot' OKAY\nFinished.", stderr: "" }), "Sending 'boot' OKAY\nWriting 'boot' OKAY\nFinished.");
  assert.throws(
    () => requireFastbootCommandSuccess("刷写", { stdout: "", stderr: "Writing 'boot' FAILED (remote: Flashing is not allowed)\nFinished." }),
    (error) => error.code === "FASTBOOT_COMMAND_FAILED" && /Flashing is not allowed/.test(error.output),
  );
  assert.throws(
    () => requireFastbootCommandSuccess("重启", { stdout: "", stderr: "fastboot: error: Command failed" }),
    (error) => error.code === "FASTBOOT_COMMAND_FAILED" && /重启失败/.test(error.message),
  );
});

test("Fastboot flash and reboot never report success for exit-zero failure text", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-fastboot-text-failure-"));
  const image = path.join(temp, "boot.img");
  await writeFile(image, "image");
  const service = new FastbootService({ executable: "/tool/fastboot", runner: async (_exe, args) => {
    if (args.includes("getvar")) return { exitCode: 0, stdout: "", stderr: "(bootloader) partition-size:boot: 0x1000" };
    if (args.includes("flash")) return { exitCode: 0, stdout: "", stderr: "Writing 'boot' FAILED (remote: write failure)" };
    return { exitCode: 0, stdout: "", stderr: "fastboot: error: reboot rejected" };
  } });
  try {
    await assert.rejects(
      () => service.flashPartition({ serial: "ABC123", partition: "boot", imagePath: image }),
      (error) => error.code === "FASTBOOT_COMMAND_FAILED" && /write failure/.test(error.output),
    );
    await assert.rejects(
      () => service.reboot("ABC123", "system"),
      (error) => error.code === "FASTBOOT_COMMAND_FAILED" && /reboot rejected/.test(error.output),
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("Fastboot verifies every target before flashing both slots sequentially", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-fastboot-"));
  const image = path.join(temp, "boot.img");
  await writeFile(image, "image");
  const calls = [];
  const service = new FastbootService({ executable: "/tool/fastboot", runner: async (_exe, args) => {
    calls.push(args);
    if (args.includes("getvar")) {
      const name = args.at(-1).slice("partition-size:".length);
      return { exitCode: 0, stdout: "", stderr: `(bootloader) partition-size:${name}: 0x1000` };
    }
    return { exitCode: 0, stdout: "OKAY", stderr: "" };
  } });
  try {
    await service.flashPartition({ serial: "ABC123", partition: "boot", slot: "both", imagePath: image });
    assert.deepEqual(calls, [
      ["-s", "ABC123", "getvar", "partition-size:boot_a"],
      ["-s", "ABC123", "getvar", "partition-size:boot_b"],
      ["-s", "ABC123", "flash", "boot_a", image],
      ["-s", "ABC123", "flash", "boot_b", image],
    ]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("Fastboot blocks the whole dual-slot task when either target partition cannot be verified", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-fastboot-missing-"));
  const image = path.join(temp, "boot.img");
  await writeFile(image, "image");
  const calls = [];
  const service = new FastbootService({ executable: "/tool/fastboot", runner: async (_exe, args) => {
    calls.push(args);
    const name = args.at(-1).slice("partition-size:".length);
    if (name === "boot_b") throw Object.assign(new Error("unknown variable"), { stderr: "FAILED (remote: partition does not exist)" });
    return { exitCode: 0, stdout: "", stderr: `(bootloader) partition-size:${name}: 0x1000` };
  } });
  try {
    await assert.rejects(() => service.flashPartition({ serial: "ABC123", partition: "boot", slot: "both", imagePath: image }), (error) => error.code === "FASTBOOT_PARTITION_NOT_FOUND" && /boot_b/.test(error.message));
    assert.deepEqual(calls, [
      ["-s", "ABC123", "getvar", "partition-size:boot_a"],
      ["-s", "ABC123", "getvar", "partition-size:boot_b"],
    ]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("Fastboot oversized image requires explicit confirmation before any write", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-fastboot-warning-"));
  const image = path.join(temp, "boot.img");
  await writeFile(image, Buffer.alloc(8192));
  const calls = [];
  const service = new FastbootService({ executable: "/tool/fastboot", runner: async (_exe, args) => {
    calls.push(args);
    if (args.includes("getvar")) return { exitCode: 0, stdout: "", stderr: "(bootloader) partition-size:boot_a: 0x1000" };
    return { exitCode: 0, stdout: "OKAY", stderr: "" };
  } });
  try {
    const inspection = await service.inspectFlash({ serial: "ABC123", partition: "boot", slot: "a", imagePath: image });
    assert.equal(inspection.warnings[0].code, "IMAGE_EXCEEDS_PARTITION");
    await assert.rejects(() => service.flashPartition({ serial: "ABC123", partition: "boot", slot: "a", imagePath: image }), (error) => error.code === "FASTBOOT_FLASH_CONFIRMATION_REQUIRED");
    assert.equal(calls.some((args) => args.includes("flash")), false);
    await service.flashPartition({ serial: "ABC123", partition: "boot", slot: "a", imagePath: image, warningsConfirmed: true });
    assert.deepEqual(calls.at(-1), ["-s", "ABC123", "flash", "boot_a", image]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("scrcpy uses the documented USB quality defaults", () => {
  const args = buildScrcpyArgs("ABC123", { transport: "usb", audio: true, clipboard: true });
  assert.ok(args.includes("--max-size=1920"));
  assert.ok(args.includes("--max-fps=120"));
  assert.ok(args.includes("--video-bit-rate=16M"));
  assert.ok(args.includes("--push-target=/sdcard/Download/"));
  assert.ok(!args.includes("--no-audio"));
  assert.ok(!args.includes("--require-audio"), "audio capture failure must fall back to video-only mirroring");
  assert.ok(!args.includes("--no-clipboard-autosync"));
  const originalArgs = buildScrcpyArgs("ABC123", { transport: "usb", quality: "original" });
  assert.ok(!originalArgs.some((argument) => argument.startsWith("--max-size=")), "original quality must keep the device resolution");
});

test("scrcpy applies wireless defaults and every exposed playback option", () => {
  const args = buildScrcpyArgs("192.168.1.50:5555", {
    transport: "wireless",
    maxFps: 60,
    audio: false,
    clipboard: false,
    fullscreen: true,
    orientation: 90,
  });
  assert.ok(args.includes("--max-size=1920"));
  assert.ok(args.includes("--max-fps=60"));
  assert.ok(args.includes("--video-bit-rate=8M"));
  assert.ok(args.includes("--no-audio"));
  assert.ok(args.includes("--no-clipboard-autosync"));
  assert.ok(args.includes("--fullscreen"));
  assert.ok(args.includes("--orientation=90"));
});

function fakeScrcpyProcess() {
  const process = new EventEmitter();
  process.stdout = new PassThrough();
  process.stderr = new PassThrough();
  return process;
}

test("scrcpy output remains drained after startup listeners are removed", () => {
  const resumed = [];
  drainScrcpyOutput({
    stdout: { resume: () => resumed.push("stdout") },
    stderr: { resume: () => resumed.push("stderr") },
  });
  assert.deepEqual(resumed, ["stdout", "stderr"]);
});

test("scrcpy waits for the rendered texture before reporting the first frame", async () => {
  const process = fakeScrcpyProcess();
  let now = 1_000;
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    starter: () => ({ pid: 41, stop: () => {}, process }),
    now: () => now,
  });

  const starting = service.start("ABC123", { transport: "usb" });
  process.stderr.write("INFO: Renderer: direct3d\nINFO: Tex");
  assert.equal(service.listSessions()[0].ready, false);
  now = 1_742;
  process.stderr.write("ture: 1080x2400\n");
  const session = await starting;

  assert.equal(session.firstFrameMs, 742);
  assert.equal(session.transport, "usb");
  assert.equal(service.listSessions()[0].ready, true);
});

test("scrcpy releases its tracked session when the window exits", async () => {
  const process = fakeScrcpyProcess();
  let ended = null;
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    adbExecutable: "/tool/adb",
    starter: () => ({ pid: 42, stop: () => {}, process }),
  });
  const starting = service.start("ABC123", {}, (event) => { ended = event; });
  process.stderr.write("INFO: Texture: 1080x2400\n");
  await starting;
  assert.equal(service.listSessions().length, 1);
  process.emit("exit", 0);
  assert.deepEqual(ended, { serial: "ABC123", reason: "exit" });
  assert.equal(service.listSessions().length, 0);
});

test("scrcpy control targets the active device and exposes a real long-press power action", async () => {
  const process = fakeScrcpyProcess();
  const calls = [];
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    adbExecutable: "/tool/adb",
    starter: () => ({ pid: 74, process, stop: () => process.emit("exit", 0) }),
    runner: async (executable, args) => {
      calls.push({ executable, args });
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });
  const starting = service.start("DEVICE-A", { transport: "usb" });
  process.stderr.write("INFO: Texture: 1080x2400\n");
  await starting;
  await service.control("DEVICE-A", "home");
  await service.control("DEVICE-A", "power-menu");
  assert.deepEqual(calls, [
    { executable: "/tool/adb", args: ["-s", "DEVICE-A", "shell", "input", "keyevent", "KEYCODE_HOME"] },
    { executable: "/tool/adb", args: ["-s", "DEVICE-A", "shell", "input", "keyevent", "--longpress", "KEYCODE_POWER"] },
  ]);
  await assert.rejects(() => service.control("DEVICE-A", "factory-reset"), /不支持的投屏控制操作/);
  await service.stop("DEVICE-A");
  await assert.rejects(() => service.control("DEVICE-A", "home"), /没有可控制的投屏会话/);
});

test("scrcpy display controls restart only the active device while preserving its session lifecycle", async () => {
  const processes = [];
  const calls = [];
  let ended = null;
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    adbExecutable: "/tool/adb",
    starter: (_executable, args) => {
      const process = fakeScrcpyProcess();
      process.exitCode = null;
      processes.push(process);
      calls.push(args);
      return { pid: 90 + processes.length, process, stop: () => {
        process.exitCode = 0;
        process.emit("exit", 0);
      } };
    },
  });

  const starting = service.start("DEVICE-A", { transport: "usb", fullscreen: false }, (event) => { ended = event; });
  processes[0].stderr.write("INFO: Texture: 1080x2400\n");
  await starting;

  const fullscreenChange = service.control("DEVICE-A", "toggle-fullscreen");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(processes.length, 2);
  processes[1].stderr.write("INFO: Texture: 1080x2400\n");
  const fullscreenResult = await fullscreenChange;
  assert.equal(fullscreenResult.reconfigured, true);
  assert.equal(fullscreenResult.session.options.fullscreen, true);
  assert.ok(calls[1].includes("--fullscreen"));
  assert.equal(ended, null, "planned window restart must not finish the mirror task");

  const rotationChange = service.control("DEVICE-A", "rotate-display");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(processes.length, 3);
  processes[2].stderr.write("INFO: Texture: 2400x1080\n");
  const rotationResult = await rotationChange;
  assert.equal(rotationResult.session.options.orientation, 90);
  assert.ok(calls[2].includes("--orientation=90"));
  assert.equal(service.listSessions()[0].options.orientation, 90);

  processes[2].exitCode = 0;
  processes[2].emit("exit", 0);
  assert.deepEqual(ended, { serial: "DEVICE-A", reason: "exit" });
  assert.equal(service.listSessions().length, 0);
});

test("scrcpy keeps independent sessions for different devices", async () => {
  const processes = new Map();
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    adbExecutable: "/tool/adb",
    starter: (_executable, args) => {
      const serial = args.find((value) => value.startsWith("--serial=")).slice("--serial=".length);
      const process = fakeScrcpyProcess();
      processes.set(serial, process);
      return { pid: processes.size + 100, process, stop: () => process.emit("exit", 0) };
    },
  });
  const startingA = service.start("DEVICE-A", { transport: "usb" });
  const startingB = service.start("DEVICE-B", { transport: "wireless" });
  processes.get("DEVICE-A").stderr.write("INFO: Texture: 1080x2400\n");
  processes.get("DEVICE-B").stderr.write("INFO: Texture: 1440x3200\n");
  await Promise.all([startingA, startingB]);
  assert.deepEqual(service.listSessions().map((session) => session.serial).sort(), ["DEVICE-A", "DEVICE-B"]);
  await service.stop("DEVICE-A");
  assert.deepEqual(service.listSessions().map((session) => session.serial), ["DEVICE-B"]);
  await service.stop("DEVICE-B");
});

test("scrcpy stop keeps the task active until the process exits and force-kills an unresponsive window", async () => {
  const process = fakeScrcpyProcess();
  process.exitCode = null;
  const signals = [];
  process.kill = (signal) => {
    signals.push(signal);
    if (signal === "SIGKILL") {
      process.exitCode = 0;
      process.emit("exit", 0);
    }
    return true;
  };
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    stopExitTimeoutMs: 5,
    starter: () => ({ pid: 45, process, stop: () => process.kill("SIGTERM") }),
  });
  const starting = service.start("DEVICE-A", { transport: "usb" });
  process.stderr.write("INFO: Texture: 1080x2400\n");
  await starting;

  const stopping = service.stop("DEVICE-A");
  assert.equal(service.listSessions().length, 1, "session must remain tracked while SIGTERM is pending");
  const result = await stopping;
  assert.deepEqual(signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(result, { stopped: true, forced: true });
  assert.equal(service.listSessions().length, 0);
});

test("scrcpy stops and clears the session when the transport first-frame limit expires", async () => {
  const process = fakeScrcpyProcess();
  let stopCount = 0;
  let ended = null;
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    starter: () => ({ pid: 43, stop: () => { stopCount += 1; }, process }),
    startupTimeouts: { usb: 15, wireless: 20 },
  });

  await assert.rejects(
    service.start("192.168.1.50:5555", { transport: "wireless" }, (event) => { ended = event; }),
    (error) => error.code === "SCRCPY_FIRST_FRAME_TIMEOUT" && error.timedOut === true && /20 ms/.test(error.message),
  );
  assert.equal(stopCount, 1);
  assert.deepEqual(ended, { serial: "192.168.1.50:5555", reason: "startup-timeout" });
  assert.equal(service.listSessions().length, 0);
});

test("scrcpy reports an early process exit before the first frame", async () => {
  const process = fakeScrcpyProcess();
  const service = new ScrcpyService({
    executable: "/tool/scrcpy",
    starter: () => ({ pid: 44, stop: () => {}, process }),
  });

  const starting = service.start("ABC123", { transport: "usb" });
  process.stderr.write("ERROR: device disconnected\n");
  process.emit("exit", 2);
  await assert.rejects(starting, (error) => error.code === "SCRCPY_START_FAILED" && error.exitCode === 2 && /device disconnected/.test(error.stderr));
  assert.equal(service.listSessions().length, 0);
});

test("task coordinator enforces global and device-level concurrency", () => {
  const tasks = new TaskCoordinator({ maxParallel: 5 });
  tasks.start({ id: "mirror-a", deviceKey: "A", type: "mirror" });
  assert.doesNotThrow(() => tasks.start({ id: "reboot-a", deviceKey: "A", type: "adb-reboot" }));
  assert.throws(() => tasks.start({ id: "install-during-reboot", deviceKey: "A", type: "apk-install" }), /当前设备/);
  tasks.finish("reboot-a");
  assert.doesNotThrow(() => tasks.start({ id: "install-a-1", deviceKey: "A", type: "apk-install" }));
  assert.throws(() => tasks.start({ id: "install-a-2", deviceKey: "A", type: "apk-install" }), /当前设备/);
  assert.doesNotThrow(() => tasks.start({ id: "install-b", deviceKey: "B", type: "apk-install" }));
  tasks.start({ id: "fastboot-a", deviceKey: "FASTBOOT-A", type: "fastboot-flash" });
  assert.throws(() => tasks.start({ id: "fastboot-a-2", deviceKey: "FASTBOOT-A", type: "fastboot-flash" }), /同一 Fastboot 设备/);
  assert.throws(() => tasks.start({ id: "fastboot-a-reboot", deviceKey: "FASTBOOT-A", type: "fastboot-reboot" }), /请等待任务结束/);
  assert.doesNotThrow(() => tasks.start({ id: "fastboot-b-reboot", deviceKey: "FASTBOOT-B", type: "fastboot-reboot" }));
  assert.throws(() => tasks.start({ id: "fastboot-b-flash", deviceKey: "FASTBOOT-B", type: "fastboot-flash" }), /请等待任务结束/);
  tasks.start({ id: "edl-a", deviceKey: "A", type: "edl-flash" });
  assert.throws(() => tasks.start({ id: "edl-b", deviceKey: "B", type: "edl-backup" }), /9008 仅允许单台设备/);
  assert.throws(() => tasks.start({ id: "mirror-b", deviceKey: "B", type: "mirror" }), /并行任务已达到上限 5/);
});

test("non-slot waits do not consume the five parallel execution slots", () => {
  const tasks = new TaskCoordinator({ maxParallel: 2 });
  tasks.start({ id: "wait-a", deviceKey: "A", type: "mode-wait" });
  tasks.start({ id: "scan-a", deviceKey: "A", type: "device-scan" });
  tasks.start({ id: "driver-install", deviceKey: "system:drivers", type: "driver-install" });
  tasks.start({ id: "install-a", deviceKey: "A", type: "apk-install" });
  assert.doesNotThrow(() => tasks.start({ id: "mirror-b", deviceKey: "B", type: "mirror" }));
  assert.throws(() => tasks.start({ id: "install-c", deviceKey: "C", type: "apk-install" }), TaskConflictError);
});

test("forced application shutdown terminates every supervised child process", async () => {
  const handle = startCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  if (!handle.pid) await once(handle.process, "spawn");
  assert.equal(listActiveCommands().length, 1);

  const result = await terminateAllCommands({ graceMs: 100, forceMs: 100 });
  assert.equal(result.requested, 1);
  assert.equal(result.terminated, 1);
  assert.equal(result.remaining.length, 0);
  assert.equal(listActiveCommands().length, 0);
});

test("task coordinator only clears tracked tasks after shutdown cleanup", () => {
  const tasks = new TaskCoordinator();
  tasks.start({ id: "flash-a", deviceKey: "A", type: "fastboot-flash" });
  tasks.start({ id: "wait-b", deviceKey: "B", type: "mode-wait" });
  const finished = tasks.finishAll();
  assert.deepEqual(finished.map((task) => task.id), ["flash-a", "wait-b"]);
  assert.equal(tasks.list().length, 0);
});

test("task coordinator waits for operation cleanup and reports a bounded timeout", async () => {
  const tasks = new TaskCoordinator();
  let release;
  const running = tasks.run({ id: "backup-a", deviceKey: "A", type: "edl-backup" }, () => new Promise((resolve) => { release = resolve; }));
  const timedOut = await tasks.waitForRuns({ timeoutMs: 5 });
  assert.deepEqual(timedOut.pending, ["backup-a"]);
  release("cleaned");
  assert.equal(await running, "cleaned");
  assert.deepEqual(await tasks.waitForRuns({ timeoutMs: 5 }), { waited: 0, pending: [] });
});

test("task coordinator releases tracking after a synchronous operation failure", async () => {
  const tasks = new TaskCoordinator();
  await assert.rejects(tasks.run({ id: "failed-a", deviceKey: "A", type: "apk-install" }, () => { throw new Error("failed"); }), /failed/);
  assert.equal(tasks.list().length, 0);
  assert.deepEqual(await tasks.waitForRuns({ timeoutMs: 5 }), { waited: 0, pending: [] });
});

test("task coordinator rejects new work only during the shutdown boundary", () => {
  const tasks = new TaskCoordinator();
  tasks.pauseNewTasks();
  assert.throws(() => tasks.start({ id: "late", deviceKey: "A", type: "apk-install" }), /应用正在退出/);
  tasks.resumeNewTasks();
  assert.doesNotThrow(() => tasks.start({ id: "after-cancel", deviceKey: "A", type: "apk-install" }));
});

test("task coordinator keeps nested maintenance and shutdown pauses independent", () => {
  const tasks = new TaskCoordinator();
  assert.equal(tasks.pauseNewTasks(), 1);
  assert.equal(tasks.pauseNewTasks(), 2);
  assert.equal(tasks.resumeNewTasks(), 1);
  assert.equal(tasks.acceptingTasks, false);
  assert.throws(() => tasks.start({ id: "blocked", deviceKey: "A", type: "apk-install" }), /应用正在退出/);
  assert.equal(tasks.resumeNewTasks(), 0);
  assert.equal(tasks.acceptingTasks, true);
  assert.equal(tasks.start({ id: "accepted", deviceKey: "A", type: "apk-install" }).id, "accepted");
  tasks.finish("accepted");
});

test("service registry clears task state only after its child processes terminate", async () => {
  const registry = new ServiceRegistry({ toolRoot: path.join(os.tmpdir(), "unused-tools") });
  registry.coordinator.start({ id: "edl-write", deviceKey: "EDL-A", type: "edl-flash" });
  const handle = startCommand(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
  if (!handle.pid) await once(handle.process, "spawn");

  const result = await registry.shutdown({ graceMs: 100, forceMs: 100 });
  assert.equal(result.remaining.length, 0);
  assert.deepEqual(result.pendingTasks, []);
  assert.equal(registry.coordinator.list().length, 0);
});

test("service registry does not clear or quit past an unfinished task cleanup", async () => {
  const registry = new ServiceRegistry({ toolRoot: path.join(os.tmpdir(), "unused-tools") });
  let release;
  const running = registry.coordinator.run({ id: "backup-cleanup", deviceKey: "EDL-A", type: "edl-backup" }, () => new Promise((resolve) => { release = resolve; }));
  const result = await registry.shutdown({ graceMs: 10, forceMs: 10, taskCleanupMs: 5 });
  assert.deepEqual(result.pendingTasks, ["backup-cleanup"]);
  assert.equal(registry.coordinator.list().length, 1);
  assert.doesNotThrow(() => registry.coordinator.start({ id: "after-blocked-quit", deviceKey: "B", type: "apk-install" }));
  registry.coordinator.finish("after-blocked-quit");
  release();
  await running;
  assert.equal(registry.coordinator.list().length, 0);
});

test("tool migration requires per-file decisions and keeps both with numbered names", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-tool-migration-"));
  const source = path.join(temp, "source");
  const target = path.join(temp, "target");
  await mkdir(path.join(source, "bin"), { recursive: true });
  await mkdir(path.join(target, "bin"), { recursive: true });
  await writeFile(path.join(source, "bin", "adb.exe"), "new");
  await writeFile(path.join(target, "bin", "adb.exe"), "old");
  try {
    const plan = await buildToolMigrationPlan({ sourceRoot: source, targetRoot: target });
    assert.deepEqual(plan.conflicts, [path.join("bin", "adb.exe")]);
    await assert.rejects(() => migrateToolDirectory({ sourceRoot: source, targetRoot: target }), /同名文件未处理/);
    const result = await migrateToolDirectory({ sourceRoot: source, targetRoot: target, decisions: { [path.join("bin", "adb.exe")]: "rename" } });
    assert.equal(await readFile(path.join(target, "bin", "adb.exe"), "utf8"), "old");
    assert.equal(await readFile(path.join(target, "bin", "adb (1).exe"), "utf8"), "new");
    assert.equal(result.results[0].action, "renamed");
    assert.equal(renamedConflictPath("file.ext", 2), "file (2).ext");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("tool migration overwrites by atomic replacement without modifying hard-linked files", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-tool-migration-overwrite-"));
  const source = path.join(temp, "source");
  const target = path.join(temp, "target");
  const outside = path.join(temp, "outside-adb");
  const relativePath = path.join("bin", "adb");
  await mkdir(path.join(source, "bin"), { recursive: true });
  await mkdir(path.join(target, "bin"), { recursive: true });
  await writeFile(path.join(source, relativePath), "verified-new-tool");
  await writeFile(outside, "existing-external-tool");
  await link(outside, path.join(target, relativePath));
  try {
    const result = await migrateToolDirectory({ sourceRoot: source, targetRoot: target, decisions: { [relativePath]: "overwrite" } });
    assert.equal(result.results[0].action, "overwritten");
    assert.equal(await readFile(path.join(target, relativePath), "utf8"), "verified-new-tool");
    assert.equal(await readFile(outside, "utf8"), "existing-external-tool");
    assert.deepEqual((await readdir(path.join(target, "bin"))).filter((name) => name.includes(".lsadh-")), []);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("tool migration blocks symbolic links in the source directory", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-tool-migration-source-link-"));
  const source = path.join(temp, "source");
  const target = path.join(temp, "target");
  try {
    const outside = path.join(temp, "outside", "linked.bin");
    await mkdir(source);
    await mkdir(path.dirname(outside));
    await writeFile(outside, "outside");
    const {linkName} = await linkExternalFile(outside, source);
    await assert.rejects(
      () => buildToolMigrationPlan({ sourceRoot: source, targetRoot: target }),
      (error) => error.code === "MIGRATION_UNSAFE_SOURCE_LINK" && error.relativePath === linkName,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("tool migration blocks target links before they can redirect writes", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-tool-migration-target-link-"));
  const source = path.join(temp, "source");
  const target = path.join(temp, "target");
  const outside = path.join(temp, "outside");
  await mkdir(path.join(source, "bin"), { recursive: true });
  await mkdir(target, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(path.join(source, "bin", "adb"), "new");
  try {
    await linkDirectory(outside, path.join(target, "bin"));
    await assert.rejects(
      () => buildToolMigrationPlan({ sourceRoot: source, targetRoot: target }),
      (error) => error.code === "MIGRATION_UNSAFE_TARGET_LINK" && error.relativePath === path.join("bin", "adb"),
    );
    await assert.rejects(() => readFile(path.join(outside, "adb")), (error) => error.code === "ENOENT");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("tool migration rejects a canonical alias of the current tool directory", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-tool-migration-alias-"));
  const source = path.join(temp, "source");
  const alias = path.join(temp, "alias");
  await mkdir(source, { recursive: true });
  await writeFile(path.join(source, "adb"), "tool");
  try {
    await linkDirectory(source, alias);
    await assert.rejects(
      () => buildToolMigrationPlan({ sourceRoot: source, targetRoot: alias }),
      /目标目录不能与当前工具目录相同/,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
