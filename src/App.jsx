import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  IconAlertTriangle,
  IconArrowLeft,
  IconArrowsExchange,
  IconBattery4,
  IconBell,
  IconBrandAndroid,
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconCircleCheck,
  IconClock,
  IconCopy,
  IconCpu,
  IconDatabase,
  IconDeviceDesktop,
  IconDeviceMobile,
  IconDownload,
  IconFolder,
  IconHome,
  IconInfoCircle,
  IconLayoutGrid,
  IconLoader2,
  IconLock,
  IconMaximize,
  IconMinus,
  IconMoon,
  IconPackage,
  IconPlugConnected,
  IconPower,
  IconRefresh,
  IconRotate,
  IconScreenShare,
  IconSettings,
  IconShieldCheck,
  IconSun,
  IconTool,
  IconUsb,
  IconWifi,
  IconWifiOff,
  IconX,
} from "@tabler/icons-react";
import { desktopApi as getDesktopApi, discoverDevices, loadDeviceDetails, selectPreferredDiscoveredDevice } from "./lib/desktop-api.js";
import { createOperationResultTarget, formatTaskNotificationBody, normalizeSessionResult, removeSessionResults, upsertSessionResult } from "./lib/session-results.js";
import { supportsMirrorAudio } from "./lib/mirror-support.js";
import { createAdbOperationTarget, resolveAdbOperationTarget } from "./lib/operation-target.js";
import { matchesEdlSelection } from "./lib/edl-context.js";
import { defaultFastbootSlot } from "./lib/fastboot-slot.js";
import {
  ONBOARDING_KEY,
  RISK_CONFIRMATION_KEY,
  RISK_TEXT,
  RISK_TEXT_VERSION,
  createOnboardingRecord,
  createRiskConfirmationRecord,
  isOnboardingRecordValid,
  isRiskConfirmationValid,
} from "../shared/first-run.js";
import { removeWirelessFavorite, sortWirelessFavorites, upsertWirelessFavorite } from "./lib/wireless-favorites.js";
import { formatStorageRegionLabel } from "./lib/storage-labels.js";
import { buildEdlHardwareCandidate, serializeEdlHardwareCandidate } from "./lib/edl-hardware-candidate.js";
import { matchesFastbootRebootTarget, selectRebootCandidate } from "../desktop/core/reboot-detection.mjs";
import supportedModelCatalog from "../desktop/config/supported-models.json";

const THEME_KEY = "ls-android-devicehelper.theme";
const WIRELESS_FAVORITES_KEY = "ls-android-devicehelper.wireless-favorites";
const WIRELESS_PAIR_HISTORY_KEY = "ls-android-devicehelper.wireless-pair-history";
const DRIVER_LABELS = Object.freeze({
  "qcom-userspace": "Qualcomm 用户态驱动",
  qdloader: "Qualcomm QDLoader 9008 驱动",
  "google-usb": "Google ADB / Fastboot 驱动",
  "qualcomm-userspace": "Ubuntu Qualcomm 用户态驱动",
});
const USB_DRIVER_MODE_LABELS = Object.freeze({ adb: "ADB", fastboot: "Fastboot", edl: "9008" });
const USB_DRIVER_RECOMMENDATIONS = Object.freeze({
  ready: "驱动正常",
  "vendor-driver-active": "驱动正常 · 当前使用厂商驱动",
  "install-google-driver": "当前无驱动 · 可安装 Google 驱动",
  "install-vendor-driver": "当前无驱动 · 需要厂商驱动",
  "install-qualcomm-driver": "当前无驱动 · 需要 Qualcomm 9008 驱动",
});

function readStoredList(key) {
  if (typeof window === "undefined") return [];
  try {
    const value = JSON.parse(window.localStorage.getItem(key) || "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function readStoredObject(key) {
  if (typeof window === "undefined") return null;
  try {
    const value = JSON.parse(window.localStorage.getItem(key) || "null");
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

function readStoredTheme() {
  if (typeof window === "undefined") return "system";
  const value = window.localStorage.getItem(THEME_KEY);
  return ["system", "light", "dark"].includes(value) ? value : "system";
}

function hasPreviewFlag(name) {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get(name) === "1";
}

const ONBOARDING_STEPS = Object.freeze([
  {
    id: "usb-debugging",
    eyebrow: "ADB 有线连接",
    title: "开启 USB 调试并完成设备授权",
    icon: IconUsb,
    description: "在设备开发者选项中开启 USB 调试，使用数据线连接电脑，并在手机端确认本机调试授权。",
    points: ["应用仅会将状态为“ADB 已授权”的设备用于安装、投屏和模式切换。", "设备显示“未授权”时，请解锁手机并处理 RSA 授权提示。", "设备持续离线或 ADB 服务冲突时，应用不会未经确认重启外部 ADB 服务。"],
    note: "连接后仍需手动点击“刷新”；即使只有一台设备，应用也不会自动选中。",
  },
  {
    id: "wireless-pairing",
    eyebrow: "ADB 无线调试",
    title: "使用配对码或 IP:Port 连接",
    icon: IconWifi,
    description: "电脑和手机应处于可互通的局域网。Android 无线调试中的配对端口与连接端口可能不同。",
    points: ["配对码模式需要填写手机展示的配对 IP、端口和 6 位配对码。", "已开启连接端口的设备可直接使用 IP:Port 连接。", "常用地址可收藏、添加备注并一键重连，最多保存 20 条。"],
    note: "应用只保存配对端点和收藏地址，不保存配对码；收藏内容不加密。",
  },
  {
    id: "bootloader",
    eyebrow: "BOOTLOADER / FASTBOOTD",
    title: "理解两种 Fastboot 模式",
    icon: IconArrowsExchange,
    description: "Bootloader Fastboot 与用户空间 Fastbootd 是不同模式，界面会分别显示并使用对应的重启目标。",
    points: ["切换模式时设备会暂时断开，应用使用 30 秒窗口自动关联同一物理设备。", "V1 不提供 Bootloader 解锁；锁定设备可能拒绝分区刷写。", "刷入错误分区或不兼容镜像可能导致设备无法启动。"],
    note: "Fastboot 刷写任务不可取消；同一 Fastboot 设备同一时间只允许执行一个任务。",
  },
  {
    id: "edl-risk",
    eyebrow: "QUALCOMM 9008",
    title: "9008 仅面向已验证机型",
    icon: IconTool,
    description: "进入 9008 前必须从 35 个正式支持目录中预选机型，并使用 Programmer 完成 Sahara 握手和 Firehose 硬件复核。",
    points: ["不在支持目录中的设备禁止执行 adb reboot edl。", "硬件不匹配、无法取得可信产品代号或 Programmer 握手失败时，禁止任何读写。", "9008 刷写与备份全局仅允许单台设备执行，过程中不可取消。"],
    note: "失败后本次 9008 会话立即结束，请按提示手动长按设备电源键重启。下一步必须完成逐字风险确认后才能进入应用。",
  },
]);

const navItems = [
  { id: "device", label: "设备", icon: IconDeviceMobile },
  { id: "adb", label: "ADB", icon: IconBrandAndroid },
  { id: "fastboot", label: "Fastboot", icon: IconArrowsExchange },
  { id: "edl", label: "9008", icon: IconTool, danger: true },
  { id: "settings", label: "设置", icon: IconSettings },
];

const TASK_SLOT_TYPES = new Set(["apk-install", "fastboot-flash", "edl-flash", "edl-backup", "mirror"]);
const TASK_TYPE_LABELS = Object.freeze({
  "apk-install": "APK 安装",
  "adb-reboot": "ADB 重启",
  "fastboot-flash": "Fastboot 刷写",
  "fastboot-reboot": "Fastboot 重启",
  "driver-install": "驱动安装",
  mirror: "设备投屏",
  "edl-probe": "9008 硬件复核",
  "edl-scan": "9008 分区扫描",
  "edl-backup": "9008 全分区备份",
  "edl-flash": "9008 刷写",
});

function taskTypeLabel(type) {
  return TASK_TYPE_LABELS[type] || type || "后台任务";
}

function taskConsumesSlot(typeOrKind) {
  if (TASK_SLOT_TYPES.has(typeOrKind)) return true;
  return ["APK 安装", "Fastboot 刷写", "9008 备份", "9008 分区刷写", "9008 整包刷写", "scrcpy", "设备投屏"].includes(typeOrKind);
}

function formatTaskError(error) {
  const message = String(error?.message || "未知错误").trim();
  const details = [message];
  if (error?.exitCode !== null && error?.exitCode !== undefined && !message.includes(`退出码：${error.exitCode}`)) {
    details.push(`工具退出码：${error.exitCode}`);
  }
  if (error?.timedOut === true && !message.includes("超时")) details.push("命令执行超时");
  for (const [label, value] of [["命令输出", error?.output], ["标准输出", error?.stdout], ["错误输出", error?.stderr]]) {
    const text = String(value || "").trim();
    if (text && !details.some((entry) => entry.includes(text))) details.push(`${label}：\n${text}`);
  }
  const hardwareFacts = [
    ["EDL Chip ID", error?.facts?.edlChipId],
    ["Sahara / Firehose HWID", error?.facts?.hwid],
    ["Sahara / Firehose Chip / MSM ID", error?.facts?.chipId],
    ["Board ID", error?.facts?.boardId],
    ["存储类型", error?.facts?.storageType],
    ["扇区大小", error?.facts?.sectorSize],
    ["物理区域数", error?.facts?.numLuns],
  ].filter(([, value]) => value !== null && value !== undefined && String(value).trim());
  if (hardwareFacts.length > 0) {
    details.push(`检测到的 9008 硬件信息（仅用于建立匹配规则，当前任务未获读写授权）：\n${hardwareFacts.map(([label, value]) => `${label}：${value}`).join("\n")}`);
  }
  return details.join("\n\n");
}

function backupCleanupDetail(error) {
  if (error?.backupCleanup?.status === "deleted") return "不完整目录已删除";
  if (error?.backupCleanup?.status === "deferred") return "不完整目录未能立即删除，将在下次启动时重试";
  return "不完整目录清理状态未确认，请检查错误详情";
}

function shortCompletedTime(value) {
  const text = String(value || "");
  return text.match(/\b\d{1,2}:\d{2}(?::\d{2})?\b/)?.[0] || "刚刚";
}

const mockDeviceList = [
  {
    id: "nx809j",
    serial: "9125258103D6",
    name: "NX809J",
    displayName: "红魔11 Pro",
    sub: "CANOE-2-AC · ADB",
    meta: "USB 有线",
    mode: "adb",
    transport: "usb",
    state: "device",
    online: true,
    usbTopology: "1-2",
    icon: IconUsb,
  },
  {
    id: "nx709j",
    serial: "192.168.1.127:5555",
    name: "NX709J",
    displayName: "NX709J",
    sub: "192.168.1.127:5555",
    meta: "无线设备",
    mode: "adb",
    transport: "wireless",
    state: "offline",
    online: false,
    icon: IconWifi,
  },
];

const mockNx809jDetails = {
  serial: "9125258103D6",
  model: "NX809J",
  product: "CANOE-2-AC",
  deviceCode: "CANOE-2-AC",
  androidVersion: "16",
  apiLevel: 36,
  soc: "SM8850",
  storageType: "UFS",
  ipAddress: null,
  slot: "A",
  bootloader: "locked",
  batteryLevel: 82,
};

const mockApkInspection = {
  target: {
    appName: "LS 工具助手",
    packageName: "com.ls.devicehelper",
    versionName: "1.0.0",
    versionCode: 100,
    minSdkVersion: 26,
    targetSdkVersion: 35,
    launcherActivity: "com.ls.devicehelper.MainActivity",
    icon: null,
    signature: { schemes: ["v2", "v3"], sha256: "7A:42:9F:13:2D:AB:78:15:62:40:99:AC:55:34:87:B1" },
  },
  installed: { found: true, user: 0, versionName: "0.9.2", versionCode: 92, signature: { sha256: "7A:42:9F:13:2D:AB:78:15:62:40:99:AC:55:34:87:B1" } },
  installedQueryError: null,
  signatureMatch: true,
  versionRelation: "upgrade",
  user: 0,
};

const mockEdlPartitionScan = {
  deviceId: "mock-edl-device",
  verificationToken: "mock-verification-token",
  scanToken: "mock-partition-scan",
  modelCode: "NX809J",
  storageType: "UFS",
  numLuns: 2,
  sectorSize: 4096,
  partitions: [
    { id: "lun0:xbl", index: 1, name: "xbl", lun: 0, startSector: 6, sectors: 1536, sectorSize: 4096, sizeBytes: 6291456, backup: { category: "included", selected: true, mutable: true, reason: "中兴家族工具箱默认选择" } },
    { id: "lun0:boot", index: 2, name: "boot", lun: 0, startSector: 1542, sectors: 24576, sectorSize: 4096, sizeBytes: 100663296, backup: { category: "included", selected: true, mutable: true, reason: "中兴家族工具箱默认选择" } },
    { id: "lun0:persist", index: 3, name: "persist", lun: 0, startSector: 26118, sectors: 8192, sectorSize: 4096, sizeBytes: 33554432, backup: { category: "included", selected: true, mutable: true, reason: "中兴家族工具箱默认选择" } },
    { id: "lun1:userdata", index: 1, name: "userdata", lun: 1, startSector: 6, sectors: 1048576, sectorSize: 4096, sizeBytes: 4294967296, backup: { category: "excluded", selected: false, mutable: true, reason: "中兴家族工具箱 1.2.8-beta2 默认取消选择" } },
    { id: "lun1:last_parti", index: 2, name: "last_parti", lun: 1, startSector: 1048582, sectors: 1, sectorSize: 4096, sizeBytes: 4096, backup: { category: "excluded", selected: false, mutable: true, reason: "中兴家族工具箱 1.2.8-beta2 默认取消选择" } },
    { id: "lun1:reserved", index: 3, name: "reserved", lun: 1, startSector: 1048583, sectors: 0, sectorSize: 4096, sizeBytes: 0, backup: { category: "unavailable", selected: false, mutable: false, reason: "空分区或分区长度无效" } },
    { id: "lun1:super", index: 4, name: "super", lun: 1, startSector: 1048584, sectors: 524288, sectorSize: 4096, sizeBytes: 2147483648, backup: { category: "excluded", selected: false, mutable: true, reason: "默认备份 super 内逻辑分区，避免重复读取物理容器" } },
    { id: "logical:system_a", index: 1, name: "system_a", lun: 1, startSector: 1048840, sectors: 262144, sectorSize: 4096, sizeBytes: 1073741824, logical: true, parentSuper: "lun1:super", extentMappings: [{ type: "linear" }, { type: "linear" }], backup: { category: "included", selected: true, mutable: true, reason: "中兴家族工具箱默认选择" } },
    { id: "logical:vendor_a", index: 2, name: "vendor_a", lun: 1, startSector: 1310984, sectors: 65536, sectorSize: 4096, sizeBytes: 268435456, logical: true, parentSuper: "lun1:super", extentMappings: [{ type: "linear" }], backup: { category: "included", selected: true, mutable: true, reason: "中兴家族工具箱默认选择" } },
  ],
};

function IconButton({ label, children, onClick, className = "" }) {
  return (
    <button className={`icon-button ${className}`} type="button" aria-label={label} title={label} onClick={onClick}>
      {children}
    </button>
  );
}

function Modal({ title, eyebrow, children, onClose, width = "560px" }) {
  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={onClose}>
      <section className="modal" role="dialog" aria-modal="true" aria-label={title} style={{ "--modal-width": width }} onMouseDown={(event) => event.stopPropagation()}>
        <header className="modal-header">
          <div>
            {eyebrow && <span className="modal-eyebrow">{eyebrow}</span>}
            <h2>{title}</h2>
          </div>
          <IconButton label="关闭" onClick={onClose}><IconX size={18} /></IconButton>
        </header>
        {children}
      </section>
    </div>
  );
}

function Toggle({ checked, onChange, label, hint, disabled = false }) {
  return (
    <label className="toggle-row">
      <span>
        <strong>{label}</strong>
        {hint && <small>{hint}</small>}
      </span>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <span className="toggle" aria-hidden="true"><i /></span>
    </label>
  );
}

function AppNav({ active, onSelect }) {
  return (
    <aside className="app-nav">
      <div className="brand">
        <img src="/assets/ls-logo.png" alt="AndroidDrviceHelper" />
        <div><strong>AndroidDrviceHelper</strong><span>安卓设备调试助手</span></div>
      </div>

      <nav aria-label="主导航">
        {navItems.map((item) => {
          const NavIcon = item.icon;
          return (
            <button key={item.id} type="button" className={`nav-item ${active === item.id ? "active" : ""} ${item.danger ? "danger-nav" : ""}`} onClick={() => onSelect(item.id)}>
              <NavIcon size={19} stroke={1.9} />
              <span>{item.label}</span>
              {active === item.id && <i />}
            </button>
          );
        })}
      </nav>

      <div className="nav-footer">
        <div className="version"><span>V1.0.0</span><small>工具组件已就绪</small></div>
      </div>
    </aside>
  );
}

function deviceStatusText(device) {
  if (device.mode === "fastboot") return "Fastboot 已连接";
  if (device.mode === "edl") return "Qualcomm 9008";
  if (device.state === "device") return "ADB 已授权";
  if (device.state === "unauthorized") return "ADB 未授权";
  if (device.state === "offline") return "ADB 离线";
  return device.state || "状态未知";
}

function DevicePanel({ devices, selected, onSelect, onRefresh, refreshing, theme, onTheme, maximized, onWindowControl, onOpenNotifications }) {
  const onlineCount = devices.filter((device) => device.online).length;
  return (
    <aside className="device-panel">
      <header className="panel-heading">
        <div><h2>设备</h2><span>{onlineCount} 台在线</span></div>
        <IconButton label="手动刷新设备" onClick={onRefresh} className={refreshing ? "spinning" : ""}>
          <IconRefresh size={18} />
        </IconButton>
      </header>

      <div className="device-list">
        {devices.length === 0 && <div className="device-list-empty">点击刷新发现设备</div>}
        {devices.map((device) => {
          const DeviceIcon = device.mode === "edl" ? IconTool : device.transport === "wireless" ? IconWifi : IconUsb;
          return (
            <button key={device.id} className={`device-card ${selected === device.id ? "selected" : ""}`} type="button" role="tab" aria-selected={selected === device.id} title={device.displayName === device.name ? device.name : `${device.displayName} · ${device.name}`} onClick={() => onSelect(device.id)}>
              <span className={`device-kind ${device.online ? "online" : "offline"}`}><DeviceIcon size={21} /></span>
              <span className="device-copy"><strong><span className="device-display-name">{device.displayName}</span>{device.displayName !== device.name && <span className="device-model"> · {device.name}</span>}{device.transport === "wireless" && <span className="device-wireless">（无线）</span>}</strong><small>{deviceStatusText(device)}</small></span>
              <DeviceIcon className="device-side-icon" size={18} />
            </button>
          );
        })}
      </div>
      <TitleBar theme={theme} onTheme={onTheme} maximized={maximized} onWindowControl={onWindowControl} onOpenNotifications={onOpenNotifications} />
    </aside>
  );
}

function TitleBar({ theme, onTheme, maximized, onWindowControl, onOpenNotifications }) {
  const ThemeIcon = theme === "dark" ? IconSun : theme === "light" ? IconMoon : IconDeviceDesktop;
  return (
    <header className="title-bar">
      <span />
      <div>
        <IconButton label={`主题：${theme}`} onClick={onTheme}><ThemeIcon size={17} /></IconButton>
        <IconButton label="打开任务通知" onClick={onOpenNotifications}><IconBell size={17} /></IconButton>
        <i className="window-divider" />
        <IconButton label="最小化" onClick={() => onWindowControl("minimize")}><IconMinus size={16} /></IconButton>
        <IconButton label={maximized ? "还原窗口" : "最大化"} onClick={() => onWindowControl("toggle-maximize")}><IconMaximize size={15} /></IconButton>
        <IconButton label="关闭到系统托盘" onClick={() => onWindowControl("close")}><IconX size={17} /></IconButton>
      </div>
    </header>
  );
}

function TaskPanel({ task, tasks = [], selectedDevice, results = [], onClearResults, onShowResult, collapsed, onToggle, onShowAll }) {
  const runningCount = tasks.length > 0 ? tasks.length : (task?.status === "running" ? 1 : 0);
  const occupiedSlots = tasks.length > 0
    ? tasks.filter((item) => taskConsumesSlot(item.type)).length
    : (task?.status === "running" && taskConsumesSlot(task.kind) ? 1 : 0);
  const backendCurrentTask = tasks[0] ? {
    name: tasks[0].title || taskTypeLabel(tasks[0].type),
    kind: taskTypeLabel(tasks[0].type),
    progress: null,
    step: "执行中",
    status: "running",
    deviceName: tasks[0].deviceKey,
  } : null;
  const currentTask = task?.status === "running" ? task : (backendCurrentTask || task);
  if (collapsed) {
    return (
      <aside className="task-panel collapsed" aria-label="已收起的任务侧栏">
        <IconButton label="展开任务侧栏" className="task-expand-button" onClick={onToggle}><IconChevronLeft size={18} /></IconButton>
        <span className="collapsed-task-icon"><IconClock size={19} /></span>
        {runningCount > 0 && <i className="collapsed-task-badge">{runningCount}</i>}
        <strong>任务</strong>
      </aside>
    );
  }

  return (
    <aside className="task-panel">
      <IconButton label="向右收起任务侧栏" className="task-collapse-button" onClick={onToggle}><IconChevronRight size={18} /></IconButton>
      <section>
        <header className="task-title"><div><h3>当前任务</h3>{runningCount > 0 && <span>{runningCount}</span>}</div><button type="button" onClick={onShowAll}>全部任务</button></header>
        {currentTask ? (
          <article className={`task-card ${currentTask.status}`}>
            <div className="task-card-top">
              <span className="task-icon">{currentTask.status === "done" ? <IconCircleCheck size={18} /> : <IconLoader2 size={18} className="loader" />}</span>
              <div><strong>{currentTask.name}</strong><small>{currentTask.deviceName || "未记录"} · {currentTask.kind}</small></div>
            </div>
            <div className={`progress-track ${currentTask.progress == null ? "indeterminate" : ""}`}><span style={currentTask.progress == null ? undefined : { width: `${currentTask.progress}%` }} /></div>
            <footer><span>{currentTask.status === "done" ? "已完成" : currentTask.step}</span><b>{currentTask.progress == null ? "执行中" : `${currentTask.progress}%`}</b></footer>
          </article>
        ) : (
          <div className="empty-task"><IconClock size={26} /><strong>暂无进行中的任务</strong><span>安装、刷写和投屏任务会显示在这里</span></div>
        )}
      </section>

      <section className="recent-section">
        <header className="task-title"><div><h3>本次会话结果</h3>{results.length > 0 && <span>{results.length}</span>}</div>{results.length > 0 && <button type="button" onClick={onClearResults}>清除全部</button>}</header>
        {results.length > 0 ? (
          <div className="result-list">
            {results.map((result) => (
              <button key={result.id} className={`result-card ${result.tone === "warning" ? "warning" : ""}`} type="button" onClick={() => onShowResult(result)} aria-label={`查看任务结果：${result.title}`}>
                <span>{result.tone === "warning" ? <IconAlertTriangle size={18} /> : <IconCircleCheck size={18} />}</span>
                <div><strong>{result.title}</strong><small>{result.detail}</small></div><em>{shortCompletedTime(result.completedAtText)}</em>
              </button>
            ))}
          </div>
        ) : <p className="result-empty">完成后的任务结果会保留至退出托盘。</p>}
      </section>

      <footer className="task-footer"><span className="pulse-dot" /><span>并行任务名额</span><strong>{occupiedSlots} / 5</strong></footer>
    </aside>
  );
}

function TaskListModal({ tasks, currentTask, onClose }) {
  const fallback = currentTask?.status === "running" ? [{
    id: "local-current-task",
    title: currentTask.name,
    type: currentTask.kind,
    deviceKey: currentTask.deviceName || "当前设备",
    startedAt: null,
  }] : [];
  const items = tasks.length > 0 ? tasks : fallback;
  const occupiedSlots = tasks.length > 0
    ? tasks.filter((item) => taskConsumesSlot(item.type)).length
    : (fallback.some((item) => taskConsumesSlot(item.type)) ? 1 : 0);
  return (
    <Modal title="全部执行中任务" eyebrow="任务中心" onClose={onClose} width="620px">
      <div className="task-list-summary">
        <div><span>执行中</span><strong>{items.length}</strong></div>
        <div><span>并行名额</span><strong>{occupiedSlots} / 5</strong></div>
        <p>安装、刷写、备份和投屏占用并行名额；无线连接、文件推送和模式切换等待不占用名额。</p>
      </div>
      <div className="task-list-modal">
        {items.length === 0 ? <div className="task-list-empty"><IconClock size={26} /><strong>暂无执行中的任务</strong></div> : items.map((item) => (
          <article key={item.id}>
            <span><IconLoader2 className="loader" size={17} /></span>
            <div><strong>{item.title || taskTypeLabel(item.type)}</strong><small>{item.deviceKey} · {taskTypeLabel(item.type)}</small></div>
            <em>{item.startedAt ? new Date(item.startedAt).toLocaleTimeString("zh-CN", { hour12: false, hour: "2-digit", minute: "2-digit" }) : "执行中"}</em>
          </article>
        ))}
      </div>
      <div className="task-list-note"><IconInfoCircle size={16} />刷写和备份任务不可取消；可切换到其他设备页面继续查看。</div>
      <footer className="modal-actions"><button type="button" className="button-primary" onClick={onClose}>完成</button></footer>
    </Modal>
  );
}

function ActionCard({ icon: ActionIcon, title, description, tone = "blue", onClick, disabled }) {
  return (
    <button type="button" className={`action-card ${tone}`} onClick={onClick} disabled={disabled}>
      <span className="action-icon"><ActionIcon size={22} stroke={1.8} /></span>
      <span><strong>{title}</strong><small>{description}</small></span>
      <IconArrowLeft className="action-arrow" size={17} />
    </button>
  );
}

function DeviceOverview({ device, details, catalogModel, loadingDetails, onInstall, onMirror, onFastboot, onEdl, onAdbRecovery, mirrorActive, busy }) {
  if (!device) {
    return (
      <main className="main-content offline-view">
        <div className="offline-illustration"><IconDeviceMobile size={42} /></div>
        <h1>请选择设备</h1>
        <p>点击顶部“刷新”发现 ADB、Fastboot 和 9008 设备；应用不会自动选中单台设备。</p>
      </main>
    );
  }

  if (device.mode !== "adb" || !device.online) {
    return (
      <main className="main-content offline-view">
        <div className="offline-illustration">{device.mode === "edl" ? <IconTool size={42} /> : device.mode === "fastboot" ? <IconArrowsExchange size={42} /> : <IconWifiOff size={42} />}</div>
        <h1>{device.displayName}</h1>
        <p>{device.mode === "edl" ? "设备处于 Qualcomm 9008 模式，请进入 9008 模块完成机型预选和硬件复核。" : device.mode === "fastboot" ? "设备处于 Fastboot 模式，请进入 Fastboot 模块执行刷写或重启。" : `设备状态：${deviceStatusText(device)}。请完成授权或重新连接。`}</p>
        {device.mode === "adb" && device.state === "offline" && <button type="button" className="secondary-button" onClick={onAdbRecovery}><IconRefresh size={16} />处理 ADB 离线</button>}
      </main>
    );
  }

  const model = details?.model || device.name;
  const title = catalogModel?.name || details?.product || device.displayName;
  const facts = [
    ["设备型号", model || "未获取"],
    ["产品代号", details?.product || "未获取"],
    ["设备代号", details?.deviceCode || details?.product || "未获取"],
    ["Android 版本", loadingDetails ? "读取中…" : details?.androidVersion ? `Android ${details.androidVersion}` : "未获取"],
    ["API Level", Number.isFinite(details?.apiLevel) ? String(details.apiLevel) : "未获取"],
    ["设备序列号", details?.serial || device.serial || "未获取"],
    ["芯片平台", details?.soc || "未获取"],
    ["存储类型", details?.storageType || "未获取"],
    ["当前槽位", details?.slot || "未获取"],
    ["Bootloader 状态", details?.bootloader === "locked" ? "已锁定" : details?.bootloader === "unlocked" ? "已解锁" : "未知"],
    ["电量", Number.isFinite(details?.batteryLevel) ? `${details.batteryLevel}%` : "未获取"],
    ["WLAN IP 地址", details?.ipAddress || "未获取"],
  ];

  return (
    <main className="main-content">
      <section className="device-hero">
        <div className="hero-copy">
          <div className="hero-name"><h1>{title} · {model}</h1></div>
          <p><i />{device.transport === "wireless" ? "无线" : "USB"}&nbsp; · &nbsp;ADB 已授权</p>
        </div>
        <span className="mode-pill">ADB</span>
      </section>

      <section className="device-information">
        <div className="facts-list">
          {facts.map(([label, value]) => <div key={label}><span>{label}</span><strong title={value}>{value}</strong></div>)}
        </div>
      </section>

      <section className="quick-actions">
        <div className="actions-grid">
          <ActionCard icon={mirrorActive ? IconPower : IconScreenShare} title={mirrorActive ? "结束投屏" : "开始投屏"} description="" onClick={onMirror} tone="primary" />
          <ActionCard icon={IconPackage} title="安装 APK" description="" onClick={onInstall} tone="plain" disabled={busy} />
          <ActionCard icon={IconRotate} title="重启至 Fastboot" description="" onClick={onFastboot} tone="plain" disabled={busy} />
        </div>
      </section>

      <section className="danger-area">
        <h2>高风险模式</h2>
        <button className="danger-section" type="button" onClick={onEdl} disabled={busy}>
          <span><IconAlertTriangle size={27} /></span><span><strong>进入 9008</strong><small>仅支持已验证机型，进入前将再次确认</small></span><IconArrowLeft className="danger-arrow" size={20} />
        </button>
      </section>
    </main>
  );
}

function ModuleHeader({ active, title, copy, badge = "NX809J" }) {
  const item = navItems.find((entry) => entry.id === active);
  const ModuleIcon = item?.icon || IconSettings;
  return (
    <header className="module-header">
      <span className={active === "edl" ? "module-icon danger" : "module-icon"}><ModuleIcon size={25} /></span>
      <div><small>AndroidDrviceHelper · {badge}</small><h1>{title}</h1><p>{copy}</p></div>
      <span className={`module-status ${active === "edl" ? "warning" : ""}`}><i />{active === "edl" ? "已支持机型" : "设备在线"}</span>
    </header>
  );
}

function ModuleCard({ title, copy, icon: CardIcon, children, tone = "default", onClick }) {
  return (
    <section className={`module-card ${tone}`}>
      <header><span className="module-card-icon"><CardIcon size={19} /></span><div><h3>{title}</h3>{copy && <p>{copy}</p>}</div></header>
      {children}
      {onClick && <button type="button" className="module-card-action" onClick={onClick}>打开操作 <IconArrowLeft size={15} /></button>}
    </section>
  );
}

function SettingsWorkspace({ content, onBack, theme, onTheme, systemInfo, toolStatuses, driverStatuses, usbDriverDiagnostics, usbDriverDiagnosticsLoading, onRefreshUsbDrivers, installingDriverId, riskRecord, onClearRisk, onInstallDriver, onSelectVendorDriver, onMigrateTools }) {
  const themeOptions = [
    ["system", "跟随系统", IconDeviceDesktop],
    ["light", "浅色", IconSun],
    ["dark", "深色", IconMoon],
  ];
  const availableTools = toolStatuses.filter((tool) => tool.available).length;
  return (
    <main className="main-content module-page settings-page">
      <ModuleHeader active="settings" {...content} badge={`V${systemInfo?.appVersion || "1.0.0"}`} />
      <div className="module-grid settings-grid">
        <ModuleCard title="界面外观" copy="主题选择会立即生效并跨启动保存。" icon={IconSettings}>
          <div className="theme-options" role="radiogroup" aria-label="界面主题">
            {themeOptions.map(([value, label, ThemeIcon]) => (
              <button key={value} type="button" role="radio" aria-checked={theme === value} className={theme === value ? "active" : ""} onClick={() => onTheme(value)}>
                <ThemeIcon size={18} /><span>{label}</span>{theme === value && <IconCheck size={14} />}
              </button>
            ))}
          </div>
        </ModuleCard>
        <ModuleCard title="风险确认" copy="清除后必须重新确认，拒绝确认将退出应用。" icon={IconShieldCheck}>
          <div className="risk-record">
            <span className={riskRecord ? "status-dot ready" : "status-dot"} />
            <div><strong>{riskRecord ? "已完成风险确认" : "尚未完成风险确认"}</strong><small>{riskRecord ? `${riskRecord.confirmedAtText} · V${riskRecord.appVersion}` : "高风险功能当前不可用"}</small></div>
            <button type="button" onClick={onClearRisk}>清除并重新确认</button>
          </div>
        </ModuleCard>
        <ModuleCard title="内置工具" copy="工具随应用发布，V1 不提供独立在线更新。" icon={IconTool}>
          <div className="tool-root"><span>当前目录</span><strong title={systemInfo?.toolRoot}>{systemInfo?.toolRoot || "应用运行目录 /tool"}</strong><IconFolder size={16} /></div>
          <div className="tool-status-list">
            {toolStatuses.map((tool) => <div key={tool.name}><span className={tool.available ? "ready" : "missing"}>{tool.available ? <IconCircleCheck size={14} /> : <IconAlertTriangle size={14} />}</span><strong>{tool.name.toUpperCase()}</strong><small title={tool.path || tool.error}>{tool.available ? tool.path : tool.error || "未找到"}</small><em>{tool.available ? "可用" : "缺失"}</em></div>)}
          </div>
          <div className="tool-card-footer"><span className={`tool-summary ${availableTools === toolStatuses.length ? "ready" : "warning"}`}>{availableTools} / {toolStatuses.length} 个核心组件可用</span><button type="button" onClick={onMigrateTools}><IconFolder size={14} />迁移工具目录</button></div>
          {systemInfo?.toolWritable === false && <div className="warning-inline"><IconAlertTriangle size={16} /><span>当前 /tool 目录只读，请迁移至可写目录后继续。</span></div>}
        </ModuleCard>
        <ModuleCard title="设备驱动" copy="驱动安装器可单独请求系统权限，应用本体不提权。" icon={IconPlugConnected}>
          <div className="driver-list">
            {driverStatuses.map((driver) => <div key={driver.id}><span className={driver.available ? "ready" : "missing"}>{driver.available ? <IconCircleCheck size={15} /> : <IconAlertTriangle size={15} />}</span><div><strong>{DRIVER_LABELS[driver.id] || driver.id}</strong><small>{driver.available ? "安装包已内置" : "当前安装包中缺失"}</small></div><button type="button" disabled={!driver.available || Boolean(installingDriverId)} onClick={() => onInstallDriver(driver.id)}>{installingDriverId === driver.id ? "正在安装…" : driver.id === "qualcomm-userspace" ? "查看命令" : driver.id === "google-usb" ? "安装驱动" : "打开安装器"}</button></div>)}
            {driverStatuses.length === 0 && <p>当前平台未提供可安装驱动。</p>}
          </div>
          {usbDriverDiagnostics?.supported && <section className="usb-driver-diagnostics" aria-label="当前连接设备驱动状态">
            <header><div><strong>当前连接设备</strong><small>只读检查 Windows 即插即用状态，不请求管理员权限</small></div><button type="button" disabled={usbDriverDiagnosticsLoading} onClick={onRefreshUsbDrivers}>{usbDriverDiagnosticsLoading ? <IconLoader2 className="loader" size={14} /> : <IconRefresh size={14} />}重新检测</button></header>
            {usbDriverDiagnostics.error
              ? <p className="usb-driver-empty warning"><IconAlertTriangle size={15} />{usbDriverDiagnostics.error}</p>
              : usbDriverDiagnostics.devices.length === 0
                ? <p className="usb-driver-empty">未发现已连接的 Android 或 Qualcomm USB 设备。</p>
                : <div className="usb-driver-device-list">{usbDriverDiagnostics.devices.map((device) => <div key={device.instanceId} className={device.driverAvailable ? "ready" : "missing"}><span>{device.driverAvailable ? <IconCircleCheck size={15} /> : <IconAlertTriangle size={15} />}</span><div><strong>{device.friendlyName}</strong><small title={device.instanceId}>{USB_DRIVER_MODE_LABELS[device.mode] || device.mode} · {device.instanceId}</small></div><em>{USB_DRIVER_RECOMMENDATIONS[device.recommendation] || device.status}</em></div>)}</div>}
            {usbDriverDiagnostics.missingCount > 0 && <div className="warning-inline"><IconAlertTriangle size={16} /><span>检测到 {usbDriverDiagnostics.missingCount} 个设备当前无可用驱动。Google 驱动不兼容时，请使用设备厂商驱动；9008 设备请使用 Qualcomm 驱动。</span></div>}
          </section>}
          {systemInfo?.platform !== "linux" && <button type="button" className="vendor-driver-button" disabled={Boolean(installingDriverId)} onClick={onSelectVendorDriver}><IconFolder size={15} />{installingDriverId === "vendor" ? "正在安装厂商驱动…" : "选择厂商驱动安装包"}</button>}
          <div className="wireless-hint driver-hint"><IconInfoCircle size={16} /><span>{systemInfo?.platform === "linux" ? "应用将复制安装命令并打开终端，由用户主动执行 sudo 命令。" : "Google 驱动不匹配当前设备时，应改用设备厂商提供的驱动。"}</span></div>
        </ModuleCard>
        <ModuleCard title="平台与更新" copy="安装包与工具链按平台分别提供。" icon={IconDownload}>
          <div className="platform-facts"><div><span>当前平台</span><strong>{systemInfo?.platformLabel || "浏览器预览"}</strong></div><div><span>正式支持</span><strong>Windows 11 x64</strong></div><div><span>正式支持</span><strong>Ubuntu 22.04+ x64</strong></div><div><span>更新方式</span><strong>用户手动下载安装新版</strong></div></div>
        </ModuleCard>
      </div>
      <button type="button" className="secondary-button module-back" onClick={onBack}><IconArrowLeft size={17} />返回设备总览</button>
    </main>
  );
}

function FirstUseGuideModal({ onComplete, onExit }) {
  const [stepIndex, setStepIndex] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const step = ONBOARDING_STEPS[stepIndex];
  const StepIcon = step.icon;
  const isLastStep = stepIndex === ONBOARDING_STEPS.length - 1;
  const complete = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onComplete();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <div className="modal-backdrop onboarding-backdrop" role="presentation">
      <section className="modal onboarding-modal" role="dialog" aria-modal="true" aria-label="首次使用引导" style={{ "--modal-width": "760px" }}>
        <header className="onboarding-header">
          <div><small>ANDROIDDRVICEHELPER · 首次使用</small><h2>连接设备前，请先完成使用引导</h2><p>4 个步骤分别说明 ADB 连接、模式切换与刷机风险。完成后还需进行独立风险确认。</p></div>
          <span>{stepIndex + 1}<small>/ {ONBOARDING_STEPS.length}</small></span>
        </header>

        <ol className="onboarding-progress" aria-label="引导进度">
          {ONBOARDING_STEPS.map((item, index) => {
            const ProgressIcon = item.icon;
            return <li key={item.id} className={index === stepIndex ? "active" : index < stepIndex ? "done" : ""} aria-current={index === stepIndex ? "step" : undefined}><span>{index < stepIndex ? <IconCheck size={15} /> : <ProgressIcon size={15} />}</span><strong>{item.eyebrow}</strong></li>;
          })}
        </ol>

        <div className="onboarding-content">
          <span className={step.id === "edl-risk" ? "onboarding-step-icon danger" : "onboarding-step-icon"}><StepIcon size={30} /></span>
          <div className="onboarding-copy">
            <small>{step.eyebrow}</small>
            <h3>{step.title}</h3>
            <p>{step.description}</p>
            <ul>{step.points.map((point) => <li key={point}><IconCircleCheck size={16} /><span>{point}</span></li>)}</ul>
            <div className={step.id === "edl-risk" ? "onboarding-note danger" : "onboarding-note"}><IconInfoCircle size={17} /><span>{step.note}</span></div>
          </div>
        </div>

        <footer className="modal-actions onboarding-actions">
          <button type="button" className="button-quiet onboarding-exit" disabled={submitting} onClick={onExit}>退出应用</button>
          <button type="button" className="button-quiet" disabled={submitting || stepIndex === 0} onClick={() => setStepIndex((current) => Math.max(0, current - 1))}><IconChevronLeft size={16} />上一步</button>
          {isLastStep
            ? <button type="button" className="button-primary" disabled={submitting} onClick={complete}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconShieldCheck size={17} />}{submitting ? "正在保存…" : "进入风险确认"}</button>
            : <button type="button" className="button-primary" onClick={() => setStepIndex((current) => Math.min(ONBOARDING_STEPS.length - 1, current + 1))}>下一步<IconChevronRight size={16} /></button>}
        </footer>
      </section>
    </div>
  );
}

function RiskConsentModal({ appVersion, onConfirm, onDecline }) {
  const [checked, setChecked] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const valid = checked && phrase === RISK_TEXT;
  const submit = async () => {
    if (submittingRef.current || !valid) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm({ acknowledged: checked, phrase });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <div className="modal-backdrop risk-consent-backdrop" role="presentation">
      <section className="modal risk-consent-modal" role="dialog" aria-modal="true" aria-label="使用风险确认" style={{ "--modal-width": "650px" }}>
        <header className="risk-consent-header"><span><IconAlertTriangle size={27} /></span><div><small>首次使用 · V{appVersion || "1.0.0"}</small><h2>请先确认刷机与设备操作风险</h2><p>本工具包含任意分区刷写、Fastboot 与 Qualcomm 9008 操作。错误的镜像、机型或 Programmer 可能造成数据永久丢失、设备变砖或无法启动。</p></div></header>
        <div className="risk-consequences"><strong>确认后代表您已理解：</strong><ul><li>刷写与备份任务执行中不可安全取消。</li><li>第三方刷机包或 Programmer 未经本工具验证时存在额外风险。</li><li>硬件信息不匹配时应用将禁止任何 9008 读写。</li></ul></div>
        <label className="risk-check"><input type="checkbox" checked={checked} disabled={submitting} onChange={(event) => setChecked(event.target.checked)} /><span><IconCheck size={13} /></span><strong>我已阅读并理解上述风险后果</strong></label>
        <label className="risk-input"><span>请逐字输入以下确认文本</span><code>{RISK_TEXT}</code><input autoFocus value={phrase} disabled={submitting} onChange={(event) => setPhrase(event.target.value)} placeholder="在此输入完整确认文本" /></label>
        <footer className="modal-actions"><button type="button" className="button-quiet" disabled={submitting} onClick={onDecline}>拒绝并退出</button><button type="button" className="button-danger" disabled={!valid || submitting} onClick={submit}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconShieldCheck size={17} />}{submitting ? "正在保存…" : "确认并进入应用"}</button></footer>
      </section>
    </div>
  );
}

