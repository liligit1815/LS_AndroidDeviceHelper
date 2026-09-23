import test from "node:test";
import assert from "node:assert/strict";
import { fastbootDriverWarning } from "../../src/lib/fastboot-driver-status.js";
import { parseWindowsUsbDevices } from "../../desktop/core/windows-usb-diagnostics.mjs";

test("the reported Code 28 device produces a Fastboot driver warning, not an online device", () => {
  const devices = parseWindowsUsbDevices(JSON.stringify({ FriendlyName: "Android", InstanceId: "USB\\VID_18D1&PID_D00D\\TEST", Status: "Error", Problem: 28 }));
  const warning = fastbootDriverWarning({ supported: true, devices });
  assert.match(warning.title, /Fastboot 缺少/);
  assert.match(warning.message, /匹配的 OPLUS 驱动已随软件提供/);
  assert.equal(warning.devices[0].driverAvailable, false);
});

test("warnings disappear after driver recovery and exclude unrelated or failed diagnostics", () => {
  const ready = { mode: "fastboot", driverAvailable: true };
  assert.equal(fastbootDriverWarning({ supported: true, devices: [ready] }), null);
  assert.equal(fastbootDriverWarning({ supported: true, devices: [{ mode: "adb", driverAvailable: false }] }), null);
  assert.equal(fastbootDriverWarning({ supported: true, error: "timeout", devices: [{ mode: "fastboot", driverAvailable: false }] }), null);
  assert.equal(fastbootDriverWarning(null), null);
  assert.equal(fastbootDriverWarning({ supported: false }), null);
});
