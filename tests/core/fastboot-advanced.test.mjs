import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FastbootService, parseFastbootVariables, partitionsFromFastbootVariables, requireFastbootCommandSuccess } from "../../desktop/core/fastboot-service.mjs";

const SERIAL = "DEVICE-ONLY";
const ok = (stderr = "OKAY [0.001s]\nFinished. Total time: 0.001s") => ({ exitCode: 0, stdout: "", stderr });
const variables = {
  product: "test-device",
  "slot-count": "2",
  "has-slot:boot": "yes",
  "current-slot": "a",
  "partition-size:boot_a": "0x4000000",
  "partition-type:boot_a": "raw",
  "partition-size:userdata": "134217728",
  "partition-type:userdata": "ext4",
  "is-logical:userdata": "no",
  "partition-size:system_a": "0x8000000",
  "partition-type:system_a": "ext4",
  "is-logical:system_a": "yes",
};

function setup(overrides = {}, actionResult = ok()) {
  const state = { ...variables, ...overrides }, calls = [];
  const service = new FastbootService({ executable: "fastboot.exe", runner: async (executable, args, options) => {
    calls.push({ executable, args, options });
    assert.equal(args[0], "-s");
    assert.equal(args[1], SERIAL);
    if (args[2] === "getvar") {
      if (args[3] === "all") return ok(Object.entries(state).filter(([, value]) => value != null).map(([name, value]) => `(bootloader) ${name}: ${value}`).join("\n") + "\nFinished. Total time: 0.001s");
      if (state[args[3]] == null) return ok(`FAILED (remote: 'unknown variable ${args[3]}')`);
      return ok(`(bootloader) ${args[3]}: ${state[args[3]]}\nFinished. Total time: 0.001s`);
    }
    if (args[2] === "set_active") state["current-slot"] = args[3];
    if (typeof actionResult === "function") return actionResult(args);
    return actionResult;
  } });
  return { service, calls, state, mutations: () => calls.filter(call => call.args[2] !== "getvar") };
}

test("getvar all parses partition keys, exact capacities and unknown logical state without guesses", () => {
  const parsed = parseFastbootVariables([
    "(bootloader) product: test",
    "(bootloader) partition-size:boot_a: 0x04000000",
    "(bootloader) partition-type:boot_a: raw",
    "(fastboot) partition-size:system_a: 67108864",
    "is-logical:system_a: yes",
    "partition-size:unknown: 9007199254740992",
    "partition-size:truncated: 0x1000 trailing-junk",
    "partition-size:empty: 0",
    "partition-size:-w: 8192",
    "Finished. Total time: 0.002s",
  ].join("\n"));
  const partitions = partitionsFromFastbootVariables(parsed);
  assert.deepEqual(partitions.find(p => p.name === "boot_a"), { name: "boot_a", capacity: 67108864, type: "raw", logical: null });
  assert.equal(partitions.find(p => p.name === "system_a").logical, true);
  for (const name of ["unknown", "truncated", "empty"]) assert.equal(partitions.find(p => p.name === name).capacity, null);
  assert.equal(partitions.some(p => p.name === "-w"), false);
  assert.equal(parsed.product, "test");
  assert.throws(() => parseFastbootVariables("partition-size:boot: 8192\npartition-size:boot: 4096"), error => error.code === "FASTBOOT_VARIABLE_CONFLICT");
});

test("partition enumeration is serial bound and retains the original device output", async () => {
  const { service, calls } = setup();
  const result = await service.listPartitions(SERIAL);
  assert.deepEqual(calls[0].args, ["-s", SERIAL, "getvar", "all"]);
  assert.equal(result.serial, SERIAL);
  assert.equal(result.partitions.length, 3);
  assert.equal(result.partitions.find(p => p.name === "userdata").logical, false);
  assert.match(result.rawOutput, /partition-size:system_a/);
});

