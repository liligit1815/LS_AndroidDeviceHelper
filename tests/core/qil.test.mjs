import { useSyntheticProgrammers } from "../helpers/programmer-fixture.mjs";
import { resourceTest } from "../helpers/resource-test.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { linkExternalFile } from "../helpers/link-fixture.mjs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  attachBackupCleanupResult,
  classifyBackupPartitions,
  cleanupQilLogsForPid,
  cleanupIncompleteBackups,
  createLogicalRawFlashPrograms,
  createFirehoseEraseXml,
  createRawprogramXml,
  extractFirehoseFacts,
  findSupportedModel,
  inspectQfilPackage,
  inspectAndroidImage,
  isProgrammerRejectedByTarget,
  isVendorToolRejectedByTarget,
  loadSupportedModels,
  mapLogicalSuperPartitions,
  markBackupReady,
  matchAdbDeviceToModel,
  normalizeQilMemoryType,
  parseGpt,
  parseQilDevices,
  readQilFailureLogs,
  QilService,
  registerIncompleteBackup,
  requireNonOverlappingSuperBackupSelection,
  requireUniqueBackupFilenames,
  verifyEdlDiscoveryIdentity,
  verifyFirehoseFacts,
  verifyBackupPayloads,
} from "../../desktop/core/qil-service.mjs";
import { TaskCoordinator } from "../../desktop/core/task-coordinator.mjs";
import { RISK_TEXT } from "../../shared/first-run.js";
import { recoveryFixture } from "../helpers/recovery-fixture.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.resolve(testDirectory, "../../desktop/config/supported-models.json");

test("QIL memory types use the uppercase values required by the CLI", () => {
  assert.equal(normalizeQilMemoryType("UFS"), "UFS");
  assert.equal(normalizeQilMemoryType("eMMC"), "EMMC");
  assert.throws(() => normalizeQilMemoryType("unknown"), (error) => error.code === "QIL_MEMORY_TYPE_UNSUPPORTED");
});

test("QIL recognizes only the target-originated Sahara reset as a rejected Programmer", () => {
  assert.equal(isProgrammerRejectedByTarget({
    stderr: "Specified device programmer file: 'prog_firehose_ddr.elf' is invalid. A Sahara reset signal was received from the target device, indicating a failure during the programming process.",
  }), true);
  assert.equal(isProgrammerRejectedByTarget({ message: "Device has entered an invalid EDL state due to the download of incorrect images" }), true);
  assert.equal(isProgrammerRejectedByTarget({ stderr: "Timed out waiting for Firehose response" }), false);
  assert.equal(isProgrammerRejectedByTarget({ stderr: "Programmer file was not found" }), false);
});

test("QIL recognizes the explicit ZTE tool rejection in every diagnostic field without matching unrelated ZTE text", () => {
  for (const field of ["message", "stdout", "stderr", "output"]) {
    assert.equal(isVendorToolRejectedByTarget({
      [field]: "Firehose process failed: ERROR: Tool doesn't come from ZTE.",
    }), true, field);
  }
  for (const text of [
    "Device manufacturer: ZTE",
    "Firehose process failed: ERROR: Timed out waiting for ZTE device.",
    "ERROR: Tool doesn't come from ZTECompatibleVendor.",
    "ERROR: ZTE tool was not found.",
  ]) {
    assert.equal(isVendorToolRejectedByTarget({ stderr: text }), false, text);
  }
  assert.equal(isVendorToolRejectedByTarget(undefined), false);
});

test("QIL read operations normalize the P636A01 eMMC label before invoking the CLI", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-emmc-"));
  const calls = [];
  try {
    const buildDirectory = path.join(temp, "build");
    const outputDirectory = path.join(temp, "output");
    await mkdir(buildDirectory, { recursive: true });
    await mkdir(outputDirectory, { recursive: true });
    const service = new QilService({
      executable: path.join(temp, "qil"),
      toolRoot: temp,
      catalogPath,
      coordinator: new TaskCoordinator(),
      runner: async (_command, args) => {
        calls.push(args);
        return { stdout: "Read completed", stderr: "" };
      },
    });
    await service.readPrograms({
      deviceId: "edl-emmc",
      memoryType: "eMMC",
      programmerPath: path.join(temp, "programmer.mbn"),
      programs: [{ filename: "lun0_boot.img", label: "boot", lun: 0, startSector: 40, sectors: 1, sectorSize: 512 }],
      buildDirectory,
      outputDirectory,
      timeoutMs: 60_000,
    });
    assert.ok(calls.at(-1).includes("--memory-type=EMMC"));
    assert.equal(calls.at(-1).includes("--zlp-aware-host=false"), false);
    assert.equal(calls.at(-1).some((argument) => argument === "--memory-type=eMMC"), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QIL removes only new log files attributed to its spawned process", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-log-cleanup-"));
  const logDirectory = path.join(temp, "logs");
  const existing = "qil_existing_PID_4242_START_1.log";
  const generated = "qil_generated_PID_4242_START_1.log";
  const unrelated = "qil_other_PID_5252_START_1.log";
  try {
    await mkdir(logDirectory, { recursive: true });
    await writeFile(path.join(logDirectory, existing), "keep-existing");
    const service = new QilService({
      executable: path.join(temp, "qil"),
      toolRoot: temp,
      catalogPath,
      logDirectory,
      coordinator: new TaskCoordinator(),
      runner: async (_command, _args, options) => {
        options.onSpawn(4242);
        await writeFile(path.join(logDirectory, generated), "remove-generated");
        await writeFile(path.join(logDirectory, unrelated), "keep-unrelated");
        return { exitCode: 0, stdout: "No devices found", stderr: "" };
      },
    });
    assert.deepEqual(await service.listDevices(), []);
    assert.deepEqual((await readdir(logDirectory)).sort(), [existing, unrelated].sort());
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QIL log cleanup also runs after the tool reports a failure", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-log-failure-"));
  const logDirectory = path.join(temp, "logs");
  const generated = "qil_failed_PID_6262_START_1.log";
  try {
    await mkdir(logDirectory, { recursive: true });
    const service = new QilService({
      executable: path.join(temp, "qil"),
      toolRoot: temp,
      catalogPath,
      logDirectory,
      coordinator: new TaskCoordinator(),
      runner: async (_command, _args, options) => {
        options.onSpawn(6262);
        await writeFile(path.join(logDirectory, generated), "remove-after-failure");
        throw new Error("synthetic QIL failure");
      },
    });
    await assert.rejects(() => service.listDevices(), (error) => error.message === "synthetic QIL failure"
      && error.qilLogCleanup?.removed === 1 && error.output.includes("remove-after-failure"));
    assert.deepEqual(await readdir(logDirectory), []);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QIL cleanup helper rejects unowned or invalid process scopes", async () => {
  assert.deepEqual(await cleanupQilLogsForPid(null, 10, new Set()), { removed: 0, failed: [], skipped: true });
  assert.deepEqual(await cleanupQilLogsForPid("/tmp", null, new Set()), { removed: 0, failed: [], skipped: true });
});

