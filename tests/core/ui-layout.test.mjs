import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(testDirectory, "../..");

test("mirror is contained in ADB instead of occupying a primary navigation item", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const navBlock = source.match(/const navItems = \[([\s\S]*?)\n\];/)?.[1] || "";

  assert.doesNotMatch(navBlock, /label:\s*"投屏"/);
  assert.match(source, /ModuleCard title=\{mirrorActive \? "投屏控制" : "设备投屏"\}/);
  assert.match(source, /USB \/ 无线局域网投屏/);
});

test("visible product branding uses the confirmed AndroidDrviceHelper name", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  assert.match(source, /<strong>AndroidDrviceHelper<\/strong>/);
  assert.match(source, /<small>AndroidDrviceHelper · \{badge\}<\/small>/);
  assert.match(source, /alt="AndroidDrviceHelper"/);
  assert.doesNotMatch(source, /<small>LS AndroidDeviceHelper · \{badge\}<\/small>/);
});

test("9008 package preflight binds to Firehose authorization and exits the session on product failure", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const service = await readFile(path.join(projectDirectory, "desktop/core/qil-service.mjs"), "utf8");

  assert.match(source, /inspectFlashBuild\(\{ deviceId: selectedDevice\.serial, modelCode: model\.code, verificationToken: verification\.token, buildPath \}\)/);
  assert.match(source, /本次 9008 会话已结束/);
  assert.match(source, /setEdlVerification\(null\)[\s\S]*?setEdlPartitionScan\(null\)[\s\S]*?setActive\("device"\)/);
  assert.match(service, /inspectFlashBuild\(\{ deviceId, modelCode, verificationToken, buildPath \}\)/);
  assert.match(service, /EDL_PACKAGE_SESSION_TERMINATED/);
  assert.match(service, /await this\.invalidateVerification\(verificationToken\)/);
  assert.match(service, /inspectPackageSha256Sums/);
  assert.match(service, /PACKAGE_CHECKSUM_MISMATCH/);
  assert.match(service, /PACKAGE_CHECKSUM_ENTRY_MISSING/);
  assert.match(service, /PACKAGE_CHECKSUM_FILE_MISSING/);
  assert.match(source, /以下镜像长度或哈希异常需要由用户主动确认/);
});

