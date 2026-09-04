import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaultToolRoot, resolveToolPath } from "../../desktop/core/tool-resolver.mjs";
import {
  buildDebControl,
  buildDesktopEntry,
  LINUX_DEPENDENCIES,
  LINUX_EXECUTABLE,
  LINUX_INSTALL_ROOT,
} from "../../scripts/package-linux-deb.mjs";
import { WINDOWS_REQUIRED_PATHS } from "../../scripts/verify-windows-release.mjs";
import { inspectElfBuffer, UBUNTU_2204_ELF_BASELINE, verifyUbuntu2204Runtime } from "../../scripts/linux-elf-compat.mjs";
import { verifyFixedRecoveryAssets, verifyProgrammerAssets } from "../../scripts/verify-fixed-assets.mjs";
import { assertRegularZipEntry, resolveSafeZipEntry } from "../../scripts/safe-extract-zip.mjs";
import { extractRelativeModuleSpecifiers, FORBIDDEN_PACKAGED_BUILD_DEPENDENCIES, REQUIRED_ADB_FILE_PUSH_MARKERS, REQUIRED_ADB_WIRELESS_MARKERS, REQUIRED_APK_LAUNCH_MARKERS, REQUIRED_APK_PREVIEW_MARKERS, REQUIRED_DESKTOP_MARKERS, REQUIRED_DISCOVERY_TIMEOUT_MARKERS, REQUIRED_EDL_ENTRY_GUARD_MARKERS, REQUIRED_FASTBOOT_FLASH_PREFLIGHT_MARKERS, REQUIRED_FASTBOOT_INFO_MARKERS, REQUIRED_FASTBOOT_RECONNECT_MARKERS, REQUIRED_FIXED_RECOVERY_ASSET_MARKERS, REQUIRED_QIL_BACKUP_VERIFY_MARKERS, REQUIRED_QIL_LOGICAL_FLASH_MARKERS, REQUIRED_QIL_PACKAGE_SESSION_MARKERS, REQUIRED_QIL_RUNTIME_MARKERS, REQUIRED_RENDERER_MARKERS, REQUIRED_RISK_GATE_MARKERS, REQUIRED_RUNTIME_DEPENDENCY_VERSIONS, REQUIRED_SCRCPY_MULTI_SESSION_CONTROL_MARKERS, REQUIRED_SHUTDOWN_MARKERS, REQUIRED_TASK_ERROR_MARKERS, REQUIRED_TOOL_MIGRATION_SAFETY_MARKERS, REQUIRED_WINDOWS_DRIVER_INSTALL_MARKERS, REQUIRED_WINDOW_CONTROL_MARKERS, verifyRendererAsar } from "../../scripts/verify-renderer-asar.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(testDirectory, "../..");

test("desktop packaging targets Windows NSIS and Ubuntu deb on x64 only", async () => {
  const packageJson = JSON.parse(await readFile(path.join(projectDirectory, "package.json"), "utf8"));
  assert.equal(packageJson.build.productName, "AndroidDrviceHelper");
  assert.equal(packageJson.build.win.icon, "public/assets/ls-logo.png");
  assert.equal(packageJson.build.win.target[0].target, "nsis");
  assert.deepEqual(packageJson.build.win.target[0].arch, ["x64"]);
  assert.equal(packageJson.build.linux.target[0].target, "deb");
  assert.deepEqual(packageJson.build.linux.target[0].arch, ["x64"]);
  assert.equal(packageJson.build.linux.executableName, "androiddrvicehelper");
  assert.equal(packageJson.build.nsis.include, "build/installer.nsh");
  assert.match(packageJson.scripts["dist:win"], /--win nsis --x64/);
  assert.match(packageJson.scripts["dist:win"], /verify:win-package/);
  assert.match(packageJson.scripts["dist:linux"], /--linux dir --x64/);
  assert.match(packageJson.scripts["dist:linux"], /package:linux-deb/);
  assert.ok(packageJson.build.files.includes("shared/**/*"));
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
    "tool/licenses/ubuntu22.04/libxml2/copyright",
  ]) assert.ok(WINDOWS_REQUIRED_PATHS.includes(required), required);
});