test("nonzero and textual failures never become successful enumeration or actions", async () => {
  for (const result of [{ exitCode: 1, stdout: "OKAY", stderr: "" }, ok("FAILED (remote: denied)"), ok("FAILED"), ok("FAILED remote denied"), ok("fastboot: error: denied")]) {
    assert.throws(() => requireFastbootCommandSuccess("检查", result), error => error.code === "FASTBOOT_COMMAND_FAILED");
    const { service } = setup({}, result);
    await assert.rejects(() => service.performAction({ serial: SERIAL, action: "unlock", protocol: "flashing", confirmed: true }), error => error.code === "FASTBOOT_COMMAND_FAILED");
    const listing = new FastbootService({ executable: "fastboot", runner: async () => result });
    await assert.rejects(() => listing.listPartitions(SERIAL), error => error.code === "FASTBOOT_COMMAND_FAILED");
  }
});

test("advanced actions require an explicit action, serial, confirmation and protocol before I/O", async () => {
  const { service, calls } = setup();
  await assert.rejects(() => service.performAction({ serial: SERIAL, action: "erase-all", confirmed: true }), /不支持/);
  await assert.rejects(() => service.performAction({ serial: "", action: "unlock", protocol: "flashing", confirmed: true }), /序列号/);
  for (const action of ["set-active", "boot", "erase", "format", "unlock", "lock", "unlock-critical", "lock-critical"]) {
    await assert.rejects(() => service.performAction({ serial: SERIAL, action, confirmed: "true" }), error => error.code === "FASTBOOT_ACTION_CONFIRMATION_REQUIRED");
  }
  await assert.rejects(() => service.performAction({ serial: SERIAL, action: "unlock", confirmed: true }), /明确选择/);
  await assert.rejects(() => service.performAction({ serial: SERIAL, action: "erase", partition: "-w", confirmed: true }), /命令选项/);
  assert.equal(calls.length, 0);
});

test("set-active checks all A/B facts then verifies the actual selected slot", async () => {
  const { service, calls } = setup();
  const result = await service.performAction({ serial: SERIAL, action: "set-active", slot: "b", confirmed: true });
  assert.deepEqual(calls.map(call => call.args.slice(2)), [["getvar", "slot-count"], ["getvar", "has-slot:boot"], ["getvar", "current-slot"], ["set_active", "b"], ["getvar", "current-slot"]]);
  assert.equal(result.previousSlot, "a");
  assert.equal(result.slot, "b");
  assert.equal(result.verified, true);
});

test("same slot is an explicit no-op; unknown or contradictory slot support never changes a slot", async () => {
  const unchanged = setup();
  assert.equal((await unchanged.service.performAction({ serial: SERIAL, action: "set-active", slot: "a", confirmed: true })).changed, false);
  assert.equal(unchanged.mutations().length, 0);
  for (const overrides of [{ "slot-count": "1" }, { "slot-count": "0x2" }, { "has-slot:boot": "no" }, { "current-slot": "unknown" }, { "slot-count": null }]) {
    const { service, mutations } = setup(overrides);
    await assert.rejects(() => service.performAction({ serial: SERIAL, action: "set-active", slot: "b", confirmed: true }));
    assert.equal(mutations().length, 0);
  }
  const invalid = setup();
  await assert.rejects(() => invalid.service.performAction({ serial: SERIAL, action: "set-active", slot: "other", confirmed: true }), /明确选择/);
  assert.equal(invalid.calls.length, 0);
});

test("set-active reports a failed postcondition even when the tool accepted the command", async () => {
  const { service, state } = setup({}, () => { state["current-slot"] = "a"; return ok(); });
  await assert.rejects(() => service.performAction({ serial: SERIAL, action: "set-active", slot: "b", confirmed: true }), error => error.code === "FASTBOOT_SLOT_VERIFY_FAILED");
});

test("erase validates the enumerated partition and rechecks capacity before issuing exactly one erase", async () => {
  const { service, calls, mutations } = setup();
  const result = await service.performAction({ serial: SERIAL, action: "erase", partition: "userdata", confirmed: true });
  assert.deepEqual(calls.map(call => call.args.slice(2)), [["getvar", "all"], ["getvar", "partition-size:userdata"], ["erase", "userdata"]]);
  assert.equal(result.inspection.capacity, 134217728);
  assert.equal(mutations().length, 1);
  assert.equal(calls.some(call => call.args.includes("frp")), false);
});

