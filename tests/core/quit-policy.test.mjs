import test from "node:test";
import assert from "node:assert/strict";
import { evaluateQuitPolicy } from "../../desktop/core/quit-policy.mjs";

test("driver installation blocks tray exit until the independent installer finishes", () => {
  assert.deepEqual(evaluateQuitPolicy([
    { id: "driver-1", type: "driver-install" },
    { id: "apk-1", type: "apk-install" },
  ]), {
    action: "wait-for-driver-install",
    count: 1,
    message: "驱动安装仍在进行，无法退出，请等待任务结束",
  });
});

test("non-driver active tasks preserve the explicit high-risk force-quit confirmation", () => {
  assert.deepEqual(evaluateQuitPolicy([{ id: "flash-1", type: "fastboot-flash" }]), {
    action: "confirm-force-quit",
    count: 1,
  });
});

test("an idle application can quit without another prompt", () => {
  assert.deepEqual(evaluateQuitPolicy([]), { action: "quit", count: 0 });
  assert.deepEqual(evaluateQuitPolicy(null), { action: "quit", count: 0 });
});
