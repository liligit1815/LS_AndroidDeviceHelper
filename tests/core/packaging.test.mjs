import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resourceTest } from "../helpers/resource-test.mjs";
import { defaultToolRoot, resolveToolPath } from "../../desktop/core/tool-resolver.mjs";
import beforePack from "../../scripts/prepare-windows-drivers.mjs";
import { Arch } from "builder-util";
import { WINDOWS_REQUIRED_PATHS } from "../../scripts/verify-windows-release.mjs";
import { verifyFixedRecoveryAssets, verifyProgrammerAssets } from "../../scripts/verify-fixed-assets.mjs";
import { assertRegularZipEntry, resolveSafeZipEntry } from "../../scripts/safe-extract-zip.mjs";
import { extractRelativeModuleSpecifiers, FORBIDDEN_PACKAGED_BUILD_DEPENDENCIES, REQUIRED_ADB_FILE_PUSH_MARKERS, REQUIRED_ADB_WIRELESS_MARKERS, REQUIRED_APK_LAUNCH_MARKERS, REQUIRED_APK_PREVIEW_MARKERS, REQUIRED_DESKTOP_MARKERS, REQUIRED_DISCOVERY_TIMEOUT_MARKERS, REQUIRED_EDL_ENTRY_GUARD_MARKERS, REQUIRED_FASTBOOT_FLASH_PREFLIGHT_MARKERS, REQUIRED_FASTBOOT_INFO_MARKERS, REQUIRED_FASTBOOT_RECONNECT_MARKERS, REQUIRED_FIXED_RECOVERY_ASSET_MARKERS, REQUIRED_QIL_BACKUP_VERIFY_MARKERS, REQUIRED_QIL_LOGICAL_FLASH_MARKERS, REQUIRED_QIL_PACKAGE_SESSION_MARKERS, REQUIRED_QIL_RUNTIME_MARKERS, REQUIRED_RENDERER_MARKERS, REQUIRED_RISK_GATE_MARKERS, REQUIRED_RUNTIME_DEPENDENCY_VERSIONS, REQUIRED_SCRCPY_MULTI_SESSION_CONTROL_MARKERS, REQUIRED_SHUTDOWN_MARKERS, REQUIRED_TASK_ERROR_MARKERS, REQUIRED_TOOL_MIGRATION_SAFETY_MARKERS, REQUIRED_WINDOWS_DRIVER_INSTALL_MARKERS, REQUIRED_WINDOW_CONTROL_MARKERS, verifyArchivedFileIntegrity, verifyRendererAsar } from "../../scripts/verify-renderer-asar.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(testDirectory, "../..");

test("retired platform code and tool resources are absent from the project", async () => {
  for (const retired of [
    "desktop/core/linux-terminal.mjs", "scripts/package-linux-deb.mjs",
    "scripts/linux-elf-compat.mjs", "scripts/smoke-ubuntu-release.mjs",
    "tool/linux-x64", "tool/drivers/linux", "tool/licenses/ubuntu22.04",
    "third_party/qil-linux-x64-v1.2.4", "release/linux-unpacked",
  ]) {
    await assert.rejects(access(path.join(projectDirectory, retired)), { code: "ENOENT" }, retired);
  }
});

test("unsupported packaging and tool targets fail before resource preparation", async () => {
  for (const [electronPlatformName, arch] of [["linux", Arch.x64], ["darwin", Arch.x64], ["win32", Arch.arm64], ["win32", Arch.ia32]]) {
    await assert.rejects(beforePack({ electronPlatformName, arch }), /仅支持打包 Windows 11 x64/);
  }
  assert.throws(() => resolveToolPath("qil", { platform: "linux", arch: "x64" }), /仅支持 Windows 11 x64/);
  assert.throws(() => resolveToolPath("adb", { platform: "win32", arch: "arm64" }), /仅支持 Windows 11 x64/);
});

