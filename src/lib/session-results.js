export function createOperationResultTarget(device, fallbackDeviceName = "未记录") {
  const deviceName = device?.displayName || device?.name || device?.serial || fallbackDeviceName;
  return Object.freeze({
    deviceId: String(device?.serial || device?.id || ""),
    deviceName: String(deviceName || "未记录"),
  });
}

export function normalizeSessionResult(input, {
  fallbackDeviceName = "未记录",
  idFactory = () => globalThis.crypto.randomUUID(),
  now = () => new Date(),
} = {}) {
  if (!input || typeof input !== "object") throw new TypeError("任务结果不能为空");
  const notificationId = input.notificationId ? String(input.notificationId) : null;
  const id = String(input.id || notificationId || idFactory());
  const tone = input.tone || "success";
  return {
    ...input,
    id,
    notificationId,
    kind: input.kind || "任务类型未记录",
    tone,
    status: input.status || (tone === "warning" ? "失败" : tone === "neutral" ? "完成" : "成功"),
    deviceName: input.deviceName || fallbackDeviceName,
    completedAtText: input.completedAtText || now().toLocaleString("zh-CN", { hour12: false }),
  };
}

export function upsertSessionResult(results, nextResult) {
  const current = Array.isArray(results) ? results : [];
  if (!nextResult?.id) throw new TypeError("任务结果缺少唯一标识");
  return [nextResult, ...current.filter((item) => item.id !== nextResult.id)];
}
