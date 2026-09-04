import { cp, chmod, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import * as tar from "tar";
import { extractZipSafely } from "./safe-extract-zip.mjs";

const execFileAsync = promisify(execFile);

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(scriptDirectory, "..");
const workspaceRoot = path.resolve(projectRoot, "..");
const referenceRoot = path.join(workspaceRoot, "参考文件");
const toolRoot = path.join(projectRoot, "tool");
const qilLicenseRoot = path.join(projectRoot, "third_party", "qil-1.2.4");
const qilLinuxBuildRoot = path.join(projectRoot, "third_party", "qil-linux-x64-v1.2.4");
const requestedPlatform = process.argv.find((argument) => argument.startsWith("--platform="))?.split("=")[1]
  ?? (process.platform === "win32" ? "win32-x64" : "linux-x64");

if (!new Set(["win32-x64", "linux-x64"]).has(requestedPlatform)) {
  throw new Error("仅支持 --platform=win32-x64 或 --platform=linux-x64");
}

async function copyDirectory(source, destination) {
  await mkdir(path.dirname(destination), { recursive: true });
  await cp(source, destination, { recursive: true, force: true });
}

async function copyPortableDocumentation(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = path.join(source, entry.name);
    const destinationPath = path.join(destination, entry.name);
    if (entry.isDirectory()) {
      await copyPortableDocumentation(sourcePath, destinationPath);
      continue;
    }
    if (entry.isFile()) {
      await cp(sourcePath, destinationPath, { force: true });
      continue;
    }
    if (!entry.isSymbolicLink()) continue;
    const link = await readlink(sourcePath);
    const resolved = path.resolve(path.dirname(sourcePath), link);
    try {
      const target = await lstat(resolved);
      if (target.isDirectory()) await copyPortableDocumentation(resolved, destinationPath);
      else if (target.isFile()) await cp(resolved, destinationPath, { force: true });
    } catch (error) {
      if (error?.code !== "ENOENT") throw error;
      // Broken documentation-only links are excluded from the redistributable
      // bundle; required copyright files are asserted by tests below.
    }
  }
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

async function installUbuntuCompatibleQil(target) {
  const build = JSON.parse(await readFile(path.join(qilLinuxBuildRoot, "BUILD.json"), "utf8"));
  if (build.version !== "1.2.4" || build.commit !== "319ded696d0fc934a5eebfcbf40659e4b5ed062d") {
    throw new Error("Ubuntu 兼容 QIL 的源码版本不正确");
  }
  const artifact = path.join(qilLinuxBuildRoot, build.artifact.path);
  const actualHash = await sha256(artifact);
  if (actualHash !== build.artifact.sha256) throw new Error("Ubuntu 兼容 QIL 二进制校验失败");
  await cp(artifact, path.join(target, "qil"), { force: true });
  await cp(path.join(qilLinuxBuildRoot, "BUILD.json"), path.join(target, "BUILD.json"), { force: true });
  await cp(path.join(qilLinuxBuildRoot, "BUILD.md"), path.join(target, "BUILD.md"), { force: true });
}

async function prepareUbuntuRuntime(temp, target) {
  const packages = [
    ["libxml2_2.9.13+dfsg-1ubuntu0.12_amd64.deb", "b3678e6e4b166bc0e4226fb118d489ab51802c772914421397c9dcb2dd0e0d2b"],
    ["libicu70_70.1-2_amd64.deb", "58a154f6307289813da2276f900498ef536ae7c0522d2cf31a3c3c5cf62dfd9a"],
    ["libudev1_249.11-0ubuntu3.22_amd64.deb", "48e47354d8d421b59bc2aac1437bc6b22ba04526963e4a73f9313b0dd518556b"],
  ];
  const runtimeRoot = path.join(referenceRoot, "ubuntu22.04-runtime");
  const extractionRoot = path.join(temp, "ubuntu-runtime");
  await mkdir(extractionRoot, { recursive: true });
  for (const [name, expectedHash] of packages) {
    const packagePath = path.join(runtimeRoot, name);
    const actualHash = await sha256(packagePath);
    if (actualHash !== expectedHash) throw new Error(`Ubuntu 运行库校验失败：${name}`);
    const destination = path.join(extractionRoot, name.replace(/\.deb$/, ""));
    await mkdir(destination, { recursive: true });
    await execFileAsync("dpkg-deb", ["-x", packagePath, destination]);
    const librarySource = path.join(destination, "usr/lib/x86_64-linux-gnu");
    const libraryTarget = path.join(target, "qil/lib");
    await mkdir(libraryTarget, { recursive: true });
    for (const entry of await readdir(librarySource, { withFileTypes: true })) {
      if (/^(libxml2\.so\.2|libicu.*\.so\.70|libudev\.so\.1)/.test(entry.name)) {
        const source = path.join(librarySource, entry.name);
        const realSource = entry.isSymbolicLink() ? path.resolve(librarySource, await readlink(source)) : source;
        await cp(realSource, path.join(libraryTarget, entry.name), { force: true, recursive: entry.isDirectory() });
      }
    }
    const documentation = path.join(destination, "usr/share/doc", name.split("_")[0]);
    const documentationTarget = path.join(toolRoot, "licenses/ubuntu22.04", name.split("_")[0]);
    await rm(documentationTarget, { recursive: true, force: true });
    // Debian documentation frequently contains relative symlinks. Resolve each
    // valid target while the package is extracted and skip only broken optional
    // documentation links so Windows packaging never receives temp paths.
    await copyPortableDocumentation(documentation, documentationTarget);
  }
}

async function prepareLinux(temp) {
  const platformTemp = path.join(temp, "platform");
  const scrcpyTemp = path.join(temp, "scrcpy");
  const qilTemp = path.join(temp, "qil");
  await Promise.all([platformTemp, scrcpyTemp, qilTemp].map((directory) => mkdir(directory, { recursive: true })));
  await extractZipSafely(path.join(referenceRoot, "platform-tools-latest-linux.zip"), platformTemp);
  await tar.x({ file: path.join(referenceRoot, "scrcpy-linux-x86_64-v4.1.tar.gz"), cwd: scrcpyTemp });
  await tar.x({ file: path.join(referenceRoot, "qil_1.2.4_linux_x64.tar.gz"), cwd: qilTemp });
  const target = path.join(toolRoot, "linux-x64");
  await copyDirectory(path.join(platformTemp, "platform-tools"), path.join(target, "platform-tools"));
  await copyDirectory(await firstDirectory(scrcpyTemp, "scrcpy"), path.join(target, "scrcpy"));
  await copyDirectory(await firstDirectory(qilTemp, "qil_"), path.join(target, "qil"));
  await installQilLicenses(path.join(target, "qil"));
  await installUbuntuCompatibleQil(path.join(target, "qil"));
  await prepareUbuntuRuntime(temp, target);
  await Promise.all(["platform-tools/adb", "platform-tools/fastboot", "scrcpy/scrcpy", "qil/qil"].map((relative) => chmod(path.join(target, relative), 0o755)));

  const driverTemp = path.join(temp, "linux-driver");
  await mkdir(driverTemp, { recursive: true });
  await extractZipSafely(path.join(referenceRoot, "qualcomm-userspace-driver_1.00.1.8_linux-anycpu.zip"), driverTemp);
  await copyDirectory(driverTemp, path.join(toolRoot, "drivers/linux"));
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

  const driverTarget = path.join(toolRoot, "drivers/windows");
  await mkdir(driverTarget, { recursive: true });
  for (const name of ["QDLoader HS-USB Driver_64bit_Setup.exe", "qcom_usb_userspace_drivers_x64.exe", "Qualcomm-Driver.zip", "usb_driver_r13-windows.zip"]) {
    await cp(path.join(referenceRoot, name), path.join(driverTarget, name), { force: true });
  }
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
    versions: { adb: "platform-tools-latest", scrcpy: "4.1", qil: "1.2.4" },
  }, null, 2)}\n`);
}

const temporary = await mkdtemp(path.join(os.tmpdir(), "adh-tools-"));
try {
  await mkdir(toolRoot, { recursive: true });
  if (requestedPlatform === "win32-x64") await prepareWindows(temporary);
  else await prepareLinux(temporary);
  await prepareSharedAssets();
  console.log(`Prepared ${requestedPlatform} tools in ${toolRoot}`);
} finally {
  await rm(temporary, { recursive: true, force: true });
}
