import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { APK } from "apk-info-parser";
import { resolveApkIcon } from "./apk-icon.mjs";
import { requireReadableFile, requireSerial } from "./validators.mjs";

const require = createRequire(import.meta.url);
const AppInfoParser = require("app-info-parser");

const SIGNATURE_PRIORITY = new Map([["v31", 4], ["v3", 3], ["v2", 2], ["v1", 1]]);

function requirePackageName(packageName) {
  const value = String(packageName || "").trim();
  if (!/^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(value)) throw new Error("APK 包名无效");
  return value;
}

function normalizeComponentName(packageName, name) {
  const value = String(name || "").trim();
  if (!value) return null;
  if (value.startsWith(".")) return `${packageName}${value}`;
  if (!value.includes(".")) return `${packageName}.${value}`;
  return value;
}

function isLauncherComponent(component) {
  const filters = component?.children?.["intent-filter"] || [];
  return filters.some((filter) => {
    const actions = (filter.children?.action || []).map((entry) => entry.attributes?.name);
    const categories = (filter.children?.category || []).map((entry) => entry.attributes?.name);
    return actions.includes("android.intent.action.MAIN") && categories.includes("android.intent.category.LAUNCHER");
  });
}

export function findLauncherActivity(manifest) {
  const application = manifest?.raw?.children?.application?.[0];
  const components = [...(application?.children?.activity || []), ...(application?.children?.["activity-alias"] || [])];
  const launcher = components.find(isLauncherComponent);
  return normalizeComponentName(manifest?.package, launcher?.attributes?.name);
}

function pickLocalizedResource(resources, id) {
  if (typeof id !== "number") return id || null;
  const values = resources.resolve(id);
  const ranked = [...values].sort((left, right) => {
    const score = (entry) => entry.locale?.language === "zh" && entry.locale?.country === "CN" ? 3 : entry.locale?.language === "zh" ? 2 : entry.locale ? 0 : 1;
    return score(right) - score(left);
  });
  const value = ranked[0]?.value;
  return typeof value === "number" && value !== id ? pickLocalizedResource(resources, value) : value ?? null;
}

async function resolveFallbackIcon(filePath) {
  try {
    const parsed = await new AppInfoParser(filePath).parse();
    if (!String(parsed.icon || "").startsWith("data:image/")) return null;
    const encoded = parsed.icon.split(",")[1] || "";
    const data = Buffer.from(encoded, "base64");
    const png = data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"));
    const jpeg = data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"));
    const webp = data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WEBP";
    return png || jpeg || webp ? { fileName: "resolved-app-icon", dataUrl: parsed.icon } : null;
  } catch {
    return null;
  }
}

function summarizeSignatures(signatures) {
  const valid = signatures.filter((entry) => entry.type !== "unknown").sort((left, right) => (SIGNATURE_PRIORITY.get(right.type) || 0) - (SIGNATURE_PRIORITY.get(left.type) || 0));
  const primary = valid[0]?.certificates?.[0] || null;
  return {
    schemes: valid.map((entry) => entry.type),
    sha256: primary?.sha256Fingerprint || null,
    sha1: primary?.sha1Fingerprint || null,
    subject: primary?.subject || null,
  };
}

export function parseInstalledPackageOutput(output) {
  const text = String(output || "");
  const versionName = text.match(/^\s*versionName=([^\r\n]+)/m)?.[1]?.trim() || null;
  const versionCode = text.match(/^\s*versionCode=(\d+)/m)?.[1] || null;
  return { versionName, versionCode: versionCode ? Number(versionCode) : null };
}

export function selectInstalledApkPath(output) {
  const paths = String(output || "").split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith("package:") && /\.apk$/i.test(line.slice(8)))
    .map((line) => line.slice(8));
  return paths.find((entry) => /\/base\.apk$/i.test(entry)) ?? paths[0] ?? null;
}

export class ApkService {
  constructor({ adbService } = {}) {
    this.adbService = adbService;
  }

