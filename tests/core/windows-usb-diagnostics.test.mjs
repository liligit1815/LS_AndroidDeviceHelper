import test from "node:test";
import assert from "node:assert/strict";
import { enrichWindowsUsbTopologies, WindowsUsbDiagnosticsService, isGoogleUsbR13Compatible, normalizeWindowsUsbTopology, parseWindowsUsbDevices, windowsUsbDiagnosticsPowerShellCommand, windowsUsbTopologyPowerShellCommand } from "../../desktop/core/windows-usb-diagnostics.mjs";

test("Google USB r13 compatibility is derived from the bundled INF hardware IDs", () => {
  assert.equal(isGoogleUsbR13Compatible("USB\\VID_18D1&PID_4EE2&MI_01\\ABC"), true);
  assert.equal(isGoogleUsbR13Compatible("USB\\VID_19D2&PID_1352\\NX809J"), false);
  assert.equal(isGoogleUsbR13Compatible("USB\\VID_05C6&PID_9008\\EDL"), false);
  assert.equal(isGoogleUsbR13Compatible("USB\\VID_18D1&PID_D00D\\FASTBOOT"), false);
  assert.equal(isGoogleUsbR13Compatible("USB\\VID_18D1&PID_4EE20\\OTHER"), false);
  assert.equal(isGoogleUsbR13Compatible("USB\\VID_18D1&PID_4EE0&MI_01\\OTHER"), false);
});

test("Windows 11 Fastboot without a driver is recognized from D00D despite the generic Android name", () => {
  const [device] = parseWindowsUsbDevices(JSON.stringify({
    FriendlyName: "Android", InstanceId: "USB\\VID_18D1&PID_D00D\\TEST-SERIAL",
    Class: null, Status: "Error", Problem: 28,
  }));
  assert.equal(device.mode, "fastboot");
  assert.equal(device.driverAvailable, false);
  assert.equal(device.problem, 28);
  assert.equal(device.googleDriverCompatible, false);
  assert.equal(device.recommendation, "install-qcom-userspace-driver");
});

test("Windows USB diagnostics distinguishes working vendor drivers and missing driver recommendations", () => {
  const devices = parseWindowsUsbDevices(JSON.stringify([
    { Status: "OK", Class: "USBDevice", FriendlyName: "红魔11 PRO电竞旗舰", InstanceId: "USB\\VID_19D2&PID_1352\\NX809J", LocationPaths: ["PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)"], Problem: 0 },
    { Status: "Error", Class: null, FriendlyName: "Android Composite ADB Interface", InstanceId: "USB\\VID_18D1&PID_4EE2&MI_01\\GOOGLE", Problem: 28 },
    { Status: "Error", Class: null, FriendlyName: "QUSB_BULK", InstanceId: "USB\\VID_05C6&PID_9008\\EDL", Problem: 28 },
  ]));
  assert.deepEqual(devices.map(({ mode, driverAvailable, googleDriverCompatible, recommendation }) => ({ mode, driverAvailable, googleDriverCompatible, recommendation })), [
    { mode: "adb", driverAvailable: true, googleDriverCompatible: false, recommendation: "vendor-driver-active" },
    { mode: "adb", driverAvailable: false, googleDriverCompatible: true, recommendation: "install-google-driver" },
    { mode: "edl", driverAvailable: false, googleDriverCompatible: null, recommendation: "install-qualcomm-driver" },
  ]);
  assert.equal(devices[0].usbSerial, "NX809J");
  assert.equal(devices[0].usbTopology, "PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)");
});

test("Windows PnP location enriches USB discovery only when identity evidence is unique", () => {
  const pnp = parseWindowsUsbDevices(JSON.stringify([
    { Status: "OK", FriendlyName: "REDMAGIC ADB", InstanceId: "USB\\VID_19D2&PID_1352\\ABC123", LocationPaths: ["PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)"], Problem: 0 },
    { Status: "OK", FriendlyName: "Android Bootloader Interface", InstanceId: "USB\\VID_18D1&PID_4EE0\\FAST456", LocationPaths: ["PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(2)"], Problem: 0 },
  ]));
  const adb = enrichWindowsUsbTopologies([{ serial: "ABC123", state: "device" }], pnp, "adb");
  assert.equal(adb[0].usbTopology, "PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)");
  assert.equal(adb[0].usbTopologySource, "windows-pnp-location");
  const fastboot = enrichWindowsUsbTopologies([{ serial: "FAST456", mode: "fastboot" }], pnp, "fastboot");
  assert.equal(fastboot[0].usbTopology, "PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(2)");
  const ambiguous = enrichWindowsUsbTopologies([
    { serial: "UNKNOWN-A", mode: "fastboot" },
    { serial: "UNKNOWN-B", mode: "fastboot" },
  ], pnp, "fastboot");
  assert.equal(ambiguous[0].usbTopology, undefined);
  assert.equal(ambiguous[1].usbTopology, undefined);
  assert.equal(normalizeWindowsUsbTopology(["ACPI(_SB_)#ACPI(PCI0)", "PCIROOT(0)\\PCI(1400)\\USBROOT(0)\\USB(1)"]), "PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)");
});

