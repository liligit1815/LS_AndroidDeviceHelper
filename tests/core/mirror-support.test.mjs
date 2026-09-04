import test from "node:test";
import assert from "node:assert/strict";
import { supportsMirrorAudio } from "../../src/lib/mirror-support.js";

test("mirror audio support uses API Level 33 as the authoritative Android 13 boundary", () => {
  assert.equal(supportsMirrorAudio({ apiLevel: "33", androidVersion: "Tiramisu" }), true);
  assert.equal(supportsMirrorAudio({ apiLevel: "32", androidVersion: "14" }), false);
});

test("mirror audio support falls back to the Android release only when API Level is unavailable", () => {
  assert.equal(supportsMirrorAudio({ androidVersion: "13.0" }), true);
  assert.equal(supportsMirrorAudio({ androidVersion: "12" }), false);
  assert.equal(supportsMirrorAudio({ apiLevel: "unknown", androidVersion: "13" }), true);
  assert.equal(supportsMirrorAudio({}), false);
});
