import test from "node:test";
import assert from "node:assert/strict";
import { parseAdbDevices, parseFastbootDevices, parseFastbootGetvar, parseGetprop } from "../../desktop/core/parsers.mjs";

test("parses USB and wireless ADB devices", () => {
  const devices = parseAdbDevices(`List of devices attached
ABC123 device usb:1-2 product:canoe model:NX809J device:canoe transport_id:1
192.168.1.12:37123 offline product:test model:NX709J device:test transport_id:2
ZX unauthorized
`);
  assert.equal(devices.length, 3);
  assert.deepEqual(devices[0], {
    serial: "ABC123",
    state: "device",
    transport: "usb",
    usbTopology: "1-2",
    product: "canoe",
    model: "NX809J",
    device: "canoe",
    transportId: "1",
  });
  assert.equal(devices[1].transport, "wireless");
  assert.equal(devices[2].state, "unauthorized");
});

test("parses Fastboot device output", () => {
  assert.deepEqual(parseFastbootDevices("ABC123\tfastboot usb:1-2\n"), [{ serial: "ABC123", mode: "fastboot", usbTopology: "1-2" }]);
});

test("parses standard Fastboot getvar output with and without the bootloader prefix", () => {
  assert.equal(parseFastbootGetvar("(bootloader) product: NX809J\nFinished. Total time: 0.001s", "product"), "NX809J");
  assert.equal(parseFastbootGetvar("current-slot: a\n", "current-slot"), "a");
  assert.equal(parseFastbootGetvar("(bootloader) is-userspace: yes\n", "is-userspace"), "yes");
  assert.equal(parseFastbootGetvar("FAILED (remote: unknown variable)", "secure"), null);
});

test("parses Android getprop output", () => {
  const props = parseGetprop("[ro.product.model]: [NX809J]\n[ro.soc.model]: [SM8850]\n");
  assert.equal(props["ro.product.model"], "NX809J");
  assert.equal(props["ro.soc.model"], "SM8850");
});
