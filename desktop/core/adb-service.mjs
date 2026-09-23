import { runCommand } from "./command-runner.mjs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { parseAdbDevices, parseBatteryLevel, parseGetprop } from "./parsers.mjs";
import { requireBoundedTimeout, requireNetworkEndpoint, requireReadableFile, requireSerial } from "./validators.mjs";

function classifyAdbFailure(error) {
  const message = `${error?.stderr ?? ""}\n${error?.message ?? ""}`.toLowerCase();
  if (message.includes("server version") || message.includes("client version")) return "VERSION_CONFLICT";
  if (message.includes("5037") || message.includes("cannot bind")) return "PORT_OCCUPIED";
  if (message.includes("offline")) return "DEVICE_OFFLINE";
  return "ADB_ERROR";
}

function validatePackageName(packageName) {
  const value = String(packageName ?? "").trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(value)) {
    throw new Error("应用包名无效");
  }
  return value;
}

function validateLauncherActivity(launcherActivity) {
  const value = String(launcherActivity ?? "").trim();
  if (!value) return null;
  if (!/^[A-Za-z][A-Za-z0-9_.$]*(?:\.[A-Za-z0-9_.$]+)+$/.test(value)) {
    throw new Error("Launcher Activity 无效");
  }
  return value;
}

export function parseAdbClientProtocolVersion(output) {
  const match = String(output).match(/Android Debug Bridge version\s+\d+\.\d+\.(\d+)/i);
  return match ? Number(match[1]).toString(16).padStart(4, "0") : null;
}

export function parseAndroidUsers(output) {
  return String(output || "").split(/\r?\n/).map((line) => {
    const match = line.match(/UserInfo\{(\d+):([^:}]*):([0-9a-f]+)\}/i);
    return match ? { id: Number(match[1]), name: match[2] || `用户 ${match[1]}`, flags: match[3] } : null;
  }).filter(Boolean);
}

export function requireAdbWirelessSuccess(action, endpoint, result) {
  const output = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`.trim();
  const successPatterns = {
    pair: /\bsuccessfully paired to\b/i,
    connect: /\b(?:already )?connected to\b/i,
    disconnect: /\bdisconnected (?:from )?\b/i,
  };
  const pattern = successPatterns[action];
  if (!pattern) throw new Error("无线 ADB 操作类型无效");
  if (!pattern.test(output)) {
    const labels = { pair: "配对", connect: "连接", disconnect: "断开连接" };
    const error = new Error(`无线 ADB ${labels[action]}失败：${output || "ADB 未返回成功结果"}`);
    error.code = "ADB_WIRELESS_FAILED";
    error.endpoint = endpoint;
    error.output = output;
    throw error;
  }
  return output;
}

export function requireAdbInstallSuccess(result) {
  const output = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`.trim();
  if (!/(?:^|\r?\n)\s*Success\s*(?:\r?\n|$)/i.test(output)) {
    const error = new Error(`APK 安装未返回明确成功结果：${output || "ADB 未返回安装结果"}`);
    error.code = "ADB_INSTALL_FAILED";
    error.output = output;
    throw error;
  }
  return output;
}

export function requireAdbPushSuccess(result) {
  const output = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`.trim();
  const failed = /(?:^|\r?\n)\s*(?:adb:\s*)?error\s*:|\bfailed to copy\b|\b0 files? pushed\b/i.test(output);
  const succeeded = /\b[1-9]\d* files? pushed\b/i.test(output);
  if (failed || !succeeded) {
    const error = new Error(`ADB 文件推送未返回明确成功结果：${output || "ADB 未返回推送结果"}`);
    error.code = "ADB_PUSH_FAILED";
    error.output = output;
    throw error;
  }
  return output;
}

export function requireAdbLaunchSuccess(method, result) {
  const output = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`.trim();
  const patterns = {
    component: /(?:^|\r?\n)\s*Status:\s*ok\s*(?:\r?\n|$)/i,
    monkey: /(?:^|\r?\n)\s*Events injected:\s*[1-9]\d*\s*(?:\r?\n|$)/i,
  };
  if (!patterns[method]?.test(output)) {
    const error = new Error(`APK 已安装，但自动启动失败：${output || "ADB 未返回启动成功结果"}`);
    error.code = "ADB_AUTO_LAUNCH_FAILED";
    error.output = output;
    throw error;
  }
  return output;
}