function TaskResultModal({ result, device: _device, onClose, onCopy, onCopyEdlCandidate }) {
  const status = result?.status || (result?.tone === "warning" ? "失败" : "成功");
  const deviceName = result?.deviceName || "未记录";
  const taskType = result?.kind || "任务类型未记录";
  return (
    <Modal title="任务结果" eyebrow={result?.kind || "本次会话"} onClose={onClose} width={result?.edlHardwareCandidate ? "680px" : "560px"}>
      <div className="task-result-facts"><div><span>任务状态</span><strong>{status}</strong></div><div><span>任务发起设备</span><strong>{deviceName}</strong></div><div><span>任务类型</span><strong>{taskType}</strong></div><div><span>完成时间</span><strong>{result?.completedAtText || "刚刚"}</strong></div></div>
      <div className={`task-result-detail ${result?.tone === "warning" ? "warning" : "success"}`}><span>{result?.tone === "warning" ? <IconAlertTriangle size={23} /> : <IconCircleCheck size={23} />}</span><div><strong>{result?.title || "任务已完成"}</strong><p>{result?.detail || "暂无详细信息"}</p></div></div>
      {result?.edlHardwareCandidate && <div className="edl-candidate-panel"><span><IconShieldCheck size={20} /></span><div><strong>9008 硬件匹配候选配置</strong><p>仅用于人工复核和补充支持矩阵，不会自动应用，也不会授予当前设备读写权限。</p><code>{serializeEdlHardwareCandidate(result.edlHardwareCandidate)}</code></div></div>}
      <footer className="modal-actions"><button type="button" className="button-quiet" onClick={() => onCopy(result)}><IconCopy size={16} />复制详情</button>{result?.edlHardwareCandidate && <button type="button" className="button-quiet" onClick={() => onCopyEdlCandidate(result.edlHardwareCandidate)}><IconCopy size={16} />复制9008候选JSON</button>}<button type="button" className="button-primary" onClick={onClose}>完成</button></footer>
    </Modal>
  );
}

function DriverCommandModal({ command, onClose, onCopyAndOpen }) {
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const submit = async () => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    try {
      await onCopyAndOpen();
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  };
  return (
    <Modal title="安装 Ubuntu 驱动" eyebrow="需要系统权限" onClose={working ? undefined : onClose} width="580px">
      <div className="warning-panel"><IconInfoCircle size={22} /><div><strong>应用不会自行获取管理员权限</strong><p>请复制下方命令，在即将打开的终端中粘贴并由您主动执行。</p></div></div>
      <div className="command-block driver-command"><span>Ubuntu 22.04+ x64</span><code>{command}</code></div>
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={working} onClick={onClose}>取消</button><button type="button" className="button-primary" disabled={working} onClick={submit}>{working ? <IconLoader2 className="loader" size={17} /> : <IconDeviceDesktop size={17} />}{working ? "正在打开…" : "复制命令并打开终端"}</button></footer>
    </Modal>
  );
}

function ReadOnlyToolRootModal({ toolRoot, onChoose, onLater }) {
  const [choosing, setChoosing] = useState(false);
  const choosingRef = useRef(false);
  const choose = async () => {
    if (choosingRef.current) return;
    choosingRef.current = true;
    setChoosing(true);
    try {
      await onChoose();
    } finally {
      choosingRef.current = false;
      setChoosing(false);
    }
  };
  return (
    <Modal title="选择可写工具目录" eyebrow="运行环境检查" onClose={choosing ? undefined : onLater} width="590px">
      <div className="readonly-tool-hero"><span><IconLock size={24} /></span><div><strong>当前工具目录不可写</strong><p>应用检测到内置 /tool 位于只读安装目录。请选择一个可写位置，应用会复制现有工具并切换到新目录。</p></div></div>
      <div className="readonly-tool-path"><span>当前目录</span><strong title={toolRoot}>{toolRoot || "应用运行目录 /tool"}</strong></div>
      <div className="readonly-tool-notes"><div><IconCircleCheck size={16} /><span>复制 ADB、Fastboot、scrcpy、QIL、驱动、Recovery 与 Programmer</span></div><div><IconInfoCircle size={16} /><span>遇到同名文件时逐项选择覆盖、自动重命名、跳过或取消迁移</span></div><div><IconShieldCheck size={16} /><span>不会删除当前内置工具目录；选择“稍后处理”后下次启动仍会提醒</span></div></div>
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={choosing} onClick={onLater}>本次稍后处理</button><button type="button" className="button-primary" disabled={choosing} onClick={choose}>{choosing ? <IconLoader2 className="loader" size={17} /> : <IconFolder size={17} />}{choosing ? "正在读取目录…" : "选择目录并复制"}</button></footer>
    </Modal>
  );
}

function ToolMigrationModal({ plan, onClose, onConfirm }) {
  const [decisions, setDecisions] = useState({});
  const [index, setIndex] = useState(0);
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const conflicts = plan?.conflicts || [];
  const currentConflict = conflicts[index];
  const allResolved = conflicts.every((relativePath) => decisions[relativePath]);
  const choose = (decision) => {
    setDecisions((current) => ({ ...current, [currentConflict]: decision }));
    if (index < conflicts.length - 1) setIndex((current) => current + 1);
  };
  const confirm = async () => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    try {
      await onConfirm(decisions);
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  };
  return (
    <Modal title="迁移工具目录" eyebrow="复制现有 /tool" onClose={working ? undefined : onClose} width="650px">
      <div className="migration-summary"><div><span>源目录</span><strong title={plan?.sourceRoot}>{plan?.sourceRoot}</strong></div><div><span>目标目录</span><strong title={plan?.targetRoot}>{plan?.targetRoot}</strong></div><div><span>文件统计</span><strong>{plan?.totalFiles || 0} 个文件 · {conflicts.length} 个同名冲突</strong></div></div>
      {currentConflict && !allResolved ? <div className="migration-conflict"><header><span>冲突 {index + 1} / {conflicts.length}</span><strong>{currentConflict}</strong></header><p>目标目录已存在同名文件，请选择本文件的处理方式。</p><div><button type="button" onClick={() => choose("overwrite")}>覆盖</button><button type="button" onClick={() => choose("rename")}>保留两者并自动重命名</button><button type="button" onClick={() => choose("skip")}>跳过</button><button type="button" className="cancel" onClick={onClose}>取消全部迁移</button></div></div> : <div className="migration-ready"><IconCircleCheck size={22} /><div><strong>{conflicts.length ? "所有同名文件均已处理" : "目标目录没有同名文件"}</strong><p>复制完成后应用将立即切换到新工具目录，并在下次启动时继续使用。</p></div></div>}
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={working} onClick={onClose}>取消全部迁移</button><button type="button" className="button-primary" disabled={!allResolved || working} onClick={confirm}>{working ? <IconLoader2 className="loader" size={17} /> : <IconFolder size={17} />}开始复制并切换</button></footer>
    </Modal>
  );
}

