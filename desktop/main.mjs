import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, Tray } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { closeAllDesktopNotifications, registerIpcHandlers } from "./ipc.mjs";
import { ServiceRegistry } from "./core/service-registry.mjs";
import { readDesktopSettings } from "./core/settings-store.mjs";
import { detectHostSupport } from "./core/platform-support.mjs";
import { evaluateQuitPolicy } from "./core/quit-policy.mjs";
import { BACKUP_JOURNAL_FILENAME } from "./core/qil-service.mjs";
import { revealExistingWindow } from "./core/single-instance.mjs";

const desktopDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(desktopDirectory, "..");
const devUrlArgument = process.argv.find((argument) => argument.startsWith("--dev-url="));
const devUrl = devUrlArgument?.slice("--dev-url=".length) ?? null;

let mainWindow = null;
let tray = null;
let allowQuit = false;
let quitInProgress = false;

let registry = null;

function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 940,
    minWidth: 1040,
    minHeight: 720,
    frame: false,
    show: false,
    backgroundColor: "#f5fbff",
    title: "AndroidDrviceHelper",
    webPreferences: {
      preload: path.join(desktopDirectory, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.removeMenu();
  if (devUrl) mainWindow.loadURL(devUrl);
  else mainWindow.loadFile(path.join(projectDirectory, "dist/client/index.html"));
  mainWindow.once("ready-to-show", () => mainWindow?.show());
  mainWindow.on("close", (event) => {
    if (!allowQuit) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

async function requestQuit() {
  if (quitInProgress) return;
  quitInProgress = true;
  try {
    const activeTasks = registry.coordinator.list();
    const quitPolicy = evaluateQuitPolicy(activeTasks);
    if (quitPolicy.action === "wait-for-driver-install") {
      await dialog.showMessageBox(mainWindow ?? undefined, {
        type: "info",
        title: "请等待驱动安装完成",
        message: quitPolicy.message,
        detail: "驱动安装器正在以独立系统权限运行。为避免驱动状态损坏，安装结束前不能退出应用。",
        buttons: ["知道了"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return;
    }
    if (quitPolicy.action === "wait-for-device-write") {
      await dialog.showMessageBox(mainWindow ?? undefined, {
        type: "info",
        title: "请等待当前设备步骤完成",
        message: quitPolicy.message,
        detail: "可在任务栏请求取消后续步骤。当前写入、回读校验或模式切换结束前，应用会保持运行；关闭主窗口可收起到托盘。",
        buttons: ["知道了"], defaultId: 0, cancelId: 0, noLink: true,
      });
      return;
    }
    if (quitPolicy.action === "confirm-force-quit") {
      const result = await dialog.showMessageBox(mainWindow ?? undefined, {
        type: "warning",
        title: "强制终止执行中的任务",
        message: `当前有 ${quitPolicy.count} 个任务仍在执行。强制退出可能导致设备异常。`,
        detail: "刷写和备份任务不可安全取消。仅在明确接受风险后强制退出。",
        buttons: ["取消", "强制退出"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      if (result.response !== 1) return;
    }
    const shutdown = await registry.shutdown();
    if (shutdown.remaining.length > 0 || shutdown.pendingTasks.length > 0) {
      dialog.showErrorBox("无法安全退出", `仍有 ${shutdown.remaining.length} 个工具进程、${shutdown.pendingTasks.length} 个任务清理流程尚未结束。应用将保持运行，以免留下不完整备份或刷写状态。`);
      quitInProgress = false;
      return;
    }
    closeAllDesktopNotifications();
    allowQuit = true;
    app.quit();
  } catch (error) {
    dialog.showErrorBox("终止任务失败", error?.message || String(error));
  } finally {
    if (!allowQuit) quitInProgress = false;
  }
}

function createTray() {
  const iconPath = path.join(projectDirectory, "public/assets/ls-logo.png");
  tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 20, height: 20 }));
  tray.setToolTip("AndroidDrviceHelper");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "打开主窗口", click: () => revealExistingWindow(mainWindow) },
    { type: "separator" },
    { label: "退出", click: requestQuit },
  ]));
  tray.on("click", () => revealExistingWindow(mainWindow));
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  allowQuit = true;
  app.quit();
} else {
  app.on("second-instance", () => revealExistingWindow(mainWindow));
  app.whenReady().then(() => {
    const hostSupport = detectHostSupport();
    if (!hostSupport.supported) {
      dialog.showErrorBox("当前系统不受支持", hostSupport.message);
      allowQuit = true;
      app.quit();
      return null;
    }
    return readDesktopSettings(app.getPath("userData"));
  }).then((settings) => {
    if (!settings) return;
    registry = new ServiceRegistry({
      isPackaged: app.isPackaged,
      appPath: projectDirectory,
      execPath: process.execPath,
      toolRoot: settings.toolRoot || undefined,
      backupJournalPath: path.join(app.getPath("userData"), BACKUP_JOURNAL_FILENAME),
    });
    createMainWindow();
    createTray();
    registerIpcHandlers({ ipcMain, dialog, registry, mainWindow: () => mainWindow, app, requestQuit });
    app.on("activate", () => {
      if (!revealExistingWindow(mainWindow)) createMainWindow();
    });
  }).catch((error) => {
    dialog.showErrorBox("应用启动失败", error?.message || String(error));
    allowQuit = true;
    app.quit();
  });
}

app.on("window-all-closed", () => {
  // Windows remains available in the tray until the user explicitly exits.
});

app.on("before-quit", (event) => {
  if (allowQuit || !registry) return;
  event.preventDefault();
  if (!quitInProgress) void requestQuit();
});
