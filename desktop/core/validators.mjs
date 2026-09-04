import { access, stat } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

export function requireSerial(serial) {
  const value = String(serial ?? "").trim();
  if (!value || /[\r\n\0]/.test(value) || value.length > 128) {
    throw new Error("设备序列号无效");
  }
  return value;
}

export function requirePartitionName(partition) {
  const value = String(partition ?? "").trim();
  if (!value) throw new Error("分区名不能为空");
  if (!/^[A-Za-z0-9_.-]+$/.test(value)) throw new Error("分区名包含不支持的字符");
  return value;
}

export function requireNetworkEndpoint(host, port) {
  const normalizedHost = String(host ?? "").trim();
  const normalizedPort = Number(port);
  if (!normalizedHost || /[\s\0]/.test(normalizedHost)) throw new Error("IP 地址或主机名无效");
  if (!Number.isInteger(normalizedPort) || normalizedPort < 1 || normalizedPort > 65535) throw new Error("端口无效");
  return `${normalizedHost}:${normalizedPort}`;
}

export function requireBoundedTimeout(timeoutMs, maximum, label = "操作") {
  const value = timeoutMs === undefined || timeoutMs === null ? maximum : Number(timeoutMs);
  if (!Number.isInteger(value) || value < 1 || value > maximum) throw new Error(`${label}超时必须为 1-${maximum} 毫秒`);
  return value;
}

export async function requireReadableFile(filePath, allowedExtensions = []) {
  const resolved = path.resolve(String(filePath ?? ""));
  await access(resolved, constants.R_OK);
  const info = await stat(resolved);
  if (!info.isFile()) throw new Error("目标不是文件");
  if (allowedExtensions.length > 0) {
    const extension = path.extname(resolved).toLowerCase();
    if (!allowedExtensions.includes(extension)) throw new Error(`不支持的文件格式：${extension || "无扩展名"}`);
  }
  return { path: resolved, size: info.size };
}

export async function requireWritableDirectory(directoryPath) {
  const resolved = path.resolve(String(directoryPath ?? ""));
  await access(resolved, constants.R_OK | constants.W_OK);
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new Error("目标不是目录");
  return resolved;
}

export async function requireReadableDirectory(directoryPath) {
  const resolved = path.resolve(String(directoryPath ?? ""));
  await access(resolved, constants.R_OK);
  const info = await stat(resolved);
  if (!info.isDirectory()) throw new Error("目标不是目录");
  return resolved;
}
