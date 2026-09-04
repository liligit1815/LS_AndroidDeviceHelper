function normalizeModelCode(value) {
  return String(value ?? "").trim().toUpperCase();
}

export function matchesEdlSelection(context, device, { modelCode = null, verificationToken = null, scanToken = null } = {}) {
  if (!context || !device || device.mode !== "edl" || !device.serial) return false;
  if (String(context.deviceId ?? "") !== String(device.serial)) return false;

  if (modelCode !== null) {
    const contextModelCode = context.modelCode ?? context.model?.code;
    if (!contextModelCode || normalizeModelCode(contextModelCode) !== normalizeModelCode(modelCode)) return false;
  }

  if (verificationToken !== null) {
    const contextToken = context.verificationToken ?? context.token;
    if (!contextToken || String(contextToken) !== String(verificationToken)) return false;
  }

  if (scanToken !== null && (!context.scanToken || String(context.scanToken) !== String(scanToken))) return false;
  return true;
}
