import { access } from "node:fs/promises";
import path from "node:path";
import { extractFile, listPackage } from "@electron/asar";

export const REQUIRED_RUNTIME_DEPENDENCY_VERSIONS = Object.freeze({
  "adm-zip": "0.6.0",
  "fast-xml-parser": "5.7.0",
});

export const FORBIDDEN_PACKAGED_BUILD_DEPENDENCIES = Object.freeze([
  "/node_modules/vite/",
  "/node_modules/@vitejs/plugin-react/",
]);

export const REQUIRED_RENDERER_MARKERS = Object.freeze([
  "连接设备前，请先完成使用引导",
  "ls-android-devicehelper.onboarding",
  "我已明确该工具的风险，仍执意使用本工具",
  "投屏首帧已显示",
  "Android 13（API 33）",
  "处理 ADB 离线",
  "ADB 设备离线",
  "正在提交…",
  "SHA-256 自动复核完成",
  "清除全部",
  "任务结果缺少唯一标识",
  "任务类型未记录",
  "关闭到系统托盘",
  "已重新连接并保持选中",
  "lsadh:device-discovery-partial",
  "当前工具目录不可写",
  "仅已授权且在线的 ADB 设备可执行模式切换",
  "仅已授权且在线的 ADB 设备可进入 9008",
  "固定目标设备",
  "安装目标设备已断开或失去授权",
  "原目标设备已断开或失去授权",
  "设备端刚出现同名文件，请重新选择处理方式",
  "本次 9008 任务已结束，禁止继续读写；请手动长按电源键重启设备",
  "当前选择的 9008 设备未绑定此 Firehose 授权，请重新复核",
  "任务发起设备",
  "已清理",
  "上次中断的不完整 9008 备份目录",
  "9008 备份恢复检查已阻断",
  "为保护现有文件，9008 读写入口保持禁用",
  "eMMC 物理区域",
  "已检测到完整分区后缀，槽位选择已禁用",
  "逻辑槽位",
  "复制9008候选JSON",
  "candidate-only",
  "不会自动应用，也不会授予当前设备读写权限",
  "不完整目录未能立即删除，将在下次启动时重试",
  "Programmer 被目标设备拒绝",
  "Programmer 不兼容或无效，本次任务已结束",
  "任务通知结果不能为空",
  "任务结果清理标识不能为空",
]);

export const REQUIRED_TASK_ERROR_MARKERS = Object.freeze([
  "edlChipId: error.facts.edlChipId",
  "output: error?.output",
  "stdout: error?.stdout",
  "stderr: error?.stderr",
  "exitCode: error?.exitCode",
  "timedOut: Boolean(error?.timedOut)",
  "modelCode: error?.modelCode",
  "backupCleanupStatus",
  "工具退出码：",
  "标准输出",
  "错误输出",
  "检测到的 9008 硬件信息（仅用于建立匹配规则，当前任务未获读写授权）",
]);

export const REQUIRED_DESKTOP_MARKERS = Object.freeze([
  "SCRCPY_FIRST_FRAME_TIMEOUT",
  "Texture:",
]);

export const REQUIRED_UBUNTU_TERMINAL_MARKERS = Object.freeze([
  "TERMINAL_LAUNCH_FAILED",
  "openUbuntuTerminal",
]);

export const REQUIRED_ADB_FILE_PUSH_MARKERS = Object.freeze([
  "requireAdbPushSuccess",
  "ADB_PUSH_FAILED",
  "ADB 文件推送未返回明确成功结果",
  "failed to copy",
  "0 files? pushed",
]);

export const REQUIRED_SCRCPY_MULTI_SESSION_CONTROL_MARKERS = Object.freeze([
  "投屏基础控制",
  "结束当前设备投屏",
  "横竖屏切换",
  "进入全屏",
  "scrcpy:control",
  "this.sessions.set(target",
  "rotate-display",
  "toggle-fullscreen",
  "reconfigure(serial, action)",
  "--longpress",
  "KEYCODE_POWER",
  "drainScrcpyOutput(handle.process)",
  "mirrorTaskIds.get(serial)",
  "mirrorTaskIds.has(serial)",
  "任务名额保持占用",
]);

export const REQUIRED_SHUTDOWN_MARKERS = Object.freeze([
  "terminateAllCommands",
  "SIGKILL",
  "registry.shutdown",
  "waitForRuns",
  "pendingTasks",
  "任务清理流程尚未结束",
  "无法安全退出",
  "adbCleanup = await adb.shutdown()",
  "requestSingleInstanceLock",
  "second-instance",
  "revealExistingWindow",
  "type: \"tool-migration\"",
  "存在执行中任务，请等待全部任务结束后再迁移工具目录",
  "registry.coordinator.pauseNewTasks()",
  "工具目录设置回退失败",
  "this.pauseDepth = Math.max(0, this.pauseDepth - 1)",
  "closeAllDesktopNotifications",
  "closeAllNotifications(desktopNotifications)",
  "removeAllListeners?.(\"click\")",
  "showTrackedNotification",
  "通知实例不可显示",
]);