function EdlProbeModal({ model, device, onClose, onBrowseProgrammer, onConfirm }) {
  const [source, setSource] = useState("built-in");
  const [programmerPath, setProgrammerPath] = useState("");
  const [checked, setChecked] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const thirdPartyReady = source === "built-in" || (programmerPath && checked && phrase === RISK_TEXT);
  const browse = async () => {
    const selectedPath = await onBrowseProgrammer();
    if (selectedPath) setProgrammerPath(selectedPath);
  };
  const confirm = async () => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    try {
      await onConfirm(source === "built-in" ? null : { path: programmerPath, acknowledged: checked, phrase });
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  };
  return (
    <Modal title="Sahara / Firehose 复核" eyebrow="9008 只读握手" onClose={working ? undefined : onClose} width="660px">
      <div className="command-preview"><span>9008 设备</span><strong>{device?.displayName || device?.serial || "未关联"}</strong><span>预选机型</span><strong>{model ? `${model.code} · ${model.name} · ${model.storage}` : "未预选"}</strong></div>
      <div className="programmer-source"><button type="button" disabled={working} className={source === "built-in" ? "active" : ""} onClick={() => setSource("built-in")}><IconShieldCheck size={17} /><span><strong>内置 Programmer</strong><small>旧版已实测可用</small></span></button><button type="button" disabled={working} className={source === "package" ? "active danger" : ""} onClick={() => setSource("package")}><IconFolder size={17} /><span><strong>刷机包 Programmer</strong><small>未经本工具验证</small></span></button></div>
      {source === "package" && <><div className="module-file-row programmer-file"><span><IconTool size={19} /></span><div><strong>{programmerPath ? programmerPath.split(/[\\/]/).pop() : "选择 .mbn 或 .elf"}</strong><small title={programmerPath}>{programmerPath || "仅接受可读的 Programmer 文件"}</small></div><button type="button" disabled={working} onClick={browse}>浏览</button></div><div className="edl-alert compact"><IconAlertTriangle size={22} /><div><strong>第三方 Programmer 未经本工具验证</strong><p>错误 Programmer 可能导致握手失败、设备异常或无法读写。Firehose 硬件复核不匹配时将立即禁止任何读写。</p></div></div><label className="risk-check"><input type="checkbox" checked={checked} disabled={working} onChange={(event) => setChecked(event.target.checked)} /><span><IconCheck size={13} /></span><strong>我已知晓第三方 Programmer 风险并确认继续</strong></label><label className="risk-input"><span>再次输入风险确认文本</span><code>{RISK_TEXT}</code><input value={phrase} disabled={working} onChange={(event) => setPhrase(event.target.value)} /></label></>}
      <div className="wireless-hint"><IconInfoCircle size={16} /><span>本步骤先执行 Sahara 握手，再进入 Firehose 读取 HWID / Chip ID / Board ID 与存储类型；不匹配时不会生成读写授权令牌。</span></div>
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={working} onClick={onClose}>取消</button><button type="button" className="button-danger" disabled={!model || !device || !thirdPartyReady || working} onClick={confirm}>{working ? <IconLoader2 className="loader" size={17} /> : <IconShieldCheck size={17} />}开始握手与硬件复核</button></footer>
    </Modal>
  );
}

function FastbootWorkspace({ content, onBack, device, details, onSelectImage, onFlash, onReboot }) {
  const [partition, setPartition] = useState("boot");
  const [slot, setSlot] = useState(() => defaultFastbootSlot(details?.currentSlot));
  const [imagePath, setImagePath] = useState("");
  const [working, setWorking] = useState(false);
  const [rebooting, setRebooting] = useState("");
  const operationRef = useRef("");
  const connected = device?.mode === "fastboot" && device.online;
  const busy = working || Boolean(rebooting);
  const actualMode = details?.mode || "bootloader";
  const explicitSlot = /_(a|b)$/i.test(partition.trim());
  const imageName = imagePath ? imagePath.split(/[\\/]/).pop() : "未选择 .img 文件";

  useEffect(() => {
    if (!explicitSlot) setSlot(defaultFastbootSlot(details?.currentSlot));
  }, [details?.currentSlot, explicitSlot]);

  const selectImage = async () => {
    if (busy) return;
    const selectedPath = await onSelectImage();
    if (selectedPath) setImagePath(selectedPath);
  };

  const flash = async () => {
    if (operationRef.current) return;
    operationRef.current = "flash";
    setWorking(true);
    try {
      await onFlash({ partition: partition.trim(), slot: explicitSlot ? "current" : slot, imagePath });
    } finally {
      operationRef.current = "";
      setWorking(false);
    }
  };

  const reboot = async (target) => {
    if (operationRef.current) return;
    operationRef.current = `reboot:${target}`;
    setRebooting(target);
    try {
      await onReboot(target);
    } finally {
      operationRef.current = "";
      setRebooting("");
    }
  };

  return (
    <main className="main-content module-page">
      <ModuleHeader active="fastboot" {...content} badge={connected ? `${device.name} · ${actualMode === "fastbootd" ? "Fastbootd" : "Bootloader"}` : "Fastboot"} />
      <div className="mode-tabs">
        <button className={actualMode === "bootloader" ? "active" : ""} type="button" disabled>Bootloader Fastboot</button>
        <button className={actualMode === "fastbootd" ? "active" : ""} type="button" disabled>Fastbootd</button>
        <span>{connected ? `当前设备：${device.name}` : "请选择顶部已连接的 Fastboot 设备"}</span>
      </div>
      <div className="module-grid">
        <ModuleCard title="刷入指定分区" copy="支持 raw / sparse .img；压缩镜像不支持" icon={IconDownload}>
          <div className="module-file-row"><span><IconFolder size={20} /></span><div><strong>{imagePath ? "已选择镜像" : "选择镜像文件"}</strong><small title={imagePath}>{imageName}</small></div><button type="button" disabled={busy} onClick={selectImage}>浏览</button></div>
          <label className="field-label">分区名称<input value={partition} aria-label="分区名称" disabled={busy} onChange={(event) => setPartition(event.target.value)} /></label>
          <div className="partition-presets"><span>常用分区</span>{["abl", "efisp", "boot", "init_boot"].map((name) => <button key={name} type="button" disabled={busy} className={partition === name ? "active" : ""} onClick={() => setPartition(name)}>{name}</button>)}</div>
          <div className={`slot-row ${explicitSlot ? "disabled" : ""}`}><span>{explicitSlot ? "已检测到完整分区后缀，槽位选择已禁用" : "逻辑槽位"}</span>{[["a", "_a"], ["b", "_b"], ["both", "双槽位"]].map(([value, label]) => <button key={value} className={slot === value ? "active" : ""} type="button" disabled={explicitSlot || busy} onClick={() => setSlot(value)}>{label}</button>)}</div>
          <div className="warning-inline"><IconAlertTriangle size={17} /><span>Fastboot 刷写任务不可取消；同一设备不能同时执行多个刷写任务。</span></div>
          <button type="button" className="module-primary" disabled={!connected || !imagePath || !partition.trim() || (!explicitSlot && !slot) || busy} onClick={flash}>{working ? <IconLoader2 size={16} className="loader" /> : <IconDownload size={16} />}{working ? "正在刷入" : "开始刷入"}</button>
        </ModuleCard>
        <ModuleCard title="设备重启" copy="选择目标后执行并等待设备重新出现" icon={IconRotate}>
          <div className="fastboot-device-summary"><span>设备</span><strong>{connected ? device.name : "未选择 Fastboot 设备"}</strong><span>当前槽位</span><strong>{details?.currentSlot || "未知"}</strong><span>Bootloader</span><strong>{details?.bootloader === "unlocked" ? "已解锁" : details?.bootloader === "locked" ? "已锁定" : "未知"}</strong></div>
          <div className="reboot-options">{[["system", "系统"], ["recovery", "Recovery"], ["bootloader", "Bootloader"], ["fastbootd", "Fastbootd"]].map(([target, label]) => <button key={target} type="button" disabled={!connected || busy} onClick={() => reboot(target)}>{rebooting === target ? <IconLoader2 size={14} className="loader" /> : null}{label}</button>)}</div>
          <div className="wireless-hint"><IconInfoCircle size={17} /><span>系统或 Recovery 将等待 ADB 最长 1 分钟；Bootloader 或 Fastbootd 将等待 Fastboot 重新连接。</span></div>
        </ModuleCard>
      </div>
      <button type="button" className="secondary-button module-back" onClick={onBack}><IconArrowLeft size={17} />返回设备总览</button>
    </main>
  );
}

function formatPartitionSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return "未知";
  if (value >= 1024 ** 3) return `${(value / 1024 ** 3).toFixed(value >= 10 * 1024 ** 3 ? 0 : 1)} GB`;
  if (value >= 1024 ** 2) return `${(value / 1024 ** 2).toFixed(value >= 10 * 1024 ** 2 ? 0 : 1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${value} B`;
}

function EdlWorkspace({ content, onBack, onProbe, onScan, onBackup, onFlashPartitionChange, onSelectFlashImage, onFlashPartition, onSelectBuild, onFlashBuild, onBuildPostActionChange, device, model, verification, recoveryNotice, partitionScan, scanLoading, backupRunning, flashPartitionId, flashImagePath, flashInspection, flashRunning, buildPath, buildInspection, buildPostAction, buildRunning }) {
  const [tab, setTab] = useState("backup");
  const [selectedIds, setSelectedIds] = useState(() => new Set());

  useEffect(() => {
    setSelectedIds(new Set((partitionScan?.partitions || []).filter((partition) => partition.backup?.selected).map((partition) => partition.id)));
  }, [partitionScan]);

  const partitionsByLun = useMemo(() => {
    const groups = new Map();
    for (const partition of partitionScan?.partitions || []) {
      if (!groups.has(partition.lun)) groups.set(partition.lun, []);
      groups.get(partition.lun).push(partition);
    }
    return [...groups.entries()].sort(([a], [b]) => a - b);
  }, [partitionScan]);

  const counts = useMemo(() => {
    const partitions = partitionScan?.partitions || [];
    return {
      selected: partitions.filter((partition) => selectedIds.has(partition.id)).length,
      included: partitions.filter((partition) => partition.backup?.category === "included").length,
      excluded: partitions.filter((partition) => partition.backup?.category === "excluded").length,
      unavailable: partitions.filter((partition) => partition.backup?.category === "unavailable").length,
    };
  }, [partitionScan, selectedIds]);

  const flashablePartitions = useMemo(() => (partitionScan?.partitions || []).filter((partition) => partition.logical
    ? !partition.unavailableReason && Array.isArray(partition.extentMappings) && partition.extentMappings.length > 0
    : Number(partition.sectors) > 0), [partitionScan]);
  const logicalPartitionCount = useMemo(() => (partitionScan?.partitions || []).filter((partition) => partition.logical).length, [partitionScan]);
  const recoveryBlocked = Boolean(recoveryNotice?.blocking);
  const edlBusy = scanLoading || backupRunning || flashRunning || buildRunning;

  const togglePartition = (partition) => {
    if (edlBusy || !partition.backup?.mutable) return;
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(partition.id)) {
        next.delete(partition.id);
        return next;
      }
      next.add(partition.id);
      const partitions = partitionScan?.partitions || [];
      if (/^super(?:_[a-z])?$/i.test(partition.name)) {
        for (const candidate of partitions) {
          if (candidate.parentSuper === partition.id || candidate.parentSuper === partition.name) next.delete(candidate.id);
        }
      }
      if (partition.parentSuper) {
        for (const candidate of partitions) {
          if (candidate.id === partition.parentSuper || candidate.name === partition.parentSuper) next.delete(candidate.id);
        }
      }
      return next;
    });
  };

  const verificationCopy = verification
    ? `HWID ${verification.facts?.hwid || verification.facts?.chipId || verification.facts?.edlChipId || "已读取"} · ${verification.facts?.storageType || model?.storage}`
    : model ? `${model.soc} · ${model.storage} · 内置 Programmer 旧版实测可用${device?.chipId ? ` · EDL Chip ID ${device.chipId}` : ""}` : "必须先从 35 个正式支持目录中预选机型";

  return (
    <main className="main-content module-page">
      <ModuleHeader active="edl" {...content} badge={`${model?.code || "未预选"} · QIL`} />
      {recoveryNotice && <div className={`edl-recovery-notice ${recoveryNotice.blocking ? "blocking" : "warning"}`} role="alert"><IconAlertTriangle size={18} /><div><strong>{recoveryNotice.blocking ? "9008 备份恢复检查已阻断" : "9008 备份恢复需要处理"}</strong><span>{recoveryNotice.message}</span></div></div>}
      <div className="supported-strip"><span><IconShieldCheck size={19} /></span><div><strong>{model ? `${model.code} · ${model.name}` : "尚未预选已支持机型"}</strong><small>{verificationCopy}</small></div><em>{verification ? "Firehose 已复核" : model ? "等待 Firehose 复核" : "禁止读写"}</em></div>
      <div className="module-tabs"><button className={tab === "backup" ? "active" : ""} type="button" disabled={edlBusy} onClick={() => setTab("backup")}>全分区备份</button><button className={tab === "flash" ? "active" : ""} type="button" disabled={edlBusy} onClick={() => setTab("flash")}>分区刷入</button><button className={tab === "package" ? "active" : ""} type="button" disabled={edlBusy} onClick={() => setTab("package")}>整包刷入</button></div>
      <div className="module-grid single">
        {tab === "backup" ? (
          <ModuleCard title="字库备份" copy="自动识别 eMMC / UFS 与全部可用 LUN，按 GPT 生成独立镜像。" icon={IconDatabase} tone="danger">
            <div className="backup-summary"><div><span>扫描状态</span><strong>{partitionScan ? `${partitionScan.numLuns} 个 LUN · ${partitionScan.partitions.length} 个分区` : "等待扫描"}</strong></div><div><span>默认选择</span><strong>完全复刻中兴工具箱 1.2.8-beta2</strong></div><div><span>完成后校验</span><strong>自动复核 · JSON + SHA256SUMS</strong></div></div>
            {!verification ? (
              <button type="button" className="module-danger" disabled={recoveryBlocked || edlBusy} onClick={onProbe}><IconShieldCheck size={16} />开始 Sahara / Firehose 复核</button>
            ) : !partitionScan ? (
              <div className="edl-scan-start"><div className="wireless-hint"><IconInfoCircle size={17} /><span>将读取各 LUN 主 GPT，仅生成分区选择清单，不会写入设备。</span></div><button type="button" className="module-danger" disabled={edlBusy} onClick={onScan}>{scanLoading ? <IconLoader2 size={16} className="loader" /> : <IconDatabase size={16} />}{scanLoading ? "正在读取 GPT" : "扫描 GPT 与分区"}</button></div>
            ) : (
              <div className="edl-partition-scan">
                <div className="partition-scan-toolbar"><div><strong>分区选择</strong><span>已选 {counts.selected} · 默认包含 {counts.included} · 默认排除 {counts.excluded} · 不可备份 {counts.unavailable}</span></div><button type="button" disabled={edlBusy} onClick={onScan}><IconRefresh size={15} />重新扫描</button></div>
                <div className="partition-table" role="table" aria-label="9008 分区备份选择">
                  {partitionsByLun.map(([lun, partitions]) => (
                    <section className="partition-lun" key={lun}>
                      <header><strong>{formatStorageRegionLabel(partitionScan.storageType, lun)}</strong><span>{partitions.length} 个 GPT 分区</span></header>
                      {partitions.map((partition) => {
                        const checked = selectedIds.has(partition.id);
                        const category = partition.backup?.category || "unavailable";
                        const categoryLabel = category === "included" ? "默认包含" : category === "excluded" ? "默认排除" : "不可备份";
                        return <label className={`partition-row ${category}`} key={partition.id} title={partition.backup?.reason}><input type="checkbox" checked={checked} disabled={!partition.backup?.mutable || edlBusy} onChange={() => togglePartition(partition)} /><span className="partition-check"><IconCheck size={12} /></span><strong>{partition.name}</strong><code>{partition.logical ? `SUPER · ${partition.extentMappings?.length || 0} extents` : `LUN ${partition.lun} · ${partition.startSector}`}</code><span>{formatPartitionSize(partition.sizeBytes)}</span><em>{categoryLabel}</em></label>;
                      })}
                    </section>
                  ))}
                </div>
                <div className="warning-inline"><IconAlertTriangle size={17} /><span>备份任务不可取消；失败时立即清理不完整目录，无法删除时将在下次启动重试。默认同时读取各 LUN 主、备 GPT。</span></div>
                <button type="button" className="module-danger" disabled={counts.selected === 0 || edlBusy} onClick={() => onBackup([...selectedIds])}>{backupRunning ? <IconLoader2 size={16} className="loader" /> : <IconFolder size={16} />}{backupRunning ? "正在备份，禁止取消" : `选择目录并备份 ${counts.selected} 个分区`}</button>
              </div>
            )}
          </ModuleCard>
        ) : tab === "flash" ? (
          <ModuleCard title="9008 分区刷入" copy="支持 GPT 物理分区与 dynamic super 逻辑分区；支持 raw / sparse .img。" icon={IconDownload} tone="danger">
            {!verification ? (
              <button type="button" className="module-danger" disabled={recoveryBlocked || edlBusy} onClick={onProbe}><IconShieldCheck size={16} />开始 Sahara / Firehose 复核</button>
            ) : !partitionScan ? (
              <div className="edl-scan-start"><div className="wireless-hint"><IconInfoCircle size={17} /><span>刷写前必须读取当前设备 GPT，并以实际分区范围作为目标地址。</span></div><button type="button" className="module-danger" disabled={edlBusy} onClick={onScan}>{scanLoading ? <IconLoader2 size={16} className="loader" /> : <IconDatabase size={16} />}{scanLoading ? "正在读取 GPT" : "扫描 GPT 与分区"}</button></div>
            ) : (
              <div className="edl-flash-form">
                <label className="field-label">目标分区<select value={flashPartitionId} disabled={edlBusy} onChange={(event) => onFlashPartitionChange(event.target.value)}><option value="">请选择分区</option>{flashablePartitions.map((partition) => <option key={partition.id} value={partition.id}>{partition.name} · {partition.logical ? `SUPER · ${partition.extentMappings.length} extents` : `LUN ${partition.lun}`} · {formatPartitionSize(partition.sizeBytes)}</option>)}</select></label>
                <div className="module-file-row"><span><IconFolder size={20} /></span><div><strong>{flashImagePath ? "已选择 .img 镜像" : "选择分区镜像"}</strong><small title={flashImagePath}>{flashImagePath ? flashImagePath.split(/[\\/]/).pop() : "raw image / Android sparse image"}</small></div><button type="button" disabled={!flashPartitionId || edlBusy} onClick={onSelectFlashImage}>浏览</button></div>
                {flashInspection && <div className="flash-inspection"><div><span>镜像格式</span><strong>{flashInspection.image?.format === "sparse" ? "Android sparse" : "Raw image"}</strong></div><div><span>镜像大小</span><strong>{formatPartitionSize(flashInspection.image?.expandedSize)}</strong></div><div><span>分区容量</span><strong>{formatPartitionSize(flashInspection.partition?.capacity)}</strong></div><div><span>写入位置</span><strong>{flashInspection.partition?.logical ? `SUPER · ${flashInspection.partition.logicalWriteRegions || flashInspection.partition.extentMappings?.length || 0} 个写入区域` : `LUN ${flashInspection.partition?.lun} · sector ${flashInspection.partition?.startSector}`}</strong></div></div>}
                {flashInspection?.warnings?.length > 0 && <div className="flash-warning-list inline">{flashInspection.warnings.map((warning) => <div key={warning.code}><IconAlertTriangle size={16} /><span>{warning.message}</span></div>)}</div>}
                {logicalPartitionCount > 0 && <div className="wireless-hint"><IconInfoCircle size={17} /><span>检测到 {logicalPartitionCount} 个 dynamic super 逻辑分区。写入时根据当前 liblp 元数据生成多 extent rawprogram；sparse 的 DONT_CARE 区域保持不写。</span></div>}
                <div className="warning-inline"><IconAlertTriangle size={17} /><span>刷写任务不可取消；任务失败将结束本次 9008 会话，并提示手动长按电源键重启。</span></div>
                <button type="button" className="module-danger" disabled={!flashInspection || edlBusy} onClick={onFlashPartition}>{flashRunning ? <IconLoader2 size={16} className="loader" /> : <IconDownload size={16} />}{flashRunning ? "正在刷入，禁止取消" : "开始刷入"}</button>
              </div>
            )}
          </ModuleCard>
        ) : (
          <ModuleCard title="9008 整包刷入" copy="必须先取得可信产品代号并完成 Firehose 硬件复核。" icon={IconTool} tone="danger">
            {!verification ? <button type="button" className="module-danger" disabled={recoveryBlocked || edlBusy} onClick={onProbe}><IconShieldCheck size={16} />开始 Sahara / Firehose 复核</button> : <>
              <div className="module-file-row"><span><IconFolder size={20} /></span><div><strong>{buildPath ? "已选择 QIL / QFIL 目录包" : "选择 QIL / QFIL 目录包"}</strong><small title={buildPath}>{buildPath ? buildPath.split(/[\\/]/).pop() : "支持第三方目录包；机型不匹配将退出 9008"}</small></div><button type="button" disabled={edlBusy} onClick={onSelectBuild}>浏览</button></div>
              {buildInspection && <div className={`package-inspection ${buildInspection.status !== "ready" ? "blocked" : ""}`}>
                <div><span>可信产品代号</span><strong>{buildInspection.trustedProduct || "无法取得"}</strong></div>
                <div><span>产品来源</span><strong>{buildInspection.packageInfo?.productCodeSource || "无可信配置来源"}</strong></div>
                <div><span>刷写步骤</span><strong>{buildInspection.packageInfo?.steps?.length || 0}</strong></div>
                <div><span>校验警告</span><strong>{buildInspection.packageInfo?.warnings?.length || 0}</strong></div>
              </div>}
              {buildInspection?.blockingReason && <div className="modal-error"><IconAlertTriangle size={16} />{buildInspection.blockingReason}</div>}
              <fieldset className="post-action-options" disabled={edlBusy}>
                <legend>刷写完成后的动作（每次必须主动选择）</legend>
                <label><input type="radio" name="edl-post-action" value="reset" checked={buildPostAction === "reset"} onChange={(event) => onBuildPostActionChange(event.target.value)} /><span><strong>Reset 并启动系统</strong><small>整包写入完成后由 QIL 复位设备</small></span></label>
                <label><input type="radio" name="edl-post-action" value="clear-data" checked={buildPostAction === "clear-data"} onChange={(event) => onBuildPostActionChange(event.target.value)} /><span><strong>清除数据后重启</strong><small>刷后重读 GPT，擦除 userdata + metadata，写入固定 zh-CN BCB 后进入 Recovery</small></span></label>
              </fieldset>
              <button type="button" className="module-danger" disabled={buildInspection?.status !== "ready" || !buildPostAction || edlBusy} onClick={onFlashBuild}>{buildRunning ? <IconLoader2 size={16} className="loader" /> : <IconTool size={16} />}{buildRunning ? "正在刷入，禁止取消" : "开始整包刷入"}</button>
            </>}
            <div className="warning-inline"><IconAlertTriangle size={17} /><span>刷写任务不可取消，失败后需手动长按电源键重启。</span></div>
            {verification && <button type="button" className="button-quiet package-reprobe" disabled={edlBusy || recoveryBlocked} onClick={onProbe}><IconShieldCheck size={16} />重新进行硬件复核</button>}
          </ModuleCard>
        )}
      </div>
      <button type="button" className="secondary-button module-back" onClick={onBack}><IconArrowLeft size={17} />返回设备总览</button>
    </main>
  );
}

