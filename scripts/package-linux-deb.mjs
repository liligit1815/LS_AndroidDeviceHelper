import { createHash } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import {
  access,
  chmod,
  copyFile,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { verifyRendererAsar } from "./verify-renderer-asar.mjs";
import { verifyFixedRecoveryAssets, verifyProgrammerAssets } from "./verify-fixed-assets.mjs";
import { verifyUbuntu2204Runtime } from "./linux-elf-compat.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(scriptDirectory, "..");

export const LINUX_PACKAGE_NAME = "androiddrvicehelper";
export const LINUX_INSTALL_ROOT = "/opt/AndroidDrviceHelper";
export const LINUX_EXECUTABLE = "/usr/bin/androiddrvicehelper";
export const LINUX_DEPENDENCIES = [
  "libasound2 | libasound2t64",
  "libatspi2.0-0",
  "libgbm1",
  "libgtk-3-0",
  "libnotify4",
  "libnss3",
  "libsecret-1-0",
  "libuuid1",
  "libxss1",
  "libxtst6",
  "xdg-utils",
];

export function buildDebControl({ version, installedSizeKiB }) {
  if (!/^\d+\.\d+\.\d+(?:[-+~][0-9A-Za-z.+~]+)?$/.test(version)) {
    throw new Error(`Debian 软件包版本无效：${version}`);
  }
  if (!Number.isSafeInteger(installedSizeKiB) || installedSizeKiB <= 0) {
    throw new Error("Debian Installed-Size 必须是正整数");
  }
  return [
    `Package: ${LINUX_PACKAGE_NAME}`,
    `Version: ${version}`,
    "Section: utils",
    "Priority: optional",
    "Architecture: amd64",
    "Maintainer: LS AndroidDeviceHelper",
    `Installed-Size: ${installedSizeKiB}`,
    `Depends: ${LINUX_DEPENDENCIES.join(", ")}`,
    "Description: Android ADB, Fastboot, Qualcomm 9008 and scrcpy desktop helper",
    " Windows 11 and Ubuntu desktop utility for Android device maintenance.",
    " This Ubuntu build supports x64 systems starting from Ubuntu 22.04.",
    "",
  ].join("\n");
}

export function buildDesktopEntry() {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=AndroidDrviceHelper",
    "Comment=Android 设备调试助手",
    `Exec=${LINUX_EXECUTABLE} %U`,
    "Icon=androiddrvicehelper",
    "Terminal=false",
    "Categories=Utility;Development;",
    "StartupNotify=true",
    "StartupWMClass=AndroidDrviceHelper",
    "",
  ].join("\n");
}

async function commandExists(command) {
  const pathDirectories = String(process.env.PATH || "").split(path.delimiter).filter(Boolean);
  for (const directory of pathDirectories) {
    try {
      await access(path.join(directory, command), fsConstants.X_OK);
      return true;
    } catch {
      // Continue looking through PATH.
    }
  }
  return false;
}

