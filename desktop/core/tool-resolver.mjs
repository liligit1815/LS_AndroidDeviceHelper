import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

const TOOL_PATHS = Object.freeze({
  "win32-x64": {
    adb: "win32-x64/platform-tools/adb.exe",
    fastboot: "win32-x64/platform-tools/fastboot.exe",
    scrcpy: "win32-x64/scrcpy/scrcpy.exe",
    qil: "win32-x64/qil/qil.exe",
  },
  "linux-x64": {
    adb: "linux-x64/platform-tools/adb",
    fastboot: "linux-x64/platform-tools/fastboot",
    scrcpy: "linux-x64/scrcpy/scrcpy",
    qil: "linux-x64/qil/qil",
  },
});

export function platformKey(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`;
  if (!TOOL_PATHS[key]) {
    throw new Error(`不支持的平台：${platform}/${arch}。V1 仅支持 Windows 11 x64 与 Ubuntu 22.04+ x64。`);
  }
  return key;
}

export function defaultToolRoot({ isPackaged = false, appPath = process.cwd(), execPath = process.execPath } = {}) {
  if (process.env.LS_ADH_TOOL_DIR) return path.resolve(process.env.LS_ADH_TOOL_DIR);
  return isPackaged
    ? path.join(path.dirname(execPath), "tool")
    : path.resolve(appPath, "tool");
}

export function resolveToolPath(name, options = {}) {
  const key = platformKey(options.platform, options.arch);
  const relativePath = TOOL_PATHS[key][name];
  if (!relativePath) throw new Error(`未知工具：${name}`);
  const root = path.resolve(options.toolRoot ?? defaultToolRoot(options));
  const resolved = path.resolve(root, relativePath);
  const relative = path.relative(root, resolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("工具路径越界");
  }
  return resolved;
}

export async function assertToolAvailable(name, options = {}) {
  const executable = resolveToolPath(name, options);
  const mode = (options.platform ?? process.platform) === "win32" ? constants.F_OK : constants.X_OK;
  try {
    await access(executable, mode);
  } catch {
    const error = new Error(`内置工具不可用：${name}`);
    error.code = "TOOL_NOT_AVAILABLE";
    error.tool = name;
    error.path = executable;
    throw error;
  }
  return executable;
}

export function toolLayout(platform = process.platform, arch = process.arch) {
  return { ...TOOL_PATHS[platformKey(platform, arch)] };
}
