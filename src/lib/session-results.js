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

export function formatTaskNotificationBody(result) {
  if (!result || typeof result !== "object") throw new TypeError("任务通知结果不能为空");
  const deviceName = String(result.deviceName || "未记录");
  const taskType = String(result.kind || "任务类型未记录");
  const detail = String(result.detail || result.title || "任务状态已更新");
  return `${deviceName} · ${taskType} · ${detail}`;
}

export function upsertSessionResult(results, nextResult) {
  const current = Array.isArray(results) ? results : [];
  if (!nextResult?.id) throw new TypeError("任务结果缺少唯一标识");
  return [nextResult, ...current.filter((item) => item.id !== nextResult.id)];
}

export function removeSessionResults(results, resultIds) {
  const current = Array.isArray(results) ? results : [];
  if (resultIds == null) throw new TypeError("任务结果清理标识不能为空");
  const removed = resultIds instanceof Set ? resultIds : new Set(resultIds);
  return current.filter((item) => !removed.has(item?.id));
}