test("both unpacked releases contain all 35 verified Programmer artifacts and the fixed Recovery asset", async () => {
  const candidates = path.join(projectDirectory, "desktop/config/programmer-candidates.json");
  for (const platformDirectory of ["win-unpacked", "linux-unpacked"]) {
    const applicationRoot = path.join(projectDirectory, "release", platformDirectory);
    const programmers = await verifyProgrammerAssets(applicationRoot, candidates);
    assert.equal(programmers.modelCount, 35, platformDirectory);
    assert.ok(programmers.fileCount >= 35, platformDirectory);
    const recovery = await verifyFixedRecoveryAssets(applicationRoot);
    assert.deepEqual(recovery.map((entry) => entry.filename), ["misc_wipedata.img"], platformDirectory);
  }
});

test("release verification proves packaged renderer gates and scrcpy first-frame handling", async () => {
  for (const marker of [
    "连接设备前，请先完成使用引导",
    "ls-android-devicehelper.onboarding",
    "我已明确该工具的风险，仍执意使用本工具",
    "投屏首帧已显示",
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
    "正在提交…",
    "本次 9008 任务已结束，禁止继续读写；请手动长按电源键重启设备",
    "已清理",
    "上次中断的不完整 9008 备份目录",
    "9008 备份恢复检查已阻断",
    "为保护现有文件，9008 读写入口保持禁用",
    "eMMC 物理区域",
    "已检测到完整分区后缀，槽位选择已禁用",
    "逻辑槽位",
    "不完整目录未能立即删除，将在下次启动时重试",
    "Programmer 被目标设备拒绝",
    "Programmer 不兼容或无效，本次任务已结束",
    "任务通知结果不能为空",
    "任务结果清理标识不能为空",
  ]) assert.ok(REQUIRED_RENDERER_MARKERS.includes(marker), marker);
  for (const marker of ["SCRCPY_FIRST_FRAME_TIMEOUT", "Texture:"]) {
    assert.ok(REQUIRED_DESKTOP_MARKERS.includes(marker), marker);
  }
  for (const marker of ["投屏基础控制", "结束当前设备投屏", "横竖屏切换", "进入全屏", "scrcpy:control", "this.sessions.set(target", "rotate-display", "toggle-fullscreen", "reconfigure(serial, action)", "--longpress", "KEYCODE_POWER", "drainScrcpyOutput(handle.process)", "mirrorTaskIds.get(serial)", "mirrorTaskIds.has(serial)", "任务名额保持占用"]) {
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
  for (const marker of ["FASTBOOT_PARTITION_NOT_FOUND", "partition-size:", "FASTBOOT_FLASH_CONFIRMATION_REQUIRED", "requireFastbootCommandSuccess", "FASTBOOT_COMMAND_FAILED", "Fastboot 未返回成功结果", "fastboot:inspect-flash", "确认高风险 Fastboot 刷写"]) {
    assert.ok(REQUIRED_FASTBOOT_FLASH_PREFLIGHT_MARKERS.includes(marker), marker);
  }
  for (const marker of ["Expand-Archive -LiteralPath", "android_winusb.inf", "-Verb RunAs", "pnputil.exe", "system:install-google-usb-driver", "installDriverPackage", "LSADH_DRIVER_PACKAGE", "msiexec.exe", "LSADH_REBOOT_REQUIRED=1", "openedArchive", "驱动安装仍在进行，无法退出，请等待任务结束", "system:usb-driver-diagnostics", "Get-CimInstance Win32_PnPEntity -Filter", "vendorDriverRequiredCount", "当前无驱动", "DEVPKEY_Device_LocationPaths", "enrichTopologies", "windows-pnp-location", "withWindowsUsbTopologies"]) {
    assert.ok(REQUIRED_WINDOWS_DRIVER_INSTALL_MARKERS.includes(marker), marker);
  }

  for (const platformDirectory of ["win-unpacked", "linux-unpacked"]) {
    const result = await verifyRendererAsar(path.join(projectDirectory, "release", platformDirectory, "resources", "app.asar"));
    assert.ok(result.rendererEntries.length > 0, platformDirectory);
    assert.deepEqual(result.taskErrorMarkers, [...REQUIRED_TASK_ERROR_MARKERS]);
    assert.ok(result.taskErrorEntries.includes("/desktop/ipc.mjs"), platformDirectory);
    assert.ok(result.mainProcessModuleEntries.includes("/shared/first-run.js"), platformDirectory);
    assert.ok(result.mainProcessModuleEdges.some((edge) => edge.importer === "/desktop/core/risk-consent-policy.mjs" && edge.target === "/shared/first-run.js"), platformDirectory);
    assert.ok(result.mainProcessModuleEdges.some((edge) => edge.importer === "/desktop/ipc.mjs" && edge.target === "/desktop/core/notification-lifecycle.mjs"), platformDirectory);
    assert.equal(result.desktopEntry, "/desktop/core/scrcpy-service.mjs");
    assert.deepEqual(result.ubuntuTerminalEntries, ["/desktop/ipc.mjs", "/desktop/core/linux-terminal.mjs"]);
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
  assert.equal(resolveToolPath("qil", { platform: "linux", arch: "x64", toolRoot: root }), path.normalize("/opt/AndroidDrviceHelper/tool/linux-x64/qil/qil"));
  assert.equal(resolveToolPath("adb", { platform: "win32", arch: "x64", toolRoot: "C:\\AndroidDrviceHelper\\tool" }), path.resolve("C:\\AndroidDrviceHelper\\tool", "win32-x64/platform-tools/adb.exe"));
  assert.ok(packageJson.build.extraFiles.some((entry) => entry.to === "tool/programmers"));
  assert.ok(packageJson.build.extraFiles.some((entry) => entry.to === "tool/recovery"));
  assert.ok(packageJson.build.extraFiles.some((entry) => entry.to === "tool/licenses"));
  assert.ok(packageJson.build.win.extraFiles.some((entry) => entry.to === "tool/win32-x64"));
  assert.ok(packageJson.build.linux.extraFiles.some((entry) => entry.to === "tool/linux-x64"));
});

test("custom Ubuntu package metadata stays truthful without inventing a homepage", () => {
  const control = buildDebControl({ version: "1.0.0", installedSizeKiB: 123456 });
  assert.match(control, /^Package: androiddrvicehelper$/m);
  assert.match(control, /^Architecture: amd64$/m);
  assert.match(control, /^Installed-Size: 123456$/m);
  assert.match(control, new RegExp(`^Depends: ${LINUX_DEPENDENCIES.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(", ")}$`, "m"));
  assert.doesNotMatch(control, /^Homepage:/m);
  assert.equal(LINUX_INSTALL_ROOT, "/opt/AndroidDrviceHelper");
  assert.equal(LINUX_EXECUTABLE, "/usr/bin/androiddrvicehelper");

  const desktop = buildDesktopEntry();
  assert.match(desktop, /^Name=AndroidDrviceHelper$/m);
  assert.match(desktop, /^Exec=\/usr\/bin\/androiddrvicehelper %U$/m);
  assert.match(desktop, /^Icon=androiddrvicehelper$/m);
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

test("Ubuntu runtime license bundle contains portable files instead of temporary symlinks", async () => {
  const licenseRoot = path.join(projectDirectory, "tool", "licenses", "ubuntu22.04");
  for (const component of ["libxml2", "libicu70", "libudev1"]) {
    const copyright = await readFile(path.join(licenseRoot, component, "copyright"), "utf8");
    assert.ok(copyright.length > 100, `${component}/copyright`);
  }
  const pending = [licenseRoot];
  while (pending.length > 0) {
    const directory = pending.pop();
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      assert.equal(entry.isSymbolicLink(), false, path.join(directory, entry.name));
      if (entry.isDirectory()) pending.push(path.join(directory, entry.name));
    }
  }
});

test("Ubuntu 22.04 ELF inspection reads x86_64 ABI metadata", () => {
  const compatible = Buffer.alloc(256);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(compatible);
  compatible.writeUInt16LE(62, 18);
  compatible.write("GLIBC_2.34\0GLIBCXX_3.4.30\0CXXABI_1.3.9\0", 64, "latin1");
  const inspection = inspectElfBuffer(compatible, "qil");
  assert.equal(inspection.elfClass, 2);
  assert.equal(inspection.byteOrder, 1);
  assert.equal(inspection.machine, 62);
  assert.deepEqual(inspection.maximums, { glibc: "2.34", glibcxx: "3.4.30", cxxabi: "1.3.9" });
  assert.deepEqual(UBUNTU_2204_ELF_BASELINE, { glibc: "2.35", glibcxx: "3.4.30", cxxabi: "1.3.13" });
});

test("Ubuntu 22.04 ELF gate rejects a host binary requiring GLIBC 2.38", async () => {
  const runtimeRoot = await mkdtemp(path.join(os.tmpdir(), "lsadh-elf-incompatible-"));
  const incompatible = Buffer.alloc(128);
  Buffer.from([0x7f, 0x45, 0x4c, 0x46, 2, 1]).copy(incompatible);
  incompatible.writeUInt16LE(62, 18);
  incompatible.write("GLIBC_2.38\0", 64, "latin1");
  try {
    await writeFile(path.join(runtimeRoot, "qil"), incompatible);
    await assert.rejects(verifyUbuntu2204Runtime(runtimeRoot), /GLIBC_2\.38.*Ubuntu 22\.04.*GLIBC_2\.35/);
  } finally {
    await rm(runtimeRoot, { recursive: true, force: true });
  }
});

test("bundled QIL is built from the pinned Qualcomm commit on Ubuntu 22.04", async () => {
  const buildRoot = path.join(projectDirectory, "third_party", "qil-linux-x64-v1.2.4");
  const build = JSON.parse(await readFile(path.join(buildRoot, "BUILD.json"), "utf8"));
  assert.equal(build.repository, "https://github.com/qualcomm/qcom-image-loader");
  assert.equal(build.commit, "319ded696d0fc934a5eebfcbf40659e4b5ed062d");
  assert.equal(build.buildEnvironment.distribution, "Ubuntu 22.04");
  assert.equal(build.buildEnvironment.architecture, "x86_64");
  const artifact = await readFile(path.join(buildRoot, build.artifact.path));
  assert.equal(createHash("sha256").update(artifact).digest("hex"), build.artifact.sha256);
  const inspection = inspectElfBuffer(artifact, "qil");
  assert.equal(inspection.machine, 62);
  assert.deepEqual(inspection.maximums, build.artifact.maximumRequiredVersions);
  const preparedBuild = JSON.parse(await readFile(path.join(projectDirectory, "tool", "linux-x64", "qil", "BUILD.json"), "utf8"));
  assert.equal(preparedBuild.artifact.sha256, build.artifact.sha256);
});

test("current Linux tool tree stays within the Ubuntu 22.04 ABI baseline", async () => {
  const result = await verifyUbuntu2204Runtime(path.join(projectDirectory, "tool", "linux-x64"));
  assert.ok(result.elfCount >= 5);
  assert.equal(result.maximums.glibc, "2.35");
  assert.equal(result.maximums.glibcxx, "3.4.30");
});
