import os from "node:os";

const WINDOWS_11_MIN_BUILD = 22000;

function versionParts(value) {
  const match = String(value || "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}

export function evaluateHostSupport({ platform, arch, release = "" }) {
  if (arch !== "x64") {
    return { supported: false, code: "UNSUPPORTED_ARCH", message: `当前架构 ${arch || "未知"} 不受支持。仅支持 Windows 11 x64。` };
  }

  if (platform === "win32") {
    const parts = versionParts(release);
    const build = parts?.[2] ?? 0;
    if (!parts || parts[0] !== 10 || build < WINDOWS_11_MIN_BUILD) {
      return { supported: false, code: "WINDOWS_VERSION", message: "当前系统不受支持。V1 仅支持 Windows 11 x64（系统内部版本 22000 及以上）。" };
    }
    return { supported: true, platform: "windows", version: release, minimum: "Windows 11 build 22000" };
  }

  return { supported: false, code: "UNSUPPORTED_PLATFORM", message: `当前操作系统 ${platform || "未知"} 不受支持。V1 仅支持 Windows 11 x64。` };
}

export function detectHostSupport({ platform = process.platform, arch = process.arch, release = os.release() } = {}) {
  return evaluateHostSupport({ platform, arch, release });
}

export const PLATFORM_LIMITS = Object.freeze({ windowsMinBuild: WINDOWS_11_MIN_BUILD, arch: "x64" });
