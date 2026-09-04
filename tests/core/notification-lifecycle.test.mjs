import test from "node:test";
import assert from "node:assert/strict";
import { closeAllNotifications, closeNotification, forgetNotification, showTrackedNotification } from "../../desktop/core/notification-lifecycle.mjs";

test("clearing a notification disables its click handler before closing it", () => {
  const calls = [];
  const notifications = new Map([["notice-1", {
    removeAllListeners(event) { calls.push(`remove:${event}`); },
    close() { calls.push("close"); },
  }]]);

  assert.deepEqual(closeNotification(notifications, "notice-1"), { closed: true, failed: false });
  assert.deepEqual(calls, ["remove:click", "close"]);
  assert.equal(notifications.size, 0);
  assert.deepEqual(closeNotification(notifications, "notice-1"), { closed: false, failed: false });
});

test("application shutdown drains every retained desktop notification", () => {
  const closed = [];
  const notifications = new Map([
    ["notice-a", { removeAllListeners() {}, close() { closed.push("a"); } }],
    ["notice-b", { removeAllListeners() {}, close() { throw new Error("close failed"); } }],
  ]);

  const result = closeAllNotifications(notifications);
  assert.deepEqual(closed, ["a"]);
  assert.equal(result.closed, 1);
  assert.equal(result.failed.length, 1);
  assert.match(result.failed[0].message, /close failed/);
  assert.equal(notifications.size, 0);
});

test("a delayed close event from a replaced notification cannot forget the replacement", () => {
  const previous = {};
  const replacement = {};
  const notifications = new Map([["notice-1", replacement]]);

  assert.equal(forgetNotification(notifications, "notice-1", previous), false);
  assert.equal(notifications.get("notice-1"), replacement);
  assert.equal(forgetNotification(notifications, "notice-1", replacement), true);
  assert.equal(notifications.size, 0);
});

test("a notification that fails to show is rolled back from the registry", () => {
  const calls = [];
  const notifications = new Map();
  const failure = new Error("notifications unavailable");
  const notification = {
    show() { calls.push("show"); throw failure; },
    removeAllListeners(event) { calls.push(`remove:${event}`); },
    close() { calls.push("close"); },
  };

  assert.throws(() => showTrackedNotification(notifications, "notice-1", notification), (error) => error === failure);
  assert.deepEqual(calls, ["show", "remove:click", "close"]);
  assert.equal(notifications.size, 0);
});
