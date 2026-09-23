import { useSyntheticProgrammers } from "../helpers/programmer-fixture.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { extractFirehoseFacts, QilService } from "../../desktop/core/qil-service.mjs";
import { TaskCoordinator } from "../../desktop/core/task-coordinator.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
// Captured from release/edl-validation-1.0.8/probe-third-raw.json, 2026-09-22.
// Only PROPERTY and LUN tables remain; serials, paths, port, log timestamps and
// ANSI escapes are excluded. Device-reported decimal geometry is unchanged.
const output = await readFile(new URL("../fixtures/qil-nx809j-flash-info.txt", import.meta.url), "utf8");
const payload = { deviceId: "nx809j-fixture", modelCode: "NX809J" };

async function fixtureService(context, stdout = output) {
  const calls = [];
  const service = new QilService({
    executable: "mock-qil-no-device-access",
    toolRoot: path.join(root, "tool"),
    catalogPath: path.join(root, "desktop/config/supported-models.json"),
    coordinator: new TaskCoordinator(),
    logDirectory: null,
    runner: async (_command, args) => {
      calls.push(args);
      return { exitCode: 0, stdout, stderr: "" };
    },
  });
  await useSyntheticProgrammers(context, service);
  return { service, calls };
}

test("sanitized NX809J real-device tables retain the complete reported UFS geometry", () => {
  const facts = extractFirehoseFacts(output);
  assert.deepEqual(facts, {
    hwid: null, chipId: null, boardId: null,
    storageType: "UFS", sectorSize: 4096, numLuns: 6, raw: output,
  });
  assert.doesNotMatch(output, /\x1b|Serial Number|Target Device|COM\d+|[A-Z]:[\\/]|\d{2}:\d{2}:\d{2}/i);
});

test("NX809J authorizes the observed EDL CID only after the real output supplies complete UFS geometry", async t => {
  const { service, calls } = await fixtureService(t);
  const result = await service.probe({ ...payload, discoveryFacts: { edlChipId: "0x046A" } });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].includes("--get-flash-info"));
  assert.ok(calls[0].includes("--firehose-oem=ZTE"));
  assert.equal(result.discoveryVerification.status, "matched");
  assert.equal(result.hardwareVerification.matchMethod, "edl-chip-id+firehose-storage");
  assert.equal(result.facts.edlChipId, "0x046A");
  assert.equal(result.facts.storageType, "UFS");
  assert.equal(result.facts.sectorSize, 4096);
  assert.equal(result.facts.numLuns, 6);
  const authorization = service.requireVerification(result.token, payload.deviceId, payload.modelCode);
  assert.equal(authorization.firehoseOem, "ZTE");
  assert.equal(authorization.programmerSource, "built-in");
  assert.equal(service.verificationTokens.size, 1);
});

test("NX809J rejects a different EDL CID before any communication or authorization", async t => {
  const { service, calls } = await fixtureService(t);
  await assert.rejects(service.probe({ ...payload, discoveryFacts: { edlChipId: "0x046B" } }), error => {
    assert.equal(error.code, "EDL_DISCOVERY_HARDWARE_MISMATCH");
    assert.equal(error.facts.edlChipId, "0x046B");
    return true;
  });
  assert.equal(calls.length, 0);
  assert.equal(service.verificationTokens.size, 0);
});

test("NX809J does not authorize complete real-device storage output without the observed EDL CID", async t => {
  const { service, calls } = await fixtureService(t);
  await assert.rejects(service.probe(payload), error => error.code === "FIREHOSE_HARDWARE_MISMATCH");
  assert.equal(calls.length, 1);
  assert.equal(service.verificationTokens.size, 0);
});

test("NX809J does not authorize the matching CID if returned LUN geometry is missing", async t => {
  const missingGeometry = output.slice(0, output.indexOf("  INDEX"));
  const { service, calls } = await fixtureService(t, missingGeometry);
  await assert.rejects(service.probe({ ...payload, discoveryFacts: { edlChipId: "0x046A" } }), error => {
    assert.equal(error.code, "FIREHOSE_STORAGE_GEOMETRY_MISSING");
    assert.equal(error.facts.storageType, "UFS");
    assert.equal(error.facts.sectorSize, null);
    return true;
  });
  assert.equal(calls.length, 1);
  assert.equal(service.verificationTokens.size, 0);
});