test("9008 workspace hides authorization and write contexts after switching devices", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const service = await readFile(path.join(projectDirectory, "desktop/core/qil-service.mjs"), "utf8");

  assert.match(source, /matchesEdlSelection\(edlVerification, selectedDevice/);
  assert.match(source, /matchesEdlSelection\(edlPartitionScan, selectedDevice/);
  assert.match(source, /matchesEdlSelection\(edlFlashInspection, selectedDevice/);
  assert.match(source, /matchesEdlSelection\(edlBuildInspection, selectedDevice/);
  assert.match(source, /edlVerification=\{activeEdlVerification\}/);
  assert.match(source, /edlPartitionScan=\{activeEdlPartitionScan\}/);
  assert.match(source, /inspection=\{activeEdlFlashInspection\}/);
  assert.match(source, /inspection=\{activeEdlBuildInspection\}/);
  assert.match(service, /return \{ deviceId: String\(deviceId\), token, model/);
  assert.match(service, /return \{ deviceId: String\(deviceId\), verificationToken: String\(verificationToken\), scanToken/);
});

test("device-bar controls and expanded task rail use one responsive width token", async () => {
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");

  assert.match(styles, /\.workspace\s*\{\s*--task-panel-width:\s*286px;/);
  assert.match(styles, /\.device-panel\s*>\s*\.title-bar\s*\{[\s\S]*?width:\s*var\(--task-panel-width\)/);
  assert.match(styles, /\.workspace-body\s*\{\s*grid-template-columns:\s*minmax\(560px,\s*1fr\)\s*var\(--task-panel-width\)/);
  assert.match(styles, /@media\s*\(max-width:\s*1180px\)[\s\S]*?--task-panel-width:\s*252px/);
});

test("custom title-bar controls call the desktop window bridge and keep draggable regions usable", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");
  const main = await readFile(path.join(projectDirectory, "desktop/main.mjs"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  assert.match(main, /frame:\s*false/);
  assert.match(preload, /windowControl:\s*\(action\) => invoke\("window:control"/);
  assert.match(source, /onWindowControl\("minimize"\)/);
  assert.match(source, /onWindowControl\("toggle-maximize"\)/);
  assert.match(source, /onWindowControl\("close"\)/);
  assert.match(source, /关闭到系统托盘/);
  assert.match(source, /onOpenNotifications=\{openTaskNotifications\}/);
  assert.match(styles, /-webkit-app-region:\s*drag/);
  assert.match(styles, /-webkit-app-region:\s*no-drag/);
});

test("ADB to 9008 submits the selected supported model to the guarded desktop bridge", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");

  assert.match(source, /runtimeApi\.adb\.reboot\(sourceDevice\.serial, "edl", \{ modelCode \}\)/);
  assert.match(preload, /reboot:\s*\(serial, target, options = \{\}\)/);
  assert.match(ipc, /authorizeAdbEdlEntry\(\{ models, modelCode: payload\.modelCode, deviceInfo \}\)/);
});

test("ADB mode switches are blocked unless the selected device is authorized and online", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /selectedDevice\?\.mode === "adb" && selectedDevice\?\.state === "device" && selectedDevice\?\.online/);
  assert.match(source, /disabled=\{!adbReady \|\| submitting\}/);
  assert.match(source, /disabled=\{!valid \|\| !matched \|\| !adbReady \|\| submitting\}/);
  assert.match(source, /sourceDevice\.mode !== "adb" \|\| sourceDevice\.state !== "device" \|\| !sourceDevice\.online/);
  assert.match(source, /仅已授权且在线的 ADB 设备可执行模式切换/);
  assert.match(source, /仅已授权且在线的 ADB 设备可进入 9008/);
});

test("APK install and Download push stay bound to their initiating ADB device", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /createAdbOperationTarget\(selectedDevice\)/);
  assert.match(source, /runtimeApi\.apk\.inspect\(\{ apkPath: filePath, serial: targetDevice\?\.serial, user \}\)/);
  assert.match(source, /runtimeApi\.adb\.install\(\{[\s\S]*?serial: installTarget\.serial/);
  assert.match(source, /runtimeApi\.adb\.pushDownload\(\{ serial: plan\.target\.serial/);
  assert.match(source, /resolveAdbOperationTarget\(devices, installTarget\)/);
  assert.match(source, /resolveAdbOperationTarget\(devices, plan\.target\)/);
  assert.match(source, /固定目标设备/);
  assert.match(source, /安装目标设备已断开或失去授权/);
  assert.match(source, /原目标设备已断开或失去授权/);
  assert.match(source, /设备端刚出现同名文件，请重新选择处理方式/);
  assert.match(source, /else await executeFilePush\(undefined, plan\)/);
  assert.match(source, /id: "nx809j",\s*serial: "9125258103D6"/);
  assert.match(source, /id: "nx709j",\s*serial: "192\.168\.1\.127:5555"/);
});

test("task progress, results and notifications stay attributed to the initiating device", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /createOperationResultTarget\(sourceDevice\)/);
  assert.match(source, /createOperationResultTarget\(selectedDevice, model\?\.code \|\| "9008 设备"\)/);
  assert.match(source, /fallbackDeviceName: "未记录"/);
  assert.match(source, /deviceName: taskResult\.deviceName \|\| "未记录"/);
  assert.match(source, /<span>任务发起设备<\/span>/);
  assert.doesNotMatch(source, /fallbackDeviceName: selectedDevice/);
  assert.doesNotMatch(source, /taskResult\.deviceName \|\| selectedDevice/);
  assert.doesNotMatch(source, /result\?\.deviceName \|\| device\?\./);
  for (const line of source.match(/setTask\(\{.*\}\)/g) || []) assert.match(line, /deviceName/);
});

test("desktop risk consent is read and persisted through the main-process bridge", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");

  assert.match(source, /runtimeApi\.system\.riskStatus\(\)/);
  assert.match(source, /runtimeApi\.system\.confirmRisk\(acknowledged, phrase\)/);
  assert.match(source, /runtimeApi\.system\.clearRisk\(\)/);
  assert.match(preload, /confirmRisk:\s*\(acknowledged, phrase\) => invoke\("system:confirm-risk"/);
  assert.match(ipc, /const protectedOperation = \(handler\)/);
  for (const channel of ["adb:install", "adb:reboot", "fastboot:flash", "scrcpy:start", "edl:backup-partitions", "edl:flash-build"]) {
    assert.match(ipc, new RegExp(`register\\(ipcMain, "${channel}", protectedOperation`));
  }
});

test("APK auto-launch passes the parsed component and explains target-user behavior", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /launcherActivity: apkInspection\?\.target\?\.launcherActivity/);
  assert.match(source, /在目标用户空间启动已解析的 Launcher Activity/);
  assert.match(source, /未解析到组件，将在目标用户空间使用兼容方式启动/);
});

test("Fastboot reboot waits for the same physical device in the exact requested mode", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /selectRebootCandidate\(candidates, \{ serial: previousSerial, usbTopology: previousUsbTopology \}\)/);
  assert.match(source, /matchesFastbootRebootTarget\(target, info\?\.mode\)/);
  assert.match(source, /waitForRebootTarget\(target, selectedDevice\.serial, selectedDevice\.usbTopology\)/);
  assert.match(source, /refreshDevices\(\{ preferredIdentity: \{/);
  assert.match(source, /serial: reconnect\.serial/);
  assert.match(source, /mode: target === "system" \|\| target === "recovery" \? "adb" : "fastboot"/);
  assert.match(source, /已重新连接并保持选中/);
});

test("Fastboot flash preflights every resolved target and requires a double-confirmed capacity warning", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");

  assert.match(source, /runtimeApi\.fastboot\.inspectFlash\(payload\)/);
  assert.match(source, /modal === "fastboot-flash-warning"/);
  assert.match(source, /确认高风险 Fastboot 刷写/);
  assert.match(source, /我已知晓风险并确认执行/);
  assert.match(source, /warningsConfirmed/);
  assert.match(preload, /inspectFlash: \(payload\) => invoke\("fastboot:inspect-flash", payload\)/);
  assert.match(ipc, /"fastboot:inspect-flash", protectedOperation/);
});

test("Windows Google USB Driver has a real install action with duplicate-launch protection", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");

  assert.match(source, /driver\.id === "google-usb" \? "安装驱动"/);
  assert.match(source, /if \(installingDriverId\) return/);
  assert.match(source, /runtimeApi\.system\.installGoogleUsbDriver\(\)/);
  assert.match(preload, /installGoogleUsbDriver: \(\) => invoke\("system:install-google-usb-driver"\)/);
  assert.match(ipc, /system:install-google-usb-driver/);
  assert.match(ipc, /windowsDriverService\.installGoogleUsbDriver\(driverPath\)/);
  assert.match(source, /installingDriverId === "vendor" \? "正在安装厂商驱动…"/);
  assert.match(source, /runtimeApi\.system\.openDriverPath\(selection\.paths\[0\]\)/);
  assert.match(ipc, /type: "driver-install"[\s\S]*windowsDriverService\.installDriverPackage\(driverPath\)/);
  assert.match(ipc, /openedArchive: true/);
  assert.match(ipc, /type: "driver-install"/);
  assert.match(source, /"driver-install": "驱动安装"/);
});

test("Windows connected-device diagnostics exposes missing-driver and vendor-driver guidance without elevation", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");

  assert.match(preload, /usbDriverDiagnostics: \(\) => invoke\("system:usb-driver-diagnostics"\)/);
  assert.match(ipc, /system:usb-driver-diagnostics/);
  assert.match(ipc, /windowsUsbDiagnosticsService\.scan\(\{ fresh: true \}\)/);
  assert.match(ipc, /windowsUsbDiagnosticsService\.enrichTopologies\(devices, mode, \{ timeoutMs: Math\.min\(10_000, Math\.max\(1, timeoutMs\)\) \}\)/);
  assert.match(source, /当前连接设备驱动状态/);
  assert.match(source, /当前无驱动 · 需要厂商驱动/);
  assert.match(source, /Google 驱动不兼容时，请使用设备厂商驱动/);
  assert.match(source, /onRefreshUsbDrivers=\{refreshUsbDriverDiagnostics\}/);
  assert.match(styles, /\.usb-driver-diagnostics\s*\{/);
});

test("device tabs retain the complete name as a tooltip and progressively hide secondary labels", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");

  assert.match(source, /title=\{device\.displayName === device\.name \? device\.name : `\$\{device\.displayName\} · \$\{device\.name\}`\}/);
  assert.match(styles, /container-type:\s*inline-size/);
  assert.match(styles, /@container\s*\(max-width:\s*205px\)[\s\S]*?\.device-model\s*\{\s*display:\s*none/);
  assert.match(styles, /@container\s*\(max-width:\s*165px\)[\s\S]*?\.device-wireless\s*\{\s*display:\s*none/);
});

test("device detail loading ignores stale responses after a faster device switch", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  assert.match(source, /useRef\(0\)/);
  assert.match(source, /const detailsRequestId = \+\+deviceDetailsRequestRef\.current/);
  assert.match(source, /deviceDetailsRequestRef\.current === detailsRequestId\) setDeviceDetails\(details\)/);
  assert.match(source, /deviceDetailsRequestRef\.current === detailsRequestId\) setLoadingDetails\(false\)/);
  assert.match(source, /preferredDetailsDeviceId === preferredDevice\.id/);
});

test("APK preview and Android-user discovery ignore stale install-target responses", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  assert.match(source, /const apkInspectionRequestRef = useRef\(0\)/);
  assert.match(source, /apkInspectionRequestRef\.current === inspectionRequestId\) setApkInspection\(inspection\)/);
  assert.match(source, /apkInspectionRequestRef\.current === inspectionRequestId\) setApkInspectionLoading\(false\)/);
  assert.match(source, /const androidUsersRequestRef = useRef\(0\)/);
  assert.match(source, /androidUsersRequestRef\.current === usersRequestId\) setAndroidUsers\(users\)/);
  assert.match(source, /loadAndroidUsersForInstall\(targetDevice\)/);
});