function splitFilename(filename) {
  const extension = path.extname(filename);
  return { stem: extension ? filename.slice(0, -extension.length) : filename, extension };
}

export function resolveDownloadFilename(filename, existingNames, decision) {
  const name = String(filename ?? "").trim();
  if (!name || /[\/\0\r\n]/.test(name)) throw new Error("推送文件名无效");
  const existing = new Set([...existingNames].map(String));
  if (!existing.has(name)) return { action: "push", filename: name, renamed: false };
  if (decision === "overwrite") return { action: "push", filename: name, renamed: false };
  if (decision === "skip") return { action: "skip", filename: name, renamed: false };
  if (decision === "cancel") return { action: "cancel", filename: name, renamed: false };
  if (decision !== "rename") {
    const error = new Error("Download 中存在同名文件，需要用户选择处理方式");
    error.code = "DOWNLOAD_FILE_CONFLICT";
    throw error;
  }
  const { stem, extension } = splitFilename(name);
  let index = 1;
  let candidate = `${stem} (${index})${extension}`;
  while (existing.has(candidate)) {
    index += 1;
    candidate = `${stem} (${index})${extension}`;
  }
  return { action: "push", filename: candidate, renamed: true };
}

export function probeAdbServer({ host = "127.0.0.1", port = 5037, timeoutMs = 500 } = {}) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let buffer = Buffer.alloc(0);
    const finish = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once("connect", () => socket.write("000Chost:version"));
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length < 8) return;
      const status = buffer.subarray(0, 4).toString("ascii");
      if (status !== "OKAY") {
        finish({ running: true, compatibleProtocol: false, protocol: null, adb: false });
        return;
      }
      const length = Number.parseInt(buffer.subarray(4, 8).toString("ascii"), 16);
      if (!Number.isFinite(length) || buffer.length < 8 + length) return;
      finish({ running: true, protocol: buffer.subarray(8, 8 + length).toString("ascii").trim().toLowerCase(), adb: true });
    });
    socket.once("timeout", () => finish({ running: true, protocol: null, adb: false, timedOut: true }));
    socket.once("error", (error) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") finish({ running: false, protocol: null, adb: false });
      else finish({ running: true, protocol: null, adb: false, error: error.message });
    });
  });
}

export class AdbService {
  constructor({ executable, runner = runCommand, serverProbe = probeAdbServer, manageServerLogs = runner === runCommand } = {}) {
    if (!executable) throw new Error("ADB 工具路径不能为空");
    this.executable = executable;
    this.runner = runner;
    this.serverProbe = serverProbe;
    this.manageServerLogs = Boolean(manageServerLogs);
    this.runtimeDirectoryPromise = null;
    this.ownsServer = false;
    this.clientProtocol = null;
  }

  async getRuntimeDirectory() {
    if (!this.manageServerLogs) return null;
    if (!this.runtimeDirectoryPromise) this.runtimeDirectoryPromise = mkdtemp(path.join(os.tmpdir(), "lsadh-adb-run-"));
    return this.runtimeDirectoryPromise;
  }

  async detectOwnedServerLog(runtimeDirectory) {
    if (!runtimeDirectory) return false;
    try {
      const entries = await readdir(runtimeDirectory, { withFileTypes: true });
      return entries.some((entry) => entry.isFile() && /^adb(?:\.\d+)?\.log$/i.test(entry.name));
    } catch {
      return false;
    }
  }

