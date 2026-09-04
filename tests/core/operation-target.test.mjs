import test from "node:test";
import assert from "node:assert/strict";
import { createAdbOperationTarget, resolveAdbOperationTarget } from "../../src/lib/operation-target.js";

const authorizedA = { id: "adb:A", serial: "A", mode: "adb", state: "device", online: true, name: "设备 A", displayName: "测试设备 A", transport: "usb" };
const authorizedB = { id: "adb:B", serial: "B", mode: "adb", state: "device", online: true, name: "设备 B", transport: "wireless" };

test("ADB operation target remains pinned when another device becomes selected", () => {
  const target = createAdbOperationTarget(authorizedA);
  const devices = [authorizedA, authorizedB];

  assert.equal(target.serial, "A");
  assert.equal(resolveAdbOperationTarget(devices, target)?.serial, "A");
  assert.notEqual(resolveAdbOperationTarget(devices, target)?.serial, authorizedB.serial);
  assert.throws(() => { target.serial = "B"; }, TypeError);
});

test("ADB operation target fails closed after disconnect, authorization loss or mode change", () => {
  const target = createAdbOperationTarget(authorizedA);

  assert.equal(resolveAdbOperationTarget([], target), null);
  assert.equal(resolveAdbOperationTarget([{ ...authorizedA, state: "offline", online: false }], target), null);
  assert.equal(resolveAdbOperationTarget([{ ...authorizedA, state: "unauthorized", online: false }], target), null);
  assert.equal(resolveAdbOperationTarget([{ ...authorizedA, mode: "fastboot", state: "fastboot" }], target), null);
  assert.throws(() => createAdbOperationTarget({ ...authorizedA, state: "unauthorized", online: false }), /已授权且在线/);
});