test("reselecting an APK preserves the selected Android user for installed-version comparison", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  assert.match(source, /const reselectInstallApk = async \(user = 0\)/);
  assert.match(source, /await inspectApk\(filePath, user, installTarget\)/);
  assert.match(source, /onClick=\{\(\) => onBrowse\(options\.user\)\}/);
});

test("device refresh renders partial ADB and Fastboot results before the 9008 scan completes", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const desktopApi = await readFile(path.join(projectDirectory, "src/lib/desktop-api.js"), "utf8");

  assert.match(source, /discoverDevices\(runtimeApi, \{ onPartial:/);
  assert.match(source, /partials\.set\(partial\.source, partial\.devices\)/);
  assert.match(source, /\["adb", "fastboot", "edl"\]\.flatMap/);
  assert.match(desktopApi, /Promise\.all\(sources\.map/);
  assert.match(desktopApi, /DISCOVERY_PARTIAL_EVENT = "lsadh:device-discovery-partial"/);
});

test("mode-switch polling passes the remaining end-to-end deadline into every device scan", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop", "preload.cjs"), "utf8");
  assert.match(source, /runtimeApi\.adb\.list\(\{ timeoutMs: Math\.min\(30_000, remainingMs\) \}\)/);
  assert.match(source, /runtimeApi\.fastboot\.list\(\{ timeoutMs: Math\.max\(1, deadline - Date\.now\(\)\) \}\)/);
  assert.match(source, /runtimeApi\.edl\.list\(\{ timeoutMs: Math\.max\(1, deadline - Date\.now\(\)\) \}\)/);
  assert.doesNotMatch(source, /Promise\.all\(listed\.map\(async \(candidate\).*fastboot\.info/);
  assert.match(preload, /fastboot:[\s\S]*list: \(options = \{\}\) => invoke\("fastboot:list", options\)/);
  assert.match(preload, /edl:[\s\S]*list: \(options = \{\}\) => invoke\("edl:list", options\)/);
});

test("a read-only tool root prompts for a writable directory after first-run gates", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");

  assert.match(source, /function ReadOnlyToolRootModal/);
  assert.match(source, /当前工具目录不可写/);
  assert.match(source, /选择目录并复制/);
  assert.match(source, /本次稍后处理/);
  assert.match(source, /!onboardingRequired && !riskRequired && modal === null && systemInfo\?\.toolWritable === false/);
  assert.match(source, /onChoose=\{selectToolMigrationTarget\}/);
  assert.match(source, /setToolWritablePromptDismissed\(true\)/);
  assert.match(source, /modal === "tool-migration".*onClose=\{\(\) => \{ setToolWritablePromptDismissed\(true\);/);
  assert.match(styles, /\.readonly-tool-hero\s*\{/);
  assert.match(ipc, /存在执行中任务，请等待全部任务结束后再迁移工具目录/);
  assert.match(ipc, /type: "tool-migration"/);
  assert.match(ipc, /registry\.coordinator\.pauseNewTasks\(\)/);
  assert.match(ipc, /registry\.coordinator\.resumeNewTasks\(\)/);
  assert.match(ipc, /工具目录设置回退失败/);
});

test("third-party Programmer forwards both confirmations to the protected backend", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  assert.match(source, /onConfirm\(source === "built-in" \? null : \{ path: programmerPath, acknowledged: checked, phrase \}\)/);
  assert.doesNotMatch(source, /programmerPath, confirmed: true/);
});

test("every 9008 probe failure ends the task with the manual power-restart instruction", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  assert.match(source, /本次 9008 任务已结束，禁止继续读写；请手动长按电源键重启设备/);
  assert.match(source, /\/长按电源键\/\.test\(failure\)/);
  assert.match(source, /error\?\.code === "EDL_PROGRAMMER_REJECTED_BY_TARGET"/);
  assert.match(source, /Programmer 被目标设备拒绝/);
  assert.match(source, /Programmer 不兼容或无效，本次任务已结束/);
});

test("primary navigation and device switching reset the scrollable workspace to its heading", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /document\.querySelector\("\.main-content"\)\?\.scrollTo\(\{ top: 0, left: 0 \}\)/);
  assert.match(source, /\}, \[active, selected\]\);/);
});

