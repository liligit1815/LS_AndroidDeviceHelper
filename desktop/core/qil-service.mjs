import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { once } from "node:events";
import os from "node:os";
import path from "node:path";
import { XMLParser, XMLValidator } from "fast-xml-parser";
import { RISK_TEXT } from "../../shared/first-run.js";
import { FIXED_RECOVERY_ASSETS } from "../../shared/fixed-assets.js";
import { runCommand } from "./command-runner.mjs";
import { normalizeProductCode } from "./parsers.mjs";
import { parseAllSuperMetadata, parseSuperGeometry } from "./super-metadata.mjs";
import { requireBoundedTimeout, requireReadableDirectory, requireReadableFile } from "./validators.mjs";

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "", allowBooleanAttributes: true });
const TOOLBOX_DEFAULT_EXCLUSIONS = new Set(["userdata", "last_parti", "mindowsesp", "mindowswin", "mindowsdat"]);

export async function loadSupportedModels(catalogPath) {
  const contents = await readFile(catalogPath, "utf8");
  const parsed = JSON.parse(contents);
  if (!Array.isArray(parsed.models) || parsed.models.length !== 35) {
    throw new Error("9008 支持机型目录必须包含 35 个条目");
  }
  return parsed.models;
}

// This is a protocol compatibility setting from the model catalog, never a
// substitute for matching the device's hardware facts or a client override.
export function qilFirehoseOemArgs(value) {
  if (value == null || value === "") return [];
  if (value === "ZTE") return ["--firehose-oem=ZTE"];
  throw new Error("机型配置包含不支持的 Firehose OEM 参数");
}

export function findSupportedModel(models, code) {
  const normalized = normalizeProductCode(code);
  if (!normalized) return null;
  return models.find((model) => model.code.toUpperCase() === normalized) ?? null;
}

export function normalizeQilMemoryType(value) {
  const normalized = String(value ?? "").trim().toUpperCase();
  if (new Set(["UFS", "EMMC", "NAND", "SPINOR"]).has(normalized)) return normalized;
  const error = new Error(`QIL 不支持的存储类型：${String(value ?? "未提供")}`);
  error.code = "QIL_MEMORY_TYPE_UNSUPPORTED";
  throw error;
}

export function defaultQilLogDirectory({ platform = process.platform, env = process.env } = {}) {
  if (platform === "win32" && String(env?.ProgramData || "").trim()) return path.join(String(env.ProgramData), "QFS", "QIL", "Logs");
  return null;
}

export async function snapshotQilLogNames(logDirectory) {
  if (!logDirectory) return new Set();
  try {
    const entries = await readdir(logDirectory, { withFileTypes: true });
    return new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  } catch (error) {
    if (error?.code === "ENOENT") return new Set();
    throw error;
  }
}

export async function readQilFailureLogs(logDirectory, pid, before = new Set()) {
  const processId = Number(pid);
  if (!logDirectory || !Number.isSafeInteger(processId) || processId <= 0 || !(before instanceof Set)) return "";
  const pidMarker = `_PID_${processId}_`;
  const entries = await readdir(logDirectory, { withFileTypes: true }).catch(() => []);
  const owned = entries.filter(entry => entry.isFile() && !before.has(entry.name)
    && entry.name.startsWith("qil_") && entry.name.includes(pidMarker) && entry.name.toLowerCase().endsWith(".log"));
  const logs = [];
  let remaining = 64 * 1024;
  for (const entry of owned.slice(0, 4)) {
    if (remaining <= 0) break;
    let file;
    try {
      file = await open(path.join(logDirectory, entry.name), "r");
      const { size } = await file.stat();
      const limit = Math.min(size, remaining);
      const headLength = size > limit ? Math.floor(limit / 2) : limit;
      const head = Buffer.alloc(headLength);
      const first = await file.read(head, 0, head.length, 0);
      let text = head.subarray(0, first.bytesRead).toString("utf8");
      if (size > limit) {
        const tail = Buffer.alloc(limit - headLength);
        const last = await file.read(tail, 0, tail.length, size - tail.length);
        text += `\n[中间日志已省略]\n${tail.subarray(0, last.bytesRead).toString("utf8")}`;
      }
      remaining -= limit;
      if (text) logs.push(`${entry.name}\n${text}`);
    } catch {
      // Diagnostics must not replace the original device-operation error.
    } finally {
      await file?.close().catch(() => {});
    }
  }
  return logs.join("\n\n");
}

