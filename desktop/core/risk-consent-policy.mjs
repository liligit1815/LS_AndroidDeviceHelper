import {
  RISK_TEXT,
  createRiskConfirmationRecord,
  isRiskConfirmationValid,
} from "../../shared/first-run.js";
import { readDesktopSettings, writeDesktopSettings } from "./settings-store.mjs";

function consentError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export async function readRiskConsent({ userDataPath, appVersion }) {
  const settings = await readDesktopSettings(userDataPath);
  const record = settings.riskConfirmation ?? null;
  return {
    valid: isRiskConfirmationValid(record, appVersion),
    record,
  };
}

export async function confirmRiskConsent({ userDataPath, appVersion, acknowledged, phrase, confirmedAt } = {}) {
  if (acknowledged !== true) {
    throw consentError("RISK_ACKNOWLEDGEMENT_REQUIRED", "必须主动勾选已阅读并理解风险后果");
  }
  if (phrase !== RISK_TEXT) {
    throw consentError("RISK_TEXT_MISMATCH", "风险确认文本必须逐字一致");
  }
  const record = createRiskConfirmationRecord(appVersion, confirmedAt);
  const settings = await readDesktopSettings(userDataPath);
  await writeDesktopSettings(userDataPath, { ...settings, riskConfirmation: record });
  return record;
}

export async function clearRiskConsent({ userDataPath }) {
  const settings = await readDesktopSettings(userDataPath);
  const { riskConfirmation: _removed, ...nextSettings } = settings;
  await writeDesktopSettings(userDataPath, nextSettings);
  return { cleared: true };
}

export async function assertRiskConsent({ userDataPath, appVersion }) {
  const status = await readRiskConsent({ userDataPath, appVersion });
  if (!status.valid) {
    throw consentError("RISK_CONFIRMATION_REQUIRED", "当前应用版本尚未完成有效风险确认，操作已阻止");
  }
  return status.record;
}
