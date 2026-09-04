import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseAdbDevices, parseFastbootDevices } from "../desktop/core/parsers.mjs";
import { detectHostSupport, parseOsRelease } from "../desktop/core/platform-support.mjs";
import { cleanupQilLogsForPid, defaultQilLogDirectory, parseQilDevices, snapshotQilLogNames } from "../desktop/core/qil-service.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");
const defaultArtifact = path.join(projectDirectory, "release", "AndroidDrviceHelper-1.0.0-Ubuntu22.04+-x64.deb");
const outputLimit = 1024 * 1024;

function appendLimited(chunks, chunk) {
  const current = chunks.reduce((total, item) => total + item.length, 0);
  if (current >= outputLimit) return;
  chunks.push(Buffer.from(chunk).subarray(0, outputLimit - current));
}

export async function runCaptured(command, args = [], { env = process.env, timeoutMs = 30_000, acceptedExitCodes = [0] } = {}) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { env, cwd: projectDirectory, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk) => appendLimited(stdout, chunk));
    child.stderr.on("data", (chunk) => appendLimited(stderr, chunk));
    child.once("error", (error) => {
      clearTimeout(timer);
      error.processId = child.pid ?? null;
      reject(error);
    });
    child.once("exit", (code, signal) => {
      clearTimeout(timer);
      const result = {
        pid: child.pid ?? null,
        code,
        signal,
        stdout: Buffer.concat(stdout).toString("utf8"),
        stderr: Buffer.concat(stderr).toString("utf8"),
      };
      if (timedOut) {
        const error = new Error(`${command} 在 ${timeoutMs} ms 内未完成`);
        error.processId = result.pid;
        error.result = result;
        reject(error);
      } else if (!acceptedExitCodes.includes(code)) {
        const error = new Error(`${command} 执行失败（${signal ? `signal ${signal}` : `exit ${code}`}）：${result.stderr.trim()}`);
        error.processId = result.pid;
        error.result = result;
        reject(error);
      } else {
        resolve(result);
      }
    });
  });
}

export function buildUbuntuReleaseSmokePlan(applicationRoot, { baseEnv = process.env } = {}) {
  const toolRoot = path.join(applicationRoot, "tool", "linux-x64");
  const qilRoot = path.join(toolRoot, "qil");
  const qilLibraryPath = path.join(qilRoot, "lib");
  const qilEnv = {
    ...baseEnv,
    LD_LIBRARY_PATH: [qilLibraryPath, baseEnv.LD_LIBRARY_PATH].filter(Boolean).join(path.delimiter),
  };
  const adb = path.join(toolRoot, "platform-tools", "adb");
  const fastboot = path.join(toolRoot, "platform-tools", "fastboot");
  const scrcpy = path.join(toolRoot, "scrcpy", "scrcpy");
  const scrcpyAdb = path.join(toolRoot, "scrcpy", "adb");
  const qil = path.join(qilRoot, "qil");
  return {
    applicationRoot,
    desktopExecutable: path.join(applicationRoot, "androiddrvicehelper"),
    linkage: [
      { name: "desktop", executable: path.join(applicationRoot, "androiddrvicehelper"), env: baseEnv },
      { name: "adb", executable: adb, env: baseEnv },
      { name: "fastboot", executable: fastboot, env: baseEnv },
      { name: "scrcpy", executable: scrcpy, env: baseEnv },
      { name: "scrcpy-adb", executable: scrcpyAdb, env: baseEnv },
      { name: "qil", executable: qil, env: qilEnv },
    ],
    tools: [
      { name: "ADB", executable: adb, args: ["version"], env: baseEnv, expected: /Android Debug Bridge version\s+1\.0\.41/i },
      { name: "Fastboot", executable: fastboot, args: ["--version"], env: baseEnv, expected: /fastboot version\s+37\./i },
      { name: "scrcpy", executable: scrcpy, args: ["--version"], env: baseEnv, expected: /scrcpy\s+4\.1\b/i },
      { name: "QIL", executable: qil, args: ["--help"], env: qilEnv, expected: /Qualcomm Image Loader[\s\S]*Usage:/i },
    ],
    discovery: {
      adb: { executable: adb, env: baseEnv },
      fastboot: { executable: fastboot, env: baseEnv },
      qil: { executable: qil, env: qilEnv },
    },
  };
}

