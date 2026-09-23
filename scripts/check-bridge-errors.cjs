// Real contextBridge regression, using mock IPC only: no app services or devices.
// Run: node scripts/check-bridge-errors.cjs [path/to/preload.cjs]
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdtempSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require("electron"), [__filename, ...process.argv.slice(2)], { env, stdio: "inherit", windowsHide: true });
  const timer = setTimeout(() => { console.error("Bridge check timed out"); child.kill(); process.exitCode = 1; }, 30_000);
  child.on("error", (error) => { clearTimeout(timer); console.error(error); process.exitCode = 1; });
  child.on("exit", (code) => { clearTimeout(timer); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow, ipcMain } = require("electron");
  const preload = path.resolve(process.argv[2] || path.join(__dirname, "../desktop/preload.cjs"));
  app.setPath("userData", mkdtempSync(path.join(os.tmpdir(), "lsadh-bridge-errors-")));
  const diagnostic = {
    name: "CommandError",
    message: "9008 通信失败",
    code: "QIL_COMMAND_FAILED",
    category: "protocol",
    stdout: "Sahara handshake started\n",
    stderr: "Sahara read timed out\n",
    output: "Sahara handshake started\nSahara read timed out\n",
    exitCode: 1,
    timedOut: true,
    sessionEnded: true,
    modelCode: "NX809J",
    backupCleanup: { status: "deferred" },
    facts: { edlChipId: "0x1234", hwid: "0x5678", chipId: "SM_TEST", boardId: null, storageType: "ufs", sectorSize: 4096, numLuns: 6 },
  };
  const success = { devices: [{ id: "mock:COM4", online: true }], count: 1, empty: null };
  const requests = [];
  let window;
  (async () => {
    await app.whenReady();
    ipcMain.handle("system:info", () => ({ ok: true, data: success }));
    ipcMain.handle("edl:probe", (_event, payload) => {
      requests.push(payload);
      switch (payload.scenario) {
        case "diagnostic": return { ok: false, error: diagnostic };
        case "cancelled": return { ok: false, error: { message: "已取消", code: "COMMAND_CANCELLED", sessionEnded: false, exitCode: 0, output: "", stdout: "", stderr: "" } };
        case "missing-error": return { ok: false };
        case "missing-message": return { ok: false, error: { code: "UNKNOWN_FAILURE" } };
        case "null-success": return { ok: true, data: null };
        case "undefined-success": return { ok: true };
        case "false-success": return { ok: true, data: false };
        case "transport-failure": throw new Error("Mock IPC transport failure");
        default: throw new Error(`Unexpected mock scenario: ${payload.scenario}`);
      }
    });
    window = new BrowserWindow({ show: false, webPreferences: { preload, sandbox: true, contextIsolation: true, nodeIntegration: false } });
    await window.loadURL("data:text/html;charset=utf-8,<html><body>Isolated bridge regression</body></html>");
    const renderer = await window.webContents.executeJavaScript(`(async () => {
      const api = window.androidDeviceHelper;
      const errors = {};
      for (const scenario of ['diagnostic', 'cancelled', 'missing-error', 'missing-message', 'transport-failure']) {
        try {
          await api.edl.probe({ scenario, deviceId: 'mock:COM4' });
          throw new Error('Expected API rejection: ' + scenario);
        } catch (error) {
          errors[scenario] = { ...error, message: error.message };
        }
      }
      return {
        errors,
        success: await api.system.info(),
        nullSuccess: await api.edl.probe({ scenario: 'null-success' }),
        undefinedSuccess: (await api.edl.probe({ scenario: 'undefined-success' })) === undefined,
        falseSuccess: await api.edl.probe({ scenario: 'false-success' }),
        nodeUnavailable: typeof require === 'undefined' && typeof process === 'undefined',
      };
    })()`);
    assert.deepEqual(renderer.errors.diagnostic, diagnostic, "contextBridge must preserve every public diagnostic field");
    assert.deepEqual(renderer.errors.cancelled, { message: "已取消", code: "COMMAND_CANCELLED", sessionEnded: false, exitCode: 0, output: "", stdout: "", stderr: "" });
    assert.equal(renderer.errors["missing-error"].message, "操作失败");
    assert.equal(renderer.errors["missing-message"].message, "操作失败");
    assert.equal(renderer.errors["missing-message"].code, "UNKNOWN_FAILURE");
    assert.match(renderer.errors["transport-failure"].message, /Mock IPC transport failure/);
    assert.deepEqual(renderer.success, success, "Successful response data must remain unchanged");
    assert.equal(renderer.nullSuccess, null);
    assert.equal(renderer.undefinedSuccess, true);
    assert.equal(renderer.falseSuccess, false);
    assert.equal(renderer.nodeUnavailable, true);
    assert.deepEqual(requests[0], { scenario: "diagnostic", deviceId: "mock:COM4" }, "Arguments must reach IPC unchanged");
    const preferences = window.webContents.getLastWebPreferences();
    assert.equal(preferences.sandbox, true);
    assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.nodeIntegration, false);
    console.log(`Bridge error regression passed (Electron ${process.versions.electron}; real sandboxed contextBridge; mock IPC only)`);
  })().then(() => {
    window?.destroy();
    app.exit(0);
  }).catch((error) => {
    console.error(error);
    window?.destroy();
    app.exit(1);
  });
}