test("desktop packaging targets Windows NSIS on x64 only", async () => {
  const packageJson = JSON.parse(await readFile(path.join(projectDirectory, "package.json"), "utf8"));
  assert.equal(packageJson.build.productName, "AndroidDrviceHelper");
  assert.equal(packageJson.build.win.icon, "public/assets/ls-logo.png");
  assert.equal(packageJson.build.win.target[0].target, "nsis");
  assert.deepEqual(packageJson.build.win.target[0].arch, ["x64"]);
  assert.equal(packageJson.build.nsis.include, "build/installer.nsh");
  assert.match(packageJson.scripts["dist:win"], /--win nsis --x64/);
  assert.match(packageJson.scripts["dist:win"], /verify:win-package/);
  assert.ok(packageJson.build.files.includes("shared/**/*"));
  assert.equal(packageJson.build.linux, undefined);
  assert.equal(packageJson.build.deb, undefined);
  assert.equal(Object.keys(packageJson.scripts).some(key => /linux|ubuntu/.test(key)), false);
});

test("production dependency boundary pins patched parsers and excludes build tooling", async () => {
  const packageJson = JSON.parse(await readFile(path.join(projectDirectory, "package.json"), "utf8"));
  assert.equal(packageJson.dependencies["fast-xml-parser"], REQUIRED_RUNTIME_DEPENDENCY_VERSIONS["fast-xml-parser"]);
  assert.equal(packageJson.overrides["adm-zip"], REQUIRED_RUNTIME_DEPENDENCY_VERSIONS["adm-zip"]);
  for (const dependency of ["vite", "@vitejs/plugin-react"]) {
    assert.equal(packageJson.dependencies[dependency], undefined, dependency);
    assert.ok(packageJson.devDependencies[dependency], dependency);
  }
  assert.equal(packageJson.devDependencies["7zip-bin"], "5.2.0");
  const installedAdmZip = JSON.parse(await readFile(path.join(projectDirectory, "node_modules/adm-zip/package.json"), "utf8"));
  assert.equal(installedAdmZip.version, REQUIRED_RUNTIME_DEPENDENCY_VERSIONS["adm-zip"]);
});

test("tool ZIP extraction rejects traversal, links and case-insensitive collisions", () => {
  const root = path.join(projectDirectory, "temporary-tool-extraction");
  assert.equal(resolveSafeZipEntry(root, "platform-tools/adb").target, path.join(root, "platform-tools", "adb"));
  assert.equal(resolveSafeZipEntry(root, "Tool/ADB.exe").collisionKey, resolveSafeZipEntry(root, "tool/adb.exe").collisionKey);
  for (const entry of ["../escape", "/absolute", "C:/absolute", "folder\\escape", "folder/../escape"]) {
    assert.throws(() => resolveSafeZipEntry(root, entry));
  }
  assert.throws(() => assertRegularZipEntry({ fileName: "link", externalFileAttributes: 0o120777 << 16 }));
});

test("packaged main-process dependency parsing covers static, dynamic and CommonJS relative imports", () => {
  assert.deepEqual(extractRelativeModuleSpecifiers(`
    import value from "./static.mjs";
    export { other } from "../shared/other.js";
    const lazy = import("./lazy.js");
    const preload = require("./preload.cjs");
    import path from "node:path";
  `).sort(), ["../shared/other.js", "./lazy.js", "./preload.cjs", "./static.mjs"]);
});

test("Windows release verifier covers tools, recovery, Programmer and licenses", () => {
  for (const required of [
    "tool/win32-x64/platform-tools/adb.exe",
    "tool/win32-x64/platform-tools/fastboot.exe",
    "tool/win32-x64/qil/qil.exe",
    "tool/win32-x64/scrcpy/scrcpy.exe",
    "tool/programmers/NX809J/devprg/prog_firehose_ddr.elf",
    "tool/recovery/misc_wipedata.img",
    "tool/win32-x64/qil/LICENSE.txt",
  ]) assert.ok(WINDOWS_REQUIRED_PATHS.includes(required), required);
});

