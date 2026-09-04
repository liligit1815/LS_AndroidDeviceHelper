import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { RISK_TEXT } from "../../shared/first-run.js";
import {
  assertRiskConsent,
  clearRiskConsent,
  confirmRiskConsent,
  readRiskConsent,
} from "../../desktop/core/risk-consent-policy.mjs";
import { readDesktopSettings, writeDesktopSettings } from "../../desktop/core/settings-store.mjs";

test("desktop risk consent requires both acknowledgement and the exact phrase", async () => {
  const userDataPath = await mkdtemp(path.join(os.tmpdir(), "adh-risk-"));
  try {
    await assert.rejects(
      confirmRiskConsent({ userDataPath, appVersion: "1.0.0", acknowledged: false, phrase: RISK_TEXT }),
      (error) => error.code === "RISK_ACKNOWLEDGEMENT_REQUIRED",
    );
    await assert.rejects(
      confirmRiskConsent({ userDataPath, appVersion: "1.0.0", acknowledged: true, phrase: `${RISK_TEXT}。` }),
      (error) => error.code === "RISK_TEXT_MISMATCH",
    );
    assert.equal((await readRiskConsent({ userDataPath, appVersion: "1.0.0" })).valid, false);
  } finally {
    await rm(userDataPath, { recursive: true, force: true });
  }
});

test("desktop risk consent is versioned, persisted and cleared without losing other settings", async () => {
  const userDataPath = await mkdtemp(path.join(os.tmpdir(), "adh-risk-"));
  try {
    await writeDesktopSettings(userDataPath, { toolRoot: "/custom/tool" });
    const record = await confirmRiskConsent({
      userDataPath,
      appVersion: "1.0.0",
      acknowledged: true,
      phrase: RISK_TEXT,
      confirmedAt: "2026-08-31T04:00:00.000Z",
    });

    assert.equal((await readRiskConsent({ userDataPath, appVersion: "1.0.0" })).valid, true);
    assert.deepEqual(await assertRiskConsent({ userDataPath, appVersion: "1.0.0" }), record);
    await assert.rejects(
      assertRiskConsent({ userDataPath, appVersion: "1.0.1" }),
      (error) => error.code === "RISK_CONFIRMATION_REQUIRED",
    );

    await clearRiskConsent({ userDataPath });
    assert.deepEqual(await readDesktopSettings(userDataPath), { toolRoot: "/custom/tool" });
    assert.equal((await readRiskConsent({ userDataPath, appVersion: "1.0.0" })).valid, false);
  } finally {
    await rm(userDataPath, { recursive: true, force: true });
  }
});