function ModuleWorkspace({ active, onBack, onInstall, onMirror, onMirrorControls, mirrorActive, onFastboot, onEdl, onEdlProbe, onEdlScan, onEdlBackup, onEdlFlashPartitionChange, onSelectEdlFlashImage, onEdlFlashPartition, onSelectEdlBuild, onEdlFlashBuild, onEdlBuildPostActionChange, onWireless, onCopyAdbCommands, device, details, onSelectFastbootImage, onFlashFastboot, onFastbootReboot, theme, onTheme, systemInfo, toolStatuses, driverStatuses, usbDriverDiagnostics, usbDriverDiagnosticsLoading, onRefreshUsbDrivers, installingDriverId, riskRecord, onClearRisk, onInstallDriver, onSelectVendorDriver, onMigrateTools, edlModel, edlVerification, edlRecoveryNotice, edlPartitionScan, edlScanLoading, edlBackupRunning, edlFlashPartitionId, edlFlashImagePath, edlFlashInspection, edlFlashRunning, edlBuildPath, edlBuildInspection, edlBuildPostAction, edlBuildRunning }) {
  const content = {
    adb: { title: "ADB 工具", copy: "常用命令与应用安装，任务会自动进入右侧队列。" },
    fastboot: { title: "Fastboot", copy: "指定分区刷入与模式重启，支持 Bootloader Fastboot 和 Fastbootd。" },
    edl: { title: "9008 模式", copy: "QIL 驱动的分区备份、刷写与整包恢复。" },
    settings: { title: "设置", copy: "工具路径、驱动、主题与风险确认。" },
  }[active] || { title: "模块", copy: "设备任务配置" };

  if (active === "settings") {
    return <SettingsWorkspace content={content} onBack={onBack} theme={theme} onTheme={onTheme} systemInfo={systemInfo} toolStatuses={toolStatuses} driverStatuses={driverStatuses} usbDriverDiagnostics={usbDriverDiagnostics} usbDriverDiagnosticsLoading={usbDriverDiagnosticsLoading} onRefreshUsbDrivers={onRefreshUsbDrivers} installingDriverId={installingDriverId} riskRecord={riskRecord} onClearRisk={onClearRisk} onInstallDriver={onInstallDriver} onSelectVendorDriver={onSelectVendorDriver} onMigrateTools={onMigrateTools} />;
  }

  if (active === "adb") {
    return <main className="main-content module-page"><ModuleHeader active={active} {...content} /><div className="module-grid"><ModuleCard title="应用安装" copy="单 APK · 可配置安装参数" icon={IconPackage} onClick={onInstall}><div className="module-file-row"><span><IconPackage size={20} /></span><div><strong>选择 APK 文件</strong><small>支持覆盖、降级、测试包与自动启动</small></div></div></ModuleCard><ModuleCard title="无线调试" copy="配对码 · IP:Port 直连 · 常用设备" icon={IconWifi} onClick={onWireless}><div className="module-file-row compact"><span><IconWifi size={20} /></span><div><strong>连接无线 ADB 设备</strong><small>收藏上限 20 条，按最近连接时间排序</small></div></div></ModuleCard><ModuleCard title="设备重启" copy="通过 ADB 发送安全重启命令" icon={IconRotate}><div className="module-action-list"><button type="button" onClick={onFastboot}><span>重启到 Fastboot</span><IconArrowLeft size={15} /></button><button type="button" onClick={onEdl}><span>重启到 9008</span><IconArrowLeft size={15} /></button></div></ModuleCard><ModuleCard title={mirrorActive ? "投屏控制" : "设备投屏"} copy="scrcpy · 低延迟画面、音频与控制" icon={IconScreenShare} onClick={mirrorActive ? onMirrorControls : onMirror}><div className="module-file-row compact"><span><IconDeviceDesktop size={20} /></span><div><strong>{mirrorActive ? "管理当前设备投屏" : "USB / 无线局域网投屏"}</strong><small>{mirrorActive ? "系统按键、长按电源与结束会话" : "投屏参数、音频及双向剪贴板同步"}</small></div></div></ModuleCard></div><ModuleCard title="ADB 服务" copy="检测到外部版本冲突时，需要用户确认后才会重启服务。" icon={IconBrandAndroid}><div className="service-row"><span className="pulse-dot" />ADB Server 使用内置工具 <strong>5037</strong><button type="button" onClick={onCopyAdbCommands}>复制处理命令</button></div></ModuleCard><button type="button" className="secondary-button module-back" onClick={onBack}><IconArrowLeft size={17} />返回设备总览</button></main>;
  }

  if (active === "fastboot") {
    return <FastbootWorkspace content={content} onBack={onBack} device={device} details={details} onSelectImage={onSelectFastbootImage} onFlash={onFlashFastboot} onReboot={onFastbootReboot} />;
  }

  if (active === "edl") {
    return <EdlWorkspace content={content} onBack={onBack} onProbe={onEdlProbe} onScan={onEdlScan} onBackup={onEdlBackup} onFlashPartitionChange={onEdlFlashPartitionChange} onSelectFlashImage={onSelectEdlFlashImage} onFlashPartition={onEdlFlashPartition} onSelectBuild={onSelectEdlBuild} onFlashBuild={onEdlFlashBuild} onBuildPostActionChange={onEdlBuildPostActionChange} device={device} model={edlModel} verification={edlVerification} recoveryNotice={edlRecoveryNotice} partitionScan={edlPartitionScan} scanLoading={edlScanLoading} backupRunning={edlBackupRunning} flashPartitionId={edlFlashPartitionId} flashImagePath={edlFlashImagePath} flashInspection={edlFlashInspection} flashRunning={edlFlashRunning} buildPath={edlBuildPath} buildInspection={edlBuildInspection} buildPostAction={edlBuildPostAction} buildRunning={edlBuildRunning} />;
  }

  return null;
}

function InstallModal({ onClose, onConfirm, filePath, onBrowse, desktopMode, inspection, inspectionLoading, inspectionError, users, onUserChange, targetDevice }) {
  const [options, setOptions] = useState({ replace: true, downgrade: false, test: false, grant: true, launch: false, user: 0 });
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const fileName = filePath?.split(/[\\/]/).pop() || "LS 工具助手.apk";
  const target = inspection?.target;
  const installed = inspection?.installed;
  const fileSize = target?.fileSize ? `${(target.fileSize / 1024 / 1024).toFixed(1)} MB` : "文件大小读取中";
  const shortFingerprint = (value) => value ? `${value.slice(0, 17)}…${value.slice(-8)}` : "未获取";
  const comparison = inspection?.versionRelation === "upgrade" ? "目标版本较新" : inspection?.versionRelation === "downgrade" ? "目标版本较旧" : inspection?.versionRelation === "same" ? "版本相同" : null;
  const setUser = (value) => {
    const user = Number(value);
    setOptions((current) => ({ ...current, user }));
    onUserChange(user);
  };
  const submit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm({ ...options });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="安装 APK" eyebrow="ADB 任务" onClose={submitting ? undefined : onClose}>
      <div className="file-preview"><span className="apk-icon">{target?.icon?.dataUrl ? <img src={target.icon.dataUrl} alt="应用图标" /> : <IconBrandAndroid size={26} />}</span><div><strong>{target?.appName || fileName}</strong><small>{target?.packageName || fileName} · {fileSize}</small></div><button type="button" onClick={() => onBrowse(options.user)}><IconFolder size={17} />重新选择</button></div>
      <div className="command-preview"><span>固定目标设备</span><strong>{targetDevice?.displayName || targetDevice?.name || targetDevice?.serial || "未指定"} · {targetDevice?.serial || "未知序列号"}</strong></div>
      {inspectionLoading && <div className="inspection-state"><IconLoader2 size={17} className="loader" />正在解析 APK 与查询设备上的已安装版本…</div>}
      {inspectionError && <div className="modal-error"><IconAlertTriangle size={16} />{inspectionError}</div>}
      <div className="apk-meta expanded"><div><span>应用名称</span><strong>{target?.appName || "未解析"}</strong></div><div><span>包名</span><strong title={target?.packageName}>{target?.packageName || "未解析"}</strong></div><div><span>版本</span><strong>{target ? `${target.versionName || "未知"} (${target.versionCode ?? "?"})` : "未解析"}</strong></div><div><span>最低系统版本</span><strong>{target?.minSdkVersion ? `API ${target.minSdkVersion}` : "未解析"}</strong></div><div><span>目标系统版本</span><strong>{target?.targetSdkVersion ? `API ${target.targetSdkVersion}` : "未解析"}</strong></div><div><span>签名 SHA-256</span><strong title={target?.signature?.sha256}>{shortFingerprint(target?.signature?.sha256)}</strong></div></div>
      <div className={`installed-comparison ${inspection?.signatureMatch === false ? "danger" : ""}`}>
        <header><span>设备已安装版本 · 用户 {options.user}</span>{comparison && <strong>{comparison}</strong>}</header>
        {inspection?.installedQueryError ? <p>查询失败：{inspection.installedQueryError}。仍允许继续安装。</p> : installed?.found ? <div><span>版本</span><strong>{installed.versionName || "未知"} ({installed.versionCode ?? "?"})</strong><span>签名</span><strong title={installed.signature?.sha256}>{shortFingerprint(installed.signature?.sha256)}</strong><span>签名比较</span><strong className={inspection.signatureMatch === false ? "signature-mismatch" : "signature-match"}>{inspection.signatureMatch === true ? "一致" : inspection.signatureMatch === false ? "不一致" : "无法比较"}</strong></div> : <p>目标用户空间尚未安装同包名应用。</p>}
      </div>
      <div className="modal-section-title">安装选项</div>
      <div className="toggle-list">
        <Toggle label="保留数据覆盖安装" checked={options.replace} onChange={(value) => setOptions({ ...options, replace: value })} />
        <Toggle label="允许降级安装" hint="开启后仍会在执行前提示风险" checked={options.downgrade} onChange={(value) => setOptions({ ...options, downgrade: value })} />
        <Toggle label="测试包安装" checked={options.test} onChange={(value) => setOptions({ ...options, test: value })} />
        <Toggle label="自动授予运行时权限" checked={options.grant} onChange={(value) => setOptions({ ...options, grant: value })} />
        <Toggle label="安装完成后自动启动" hint={!target?.packageName ? "需要先成功解析 APK 包名" : target?.launcherActivity ? "在目标用户空间启动已解析的 Launcher Activity" : "未解析到组件，将在目标用户空间使用兼容方式启动"} checked={options.launch} disabled={!target?.packageName} onChange={(value) => setOptions({ ...options, launch: value })} />
      </div>
      <div className="user-select"><label htmlFor="android-user">目标用户空间</label><select id="android-user" value={options.user} onChange={(event) => setUser(event.target.value)}>{users.map((user) => <option key={user.id} value={user.id}>用户 {user.id}（{user.name}）</option>)}</select></div>
      <footer className="modal-actions"><button type="button" className="button-quiet" onClick={onClose} disabled={submitting}>取消</button><button type="button" className="button-primary" onClick={submit} disabled={submitting || inspectionLoading || (desktopMode && !filePath)}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconDownload size={17} />}{submitting ? "正在提交…" : "开始安装"}</button></footer>
    </Modal>
  );
}

function DowngradeConfirmModal({ inspection, onClose, onConfirm }) {
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const submit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="确认降级安装" eyebrow="高风险确认" onClose={submitting ? undefined : onClose} width="520px">
      <div className="warning-panel"><IconAlertTriangle size={22} /><div><strong>降级安装可能导致应用数据不兼容或启动失败</strong><p>目标版本：{inspection?.target?.versionName || "未知"}（{inspection?.target?.versionCode ?? "?"}）；设备版本：{inspection?.installed?.versionName || "未知"}（{inspection?.installed?.versionCode ?? "?"}）。</p></div></div>
      <footer className="modal-actions"><button type="button" className="button-quiet" onClick={onClose} disabled={submitting}>取消</button><button type="button" className="button-danger" onClick={submit} disabled={submitting}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconDownload size={17} />}{submitting ? "正在提交…" : "确认降级并安装"}</button></footer>
    </Modal>
  );
}

function FastbootFlashWarningModal({ inspection, onClose, onConfirm }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const submit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="确认高风险 Fastboot 刷写" eyebrow="镜像容量警告" onClose={submitting ? undefined : onClose} width="570px">
      <div className="edl-alert"><IconAlertTriangle size={27} /><div><strong>镜像展开后超过目标分区容量</strong><p>继续操作可能覆盖相邻数据并导致设备变砖。取消按钮默认聚焦，必须主动确认后才能写入。</p></div></div>
      <div className="flash-warning-list">{(inspection?.warnings || []).map((warning) => <div key={`${warning.code}-${warning.partition}`}><IconAlertTriangle size={16} /><span>{warning.message}</span></div>)}</div>
      <label className="risk-check"><input type="checkbox" checked={acknowledged} disabled={submitting} onChange={(event) => setAcknowledged(event.target.checked)} /><span><IconCheck size={13} /></span><strong>我已知晓风险并确认执行</strong></label>
      <footer className="modal-actions"><button type="button" className="button-quiet" autoFocus disabled={submitting} onClick={onClose}>取消</button><button type="button" className="button-danger" disabled={!acknowledged || submitting} onClick={submit}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconDownload size={17} />}{submitting ? "正在提交…" : "确认继续刷写"}</button></footer>
    </Modal>
  );
}

function EdlFlashWarningModal({ inspection, onClose, onConfirm }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const submit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="确认高风险分区刷写" eyebrow="9008 写入警告" onClose={submitting ? undefined : onClose} width="560px">
      <div className="edl-alert"><IconAlertTriangle size={27} /><div><strong>继续操作可能导致设备变砖或数据永久丢失</strong><p>目标分区：{inspection?.partition?.name || "未知"}；镜像格式：{inspection?.image?.format || "未知"}。以下校验项需要由用户主动确认。</p></div></div>
      <div className="flash-warning-list">{(inspection?.warnings || []).map((warning) => <div key={warning.code}><IconAlertTriangle size={16} /><span>{warning.message}</span></div>)}</div>
      <label className="risk-check"><input type="checkbox" checked={acknowledged} disabled={submitting} onChange={(event) => setAcknowledged(event.target.checked)} /><span><IconCheck size={13} /></span><strong>我已知晓风险并确认执行</strong></label>
      <footer className="modal-actions"><button type="button" className="button-quiet" autoFocus disabled={submitting} onClick={onClose}>取消</button><button type="button" className="button-danger" disabled={!acknowledged || submitting} onClick={submit}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconDownload size={17} />}{submitting ? "正在提交…" : "确认继续刷写"}</button></footer>
    </Modal>
  );
}

function EdlPackageWarningModal({ inspection, onClose, onConfirm }) {
  const [acknowledged, setAcknowledged] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const submit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="确认高风险整包刷写" eyebrow="9008 整包校验警告" onClose={submitting ? undefined : onClose} width="590px">
      <div className="edl-alert"><IconAlertTriangle size={27} /><div><strong>继续操作可能导致设备变砖或数据永久丢失</strong><p>刷机包：{inspection?.packageInfo?.directory?.split(/[\\/]/).pop() || "未知目录"}。以下镜像长度或哈希异常需要由用户主动确认。</p></div></div>
      <div className="flash-warning-list">{(inspection?.packageInfo?.warnings || []).map((warning, index) => <div key={`${warning.code}-${warning.filename}-${index}`}><IconAlertTriangle size={16} /><span>{warning.message || `${warning.filename}：镜像大小 ${formatPartitionSize(warning.imageSize)} 超过 XML 定义容量 ${formatPartitionSize(warning.capacity)}，可能导致设备变砖`}</span></div>)}</div>
      <label className="risk-check"><input type="checkbox" checked={acknowledged} disabled={submitting} onChange={(event) => setAcknowledged(event.target.checked)} /><span><IconCheck size={13} /></span><strong>我已知晓风险并确认执行</strong></label>
      <footer className="modal-actions"><button type="button" className="button-quiet" autoFocus disabled={submitting} onClick={onClose}>取消</button><button type="button" className="button-danger" disabled={!acknowledged || submitting} onClick={submit}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconDownload size={17} />}{submitting ? "正在提交…" : "确认继续刷写"}</button></footer>
    </Modal>
  );
}

function FilePushConflictModal({ plan, onClose, onDecision }) {
  const [working, setWorking] = useState(false);
  const workingRef = useRef(false);
  const decide = async (decision) => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    try {
      await onDecision(decision);
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  };
  return (
    <Modal title="Download 中存在同名文件" eyebrow="ADB 文件推送" onClose={working ? undefined : onClose} width="560px">
      <div className="file-conflict-summary"><IconFolder size={22} /><div><strong>{plan?.filename || "未知文件"}</strong><small>{plan?.destination || "/sdcard/Download"}</small></div></div>
      <div className="command-preview"><span>固定目标设备</span><strong>{plan?.target?.displayName || plan?.target?.name || plan?.target?.serial || "未指定"} · {plan?.target?.serial || "未知序列号"}</strong></div>
      <p className="file-conflict-copy">请选择本次推送的处理方式。自动重命名采用“文件名 (1).ext”“文件名 (2).ext”的递增规则。</p>
      <div className="file-conflict-actions">
        <button type="button" disabled={working} onClick={() => decide("overwrite")}><strong>覆盖</strong><span>替换设备上的同名文件</span></button>
        <button type="button" disabled={working} onClick={() => decide("rename")}><strong>自动重命名</strong><span>保留两份文件并生成编号</span></button>
        <button type="button" disabled={working} onClick={() => decide("skip")}><strong>跳过</strong><span>不推送当前文件</span></button>
        <button type="button" disabled={working} className="danger" onClick={() => decide("cancel")}><strong>取消推送</strong><span>结束本次文件拖放</span></button>
      </div>
    </Modal>
  );
}

function MirrorModal({ onClose, onConfirm, device, details }) {
  const initialQuality = device?.transport === "wireless" ? "标准" : "高清";
  const audioSupported = supportsMirrorAudio(details);
  const [quality, setQuality] = useState(initialQuality);
  const [maxFps, setMaxFps] = useState(120);
  const [orientation, setOrientation] = useState("auto");
  const [fullscreen, setFullscreen] = useState(false);
  const [audio, setAudio] = useState(audioSupported);
  const [clipboard, setClipboard] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const bitRate = { 标准: 8, 高清: 16, 超清: 24, 原画: 32 }[quality];
  const submit = async () => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm({ quality: { 标准: "standard", 高清: "high", 超清: "ultra", 原画: "original" }[quality], maxFps, audio: audioSupported && audio, clipboard, fullscreen, orientation: orientation === "auto" ? undefined : Number(orientation) });
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="开始设备投屏" eyebrow="SCRCPY" onClose={submitting ? undefined : onClose} width="560px">
      <div className="mirror-device"><span><IconDeviceMobile size={25} /></span><div><strong>{device?.name || "NX809J"}</strong><small>{device?.transport === "wireless" ? "无线局域网" : "USB 有线"}</small></div><em>预计首帧 ≤ {device?.transport === "wireless" ? "2.5" : "1.5"} 秒</em></div>
      <div className="quality-row"><span>投屏质量</span><div>{["标准", "高清", "超清", "原画"].map((item) => <button key={item} className={quality === item ? "active" : ""} type="button" onClick={() => setQuality(item)}>{item}</button>)}</div></div>
      <div className="quality-row"><span>帧率上限</span><div>{[120, 60].map((item) => <button key={item} className={maxFps === item ? "active" : ""} type="button" onClick={() => setMaxFps(item)}>{item} FPS</button>)}</div></div>
      <div className="quality-row"><span>画面方向</span><div>{[["auto", "跟随设备"], ["0", "竖屏"], ["90", "横屏"], ["270", "反向横屏"]].map(([value, label]) => <button key={value} className={orientation === value ? "active" : ""} type="button" onClick={() => setOrientation(value)}>{label}</button>)}</div></div>
      <div className="toggle-list compact">
        <Toggle label="音频转发" hint={audioSupported ? "Android 13（API 33）及以上 · 失败时仍继续视频投屏" : "当前系统低于 Android 13（API 33），仅进行视频投屏"} checked={audio} disabled={!audioSupported} onChange={setAudio} />
        <Toggle label="剪贴板双向自动同步" checked={clipboard} onChange={setClipboard} />
        <Toggle label="启动时全屏" checked={fullscreen} onChange={setFullscreen} />
      </div>
      <div className="feature-chips"><span><IconDeviceDesktop size={15} />{quality === "原画" ? "设备原生分辨率" : "最长边 1920px"}</span><span>{maxFps} FPS</span><span>{bitRate} Mbps</span><span>低延迟优先</span></div>
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={submitting} onClick={onClose}>取消</button><button type="button" className="button-primary" disabled={submitting} onClick={submit}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconScreenShare size={17} />}{submitting ? "正在提交…" : "开始投屏"}</button></footer>
    </Modal>
  );
}

function MirrorControlModal({ session, onClose, onControl, onStop }) {
  const [working, setWorking] = useState("");
  const workingRef = useRef(false);
  const send = async (action) => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(action);
    try {
      await onControl(action);
    } finally {
      workingRef.current = false;
      setWorking("");
    }
  };
  const stop = async () => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking("stop");
    try {
      if (await onStop(session)) onClose();
    } finally {
      workingRef.current = false;
      setWorking("");
    }
  };
  const actions = [
    ["back", "返回", IconArrowLeft],
    ["home", "主页", IconHome],
    ["recents", "最近任务", IconLayoutGrid],
    ["volume-down", "音量 −", IconMinus],
    ["volume-up", "音量 +", IconChevronUp],
    ["power", "电源键", IconPower],
  ];
  const displayActions = [
    ["rotate-display", "横竖屏切换", IconRotate, `当前角度：${session?.options?.orientation ?? "跟随设备"}`],
    ["toggle-fullscreen", session?.options?.fullscreen ? "退出全屏" : "进入全屏", IconMaximize, "将重启投屏窗口应用设置"],
  ];
  return (
    <Modal title="投屏基础控制" eyebrow="SCRCPY 会话" onClose={working ? undefined : onClose} width="590px">
      <div className="mirror-device"><span><IconDeviceMobile size={25} /></span><div><strong>{session?.deviceName || session?.serial || "未知设备"}</strong><small>{session?.transport === "wireless" ? "无线局域网投屏" : "USB 有线投屏"}</small></div><em>会话进行中</em></div>
      <div className="mirror-control-hint"><IconInfoCircle size={17} /><span>点击、滑动和文字输入请直接在投屏窗口操作；下方按钮用于发送系统按键。</span></div>
      <div className="mirror-control-grid">{actions.map(([action, label, ControlIcon]) => <button key={action} type="button" disabled={Boolean(working)} onClick={() => send(action)}>{working === action ? <IconLoader2 className="loader" size={18} /> : <ControlIcon size={18} />}<span>{label}</span></button>)}</div>
      <div className="mirror-display-controls">{displayActions.map(([action, label, ControlIcon, detail]) => <button key={action} type="button" disabled={Boolean(working)} onClick={() => send(action)}>{working === action ? <IconLoader2 className="loader" size={18} /> : <ControlIcon size={18} />}<span><strong>{label}</strong><small>{detail}</small></span></button>)}</div>
      <button type="button" className="mirror-power-menu" disabled={Boolean(working)} onClick={() => send("power-menu")}>{working === "power-menu" ? <IconLoader2 className="loader" size={18} /> : <IconPower size={18} />}<span><strong>长按电源键</strong><small>打开设备电源菜单</small></span></button>
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={Boolean(working)} onClick={onClose}>关闭控制面板</button><button type="button" className="button-danger" disabled={Boolean(working)} onClick={stop}>{working === "stop" ? <IconLoader2 className="loader" size={17} /> : <IconPower size={17} />}结束当前设备投屏</button></footer>
    </Modal>
  );
}