resourceTest("Windows unpacked release contains all 35 verified Programmer artifacts and the fixed Recovery asset", { resources: [path.join(projectDirectory, "release/win-unpacked")] }, async () => {
  const candidates = path.join(projectDirectory, "desktop/config/programmer-candidates.json");
  for (const platformDirectory of ["win-unpacked"]) {
    const applicationRoot = path.join(projectDirectory, "release", platformDirectory);
    const programmers = await verifyProgrammerAssets(applicationRoot, candidates);
    assert.equal(programmers.modelCount, 35, platformDirectory);
    assert.ok(programmers.fileCount >= 35, platformDirectory);
    const recovery = await verifyFixedRecoveryAssets(applicationRoot);
    assert.deepEqual(recovery.map((entry) => entry.filename), ["misc_wipedata.img"], platformDirectory);
  }
});

test("release verification proves packaged renderer gates and scrcpy first-frame handling", async () => {
  for (const marker of ["欢迎使用 AndroidDrviceHelper", "ls-android-devicehelper.onboarding", "我已明确该工具的风险，仍执意使用本工具", "文件管理", "软件管理", "安装 APK", "无线调试", "投屏参数", "硬件校验", "模块管理", "Payload", "迁移工具目录", "处理 ADB 离线", "原目标设备已离线或模式变化，请重新检查", "目标设备：", "当前模式不支持", "最后更新", "正在结束任务", ".tasks.cancel(", "不完整备份清理", "已检测到完整分区后缀，槽位选择已禁用", "OPLUS Driver 3.2.1"]) assert.ok(REQUIRED_RENDERER_MARKERS.includes(marker), marker);
  for (const marker of ["SCRCPY_FIRST_FRAME_TIMEOUT", "Texture:"]) {
    assert.ok(REQUIRED_DESKTOP_MARKERS.includes(marker), marker);
  }
  for (const marker of ["会话控制", "停止", "旋转", "全屏", "scrcpy:control", "this.sessions.set(target", "rotate-display", "toggle-fullscreen", "reconfigure(serial, action)", "--longpress", "KEYCODE_POWER", "drainScrcpyOutput(handle.process)", "mirrorTaskIds.get(serial)", "mirrorTaskIds.has(serial)", "任务名额保持占用"]) {
    assert.ok(REQUIRED_SCRCPY_MULTI_SESSION_CONTROL_MARKERS.includes(marker), marker);
  }
  for (const marker of ["terminateAllCommands", "SIGKILL", "registry.shutdown", "waitForRuns", "pendingTasks", "任务清理流程尚未结束", "无法安全退出", "requestSingleInstanceLock", "second-instance", "revealExistingWindow", "type: \"tool-migration\"", "存在执行中任务，请等待全部任务结束后再迁移工具目录", "registry.coordinator.pauseNewTasks()", "工具目录设置回退失败", "this.pauseDepth = Math.max(0, this.pauseDepth - 1)", "closeAllDesktopNotifications", "closeAllNotifications(desktopNotifications)", "removeAllListeners?.(\"click\")", "showTrackedNotification", "通知实例不可显示"]) {
    assert.ok(REQUIRED_SHUTDOWN_MARKERS.includes(marker), marker);
  }
  for (const marker of ["MIGRATION_UNSAFE_SOURCE_LINK", "MIGRATION_UNSAFE_TARGET_LINK", "MIGRATION_FILE_CONFLICT", "realpath(initial.source)", "constants.O_NOFOLLOW", "constants.O_EXCL", "sameFileIdentity", "await rename(temporary, destination)"]) {
    assert.ok(REQUIRED_TOOL_MIGRATION_SAFETY_MARKERS.includes(marker), marker);
  }
  for (const marker of ["createLogicalRawFlashPrograms", "lsadh-logical-flash-", "--flash-build", "sparse DONT_CARE chunk"]) {
    assert.ok(REQUIRED_QIL_LOGICAL_FLASH_MARKERS.includes(marker), marker);
  }
  for (const marker of ["verifyBackupPayloads", "inspectPackageSha256Sums", "BACKUP_VERIFY_FAILED", "backupVerifier", "requireUniqueBackupFilenames", "BACKUP_FILENAME_CONFLICT", "cleanupIncompleteBackups", "BACKUP_OWNERSHIP_MARKER", "markerFinalDirectory", "incomplete-backups.json", "requireNonOverlappingSuperBackupSelection", "BACKUP_SUPER_DUPLICATE_SELECTION", "attachBackupCleanupResult", "packageFilenames", "rawprogramFiles.map", "PACKAGE_CHECKSUM_MISMATCH", "PACKAGE_CHECKSUM_ENTRY_MISSING", "PACKAGE_CHECKSUM_FILE_MISSING", "备份自动校验未完整覆盖全部数据与刷写元数据文件", "镜像长度或哈希警告"]) {
    assert.ok(REQUIRED_QIL_BACKUP_VERIFY_MARKERS.includes(marker), marker);
  }
  for (const marker of ["lsadh-qil-run-", "TMPDIR", "maxRetries: 3", "return parseQilDevices(`${result.stdout ?? \"\"}\\n${result.stderr ?? \"\"}`);", "model.firehoseMatch?.chipIds", "model.firehoseMatch?.edlChipIds", "edlChipId: discoveryFacts?.edlChipId ?? discoveryFacts?.chipId ?? null", "edl-chip-id+firehose-storage", "FIREHOSE_HARDWARE_RULE_MISSING", "EDL_PROGRAMMER_REJECTED_BY_TARGET", "无法在此状态下继续进入 Firehose"]) {
    assert.ok(REQUIRED_QIL_RUNTIME_MARKERS.includes(marker), marker);
  }
  for (const marker of ["EDL_PACKAGE_SESSION_TERMINATED", "EDL_PACKAGE_PRODUCT_UNKNOWN", "EDL_PRODUCT_MISMATCH", "本次 9008 会话已结束"]) {
    assert.ok(REQUIRED_QIL_PACKAGE_SESSION_MARKERS.includes(marker), marker);
  }
  for (const marker of ["frame: false", "window:control", "toggle-maximize", "performWindowAction"]) {
    assert.ok(REQUIRED_WINDOW_CONTROL_MARKERS.includes(marker), marker);
  }
  for (const marker of ["EDL_MODEL_REQUIRED", "EDL_MODEL_UNSUPPORTED", "EDL_ADB_IDENTITY_MISMATCH", "authorizeAdbEdlEntry"]) {
    assert.ok(REQUIRED_EDL_ENTRY_GUARD_MARKERS.includes(marker), marker);
  }
  for (const marker of ["RISK_CONFIRMATION_REQUIRED", "EDL_THIRD_PARTY_PROGRAMMER_CONFIRMATION_REQUIRED", "system:confirm-risk", "protectedOperation", "riskConfirmation"]) {
    assert.ok(REQUIRED_RISK_GATE_MARKERS.includes(marker), marker);
  }
  for (const marker of ["Launcher Activity 无效", "launchMethod", '"am", "start", "-W", "--user"', '"monkey", "--user"', "requireAdbInstallSuccess", "ADB_INSTALL_FAILED", "APK 安装未返回明确成功结果", "requireAdbLaunchSuccess", "ADB_AUTO_LAUNCH_FAILED", "APK 已安装，但自动启动失败"]) {
    assert.ok(REQUIRED_APK_LAUNCH_MARKERS.includes(marker), marker);
  }
  for (const marker of ["requireAdbWirelessSuccess", "ADB_WIRELESS_FAILED", "successfully paired to", "already )?connected to"]) {
    assert.ok(REQUIRED_ADB_WIRELESS_MARKERS.includes(marker), marker);
  }
  for (const marker of ["requireAdbPushSuccess", "ADB_PUSH_FAILED", "ADB 文件推送未返回明确成功结果", "failed to copy", "0 files? pushed"]) {
    assert.ok(REQUIRED_ADB_FILE_PUSH_MARKERS.includes(marker), marker);
  }
  for (const marker of ["resolveApkIcon", "adaptive-icon", "layer-list", "data:image/svg+xml;base64", "signatureMatch", "selectInstalledApkPath"]) {
    assert.ok(REQUIRED_APK_PREVIEW_MARKERS.includes(marker), marker);
  }
  for (const marker of ["selectRebootCandidate", "matchesFastbootRebootTarget", "topologyMatches.length === 1", 'mode === "bootloader"', 'mode === "fastbootd"']) {
    assert.ok(REQUIRED_FASTBOOT_RECONNECT_MARKERS.includes(marker), marker);
  }
  for (const marker of ["parseFastbootGetvar", '"getvar", "is-userspace"', '"current-slot"', 'mode: output["is-userspace"]', 'fastbootd: ["reboot", "fastboot"]']) {
    assert.ok(REQUIRED_FASTBOOT_INFO_MARKERS.includes(marker), marker);
  }
  for (const marker of ['requireBoundedTimeout(options.timeoutMs, 30_000, "ADB 设备发现")', 'requireBoundedTimeout(options.timeoutMs, 30_000, "Fastboot 设备发现")', 'requireBoundedTimeout(options.timeoutMs, 60_000, "9008 设备发现")', 'list: (options = {}) => invoke("fastboot:list", options)', 'list: (options = {}) => invoke("edl:list", options)', "listDevices(payload)"]) {
    assert.ok(REQUIRED_DISCOVERY_TIMEOUT_MARKERS.includes(marker), marker);
  }
  for (const marker of ["FASTBOOT_PARTITION_NOT_FOUND", "partition-size:", "FASTBOOT_FLASH_CONFIRMATION_REQUIRED", "requireFastbootCommandSuccess", "FASTBOOT_COMMAND_FAILED", "Fastboot 未返回成功结果", "fastboot:inspect-flash", "确认刷写分区"]) {
    assert.ok(REQUIRED_FASTBOOT_FLASH_PREFLIGHT_MARKERS.includes(marker), marker);
  }
  for (const marker of ["OPLUS-Driver-3.2.1.exe", "installOplusDriver", "-Verb RunAs", "installDriverPackage", "LSADH_DRIVER_PACKAGE", "msiexec.exe", "LSADH_REBOOT_REQUIRED=1", "openedArchive", "驱动安装仍在进行，无法退出，请等待任务结束", "system:usb-driver-diagnostics", "Get-CimInstance Win32_PnPEntity -Filter", "vendorDriverRequiredCount", "需要检查", "DEVPKEY_Device_LocationPaths", "enrichTopologies", "windows-pnp-location", "withWindowsUsbTopologies"]) {
    assert.ok(REQUIRED_WINDOWS_DRIVER_INSTALL_MARKERS.includes(marker), marker);
  }

});