export const REQUIRED_TOOL_MIGRATION_SAFETY_MARKERS = Object.freeze([
  "MIGRATION_UNSAFE_SOURCE_LINK",
  "MIGRATION_UNSAFE_TARGET_LINK",
  "MIGRATION_FILE_CONFLICT",
  "realpath(initial.source)",
  "constants.O_NOFOLLOW",
  "constants.O_EXCL",
  "sameFileIdentity",
  "await rename(temporary, destination)",
]);

export const REQUIRED_QIL_LOGICAL_FLASH_MARKERS = Object.freeze([
  "createLogicalRawFlashPrograms",
  "lsadh-logical-flash-",
  "--flash-build",
  "sparse DONT_CARE chunk",
]);

export const REQUIRED_QIL_BACKUP_VERIFY_MARKERS = Object.freeze([
  "verifyBackupPayloads",
  "inspectPackageSha256Sums",
  "BACKUP_VERIFY_FAILED",
  "backupVerifier",
  "requireUniqueBackupFilenames",
  "BACKUP_FILENAME_CONFLICT",
  "cleanupIncompleteBackups",
  "BACKUP_OWNERSHIP_MARKER",
  "markerFinalDirectory",
  "incomplete-backups.json",
  "requireNonOverlappingSuperBackupSelection",
  "BACKUP_SUPER_DUPLICATE_SELECTION",
  "attachBackupCleanupResult",
  "packageFilenames",
  "rawprogramFiles.map",
  "PACKAGE_CHECKSUM_MISMATCH",
  "PACKAGE_CHECKSUM_ENTRY_MISSING",
  "PACKAGE_CHECKSUM_FILE_MISSING",
  "备份自动校验未完整覆盖全部数据与刷写元数据文件",
  "镜像长度或哈希警告",
]);

export const REQUIRED_QIL_RUNTIME_MARKERS = Object.freeze([
  "lsadh-qil-run-",
  "TMPDIR",
  "maxRetries: 3",
  "return parseQilDevices(`${result.stdout ?? \"\"}\\n${result.stderr ?? \"\"}`);",
  "BUILTIN_PROGRAMMER_INTEGRITY_FAILED",
  "programmer-candidates.json",
  "verifyBuiltInProgrammer",
  "RECOVERY_ASSET_INTEGRITY_FAILED",
  "normalizeQilMemoryType",
  "QIL_MEMORY_TYPE_UNSUPPORTED",
  "withQilHostCompatibility",
  "--zlp-aware-host=false",
  "cleanupQilLogsForPid",
  "snapshotQilLogNames",
  "_PID_${processId}_",
  "model.firehoseMatch?.chipIds",
  "model.firehoseMatch?.edlChipIds",
  "edlChipId: discoveryFacts?.edlChipId ?? discoveryFacts?.chipId ?? null",
  "edl-chip-id+firehose-storage",
  "FIREHOSE_HARDWARE_RULE_MISSING",
  "error.facts = { edlChipId: discoveryFacts?.edlChipId ?? discoveryFacts?.chipId ?? null }",
  "EDL_PROGRAMMER_REJECTED_BY_TARGET",
  "无法在此状态下继续进入 Firehose",
]);

export const REQUIRED_FIXED_RECOVERY_ASSET_MARKERS = Object.freeze([
  "misc_wipedata.img",
  "b49bfca712684e14b0543456b4f6b324c2093f1071f425eb3d38c4ad91359ccb",
]);

export const REQUIRED_QIL_PACKAGE_SESSION_MARKERS = Object.freeze([
  "EDL_PACKAGE_SESSION_TERMINATED",
  "EDL_PACKAGE_PRODUCT_UNKNOWN",
  "EDL_PRODUCT_MISMATCH",
  "EDL_PACKAGE_PARTITION_NAME_EMPTY",
  "EDL_PACKAGE_GEOMETRY_INVALID",
  "刷机包文件指向目录外部",
  "patchFiles",
  "--patch-program=",
  "本次 9008 会话已结束",
]);

export const REQUIRED_WINDOW_CONTROL_MARKERS = Object.freeze([
  "frame: false",
  "window:control",
  "toggle-maximize",
  "performWindowAction",
]);

export const REQUIRED_EDL_ENTRY_GUARD_MARKERS = Object.freeze([
  "EDL_MODEL_REQUIRED",
  "EDL_MODEL_UNSUPPORTED",
  "EDL_ADB_IDENTITY_MISMATCH",
  "authorizeAdbEdlEntry",
]);