export function parseMissingLibraries(output) {
  return String(output || "").split(/\r?\n/).map((line) => line.trim()).filter((line) => /=>\s+not found\b/i.test(line));
}

async function verifyLinkage(plan) {
  for (const item of plan.linkage) {
    const result = await runCaptured("ldd", [item.executable], { env: item.env, timeoutMs: 30_000 });
    const missing = parseMissingLibraries(`${result.stdout}\n${result.stderr}`);
    if (missing.length > 0) throw new Error(`${item.name} 缺少动态库：${missing.join("；")}`);
  }
}

async function runQilCaptured(executable, args, {
  env,
  timeoutMs,
  run = runCaptured,
  snapshotQilLogs = snapshotQilLogNames,
  cleanupQilLogs = cleanupQilLogsForPid,
} = {}) {
  const qilLogDirectory = defaultQilLogDirectory();
  const existingQilLogs = await snapshotQilLogs(qilLogDirectory);
  let result = null;
  let commandFailure = null;
  try {
    result = await run(executable, args, { env, timeoutMs });
  } catch (error) {
    commandFailure = error;
  }

  const processId = result?.pid ?? commandFailure?.processId ?? commandFailure?.result?.pid ?? null;
  let cleanupFailure = null;
  if (Number.isInteger(processId) && processId > 0) {
    try {
      const cleanup = await cleanupQilLogs(qilLogDirectory, processId, existingQilLogs);
      if (cleanup.failed.length > 0) {
        cleanupFailure = new Error(`QIL 日志清理失败：${cleanup.failed.map((entry) => entry.name || entry.message).join("；")}`);
      }
    } catch (error) {
      cleanupFailure = error;
    }
  }

  if (commandFailure) {
    if (cleanupFailure) commandFailure.message = `${commandFailure.message}；${cleanupFailure.message}`;
    throw commandFailure;
  }
  if (cleanupFailure) throw cleanupFailure;
  return result;
}

async function verifyTools(plan) {
  const versions = {};
  for (const item of plan.tools) {
    const result = item.name === "QIL"
      ? await runQilCaptured(item.executable, item.args, { env: item.env, timeoutMs: 30_000 })
      : await runCaptured(item.executable, item.args, { env: item.env, timeoutMs: 30_000 });
    const output = `${result.stdout}\n${result.stderr}`.trim();
    if (!item.expected.test(output)) throw new Error(`${item.name} 未返回预期的版本或帮助信息`);
    versions[item.name] = output.replace(/\x1B\[[0-9;]*m/g, "").split(/\r?\n/).find((line) => line.trim())?.trim() || "已运行";
  }
  return versions;
}

export async function findAvailableLoopbackPort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", reject);
    server.listen({ host: "127.0.0.1", port: 0, exclusive: true }, () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      server.close((error) => {
        if (error) reject(error);
        else if (!port) reject(new Error("无法分配隔离的 ADB Server 端口"));
        else resolve(port);
      });
    });
  });
}

function withoutExternalAdbServerEnvironment(environment = {}) {
  const {
    ADB_SERVER_SOCKET: _adbServerSocket,
    ANDROID_ADB_SERVER_PORT: _androidAdbServerPort,
    ...isolatedEnvironment
  } = environment;
  return isolatedEnvironment;
}

