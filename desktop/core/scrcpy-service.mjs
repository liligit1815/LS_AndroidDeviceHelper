import { runCommand, startCommand } from "./command-runner.mjs";
import { requireSerial } from "./validators.mjs";
import path from "node:path";

const BIT_RATES = Object.freeze({
  standard: 8,
  high: 16,
  ultra: 24,
  original: 32,
});

const FIRST_FRAME_TIMEOUTS = Object.freeze({
  usb: 1_500,
  wireless: 2_500,
});

const FIRST_FRAME_PATTERN = /\bTexture:\s*\d+x\d+\b/;
const STARTUP_OUTPUT_LIMIT = 128 * 1024;
const RECONFIGURE_EXIT_TIMEOUT_MS = 3_000;

const CONTROL_ACTIONS = Object.freeze({
  back: ["KEYCODE_BACK"],
  home: ["KEYCODE_HOME"],
  recents: ["KEYCODE_APP_SWITCH"],
  "volume-up": ["KEYCODE_VOLUME_UP"],
  "volume-down": ["KEYCODE_VOLUME_DOWN"],
  mute: ["KEYCODE_VOLUME_MUTE"],
  power: ["KEYCODE_POWER"],
  "power-menu": ["--longpress", "KEYCODE_POWER"],
});

const DISPLAY_CONTROL_ACTIONS = new Set(["rotate-display", "toggle-fullscreen"]);

function nextDisplayOrientation(value) {
  const current = Number(value);
  if (![0, 90, 180, 270].includes(current)) return 90;
  return (current + 90) % 360;
}

function waitForProcessExit(child, timeoutMs) {
  if (!child || (child.exitCode !== null && child.exitCode !== undefined)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      child.removeListener("error", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    child.once("exit", onExit);
    child.once("error", onExit);
  });
}

function appendStartupOutput(current, chunk) {
  const next = current + String(chunk ?? "");
  return next.length <= STARTUP_OUTPUT_LIMIT ? next : next.slice(-STARTUP_OUTPUT_LIMIT);
}

export function drainScrcpyOutput(process) {
  process?.stdout?.resume?.();
  process?.stderr?.resume?.();
}

function startupError(message, { code, exitCode = null, stderr = "", timedOut = false } = {}) {
  const error = new Error(message);
  error.name = "ScrcpyStartupError";
  error.code = code;
  error.exitCode = exitCode;
  error.stderr = stderr;
  error.timedOut = timedOut;
  return error;
}

export function buildScrcpyArgs(serial, options = {}) {
  const target = requireSerial(serial);
  const transport = options.transport ?? (/^[^:]+:\d+$/.test(target) ? "wireless" : "usb");
  if (!["usb", "wireless"].includes(transport)) throw new Error("投屏连接类型无效");
  const quality = options.quality ?? (transport === "wireless" ? "standard" : "high");
  if (!(quality in BIT_RATES)) throw new Error("投屏质量无效");
  const maxFps = options.maxFps ?? 120;
  if (![30, 60, 90, 120].includes(maxFps)) throw new Error("帧率仅支持 30、60、90 或 120 FPS");
  const bitRate = options.bitRateMbps ?? BIT_RATES[quality];
  if (!Number.isInteger(bitRate) || bitRate < 1 || bitRate > 100) throw new Error("视频码率必须为 1 至 100 Mbps");
  const maxSize = options.maxSize ?? (quality === "original" ? 0 : 1920);
  if (!Number.isInteger(maxSize) || (maxSize !== 0 && (maxSize < 320 || maxSize > 8192))) throw new Error("最大分辨率必须为原生或 320 至 8192");
  for (const key of ["audio", "clipboard", "fullscreen", "stayAwake", "alwaysOnTop", "lockOrientation"]) {
    if (options[key] !== undefined && typeof options[key] !== "boolean") throw new Error(`投屏选项 ${key} 必须为开关值`);
  }

  const args = [
    `--serial=${target}`,
    `--max-fps=${maxFps}`,
    `--video-bit-rate=${bitRate}M`,
    "--push-target=/sdcard/Download/",
    `--window-title=AndroidDrviceHelper · ${target}`,
  ];
  if (maxSize !== 0) args.push(`--max-size=${maxSize}`);
  if (options.stayAwake !== false) args.push("--stay-awake");
  if (options.alwaysOnTop) args.push("--always-on-top");
  if (options.lockOrientation) args.push("--capture-orientation=@");
  if (options.audio === false) args.push("--no-audio");
  if (options.clipboard === false) args.push("--no-clipboard-autosync");
  if (options.fullscreen) args.push("--fullscreen");
  if (options.orientation !== undefined) {
    const orientation = Number(options.orientation);
    if (![0, 90, 180, 270].includes(orientation)) throw new Error("屏幕方向无效");
    args.push(`--orientation=${orientation}`);
  }
  return args;
}