export const REQUIRED_RISK_GATE_MARKERS = Object.freeze([
  "RISK_CONFIRMATION_REQUIRED",
  "EDL_THIRD_PARTY_PROGRAMMER_CONFIRMATION_REQUIRED",
  "system:confirm-risk",
  "protectedOperation",
  "riskConfirmation",
]);

export const REQUIRED_APK_LAUNCH_MARKERS = Object.freeze([
  "Launcher Activity 无效",
  "launchMethod",
  '"am", "start", "-W", "--user"',
  '"monkey", "--user"',
  "requireAdbInstallSuccess",
  "ADB_INSTALL_FAILED",
  "APK 安装未返回明确成功结果",
  "requireAdbLaunchSuccess",
  "ADB_AUTO_LAUNCH_FAILED",
  "APK 已安装，但自动启动失败",
]);

export const REQUIRED_ADB_WIRELESS_MARKERS = Object.freeze([
  "requireAdbWirelessSuccess",
  "ADB_WIRELESS_FAILED",
  "successfully paired to",
  "already )?connected to",
]);

export const REQUIRED_ADB_LOG_CLEANUP_MARKERS = Object.freeze([
  "lsadh-adb-run-",
  "detectOwnedServerLog",
  "ownedServerStopped",
  "TMPDIR",
]);

export const REQUIRED_APK_PREVIEW_MARKERS = Object.freeze([
  "resolveApkIcon",
  "adaptive-icon",
  "layer-list",
  "data:image/svg+xml;base64",
  "signatureMatch",
  "selectInstalledApkPath",
]);

export const REQUIRED_FASTBOOT_RECONNECT_MARKERS = Object.freeze([
  "selectRebootCandidate",
  "matchesFastbootRebootTarget",
  "topologyMatches.length === 1",
  'mode === "bootloader"',
  'mode === "fastbootd"',
]);

export const REQUIRED_FASTBOOT_INFO_MARKERS = Object.freeze([
  "parseFastbootGetvar",
  '"getvar", "is-userspace"',
  '"current-slot"',
  'mode: output["is-userspace"]',
  'fastbootd: ["reboot", "fastboot"]',
]);

export const REQUIRED_DISCOVERY_TIMEOUT_MARKERS = Object.freeze([
  'requireBoundedTimeout(options.timeoutMs, 30_000, "ADB 设备发现")',
  'requireBoundedTimeout(options.timeoutMs, 30_000, "Fastboot 设备发现")',
  'requireBoundedTimeout(options.timeoutMs, 60_000, "9008 设备发现")',
  'list: (options = {}) => invoke("fastboot:list", options)',
  'list: (options = {}) => invoke("edl:list", options)',
  "listDevices(payload)",
]);

export const REQUIRED_FASTBOOT_FLASH_PREFLIGHT_MARKERS = Object.freeze([
  "FASTBOOT_PARTITION_NOT_FOUND",
  "partition-size:",
  "FASTBOOT_FLASH_CONFIRMATION_REQUIRED",
  "requireFastbootCommandSuccess",
  "FASTBOOT_COMMAND_FAILED",
  "Fastboot 未返回成功结果",
  "fastboot:inspect-flash",
  "确认高风险 Fastboot 刷写",
]);

export const REQUIRED_WINDOWS_DRIVER_INSTALL_MARKERS = Object.freeze([
  "Expand-Archive -LiteralPath",
  "android_winusb.inf",
  "-Verb RunAs",
  "pnputil.exe",
  "system:install-google-usb-driver",
  "installDriverPackage",
  "LSADH_DRIVER_PACKAGE",
  "msiexec.exe",
  "LSADH_REBOOT_REQUIRED=1",
  "openedArchive",
  "驱动安装仍在进行，无法退出，请等待任务结束",
  "system:usb-driver-diagnostics",
  "Get-CimInstance Win32_PnPEntity -Filter",
  "vendorDriverRequiredCount",
  "当前无驱动",
  "DEVPKEY_Device_LocationPaths",
  "enrichTopologies",
  "windows-pnp-location",
  "withWindowsUsbTopologies",
]);

const PACKAGED_MODULE_EXTENSIONS = Object.freeze(["", ".mjs", ".js", ".cjs", ".json"]);

export function extractRelativeModuleSpecifiers(source) {
  const text = Buffer.isBuffer(source) ? source.toString("utf8") : String(source || "");
  const specifiers = new Set();
  const patterns = [
    /\b(?:import|export)\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      if (match[1]?.startsWith(".")) specifiers.add(match[1]);
    }
  }
  return [...specifiers];
}

function resolvePackagedModule(importer, specifier, availableEntries) {
  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  const candidates = [
    ...PACKAGED_MODULE_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...["index.mjs", "index.js", "index.cjs", "index.json"].map((name) => path.posix.join(base, name)),
  ];
  return candidates.find((candidate) => availableEntries.has(candidate)) ?? null;
}