function WirelessModal({ onClose, onPair, onConnect, onReconnect, onDelete, favorites, pairHistory }) {
  const [mode, setMode] = useState("connect");
  const [host, setHost] = useState("");
  const [port, setPort] = useState("");
  const [pairingCode, setPairingCode] = useState("");
  const [note, setNote] = useState("");
  const [save, setSave] = useState(true);
  const [working, setWorking] = useState(false);
  const [reconnectingEndpoint, setReconnectingEndpoint] = useState("");
  const workingRef = useRef(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const wirelessBusy = working || Boolean(reconnectingEndpoint);

  const submit = async () => {
    if (workingRef.current) return;
    workingRef.current = true;
    setWorking(true);
    setError("");
    setNotice("");
    try {
      if (mode === "pair") {
        await onPair({ host, port, pairingCode });
        setPairingCode("");
        setNotice("配对成功。请切换到 IP:Port 直连并填写设备显示的调试端口。");
      } else await onConnect({ host, port, note, save });
    } catch (submitError) {
      setError(submitError.message || "连接失败");
      if (submitError.code === "FAVORITES_FULL") setMode("favorites");
    } finally {
      workingRef.current = false;
      setWorking(false);
    }
  };

  const reconnect = async (favorite) => {
    if (workingRef.current) return;
    workingRef.current = true;
    setReconnectingEndpoint(favorite.endpoint);
    setError("");
    setNotice("");
    try {
      await onReconnect(favorite);
    } catch (reconnectError) {
      setError(reconnectError.message || "重新连接失败");
    } finally {
      workingRef.current = false;
      setReconnectingEndpoint("");
    }
  };

  return (
    <Modal title="无线 ADB" eyebrow="连接设备" onClose={wirelessBusy ? undefined : onClose} width="590px">
      <div className="mode-tabs wireless-tabs">
        <button type="button" disabled={wirelessBusy} className={mode === "connect" ? "active" : ""} onClick={() => setMode("connect")}>IP:Port 直连</button>
        <button type="button" disabled={wirelessBusy} className={mode === "pair" ? "active" : ""} onClick={() => setMode("pair")}>配对码模式</button>
        <button type="button" disabled={wirelessBusy} className={mode === "favorites" ? "active" : ""} onClick={() => setMode("favorites")}>常用设备 {favorites.length}/20</button>
      </div>

      {mode === "favorites" ? (
        <div className="wireless-favorites">
          {favorites.length === 0 && <div className="wireless-empty">尚未收藏无线设备</div>}
          {favorites.map((favorite) => <div className="wireless-favorite" key={favorite.endpoint}>
            <span><IconWifi size={18} /></span>
            <div><strong>{favorite.note || favorite.endpoint}</strong><small>{favorite.endpoint} · 最近连接 {new Date(favorite.lastConnectedAt).toLocaleString("zh-CN")}</small></div>
            <button type="button" disabled={wirelessBusy} onClick={() => reconnect(favorite)}>{reconnectingEndpoint === favorite.endpoint ? "连接中" : "连接"}</button>
            <button type="button" disabled={wirelessBusy} className="danger-text-button" onClick={() => onDelete(favorite.endpoint)}>删除</button>
          </div>)}
        </div>
      ) : (
        <>
          <div className="wireless-fields">
            <label className="field-label">设备 IP 或主机名<input value={host} disabled={wirelessBusy} onChange={(event) => setHost(event.target.value)} placeholder="192.168.1.120" /></label>
            <label className="field-label">{mode === "pair" ? "配对端口" : "调试端口"}<input value={port} disabled={wirelessBusy} inputMode="numeric" onChange={(event) => setPort(event.target.value)} placeholder={mode === "pair" ? "37099" : "5555"} /></label>
          </div>
          {mode === "pair" ? <label className="field-label wireless-code">六位配对码<input value={pairingCode} disabled={wirelessBusy} inputMode="numeric" maxLength={6} onChange={(event) => setPairingCode(event.target.value.replace(/\D/g, ""))} placeholder="123456" /></label> : <>
            <label className="field-label wireless-code">设备备注<input value={note} disabled={wirelessBusy} maxLength={40} onChange={(event) => setNote(event.target.value)} placeholder="例如：测试机 A" /></label>
            <label className="risk-check compact-check"><input type="checkbox" checked={save} disabled={wirelessBusy} onChange={(event) => setSave(event.target.checked)} /><span><IconCheck size={13} /></span><strong>连接成功后收藏此地址</strong></label>
          </>}
          {mode === "pair" && pairHistory.length > 0 && <div className="pair-history"><span>最近配对记录</span>{pairHistory.map((entry) => <button key={entry.endpoint} type="button" disabled={wirelessBusy} onClick={() => { setHost(entry.host); setPort(String(entry.port)); }}><strong>{entry.endpoint}</strong><small>{new Date(entry.pairedAt).toLocaleString("zh-CN")}</small></button>)}</div>}
          <div className="wireless-hint"><IconInfoCircle size={17} /><span>{mode === "pair" ? "配对成功后，请切换到 IP:Port 直连并填写设备显示的调试端口。" : "连接地址会跨启动保存，收藏内容不加密。"}</span></div>
        </>
      )}
      {notice && <div className="modal-notice"><IconCircleCheck size={16} />{notice}</div>}
      {error && <div className="modal-error"><IconAlertTriangle size={16} />{error}</div>}
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={wirelessBusy} onClick={onClose}>关闭</button>{mode !== "favorites" && <button type="button" className="button-primary" disabled={wirelessBusy || !host || !port || (mode === "pair" && pairingCode.length !== 6)} onClick={submit}>{working ? <IconLoader2 className="loader" size={17} /> : <IconWifi size={17} />}{mode === "pair" ? "开始配对" : "连接设备"}</button>}</footer>
    </Modal>
  );
}

function AdbConflictModal({ conflict, onClose, onCopyCommands, onRestart }) {
  const [restarting, setRestarting] = useState(false);
  const restartingRef = useRef(false);
  const title = conflict?.category === "PORT_OCCUPIED" ? "ADB 端口被占用" : conflict?.category === "DEVICE_OFFLINE" ? "ADB 设备离线" : "ADB 版本冲突";
  const restart = async () => {
    if (restartingRef.current) return;
    restartingRef.current = true;
    setRestarting(true);
    try {
      await onRestart();
    } finally {
      restartingRef.current = false;
      setRestarting(false);
    }
  };
  return (
    <Modal title={title} eyebrow="ADB 服务异常" onClose={restarting ? undefined : onClose} width="560px">
      <div className="warning-panel"><IconAlertTriangle size={22} /><div><strong>应用不会静默终止外部 ADB 服务</strong><p>{conflict?.message || "检测到 ADB Server 运行异常。"}</p></div></div>
      <div className="command-block"><span>可手动执行</span><code>adb kill-server<br />adb start-server</code><button type="button" onClick={onCopyCommands}>复制处理命令</button></div>
      <div className="wireless-hint conflict-hint"><IconInfoCircle size={17} /><span>确认重启后，应用将使用内置 ADB 执行 kill-server / start-server，这可能中断其他正在使用 ADB 的程序。</span></div>
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={restarting} onClick={onClose}>暂不处理</button><button type="button" className="button-primary" disabled={restarting} onClick={restart}>{restarting ? <IconLoader2 className="loader" size={17} /> : <IconRefresh size={17} />}{restarting ? "正在重启…" : "确认并重启 ADB 服务"}</button></footer>
    </Modal>
  );
}

function FastbootModal({ onClose, onConfirm, device, details, adbReady }) {
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const submit = async () => {
    if (submittingRef.current || !adbReady) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm();
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="重启到 Fastboot" eyebrow="模式切换" onClose={submitting ? undefined : onClose} width="500px">
      <div className="warning-panel"><IconAlertTriangle size={22} /><div><strong>设备将暂时断开 ADB 连接</strong><p>应用将在 30 秒关联窗口内自动识别该设备的 Bootloader Fastboot 状态。</p></div></div>
      <div className="command-preview"><span>目标设备</span><strong>{device?.name || "NX809J"} · {details?.deviceCode || details?.product || "设备信息待获取"}</strong><span>执行操作</span><strong>adb reboot bootloader</strong></div>
      {!adbReady && <div className="modal-error"><IconAlertTriangle size={16} />仅已授权且在线的 ADB 设备可执行模式切换，请检查手机授权状态后刷新设备列表。</div>}
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={submitting} onClick={onClose}>取消</button><button type="button" className="button-primary" disabled={!adbReady || submitting} onClick={submit}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconRotate size={17} />}{submitting ? "正在提交…" : "确认重启"}</button></footer>
    </Modal>
  );
}

function EdlModal({ onClose, onConfirm, device, models, selectedModelCode, onModelChange, matched, adbReady }) {
  const [checked, setChecked] = useState(false);
  const [phrase, setPhrase] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const submittingRef = useRef(false);
  const valid = checked && phrase === RISK_TEXT;
  const selectedModel = models.find((model) => model.code === selectedModelCode);
  const submit = async () => {
    if (submittingRef.current || !valid || !matched || !adbReady) return;
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await onConfirm(selectedModelCode);
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };
  return (
    <Modal title="进入 9008 模式" eyebrow="高风险操作" onClose={submitting ? undefined : onClose} width="620px">
      <div className="edl-alert"><IconAlertTriangle size={27} /><div><strong>该操作可能导致设备变砖或数据永久丢失</strong><p>仅支持已验证机型。进入 9008 后，将使用预选机型的内置 Programmer 进行 Sahara 握手与 Firehose 硬件复核。</p></div></div>
      <label className="edl-model-select"><span>从 35 个正式支持目录中预选机型</span><select value={selectedModelCode} disabled={submitting} onChange={(event) => onModelChange(event.target.value)}><option value="">请选择机型目录</option>{models.map((model) => <option key={model.code} value={model.code}>{model.code} · {model.name} · {model.soc}</option>)}</select></label>
      <div className="supported-device"><span><IconCpu size={20} /></span><div><small>ADB 当前设备核对</small><strong>{device?.name || "未知设备"} · {selectedModel ? `已预选 ${selectedModel.code}` : "尚未预选机型"}</strong></div><em>{matched ? <><IconCircleCheck size={15} />一致</> : "禁止进入"}</em></div>
      {!adbReady && <div className="modal-error"><IconAlertTriangle size={16} />仅已授权且在线的 ADB 设备可进入 9008，请检查手机授权状态后刷新设备列表。</div>}
      {!matched && selectedModelCode && <div className="modal-error"><IconAlertTriangle size={16} />预选目录与当前 ADB 设备信息不一致，禁止执行 adb reboot edl。</div>}
      <label className="risk-check"><input type="checkbox" checked={checked} disabled={submitting} onChange={(event) => setChecked(event.target.checked)} /><span><IconCheck size={13} /></span><strong>我已阅读并理解上述风险后果</strong></label>
      <label className="risk-input"><span>请逐字输入以下确认文本</span><code>{RISK_TEXT}</code><input value={phrase} disabled={submitting} onChange={(event) => setPhrase(event.target.value)} placeholder="在此输入完整确认文本" /></label>
      <footer className="modal-actions"><button type="button" className="button-quiet" disabled={submitting} onClick={onClose}>取消</button><button type="button" className="button-danger" disabled={!valid || !matched || !adbReady || submitting} onClick={submit}>{submitting ? <IconLoader2 className="loader" size={17} /> : <IconTool size={17} />}{submitting ? "正在提交…" : "确认并进入 9008"}</button></footer>
    </Modal>
  );
}