test("task rail reflects backend concurrency and opens the complete running-task view", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /runtimeApi\.tasks\.list\(\)/);
  assert.match(source, /function TaskListModal\(/);
  assert.match(source, /onShowAll=\{\(\) => setModal\("tasks"\)\}/);
  assert.match(source, /modal === "tasks"/);
  assert.match(source, /\{occupiedSlots\} \/ 5/);
  assert.doesNotMatch(source, /<strong>5 \/ 5<\/strong>/);
});

test("device overview exposes every required device-information field", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");

  for (const label of ["设备型号", "产品代号", "设备代号", "Android 版本", "API Level", "设备序列号", "芯片平台", "存储类型", "当前槽位", "Bootloader 状态", "电量", "WLAN IP 地址"]) {
    assert.match(source, new RegExp(`\\["${label}"`));
  }
  assert.match(source, /const title = catalogModel\?\.name \|\| details\?\.product \|\| device\.displayName/);
  assert.match(source, /catalogModel=\{supportedModels\.find\(\(model\) => model\.code === \(deviceDetails\?\.model \|\| selectedDevice\?\.name\)\)\}/);
  assert.doesNotMatch(source, /model === "NX809J" \? "红魔11系列"/);
  assert.match(styles, /\.facts-list\s*\{[^}]*grid-template-columns:\s*repeat\(2,/);
  assert.match(source, /<strong title=\{value\}>\{value\}<\/strong>/);
});

