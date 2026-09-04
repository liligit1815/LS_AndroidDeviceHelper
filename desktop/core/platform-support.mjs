import { readFileSync } from "node:fs";
import os from "node:os";

const WINDOWS_11_MIN_BUILD = 22000;
const UBUNTU_MIN_VERSION = [22, 4];

export function parseOsRelease(text) {
  const fields = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const separator = line.indexOf("=");
    if (separator <= 0) continue;
    const key = line.slice(0, separator).trim();
    let value = line.slice(separator + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    fields[key] = value.replace(/\\([\\"'])/g, "$1");
  }
  return fields;
}

function versionParts(value) {
  const match = String(value || "").match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?/);
  return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
}

function versionAtLeast(actual, minimum) {
  for (let index = 0; index < Math.max(actual.length, minimum.length); index += 1) {
    const left = actual[index] || 0;
    const right = minimum[index] || 0;
    if (left !== right) return left > right;
  }
  return true;
}

export function evaluateHostSupport({ platform, arch, release = "", osRelease = "" }) {
  if (arch !== "x64") {
    return { supported: false, code: "UNSUPPORTED_ARCH", message: `当前架构 ${arch || "未知"} 不受支持。V1 仅支持 x64。` };
  }

  if (platform === "win32") {
    const parts = versionParts(release);
    const build = parts?.[2] ?? 0;
    if (!parts || parts[0] !== 10 || build < WINDOWS_11_MIN_BUILD) {
      return { supported: false, code: "WINDOWS_VERSION", message: "当前系统不受支持。V1 仅支持 Windows 11 x64（系统内部版本 22000 及以上）。" };
    }
    return { supported: true, platform: "windows", version: release, minimum: "Windows 11 build 22000" };
  }

  if (platform === "linux") {
    const fields = parseOsRelease(osRelease);
    if (String(fields.ID || "").toLowerCase() !== "ubuntu") {
      return { supported: false, code: "LINUX_DISTRIBUTION", message: "当前 Linux 发行版不受支持。V1 仅支持 Ubuntu 22.04 及以上 x64。" };
    }
    const parts = versionParts(fields.VERSION_ID);
    if (!parts || !versionAtLeast(parts, UBUNTU_MIN_VERSION)) {
      return { supported: false, code: "UBUNTU_VERSION", message: "当前 Ubuntu 版本低于 22.04。V1 仅支持 Ubuntu 22.04 及以上 x64。" };
    }
    return { supported: true, platform: "ubuntu", version: fields.VERSION_ID, minimum: "Ubuntu 22.04" };
  }

  return { supported: false, code: "UNSUPPORTED_PLATFORM", message: `当前操作系统 ${platform || "未知"} 不受支持。V1 仅支持 Windows 11 与 Ubuntu 22.04 及以上。` };
}

export function detectHostSupport({
  platform = process.platform,
  arch = process.arch,
  release = os.release(),
  readLinuxRelease = () => readFileSync("/etc/os-release", "utf8"),
} = {}) {
  let osRelease = "";
  if (platform === "linux") {
    try {
      osRelease = readLinuxRelease();
    } catch {
      return { supported: false, code: "LINUX_RELEASE_UNKNOWN", message: "无法读取 Linux 发行版信息，已阻止启动。V1 仅支持 Ubuntu 22.04 及以上 x64。" };
    }
  }
  return evaluateHostSupport({ platform, arch, release, osRelease });
}

export const PLATFORM_LIMITS = Object.freeze({
  windowsMinBuild: WINDOWS_11_MIN_BUILD,
  ubuntuMinVersion: "22.04",
  arch: "x64",
});
