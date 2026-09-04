import { spawn } from "node:child_process";

const activeCommands = new Map();

function trackCommand(child, executable) {
  const record = {
    pid: child.pid ?? null,
    executable,
    startedAt: new Date().toISOString(),
  };
  activeCommands.set(child, record);
  const release = () => activeCommands.delete(child);
  child.once("close", release);
  child.once("error", release);
  return child;
}

function waitForCommandExit(child, timeoutMs) {
  if (!activeCommands.has(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (exited) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      child.removeListener("close", onExit);
      child.removeListener("error", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(!activeCommands.has(child)), timeoutMs);
    child.once("close", onExit);
    child.once("error", onExit);
  });
}

export function listActiveCommands() {
  return [...activeCommands.values()].map((record) => ({ ...record }));
}

export async function terminateAllCommands({ graceMs = 1_500, forceMs = 1_500 } = {}) {
  if (!Number.isFinite(graceMs) || graceMs < 0 || !Number.isFinite(forceMs) || forceMs < 0) {
    throw new TypeError("进程终止等待时间必须是非负数");
  }
  const snapshot = [...activeCommands.keys()];
  for (const child of snapshot) {
    try {
      child.kill("SIGTERM");
    } catch {
      if (child.exitCode !== null) activeCommands.delete(child);
    }
  }
  await Promise.all(snapshot.map((child) => waitForCommandExit(child, graceMs)));
  const forceTargets = snapshot.filter((child) => activeCommands.has(child));
  for (const child of forceTargets) {
    try {
      child.kill("SIGKILL");
    } catch {
      if (child.exitCode !== null) activeCommands.delete(child);
    }
  }
  await Promise.all(forceTargets.map((child) => waitForCommandExit(child, forceMs)));
  const remaining = snapshot.filter((child) => activeCommands.has(child));
  return {
    requested: snapshot.length,
    terminated: snapshot.length - remaining.length,
    forced: forceTargets.length,
    remaining: remaining.map((child) => ({ ...activeCommands.get(child) })),
  };
}

export class CommandExecutionError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "CommandExecutionError";
    this.code = details.code ?? "COMMAND_FAILED";
    this.exitCode = details.exitCode ?? null;
    this.stdout = details.stdout ?? "";
    this.stderr = details.stderr ?? "";
    this.timedOut = Boolean(details.timedOut);
  }
}

function assertCommand(executable, args) {
  if (typeof executable !== "string" || executable.trim() === "") {
    throw new TypeError("executable must be a non-empty string");
  }
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== "string")) {
    throw new TypeError("args must be an array of strings");
  }
}

function appendLimited(current, chunk, limit) {
  if (current.length >= limit) return current;
  const remaining = limit - current.length;
  return current + chunk.toString("utf8").slice(0, remaining);
}

export function runCommand(executable, args = [], options = {}) {
  assertCommand(executable, args);
  const {
    cwd,
    env,
    timeoutMs = 30_000,
    maxOutputChars = 4 * 1024 * 1024,
    signal,
    stdin,
    onSpawn,
  } = options;

  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let timedOut = false;

    const child = trackCommand(spawn(executable, args, {
      cwd,
      env: env ? { ...process.env, ...env } : process.env,
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    }), executable);
    if (typeof onSpawn === "function") onSpawn(child.pid ?? null);

    const finish = (callback) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", abortHandler);
      callback();
    };

    const abortHandler = () => {
      child.kill("SIGTERM");
      finish(() => reject(new CommandExecutionError("命令已终止", {
        code: "COMMAND_ABORTED",
        stdout,
        stderr,
      })));
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout = appendLimited(stdout, chunk, maxOutputChars);
    });
    child.stderr.on("data", (chunk) => {
      stderr = appendLimited(stderr, chunk, maxOutputChars);
    });
    child.on("error", (error) => {
      finish(() => reject(new CommandExecutionError(`无法启动工具：${error.message}`, {
        code: error.code ?? "COMMAND_START_FAILED",
        stdout,
        stderr,
      })));
    });
    child.on("close", (exitCode) => {
      finish(() => {
        if (timedOut) {
          reject(new CommandExecutionError(`命令执行超过 ${timeoutMs} ms`, {
            code: "COMMAND_TIMEOUT",
            exitCode,
            stdout,
            stderr,
            timedOut: true,
          }));
          return;
        }
        if (exitCode !== 0) {
          reject(new CommandExecutionError(stderr.trim() || `工具退出码：${exitCode}`, {
            code: "COMMAND_FAILED",
            exitCode,
            stdout,
            stderr,
          }));
          return;
        }
        resolve({ exitCode, stdout, stderr });
      });
    });

    if (signal) {
      if (signal.aborted) abortHandler();
      else signal.addEventListener("abort", abortHandler, { once: true });
    }

    if (stdin !== undefined) child.stdin.end(String(stdin));
    else child.stdin.end();
  });
}

export function startCommand(executable, args = [], options = {}) {
  assertCommand(executable, args);
  const child = trackCommand(spawn(executable, args, {
    cwd: options.cwd,
    env: options.env ? { ...process.env, ...options.env } : process.env,
    shell: false,
    windowsHide: true,
    detached: false,
    stdio: ["ignore", "pipe", "pipe"],
  }), executable);

  return {
    pid: child.pid,
    process: child,
    stop: () => {
      if (!child.killed) child.kill("SIGTERM");
    },
  };
}