test("task results retain structured context, complete errors and a copy action", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");

  assert.match(source, /function formatTaskError\(error\)/);
  assert.match(source, /error\?\.output/);
  assert.match(source, /error\?\.stdout/);
  assert.match(source, /error\?\.stderr/);
  assert.match(source, /error\?\.exitCode/);
  assert.match(source, /error\?\.timedOut/);
  assert.match(source, /检测到的 9008 硬件信息（仅用于建立匹配规则，当前任务未获读写授权）/);
  assert.match(source, /error\?\.facts\?\.edlChipId/);
  assert.match(source, /EDL Chip ID \$\{device\.chipId\}/);
  assert.match(source, /复制9008候选JSON/);
  assert.match(source, /buildEdlHardwareCandidate\(\{ modelCode: error\?\.modelCode \|\| model\.code, facts: error\?\.facts \}\)/);
  assert.match(source, /不会自动应用，也不会授予当前设备读写权限/);
  assert.match(styles, /\.edl-candidate-panel code\s*\{[^}]*max-height:\s*175px;[^}]*overflow:\s*auto;/);
  assert.match(ipc, /output: error\?\.output/);
  assert.match(ipc, /stdout: error\?\.stdout/);
  assert.match(ipc, /exitCode: error\?\.exitCode/);
  assert.match(ipc, /modelCode: error\?\.modelCode/);
  assert.match(ipc, /timedOut: Boolean\(error\?\.timedOut\)/);
  assert.match(ipc, /backupCleanup: backupCleanupStatus \? \{ status: backupCleanupStatus \} : null/);
  assert.match(ipc, /edlChipId: error\.facts\.edlChipId/);
  assert.match(source, /function backupCleanupDetail\(error\)/);
  assert.match(source, /不完整目录未能立即删除，将在下次启动时重试/);
  assert.match(source, /不完整目录清理状态未确认，请检查错误详情/);
  assert.match(source, /失败时立即清理不完整目录，无法删除时将在下次启动重试/);
  assert.match(source, /任务状态/);
  assert.match(source, /设备：\$\{deviceName\}/);
  assert.match(source, /任务类型：\$\{current\.kind/);
  assert.match(source, /const taskType = result\?\.kind \|\| "任务类型未记录"/);
  assert.doesNotMatch(source, /const taskType = result\?\.kind \|\| result\?\.title/);
  assert.match(source, /复制详情/);
  assert.match(source, /onShowResult=\{\(selectedResult\) =>/);
  assert.match(styles, /\.task-result-detail p\s*\{[^}]*white-space:\s*pre-wrap/);
  assert.doesNotMatch(styles, /\.result-card::after\s*\{\s*content:\s*"10:24"/);
});

test("session task results retain every parallel completion and clear matching notifications together", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");
  assert.match(source, /const \[sessionResults, setSessionResults\] = useState/);
  assert.match(source, /setSessionResults\(\(current\) => upsertSessionResult\(current, normalized\)\)/);
  assert.match(source, /results\.map\(\(result\) =>/);
  assert.match(source, /Promise\.all\(notificationIds\.map\(\(notificationId\) => runtimeApi\.system\.clearNotification/);
  assert.match(source, /body: formatTaskNotificationBody\(normalized\)/);
  assert.match(source, /setSessionResults\(\(current\) => removeSessionResults\(current, resultIds\)\)/);
  assert.match(source, /resultIds\.has\(current\.id\) \? null : current/);
  assert.doesNotMatch(source, /const clearSessionResults = async \(\) => \{[\s\S]{0,600}?setSessionResults\(\[\]\)/);
  assert.match(source, /清除全部/);
  assert.match(source, /const normalized = setResult\(result\);\s*setNotificationResult\(normalized\);/);
  assert.match(styles, /\.result-list\s*\{[^}]*overflow-y:\s*auto/);
});

test("ADB file-push outcomes keep a stable task type in the session result", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  for (const pattern of [
    /title: decision === "skip" \? "已跳过同名文件" : "文件推送已取消"[\s\S]{0,400}?kind: "ADB 文件传输"/,
    /title: "文件推送完成"[\s\S]{0,400}?kind: "ADB 文件传输"/,
    /title: "文件推送已阻断"[\s\S]{0,400}?kind: "ADB 文件传输"/,
    /title: "文件推送失败"[\s\S]{0,400}?kind: "ADB 文件传输"/,
  ]) {
    assert.match(source, pattern);
  }
});

test("every direct session result declares its task type and failure outcomes use warning state", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const directResults = source.match(/setResult\(\{[^\n]+\}\);/g) || [];
  assert.ok(directResults.length > 20);
  for (const result of directResults) assert.match(result, /kind:/, result);
  for (const title of ["设备重新出现但未授权", "等待设备重新连接超时", "设备已重新连接但无法唯一恢复选择"]) {
    const result = directResults.find((entry) => entry.includes(`title: "${title}"`));
    assert.ok(result, title);
    assert.match(result, /tone: "warning"/, title);
    assert.match(result, /kind: "Fastboot 重启"/, title);
  }
});

test("mirror UI maps wireless defaults and all required scrcpy options", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /device\?\.transport === "wireless" \? "标准" : "高清"/);
  assert.match(source, /\[120, 60\]\.map/);
  assert.match(source, /\["auto", "跟随设备"\]/);
  assert.match(source, /label="启动时全屏"/);
  assert.match(source, /const audioSupported = supportsMirrorAudio\(details\)/);
  assert.match(source, /Android 13（API 33）及以上/);
  assert.match(source, /失败时仍继续视频投屏/);
  assert.match(source, /audioSupported && audio/);
  assert.match(source, /transport: sourceDevice\.transport \|\| "usb"/);
  assert.match(source, /orientation: orientation === "auto" \? undefined : Number\(orientation\)/);
  assert.match(source, /"rotate-display", "横竖屏切换"/);
  assert.match(source, /"toggle-fullscreen", session\?\.options\?\.fullscreen \? "退出全屏" : "进入全屏"/);
  assert.match(source, /response\?\.reconfigured && response\.session/);
  assert.match(source, /selectedDevice\.mode !== "adb" \|\| selectedDevice\.state !== "device"/);
  assert.match(source, /等待首帧（上限 \$\{firstFrameLimit\}）/);
  assert.match(source, /首帧 \$\{session\.firstFrameMs\} ms/);
});

