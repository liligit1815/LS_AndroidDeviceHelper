import test from "node:test";
import assert from "node:assert/strict";
import { performWindowAction, readWindowState } from "../../desktop/core/window-control.mjs";

function fakeWindow() {
  let maximized = false;
  let minimized = false;
  let visible = true;
  let closed = false;
  return {
    isDestroyed: () => false,
    isMaximized: () => maximized,
    isMinimized: () => minimized,
    isVisible: () => visible,
    minimize: () => { minimized = true; },
    maximize: () => { maximized = true; minimized = false; },
    unmaximize: () => { maximized = false; },
    close: () => { closed = true; visible = false; },
    closed: () => closed,
  };
}

test("frameless window controls minimize, maximize, restore and close through an allowlist", () => {
  const window = fakeWindow();
  assert.deepEqual(readWindowState(window), { maximized: false, minimized: false, visible: true });
  assert.equal(performWindowAction(window, "minimize").minimized, true);
  assert.equal(performWindowAction(window, "toggle-maximize").maximized, true);
  assert.equal(performWindowAction(window, "toggle-maximize").maximized, false);
  const closed = performWindowAction(window, "close");
  assert.equal(closed.visible, false);
  assert.equal(window.closed(), true);
  assert.throws(() => performWindowAction(window, "open-devtools"), /不支持的窗口操作/);
});

test("window controls fail closed when the BrowserWindow is unavailable", () => {
  assert.throws(() => readWindowState(null), /主窗口当前不可用/);
  assert.throws(() => performWindowAction({ isDestroyed: () => true }, "close"), /主窗口当前不可用/);
});
