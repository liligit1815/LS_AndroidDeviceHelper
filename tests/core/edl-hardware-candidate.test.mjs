import test from "node:test";
import assert from "node:assert/strict";
import { buildEdlHardwareCandidate, serializeEdlHardwareCandidate } from "../../src/lib/edl-hardware-candidate.js";

test("9008 hardware candidate keeps EDL and Firehose identifiers in separate namespaces", () => {
  const candidate = buildEdlHardwareCandidate({
    modelCode: "nx809j",
    facts: {
      edlChipId: "0x294",
      hwid: "0x1234",
      chipId: "0x5678",
      boardId: "CANOE",
      storageType: "UFS",
      sectorSize: 4096,
      numLuns: 6,
    },
  });
  assert.deepEqual(candidate.firehoseMatch, {
    hwids: ["0x1234"],
    boardIds: ["CANOE"],
    chipIds: ["0x5678"],
    edlChipIds: ["0x294"],
  });
  assert.equal(candidate.modelCode, "NX809J");
  assert.equal(candidate.verificationStatus, "candidate-only");
  assert.equal(candidate.readWriteAuthorized, false);
  assert.deepEqual(candidate.observations, {
    edlDiscovery: { edlChipId: "0x294" },
    firehose: { hwid: "0x1234", boardId: "CANOE", chipId: "0x5678", storageType: "UFS", sectorSize: "4096", numLuns: "6" },
  });
  assert.match(serializeEdlHardwareCandidate(candidate), /"readWriteAuthorized": false/);
});

test("9008 hardware candidate is absent when no hardware identity was observed", () => {
  assert.equal(buildEdlHardwareCandidate({ modelCode: "NX809J", facts: { storageType: "UFS" } }), null);
  assert.equal(buildEdlHardwareCandidate({ modelCode: "../../NX809J", facts: { edlChipId: "0x294" } }), null);
  assert.throws(() => serializeEdlHardwareCandidate({ verificationStatus: "verified", readWriteAuthorized: true }), /候选配置无效/);
});
