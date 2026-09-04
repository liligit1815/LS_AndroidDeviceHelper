export const RISK_TEXT = "我已明确该工具的风险，仍执意使用本工具";
export const RISK_CONFIRMATION_KEY = "ls-android-devicehelper.risk-confirmation";
export const RISK_TEXT_VERSION = 1;
export const ONBOARDING_KEY = "ls-android-devicehelper.onboarding";
export const ONBOARDING_VERSION = 1;

export function isOnboardingRecordValid(record) {
  return record?.version === ONBOARDING_VERSION && typeof record?.completedAt === "string" && record.completedAt.length > 0;
}

export function createOnboardingRecord(completedAt = new Date().toISOString()) {
  return { version: ONBOARDING_VERSION, completedAt };
}

export function isRiskConfirmationValid(record, appVersion) {
  return record?.appVersion === appVersion
    && record?.textVersion === RISK_TEXT_VERSION
    && record?.text === RISK_TEXT
    && typeof record?.confirmedAt === "string"
    && record.confirmedAt.length > 0;
}

export function createRiskConfirmationRecord(appVersion, confirmedAt = new Date().toISOString()) {
  return { appVersion, textVersion: RISK_TEXT_VERSION, text: RISK_TEXT, confirmedAt };
}
