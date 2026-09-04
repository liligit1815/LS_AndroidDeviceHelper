import test from "node:test";
import assert from "node:assert/strict";
import { matchesEdlSelection } from "../../src/lib/edl-context.js";

const deviceA = { mode: "edl", serial: "edl-a" };
const deviceB = { mode: "edl", serial: "edl-b" };

test("9008 UI context is visible only to its exact EDL device and model", () => {
  const verification = { deviceId: "edl-a", token: "verification-a", model: { code: "NX809J" } };

  assert.equal(matchesEdlSelection(verification, deviceA, { modelCode: "nx809j" }), true);
  assert.equal(matchesEdlSelection(verification, deviceB, { modelCode: "NX809J" }), false);
  assert.equal(matchesEdlSelection(verification, { mode: "adb", serial: "edl-a" }, { modelCode: "NX809J" }), false);
  assert.equal(matchesEdlSelection(verification, deviceA, { modelCode: "NX619J" }), false);
});

test("9008 scan and inspection contexts require the exact authorization chain", () => {
  const scan = { deviceId: "edl-a", modelCode: "NX809J", verificationToken: "verification-a", scanToken: "scan-a" };
  const inspection = { ...scan, partition: { name: "boot" } };

  assert.equal(matchesEdlSelection(scan, deviceA, { modelCode: "NX809J", verificationToken: "verification-a" }), true);
  assert.equal(matchesEdlSelection(scan, deviceA, { modelCode: "NX809J", verificationToken: "verification-b" }), false);
  assert.equal(matchesEdlSelection(inspection, deviceA, { modelCode: "NX809J", verificationToken: "verification-a", scanToken: "scan-a" }), true);
  assert.equal(matchesEdlSelection(inspection, deviceA, { modelCode: "NX809J", verificationToken: "verification-a", scanToken: "scan-b" }), false);
});
