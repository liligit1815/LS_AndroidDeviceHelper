import test from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { openUbuntuTerminal } from "../../desktop/core/linux-terminal.mjs";

test("Ubuntu terminal reports success only after the launcher actually spawns", async () => {
  const child = new EventEmitter();
  let unrefCalled = false;
  child.unref = () => { unrefCalled = true; };
  const opened = openUbuntuTerminal({ launcher: (command, args, options) => {
    assert.equal(command, "x-terminal-emulator");
    assert.deepEqual(args, []);
    assert.deepEqual(options, { detached: true, stdio: "ignore" });
    queueMicrotask(() => child.emit("spawn"));
    return child;
  } });
  assert.equal(unrefCalled, false);
  assert.deepEqual(await opened, { opened: true, launcher: "x-terminal-emulator" });
  assert.equal(unrefCalled, true);
});

test("Ubuntu terminal exposes a stable error instead of reporting a false success", async () => {
  const child = new EventEmitter();
  child.unref = () => {};
  const opened = openUbuntuTerminal({ launcher: () => {
    queueMicrotask(() => child.emit("error", Object.assign(new Error("not found"), { code: "ENOENT" })));
    return child;
  } });
  await assert.rejects(opened, (error) => error.code === "TERMINAL_LAUNCH_FAILED" && /not found/.test(error.message));
});