export async function discoverReadOnlyDevices(plan, {
  run = runCaptured,
  allocateAdbPort = findAvailableLoopbackPort,
  snapshotQilLogs = snapshotQilLogNames,
  cleanupQilLogs = cleanupQilLogsForPid,
} = {}) {
  if (!plan?.discovery?.adb || !plan?.discovery?.fastboot || !plan?.discovery?.qil) {
    throw new Error("Ubuntu 只读设备探测计划不完整");
  }

  const adbPort = await allocateAdbPort();
  const adbEnvironment = withoutExternalAdbServerEnvironment(plan.discovery.adb.env);
  let adbResult;
  let adbFailure = null;
  let adbCleanupFailure = null;
  try {
    adbResult = await run(plan.discovery.adb.executable, ["-P", String(adbPort), "devices", "-l"], {
      env: adbEnvironment,
      timeoutMs: 30_000,
    });
  } catch (error) {
    adbFailure = error;
  } finally {
    try {
      await run(plan.discovery.adb.executable, ["-P", String(adbPort), "kill-server"], {
        env: adbEnvironment,
        timeoutMs: 5_000,
        acceptedExitCodes: [0, 1],
      });
    } catch (error) {
      adbCleanupFailure = error;
    }
  }
  if (adbFailure) {
    if (adbCleanupFailure) adbFailure.message = `${adbFailure.message}；隔离 ADB Server 清理失败：${adbCleanupFailure.message}`;
    throw adbFailure;
  }
  if (adbCleanupFailure) throw new Error(`隔离 ADB Server 清理失败：${adbCleanupFailure.message}`);

  const fastbootResult = await run(plan.discovery.fastboot.executable, ["devices", "-l"], {
    env: plan.discovery.fastboot.env,
    timeoutMs: 30_000,
  });

  const qilResult = await runQilCaptured(plan.discovery.qil.executable, ["--devices"], {
    env: plan.discovery.qil.env,
    timeoutMs: 60_000,
    run,
    snapshotQilLogs,
    cleanupQilLogs,
  });

  const adbDevices = parseAdbDevices(adbResult.stdout);
  const fastbootDevices = parseFastbootDevices(`${fastbootResult.stdout}\n${fastbootResult.stderr}`);
  const qilDevices = parseQilDevices(`${qilResult.stdout}\n${qilResult.stderr}`);
  return {
    adb: adbDevices,
    fastboot: fastbootDevices,
    qil: qilDevices,
    detected: adbDevices.length + fastbootDevices.length + qilDevices.length,
  };
}

