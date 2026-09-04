import test from "node:test";
import assert from "node:assert/strict";
import { createOperationResultTarget, normalizeSessionResult, upsertSessionResult } from "../../src/lib/session-results.js";

const fixedNow = () => new Date("2026-08-31T10:24:00+08:00");

test("parallel completions remain in one newest-first session history", () => {
  let sequence = 0;
  let results = [];
  for (const [title, deviceName] of [["APK 安装成功", "设备 A"], ["Fastboot 刷写成功", "设备 B"], ["投屏会话已结束", "设备 C"]]) {
    const normalized = normalizeSessionResult({ title, detail: `${deviceName} · 已完成`, deviceName }, {
      idFactory: () => `result-${++sequence}`,
      now: fixedNow,
    });
    results = upsertSessionResult(results, normalized);
  }
  assert.deepEqual(results.map((item) => item.id), ["result-3", "result-2", "result-1"]);
  assert.deepEqual(results.map((item) => item.deviceName), ["设备 C", "设备 B", "设备 A"]);
});

test("operation result target is immutable and does not follow a later device selection", () => {
  const device = { id: "adb:a", serial: "A123", name: "设备 A", displayName: "测试机 A" };
  const target = createOperationResultTarget(device);
  device.displayName = "当前页签 B";

  assert.deepEqual(target, { deviceId: "A123", deviceName: "测试机 A" });
  assert.equal(Object.isFrozen(target), true);
});

test("notification click reopens the same result without duplicating history", () => {
  const first = normalizeSessionResult({ notificationId: "notice-1", title: "9008 备份完成", detail: "SHA-256 已校验" }, {
    fallbackDeviceName: "NX809J",
    now: fixedNow,
  });
  let results = upsertSessionResult([], first);
  const reopened = normalizeSessionResult({ notificationId: "notice-1", title: "9008 备份完成", detail: "SHA-256 已校验" }, {
    fallbackDeviceName: "NX809J",
    now: fixedNow,
  });
  results = upsertSessionResult(results, reopened);
  assert.equal(results.length, 1);
  assert.equal(results[0].id, "notice-1");
  assert.equal(results[0].status, "成功");
});

test("neutral and failed results keep explicit user-facing states", () => {
  const neutral = normalizeSessionResult({ title: "文件推送已取消", tone: "neutral" }, { idFactory: () => "neutral", now: fixedNow });
  const failed = normalizeSessionResult({ title: "刷写失败", tone: "warning" }, { idFactory: () => "failed", now: fixedNow });
  assert.equal(neutral.status, "完成");
  assert.equal(failed.status, "失败");
});

test("a missing task type is reported as unknown instead of reusing the result title", () => {
  const normalized = normalizeSessionResult({ title: "等待设备重新连接超时", tone: "warning" }, {
    idFactory: () => "missing-kind",
    now: fixedNow,
  });
  assert.equal(normalized.kind, "任务类型未记录");
  assert.notEqual(normalized.kind, normalized.title);
});
