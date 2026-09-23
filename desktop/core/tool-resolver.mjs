import { access } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

const WINDOWS_TOOLS = Object.freeze({
  adb: "win32-x64/platform-tools/adb.exe",
  fastboot: "win32-x64/platform-tools/fastboot.exe",
  scrcpy: "win32-x64/scrcpy/scrcpy.exe",
  qil: "win32-x64/qil/qil.exe",
  payload: "win32-x64/payload-dumper/payload-dumper-go.exe",
});

function assertWindowsTarget({ platform = process.platform, arch = process.arch } = {}) {
  if (platform !== "win32" || arch !== "x64") {
    throw new Error(`不支持的平台：${platform}/${arch}。仅支持 Windows 11 x64。`);
  }
}

export function defaultToolRoot({ isPackaged = false, appPath = process.cwd(), execPath = process.execPath } = {}) {
  if (process.env.LS_ADH_TOOL_DIR) return path.resolve(process.env.LS_ADH_TOOL_DIR);
  return isPackaged
    ? path.join(path.dirname(execPath), "tool")
    : path.resolve(appPath, "tool");
}

export function resolveToolPath(name, options = {}) {
  assertWindowsTarget(options);
  const relativePath = WINDOWS_TOOLS[name];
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
  try {
    await access(executable, constants.F_OK);
  } catch {
    const error = new Error(`内置工具不可用：${name}`);
    error.code = "TOOL_NOT_AVAILABLE";
    error.tool = name;
    error.path = executable;
    throw error;
  }
  return executable;
}