async function wait(milliseconds) {
  await new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function runDesktopSmoke(executable, { workingRoot, durationMs = 15_000 } = {}) {
  const configRoot = path.join(workingRoot, "config");
  const cacheRoot = path.join(workingRoot, "cache");
  await mkdir(configRoot, { recursive: true });
  await mkdir(cacheRoot, { recursive: true });
  const desktopEnv = {
    ...process.env,
    ELECTRON_ENABLE_LOGGING: "1",
    XDG_CONFIG_HOME: configRoot,
    XDG_CACHE_HOME: cacheRoot,
  };
  const child = spawn(executable, ["--no-sandbox"], {
    cwd: path.dirname(executable),
    env: desktopEnv,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = [];
  const stderr = [];
  child.stdout.on("data", (chunk) => appendLimited(stdout, chunk));
  child.stderr.on("data", (chunk) => appendLimited(stderr, chunk));
  const exited = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  const early = await Promise.race([exited, wait(durationMs).then(() => null)]);
  if (early) {
    throw new Error(`桌面进程在 ${durationMs} ms 烟雾窗口结束前退出（${early.signal || `exit ${early.code}`}）：${Buffer.concat(stderr).toString("utf8").trim()}`);
  }
  const secondInstance = await runCaptured(executable, ["--no-sandbox"], {
    env: desktopEnv,
    timeoutMs: 5_000,
  });
  const primaryAfterSecondLaunch = await Promise.race([exited, wait(500).then(() => null)]);
  if (primaryAfterSecondLaunch) {
    throw new Error(`第二次启动后主实例意外退出（${primaryAfterSecondLaunch.signal || `exit ${primaryAfterSecondLaunch.code}`}）`);
  }
  child.kill("SIGTERM");
  const stopped = await Promise.race([exited, wait(3_000).then(() => null)]);
  if (!stopped) {
    child.kill("SIGKILL");
    await exited;
  }
  const output = `${Buffer.concat(stdout).toString("utf8")}\n${Buffer.concat(stderr).toString("utf8")}`;
  const fatal = output.match(/(?:ERR_MODULE_NOT_FOUND|Cannot find module|UnhandledPromiseRejection|(?:Syntax|Type|Reference)Error:)[^\r\n]*/i);
  if (fatal) throw new Error(`桌面进程报告启动错误：${fatal[0]}`);
  return { durationMs, output, secondInstanceExitCode: secondInstance.code };
}

export async function verifyUbuntuApplicationRoot({ applicationRoot, desktopDurationMs = 15_000, workingRoot = null } = {}) {
  const host = detectHostSupport();
  if (!host.supported || host.platform !== "ubuntu") throw new Error(host.message || "当前主机不是受支持的 Ubuntu x64 环境");
  const resolvedApplicationRoot = path.resolve(String(applicationRoot || ""));
  if (!applicationRoot) throw new Error("必须提供 Ubuntu 应用安装目录");
  await access(path.join(resolvedApplicationRoot, "androiddrvicehelper"), fsConstants.X_OK);
  const osRelease = parseOsRelease(await readFile("/etc/os-release", "utf8"));
  const ownedWorkingRoot = workingRoot ? null : await mkdtemp(path.join(os.tmpdir(), "androiddrvicehelper-ubuntu-smoke-"));
  const runtimeWorkingRoot = workingRoot ? path.resolve(workingRoot) : ownedWorkingRoot;
  try {
    const plan = buildUbuntuReleaseSmokePlan(resolvedApplicationRoot);
    await verifyLinkage(plan);
    const versions = await verifyTools(plan);
    const devices = await discoverReadOnlyDevices(plan);
    const desktop = await runDesktopSmoke(plan.desktopExecutable, { workingRoot: runtimeWorkingRoot, durationMs: desktopDurationMs });
    return {
      distribution: osRelease.PRETTY_NAME || `Ubuntu ${host.version}`,
      architecture: process.arch,
      kernel: os.release(),
      wslDistribution: process.env.WSL_DISTRO_NAME || null,
      applicationRoot: resolvedApplicationRoot,
      versions,
      devices,
      desktopDurationMs: desktop.durationMs,
      singleInstance: desktop.secondInstanceExitCode === 0,
      warnings: desktop.output.split(/\r?\n/).filter((line) => /WARNING:/i.test(line)),
    };
  } finally {
    if (ownedWorkingRoot) await rm(ownedWorkingRoot, { recursive: true, force: true });
  }
}

export async function verifyUbuntuRelease({ artifactPath = defaultArtifact, desktopDurationMs = 15_000 } = {}) {
  await access(artifactPath, fsConstants.R_OK);
  const extractionRoot = await mkdtemp(path.join(os.tmpdir(), "androiddrvicehelper-ubuntu-smoke-"));
  try {
    await runCaptured("dpkg-deb", ["--extract", path.resolve(artifactPath), extractionRoot], { timeoutMs: 120_000 });
    return await verifyUbuntuApplicationRoot({
      applicationRoot: path.join(extractionRoot, "opt", "AndroidDrviceHelper"),
      desktopDurationMs,
      workingRoot: extractionRoot,
    });
  } finally {
    await rm(extractionRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const artifactArgument = process.argv.find((argument, index) => index > 1 && !argument.startsWith("--"));
  const applicationRootArgument = process.argv.find((argument) => argument.startsWith("--application-root="));
  const durationArgument = process.argv.find((argument) => argument.startsWith("--desktop-ms="));
  const desktopDurationMs = durationArgument ? Number(durationArgument.slice("--desktop-ms=".length)) : 15_000;
  if (!Number.isInteger(desktopDurationMs) || desktopDurationMs < 1_000 || desktopDurationMs > 60_000) {
    throw new Error("--desktop-ms 必须是 1000 到 60000 之间的整数");
  }
  if (applicationRootArgument && artifactArgument) throw new Error("不能同时指定 .deb 文件与 --application-root");
  const result = applicationRootArgument
    ? await verifyUbuntuApplicationRoot({ applicationRoot: applicationRootArgument.slice("--application-root=".length), desktopDurationMs })
    : await verifyUbuntuRelease({ artifactPath: artifactArgument ? path.resolve(artifactArgument) : defaultArtifact, desktopDurationMs });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
