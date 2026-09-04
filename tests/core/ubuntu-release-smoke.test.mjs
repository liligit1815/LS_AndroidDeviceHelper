import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { buildUbuntuReleaseSmokePlan, discoverReadOnlyDevices, parseMissingLibraries, runCaptured, verifyUbuntuApplicationRoot } from "../../scripts/smoke-ubuntu-release.mjs";

test("Ubuntu release smoke plan checks only actual host executables and supplies QIL libraries", () => {
  const applicationRoot = path.join(path.sep, "opt", "AndroidDrviceHelper");
  const plan = buildUbuntuReleaseSmokePlan(applicationRoot, { baseEnv: { LD_LIBRARY_PATH: "/existing" } });
  assert.deepEqual(plan.linkage.map((item) => item.name), ["desktop", "adb", "fastboot", "scrcpy", "scrcpy-adb", "qil"]);
  assert.deepEqual(plan.tools.map((item) => item.name), ["ADB", "Fastboot", "scrcpy", "QIL"]);
  assert.deepEqual(Object.keys(plan.discovery), ["adb", "fastboot", "qil"]);
  assert.equal(plan.linkage.at(-1).env.LD_LIBRARY_PATH, `${applicationRoot}/tool/linux-x64/qil/lib${path.delimiter}/existing`);
  assert.equal(plan.discovery.qil.env.LD_LIBRARY_PATH, `${applicationRoot}/tool/linux-x64/qil/lib${path.delimiter}/existing`);
  assert.ok(plan.linkage.every((item) => !item.executable.includes("programmers")));
});

test("Ubuntu installed-root smoke requires an explicit application directory", async () => {
  await assert.rejects(() => verifyUbuntuApplicationRoot(), /必须提供 Ubuntu 应用安装目录/);
});

test("Ubuntu release smoke linkage parser reports only genuine ldd misses", () => {
  const output = "libc.so.6 => /lib/x86_64-linux-gnu/libc.so.6\nlibxml2.so.2 => not found\nlibicuuc.so.70 => not found\n";
  assert.deepEqual(parseMissingLibraries(output), ["libxml2.so.2 => not found", "libicuuc.so.70 => not found"]);
});

test("Ubuntu release smoke retains a failed child process ID for scoped cleanup", async () => {
  await assert.rejects(() => runCaptured(process.execPath, ["-e", "process.stderr.write('expected failure'); process.exit(7)"], { timeoutMs: 5_000 }), (error) => {
    assert.ok(Number.isInteger(error.processId) && error.processId > 0);
    assert.equal(error.result?.pid, error.processId);
    assert.equal(error.result?.code, 7);
    assert.match(error.message, /exit 7/);
    return true;
  });
});

test("Ubuntu release smoke performs read-only ADB, Fastboot and QIL discovery with an isolated ADB server", async () => {
  const applicationRoot = path.join(path.sep, "opt", "AndroidDrviceHelper");
  const plan = buildUbuntuReleaseSmokePlan(applicationRoot, {
    baseEnv: {
      ADB_SERVER_SOCKET: "tcp:external.example:5037",
      ANDROID_ADB_SERVER_PORT: "5037",
      KEEP_ME: "yes",
    },
  });
  const calls = [];
  const result = await discoverReadOnlyDevices(plan, {
    allocateAdbPort: async () => 45123,
    snapshotQilLogs: async () => new Set(["existing.log"]),
    cleanupQilLogs: async (directory, pid, existing) => {
      calls.push({ command: "cleanup-qil", directory, pid, existing: [...existing] });
      return { removed: [], failed: [] };
    },
    run: async (command, args, options) => {
      calls.push({ command, args, options });
      if (args.at(-1) === "kill-server") return { pid: 102, code: 0, stdout: "", stderr: "" };
      if (args.includes("devices") && command.endsWith("/adb")) {
        return { pid: 101, code: 0, stdout: "List of devices attached\nSERIAL-ADB device usb:1-2 product:test model:Test_Phone device:test transport_id:1\n", stderr: "" };
      }
      if (args[0] === "devices") return { pid: 103, code: 0, stdout: "SERIAL-FASTBOOT fastboot usb:1-3\n", stderr: "" };
      return { pid: 104, code: 0, stdout: "Protocol Type: 3 --- /dev/QCOM_LIBUSB_QDLoader_9008_2-2:1.0 EDL device found!!!\n", stderr: "" };
    },
  });

  assert.equal(result.detected, 3);
  assert.equal(result.adb[0].serial, "SERIAL-ADB");
  assert.equal(result.fastboot[0].serial, "SERIAL-FASTBOOT");
  assert.equal(result.qil[0].id, "/dev/QCOM_LIBUSB_QDLoader_9008_2-2:1.0");
  const adbCalls = calls.filter((call) => call.command.endsWith?.("/adb"));
  assert.deepEqual(adbCalls.map((call) => call.args), [
    ["-P", "45123", "devices", "-l"],
    ["-P", "45123", "kill-server"],
  ]);
  assert.equal(adbCalls[0].options.env.ADB_SERVER_SOCKET, undefined);
  assert.equal(adbCalls[0].options.env.ANDROID_ADB_SERVER_PORT, undefined);
  assert.equal(adbCalls[0].options.env.KEEP_ME, "yes");
  assert.equal(calls.at(-1).command, "cleanup-qil");
  assert.equal(calls.at(-1).pid, 104);
});

test("Ubuntu release smoke still cleans its isolated ADB server when discovery fails", async () => {
  const plan = buildUbuntuReleaseSmokePlan(path.join(path.sep, "opt", "AndroidDrviceHelper"));
  const calls = [];
  await assert.rejects(() => discoverReadOnlyDevices(plan, {
    allocateAdbPort: async () => 45124,
    run: async (_command, args) => {
      calls.push(args);
      if (args.at(-1) === "kill-server") return { pid: 202, code: 0, stdout: "", stderr: "" };
      throw new Error("ADB 枚举失败");
    },
  }), /ADB 枚举失败/);
  assert.deepEqual(calls, [
    ["-P", "45124", "devices", "-l"],
    ["-P", "45124", "kill-server"],
  ]);
});

test("Ubuntu release smoke cleans QIL logs when read-only device discovery fails", async () => {
  const plan = buildUbuntuReleaseSmokePlan(path.join(path.sep, "opt", "AndroidDrviceHelper"));
  const cleanupCalls = [];
  await assert.rejects(() => discoverReadOnlyDevices(plan, {
    allocateAdbPort: async () => 45125,
    snapshotQilLogs: async () => new Set(["existing.log"]),
    cleanupQilLogs: async (directory, pid, existing) => {
      cleanupCalls.push({ directory, pid, existing: [...existing] });
      return { removed: ["current.log"], failed: [] };
    },
    run: async (command, args) => {
      if (args.at(-1) === "kill-server") return { pid: 302, code: 0, stdout: "", stderr: "" };
      if (args.includes("devices") && command.endsWith("/adb")) return { pid: 301, code: 0, stdout: "List of devices attached\n", stderr: "" };
      if (args[0] === "devices") return { pid: 303, code: 0, stdout: "", stderr: "" };
      const error = new Error("QIL 枚举失败");
      error.processId = 304;
      throw error;
    },
  }), /QIL 枚举失败/);
  assert.equal(cleanupCalls.length, 1);
  assert.equal(cleanupCalls[0].pid, 304);
  assert.deepEqual(cleanupCalls[0].existing, ["existing.log"]);
});
