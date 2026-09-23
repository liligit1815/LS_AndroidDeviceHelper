// Isolated renderer check for development hosts, including Windows 10.
// This loads the packaged HTML, sandboxed preload and real IPC handlers, but
// does not exercise desktop/main.mjs or claim Windows 11 OS compatibility.
const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { mkdirSync, mkdtempSync, writeFileSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { setTimeout: delay } = require("node:timers/promises");

if (!process.versions.electron) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require("electron"), [__filename, ...process.argv.slice(2)], { env, stdio: "inherit", windowsHide: true });
  const timer = setTimeout(() => { child.kill(); process.exitCode = 1; }, 45_000);
  child.on("error", (error) => { clearTimeout(timer); console.error(error); process.exitCode = 1; });
  child.on("exit", (code) => { clearTimeout(timer); process.exitCode = code ?? 1; });
} else {
  const { app, BrowserWindow, dialog, ipcMain } = require("electron");
  const root = path.resolve(__dirname, "..");
  const archive = path.resolve(process.argv[2] || path.join(root, "release/win-unpacked/resources/app.asar"));
  const output = path.resolve(process.argv[3] || path.join(root, "release/renderer-smoke-isolated"));
  const profile = mkdtempSync(path.join(os.tmpdir(), "lsadh-isolated-renderer-"));
  app.setPath("userData", profile);
  mkdirSync(output, { recursive: true });
  let registry;
  (async () => {
    await app.whenReady();
    const loadModule = (file) => import(pathToFileURL(path.join(archive, file)).href);
    const { ServiceRegistry } = await loadModule("desktop/core/service-registry.mjs");
    const { registerIpcHandlers } = await loadModule("desktop/ipc.mjs");
    registry = new ServiceRegistry({
      isPackaged: true,
      appPath: archive,
      toolRoot: path.resolve(path.dirname(archive), "../tool"),
      backupJournalPath: path.join(profile, "incomplete-backups.json"),
    });
    const window = new BrowserWindow({
      width: 1480, height: 940, frame: false, show: false, backgroundColor: "#f5fbff",
      webPreferences: { preload: path.join(archive, "desktop/preload.cjs"), contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    const errors = [];
    window.webContents.session.webRequest.onErrorOccurred((details) => {
      errors.push(`${details.error}: ${details.url}`);
    });
    window.webContents.on("console-message", (details) => {
      if (details.level === "error") errors.push(details.message);
    });
    window.webContents.on("preload-error", (_event, _file, error) => errors.push(error.message));
    window.webContents.on("render-process-gone", (_event, details) => errors.push(JSON.stringify(details)));
    registerIpcHandlers({ ipcMain, dialog, registry, mainWindow: () => window, app, requestQuit: () => app.quit() });
    const missingDriverCase = process.argv.includes("--missing-fastboot-driver");
    if (missingDriverCase) {
      ipcMain.removeHandler("system:usb-driver-diagnostics");
      ipcMain.handle("system:usb-driver-diagnostics", () => ({ ok: true, data: {
        supported: true, missingCount: 1, googleCompatibleMissingCount: 0, vendorDriverRequiredCount: 0,
        devices: [{ instanceId: "USB\\VID_18D1&PID_D00D\\TEST", friendlyName: "Android", mode: "fastboot", problem: 28, driverAvailable: false, googleDriverCompatible: false, recommendation: "install-qcom-userspace-driver" }],
      } }));
    }
    await window.loadFile(path.join(archive, "dist/client/index.html"));
    let state;
    for (let attempt = 0; attempt < 50; attempt++) {
      await delay(100);
      state = await window.webContents.executeJavaScript(`({
        text: document.body.innerText,
        displayedVersion: document.querySelector('.sidebar-bottom span')?.textContent,
        rootChildren: document.getElementById('root')?.childElementCount ?? 0,
        bridge: Boolean(window.androidDeviceHelper),
        logoLoaded: [...document.images].some(image => image.alt === 'AndroidDrviceHelper' && image.complete && image.naturalWidth > 0),
        styles: document.styleSheets.length,
        onboarding: Boolean(document.querySelector('[aria-label="首次使用引导"]'))
      })`);
      if (state.onboarding && state.logoLoaded) break;
    }
    if (missingDriverCase) {
      await window.webContents.executeJavaScript(`[...document.querySelectorAll('nav button')].find(button => button.textContent.trim() === '设置与诊断').click()`);
      for (let attempt = 0; attempt < 30; attempt++) {
        await delay(100);
        state.fastbootStatus = await window.webContents.executeJavaScript(`document.querySelector('.device-tabs')?.textContent`);
        state.driverWarning = await window.webContents.executeJavaScript(`document.querySelector('.manager-table')?.textContent`);
        if (state.driverWarning) break;
      }
      assert.equal(state.fastbootStatus.trim(), "尚未发现设备");
      assert.match(state.driverWarning, /需要检查/);
      assert.match(state.driverWarning, /D00D/);
    }
    if (process.argv.includes("--oplus-drivers")) {
      state.drivers = await window.webContents.executeJavaScript(`window.androidDeviceHelper.system.driversStatus()`);
      assert.deepEqual(state.drivers.map(driver => driver.id), ["oplus"]);
      assert.equal(state.drivers[0].available, true);
    }
    let screenshotError = null;
    try { writeFileSync(path.join(output, "window.png"), (await window.webContents.capturePage()).toPNG()); }
    catch (error) { screenshotError = String(error); console.warn(`Screenshot unavailable: ${screenshotError}`); }
    writeFileSync(path.join(output, "result.json"), JSON.stringify({ scope: "isolated packaged renderer; not full OS startup", archive, host: os.release(), electron: process.versions.electron, state, errors, screenshotError }, null, 2));
    assert.ok(state.rootChildren > 0, "Renderer root is empty (blank window)");
    assert.equal(state.displayedVersion, `版本 ${require(path.join(archive, 'package.json')).version}`, "Displayed version differs from packaged version");
    assert.ok(state.bridge && state.onboarding && state.logoLoaded && state.styles > 0, "Packaged UI, preload, logo or styles failed to load");
    assert.deepEqual(errors, [], "Renderer reported errors");
    console.log(`Isolated packaged renderer passed: ${output}`);
  })().then(async () => {
    await registry?.shutdown();
    app.exit(0);
  }).catch(async (error) => {
    console.error(error);
    await registry?.shutdown();
    app.exit(1);
  });
}