test("favorite wireless reconnect reports failures without closing or double-submitting", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  assert.match(source, /const \[reconnectingEndpoint, setReconnectingEndpoint\] = useState\(""\)/);
  assert.match(source, /await onReconnect\(favorite\)/);
  assert.match(source, /setError\(reconnectError\.message \|\| "重新连接失败"\)/);
  assert.match(source, /const wirelessBusy = working \|\| Boolean\(reconnectingEndpoint\)/);
  assert.match(source, /disabled=\{wirelessBusy\}/);
});

test("an offline ADB device exposes manual recovery without inventing an automatic persistence threshold", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  assert.match(source, /device\.mode === "adb" && device\.state === "offline"/);
  assert.match(source, /处理 ADB 离线/);
  assert.match(source, /conflict\?\.category === "DEVICE_OFFLINE" \? "ADB 设备离线"/);
  assert.doesNotMatch(source, /ADB 设备持续离线/);
  assert.match(source, /category: "DEVICE_OFFLINE"/);
  assert.match(source, /可先复制命令手动处理，或明确确认后由应用重启 ADB 服务/);
  assert.match(source, /onAdbRecovery=\{openOfflineAdbRecovery\}/);
  assert.doesNotMatch(source, /offline(?:Count|Since|Threshold)|OFFLINE_(?:COUNT|TIME|THRESHOLD)/);
});

test("APK install distinguishes automatic-launch failure from installation failure", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  assert.match(source, /error\.code === "ADB_AUTO_LAUNCH_FAILED"/);
  assert.match(source, /APK 已安装，自动启动失败/);
  assert.match(source, /APK 已安装，但自动启动失败/);
});

test("APK confirmation prevents accidental duplicate submission without blocking a later intentional install", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  const installModal = source.slice(source.indexOf("function InstallModal"), source.indexOf("function DowngradeConfirmModal"));
  const downgradeModal = source.slice(source.indexOf("function DowngradeConfirmModal"), source.indexOf("function FlashCapacityWarningModal"));
  for (const modalSource of [installModal, downgradeModal]) {
    assert.match(modalSource, /const submittingRef = useRef\(false\)/);
    assert.match(modalSource, /if \(submittingRef\.current\) return/);
    assert.match(modalSource, /onClose=\{submitting \? undefined : onClose\}/);
    assert.match(modalSource, /disabled=\{submitting/);
    assert.match(modalSource, /正在提交…/);
  }
  assert.doesNotMatch(source.slice(source.indexOf("const executeInstall"), source.indexOf("const stopMirrorSession")), /install(?:Lock|Blocked|Conflict)/);
});

test("every high-risk flash warning accepts only one confirmation submission", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  const boundaries = [
    ["function FastbootFlashWarningModal", "function EdlFlashWarningModal"],
    ["function EdlFlashWarningModal", "function EdlPackageWarningModal"],
    ["function EdlPackageWarningModal", "function FilePushConflictModal"],
  ];
  for (const [start, end] of boundaries) {
    const modalSource = source.slice(source.indexOf(start), source.indexOf(end));
    assert.match(modalSource, /const submittingRef = useRef\(false\)/);
    assert.match(modalSource, /if \(submittingRef\.current\) return/);
    assert.match(modalSource, /onClose=\{submitting \? undefined : onClose\}/);
    assert.match(modalSource, /disabled=\{!acknowledged \|\| submitting\}/);
    assert.match(modalSource, /正在提交…/);
  }
});

