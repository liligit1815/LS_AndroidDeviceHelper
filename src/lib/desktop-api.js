export function desktopApi() {
  return typeof window !== "undefined" ? window.androidDeviceHelper ?? null : null;
}

export const DISCOVERY_PARTIAL_EVENT = "lsadh:device-discovery-partial";
const DISCOVERY_SOURCE_ORDER = Object.freeze(["adb", "fastboot", "edl"]);

function normalizeError(reason) {
  return {
    code: reason?.code ?? "DISCOVERY_FAILED",
    category: reason?.category ?? null,
    message: reason?.message ?? String(reason ?? "设备发现失败"),
  };
}

function normalizeIdentityValue(value) {
  return String(value ?? "").trim().toUpperCase();
}

function normalizeUsbTopology(value) {
  return String(value ?? "").trim().replace(/^USB:/i, "").toUpperCase();
}

export function selectPreferredDiscoveredDevice(devices, preferredIdentity) {
  if (!preferredIdentity || !Array.isArray(devices) || devices.length === 0) return null;
  const expectedMode = normalizeIdentityValue(preferredIdentity.mode);
  const candidates = expectedMode
    ? devices.filter((device) => normalizeIdentityValue(device.mode) === expectedMode)
    : [...devices];
  if (candidates.length === 0) return null;

  const expectedTopology = normalizeUsbTopology(preferredIdentity.usbTopology);
  if (expectedTopology) {
    const topologyMatches = candidates.filter((device) => normalizeUsbTopology(device.usbTopology) === expectedTopology);
    if (topologyMatches.length === 1) return topologyMatches[0];
    if (topologyMatches.length > 1) return null;
  }

  const expectedSerial = normalizeIdentityValue(preferredIdentity.serial);
  if (expectedSerial) {
    const serialMatches = candidates.filter((device) => normalizeIdentityValue(device.serial) === expectedSerial);
    if (serialMatches.length === 1) return serialMatches[0];
  }
  return null;
}

function mapAdbDevices(response) {
  return (response?.devices ?? []).map((device) => ({
    id: `adb:${device.serial}`,
    serial: device.serial,
    mode: "adb",
    transport: device.transport,
    name: device.model || device.device || device.serial,
    displayName: device.model || device.device || device.serial,
    state: device.state,
    online: ["device", "recovery"].includes(device.state),
    product: device.product,
    usbTopology: device.usbTopology,
  }));
}

function mapFastbootDevices(response) {
  return (response ?? []).map((device) => ({
    id: `fastboot:${device.serial}`,
    serial: device.serial,
    mode: "fastboot",
    transport: "usb",
    name: device.serial,
    displayName: device.serial,
    state: "fastboot",
    online: true,
    usbTopology: device.usbTopology,
  }));
}

function mapEdlDevices(response) {
  return (response ?? []).map((device) => ({
    id: `edl:${device.id}`,
    serial: device.id,
    mode: "edl",
    transport: "usb",
    name: device.port || device.id,
    displayName: device.port ? `9008 · ${device.port}` : `9008 · ${device.id}`,
    state: "edl",
    online: true,
    usbTopology: device.usbTopology,
    chipId: device.chipId ?? null,
    port: device.port ?? null,
  }));
}

function emitDiscoveryPartial(onPartial, partial) {
  if (typeof onPartial !== "function") return;
  try {
    onPartial({ event: DISCOVERY_PARTIAL_EVENT, ...partial });
  } catch {
    // UI rendering failures must not convert a successful tool scan into discovery failure.
  }
}

export async function discoverDevices(api = desktopApi(), { onPartial } = {}) {
  if (!api) return { devices: [], errors: [], desktop: false };
  const sources = [
    { source: "adb", request: () => api.adb.list(), map: mapAdbDevices },
    { source: "fastboot", request: () => api.fastboot.list(), map: mapFastbootDevices },
    { source: "edl", request: () => api.edl.list(), map: mapEdlDevices },
  ];
  const partials = await Promise.all(sources.map(async ({ source, request, map }) => {
    try {
      const devices = map(await request());
      const partial = { source, devices, error: null };
      emitDiscoveryPartial(onPartial, partial);
      return partial;
    } catch (reason) {
      const error = { source, ...normalizeError(reason) };
      const partial = { source, devices: [], error };
      emitDiscoveryPartial(onPartial, partial);
      return partial;
    }
  }));
  partials.sort((left, right) => DISCOVERY_SOURCE_ORDER.indexOf(left.source) - DISCOVERY_SOURCE_ORDER.indexOf(right.source));
  return {
    devices: partials.flatMap((partial) => partial.devices),
    errors: partials.map((partial) => partial.error).filter(Boolean),
    desktop: true,
  };
}

export async function loadDeviceDetails(device, api = desktopApi()) {
  if (!api || !device) return null;
  if (device.mode === "adb" && device.state === "recovery") return {serial: device.serial, mode: "recovery", product: device.product ?? null};
  if (device.mode === "adb") return api.adb.info(device.serial);
  if (device.mode === "fastboot") return api.fastboot.info(device.serial);
  return { serial: device.serial, mode: "edl" };
}