test("erase refuses missing, zero, invalid and changed partition capacities without a write", async () => {
  for (const overrides of [{ "partition-size:userdata": null }, { "partition-size:userdata": "0" }, { "partition-size:userdata": "unknown" }]) {
    const { service, mutations } = setup(overrides);
    await assert.rejects(() => service.performAction({ serial: SERIAL, action: "erase", partition: "userdata", confirmed: true }), error => error.code === "FASTBOOT_PARTITION_UNVERIFIED");
    assert.equal(mutations().length, 0);
  }
  const missing = setup();
  await assert.rejects(() => missing.service.performAction({ serial: SERIAL, action: "erase", partition: "frp", confirmed: true }), /分区表未确认/);
  const calls = [];
  const service = new FastbootService({ executable: "fastboot", runner: async (_exe, args) => {
    calls.push(args);
    return ok(`partition-size:userdata: ${args.at(-1) === "all" ? "8192" : "4096"}`);
  } });
  await assert.rejects(() => service.performAction({ serial: SERIAL, action: "erase", partition: "userdata", confirmed: true }), error => error.code === "FASTBOOT_PARTITION_CHANGED");
  assert.equal(calls.some(args => args.includes("erase")), false);
});

test("slotted erase requires the user to select an explicit slot instead of silently expanding a base name", async () => {
  const { service, mutations } = setup({ "partition-size:boot": "0x4000000", "partition-type:boot": "raw" });
  await assert.rejects(() => service.performAction({ serial: SERIAL, action: "erase", partition: "boot", confirmed: true }), error => error.code === "FASTBOOT_EXPLICIT_SLOT_REQUIRED");
  assert.equal(mutations().length, 0);
  const result = await service.performAction({ serial: SERIAL, action: "erase", partition: "boot_a", confirmed: true });
  assert.equal(result.inspection.name, "boot_a");
  assert.deepEqual(mutations()[0].args, ["-s", SERIAL, "erase", "boot_a"]);
});

test("format uses the device filesystem and never adds an automatic erase or wipe option", async () => {
  for (const type of ["ext4", "f2fs"]) {
    const { service, mutations } = setup({ "partition-type:userdata": type });
    const result = await service.performAction({ serial: SERIAL, action: "format", partition: "userdata", confirmed: true });
    assert.equal(result.inspection.type, type);
    assert.deepEqual(mutations().map(call => call.args), [["-s", SERIAL, "format", "userdata"]]);
  }
  const unsupported = setup({ "partition-type:userdata": "raw" });
  await assert.rejects(() => unsupported.service.performAction({ serial: SERIAL, action: "format", partition: "userdata", confirmed: true }), error => error.code === "FASTBOOT_FORMAT_UNSUPPORTED");
  assert.equal(unsupported.mutations().length, 0);
});

test("bootloader lock and unlock use only the explicitly selected protocol without fallback", async () => {
  for (const protocol of ["flashing", "oem"]) {
    for (const action of ["lock", "unlock"]) {
      const { service, mutations } = setup();
      const result = await service.performAction({ serial: SERIAL, action, protocol, confirmed: true });
      assert.deepEqual(mutations().map(call => call.args), [["-s", SERIAL, protocol, action]]);
      assert.equal(result.inspection.mayEraseData, true);
      assert.equal(result.inspection.requiresDeviceConfirmation, true);
      assert.equal(result.commandAccepted, true);
    }
  }
  const failed = setup({}, ok("FAILED (remote: unsupported)"));
  await assert.rejects(() => failed.service.performAction({ serial: SERIAL, action: "unlock", protocol: "oem", confirmed: true }));
  assert.equal(failed.mutations().length, 1);
});

test("critical operations map to flashing underscores and reject unsupported OEM critical commands", async () => {
  for (const action of ["lock-critical", "unlock-critical"]) {
    const { service, mutations } = setup();
    await service.performAction({ serial: SERIAL, action, protocol: "flashing", confirmed: true });
    assert.deepEqual(mutations()[0].args, ["-s", SERIAL, "flashing", action.replace("-critical", "_critical")]);
    await assert.rejects(() => service.performAction({ serial: SERIAL, action, protocol: "oem", confirmed: true }), /只支持/);
    assert.equal(mutations().length, 1);
  }
});

