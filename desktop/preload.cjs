const { contextBridge, ipcRenderer, webUtils } = require("electron");

async function invoke(channel, payload) {
  const response = await ipcRenderer.invoke(channel, payload);
  if (response?.ok) return response.data;
  // contextBridge drops custom fields on Error instances. Keep IPC failures as
  // plain data so callers receive diagnostics and session/cancellation status.
  throw { ...response?.error, message: response?.error?.message || "操作失败" };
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
    openDriverPath: (driverPath) => invoke("system:open-driver-path", { driverPath }),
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
  tasks: Object.freeze({ list: () => invoke("tasks:list"), cancel: (id) => invoke("tasks:cancel", { id }) }),
  association: Object.freeze({
    begin: (payload) => invoke("association:begin", payload),
    resolve: (payload) => invoke("association:resolve", payload),
    cancel: (token) => invoke("association:cancel", { token }),
  }),
  adb: Object.freeze({
    list: (options = {}) => invoke("adb:list", options),
    info: (serial) => invoke("adb:info", { serial }),
    resources: (serial) => invoke("adb:resources", { serial }),
    screenshot: (payload) => invoke("adb:screenshot", payload),
    users: (serial) => invoke("adb:users", { serial }),
    pair: (payload) => invoke("adb:pair", payload),
    connect: (payload) => invoke("adb:connect", payload),
    disconnect: (payload) => invoke("adb:disconnect", payload),
    planDownloadPush: (payload) => invoke("adb:plan-download-push", payload),
    pushDownload: (payload) => invoke("adb:push-download", payload),
    install: (payload) => invoke("adb:install", payload),
    reboot: (serial, target, options = {}) => invoke("adb:reboot", { serial, target, ...options }),
    restartServer: (confirmed) => invoke("adb:restart-server", { confirmed }),
    utility: (payload) => invoke("adb:utility", payload),
  }),
  apk: Object.freeze({
    inspect: (payload) => invoke("apk:inspect", payload),
  }),
  files: Object.freeze({
    act: (payload) => invoke("files:act", payload),
    list: (payload) => invoke("files:list", payload),
    mkdir: (payload) => invoke("files:mkdir", payload),
    remove: (payload) => invoke("files:remove", payload),
    push: (payload) => invoke("files:push", payload),
    pull: (payload) => invoke("files:pull", payload),
  }),
  partitions: Object.freeze({
    scan: (payload) => invoke("partitions:scan", payload),
    inspectBackup: (payload) => invoke("partitions:inspect-backup", payload),
    backup: (payload) => invoke("partitions:backup", payload),
    release: (payload) => invoke("partitions:release", payload),
    inspectWrite: (payload) => invoke("partitions:inspect-write", payload),
    write: (payload) => invoke("partitions:write", payload),
    releaseWrite: (payload) => invoke("partitions:release-write", payload),
  }),
  recovery: Object.freeze({
    pushZip: (payload) => invoke("recovery:push-zip", payload),
  }),
  gpt: Object.freeze({
    scan: (payload) => invoke("gpt:scan", payload),
    backup: (payload) => invoke("gpt:backup", payload),
    release: (payload) => invoke("gpt:release", payload),
  }),
  sparseImage: Object.freeze({
    inspect: (payload) => invoke("sparse-image:inspect", payload),
    expand: (payload) => invoke("sparse-image:expand", payload),
    release: (payload) => invoke("sparse-image:release", payload),
  }),
  superImage: Object.freeze({
    inspect: (payload) => invoke("super-image:inspect", payload),
    extract: (payload) => invoke("super-image:extract", payload),
    prepareBuild: (payload) => invoke("super-image:prepare-build", payload),
    build: (payload) => invoke("super-image:build", payload),
    preparePostprocess: (payload) => invoke("super-image:prepare-postprocess", payload),
    executePostprocess: (payload) => invoke("super-image:execute-postprocess", payload),
    release: (payload) => invoke("super-image:release", payload),
  }),
  apps: Object.freeze({
    export: (payload) => invoke("apps:export", payload),
    list: (payload) => invoke("apps:list", payload),
    detail: (payload) => invoke("apps:detail", payload),
    act: (payload) => invoke("apps:act", payload),
  }),
  modules: Object.freeze({
    check: (payload) => invoke("modules:check", payload),
    list: (payload) => invoke("modules:list", payload),
    inspect: (payload) => invoke("modules:inspect", payload),
    act: (payload) => invoke("modules:act", payload),
    install: (payload) => invoke("modules:install", payload),
    openManager: (payload) => invoke("modules:open-manager", payload),
  }),
  payload: Object.freeze({
    prepare: (payload) => invoke("payload:prepare", payload),
    extract: (payload) => invoke("payload:extract", payload),
    status: (requestId) => invoke("payload:status", { requestId }),
    cancel: (requestId) => invoke("payload:cancel", { requestId }),
    release: (token) => invoke("payload:release", { token }),
  }),
  ocdt: Object.freeze({
    analyze: (payload) => invoke("ocdt:analyze", payload),
    generate: (payload) => invoke("ocdt:generate", payload),
    clone: (payload) => invoke("ocdt:clone", payload),
  }),
  fastboot: Object.freeze({
    list: (options = {}) => invoke("fastboot:list", options),
    info: (serial, options = {}) => invoke("fastboot:info", { serial, ...options }),
    partitions: (serial) => invoke("fastboot:partitions", { serial }),
    diagnostics: (serial) => invoke("fastboot:diagnostics", { serial }),
    action: (payload) => invoke("fastboot:action", payload),
    inspectFlash: (payload) => invoke("fastboot:inspect-flash", payload),
    flash: (payload) => invoke("fastboot:flash", payload),
    reboot: (serial, target) => invoke("fastboot:reboot", { serial, target }),
  }),
  fastbootPlan: Object.freeze({
    prepare: (payload) => invoke("fastboot-plan:prepare", payload),
    inspect: (payload) => invoke("fastboot-plan:inspect", payload),
    execute: (payload) => invoke("fastboot-plan:execute", payload),
    exportScript: (payload) => invoke("fastboot-plan:export-script", payload),
    release: (payload) => invoke("fastboot-plan:release", payload),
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