export async function cleanupQilLogsForPid(logDirectory, pid, before = new Set()) {
  const processId = Number(pid);
  if (!logDirectory || !Number.isSafeInteger(processId) || processId <= 0 || !(before instanceof Set)) {
    return { removed: 0, failed: [], skipped: true };
  }
  let entries;
  try {
    entries = await readdir(logDirectory, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return { removed: 0, failed: [], skipped: false };
    return { removed: 0, failed: [{ name: null, message: error.message }], skipped: false };
  }
  const pidMarker = `_PID_${processId}_`;
  const candidates = entries.filter((entry) => entry.isFile()
    && !before.has(entry.name)
    && entry.name.startsWith("qil_")
    && entry.name.includes(pidMarker)
    && entry.name.toLowerCase().endsWith(".log"));
  const failed = [];
  let removed = 0;
  for (const entry of candidates) {
    try {
      await rm(path.join(logDirectory, entry.name), { force: true });
      removed += 1;
    } catch (error) {
      failed.push({ name: entry.name, message: error.message });
    }
  }
  return { removed, failed, skipped: false };
}

export function matchAdbDeviceToModel(deviceInfo, model) {
  if (!model) return { matched: false, reasons: ["未选择已支持机型"] };
  const expected = model.adbMatch ?? {};
  const reasons = [];
  const actualModel = String(deviceInfo?.model ?? "").toUpperCase();
  const actualCode = String(deviceInfo?.deviceCode ?? "").toUpperCase();
  if (actualModel !== model.code.toUpperCase() && actualCode !== model.code.toUpperCase()) {
    reasons.push(`ADB 型号 ${actualModel || actualCode || "未知"} 与预选机型 ${model.code} 不一致`);
  }
  if (expected.board && !String(deviceInfo?.board ?? "").toUpperCase().includes(expected.board.toUpperCase())) {
    reasons.push(`主板信息与 ${expected.board} 不一致`);
  }
  if (expected.soc && !String(deviceInfo?.soc ?? "").toUpperCase().includes(expected.soc.toUpperCase())) {
    reasons.push(`SoC 信息与 ${expected.soc} 不一致`);
  }
  if (expected.socId && deviceInfo?.socId && String(deviceInfo.socId) !== String(expected.socId)) {
    reasons.push(`SoC ID 与 ${expected.socId} 不一致`);
  }
  return { matched: reasons.length === 0, reasons };
}

export function parseQilDevices(output) {
  const text = String(output).replace(/\x1B\[[0-9;]*m/g, "").trim();
  if (!text) return [];
  const valueOrNull = (value) => {
    const normalized = String(value ?? "").trim();
    return !normalized || /^(?:unknown|none|n\/a|null)$/i.test(normalized) ? null : normalized;
  };
  const portFrom = (...values) => {
    for (const value of values) {
      const match = String(value ?? "").match(/\bCOM\d+\b/i);
      if (match) return match[0];
    }
    return null;
  };
  const topologyFrom = (...values) => {
    for (const value of values) {
      const match = String(value ?? "").match(/(?:^|[^0-9A-Za-z])(\d+-\d+(?:\.\d+)*(?::\d+\.\d+)?)(?=$|[^0-9A-Za-z])/);
      if (match) return match[1];
    }
    return null;
  };
  const normalizeRecord = (device, raw = device) => {
    const description = valueOrNull(device.description ?? device.deviceDescription ?? device.name);
    const handle = valueOrNull(device.handle ?? device.deviceHandle);
    const serialNumber = valueOrNull(device.serialNumber ?? device.serial);
    const adbSerialNumber = valueOrNull(device.adbSerialNumber ?? device.adbSerial);
    const chipId = valueOrNull(device.edlChipId ?? device.chipId ?? device.socVersion ?? device.msmId);
    const location = valueOrNull(device.location ?? device.physicalLocation ?? device.locationPath);
    const explicitId = valueOrNull(device.id);
    const port = valueOrNull(device.port) ?? portFrom(description, location, handle);
    // QIL documents SERIAL NUMBER, ADB Serial Number and Device Description as
    // valid --device identifiers. Preserve the internal handle for diagnostics,
    // but do not prefer it over a documented identifier.
    const id = serialNumber ?? adbSerialNumber ?? description ?? explicitId ?? port ?? handle;
    if (!id) return null;
    return {
      id,
      description,
      handle,
      serialNumber,
      adbSerialNumber,
      chipId,
      vid: valueOrNull(device.vid),
      pid: valueOrNull(device.pid),
      location,
      port,
      usbTopology: valueOrNull(device.usbTopology ?? device.usbPath ?? device.topologyPath) ?? topologyFrom(location, description, port),
      protocol: valueOrNull(device.protocol ?? device.protocolType ?? device.protocols),
      state: device.state ?? "edl",
      raw,
    };
  };
  try {
    const parsed = JSON.parse(text);
    const list = Array.isArray(parsed) ? parsed : parsed.devices;
    if (Array.isArray(list)) {
      return list.map((device) => normalizeRecord(device)).filter(Boolean);
    }
  } catch {
    // Older output is plain text; parse below.
  }

  const labelKeys = new Map([
    ["device description", "description"],
    ["device handle", "handle"],
    ["serial number", "serialNumber"],
    ["adb serial number", "adbSerialNumber"],
    ["vid", "vid"],
    ["pid", "pid"],
    ["edl chip id", "edlChipId"],
    ["location", "location"],
    ["protocols", "protocols"],
  ]);
  const records = [];
  let record = {};
  let rawLines = [];
  const flush = () => {
    const normalized = normalizeRecord(record, rawLines.join("\n"));
    if (normalized && !/qualcomm image loader/i.test(normalized.id)) records.push(normalized);
    record = {};
    rawLines = [];
  };

  for (const sourceLine of text.split(/\r?\n/)) {
    const line = sourceLine.trim();
    if (!line || /waiting for device|enumeration completed|troubleshooting|ensure the device|check if the device|verify usb|check if device drivers/i.test(line)) continue;
    if (/^\[\s*\d+\s*\]/.test(line) || /^-{3,}$/.test(line)) {
      if (rawLines.length > 0) flush();
      continue;
    }
    const label = line.match(/^([A-Za-z ]+?)\s*:\s*(.*)$/);
    if (label) {
      const normalizedLabel = label[1].trim().toLowerCase();
      if (normalizedLabel === "protocol type") {
        const protocolParts = label[2].split(/\s+---\s+/, 2);
        record.protocolType = valueOrNull(protocolParts[0]);
        const discoveredDescription = valueOrNull(protocolParts[1]?.replace(/\s*EDL device found!!!.*$/i, ""));
        if (!record.description && discoveredDescription) record.description = discoveredDescription;
        rawLines.push(line);
        continue;
      }
      const key = labelKeys.get(normalizedLabel);
      if (key) {
        if (key === "description" && rawLines.length > 0 && (record.description || record.serialNumber || record.handle)) flush();
        record[key] = valueOrNull(label[2]);
        rawLines.push(line);
        continue;
      }
    }
    const legacy = line.match(/(?:serial(?: number)?|device\s*id|device|port)\s*[:=]\s*([^\s,]+)/i);
    if (legacy) {
      if (rawLines.length > 0) flush();
      record.id = legacy[1];
      record.port = portFrom(line);
      record.usbTopology = topologyFrom(line);
      rawLines.push(line);
      flush();
    }
  }
  if (rawLines.length > 0) flush();
  return records;
}

export function extractFirehoseFacts(output) {
  const text = String(output);
  const lines = text.replace(/\x1B\[[0-9;]*m/g, "").split(/\r?\n/)
    .map(line => line.replace(/^\s*(?:\[[^\]\r\n]*\]\s*)+/, "").trim());
  const normalized = lines.join("\n");
  const pick = (...patterns) => {
    for (const pattern of patterns) {
      const match = text.match(pattern);
      if (match) return match[1].trim();
    }
    return null;
  };
  const positiveInteger = value => {
    if (!/^(?:0x[0-9a-f]+|\d+)$/i.test(String(value ?? ""))) return null;
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : null;
  };
  const propertyHeader = lines.findIndex(line => /^PROPERTY\s*\|\s*VALUE$/i.test(line));
  const lunHeader = lines.findIndex(line => /^INDEX\s*\|\s*TOTAL BLOCKS\s*\|\s*BLOCK SIZE\s*\|\s*PAGE SIZE$/i.test(line));
  const properties = new Map();
  if (propertyHeader >= 0) {
    for (const line of lines.slice(propertyHeader + 1, lunHeader < 0 ? undefined : lunHeader)) {
      const match = line.match(/^([^|]+)\|\s*([^|]*)$/);
      if (!match) continue;
      const key = match[1].trim().toLowerCase();
      const value = match[2].trim();
      properties.set(key, properties.has(key) && properties.get(key) !== value ? null : value);
    }
  }
  const tableStorage = properties.get("memory type");
  const tableLuns = positiveInteger(properties.get("no. physical partitions"));
  const legacySector = positiveInteger(normalized.match(/^sector\s*size(?:\s*in\s*bytes)?\s*[:=]\s*(\S+)$/im)?.[1]);
  const legacyLuns = positiveInteger(normalized.match(/^(?:(?:No\.\s*)?Physical\s*Partitions|(?:number|num)\s*(?:of\s*)?(?:luns?|physical partitions))\s*[:=]\s*(\S+)$/im)?.[1]);
  // QIL prints the requested Memory Type before contacting the device. Its
  // PROPERTY table contains the returned value; never fall back to that echo.
  const hasHostOptions = /Qualcomm Image Loader|^Target Device:|^Device programmer:|^Starting device discovery|^Retrieving flash information|^Reset After Download:/im.test(normalized);
  const legacyFacts = propertyHeader < 0 && !hasHostOptions && [512, 4096].includes(legacySector) && legacyLuns !== null;
  const legacyStorage = legacyFacts ? normalized.match(/^(?:memory\s*type|storage)\s*[:=]\s*(UFS|eMMC)\s*$/im)?.[1] : null;
  const storage = propertyHeader >= 0 ? tableStorage : legacyStorage;
  const storageType = /^(?:UFS|eMMC)$/i.test(storage ?? "") ? (/^UFS$/i.test(storage) ? "UFS" : "eMMC") : null;
  const numLuns = propertyHeader >= 0 ? tableLuns : legacyFacts ? legacyLuns : null;
  let sectorSize = legacyFacts ? legacySector : null;
  if (lunHeader >= 0) {
    const blockSizes = [];
    let invalid = false;
    for (const line of lines.slice(lunHeader + 1)) {
      if (/^-+$/.test(line)) {
        if (blockSizes.length > 0 || invalid) break;
        continue;
      }
      if (!line && blockSizes.length === 0) continue;
      const row = line.split("|").map(cell => cell.trim());
      if (row.length !== 4 || !/^\d+$/.test(row[0]) || Number(row[0]) !== blockSizes.length) {
        invalid = true;
        break;
      }
      const size = positiveInteger(row[2]);
      if (![512, 4096].includes(size)) invalid = true;
      blockSizes.push(size);
    }
    sectorSize = !invalid && numLuns !== null && blockSizes.length === numLuns
      && blockSizes.every(size => size === blockSizes[0]) ? blockSizes[0] : null;
  }
  return {
    hwid: pick(/\bHWID\s*[:=]\s*([^\s,]+)/i, /hardware id\s*[:=]\s*([^\r\n]+)/i),
    chipId: pick(
      /\b(?:chip|msm)\s*id\s*[:=]\s*([^\s,]+)/i,
      /\bchip\s*id\s*\(\s*(0x[0-9a-f]+)\s*\)/i,
      /\bmsm\s*hw\s*id\s*[:=]\s*([^\s,]+)/i,
    ),
    boardId: pick(/\bboard\s*id\s*[:=]\s*([^\s,]+)/i),
    storageType,
    sectorSize,
    numLuns,
    raw: text,
  };
}

export function isProgrammerRejectedByTarget(error) {
  const text = [error?.message, error?.output, error?.stdout, error?.stderr]
    .filter(Boolean)
    .join("\n");
  return /Specified device programmer file:[\s\S]{0,1024}?is invalid\.[\s\S]{0,1024}?Sahara reset signal was received from the target device/i.test(text)
    || /Device has entered an invalid EDL state due to the download of incorrect images/i.test(text);
}

export function isVendorToolRejectedByTarget(error) {
  return [error?.message, error?.stdout, error?.stderr, error?.output]
    .some(value => /\bERROR:\s*Tool doesn't come from ZTE\./i.test(String(value ?? "")));
}

function readUInt64LE(buffer, offset) {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("GPT 扇区值超过 JavaScript 安全整数范围");
  return Number(value);
}

function decodeUtf16Name(buffer) {
  return buffer.toString("utf16le").replace(/\0+$/g, "").trim();
}

function isZeroGuid(buffer) {
  return buffer.every((value) => value === 0);
}

export function parseGpt(buffer, { lun = 0, sectorSize } = {}) {
  if (!Buffer.isBuffer(buffer)) throw new Error("GPT 数据必须为 Buffer");
  const possibleSectorSizes = sectorSize ? [Number(sectorSize)] : [512, 4096];
  let selectedSectorSize = null;
  for (const candidate of possibleSectorSizes) {
    if (buffer.subarray(candidate, candidate + 8).toString("ascii") === "EFI PART") {
      selectedSectorSize = candidate;
      break;
    }
  }
  if (!selectedSectorSize) throw new Error(`LUN ${lun} 主 GPT 头无效`);
  const headerOffset = selectedSectorSize;
  const entriesLba = readUInt64LE(buffer, headerOffset + 72);
  const entryCount = buffer.readUInt32LE(headerOffset + 80);
  const entrySize = buffer.readUInt32LE(headerOffset + 84);
  if (!entryCount || entryCount > 4096 || entrySize < 128 || entrySize > 4096) throw new Error(`LUN ${lun} GPT 分区项参数异常`);
  const entriesOffset = entriesLba * selectedSectorSize;
  const requiredSize = entriesOffset + entryCount * entrySize;
  if (requiredSize > buffer.length) throw new Error(`LUN ${lun} GPT 数据不完整`);
  const partitions = [];
  for (let index = 0; index < entryCount; index += 1) {
    const offset = entriesOffset + index * entrySize;
    if (isZeroGuid(buffer.subarray(offset, offset + 16))) continue;
    const startSector = readUInt64LE(buffer, offset + 32);
    const endSector = readUInt64LE(buffer, offset + 40);
    if (!Number.isSafeInteger(startSector) || !Number.isSafeInteger(endSector) || endSector < startSector) continue;
    const name = decodeUtf16Name(buffer.subarray(offset + 56, offset + Math.min(entrySize, 128))) || `partition_${index + 1}`;
    partitions.push({
      id: `lun${lun}:${name}`,
      index: index + 1,
      name,
      lun,
      startSector,
      endSector,
      sectors: endSector - startSector + 1,
      sectorSize: selectedSectorSize,
      sizeBytes: (endSector - startSector + 1) * selectedSectorSize,
      typeGuid: buffer.subarray(offset, offset + 16).toString("hex"),
      uniqueGuid: buffer.subarray(offset + 16, offset + 32).toString("hex"),
    });
  }
  return { lun, sectorSize: selectedSectorSize, partitions };
}

export function classifyBackupPartition(partition, allPartitions = []) {
  const name = String(partition?.name || "").trim();
  const normalized = name.toLowerCase();
  if (!name || !Number.isFinite(partition?.sectors) || partition.sectors <= 0) {
    return { category: "unavailable", selected: false, mutable: false, reason: "空分区或分区长度无效" };
  }
  if (partition.unavailableReason || partition.disabled === true) {
    return { category: "unavailable", selected: false, mutable: false, reason: partition.unavailableReason || "逻辑分区已在 super 元数据中禁用" };
  }
  if (/^(rpmb|secure|security|keystore_reserved)$/i.test(normalized) || partition.securityRegion === true) {
    return { category: "unavailable", selected: false, mutable: false, reason: "安全区域不可通过普通 GPT/Firehose 读取" };
  }
  if (partition.reserved === true && !partition.filesystem) {
    return { category: "unavailable", selected: false, mutable: false, reason: "无文件系统的保留分区" };
  }
  const logicalInsideSuper = allPartitions.some((candidate) => candidate.parentSuper === partition.id || candidate.parentSuper === name);
  if (normalized === "super" && logicalInsideSuper) {
    return { category: "excluded", selected: false, mutable: true, reason: "默认备份 super 内逻辑分区，避免重复读取物理容器" };
  }
  if (TOOLBOX_DEFAULT_EXCLUSIONS.has(normalized)) {
    return { category: "excluded", selected: false, mutable: true, reason: "中兴家族工具箱 1.2.8-beta2 默认取消选择" };
  }
  return { category: "included", selected: true, mutable: true, reason: "中兴家族工具箱默认选择" };
}

export function classifyBackupPartitions(partitions) {
  return partitions.map((partition) => ({ ...partition, backup: classifyBackupPartition(partition, partitions) }));
}

export function requireNonOverlappingSuperBackupSelection(partitions) {
  const selected = Array.isArray(partitions) ? partitions : [];
  const physicalContainers = selected.filter((partition) => !partition.logical && /^super(?:_[a-z])?$/i.test(String(partition.name || "")));
  for (const logical of selected.filter((partition) => partition.logical && partition.parentSuper)) {
    const container = physicalContainers.find((partition) => partition.id === logical.parentSuper || partition.name === logical.parentSuper);
    if (!container) continue;
    const error = new Error(`物理分区 ${container.name} 与其内部逻辑分区 ${logical.name} 不能同时备份，请重新选择`);
    error.code = "BACKUP_SUPER_DUPLICATE_SELECTION";
    error.physicalPartitionId = container.id;
    error.logicalPartitionId = logical.id;
    throw error;
  }
  return selected;
}

function escapeXml(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function safePartitionFilename(partition) {
  const safeName = String(partition.name).replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").trim() || `partition_${partition.index}`;
  return `lun${partition.lun}_${safeName}.img`;
}

const BACKUP_JOURNAL_VERSION = 1;
const BACKUP_OWNERSHIP_MARKER = ".lsadh-incomplete-backup.json";
export const BACKUP_JOURNAL_FILENAME = "incomplete-backups.json";

function validBackupTransactionPath(stagingDirectory, finalDirectory) {
  const staging = path.resolve(String(stagingDirectory || ""));
  const final = path.resolve(String(finalDirectory || ""));
  return path.isAbsolute(staging)
    && path.isAbsolute(final)
    && path.basename(staging).startsWith(".lsadh-backup-")
    && /^AndroidDeviceHelper_[A-Za-z0-9_.-]+_\d{8}T\d{6}Z$/.test(path.basename(final))
    && path.dirname(staging) === path.dirname(final);
}

async function pathExists(target) {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

async function readBackupJournal(journalPath) {
  if (!journalPath) return [];
  try {
    const parsed = JSON.parse(await readFile(journalPath, "utf8"));
    if (parsed?.version !== BACKUP_JOURNAL_VERSION || !Array.isArray(parsed.entries)) {
      throw new Error("格式或版本无效");
    }
    return parsed.entries;
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw new Error(`9008 备份恢复清单损坏，已停止自动清理以保护现有文件：${error.message}`, { cause: error });
  }
}

async function writeBackupJournal(journalPath, entries) {
  if (!journalPath) return;
  await mkdir(path.dirname(journalPath), { recursive: true });
  if (entries.length === 0) {
    await rm(journalPath, { force: true });
    return;
  }
  await writeFile(journalPath, `${JSON.stringify({ version: BACKUP_JOURNAL_VERSION, entries }, null, 2)}\n`, { encoding: "utf8", flush: true });
}

async function readOwnedBackupMarker(directory, token, finalDirectory) {
  try {
    const marker = JSON.parse(await readFile(path.join(directory, BACKUP_OWNERSHIP_MARKER), "utf8"));
    const markerFinalDirectory = path.resolve(String(marker?.finalDirectory || ""));
    return marker?.version === BACKUP_JOURNAL_VERSION
      && marker?.token === token
      && markerFinalDirectory === path.resolve(finalDirectory)
      && ["incomplete", "ready"].includes(marker?.state)
      ? marker
      : null;
  } catch {
    return null;
  }
}

export async function registerIncompleteBackup(journalPath, { stagingDirectory, finalDirectory }) {
  if (!journalPath) return null;
  if (!validBackupTransactionPath(stagingDirectory, finalDirectory)) throw new Error("备份恢复清单路径无效");
  const entry = {
    token: randomUUID(),
    stagingDirectory: path.resolve(stagingDirectory),
    finalDirectory: path.resolve(finalDirectory),
  };
  const entries = (await readBackupJournal(journalPath)).filter((candidate) => candidate?.token !== entry.token && candidate?.stagingDirectory !== entry.stagingDirectory);
  // Persist the recovery intent first. If the process stops before the marker
  // lands, startup keeps the directory and reports an ownership mismatch
  // instead of leaving an entirely untracked partial backup.
  await writeBackupJournal(journalPath, [...entries, entry]);
  await writeFile(path.join(entry.stagingDirectory, BACKUP_OWNERSHIP_MARKER), `${JSON.stringify({
    version: BACKUP_JOURNAL_VERSION,
    token: entry.token,
    state: "incomplete",
    finalDirectory: entry.finalDirectory,
  }, null, 2)}\n`, { encoding: "utf8", flush: true });
  return { ...entry, journalPath };
}

export async function markBackupReady(transaction) {
  if (!transaction) return;
  const marker = await readOwnedBackupMarker(transaction.stagingDirectory, transaction.token, transaction.finalDirectory);
  if (!marker || marker.state !== "incomplete") throw new Error("备份所有权标记缺失，禁止提交备份目录");
  await writeFile(path.join(transaction.stagingDirectory, BACKUP_OWNERSHIP_MARKER), `${JSON.stringify({ ...marker, state: "ready" }, null, 2)}\n`, { encoding: "utf8", flush: true });
}

async function forgetBackupTransaction(transaction) {
  if (!transaction?.journalPath) return;
  const entries = (await readBackupJournal(transaction.journalPath)).filter((entry) => entry?.token !== transaction.token);
  await writeBackupJournal(transaction.journalPath, entries);
}

export async function finalizeBackupTransaction(transaction) {
  if (!transaction) return { committed: false, recoveryWarning: null };
  await markBackupReady(transaction);
  await rename(transaction.stagingDirectory, transaction.finalDirectory);
  let recoveryWarning = null;
  try {
    await rm(path.join(transaction.finalDirectory, BACKUP_OWNERSHIP_MARKER), { force: true });
    await forgetBackupTransaction(transaction);
  } catch (error) {
    recoveryWarning = `备份已完成，但恢复清单将在下次启动时整理：${error.message}`;
  }
  return { committed: true, recoveryWarning };
}

export async function discardBackupTransaction(transaction) {
  if (!transaction) return;
  await rm(transaction.stagingDirectory, { recursive: true, force: true });
  await forgetBackupTransaction(transaction);
}

export async function attachBackupCleanupResult(error, cleanup) {
  const failure = error instanceof Error ? error : new Error(String(error));
  try {
    await cleanup();
    failure.backupCleanup = { status: "deleted" };
  } catch (cleanupError) {
    failure.backupCleanup = { status: "deferred" };
    failure.message = `${failure.message}；不完整备份清理失败，将在下次启动时重试：${cleanupError.message}`;
  }
  return failure;
}

export async function cleanupIncompleteBackups(journalPath) {
  const entries = await readBackupJournal(journalPath);
  const remaining = [];
  const result = { cleaned: 0, recovered: 0, stale: 0, skipped: 0 };
  for (const entry of entries) {
    if (!entry?.token || !validBackupTransactionPath(entry.stagingDirectory, entry.finalDirectory)) {
      result.skipped += 1;
      remaining.push(entry);
      continue;
    }
    const stagingMarker = await readOwnedBackupMarker(entry.stagingDirectory, entry.token, entry.finalDirectory);
    if (stagingMarker?.state === "incomplete") {
      await rm(entry.stagingDirectory, { recursive: true, force: true });
      result.cleaned += 1;
      continue;
    }
    if (stagingMarker?.state === "ready") {
      if (await pathExists(entry.finalDirectory)) {
        result.skipped += 1;
        remaining.push(entry);
        continue;
      }
      await rename(entry.stagingDirectory, entry.finalDirectory);
      await rm(path.join(entry.finalDirectory, BACKUP_OWNERSHIP_MARKER), { force: true });
      result.recovered += 1;
      continue;
    }
    const finalMarker = await readOwnedBackupMarker(entry.finalDirectory, entry.token, entry.finalDirectory);
    if (finalMarker?.state === "ready") {
      await rm(path.join(entry.finalDirectory, BACKUP_OWNERSHIP_MARKER), { force: true });
      result.recovered += 1;
      continue;
    }
    if (!(await pathExists(entry.stagingDirectory))) {
      result.stale += 1;
      continue;
    }
    result.skipped += 1;
    remaining.push(entry);
  }
  await writeBackupJournal(journalPath, remaining);
  return result;
}

export function requireUniqueBackupFilenames(partitions) {
  if (!Array.isArray(partitions) || partitions.length === 0) throw new Error("备份文件名检查缺少分区列表");
  const seen = new Map();
  for (const partition of partitions) {
    const filename = safePartitionFilename(partition);
    const previous = seen.get(filename.toLowerCase());
    if (previous) {
      const error = new Error(`备份分区文件名冲突：${previous.name} 与 ${partition.name} 均会生成 ${filename}，已在读取前阻断`);
      error.code = "BACKUP_FILENAME_CONFLICT";
      error.filename = filename;
      throw error;
    }
    seen.set(filename.toLowerCase(), { id: partition.id, name: partition.name, filename });
  }
  return partitions.map((partition) => ({ id: partition.id, name: partition.name, filename: safePartitionFilename(partition) }));
}

export async function inspectAndroidImage(imagePath) {
  const image = await requireReadableFile(imagePath, [".img"]);
  const handle = await open(image.path, "r");
  const header = Buffer.alloc(64);
  try {
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    if (bytesRead < 4) throw new Error("镜像文件头不完整");
  } finally {
    await handle.close();
  }
  const compressed = [
    [Buffer.from([0x1f, 0x8b]), "gzip"],
    [Buffer.from([0x50, 0x4b, 0x03, 0x04]), "zip"],
    [Buffer.from([0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00]), "xz"],
    [Buffer.from([0x28, 0xb5, 0x2f, 0xfd]), "zstd"],
    [Buffer.from("BZh", "ascii"), "bzip2"],
    [Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]), "7z"],
  ].find(([magic]) => header.subarray(0, magic.length).equals(magic));
  if (compressed) throw new Error(`不支持压缩镜像：检测到 ${compressed[1]} 文件头，请先解压为 .img`);
  if (header.readUInt32LE(0) !== 0xed26ff3a) return { path: image.path, fileSize: image.size, expandedSize: image.size, format: "raw" };
  const majorVersion = header.readUInt16LE(4);
  const fileHeaderSize = header.readUInt16LE(8);
  const chunkHeaderSize = header.readUInt16LE(10);
  const blockSize = header.readUInt32LE(12);
  const totalBlocks = header.readUInt32LE(16);
  const totalChunks = header.readUInt32LE(20);
  const expandedSize = blockSize * totalBlocks;
  if (majorVersion !== 1 || fileHeaderSize < 28 || chunkHeaderSize < 12 || blockSize < 512 || blockSize % 4 !== 0 || !totalBlocks || !totalChunks || !Number.isSafeInteger(expandedSize)) {
    throw new Error("Android sparse 镜像头无效");
  }
  return { path: image.path, fileSize: image.size, expandedSize, format: "sparse", blockSize, totalBlocks, totalChunks, fileHeaderSize, chunkHeaderSize };
}

function requireLogicalFlashPartition(partition) {
  if (!partition?.logical || !Array.isArray(partition.extentMappings) || partition.extentMappings.length === 0) {
    throw new Error("dynamic super 逻辑分区缺少有效 extent 映射");
  }
  if (partition.unavailableReason || partition.disabled) {
    throw new Error(`dynamic super 逻辑分区不可写入：${partition.unavailableReason || "分区已禁用"}`);
  }
  return partition;
}

function mapLogicalWriteRange(partition, logicalOffsetBytes, sizeBytes) {
  requireLogicalFlashPartition(partition);
  if (!Number.isSafeInteger(logicalOffsetBytes) || logicalOffsetBytes < 0 || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) {
    throw new Error("逻辑分区写入范围无效");
  }
  const rangeEnd = logicalOffsetBytes + sizeBytes;
  if (!Number.isSafeInteger(rangeEnd) || rangeEnd > partition.sizeBytes) {
    throw new Error("镜像写入范围超过 dynamic super 逻辑分区容量，无法生成有效刷写步骤");
  }
  const slices = [];
  let coveredBytes = 0;
  for (const extent of partition.extentMappings) {
    const extentStart = Number(extent.logicalOffsetBytes);
    const extentSize = Number(extent.sizeBytes);
    const extentEnd = extentStart + extentSize;
    if (!Number.isSafeInteger(extentStart) || extentStart < 0 || !Number.isSafeInteger(extentSize) || extentSize <= 0 || !Number.isSafeInteger(extentEnd)) {
      throw new Error("dynamic super extent 范围无效");
    }
    const overlapStart = Math.max(logicalOffsetBytes, extentStart);
    const overlapEnd = Math.min(rangeEnd, extentEnd);
    if (overlapEnd <= overlapStart) continue;
    const overlapBytes = overlapEnd - overlapStart;
    if (extent.type === "zero") {
      throw new Error("镜像有效数据落入 dynamic super zero extent，已禁止写入");
    }
    if (extent.type !== "linear") throw new Error("dynamic super 包含不支持的 extent 类型");
    const sectorSize = Number(extent.sectorSize);
    const deltaBytes = overlapStart - extentStart;
    if (![512, 4096].includes(sectorSize) || deltaBytes % sectorSize !== 0 || overlapStart % sectorSize !== 0) {
      throw new Error("dynamic super 写入起点未按物理扇区对齐");
    }
    const sectors = Math.ceil(overlapBytes / sectorSize);
    const extentSectorOffset = deltaBytes / sectorSize;
    if (!Number.isSafeInteger(sectors) || sectors <= 0 || extentSectorOffset + sectors > extent.sectors) {
      throw new Error("dynamic super 写入范围超出物理 extent");
    }
    slices.push({
      logicalOffsetBytes: overlapStart,
      sizeBytes: overlapBytes,
      lun: extent.lun,
      startSector: extent.startSector + extentSectorOffset,
      sectors,
      sectorSize,
    });
    coveredBytes += overlapBytes;
  }
  if (coveredBytes !== sizeBytes) throw new Error("dynamic super 逻辑范围存在未映射区域，已禁止写入");
  return slices;
}

export function createLogicalRawFlashPrograms(partition, image) {
  if (image?.format !== "raw") throw new Error("仅 raw 镜像可直接生成逻辑 extent 写入步骤");
  if (!Number.isSafeInteger(image.expandedSize) || image.expandedSize <= 0) throw new Error("镜像长度无效");
  return mapLogicalWriteRange(partition, 0, image.expandedSize).map((slice) => ({
    filename: image.path,
    label: partition.name,
    lun: slice.lun,
    startSector: slice.startSector,
    sectors: slice.sectors,
    sectorSize: slice.sectorSize,
    fileSectorOffset: slice.logicalOffsetBytes / slice.sectorSize,
  }));
}

async function readExact(file, buffer, position, label) {
  let offset = 0;
  while (offset < buffer.length) {
    const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, position + offset);
    if (bytesRead <= 0) throw new Error(`${label}不完整`);
    offset += bytesRead;
  }
}

async function parseSparseWriteRuns(image) {
  if (image?.format !== "sparse") throw new Error("镜像不是 Android sparse 格式");
  const file = await open(image.path, "r");
  const runs = [];
  let fileOffset = image.fileHeaderSize;
  let logicalOffsetBytes = 0;
  let parsedBlocks = 0;
  try {
    for (let index = 0; index < image.totalChunks; index += 1) {
      const header = Buffer.alloc(image.chunkHeaderSize);
      await readExact(file, header, fileOffset, `sparse chunk ${index} 头`);
      const type = header.readUInt16LE(0);
      const blocks = header.readUInt32LE(4);
      const totalSize = header.readUInt32LE(8);
      const outputBytes = blocks * image.blockSize;
      if (!Number.isSafeInteger(outputBytes) || totalSize < image.chunkHeaderSize) throw new Error(`sparse chunk ${index} 长度无效`);
      const dataOffset = fileOffset + image.chunkHeaderSize;
      const dataBytes = totalSize - image.chunkHeaderSize;
      if (type === 0xcac1) {
        if (dataBytes !== outputBytes) throw new Error(`sparse RAW chunk ${index} 数据长度无效`);
        runs.push({ type: "raw", logicalOffsetBytes, sizeBytes: outputBytes, sourceOffset: dataOffset });
      } else if (type === 0xcac2) {
        if (dataBytes !== 4 || outputBytes <= 0) throw new Error(`sparse FILL chunk ${index} 数据长度无效`);
        const fillValue = Buffer.alloc(4);
        await readExact(file, fillValue, dataOffset, `sparse FILL chunk ${index}`);
        runs.push({ type: "fill", logicalOffsetBytes, sizeBytes: outputBytes, fillValue });
      } else if (type === 0xcac3) {
        if (dataBytes !== 0 || outputBytes <= 0) throw new Error(`sparse DONT_CARE chunk ${index} 数据长度无效`);
      } else if (type === 0xcac4) {
        if (dataBytes !== 4 || blocks !== 0) throw new Error(`sparse CRC32 chunk ${index} 数据长度无效`);
      } else {
        throw new Error(`sparse chunk ${index} 类型 0x${type.toString(16)} 不受支持`);
      }
      fileOffset += totalSize;
      if (!Number.isSafeInteger(fileOffset) || fileOffset > image.fileSize) throw new Error(`sparse chunk ${index} 越界`);
      if (type !== 0xcac4) {
        logicalOffsetBytes += outputBytes;
        parsedBlocks += blocks;
      }
    }
    if (parsedBlocks !== image.totalBlocks || logicalOffsetBytes !== image.expandedSize || fileOffset !== image.fileSize) {
      throw new Error("sparse 镜像 chunk 汇总与文件头不一致");
    }
    return runs;
  } finally {
    await file.close();
  }
}

async function copyFileRange(sourcePath, destinationPath, sourceOffset, length) {
  const source = await open(sourcePath, "r");
  const destination = await open(destinationPath, "wx");
  const buffer = Buffer.allocUnsafe(Math.min(1024 * 1024, length));
  let copied = 0;
  try {
    while (copied < length) {
      const requested = Math.min(buffer.length, length - copied);
      const { bytesRead } = await source.read(buffer, 0, requested, sourceOffset + copied);
      if (bytesRead !== requested) throw new Error("读取 sparse RAW 数据时提前到达文件末尾");
      let written = 0;
      while (written < bytesRead) {
        const result = await destination.write(buffer, written, bytesRead - written, copied + written);
        written += result.bytesWritten;
      }
      copied += bytesRead;
    }
  } finally {
    await Promise.all([source.close(), destination.close()]);
  }
}

async function writeFillRange(destinationPath, length, fillValue) {
  const destination = await open(destinationPath, "wx");
  const bufferSize = Math.min(1024 * 1024, length);
  const buffer = Buffer.allocUnsafe(bufferSize);
  for (let offset = 0; offset < buffer.length; offset += fillValue.length) fillValue.copy(buffer, offset);
  let writtenTotal = 0;
  try {
    while (writtenTotal < length) {
      const requested = Math.min(buffer.length, length - writtenTotal);
      let written = 0;
      while (written < requested) {
        const result = await destination.write(buffer, written, requested - written, writtenTotal + written);
        written += result.bytesWritten;
      }
      writtenTotal += requested;
    }
  } finally {
    await destination.close();
  }
}

async function planSparseLogicalFlash(partition, image, stagingDirectory = null) {
  const runs = await parseSparseWriteRuns(image);
  const planned = [];
  for (const run of runs) {
    for (const slice of mapLogicalWriteRange(partition, run.logicalOffsetBytes, run.sizeBytes)) {
      if (slice.sizeBytes % slice.sectorSize !== 0) throw new Error("sparse 有效数据未按目标物理扇区对齐");
      planned.push({ ...slice, run, runOffsetBytes: slice.logicalOffsetBytes - run.logicalOffsetBytes });
    }
  }
  if (planned.length === 0) throw new Error("sparse 镜像无法生成任何有效刷写步骤");
  if (!stagingDirectory) return planned;
  const programs = [];
  for (let index = 0; index < planned.length; index += 1) {
    const item = planned[index];
    const filename = `logical_${String(partition.name).replace(/[^A-Za-z0-9_]/g, "_")}_${String(index).padStart(4, "0")}.img`;
    const destinationPath = path.join(stagingDirectory, filename);
    if (item.run.type === "raw") {
      await copyFileRange(image.path, destinationPath, item.run.sourceOffset + item.runOffsetBytes, item.sizeBytes);
    } else {
      await writeFillRange(destinationPath, item.sizeBytes, item.run.fillValue);
    }
    programs.push({
      filename: destinationPath,
      label: partition.name,
      lun: item.lun,
      startSector: item.startSector,
      sectors: item.sectors,
      sectorSize: item.sectorSize,
      fileSectorOffset: 0,
    });
  }
  return programs;
}

export function createRawprogramXml(partitions, { includeGpt = false, memoryType = "UFS" } = {}) {
  const grouped = new Map();
  for (const partition of partitions) {
    if (!grouped.has(partition.lun)) grouped.set(partition.lun, []);
    grouped.get(partition.lun).push(partition);
  }
  return [...grouped.entries()].sort(([a], [b]) => a - b).map(([lun, entries]) => {
    const sectorSize = entries[0]?.sectorSize || (String(memoryType).toUpperCase() === "UFS" ? 4096 : 512);
    const lines = ['<?xml version="1.0" ?>', "<data>"];
    for (const partition of entries) {
      lines.push(`  <program filename="${escapeXml(safePartitionFilename(partition))}" label="${escapeXml(partition.name)}" physical_partition_number="${lun}" start_sector="${partition.startSector}" num_partition_sectors="${partition.sectors}" SECTOR_SIZE_IN_BYTES="${sectorSize}" sparse="false" />`);
    }
    if (includeGpt) {
      const mainSectors = String(memoryType).toUpperCase() === "UFS" ? 6 : 34;
      const backupSectors = String(memoryType).toUpperCase() === "UFS" ? 5 : 33;
      lines.push(`  <program filename="gpt_main${lun}.bin" label="PrimaryGPT" physical_partition_number="${lun}" start_sector="0" num_partition_sectors="${mainSectors}" SECTOR_SIZE_IN_BYTES="${sectorSize}" />`);
      lines.push(`  <program filename="gpt_backup${lun}.bin" label="BackupGPT" physical_partition_number="${lun}" start_sector="NUM_DISK_SECTORS-${backupSectors}." num_partition_sectors="${backupSectors}" SECTOR_SIZE_IN_BYTES="${sectorSize}" />`);
    }
    lines.push("</data>", "");
    return { lun, filename: `rawprogram${lun}.xml`, contents: lines.join("\n") };
  });
}

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyBackupPayloads(directory, expectedFiles, { verifiedAt = new Date().toISOString() } = {}) {
  const root = path.resolve(String(directory || ""));
  if (!directory || !Array.isArray(expectedFiles) || expectedFiles.length === 0) {
    throw new Error("备份自动校验缺少文件清单");
  }
  const verifiedFiles = [];
  for (const expected of expectedFiles) {
    const filename = String(expected?.filename || "");
    if (!filename || path.basename(filename) !== filename) throw new Error("备份自动校验文件名无效");
    const expectedSize = Number(expected?.size);
    const expectedSha256 = String(expected?.sha256 || "").toLowerCase();
    if (!Number.isSafeInteger(expectedSize) || expectedSize <= 0 || !/^[a-f0-9]{64}$/.test(expectedSha256)) {
      throw new Error(`备份自动校验清单无效：${filename}`);
    }
    const filePath = path.join(root, filename);
    const info = await stat(filePath).catch(() => null);
    if (!info?.isFile() || info.size !== expectedSize) {
      const error = new Error(`备份自动校验失败：${filename} 大小不一致`);
      error.code = "BACKUP_VERIFY_FAILED";
      throw error;
    }
    const actualSha256 = await sha256File(filePath);
    if (actualSha256 !== expectedSha256) {
      const error = new Error(`备份自动校验失败：${filename} SHA-256 不一致`);
      error.code = "BACKUP_VERIFY_FAILED";
      throw error;
    }
    verifiedFiles.push({ filename, size: expectedSize, sha256: actualSha256 });
  }
  return {
    verified: true,
    algorithm: "SHA-256",
    fileCount: verifiedFiles.length,
    verifiedAt,
    files: verifiedFiles,
  };
}

async function writeToStream(stream, chunk) {
  if (!stream.write(chunk)) await once(stream, "drain");
}

async function materializeLogicalImage(partition, stagingDirectory) {
  const filename = safePartitionFilename(partition);
  const destination = path.join(stagingDirectory, filename);
  const stream = createWriteStream(destination, { flags: "wx" });
  const zeroChunk = Buffer.alloc(1024 * 1024);
  try {
    for (const extent of partition.extentMappings) {
      if (extent.type === "zero") {
        let remaining = extent.sizeBytes;
        while (remaining > 0) {
          const size = Math.min(remaining, zeroChunk.length);
          await writeToStream(stream, size === zeroChunk.length ? zeroChunk : zeroChunk.subarray(0, size));
          remaining -= size;
        }
        continue;
      }
      if (!extent.readFilename) throw new Error(`逻辑分区 ${partition.name} 的 extent 缺少读取文件`);
      for await (const chunk of createReadStream(path.join(stagingDirectory, extent.readFilename))) await writeToStream(stream, chunk);
    }
    stream.end();
    await once(stream, "finish");
    for (const extent of partition.extentMappings) {
      if (extent.readFilename) await rm(path.join(stagingDirectory, extent.readFilename), { force: true });
    }
    return filename;
  } catch (error) {
    stream.destroy();
    await rm(destination, { force: true });
    throw error;
  }
}

function createGptReadXml(lun, memoryType, sectorSize, { includeBackup = false } = {}) {
  const ufs = String(memoryType).toUpperCase() === "UFS";
  const mainSectors = ufs ? 6 : 34;
  const backupSectors = ufs ? 5 : 33;
  const lines = ['<?xml version="1.0" ?>', "<data>", `  <program filename="gpt_main${lun}.bin" label="PrimaryGPT" physical_partition_number="${lun}" start_sector="0" num_partition_sectors="${mainSectors}" SECTOR_SIZE_IN_BYTES="${sectorSize}" sparse="false" />`];
  if (includeBackup) lines.push(`  <program filename="gpt_backup${lun}.bin" label="BackupGPT" physical_partition_number="${lun}" start_sector="NUM_DISK_SECTORS-${backupSectors}." num_partition_sectors="${backupSectors}" SECTOR_SIZE_IN_BYTES="${sectorSize}" sparse="false" />`);
  lines.push("</data>", "");
  return lines.join("\n");
}

function createReadProgramXml(programs) {
  const lines = ['<?xml version="1.0" ?>', "<data>"];
  for (const program of programs) {
    const fileOffset = Number.isFinite(program.fileSectorOffset) ? ` file_sector_offset="${program.fileSectorOffset}"` : "";
    lines.push(`  <program filename="${escapeXml(program.filename)}" label="${escapeXml(program.label || program.filename)}" physical_partition_number="${program.lun}" start_sector="${program.startSector}" num_partition_sectors="${program.sectors}" SECTOR_SIZE_IN_BYTES="${program.sectorSize}"${fileOffset} sparse="false" />`);
  }
  lines.push("</data>", "");
  return lines.join("\n");
}

function readProgramFilesByLun(programs) {
  const grouped = new Map();
  for (const program of programs) {
    if (!grouped.has(program.lun)) grouped.set(program.lun, []);
    grouped.get(program.lun).push(program);
  }
  return [...grouped.entries()].sort(([a], [b]) => a - b).map(([lun, entries]) => ({
    lun,
    filename: `rawprogram${lun}.xml`,
    contents: createReadProgramXml(entries),
  }));
}

export function mapLogicalSuperPartitions(superPartition, parsedMetadata, gptPartitions) {
  const physicalByName = new Map(gptPartitions.map((partition) => [partition.name.toLowerCase(), partition]));
  const logicalPartitions = [];
  for (const logical of parsedMetadata.partitions) {
    const extentMappings = [];
    let logicalOffsetBytes = 0;
    let unavailableReason = logical.disabled ? "逻辑分区已在 super 元数据中禁用" : null;
    for (const extent of logical.extents) {
      const sizeBytes = extent.numSectors512 * 512;
      if (extent.targetType === 1) {
        extentMappings.push({ type: "zero", sizeBytes, logicalOffsetBytes });
        logicalOffsetBytes += sizeBytes;
        continue;
      }
      const requestedName = String(extent.blockDeviceName || "").toLowerCase();
      const physical = physicalByName.get(requestedName)
        || (requestedName === "super" ? superPartition : null);
      if (!physical) {
        unavailableReason ||= `super 元数据引用的物理分区 ${extent.blockDeviceName || "未知"} 不在 GPT 中`;
        logicalOffsetBytes += sizeBytes;
        continue;
      }
      const startByte = physical.startSector * physical.sectorSize + extent.targetData512 * 512;
      if (startByte % physical.sectorSize !== 0 || sizeBytes % physical.sectorSize !== 0 || logicalOffsetBytes % physical.sectorSize !== 0) {
        unavailableReason ||= `逻辑 extent 未按物理扇区 ${physical.sectorSize} 字节对齐`;
        logicalOffsetBytes += sizeBytes;
        continue;
      }
      extentMappings.push({
        type: "linear",
        lun: physical.lun,
        physicalPartitionId: physical.id,
        startSector: startByte / physical.sectorSize,
        sectors: sizeBytes / physical.sectorSize,
        sectorSize: physical.sectorSize,
        sizeBytes,
        logicalOffsetBytes,
      });
      logicalOffsetBytes += sizeBytes;
    }
    const firstLinear = extentMappings.find((extent) => extent.type === "linear");
    if (!firstLinear) unavailableReason ||= "逻辑分区不包含可通过 Firehose 读取的 linear extent";
    logicalPartitions.push({
      id: `logical:${logical.name}`,
      index: logical.index,
      name: logical.name,
      lun: firstLinear?.lun ?? superPartition.lun,
      startSector: firstLinear?.startSector ?? superPartition.startSector,
      endSector: null,
      sectors: Math.ceil(logical.sizeBytes / superPartition.sectorSize),
      sectorSize: superPartition.sectorSize,
      sizeBytes: logical.sizeBytes,
      logical: true,
      disabled: logical.disabled,
      parentSuper: superPartition.id,
      metadataSlots: logical.metadataSlots,
      extentMappings,
      unavailableReason,
    });
  }
  return logicalPartitions;
}

function timestampForDirectory(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function normalizeHardwareNumeric(value) {
  const text = String(value ?? "").trim();
  if (!text) return null;
  try {
    if (/^0x[0-9a-f]+$/i.test(text)) return BigInt(text).toString(16).toUpperCase();
    if (/^[0-9]+$/.test(text)) return BigInt(text).toString(16).toUpperCase();
    if (/^[0-9a-f]+$/i.test(text)) return BigInt(`0x${text}`).toString(16).toUpperCase();
  } catch {
    return null;
  }
  return null;
}

function expectedModelChipIds(model) {
  // Android's ro.soc.id and QIL's EDL Chip ID are different namespaces.
  // QIL derives the latter from the USB hardware ID's CID_ field; keep those
  // values in firehoseMatch.edlChipIds, never in this Sahara/Firehose bucket.
  const values = Array.isArray(model.firehoseMatch?.chipIds)
    ? model.firehoseMatch.chipIds
    : model.firehoseMatch?.chipIds == null ? [] : [model.firehoseMatch.chipIds];
  return [...new Set(values.map(normalizeHardwareNumeric).filter(Boolean))];
}

function expectedModelEdlChipIds(model) {
  const values = Array.isArray(model.firehoseMatch?.edlChipIds)
    ? model.firehoseMatch.edlChipIds
    : model.firehoseMatch?.edlChipIds == null ? [] : [model.firehoseMatch.edlChipIds];
  return [...new Set(values.map(normalizeHardwareNumeric).filter(Boolean))];
}

export function verifyEdlDiscoveryIdentity(model, discoveryFacts = {}) {
  const expectedChipIds = expectedModelEdlChipIds(model);
  const actualChipId = normalizeHardwareNumeric(discoveryFacts.chipId ?? discoveryFacts.edlChipId);
  if (!actualChipId) {
    return { status: "unavailable", matched: null, method: null, actualChipId: null, expectedChipIds };
  }
  if (expectedChipIds.length === 0) {
    return { status: "unconfigured", matched: null, method: null, actualChipId, expectedChipIds };
  }
  const matched = expectedChipIds.includes(actualChipId);
  return { status: matched ? "matched" : "mismatch", matched, method: matched ? "edl-chip-id" : null, actualChipId, expectedChipIds };
}

export function verifyFirehoseFacts(model, facts, { discoveryVerification } = {}) {
  const list = (value) => Array.isArray(value) ? value : value == null ? [] : [value];
  const normalizeText = (value) => String(value ?? "").trim().toUpperCase().replace(/[\s:_-]+/g, "");
  const expectedBoardIds = list(model.firehoseMatch?.boardIds).map(normalizeText).filter(Boolean);
  const expectedHwids = list(model.firehoseMatch?.hwids).map(normalizeText).filter(Boolean);
  const expectedChipIds = expectedModelChipIds(model);
  const expectedEdlChipIds = expectedModelEdlChipIds(model);
  const actualBoardId = normalizeText(facts.boardId);
  const actualHwid = normalizeText(facts.hwid);
  const actualChipId = normalizeHardwareNumeric(facts.chipId);

  const hasGoldExpectation = expectedBoardIds.length > 0 || expectedHwids.length > 0;
  const ruleConfigured = hasGoldExpectation || expectedChipIds.length > 0 || expectedEdlChipIds.length > 0;
  const hasGoldFact = Boolean(actualBoardId || actualHwid);
  let hardwareMatch = false;
  let matchMethod = null;

  if (hasGoldExpectation && hasGoldFact) {
    const boardMatch = actualBoardId && expectedBoardIds.includes(actualBoardId);
    const hwidMatch = actualHwid && expectedHwids.includes(actualHwid);
    hardwareMatch = Boolean(boardMatch || hwidMatch);
    matchMethod = boardMatch ? "board-id" : hwidMatch ? "hwid" : null;
  } else if (actualChipId && expectedChipIds.length > 0) {
    hardwareMatch = expectedChipIds.includes(actualChipId);
    matchMethod = hardwareMatch ? "chip-id" : null;
  } else if (discoveryVerification?.status === "matched" && discoveryVerification?.method === "edl-chip-id") {
    // The QIL USB-derived EDL Chip ID is an explicit hardware-level fallback.
    // It can authorize only after this same probe has entered Firehose and the
    // independently returned storage type also matches the selected model.
    hardwareMatch = true;
    matchMethod = "edl-chip-id+firehose-storage";
  }

  const actualStorage = String(facts.storageType ?? "").trim().toUpperCase();
  const expectedStorage = String(model.storage ?? "").trim().toUpperCase();
  const storageMatch = Boolean(actualStorage) && actualStorage === expectedStorage;
  return {
    matched: hardwareMatch && storageMatch,
    ruleConfigured,
    hardwareMatch,
    storageMatch,
    matchMethod,
    reasons: [
      ...(!ruleConfigured
        ? ["预选机型尚未配置经实机确认的 EDL/Firehose 硬件匹配规则"]
        : !hardwareMatch ? ["QIL 返回的 HWID/Chip ID/Board ID 无法与预选机型的显式硬件规则精确匹配"] : []),
      ...(!actualStorage ? ["QIL 未返回可核验的存储类型"] : !storageMatch ? [`存储类型 ${facts.storageType} 与机型配置 ${model.storage} 不一致`] : []),
    ],
  };
}

function normalizePrograms(rawprogram) {
  const root = rawprogram?.data ?? rawprogram?.rawprogram ?? rawprogram;
  const programs = root?.program ?? [];
  return Array.isArray(programs) ? programs : [programs];
}

function isContainedPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function requireContainedPackageFile(directory, relativeName, missingMessage) {
  const candidate = path.resolve(directory, String(relativeName));
  if (!isContainedPath(directory, candidate)) throw new Error(`刷机包包含越界文件路径：${relativeName}`);
  let canonical;
  try {
    canonical = await realpath(candidate);
  } catch {
    throw new Error(missingMessage);
  }
  if (!isContainedPath(directory, canonical)) throw new Error(`刷机包文件指向目录外部：${relativeName}`);
  const info = await stat(canonical);
  if (!info.isFile()) throw new Error(`刷机包目标不是普通文件：${relativeName}`);
  return { path: canonical, info };
}

function requireQfilProgramGeometry(program, xmlName, filename) {
  const label = String(program?.label ?? "").trim();
  if (!label) {
    const error = new Error(`${xmlName} 中 ${filename} 的分区名为空`);
    error.code = "EDL_PACKAGE_PARTITION_NAME_EMPTY";
    throw error;
  }
  const lun = Number(program?.physical_partition_number);
  const sectors = Number(program?.num_partition_sectors);
  const sectorSize = Number(program?.SECTOR_SIZE_IN_BYTES ?? program?.sector_size_in_bytes);
  const startSector = String(program?.start_sector ?? "").trim();
  const startIsAbsolute = /^\d+$/.test(startSector) && Number.isSafeInteger(Number(startSector));
  const diskRelativeMatch = startSector.match(/^NUM_DISK_SECTORS-(\d+)\.?$/i);
  const startIsDiskRelative = Boolean(diskRelativeMatch) && Number.isSafeInteger(Number(diskRelativeMatch[1])) && Number(diskRelativeMatch[1]) > 0;
  const fileOffsetValue = program?.file_sector_offset;
  const fileOffset = fileOffsetValue === undefined || fileOffsetValue === null || fileOffsetValue === ""
    ? null
    : Number(fileOffsetValue);
  const invalid = [];
  if (!Number.isSafeInteger(lun) || lun < 0) invalid.push("LUN");
  if (!startSector || (!startIsAbsolute && !startIsDiskRelative)) invalid.push("起始扇区");
  if (!Number.isSafeInteger(sectors) || sectors <= 0) invalid.push("分区扇区数");
  if (!Number.isSafeInteger(sectorSize) || ![512, 4096].includes(sectorSize)) invalid.push("扇区大小");
  if (Number.isSafeInteger(sectors) && Number.isSafeInteger(sectorSize) && !Number.isSafeInteger(sectors * sectorSize)) invalid.push("分区容量");
  if (fileOffset !== null && (!Number.isSafeInteger(fileOffset) || fileOffset < 0)) invalid.push("文件扇区偏移");
  if (invalid.length > 0) {
    const error = new Error(`${xmlName} 中分区 ${label} 的${invalid.join("、")}无效`);
    error.code = "EDL_PACKAGE_GEOMETRY_INVALID";
    throw error;
  }
  return { label, lun, startSector, sectors, sectorSize, fileOffset };
}

function packageChecksumKey(filename) {
  return String(filename || "").replaceAll("\\", "/").replace(/^\.\/+/, "").toLowerCase();
}

async function inspectPackageSha256Sums(directory, directoryEntries, requiredFilenames) {
  const checksumFilename = directoryEntries.find((name) => String(name).toUpperCase() === "SHA256SUMS") ?? null;
  if (!checksumFilename) return { present: false, filename: null, entryCount: 0, verifiedCount: 0, warnings: [] };
  const warnings = [];
  const checksumFile = await requireContainedPackageFile(directory, checksumFilename, "刷机包 SHA256SUMS 不存在或不可读");
  const listed = new Map();
  const lines = (await readFile(checksumFile.path, "utf8")).split(/\r?\n/);
  let verifiedCount = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) continue;
    const match = line.match(/^([a-f0-9]{64}) (?: |\*)(.+)$/i);
    if (!match || !match[2] || /[\x00-\x1f]/.test(match[2])) {
      warnings.push({
        code: "PACKAGE_CHECKSUM_FORMAT_INVALID",
        filename: checksumFilename,
        line: index + 1,
        message: `SHA256SUMS 第 ${index + 1} 行格式无效，无法完成哈希复核，继续可能使用被修改的刷机包`,
      });
      continue;
    }
    const expectedSha256 = match[1].toLowerCase();
    const filename = match[2];
    const key = packageChecksumKey(filename);
    if (!key || listed.has(key)) {
      warnings.push({
        code: "PACKAGE_CHECKSUM_DUPLICATE",
        filename,
        line: index + 1,
        message: `SHA256SUMS 中 ${filename || "空文件名"} 重复或无效，无法唯一确认刷机包文件`,
      });
      continue;
    }
    listed.set(key, { filename, expectedSha256 });
    try {
      const relativeName = filename.replace(/[\\/]/g, path.sep);
      const target = await requireContainedPackageFile(directory, relativeName, `SHA256SUMS 记录的文件不存在或不可读：${filename}`);
      const actualSha256 = await sha256File(target.path);
      if (actualSha256 !== expectedSha256) {
        warnings.push({
          code: "PACKAGE_CHECKSUM_MISMATCH",
          filename,
          expectedSha256,
          actualSha256,
          message: `${filename} 的实际 SHA-256 与 SHA256SUMS 不一致，文件可能已损坏或被修改，继续可能导致设备变砖`,
        });
      } else {
        verifiedCount += 1;
      }
    } catch (error) {
      warnings.push({
        code: "PACKAGE_CHECKSUM_FILE_UNREADABLE",
        filename,
        expectedSha256,
        message: `${filename} 无法按 SHA256SUMS 完成复核：${error.message}`,
      });
    }
  }
  const required = new Map(requiredFilenames.map((filename) => [packageChecksumKey(filename), filename]));
  for (const [key, filename] of required.entries()) {
    if (listed.has(key)) continue;
    warnings.push({
      code: "PACKAGE_CHECKSUM_ENTRY_MISSING",
      filename,
      message: `SHA256SUMS 未覆盖刷写所需文件 ${filename}，继续可能使用未经校验的数据或扇区映射`,
    });
  }
  return { present: true, filename: checksumFilename, entryCount: listed.size, verifiedCount, warnings };
}

export async function inspectQfilPackage(buildPath) {
  const directory = await realpath(await requireReadableDirectory(buildPath));
  const entries = await readdir(directory);
  let productCode = null;
  let productCodeSource = null;
  let trustedBackupManifest = false;
  if (entries.includes("manifest.json")) {
    try {
      const manifestFile = await requireContainedPackageFile(directory, "manifest.json", "刷机包 manifest.json 不存在或不可读");
      const manifest = JSON.parse(await readFile(manifestFile.path, "utf8"));
      if (manifest?.format === "LS_AndroidDeviceHelper-QFIL-Directory-Backup") {
        trustedBackupManifest = true;
        productCode = normalizeProductCode(manifest?.model?.code);
        productCodeSource = productCode ? "manifest.json:model.code" : null;
      }
    } catch {
      // An invalid manifest is not a trusted product-code source. XML validation below still runs.
    }
  }
  const rawprogramFiles = entries.filter((name) => /^rawprogram\d*\.xml$/i.test(name)).sort();
  const patchFiles = entries.filter((name) => /^patch\d*\.xml$/i.test(name)).sort();
  if (rawprogramFiles.length === 0) throw new Error("刷机包中未找到 rawprogramN.xml");
  const steps = [];
  const warnings = [];

  for (const xmlName of patchFiles) {
    const xmlFile = await requireContainedPackageFile(directory, xmlName, `刷机包 XML 不存在或不可读：${xmlName}`);
    try {
      const xmlContents = await readFile(xmlFile.path, "utf8");
      const validation = XMLValidator.validate(xmlContents);
      if (validation !== true) {
        const location = validation.err?.line ? `（第 ${validation.err.line} 行${validation.err.col ? `，第 ${validation.err.col} 列` : ""}）` : "";
        throw new Error(`${validation.err?.msg || "XML 结构无效"}${location}`);
      }
      parser.parse(xmlContents);
    } catch (error) {
      throw new Error(`${xmlName} XML 语法无法解析：${error.message}`);
    }
  }

  for (const xmlName of rawprogramFiles) {
    const xmlFile = await requireContainedPackageFile(directory, xmlName, `刷机包 XML 不存在或不可读：${xmlName}`);
    const xmlPath = xmlFile.path;
    let parsed;
    try {
      const xmlContents = await readFile(xmlPath, "utf8");
      const validation = XMLValidator.validate(xmlContents);
      if (validation !== true) {
        const location = validation.err?.line ? `（第 ${validation.err.line} 行${validation.err.col ? `，第 ${validation.err.col} 列` : ""}）` : "";
        throw new Error(`${validation.err?.msg || "XML 结构无效"}${location}`);
      }
      parsed = parser.parse(xmlContents);
    } catch (error) {
      throw new Error(`${xmlName} XML 语法无法解析：${error.message}`);
    }
    for (const program of normalizePrograms(parsed)) {
      const filename = String(program?.filename ?? "").trim();
      if (!filename) continue;
      const geometry = requireQfilProgramGeometry(program, xmlName, filename);
      const imageFile = await requireContainedPackageFile(directory, filename, `刷机包镜像不存在：${filename}`);
      const imagePath = imageFile.path;
      const imageInfo = imageFile.info;
      const androidImage = path.extname(filename).toLowerCase() === ".img"
        ? await inspectAndroidImage(imagePath)
        : null;
      const validatedImageSize = androidImage?.expandedSize ?? imageInfo.size;
      const declaredSha256 = String(program.SHA256 ?? program.sha256 ?? program.file_sha256 ?? "").trim();
      if (declaredSha256) {
        if (!/^[a-f0-9]{64}$/i.test(declaredSha256)) {
          warnings.push({
            code: "IMAGE_HASH_INVALID",
            xml: xmlName,
            filename,
            expectedSha256: declaredSha256,
            actualSha256: null,
            message: `${filename} 的 XML SHA-256 格式无效，继续刷写可能使用未经校验的镜像`,
          });
        } else {
          const actualSha256 = await sha256File(imagePath);
          if (actualSha256.toLowerCase() !== declaredSha256.toLowerCase()) warnings.push({
            code: "IMAGE_HASH_MISMATCH",
            xml: xmlName,
            filename,
            expectedSha256: declaredSha256.toLowerCase(),
            actualSha256,
            message: `${filename} 的实际 SHA-256 与 XML 记录不一致，镜像可能已损坏或被修改，继续可能导致设备变砖`,
          });
        }
      }
      const { sectorSize, sectors } = geometry;
      const capacity = sectorSize > 0 && sectors > 0 ? sectorSize * sectors : null;
      if (capacity && validatedImageSize > capacity) warnings.push({
        code: "IMAGE_EXCEEDS_PARTITION",
        xml: xmlName,
        filename,
        imageSize: validatedImageSize,
        fileSize: imageInfo.size,
        imageFormat: androidImage?.format ?? null,
        capacity,
        message: `${filename} 展开后大小 ${validatedImageSize} 超过 XML 定义容量 ${capacity}，继续可能导致设备变砖`,
      });
      steps.push({
        xml: xmlName,
        filename,
        label: geometry.label,
        lun: geometry.lun,
        startSector: geometry.startSector,
        sectors: sectors || null,
        sectorSize: sectorSize || null,
        fileSectorOffset: geometry.fileOffset,
        imageSize: imageInfo.size,
        expandedSize: validatedImageSize,
        imageFormat: androidImage?.format ?? null,
      });
    }
  }
  if (steps.length === 0) throw new Error("无法生成任何有效刷写步骤");
  const requiredChecksums = [...new Set([
    ...steps.map((step) => step.filename),
    ...rawprogramFiles,
    ...patchFiles,
    ...(trustedBackupManifest ? ["manifest.json"] : []),
  ])];
  const checksum = await inspectPackageSha256Sums(directory, entries, requiredChecksums);
  warnings.push(...checksum.warnings);
  if (trustedBackupManifest && !checksum.present) warnings.push({
    code: "PACKAGE_CHECKSUM_FILE_MISSING",
    filename: "SHA256SUMS",
    message: "本工具备份包缺少 SHA256SUMS，无法复核镜像、GPT、产品清单及扇区映射，继续可能导致设备变砖",
  });
  return { directory, rawprogramFiles, patchFiles, steps, warnings, productCode, productCodeSource, checksum };
}

export function createFirehoseEraseXml(partitions) {
  if (!Array.isArray(partitions) || partitions.length === 0) throw new Error("没有可擦除的 GPT 分区");
  const lines = ['<?xml version="1.0" ?>', "<data>"];
  for (const partition of partitions) {
    const lun = Number(partition?.lun);
    const startSector = Number(partition?.startSector);
    const sectors = Number(partition?.sectors);
    const sectorSize = Number(partition?.sectorSize);
    if (![lun, startSector, sectors, sectorSize].every(Number.isSafeInteger) || lun < 0 || startSector < 0 || sectors <= 0 || ![512, 4096].includes(sectorSize)) {
      throw new Error(`分区 ${partition?.name || "未知"} 缺少可信 GPT 擦除范围`);
    }
    lines.push(`  <erase label="${escapeXml(partition.name)}" physical_partition_number="${lun}" start_sector="${startSector}" num_partition_sectors="${sectors}" SECTOR_SIZE_IN_BYTES="${sectorSize}" />`);
  }
  lines.push("</data>", "");
  return lines.join("\n");
}

export class QilService {
  constructor({ executable, toolRoot, catalogPath, programmerCandidatesPath = null, coordinator, runner = runCommand, backupVerifier = verifyBackupPayloads, backupJournalPath = null, logDirectory = defaultQilLogDirectory() } = {}) {
    if (!executable || !toolRoot || !catalogPath || !coordinator) throw new Error("QIL 服务初始化参数不完整");
    this.executable = executable;
    this.toolRoot = path.resolve(toolRoot);
    this.catalogPath = path.resolve(catalogPath);
    this.programmerCandidatesPath = path.resolve(programmerCandidatesPath || path.join(path.dirname(this.catalogPath), "programmer-candidates.json"));
    this.coordinator = coordinator;
    this.runner = runner;
    this.logDirectory = logDirectory ? path.resolve(logDirectory) : null;
    this.backupVerifier = backupVerifier;
    this.backupJournalPath = backupJournalPath ? path.resolve(backupJournalPath) : null;
    this.backupRecovery = null;
    this.models = null;
    this.programmerCandidates = null;
    this.verificationTokens = new Map();
    this.partitionScans = new Map();
  }

  recoverIncompleteBackups() {
    if (!this.backupRecovery) {
      this.backupRecovery = this.backupJournalPath
        ? cleanupIncompleteBackups(this.backupJournalPath)
        : Promise.resolve({ cleaned: 0, recovered: 0, stale: 0, skipped: 0 });
    }
    return this.backupRecovery;
  }

  getBackupRecoveryStatus() {
    return this.recoverIncompleteBackups();
  }

  async getModels() {
    await this.recoverIncompleteBackups();
    if (!this.models) this.models = await loadSupportedModels(this.catalogPath);
    return this.models.map((model) => ({ ...model }));
  }

  async verifyBuiltInProgrammer(model, programmerPath) {
    if (!this.programmerCandidates) {
      const parsed = JSON.parse(await readFile(this.programmerCandidatesPath, "utf8"));
      if (!Array.isArray(parsed?.models) || parsed.models.length !== 35) throw new Error("内置 Programmer 完整性清单必须包含 35 个机型");
      this.programmerCandidates = parsed.models;
    }
    const candidate = this.programmerCandidates.find((entry) => normalizeProductCode(entry?.code) === normalizeProductCode(model?.code));
    const normalizeRelative = (value) => String(value || "").replaceAll("\\", "/");
    const files = candidate?.artifact?.files;
    if (!candidate || candidate.legacyVerified !== true || normalizeRelative(candidate.programmer) !== normalizeRelative(model.programmer) || !Array.isArray(files) || files.length === 0) {
      const error = new Error(`机型 ${model.code} 缺少可信的内置 Programmer 完整性清单`);
      error.code = "BUILTIN_PROGRAMMER_INTEGRITY_FAILED";
      throw error;
    }
    const programmerRoot = await realpath(path.join(this.toolRoot, "programmers"));
    const canonicalProgrammer = await realpath(programmerPath).catch(() => null);
    if (!canonicalProgrammer || !isContainedPath(programmerRoot, canonicalProgrammer)) {
      const error = new Error(`机型 ${model.code} 的内置 Programmer 路径已越界或不存在`);
      error.code = "BUILTIN_PROGRAMMER_INTEGRITY_FAILED";
      throw error;
    }
    const artifactRoot = path.dirname(canonicalProgrammer);
    if (String(candidate.artifact.primaryFilename || "") !== path.basename(canonicalProgrammer)) {
      const error = new Error(`机型 ${model.code} 的内置 Programmer 主文件与清单不一致`);
      error.code = "BUILTIN_PROGRAMMER_INTEGRITY_FAILED";
      throw error;
    }
    for (const expected of files) {
      const filename = String(expected?.filename || "");
      if (!filename || path.basename(filename) !== filename || !Number.isSafeInteger(Number(expected?.size)) || !/^[a-f0-9]{64}$/i.test(String(expected?.sha256 || ""))) {
        const error = new Error(`机型 ${model.code} 的 Programmer 完整性清单格式无效`);
        error.code = "BUILTIN_PROGRAMMER_INTEGRITY_FAILED";
        throw error;
      }
      const filePath = path.resolve(artifactRoot, filename);
      const canonicalFile = await realpath(filePath).catch(() => null);
      if (!canonicalFile || !isContainedPath(artifactRoot, canonicalFile) || !isContainedPath(programmerRoot, canonicalFile)) {
        const error = new Error(`内置 Programmer 文件 ${filename} 已缺失或指向目录外部`);
        error.code = "BUILTIN_PROGRAMMER_INTEGRITY_FAILED";
        throw error;
      }
      const info = await stat(canonicalFile);
      const actualSha256 = info.isFile() ? await sha256File(canonicalFile) : null;
      if (!info.isFile() || info.size !== Number(expected.size) || actualSha256 !== String(expected.sha256).toLowerCase()) {
        const error = new Error(`内置 Programmer 文件 ${filename} 完整性校验失败，禁止执行 Sahara 握手`);
        error.code = "BUILTIN_PROGRAMMER_INTEGRITY_FAILED";
        throw error;
      }
    }
    return canonicalProgrammer;
  }

  async verifyFixedRecoveryAsset(filename) {
    const expected = FIXED_RECOVERY_ASSETS[filename];
    if (!expected) throw new Error(`未登记的 Recovery 固定资产：${filename}`);
    const recoveryRoot = await realpath(path.join(this.toolRoot, "recovery"));
    const canonicalFile = await realpath(path.join(recoveryRoot, filename)).catch(() => null);
    if (!canonicalFile || !isContainedPath(recoveryRoot, canonicalFile)) {
      const error = new Error(`固定 Recovery 资产 ${filename} 已缺失或指向目录外部`);
      error.code = "RECOVERY_ASSET_INTEGRITY_FAILED";
      throw error;
    }
    const info = await stat(canonicalFile);
    const actualSha256 = info.isFile() ? await sha256File(canonicalFile) : null;
    if (!info.isFile() || info.size !== expected.size || actualSha256 !== expected.sha256) {
      const error = new Error(`固定 Recovery 资产 ${filename} 完整性校验失败，已禁止写入 misc`);
      error.code = "RECOVERY_ASSET_INTEGRITY_FAILED";
      throw error;
    }
    return { path: canonicalFile, size: info.size, sha256: actualSha256 };
  }

  async execute(args, options = {}) {
    const runtimeDirectory = await mkdtemp(path.join(os.tmpdir(), "lsadh-qil-run-"));
    const runtimeEnv = {
      ...options.env,
      TMPDIR: runtimeDirectory,
      TMP: runtimeDirectory,
      TEMP: runtimeDirectory,
    };
    const existingLogs = await snapshotQilLogNames(this.logDirectory);
    let qilPid = null;
    let result;
    let operationError = null;
    try {
      result = await this.runner(this.executable, args, {
        ...options,
        cwd: runtimeDirectory,
        env: runtimeEnv,
        onSpawn: (pid) => { qilPid = pid; },
      });
    } catch (error) {
      operationError = error;
    } finally {
      await rm(runtimeDirectory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    }
    if (operationError) {
      const diagnostic = await readQilFailureLogs(this.logDirectory, qilPid, existingLogs);
      if (diagnostic) operationError.output = [operationError.output, `QIL 诊断日志（节选）：\n${diagnostic}`].filter(Boolean).join("\n\n");
    }
    const logCleanup = await cleanupQilLogsForPid(this.logDirectory, qilPid, existingLogs);
    if (operationError) {
      operationError.qilLogCleanup = logCleanup;
      throw operationError;
    }
    return { ...result, qilLogCleanup: logCleanup };
  }

  async readPrograms({ deviceId, memoryType, programmerPath, firehoseOem, programs, buildDirectory, outputDirectory, timeoutMs }) {
    if (!Array.isArray(programs) || programs.length === 0) return [];
    const xmlFiles = readProgramFilesByLun(programs);
    for (const xml of xmlFiles) await writeFile(path.join(buildDirectory, xml.filename), xml.contents, "utf8");
    await this.execute([
      "--read-images",
      `--device=${String(deviceId)}`,
      `--build=${buildDirectory}`,
      `--memory-type=${normalizeQilMemoryType(memoryType)}`,
      `--read-image-path=${outputDirectory}`,
      `--device-programmer=${programmerPath}`,
      ...qilFirehoseOemArgs(firehoseOem),
      `--raw-program=${xmlFiles.map((xml) => xml.filename).join(";")}`,
      "--skip-sahara",
      "--reset=false",
    ], { timeoutMs });
    return xmlFiles;
  }

  async listDevices(options = {}) {
    const timeoutMs = requireBoundedTimeout(options.timeoutMs, 60_000, "9008 设备发现");
    const result = await this.execute(["--devices"], { timeoutMs });
    return parseQilDevices(`${result.stdout ?? ""}\n${result.stderr ?? ""}`);
  }

  async resolveProgrammer(model, override) {
    if (override?.path) {
      if (override.acknowledged !== true || override.phrase !== RISK_TEXT) {
        const error = new Error("第三方 Programmer 必须勾选风险声明并逐字输入确认文本");
        error.code = "EDL_THIRD_PARTY_PROGRAMMER_CONFIRMATION_REQUIRED";
        throw error;
      }
      const file = await requireReadableFile(override.path, [".mbn", ".elf"]);
      return { path: file.path, source: "third-party", verified: false };
    }
    const resolved = path.resolve(this.toolRoot, "programmers", model.programmer);
    const relative = path.relative(path.resolve(this.toolRoot, "programmers"), resolved);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Programmer 路径越界");
    await requireReadableFile(resolved, model.programmer.endsWith(".xml") ? [".xml"] : []);
    const verifiedPath = await this.verifyBuiltInProgrammer(model, resolved);
    return { path: verifiedPath, source: "built-in", verified: true };
  }

  async probe({ deviceId, modelCode, programmerOverride, discoveryFacts }) {
    const models = await this.getModels();
    const model = findSupportedModel(models, modelCode);
    if (!model) throw new Error("所选机型不在 V1 的 35 个 9008 支持目录中");
    const discoveryVerification = verifyEdlDiscoveryIdentity(model, discoveryFacts);
    if (discoveryVerification.status === "mismatch") {
      const error = new Error(`QIL 枚举返回的 EDL Chip ID 与预选机型 ${model.code} 不匹配。已在 Sahara 前终止任务，禁止任何读写，请手动长按电源键重启。`);
      error.code = "EDL_DISCOVERY_HARDWARE_MISMATCH";
      error.modelCode = model.code;
      error.facts = { edlChipId: discoveryFacts?.edlChipId ?? discoveryFacts?.chipId ?? null };
      throw error;
    }
    const programmer = await this.resolveProgrammer(model, programmerOverride);
    const args = [
      "--get-flash-info",
      `--device=${String(deviceId)}`,
      `--memory-type=${normalizeQilMemoryType(model.storage)}`,
      `--device-programmer=${programmer.path}`,
      ...qilFirehoseOemArgs(model.firehoseOem),
      "--reset=false",
      "--verbose",
    ];
    let result;
    try {
      result = await this.execute(args, { timeoutMs: 120_000 });
    } catch (error) {
      if (isVendorToolRejectedByTarget(error)) {
        error.code = "EDL_VENDOR_TOOL_REJECTED";
        error.message = "设备在 Firehose 阶段拒绝当前工具，未完成硬件校验，也未开放分区读写。需要使用支持该机型厂商校验的通信方案。设备返回：ERROR: Tool doesn't come from ZTE.";
        error.sessionEnded = true;
        error.modelCode = model.code;
        error.facts = { edlChipId: discoveryFacts?.edlChipId ?? discoveryFacts?.chipId ?? null };
      } else if (isProgrammerRejectedByTarget(error)) {
        const originalMessage = String(error.message || "QIL 未提供详细原因").trim();
        error.code = "EDL_PROGRAMMER_REJECTED_BY_TARGET";
        error.message = `Programmer 与目标硬件不兼容或文件无效，目标设备已在 Sahara 阶段拒绝并复位协议。QIL 1.2.4 无法在此状态下继续进入 Firehose；本次任务已结束，禁止任何读写，请手动长按电源键重启。原始错误：${originalMessage}`;
        error.sessionEnded = true;
        error.modelCode = model.code;
        error.facts = { edlChipId: discoveryFacts?.edlChipId ?? discoveryFacts?.chipId ?? null };
      } else if (error.code === "COMMAND_TIMEOUT" || error.timedOut) {
        error.code = "EDL_PROBE_TIMEOUT";
        error.message = "9008 通信校验超时（120 秒），未完成 Sahara / Firehose 握手及硬件核对。设备端口已识别，但尚未取得读写授权。请查看任务详情中的诊断日志；重新尝试前请让手机退出并重新进入 9008。";
        error.sessionEnded = true;
        error.modelCode = model.code;
      }
      throw error;
    }
    const output = `${result.stdout}\n${result.stderr}`;
    const facts = {
      ...extractFirehoseFacts(output),
      // QIL --devices obtains this value from the USB hardware identity before
      // Sahara. Keep it separate from any MSM/HWID printed by the Firehose run:
      // it is collection evidence, not an implicit authorization rule.
      edlChipId: discoveryFacts?.edlChipId ?? discoveryFacts?.chipId ?? null,
    };
    const verification = verifyFirehoseFacts(model, facts, { discoveryVerification });
    if (!verification.matched) {
      const message = verification.ruleConfigured
        ? `${verification.reasons.join("；")}。已禁止任何读写，请手动长按电源键重启。`
        : `9008 通信已完成，但 ${model.code} 的硬件匹配规则尚待确认，暂未开放分区读写。${verification.reasons.join("；")}。设备返回信息已保存在任务详情中。`;
      const error = new Error(message);
      error.code = verification.ruleConfigured ? "FIREHOSE_HARDWARE_MISMATCH" : "FIREHOSE_HARDWARE_RULE_MISSING";
      error.modelCode = model.code;
      error.facts = facts;
      error.stdout = result.stdout ?? "";
      error.stderr = result.stderr ?? "";
      throw error;
    }
    if (!Number.isInteger(facts.numLuns) || facts.numLuns < 1 || facts.numLuns > 32 || ![512, 4096].includes(facts.sectorSize)) {
      const error = new Error("设备未返回完整且一致的存储信息，硬件校验尚未完成，暂未开放分区读写。请查看任务详情中的设备返回信息。");
      error.code = "FIREHOSE_STORAGE_GEOMETRY_MISSING";
      error.modelCode = model.code;
      error.facts = facts;
      error.stdout = result.stdout ?? "";
      error.stderr = result.stderr ?? "";
      throw error;
    }
    const token = createHash("sha256").update(`${randomUUID()}|${deviceId}|${model.code}|${facts.hwid}|${facts.chipId}|${facts.edlChipId}`).digest("hex");
    this.verificationTokens.set(token, { deviceId: String(deviceId), modelCode: model.code, createdAt: Date.now(), programmerPath: programmer.path, programmerSource: programmer.source, firehoseOem: model.firehoseOem, facts });
    return { deviceId: String(deviceId), token, model, programmer: { source: programmer.source, verified: programmer.verified }, discoveryVerification, hardwareVerification: verification, facts };
  }

  requireVerification(token, deviceId, modelCode) {
    const verification = this.verificationTokens.get(String(token));
    if (!verification || verification.deviceId !== String(deviceId) || verification.modelCode !== String(modelCode).toUpperCase()) {
      throw new Error("9008 硬件复核无效或已失效，禁止读写");
    }
    if (Date.now() - verification.createdAt > 10 * 60_000) {
      this.verificationTokens.delete(String(token));
      throw new Error("9008 硬件复核已超过 10 分钟，请重新握手");
    }
    return verification;
  }

  async invalidateVerification(token) {
    const verificationToken = String(token ?? "");
    this.verificationTokens.delete(verificationToken);
    const cleanup = [];
    for (const [scanToken, scan] of this.partitionScans.entries()) {
      if (scan.verificationToken !== verificationToken) continue;
      this.partitionScans.delete(scanToken);
      if (scan.workingDirectory) cleanup.push(rm(scan.workingDirectory, { recursive: true, force: true }));
    }
    await Promise.all(cleanup);
  }

  async scanPartitions({ deviceId, modelCode, verificationToken }) {
    const models = await this.getModels();
    const model = findSupportedModel(models, modelCode);
    if (!model) throw new Error("机型不在 9008 支持目录中");
    const verification = this.requireVerification(verificationToken, deviceId, model.code);
    const numLuns = Number(verification.facts?.numLuns);
    const sectorSize = Number(verification.facts?.sectorSize);
    if (!Number.isInteger(numLuns) || numLuns < 1 || numLuns > 32) {
      throw new Error("QIL 未返回可信的可用 LUN 数量，禁止推测并继续扫描");
    }
    if (![512, 4096].includes(sectorSize)) {
      throw new Error("QIL 未返回可信的扇区大小，禁止推测并继续扫描");
    }
    const workingDirectory = await mkdtemp(path.join(os.tmpdir(), "lsadh-gpt-scan-"));
    const buildDirectory = path.join(workingDirectory, "build");
    const outputDirectory = path.join(workingDirectory, "output");
    await mkdir(buildDirectory, { recursive: true });
    await mkdir(outputDirectory, { recursive: true });
    const rawprogramFiles = [];
    try {
      for (let lun = 0; lun < numLuns; lun += 1) {
        const filename = `rawprogram${lun}.xml`;
        await writeFile(path.join(buildDirectory, filename), createGptReadXml(lun, model.storage, sectorSize), "utf8");
        rawprogramFiles.push(filename);
      }
      await this.execute([
        "--read-images",
        `--device=${String(deviceId)}`,
        `--build=${buildDirectory}`,
        `--memory-type=${normalizeQilMemoryType(model.storage)}`,
        `--read-image-path=${outputDirectory}`,
        `--device-programmer=${verification.programmerPath}`,
        ...qilFirehoseOemArgs(verification.firehoseOem),
        `--raw-program=${rawprogramFiles.join(";")}`,
        "--skip-sahara",
        "--reset=false",
      ], { timeoutMs: 10 * 60_000 });

      const gptTables = [];
      const partitions = [];
      for (let lun = 0; lun < numLuns; lun += 1) {
        const gptPath = path.join(outputDirectory, `gpt_main${lun}.bin`);
        const parsed = parseGpt(await readFile(gptPath), { lun, sectorSize });
        gptTables.push({ lun, mainPath: gptPath, sectorSize: parsed.sectorSize });
        partitions.push(...parsed.partitions);
      }
      const superCandidates = partitions.filter((partition) => /^super(?:_[a-z])?$/i.test(partition.name));
      const superWarnings = [];
      const superGeometry = new Map();
      if (superCandidates.length > 0) {
        const geometryPrograms = superCandidates.map((partition) => ({
          filename: `super_geometry_lun${partition.lun}_${partition.name.replace(/[^A-Za-z0-9_]/g, "_")}.bin`,
          label: `${partition.name}_geometry`,
          lun: partition.lun,
          startSector: partition.startSector,
          sectors: Math.min(partition.sectors, Math.ceil(12288 / partition.sectorSize)),
          sectorSize: partition.sectorSize,
        }));
        await this.readPrograms({ deviceId, memoryType: model.storage, programmerPath: verification.programmerPath, firehoseOem: verification.firehoseOem, programs: geometryPrograms, buildDirectory, outputDirectory, timeoutMs: 10 * 60_000 });
        for (let index = 0; index < superCandidates.length; index += 1) {
          const partition = superCandidates[index];
          try {
            const geometry = parseSuperGeometry(await readFile(path.join(outputDirectory, geometryPrograms[index].filename)));
            superGeometry.set(partition.id, geometry);
          } catch (error) {
            superWarnings.push({ partitionId: partition.id, code: "SUPER_GEOMETRY_INVALID", message: error.message });
          }
        }

        const metadataPrograms = superCandidates.filter((partition) => superGeometry.has(partition.id)).map((partition) => {
          const geometry = superGeometry.get(partition.id);
          return {
            filename: `super_metadata_lun${partition.lun}_${partition.name.replace(/[^A-Za-z0-9_]/g, "_")}.bin`,
            label: `${partition.name}_metadata`,
            partition,
            lun: partition.lun,
            startSector: partition.startSector,
            sectors: Math.ceil(geometry.requiredPrefixBytes / partition.sectorSize),
            sectorSize: partition.sectorSize,
          };
        });
        const oversized = metadataPrograms.find((program) => program.sectors > program.partition.sectors);
        if (oversized) throw new Error(`${oversized.partition.name} 分区不足以容纳声明的 dynamic super 元数据`);
        await this.readPrograms({ deviceId, memoryType: model.storage, programmerPath: verification.programmerPath, firehoseOem: verification.firehoseOem, programs: metadataPrograms, buildDirectory, outputDirectory, timeoutMs: 10 * 60_000 });
        const logicalById = new Map();
        for (const program of metadataPrograms) {
          try {
            const metadata = parseAllSuperMetadata(await readFile(path.join(outputDirectory, program.filename)));
            for (const logical of mapLogicalSuperPartitions(program.partition, metadata, partitions)) {
              if (!logicalById.has(logical.id)) logicalById.set(logical.id, logical);
            }
            for (const failure of metadata.failures) superWarnings.push({ partitionId: program.partition.id, code: "SUPER_METADATA_SLOT_INVALID", message: failure });
          } catch (error) {
            superWarnings.push({ partitionId: program.partition.id, code: "SUPER_METADATA_INVALID", message: error.message });
          }
        }
        partitions.push(...logicalById.values());
      }
      const classified = classifyBackupPartitions(partitions);
      const scanToken = createHash("sha256").update(`${randomUUID()}|${verificationToken}|${Date.now()}`).digest("hex");
      this.partitionScans.set(scanToken, { deviceId: String(deviceId), modelCode: model.code, verificationToken: String(verificationToken), createdAt: Date.now(), workingDirectory, outputDirectory, gptTables, partitions: classified, numLuns, sectorSize, superWarnings });
      return { deviceId: String(deviceId), verificationToken: String(verificationToken), scanToken, modelCode: model.code, storageType: model.storage, numLuns, sectorSize, partitions: classified, superWarnings };
    } catch (error) {
      await rm(workingDirectory, { recursive: true, force: true });
      throw error;
    }
  }

  requirePartitionScan(scanToken, { deviceId, modelCode, verificationToken }) {
    const scan = this.partitionScans.get(String(scanToken));
    if (!scan || scan.deviceId !== String(deviceId) || scan.modelCode !== String(modelCode).toUpperCase() || scan.verificationToken !== String(verificationToken)) {
      throw new Error("分区扫描结果无效或不属于当前设备");
    }
    if (Date.now() - scan.createdAt > 30 * 60_000) {
      this.partitionScans.delete(String(scanToken));
      void rm(scan.workingDirectory, { recursive: true, force: true });
      throw new Error("分区扫描结果已超过 30 分钟，请重新扫描");
    }
    return scan;
  }

  async inspectPartitionFlash({ deviceId, modelCode, verificationToken, scanToken, partitionId, imagePath }) {
    const models = await this.getModels();
    const model = findSupportedModel(models, modelCode);
    if (!model) throw new Error("机型不在 9008 支持目录中");
    this.requireVerification(verificationToken, deviceId, model.code);
    const scan = this.requirePartitionScan(scanToken, { deviceId, modelCode: model.code, verificationToken });
    const partition = scan.partitions.find((entry) => entry.id === String(partitionId));
    if (!partition) throw new Error("目标分区不存在，已阻断刷写");
    if (!partition.logical && (!Number.isFinite(partition.startSector) || !Number.isFinite(partition.sectors) || partition.sectors <= 0)) throw new Error("目标分区缺少有效 GPT 扇区范围");
    const image = await inspectAndroidImage(imagePath);
    const capacity = partition.logical ? partition.sizeBytes : partition.sectors * partition.sectorSize;
    const warnings = [];
    if (image.expandedSize > capacity) warnings.push({
      code: "IMAGE_EXCEEDS_PARTITION",
      message: `镜像展开后大小 ${image.expandedSize} 超过分区容量 ${capacity}，继续可能导致设备变砖`,
      imageSize: image.expandedSize,
      capacity,
    });
    let logicalWriteRegions = null;
    if (partition.logical) {
      if (image.expandedSize > capacity) throw new Error("镜像展开后超过 dynamic super 逻辑分区容量，无法生成任何有效刷写步骤");
      logicalWriteRegions = image.format === "raw"
        ? createLogicalRawFlashPrograms(partition, image).length
        : (await planSparseLogicalFlash(partition, image)).length;
    }
    return {
      deviceId: String(deviceId),
      verificationToken: String(verificationToken),
      scanToken: String(scanToken),
      modelCode: model.code,
      storageType: model.storage,
      partition: { id: partition.id, name: partition.name, lun: partition.lun, startSector: partition.startSector, sectors: partition.sectors, sectorSize: partition.sectorSize, capacity, logical: Boolean(partition.logical), logicalWriteRegions, extentMappings: partition.logical ? partition.extentMappings : null },
      image,
      warnings,
    };
  }

  async flashPartition(payload) {
    const inspection = await this.inspectPartitionFlash(payload);
    if (inspection.warnings.length > 0 && payload.warningsConfirmed !== true) {
      const error = new Error("存在高风险镜像校验警告，必须完成双重确认后才能刷写");
      error.code = "EDL_FLASH_CONFIRMATION_REQUIRED";
      error.warnings = inspection.warnings;
      throw error;
    }
    const verification = this.requireVerification(payload.verificationToken, payload.deviceId, inspection.modelCode);
    let stagingDirectory = null;
    try {
      let args;
      if (inspection.partition.logical) {
        stagingDirectory = await mkdtemp(path.join(os.tmpdir(), "lsadh-logical-flash-"));
        const scan = this.requirePartitionScan(payload.scanToken, { deviceId: payload.deviceId, modelCode: inspection.modelCode, verificationToken: payload.verificationToken });
        const partition = scan.partitions.find((entry) => entry.id === String(payload.partitionId));
        const programs = inspection.image.format === "raw"
          ? createLogicalRawFlashPrograms(partition, inspection.image)
          : await planSparseLogicalFlash(partition, inspection.image, stagingDirectory);
        const rawPrograms = readProgramFilesByLun(programs);
        const rawProgramPaths = [];
        for (const xml of rawPrograms) {
          const xmlPath = path.join(stagingDirectory, xml.filename);
          await writeFile(xmlPath, xml.contents, "utf8");
          rawProgramPaths.push(xmlPath);
        }
        args = [
          "--flash-build",
          `--device=${String(payload.deviceId)}`,
          `--build=${stagingDirectory}`,
          `--memory-type=${normalizeQilMemoryType(inspection.storageType)}`,
          `--device-programmer=${verification.programmerPath}`,
        ...qilFirehoseOemArgs(verification.firehoseOem),
          `--raw-program=${rawProgramPaths.join(";")}`,
          "--skip-sahara",
          "--reset=false",
        ];
      } else {
        args = [
          "--send-image",
          `--device=${String(payload.deviceId)}`,
          `--memory-type=${normalizeQilMemoryType(inspection.storageType)}`,
          `--device-programmer=${verification.programmerPath}`,
        ...qilFirehoseOemArgs(verification.firehoseOem),
          `--image-path=${inspection.image.path}`,
          `--lun=${inspection.partition.lun}`,
          `--start-sector=${inspection.partition.startSector}`,
          "--skip-sahara",
          "--reset=false",
        ];
      }
      const result = await this.execute(args, { timeoutMs: 90 * 60_000 });
      return { inspection, output: `${result.stdout}\n${result.stderr}`.trim() };
    } catch (error) {
      await this.invalidateVerification(payload.verificationToken);
      throw error;
    } finally {
      if (stagingDirectory) await rm(stagingDirectory, { recursive: true, force: true });
    }
  }

  async clearDataAndReset({ deviceId, model, verificationToken }) {
    const verification = this.requireVerification(verificationToken, deviceId, model.code);
    const scanned = await this.scanPartitions({ deviceId, modelCode: model.code, verificationToken });
    const scan = this.requirePartitionScan(scanned.scanToken, { deviceId, modelCode: model.code, verificationToken });
    try {
      const requireUniquePhysical = (name) => {
        const matches = scan.partitions.filter((partition) => !partition.logical && String(partition.name).toLowerCase() === name);
        if (matches.length !== 1) throw new Error(`刷后 GPT 中无法唯一确定 ${name} 分区，已禁止清除数据`);
        return matches[0];
      };
      const userdata = requireUniquePhysical("userdata");
      const metadata = requireUniquePhysical("metadata");
      const misc = requireUniquePhysical("misc");
      const eraseXmlPath = path.join(scan.workingDirectory, "clear_userdata_metadata.xml");
      await writeFile(eraseXmlPath, createFirehoseEraseXml([userdata, metadata]), "utf8");
      await this.execute([
        "--send-xml",
        `--device=${String(deviceId)}`,
        `--memory-type=${normalizeQilMemoryType(model.storage)}`,
        `--device-programmer=${verification.programmerPath}`,
        ...qilFirehoseOemArgs(verification.firehoseOem),
        `--xml-path=${eraseXmlPath}`,
        "--skip-sahara",
        "--reset=false",
      ], { timeoutMs: 30 * 60_000 });

      const bcb = await this.verifyFixedRecoveryAsset("misc_wipedata.img");
      if (bcb.size > misc.sizeBytes) throw new Error("固定 zh-CN Recovery BCB 镜像超过 misc 分区容量，已禁止写入");
      await this.execute([
        "--send-image",
        `--device=${String(deviceId)}`,
        `--memory-type=${normalizeQilMemoryType(model.storage)}`,
        `--device-programmer=${verification.programmerPath}`,
        ...qilFirehoseOemArgs(verification.firehoseOem),
        `--image-path=${bcb.path}`,
        `--lun=${misc.lun}`,
        `--start-sector=${misc.startSector}`,
        "--skip-sahara",
        "--reset=false",
      ], { timeoutMs: 10 * 60_000 });
      await this.execute(["--reset-device", `--device=${String(deviceId)}`, ...qilFirehoseOemArgs(verification.firehoseOem)], { timeoutMs: 120_000 });
      return {
        status: "triggered",
        message: "已成功触发清除",
        erased: [userdata.name, metadata.name],
        bcb: { partition: misc.name, locale: "zh-CN", imagePath: bcb.path },
        reset: true,
      };
    } finally {
      this.partitionScans.delete(String(scanned.scanToken));
      await rm(scan.workingDirectory, { recursive: true, force: true });
    }
  }

  async backupPartitions({ deviceId, modelCode, verificationToken, scanToken, partitionIds, outputRoot }) {
    await this.recoverIncompleteBackups();
    const models = await this.getModels();
    const model = findSupportedModel(models, modelCode);
    if (!model) throw new Error("机型不在 9008 支持目录中");
    const verification = this.requireVerification(verificationToken, deviceId, model.code);
    const scan = this.requirePartitionScan(scanToken, { deviceId, modelCode: model.code, verificationToken });
    const selectedIds = new Set(Array.isArray(partitionIds) ? partitionIds.map(String) : []);
    const selected = scan.partitions.filter((partition) => selectedIds.has(partition.id));
    if (selected.length === 0) throw new Error("至少选择一个可备份分区");
    const blocked = selected.find((partition) => !partition.backup?.mutable || partition.backup?.category === "unavailable");
    if (blocked) throw new Error(`分区 ${blocked.name} 不可备份：${blocked.backup?.reason || "不满足读取条件"}`);
    if (selected.length !== selectedIds.size) throw new Error("备份选择中包含不存在的分区");
    requireNonOverlappingSuperBackupSelection(selected);
    requireUniqueBackupFilenames(selected);

    const root = path.resolve(String(outputRoot || ""));
    if (!outputRoot) throw new Error("备份输出目录不能为空");
    await mkdir(root, { recursive: true });
    const finalDirectory = path.join(root, `AndroidDeviceHelper_${model.code}_${timestampForDirectory()}`);
    try {
      await stat(finalDirectory);
      throw new Error(`备份目录已存在：${finalDirectory}`);
    } catch (error) {
      if (error.message?.startsWith("备份目录已存在")) throw error;
    }
    const stagingDirectory = await mkdtemp(path.join(root, ".lsadh-backup-"));
    let backupTransaction = null;
    try {
      backupTransaction = await registerIncompleteBackup(this.backupJournalPath, { stagingDirectory, finalDirectory });
    } catch (error) {
      await rm(stagingDirectory, { recursive: true, force: true });
      throw error;
    }
    const buildDirectory = path.join(stagingDirectory, ".build");
    await mkdir(buildDirectory, { recursive: true });
    const selectedPhysical = selected.filter((partition) => !partition.logical);
    const selectedLogical = selected.filter((partition) => partition.logical).map((partition) => ({
      ...partition,
      extentMappings: partition.extentMappings.map((extent, index) => extent.type === "linear" ? {
        ...extent,
        readFilename: `.__logical_lun${partition.lun}_${partition.name.replace(/[^A-Za-z0-9_]/g, "_")}_${index}.part`,
      } : { ...extent }),
    }));
    const physicalPrograms = selectedPhysical.map((partition) => ({
      filename: safePartitionFilename(partition),
      label: partition.name,
      lun: partition.lun,
      startSector: partition.startSector,
      sectors: partition.sectors,
      sectorSize: partition.sectorSize,
    }));
    const logicalReadPrograms = selectedLogical.flatMap((partition) => partition.extentMappings.filter((extent) => extent.type === "linear").map((extent) => ({
      filename: extent.readFilename,
      label: `${partition.name}_extent`,
      lun: extent.lun,
      startSector: extent.startSector,
      sectors: extent.sectors,
      sectorSize: extent.sectorSize,
    })));
    const logicalFinalPrograms = selectedLogical.flatMap((partition) => partition.extentMappings.filter((extent) => extent.type === "linear").map((extent) => ({
      filename: safePartitionFilename(partition),
      label: partition.name,
      lun: extent.lun,
      startSector: extent.startSector,
      sectors: extent.sectors,
      sectorSize: extent.sectorSize,
      fileSectorOffset: extent.logicalOffsetBytes / extent.sectorSize,
    })));
    const ufs = String(model.storage).toUpperCase() === "UFS";
    const gptPrograms = Array.from({ length: scan.numLuns }, (_, lun) => [
      { filename: `gpt_main${lun}.bin`, label: "PrimaryGPT", lun, startSector: 0, sectors: ufs ? 6 : 34, sectorSize: scan.sectorSize },
      { filename: `gpt_backup${lun}.bin`, label: "BackupGPT", lun, startSector: `NUM_DISK_SECTORS-${ufs ? 5 : 33}.`, sectors: ufs ? 5 : 33, sectorSize: scan.sectorSize },
    ]).flat();
    const readPrograms = [...physicalPrograms, ...logicalReadPrograms, ...gptPrograms];
    const finalPrograms = [...physicalPrograms, ...logicalFinalPrograms, ...gptPrograms];
    try {
      await this.readPrograms({ deviceId, memoryType: model.storage, programmerPath: verification.programmerPath, firehoseOem: verification.firehoseOem, programs: readPrograms, buildDirectory, outputDirectory: stagingDirectory, timeoutMs: 24 * 60 * 60_000 });
      const rawprogramFiles = readProgramFilesByLun(finalPrograms);
      for (const xml of rawprogramFiles) await writeFile(path.join(stagingDirectory, xml.filename), xml.contents, "utf8");
      for (const partition of selectedLogical) await materializeLogicalImage(partition, stagingDirectory);

      const payloadFiles = [];
      for (const partition of selected) payloadFiles.push(safePartitionFilename(partition));
      for (let lun = 0; lun < scan.numLuns; lun += 1) payloadFiles.push(`gpt_main${lun}.bin`, `gpt_backup${lun}.bin`);
      const manifestFiles = [];
      for (const filename of payloadFiles) {
        const filePath = path.join(stagingDirectory, filename);
        const info = await stat(filePath);
        if (!info.isFile() || info.size <= 0) throw new Error(`备份输出缺失或为空：${filename}`);
        manifestFiles.push({ filename, size: info.size, sha256: await sha256File(filePath) });
      }
      const manifest = {
        format: "LS_AndroidDeviceHelper-QFIL-Directory-Backup",
        version: 1,
        createdAt: new Date().toISOString(),
        model: { code: model.code, name: model.name, soc: model.soc, storage: model.storage },
        device: { id: String(deviceId), hwid: verification.facts?.hwid || null, chipId: verification.facts?.chipId || null, boardId: verification.facts?.boardId || null },
        sectorSize: scan.sectorSize,
        luns: scan.numLuns,
        partitions: [...selectedPhysical, ...selectedLogical].map((partition) => ({ id: partition.id, name: partition.name, lun: partition.lun, startSector: partition.startSector, sectors: partition.sectors, logical: Boolean(partition.logical), parentSuper: partition.parentSuper || null, extents: partition.extentMappings?.map(({ readFilename: _readFilename, ...extent }) => extent) || null, filename: safePartitionFilename(partition) })),
        files: manifestFiles,
      };
      const packageFilenames = [...payloadFiles, ...rawprogramFiles.map((xml) => xml.filename), "manifest.json"];
      const verifiedAt = new Date().toISOString();
      manifest.verification = { verified: true, algorithm: "SHA-256", fileCount: packageFilenames.length, verifiedAt };
      await writeFile(path.join(stagingDirectory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
      await rm(buildDirectory, { recursive: true, force: true });
      const packageFiles = [];
      for (const filename of packageFilenames) {
        const filePath = path.join(stagingDirectory, filename);
        const info = await stat(filePath);
        if (!info.isFile() || info.size <= 0) throw new Error(`备份包文件缺失或为空：${filename}`);
        packageFiles.push({ filename, size: info.size, sha256: await sha256File(filePath) });
      }
      const verified = await this.backupVerifier(stagingDirectory, packageFiles, { verifiedAt });
      if (verified?.verified !== true || verified.algorithm !== "SHA-256" || verified.fileCount !== packageFiles.length) {
        const error = new Error("备份自动校验未完整覆盖全部数据与刷写元数据文件");
        error.code = "BACKUP_VERIFY_FAILED";
        throw error;
      }
      const backupVerification = { ...verified, verifiedAt };
      await writeFile(path.join(stagingDirectory, "SHA256SUMS"), `${packageFiles.map((file) => `${file.sha256}  ${file.filename}`).join("\n")}\n`, "utf8");
      const commit = backupTransaction
        ? await finalizeBackupTransaction(backupTransaction)
        : (await rename(stagingDirectory, finalDirectory), { committed: true, recoveryWarning: null });
      return { outputDirectory: finalDirectory, partitionCount: selected.length, fileCount: manifestFiles.length, manifest, verification: backupVerification, recoveryWarning: commit.recoveryWarning };
    } catch (error) {
      throw await attachBackupCleanupResult(error, async () => {
        if (backupTransaction) await discardBackupTransaction(backupTransaction);
        else await rm(stagingDirectory, { recursive: true, force: true });
      });
    } finally {
      this.partitionScans.delete(String(scanToken));
      await rm(scan.workingDirectory, { recursive: true, force: true });
    }
  }

  async inspectFlashBuild({ deviceId, modelCode, verificationToken, buildPath }) {
    const models = await this.getModels();
    const model = findSupportedModel(models, modelCode);
    if (!model) throw new Error("机型不在 9008 支持目录中");
    this.requireVerification(verificationToken, deviceId, model.code);
    const packageInfo = await inspectQfilPackage(buildPath);
    const trustedProduct = normalizeProductCode(packageInfo.productCode);
    if (!trustedProduct) {
      await this.invalidateVerification(verificationToken);
      return {
        deviceId: String(deviceId),
        verificationToken: String(verificationToken),
        model,
        packageInfo,
        trustedProduct: null,
        status: "unknown-product",
        errorCode: "EDL_PACKAGE_PRODUCT_UNKNOWN",
        sessionEnded: true,
        terminationCode: "EDL_PACKAGE_SESSION_TERMINATED",
        blockingReason: "无法从可信配置文件取得产品代号，禁止刷写；不得通过文件夹名称推断产品代号",
      };
    }
    if (trustedProduct !== model.code.toUpperCase()) {
      await this.invalidateVerification(verificationToken);
      return {
        deviceId: String(deviceId),
        verificationToken: String(verificationToken),
        model,
        packageInfo,
        trustedProduct,
        status: "mismatch",
        errorCode: "EDL_PRODUCT_MISMATCH",
        sessionEnded: true,
        terminationCode: "EDL_PACKAGE_SESSION_TERMINATED",
        blockingReason: `刷机包产品代号 ${trustedProduct} 与设备 ${model.code} 不匹配，禁止刷写并退出 9008`,
      };
    }
    return { deviceId: String(deviceId), verificationToken: String(verificationToken), model, packageInfo, trustedProduct, status: "ready", errorCode: null, sessionEnded: false, terminationCode: null, blockingReason: null };
  }

  async flashBuild({ deviceId, modelCode, verificationToken, buildPath, postAction, warningsConfirmed = false }) {
    const inspection = await this.inspectFlashBuild({ deviceId, modelCode, verificationToken, buildPath });
    const { model, packageInfo, trustedProduct } = inspection;
    if (inspection.status !== "ready") {
      const error = new Error(inspection.blockingReason);
      error.code = inspection.errorCode;
      error.sessionEnded = true;
      throw error;
    }
    const verification = this.requireVerification(verificationToken, deviceId, model.code);
    if (!new Set(["reset", "clear-data"]).has(postAction)) throw new Error("必须主动选择整包刷写后的重启方式");
    if (packageInfo.warnings.length > 0 && warningsConfirmed !== true) {
      const error = new Error("刷机包存在镜像长度或哈希警告，必须完成高风险双重确认后才能刷写");
      error.code = "EDL_FLASH_CONFIRMATION_REQUIRED";
      error.warnings = packageInfo.warnings;
      throw error;
    }
    try {
      const result = await this.execute([
        "--flash-build",
        `--device=${String(deviceId)}`,
        `--build=${packageInfo.directory}`,
        `--memory-type=${normalizeQilMemoryType(model.storage)}`,
        `--device-programmer=${verification.programmerPath}`,
        ...qilFirehoseOemArgs(verification.firehoseOem),
        `--raw-program=${packageInfo.rawprogramFiles.join(";")}`,
        ...(packageInfo.patchFiles.length > 0 ? [`--patch-program=${packageInfo.patchFiles.join(";")}`] : []),
        "--skip-sahara",
        `--reset=${postAction === "reset"}`,
        "--validate-image-size",
      ], { timeoutMs: 90 * 60_000 });
      const postActionResult = postAction === "clear-data"
        ? await this.clearDataAndReset({ deviceId, model, verificationToken })
        : { status: "reset", message: "整包刷写完成并已 Reset", reset: true };
      return { packageInfo, trustedProduct, postAction, postActionResult, output: `${result.stdout}\n${result.stderr}`.trim() };
    } finally {
      await this.invalidateVerification(verificationToken);
    }
  }
}
