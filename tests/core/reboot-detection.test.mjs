import test from "node:test";
import assert from "node:assert/strict";
import { matchesFastbootRebootTarget, selectRebootCandidate } from "../../desktop/core/reboot-detection.mjs";

test("Fastboot reboot reconnection prefers the physical USB topology over a reused serial", () => {
  const candidates = [
    { serial: "SOURCE", usbTopology: "2-4" },
    { serial: "CHANGED", usbTopology: "USB:1-2" },
  ];
  assert.equal(selectRebootCandidate(candidates, { serial: "SOURCE", usbTopology: "1-2" }), candidates[1]);
});

test("Fastboot reboot reconnection only falls back when there is one candidate", () => {
  const only = { serial: "ONLY", usbTopology: "4-6" };
  assert.equal(selectRebootCandidate([only], { serial: "OLD", usbTopology: "1-2" }), only);
  assert.equal(selectRebootCandidate([
    { serial: "A", usbTopology: "4-6" },
    { serial: "B", usbTopology: "4-7" },
  ], { serial: "OLD", usbTopology: "1-2" }), null);
});

test("Fastboot reboot success requires the exact requested userspace mode", () => {
  assert.equal(matchesFastbootRebootTarget("bootloader", "bootloader"), true);
  assert.equal(matchesFastbootRebootTarget("bootloader", "fastbootd"), false);
  assert.equal(matchesFastbootRebootTarget("fastbootd", "fastbootd"), true);
  assert.equal(matchesFastbootRebootTarget("fastbootd", "bootloader"), false);
});
