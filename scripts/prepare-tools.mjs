import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractZipSafely } from "./safe-extract-zip.mjs";
import { prepareWindowsDrivers } from "./prepare-windows-drivers.mjs";
import { preparePayloadTool, PAYLOAD_VERSION } from "./prepare-payload-tool.mjs";
import { prepareQilOemTool, QIL_VERSION } from "./prepare-qil-tool.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const referenceRoot = path.resolve(process.env.LSADH_REFERENCE_ROOT || path.join(projectRoot, "external/reference"));
const toolRoot = path.join(projectRoot, "tool");
const qilLicenseRoot = path.join(projectRoot, "third_party", "qil-1.2.4");
const requestedPlatform = process.argv.find((argument) => argument.startsWith("--platform="))?.split("=")[1]
  ?? "win32-x64";

if (requestedPlatform !== "win32-x64") {
  throw new Error("仅支持 Windows 11 x64 工具（--platform=win32-x64）");
}

async function copyDirectory(source, destination) {
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
}

async function firstDirectory(root, prefix) {
  const entries = await readdir(root, { withFileTypes: true });
  const entry = entries.find((item) => item.isDirectory() && item.name.startsWith(prefix));
  if (!entry) throw new Error(`解压结果中未找到目录：${prefix}`);
  return path.join(root, entry.name);
}

async function sha256(filePath) {
  return createHash("sha256").update(await readFile(filePath)).digest("hex");
}

async function installQilLicenses(target) {
  const source = JSON.parse(await readFile(path.join(qilLicenseRoot, "SOURCE.json"), "utf8"));
  if (source.version !== "1.2.4" || source.tag !== "v1.2.4") throw new Error("QIL 许可文件来源版本不正确");
  for (const [relative, hashes] of Object.entries(source.files)) {
    const actualHash = await sha256(path.join(qilLicenseRoot, relative));
    if (actualHash !== hashes.vendoredSha256) throw new Error(`QIL 许可文件校验失败：${relative}`);
  }
  await copyDirectory(qilLicenseRoot, target);
}

async function prepareWindows(temp) {
  const platformTemp = path.join(temp, "platform");
  const scrcpyTemp = path.join(temp, "scrcpy");
  const qilTemp = path.join(temp, "qil");
  await Promise.all([platformTemp, scrcpyTemp, qilTemp].map((directory) => mkdir(directory, { recursive: true })));
  await extractZipSafely(path.join(referenceRoot, "platform-tools-latest-windows.zip"), platformTemp);
  await extractZipSafely(path.join(referenceRoot, "scrcpy-win64-v4.1.zip"), scrcpyTemp);
  await extractZipSafely(path.join(referenceRoot, "qil_1.2.4_windows_x64.zip"), qilTemp);
  const target = path.join(toolRoot, "win32-x64");
  await copyDirectory(path.join(platformTemp, "platform-tools"), path.join(target, "platform-tools"));
  await copyDirectory(await firstDirectory(scrcpyTemp, "scrcpy"), path.join(target, "scrcpy"));
  await copyDirectory(await firstDirectory(qilTemp, "qil_"), path.join(target, "qil"));
  await installQilLicenses(path.join(target, "qil"));
  await prepareQilOemTool(projectRoot);

  await prepareWindowsDrivers(projectRoot);
  await preparePayloadTool(projectRoot);
}

async function prepareSharedAssets() {
  const catalogPath = path.join(projectRoot, "desktop/config/supported-models.json");
  const catalog = JSON.parse(await readFile(catalogPath, "utf8"));
  const sourceModels = path.join(referenceRoot, "中兴家族工具箱1.2.8-beta2/bin/res");
  const targetModels = path.join(toolRoot, "programmers");
  for (const model of catalog.models) {
    const directory = model.programmer.split("/")[0];
    await copyDirectory(path.join(sourceModels, directory), path.join(targetModels, directory));
  }
  const androidAssets = path.join(referenceRoot, "中兴家族工具箱1.2.8-beta2/bin/tool/Android");
  const recoveryTarget = path.join(toolRoot, "recovery");
  await mkdir(recoveryTarget, { recursive: true });
  for (const name of ["misc_wipedata.img", "misc_torecovery.img", "misc_tofastbootd.img", "misc_tofastbootd_2.img"]) {
    await cp(path.join(androidAssets, name), path.join(recoveryTarget, name), { force: true });
  }
  await writeFile(path.join(toolRoot, "manifest.json"), `${JSON.stringify({
    generatedAt: new Date().toISOString(),
    platform: requestedPlatform,
    supportedModelCount: catalog.models.length,
    versions: { adb: "platform-tools-latest", scrcpy: "4.1", qil: QIL_VERSION, payload: PAYLOAD_VERSION },
  }, null, 2)}\n`);
}

const temporary = await mkdtemp(path.join(os.tmpdir(), "adh-tools-"));
try {
  await mkdir(toolRoot, { recursive: true });
  await prepareWindows(temporary);
  await prepareSharedAssets();
  console.log(`Prepared ${requestedPlatform} tools in ${toolRoot}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
