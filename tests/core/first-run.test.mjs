import test from "node:test";
import assert from "node:assert/strict";
import {
  ONBOARDING_VERSION,
  RISK_TEXT,
  RISK_TEXT_VERSION,
  createOnboardingRecord,
  createRiskConfirmationRecord,
  isOnboardingRecordValid,
  isRiskConfirmationValid,
} from "../../shared/first-run.js";

test("first-use guide completion is stored independently from app-version risk confirmation", () => {
  const onboarding = createOnboardingRecord("2026-08-30T01:02:03.000Z");

  assert.deepEqual(onboarding, { version: ONBOARDING_VERSION, completedAt: "2026-08-30T01:02:03.000Z" });
  assert.equal(isOnboardingRecordValid(onboarding), true);
  assert.equal(isOnboardingRecordValid({ ...onboarding, version: ONBOARDING_VERSION + 1 }), false);
  assert.equal(isOnboardingRecordValid({ version: ONBOARDING_VERSION }), false);
});

test("risk confirmation requires the exact phrase, text version and current app version", () => {
  const record = createRiskConfirmationRecord("1.0.0", "2026-08-30T01:02:03.000Z");

  assert.deepEqual(record, {
    appVersion: "1.0.0",
    textVersion: RISK_TEXT_VERSION,
    text: RISK_TEXT,
    confirmedAt: "2026-08-30T01:02:03.000Z",
  });
  assert.equal(isRiskConfirmationValid(record, "1.0.0"), true);
  assert.equal(isRiskConfirmationValid(record, "1.0.1"), false);
  assert.equal(isRiskConfirmationValid({ ...record, text: `${RISK_TEXT}。` }, "1.0.0"), false);
  assert.equal(isRiskConfirmationValid({ ...record, textVersion: RISK_TEXT_VERSION + 1 }, "1.0.0"), false);
  assert.equal(isRiskConfirmationValid({ ...record, confirmedAt: "" }, "1.0.0"), false);
});
