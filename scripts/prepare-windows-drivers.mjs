import { Arch } from "builder-util";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { verifyQilOemTool } from "./prepare-qil-tool.mjs";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const OPLUS_INSTALLER = "OPLUS-Driver-3.2.1.exe";
export const OPLUS_SHA256 = "cb88a39dae1111d6283cd7ab8f117315f9654d4d828c52d1c0995463897f11cb";
export async function prepareWindowsDrivers(root = projectRoot) {
  const source = path.join(root, "third_party/oplus-driver-3.2.1", OPLUS_INSTALLER);
  if (createHash("sha256").update(await readFile(source)).digest("hex") !== OPLUS_SHA256) throw new Error("OPLUS 驱动源文件校验失败");
  const driverRoot = path.resolve(root, "tool/drivers/windows");
  await mkdir(driverRoot, { recursive: true });
  // Packaging owns this generated directory. Prevent stale driver payloads.
  for (const entry of await readdir(driverRoot)) {
    const target = path.resolve(driverRoot, entry);
    if (path.dirname(target) !== driverRoot) throw new Error("驱动清理路径超出生成目录");
    await rm(target, { recursive: true, force: true });
  }
  await cp(source, path.join(driverRoot, OPLUS_INSTALLER));
  const destination = path.join(driverRoot, "automatic");
  await mkdir(destination, { recursive: true });
  for (const name of ["install-drivers.ps1", "driver-install-functions.ps1"]) {
    await writeFile(path.join(destination, name), "\uFEFF" + (await readFile(path.join(root, "build", name), "utf8")).replace(/^\uFEFF/, ""));
  }
  await writeFile(path.join(destination, "manifest.json"), JSON.stringify({ version: 2, name: "OPLUS Driver 3.2.1", installer: OPLUS_INSTALLER, sha256: OPLUS_SHA256 }, null, 2));
  if (process.platform === "win32") {
    await promisify(execFile)("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(destination, "install-drivers.ps1"), "-ValidateOnly"], { windowsHide: true, timeout: 30_000 });
  }
  console.log("Prepared OPLUS-only Windows driver package (original signed installer)");
  return { destination, driverRoot };
}
export default async function beforePack(context) {
  if (context.electronPlatformName !== "win32" || context.arch !== Arch.x64) throw new Error("仅支持打包 Windows 11 x64");
  await verifyQilOemTool(context.packager.projectDir);
  await prepareWindowsDrivers(context.packager.projectDir);
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await prepareWindowsDrivers();
