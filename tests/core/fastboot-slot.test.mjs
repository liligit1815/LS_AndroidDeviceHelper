import test from "node:test";
import assert from "node:assert/strict";
import { defaultFastbootSlot } from "../../src/lib/fastboot-slot.js";

test("Fastboot slot selection never assumes slot A when the device reports no slot", () => {
  assert.equal(defaultFastbootSlot(null), "");
  assert.equal(defaultFastbootSlot("unknown"), "");
  assert.equal(defaultFastbootSlot("A"), "a");
  assert.equal(defaultFastbootSlot("_b"), "b");
});
