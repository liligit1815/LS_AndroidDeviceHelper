import { findSupportedModel, matchAdbDeviceToModel } from "./qil-service.mjs";

function policyError(code, message, facts = null) {
  const error = new Error(message);
  error.code = code;
  if (facts) error.facts = facts;
  return error;
}

export function authorizeAdbEdlEntry({ models, modelCode, deviceInfo } = {}) {
  const requestedCode = String(modelCode ?? "").trim();
  if (!requestedCode) {
    throw policyError("EDL_MODEL_REQUIRED", "进入9008前必须从已支持机型目录中预选机型");
  }

  const model = findSupportedModel(Array.isArray(models) ? models : [], requestedCode);
  if (!model) {
    throw policyError("EDL_MODEL_UNSUPPORTED", `机型 ${requestedCode} 不在V1正式支持的35个机型目录中，禁止进入9008`);
  }

  const identity = matchAdbDeviceToModel(deviceInfo, model);
  if (!identity.matched) {
    throw policyError(
      "EDL_ADB_IDENTITY_MISMATCH",
      `当前ADB设备与预选机型 ${model.code} 不匹配，禁止执行 adb reboot edl：${identity.reasons.join("；")}`,
      {
        modelCode: model.code,
        adbModel: deviceInfo?.model ?? null,
        adbDeviceCode: deviceInfo?.deviceCode ?? null,
        boardId: deviceInfo?.board ?? null,
        chipId: deviceInfo?.socId ?? null,
      },
    );
  }

  return { model, deviceInfo };
}
