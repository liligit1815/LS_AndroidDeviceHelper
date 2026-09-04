export function createAdbOperationTarget(device) {
  if (!device || device.mode !== "adb" || device.state !== "device" || !device.online || !device.serial) {
    throw new Error("请选择已授权且在线的 ADB 设备");
  }
  return Object.freeze({
    id: device.id ?? `adb:${device.serial}`,
    serial: String(device.serial),
    name: device.name || device.serial,
    displayName: device.displayName || device.name || device.serial,
    transport: device.transport || "usb",
  });
}

export function resolveAdbOperationTarget(devices, target) {
  if (!target?.serial || !Array.isArray(devices)) return null;
  return devices.find((device) => device.serial === target.serial
    && device.mode === "adb"
    && device.state === "device"
    && device.online) ?? null;
}
