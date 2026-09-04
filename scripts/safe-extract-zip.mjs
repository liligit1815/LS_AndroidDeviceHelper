import { createWriteStream } from "node:fs";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import yauzl from "yauzl";

const MAX_ENTRY_COUNT = 100_000;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 4 * 1024 * 1024 * 1024;

export function resolveSafeZipEntry(destination, entryName) {
  const name = String(entryName ?? "");
  if (!name || name.includes("\0") || name.includes("\\") || name.startsWith("/") || /^[A-Za-z]:/.test(name)) {
    throw new Error(`ZIP 包含不安全路径：${JSON.stringify(name)}`);
  }
  const isDirectory = name.endsWith("/");
  const segments = name.split("/").filter(Boolean);
  if (segments.length === 0 || segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error(`ZIP 包含不安全路径：${JSON.stringify(name)}`);
  }
  const root = path.resolve(destination);
  const target = path.resolve(root, ...segments);
  const relative = path.relative(root, target);
  if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
    throw new Error(`ZIP 路径越出目标目录：${JSON.stringify(name)}`);
  }
  return { target, isDirectory, collisionKey: relative.replaceAll("\\", "/").toLowerCase() };
}

export function assertRegularZipEntry(entry) {
  const unixMode = (entry.externalFileAttributes >>> 16) & 0xffff;
  const unixType = unixMode & 0o170000;
  if (unixType !== 0 && unixType !== 0o100000 && unixType !== 0o040000) {
    throw new Error(`ZIP 包含不允许的链接或特殊文件：${entry.fileName}`);
  }
}

function openZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true, decodeStrings: true, validateEntrySizes: true }, (error, archive) => {
      if (error) reject(error);
      else resolve(archive);
    });
  });
}

function openEntryStream(archive, entry) {
  return new Promise((resolve, reject) => {
    archive.openReadStream(entry, (error, stream) => {
      if (error) reject(error);
      else resolve(stream);
    });
  });
}

export async function extractZipSafely(zipPath, destination) {
  const root = path.resolve(destination);
  await mkdir(root, { recursive: true });
  const archive = await openZip(zipPath);
  const seen = new Set();
  let entryCount = 0;
  let totalUncompressedBytes = 0;

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      archive.close();
      if (error) reject(error);
      else resolve();
    };

    archive.on("error", finish);
    archive.on("end", () => finish());
    archive.on("entry", (entry) => {
      void (async () => {
        entryCount += 1;
        totalUncompressedBytes += Number(entry.uncompressedSize ?? 0);
        if (entryCount > MAX_ENTRY_COUNT || totalUncompressedBytes > MAX_TOTAL_UNCOMPRESSED_BYTES) {
          throw new Error("ZIP 内容超过工具资产解压上限");
        }
        assertRegularZipEntry(entry);
        const resolved = resolveSafeZipEntry(root, entry.fileName);
        if (seen.has(resolved.collisionKey)) throw new Error(`ZIP 包含重复路径：${entry.fileName}`);
        seen.add(resolved.collisionKey);
        if (resolved.isDirectory) {
          await mkdir(resolved.target, { recursive: true });
        } else {
          await mkdir(path.dirname(resolved.target), { recursive: true });
          const input = await openEntryStream(archive, entry);
          await pipeline(input, createWriteStream(resolved.target, { flags: "wx", mode: 0o600 }));
        }
        if (!settled) archive.readEntry();
      })().catch(finish);
    });
    archive.readEntry();
  });
}
