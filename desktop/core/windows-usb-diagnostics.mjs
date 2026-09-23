import { runCommand } from "./command-runner.mjs";
import { requireBoundedTimeout } from "./validators.mjs";

const GOOGLE_USB_R13_IDS = Object.freeze([
  "USB\\VID_18D1&PID_0D02",
  "USB\\VID_18D1&PID_0D02&MI_01",
  "USB\\VID_18D1&PID_2C10",
  "USB\\VID_18D1&PID_2C11",
  "USB\\VID_18D1&PID_4D00",
  "USB\\VID_18D1&PID_4D02&MI_01",
  "USB\\VID_18D1&PID_4D04&MI_02",
  "USB\\VID_18D1&PID_4D06&MI_01",
  "USB\\VID_18D1&PID_4D07",
  "USB\\VID_18D1&PID_4E11",
  "USB\\VID_18D1&PID_4E12&MI_01",
  "USB\\VID_18D1&PID_4E21",
  "USB\\VID_18D1&PID_4E22&MI_01",
  "USB\\VID_18D1&PID_4E23",
  "USB\\VID_18D1&PID_4E24&MI_01",
  "USB\\VID_18D1&PID_4E40",
  "USB\\VID_18D1&PID_4E42&MI_01",
  "USB\\VID_18D1&PID_4E44&MI_01",
  "USB\\VID_18D1&PID_4EE0",
  "USB\\VID_18D1&PID_4EE2&MI_01",
  "USB\\VID_18D1&PID_4EE4&MI_02",
  "USB\\VID_18D1&PID_4EE6&MI_01",
  "USB\\VID_18D1&PID_4EE7",
  "USB\\VID_18D1&PID_9001",
  "USB\\VID_18D1&PID_9001&MI_01",
  "USB\\VID_18D1&PID_9003",
  "USB\\VID_18D1&PID_9003&MI_01",
  "USB\\VID_18D1&PID_9004",
  "USB\\VID_18D1&PID_9005",
  "USB\\VID_18D1&PID_9005&MI_00",
  "USB\\VID_18D1&PID_9006",
  "USB\\VID_18D1&PID_D001",
]);

const USB_DIAGNOSTICS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
Get-CimInstance Win32_PnPEntity -Filter 'PNPDeviceID LIKE "USB%"' -ErrorAction Stop |
  Where-Object {
    $_.Present -ne $false -and $_.PNPDeviceID -like 'USB\*' -and
    $_.PNPDeviceID -notmatch '&MI_[0-9A-F]{2}\\' -and (
      $_.PNPDeviceID -match 'VID_(05C6|18D1|19D2|2C3F)' -or
      $_.Name -match 'Android|ADB|Fastboot|Bootloader|Qualcomm|QUSB|QHUSB|ZTE|Nubia|REDMAGIC|红魔|中兴'
    )
  } |
  Select-Object Status,
    @{Name='Class';Expression={$_.PNPClass}},
    @{Name='FriendlyName';Expression={$_.Name}},
    @{Name='InstanceId';Expression={$_.PNPDeviceID}},
    @{Name='Problem';Expression={$_.ConfigManagerErrorCode}} |
  ConvertTo-Json -Compress
