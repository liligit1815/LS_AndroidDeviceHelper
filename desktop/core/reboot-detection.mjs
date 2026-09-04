function normalizeTopology(value) {
  return String(value ?? "")
    .trim()
    .replace(/^USB[:\s]+/i, "")
    .replace(/^\\\\\?\\USB#/i, "")
    .replaceAll("#", "/")
    .toLowerCase();
}

export function selectRebootCandidate(candidates, source = {}) {
  const devices = Array.isArray(candidates) ? candidates : [];
  const topology = normalizeTopology(source.usbTopology);
  if (topology) {
    const topologyMatches = devices.filter((candidate) => normalizeTopology(candidate?.usbTopology) === topology);
    if (topologyMatches.length === 1) return topologyMatches[0];
  }

  const serial = String(source.serial ?? "").trim();
  if (serial) {
    const exact = devices.filter((candidate) => String(candidate?.serial ?? "").trim() === serial);
    if (exact.length === 1) return exact[0];
  }

  return devices.length === 1 ? devices[0] : null;
}

export function matchesFastbootRebootTarget(target, mode) {
  if (target === "bootloader") return mode === "bootloader";
  if (target === "fastbootd") return mode === "fastbootd";
  return false;
}
