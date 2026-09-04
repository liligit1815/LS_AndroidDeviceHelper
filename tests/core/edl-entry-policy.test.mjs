import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { authorizeAdbEdlEntry } from "../../desktop/core/edl-entry-policy.mjs";
import { loadSupportedModels } from "../../desktop/core/qil-service.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = path.resolve(testDirectory, "../../desktop/config/supported-models.json");

test("ADB to 9008 requires an explicit model from the supported catalog", async () => {
  const models = await loadSupportedModels(catalogPath);
  const deviceInfo = { model: "NX809J", deviceCode: "NX809J", board: "canoe", soc: "SM8850", socId: "660" };

  assert.throws(
    () => authorizeAdbEdlEntry({ models, deviceInfo }),
    (error) => error.code === "EDL_MODEL_REQUIRED",
  );
  assert.throws(
    () => authorizeAdbEdlEntry({ models, modelCode: "UNSUPPORTED", deviceInfo }),
    (error) => error.code === "EDL_MODEL_UNSUPPORTED",
  );
});

test("ADB to 9008 rejects a supported preselection that does not match the current device", async () => {
  const models = await loadSupportedModels(catalogPath);
  assert.throws(
    () => authorizeAdbEdlEntry({
      models,
      modelCode: "NX809J",
      deviceInfo: { model: "NX789J", deviceCode: "NX789J", board: "canoe", soc: "SM8850", socId: "660" },
    }),
    (error) => error.code === "EDL_ADB_IDENTITY_MISMATCH" && /禁止执行 adb reboot edl/.test(error.message),
  );
});

test("ADB to 9008 authorizes an exact NX809J identity before executing the reboot", async () => {
  const models = await loadSupportedModels(catalogPath);
  const deviceInfo = { model: "NX809J", deviceCode: "NX809J", board: "canoe", soc: "SM8850", socId: "660" };
  const result = authorizeAdbEdlEntry({ models, modelCode: "nx809j", deviceInfo });

  assert.equal(result.model.code, "NX809J");
  assert.equal(result.deviceInfo, deviceInfo);
});