`;

const USB_TOPOLOGY_SCRIPT = String.raw`
$serial = '__LSADH_USB_SERIAL__'
$vid = '__LSADH_USB_VID__'
$usbPid = '__LSADH_USB_PID__'
$mode = '__LSADH_USB_MODE__'
$pattern = $null
if ($serial -match '^[A-Za-z0-9._-]{1,128}$') {
  $pattern = "USB\*\$serial"
} elseif ($vid -match '^[0-9A-F]{4}$' -and $usbPid -match '^[0-9A-F]{4}$') {
  $pattern = "USB\VID_$vid&PID_$usbPid\*"
} elseif ($mode -eq 'edl') {
  $pattern = 'USB\VID_05C6&PID_9008\*'
}
if (-not $pattern) { Write-Output '[]'; exit 0 }
$devices = @(Get-PnpDevice -PresentOnly -InstanceId $pattern -ErrorAction SilentlyContinue)
if ($devices.Count -ne 1) { Write-Output '[]'; exit 0 }
$device = $devices[0]
$location = (Get-PnpDeviceProperty -InstanceId $device.InstanceId -KeyName 'DEVPKEY_Device_LocationPaths' -ErrorAction SilentlyContinue).Data
[pscustomobject]@{
  Status = $device.Status
  Class = $device.Class
  FriendlyName = $mode
  InstanceId = $device.InstanceId
  LocationPaths = @($location)
  Problem = 0
} | ConvertTo-Json -Compress -Depth 4
`;

function asArray(value) {
  if (value == null || value === "") return [];
  return Array.isArray(value) ? value : [value];
}

function normalizeInstanceId(value) {
  return String(value ?? "").trim().toUpperCase();
}

function normalizeHexId(value) {
  const normalized = String(value ?? "").trim().replace(/^0X/i, "").toUpperCase();
  return /^[0-9A-F]{4}$/.test(normalized) ? normalized : null;
}

function normalizeLocationPaths(value) {
  const source = value && typeof value === "object" && !Array.isArray(value) && Array.isArray(value.value) ? value.value : value;
  const paths = asArray(source).map((entry) => String(entry ?? "").trim()).filter(Boolean);
  return [...new Set(paths)];
}

export function normalizeWindowsUsbTopology(value) {
  const paths = normalizeLocationPaths(value);
  const preferred = paths.find((entry) => /USBROOT\(/i.test(entry)) ?? paths[0] ?? "";
  return preferred
    .replace(/\\/g, "#")
    .replace(/#+/g, "#")
    .replace(/^#|#$/g, "")
    .toUpperCase() || null;
}

function usbIdentityFromInstanceId(instanceId) {
  const normalized = normalizeInstanceId(instanceId);
  const vid = normalizeHexId(normalized.match(/VID_([0-9A-F]{4})/i)?.[1]);
  const pid = normalizeHexId(normalized.match(/PID_([0-9A-F]{4})/i)?.[1]);
  const serial = normalized.split("\\").at(-1) || null;
  return { vid, pid, serial };
}

export function windowsUsbDiagnosticsPowerShellCommand() {
  return Buffer.from(USB_DIAGNOSTICS_SCRIPT, "utf16le").toString("base64");
}

export function windowsUsbTopologyPowerShellCommand(request = {}) {
  const serial = normalizeDiscoveryId(request.serial);
  const vid = normalizeHexId(request.vid) || "";
  const pid = normalizeHexId(request.pid) || "";
  const mode = normalizeDiscoveryMode(request.mode);
  const safeSerial = /^[A-Z0-9._-]{1,128}$/.test(serial) ? serial : "";
  const safeMode = ["adb", "fastboot", "edl"].includes(mode) ? mode : "";
  const script = USB_TOPOLOGY_SCRIPT
    .replace("__LSADH_USB_SERIAL__", safeSerial)
    .replace("__LSADH_USB_VID__", vid)
    .replace("__LSADH_USB_PID__", pid)
    .replace("__LSADH_USB_MODE__", safeMode);
  return Buffer.from(script, "utf16le").toString("base64");
}

export function isGoogleUsbR13Compatible(instanceId) {
  const normalized = normalizeInstanceId(instanceId);
  const hardwareId = normalized.split("\\").slice(0, 2).join("\\");
  return GOOGLE_USB_R13_IDS.includes(hardwareId);
}

export function parseWindowsUsbDevices(output) {
  const text = String(output ?? "").trim().replace(/^\uFEFF/, "");
  if (!text) return [];
  const parsed = JSON.parse(text);
  return asArray(parsed).map((entry) => {
    const instanceId = normalizeInstanceId(entry.InstanceId ?? entry.instanceId);
    const identity = usbIdentityFromInstanceId(instanceId);
    const friendlyName = String(entry.FriendlyName ?? entry.friendlyName ?? "未知 USB 设备").trim() || "未知 USB 设备";
    const status = String(entry.Status ?? entry.status ?? "Unknown").trim();
    const problem = Number(entry.Problem ?? entry.problem ?? 0);
    const mode = /(?:PID_9008|QDLOADER|QUSB|QHUSB|9008)/i.test(`${instanceId} ${friendlyName}`)
      ? "edl"
      : /FASTBOOT|BOOTLOADER/i.test(friendlyName) || (identity.vid === "18D1" && identity.pid === "D00D")
        ? "fastboot"
        : "adb";
    const driverAvailable = status.toUpperCase() === "OK" && (!Number.isFinite(problem) || problem === 0);
    const googleDriverCompatible = mode === "edl" ? null : isGoogleUsbR13Compatible(instanceId);
    const qcomFastbootCompatible = identity.vid === "18D1" && identity.pid === "D00D";
    return {
      instanceId,
      usbSerial: identity.serial,
      vid: identity.vid,
      pid: identity.pid,
      locationPaths: normalizeLocationPaths(entry.LocationPaths ?? entry.locationPaths),
      usbTopology: normalizeWindowsUsbTopology(entry.LocationPaths ?? entry.locationPaths),
      friendlyName,
      status,
      className: String(entry.Class ?? entry.className ?? "").trim() || null,
      problem: Number.isFinite(problem) ? problem : null,
      mode,
      driverAvailable,
      googleDriverCompatible,
      recommendation: driverAvailable
        ? googleDriverCompatible === false ? "vendor-driver-active" : "ready"
        : mode === "edl" ? "install-qualcomm-driver" : qcomFastbootCompatible ? "install-qcom-userspace-driver" : googleDriverCompatible ? "install-google-driver" : "install-vendor-driver",
    };
  }).filter((entry) => entry.instanceId);
}

function normalizeDiscoveryMode(value) {
  const mode = String(value ?? "").trim().toLowerCase();
  return mode === "bootloader" || mode === "fastbootd" ? "fastboot" : mode;
}

function normalizeDiscoveryId(value) {
  return String(value ?? "").trim().toUpperCase();
}

export function enrichWindowsUsbTopologies(devices, usbDevices, mode) {
  if (!Array.isArray(devices) || devices.length === 0 || !Array.isArray(usbDevices)) return devices;
  const expectedMode = normalizeDiscoveryMode(mode);
  const candidates = usbDevices.filter((device) => normalizeDiscoveryMode(device.mode) === expectedMode && device.usbTopology);
  return devices.map((device) => {
    if (device.usbTopology) return device;
    const serial = normalizeDiscoveryId(device.serial ?? device.serialNumber ?? device.adbSerialNumber);
    const vid = normalizeHexId(device.vid);
    const pid = normalizeHexId(device.pid);
    let matches = serial ? candidates.filter((candidate) => normalizeDiscoveryId(candidate.usbSerial) === serial) : [];
    if (matches.length !== 1 && vid && pid) {
      matches = candidates.filter((candidate) => candidate.vid === vid && candidate.pid === pid);
    }
    if (matches.length !== 1 && devices.length === 1 && candidates.length === 1) matches = candidates;
    if (matches.length !== 1) return device;
    return { ...device, usbTopology: matches[0].usbTopology, usbTopologySource: "windows-pnp-location" };
  });
}

export class WindowsUsbDiagnosticsService {
  constructor({ platform = process.platform, runner = runCommand, cacheMs = 2_000, now = () => Date.now() } = {}) {
    this.platform = platform;
    this.runner = runner;
    this.cacheMs = cacheMs;
    this.now = now;
    this.cached = null;
    this.inflight = null;
  }

  async scan({ fresh = false } = {}) {
    if (this.platform !== "win32") {
      return { supported: false, devices: [], missingCount: 0, googleCompatibleMissingCount: 0, vendorDriverRequiredCount: 0 };
    }
    if (!fresh && this.cached && this.now() - this.cached.at <= this.cacheMs) return this.cached.value;
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      const result = await this.runner("powershell.exe", [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-EncodedCommand",
        windowsUsbDiagnosticsPowerShellCommand(),
      ], { timeoutMs: 30_000, maxOutputChars: 1024 * 1024 });
      const devices = parseWindowsUsbDevices(result.stdout);
      const value = {
        supported: true,
        devices,
        missingCount: devices.filter((device) => !device.driverAvailable).length,
        googleCompatibleMissingCount: devices.filter((device) => !device.driverAvailable && device.googleDriverCompatible === true).length,
        vendorDriverRequiredCount: devices.filter((device) => !device.driverAvailable && device.googleDriverCompatible === false).length,
      };
      this.cached = { at: this.now(), value };
      return value;
    })();
    try {
      return await this.inflight;
    } finally {
      this.inflight = null;
    }
  }

  async enrichTopologies(devices, mode, options = {}) {
    if (this.platform !== "win32" || !Array.isArray(devices) || devices.length === 0) return devices;
    const timeoutMs = requireBoundedTimeout(options.timeoutMs, 10_000, "Windows USB 拓扑查询");
    const normalizedMode = normalizeDiscoveryMode(mode);
    const requests = devices.filter((device) => !device.usbTopology).map((device) => {
      const serial = normalizeDiscoveryId(device.serial ?? device.serialNumber ?? device.adbSerialNumber);
      return {
        serial: /^[A-Z0-9._-]{1,128}$/.test(serial) ? serial : null,
        vid: normalizeHexId(device.vid),
        pid: normalizeHexId(device.pid),
        mode: normalizedMode,
      };
    }).filter((request) => request.serial || (request.vid && request.pid) || request.mode === "edl");
    if (requests.length === 0) return devices;
    const results = await Promise.allSettled(requests.map((request) => this.runner("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-ExecutionPolicy",
      "Bypass",
      "-EncodedCommand",
      windowsUsbTopologyPowerShellCommand(request),
    ], {
      timeoutMs,
      maxOutputChars: 1024 * 1024,
    })));
    const usbDevices = results.flatMap((result) => result.status === "fulfilled" ? parseWindowsUsbDevices(result.value.stdout) : []);
    return enrichWindowsUsbTopologies(devices, usbDevices, normalizedMode);
  }
}
