import { randomUUID } from "node:crypto";
import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { Notification, powerSaveBlocker, shell } from "electron";
import { buildToolMigrationPlan, migrateToolDirectory } from "./core/tool-migration-service.mjs";
import { readDesktopSettings, writeDesktopSettings } from "./core/settings-store.mjs";
import { performWindowAction, readWindowState } from "./core/window-control.mjs";
import { authorizeAdbEdlEntry } from "./core/edl-entry-policy.mjs";
import { assertRiskConsent, clearRiskConsent, confirmRiskConsent, readRiskConsent } from "./core/risk-consent-policy.mjs";
import { WindowsDriverService } from "./core/windows-driver-service.mjs";
import { WindowsUsbDiagnosticsService } from "./core/windows-usb-diagnostics.mjs";
import { closeAllNotifications, closeNotification, forgetNotification, showTrackedNotification } from "./core/notification-lifecycle.mjs";
import { requireSerial } from "./core/validators.mjs";
import { inspectModuleZip } from "./core/adb-modules-service.mjs";

const desktopNotifications = new Map();

export function closeAllDesktopNotifications() {
  return closeAllNotifications(desktopNotifications);
}

const DRIVER_PATHS = Object.freeze({
  oplus: "drivers/windows/OPLUS-Driver-3.2.1.exe",
});

function resolveDriverPath(toolRoot, driverId) {
  const relative = DRIVER_PATHS[driverId];
  if (!relative) throw new Error(`当前平台不支持该驱动：${driverId}`);
  const resolved = path.resolve(toolRoot, relative);
  const relativeToRoot = path.relative(path.resolve(toolRoot), resolved);
  if (relativeToRoot.startsWith("..") || path.isAbsolute(relativeToRoot)) throw new Error("驱动路径越界");
  return resolved;
}

function publicError(error) {
  const backupCleanupStatus = new Set(["deleted", "deferred"]).has(error?.backupCleanup?.status)
    ? error.backupCleanup.status
    : null;
  const facts = error?.facts && typeof error.facts === "object" ? {
    edlChipId: error.facts.edlChipId ?? null,
    hwid: error.facts.hwid ?? null,
    chipId: error.facts.chipId ?? null,
    boardId: error.facts.boardId ?? null,
    storageType: error.facts.storageType ?? null,
    sectorSize: error.facts.sectorSize ?? null,
    numLuns: error.facts.numLuns ?? null,
  } : null;
  return {
    name: error?.name ?? "Error",
    code: error?.code ?? "UNEXPECTED_ERROR",
    message: error?.message ?? "未知错误",
    category: error?.category ?? null,
    output: error?.output ?? "",
    stdout: error?.stdout ?? "",
    stderr: error?.stderr ?? "",
    exitCode: error?.exitCode ?? null,
    timedOut: Boolean(error?.timedOut),
    sessionEnded: Boolean(error?.sessionEnded),
    modelCode: error?.modelCode ?? null,
    backupCleanup: backupCleanupStatus ? { status: backupCleanupStatus } : null,
    facts,
  };
}

function register(ipcMain, channel, handler) {
  ipcMain.handle(channel, async (_event, payload) => {
    try {
      return { ok: true, data: await handler(payload ?? {}) };
    } catch (error) {
      return { ok: false, error: publicError(error) };
    }
  });
}

