import test from "node:test";
import assert from "node:assert/strict";
import { DeviceAssociationService, MODE_TRANSITION_WINDOWS, physicalIdentity } from "../../desktop/core/device-association-service.mjs";

test("physical identity normalizes USB topology and Android hardware fields", () => {
  assert.deepEqual(physicalIdentity({ mode: "adb", serial: "abc", usbTopology: "USB:1-2" }, { model: "nx809j", deviceCode: "canoe" }), {
    mode: "adb",
    serial: "ABC",
    usbTopology: "1-2",
    model: "NX809J",
    product: "",
    deviceCode: "CANOE",
    board: "",
    soc: "",
    socId: "",
  });
});

test("cross-mode association uses the specified 30/60 second windows", () => {
  let now = 1_000;
  const service = new DeviceAssociationService({ now: () => now });
  const fastboot = service.begin({ source: { serial: "A", usbTopology: "1-2" }, targetMode: "fastboot" });
  assert.equal(fastboot.windowMs, MODE_TRANSITION_WINDOWS.fastboot);
  now += 30_001;
  assert.throws(() => service.resolve({ token: fastboot.token, candidates: [] }), (error) => error.code === "ASSOCIATION_TIMEOUT");
  const edl = service.begin({ source: { serial: "A", usbTopology: "1-2" }, targetMode: "edl" });
  assert.equal(edl.windowMs, MODE_TRANSITION_WINDOWS.edl);
});

test("USB topology is absolute priority over serial and model evidence", () => {
  const service = new DeviceAssociationService();
  const transition = service.begin({ source: { serial: "ADB-A", usbTopology: "1-2" }, details: { model: "NX809J" }, targetMode: "fastboot" });
  const result = service.resolve({ token: transition.token, candidates: [
    { serial: "ADB-A", usbTopology: "2-4", details: { model: "NX809J" } },
    { serial: "FB-B", usbTopology: "1-2", details: { model: "OTHER" } },
  ] });
  assert.equal(result.status, "matched");
  assert.equal(result.candidate.serial, "FB-B");
  assert.ok(result.evidence.includes("usbTopology"));
});

test("multiple same-model candidates remain blocked until one unique candidate remains", () => {
  const service = new DeviceAssociationService();
  const source = { serial: "ADB-A" };
  const transition = service.begin({ source, details: { model: "NX809J" }, targetMode: "edl" });
  const ambiguous = service.resolve({ token: transition.token, candidates: [
    { serial: "EDL-1", details: { model: "NX809J" } },
    { serial: "EDL-2", details: { model: "NX809J" } },
  ] });
  assert.equal(ambiguous.status, "ambiguous");
  const matched = service.resolve({ token: transition.token, candidates: [{ serial: "EDL-1" }] });
  assert.equal(matched.status, "matched");
  assert.deepEqual(matched.evidence, ["singleCandidateWithinWindow"]);
});