async function run(command, args) {
  await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: projectDirectory, stdio: "inherit", shell: false });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${command} 执行失败（${signal ? `signal ${signal}` : `exit ${code}`}）`));
    });
  });
}

async function runCapture(command, args) {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: projectDirectory, shell: false });
    const stdout = [];
    const stderr = [];
    child.stdout.on("data", (chunk) => stdout.push(chunk));
    child.stderr.on("data", (chunk) => stderr.push(chunk));
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) resolve(Buffer.concat(stdout).toString("utf8"));
      else reject(new Error(`${command} 校验失败（${signal ? `signal ${signal}` : `exit ${code}`}）：${Buffer.concat(stderr).toString("utf8").trim()}`));
    });
  });
}

async function fileHasExecutableHeader(filePath) {
  const handle = await open(filePath, "r");
  try {
    const header = Buffer.alloc(4);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead >= 4 && header.equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return true;
    return bytesRead >= 2 && header[0] === 0x23 && header[1] === 0x21;
  } finally {
    await handle.close();
  }
}

async function normalizeTreePermissions(root) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      await chmod(entryPath, 0o755);
      await normalizeTreePermissions(entryPath);
      continue;
    }
    if (!entry.isFile()) continue;
    await chmod(entryPath, await fileHasExecutableHeader(entryPath) ? 0o755 : 0o644);
  }
}

async function directorySize(root) {
  let bytes = 0;
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) bytes += await directorySize(entryPath);
    else if (entry.isFile()) bytes += (await lstat(entryPath)).size;
  }
  return bytes;
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  const handle = await open(filePath, "r");
  try {
    for await (const chunk of handle.createReadStream()) hash.update(chunk);
  } finally {
    await handle.close();
  }
  return hash.digest("hex");
}

export async function verifyLinuxDebArtifact(artifactPath, { version, candidatesPath = path.join(projectDirectory, "desktop", "config", "programmer-candidates.json") } = {}) {
  await access(artifactPath, fsConstants.R_OK);
  const fields = await runCapture("dpkg-deb", ["--field", artifactPath]);
  const expectedFields = [
    ["Package", LINUX_PACKAGE_NAME],
    ["Version", version],
    ["Architecture", "amd64"],
  ];
  for (const [field, expected] of expectedFields) {
    if (!expected) continue;
    const match = fields.match(new RegExp(`^${field}:\\s*(.+)$`, "m"));
    if (!match || match[1].trim() !== expected) throw new Error(`.deb ${field} 字段不正确`);
  }
  if (/^Homepage:/m.test(fields)) throw new Error(".deb 不应包含未经确认的 Homepage 字段");

  const contents = await runCapture("dpkg-deb", ["--contents", artifactPath]);
  const requiredPaths = [
    "./opt/AndroidDrviceHelper/androiddrvicehelper",
    "./opt/AndroidDrviceHelper/tool/manifest.json",
    "./opt/AndroidDrviceHelper/tool/linux-x64/platform-tools/adb",
    "./opt/AndroidDrviceHelper/tool/linux-x64/platform-tools/fastboot",
    "./opt/AndroidDrviceHelper/tool/linux-x64/qil/qil",
    "./opt/AndroidDrviceHelper/tool/linux-x64/qil/BUILD.json",
    "./opt/AndroidDrviceHelper/tool/linux-x64/qil/BUILD.md",
    "./opt/AndroidDrviceHelper/tool/linux-x64/qil/LICENSE.txt",
    "./opt/AndroidDrviceHelper/tool/linux-x64/qil/LICENSES/libusb-1.0-LGPL-2.1.txt",
    "./opt/AndroidDrviceHelper/tool/linux-x64/qil/THIRD_PARTY_NOTICES.md",
    "./opt/AndroidDrviceHelper/tool/linux-x64/qil/doc/LGPL-COMPLIANCE.md",
    "./opt/AndroidDrviceHelper/tool/linux-x64/scrcpy/scrcpy",
    "./opt/AndroidDrviceHelper/tool/licenses/ubuntu22.04/libxml2/copyright",
    "./usr/share/applications/androiddrvicehelper.desktop",
    "./usr/share/icons/hicolor/512x512/apps/androiddrvicehelper.png",
  ];
  for (const requiredPath of requiredPaths) {
    if (!contents.split("\n").some((line) => line.includes(` ${requiredPath}`))) {
      throw new Error(`.deb 缺少必要文件：${requiredPath}`);
    }
  }
  if (!contents.split("\n").some((line) => /^-rwsr-xr-x\s/.test(line) && line.endsWith(" ./opt/AndroidDrviceHelper/chrome-sandbox"))) {
    throw new Error(".deb 中 chrome-sandbox 未保留 4755 权限");
  }
  if (!contents.split("\n").some((line) => line.endsWith(" ./usr/bin/androiddrvicehelper -> /opt/AndroidDrviceHelper/androiddrvicehelper"))) {
    throw new Error(".deb 缺少正确的 /usr/bin/androiddrvicehelper 入口");
  }
  const verificationRoot = await mkdtemp(path.join(os.tmpdir(), "androiddrvicehelper-deb-verify-"));
  let runtimeCompatibility;
  try {
    await runCapture("dpkg-deb", ["--extract", artifactPath, verificationRoot]);
    const installedApplicationRoot = path.join(verificationRoot, LINUX_INSTALL_ROOT.slice(1));
    runtimeCompatibility = await verifyUbuntu2204Runtime(installedApplicationRoot);
    await verifyRendererAsar(path.join(installedApplicationRoot, "resources", "app.asar"));
    await verifyFixedRecoveryAssets(installedApplicationRoot);
    await verifyProgrammerAssets(installedApplicationRoot, candidatesPath);
  } finally {
    await rm(verificationRoot, { recursive: true, force: true });
  }
  return { fields, digest: await sha256File(artifactPath), runtimeCompatibility };
}

export async function packageLinuxDeb({ projectRoot = projectDirectory } = {}) {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error(".deb 产物只能在 Linux x64 环境生成");
  }
  if (!await commandExists("dpkg-deb")) throw new Error("系统缺少 dpkg-deb，无法生成 Ubuntu 安装包");

  const packageJson = JSON.parse(await readFile(path.join(projectRoot, "package.json"), "utf8"));
  const sourceRoot = path.join(projectRoot, "release", "linux-unpacked");
  const sourceExecutable = path.join(sourceRoot, "androiddrvicehelper");
  await access(sourceExecutable, fsConstants.X_OK);
  await verifyRendererAsar(path.join(sourceRoot, "resources", "app.asar"));
  await verifyUbuntu2204Runtime(sourceRoot);
  await verifyFixedRecoveryAssets(sourceRoot);
  await verifyProgrammerAssets(sourceRoot, path.join(projectRoot, "desktop", "config", "programmer-candidates.json"));

  const outputDirectory = path.join(projectRoot, "release");
  await mkdir(outputDirectory, { recursive: true });
  // The project may live on NTFS/DrvFs, where chmod cannot represent Debian's
  // required ownership and modes. Assemble under the native Linux temp volume.
  const stagingRoot = await mkdtemp(path.join(os.tmpdir(), "androiddrvicehelper-deb-"));
  const packageRoot = path.join(stagingRoot, "root");
  const applicationRoot = path.join(packageRoot, LINUX_INSTALL_ROOT.slice(1));
  const artifactName = `AndroidDrviceHelper-${packageJson.version}-Ubuntu22.04+-x64.deb`;
  const finalArtifact = path.join(outputDirectory, artifactName);
  const temporaryArtifact = path.join(stagingRoot, artifactName);

  try {
    await mkdir(applicationRoot, { recursive: true });
    await cp(sourceRoot, applicationRoot, { recursive: true, force: true, verbatimSymlinks: true });
    await normalizeTreePermissions(applicationRoot);
    await chmod(path.join(applicationRoot, "chrome-sandbox"), 0o4755);

    const binaryDirectory = path.join(packageRoot, "usr", "bin");
    await mkdir(binaryDirectory, { recursive: true });
    await symlink(`${LINUX_INSTALL_ROOT}/androiddrvicehelper`, path.join(binaryDirectory, "androiddrvicehelper"));

    const applicationsDirectory = path.join(packageRoot, "usr", "share", "applications");
    await mkdir(applicationsDirectory, { recursive: true });
    await writeFile(path.join(applicationsDirectory, "androiddrvicehelper.desktop"), buildDesktopEntry(), { mode: 0o644 });

    const iconDirectory = path.join(packageRoot, "usr", "share", "icons", "hicolor", "512x512", "apps");
    await mkdir(iconDirectory, { recursive: true });
    await copyFile(path.join(projectRoot, "public", "assets", "ls-logo.png"), path.join(iconDirectory, "androiddrvicehelper.png"));
    await chmod(path.join(iconDirectory, "androiddrvicehelper.png"), 0o644);

    const installedSizeKiB = Math.max(1, Math.ceil((await directorySize(packageRoot)) / 1024));
    const controlDirectory = path.join(packageRoot, "DEBIAN");
    await mkdir(controlDirectory, { recursive: true, mode: 0o755 });
    await writeFile(path.join(controlDirectory, "control"), buildDebControl({ version: packageJson.version, installedSizeKiB }), { mode: 0o644 });

    await run("dpkg-deb", ["--root-owner-group", "--build", packageRoot, temporaryArtifact]);
    await rm(finalArtifact, { force: true });
    await copyFile(temporaryArtifact, finalArtifact);

    const { digest } = await verifyLinuxDebArtifact(finalArtifact, { version: packageJson.version, candidatesPath: path.join(projectRoot, "desktop", "config", "programmer-candidates.json") });
    await writeFile(`${finalArtifact}.sha256`, `${digest}  ${artifactName}${os.EOL}`, "utf8");
    return { artifact: finalArtifact, digest, installedSizeKiB };
  } finally {
    await rm(stagingRoot, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const result = await packageLinuxDeb();
  process.stdout.write(`Ubuntu .deb 已生成：${result.artifact}\nSHA-256：${result.digest}\n`);
}