export class ScrcpyService {
  constructor({ executable, adbExecutable, starter = startCommand, runner = runCommand, startupTimeouts = FIRST_FRAME_TIMEOUTS, reconfigureExitTimeoutMs = RECONFIGURE_EXIT_TIMEOUT_MS, stopExitTimeoutMs = RECONFIGURE_EXIT_TIMEOUT_MS, now = Date.now } = {}) {
    if (!executable) throw new Error("scrcpy 工具路径不能为空");
    this.executable = executable;
    this.adbExecutable = adbExecutable;
    this.starter = starter;
    this.runner = runner;
    this.startupTimeouts = { ...FIRST_FRAME_TIMEOUTS, ...startupTimeouts };
    this.reconfigureExitTimeoutMs = reconfigureExitTimeoutMs;
    this.stopExitTimeoutMs = stopExitTimeoutMs;
    this.now = now;
    this.sessions = new Map();
  }

  start(serial, options = {}, onExit = null) {
    const target = requireSerial(serial);
    if (this.sessions.has(target)) throw new Error("该设备已有投屏会话");
    const args = buildScrcpyArgs(target, options);
    const executableDirectory = path.dirname(this.executable);
    const adbDirectory = this.adbExecutable ? path.dirname(this.adbExecutable) : null;
    const handle = this.starter(this.executable, args, {
      cwd: options.cwd ?? executableDirectory,
      env: {
        ...(this.adbExecutable ? { ADB: this.adbExecutable } : {}),
        PATH: [adbDirectory, executableDirectory, process.env.PATH].filter(Boolean).join(path.delimiter),
      },
    });
    const transport = options.transport ?? (/^[^:]+:\d+$/.test(target) ? "wireless" : "usb");
    const sessionOptions = { ...options, transport };
    const startedAtMs = this.now();
    const session = {
      serial: target,
      pid: handle.pid,
      transport,
      options: sessionOptions,
      startedAt: new Date(startedAtMs).toISOString(),
      ready: false,
      firstFrameMs: null,
      stop: handle.stop,
      process: handle.process,
      onExit,
      restarting: false,
    };
    this.sessions.set(target, session);
    let ended = false;
    const finish = (reason) => {
      if (ended) return;
      ended = true;
      if (this.sessions.get(target) === session) this.sessions.delete(target);
      if (!session.restarting && typeof onExit === "function") onExit({ serial: target, reason });
    };
    handle.process.once("exit", () => finish("exit"));
    handle.process.once("error", () => finish("error"));

    return new Promise((resolve, reject) => {
      let startupSettled = false;
      let startupOutput = "";
      const timeoutMs = this.startupTimeouts[transport];

      const cleanupStartupListeners = () => {
        clearTimeout(timer);
        handle.process.stdout?.removeListener("data", onOutput);
        handle.process.stderr?.removeListener("data", onOutput);
        handle.process.removeListener("exit", onStartupExit);
        handle.process.removeListener("error", onStartupError);
      };

      const rejectStartup = (error, reason) => {
        if (startupSettled) return;
        startupSettled = true;
        cleanupStartupListeners();
        drainScrcpyOutput(handle.process);
        try {
          handle.stop();
        } catch {
          // The process may already have exited; lifecycle cleanup remains idempotent.
        }
        finish(reason);
        reject(error);
      };

      const resolveFirstFrame = () => {
        if (startupSettled) return;
        startupSettled = true;
        cleanupStartupListeners();
        // scrcpy keeps running after startup. Continue draining both pipes so a
        // verbose long-lived session cannot block when the OS pipe buffer fills.
        drainScrcpyOutput(handle.process);
        const firstFrameMs = Math.max(0, this.now() - startedAtMs);
        session.ready = true;
        session.firstFrameMs = firstFrameMs;
        session.readyAt = new Date(startedAtMs + firstFrameMs).toISOString();
        resolve({ serial: target, pid: handle.pid, args, transport, options: { ...sessionOptions }, firstFrameMs, readyAt: session.readyAt });
      };

      const onOutput = (chunk) => {
        startupOutput = appendStartupOutput(startupOutput, chunk);
        if (FIRST_FRAME_PATTERN.test(startupOutput)) resolveFirstFrame();
      };

      const onStartupExit = (exitCode) => rejectStartup(startupError(
        `scrcpy 在首帧出现前退出（退出码 ${exitCode ?? "未知"}）`,
        { code: "SCRCPY_START_FAILED", exitCode, stderr: startupOutput.trim() },
      ), "startup-exit");

      const onStartupError = (error) => rejectStartup(startupError(
        `无法启动 scrcpy：${error.message}`,
        { code: error.code ?? "SCRCPY_START_FAILED", stderr: startupOutput.trim() },
      ), "startup-error");

      const timer = setTimeout(() => rejectStartup(startupError(
        `${transport === "wireless" ? "无线" : "USB"} 投屏在 ${timeoutMs} ms 内未出现首帧`,
        { code: "SCRCPY_FIRST_FRAME_TIMEOUT", stderr: startupOutput.trim(), timedOut: true },
      ), "startup-timeout"), timeoutMs);

      handle.process.stdout?.on("data", onOutput);
      handle.process.stderr?.on("data", onOutput);
      handle.process.once("exit", onStartupExit);
      handle.process.once("error", onStartupError);
    });
  }