test("mode changes, projection, and ADB recovery reject repeated confirmation clicks", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  for (const [start, end] of [
    ["function MirrorModal", "function MirrorControlModal"],
    ["function FastbootModal", "function EdlModal"],
    ["function EdlModal", "export function App"],
  ]) {
    const modalSource = source.slice(source.indexOf(start), source.indexOf(end));
    assert.match(modalSource, /const submittingRef = useRef\(false\)/);
    assert.match(modalSource, /if \(submittingRef\.current/);
    assert.match(modalSource, /onClose=\{submitting \? undefined : onClose\}/);
    assert.match(modalSource, /正在提交…/);
  }
  const conflictModal = source.slice(source.indexOf("function AdbConflictModal"), source.indexOf("function FastbootModal"));
  assert.match(conflictModal, /const restartingRef = useRef\(false\)/);
  assert.match(conflictModal, /if \(restartingRef\.current\) return/);
  assert.match(conflictModal, /onClose=\{restarting \? undefined : onClose\}/);
  assert.match(conflictModal, /正在重启…/);
});

test("direct Fastboot and 9008 execution paths have synchronous re-entry guards", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  assert.match(source, /const fastbootFlashExecutionRef = useRef\(false\)/);
  assert.match(source, /if \(fastbootFlashExecutionRef\.current\) return/);
  assert.match(source, /fastbootFlashExecutionRef\.current = true/);
  assert.match(source, /fastbootFlashExecutionRef\.current = false/);
  assert.match(source, /setModal\("fastboot-flash-warning"\);\s*fastbootFlashExecutionRef\.current = false;\s*return/);

  assert.match(source, /const edlOperationExecutionRef = useRef\(false\)/);
  assert.equal(source.match(/if \(edlOperationExecutionRef\.current\) return/g)?.length, 5);
  assert.equal(source.match(/edlOperationExecutionRef\.current = true/g)?.length, 5);
  assert.ok((source.match(/edlOperationExecutionRef\.current = false/g)?.length || 0) >= 5);
});

test("Fastboot workspace disables flash and reboot controls as one device-level operation", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  const workspace = source.slice(source.indexOf("function FastbootWorkspace"), source.indexOf("function formatPartitionSize"));
  assert.match(workspace, /const operationRef = useRef\(""\)/);
  assert.match(workspace, /const busy = working \|\| Boolean\(rebooting\)/);
  assert.match(workspace, /if \(operationRef\.current\) return/g);
  assert.match(workspace, /disabled=\{!connected \|\| busy\}/);
  assert.match(workspace, /disabled=\{!connected \|\| !imagePath[\s\S]*?\|\| busy\}/);
  assert.match(workspace, /disabled=\{explicitSlot \|\| busy\}/);
});

test("9008 workspace and execution layer expose one shared busy boundary", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  const workspace = source.slice(source.indexOf("function EdlWorkspace"), source.indexOf("function ModuleWorkspace"));
  assert.match(workspace, /const edlBusy = scanLoading \|\| backupRunning \|\| flashRunning \|\| buildRunning/);
  assert.ok((workspace.match(/disabled=\{edlBusy\}/g)?.length || 0) >= 6);
  assert.ok((workspace.match(/recoveryBlocked \|\| edlBusy/g)?.length || 0) >= 3);
  assert.match(workspace, /disabled=\{counts\.selected === 0 \|\| edlBusy\}/);
  assert.match(workspace, /disabled=\{buildInspection\?\.status !== "ready" \|\| !buildPostAction \|\| edlBusy\}/);
  assert.match(workspace, /if \(edlBusy \|\| !partition\.backup\?\.mutable\) return/);
});

