import { createReadStream } from "node:fs";
import { open, readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const UBUNTU_2204_ELF_BASELINE = Object.freeze({
  glibc: "2.35",
  glibcxx: "3.4.30",
  cxxabi: "1.3.13",
});

const VERSION_PATTERN = /\b(GLIBCXX|GLIBC|CXXABI)_([0-9]+(?:\.[0-9]+){1,2})(?=[^0-9.]|$)/g;
const SKIPPED_RUNTIME_DIRECTORIES = Object.freeze([
  "tool/programmers",
  "tool/recovery",
  "tool/drivers",
  "tool/licenses",
]);

function compareVersions(left, right) {
  const a = String(left).split(".").map(Number);
  const b = String(right).split(".").map(Number);
  const length = Math.max(a.length, b.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (a[index] || 0) - (b[index] || 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return 0;
}

function recordVersion(maximums, family, version) {
  const key = family === "GLIBC" ? "glibc" : family === "GLIBCXX" ? "glibcxx" : "cxxabi";
  if (!maximums[key] || compareVersions(version, maximums[key]) > 0) maximums[key] = version;
}

function scanVersionText(text, maximums) {
  for (const match of String(text).matchAll(VERSION_PATTERN)) recordVersion(maximums, match[1], match[2]);
}

export function inspectElfBuffer(buffer, filePath = "<buffer>") {
  if (!Buffer.isBuffer(buffer) || buffer.length < 20 || !buffer.subarray(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46]))) return null;
  const elfClass = buffer[4];
  const byteOrder = buffer[5];
  const machine = byteOrder === 1 ? buffer.readUInt16LE(18) : byteOrder === 2 ? buffer.readUInt16BE(18) : null;
  const maximums = { glibc: null, glibcxx: null, cxxabi: null };
  scanVersionText(buffer.toString("latin1"), maximums);
  return { path: filePath, elfClass, byteOrder, machine, maximums };
}

async function inspectElfFile(filePath) {
  const handle = await open(filePath, "r");
  let header;
  try {
    header = Buffer.alloc(20);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    header = header.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
  const inspection = inspectElfBuffer(header, filePath);
  if (!inspection) return null;
  let carry = "";
  for await (const chunk of createReadStream(filePath)) {
    const text = carry + chunk.toString("latin1");
    scanVersionText(text, inspection.maximums);
    carry = text.slice(-64);
  }
  scanVersionText(carry, inspection.maximums);
  return inspection;
}

function shouldSkip(relativePath) {
  const normalized = relativePath.split(path.sep).join("/");
  return SKIPPED_RUNTIME_DIRECTORIES.some((directory) => normalized === directory || normalized.startsWith(`${directory}/`));
}

async function collectFiles(root, directory = root, files = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    const relative = path.relative(root, entryPath);
    if (shouldSkip(relative)) continue;
    if (entry.isDirectory()) await collectFiles(root, entryPath, files);
    else if (entry.isFile()) files.push(entryPath);
  }
  return files;
}

export async function verifyUbuntu2204Runtime(root, baseline = UBUNTU_2204_ELF_BASELINE) {
  const runtimeRoot = path.resolve(root);
  const files = await collectFiles(runtimeRoot);
  const elfFiles = [];
  const maximums = { glibc: null, glibcxx: null, cxxabi: null };
  for (const filePath of files) {
    const inspection = await inspectElfFile(filePath);
    if (!inspection) continue;
    const relativePath = path.relative(runtimeRoot, filePath).split(path.sep).join("/");
    if (inspection.elfClass !== 2 || inspection.byteOrder !== 1 || inspection.machine !== 62) {
      throw new Error(`Ubuntu x64 发布包包含非 x86_64 宿主 ELF：${relativePath}`);
    }
    for (const [family, required] of Object.entries(inspection.maximums)) {
      if (required && compareVersions(required, baseline[family]) > 0) {
        throw new Error(`${relativePath} 需要 ${family.toUpperCase()}_${required}，超过 Ubuntu 22.04 上限 ${family.toUpperCase()}_${baseline[family]}`);
      }
      if (required && (!maximums[family] || compareVersions(required, maximums[family]) > 0)) maximums[family] = required;
    }
    elfFiles.push({ ...inspection, path: relativePath });
  }
  if (elfFiles.length === 0) throw new Error(`Ubuntu 运行目录中未找到宿主 ELF：${runtimeRoot}`);
  return { root: runtimeRoot, baseline: { ...baseline }, maximums, elfCount: elfFiles.length, files: elfFiles };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = process.argv[2];
  if (!root) throw new Error("用法：node scripts/linux-elf-compat.mjs <Linux 应用目录>");
  const result = await verifyUbuntu2204Runtime(root);
  process.stdout.write(`Ubuntu 22.04 ELF 兼容性通过：${result.elfCount} 个文件；GLIBC ${result.maximums.glibc || "无"}；GLIBCXX ${result.maximums.glibcxx || "无"}；CXXABI ${result.maximums.cxxabi || "无"}\n`);
}