export function App() {
  const runtimeApi = useMemo(() => getDesktopApi(), []);
  const deviceDetailsRequestRef = useRef(0);
  const apkInspectionRequestRef = useRef(0);
  const androidUsersRequestRef = useRef(0);
  const fastbootFlashExecutionRef = useRef(false);
  const edlOperationExecutionRef = useRef(false);
  const desktopMode = Boolean(runtimeApi);
  const forceOnboardingPreview = !desktopMode && hasPreviewFlag("onboarding");
  const forceReadonlyToolPreview = !desktopMode && hasPreviewFlag("readonly-tool");
  const [active, setActive] = useState("device");
  const [devices, setDevices] = useState(() => desktopMode ? [] : mockDeviceList);
  const [selected, setSelected] = useState(() => desktopMode ? null : "nx809j");
  const [deviceDetails, setDeviceDetails] = useState(() => desktopMode ? null : mockNx809jDetails);
  const [loadingDetails, setLoadingDetails] = useState(false);
  const [supportedModels, setSupportedModels] = useState(() => desktopMode ? [] : supportedModelCatalog.models);
  const [edlModelCode, setEdlModelCode] = useState("");
  const [theme, setTheme] = useState(readStoredTheme);
  const [systemPrefersDark, setSystemPrefersDark] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches);
  const [systemInfo, setSystemInfo] = useState(() => desktopMode ? null : { appVersion: "1.0.0", toolRoot: "/tool", toolWritable: !forceReadonlyToolPreview, platformLabel: "浏览器交互预览" });
  const [toolStatuses, setToolStatuses] = useState(() => desktopMode ? [] : ["adb", "fastboot", "scrcpy", "qil"].map((name) => ({ name, available: true, path: `/tool/${name}` })));
  const [driverStatuses, setDriverStatuses] = useState(() => desktopMode ? [] : ["qcom-userspace", "qdloader", "google-usb", "qualcomm-userspace"].map((id) => ({ id, available: true, path: `/tool/drivers/${id}` })));
  const [usbDriverDiagnostics, setUsbDriverDiagnostics] = useState(() => desktopMode ? null : { supported: true, devices: [{ instanceId: "USB\\VID_19D2&PID_1352\\9125258103D6", friendlyName: "红魔11 PRO 电竞旗舰", status: "OK", mode: "adb", driverAvailable: true, googleDriverCompatible: false, recommendation: "vendor-driver-active" }], missingCount: 0, googleCompatibleMissingCount: 0, vendorDriverRequiredCount: 0 });
  const [usbDriverDiagnosticsLoading, setUsbDriverDiagnosticsLoading] = useState(false);
  const [riskRecord, setRiskRecord] = useState(() => desktopMode ? null : { appVersion: "1.0.0", textVersion: RISK_TEXT_VERSION, confirmedAt: new Date().toISOString(), confirmedAtText: "本次预览会话" });
  const [riskRequired, setRiskRequired] = useState(() => desktopMode || forceOnboardingPreview);
  const [onboardingRequired, setOnboardingRequired] = useState(() => desktopMode || forceOnboardingPreview);
  const [toolWritablePromptDismissed, setToolWritablePromptDismissed] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [modal, setModal] = useState(null);
  const [task, setTask] = useState(null);
  const [activeTasks, setActiveTasks] = useState([]);
  const [sessionResults, setSessionResults] = useState(() => desktopMode ? [] : [{ id: "preview-apk-result", title: "APK 安装成功", detail: "com.example.app · 10:24", kind: "APK 安装", tone: "success", status: "成功", deviceName: "红魔11 Pro · NX809J", completedAtText: "2026/8/31 10:24:00" }]);
  const [toast, setToast] = useState(null);
  const [mirrorSessions, setMirrorSessions] = useState([]);
  const [installFile, setInstallFile] = useState(null);
  const [installTarget, setInstallTarget] = useState(null);
  const [apkInspection, setApkInspection] = useState(() => desktopMode ? null : mockApkInspection);
  const [apkInspectionLoading, setApkInspectionLoading] = useState(false);
  const [apkInspectionError, setApkInspectionError] = useState("");
  const [androidUsers, setAndroidUsers] = useState([{ id: 0, name: "主用户", flags: "" }]);
  const [pendingInstallOptions, setPendingInstallOptions] = useState(null);
  const [pendingFastbootFlash, setPendingFastbootFlash] = useState(null);
  const [fastbootFlashInspection, setFastbootFlashInspection] = useState(null);
  const [pendingFilePush, setPendingFilePush] = useState(null);
  const [dragActive, setDragActive] = useState(false);
  const [taskCollapsed, setTaskCollapsed] = useState(false);
  const [windowMaximized, setWindowMaximized] = useState(false);
  const [wirelessFavorites, setWirelessFavorites] = useState(() => sortWirelessFavorites(readStoredList(WIRELESS_FAVORITES_KEY)));
  const [wirelessPairHistory, setWirelessPairHistory] = useState(() => readStoredList(WIRELESS_PAIR_HISTORY_KEY).slice(0, 20));
  const [adbConflict, setAdbConflict] = useState(null);
  const [notificationResult, setNotificationResult] = useState(null);
  const [driverCommand, setDriverCommand] = useState("");
  const [installingDriverId, setInstallingDriverId] = useState("");
  const [migrationPlan, setMigrationPlan] = useState(null);
  const [edlVerification, setEdlVerification] = useState(null);
  const [edlRecoveryNotice, setEdlRecoveryNotice] = useState(null);
  const [edlPartitionScan, setEdlPartitionScan] = useState(null);
  const [edlScanLoading, setEdlScanLoading] = useState(false);
  const [edlBackupRunning, setEdlBackupRunning] = useState(false);
  const [edlFlashPartitionId, setEdlFlashPartitionId] = useState("");
  const [edlFlashImagePath, setEdlFlashImagePath] = useState("");
  const [edlFlashInspection, setEdlFlashInspection] = useState(null);
  const [edlFlashRunning, setEdlFlashRunning] = useState(false);
  const [edlBuildPath, setEdlBuildPath] = useState("");
  const [edlBuildInspection, setEdlBuildInspection] = useState(null);
  const [edlBuildPostAction, setEdlBuildPostAction] = useState("");
  const [edlBuildRunning, setEdlBuildRunning] = useState(false);

  const effectiveTheme = useMemo(() => theme === "system" ? (systemPrefersDark ? "dark" : "light") : theme, [systemPrefersDark, theme]);
  const selectedDevice = useMemo(() => devices.find((device) => device.id === selected) ?? null, [devices, selected]);
  const selectedAdbReady = Boolean(selectedDevice?.mode === "adb" && selectedDevice?.state === "device" && selectedDevice?.online);
  const selectedMirrorSession = useMemo(() => mirrorSessions.find((session) => session.serial === selectedDevice?.serial) ?? null, [mirrorSessions, selectedDevice?.serial]);
  const mirrorActive = Boolean(selectedMirrorSession);
  const result = sessionResults[0] ?? null;
  const setResult = useCallback((nextResult) => {
    if (!nextResult) return null;
    const normalized = normalizeSessionResult(nextResult, { fallbackDeviceName: "未记录" });
    setSessionResults((current) => upsertSessionResult(current, normalized));
    return normalized;
  }, []);
  const supportedModel = useMemo(() => {
    const candidates = [deviceDetails?.model, deviceDetails?.deviceCode, selectedDevice?.name].filter(Boolean).map((value) => String(value).toUpperCase());
    return supportedModels.find((model) => candidates.includes(model.code.toUpperCase())) ?? null;
  }, [deviceDetails, selectedDevice, supportedModels]);
  const edlPreselectionMatched = Boolean(edlModelCode && supportedModel?.code === edlModelCode);
  const selectedEdlModel = useMemo(() => supportedModels.find((model) => model.code === edlModelCode) ?? null, [edlModelCode, supportedModels]);
  const activeEdlVerification = useMemo(() => matchesEdlSelection(edlVerification, selectedDevice, { modelCode: selectedEdlModel?.code }) ? edlVerification : null, [edlVerification, selectedDevice, selectedEdlModel?.code]);
  const activeEdlPartitionScan = useMemo(() => matchesEdlSelection(edlPartitionScan, selectedDevice, { modelCode: selectedEdlModel?.code, verificationToken: activeEdlVerification?.token }) ? edlPartitionScan : null, [activeEdlVerification?.token, edlPartitionScan, selectedDevice, selectedEdlModel?.code]);
  const activeEdlFlashInspection = useMemo(() => matchesEdlSelection(edlFlashInspection, selectedDevice, { modelCode: selectedEdlModel?.code, verificationToken: activeEdlVerification?.token, scanToken: activeEdlPartitionScan?.scanToken }) ? edlFlashInspection : null, [activeEdlPartitionScan?.scanToken, activeEdlVerification?.token, edlFlashInspection, selectedDevice, selectedEdlModel?.code]);
  const activeEdlBuildInspection = useMemo(() => matchesEdlSelection(edlBuildInspection, selectedDevice, { modelCode: selectedEdlModel?.code, verificationToken: activeEdlVerification?.token }) ? edlBuildInspection : null, [activeEdlVerification?.token, edlBuildInspection, selectedDevice, selectedEdlModel?.code]);

  useEffect(() => {
    document.documentElement.dataset.theme = effectiveTheme;
  }, [effectiveTheme]);

  useEffect(() => {
    window.localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      document.querySelector(".main-content")?.scrollTo({ top: 0, left: 0 });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [active, selected]);

  useEffect(() => {
    const media = window.matchMedia?.("(prefers-color-scheme: dark)");
    if (!media) return undefined;
    const update = (event) => setSystemPrefersDark(event.matches);
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    window.localStorage.setItem(WIRELESS_FAVORITES_KEY, JSON.stringify(wirelessFavorites));
  }, [wirelessFavorites]);

  useEffect(() => {
    window.localStorage.setItem(WIRELESS_PAIR_HISTORY_KEY, JSON.stringify(wirelessPairHistory));
  }, [wirelessPairHistory]);

  useEffect(() => {
    if (!runtimeApi) return;
    let disposed = false;
    let toastTimer = null;
    runtimeApi.edl.models().then(async (models) => {
      if (disposed) return;
      setSupportedModels(models);
      const recovery = await runtimeApi.edl.backupRecoveryStatus();
      if (disposed) return;
      const facts = [];
      if (recovery.cleaned > 0) facts.push(`已清理 ${recovery.cleaned} 个上次中断的不完整 9008 备份目录`);
      if (recovery.recovered > 0) facts.push(`已恢复 ${recovery.recovered} 个校验完成的 9008 备份目录`);
      if (recovery.skipped > 0) facts.push(`${recovery.skipped} 个备份恢复项因所有权无法核验而未处理`);
      setEdlRecoveryNotice(recovery.skipped > 0 ? { blocking: false, message: `${recovery.skipped} 个备份恢复项因所有权无法核验而未处理；现有目录已保留，请人工核对。` } : null);
      if (facts.length > 0) {
        setToast({ message: facts.join("；"), tone: recovery.skipped > 0 ? "warning" : "success" });
        toastTimer = window.setTimeout(() => setToast(null), 5200);
      }
    }).catch((error) => {
      if (disposed) return;
      setSupportedModels([]);
      setEdlRecoveryNotice({ blocking: true, message: error.message || "恢复清单无法读取；为保护现有文件，9008 读写入口保持禁用。" });
      setToast({ message: `9008 备份恢复检查失败：${error.message || "未知错误"}`, tone: "warning" });
      toastTimer = window.setTimeout(() => setToast(null), 5200);
    });
    return () => {
      disposed = true;
      if (toastTimer) window.clearTimeout(toastTimer);
    };
  }, [runtimeApi]);

  useEffect(() => {
    if (!runtimeApi?.system?.windowState) return;
    runtimeApi.system.windowState().then((state) => setWindowMaximized(Boolean(state.maximized))).catch(() => {});
  }, [runtimeApi]);

  useEffect(() => {
    if (!runtimeApi) return undefined;
    let disposed = false;
    Promise.all([runtimeApi.system.info(), runtimeApi.system.toolsStatus(), runtimeApi.system.driversStatus(), runtimeApi.system.riskStatus()]).then(([info, tools, drivers, consent]) => {
      if (disposed) return;
      const platformNames = { win32: "Windows", linux: "Ubuntu Linux" };
      const nextInfo = { ...info, platformLabel: `${platformNames[info.platform] || info.platform} ${info.arch}` };
      setSystemInfo(nextInfo);
      setToolStatuses(tools);
      setDriverStatuses(drivers);
      const onboardingRecord = readStoredObject(ONBOARDING_KEY);
      setOnboardingRequired(!isOnboardingRecordValid(onboardingRecord));
      const stored = consent?.record ?? null;
      const valid = consent?.valid === true && isRiskConfirmationValid(stored, info.appVersion);
      if (valid) {
        setRiskRecord({ ...stored, confirmedAtText: new Date(stored.confirmedAt).toLocaleString("zh-CN", { hour12: false }) });
        setRiskRequired(false);
      } else {
        setRiskRecord(null);
        setRiskRequired(true);
      }
    }).catch(() => {
      if (!disposed) {
        setOnboardingRequired(true);
        setRiskRequired(true);
      }
    });
    runtimeApi.system.usbDriverDiagnostics?.().then((diagnostics) => {
      if (!disposed) setUsbDriverDiagnostics(diagnostics);
    }).catch((error) => {
      if (!disposed) setUsbDriverDiagnostics({ supported: true, devices: [], missingCount: 0, googleCompatibleMissingCount: 0, vendorDriverRequiredCount: 0, error: error.message || "无法读取当前 USB 驱动状态" });
    });
    const unsubscribe = runtimeApi.system.onNotificationOpen?.(({ result }) => {
      if (!result) return;
      const normalized = setResult(result);
      setNotificationResult(normalized);
      setTaskCollapsed(false);
      setModal("task-result");
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, [runtimeApi]);

  useEffect(() => {
    if (!runtimeApi?.tasks?.list) return undefined;
    let disposed = false;
    const refreshActiveTasks = async () => {
      try {
        const nextTasks = await runtimeApi.tasks.list();
        if (!disposed) setActiveTasks(Array.isArray(nextTasks) ? nextTasks : []);
      } catch {
        if (!disposed) setActiveTasks([]);
      }
    };
    refreshActiveTasks();
    const timer = window.setInterval(refreshActiveTasks, 800);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [runtimeApi]);

  useEffect(() => {
    if (!runtimeApi?.scrcpy?.list || mirrorSessions.length === 0) return undefined;
    let disposed = false;
    const refreshMirrorSession = async () => {
      try {
        const sessions = await runtimeApi.scrcpy.list();
        if (disposed) return;
        const liveSerials = new Set(sessions.map((session) => session.serial));
        const ended = mirrorSessions.filter((session) => !liveSerials.has(session.serial));
        if (ended.length === 0) return;
        const endedSerials = new Set(ended.map((session) => session.serial));
        setMirrorSessions((current) => current.filter((session) => !endedSerials.has(session.serial)));
        if (mirrorSessions.length === ended.length) setTask((current) => current?.kind === "scrcpy" ? null : current);
        for (const session of ended) setResult({ title: "投屏会话已结束", detail: `${session.serial} · 投屏窗口已关闭或设备已断开`, kind: "设备投屏", tone: "neutral", deviceName: session.deviceName || session.serial });
      } catch {
        // 短暂查询失败不改变会话状态，下一轮继续核对。
      }
    };
    refreshMirrorSession();
    const timer = window.setInterval(refreshMirrorSession, 1000);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [mirrorSessions, runtimeApi, setResult]);

  const showToast = (message, tone = "success") => {
    setToast({ message, tone });
    window.setTimeout(() => setToast(null), 2600);
  };

  const cycleTheme = () => setTheme((current) => current === "system" ? "light" : current === "light" ? "dark" : "system");

  const controlDesktopWindow = async (action) => {
    if (!runtimeApi?.system?.windowControl) return;
    try {
      const state = await runtimeApi.system.windowControl(action);
      setWindowMaximized(Boolean(state.maximized));
    } catch (error) {
      showToast(error.message || "窗口操作失败", "warning");
    }
  };

  const openTaskNotifications = () => {
    setTaskCollapsed(false);
    window.requestAnimationFrame(() => document.querySelector(".recent-section")?.scrollIntoView({ block: "nearest" }));
  };

  const completeOnboarding = () => {
    window.localStorage.setItem(ONBOARDING_KEY, JSON.stringify(createOnboardingRecord()));
    setOnboardingRequired(false);
    setRiskRequired(true);
  };

  const confirmRisk = async ({ acknowledged, phrase }) => {
    const appVersion = systemInfo?.appVersion || "1.0.0";
    try {
      const record = runtimeApi
        ? await runtimeApi.system.confirmRisk(acknowledged, phrase)
        : createRiskConfirmationRecord(appVersion);
      window.localStorage.setItem(RISK_CONFIRMATION_KEY, JSON.stringify(record));
      setRiskRecord({ ...record, confirmedAtText: new Date(record.confirmedAt).toLocaleString("zh-CN", { hour12: false }) });
      setRiskRequired(false);
      showToast("风险确认已记录");
    } catch (error) {
      showToast(error.message || "风险确认保存失败", "warning");
    }
  };

  const declineRisk = async () => {
    if (runtimeApi) await runtimeApi.system.quit();
    else window.close();
  };

  const clearRiskConfirmation = async () => {
    try {
      if (runtimeApi) await runtimeApi.system.clearRisk();
      window.localStorage.removeItem(RISK_CONFIRMATION_KEY);
      setRiskRecord(null);
      setRiskRequired(true);
    } catch (error) {
      showToast(error.message || "清除风险确认失败", "warning");
    }
  };

  const clearSessionResults = async () => {
    const resultIds = new Set(sessionResults.map((item) => item.id));
    const notificationIds = [...new Set(sessionResults.map((item) => item.notificationId).filter(Boolean))];
    if (runtimeApi) {
      await Promise.all(notificationIds.map((notificationId) => runtimeApi.system.clearNotification(notificationId).catch(() => {})));
    }
    setSessionResults((current) => removeSessionResults(current, resultIds));
    setNotificationResult((current) => current && resultIds.has(current.id) ? null : current);
  };

  const copyTaskResult = async (taskResult) => {
    const current = taskResult || notificationResult || result;
    if (!current) return;
    const status = current.status || (current.tone === "warning" ? "失败" : "成功");
    const deviceName = current.deviceName || "未记录";
    const lines = [
      `任务状态：${status}`,
      `设备：${deviceName}`,
      `任务类型：${current.kind || "任务类型未记录"}`,
      `结果：${current.title || "未记录"}`,
      `完成时间：${current.completedAtText || "刚刚"}`,
      "",
      current.detail || "暂无详细信息",
    ];
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      showToast("任务详情已复制", "neutral");
    } catch {
      showToast("无法访问剪贴板，请手动选择详情文本", "warning");
    }
  };

  const copyEdlHardwareCandidate = async (candidate) => {
    try {
      await navigator.clipboard.writeText(serializeEdlHardwareCandidate(candidate));
      showToast("9008硬件候选JSON已复制；请人工复核后再更新支持矩阵", "neutral");
    } catch {
      showToast("无法复制9008硬件候选JSON", "warning");
    }
  };

  const sendTaskNotification = async (taskResult) => {
    const normalized = {
      ...taskResult,
      status: taskResult.status || (taskResult.tone === "warning" ? "失败" : "成功"),
      deviceName: taskResult.deviceName || "未记录",
      completedAtText: taskResult.completedAtText || new Date().toLocaleString("zh-CN", { hour12: false }),
    };
    if (!runtimeApi) return normalized;
    try {
      const response = await runtimeApi.system.notify({ id: normalized.notificationId, title: normalized.title, body: formatTaskNotificationBody(normalized), result: normalized });
      return { ...normalized, notificationId: response.id };
    } catch {
      return normalized;
    }
  };

  const refreshUsbDriverDiagnostics = async ({ notify = true } = {}) => {
    if (!runtimeApi?.system?.usbDriverDiagnostics) return null;
    setUsbDriverDiagnosticsLoading(true);
    try {
      const diagnostics = await runtimeApi.system.usbDriverDiagnostics();
      setUsbDriverDiagnostics(diagnostics);
      if (notify) {
        if (diagnostics.missingCount > 0) showToast(`检测到 ${diagnostics.missingCount} 个设备当前无可用驱动`, "warning");
        else showToast(diagnostics.devices.length > 0 ? "当前连接设备驱动状态正常" : "未发现需要诊断的 USB 设备", "neutral");
      }
      return diagnostics;
    } catch (error) {
      setUsbDriverDiagnostics({ supported: true, devices: [], missingCount: 0, googleCompatibleMissingCount: 0, vendorDriverRequiredCount: 0, error: error.message || "无法读取当前 USB 驱动状态" });
      if (notify) showToast(error.message || "USB 驱动检测失败", "warning");
      return null;
    } finally {
      setUsbDriverDiagnosticsLoading(false);
    }
  };

  const installDriver = async (driverId) => {
    if (installingDriverId) return;
    if (!runtimeApi) {
      if (driverId === "qualcomm-userspace") {
        setDriverCommand("sudo apt install '/tool/drivers/linux/qualcomm-userspace-driver.deb'");
        setModal("driver-command");
      } else showToast(`已打开 ${DRIVER_LABELS[driverId] || driverId} 安装包`, "neutral");
      return;
    }
    setInstallingDriverId(driverId);
    try {
      if (driverId === "google-usb") {
        const response = await runtimeApi.system.installGoogleUsbDriver();
        showToast(response.message || "Google USB Driver 安装流程已完成", "neutral");
        await refreshUsbDriverDiagnostics({ notify: false });
        return;
      }
      const response = await runtimeApi.system.openDriver(driverId);
      if (response.command) {
        setDriverCommand(response.command);
        setModal("driver-command");
      } else {
        showToast(response.message || "驱动安装流程已完成", "neutral");
        await refreshUsbDriverDiagnostics({ notify: false });
      }
    } catch (error) {
      showToast(error.message || "无法打开驱动安装包", "warning");
    } finally {
      setInstallingDriverId("");
    }
  };

  const selectVendorDriver = async () => {
    if (installingDriverId) return;
    if (!runtimeApi) {
      showToast("请选择 .exe、.msi 或 .zip 厂商驱动包", "neutral");
      return;
    }
    const selection = await runtimeApi.system.selectFile({ filters: [{ name: "驱动安装包", extensions: ["exe", "msi", "zip"] }], properties: ["openFile"] });
    if (selection.canceled || !selection.paths[0]) return;
    setInstallingDriverId("vendor");
    try {
      const response = await runtimeApi.system.openDriverPath(selection.paths[0]);
      showToast(response.message || "厂商驱动安装流程已完成", "neutral");
      if (!response.openedArchive) await refreshUsbDriverDiagnostics({ notify: false });
    } catch (error) {
      showToast(error.message || "无法打开厂商驱动", "warning");
    } finally {
      setInstallingDriverId("");
    }
  };

  const copyDriverCommandAndOpen = async () => {
    try {
      await navigator.clipboard.writeText(driverCommand);
      if (runtimeApi) await runtimeApi.system.openTerminal();
      setModal(null);
      showToast("安装命令已复制，请在终端中粘贴并执行", "neutral");
    } catch (error) {
      showToast(error.message || "无法打开终端", "warning");
    }
  };

  const selectToolMigrationTarget = async () => {
    try {
      let targetRoot = "/可写目录/tool";
      if (runtimeApi) {
        const selection = await runtimeApi.system.selectFile({ properties: ["openDirectory", "createDirectory"] });
        if (selection.canceled || !selection.paths[0]) return;
        targetRoot = selection.paths[0];
      }
      const plan = runtimeApi
        ? await runtimeApi.system.toolMigrationPlan(targetRoot)
        : { sourceRoot: "/应用目录/tool", targetRoot, totalFiles: 128, conflicts: ["linux-x64/platform-tools/adb", "drivers/windows/usb_driver_r13-windows.zip"] };
      setMigrationPlan(plan);
      setModal("tool-migration");
    } catch (error) {
      showToast(error.message || "无法使用所选工具目录", "warning");
    }
  };

  const executeToolMigration = async (decisions) => {
    try {
      const response = runtimeApi ? await runtimeApi.system.migrateTools(migrationPlan.targetRoot, decisions) : { ...migrationPlan, copied: migrationPlan.totalFiles - Object.values(decisions).filter((value) => value === "skip").length, skipped: Object.values(decisions).filter((value) => value === "skip").length, toolRoot: migrationPlan.targetRoot };
      setToolWritablePromptDismissed(true);
      setModal(null);
      setMigrationPlan(null);
      if (runtimeApi) {
        const [info, tools, drivers] = await Promise.all([runtimeApi.system.info(), runtimeApi.system.toolsStatus(), runtimeApi.system.driversStatus()]);
        const platformNames = { win32: "Windows", linux: "Ubuntu Linux" };
        setSystemInfo({ ...info, platformLabel: `${platformNames[info.platform] || info.platform} ${info.arch}` });
        setToolStatuses(tools);
        setDriverStatuses(drivers);
      } else setSystemInfo((current) => ({ ...current, toolRoot: response.toolRoot, toolWritable: true }));
      showToast(`工具迁移完成：复制 ${response.copied} 个，跳过 ${response.skipped} 个`);
    } catch (error) {
      showToast(error.message || "工具目录迁移失败", "warning");
    }
  };

  const refreshDevices = async ({ preferredIdentity = null } = {}) => {
    if (refreshing) return;
    const detailsRequestId = ++deviceDetailsRequestRef.current;
    setRefreshing(true);
    if (!runtimeApi) {
      window.setTimeout(() => {
        setRefreshing(false);
        showToast("设备列表已刷新");
      }, 900);
      return;
    }
    try {
      const partials = new Map();
      let preferredDetailsPromise = null;
      let preferredDetailsDeviceId = null;
      setDevices([]);
      setSelected(null);
      setDeviceDetails(null);
      setLoadingDetails(false);
      const discovery = await discoverDevices(runtimeApi, { onPartial: (partial) => {
        partials.set(partial.source, partial.devices);
        const partialDevices = ["adb", "fastboot", "edl"].flatMap((source) => partials.get(source) || []);
        setDevices(partialDevices);
        const partialPreferred = selectPreferredDiscoveredDevice(partialDevices, preferredIdentity);
        if (partialPreferred && !preferredDetailsPromise) {
          if (deviceDetailsRequestRef.current === detailsRequestId) setSelected(partialPreferred.id);
          preferredDetailsDeviceId = partialPreferred.id;
          preferredDetailsPromise = loadDeviceDetails(partialPreferred, runtimeApi).catch(() => null);
          preferredDetailsPromise.then((details) => {
            if (deviceDetailsRequestRef.current === detailsRequestId) setDeviceDetails(details);
          });
        }
      } });
      setDevices(discovery.devices);
      const preferredDevice = selectPreferredDiscoveredDevice(discovery.devices, preferredIdentity);
      const finalDetails = preferredDevice
        ? await (preferredDetailsPromise && preferredDetailsDeviceId === preferredDevice.id
          ? preferredDetailsPromise
          : loadDeviceDetails(preferredDevice, runtimeApi).catch(() => null))
        : null;
      if (deviceDetailsRequestRef.current === detailsRequestId) {
        setSelected(preferredDevice?.id ?? null);
        setDeviceDetails(finalDetails);
      }
      const conflict = discovery.errors.find((entry) => entry.source === "adb" && ["VERSION_CONFLICT", "PORT_OCCUPIED", "DEVICE_OFFLINE"].includes(entry.category));
      if (conflict) {
        setAdbConflict(conflict);
        setModal("adb-conflict");
      }
      if (discovery.errors.length > 0) {
        showToast(`发现 ${discovery.devices.length} 台设备，${discovery.errors.length} 个工具暂不可用`, "warning");
      } else {
        showToast(`已发现 ${discovery.devices.length} 台设备`);
      }
      return { ...discovery, preferredDevice };
    } catch (error) {
      showToast(error.message || "设备刷新失败", "warning");
      return null;
    } finally {
      setRefreshing(false);
    }
  };

  const pairWirelessDevice = async ({ host, port, pairingCode }) => {
    const endpoint = `${String(host).trim()}:${Number(port)}`;
    if (runtimeApi) await runtimeApi.adb.pair({ host, port: Number(port), pairingCode });
    const record = { endpoint, host: String(host).trim(), port: Number(port), pairedAt: new Date().toISOString() };
    setWirelessPairHistory((current) => [record, ...current.filter((entry) => entry.endpoint !== endpoint)].slice(0, 20));
    showToast(`已完成无线配对：${endpoint}`);
  };

  const connectWirelessDevice = async ({ host, port, note = "", save = true }) => {
    const portNumber = Number(port);
    const endpoint = `${String(host).trim()}:${portNumber}`;
    const nextFavorites = save ? upsertWirelessFavorite(wirelessFavorites, { host, port: portNumber, note }) : null;
    if (runtimeApi) await runtimeApi.adb.connect({ host, port: portNumber });
    if (nextFavorites) setWirelessFavorites(nextFavorites);
    setModal(null);
    setResult({ title: "无线 ADB 连接成功", detail: endpoint, kind: "无线 ADB 连接", deviceName: note || endpoint });
    showToast(`已连接无线设备 ${String(host).trim()}:${portNumber}`);
    if (runtimeApi) await refreshDevices();
  };

  const reconnectWirelessDevice = async (favorite) => {
    const resultTarget = createOperationResultTarget(null, favorite.note || favorite.endpoint);
    if (runtimeApi) await runtimeApi.adb.connect({ host: favorite.host, port: favorite.port });
    setWirelessFavorites((current) => upsertWirelessFavorite(current, { ...favorite, lastConnectedAt: new Date().toISOString() }));
    setModal(null);
    setResult({ title: "无线 ADB 重新连接成功", detail: favorite.endpoint, kind: "无线 ADB 连接", deviceName: resultTarget.deviceName });
    showToast(`已重新连接 ${favorite.note || favorite.endpoint}`);
    if (runtimeApi) await refreshDevices();
  };

  const deleteWirelessFavorite = (endpoint) => {
    setWirelessFavorites((current) => removeWirelessFavorite(current, endpoint));
    showToast("已删除无线设备收藏", "neutral");
  };

  const copyAdbCommands = async () => {
    try {
      await navigator.clipboard.writeText("adb kill-server\nadb start-server");
      showToast("处理命令已复制");
    } catch {
      showToast("无法访问剪贴板，请手动复制弹窗中的命令", "warning");
    }
  };

  const openOfflineAdbRecovery = () => {
    if (!selectedDevice || selectedDevice.mode !== "adb" || selectedDevice.state !== "offline") {
      showToast("当前所选设备不是 ADB 离线状态", "warning");
      return;
    }
    setAdbConflict({
      category: "DEVICE_OFFLINE",
      message: `设备 ${selectedDevice.displayName || selectedDevice.serial} 当前处于 offline。可先复制命令手动处理，或明确确认后由应用重启 ADB 服务。`,
    });
    setModal("adb-conflict");
  };

  const restartAdbServer = async () => {
    try {
      if (runtimeApi) await runtimeApi.adb.restartServer(true);
      setAdbConflict(null);
      setModal(null);
      showToast("ADB 服务已使用内置工具重新启动");
      if (runtimeApi) await refreshDevices();
    } catch (error) {
      showToast(error.message || "ADB 服务重启失败", "warning");
    }
  };

  const selectDevice = async (id) => {
    const detailsRequestId = ++deviceDetailsRequestRef.current;
    setSelected(id);
    const device = devices.find((item) => item.id === id);
    if (!runtimeApi || !device) {
      setDeviceDetails(id === "nx809j" ? mockNx809jDetails : null);
      return;
    }
    setDeviceDetails(null);
    setLoadingDetails(true);
    try {
      const details = await loadDeviceDetails(device, runtimeApi);
      if (deviceDetailsRequestRef.current === detailsRequestId) setDeviceDetails(details);
    } catch (error) {
      if (deviceDetailsRequestRef.current === detailsRequestId) showToast(error.message || "设备信息读取失败", "warning");
    } finally {
      if (deviceDetailsRequestRef.current === detailsRequestId) setLoadingDetails(false);
    }
  };

  const inspectApk = async (filePath, user = 0, targetDevice = installTarget) => {
    const inspectionRequestId = ++apkInspectionRequestRef.current;
    setApkInspectionLoading(true);
    setApkInspectionError("");
    try {
      const inspection = runtimeApi
        ? await runtimeApi.apk.inspect({ apkPath: filePath, serial: targetDevice?.serial, user })
        : { ...mockApkInspection, user, installed: { ...mockApkInspection.installed, user } };
      if (apkInspectionRequestRef.current === inspectionRequestId) setApkInspection(inspection);
      return inspection;
    } catch (error) {
      if (apkInspectionRequestRef.current === inspectionRequestId) {
        setApkInspection(null);
        setApkInspectionError(error.message || "APK 信息解析失败；仍可继续安装");
      }
      return null;
    } finally {
      if (apkInspectionRequestRef.current === inspectionRequestId) setApkInspectionLoading(false);
    }
  };

  const loadAndroidUsersForInstall = (targetDevice) => {
    const usersRequestId = ++androidUsersRequestRef.current;
    if (!runtimeApi) return;
    runtimeApi.adb.users(targetDevice.serial)
      .then((users) => {
        if (androidUsersRequestRef.current === usersRequestId) setAndroidUsers(users);
      })
      .catch(() => {
        if (androidUsersRequestRef.current === usersRequestId) setAndroidUsers([{ id: 0, name: "主用户", flags: "" }]);
      });
  };

  const selectApk = async () => {
    if (!selectedDevice || selectedDevice.mode !== "adb" || !selectedDevice.online) {
      showToast("请先选择已授权的 ADB 设备", "warning");
      return;
    }
    const targetDevice = createAdbOperationTarget(selectedDevice);
    let filePath = "LS 工具助手.apk";
    if (runtimeApi) {
      const selection = await runtimeApi.system.selectFile({ filters: [{ name: "Android APK", extensions: ["apk"] }], properties: ["openFile"] });
      if (selection.canceled || !selection.paths[0]) return;
      filePath = selection.paths[0];
    }
    setInstallTarget(targetDevice);
    setInstallFile(filePath);
    setApkInspection(null);
    setApkInspectionError("");
    setModal("install");
    loadAndroidUsersForInstall(targetDevice);
    await inspectApk(filePath, 0, targetDevice);
  };

  const reselectInstallApk = async (user = 0) => {
    const targetDevice = resolveAdbOperationTarget(devices, installTarget);
    if (!targetDevice) {
      setModal(null);
      showToast("安装目标设备已断开或失去授权，请重新创建安装任务", "warning");
      return;
    }
    let filePath = "LS 工具助手.apk";
    if (runtimeApi) {
      const selection = await runtimeApi.system.selectFile({ filters: [{ name: "Android APK", extensions: ["apk"] }], properties: ["openFile"] });
      if (selection.canceled || !selection.paths[0]) return;
      filePath = selection.paths[0];
    }
    setInstallFile(filePath);
    setApkInspection(null);
    setApkInspectionError("");
    await inspectApk(filePath, user, installTarget);
  };

  const openDroppedApk = async (filePath, targetDevice) => {
    setInstallTarget(targetDevice);
    setInstallFile(filePath);
    setApkInspection(null);
    setApkInspectionError("");
    setModal("install");
    loadAndroidUsersForInstall(targetDevice);
    await inspectApk(filePath, 0, targetDevice);
  };

  const executeFilePush = async (decision, explicitPlan = null) => {
    const plan = explicitPlan || pendingFilePush;
    setModal(null);
    setPendingFilePush(null);
    if (!plan) return;
    const resultTarget = createOperationResultTarget(plan.target);
    const targetDevice = resolveAdbOperationTarget(devices, plan.target);
    if (!targetDevice || plan.serial !== plan.target?.serial) {
      setTask(null);
      setResult({ title: "文件推送已阻断", detail: `${plan.filename} · 原目标设备已断开或失去授权`, kind: "ADB 文件传输", tone: "warning", deviceName: plan.target?.displayName || plan.target?.name || plan.target?.serial || "未记录" });
      showToast("原目标设备已断开或失去授权，请重新拖放文件", "warning");
      return;
    }
    if (decision === "skip" || decision === "cancel") {
      setResult({ title: decision === "skip" ? "已跳过同名文件" : "文件推送已取消", detail: `${plan.filename} · /sdcard/Download`, kind: "ADB 文件传输", tone: "neutral", deviceName: resultTarget.deviceName });
      showToast(decision === "skip" ? "已跳过当前文件" : "已取消文件推送", "neutral");
      return;
    }
    setTask({ name: `推送 ${plan.filename}`, kind: "ADB 文件传输", progress: 28, step: "正在写入 /sdcard/Download", status: "running", deviceName: resultTarget.deviceName });
    try {
      const response = runtimeApi ? await runtimeApi.adb.pushDownload({ serial: plan.target.serial, filePath: plan.localPath, decision }) : await new Promise((resolve) => window.setTimeout(() => resolve({ pushed: true, filename: decision === "rename" ? `示例文件 (1).txt` : plan.filename, destination: `/sdcard/Download/${decision === "rename" ? "示例文件 (1).txt" : plan.filename}` }), 500));
      setTask({ name: `推送 ${response.filename}`, kind: "ADB 文件传输", progress: 100, step: "推送完成", status: "done", deviceName: resultTarget.deviceName });
      setResult({ title: "文件推送完成", detail: `${targetDevice.name} · ${response.destination}`, kind: "ADB 文件传输", deviceName: targetDevice.displayName || targetDevice.name });
      showToast(`已推送到 ${response.destination}`);
    } catch (error) {
      setTask(null);
      if (error.code === "DOWNLOAD_FILE_CONFLICT") {
        try {
          const refreshedPlan = runtimeApi ? await runtimeApi.adb.planDownloadPush({ serial: plan.target.serial, filePath: plan.localPath }) : plan;
          setPendingFilePush({ ...refreshedPlan, target: plan.target });
          setModal("file-push-conflict");
          showToast("设备端刚出现同名文件，请重新选择处理方式", "warning");
          return;
        } catch (refreshError) {
          setResult({ title: "文件推送已阻断", detail: `${plan.filename} · 无法重新核对 Download 目录：${formatTaskError(refreshError)}`, kind: "ADB 文件传输", tone: "warning", deviceName: resultTarget.deviceName });
          showToast("无法重新核对 Download 目录，已停止推送", "warning");
          return;
        }
      }
      setResult({ title: "文件推送失败", detail: `${plan.filename} · ${formatTaskError(error)}`, kind: "ADB 文件传输", tone: "warning", deviceName: resultTarget.deviceName });
      showToast(error.message || "文件推送失败", "warning");
    }
  };

  const handleFileDrop = async (event) => {
    event.preventDefault();
    setDragActive(false);
    if (!selectedDevice || selectedDevice.mode !== "adb" || !selectedDevice.online) {
      showToast("请先选择已授权的 ADB 设备再拖放文件", "warning");
      return;
    }
    const targetDevice = createAdbOperationTarget(selectedDevice);
    const files = [...(event.dataTransfer?.files || [])];
    if (files.length === 0) return;
    if (files.length > 1) showToast("首版每次仅处理一个拖入文件", "neutral");
    const file = files[0];
    const filePath = runtimeApi ? runtimeApi.system.pathForFile(file) : file.name;
    if (!filePath) {
      showToast("无法取得拖入文件的本地路径", "warning");
      return;
    }
    if (/\.apk$/i.test(file.name || filePath)) {
      await openDroppedApk(filePath, targetDevice);
      return;
    }
    try {
      const rawPlan = runtimeApi ? await runtimeApi.adb.planDownloadPush({ serial: targetDevice.serial, filePath }) : { serial: targetDevice.serial, localPath: filePath, filename: file.name || "示例文件.txt", destination: `/sdcard/Download/${file.name || "示例文件.txt"}`, collision: true };
      const plan = { ...rawPlan, target: targetDevice };
      setPendingFilePush(plan);
      if (plan.collision) setModal("file-push-conflict");
      else await executeFilePush(undefined, plan);
    } catch (error) {
      setPendingFilePush(null);
      showToast(error.message || "无法检查 Download 同名文件", "warning");
    }
  };

  const changeInstallUser = async (user) => {
    if (installFile && installTarget) await inspectApk(installFile, Number(user), installTarget);
  };

  const selectFastbootImage = async () => {
    if (!runtimeApi) return "boot.img";
    const selection = await runtimeApi.system.selectFile({ filters: [{ name: "Android 镜像", extensions: ["img"] }], properties: ["openFile"] });
    return selection.canceled ? "" : selection.paths[0] || "";
  };

  const selectProgrammerFile = async () => {
    if (!runtimeApi) return "prog_firehose_ddr.elf";
    const selection = await runtimeApi.system.selectFile({ filters: [{ name: "Qualcomm Programmer", extensions: ["mbn", "elf"] }], properties: ["openFile"] });
    return selection.canceled ? "" : selection.paths[0] || "";
  };

  const probeEdlDevice = async (programmerOverride) => {
    const model = supportedModels.find((entry) => entry.code === edlModelCode);
    const resultTarget = createOperationResultTarget(selectedDevice, model?.code || "9008 设备");
    if (!model || selectedDevice?.mode !== "edl") {
      showToast("请先完成已支持机型预选与 9008 设备关联", "warning");
      return;
    }
    if (edlOperationExecutionRef.current) return;
    edlOperationExecutionRef.current = true;
    setTask({ name: "Sahara / Firehose 复核", kind: "9008 探测", progress: 30, step: "正在加载 Programmer 并执行 Sahara 握手", status: "running", deviceName: resultTarget.deviceName });
    try {
      const verification = runtimeApi
        ? await runtimeApi.edl.probe({ deviceId: selectedDevice.serial, modelCode: model.code, programmerOverride, discoveryFacts: { chipId: selectedDevice.chipId ?? null, vid: selectedDevice.vid ?? null, pid: selectedDevice.pid ?? null } })
        : { deviceId: String(selectedDevice.serial), token: "mock-verification-token", model, programmer: { source: programmerOverride ? "third-party" : "built-in", verified: !programmerOverride }, facts: { hwid: "0x0000000000000294", chipId: "660", boardId: "CANOE", storageType: model.storage, sectorSize: 4096, numLuns: 2 } };
      setEdlVerification(verification);
      setEdlPartitionScan(null);
      setEdlFlashPartitionId("");
      setEdlFlashImagePath("");
      setEdlFlashInspection(null);
      setEdlBuildPath("");
      setEdlBuildInspection(null);
      setEdlBuildPostAction("");
      setModal(null);
      setTask({ name: "Sahara / Firehose 复核", kind: "9008 探测", progress: 100, step: "硬件复核通过", status: "done", deviceName: resultTarget.deviceName });
      setResult({ title: "Firehose 硬件复核通过", detail: `${model.code} · ${verification.facts?.hwid || verification.facts?.chipId || verification.facts?.edlChipId || "硬件信息已核验"}`, kind: "9008 硬件复核", deviceName: resultTarget.deviceName });
      showToast("硬件复核通过，已生成限时 9008 读写授权");
    } catch (error) {
      setEdlVerification(null);
      setEdlPartitionScan(null);
      setEdlFlashPartitionId("");
      setEdlFlashImagePath("");
      setEdlFlashInspection(null);
      setEdlBuildPath("");
      setEdlBuildInspection(null);
      setEdlBuildPostAction("");
      setModal(null);
      setTask(null);
      const programmerRejected = error?.code === "EDL_PROGRAMMER_REJECTED_BY_TARGET";
      const failure = formatTaskError(error);
      const detail = /长按电源键/.test(failure) ? failure : `${failure}\n本次 9008 任务已结束，禁止继续读写；请手动长按电源键重启设备。`;
      setResult({ title: programmerRejected ? "Programmer 被目标设备拒绝" : "9008 硬件复核失败", detail, kind: "9008 硬件复核", tone: "warning", deviceName: resultTarget.deviceName, edlHardwareCandidate: buildEdlHardwareCandidate({ modelCode: error?.modelCode || model.code, facts: error?.facts }) });
      showToast(programmerRejected ? "Programmer 不兼容或无效，本次任务已结束" : error.message || "Sahara / Firehose 复核失败，请手动长按电源键重启", "warning");
    } finally {
      edlOperationExecutionRef.current = false;
    }
  };

  const scanEdlPartitions = async () => {
    const model = selectedEdlModel;
    const verification = activeEdlVerification;
    const resultTarget = createOperationResultTarget(selectedDevice, model?.code || "9008 设备");
    if (!model || !verification?.token || selectedDevice?.mode !== "edl") {
      showToast("当前选择的 9008 设备未绑定此 Firehose 授权，请重新复核", "warning");
      return;
    }
    if (edlOperationExecutionRef.current) return;
    edlOperationExecutionRef.current = true;
    setEdlScanLoading(true);
    setTask({ name: "扫描 GPT 与分区", kind: "9008 扫描", progress: 24, step: "正在读取各 LUN 主 GPT", status: "running", deviceName: resultTarget.deviceName });
    try {
      const scan = runtimeApi ? await runtimeApi.edl.scanPartitions({ deviceId: selectedDevice.serial, modelCode: model.code, verificationToken: verification.token }) : { ...mockEdlPartitionScan, deviceId: String(selectedDevice.serial), verificationToken: verification.token, modelCode: model.code };
      setEdlPartitionScan(scan);
      setEdlFlashPartitionId("");
      setEdlFlashImagePath("");
      setEdlFlashInspection(null);
      setTask({ name: "扫描 GPT 与分区", kind: "9008 扫描", progress: 100, step: "分区清单已生成", status: "done", deviceName: resultTarget.deviceName });
      setResult({ title: "9008 分区扫描完成", detail: `${model.code} · ${scan.numLuns} 个 LUN · ${scan.partitions.length} 个分区`, kind: "9008 分区扫描", deviceName: resultTarget.deviceName });
      showToast(`已识别 ${scan.partitions.length} 个 GPT 分区`);
    } catch (error) {
      setEdlPartitionScan(null);
      setTask(null);
      setResult({ title: "9008 分区扫描失败", detail: formatTaskError(error), kind: "9008 分区扫描", tone: "warning", deviceName: resultTarget.deviceName });
      showToast(error.message || "GPT 分区扫描失败", "warning");
    } finally {
      edlOperationExecutionRef.current = false;
      setEdlScanLoading(false);
    }
  };

  const backupEdlPartitions = async (partitionIds) => {
    const model = selectedEdlModel;
    const verification = activeEdlVerification;
    const partitionScan = activeEdlPartitionScan;
    const resultTarget = createOperationResultTarget(selectedDevice, model?.code || "9008 设备");
    if (!model || !verification?.token || !partitionScan?.scanToken || selectedDevice?.mode !== "edl") {
      showToast("当前分区扫描结果无效，请重新完成硬件复核和扫描", "warning");
      return;
    }
    if (edlOperationExecutionRef.current) return;
    edlOperationExecutionRef.current = true;
    let outputRoot = "/备份目录";
    if (runtimeApi) {
      let selection;
      try {
        selection = await runtimeApi.system.selectFile({ properties: ["openDirectory", "createDirectory"] });
      } catch (error) {
        edlOperationExecutionRef.current = false;
        showToast(error.message || "无法打开备份目录选择器", "warning");
        return;
      }
      if (selection.canceled || !selection.paths[0]) {
        edlOperationExecutionRef.current = false;
        return;
      }
      outputRoot = selection.paths[0];
    }
    setEdlBackupRunning(true);
    setTask({ name: `9008 全分区备份（${partitionIds.length}）`, kind: "9008 备份", progress: 12, step: "正在读取分区与主/备 GPT，任务不可取消", status: "running", deviceName: resultTarget.deviceName });
    try {
      const response = runtimeApi ? await runtimeApi.edl.backupPartitions({ deviceId: selectedDevice.serial, modelCode: model.code, verificationToken: verification.token, scanToken: partitionScan.scanToken, partitionIds, outputRoot }) : await new Promise((resolve) => window.setTimeout(() => resolve({ outputDirectory: `/备份目录/AndroidDeviceHelper_${model.code}_20260829T120000Z`, partitionCount: partitionIds.length, fileCount: partitionIds.length + mockEdlPartitionScan.numLuns * 2, verification: { verified: true, algorithm: "SHA-256", fileCount: partitionIds.length + mockEdlPartitionScan.numLuns * 2 } }), 850));
      setEdlPartitionScan(null);
      if (!response.verification?.verified) throw new Error("备份文件未通过完成后自动校验");
      setTask({ name: `9008 全分区备份（${partitionIds.length}）`, kind: "9008 备份", progress: 100, step: "SHA-256 自动复核完成", status: "done", deviceName: resultTarget.deviceName });
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "9008 全分区备份完成", detail: `${model.code} · ${response.partitionCount} 个分区 · SHA-256 已校验 ${response.verification.fileCount} 个文件 · ${response.outputDirectory}`, kind: "9008 备份", tone: "success", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast("备份完成，文件已通过 SHA-256 自动复核");
    } catch (error) {
      setEdlPartitionScan(null);
      setTask(null);
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "9008 全分区备份失败", detail: `${model.code} · ${formatTaskError(error)} · ${backupCleanupDetail(error)}`, kind: "9008 备份", tone: "warning", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast(error.message || `9008 备份失败，${backupCleanupDetail(error)}`, "warning");
    } finally {
      edlOperationExecutionRef.current = false;
      setEdlBackupRunning(false);
    }
  };

  const changeEdlFlashPartition = (partitionId) => {
    setEdlFlashPartitionId(partitionId);
    setEdlFlashImagePath("");
    setEdlFlashInspection(null);
  };

  const selectEdlFlashImage = async () => {
    const model = selectedEdlModel;
    const verification = activeEdlVerification;
    const partitionScan = activeEdlPartitionScan;
    const partition = partitionScan?.partitions?.find((entry) => entry.id === edlFlashPartitionId);
    if (!model || !verification?.token || !partitionScan?.scanToken || !partition || selectedDevice?.mode !== "edl") {
      showToast("请先选择当前 GPT 或 dynamic super 中的目标分区", "warning");
      return;
    }
    let imagePath = "boot.img";
    if (runtimeApi) {
      const selection = await runtimeApi.system.selectFile({ filters: [{ name: "Android 镜像", extensions: ["img"] }], properties: ["openFile"] });
      if (selection.canceled || !selection.paths[0]) return;
      imagePath = selection.paths[0];
    }
    setEdlFlashImagePath(imagePath);
    setEdlFlashInspection(null);
    try {
      const payload = { deviceId: selectedDevice.serial, modelCode: model.code, verificationToken: verification.token, scanToken: partitionScan.scanToken, partitionId: partition.id, imagePath };
      const inspection = runtimeApi ? await runtimeApi.edl.inspectPartitionFlash(payload) : {
        deviceId: String(selectedDevice.serial),
        verificationToken: verification.token,
        scanToken: partitionScan.scanToken,
        modelCode: model.code,
        storageType: model.storage,
        partition: { ...partition, capacity: partition.sizeBytes },
        image: { path: imagePath, format: "raw", fileSize: Math.min(partition.sizeBytes, 64 * 1024 * 1024), expandedSize: Math.min(partition.sizeBytes, 64 * 1024 * 1024) },
        warnings: [],
      };
      setEdlFlashInspection(inspection);
      showToast("镜像格式与分区容量检查完成", "neutral");
    } catch (error) {
      setEdlFlashImagePath("");
      setEdlFlashInspection(null);
      showToast(error.message || "镜像检查失败", "warning");
    }
  };

  const executeEdlPartitionFlash = async (warningsConfirmed = false) => {
    const model = selectedEdlModel;
    const verification = activeEdlVerification;
    const partitionScan = activeEdlPartitionScan;
    const flashInspection = activeEdlFlashInspection;
    const resultTarget = createOperationResultTarget(selectedDevice, model?.code || "9008 设备");
    if (!model || !verification?.token || !partitionScan?.scanToken || !flashInspection || !edlFlashPartitionId || !edlFlashImagePath || selectedDevice?.mode !== "edl") {
      showToast("当前 9008 刷写上下文已失效，请重新扫描并选择镜像", "warning");
      return;
    }
    if (edlOperationExecutionRef.current) return;
    edlOperationExecutionRef.current = true;
    setModal(null);
    setEdlFlashRunning(true);
    setTask({ name: `9008 刷入 ${flashInspection.partition?.name || edlFlashPartitionId}`, kind: "9008 分区刷写", progress: 18, step: "正在写入分区，任务不可取消", status: "running", deviceName: resultTarget.deviceName });
    try {
      const payload = { deviceId: selectedDevice.serial, modelCode: model.code, verificationToken: verification.token, scanToken: partitionScan.scanToken, partitionId: edlFlashPartitionId, imagePath: edlFlashImagePath, warningsConfirmed };
      const response = runtimeApi ? await runtimeApi.edl.flashPartition(payload) : await new Promise((resolve) => window.setTimeout(() => resolve({ inspection: flashInspection, output: "Write completed" }), 850));
      setTask({ name: `9008 刷入 ${response.inspection?.partition?.name || flashInspection.partition?.name}`, kind: "9008 分区刷写", progress: 100, step: "写入完成", status: "done", deviceName: resultTarget.deviceName });
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "9008 分区刷写成功", detail: `${model.code} · ${response.inspection?.partition?.name || flashInspection.partition?.name} · ${edlFlashImagePath.split(/[\\/]/).pop()}`, kind: "9008 分区刷写", tone: "success", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast("9008 分区刷写完成");
    } catch (error) {
      setTask(null);
      setEdlVerification(null);
      setEdlPartitionScan(null);
      setEdlFlashPartitionId("");
      setEdlFlashImagePath("");
      setEdlFlashInspection(null);
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "9008 分区刷写失败", detail: `${model.code} · ${formatTaskError(error)} · 本次任务已结束，请手动长按电源键重启`, kind: "9008 分区刷写", tone: "warning", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast(error.message || "刷写失败，请手动长按电源键重启", "warning");
    } finally {
      edlOperationExecutionRef.current = false;
      setEdlFlashRunning(false);
    }
  };

  const requestEdlPartitionFlash = () => {
    if (!activeEdlFlashInspection) {
      showToast("请先选择并完成镜像检查", "warning");
      return;
    }
    if (activeEdlFlashInspection.warnings?.length) {
      setModal("edl-flash-warning");
      return;
    }
    void executeEdlPartitionFlash(false);
  };

  const selectEdlBuild = async () => {
    const model = selectedEdlModel;
    const verification = activeEdlVerification;
    const resultTarget = createOperationResultTarget(selectedDevice, model?.code || "9008 设备");
    if (!model || !verification?.token || selectedDevice?.mode !== "edl") {
      showToast("请先完成当前 9008 设备的 Firehose 硬件复核", "warning");
      return;
    }
    let buildPath = "/刷机包/NX809J";
    if (runtimeApi) {
      const selection = await runtimeApi.system.selectFile({ properties: ["openDirectory"] });
      if (selection.canceled || !selection.paths[0]) return;
      buildPath = selection.paths[0];
    }
    setEdlBuildPath(buildPath);
    setEdlBuildInspection(null);
    setEdlBuildPostAction("");
    try {
      const inspection = runtimeApi ? await runtimeApi.edl.inspectFlashBuild({ deviceId: selectedDevice.serial, modelCode: model.code, verificationToken: verification.token, buildPath }) : {
        deviceId: String(selectedDevice.serial),
        verificationToken: verification.token,
        model,
        trustedProduct: model.code,
        status: "ready",
        sessionEnded: false,
        blockingReason: null,
        packageInfo: { directory: buildPath, productCode: model.code, productCodeSource: "manifest.json:model.code", steps: Array.from({ length: 18 }), warnings: [] },
      };
      setEdlBuildInspection(inspection);
      if (inspection.status === "ready") {
        showToast(`整包检查完成：${inspection.packageInfo.steps.length} 个刷写步骤`, "neutral");
        return;
      }
      setTask(null);
      setModal(null);
      setEdlVerification(null);
      setEdlPartitionScan(null);
      setEdlFlashPartitionId("");
      setEdlFlashImagePath("");
      setEdlFlashInspection(null);
      setEdlBuildPath("");
      setEdlBuildInspection(null);
      setEdlBuildPostAction("");
      setResult({ title: "9008 整包校验已阻断", detail: `${model.code} · ${inspection.blockingReason} · 本次 9008 任务已结束，请手动长按电源键重启`, kind: "9008 整包刷写", tone: "warning", deviceName: resultTarget.deviceName });
      setActive("device");
      showToast(`${inspection.blockingReason}；本次 9008 会话已结束`, "warning");
    } catch (error) {
      setEdlBuildPath("");
      setEdlBuildInspection(null);
      showToast(error.message || "整包目录检查失败", "warning");
    }
  };

  const executeEdlBuild = async (warningsConfirmed = false) => {
    const model = selectedEdlModel;
    const verification = activeEdlVerification;
    const buildInspection = activeEdlBuildInspection;
    const resultTarget = createOperationResultTarget(selectedDevice, model?.code || "9008 设备");
    if (!model || !verification?.token || !edlBuildPath || buildInspection?.status !== "ready" || !edlBuildPostAction || selectedDevice?.mode !== "edl") {
      showToast("整包刷写上下文不完整，请重新选择目录并主动选择刷后动作", "warning");
      return;
    }
    if (edlOperationExecutionRef.current) return;
    edlOperationExecutionRef.current = true;
    setModal(null);
    setEdlBuildRunning(true);
    setTask({ name: `9008 整包刷入 ${model.code}`, kind: "9008 整包刷写", progress: 12, step: "正在执行 QIL 整包写入，任务不可取消", status: "running", deviceName: resultTarget.deviceName });
    try {
      const payload = { deviceId: selectedDevice.serial, modelCode: model.code, verificationToken: verification.token, buildPath: edlBuildPath, postAction: edlBuildPostAction, warningsConfirmed };
      const response = runtimeApi ? await runtimeApi.edl.flashBuild(payload) : await new Promise((resolve) => window.setTimeout(() => resolve({ postActionResult: edlBuildPostAction === "clear-data" ? { message: "已成功触发清除" } : { message: "整包刷写完成并已 Reset" } }), 900));
      const completion = response.postActionResult?.message || "整包刷写完成";
      setTask({ name: `9008 整包刷入 ${model.code}`, kind: "9008 整包刷写", progress: 100, step: completion, status: "done", deviceName: resultTarget.deviceName });
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "9008 整包刷写成功", detail: `${model.code} · ${completion}`, kind: "9008 整包刷写", tone: "success", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast(completion);
      setEdlVerification(null);
      setEdlPartitionScan(null);
      if (runtimeApi) await refreshDevices().catch(() => {});
    } catch (error) {
      setTask(null);
      setEdlVerification(null);
      setEdlPartitionScan(null);
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "9008 整包刷写失败", detail: `${model.code} · ${formatTaskError(error)} · 只能重新创建新任务，请手动长按电源键重启`, kind: "9008 整包刷写", tone: "warning", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast(error.message || "整包刷写失败，请手动长按电源键重启", "warning");
    } finally {
      edlOperationExecutionRef.current = false;
      setEdlBuildRunning(false);
    }
  };

  const requestEdlBuild = () => {
    if (!activeEdlBuildInspection || activeEdlBuildInspection.status !== "ready") {
      showToast("请先选择并完成整包检查", "warning");
      return;
    }
    if (!edlBuildPostAction) {
      showToast("必须主动选择整包刷写后的重启方式", "warning");
      return;
    }
    if (activeEdlBuildInspection.packageInfo?.warnings?.length) {
      setModal("edl-package-warning");
      return;
    }
    void executeEdlBuild(false);
  };

  const flashFastbootPartition = async ({ partition, slot, imagePath, serial: requestedSerial }, warningsConfirmed = false) => {
    if (!selectedDevice || selectedDevice.mode !== "fastboot" || (requestedSerial && requestedSerial !== selectedDevice.serial)) {
      showToast("请先选择已连接的 Fastboot 设备", "warning");
      return;
    }
    if (fastbootFlashExecutionRef.current) return;
    fastbootFlashExecutionRef.current = true;
    const resultTarget = createOperationResultTarget(selectedDevice, "Fastboot 设备");
    const payload = { serial: selectedDevice.serial, partition, slot, imagePath };
    if (!warningsConfirmed) {
      try {
        const inspection = runtimeApi ? await runtimeApi.fastboot.inspectFlash(payload) : { serial: selectedDevice.serial, image: { path: imagePath, format: "raw", expandedSize: 64 * 1024 * 1024 }, targets: [{ partition, capacity: 128 * 1024 * 1024 }], warnings: [] };
        setFastbootFlashInspection(inspection);
        if (inspection.warnings?.length) {
          setPendingFastbootFlash(payload);
          setModal("fastboot-flash-warning");
          fastbootFlashExecutionRef.current = false;
          return;
        }
      } catch (error) {
        fastbootFlashExecutionRef.current = false;
        const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "Fastboot 刷写已阻断", detail: `${selectedDevice.name} · Fastboot 写入前检查 · ${formatTaskError(error)}`, kind: "Fastboot 刷写", tone: "warning", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
        setResult(taskResult);
        showToast(error.message || "目标分区或镜像检查失败", "warning");
        return;
      }
    }
    setModal(null);
    setPendingFastbootFlash(null);
    setTask({ name: `刷入 ${partition}`, kind: "Fastboot 刷写", progress: 18, step: "正在校验镜像与目标分区", status: "running", deviceName: resultTarget.deviceName });
    try {
      const response = runtimeApi ? await runtimeApi.fastboot.flash({ ...payload, warningsConfirmed }) : { results: [{ partition: /_(a|b)$/i.test(partition) ? partition : `${partition}_${slot === "both" ? "a / " + partition + "_b" : slot}` }] };
      const targets = (response.results || []).map((entry) => entry.partition).join("、") || partition;
      setTask({ name: `刷入 ${partition}`, kind: "Fastboot 刷写", progress: 100, step: "已完成", status: "done", deviceName: resultTarget.deviceName });
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "Fastboot 刷写成功", detail: `${selectedDevice.name} · Fastboot 刷写 · ${targets}`, kind: "Fastboot 刷写", tone: "success", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast(`已完成分区刷写：${targets}`);
    } catch (error) {
      setTask(null);
      const taskResult = await sendTaskNotification({ notificationId: crypto.randomUUID(), title: "Fastboot 刷写失败", detail: `${selectedDevice.name} · Fastboot 刷写 · ${formatTaskError(error)}`, kind: "Fastboot 刷写", tone: "warning", deviceName: resultTarget.deviceName, completedAtText: new Date().toLocaleString("zh-CN", { hour12: false }) });
      setResult(taskResult);
      showToast(error.message || "Fastboot 刷写失败", "warning");
    } finally {
      fastbootFlashExecutionRef.current = false;
      setFastbootFlashInspection(null);
    }
  };

  const waitForRebootTarget = async (target, previousSerial, previousUsbTopology) => {
    if (!runtimeApi) {
      await new Promise((resolve) => window.setTimeout(resolve, 450));
      return { state: "connected", serial: previousSerial };
    }
    const deadline = Date.now() + 60_000;
    const expectsAdb = target === "system" || target === "recovery";
    while (Date.now() < deadline) {
      try {
        const remainingMs = Math.max(1, deadline - Date.now());
        if (expectsAdb) {
          const response = await runtimeApi.adb.list({ timeoutMs: Math.min(30_000, remainingMs) });
          const candidates = response.devices || [];
          const match = selectRebootCandidate(candidates, { serial: previousSerial, usbTopology: previousUsbTopology });
          if (match?.state === "unauthorized") return { state: "unauthorized", serial: match.serial };
          if (match?.state === "device") return { state: "connected", serial: match.serial };
        } else {
          const candidates = await runtimeApi.fastboot.list({ timeoutMs: Math.min(30_000, remainingMs) });
          const match = selectRebootCandidate(candidates, { serial: previousSerial, usbTopology: previousUsbTopology });
          if (match) {
            const info = await runtimeApi.fastboot.info(match.serial, { timeoutMs: Math.min(15_000, Math.max(1, deadline - Date.now())) }).catch(() => null);
            if (matchesFastbootRebootTarget(target, info?.mode)) return { state: "connected", serial: match.serial, mode: info.mode };
          }
        }
      } catch {
        // 模式切换期间端口短暂消失属于正常状态，继续等待至超时。
      }
      if (Date.now() < deadline) await new Promise((resolve) => window.setTimeout(resolve, Math.min(1500, deadline - Date.now())));
    }
    return { state: "timeout" };
  };

  const rebootFastbootDevice = async (target) => {
    if (!selectedDevice || selectedDevice.mode !== "fastboot") {
      showToast("请先选择已连接的 Fastboot 设备", "warning");
      return;
    }
    const resultTarget = createOperationResultTarget(selectedDevice, "Fastboot 设备");
    const targetLabels = { system: "系统", recovery: "Recovery", bootloader: "Bootloader", fastbootd: "Fastbootd" };
    setTask({ name: `重启到 ${targetLabels[target]}`, kind: "Fastboot 重启", progress: 20, step: "正在发送重启命令", status: "running", deviceName: resultTarget.deviceName });
    try {
      if (runtimeApi) await runtimeApi.fastboot.reboot(selectedDevice.serial, target);
      setTask({ name: `重启到 ${targetLabels[target]}`, kind: "Fastboot 重启", progress: 55, step: "等待设备重新连接（最长 1 分钟）", status: "running", deviceName: resultTarget.deviceName });
      const reconnect = await waitForRebootTarget(target, selectedDevice.serial, selectedDevice.usbTopology);
      if (reconnect.state === "unauthorized") {
        setTask(null);
        setResult({ title: "设备重新出现但未授权", detail: `${reconnect.serial} · 请检查设备端授权提示与连接`, kind: "Fastboot 重启", tone: "warning", deviceName: resultTarget.deviceName });
        showToast("设备处于 unauthorized，请检查连接和设备端授权", "warning");
        return;
      }
      if (reconnect.state === "timeout") {
        setTask(null);
        setResult({ title: "等待设备重新连接超时", detail: `${selectedDevice.name} · ${targetLabels[target]} · 已等待 1 分钟`, kind: "Fastboot 重启", tone: "warning", deviceName: resultTarget.deviceName });
        showToast("1 分钟内未检测到目标设备", "warning");
        return;
      }
      const refreshResult = runtimeApi ? await refreshDevices({ preferredIdentity: {
        serial: reconnect.serial,
        usbTopology: selectedDevice.usbTopology,
        mode: target === "system" || target === "recovery" ? "adb" : "fastboot",
      } }) : { preferredDevice: true };
      if (!refreshResult?.preferredDevice) {
        setTask(null);
        setResult({ title: "设备已重新连接但无法唯一恢复选择", detail: `${selectedDevice.name} · ${targetLabels[target]} · 请手动刷新后选择设备`, kind: "Fastboot 重启", tone: "warning", deviceName: resultTarget.deviceName });
        showToast("设备已重新连接，但无法唯一恢复选择", "warning");
        return;
      }
      setTask({ name: `重启到 ${targetLabels[target]}`, kind: "Fastboot 重启", progress: 100, step: "已重新连接并保持选中", status: "done", deviceName: resultTarget.deviceName });
      setResult({ title: "Fastboot 重启成功", detail: `${selectedDevice.name} · ${targetLabels[target]} · 已重新连接并保持选中`, kind: "Fastboot 重启", deviceName: resultTarget.deviceName });
      showToast(`设备已进入 ${targetLabels[target]} 并保持选中`);
    } catch (error) {
      setTask(null);
      setResult({ title: "Fastboot 重启失败", detail: formatTaskError(error), kind: "Fastboot 重启", tone: "warning", deviceName: resultTarget.deviceName });
      showToast(error.message || "Fastboot 重启失败", "warning");
    }
  };

  const requestInstall = async (options) => {
    if (options.downgrade) {
      setPendingInstallOptions(options);
      setModal("downgrade-confirm");
      return;
    }
    await executeInstall(options);
  };

  const executeInstall = async (options) => {
    setModal(null);
    const targetDevice = resolveAdbOperationTarget(devices, installTarget);
    if (!targetDevice) {
      setPendingInstallOptions(null);
      setTask(null);
      setResult({ title: "APK 安装已阻断", detail: `${installTarget?.displayName || installTarget?.name || installTarget?.serial || "原目标设备"} · 设备已断开或失去授权`, kind: "APK 安装", tone: "warning", deviceName: installTarget?.displayName || installTarget?.name || installTarget?.serial || "未记录" });
      showToast("安装目标设备已断开或失去授权，请重新创建安装任务", "warning");
      return;
    }
    const targetName = targetDevice.name;
    const appName = apkInspection?.target?.appName || installFile?.split(/[\\/]/).pop() || "APK";
    setPendingInstallOptions(null);
    setTask({ name: `安装 ${appName}`, kind: "APK 安装", progress: 22, step: "正在传输并安装", status: "running", deviceName: targetDevice.displayName || targetName });
    if (!runtimeApi) {
      window.setTimeout(() => setTask((current) => current ? { ...current, progress: 68, step: "正在安装" } : null), 700);
      window.setTimeout(() => {
        setTask({ name: `安装 ${appName}`, kind: "APK 安装", progress: 100, step: "已完成", status: "done", deviceName: targetDevice.displayName || targetName });
        setResult({ title: "APK 安装成功", detail: `${targetName} · ${appName} · 用户 ${options.user}`, kind: "APK 安装", deviceName: targetDevice.displayName || targetName });
        showToast(`APK 已成功安装到 ${targetName}`);
      }, 1700);
      return;
    }
    try {
      await runtimeApi.adb.install({
        serial: installTarget.serial,
        apkPath: installFile,
        options: {
          replace: options.replace,
          allowDowngrade: options.downgrade,
          testPackage: options.test,
          grantRuntimePermissions: options.grant,
          user: options.user,
          autoLaunch: options.launch,
        },
        packageName: apkInspection?.target?.packageName,
        launcherActivity: apkInspection?.target?.launcherActivity,
      });
      setTask({ name: `安装 ${appName}`, kind: "APK 安装", progress: 100, step: "已完成", status: "done", deviceName: targetDevice.displayName || targetName });
      setResult({ title: "APK 安装成功", detail: `${targetName} · ${appName} · 用户 ${options.user}${options.launch ? " · 已自动启动" : ""}`, kind: "APK 安装", deviceName: targetDevice.displayName || targetName });
      showToast(`APK 已成功安装到 ${targetName}`);
    } catch (error) {
      setTask(null);
      const launchFailed = error.code === "ADB_AUTO_LAUNCH_FAILED";
      setResult({ title: launchFailed ? "APK 已安装，自动启动失败" : "APK 安装失败", detail: formatTaskError(error), kind: "APK 安装", tone: "warning", deviceName: targetDevice.displayName || targetName });
      showToast(error.message || (launchFailed ? "APK 已安装，但自动启动失败" : "APK 安装失败"), "warning");
    }
  };

  const stopMirrorSession = async (session = selectedMirrorSession) => {
    if (!session) return false;
    if (runtimeApi) {
      try {
        await runtimeApi.scrcpy.stop(session.serial);
      } catch (error) {
        showToast(error.message || "结束投屏失败", "warning");
        return false;
      }
    }
    setMirrorSessions((current) => current.filter((item) => item.serial !== session.serial));
    setTask((current) => current?.kind === "scrcpy" && mirrorSessions.length <= 1 ? null : current);
    setResult({ title: "投屏会话已结束", detail: `${session.deviceName || session.serial} · ${session.transport === "wireless" ? "无线" : "USB"}`, kind: "设备投屏", tone: "neutral", deviceName: session.deviceName || session.serial });
    showToast("投屏会话已结束", "neutral");
    return true;
  };

  const toggleMirror = async () => {
    if (selectedMirrorSession) {
      await stopMirrorSession(selectedMirrorSession);
      return;
    }
    if (!selectedDevice || selectedDevice.mode !== "adb" || selectedDevice.state !== "device") {
      showToast("请先选择已授权的 ADB 设备", "warning");
      return;
    }
    setModal("mirror");
  };

  const startMirror = async (options) => {
    setModal(null);
    const sourceDevice = selectedDevice;
    const resultTarget = createOperationResultTarget(sourceDevice);
    if (!sourceDevice || sourceDevice.mode !== "adb" || sourceDevice.state !== "device") {
      setTask(null);
      setResult({ title: "投屏启动失败", detail: "请选择状态为“ADB 已授权”的设备", kind: "设备投屏", tone: "warning", deviceName: resultTarget.deviceName });
      showToast("请先选择已授权的 ADB 设备", "warning");
      return;
    }
    const transportLabel = sourceDevice.transport === "wireless" ? "无线" : "USB";
    const firstFrameLimit = sourceDevice.transport === "wireless" ? "2.5 秒" : "1.5 秒";
    setTask({ name: `${sourceDevice.name || "ADB 设备"} 设备投屏`, kind: "scrcpy", progress: 45, step: `等待首帧（上限 ${firstFrameLimit}）`, status: "running", deviceName: resultTarget.deviceName });
    try {
      const launchOptions = { ...options, transport: sourceDevice.transport || "usb" };
      const session = runtimeApi ? await runtimeApi.scrcpy.start(sourceDevice.serial, launchOptions) : { taskId: "mock", options: launchOptions, firstFrameMs: sourceDevice.transport === "wireless" ? 1_180 : 820 };
      const trackedSession = { ...session, serial: sourceDevice.serial, deviceName: resultTarget.deviceName, transport: sourceDevice.transport || "usb" };
      setMirrorSessions((current) => [...current.filter((item) => item.serial !== trackedSession.serial), trackedSession]);
      setTask({ name: `${sourceDevice.name || "ADB 设备"} 设备投屏`, kind: "scrcpy", progress: 100, step: "会话进行中", status: "running", deviceName: resultTarget.deviceName });
      setResult({ title: "投屏连接成功", detail: `${sourceDevice.name || "ADB 设备"} · ${transportLabel} · 首帧 ${session.firstFrameMs} ms`, kind: "设备投屏", deviceName: resultTarget.deviceName });
      showToast(`投屏首帧已显示（${session.firstFrameMs} ms）`);
    } catch (error) {
      setTask(null);
      setResult({ title: "投屏启动失败", detail: formatTaskError(error), kind: "设备投屏", tone: "warning", deviceName: resultTarget.deviceName });
      showToast(error.message || "投屏启动失败", "warning");
    }
  };

  const controlMirror = async (action) => {
    const session = selectedMirrorSession;
    if (!session) {
      showToast("当前设备没有进行中的投屏会话", "warning");
      return;
    }
    try {
      const response = runtimeApi
        ? await runtimeApi.scrcpy.control(session.serial, action)
        : ["rotate-display", "toggle-fullscreen"].includes(action)
          ? { reconfigured: true, session: { ...session, options: { ...session.options, ...(action === "rotate-display" ? { orientation: [0, 90, 180, 270].includes(Number(session.options?.orientation)) ? (Number(session.options.orientation) + 90) % 360 : 90 } : { fullscreen: !Boolean(session.options?.fullscreen) }) } } }
          : null;
      if (response?.reconfigured && response.session) {
        const updatedSession = { ...session, ...response.session, taskId: session.taskId, deviceName: session.deviceName };
        setMirrorSessions((current) => current.map((item) => item.serial === session.serial ? updatedSession : item));
      }
      const labels = { back: "返回", home: "主页", recents: "最近任务", "volume-up": "音量增加", "volume-down": "音量降低", power: "电源键", "power-menu": "电源菜单", "rotate-display": "横竖屏已切换", "toggle-fullscreen": response?.session?.options?.fullscreen ? "已进入全屏" : "已退出全屏" };
      showToast(`已发送：${labels[action] || action}`, "neutral");
    } catch (error) {
      if (["rotate-display", "toggle-fullscreen"].includes(action) && runtimeApi?.scrcpy?.list) {
        try {
          const liveSessions = await runtimeApi.scrcpy.list();
          const liveSession = liveSessions.find((item) => item.serial === session.serial);
          if (liveSession) {
            setMirrorSessions((current) => current.map((item) => item.serial === session.serial ? { ...item, ...liveSession, taskId: item.taskId, deviceName: item.deviceName } : item));
          } else {
            setMirrorSessions((current) => current.filter((item) => item.serial !== session.serial));
            setTask((current) => current?.kind === "scrcpy" ? null : current);
          }
        } catch {
          // The regular session watcher will reconcile a transient list failure.
        }
      }
      showToast(error.message || "投屏控制失败", "warning");
    }
  };

  const waitForFastbootDevice = async (association, deviceName) => {
    if (!runtimeApi) {
      await new Promise((resolve) => window.setTimeout(resolve, 650));
      return { serial: "NX809J-FASTBOOT", mode: "fastboot", usbTopology: "1-2", details: { serial: "NX809J-FASTBOOT", product: "NX809J", currentSlot: "A", bootloader: "locked", mode: "bootloader" } };
    }
    const deadline = Date.now() + 30_000;
    while (Date.now() < deadline) {
      try {
        const listed = await runtimeApi.fastboot.list({ timeoutMs: Math.max(1, deadline - Date.now()) });
        const candidates = listed.map((candidate) => ({ ...candidate, mode: "fastboot" }));
        const resolution = await runtimeApi.association.resolve({ token: association.token, candidates });
        if (resolution.status === "matched") return resolution.candidate;
        if (resolution.status === "ambiguous") setTask({ name: "等待 Fastboot 设备", kind: "模式切换", progress: 62, step: `${resolution.candidateCount} 个候选，等待唯一关联`, status: "running", deviceName });
      } catch (error) {
        if (error.code === "ASSOCIATION_TIMEOUT") throw error;
      }
      if (Date.now() < deadline) await new Promise((resolve) => window.setTimeout(resolve, Math.min(1500, deadline - Date.now())));
    }
    throw new Error("30 秒内未能唯一关联 Fastboot 设备，请检查 USB 连接并手动刷新。");
  };

  const confirmFastboot = async () => {
    setModal(null);
    const sourceDevice = selectedDevice;
    const resultTarget = createOperationResultTarget(sourceDevice);
    let association = null;
    try {
      if (!sourceDevice || sourceDevice.mode !== "adb" || sourceDevice.state !== "device" || !sourceDevice.online) throw new Error("请选择已授权且在线的 ADB 设备");
      association = runtimeApi ? await runtimeApi.association.begin({ source: sourceDevice, details: deviceDetails, targetMode: "fastboot" }) : { token: "mock-fastboot-association", windowMs: 30_000 };
      if (runtimeApi) await runtimeApi.adb.reboot(sourceDevice.serial, "fastboot");
      setTask({ name: "等待 Fastboot 设备", kind: "模式切换", progress: 45, step: "30 秒关联窗口", status: "running", deviceName: resultTarget.deviceName });
      showToast("已发送重启命令，正在关联同一物理设备", "neutral");
      const candidate = await waitForFastbootDevice(association, resultTarget.deviceName);
      const info = candidate.details || (runtimeApi ? await runtimeApi.fastboot.info(candidate.serial) : candidate.details);
      const mappedDevice = { id: `fastboot:${candidate.serial}`, serial: candidate.serial, mode: "fastboot", transport: "usb", name: sourceDevice.name, displayName: sourceDevice.displayName || sourceDevice.name, state: "fastboot", online: true, usbTopology: candidate.usbTopology || sourceDevice.usbTopology };
      setDevices((current) => [mappedDevice, ...current.filter((entry) => entry.id !== mappedDevice.id && entry.id !== sourceDevice.id)]);
      setSelected(mappedDevice.id);
      setDeviceDetails({ ...deviceDetails, ...info, model: deviceDetails?.model || sourceDevice.name });
      setTask({ name: "Fastboot 设备已关联", kind: "模式切换", progress: 100, step: info?.mode === "fastbootd" ? "Fastbootd" : "Bootloader Fastboot", status: "done", deviceName: resultTarget.deviceName });
      setResult({ title: "Fastboot 设备已关联", detail: `${sourceDevice.name} · ${candidate.serial}`, kind: "模式切换", deviceName: resultTarget.deviceName });
      setActive("fastboot");
      showToast("已自动关联同一物理设备");
    } catch (error) {
      if (runtimeApi && association?.token) await runtimeApi.association.cancel(association.token).catch(() => {});
      setTask(null);
      setResult({ title: "进入 Fastboot 失败", detail: formatTaskError(error), kind: "模式切换", tone: "warning", deviceName: resultTarget.deviceName });
      showToast(error.message || "重启或设备关联失败", "warning");
    }
  };

  const waitForEdlDevice = async (association, deviceName) => {
    if (!runtimeApi) {
      await new Promise((resolve) => window.setTimeout(resolve, 650));
      return { id: "mock-9008", port: "USB 2-1", usbTopology: "1-2", state: "edl" };
    }
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline) {
      try {
        const candidates = await runtimeApi.edl.list({ timeoutMs: Math.max(1, deadline - Date.now()) });
        const resolution = await runtimeApi.association.resolve({ token: association.token, candidates: candidates.map((candidate) => ({ ...candidate, serial: candidate.id, mode: "edl" })) });
        if (resolution.status === "matched") return resolution.candidate;
        if (resolution.status === "ambiguous") setTask({ name: "等待 9008 设备", kind: "模式切换", progress: 52, step: `${resolution.candidateCount} 个候选，等待只剩唯一设备`, status: "running", deviceName });
      } catch (error) {
        if (error.code === "ASSOCIATION_TIMEOUT") throw error;
      }
      if (Date.now() < deadline) await new Promise((resolve) => window.setTimeout(resolve, Math.min(1500, deadline - Date.now())));
    }
    throw new Error("60 秒内未能唯一关联 9008 设备，请检查驱动或手动长按电源键重启。");
  };

  const confirmEdl = async (modelCode) => {
    setModal(null);
    if (!modelCode || !supportedModel || modelCode !== supportedModel.code) {
      showToast("当前设备不在 35 个 9008 支持目录中，已禁止进入", "warning");
      return;
    }
    const sourceDevice = selectedDevice;
    const resultTarget = createOperationResultTarget(sourceDevice, supportedModel.code);
    let association = null;
    try {
      if (!sourceDevice || sourceDevice.mode !== "adb" || sourceDevice.state !== "device" || !sourceDevice.online) throw new Error("请选择已授权且在线的 ADB 设备");
      association = runtimeApi ? await runtimeApi.association.begin({ source: sourceDevice, details: deviceDetails, targetMode: "edl" }) : { token: "mock-edl-association", windowMs: 60_000 };
      if (runtimeApi && sourceDevice) await runtimeApi.adb.reboot(sourceDevice.serial, "edl", { modelCode });
      setTask({ name: "等待 9008 设备", kind: "模式切换", progress: 35, step: "60 秒关联窗口", status: "running", deviceName: resultTarget.deviceName });
      showToast("已执行 adb reboot edl，正在等待 QIL 设备", "warning");
      const edlDevice = await waitForEdlDevice(association, resultTarget.deviceName);
      const mappedDevice = { id: `edl:${edlDevice.id}`, serial: edlDevice.id, mode: "edl", transport: "usb", name: edlDevice.port || edlDevice.id, displayName: `9008 · ${edlDevice.port || edlDevice.id}`, state: "edl", online: true, usbTopology: edlDevice.usbTopology || sourceDevice?.usbTopology, chipId: edlDevice.chipId ?? null, vid: edlDevice.vid ?? null, pid: edlDevice.pid ?? null };
      setDevices((current) => [mappedDevice, ...current.filter((entry) => entry.id !== mappedDevice.id && entry.id !== sourceDevice?.id)]);
      setSelected(mappedDevice.id);
      setDeviceDetails({ serial: edlDevice.id, mode: "edl", model: supportedModel.code });
      setTask({ name: "9008 设备已关联", kind: "模式切换", progress: 100, step: "等待 Sahara / Firehose 复核", status: "done", deviceName: resultTarget.deviceName });
      setResult({ title: "9008 设备已关联", detail: `${supportedModel.code} · ${edlDevice.port || edlDevice.id}`, kind: "模式切换", deviceName: resultTarget.deviceName });
      setActive("edl");
      showToast("已关联 9008 设备，请继续 Programmer 握手");
    } catch (error) {
      if (runtimeApi && association?.token) await runtimeApi.association.cancel(association.token).catch(() => {});
      setTask(null);
      setResult({ title: "进入 9008 失败", detail: formatTaskError(error), kind: "模式切换", tone: "warning", deviceName: resultTarget.deviceName });
      showToast(error.message || "进入 9008 失败", "warning");
    }
  };

  return (
    <div className={`desktop-shell ${dragActive ? "drag-active" : ""}`} onDragEnter={(event) => { if (event.dataTransfer?.types?.includes("Files")) setDragActive(true); }} onDragOver={(event) => { event.preventDefault(); if (event.dataTransfer) event.dataTransfer.dropEffect = "copy"; }} onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setDragActive(false); }} onDrop={handleFileDrop}>
      <AppNav active={active} onSelect={setActive} />
      <section className={`workspace ${taskCollapsed ? "task-collapsed" : ""}`}>
        <DevicePanel devices={devices} selected={selected} onSelect={selectDevice} onRefresh={refreshDevices} refreshing={refreshing} theme={theme} onTheme={cycleTheme} maximized={windowMaximized} onWindowControl={controlDesktopWindow} onOpenNotifications={openTaskNotifications} />
        <div className={`workspace-body ${taskCollapsed ? "task-collapsed" : ""}`}>
          {active === "device" ? (
            <DeviceOverview device={selectedDevice} details={deviceDetails} catalogModel={supportedModels.find((model) => model.code === (deviceDetails?.model || selectedDevice?.name))} loadingDetails={loadingDetails} onInstall={selectApk} onMirror={toggleMirror} onFastboot={() => setModal("fastboot")} onEdl={() => setModal("edl")} onAdbRecovery={openOfflineAdbRecovery} mirrorActive={mirrorActive} busy={false} />
          ) : <ModuleWorkspace active={active} onBack={() => setActive("device")} onInstall={selectApk} onMirror={toggleMirror} onMirrorControls={() => setModal("mirror-controls")} mirrorActive={mirrorActive} onFastboot={() => setModal("fastboot")} onEdl={() => setModal("edl")} onEdlProbe={() => setModal("edl-probe")} onEdlScan={scanEdlPartitions} onEdlBackup={backupEdlPartitions} onEdlFlashPartitionChange={changeEdlFlashPartition} onSelectEdlFlashImage={selectEdlFlashImage} onEdlFlashPartition={requestEdlPartitionFlash} onSelectEdlBuild={selectEdlBuild} onEdlFlashBuild={requestEdlBuild} onEdlBuildPostActionChange={setEdlBuildPostAction} onWireless={() => setModal("wireless")} onCopyAdbCommands={copyAdbCommands} device={selectedDevice} details={deviceDetails} onSelectFastbootImage={selectFastbootImage} onFlashFastboot={flashFastbootPartition} onFastbootReboot={rebootFastbootDevice} theme={theme} onTheme={setTheme} systemInfo={systemInfo} toolStatuses={toolStatuses} driverStatuses={driverStatuses} usbDriverDiagnostics={usbDriverDiagnostics} usbDriverDiagnosticsLoading={usbDriverDiagnosticsLoading} onRefreshUsbDrivers={refreshUsbDriverDiagnostics} installingDriverId={installingDriverId} riskRecord={riskRecord} onClearRisk={clearRiskConfirmation} onInstallDriver={installDriver} onSelectVendorDriver={selectVendorDriver} onMigrateTools={selectToolMigrationTarget} edlModel={selectedEdlModel} edlVerification={activeEdlVerification} edlRecoveryNotice={edlRecoveryNotice} edlPartitionScan={activeEdlPartitionScan} edlScanLoading={Boolean(activeEdlVerification) && edlScanLoading} edlBackupRunning={Boolean(activeEdlPartitionScan) && edlBackupRunning} edlFlashPartitionId={activeEdlPartitionScan ? edlFlashPartitionId : ""} edlFlashImagePath={activeEdlPartitionScan ? edlFlashImagePath : ""} edlFlashInspection={activeEdlFlashInspection} edlFlashRunning={Boolean(activeEdlFlashInspection) && edlFlashRunning} edlBuildPath={activeEdlVerification ? edlBuildPath : ""} edlBuildInspection={activeEdlBuildInspection} edlBuildPostAction={activeEdlBuildInspection ? edlBuildPostAction : ""} edlBuildRunning={Boolean(activeEdlBuildInspection) && edlBuildRunning} />}
          <TaskPanel task={task} tasks={activeTasks} selectedDevice={selectedDevice} results={sessionResults} onClearResults={clearSessionResults} onShowResult={(selectedResult) => { setNotificationResult(selectedResult); setModal("task-result"); }} collapsed={taskCollapsed} onToggle={() => setTaskCollapsed((value) => !value)} onShowAll={() => setModal("tasks")} />
        </div>
      </section>

      {modal === "install" && <InstallModal onClose={() => setModal(null)} onConfirm={requestInstall} filePath={installFile} onBrowse={reselectInstallApk} desktopMode={desktopMode} inspection={apkInspection} inspectionLoading={apkInspectionLoading} inspectionError={apkInspectionError} users={androidUsers} onUserChange={changeInstallUser} targetDevice={installTarget} />}
      {modal === "downgrade-confirm" && <DowngradeConfirmModal inspection={apkInspection} onClose={() => { setPendingInstallOptions(null); setModal("install"); }} onConfirm={() => executeInstall(pendingInstallOptions)} />}
      {modal === "mirror" && <MirrorModal onClose={() => setModal(null)} onConfirm={startMirror} device={selectedDevice} details={deviceDetails} />}
      {modal === "mirror-controls" && selectedMirrorSession && <MirrorControlModal session={selectedMirrorSession} onClose={() => setModal(null)} onControl={controlMirror} onStop={stopMirrorSession} />}
      {modal === "wireless" && <WirelessModal onClose={() => setModal(null)} onPair={pairWirelessDevice} onConnect={connectWirelessDevice} onReconnect={reconnectWirelessDevice} onDelete={deleteWirelessFavorite} favorites={wirelessFavorites} pairHistory={wirelessPairHistory} />}
      {modal === "adb-conflict" && <AdbConflictModal conflict={adbConflict} onClose={() => setModal(null)} onCopyCommands={copyAdbCommands} onRestart={restartAdbServer} />}
      {modal === "fastboot" && <FastbootModal onClose={() => setModal(null)} onConfirm={confirmFastboot} device={selectedDevice} details={deviceDetails} adbReady={selectedAdbReady} />}
      {modal === "fastboot-flash-warning" && <FastbootFlashWarningModal inspection={fastbootFlashInspection} onClose={() => { setPendingFastbootFlash(null); setFastbootFlashInspection(null); setModal(null); }} onConfirm={() => pendingFastbootFlash && flashFastbootPartition(pendingFastbootFlash, true)} />}
      {modal === "edl" && <EdlModal onClose={() => setModal(null)} onConfirm={confirmEdl} device={selectedDevice} models={supportedModels} selectedModelCode={edlModelCode} onModelChange={setEdlModelCode} matched={edlPreselectionMatched} adbReady={selectedAdbReady} />}
      {modal === "task-result" && <TaskResultModal result={notificationResult || result} device={selectedDevice} onCopy={copyTaskResult} onCopyEdlCandidate={copyEdlHardwareCandidate} onClose={() => { setNotificationResult(null); setModal(null); }} />}
      {modal === "tasks" && <TaskListModal tasks={activeTasks} currentTask={task} onClose={() => setModal(null)} />}
      {modal === "driver-command" && <DriverCommandModal command={driverCommand} onClose={() => setModal(null)} onCopyAndOpen={copyDriverCommandAndOpen} />}
      {modal === "tool-migration" && <ToolMigrationModal plan={migrationPlan} onClose={() => { setToolWritablePromptDismissed(true); setMigrationPlan(null); setModal(null); }} onConfirm={executeToolMigration} />}
      {modal === "edl-probe" && <EdlProbeModal model={supportedModels.find((model) => model.code === edlModelCode)} device={selectedDevice} onClose={() => setModal(null)} onBrowseProgrammer={selectProgrammerFile} onConfirm={probeEdlDevice} />}
      {modal === "edl-flash-warning" && <EdlFlashWarningModal inspection={activeEdlFlashInspection} onClose={() => setModal(null)} onConfirm={() => executeEdlPartitionFlash(true)} />}
      {modal === "edl-package-warning" && <EdlPackageWarningModal inspection={activeEdlBuildInspection} onClose={() => setModal(null)} onConfirm={() => executeEdlBuild(true)} />}
      {modal === "file-push-conflict" && <FilePushConflictModal plan={pendingFilePush} onClose={() => { setPendingFilePush(null); setModal(null); }} onDecision={executeFilePush} />}

      {onboardingRequired
        ? <FirstUseGuideModal onComplete={completeOnboarding} onExit={declineRisk} />
        : riskRequired && <RiskConsentModal appVersion={systemInfo?.appVersion} onConfirm={confirmRisk} onDecline={declineRisk} />}
      {!onboardingRequired && !riskRequired && modal === null && systemInfo?.toolWritable === false && !toolWritablePromptDismissed && <ReadOnlyToolRootModal toolRoot={systemInfo.toolRoot} onChoose={selectToolMigrationTarget} onLater={() => setToolWritablePromptDismissed(true)} />}

      {dragActive && <div className="file-drop-overlay"><div><IconDownload size={32} /><strong>释放文件以发送到当前 ADB 设备</strong><span>APK 将进入安装确认；普通文件推送到 /sdcard/Download</span></div></div>}

      {toast && <div className={`toast ${toast.tone}`}>{toast.tone === "warning" ? <IconAlertTriangle size={18} /> : <IconCircleCheck size={18} />}<span>{toast.message}</span></div>}
    </div>
  );
}