test("Windows USB diagnostics uses a read-only non-elevated PowerShell query", async () => {
  let call;
  const service = new WindowsUsbDiagnosticsService({ platform: "win32", runner: async (executable, args, options) => {
    call = { executable, args, options };
    return { exitCode: 0, stdout: JSON.stringify({ Status: "Error", FriendlyName: "Android", InstanceId: "USB\\VID_19D2&PID_1352\\A", Problem: 28 }), stderr: "" };
  } });
  const result = await service.scan();
  assert.equal(call.executable, "powershell.exe");
  assert.ok(call.args.includes("-EncodedCommand"));
  const script = Buffer.from(windowsUsbDiagnosticsPowerShellCommand(), "base64").toString("utf16le");
  assert.match(script, /Get-CimInstance Win32_PnPEntity -Filter/);
  assert.match(script, /-notmatch '&MI_\[0-9A-F\]\{2\}/);
  assert.doesNotMatch(script, /Verb\s+RunAs/i);
  assert.equal(result.missingCount, 1);
  assert.equal(result.vendorDriverRequiredCount, 1);
  assert.equal(result.googleCompatibleMissingCount, 0);
});

test("Windows topology lookup targets known USB identities with a ten-second fail-safe", async () => {
  let call;
  const service = new WindowsUsbDiagnosticsService({ platform: "win32", runner: async (executable, args, options) => {
    call = { executable, args, options };
    return { exitCode: 0, stdout: JSON.stringify({
      Status: "OK",
      FriendlyName: "USB Composite Device",
      InstanceId: "USB\\VID_19D2&PID_0306\\ABC123",
      LocationPaths: ["PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)"],
      Problem: 0,
    }), stderr: "" };
  } });
  const enriched = await service.enrichTopologies([{ serial: "ABC123", state: "device" }], "adb");
  assert.equal(enriched[0].usbTopology, "PCIROOT(0)#PCI(1400)#USBROOT(0)#USB(1)");
  assert.equal(call.executable, "powershell.exe");
  assert.equal(call.options.timeoutMs, 10_000);
  const script = Buffer.from(call.args.at(-1), "base64").toString("utf16le");
  assert.match(script, /\$serial = 'ABC123'/);
  assert.match(script, /\$mode = 'adb'/);
  assert.match(script, /Get-PnpDevice -PresentOnly -InstanceId \$pattern/);
  assert.match(script, /DEVPKEY_Device_LocationPaths/);
  assert.doesNotMatch(script, /Verb\s+RunAs/i);
});

test("Windows topology enrichment respects the remaining discovery budget", async () => {
  let timeoutMs;
  const service = new WindowsUsbDiagnosticsService({ platform: "win32", runner: async (_executable, _args, options) => {
    timeoutMs = options.timeoutMs;
    return { stdout: "[]", stderr: "" };
  } });
  await service.enrichTopologies([{ serial: "ABC123", state: "device" }], "adb", { timeoutMs: 73 });
  assert.equal(timeoutMs, 73);
  await assert.rejects(() => service.enrichTopologies([{ serial: "ABC123", state: "device" }], "adb", { timeoutMs: 10_001 }), /1-10000/);
});

test("Windows topology lookup skips wireless ADB endpoints and existing topology", async () => {
  let calls = 0;
  const service = new WindowsUsbDiagnosticsService({ platform: "win32", runner: async () => { calls += 1; } });
  const devices = [
    { serial: "192.168.1.8:5555", transport: "wireless", usbTopology: null },
    { serial: "USB123", transport: "usb", usbTopology: "1-2" },
  ];
  assert.equal(await service.enrichTopologies(devices, "adb"), devices);
  assert.equal(calls, 0);
});

test("concurrent discovery sources share one Windows PnP scan and fresh refresh bypasses cache", async () => {
  let calls = 0;
  let now = 1_000;
  const service = new WindowsUsbDiagnosticsService({ platform: "win32", now: () => now, runner: async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 5));
    return { exitCode: 0, stdout: "[]", stderr: "" };
  } });
  await Promise.all([service.scan(), service.scan(), service.scan()]);
  assert.equal(calls, 1);
  await service.scan();
  assert.equal(calls, 1);
  await service.scan({ fresh: true });
  assert.equal(calls, 2);
  now += 2_001;
  await service.scan();
  assert.equal(calls, 3);
});

test("USB driver diagnostics stays inactive outside Windows", async () => {
  let called = false;
  const service = new WindowsUsbDiagnosticsService({ platform: "linux", runner: async () => { called = true; } });
  assert.deepEqual(await service.scan(), { supported: false, devices: [], missingCount: 0, googleCompatibleMissingCount: 0, vendorDriverRequiredCount: 0 });
  assert.equal(called, false);
});
