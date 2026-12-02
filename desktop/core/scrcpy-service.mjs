import { runCommand, startCommand } from "./command-runner.mjs";
import { requireSerial } from "./validators.mjs";
import path from "node:path";
import { parseGetprop } from "./parsers.mjs";

export const MIRROR_TITLE_FIELDS = Object.freeze(['model','slot','android','serial','device','build','unlocked','temperature','battery','storage']);
const TITLE_LABELS = Object.freeze({model:'机型',slot:'槽位',android:'Android',serial:'序列号',device:'代号',build:'版本',unlocked:'锁状态',temperature:'电池温度',battery:'电量',storage:'存储已用/总量'});
const OPTION_KEYS = new Set(['transport','quality','maxFps','bitRateMbps','maxSize','audio','clipboard','fullscreen','stayAwake','alwaysOnTop','lockOrientation','orientation','captureOrientation','titleMode','customTitle','titleFields','windowWidth','windowHeight','windowX','windowY','videoBufferMs']);

function validateExtensions(options) {
  if(!options||typeof options!=='object'||Array.isArray(options)||Object.keys(options).some(key=>!OPTION_KEYS.has(key)))throw new Error('投屏参数包含不支持的选项');
  if(!['default','custom','device'].includes(options.titleMode??'default'))throw new Error('投屏标题模式无效');
  if(options.customTitle!==undefined&&(typeof options.customTitle!=='string'||options.customTitle.length>256||/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/.test(options.customTitle)))throw new Error('自定义标题须为不超过 256 字的单行文本');
  if(options.titleMode==='custom'&&!options.customTitle?.trim())throw new Error('请填写自定义投屏标题');
  if(options.titleFields!==undefined&&(!Array.isArray(options.titleFields)||options.titleFields.length>10||new Set(options.titleFields).size!==options.titleFields.length||options.titleFields.some(key=>!MIRROR_TITLE_FIELDS.includes(key))))throw new Error('设备标题包含无效或重复字段');
  if(options.titleMode==='device'&&!options.titleFields?.length)throw new Error('请至少选择一项设备标题信息');
  for(const [key,min,max,label] of [['windowWidth',0,8192,'窗口宽度'],['windowHeight',0,8192,'窗口高度'],['windowX',-32767,32767,'窗口横坐标'],['windowY',-32767,32767,'窗口纵坐标'],['videoBufferMs',0,1000,'视频缓冲']]) {
    if(options[key]!==undefined&&(!Number.isInteger(options[key])||options[key]<min||options[key]>max))throw new Error(`${label}必须为 ${min} 至 ${max} 的整数`);
  }
  if(options.captureOrientation!==undefined&&![0,90,180,270].includes(options.captureOrientation))throw new Error('采集方向无效');
}

function titleValue(value) {
  return String(value??'').replace(/[\x00-\x1f\x7f-\x9f\u2028-\u202e\u2066-\u2069]/g,' ').trim().slice(0,64);
}

export function buildDeviceMirrorTitle(serial,fields,{properties={},battery='',storage=''}={}) {
  validateExtensions({titleMode:'device',titleFields:fields});
  const slot=(properties['ro.boot.slot_suffix']||properties['ro.boot.slot']||'').replace(/^_/,'');
  const flash=properties['ro.boot.flash.locked'],vbmeta=properties['ro.boot.vbmeta.device_state'];
  const locks=[flash==='0'?'unlocked':flash==='1'?'locked':null,['locked','unlocked'].includes(vbmeta)?vbmeta:null].filter(Boolean);
  const batteryNumber=key=>{const match=String(battery).match(new RegExp(`^\\s*${key}:\\s*(-?\\d+)\\s*$`,'m'));return match?Number(match[1]):null;};
  const level=batteryNumber('level'),scale=batteryNumber('scale'),temperature=batteryNumber('temperature');
  const df=String(storage).split(/\r?\n/).map(line=>line.trim().split(/\s+/)).find(parts=>parts.length===6&&parts[5]==='/data'&&parts.slice(1,4).every(value=>/^\d+$/.test(value)&&Number.isSafeInteger(Number(value))));
  const bytes=df&&Number(df[1])>0&&Number(df[2])<=Number(df[1])?`${(Number(df[2])/1024**2).toFixed(1)}/${(Number(df[1])/1024**2).toFixed(1)} GiB`:null;
  const values={model:properties['ro.product.model'],slot:/^[ab]$/.test(slot)?slot.toUpperCase():null,android:properties['ro.build.version.release'],serial,
    device:properties['ro.product.device'],build:properties['ro.build.display.id']||properties['ro.build.version.incremental'],
    unlocked:locks.length&&new Set(locks).size===1?(locks[0]==='unlocked'?'属性报告已解锁':'属性报告已锁定'):null,
    temperature:temperature!==null&&temperature>=-1000&&temperature<=2000?`${temperature/10}℃`:null,
    battery:level!==null&&scale>0&&level>=0&&level<=scale?`${Math.round(level/scale*100)}%`:null,storage:bytes};
  const missing=fields.filter(key=>!titleValue(values[key]));
  return {title:fields.map(key=>`${TITLE_LABELS[key]} ${titleValue(values[key])||'未提供'}`).join(' · '),missing,source:'device-read-at-start'};
}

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

