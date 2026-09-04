const ADB_STATES = new Set(["device", "offline", "unauthorized", "recovery", "sideload", "bootloader"]);

export function parseAdbDevices(output) {
  return String(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("List of devices attached") && !line.startsWith("* daemon"))
    .map((line) => {
      const [serial, rawState, ...tokens] = line.split(/\s+/);
      const state = ADB_STATES.has(rawState) ? rawState : rawState || "unknown";
      const attributes = Object.fromEntries(tokens
        .filter((token) => token.includes(":"))
        .map((token) => {
          const splitAt = token.indexOf(":");
          return [token.slice(0, splitAt), token.slice(splitAt + 1)];
        }));
      return {
        serial,
        state,
        transport: serial.includes(":") ? "wireless" : "usb",
        usbTopology: attributes.usb ?? null,
        product: attributes.product ?? null,
        model: attributes.model?.replaceAll("_", " ") ?? null,
        device: attributes.device ?? null,
        transportId: attributes.transport_id ?? null,
      };
    })
    .filter((device) => device.serial);
}

export function parseFastbootDevices(output) {
  return String(output)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const [serial, mode = "fastboot", ...tokens] = line.split(/\s+/);
      const attributes = Object.fromEntries(tokens.filter((token) => token.includes(":")).map((token) => {
        const splitAt = token.indexOf(":");
        return [token.slice(0, splitAt), token.slice(splitAt + 1)];
      }));
      return { serial, mode, usbTopology: attributes.usb ?? null };
    });
}

export function parseGetprop(output) {
  const properties = {};
  for (const line of String(output).split(/\r?\n/)) {
    const match = line.match(/^\[([^\]]+)\]: \[(.*)\]$/);
    if (match) properties[match[1]] = match[2];
  }
  return properties;
}

export function parseBatteryLevel(output) {
  const match = String(output).match(/^\s*level:\s*(\d+)\s*$/m);
  return match ? Number(match[1]) : null;
}

export function parseFastbootGetvar(output, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(output).match(new RegExp(`(?:\\(bootloader\\)\\s*)?${escaped}:\\s*([^\\r\\n]+)`, "i"));
  return match ? match[1].trim() : null;
}

export function normalizeProductCode(value) {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9_]{2,32}$/.test(normalized)) return null;
  return normalized;
}
