import { spawn } from "node:child_process";

export function openUbuntuTerminal({ launcher = spawn } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = launcher("x-terminal-emulator", [], { detached: true, stdio: "ignore" });
    } catch (cause) {
      const error = new Error(`无法启动 Ubuntu 终端：${cause.message}`);
      error.code = "TERMINAL_LAUNCH_FAILED";
      reject(error);
      return;
    }

    let settled = false;
    child.on("error", (cause) => {
      if (settled) return;
      settled = true;
      const error = new Error(`无法启动 Ubuntu 终端：${cause.message}`);
      error.code = "TERMINAL_LAUNCH_FAILED";
      reject(error);
    });
    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve({ opened: true, launcher: "x-terminal-emulator" });
    });
  });
}