export function verifyMainProcessModuleClosure(archive, archiveEntries) {
  const entryMap = new Map(archiveEntries.map(({ archiveEntry, normalizedEntry }) => [normalizedEntry.replace(/^\//, ""), archiveEntry]));
  const availableEntries = new Set(entryMap.keys());
  const queue = [...availableEntries].filter((entry) => /^desktop\/.*\.(?:mjs|js|cjs)$/.test(entry));
  const visited = new Set();
  const edges = [];
  const missing = [];

  while (queue.length > 0) {
    const importer = queue.shift();
    if (visited.has(importer)) continue;
    visited.add(importer);
    const archiveEntry = entryMap.get(importer);
    const content = extractFile(archive, archiveEntry.replace(/^[\\/]/, ""));
    for (const specifier of extractRelativeModuleSpecifiers(content)) {
      const target = resolvePackagedModule(importer, specifier, availableEntries);
      if (!target) {
        missing.push(`${importer} -> ${specifier}`);
        continue;
      }
      edges.push({ importer: `/${importer}`, specifier, target: `/${target}` });
      if (/\.(?:mjs|js|cjs)$/.test(target) && !visited.has(target)) queue.push(target);
    }
  }

  if (missing.length > 0) throw new Error(`应用包存在无法解析的主进程相对模块：${missing.join("；")}`);
  return {
    entries: [...visited].sort().map((entry) => `/${entry}`),
    edges,
  };
}

export async function verifyRendererAsar(asarPath, {
  markers = REQUIRED_RENDERER_MARKERS,
  taskErrorMarkers = REQUIRED_TASK_ERROR_MARKERS,
  desktopMarkers = REQUIRED_DESKTOP_MARKERS,
  ubuntuTerminalMarkers = REQUIRED_UBUNTU_TERMINAL_MARKERS,
  scrcpyMultiSessionControlMarkers = REQUIRED_SCRCPY_MULTI_SESSION_CONTROL_MARKERS,
  shutdownMarkers = REQUIRED_SHUTDOWN_MARKERS,
  toolMigrationSafetyMarkers = REQUIRED_TOOL_MIGRATION_SAFETY_MARKERS,
  logicalFlashMarkers = REQUIRED_QIL_LOGICAL_FLASH_MARKERS,
  backupVerifyMarkers = REQUIRED_QIL_BACKUP_VERIFY_MARKERS,
  qilRuntimeMarkers = REQUIRED_QIL_RUNTIME_MARKERS,
  fixedRecoveryAssetMarkers = REQUIRED_FIXED_RECOVERY_ASSET_MARKERS,
  qilPackageSessionMarkers = REQUIRED_QIL_PACKAGE_SESSION_MARKERS,
  windowControlMarkers = REQUIRED_WINDOW_CONTROL_MARKERS,
  edlEntryGuardMarkers = REQUIRED_EDL_ENTRY_GUARD_MARKERS,
  riskGateMarkers = REQUIRED_RISK_GATE_MARKERS,
  apkLaunchMarkers = REQUIRED_APK_LAUNCH_MARKERS,
  adbWirelessMarkers = REQUIRED_ADB_WIRELESS_MARKERS,
  adbFilePushMarkers = REQUIRED_ADB_FILE_PUSH_MARKERS,
  adbLogCleanupMarkers = REQUIRED_ADB_LOG_CLEANUP_MARKERS,
  apkPreviewMarkers = REQUIRED_APK_PREVIEW_MARKERS,
  fastbootReconnectMarkers = REQUIRED_FASTBOOT_RECONNECT_MARKERS,
  fastbootInfoMarkers = REQUIRED_FASTBOOT_INFO_MARKERS,
  discoveryTimeoutMarkers = REQUIRED_DISCOVERY_TIMEOUT_MARKERS,
  fastbootFlashPreflightMarkers = REQUIRED_FASTBOOT_FLASH_PREFLIGHT_MARKERS,
  windowsDriverInstallMarkers = REQUIRED_WINDOWS_DRIVER_INSTALL_MARKERS,
} = {}) {
  const archive = path.resolve(asarPath);
  await access(archive);
  const archiveEntries = listPackage(archive).map((archiveEntry) => ({
    archiveEntry,
    normalizedEntry: archiveEntry.replaceAll("\\", "/"),
  }));
  const mainProcessModules = verifyMainProcessModuleClosure(archive, archiveEntries);
  const rendererArchiveEntries = archiveEntries
    .filter(({ normalizedEntry }) => /^\/dist\/client\/assets\/index-.*\.js$/.test(normalizedEntry));
  const rendererEntries = rendererArchiveEntries.map(({ normalizedEntry }) => normalizedEntry);
  if (rendererEntries.length === 0) throw new Error(`应用包中未找到渲染器 JavaScript：${archive}`);
  const bundles = rendererArchiveEntries.map(({ archiveEntry }) => extractFile(archive, archiveEntry.replace(/^[\\/]/, "")));
  const missing = markers.filter((marker) => !bundles.some((bundle) => bundle.includes(Buffer.from(marker))));
  if (missing.length > 0) throw new Error(`应用包缺少必要功能标记：${missing.join("；")}`);
  const ipcEntry = "desktop/ipc.mjs";
  const ipcArchiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${ipcEntry}`)?.archiveEntry;
  if (!ipcArchiveEntry) throw new Error(`应用包中未找到进程通信模块：${archive}`);
  const ipcSource = extractFile(archive, ipcArchiveEntry.replace(/^[\\/]/, ""));
  const missingTaskErrors = taskErrorMarkers.filter((marker) => !ipcSource.includes(Buffer.from(marker)) && !bundles.some((bundle) => bundle.includes(Buffer.from(marker))));
  if (missingTaskErrors.length > 0) throw new Error(`应用包缺少完整任务错误详情：${missingTaskErrors.join("；")}`);
  const scrcpyEntry = "desktop/core/scrcpy-service.mjs";
  const scrcpyArchiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${scrcpyEntry}`)?.archiveEntry;
  if (!scrcpyArchiveEntry) throw new Error(`应用包中未找到投屏服务：${archive}`);
  const scrcpyService = extractFile(archive, scrcpyArchiveEntry.replace(/^[\\/]/, ""));
  const missingDesktop = desktopMarkers.filter((marker) => !scrcpyService.includes(Buffer.from(marker)));
  if (missingDesktop.length > 0) throw new Error(`应用包缺少投屏首帧门禁：${missingDesktop.join("；")}`);
  const ubuntuTerminalEntries = ["desktop/ipc.mjs", "desktop/core/linux-terminal.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到 Ubuntu 终端启动模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingUbuntuTerminal = ubuntuTerminalMarkers.filter((marker) => !ubuntuTerminalEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingUbuntuTerminal.length > 0) throw new Error(`应用包缺少 Ubuntu 终端真实启动校验：${missingUbuntuTerminal.join("；")}`);
  const scrcpyControlEntries = ["desktop/core/scrcpy-service.mjs", "desktop/ipc.mjs", "desktop/preload.cjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到多设备投屏控制模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingScrcpyControls = scrcpyMultiSessionControlMarkers.filter((marker) => !bundles.some((bundle) => bundle.includes(Buffer.from(marker))) && !scrcpyControlEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingScrcpyControls.length > 0) throw new Error(`应用包缺少多设备投屏与基础控制：${missingScrcpyControls.join("；")}`);
  const shutdownEntries = ["desktop/core/command-runner.mjs", "desktop/core/task-coordinator.mjs", "desktop/core/service-registry.mjs", "desktop/core/notification-lifecycle.mjs", "desktop/ipc.mjs", "desktop/main.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到退出监管模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingShutdown = shutdownMarkers.filter((marker) => !shutdownEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingShutdown.length > 0) throw new Error(`应用包缺少强制退出监管：${missingShutdown.join("；")}`);
  const toolMigrationSafetyEntry = "desktop/core/tool-migration-service.mjs";
  const toolMigrationSafetyArchiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${toolMigrationSafetyEntry}`)?.archiveEntry;
  if (!toolMigrationSafetyArchiveEntry) throw new Error(`应用包中未找到工具目录迁移服务：${archive}`);
  const toolMigrationSafetyService = extractFile(archive, toolMigrationSafetyArchiveEntry.replace(/^[\\/]/, ""));
  const missingToolMigrationSafety = toolMigrationSafetyMarkers.filter((marker) => !toolMigrationSafetyService.includes(Buffer.from(marker)));
  if (missingToolMigrationSafety.length > 0) throw new Error(`应用包缺少工具目录迁移安全门禁：${missingToolMigrationSafety.join("；")}`);
  const windowControlEntries = ["desktop/main.mjs", "desktop/ipc.mjs", "desktop/preload.cjs", "desktop/core/window-control.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到窗口控制模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingWindowControls = windowControlMarkers.filter((marker) => !windowControlEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingWindowControls.length > 0) throw new Error(`应用包缺少自绘窗口控制：${missingWindowControls.join("；")}`);
  const edlEntryGuardEntries = ["desktop/ipc.mjs", "desktop/preload.cjs", "desktop/core/edl-entry-policy.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到 ADB→9008 门禁模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingEdlEntryGuard = edlEntryGuardMarkers.filter((marker) => !edlEntryGuardEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingEdlEntryGuard.length > 0) throw new Error(`应用包缺少 ADB→9008 支持机型门禁：${missingEdlEntryGuard.join("；")}`);
  const riskGateEntries = ["desktop/ipc.mjs", "desktop/preload.cjs", "desktop/core/risk-consent-policy.mjs", "desktop/core/qil-service.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到后台风险确认门禁：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingRiskGate = riskGateMarkers.filter((marker) => !riskGateEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingRiskGate.length > 0) throw new Error(`应用包缺少后台风险确认门禁：${missingRiskGate.join("；")}`);
  const apkServiceEntry = "desktop/core/adb-service.mjs";
  const apkServiceArchiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${apkServiceEntry}`)?.archiveEntry;
  if (!apkServiceArchiveEntry) throw new Error(`应用包中未找到 APK 安装服务：${archive}`);
  const apkService = extractFile(archive, apkServiceArchiveEntry.replace(/^[\\/]/, ""));
  const missingApkLaunch = apkLaunchMarkers.filter((marker) => !apkService.includes(Buffer.from(marker)));
  if (missingApkLaunch.length > 0) throw new Error(`应用包缺少指定用户空间 APK 自动启动：${missingApkLaunch.join("；")}`);
  const missingAdbWireless = adbWirelessMarkers.filter((marker) => !apkService.includes(Buffer.from(marker)));
  if (missingAdbWireless.length > 0) throw new Error(`应用包缺少无线 ADB 结果校验：${missingAdbWireless.join("；")}`);
  const missingAdbFilePush = adbFilePushMarkers.filter((marker) => !apkService.includes(Buffer.from(marker)));
  if (missingAdbFilePush.length > 0) throw new Error(`应用包缺少 ADB 文件推送结果校验：${missingAdbFilePush.join("；")}`);
  const missingAdbLogCleanup = adbLogCleanupMarkers.filter((marker) => !apkService.includes(Buffer.from(marker)));
  if (missingAdbLogCleanup.length > 0) throw new Error(`应用包缺少自有 ADB Server 日志隔离与清理：${missingAdbLogCleanup.join("；")}`);
  const apkPreviewEntries = ["desktop/core/apk-service.mjs", "desktop/core/apk-icon.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到 APK 信息预览模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingApkPreview = apkPreviewMarkers.filter((marker) => !apkPreviewEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingApkPreview.length > 0) throw new Error(`应用包缺少 APK 自适应图标或版本签名比较：${missingApkPreview.join("；")}`);
  const apkPreviewDependencyPaths = [
    "/node_modules/app-info-parser/dist/app-info-parser.min.js",
    "/node_modules/app-info-parser/src/xml-parser/binary.js",
  ];
  const packagedEntryNames = new Set(archiveEntries.map(({ normalizedEntry }) => normalizedEntry));
  const packagedBuildDependencies = FORBIDDEN_PACKAGED_BUILD_DEPENDENCIES.filter((prefix) =>
    archiveEntries.some(({ normalizedEntry }) => normalizedEntry.startsWith(prefix)),
  );
  if (packagedBuildDependencies.length > 0) {
    throw new Error(`应用包错误包含仅用于构建的依赖：${packagedBuildDependencies.join("；")}`);
  }
  const runtimeDependencyVersions = Object.fromEntries(Object.entries(REQUIRED_RUNTIME_DEPENDENCY_VERSIONS).map(([dependency, expectedVersion]) => {
    const manifestPath = `/node_modules/${dependency}/package.json`;
    const manifestEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === manifestPath)?.archiveEntry;
    if (!manifestEntry) throw new Error(`应用包缺少运行时依赖清单：${manifestPath}`);
    let manifest;
    try {
      manifest = JSON.parse(extractFile(archive, manifestEntry.replace(/^[\\/]/, "")).toString("utf8"));
    } catch (error) {
      throw new Error(`应用包运行时依赖清单无法解析：${manifestPath}；${error.message}`);
    }
    if (manifest.version !== expectedVersion) {
      throw new Error(`应用包运行时依赖版本不符合安全基线：${dependency} 期望 ${expectedVersion}，实际 ${manifest.version ?? "未知"}`);
    }
    return [dependency, manifest.version];
  }));
  const missingApkPreviewDependencies = apkPreviewDependencyPaths.filter((entry) => !packagedEntryNames.has(entry));
  if (missingApkPreviewDependencies.length > 0) {
    throw new Error(`应用包缺少 APK 二进制 XML 图标解析依赖：${missingApkPreviewDependencies.join("；")}`);
  }
  const fastbootReconnectEntry = "desktop/core/reboot-detection.mjs";
  const fastbootReconnectArchiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${fastbootReconnectEntry}`)?.archiveEntry;
  if (!fastbootReconnectArchiveEntry) throw new Error(`应用包中未找到 Fastboot 重连判定模块：${archive}`);
  const fastbootReconnect = extractFile(archive, fastbootReconnectArchiveEntry.replace(/^[\\/]/, ""));
  const missingFastbootReconnect = fastbootReconnectMarkers.filter((marker) => !fastbootReconnect.includes(Buffer.from(marker)));
  if (missingFastbootReconnect.length > 0) throw new Error(`应用包缺少 Fastboot 目标模式重连判定：${missingFastbootReconnect.join("；")}`);
  const fastbootInfoEntries = ["desktop/core/parsers.mjs", "desktop/core/fastboot-service.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到 Fastboot 信息解析模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingFastbootInfo = fastbootInfoMarkers.filter((marker) => !fastbootInfoEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingFastbootInfo.length > 0) throw new Error(`应用包缺少 Fastboot/Fastbootd 信息解析或重启目标：${missingFastbootInfo.join("；")}`);
  const discoveryTimeoutEntries = ["desktop/core/adb-service.mjs", "desktop/core/fastboot-service.mjs", "desktop/core/qil-service.mjs", "desktop/ipc.mjs", "desktop/preload.cjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到模式检测超时模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingDiscoveryTimeout = discoveryTimeoutMarkers.filter((marker) => !discoveryTimeoutEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingDiscoveryTimeout.length > 0) throw new Error(`应用包缺少端到端模式检测超时：${missingDiscoveryTimeout.join("；")}`);
  const fastbootFlashPreflightEntries = ["desktop/core/fastboot-service.mjs", "desktop/ipc.mjs", "desktop/preload.cjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到 Fastboot 刷写预检模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingFastbootFlashPreflight = fastbootFlashPreflightMarkers.filter((marker) => !bundles.some((bundle) => bundle.includes(Buffer.from(marker))) && !fastbootFlashPreflightEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingFastbootFlashPreflight.length > 0) throw new Error(`应用包缺少 Fastboot 目标分区与容量预检：${missingFastbootFlashPreflight.join("；")}`);
  const windowsDriverInstallEntries = ["desktop/main.mjs", "desktop/ipc.mjs", "desktop/preload.cjs", "desktop/core/windows-driver-service.mjs", "desktop/core/windows-usb-diagnostics.mjs", "desktop/core/quit-policy.mjs"].map((entry) => {
    const archiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${entry}`)?.archiveEntry;
    if (!archiveEntry) throw new Error(`应用包中未找到 Windows 驱动安装模块：${entry}`);
    return { entry, content: extractFile(archive, archiveEntry.replace(/^[\\/]/, "")) };
  });
  const missingWindowsDriverInstall = windowsDriverInstallMarkers.filter((marker) => !bundles.some((bundle) => bundle.includes(Buffer.from(marker))) && !windowsDriverInstallEntries.some(({ content }) => content.includes(Buffer.from(marker))));
  if (missingWindowsDriverInstall.length > 0) throw new Error(`应用包缺少 Windows 驱动提权安装与退出保护：${missingWindowsDriverInstall.join("；")}`);
  const logicalFlashEntry = "desktop/core/qil-service.mjs";
  const logicalFlashArchiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === `/${logicalFlashEntry}`)?.archiveEntry;
  if (!logicalFlashArchiveEntry) throw new Error(`应用包中未找到 QIL 分区写入服务：${archive}`);
  const logicalFlashService = extractFile(archive, logicalFlashArchiveEntry.replace(/^[\\/]/, ""));
  const missingLogicalFlash = logicalFlashMarkers.filter((marker) => !logicalFlashService.includes(Buffer.from(marker)));
  if (missingLogicalFlash.length > 0) throw new Error(`应用包缺少 dynamic super 逻辑分区写入能力：${missingLogicalFlash.join("；")}`);
  const missingBackupVerify = backupVerifyMarkers.filter((marker) => !logicalFlashService.includes(Buffer.from(marker)));
  if (missingBackupVerify.length > 0) throw new Error(`应用包缺少 9008 备份完成后自动校验：${missingBackupVerify.join("；")}`);
  const missingQilRuntime = qilRuntimeMarkers.filter((marker) => !logicalFlashService.includes(Buffer.from(marker)));
  if (missingQilRuntime.length > 0) throw new Error(`应用包缺少 QIL 临时工作区隔离与清理：${missingQilRuntime.join("；")}`);
  const programmerIntegrityEntry = "/desktop/config/programmer-candidates.json";
  if (!packagedEntryNames.has(programmerIntegrityEntry)) throw new Error(`应用包缺少内置 Programmer 完整性清单：${programmerIntegrityEntry}`);
  const fixedRecoveryAssetEntry = "/shared/fixed-assets.js";
  const fixedRecoveryAssetArchiveEntry = archiveEntries.find(({ normalizedEntry }) => normalizedEntry === fixedRecoveryAssetEntry)?.archiveEntry;
  if (!fixedRecoveryAssetArchiveEntry) throw new Error(`应用包缺少固定 Recovery 资产清单：${fixedRecoveryAssetEntry}`);
  const fixedRecoveryAssetSource = extractFile(archive, fixedRecoveryAssetArchiveEntry.replace(/^[\\/]/, ""));
  const missingFixedRecoveryAssets = fixedRecoveryAssetMarkers.filter((marker) => !fixedRecoveryAssetSource.includes(Buffer.from(marker)));
  if (missingFixedRecoveryAssets.length > 0) throw new Error(`应用包固定 Recovery 资产清单不完整：${missingFixedRecoveryAssets.join("；")}`);
  const missingQilPackageSession = qilPackageSessionMarkers.filter((marker) => !logicalFlashService.includes(Buffer.from(marker)) && !bundles.some((bundle) => bundle.includes(Buffer.from(marker))));
  if (missingQilPackageSession.length > 0) throw new Error(`应用包缺少 9008 整包产品匹配失败后的会话销毁：${missingQilPackageSession.join("；")}`);
  return {
    archive,
    mainProcessModuleEntries: mainProcessModules.entries,
    mainProcessModuleEdges: mainProcessModules.edges,
    rendererEntries,
    markers: [...markers],
    taskErrorEntries: [`/${ipcEntry}`, ...rendererEntries],
    taskErrorMarkers: [...taskErrorMarkers],
    desktopEntry: `/${scrcpyEntry}`,
    desktopMarkers: [...desktopMarkers],
    ubuntuTerminalEntries: ubuntuTerminalEntries.map(({ entry }) => `/${entry}`),
    ubuntuTerminalMarkers: [...ubuntuTerminalMarkers],
    scrcpyControlEntries: scrcpyControlEntries.map(({ entry }) => `/${entry}`),
    scrcpyMultiSessionControlMarkers: [...scrcpyMultiSessionControlMarkers],
    shutdownEntries: shutdownEntries.map(({ entry }) => `/${entry}`),
    shutdownMarkers: [...shutdownMarkers],
    toolMigrationSafetyEntry: `/${toolMigrationSafetyEntry}`,
    toolMigrationSafetyMarkers: [...toolMigrationSafetyMarkers],
    windowControlEntries: windowControlEntries.map(({ entry }) => `/${entry}`),
    windowControlMarkers: [...windowControlMarkers],
    edlEntryGuardEntries: edlEntryGuardEntries.map(({ entry }) => `/${entry}`),
    edlEntryGuardMarkers: [...edlEntryGuardMarkers],
    riskGateEntries: riskGateEntries.map(({ entry }) => `/${entry}`),
    riskGateMarkers: [...riskGateMarkers],
    apkServiceEntry: `/${apkServiceEntry}`,
    apkLaunchMarkers: [...apkLaunchMarkers],
    adbWirelessMarkers: [...adbWirelessMarkers],
    adbFilePushMarkers: [...adbFilePushMarkers],
    adbLogCleanupMarkers: [...adbLogCleanupMarkers],
    apkPreviewEntries: apkPreviewEntries.map(({ entry }) => `/${entry}`),
    apkPreviewDependencyEntries: apkPreviewDependencyPaths,
    runtimeDependencyVersions,
    forbiddenPackagedBuildDependencies: [...FORBIDDEN_PACKAGED_BUILD_DEPENDENCIES],
    apkPreviewMarkers: [...apkPreviewMarkers],
    fastbootReconnectEntry: `/${fastbootReconnectEntry}`,
    fastbootReconnectMarkers: [...fastbootReconnectMarkers],
    fastbootInfoEntries: fastbootInfoEntries.map(({ entry }) => `/${entry}`),
    fastbootInfoMarkers: [...fastbootInfoMarkers],
    discoveryTimeoutEntries: discoveryTimeoutEntries.map(({ entry }) => `/${entry}`),
    discoveryTimeoutMarkers: [...discoveryTimeoutMarkers],
    fastbootFlashPreflightEntries: fastbootFlashPreflightEntries.map(({ entry }) => `/${entry}`),
    fastbootFlashPreflightMarkers: [...fastbootFlashPreflightMarkers],
    windowsDriverInstallEntries: windowsDriverInstallEntries.map(({ entry }) => `/${entry}`),
    windowsDriverInstallMarkers: [...windowsDriverInstallMarkers],
    logicalFlashEntry: `/${logicalFlashEntry}`,
    logicalFlashMarkers: [...logicalFlashMarkers],
    backupVerifyMarkers: [...backupVerifyMarkers],
    qilRuntimeMarkers: [...qilRuntimeMarkers],
    programmerIntegrityEntry,
    fixedRecoveryAssetEntry,
    fixedRecoveryAssetMarkers: [...fixedRecoveryAssetMarkers],
    qilPackageSessionMarkers: [...qilPackageSessionMarkers],
  };
}
