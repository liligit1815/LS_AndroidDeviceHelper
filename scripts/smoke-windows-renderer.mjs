import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { detectHostSupport } from "../desktop/core/platform-support.mjs";

// Exercise the real packaged executable with a fresh profile. Never accept the
// device-operation consent or touch the user's normal settings during this check.
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const support = detectHostSupport();
assert.ok(process.platform === "win32" && support.supported, support.message || "This check requires Windows 11 x64");
const executable = path.resolve(process.argv[2] || path.join(root, "release/win-unpacked/AndroidDrviceHelper.exe"));
const output = path.resolve(process.argv[3] || path.join(root, "release/renderer-smoke"));
const profile = await mkdtemp(path.join(os.tmpdir(), "lsadh-renderer-smoke-"));
await mkdir(output, { recursive: true });
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(executable, ["--remote-debugging-port=0", `--user-data-dir=${profile}`], { env, windowsHide: true });
let diagnostics = "";
let launchError;
child.on("error", (error) => { launchError = error; });
child.stderr.on("data", (chunk) => { diagnostics += chunk; });
child.stdout.on("data", (chunk) => { diagnostics += chunk; });
let socket;
try {
  const deadline = Date.now() + 30_000;
  let target;
  while (Date.now() < deadline) {
    if (launchError) throw launchError;
    const address = diagnostics.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (address) {
      const targets = await fetch(`http://127.0.0.1:${address[1]}/json/list`, { signal: AbortSignal.timeout(5000) }).then((response) => response.json());
      target = targets.find((entry) => entry.type === "page" && entry.url.startsWith("file:"));
      if (target) break;
    }
    if (child.exitCode !== null) throw new Error(`App exited before loading: ${diagnostics}`);
    await delay(100);
  }
  assert.ok(target, `Desktop page did not start: ${diagnostics}`);
  socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  const pending = new Map();
  const errors = [];
  let sequence = 0;
  socket.addEventListener("message", ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      clearTimeout(waiter.timer);
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
    } else if (message.method === "Runtime.exceptionThrown" || message.method === "Network.loadingFailed") {
      errors.push(message);
    }
  });
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`Timeout: ${method}`)); }, 10_000);
    pending.set(id, { resolve, reject, timer });
    socket.send(JSON.stringify({ id, method, params }));
  });
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.enable");
  await send("Page.reload", { ignoreCache: true });
  let state;
  for (let attempt = 0; attempt < 50; attempt++) {
    await delay(100);
    const result = await send("Runtime.evaluate", {
      expression: `JSON.stringify({ text: document.body.innerText, rootChildren: document.getElementById('root')?.childElementCount ?? 0, bridge: Boolean(window.androidDeviceHelper), logoLoaded: [...document.images].some(image => image.alt === 'AndroidDrviceHelper' && image.complete && image.naturalWidth > 0), styles: document.styleSheets.length, onboarding: Boolean(document.querySelector('[aria-label="首次使用引导"]')) })`,
      returnByValue: true,
    });
    state = JSON.parse(result.result.value);
    if (state.onboarding && state.logoLoaded) break;
  }
  const screenshot = await send("Page.captureScreenshot", { format: "png" });
  await writeFile(path.join(output, "window.png"), Buffer.from(screenshot.data, "base64"));
  await writeFile(path.join(output, "result.json"), JSON.stringify({ executable, profile, state, errors, diagnostics }, null, 2));
  assert.ok(state.rootChildren > 0, "Renderer root is empty (blank window)");
  assert.ok(state.bridge, "Desktop preload bridge is missing");
  assert.ok(state.onboarding, "First-run onboarding did not render");
  assert.ok(state.logoLoaded, "App logo did not load from the package");
  assert.ok(state.styles > 0, "App stylesheet did not load");
  assert.deepEqual(errors, [], "Renderer raised exceptions or failed resource requests");
  console.log(`Windows packaged renderer passed: ${output}`);
} finally {
  await writeFile(path.join(output, "startup.log"), diagnostics);
  socket?.close();
  // This fresh profile has not accepted consent, so no device task can be active.
  if (child.exitCode === null) child.kill();
}
