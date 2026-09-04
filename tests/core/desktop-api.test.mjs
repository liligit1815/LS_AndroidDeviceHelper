import test from "node:test";
import assert from "node:assert/strict";
import { DISCOVERY_PARTIAL_EVENT, discoverDevices, selectPreferredDiscoveredDevice } from "../../src/lib/desktop-api.js";

const devices = Object.freeze([
  { id: "adb:ADB-A", serial: "ADB-A", mode: "adb", usbTopology: "1-2" },
  { id: "adb:ADB-B", serial: "ADB-B", mode: "adb", usbTopology: "2-4" },
  { id: "fastboot:ADB-A", serial: "ADB-A", mode: "fastboot", usbTopology: "2-4" },
]);

test("preferred discovery restores only the requested post-reboot mode", () => {
  assert.equal(selectPreferredDiscoveredDevice(devices, {
    serial: "ADB-A",
    usbTopology: "USB:2-4",
    mode: "fastboot",
  })?.id, "fastboot:ADB-A");
  assert.equal(selectPreferredDiscoveredDevice(devices, {
    serial: "ADB-A",
    usbTopology: "1-2",
    mode: "adb",
  })?.id, "adb:ADB-A");
});

test("preferred discovery keeps USB topology above a reused serial", () => {
  assert.equal(selectPreferredDiscoveredDevice(devices, {
    serial: "ADB-A",
    usbTopology: "2-4",
    mode: "adb",
  })?.id, "adb:ADB-B");
});

test("preferred discovery fails closed for ambiguous topology or absent evidence", () => {
  const ambiguous = [
    { id: "adb:A", serial: "A", mode: "adb", usbTopology: "1-2" },
    { id: "adb:B", serial: "B", mode: "adb", usbTopology: "1-2" },
  ];
  assert.equal(selectPreferredDiscoveredDevice(ambiguous, { usbTopology: "1-2", mode: "adb" }), null);
  assert.equal(selectPreferredDiscoveredDevice(devices, null), null);
  assert.equal(selectPreferredDiscoveredDevice(devices, { serial: "UNKNOWN", mode: "adb" }), null);
});

test("device discovery emits ADB results without waiting for the slower 9008 scan", async () => {
  let resolveEdl;
  const edl = new Promise((resolve) => { resolveEdl = resolve; });
  const partials = [];
  let completed = false;
  const discovery = discoverDevices({
    adb: { list: async () => ({ devices: [{ serial: "ADB-1", state: "device", transport: "usb", model: "NX809J", usbTopology: "1-2" }] }) },
    fastboot: { list: async () => [] },
    edl: { list: () => edl },
  }, { onPartial: (partial) => partials.push(partial) }).then((result) => {
    completed = true;
    return result;
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(completed, false);
  const adbPartial = partials.find((partial) => partial.source === "adb");
  assert.equal(adbPartial?.event, DISCOVERY_PARTIAL_EVENT);
  assert.equal(adbPartial?.devices[0]?.id, "adb:ADB-1");

  resolveEdl([{ id: "EDL-1", port: "USB 2-1", usbTopology: "2-1", chipId: "660" }]);
  const result = await discovery;
  assert.deepEqual(result.devices.map((device) => device.id), ["adb:ADB-1", "edl:EDL-1"]);
});

test("device discovery reports a failed source after presenting successful partials", async () => {
  const partials = [];
  const result = await discoverDevices({
    adb: { list: async () => ({ devices: [] }) },
    fastboot: { list: async () => { const error = new Error("fastboot unavailable"); error.code = "ENOENT"; throw error; } },
    edl: { list: async () => [] },
  }, { onPartial: (partial) => partials.push(partial) });
  assert.equal(partials.length, 3);
  assert.deepEqual(result.errors, [{ source: "fastboot", code: "ENOENT", category: null, message: "fastboot unavailable" }]);
});