test("temporary boot checks an Android boot header and kernel before issuing boot without flash", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "lsadh-fastboot-boot-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "temporary boot.img"), contents = Buffer.alloc(8192);
  contents.write("ANDROID!", 0, "ascii");
  contents.writeUInt32LE(4096, 8);
  contents.writeUInt32LE(1580, 20);
  contents.writeUInt32LE(3, 40);
  await writeFile(file, contents);
  const { service, mutations } = setup();
  const result = await service.performAction({ serial: SERIAL, action: "boot", imagePath: file, confirmed: true });
  assert.equal(result.inspection.path, file);
  assert.deepEqual(mutations().map(call => call.args), [["-s", SERIAL, "boot", file]]);
  for (const invalid of [Buffer.from("not a boot image"), Buffer.alloc(8192), contents.subarray(0, 48)]) {
    const { service: guarded, mutations: invalidWrites } = setup();
    await writeFile(file, invalid);
    await assert.rejects(() => guarded.performAction({ serial: SERIAL, action: "boot", imagePath: file, confirmed: true }), /boot 镜像/);
    assert.equal(invalidWrites().length, 0);
  }
});

test("empty success output and thrown process failures remain failures with no retry", async () => {
  const silent = setup({}, ok("Finished."));
  await assert.rejects(() => silent.service.performAction({ serial: SERIAL, action: "unlock", protocol: "flashing", confirmed: true }), error => error.code === "FASTBOOT_SUCCESS_UNCONFIRMED");
  const processError = Object.assign(new Error("nonzero process exit"), { exitCode: 2, stderr: "device disconnected" });
  const failing = setup({}, () => { throw processError; });
  await assert.rejects(() => failing.service.performAction({ serial: SERIAL, action: "lock", protocol: "flashing", confirmed: true }), error => error === processError);
  assert.equal(failing.mutations().length, 1);
});

test("temporary boot supports legacy and modern headers but rejects page-aligned truncation and invalid ramdisks", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "lsadh-fastboot-headers-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = path.join(root, "boot.img");
  for (const version of [0, 1, 2, 3, 4]) {
    const contents = Buffer.alloc(8192);
    contents.write("ANDROID!", 0, "ascii");
    contents.writeUInt32LE(4096, 8);
    contents.writeUInt32LE(version, 40);
    if (version < 3) contents.writeUInt32LE(4096, 36);
    if (version === 1 || version === 2) contents.writeUInt32LE(version === 1 ? 1648 : 1660, 1644);
    if (version >= 3) contents.writeUInt32LE(version === 3 ? 1580 : 1584, 20);
    await writeFile(file, contents);
    const valid = setup();
    assert.equal((await valid.service.performAction({ serial: SERIAL, action: "boot", imagePath: file, confirmed: true })).inspection.headerVersion, version);
    await writeFile(file, contents.subarray(0, 6000));
    const truncated = setup();
    await assert.rejects(() => truncated.service.performAction({ serial: SERIAL, action: "boot", imagePath: file, confirmed: true }), error => error.code === "FASTBOOT_BOOT_IMAGE_INVALID");
    assert.equal(truncated.mutations().length, 0);
    contents.writeUInt32LE(4096, version >= 3 ? 12 : 16);
    await writeFile(file, contents);
    const ramdisk = setup();
    await assert.rejects(() => ramdisk.service.performAction({ serial: SERIAL, action: "boot", imagePath: file, confirmed: true }), error => error.code === "FASTBOOT_BOOT_IMAGE_INVALID");
    assert.equal(ramdisk.mutations().length, 0);
  }
});

test("diagnostics preserve available values and unsupported variable errors without guessing", async () => {
  const { service, mutations } = setup({ "version-bootloader": "BL-1", "is-userspace": "yes", "battery-voltage": "4200" });
  const result = await service.getDiagnostics(SERIAL);
  assert.equal(result.variables["version-bootloader"], "BL-1");
  assert.equal(result.variables["is-userspace"], "yes");
  assert.ok(result.errors.some(error => error.variable === "version-baseband"));
  assert.equal(result.variables.unlocked, undefined);
  assert.equal(mutations().length, 0);
});