resourceTest("built Windows archive satisfies renderer and desktop runtime gates", { resources: [path.join(projectDirectory, "release/win-unpacked/resources/app.asar")] }, async () => {
  for (const platformDirectory of ["win-unpacked"]) {
    const result = await verifyRendererAsar(path.join(projectDirectory, "release", platformDirectory, "resources", "app.asar"));
    assert.ok(result.rendererEntries.length > 0, platformDirectory);
    assert.deepEqual(result.taskErrorMarkers, [...REQUIRED_TASK_ERROR_MARKERS]);
    assert.ok(result.taskErrorEntries.includes("/desktop/ipc.mjs"), platformDirectory);
    assert.ok(result.mainProcessModuleEntries.includes("/shared/first-run.js"), platformDirectory);
    assert.ok(result.mainProcessModuleEdges.some((edge) => edge.importer === "/desktop/core/risk-consent-policy.mjs" && edge.target === "/shared/first-run.js"), platformDirectory);
    assert.ok(result.mainProcessModuleEdges.some((edge) => edge.importer === "/desktop/ipc.mjs" && edge.target === "/desktop/core/notification-lifecycle.mjs"), platformDirectory);
    assert.equal(result.desktopEntry, "/desktop/core/scrcpy-service.mjs");
    assert.deepEqual(result.scrcpyControlEntries, ["/desktop/core/scrcpy-service.mjs", "/desktop/ipc.mjs", "/desktop/preload.cjs"]);
    assert.deepEqual(result.shutdownEntries, ["/desktop/core/command-runner.mjs", "/desktop/core/task-coordinator.mjs", "/desktop/core/service-registry.mjs", "/desktop/core/notification-lifecycle.mjs", "/desktop/ipc.mjs", "/desktop/main.mjs"]);
    assert.equal(result.toolMigrationSafetyEntry, "/desktop/core/tool-migration-service.mjs");
    assert.deepEqual(result.toolMigrationSafetyMarkers, [...REQUIRED_TOOL_MIGRATION_SAFETY_MARKERS]);
    assert.deepEqual(result.windowControlEntries, ["/desktop/main.mjs", "/desktop/ipc.mjs", "/desktop/preload.cjs", "/desktop/core/window-control.mjs"]);
    assert.deepEqual(result.edlEntryGuardEntries, ["/desktop/ipc.mjs", "/desktop/preload.cjs", "/desktop/core/edl-entry-policy.mjs"]);
    assert.deepEqual(result.riskGateEntries, ["/desktop/ipc.mjs", "/desktop/preload.cjs", "/desktop/core/risk-consent-policy.mjs", "/desktop/core/qil-service.mjs"]);
    assert.equal(result.apkServiceEntry, "/desktop/core/adb-service.mjs");
    assert.deepEqual(result.adbWirelessMarkers, [...REQUIRED_ADB_WIRELESS_MARKERS]);
    assert.deepEqual(result.adbFilePushMarkers, [...REQUIRED_ADB_FILE_PUSH_MARKERS]);
    assert.deepEqual(result.apkPreviewEntries, ["/desktop/core/apk-service.mjs", "/desktop/core/apk-icon.mjs"]);
    assert.deepEqual(result.apkPreviewDependencyEntries, [
      "/node_modules/app-info-parser/dist/app-info-parser.min.js",
      "/node_modules/app-info-parser/src/xml-parser/binary.js",
    ]);
    assert.deepEqual(result.runtimeDependencyVersions, { "adm-zip": "0.6.0", "fast-xml-parser": "5.7.0" });
    assert.deepEqual(result.forbiddenPackagedBuildDependencies, [...FORBIDDEN_PACKAGED_BUILD_DEPENDENCIES]);
    assert.equal(result.fastbootReconnectEntry, "/desktop/core/reboot-detection.mjs");
    assert.deepEqual(result.fastbootInfoEntries, ["/desktop/core/parsers.mjs", "/desktop/core/fastboot-service.mjs"]);
    assert.deepEqual(result.discoveryTimeoutEntries, ["/desktop/core/adb-service.mjs", "/desktop/core/fastboot-service.mjs", "/desktop/core/qil-service.mjs", "/desktop/ipc.mjs", "/desktop/preload.cjs"]);
    assert.deepEqual(result.discoveryTimeoutMarkers, [...REQUIRED_DISCOVERY_TIMEOUT_MARKERS]);
    assert.deepEqual(result.fastbootFlashPreflightEntries, ["/desktop/core/fastboot-service.mjs", "/desktop/ipc.mjs", "/desktop/preload.cjs"]);
    assert.deepEqual(result.windowsDriverInstallEntries, ["/desktop/main.mjs", "/desktop/ipc.mjs", "/desktop/preload.cjs", "/desktop/core/windows-driver-service.mjs", "/desktop/core/windows-usb-diagnostics.mjs", "/desktop/core/quit-policy.mjs"]);
    assert.equal(result.logicalFlashEntry, "/desktop/core/qil-service.mjs");
    assert.deepEqual(result.qilRuntimeMarkers, [...REQUIRED_QIL_RUNTIME_MARKERS]);
    assert.equal(result.programmerIntegrityEntry, "/desktop/config/programmer-candidates.json");
    assert.equal(result.fixedRecoveryAssetEntry, "/shared/fixed-assets.js");
    assert.deepEqual(result.fixedRecoveryAssetMarkers, [...REQUIRED_FIXED_RECOVERY_ASSET_MARKERS]);
    assert.deepEqual(result.qilPackageSessionMarkers, [...REQUIRED_QIL_PACKAGE_SESSION_MARKERS]);
  }
});

