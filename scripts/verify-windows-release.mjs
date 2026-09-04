import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { access, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { verifyRendererAsar } from "./verify-renderer-asar.mjs";
import { verifyFixedRecoveryAssets, verifyProgrammerAssets } from "./verify-fixed-assets.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");

export const WINDOWS_REQUIRED_PATHS = [
  "tool/manifest.json",
  "tool/win32-x64/platform-tools/adb.exe",
  "tool/win32-x64/platform-tools/fastboot.exe",
  "tool/win32-x64/qil/qil.exe",
  "tool/win32-x64/qil/LICENSE.txt",
  "tool/win32-x64/qil/LICENSES/libusb-1.0-LGPL-2.1.txt",
  "tool/win32-x64/qil/THIRD_PARTY_NOTICES.md",
  "tool/win32-x64/qil/doc/LGPL-COMPLIANCE.md",
  "tool/win32-x64/scrcpy/scrcpy.exe",
  "tool/programmers/NX809J/devprg/prog_firehose_ddr.elf",
  "tool/recovery/misc_wipedata.img",
  "tool/licenses/ubuntu22.04/libxml2/copyright",
  "tool/licenses/ubuntu22.04/libicu70/copyright",
  "tool/licenses/ubuntu22.04/libudev1/copyright",
];

function sevenZipPath(projectRoot) {
  if (process.platform === "win32") return path.join(projectRoot, "node_modules", "7zip-bin", "win", "x64", "7za.exe");
  if (process.platform === "linux" && process.arch === "x64") return path.join(projectRoot, "node_modules", "7zip-bin", "linux", "x64", "7za");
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
  for (const requiredPath of WINDOWS_REQUIRED_PATHS) {
    if (!archiveList.split("\n").some((line) => line.trimEnd().endsWith(requiredPath))) {
      throw new Error(`Windows 安装包缺少必要文件：${requiredPath}`);
    }
  }

  const unpackedRoot = path.join(projectRoot, "release", "win-unpacked");
  await verifyRendererAsar(path.join(unpackedRoot, "resources", "app.asar"));
  await verifyFixedRecoveryAssets(unpackedRoot);
  await verifyProgrammerAssets(unpackedRoot, path.join(projectRoot, "desktop", "config", "programmer-candidates.json"));

  const digest = await sha256File(artifact);
  await writeFile(`${artifact}.sha256`, `${digest}  ${artifactName}${os.EOL}`, "utf8");
  return { artifact, digest };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = await verifyWindowsRelease();
  process.stdout.write(`Windows NSIS 已验证：${result.artifact}\nSHA-256：${result.digest}\n`);
}