  async inspectLocal(apkPath) {
    const file = await requireReadableFile(apkPath, [".apk"]);
    const apk = new APK(file.path);
    const manifest = apk.getManifestInfo();
    const resources = apk.getResources();
    const label = pickLocalizedResource(resources, manifest.applicationLabel);
    const icon = resolveApkIcon(apk, resources, manifest.applicationIcon) || await resolveFallbackIcon(file.path);
    const signature = summarizeSignatures(apk.getSignatures());
    return {
      filePath: file.path,
      fileSize: file.size,
      appName: typeof label === "string" ? label : path.basename(file.path, ".apk"),
      packageName: manifest.package,
      versionName: manifest.versionName || null,
      versionCode: Number.isFinite(manifest.versionCode) ? manifest.versionCode : null,
      minSdkVersion: manifest.minSdkVersion || null,
      targetSdkVersion: manifest.targetSdkVersion || null,
      compileSdkVersion: manifest.compileSdkVersion || null,
      launcherActivity: findLauncherActivity(manifest),
      icon,
      signature,
    };
  }

  async inspectInstalled({ serial, packageName, user = 0, includeMetadata = false }) {
    if (!this.adbService) throw new Error("ADB 服务尚未初始化");
    const target = requireSerial(serial);
    const appId = requirePackageName(packageName);
    const userId = String(user);
    if (!/^\d+$/.test(userId)) throw new Error("目标用户空间无效");
    const list = await this.adbService.execute(["-s", target, "shell", "cmd", "package", "list", "packages", "--user", userId, appId], { timeoutMs: 20_000 });
    if (!String(list.stdout).split(/\r?\n/).some((line) => line.trim() === `package:${appId}`)) return { found: false, user: Number(userId) };
    const [dump, remotePath] = await Promise.all([
      this.adbService.execute(["-s", target, "shell", "dumpsys", "package", appId], { timeoutMs: 30_000 }),
      this.adbService.execute(["-s", target, "shell", "pm", "path", "--user", userId, appId], { timeoutMs: 20_000 }),
    ]);
    const basic = parseInstalledPackageOutput(dump.stdout);
    const baseApk = selectInstalledApkPath(remotePath.stdout);
    if (!baseApk) return { found: true, user: Number(userId), ...basic, signature: null, signatureError: "未取得已安装 APK 路径" };

    const temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), "ls-adh-installed-apk-"));
    const localApk = path.join(temporaryDirectory, "base.apk");
    try {
      await this.adbService.execute(["-s", target, "pull", baseApk, localApk], { timeoutMs: 2 * 60_000 });
      const inspected = await this.inspectLocal(localApk);
      return { found: true, user: Number(userId), ...basic, signature: inspected.signature, ...(includeMetadata ? { metadata: { appName: inspected.appName, icon: inspected.icon, fileSize: inspected.fileSize } } : {}) };
    } catch (error) {
      return { found: true, user: Number(userId), ...basic, signature: null, signatureError: error.message };
    } finally {
      await rm(temporaryDirectory, { recursive: true, force: true });
    }
  }

  async inspect({ apkPath, serial, user = 0 }) {
    const target = await this.inspectLocal(apkPath);
    let installed = null;
    let installedQueryError = null;
    if (serial && target.packageName) {
      try {
        installed = await this.inspectInstalled({ serial, packageName: target.packageName, user });
      } catch (error) {
        installedQueryError = error.message;
      }
    }
    const signatureMatch = installed?.found && installed.signature?.sha256 && target.signature?.sha256
      ? installed.signature.sha256 === target.signature.sha256
      : null;
    const versionRelation = installed?.found && Number.isFinite(installed.versionCode) && Number.isFinite(target.versionCode)
      ? target.versionCode === installed.versionCode ? "same" : target.versionCode > installed.versionCode ? "upgrade" : "downgrade"
      : null;
    return { target, installed, installedQueryError, signatureMatch, versionRelation, user: Number(user) };
  }
}
