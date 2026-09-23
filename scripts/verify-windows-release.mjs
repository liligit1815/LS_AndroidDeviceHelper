import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile, writeFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { verifyRendererAsar } from "./verify-renderer-asar.mjs";
import { verifyFixedRecoveryAssets, verifyProgrammerAssets } from "./verify-fixed-assets.mjs";
import { OPLUS_INSTALLER, OPLUS_SHA256 } from "./prepare-windows-drivers.mjs";
import { PAYLOAD_EXE_SHA256 } from "./prepare-payload-tool.mjs";
import { verifyQilOemTool } from "./prepare-qil-tool.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");

export const WINDOWS_REQUIRED_PATHS = [
  "tool/manifest.json",
  "tool/drivers/windows/automatic/install-drivers.ps1",
  "tool/drivers/windows/automatic/driver-install-functions.ps1",
  "tool/drivers/windows/automatic/manifest.json",
  "tool/drivers/windows/OPLUS-Driver-3.2.1.exe",
  "tool/win32-x64/platform-tools/adb.exe",
  "tool/win32-x64/platform-tools/fastboot.exe",
  "tool/win32-x64/qil/qil.exe",
  "tool/win32-x64/qil/LOCAL_BUILD.json",
  "tool/win32-x64/qil/LOCAL_PATCHES/0001-firehose-oem-zte.patch",
  "tool/win32-x64/qil/LOCAL_PATCHES/0002-windows-build.patch",
  "tool/win32-x64/qil/LICENSE.txt",
  "tool/win32-x64/qil/LICENSES/libusb-1.0-LGPL-2.1.txt",
  "tool/win32-x64/qil/THIRD_PARTY_NOTICES.md",
  "tool/win32-x64/qil/doc/LGPL-COMPLIANCE.md",
  "tool/win32-x64/scrcpy/scrcpy.exe",
  "tool/win32-x64/payload-dumper/payload-dumper-go.exe",
  "tool/win32-x64/payload-dumper/LICENSE",
  "tool/programmers/NX809J/devprg/prog_firehose_ddr.elf",
  "tool/recovery/misc_wipedata.img",
];

function sevenZipPath(projectRoot) {
  if (process.platform === "win32") return path.join(projectRoot, "node_modules", "7zip-bin", "win", "x64", "7za.exe");
  throw new Error(`当前主机不支持验证 Windows 安装包：${process.platform}/${process.arch}`);
}

async function runCapture(command, args, cwd) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve(Buffer.concat(stdout).toString("utf8"));
      else reject(new Error(`7-Zip 校验失败（${signal ? `signal ${signal}` : `exit ${code}`}）：${Buffer.concat(stderr).toString("utf8").trim()}`));
    });
  });
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyWindowsRelease({ projectRoot = projectDirectory } = {}) {
  const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const artifactName = `AndroidDrviceHelper-${packageJson.version}-Windows-x64-Setup.exe`;
  const artifact = path.join(projectRoot, "release", artifactName);
  const sevenZip = sevenZipPath(projectRoot);
  await access(artifact);
  await access(sevenZip);

  const archiveList = (await runCapture(sevenZip, ["l", artifact], projectRoot)).replaceAll("\\", "/");
  for (const obsolete of ["qcom_usb_userspace_drivers_x64.exe", "QDLoader HS-USB Driver_64bit_Setup.exe", "Qualcomm-Driver.zip", "usb_driver_r13-windows.zip", "automatic/qcom/", "automatic/google/", "tool/drivers/linux/", "tool/linux-x64/", "tool/licenses/ubuntu22.04/"]) {
    if (archiveList.includes(obsolete)) throw new Error(`Windows 安装包残留旧驱动：${obsolete}`);
  }
  for (const requiredPath of WINDOWS_REQUIRED_PATHS) {
    if (!archiveList.split("\n").some((line) => line.trimEnd().endsWith(requiredPath))) {
      throw new Error(`Windows 安装包缺少必要文件：${requiredPath}`);
    }
  }

  const unpackedRoot = path.join(projectRoot, "release", "win-unpacked");
  await verifyRendererAsar(path.join(unpackedRoot, "resources", "app.asar"));
  const automaticDrivers = path.join(unpackedRoot, "tool/drivers/windows/automatic");
  const driverManifest = JSON.parse(await readFile(path.join(automaticDrivers, "manifest.json"), "utf8"));
  if (driverManifest.version !== 2 || driverManifest.installer !== OPLUS_INSTALLER || driverManifest.sha256 !== OPLUS_SHA256) throw new Error("OPLUS 安装清单不匹配");
  if (await sha256File(path.join(automaticDrivers, "..", OPLUS_INSTALLER)) !== OPLUS_SHA256) throw new Error("OPLUS 原始驱动包校验失败");
  if (await sha256File(path.join(unpackedRoot, "tool/win32-x64/payload-dumper/payload-dumper-go.exe")) !== PAYLOAD_EXE_SHA256) throw new Error("Payload 提取器完整性校验失败");
  for (const file of ["install-drivers.ps1", "driver-install-functions.ps1"]) {
    const expected = (await readFile(path.join(projectRoot, "build", file), "utf8")).replace(/^\uFEFF/, "");
    const actual = (await readFile(path.join(automaticDrivers, file), "utf8")).replace(/^\uFEFF/, "");
    if (actual !== expected) throw new Error(`安装包包含旧的驱动安装脚本：${file}`);
  }
  await verifyFixedRecoveryAssets(unpackedRoot);
  await verifyProgrammerAssets(unpackedRoot, path.join(projectRoot, "desktop", "config", "programmer-candidates.json"));
  const qilBuild = await verifyQilOemTool(projectRoot, path.join(unpackedRoot, "tool"));

  // Verify bytes inside the installer, not only a separate unpacked directory.
  const extracted = await mkdtemp(path.join(os.tmpdir(), "lsadh-installer-verify-"));
  const critical = ["resources/app.asar", "tool/drivers/windows/OPLUS-Driver-3.2.1.exe", "tool/win32-x64/payload-dumper/payload-dumper-go.exe", "tool/win32-x64/qil/qil.exe", "tool/win32-x64/qil/LOCAL_BUILD.json", ...Object.keys(qilBuild.patchFiles).map(file => `tool/win32-x64/qil/LOCAL_PATCHES/${file}`)];
  try {
    await runCapture(sevenZip, ["x", "-y", `-o${extracted}`, artifact, ...critical], projectRoot);
    for (const file of critical) {
      if (await sha256File(path.join(extracted, file)) !== await sha256File(path.join(unpackedRoot, file))) throw new Error(`安装器内容与已验证程序不一致：${file}`);
    }
  } finally {
    await rm(extracted, { recursive: true, force: true });
  }

  const digest = await sha256File(artifact);
  await writeFile(`${artifact}.sha256`, `${digest}  ${artifactName}${os.EOL}`, "utf8");
  return { artifact, digest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = await verifyWindowsRelease();
  process.stdout.write(`Windows NSIS 已验证：${result.artifact}\nSHA-256：${result.digest}\n`);
}
