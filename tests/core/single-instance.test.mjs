import test from "node:test";
import assert from "node:assert/strict";
import { revealExistingWindow } from "../../desktop/core/single-instance.mjs";

test("a second application launch restores and focuses the existing window", () => {
  const calls = [];
  const window = {
    isDestroyed: () => false,
    isMinimized: () => true,
    restore: () => calls.push("restore"),
    show: () => calls.push("show"),
    focus: () => calls.push("focus"),
  };

  assert.equal(revealExistingWindow(window), true);
  assert.deepEqual(calls, ["restore", "show", "focus"]);
});

test("a second application launch cannot operate on a missing or destroyed window", () => {
  assert.equal(revealExistingWindow(null), false);
  assert.equal(revealExistingWindow({ isDestroyed: () => true }), false);
});