  async execute(args, options = {}) {
    if (!this.manageServerLogs) return this.runner(this.executable, args, options);
    const runtimeDirectory = await this.getRuntimeDirectory();
    try {
      return await this.runner(this.executable, args, {
        ...options,
        env: {
          ...options.env,
          TMPDIR: runtimeDirectory,
          TMP: runtimeDirectory,
          TEMP: runtimeDirectory,
        },
      });
    } finally {
      if (await this.detectOwnedServerLog(runtimeDirectory)) this.ownsServer = true;
    }
  }

  async shutdown() {
    if (!this.manageServerLogs || !this.runtimeDirectoryPromise) return { ownedServerStopped: false, logDirectoryRemoved: false };
    const runtimeDirectory = await this.runtimeDirectoryPromise;
    let ownedServerStopped = false;
    if (this.ownsServer) {
      try {
        await this.runner(this.executable, ["kill-server"], {
          timeoutMs: 15_000,
          env: { TMPDIR: runtimeDirectory, TMP: runtimeDirectory, TEMP: runtimeDirectory },
        });
      } catch (error) {
        if (!String(error?.message || "").toLowerCase().includes("cannot connect")) throw error;
      }
      ownedServerStopped = true;
      this.ownsServer = false;
    }
    await rm(runtimeDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    this.runtimeDirectoryPromise = null;
    return { ownedServerStopped, logDirectoryRemoved: true };
  }

  async listDevices(options = {}) {
    const timeoutMs = requireBoundedTimeout(options.timeoutMs, 30_000, "ADB 设备发现");
    const deadline = Date.now() + timeoutMs;
    const remaining = () => Math.max(1, deadline - Date.now());
    try {
      const server = await this.serverProbe({ timeoutMs: Math.min(500, remaining()) });
      if (server.running) {
        if (!server.adb) {
          const error = new Error("5037 端口已被非 ADB 服务占用");
          error.category = "PORT_OCCUPIED";
          throw error;
        }
        if (!this.clientProtocol) {
          const version = await this.execute(["version"], { timeoutMs: Math.min(10_000, remaining()) });
          this.clientProtocol = parseAdbClientProtocolVersion(`${version.stdout}\n${version.stderr}`);
        }
        if (!this.clientProtocol || server.protocol !== this.clientProtocol) {
          const error = new Error(`外部 ADB Server 协议版本 ${server.protocol || "未知"} 与内置客户端 ${this.clientProtocol || "未知"} 不一致`);
          error.category = "VERSION_CONFLICT";
          throw error;
        }
      }
      const result = await this.execute(["devices", "-l"], { timeoutMs: remaining() });
      return { devices: parseAdbDevices(result.stdout), conflict: null };
    } catch (error) {
      error.category ||= classifyAdbFailure(error);
      throw error;
    }
  }

  async getDeviceInfo(serial) {
    const target = requireSerial(serial);
    const prefix = ["-s", target];
    const [propsResult, batteryResult, ipResult, kernel, screen, density] = await Promise.all([
      this.execute([...prefix, "shell", "getprop"], { timeoutMs: 15_000 }),
      this.execute([...prefix, "shell", "dumpsys", "battery"], { timeoutMs: 15_000 }).catch(() => ({ stdout: "" })),
      this.execute([...prefix, "shell", "ip", "-o", "-4", "addr", "show", "wlan0"], { timeoutMs: 15_000 }).catch(() => ({ stdout: "" })),
      this.execute([...prefix, "shell", "uname", "-r"], { timeoutMs: 10_000 }).then(r=>({value:r.stdout.trim()||null,reason:r.stdout.trim()?null:"读取失败"})).catch(e=>({value:null,reason:/permission denied/i.test(`${e.message} ${e.stderr}`)?"无权限":"读取失败"})),
      this.execute([...prefix, "shell", "wm", "size"], { timeoutMs: 10_000 }).then(r=>({value:r.stdout.match(/Override size:\s*(\d+x\d+)/)?.[1]||r.stdout.match(/Physical size:\s*(\d+x\d+)/)?.[1]||null,reason:"读取失败"})).catch(e=>({value:null,reason:/permission denied/i.test(`${e.message} ${e.stderr}`)?"无权限":"读取失败"})),
      this.execute([...prefix, "shell", "wm", "density"], { timeoutMs: 10_000 }).then(r=>({value:r.stdout.match(/Override density:\s*(\d+)/)?.[1]||r.stdout.match(/Physical density:\s*(\d+)/)?.[1]||null,reason:"读取失败"})).catch(e=>({value:null,reason:/permission denied/i.test(`${e.message} ${e.stderr}`)?"无权限":"读取失败"})),
    ]);
    const props = parseGetprop(propsResult.stdout);
    const bootDevice = props["ro.boot.bootdevice"] ?? "";
    const locked = props["ro.boot.flash.locked"];
    const ipMatch = ipResult.stdout.match(/\binet\s+([0-9.]+)\//);

    return {
      serial: props["ro.serialno"] || target,
      adbSerial: target,
      manufacturer: props["ro.product.manufacturer"] || null,
      brand: props["ro.product.brand"] || null,
      model: props["ro.product.model"] || null,
      product: props["ro.product.name"] || null,
      deviceCode: props["ro.product.device"] || props["ro.product.vendor.device"] || null,
      board: props["ro.product.board"] || props["ro.board.platform"] || null,
      androidVersion: props["ro.build.version.release"] || null,
      apiLevel: props["ro.build.version.sdk"] ? Number(props["ro.build.version.sdk"]) : null,
      bootloader: locked === "1" ? "locked" : locked === "0" ? "unlocked" : "unknown",
      slot: (props["ro.boot.slot_suffix"] || props["ro.boot.slot"] || "").replace(/^_/, "").toUpperCase() || null,
      soc: props["ro.soc.model"] || props["ro.board.platform"] || null,
      socId: props["ro.boot.soc_id"] || null,
      storageType: /ufs/i.test(bootDevice) ? "UFS" : /mmc/i.test(bootDevice) ? "eMMC" : null,
      batteryLevel: parseBatteryLevel(batteryResult.stdout),
      ipAddress: ipMatch?.[1] ?? null,
      rawProperties: props,
      extraInfo: {kernel,screen,density},
    };
  }

  async listUsers(serial) {
    const target = requireSerial(serial);
    const result = await this.execute(["-s", target, "shell", "pm", "list", "users"], { timeoutMs: 20_000 });
    const users = parseAndroidUsers(result.stdout);
    return users.length > 0 ? users : [{ id: 0, name: "主用户", flags: "" }];
  }

  async pair({ host, port, pairingCode }) {
    const endpoint = requireNetworkEndpoint(host, port);
    const code = String(pairingCode ?? "").trim();
    if (!/^\d{6}$/.test(code)) throw new Error("无线调试配对码必须为 6 位数字");
    const result = await this.execute(["pair", endpoint, code], { timeoutMs: 30_000 });
    return { endpoint, output: requireAdbWirelessSuccess("pair", endpoint, result) };
  }

  async connect({ host, port }) {
    const endpoint = requireNetworkEndpoint(host, port);
    const result = await this.execute(["connect", endpoint], { timeoutMs: 30_000 });
    return { endpoint, output: requireAdbWirelessSuccess("connect", endpoint, result) };
  }

  async disconnect({ host, port }) {
    const endpoint = requireNetworkEndpoint(host, port);
    const result = await this.execute(["disconnect", endpoint], { timeoutMs: 15_000 });
    return { endpoint, output: requireAdbWirelessSuccess("disconnect", endpoint, result) };
  }

  async planDownloadPush({ serial, filePath }) {
    const target = requireSerial(serial);
    const file = await requireReadableFile(filePath);
    const filename = path.basename(file.path);
    if (!filename || /[\/\0\r\n]/.test(filename)) throw new Error("推送文件名无效");
    const listing = await this.execute(["-s", target, "shell", "ls", "-1", "/sdcard/Download"], { timeoutMs: 20_000 });
    const existingNames = String(listing.stdout || "").split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean);
    return { serial: target, localPath: file.path, size: file.size, filename, destination: `/sdcard/Download/${filename}`, collision: existingNames.includes(filename), existingNames };
  }

  async pushToDownload({ serial, filePath, decision }) {
    const plan = await this.planDownloadPush({ serial, filePath });
    // An omitted decision means the renderer observed no collision. Recheck at
    // execution time and fail closed if a same-name file appeared meanwhile;
    // only an explicit choice may authorize overwrite, rename, skip or cancel.
    const resolved = resolveDownloadFilename(plan.filename, plan.existingNames, decision);
    if (resolved.action !== "push") return { ...plan, ...resolved, pushed: false };
    const destination = `/sdcard/Download/${resolved.filename}`;
    const result = await this.execute(["-s", plan.serial, "push", plan.localPath, destination], { timeoutMs: 60 * 60_000 });
    return { ...plan, ...resolved, destination, pushed: true, output: requireAdbPushSuccess(result) };
  }

  async installApk({ serial, apkPath, options = {}, packageName, launcherActivity }) {
    const target = requireSerial(serial);
    const apk = await requireReadableFile(apkPath, [".apk"]);
    const launchAppId = options.autoLaunch ? validatePackageName(packageName) : null;
    const launchActivity = options.autoLaunch ? validateLauncherActivity(launcherActivity) : null;
    const args = ["-s", target, "install"];
    if (options.replace !== false) args.push("-r");
    if (options.allowDowngrade) args.push("-d");
    if (options.testPackage) args.push("-t");
    if (options.grantRuntimePermissions) args.push("-g");
    const user = options.user === undefined || options.user === null ? "0" : String(options.user);
    if (!/^\d+$/.test(user)) throw new Error("目标用户空间无效");
    if (options.user !== undefined && options.user !== null) args.push("--user", user);
    args.push(apk.path);
    const result = await this.execute(args, { timeoutMs: 10 * 60_000 });
    const installOutput = requireAdbInstallSuccess(result);

    let launchOutput = null;
    let launchMethod = null;
    if (options.autoLaunch) {
      const launchArgs = launchActivity
        ? ["-s", target, "shell", "am", "start", "-W", "--user", user, "-n", `${launchAppId}/${launchActivity}`]
        : ["-s", target, "shell", "monkey", "--user", user, "-p", launchAppId, "1"];
      launchMethod = launchActivity ? "component" : "monkey";
      const launch = await this.execute(launchArgs, { timeoutMs: 30_000 });
      launchOutput = requireAdbLaunchSuccess(launchMethod, launch);
    }
    return { installed: true, output: installOutput, launchOutput, launchMethod, user: Number(user) };
  }

  async reboot(serial, target) {
    const device = requireSerial(serial);
    const allowedTargets = new Map([
      ["system", []],
      ["fastboot", ["bootloader"]],
      ["fastbootd", ["fastboot"]],
      ["edl", ["edl"]],
      ["recovery", ["recovery"]],
    ]);
    if (!allowedTargets.has(target)) throw new Error("不支持的 ADB 重启目标");
    await this.execute(["-s", device, "reboot", ...allowedTargets.get(target)], { timeoutMs: 30_000 });
    return { serial: device, target };
  }

  async restartServer({ confirmed }) {
    if (confirmed !== true) throw new Error("重启 ADB Server 前必须取得用户确认");
    await this.execute(["kill-server"], { timeoutMs: 15_000 }).catch((error) => {
      if (!String(error.message).toLowerCase().includes("cannot connect")) throw error;
    });
    await this.execute(["start-server"], { timeoutMs: 30_000 });
    this.ownsServer = true;
    return { restarted: true };
  }
}