export function buildScrcpyArgs(serial, options = {}, resolvedTitle = null) {
  validateExtensions(options);
  const target = requireSerial(serial);
  if(target!==serial||!/^[A-Za-z0-9_.:[\]-]{1,128}$/.test(target)||target.startsWith('-'))throw new Error('投屏目标序列号无效');
  const transport = options.transport ?? (/^[^:]+:\d+$/.test(target) ? "wireless" : "usb");
  if (!["usb", "wireless"].includes(transport)) throw new Error("投屏连接类型无效");
  const quality = options.quality ?? (transport === "wireless" ? "standard" : "high");
  if (!Object.hasOwn(BIT_RATES, quality)) throw new Error("投屏质量无效");
  const maxFps = options.maxFps ?? 120;
  if (!Number.isInteger(maxFps)||maxFps<10||maxFps>120) throw new Error("帧率上限必须为 10 至 120 的整数");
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
    `--window-title=${resolvedTitle??(options.titleMode==='custom'?options.customTitle.trim():`AndroidDrviceHelper · ${target}`)}`,
  ];
  if (maxSize !== 0) args.push(`--max-size=${maxSize}`);
  if (options.stayAwake !== false) args.push("--stay-awake");
  if (options.alwaysOnTop) args.push("--always-on-top");
  if (options.lockOrientation||options.captureOrientation!==undefined) args.push(`--capture-orientation=${options.lockOrientation?'@':''}${options.captureOrientation??''}`);
  if (options.audio === false) args.push("--no-audio");
  if (options.clipboard === false) args.push("--no-clipboard-autosync");
  if (options.fullscreen) args.push("--fullscreen");
  if (options.orientation !== undefined) {
    const orientation = options.orientation;
    if (![0, 90, 180, 270].includes(orientation)) throw new Error("屏幕方向无效");
    args.push(`--orientation=${orientation}`);
  }
  for(const [key,flag] of [['windowWidth','window-width'],['windowHeight','window-height'],['windowX','window-x'],['windowY','window-y'],['videoBufferMs','video-buffer']])if(options[key]!==undefined)args.push(`--${flag}=${options[key]}`);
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
    this.preparing = new Map();
  }

  start(serial, options = {}, onExit = null) {
    const target=requireSerial(serial);
    if(this.sessions.has(target)||this.preparing.has(target))throw new Error('该设备已有投屏会话');
    buildScrcpyArgs(serial,options); // Validate before reading properties or starting a process.
    const snapshot=structuredClone(options);
    if(snapshot.titleMode!=='device')return this.startPrepared(target,snapshot,onExit);
    if(!this.adbExecutable)throw new Error('设备组合标题需要内置 ADB 工具');
    const controller=new AbortController();
    const pending={controller,options:snapshot,serial:target,ready:false,preparing:true};
    this.preparing.set(target,pending);
    pending.promise=this.resolveTitle(target,snapshot.titleFields,controller.signal).then(info=>{
      controller.signal.throwIfAborted();
      this.preparing.delete(target);
      return this.startPrepared(target,snapshot,onExit,info);
    }).finally(()=>{if(this.preparing.get(target)===pending)this.preparing.delete(target);});
    return pending.promise;
  }

  async resolveTitle(serial,fields,signal) {
    const read=async args=>{
      const result=await this.runner(this.adbExecutable,['-s',serial,'shell',...args],{timeoutMs:10_000,maxOutputChars:256*1024,signal});
      if(result.exitCode!==0||result.stderr?.trim())throw new Error('设备标题信息读取失败，请检查 ADB 连接和权限');
      return result.stdout;
    };
    const properties=fields.some(key=>!['serial','temperature','battery','storage'].includes(key))?parseGetprop(await read(['getprop'])):{};
    const battery=fields.some(key=>['temperature','battery'].includes(key))?await read(['dumpsys','battery']):'';
    const storage=fields.includes('storage')?await read(['df','-k','/data']):'';
    return buildDeviceMirrorTitle(serial,fields,{properties,battery,storage});
  }

  startPrepared(serial, options = {}, onExit = null, titleInfo = null) {
    const target = requireSerial(serial);
    if (this.sessions.has(target)) throw new Error("该设备已有投屏会话");
    const args = buildScrcpyArgs(target, options, titleInfo?.title);
    const executableDirectory = path.dirname(this.executable);
    const adbDirectory = this.adbExecutable ? path.dirname(this.adbExecutable) : null;
    const handle = this.starter(this.executable, args, {
      cwd: executableDirectory,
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
      titleInfo,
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
      const timeoutMs = this.startupTimeouts[transport] + (options.videoBufferMs ?? 0);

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
        resolve({ serial: target, pid: handle.pid, args, transport, options: structuredClone(sessionOptions), titleInfo: structuredClone(titleInfo), firstFrameMs, readyAt: session.readyAt });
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
    const preparing=this.preparing.get(target);
    if(preparing){preparing.controller.abort();await preparing.promise.catch(()=>{});return {stopped:true,preparing:true};}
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
    return [...this.preparing.values()].map(({serial,options})=>({serial,options:structuredClone(options),preparing:true,ready:false})).concat([...this.sessions.values()].map(({ stop: _stop, process: _process, onExit: _onExit, restarting: _restarting, ...session }) => structuredClone(session)));
  }
}
