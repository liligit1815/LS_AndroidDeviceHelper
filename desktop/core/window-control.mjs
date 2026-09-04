const WINDOW_ACTIONS = new Set(["minimize", "toggle-maximize", "close"]);

function requireWindow(target) {
  if (!target || target.isDestroyed?.()) throw new Error("主窗口当前不可用");
  return target;
}

export function readWindowState(target) {
  const window = requireWindow(target);
  return {
    maximized: Boolean(window.isMaximized?.()),
    minimized: Boolean(window.isMinimized?.()),
    visible: Boolean(window.isVisible?.()),
  };
}

export function performWindowAction(target, action) {
  const window = requireWindow(target);
  if (!WINDOW_ACTIONS.has(action)) throw new Error("不支持的窗口操作");
  if (action === "minimize") window.minimize();
  if (action === "toggle-maximize") {
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  }
  if (action === "close") window.close();
  return readWindowState(window);
}
