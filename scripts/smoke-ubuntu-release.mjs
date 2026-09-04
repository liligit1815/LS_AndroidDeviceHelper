import { spawn } from "node:child_process";
import { constants as fsConstants } from "node:fs";
import { access, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { detectHostSupport, parseOsRelease } from "../desktop/core/platform-support.mjs";
import { cleanupQilLogsForPid, defaultQilLogDirectory, snapshotQilLogNames } from "../desktop/core/qil-service.mjs";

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
        reject(new Error(`${command} 在 ${timeoutMs} ms 内未完成`));
      } else if (!acceptedExitCodes.includes(code)) {
        reject(new Error(`${command} 执行失败（${signal ? `signal ${signal}` : `exit ${code}`}）：${result.stderr.trim()}`));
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

async function verifyTools(plan) {
  const versions = {};
  for (const item of plan.tools) {
    const qilLogDirectory = item.name === "QIL" ? defaultQilLogDirectory() : null;
    const existingQilLogs = qilLogDirectory ? await snapshotQilLogNames(qilLogDirectory) : new Set();
    const result = await runCaptured(item.executable, item.args, { env: item.env, timeoutMs: 30_000 });
    if (qilLogDirectory) {
      const cleanup = await cleanupQilLogsForPid(qilLogDirectory, result.pid, existingQilLogs);
      if (cleanup.failed.length > 0) throw new Error(`QIL 烟雾测试日志清理失败：${cleanup.failed.map((entry) => entry.name || entry.message).join("；")}`);
    }
    const output = `${result.stdout}\n${result.stderr}`.trim();
    if (!item.expected.test(output)) throw new Error(`${item.name} 未返回预期的版本或帮助信息`);
    versions[item.name] = output.replace(/\x1B\[[0-9;]*m/g, "").split(/\r?\n/).find((line) => line.trim())?.trim() || "已运行";
  }
  return versions;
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

export async function verifyUbuntuRelease({ artifactPath = defaultArtifact, desktopDurationMs = 15_000 } = {}) {
  const host = detectHostSupport();
  if (!host.supported || host.platform !== "ubuntu") throw new Error(host.message || "当前主机不是受支持的 Ubuntu x64 环境");
  await access(artifactPath, fsConstants.R_OK);
  const osRelease = parseOsRelease(await readFile("/etc/os-release", "utf8"));
  const workingRoot = await mkdtemp(path.join(os.tmpdir(), "androiddrvicehelper-ubuntu-smoke-"));
  try {
    await runCaptured("dpkg-deb", ["--extract", path.resolve(artifactPath), workingRoot], { timeoutMs: 120_000 });
    const applicationRoot = path.join(workingRoot, "opt", "AndroidDrviceHelper");
    const plan = buildUbuntuReleaseSmokePlan(applicationRoot);
    await verifyLinkage(plan);
    const versions = await verifyTools(plan);
    const desktop = await runDesktopSmoke(plan.desktopExecutable, { workingRoot, durationMs: desktopDurationMs });
    return {
      distribution: osRelease.PRETTY_NAME || `Ubuntu ${host.version}`,
      architecture: process.arch,
      kernel: os.release(),
      wslDistribution: process.env.WSL_DISTRO_NAME || null,
      versions,
      desktopDurationMs: desktop.durationMs,
      singleInstance: desktop.secondInstanceExitCode === 0,
      warnings: desktop.output.split(/\r?\n/).filter((line) => /WARNING:/i.test(line)),
    };
  } finally {
    await rm(workingRoot, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const artifactArgument = process.argv.find((argument, index) => index > 1 && !argument.startsWith("--"));
  const durationArgument = process.argv.find((argument) => argument.startsWith("--desktop-ms="));
  const desktopDurationMs = durationArgument ? Number(durationArgument.slice("--desktop-ms=".length)) : 15_000;
  if (!Number.isInteger(desktopDurationMs) || desktopDurationMs < 1_000 || desktopDurationMs > 60_000) {
    throw new Error("--desktop-ms 必须是 1000 到 60000 之间的整数");
  }
  const result = await verifyUbuntuRelease({ artifactPath: artifactArgument ? path.resolve(artifactArgument) : defaultArtifact, desktopDurationMs });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}