test("remaining asynchronous choice dialogs reject re-entry while a choice is running", async () => {
  const source = await readFile(path.join(projectDirectory, "src", "App.jsx"), "utf8");
  for (const [start, end] of [
    ["function ToolMigrationModal", "function EdlProbeModal"],
    ["function EdlProbeModal", "function FastbootWorkspace"],
    ["function FilePushConflictModal", "function MirrorModal"],
    ["function MirrorControlModal", "function WirelessModal"],
    ["function WirelessModal", "function AdbConflictModal"],
  ]) {
    const modalSource = source.slice(source.indexOf(start), source.indexOf(end));
    assert.match(modalSource, /const workingRef = useRef\(false\)/);
    assert.match(modalSource, /if \(workingRef\.current\) return/);
    assert.match(modalSource, /workingRef\.current = true/);
    assert.match(modalSource, /workingRef\.current = false/);
  }
  for (const [start, end] of [
    ["function FirstUseGuideModal", "function RiskConsentModal"],
    ["function RiskConsentModal", "function TaskResultModal"],
  ]) {
    const modalSource = source.slice(source.indexOf(start), source.indexOf(end));
    assert.match(modalSource, /const submittingRef = useRef\(false\)/);
    assert.match(modalSource, /if \(submittingRef\.current/);
    assert.match(modalSource, /正在保存…/);
  }
  const driverDialog = source.slice(source.indexOf("function DriverCommandModal"), source.indexOf("function ReadOnlyToolRootModal"));
  assert.match(driverDialog, /const workingRef = useRef\(false\)/);
  assert.match(driverDialog, /正在打开…/);
  const toolRootDialog = source.slice(source.indexOf("function ReadOnlyToolRootModal"), source.indexOf("function ToolMigrationModal"));
  assert.match(toolRootDialog, /const choosingRef = useRef\(false\)/);
  assert.match(toolRootDialog, /正在读取目录…/);
});

test("mirror sessions are tracked per device and expose all required system controls", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");

  assert.match(source, /const \[mirrorSessions, setMirrorSessions\] = useState\(\[\]\)/);
  assert.match(source, /mirrorSessions\.find\(\(session\) => session\.serial === selectedDevice\?\.serial\)/);
  assert.match(source, /setMirrorSessions\(\(current\) => \[\.\.\.current\.filter/);
  assert.match(source, /runtimeApi\.scrcpy\.stop\(session\.serial\)/);
  assert.match(source, /runtimeApi\.scrcpy\.control\(session\.serial, action\)/);
  for (const label of ["返回", "主页", "最近任务", "音量 −", "音量 +", "电源键", "长按电源键", "点击、滑动和文字输入"]) assert.match(source, new RegExp(label));
  assert.match(preload, /control: \(serial, action\) => invoke\("scrcpy:control"/);
  assert.match(preload, /stop: \(serial\) => invoke\("scrcpy:stop", \{ serial \}\)/);
  assert.match(ipc, /"scrcpy:control", protectedOperation/);
  assert.match(ipc, /const taskId = mirrorTaskIds\.get\(serial\) \?\? null/);
  assert.match(ipc, /if \(mirrorTaskIds\.has\(serial\)\) throw new Error\("该设备已有投屏会话"\)/);
  assert.match(ipc, /try \{\s*mirrorPowerBlockers\.set\(taskId, powerSaveBlocker\.start/);
  assert.doesNotMatch(ipc, /"scrcpy:stop", async \(\{ serial, taskId \}\)/);
  assert.match(styles, /\.mirror-control-grid\s*\{/);
  assert.match(styles, /\.mirror-power-menu\s*\{/);
});

test("first-use guide covers every required topic before the independent risk confirmation", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const styles = await readFile(path.join(projectDirectory, "src/styles.css"), "utf8");

  for (const label of ["ADB 有线连接", "ADB 无线调试", "BOOTLOADER / FASTBOOTD", "QUALCOMM 9008"]) {
    assert.match(source, new RegExp(label.replace("/", "\\/")));
  }
  assert.match(source, /aria-label="首次使用引导"/);
  assert.match(source, /setOnboardingRequired\(!isOnboardingRecordValid\(onboardingRecord\)\)/);
  assert.match(source, /setOnboardingRequired\(false\);\s*setRiskRequired\(true\);/);
  assert.match(source, /onboardingRequired\s*\? <FirstUseGuideModal/);
  assert.match(source, /onExit=\{declineRisk\}/);
  assert.match(styles, /\.onboarding-progress\s*\{[^}]*grid-template-columns:\s*repeat\(4,/);
});

test("9008 partition flash exposes physical and dynamic super logical targets", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  assert.match(source, /支持 GPT 物理分区与 dynamic super 逻辑分区/);
  assert.match(source, /SUPER · \$\{partition\.extentMappings\.length\} extents/);
  assert.match(source, /生成多 extent rawprogram/);
  assert.match(source, /DONT_CARE 区域保持不写/);
  assert.doesNotMatch(source, /单分区 Firehose 写入不提供逻辑映射/);
});

test("9008 backup reports the mandatory post-write SHA-256 verification gate", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");

  assert.match(source, /完成后校验/);
  assert.match(source, /自动复核 · JSON \+ SHA256SUMS/);
  assert.match(source, /SHA-256 自动复核完成/);
  assert.match(source, /备份文件未通过完成后自动校验/);
  assert.match(source, /SHA-256 已校验 \$\{response\.verification\.fileCount\} 个文件/);
});

test("9008 backup labels UFS and eMMC storage regions from the Firehose scan", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  assert.match(source, /formatStorageRegionLabel\(partitionScan\.storageType, lun\)/);
});

test("9008 startup surfaces incomplete-backup cleanup and ownership failures", async () => {
  const source = await readFile(path.join(projectDirectory, "src/App.jsx"), "utf8");
  const preload = await readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8");
  const ipc = await readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8");
  assert.match(source, /runtimeApi\.edl\.backupRecoveryStatus\(\)/);
  assert.match(source, /上次中断的不完整 9008 备份目录/);
  assert.match(source, /因所有权无法核验而未处理/);
  assert.match(source, /9008 备份恢复检查已阻断/);
  assert.match(source, /为保护现有文件，9008 读写入口保持禁用/);
  assert.match(source, /disabled=\{recoveryBlocked \|\| edlBusy\}/);
  assert.match(preload, /backupRecoveryStatus: \(\) => invoke\("edl:backup-recovery-status"\)/);
  assert.match(ipc, /"edl:backup-recovery-status"/);
});
