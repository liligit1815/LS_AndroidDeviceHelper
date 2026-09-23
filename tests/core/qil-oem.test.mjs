import { useSyntheticProgrammers } from "../helpers/programmer-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { QilService, qilFirehoseOemArgs, loadSupportedModels } from "../../desktop/core/qil-service.mjs";
import { TaskCoordinator } from "../../desktop/core/task-coordinator.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const catalogPath = path.join(root, "desktop/config/supported-models.json");
const makeService = runner => new QilService({
  executable: "mock-qil", toolRoot: path.join(root, "tool"), catalogPath,
  coordinator: new TaskCoordinator(), logDirectory: null, runner,
});

test("Firehose OEM compatibility is explicitly configured only for the toolbox ZTE models", async () => {
  const models = await loadSupportedModels(catalogPath);
  assert.deepEqual(models.filter(model => model.firehoseOem).map(model => model.code).sort(),
    ["NX737J", "NX741J", "NX779J", "NX789J", "NX809J"]);
  assert.deepEqual(qilFirehoseOemArgs(undefined), []);
  assert.deepEqual(qilFirehoseOemArgs("ZTE"), ["--firehose-oem=ZTE"]);
  assert.throws(() => qilFirehoseOemArgs('ZTE" Other="1'), /不支持/);
});

test("probe adds the catalog OEM parameter but never authorizes an unconfigured hardware identity", async t => {
  for (const [modelCode, expected] of [["NX737J", true], ["NX563J", false]]) {
    let calls = 0;
    const service = makeService(async (_command, args) => {
      calls += 1;
      assert.equal(args.includes("--get-flash-info"), true);
      assert.equal(args.includes("--firehose-oem=ZTE"), expected);
      return { stdout: "Memory Type: UFS\nSector size: 4096\nNumber of LUNs: 6", stderr: "" };
    });
    await useSyntheticProgrammers(t, service);
    await assert.rejects(service.probe({ deviceId: "mock-device", modelCode }),
      error => error.code === "FIREHOSE_HARDWARE_RULE_MISSING");
    assert.equal(calls, 1);
    assert.equal(service.verificationTokens.size, 0);
  }
});

test("backup reads and GPT scans preserve the verified connection OEM parameter", async () => {
  const temp = await mkdtemp(path.join(os.tmpdir(), "lsadh-oem-read-"));
  try {
    const calls = [];
    const service = makeService(async (_command, args) => {
      calls.push(args);
      if (calls.length === 2) throw new Error("stop before synthetic GPT parsing");
      return { stdout: "", stderr: "" };
    });
    await mkdir(path.join(temp, "output"));
    await service.readPrograms({ deviceId: "mock-device", memoryType: "UFS", programmerPath: "mock.elf", firehoseOem: "ZTE",
      programs: [{ filename: "test.bin", label: "test", lun: 0, startSector: 0, sectors: 1, sectorSize: 4096 }],
      buildDirectory: temp, outputDirectory: path.join(temp, "output"), timeoutMs: 1000 });
    service.verificationTokens.set("test-token", { deviceId: "mock-device", modelCode: "NX809J", createdAt: Date.now(),
      programmerPath: "mock.elf", firehoseOem: "ZTE", facts: { numLuns: 1, sectorSize: 4096 } });
    await assert.rejects(service.scanPartitions({ deviceId: "mock-device", modelCode: "NX809J", verificationToken: "test-token" }), /stop before/);
    assert.equal(calls.length, 2);
    for (const args of calls) {
      assert.equal(args.includes("--read-images"), true);
      assert.equal(args.includes("--firehose-oem=ZTE"), true);
      assert.equal(args.includes("--skip-sahara"), true);
    }
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("probe does not authorize matched hardware without complete device storage geometry", async () => {
  const service = makeService(async () => ({ stdout: "Chip ID: 0x1234\nPROPERTY | VALUE\nMemory Type | UFS\nNo. Physical Partitions | 6", stderr: "" }));
  service.getModels = async () => [{ code: "QA", storage: "UFS", firehoseMatch: { chipIds: ["0x1234"] } }];
  service.resolveProgrammer = async () => ({ path: "mock.elf", source: "built-in", verified: true });
  await assert.rejects(service.probe({ deviceId: "mock-device", modelCode: "QA" }), error => {
    assert.equal(error.code, "FIREHOSE_STORAGE_GEOMETRY_MISSING");
    assert.match(error.stdout, /Chip ID/);
    return true;
  });
  assert.equal(service.verificationTokens.size, 0);
});

test("partition and build operations use the OEM saved by hardware verification", async () => {
  const calls = [];
  const service = makeService(async (_command, args) => { calls.push(args); return { stdout: "", stderr: "" }; });
  service.requireVerification = () => ({ programmerPath: "mock.elf", firehoseOem: "ZTE" });
  service.inspectPartitionFlash = async () => ({ modelCode: "NX809J", storageType: "UFS", warnings: [],
    partition: { logical: false, lun: 0, startSector: 0 }, image: { path: "mock.img" } });
  service.inspectFlashBuild = async () => ({ status: "ready", model: { code: "NX809J", storage: "UFS" },
    trustedProduct: "NX809J", packageInfo: { directory: "mock-build", rawprogramFiles: ["mock.xml"], patchFiles: [], warnings: [] } });
  const payload = { deviceId: "mock-device", verificationToken: "test-token", modelCode: "NX809J" };
  await service.flashPartition(payload);
  await service.flashBuild({ ...payload, postAction: "reset" });
  assert.equal(calls.length, 2);
  assert.equal(calls[0][0], "--send-image");
  assert.equal(calls[1][0], "--flash-build");
  assert.ok(calls.every(args => args.includes("--firehose-oem=ZTE")));
});