async function runTracked(registry, definition, operation) {
  const blocker = powerSaveBlocker.start("prevent-app-suspension");
  try {
    return await registry.coordinator.run({ id: randomUUID(), ...definition }, operation);
  } finally {
    if (powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
  }
}

export function registerIpcHandlers({ ipcMain, dialog, registry, mainWindow, app, requestQuit }) {
  const userDataPath = app.getPath("userData");
  const appVersion = app.getVersion?.() || "1.0.0";
  const requireRiskConsent = async () => assertRiskConsent({ userDataPath, appVersion });
  const protectedOperation = (handler) => async (payload) => {
    await requireRiskConsent();
    return handler(payload);
  };
  const windowsDriverService = new WindowsDriverService();
  const windowsUsbDiagnosticsService = new WindowsUsbDiagnosticsService();
  const withWindowsUsbTopologies = async (mode, devices, timeoutMs = 10_000) => {
    if (process.platform !== "win32" || !Array.isArray(devices) || devices.length === 0) return devices;
    try {
      return await windowsUsbDiagnosticsService.enrichTopologies(devices, mode, { timeoutMs: Math.min(10_000, Math.max(1, timeoutMs)) });
    } catch {
      return devices;
    }
  };
  const mirrorPowerBlockers = new Map();
  const mirrorTaskIds = new Map();
  const finishMirrorTask = (taskId, serial = null) => {
    registry.coordinator.finish(taskId);
    const blocker = mirrorPowerBlockers.get(taskId);
    if (blocker !== undefined && powerSaveBlocker.isStarted(blocker)) powerSaveBlocker.stop(blocker);
    mirrorPowerBlockers.delete(taskId);
    if (serial && mirrorTaskIds.get(serial) === taskId) mirrorTaskIds.delete(serial);
    if (!serial) {
      for (const [mappedSerial, mappedTaskId] of mirrorTaskIds.entries()) {
        if (mappedTaskId === taskId) mirrorTaskIds.delete(mappedSerial);
      }
    }
  };
  register(ipcMain, "system:info", async () => {
    let toolWritable = true;
    try {
      await access(registry.toolRoot, constants.W_OK);
    } catch {
      toolWritable = false;
    }
    return {
      platform: process.platform,
      arch: process.arch,
      toolRoot: registry.toolRoot,
      toolWritable,
      appVersion: app?.getVersion?.() || "1.0.0",
    };
  });
  register(ipcMain, "system:risk-status", () => readRiskConsent({ userDataPath, appVersion }));
  register(ipcMain, "system:confirm-risk", ({ acknowledged, phrase }) => confirmRiskConsent({ userDataPath, appVersion, acknowledged, phrase }));
  register(ipcMain, "system:clear-risk", () => clearRiskConsent({ userDataPath }));
  register(ipcMain, "window:state", () => readWindowState(mainWindow()));
  register(ipcMain, "window:control", ({ action }) => performWindowAction(mainWindow(), action));
  register(ipcMain, "system:tools-status", () => registry.toolsStatus());
  register(ipcMain, "system:quit", async () => {
    await requestQuit?.();
    return { quitting: true };
  });
  register(ipcMain, "system:notify", async ({ id, title, body, result }) => {
    const notificationId = String(id || randomUUID());
    closeNotification(desktopNotifications, notificationId);
    const notification = new Notification({
      title: String(title || "AndroidDrviceHelper"),
      body: String(body || "任务状态已更新"),
    });
    notification.on("click", () => {
      const window = mainWindow();
      window?.show();
      window?.focus();
      window?.webContents.send("notification:open-result", { id: notificationId, result });
    });
    notification.on("close", () => forgetNotification(desktopNotifications, notificationId, notification));
    showTrackedNotification(desktopNotifications, notificationId, notification);
    return { id: notificationId };
  });
  register(ipcMain, "system:clear-notification", async ({ id }) => {
    const notificationId = String(id || "");
    closeNotification(desktopNotifications, notificationId);
    return { cleared: true };
  });
  register(ipcMain, "system:drivers-status", async () => {
    const entries = Object.entries(DRIVER_PATHS);
    return Promise.all(entries.map(async ([id]) => {
      const driverPath = resolveDriverPath(registry.toolRoot, id);
      try {
        await access(driverPath);
        return { id, available: true, path: driverPath };
      } catch {
        return { id, available: false, path: driverPath };
      }
    }));
  });
  register(ipcMain, "system:usb-driver-diagnostics", () => windowsUsbDiagnosticsService.scan({ fresh: true }));
  register(ipcMain, "system:open-driver", protectedOperation(async ({ id }) => {
    const driverPath = resolveDriverPath(registry.toolRoot, id);
    await access(driverPath);
    return runTracked(registry, {
      deviceKey: "system:drivers",
      type: "driver-install",
      title: `安装 ${id} 驱动`,
    }, () => windowsDriverService.installOplusDriver(path.dirname(driverPath)));
  }));
  register(ipcMain, "system:open-driver-path", protectedOperation(async ({ driverPath }) => {
    const resolved = path.resolve(String(driverPath || ""));
    if (!/\.(exe|msi|zip)$/i.test(resolved)) throw new Error("仅允许打开 .exe、.msi 或 .zip 驱动包");
    await access(resolved);
    if (/\.zip$/i.test(resolved)) {
      const error = await shell.openPath(resolved);
      if (error) throw new Error(`无法打开驱动压缩包：${error}`);
      return {
        path: resolved,
        openedArchive: true,
        message: "已打开驱动压缩包；请解压后选择 .exe 或 .msi 安装程序",
      };
    }
    return runTracked(registry, {
      deviceKey: "system:drivers",
      type: "driver-install",
      title: `安装厂商驱动 ${path.basename(resolved)}`,
    }, () => windowsDriverService.installDriverPackage(resolved));
  }));
  register(ipcMain, "system:tool-migration-plan", async ({ targetRoot }) => buildToolMigrationPlan({ sourceRoot: registry.toolRoot, targetRoot }));
  register(ipcMain, "system:migrate-tools", async ({ targetRoot, decisions }) => {
    if (registry.coordinator.list().length > 0) {
      const error = new Error("存在执行中任务，请等待全部任务结束后再迁移工具目录");
      error.code = "TASK_CONFLICT";
      throw error;
    }
    return runTracked(registry, {
      deviceKey: "system:tools",
      type: "tool-migration",
      title: "迁移工具目录",
    }, async () => {
      registry.coordinator.pauseNewTasks();
      try {
        const result = await migrateToolDirectory({ sourceRoot: registry.toolRoot, targetRoot, decisions });
        const currentSettings = await readDesktopSettings(app.getPath("userData"));
        await writeDesktopSettings(app.getPath("userData"), { ...currentSettings, toolRoot: result.targetRoot });
        try {
          await registry.setToolRoot(result.targetRoot);
        } catch (error) {
          try {
            await writeDesktopSettings(app.getPath("userData"), currentSettings);
          } catch (rollbackError) {
            error.message = `${error.message}；工具目录设置回退失败：${rollbackError.message}`;
          }
          throw error;
        }
        return { ...result, toolRoot: registry.toolRoot };
      } finally {
        registry.coordinator.resumeNewTasks();
      }
    });
  });
  register(ipcMain, "tasks:list", () => registry.coordinator.list());
  register(ipcMain, "tasks:cancel", ({ id }) => registry.coordinator.cancel(id));
  register(ipcMain, "association:begin", (payload) => registry.associations.begin(payload));
  register(ipcMain, "association:resolve", (payload) => registry.associations.resolve(payload));
  register(ipcMain, "association:cancel", ({ token }) => ({ canceled: registry.associations.cancel(token) }));

  register(ipcMain, "dialog:select-file", async ({ filters, properties }) => {
    const result = await dialog.showOpenDialog(mainWindow(), {
      filters: Array.isArray(filters) ? filters : undefined,
      properties: Array.isArray(properties) ? properties : ["openFile"],
    });
    return { canceled: result.canceled, paths: result.filePaths };
  });

  register(ipcMain, "adb:list", async (payload) => {
    const startedAt = Date.now();
    const deadlineMs = payload.timeoutMs ?? 30_000;
    const response = await (await registry.adb()).listDevices(payload);
    return { ...response, devices: await withWindowsUsbTopologies("adb", response.devices, Number(deadlineMs) - (Date.now() - startedAt)) };
  });
  register(ipcMain, "adb:info", async ({ serial }) => (await registry.adb()).getDeviceInfo(serial));
  register(ipcMain, "adb:resources", async (payload) => (await registry.resources()).snapshot(payload));
  register(ipcMain, "apps:list", async (payload) => (await registry.apps()).list(payload));
  register(ipcMain, "apps:detail", async (payload) => (await registry.apps()).detail(payload));
  register(ipcMain, "apps:act", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-apps-write", title: "应用管理",
  }, async () => (await registry.apps()).act(payload))));
  register(ipcMain, "files:list", async (payload) => (await registry.files()).list(payload));
  register(ipcMain, "files:mkdir", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-files-write", title: "新建设备文件夹",
  }, async () => (await registry.files()).mkdir(payload))));
  register(ipcMain, "files:remove", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-files-write", title: "删除设备文件",
  }, async () => (await registry.files()).remove(payload))));
  register(ipcMain, "files:push", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-files-write", title: "传入手机", cancellable: true,
  }, async context => (await registry.files()).push({ ...payload, ...context }))));
  register(ipcMain, "files:pull", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-files-read", title: "传出到电脑", cancellable: true,
  }, async context => (await registry.files()).pull({ ...payload, ...context }))));
  register(ipcMain, "adb:users", async ({ serial }) => (await registry.adb()).listUsers(serial));
  register(ipcMain, "adb:pair", protectedOperation(async (payload) => (await registry.adb()).pair(payload)));
  register(ipcMain, "adb:connect", protectedOperation(async (payload) => (await registry.adb()).connect(payload)));
  register(ipcMain, "adb:disconnect", protectedOperation(async (payload) => (await registry.adb()).disconnect(payload)));
  register(ipcMain, "adb:plan-download-push", async (payload) => (await registry.adb()).planDownloadPush(payload));
  register(ipcMain, "adb:push-download", protectedOperation(async (payload) => (await registry.adb()).pushToDownload(payload)));
  register(ipcMain, "adb:install", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: payload.serial,
    type: "apk-install",
    title: `安装 ${path.basename(String(payload.apkPath || "应用.apk"))}`,
  }, async () => (await registry.adb()).installApk(payload))));
  register(ipcMain, "adb:reboot", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: payload.serial,
    type: "adb-reboot",
    title: `ADB 重启至 ${payload.target}`,
  }, async () => {
    const adb = await registry.adb();
    if (payload.target === "edl") {
      const [models, deviceInfo] = await Promise.all([
        (await registry.qil()).getModels(),
        adb.getDeviceInfo(payload.serial),
      ]);
      authorizeAdbEdlEntry({ models, modelCode: payload.modelCode, deviceInfo });
    }
    return adb.reboot(payload.serial, payload.target);
  })));
  register(ipcMain, "adb:restart-server", protectedOperation(async (payload) => (await registry.adb()).restartServer(payload)));

  register(ipcMain, "apk:inspect", async (payload) => (await registry.apk()).inspect(payload));
  register(ipcMain, "adb:screenshot", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-files-read", title: "保存设备截图",
  }, async () => (await registry.capture()).screenshot(payload))));
  register(ipcMain, "modules:check", protectedOperation(async (payload) => (await registry.modules()).check(payload)));
  register(ipcMain, "modules:list", protectedOperation(async (payload) => (await registry.modules()).list(payload)));
  register(ipcMain, "modules:inspect", async ({ zipPath }) => inspectModuleZip(zipPath));
  register(ipcMain, "modules:act", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-modules-write", title: "修改设备模块",
  }, async () => (await registry.modules()).act(payload))));
  register(ipcMain, "modules:install", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: requireSerial(payload.serial), type: "adb-modules-write", title: "安装设备模块",
  }, async () => (await registry.modules()).install(payload))));
  register(ipcMain, "modules:open-manager", protectedOperation(async (payload) => (await registry.modules()).openManager(payload)));
  register(ipcMain, "payload:prepare", async (payload) => runTracked(registry, {
    deviceKey: "local:payload", type: "payload-read", title: "读取 Payload 来源",
  }, async () => (await registry.payload()).prepare(payload)));
  register(ipcMain, "payload:extract", async (payload) => runTracked(registry, {
    deviceKey: "local:payload", type: "payload-extract", title: "提取 Payload 镜像",
  }, async () => (await registry.payload()).extract(payload)));
  register(ipcMain, "payload:status", async ({ requestId }) => (await registry.payload()).status(requestId));
  register(ipcMain, "payload:cancel", async ({ requestId }) => (await registry.payload()).cancel(requestId));
  register(ipcMain, "payload:release", async ({ token }) => (await registry.payload()).release(token));

  register(ipcMain, "fastboot:list", async (payload) => {
    const startedAt = Date.now();
    const deadlineMs = payload.timeoutMs ?? 30_000;
    const devices = await (await registry.fastboot()).listDevices(payload);
    return withWindowsUsbTopologies("fastboot", devices, Number(deadlineMs) - (Date.now() - startedAt));
  });
  register(ipcMain, "fastboot:info", async ({ serial, timeoutMs }) => (await registry.fastboot()).getDeviceInfo(serial, { timeoutMs }));
  register(ipcMain, "fastboot:inspect-flash", protectedOperation(async (payload) => (await registry.fastboot()).inspectFlash(payload)));
  register(ipcMain, "fastboot:flash", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: payload.serial,
    type: "fastboot-flash",
    title: `Fastboot 刷入 ${payload.partition}`,
  }, async () => (await registry.fastboot()).flashPartition(payload))));
  register(ipcMain, "fastboot:reboot", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: payload.serial,
    type: "fastboot-reboot",
    title: `Fastboot 重启至 ${payload.target}`,
  }, async () => (await registry.fastboot()).reboot(payload.serial, payload.target))));

  register(ipcMain, "scrcpy:start", protectedOperation(async (payload) => {
    const serial = requireSerial(payload.serial);
    if (mirrorTaskIds.has(serial)) throw new Error("该设备已有投屏会话");
    const taskId = randomUUID();
    registry.coordinator.start({ id: taskId, deviceKey: serial, type: "mirror", title: "设备投屏" });
    try {
      mirrorPowerBlockers.set(taskId, powerSaveBlocker.start("prevent-app-suspension"));
      mirrorTaskIds.set(serial, taskId);
      const session = await (await registry.scrcpy()).start(serial, payload.options, () => finishMirrorTask(taskId, serial));
      return { ...session, taskId };
    } catch (error) {
      finishMirrorTask(taskId, serial);
      throw error;
    }
  }));
  register(ipcMain, "scrcpy:stop", async ({ serial: rawSerial }) => {
    const serial = requireSerial(rawSerial);
    const taskId = mirrorTaskIds.get(serial) ?? null;
    const result = await (await registry.scrcpy()).stop(serial);
    if (taskId) finishMirrorTask(taskId, serial);
    return result;
  });
  register(ipcMain, "scrcpy:control", protectedOperation(async ({ serial, action }) => (await registry.scrcpy()).control(serial, action)));
  register(ipcMain, "scrcpy:list", async () => (await registry.scrcpy()).listSessions());

  register(ipcMain, "edl:models", async () => (await registry.qil()).getModels());
  register(ipcMain, "edl:backup-recovery-status", async () => (await registry.qil()).getBackupRecoveryStatus());
  register(ipcMain, "edl:list", async (payload) => {
    const startedAt = Date.now();
    const deadlineMs = payload.timeoutMs ?? 60_000;
    const devices = await (await registry.qil()).listDevices(payload);
    return withWindowsUsbTopologies("edl", devices, Number(deadlineMs) - (Date.now() - startedAt));
  });
  register(ipcMain, "edl:probe", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: String(payload.deviceId),
    type: "edl-probe",
    title: `9008 硬件复核 ${payload.modelCode}`,
  }, async () => (await registry.qil()).probe(payload))));
  register(ipcMain, "edl:scan-partitions", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: String(payload.deviceId),
    type: "edl-scan",
    title: `9008 扫描分区 ${payload.modelCode}`,
  }, async () => (await registry.qil()).scanPartitions(payload))));
  register(ipcMain, "edl:backup-partitions", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: String(payload.deviceId),
    type: "edl-backup",
    title: `9008 全分区备份 ${payload.modelCode}`,
  }, async () => (await registry.qil()).backupPartitions(payload))));
  register(ipcMain, "edl:inspect-partition-flash", async (payload) => (await registry.qil()).inspectPartitionFlash(payload));
  register(ipcMain, "edl:inspect-flash-build", async (payload) => (await registry.qil()).inspectFlashBuild(payload));
  register(ipcMain, "edl:flash-partition", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: String(payload.deviceId),
    type: "edl-flash",
    title: `9008 分区刷写 ${payload.modelCode}`,
  }, async () => (await registry.qil()).flashPartition(payload))));
  register(ipcMain, "edl:flash-build", protectedOperation(async (payload) => runTracked(registry, {
    deviceKey: String(payload.deviceId),
    type: "edl-flash",
    title: `9008 整包刷写 ${payload.modelCode}`,
  }, async () => (await registry.qil()).flashBuild(payload))));
}