test("release verifier normalizes Windows-style asar entry separators", async () => {
  const source = await readFile(path.join(projectDirectory, "scripts/verify-renderer-asar.mjs"), "utf8");
  assert.match(source, /archiveEntry\.replaceAll\("\\\\", "\/"\)/);
  assert.match(source, /extractFile\(archive, archiveEntry\.replace\(\/\^\[\\\\\/\]\//);
});

test("packaged tool root is beside the executable and platform resources are copied there", async () => {
  const packageJson = JSON.parse(await readFile(path.join(projectDirectory, "package.json"), "utf8"));
  const root = defaultToolRoot({ isPackaged: true, execPath: "/opt/AndroidDrviceHelper/androiddrvicehelper" });
  assert.equal(root, path.normalize("/opt/AndroidDrviceHelper/tool"));
  assert.equal(resolveToolPath("qil", { platform: "win32", arch: "x64", toolRoot: root }), path.resolve(root, "win32-x64/qil/qil.exe"));
  assert.equal(resolveToolPath("adb", { platform: "win32", arch: "x64", toolRoot: "C:\\AndroidDrviceHelper\\tool" }), path.resolve("C:\\AndroidDrviceHelper\\tool", "win32-x64/platform-tools/adb.exe"));
  assert.ok(packageJson.build.extraFiles.some((entry) => entry.to === "tool/programmers"));
  assert.ok(packageJson.build.extraFiles.some((entry) => entry.to === "tool/recovery"));
  assert.equal(packageJson.build.extraFiles.some((entry) => entry.to === "tool/licenses"), false);
  assert.ok(packageJson.build.win.extraFiles.some((entry) => entry.to === "tool/win32-x64"));
});

test("QIL v1.2.4 redistribution files are pinned to the official tag", async () => {
  const sourceRoot = path.join(projectDirectory, "third_party", "qil-1.2.4");
  const source = JSON.parse(await readFile(path.join(sourceRoot, "SOURCE.json"), "utf8"));
  assert.equal(source.repository, "https://github.com/qualcomm/qcom-image-loader");
  assert.equal(source.tag, "v1.2.4");
  assert.equal(source.commit, "319ded696d0fc934a5eebfcbf40659e4b5ed062d");
  for (const [relative, hashes] of Object.entries(source.files)) {
    assert.match(hashes.sourceSha256, /^[a-f0-9]{64}$/);
    const actual = createHash("sha256").update(await readFile(path.join(sourceRoot, relative))).digest("hex");
    assert.equal(actual, hashes.vendoredSha256, relative);
  }
});

test("archive integrity rejects shifted or same-length corrupted application files", () => {
  const original = Buffer.from("export const version = '1.0.4';\n");
  const entry = { size: original.length, integrity: { algorithm: "SHA256", hash: createHash("sha256").update(original).digest("hex") } };
  assert.doesNotThrow(() => verifyArchivedFileIntegrity(original, entry, "module.mjs"));
  const shifted = Buffer.concat([original.subarray(1), Buffer.from("x")]);
  assert.throws(() => verifyArchivedFileIntegrity(shifted, entry, "module.mjs"), /完整性校验失败/);
  assert.throws(() => verifyArchivedFileIntegrity(original.subarray(1), entry, "module.mjs"), /完整性校验失败/);
});