test("QIL failure diagnostics are bounded and contain only new logs from the operation process", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-failure-logs-"));
  const existing = "qil_existing_PID_6262_START_1.log";
  try {
    await writeFile(path.join(temp, existing), "old-private-data");
    await writeFile(path.join(temp, "qil_other_PID_7272_START_1.log"), "unrelated-private-data");
    await writeFile(path.join(temp, "qil_current_PID_6262_START_1.log"), `BEGIN DIAGNOSTICS\n${"x".repeat(150_000)}\nFINAL SAHARA FAILURE`);
    const diagnostic = await readQilFailureLogs(temp, 6262, new Set([existing]));
    assert.match(diagnostic, /BEGIN DIAGNOSTICS/);
    assert.match(diagnostic, /FINAL SAHARA FAILURE/);
    assert.match(diagnostic, /中间日志已省略/);
    assert.doesNotMatch(diagnostic, /old-private-data|unrelated-private-data/);
    assert.ok(diagnostic.length < 66_000);
    assert.equal(await readQilFailureLogs(temp, null), "");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

function createSyntheticGpt({ sectorSize = 4096, name = "boot", startSector = 40, endSector = 47 } = {}) {
  const buffer = Buffer.alloc(sectorSize * 6);
  const headerOffset = sectorSize;
  buffer.write("EFI PART", headerOffset, "ascii");
  buffer.writeBigUInt64LE(2n, headerOffset + 72);
  buffer.writeUInt32LE(1, headerOffset + 80);
  buffer.writeUInt32LE(128, headerOffset + 84);
  const entryOffset = sectorSize * 2;
  buffer.fill(1, entryOffset, entryOffset + 16);
  buffer.fill(2, entryOffset + 16, entryOffset + 32);
  buffer.writeBigUInt64LE(BigInt(startSector), entryOffset + 32);
  buffer.writeBigUInt64LE(BigInt(endSector), entryOffset + 40);
  Buffer.from(name, "utf16le").copy(buffer, entryOffset + 56);
  return buffer;
}

function createSparseImage(chunks, blockSize = 4096) {
  const header = Buffer.alloc(28);
  header.writeUInt32LE(0xed26ff3a, 0);
  header.writeUInt16LE(1, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt16LE(28, 8);
  header.writeUInt16LE(12, 10);
  header.writeUInt32LE(blockSize, 12);
  header.writeUInt32LE(chunks.reduce((sum, chunk) => sum + (chunk.blocks || 0), 0), 16);
  header.writeUInt32LE(chunks.length, 20);
  const payloads = chunks.map((chunk) => {
    const chunkHeader = Buffer.alloc(12);
    const types = { raw: 0xcac1, fill: 0xcac2, dontCare: 0xcac3, crc32: 0xcac4 };
    chunkHeader.writeUInt16LE(types[chunk.type], 0);
    chunkHeader.writeUInt32LE(chunk.blocks || 0, 4);
    const data = chunk.type === "raw" ? chunk.data
      : chunk.type === "fill" ? chunk.value
        : chunk.type === "crc32" ? Buffer.alloc(4)
          : Buffer.alloc(0);
    chunkHeader.writeUInt32LE(chunkHeader.length + data.length, 8);
    return Buffer.concat([chunkHeader, data]);
  });
  return Buffer.concat([header, ...payloads]);
}

function createSyntheticSuperPrefix() {
  const digest = (buffer) => createHash("sha256").update(buffer).digest();
  const metadataMaxSize = 4096;
  const slots = 2;
  const prefix = Buffer.alloc(4096 + 4096 * 2 + metadataMaxSize * slots);
  const geometry = Buffer.alloc(52);
  geometry.writeUInt32LE(0x616c4467, 0);
  geometry.writeUInt32LE(52, 4);
  geometry.writeUInt32LE(metadataMaxSize, 40);
  geometry.writeUInt32LE(slots, 44);
  geometry.writeUInt32LE(4096, 48);
  digest(geometry).copy(geometry, 8);
  geometry.copy(prefix, 4096);
  geometry.copy(prefix, 8192);
  for (let slot = 0; slot < slots; slot += 1) {
    const partition = Buffer.alloc(52);
    partition.write("system", 0, "ascii");
    partition.writeUInt32LE(1 << 1, 36);
    partition.writeUInt32LE(0, 40);
    partition.writeUInt32LE(1, 44);
    const extent = Buffer.alloc(24);
    extent.writeBigUInt64LE(8n, 0);
    extent.writeUInt32LE(0, 8);
    extent.writeBigUInt64LE(BigInt(128 + slot * 8), 12);
    const group = Buffer.alloc(48);
    group.write("default", 0, "ascii");
    const blockDevice = Buffer.alloc(64);
    blockDevice.writeBigUInt64LE(128n, 0);
    blockDevice.writeUInt32LE(1048576, 8);
    blockDevice.writeBigUInt64LE(1024n * 1024n * 1024n, 16);
    blockDevice.write("super", 24, "ascii");
    const tables = Buffer.concat([partition, extent, group, blockDevice]);
    const header = Buffer.alloc(128);
    header.writeUInt32LE(0x414c5030, 0);
    header.writeUInt16LE(10, 4);
    header.writeUInt16LE(0, 6);
    header.writeUInt32LE(128, 8);
    header.writeUInt32LE(tables.length, 44);
    digest(tables).copy(header, 48);
    for (const [offset, tableOffset, count, entrySize] of [[80, 0, 1, 52], [92, 52, 1, 24], [104, 76, 1, 48], [116, 124, 1, 64]]) {
      header.writeUInt32LE(tableOffset, offset);
      header.writeUInt32LE(count, offset + 4);
      header.writeUInt32LE(entrySize, offset + 8);
    }
    digest(header).copy(header, 12);
    Buffer.concat([header, tables]).copy(prefix, 12288 + metadataMaxSize * slot);
  }
  return prefix;
}

async function writeSha256Sums(directory, filenames) {
  const lines = [];
  for (const filename of filenames) {
    const contents = await readFile(path.join(directory, filename));
    lines.push(`${createHash("sha256").update(contents).digest("hex")}  ${filename}`);
  }
  await writeFile(path.join(directory, "SHA256SUMS"), `${lines.join("\n")}\n`);
}

test("catalog contains the final 35 supported model directories including NX619J", async () => {
  const models = await loadSupportedModels(catalogPath);
  assert.equal(models.length, 35);
  assert.equal(findSupportedModel(models, "NX619J")?.specialHeader, true);
  assert.equal(findSupportedModel(models, "NX809J")?.programmer, "NX809J/devprg/qsahara_device_programmer.xml");
  assert.equal(findSupportedModel(models, "NX809J")?.name, "红魔 11 Pro");
});

test("NX809J ADB identity matches the supported model", async () => {
  const models = await loadSupportedModels(catalogPath);
  const model = findSupportedModel(models, "NX809J");
  assert.deepEqual(matchAdbDeviceToModel({
    model: "NX809J",
    deviceCode: "NX809J",
    board: "canoe",
    soc: "SM8850",
    socId: "660",
  }, model), {
    matched: true,
    reasons: [],
  });
});

test("QIL device parser accepts JSON output", () => {
  const devices = parseQilDevices(JSON.stringify({ devices: [{ serialNumber: "12345", port: "COM7", edlChipId: "0x294", locationPath: "USB:1-2" }] }));
  assert.equal(devices[0].id, "12345");
  assert.equal(devices[0].chipId, "0x294");
  assert.equal(devices[0].port, "COM7");
  assert.equal(devices[0].usbTopology, "1-2");
});

test("QIL device parser ignores the no-device help text", () => {
  assert.deepEqual(parseQilDevices("\u001b[92mDevice enumeration completed. Found 0 device(s).\u001b[0m\nNo devices found\nTroubleshooting tips:\n1. Ensure the device is connected via USB"), []);
});

test("QIL device parser keeps one multi-line record and captures EDL Chip ID", () => {
  const output = [
    "[ 0 ] Unknown Device",
    "Device Description : Qualcomm HS-USB QDLoader 9008",
    "Device Handle      : internal-handle-1",
    "Serial Number      : 12345678",
    "ADB Serial Number  : UNKNOWN",
    "VID                : 05C6",
    "PID                : 9008",
    "EDL Chip ID        : 0x294",
    "Location           : USB:1-2",
    "Protocols          :",
    "Protocol Type: SAHARA --- Qualcomm HS-USB QDLoader 9008 EDL device found!!!",
  ].join("\n");
  const devices = parseQilDevices(output);
  assert.equal(devices.length, 1);
  assert.equal(devices[0].id, "12345678");
  assert.equal(devices[0].description, "Qualcomm HS-USB QDLoader 9008");
  assert.equal(devices[0].handle, "internal-handle-1");
  assert.equal(devices[0].chipId, "0x294");
  assert.equal(devices[0].usbTopology, "1-2");
  assert.equal(devices[0].protocol, "SAHARA");
});

test("QIL device parser extracts a Windows COM port from a one-line EDL record", () => {
  const [device] = parseQilDevices("Protocol Type: 3 --- Qualcomm HS-USB QDLoader 9008 (COM3) EDL device found!!!");
  assert.equal(device.id, "Qualcomm HS-USB QDLoader 9008 (COM3)");
  assert.equal(device.port, "COM3");
  assert.equal(device.usbTopology, null);
  assert.equal(device.protocol, "3");
});

test("Firehose facts include storage geometry used for GPT scanning", () => {
  const facts = extractFirehoseFacts("HWID: 0x1234\nChip serial num (0xABC) Chip ID (0x294)\nMemory Type: UFS\nSector Size In Bytes: 4096\nPhysical Partitions: 6");
  assert.equal(facts.hwid, "0x1234");
  assert.equal(facts.chipId, "0x294");
  assert.equal(facts.storageType, "UFS");
  assert.equal(facts.sectorSize, 4096);
  assert.equal(facts.numLuns, 6);
});

test("Firehose verification uses explicit exact identifiers and numeric chip-id equivalence", async () => {
  const model = {
    code: "TEST01",
    storage: "UFS",
    adbMatch: { socId: "660" },
    firehoseMatch: { chipIds: ["0x294"] },
  };
  assert.deepEqual(verifyFirehoseFacts(model, { chipId: "0x294", storageType: "UFS", raw: "" }), {
    matched: true,
    ruleConfigured: true,
    hardwareMatch: true,
    storageMatch: true,
    matchMethod: "chip-id",
    reasons: [],
  });

  const unsafeSubstringOnly = verifyFirehoseFacts(model, { storageType: "UFS", raw: "TEST01 SM8850 CANOE" });
  assert.equal(unsafeSubstringOnly.matched, false);
  assert.equal(unsafeSubstringOnly.hardwareMatch, false);
});

test("ADB SoC ID never becomes an EDL or Firehose authorization rule", async () => {
  const models = await loadSupportedModels(catalogPath);
  const model = findSupportedModel(models, "NX809J");
  assert.equal(model.adbMatch.socId, "660");
  assert.equal(verifyEdlDiscoveryIdentity(model, { chipId: "660" }).status, "mismatch");
  assert.equal(verifyEdlDiscoveryIdentity(model, { chipId: "0x294" }).status, "mismatch");
  assert.equal(verifyEdlDiscoveryIdentity(model, { chipId: "0x046A" }).status, "matched");
  assert.equal(verifyFirehoseFacts(model, { chipId: "0x294", storageType: "UFS" }).matched, false);
});

test("a failed probe reports the observed EDL Chip ID without treating it as a Firehose fact", async t => {
  const toolRoot = path.resolve(testDirectory, "../../tool");
  const service = new QilService({
    executable: path.join(toolRoot, "win32-x64/qil/qil.exe"),
    toolRoot,
    catalogPath,
    coordinator: new TaskCoordinator(),
    runner: async () => ({ stdout: "Memory Type: UFS\nSector Size In Bytes: 4096\nPhysical Partitions: 6", stderr: "" }),
  });
  await useSyntheticProgrammers(t, service);
  await assert.rejects(
    service.probe({ deviceId: "edl-observation", modelCode: "NX737J", discoveryFacts: { chipId: "0xA55A" } }),
    (error) => error.code === "FIREHOSE_HARDWARE_RULE_MISSING"
      && error.facts.edlChipId === "0xA55A"
      && error.facts.chipId === null
      && error.facts.storageType === "UFS",
  );
});

test("a target-rejected Programmer ends Sahara without issuing a Firehose authorization", async t => {
  const toolRoot = path.resolve(testDirectory, "../../tool");
  const service = new QilService({
    executable: path.join(toolRoot, "win32-x64/qil/qil.exe"),
    toolRoot,
    catalogPath,
    programmerCandidatesPath: path.resolve(testDirectory, "../../desktop/config/programmer-candidates.json"),
    coordinator: new TaskCoordinator(),
    logDirectory: null,
    runner: async () => {
      const error = new Error("QIL Sahara transfer failed");
      error.stderr = "Specified device programmer file: 'xbl_s_devprg_ns.melf' is invalid. A Sahara reset signal was received from the target device, indicating a failure during the programming process.";
      error.exitCode = 1;
      throw error;
    },
  });
  await useSyntheticProgrammers(t, service);
  await assert.rejects(
    service.probe({ deviceId: "edl-rejected", modelCode: "NX809J", discoveryFacts: { chipId: "0x046A" } }),
    (error) => error.code === "EDL_PROGRAMMER_REJECTED_BY_TARGET"
      && error.modelCode === "NX809J"
      && error.facts.edlChipId === "0x046A"
      && /无法在此状态下继续进入 Firehose/.test(error.message)
      && /QIL Sahara transfer failed/.test(error.message)
      && /Specified device programmer file/.test(error.stderr),
  );
  assert.equal(service.verificationTokens.size, 0);
});

for (const timedOut of [true, false]) {
  test(`an explicit vendor tool rejection takes precedence when timedOut is ${timedOut} without issuing authorization`, async t => {
    const toolRoot = path.resolve(testDirectory, "../../tool");
    const diagnostics = {
      timedOut,
      stdout: "Firehose protocol selected",
      stderr: "Firehose process failed: ERROR: Tool doesn't come from ZTE.",
      output: "Original QIL diagnostic log",
      exitCode: timedOut ? null : 1,
    };
    const service = new QilService({
      executable: path.join(toolRoot, "win32-x64/qil/qil.exe"), toolRoot, catalogPath,
      coordinator: new TaskCoordinator(), logDirectory: null,
      runner: async () => {
        throw Object.assign(new Error(timedOut ? "命令执行超过 120000 ms" : "QIL Firehose failed"), {
          code: timedOut ? "COMMAND_TIMEOUT" : "COMMAND_FAILED", ...diagnostics,
        });
      },
    });
    await useSyntheticProgrammers(t, service);
    await assert.rejects(service.probe({ deviceId: "edl-vendor-rejected", modelCode: "NX809J", discoveryFacts: { chipId: "0x046A" } }), error => {
      assert.equal(error.code, "EDL_VENDOR_TOOL_REJECTED");
      assert.match(error.message, /Firehose 阶段拒绝当前工具/);
      assert.match(error.message, /未完成硬件校验，也未开放分区读写/);
      assert.match(error.message, /支持该机型厂商校验的通信方案/);
      assert.equal(error.sessionEnded, true);
      assert.equal(error.modelCode, "NX809J");
      assert.deepEqual(error.facts, { edlChipId: "0x046A" });
      for (const [field, value] of Object.entries(diagnostics)) assert.equal(error[field], value, field);
      return true;
    });
    assert.equal(service.verificationTokens.size, 0);
  });
}

test("an explicit Sahara rejection takes precedence over a later probe timeout and preserves diagnostics", async t => {
  const toolRoot = path.resolve(testDirectory, "../../tool");
  const diagnostics = {
    timedOut: true,
    stdout: "Sahara download started",
    stderr: "Specified device programmer file: 'xbl_s_devprg_ns.melf' is invalid. A Sahara reset signal was received from the target device, indicating a failure during the programming process.",
    output: "Original Sahara diagnostic log",
  };
  const service = new QilService({
    executable: path.join(toolRoot, "win32-x64/qil/qil.exe"), toolRoot, catalogPath,
    coordinator: new TaskCoordinator(), logDirectory: null,
    runner: async () => {
      throw Object.assign(new Error("命令执行超过 120000 ms"), { code: "COMMAND_TIMEOUT", ...diagnostics });
    },
  });
  await useSyntheticProgrammers(t, service);
  await assert.rejects(service.probe({ deviceId: "edl-sahara-rejected", modelCode: "NX809J" }), error => {
    assert.equal(error.code, "EDL_PROGRAMMER_REJECTED_BY_TARGET");
    assert.equal(error.sessionEnded, true);
    assert.equal(error.modelCode, "NX809J");
    assert.match(error.message, /Sahara 阶段拒绝/);
    for (const [field, value] of Object.entries(diagnostics)) assert.equal(error[field], value, field);
    return true;
  });
  assert.equal(service.verificationTokens.size, 0);
});

test("a probe timeout explains the unfinished verification and preserves diagnostics without authorizing reads", async t => {
  const toolRoot = path.resolve(testDirectory, "../../tool");
  const service = new QilService({
    executable: path.join(toolRoot, "win32-x64/qil/qil.exe"), toolRoot, catalogPath,
    coordinator: new TaskCoordinator(), logDirectory: null,
    runner: async () => {
      throw Object.assign(new Error("命令执行超过 120000 ms"), {
        code: "COMMAND_TIMEOUT", timedOut: true, stdout: "Waiting for protocol", stderr: "Device manufacturer: ZTE", output: "Sahara diagnostic",
      });
    },
  });
  await useSyntheticProgrammers(t, service);
  await assert.rejects(service.probe({ deviceId: "edl-timeout", modelCode: "NX809J" }), error => {
    assert.equal(error.code, "EDL_PROBE_TIMEOUT");
    assert.match(error.message, /通信校验超时（120 秒）/);
    assert.equal(error.sessionEnded, true);
    assert.equal(error.modelCode, "NX809J");
    assert.equal(error.timedOut, true);
    assert.equal(error.stdout, "Waiting for protocol");
    assert.equal(error.stderr, "Device manufacturer: ZTE");
    assert.equal(error.output, "Sahara diagnostic");
    return true;
  });
  assert.equal(service.verificationTokens.size, 0);
});

test("a mismatched gold-tier board identity cannot be overridden by a matching chip id", () => {
  const model = {
    code: "TEST01",
    storage: "UFS",
    adbMatch: { socId: "660" },
    firehoseMatch: { boardIds: ["BOARD-A"], chipIds: ["660"] },
  };
  const verification = verifyFirehoseFacts(model, { boardId: "BOARD-B", chipId: "660", storageType: "UFS" });
  assert.equal(verification.matched, false);
  assert.equal(verification.ruleConfigured, true);
  assert.equal(verification.hardwareMatch, false);
  assert.equal(verification.matchMethod, null);
});

test("a mismatched gold-tier HWID cannot be overridden by a matched discovery EDL Chip ID", () => {
  const model = {
    code: "TEST01",
    storage: "UFS",
    firehoseMatch: { hwids: ["HW-A"], edlChipIds: ["0x294"] },
  };
  const discoveryVerification = verifyEdlDiscoveryIdentity(model, { chipId: "0x294" });
  const verification = verifyFirehoseFacts(
    model,
    { hwid: "HW-B", storageType: "UFS" },
    { discoveryVerification },
  );
  assert.equal(discoveryVerification.status, "matched");
  assert.equal(verification.matched, false);
  assert.equal(verification.ruleConfigured, true);
  assert.equal(verification.hardwareMatch, false);
  assert.equal(verification.matchMethod, null);
});

test("a matched discovery EDL Chip ID still requires an exact Firehose storage match", () => {
  const model = {
    code: "TEST01",
    storage: "UFS",
    firehoseMatch: { edlChipIds: ["0x294"] },
  };
  const discoveryVerification = verifyEdlDiscoveryIdentity(model, { chipId: "0x294" });
  const verification = verifyFirehoseFacts(
    model,
    { storageType: "eMMC" },
    { discoveryVerification },
  );
  assert.equal(verification.matched, false);
  assert.equal(verification.hardwareMatch, true);
  assert.equal(verification.storageMatch, false);
  assert.equal(verification.matchMethod, "edl-chip-id+firehose-storage");
});

test("QIL discovery Chip ID can block a mismatch early without granting Firehose access", async () => {
  const model = { code: "TEST01", storage: "UFS", firehoseMatch: { edlChipIds: ["0x294"] } };
  assert.deepEqual(verifyEdlDiscoveryIdentity(model, { chipId: "0x294" }), {
    status: "matched",
    matched: true,
    method: "edl-chip-id",
    actualChipId: "294",
    expectedChipIds: ["294"],
  });
  assert.equal(verifyEdlDiscoveryIdentity(model, { chipId: "0x295" }).status, "mismatch");
  assert.equal(verifyEdlDiscoveryIdentity({ code: "NX606J" }, { chipId: "0x88" }).status, "unconfigured");
  assert.equal(verifyEdlDiscoveryIdentity(model, {}).status, "unavailable");
});

test("QIL probe stops before Programmer loading when discovery Chip ID mismatches", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-edl-rule-"));
  const calls = [];
  const toolRoot = path.resolve(testDirectory, "../../tool");
  try {
    const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
    catalog.models.find((model) => model.code === "NX809J").firehoseMatch = { edlChipIds: ["0x294"] };
    const configuredCatalogPath = path.join(temp, "supported-models.json");
    await writeFile(configuredCatalogPath, JSON.stringify(catalog), "utf8");
    const service = new QilService({
      executable: path.join(toolRoot, "win32-x64/qil/qil.exe"),
      toolRoot,
      catalogPath: configuredCatalogPath,
      programmerCandidatesPath: path.resolve(testDirectory, "../../desktop/config/programmer-candidates.json"),
      coordinator: new TaskCoordinator(),
      runner: async (_command, args) => {
        calls.push(args);
        return { stdout: "", stderr: "" };
      },
    });
    await assert.rejects(
      service.probe({ deviceId: "edl-wrong", modelCode: "NX809J", discoveryFacts: { chipId: "0x295" } }),
      (error) => error.code === "EDL_DISCOVERY_HARDWARE_MISMATCH"
        && error.modelCode === "NX809J"
        && error.facts.edlChipId === "0x295"
        && error.facts.chipId === undefined,
    );
    assert.equal(calls.length, 0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("third-party Programmer requires backend verification of both risk confirmations", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-third-party-programmer-"));
  const programmerPath = path.join(temp, "prog_firehose_ddr.elf");
  try {
    await writeFile(programmerPath, "programmer");
    const models = await loadSupportedModels(catalogPath);
    const model = findSupportedModel(models, "NX809J");
    const service = new QilService({
      executable: path.resolve(testDirectory, "../../tool/win32-x64/qil/qil.exe"),
      toolRoot: path.resolve(testDirectory, "../../tool"),
      catalogPath,
      coordinator: new TaskCoordinator(),
    });
    await assert.rejects(
      service.resolveProgrammer(model, { path: programmerPath, acknowledged: false, phrase: RISK_TEXT }),
      (error) => error.code === "EDL_THIRD_PARTY_PROGRAMMER_CONFIRMATION_REQUIRED",
    );
    await assert.rejects(
      service.resolveProgrammer(model, { path: programmerPath, acknowledged: true, phrase: `${RISK_TEXT}。` }),
      (error) => error.code === "EDL_THIRD_PARTY_PROGRAMMER_CONFIRMATION_REQUIRED",
    );
    const resolved = await service.resolveProgrammer(model, { path: programmerPath, acknowledged: true, phrase: RISK_TEXT });
    assert.deepEqual(resolved, { path: programmerPath, source: "third-party", verified: false });
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("built-in Programmer is rehashed before Sahara and modified files are blocked", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-built-in-programmer-"));
  const programmerRoot = path.join(temp, "programmers", "NX809J", "devprg");
  const programmerPath = path.join(programmerRoot, "qsahara_device_programmer.xml");
  const candidatesPath = path.join(temp, "programmer-candidates.json");
  const payload = Buffer.from("verified-programmer");
  try {
    await mkdir(programmerRoot, { recursive: true });
    await writeFile(programmerPath, payload);
    await writeFile(candidatesPath, JSON.stringify({ version: 1, models: [
      {
        code: "NX809J",
        programmer: "NX809J/devprg/qsahara_device_programmer.xml",
        legacyVerified: true,
        artifact: {
          primaryFilename: "qsahara_device_programmer.xml",
          files: [{ filename: "qsahara_device_programmer.xml", size: payload.length, sha256: createHash("sha256").update(payload).digest("hex") }],
        },
      },
      ...Array.from({ length: 34 }, (_, index) => ({ code: `FILLER${index}`, programmer: "unused", legacyVerified: true, artifact: { primaryFilename: "unused", files: [{ filename: "unused", size: 1, sha256: "0".repeat(64) }] } })),
    ] }));
    const service = new QilService({
      executable: path.join(temp, "qil"),
      toolRoot: temp,
      catalogPath,
      programmerCandidatesPath: candidatesPath,
      coordinator: new TaskCoordinator(),
    });
    const model = { code: "NX809J", programmer: "NX809J/devprg/qsahara_device_programmer.xml" };
    assert.deepEqual(await service.resolveProgrammer(model), { path: programmerPath, source: "built-in", verified: true });
    await writeFile(programmerPath, "modified-programmer");
    await assert.rejects(
      () => service.resolveProgrammer(model),
      (error) => error.code === "BUILTIN_PROGRAMMER_INTEGRITY_FAILED" && /禁止执行 Sahara/.test(error.message),
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

resourceTest("all 35 built-in Programmer artifacts match the packaged integrity manifest", { resources: [path.resolve(testDirectory, "../../tool/programmers")] }, async () => {
  const toolRoot = path.resolve(testDirectory, "../../tool");
  const service = new QilService({
    executable: path.join(toolRoot, "win32-x64/qil/qil.exe"),
    toolRoot,
    catalogPath,
    coordinator: new TaskCoordinator(),
  });
  const models = await loadSupportedModels(catalogPath);
  const resolved = [];
  for (const model of models) resolved.push(await service.resolveProgrammer(model));
  assert.equal(resolved.length, 35);
  assert.equal(resolved.every((entry) => entry.verified === true && entry.source === "built-in"), true);
  assert.match(resolved[models.findIndex((model) => model.code === "NX619J")].path, /NX619J[\\/]devprg$/);
});

test("every QIL process runs in an isolated writable workspace and removes generated logs", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-runtime-"));
  const toolRoot = path.join(temp, "readonly-tool");
  const executable = path.join(toolRoot, "qil", "qil");
  let runtimeDirectory;
  try {
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(executable, "qil");
    const service = new QilService({
      executable,
      toolRoot,
      catalogPath,
      coordinator: new TaskCoordinator(),
      runner: async (_command, _args, options) => {
        runtimeDirectory = options.cwd;
        assert.notEqual(runtimeDirectory, path.dirname(executable));
        assert.equal(options.env.TMPDIR, runtimeDirectory);
        assert.equal(options.env.TMP, runtimeDirectory);
        assert.equal(options.env.TEMP, runtimeDirectory);
        await writeFile(path.join(runtimeDirectory, "qil-generated.log"), "transient log");
        assert.equal((await stat(path.join(runtimeDirectory, "qil-generated.log"))).isFile(), true);
        return { stdout: "QIL 1.2.4", stderr: "" };
      },
    });
    const result = await service.execute(["--version"]);
    assert.equal(result.stdout, "QIL 1.2.4");
    await assert.rejects(stat(runtimeDirectory), (error) => error.code === "ENOENT");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QIL runtime workspace is removed after command failure", async () => {
  const toolRoot = path.resolve(testDirectory, "../../tool");
  let runtimeDirectory;
  const service = new QilService({
    executable: path.join(toolRoot, "win32-x64/qil/qil.exe"),
    toolRoot,
    catalogPath,
    coordinator: new TaskCoordinator(),
    runner: async (_command, _args, options) => {
      runtimeDirectory = options.cwd;
      await writeFile(path.join(runtimeDirectory, "failed-session.log"), "failure details");
      throw new Error("simulated QIL failure");
    },
  });
  await assert.rejects(service.execute(["--devices"]), /simulated QIL failure/);
  await assert.rejects(stat(runtimeDirectory), (error) => error.code === "ENOENT");
});

test("QIL probe requests verbose programmer logs and issues a token only after exact verification", async t => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-probe-rule-"));
  const calls = [];
  const toolRoot = path.resolve(testDirectory, "../../tool");
  try {
    const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
    catalog.models.find((model) => model.code === "NX809J").firehoseMatch = { edlChipIds: ["0x294"] };
    const configuredCatalogPath = path.join(temp, "supported-models.json");
    await writeFile(configuredCatalogPath, JSON.stringify(catalog), "utf8");
    const service = new QilService({
      executable: path.join(toolRoot, "win32-x64/qil/qil.exe"),
      toolRoot,
      catalogPath: configuredCatalogPath,
      programmerCandidatesPath: path.resolve(testDirectory, "../../desktop/config/programmer-candidates.json"),
      coordinator: new TaskCoordinator(),
      runner: async (_command, args) => {
        calls.push(args);
        return {
          stdout: "Chip serial num (0xABC)\nMemory Type: UFS\nSector Size In Bytes: 4096\nPhysical Partitions: 6",
          stderr: "",
        };
      },
    });

    await useSyntheticProgrammers(t, service);
    const result = await service.probe({ deviceId: "edl-660", modelCode: "NX809J", discoveryFacts: { chipId: "0x294" } });
    assert.ok(calls[0].includes("--verbose"));
    assert.ok(calls[0].includes("--reset=false"));
    assert.equal(result.facts.chipId, null);
    assert.equal(result.facts.edlChipId, "0x294");
    assert.equal(result.discoveryVerification.status, "matched");
    assert.equal(result.hardwareVerification.matchMethod, "edl-chip-id+firehose-storage");
    assert.equal(result.deviceId, "edl-660");
    assert.equal(result.model.code, "NX809J");
    assert.equal(typeof result.token, "string");
    assert.ok(result.token.length >= 32);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("GPT parser and toolbox-compatible backup classification preserve exact defaults", () => {
  const parsed = parseGpt(createSyntheticGpt(), { lun: 0, sectorSize: 4096 });
  assert.deepEqual(parsed.partitions[0], {
    id: "lun0:boot",
    index: 1,
    name: "boot",
    lun: 0,
    startSector: 40,
    endSector: 47,
    sectors: 8,
    sectorSize: 4096,
    sizeBytes: 32768,
    typeGuid: "01010101010101010101010101010101",
    uniqueGuid: "02020202020202020202020202020202",
  });
  const classified = classifyBackupPartitions([
    parsed.partitions[0],
    { ...parsed.partitions[0], id: "lun0:userdata", name: "userdata" },
    { ...parsed.partitions[0], id: "lun0:last_parti", name: "last_parti" },
    { ...parsed.partitions[0], id: "lun0:empty", name: "empty", sectors: 0 },
  ]);
  assert.equal(classified[0].backup.selected, true);
  assert.equal(classified[1].backup.category, "excluded");
  assert.equal(classified[1].backup.selected, false);
  assert.equal(classified[2].backup.selected, false);
  assert.equal(classified[3].backup.category, "unavailable");
  assert.equal(classified[3].backup.mutable, false);
});

test("rawprogram uses the required lunN_partition image names", () => {
  const [xml] = createRawprogramXml(parseGpt(createSyntheticGpt(), { lun: 0, sectorSize: 4096 }).partitions);
  assert.equal(xml.filename, "rawprogram0.xml");
  assert.match(xml.contents, /filename="lun0_boot\.img"/);
  assert.match(xml.contents, /physical_partition_number="0"/);
  assert.match(xml.contents, /start_sector="40"/);
});

test("9008 backup blocks sanitized filename collisions before reading", () => {
  const base = { lun: 0, index: 0 };
  assert.throws(
    () => requireUniqueBackupFilenames([
      { ...base, id: "lun0:foo-colon", name: "foo:bar" },
      { ...base, id: "lun0:foo-question", name: "foo?bar", index: 1 },
    ]),
    (error) => error.code === "BACKUP_FILENAME_CONFLICT" && error.filename === "lun0_foo_bar.img",
  );
  assert.deepEqual(requireUniqueBackupFilenames([
    { ...base, id: "lun0:boot", name: "boot" },
    { ...base, lun: 1, id: "lun1:boot", name: "boot" },
  ]).map((entry) => entry.filename), ["lun0_boot.img", "lun1_boot.img"]);
});

test("9008 startup removes only journaled incomplete backup directories", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-backup-journal-incomplete-"));
  const outputRoot = path.join(temp, "output");
  const userData = path.join(temp, "user-data");
  await mkdir(outputRoot, { recursive: true });
  const stagingDirectory = await mkdtemp(path.join(outputRoot, ".lsadh-backup-"));
  const finalDirectory = path.join(outputRoot, "AndroidDeviceHelper_NX809J_20260904T120000Z");
  const journalPath = path.join(userData, "incomplete-backups.json");
  try {
    await registerIncompleteBackup(journalPath, { stagingDirectory, finalDirectory });
    await writeFile(path.join(stagingDirectory, "partial.img"), "partial");
    assert.deepEqual(await cleanupIncompleteBackups(journalPath), { cleaned: 1, recovered: 0, stale: 0, skipped: 0 });
    await assert.rejects(() => stat(stagingDirectory), /ENOENT/);
    await assert.rejects(() => stat(journalPath), /ENOENT/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 startup preserves and finalizes a fully verified backup after an interrupted rename", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-backup-journal-ready-"));
  const outputRoot = path.join(temp, "output");
  await mkdir(outputRoot, { recursive: true });
  const stagingDirectory = await mkdtemp(path.join(outputRoot, ".lsadh-backup-"));
  const finalDirectory = path.join(outputRoot, "AndroidDeviceHelper_NX809J_20260904T120001Z");
  const journalPath = path.join(temp, "user-data", "incomplete-backups.json");
  try {
    const transaction = await registerIncompleteBackup(journalPath, { stagingDirectory, finalDirectory });
    await writeFile(path.join(stagingDirectory, "lun0_boot.img"), "verified");
    await markBackupReady(transaction);
    assert.deepEqual(await cleanupIncompleteBackups(journalPath), { cleaned: 0, recovered: 1, stale: 0, skipped: 0 });
    assert.equal(await readFile(path.join(finalDirectory, "lun0_boot.img"), "utf8"), "verified");
    assert.deepEqual(await readdir(finalDirectory), ["lun0_boot.img"]);
    await assert.rejects(() => stat(journalPath), /ENOENT/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 startup never deletes a directory without a matching ownership token", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-backup-journal-foreign-"));
  const outputRoot = path.join(temp, "output");
  await mkdir(outputRoot, { recursive: true });
  const stagingDirectory = await mkdtemp(path.join(outputRoot, ".lsadh-backup-"));
  const finalDirectory = path.join(outputRoot, "AndroidDeviceHelper_NX809J_20260904T120002Z");
  const journalPath = path.join(temp, "user-data", "incomplete-backups.json");
  try {
    await registerIncompleteBackup(journalPath, { stagingDirectory, finalDirectory });
    await writeFile(path.join(stagingDirectory, ".lsadh-incomplete-backup.json"), JSON.stringify({ version: 1, token: "foreign", state: "incomplete" }));
    assert.deepEqual(await cleanupIncompleteBackups(journalPath), { cleaned: 0, recovered: 0, stale: 0, skipped: 1 });
    assert.equal((await stat(stagingDirectory)).isDirectory(), true);
    assert.equal((await stat(journalPath)).isFile(), true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 startup never moves or deletes a backup whose marker targets another final directory", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-backup-journal-target-mismatch-"));
  const outputRoot = path.join(temp, "output");
  await mkdir(outputRoot, { recursive: true });
  const stagingDirectory = await mkdtemp(path.join(outputRoot, ".lsadh-backup-"));
  const finalDirectory = path.join(outputRoot, "AndroidDeviceHelper_NX809J_20260904T120003Z");
  const journalPath = path.join(temp, "user-data", "incomplete-backups.json");
  try {
    const transaction = await registerIncompleteBackup(journalPath, { stagingDirectory, finalDirectory });
    await writeFile(path.join(stagingDirectory, ".lsadh-incomplete-backup.json"), JSON.stringify({
      version: 1,
      token: transaction.token,
      state: "ready",
      finalDirectory: path.join(outputRoot, "AndroidDeviceHelper_NX809J_20260904T999999Z"),
    }));
    assert.deepEqual(await cleanupIncompleteBackups(journalPath), { cleaned: 0, recovered: 0, stale: 0, skipped: 1 });
    assert.equal((await stat(stagingDirectory)).isDirectory(), true);
    await assert.rejects(() => stat(finalDirectory), /ENOENT/);
    assert.equal((await stat(journalPath)).isFile(), true);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 startup fails closed when the recovery journal is corrupted", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-backup-journal-corrupt-"));
  const outputRoot = path.join(temp, "output");
  const stagingDirectory = path.join(outputRoot, ".lsadh-backup-owned");
  const journalPath = path.join(temp, "user-data", "incomplete-backups.json");
  try {
    await mkdir(stagingDirectory, { recursive: true });
    await mkdir(path.dirname(journalPath), { recursive: true });
    await writeFile(path.join(stagingDirectory, ".lsadh-incomplete-backup.json"), JSON.stringify({ version: 1, token: "owned", state: "incomplete" }));
    await writeFile(journalPath, "{not-json");
    await assert.rejects(() => cleanupIncompleteBackups(journalPath), /已停止自动清理以保护现有文件/);
    assert.equal((await stat(stagingDirectory)).isDirectory(), true);
    assert.equal(await readFile(journalPath, "utf8"), "{not-json");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 image inspection accepts raw/sparse and blocks compressed payloads", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-images-"));
  try {
    const rawPath = path.join(temp, "boot.img");
    await writeFile(rawPath, Buffer.alloc(4096, 3));
    assert.deepEqual(await inspectAndroidImage(rawPath), { path: rawPath, fileSize: 4096, expandedSize: 4096, format: "raw" });

    const sparsePath = path.join(temp, "system.img");
    const sparseHeader = Buffer.alloc(28);
    sparseHeader.writeUInt32LE(0xed26ff3a, 0);
    sparseHeader.writeUInt16LE(1, 4);
    sparseHeader.writeUInt16LE(0, 6);
    sparseHeader.writeUInt16LE(28, 8);
    sparseHeader.writeUInt16LE(12, 10);
    sparseHeader.writeUInt32LE(4096, 12);
    sparseHeader.writeUInt32LE(16, 16);
    sparseHeader.writeUInt32LE(1, 20);
    await writeFile(sparsePath, sparseHeader);
    const sparse = await inspectAndroidImage(sparsePath);
    assert.equal(sparse.format, "sparse");
    assert.equal(sparse.expandedSize, 65536);

    const compressedPath = path.join(temp, "compressed.img");
    await writeFile(compressedPath, Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
    await assert.rejects(() => inspectAndroidImage(compressedPath), /不支持压缩镜像/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("dynamic super extents map from 512-byte liblp sectors to GPT/LUN sectors", () => {
  const superPartition = { id: "lun0:super", index: 4, name: "super", lun: 0, startSector: 100, sectors: 1000, sectorSize: 4096, sizeBytes: 4096000 };
  const logical = mapLogicalSuperPartitions(superPartition, {
    partitions: [{
      index: 1,
      name: "system_a",
      disabled: false,
      sizeBytes: 8192,
      metadataSlots: [0],
      extents: [
        { targetType: 0, blockDeviceName: "super", targetData512: 8, numSectors512: 8 },
        { targetType: 0, blockDeviceName: "super", targetData512: 16, numSectors512: 8 },
      ],
    }],
  }, [superPartition]);
  assert.equal(logical[0].parentSuper, "lun0:super");
  assert.equal(logical[0].extentMappings[0].startSector, 101);
  assert.equal(logical[0].extentMappings[0].sectors, 1);
  assert.equal(logical[0].extentMappings[1].logicalOffsetBytes, 4096);
  const classified = classifyBackupPartitions([superPartition, ...logical]);
  assert.equal(classified[0].backup.category, "excluded");
  assert.equal(classified[1].backup.category, "included");
});

test("9008 backup rejects physical super and its logical partition in one selection", () => {
  const physical = { id: "lun3:super", name: "super", lun: 3, logical: false };
  const system = { id: "logical:system_a", name: "system_a", lun: 3, logical: true, parentSuper: physical.id };
  assert.throws(
    () => requireNonOverlappingSuperBackupSelection([physical, system]),
    (error) => error.code === "BACKUP_SUPER_DUPLICATE_SELECTION"
      && error.physicalPartitionId === physical.id
      && error.logicalPartitionId === system.id,
  );
  assert.deepEqual(requireNonOverlappingSuperBackupSelection([system]), [system]);
});

test("9008 backup service enforces super mutual exclusion before device I/O", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-super-selection-"));
  let deviceIo = false;
  const service = new QilService({
    executable: path.join(temp, "qil"),
    toolRoot: temp,
    catalogPath,
    coordinator: new TaskCoordinator(),
    runner: async () => { deviceIo = true; return { stdout: "", stderr: "" }; },
  });
  const physical = { id: "lun3:super", name: "super", lun: 3, sectors: 1024, sectorSize: 4096, backup: { category: "excluded", selected: false, mutable: true } };
  const logical = { id: "logical:system_a", name: "system_a", lun: 3, sectors: 512, sectorSize: 4096, logical: true, parentSuper: physical.id, backup: { category: "included", selected: true, mutable: true } };
  service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(temp, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 4 } });
  service.partitionScans.set("scan", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", createdAt: Date.now(), workingDirectory: path.join(temp, "scan"), partitions: [physical, logical], numLuns: 4, sectorSize: 4096 });
  try {
    await assert.rejects(
      () => service.backupPartitions({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", scanToken: "scan", partitionIds: [physical.id, logical.id], outputRoot: path.join(temp, "output") }),
      (error) => error.code === "BACKUP_SUPER_DUPLICATE_SELECTION",
    );
    assert.equal(deviceIo, false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QIL scan performs the geometry and metadata phases and returns dynamic logical partitions", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-super-scan-"));
  const toolRoot = path.join(temp, "tool");
  const executable = path.join(toolRoot, "qil");
  const superPrefix = createSyntheticSuperPrefix();
  const runner = async (_command, args) => {
    if (!args.includes("--read-images")) return { stdout: "", stderr: "" };
    const value = (prefix) => args.find((entry) => entry.startsWith(`${prefix}=`))?.slice(prefix.length + 1);
    const buildDirectory = value("--build");
    const outputDirectory = value("--read-image-path");
    await mkdir(outputDirectory, { recursive: true });
    const requested = value("--raw-program").split(";");
    for (const xmlName of requested) {
      const contents = await readFile(path.join(buildDirectory, xmlName), "utf8");
      for (const match of contents.matchAll(/<program\b[^>]*filename="([^"]+)"[^>]*>/gi)) {
        const filename = match[1];
        const payload = filename.startsWith("gpt_main")
          ? createSyntheticGpt({ name: "super", startSector: 40, endSector: 100000 })
          : filename.startsWith("super_geometry") ? superPrefix.subarray(0, 12288)
            : filename.startsWith("super_metadata") ? superPrefix
              : Buffer.alloc(4096, 7);
        await writeFile(path.join(outputDirectory, filename), payload);
      }
    }
    return { stdout: "Read completed", stderr: "" };
  };
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    const service = new QilService({ executable, toolRoot, catalogPath, coordinator: new TaskCoordinator(), runner });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), programmerSource: "built-in", facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    const scan = await service.scanPartitions({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified" });
    assert.equal(scan.deviceId, "edl-1");
    assert.equal(scan.verificationToken, "verified");
    const superPartition = scan.partitions.find((partition) => partition.name === "super");
    const systemA = scan.partitions.find((partition) => partition.name === "system_a");
    const systemB = scan.partitions.find((partition) => partition.name === "system_b");
    assert.equal(superPartition.backup.category, "excluded");
    assert.equal(systemA.backup.category, "included");
    assert.equal(systemA.extentMappings[0].startSector, 56);
    assert.equal(systemB.extentMappings[0].startSector, 57);
    assert.deepEqual(scan.superWarnings, []);
    await rm(service.partitionScans.get(scan.scanToken).workingDirectory, { recursive: true, force: true });
    service.partitionScans.delete(scan.scanToken);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QFIL package inspection blocks missing images and reports oversize warnings", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qfil-"));
  try {
    await writeFile(path.join(temp, "boot.img"), Buffer.alloc(2048));
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="boot_a" physical_partition_number="0" start_sector="10" num_partition_sectors="2" SECTOR_SIZE_IN_BYTES="512" /></data>`);
    await writeFile(path.join(temp, "manifest.json"), JSON.stringify({ format: "LS_AndroidDeviceHelper-QFIL-Directory-Backup", model: { code: "NX809J" } }));
    const result = await inspectQfilPackage(temp);
    assert.equal(result.steps.length, 1);
    assert.equal(result.steps[0].label, "boot_a");
    assert.equal(result.warnings[0].code, "IMAGE_EXCEEDS_PARTITION");
    assert.equal(result.productCode, "NX809J");
    assert.equal(result.productCodeSource, "manifest.json:model.code");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QFIL package inspection strongly blocks malformed XML before building flash steps", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qfil-invalid-xml-"));
  try {
    await writeFile(path.join(temp, "boot.img"), Buffer.alloc(4096));
    await writeFile(path.join(temp, "rawprogram0.xml"), `<data><program filename="boot.img" label="boot"><broken></data>`);
    await assert.rejects(() => inspectQfilPackage(temp), /rawprogram0\.xml XML 语法无法解析/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QFIL package inspection validates every auto-detected patch XML", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "qfil-patch-"));
  try {
    await writeFile(path.join(temp, "boot.img"), Buffer.alloc(512));
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="boot" physical_partition_number="0" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512" /></data>`);
    await writeFile(path.join(temp, "patch0.xml"), `<patches><patch value="1"></patches>`);
    await assert.rejects(() => inspectQfilPackage(temp), /patch0\.xml XML 语法无法解析/);
    await writeFile(path.join(temp, "patch0.xml"), `<?xml version="1.0"?><patches><patch filename="DISK" physical_partition_number="0" start_sector="10" byte_offset="0" size_in_bytes="4" value="1" SECTOR_SIZE_IN_BYTES="512" /></patches>`);
    const inspected = await inspectQfilPackage(temp);
    assert.deepEqual(inspected.patchFiles, ["patch0.xml"]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QFIL package inspection blocks empty partition names and invalid flash geometry", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "qfil-geometry-"));
  try {
    await writeFile(path.join(temp, "boot.img"), Buffer.alloc(512));
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="" physical_partition_number="0" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512" /></data>`);
    await assert.rejects(
      () => inspectQfilPackage(temp),
      (error) => error.code === "EDL_PACKAGE_PARTITION_NAME_EMPTY" && /分区名为空/.test(error.message),
    );

    const invalidPrograms = [
      { attributes: `label="boot" physical_partition_number="-1" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512"`, field: "LUN" },
      { attributes: `label="boot" physical_partition_number="0" start_sector="ten" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512"`, field: "起始扇区" },
      { attributes: `label="boot" physical_partition_number="0" start_sector="10" num_partition_sectors="0" SECTOR_SIZE_IN_BYTES="512"`, field: "分区扇区数" },
      { attributes: `label="boot" physical_partition_number="0" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="1024"`, field: "扇区大小" },
      { attributes: `label="boot" physical_partition_number="0" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512" file_sector_offset="-1"`, field: "文件扇区偏移" },
      { attributes: `label="boot" physical_partition_number="0" start_sector="NUM_DISK_SECTORS-99999999999999999." num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512"`, field: "起始扇区" },
      { attributes: `label="boot" physical_partition_number="0" start_sector="10" num_partition_sectors="9007199254740991" SECTOR_SIZE_IN_BYTES="4096"`, field: "分区容量" },
    ];
    for (const candidate of invalidPrograms) {
      await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" ${candidate.attributes} /></data>`);
      await assert.rejects(
        () => inspectQfilPackage(temp),
        (error) => error.code === "EDL_PACKAGE_GEOMETRY_INVALID" && error.message.includes(candidate.field),
      );
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QFIL package inspection blocks image links that escape the selected directory", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "qfil-link-"));
  const outside = await mkdtemp(path.join(os.tmpdir(), "qfil-outside-"));
  try {
    const outsideImage = path.join(outside, "boot.img");
    await writeFile(outsideImage, Buffer.alloc(512));
    const {relativeFile} = await linkExternalFile(outsideImage, temp);
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="${relativeFile}" label="boot" physical_partition_number="0" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512" /></data>`);
    await assert.rejects(() => inspectQfilPackage(temp), /指向目录外部/);
  } finally {
    await rm(temp, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("QFIL package inspection validates sparse expanded size and blocks compressed img files", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qfil-sparse-"));
  try {
    const sparseHeader = Buffer.alloc(28);
    sparseHeader.writeUInt32LE(0xed26ff3a, 0);
    sparseHeader.writeUInt16LE(1, 4);
    sparseHeader.writeUInt16LE(0, 6);
    sparseHeader.writeUInt16LE(28, 8);
    sparseHeader.writeUInt16LE(12, 10);
    sparseHeader.writeUInt32LE(4096, 12);
    sparseHeader.writeUInt32LE(16, 16);
    sparseHeader.writeUInt32LE(1, 20);
    await writeFile(path.join(temp, "system.img"), sparseHeader);
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="system.img" label="system_a" physical_partition_number="0" start_sector="10" num_partition_sectors="8" SECTOR_SIZE_IN_BYTES="4096" /></data>`);
    const result = await inspectQfilPackage(temp);
    assert.equal(result.steps[0].imageFormat, "sparse");
    assert.equal(result.steps[0].imageSize, 28);
    assert.equal(result.steps[0].expandedSize, 65536);
    assert.equal(result.warnings[0].imageSize, 65536);
    assert.equal(result.warnings[0].capacity, 32768);

    await writeFile(path.join(temp, "system.img"), Buffer.from([0x1f, 0x8b, 0x08, 0x00]));
    await assert.rejects(() => inspectQfilPackage(temp), /不支持压缩镜像/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QFIL package inspection reports XML SHA-256 mismatches as confirmable warnings", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qfil-hash-"));
  try {
    const image = Buffer.alloc(4096, 0x5a);
    await writeFile(path.join(temp, "boot.img"), image);
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="boot_a" physical_partition_number="0" start_sector="10" num_partition_sectors="2" SECTOR_SIZE_IN_BYTES="4096" SHA256="${"0".repeat(64)}" /></data>`);
    const mismatch = await inspectQfilPackage(temp);
    assert.equal(mismatch.warnings.length, 1);
    assert.equal(mismatch.warnings[0].code, "IMAGE_HASH_MISMATCH");
    assert.equal(mismatch.warnings[0].expectedSha256, "0".repeat(64));
    assert.equal(mismatch.warnings[0].actualSha256, createHash("sha256").update(image).digest("hex"));
    assert.match(mismatch.warnings[0].message, /可能已损坏或被修改/);

    const expectedSha256 = createHash("sha256").update(image).digest("hex");
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="boot_a" physical_partition_number="0" start_sector="10" num_partition_sectors="2" SECTOR_SIZE_IN_BYTES="4096" sha256="${expectedSha256}" /></data>`);
    const valid = await inspectQfilPackage(temp);
    assert.deepEqual(valid.warnings, []);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QFIL package inspection verifies SHA256SUMS and warns when backup metadata is changed or omitted", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qfil-package-hash-"));
  try {
    await writeFile(path.join(temp, "boot.img"), Buffer.alloc(4096, 0x7c));
    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="boot_a" physical_partition_number="0" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="4096" /></data>`);
    await writeFile(path.join(temp, "manifest.json"), JSON.stringify({ format: "LS_AndroidDeviceHelper-QFIL-Directory-Backup", model: { code: "NX809J" } }));
    await writeSha256Sums(temp, ["boot.img", "rawprogram0.xml", "manifest.json"]);

    const valid = await inspectQfilPackage(temp);
    assert.deepEqual(valid.warnings, []);
    assert.deepEqual(valid.checksum, {
      present: true,
      filename: "SHA256SUMS",
      entryCount: 3,
      verifiedCount: 3,
      warnings: [],
    });

    await writeFile(path.join(temp, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="boot_b" physical_partition_number="0" start_sector="10" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="4096" /></data>`);
    const changed = await inspectQfilPackage(temp);
    assert.equal(changed.warnings.length, 1);
    assert.equal(changed.warnings[0].code, "PACKAGE_CHECKSUM_MISMATCH");
    assert.equal(changed.warnings[0].filename, "rawprogram0.xml");
    assert.match(changed.warnings[0].message, /文件可能已损坏或被修改/);

    await writeSha256Sums(temp, ["boot.img", "manifest.json"]);
    const omitted = await inspectQfilPackage(temp);
    assert.equal(omitted.warnings.length, 1);
    assert.equal(omitted.warnings[0].code, "PACKAGE_CHECKSUM_ENTRY_MISSING");
    assert.equal(omitted.warnings[0].filename, "rawprogram0.xml");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("Firehose clear-data XML uses exact GPT ranges instead of physical LUN erase", () => {
  const xml = createFirehoseEraseXml([
    { name: "userdata", lun: 3, startSector: 1024, sectors: 4096, sectorSize: 4096 },
    { name: "metadata", lun: 3, startSector: 512, sectors: 128, sectorSize: 4096 },
  ]);
  assert.match(xml, /<erase label="userdata" physical_partition_number="3" start_sector="1024" num_partition_sectors="4096" SECTOR_SIZE_IN_BYTES="4096"/);
  assert.match(xml, /<erase label="metadata" physical_partition_number="3" start_sector="512" num_partition_sectors="128" SECTOR_SIZE_IN_BYTES="4096"/);
  assert.doesNotMatch(xml, /<program/);
});

test("QIL scan and backup create a self-contained QFIL directory with independent checksums", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-backup-"));
  const toolRoot = path.join(temp, "tool");
  const outputRoot = path.join(temp, "backups");
  const executable = path.join(toolRoot, "qil");
  const runner = async (_command, args) => {
    if (!args.includes("--read-images")) return { stdout: "", stderr: "" };
    const value = (prefix) => args.find((entry) => entry.startsWith(`${prefix}=`))?.slice(prefix.length + 1);
    const buildDirectory = value("--build");
    const outputDirectory = value("--read-image-path");
    await mkdir(outputDirectory, { recursive: true });
    const xmlFiles = (await readdir(buildDirectory)).filter((name) => /^rawprogram\d+\.xml$/i.test(name));
    for (const xmlName of xmlFiles) {
      const contents = await readFile(path.join(buildDirectory, xmlName), "utf8");
      for (const match of contents.matchAll(/<program\b[^>]*filename="([^"]+)"[^>]*>/gi)) {
        const filename = match[1];
        const payload = filename.startsWith("gpt_main") ? createSyntheticGpt() : Buffer.alloc(4096, 7);
        await writeFile(path.join(outputDirectory, filename), payload);
      }
    }
    return { stdout: "Read completed", stderr: "" };
  };
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    const backupJournalPath = path.join(temp, "user-data", "incomplete-backups.json");
    const service = new QilService({ executable, toolRoot, catalogPath, coordinator: new TaskCoordinator(), runner, backupJournalPath });
    service.verificationTokens.set("verified", {
      deviceId: "edl-1",
      modelCode: "NX809J",
      createdAt: Date.now(),
      programmerPath: path.join(toolRoot, "programmer.elf"),
      programmerSource: "built-in",
      facts: { hwid: "NX809J", chipId: "SM8850", boardId: "CANOE", storageType: "UFS", sectorSize: 4096, numLuns: 1 },
    });
    const scan = await service.scanPartitions({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified" });
    assert.equal(scan.partitions.length, 1);
    assert.equal(scan.partitions[0].backup.selected, true);
    const backup = await service.backupPartitions({
      deviceId: "edl-1",
      modelCode: "NX809J",
      verificationToken: "verified",
      scanToken: scan.scanToken,
      partitionIds: [scan.partitions[0].id],
      outputRoot,
    });
    const files = await readdir(backup.outputDirectory);
    assert.deepEqual(files.sort(), ["SHA256SUMS", "gpt_backup0.bin", "gpt_main0.bin", "lun0_boot.img", "manifest.json", "rawprogram0.xml"].sort());
    const rawprogram = await readFile(path.join(backup.outputDirectory, "rawprogram0.xml"), "utf8");
    assert.match(rawprogram, /filename="lun0_boot\.img"/);
    assert.match(rawprogram, /filename="gpt_main0\.bin"/);
    assert.match(rawprogram, /filename="gpt_backup0\.bin"/);
    const manifest = JSON.parse(await readFile(path.join(backup.outputDirectory, "manifest.json"), "utf8"));
    assert.equal(manifest.partitions[0].filename, "lun0_boot.img");
    assert.deepEqual(manifest.verification, {
      verified: true,
      algorithm: "SHA-256",
      fileCount: 5,
      verifiedAt: backup.verification.verifiedAt,
    });
    assert.equal(backup.verification.verified, true);
    assert.equal(backup.verification.fileCount, 5);
    assert.equal(backup.recoveryWarning, null);
    await assert.rejects(() => stat(backupJournalPath), /ENOENT/);
    const sums = await readFile(path.join(backup.outputDirectory, "SHA256SUMS"), "utf8");
    assert.match(sums, /^[a-f0-9]{64}  lun0_boot\.img$/m);
    assert.match(sums, /^[a-f0-9]{64}  rawprogram0\.xml$/m);
    assert.match(sums, /^[a-f0-9]{64}  manifest\.json$/m);
    assert.equal(sums.trim().split("\n").length, 5);
    assert.doesNotMatch(sums, /images\//);
    assert.equal(service.partitionScans.size, 0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("backup package verification re-reads data and flash metadata files", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-backup-verify-"));
  try {
    const fixtures = [
      ["lun0_boot.img", Buffer.from("verified backup payload")],
      ["rawprogram0.xml", Buffer.from("<data><program label=\"boot\" /></data>")],
      ["manifest.json", Buffer.from('{"model":{"code":"NX809J"}}')],
    ];
    for (const [filename, contents] of fixtures) await writeFile(path.join(temp, filename), contents);
    const expected = fixtures.map(([filename, contents]) => ({ filename, size: contents.length, sha256: createHash("sha256").update(contents).digest("hex") }));
    const verified = await verifyBackupPayloads(temp, expected);
    assert.equal(verified.verified, true);
    assert.equal(verified.algorithm, "SHA-256");
    assert.equal(verified.fileCount, 3);

    await writeFile(path.join(temp, "rawprogram0.xml"), Buffer.from("<data><program label=\"userdata\" /></data>"));
    await assert.rejects(() => verifyBackupPayloads(temp, expected), (error) => error.code === "BACKUP_VERIFY_FAILED");
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("incomplete backup verification result deletes the staging directory", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-backup-cleanup-"));
  const toolRoot = path.join(temp, "tool");
  const outputRoot = path.join(temp, "backups");
  const executable = path.join(toolRoot, "qil");
  const runner = async (_command, args) => {
    if (!args.includes("--read-images")) return { stdout: "", stderr: "" };
    const value = (prefix) => args.find((entry) => entry.startsWith(`${prefix}=`))?.slice(prefix.length + 1);
    const buildDirectory = value("--build");
    const outputDirectory = value("--read-image-path");
    await mkdir(outputDirectory, { recursive: true });
    for (const xmlName of (await readdir(buildDirectory)).filter((name) => /^rawprogram\d+\.xml$/i.test(name))) {
      const contents = await readFile(path.join(buildDirectory, xmlName), "utf8");
      for (const match of contents.matchAll(/<program\b[^>]*filename="([^"]+)"[^>]*>/gi)) {
        const filename = match[1];
        await writeFile(path.join(outputDirectory, filename), filename.startsWith("gpt_main") ? createSyntheticGpt() : Buffer.alloc(4096, 7));
      }
    }
    return { stdout: "Read completed", stderr: "" };
  };
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    const backupVerifier = async () => ({ verified: true, algorithm: "SHA-256", fileCount: 0, verifiedAt: new Date().toISOString(), files: [] });
    const service = new QilService({ executable, toolRoot, catalogPath, coordinator: new TaskCoordinator(), runner, backupVerifier });
    service.verificationTokens.set("verified", {
      deviceId: "edl-1",
      modelCode: "NX809J",
      createdAt: Date.now(),
      programmerPath: path.join(toolRoot, "programmer.elf"),
      programmerSource: "built-in",
      facts: { chipId: "660", storageType: "UFS", sectorSize: 4096, numLuns: 1 },
    });
    const scan = await service.scanPartitions({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified" });
    await assert.rejects(() => service.backupPartitions({
      deviceId: "edl-1",
      modelCode: "NX809J",
      verificationToken: "verified",
      scanToken: scan.scanToken,
      partitionIds: [scan.partitions[0].id],
      outputRoot,
    }), (error) => error.code === "BACKUP_VERIFY_FAILED");
    assert.deepEqual(await readdir(outputRoot), []);
    assert.equal(service.partitionScans.size, 0);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("backup cleanup reports deletion separately from deferred startup recovery", async () => {
  const deleted = await attachBackupCleanupResult(new Error("backup failed"), async () => {});
  assert.deepEqual(deleted.backupCleanup, { status: "deleted" });
  assert.equal(deleted.message, "backup failed");

  const deferred = await attachBackupCleanupResult(new Error("backup failed"), async () => {
    throw new Error("permission denied");
  });
  assert.deepEqual(deferred.backupCleanup, { status: "deferred" });
  assert.match(deferred.message, /下次启动时重试：permission denied/);
});

test("logical super backup concatenates extents and emits restorable file offsets", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-logical-"));
  const toolRoot = path.join(temp, "tool");
  const outputRoot = path.join(temp, "backups");
  const scanWorking = path.join(temp, "scan");
  const executable = path.join(toolRoot, "qil");
  const runner = async (_command, args) => {
    if (!args.includes("--read-images")) return { stdout: "", stderr: "" };
    const value = (prefix) => args.find((entry) => entry.startsWith(`${prefix}=`))?.slice(prefix.length + 1);
    const buildDirectory = value("--build");
    const outputDirectory = value("--read-image-path");
    await mkdir(outputDirectory, { recursive: true });
    for (const xmlName of (await readdir(buildDirectory)).filter((name) => /^rawprogram\d+\.xml$/i.test(name))) {
      const contents = await readFile(path.join(buildDirectory, xmlName), "utf8");
      for (const match of contents.matchAll(/<program\b[^>]*filename="([^"]+)"[^>]*>/gi)) {
        const filename = match[1];
        const fill = filename.includes("_0.part") ? 1 : filename.includes("_1.part") ? 2 : 7;
        await writeFile(path.join(outputDirectory, filename), Buffer.alloc(4096, fill));
      }
    }
    return { stdout: "Read completed", stderr: "" };
  };
  try {
    await mkdir(toolRoot, { recursive: true });
    await mkdir(scanWorking, { recursive: true });
    await writeFile(executable, "qil");
    const service = new QilService({ executable, toolRoot, catalogPath, coordinator: new TaskCoordinator(), runner });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), programmerSource: "built-in", facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    const logicalPartition = classifyBackupPartitions([{
      id: "logical:system_a",
      index: 1,
      name: "system_a",
      lun: 0,
      startSector: 101,
      sectors: 2,
      sectorSize: 4096,
      sizeBytes: 8192,
      logical: true,
      parentSuper: "lun0:super",
      extentMappings: [
        { type: "linear", lun: 0, startSector: 101, sectors: 1, sectorSize: 4096, sizeBytes: 4096, logicalOffsetBytes: 0 },
        { type: "linear", lun: 0, startSector: 103, sectors: 1, sectorSize: 4096, sizeBytes: 4096, logicalOffsetBytes: 4096 },
      ],
    }])[0];
    service.partitionScans.set("scan", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", createdAt: Date.now(), workingDirectory: scanWorking, partitions: [logicalPartition], numLuns: 1, sectorSize: 4096 });
    const backup = await service.backupPartitions({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", scanToken: "scan", partitionIds: [logicalPartition.id], outputRoot });
    const image = await readFile(path.join(backup.outputDirectory, "lun0_system_a.img"));
    assert.equal(image.length, 8192);
    assert.equal(image[0], 1);
    assert.equal(image[4096], 2);
    const rawprogram = await readFile(path.join(backup.outputDirectory, "rawprogram0.xml"), "utf8");
    assert.equal((rawprogram.match(/filename="lun0_system_a\.img"/g) || []).length, 2);
    assert.match(rawprogram, /file_sector_offset="0"/);
    assert.match(rawprogram, /file_sector_offset="1"/);
    const manifest = JSON.parse(await readFile(path.join(backup.outputDirectory, "manifest.json"), "utf8"));
    assert.equal(manifest.partitions[0].logical, true);
    assert.equal(manifest.partitions[0].extents.length, 2);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 physical partition flash requires risk confirmation and invokes QIL send-image", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-flash-"));
  const toolRoot = path.join(temp, "tool");
  const executable = path.join(toolRoot, "qil");
  const imagePath = path.join(temp, "boot.img");
  const calls = [];
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    await writeFile(imagePath, Buffer.alloc(8192, 5));
    const service = new QilService({ executable, toolRoot, catalogPath, coordinator: new TaskCoordinator(), runner: async (_command, args) => { calls.push(args); return { stdout: "Write completed", stderr: "" }; } });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), programmerSource: "built-in", facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    const partition = classifyBackupPartitions([{ id: "lun0:boot", index: 1, name: "boot", lun: 0, startSector: 40, sectors: 1, sectorSize: 4096, sizeBytes: 4096 }])[0];
    service.partitionScans.set("scan", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", createdAt: Date.now(), workingDirectory: path.join(temp, "scan"), partitions: [partition], numLuns: 1, sectorSize: 4096 });
    const payload = { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", scanToken: "scan", partitionId: partition.id, imagePath };
    const inspection = await service.inspectPartitionFlash(payload);
    assert.equal(inspection.deviceId, "edl-1");
    assert.equal(inspection.verificationToken, "verified");
    assert.equal(inspection.scanToken, "scan");
    assert.equal(inspection.warnings[0].code, "IMAGE_EXCEEDS_PARTITION");
    await assert.rejects(() => service.flashPartition(payload), (error) => error.code === "EDL_FLASH_CONFIRMATION_REQUIRED");
    const result = await service.flashPartition({ ...payload, warningsConfirmed: true });
    assert.match(result.output, /Write completed/);
    assert.deepEqual(calls.at(-1), ["--send-image", "--device=edl-1", "--memory-type=UFS", `--device-programmer=${path.join(toolRoot, "programmer.elf")}`, `--image-path=${imagePath}`, "--lun=0", "--start-sector=40", "--skip-sahara", "--reset=false"]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("dynamic super raw image maps one file across every physical extent", () => {
  const partition = {
    logical: true,
    name: "system_a",
    sizeBytes: 8192,
    extentMappings: [
      { type: "linear", logicalOffsetBytes: 0, sizeBytes: 4096, lun: 0, startSector: 100, sectors: 1, sectorSize: 4096 },
      { type: "linear", logicalOffsetBytes: 4096, sizeBytes: 4096, lun: 1, startSector: 220, sectors: 1, sectorSize: 4096 },
    ],
  };
  const programs = createLogicalRawFlashPrograms(partition, { format: "raw", path: "/images/system.img", expandedSize: 8192 });
  assert.deepEqual(programs.map(({ lun, startSector, sectors, fileSectorOffset }) => ({ lun, startSector, sectors, fileSectorOffset })), [
    { lun: 0, startSector: 100, sectors: 1, fileSectorOffset: 0 },
    { lun: 1, startSector: 220, sectors: 1, fileSectorOffset: 1 },
  ]);
  assert.throws(() => createLogicalRawFlashPrograms({
    ...partition,
    extentMappings: [{ type: "zero", logicalOffsetBytes: 0, sizeBytes: 8192 }],
  }, { format: "raw", path: "/images/system.img", expandedSize: 8192 }), /zero extent/);
});

test("9008 logical raw partition flash uses QIL rawprogram extent mapping", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-logical-raw-"));
  const toolRoot = path.join(temp, "tool");
  const executable = path.join(toolRoot, "qil");
  const imagePath = path.join(temp, "system.img");
  const calls = [];
  let rawprogram = "";
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    await writeFile(imagePath, Buffer.alloc(8192, 0x5a));
    const service = new QilService({
      executable,
      toolRoot,
      catalogPath,
      coordinator: new TaskCoordinator(),
      runner: async (_command, args) => {
        calls.push(args);
        const rawPath = args.find((entry) => entry.startsWith("--raw-program="))?.slice("--raw-program=".length);
        rawprogram = await readFile(rawPath, "utf8");
        return { stdout: "Logical write completed", stderr: "" };
      },
    });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 2 } });
    const partition = {
      id: "logical:system_a",
      name: "system_a",
      logical: true,
      sizeBytes: 8192,
      sectors: 2,
      sectorSize: 4096,
      lun: 0,
      startSector: 100,
      extentMappings: [
        { type: "linear", logicalOffsetBytes: 0, sizeBytes: 4096, lun: 0, startSector: 100, sectors: 1, sectorSize: 4096 },
        { type: "linear", logicalOffsetBytes: 4096, sizeBytes: 4096, lun: 0, startSector: 200, sectors: 1, sectorSize: 4096 },
      ],
    };
    service.partitionScans.set("scan", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", createdAt: Date.now(), workingDirectory: path.join(temp, "scan"), partitions: [partition], numLuns: 2, sectorSize: 4096 });
    const result = await service.flashPartition({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", scanToken: "scan", partitionId: partition.id, imagePath });
    assert.match(result.output, /Logical write completed/);
    assert.equal(result.inspection.partition.logicalWriteRegions, 2);
    assert.equal(calls[0][0], "--flash-build");
    assert.ok(calls[0].includes("--skip-sahara"));
    assert.match(rawprogram, /start_sector="100"[^>]*file_sector_offset="0"/);
    assert.match(rawprogram, /start_sector="200"[^>]*file_sector_offset="1"/);
    assert.equal((rawprogram.match(/filename="[^"]*system\.img"/g) || []).length, 2);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 logical sparse flash preserves DONT_CARE and materializes RAW/FILL runs", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-logical-sparse-"));
  const toolRoot = path.join(temp, "tool");
  const executable = path.join(toolRoot, "qil");
  const imagePath = path.join(temp, "system.img");
  let rawprogram = "";
  const segmentPayloads = [];
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    await writeFile(imagePath, createSparseImage([
      { type: "raw", blocks: 1, data: Buffer.alloc(4096, 0x31) },
      { type: "dontCare", blocks: 1 },
      { type: "fill", blocks: 1, value: Buffer.from([0x78, 0x56, 0x34, 0x12]) },
    ]));
    const service = new QilService({
      executable,
      toolRoot,
      catalogPath,
      coordinator: new TaskCoordinator(),
      runner: async (_command, args) => {
        const rawPath = args.find((entry) => entry.startsWith("--raw-program="))?.slice("--raw-program=".length);
        rawprogram = await readFile(rawPath, "utf8");
        for (const match of rawprogram.matchAll(/filename="([^"]+\.img)"/g)) segmentPayloads.push(await readFile(match[1]));
        return { stdout: "Sparse logical write completed", stderr: "" };
      },
    });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    const partition = {
      id: "logical:system_a",
      name: "system_a",
      logical: true,
      sizeBytes: 12288,
      sectors: 3,
      sectorSize: 4096,
      lun: 0,
      startSector: 100,
      extentMappings: [
        { type: "linear", logicalOffsetBytes: 0, sizeBytes: 8192, lun: 0, startSector: 100, sectors: 2, sectorSize: 4096 },
        { type: "linear", logicalOffsetBytes: 8192, sizeBytes: 4096, lun: 0, startSector: 300, sectors: 1, sectorSize: 4096 },
      ],
    };
    service.partitionScans.set("scan", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", createdAt: Date.now(), workingDirectory: path.join(temp, "scan"), partitions: [partition], numLuns: 1, sectorSize: 4096 });
    const result = await service.flashPartition({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", scanToken: "scan", partitionId: partition.id, imagePath });
    assert.equal(result.inspection.image.format, "sparse");
    assert.equal(result.inspection.partition.logicalWriteRegions, 2);
    assert.equal((rawprogram.match(/<program\b/g) || []).length, 2);
    assert.match(rawprogram, /start_sector="100"/);
    assert.doesNotMatch(rawprogram, /start_sector="101"/);
    assert.match(rawprogram, /start_sector="300"/);
    assert.equal(segmentPayloads[0].length, 4096);
    assert.equal(segmentPayloads[0][0], 0x31);
    assert.deepEqual([...segmentPayloads[1].subarray(0, 8)], [0x78, 0x56, 0x34, 0x12, 0x78, 0x56, 0x34, 0x12]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 write failure invalidates the Firehose token and every related scan", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-write-failure-"));
  const toolRoot = path.join(temp, "tool");
  const scanWorking = path.join(temp, "scan");
  const executable = path.join(toolRoot, "qil");
  const imagePath = path.join(temp, "boot.img");
  try {
    await mkdir(toolRoot, { recursive: true });
    await mkdir(scanWorking, { recursive: true });
    await writeFile(executable, "qil");
    await writeFile(imagePath, Buffer.alloc(4096));
    const service = new QilService({ executable, toolRoot, catalogPath, coordinator: new TaskCoordinator(), runner: async () => { throw new Error("Firehose write failed"); } });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    const partition = classifyBackupPartitions([{ id: "lun0:boot", index: 1, name: "boot", lun: 0, startSector: 40, sectors: 1, sectorSize: 4096, sizeBytes: 4096 }])[0];
    service.partitionScans.set("scan", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", createdAt: Date.now(), workingDirectory: scanWorking, partitions: [partition], numLuns: 1, sectorSize: 4096 });
    await assert.rejects(() => service.flashPartition({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", scanToken: "scan", partitionId: partition.id, imagePath }), /Firehose write failed/);
    assert.equal(service.verificationTokens.has("verified"), false);
    assert.equal(service.partitionScans.size, 0);
    await assert.rejects(() => stat(scanWorking), /ENOENT/);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("fixed zh-CN Recovery BCB is rehashed before any misc write", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-recovery-asset-"));
  const recoveryRoot = path.join(temp, "recovery");
  const bcbPath = path.join(recoveryRoot, "misc_wipedata.img");
  try {
    await mkdir(recoveryRoot, { recursive: true });
    await writeFile(bcbPath, recoveryFixture());
    const service = new QilService({ executable: path.join(temp, "qil"), toolRoot: temp, catalogPath, coordinator: new TaskCoordinator() });
    const verified = await service.verifyFixedRecoveryAsset("misc_wipedata.img");
    assert.equal(verified.size, 8192);
    assert.equal(verified.sha256, "b49bfca712684e14b0543456b4f6b324c2093f1071f425eb3d38c4ad91359ccb");
    await writeFile(bcbPath, Buffer.alloc(8192));
    await assert.rejects(
      () => service.verifyFixedRecoveryAsset("misc_wipedata.img"),
      (error) => error.code === "RECOVERY_ASSET_INTEGRITY_FAILED" && /禁止写入 misc/.test(error.message),
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 clear-data reuses the post-flash GPT, writes fixed zh-CN BCB, then resets", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-clear-"));
  const toolRoot = path.join(temp, "tool");
  const executable = path.join(toolRoot, "qil");
  const scanWorking = path.join(temp, "post-flash-scan");
  const calls = [];
  let eraseXml = "";
  try {
    await mkdir(path.join(toolRoot, "recovery"), { recursive: true });
    await mkdir(scanWorking, { recursive: true });
    await writeFile(executable, "qil");
    await writeFile(path.join(toolRoot, "recovery", "misc_wipedata.img"), recoveryFixture());
    const service = new QilService({
      executable,
      toolRoot,
      catalogPath,
      coordinator: new TaskCoordinator(),
      runner: async (_command, args) => {
        calls.push(args);
        const xmlPath = args.find((entry) => entry.startsWith("--xml-path="))?.slice("--xml-path=".length);
        if (xmlPath) eraseXml = await readFile(xmlPath, "utf8");
        return { stdout: "OK", stderr: "" };
      },
    });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 4 } });
    const partitions = [
      { id: "lun3:userdata", name: "userdata", lun: 3, startSector: 1024, sectors: 4096, sectorSize: 4096, sizeBytes: 4096 * 4096 },
      { id: "lun3:metadata", name: "metadata", lun: 3, startSector: 512, sectors: 128, sectorSize: 4096, sizeBytes: 128 * 4096 },
      { id: "lun0:misc", name: "misc", lun: 0, startSector: 64, sectors: 16, sectorSize: 4096, sizeBytes: 16 * 4096 },
    ];
    service.partitionScans.set("post-flash", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", createdAt: Date.now(), workingDirectory: scanWorking, partitions });
    service.scanPartitions = async () => ({ scanToken: "post-flash" });
    const model = findSupportedModel(await service.getModels(), "NX809J");
    const result = await service.clearDataAndReset({ deviceId: "edl-1", model, verificationToken: "verified" });
    assert.equal(result.message, "已成功触发清除");
    assert.equal(result.bcb.locale, "zh-CN");
    assert.match(eraseXml, /label="userdata"/);
    assert.match(eraseXml, /label="metadata"/);
    assert.deepEqual(calls.map((args) => args[0]), ["--send-xml", "--send-image", "--reset-device"]);
    assert.ok(calls[0].includes("--skip-sahara"));
    assert.ok(calls[1].includes("--skip-sahara"));
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("9008 full package requires a trusted product code and an explicit post action", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-build-"));
  const toolRoot = path.join(temp, "tool");
  const buildPath = path.join(temp, "build");
  const executable = path.join(toolRoot, "qil");
  const calls = [];
  try {
    await mkdir(toolRoot, { recursive: true });
    await mkdir(buildPath, { recursive: true });
    await writeFile(executable, "qil");
    await writeFile(path.join(buildPath, "boot.img"), Buffer.alloc(512));
    await writeFile(path.join(buildPath, "rawprogram0.xml"), `<?xml version="1.0"?><data><program filename="boot.img" label="boot" physical_partition_number="0" start_sector="40" num_partition_sectors="1" SECTOR_SIZE_IN_BYTES="512" /></data>`);
    await writeFile(path.join(buildPath, "patch0.xml"), `<?xml version="1.0"?><patches><patch filename="DISK" physical_partition_number="0" start_sector="40" byte_offset="0" size_in_bytes="4" value="1" SECTOR_SIZE_IN_BYTES="512" /></patches>`);
    await writeFile(path.join(buildPath, "manifest.json"), JSON.stringify({ format: "LS_AndroidDeviceHelper-QFIL-Directory-Backup", model: { code: "NX809J" } }));
    await writeSha256Sums(buildPath, ["boot.img", "rawprogram0.xml", "patch0.xml", "manifest.json"]);
    const service = new QilService({ executable, toolRoot, catalogPath, coordinator: new TaskCoordinator(), runner: async (_command, args) => { calls.push(args); return { stdout: "Flash completed", stderr: "" }; } });
    service.verificationTokens.set("verified", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    const inspection = await service.inspectFlashBuild({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", buildPath });
    assert.equal(inspection.deviceId, "edl-1");
    assert.equal(inspection.verificationToken, "verified");
    assert.equal(inspection.status, "ready");
    assert.equal(inspection.sessionEnded, false);
    await assert.rejects(() => service.flashBuild({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", buildPath }), /必须主动选择/);
    const result = await service.flashBuild({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified", buildPath, postAction: "reset" });
    assert.equal(result.postActionResult.status, "reset");
    assert.equal(service.verificationTokens.has("verified"), false);
    assert.deepEqual(calls.at(-1), ["--flash-build", "--device=edl-1", `--build=${buildPath}`, "--memory-type=UFS", `--device-programmer=${path.join(toolRoot, "programmer.elf")}`, "--raw-program=rawprogram0.xml", "--patch-program=patch0.xml", "--skip-sahara", "--reset=true", "--validate-image-size"]);

    await writeFile(path.join(buildPath, "manifest.json"), JSON.stringify({ format: "third-party", model: { code: "NX809J" } }));
    const unknownScanDirectory = path.join(temp, "unknown-product-scan");
    await mkdir(unknownScanDirectory, { recursive: true });
    service.verificationTokens.set("verified-unknown", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    service.partitionScans.set("unknown-scan", { deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified-unknown", createdAt: Date.now(), workingDirectory: unknownScanDirectory, partitions: [] });
    const unknown = await service.inspectFlashBuild({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified-unknown", buildPath });
    assert.equal(unknown.status, "unknown-product");
    assert.equal(unknown.errorCode, "EDL_PACKAGE_PRODUCT_UNKNOWN");
    assert.equal(unknown.sessionEnded, true);
    assert.equal(unknown.terminationCode, "EDL_PACKAGE_SESSION_TERMINATED");
    assert.match(unknown.blockingReason, /不得通过文件夹名称推断/);
    assert.equal(service.verificationTokens.has("verified-unknown"), false);
    assert.equal(service.partitionScans.has("unknown-scan"), false);
    await assert.rejects(() => stat(unknownScanDirectory), /ENOENT/);

    await writeFile(path.join(buildPath, "manifest.json"), JSON.stringify({ format: "LS_AndroidDeviceHelper-QFIL-Directory-Backup", model: { code: "NX619J" } }));
    service.verificationTokens.set("verified-mismatch", { deviceId: "edl-1", modelCode: "NX809J", createdAt: Date.now(), programmerPath: path.join(toolRoot, "programmer.elf"), facts: { storageType: "UFS", sectorSize: 4096, numLuns: 1 } });
    const mismatch = await service.inspectFlashBuild({ deviceId: "edl-1", modelCode: "NX809J", verificationToken: "verified-mismatch", buildPath });
    assert.equal(mismatch.status, "mismatch");
    assert.equal(mismatch.errorCode, "EDL_PRODUCT_MISMATCH");
    assert.equal(mismatch.sessionEnded, true);
    assert.match(mismatch.blockingReason, /禁止刷写并退出 9008/);
    assert.equal(service.verificationTokens.has("verified-mismatch"), false);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QIL discovery keeps the 60-second mode-detection acceptance limit", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-discovery-timeout-"));
  const toolRoot = path.join(temp, "tool");
  const executable = path.join(toolRoot, "qil");
  const calls = [];
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    const service = new QilService({
      executable,
      toolRoot,
      catalogPath,
      coordinator: new TaskCoordinator(),
      runner: async (_command, args, options) => {
        calls.push({ args, timeoutMs: options?.timeoutMs });
        return { stdout: "No devices found", stderr: "", exitCode: 0 };
      },
    });
    assert.deepEqual(await service.listDevices({ timeoutMs: 4321 }), []);
    assert.deepEqual(calls, [{ args: ["--devices"], timeoutMs: 4321 }]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("QIL discovery merges stdout and stderr without letting a zero-device banner hide a real EDL record", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "adh-qil-discovery-streams-"));
  const toolRoot = path.join(temp, "tool");
  const executable = path.join(toolRoot, "qil");
  try {
    await mkdir(toolRoot, { recursive: true });
    await writeFile(executable, "qil");
    const service = new QilService({
      executable,
      toolRoot,
      catalogPath,
      coordinator: new TaskCoordinator(),
      runner: async () => ({
        stdout: "Device enumeration completed. Found 0 device(s).\nNo devices found",
        stderr: "Protocol Type: 3 --- Qualcomm HS-USB QDLoader 9008 (COM3) EDL device found!!!",
        exitCode: 0,
      }),
    });
    assert.deepEqual(await service.listDevices(), [{
      id: "Qualcomm HS-USB QDLoader 9008 (COM3)",
      description: "Qualcomm HS-USB QDLoader 9008 (COM3)",
      handle: null,
      serialNumber: null,
      adbSerialNumber: null,
      chipId: null,
      vid: null,
      pid: null,
      location: null,
      port: "COM3",
      usbTopology: null,
      protocol: "3",
      state: "edl",
      raw: "Protocol Type: 3 --- Qualcomm HS-USB QDLoader 9008 (COM3) EDL device found!!!",
    }]);
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});
