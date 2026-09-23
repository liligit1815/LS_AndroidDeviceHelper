import { randomUUID } from "node:crypto";

export const MODE_TRANSITION_WINDOWS = Object.freeze({
  adb: 60_000,
  fastboot: 30_000,
  fastbootd: 30_000,
  edl: 60_000,
});

function normalize(value) {
  return String(value ?? "").trim().toUpperCase();
}

function normalizeUsbTopology(value) {
  return String(value ?? "")
    .trim()
    .replace(/^USB[:\s]+/i, "")
    .replace(/^\\\\\?\\USB#/i, "")
    .replaceAll("#", "/")
    .toLowerCase();
}

export function physicalIdentity(device = {}, details = {}) {
  return {
    mode: String(device.mode || details.mode || "unknown").toLowerCase(),
    serial: normalize(device.serial || details.serial || details.adbSerial),
    usbTopology: normalizeUsbTopology(device.usbTopology || details.usbTopology || device.usbPath || details.usbPath),
    model: normalize(details.model || device.model || device.name),
    product: normalize(details.product || device.product),
    deviceCode: normalize(details.deviceCode || device.deviceCode || device.device),
    board: normalize(details.board || device.board),
    soc: normalize(details.soc || device.soc),
    socId: normalize(details.socId || device.socId),
  };
}

function matchingSignals(source, candidate) {
  const signals = [];
  if (source.usbTopology && candidate.usbTopology && source.usbTopology === candidate.usbTopology) signals.push({ key: "usbTopology", weight: 1000 });
  if (source.serial && candidate.serial && source.serial === candidate.serial) signals.push({ key: "serial", weight: 500 });
  for (const key of ["deviceCode", "product", "model", "board", "socId", "soc"]) {
    if (source[key] && candidate[key] && source[key] === candidate[key]) signals.push({ key, weight: key === "deviceCode" || key === "product" ? 120 : 50 });
  }
  return signals;
}

export class DeviceAssociationService {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.transitions = new Map();
  }

  begin({ source, details, targetMode }) {
    const mode = String(targetMode || "").toLowerCase();
    const windowMs = MODE_TRANSITION_WINDOWS[mode];
    if (!windowMs) throw new Error("不支持的跨模式关联目标");
    const identity = physicalIdentity(source, details);
    if (!identity.serial && !identity.usbTopology) throw new Error("源设备缺少可用于跨模式关联的序列号或 USB 拓扑");
    const token = randomUUID();
    const createdAt = this.now();
    const transition = { token, source: identity, targetMode: mode, createdAt, expiresAt: createdAt + windowMs, windowMs };
    this.transitions.set(token, transition);
    return { token, targetMode: mode, windowMs, expiresAt: transition.expiresAt, source: identity };
  }

  resolve({ token, candidates = [] }) {
    const transition = this.transitions.get(String(token));
    if (!transition) throw new Error("模式切换关联上下文不存在或已结束");
    if (this.now() > transition.expiresAt) {
      this.transitions.delete(String(token));
      const error = new Error(`${Math.round(transition.windowMs / 1000)} 秒模式切换关联窗口已超时`);
      error.code = "ASSOCIATION_TIMEOUT";
      throw error;
    }
    const normalized = candidates.map((candidate) => ({ raw: candidate, identity: physicalIdentity(candidate, candidate.details || {}) }));
    if (normalized.length === 0) return { status: "waiting", reason: "尚未发现目标模式设备", candidateCount: 0 };

    const ranked = normalized.map((candidate) => {
      const signals = matchingSignals(transition.source, candidate.identity);
      return { ...candidate, signals, score: signals.reduce((sum, signal) => sum + signal.weight, 0) };
    }).sort((a, b) => b.score - a.score);
    const strongest = ranked[0];
    const tied = ranked.filter((candidate) => candidate.score === strongest.score);

    if (strongest.score > 0 && tied.length === 1) {
      this.transitions.delete(String(token));
      return { status: "matched", candidate: strongest.raw, evidence: strongest.signals.map((signal) => signal.key), score: strongest.score };
    }
    if (normalized.length === 1) {
      this.transitions.delete(String(token));
      return { status: "matched", candidate: normalized[0].raw, evidence: ["singleCandidateWithinWindow"], score: 1 };
    }
    return {
      status: "ambiguous",
      reason: strongest.score > 0 ? "多个候选设备具有相同关联证据" : "未取得唯一 USB 拓扑、序列号或硬件身份匹配",
      candidateCount: normalized.length,
      candidates: ranked.map((candidate) => ({ serial: candidate.identity.serial, usbTopology: candidate.identity.usbTopology, score: candidate.score, evidence: candidate.signals.map((signal) => signal.key) })),
    };
  }

  cancel(token) {
    return this.transitions.delete(String(token));
  }
}
