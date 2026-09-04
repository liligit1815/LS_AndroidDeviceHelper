const { contextBridge, ipcRenderer, webUtils } = require("electron");

async function invoke(channel, payload) {
  const response = await ipcRenderer.invoke(channel, payload);
  if (response?.ok) return response.data;
  const error = new Error(response?.error?.message || "操作失败");
  Object.assign(error, response?.error || {});
  throw error;
}

contextBridge.exposeInMainWorld("androidDeviceHelper", Object.freeze({
  system: Object.freeze({
    info: () => invoke("system:info"),
    riskStatus: () => invoke("system:risk-status"),
    confirmRisk: (acknowledged, phrase) => invoke("system:confirm-risk", { acknowledged, phrase }),
    clearRisk: () => invoke("system:clear-risk"),
    toolsStatus: () => invoke("system:tools-status"),
    quit: () => invoke("system:quit"),
    notify: (payload) => invoke("system:notify", payload),
    clearNotification: (id) => invoke("system:clear-notification", { id }),
    driversStatus: () => invoke("system:drivers-status"),
    usbDriverDiagnostics: () => invoke("system:usb-driver-diagnostics"),
    openDriver: (id) => invoke("system:open-driver", { id }),
    installGoogleUsbDriver: () => invoke("system:install-google-usb-driver"),
    openDriverPath: (driverPath) => invoke("system:open-driver-path", { driverPath }),
    openTerminal: () => invoke("system:open-terminal"),
    toolMigrationPlan: (targetRoot) => invoke("system:tool-migration-plan", { targetRoot }),
    migrateTools: (targetRoot, decisions) => invoke("system:migrate-tools", { targetRoot, decisions }),
    onNotificationOpen: (listener) => {
      if (typeof listener !== "function") return () => {};
      const handler = (_event, payload) => listener(payload);
      ipcRenderer.on("notification:open-result", handler);
      return () => ipcRenderer.removeListener("notification:open-result", handler);
    },
    selectFile: (options) => invoke("dialog:select-file", options),
    pathForFile: (file) => webUtils.getPathForFile(file),
    windowState: () => invoke("window:state"),
    windowControl: (action) => invoke("window:control", { action }),
  }),
  tasks: Object.freeze({ list: () => invoke("tasks:list") }),
  association: Object.freeze({
    begin: (payload) => invoke("association:begin", payload),
    resolve: (payload) => invoke("association:resolve", payload),
    cancel: (token) => invoke("association:cancel", { token }),
  }),
  adb: Object.freeze({
    list: (options = {}) => invoke("adb:list", options),
    info: (serial) => invoke("adb:info", { serial }),
    users: (serial) => invoke("adb:users", { serial }),
    pair: (payload) => invoke("adb:pair", payload),
    connect: (payload) => invoke("adb:connect", payload),
    disconnect: (payload) => invoke("adb:disconnect", payload),
    planDownloadPush: (payload) => invoke("adb:plan-download-push", payload),
    pushDownload: (payload) => invoke("adb:push-download", payload),
    install: (payload) => invoke("adb:install", payload),
    reboot: (serial, target, options = {}) => invoke("adb:reboot", { serial, target, ...options }),
    restartServer: (confirmed) => invoke("adb:restart-server", { confirmed }),
  }),
  apk: Object.freeze({
    inspect: (payload) => invoke("apk:inspect", payload),
  }),
  fastboot: Object.freeze({
    list: (options = {}) => invoke("fastboot:list", options),
    info: (serial, options = {}) => invoke("fastboot:info", { serial, ...options }),
    inspectFlash: (payload) => invoke("fastboot:inspect-flash", payload),
    flash: (payload) => invoke("fastboot:flash", payload),
    reboot: (serial, target) => invoke("fastboot:reboot", { serial, target }),
  }),
  scrcpy: Object.freeze({
    start: (serial, options) => invoke("scrcpy:start", { serial, options }),
    stop: (serial) => invoke("scrcpy:stop", { serial }),
    control: (serial, action) => invoke("scrcpy:control", { serial, action }),
    list: () => invoke("scrcpy:list"),
  }),
  edl: Object.freeze({
    models: () => invoke("edl:models"),
    backupRecoveryStatus: () => invoke("edl:backup-recovery-status"),
    list: (options = {}) => invoke("edl:list", options),
    probe: (payload) => invoke("edl:probe", payload),
    scanPartitions: (payload) => invoke("edl:scan-partitions", payload),
    backupPartitions: (payload) => invoke("edl:backup-partitions", payload),
    inspectPartitionFlash: (payload) => invoke("edl:inspect-partition-flash", payload),
    inspectFlashBuild: (payload) => invoke("edl:inspect-flash-build", payload),
    flashPartition: (payload) => invoke("edl:flash-partition", payload),
    flashBuild: (payload) => invoke("edl:flash-build", payload),
  }),
}));