  async stop(serial) {
    const target = requireSerial(serial);
    const session = this.sessions.get(target);
    if (!session) return { stopped: false };
    const gracefulExit = waitForProcessExit(session.process, this.stopExitTimeoutMs);
    try {
      session.stop();
    } catch (error) {
      throw new Error(`无法停止投屏窗口：${error.message}`);
    }
    let exited = await gracefulExit;
    let forced = false;
    if (!exited) {
      forced = true;
      const forcedExit = waitForProcessExit(session.process, this.stopExitTimeoutMs);
      try {
        session.process?.kill?.("SIGKILL");
      } catch (error) {
        throw new Error(`投屏窗口未响应，且无法强制结束：${error.message}`);
      }
      exited = await forcedExit;
    }
    if (!exited) throw new Error("投屏窗口未能在限定时间内结束，任务名额保持占用");
    if (this.sessions.get(target) === session) this.sessions.delete(target);
    return { stopped: true, forced };
  }

  async reconfigure(serial, action) {
    const target = requireSerial(serial);
    const session = this.sessions.get(target);
    if (!session?.ready) throw new Error("该设备当前没有可调整的投屏会话");
    if (!DISPLAY_CONTROL_ACTIONS.has(action)) throw new Error("不支持的投屏显示操作");

    const nextOptions = { ...session.options };
    if (action === "toggle-fullscreen") nextOptions.fullscreen = !Boolean(nextOptions.fullscreen);
    if (action === "rotate-display") nextOptions.orientation = nextDisplayOrientation(nextOptions.orientation);

    session.restarting = true;
    const exited = waitForProcessExit(session.process, this.reconfigureExitTimeoutMs);
    try {
      session.stop();
    } catch (error) {
      session.restarting = false;
      throw new Error(`无法重启投屏窗口：${error.message}`);
    }
    if (!(await exited)) {
      session.restarting = false;
      throw new Error("投屏窗口未能在限定时间内关闭，显示设置未更改");
    }

    const restarted = await this.start(target, nextOptions, session.onExit);
    return { serial: target, action, reconfigured: true, session: restarted };
  }

  async control(serial, action) {
    const target = requireSerial(serial);
    if (!this.sessions.has(target)) throw new Error("该设备当前没有可控制的投屏会话");
    if (DISPLAY_CONTROL_ACTIONS.has(action)) return this.reconfigure(target, action);
    if (!this.adbExecutable) throw new Error("投屏控制缺少内置 ADB 工具");
    const keyEvent = CONTROL_ACTIONS[String(action || "")];
    if (!keyEvent) throw new Error("不支持的投屏控制操作");
    const result = await this.runner(this.adbExecutable, ["-s", target, "shell", "input", "keyevent", ...keyEvent], { timeoutMs: 15_000 });
    return { serial: target, action, output: `${result.stdout}\n${result.stderr}`.trim() };
  }

  listSessions() {
    return [...this.sessions.values()].map(({ stop: _stop, process: _process, onExit: _onExit, restarting: _restarting, ...session }) => ({ ...session, options: { ...session.options } }));
  }
}
