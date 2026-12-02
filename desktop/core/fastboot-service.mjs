import { runCommand } from "./command-runner.mjs";
import { parseFastbootDevices, parseFastbootGetvar } from "./parsers.mjs";
import { inspectAndroidImage } from "./qil-service.mjs";
import { requireBoundedTimeout, requirePartitionName, requireSerial } from "./validators.mjs";
import { open } from "node:fs/promises";

const ADVANCED_ACTIONS = new Set(["set-active", "boot", "erase", "format", "unlock", "lock", "unlock-critical", "lock-critical"]);
const DIAGNOSTIC_VARIABLES = ["product", "serialno", "version", "version-bootloader", "version-baseband", "unlocked", "secure", "is-userspace", "slot-count", "current-slot", "has-slot:boot", "max-download-size", "super-partition-name", "variant", "battery-voltage", "battery-soc-ok", "erase-block-size", "logical-block-size"];

function fastbootError(code, message) {
  return Object.assign(new Error(message), { code });
}

function parseCapacity(value) {
  if (!/^(?:0x[0-9a-f]+|[0-9]+)$/i.test(String(value ?? ""))) return null;
  const bytes = BigInt(value);
  return bytes > 0n && bytes <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(bytes) : null;
}

function requireExactPartition(value) {
  const name = requirePartitionName(value);
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)) throw new Error("分区名必须以字母或数字开头，不能使用命令选项");
  return name;
}

// getvar keys themselves can contain ':', e.g. partition-size:boot_a. Split
// those keys as a unit, and never derive partition capacities from display text.
export function parseFastbootVariables(output) {
  const entries = new Map();
  for (const rawLine of String(output).split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^\((?:bootloader|fastboot)\)\s*/i, "");
    const match = /^((?:partition-size|partition-type|is-logical|has-slot):[A-Za-z0-9][A-Za-z0-9_.-]*|[A-Za-z0-9][A-Za-z0-9_.-]*)\s*:\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, key, value] = match;
    if (entries.has(key) && entries.get(key) !== value) {
      throw fastbootError("FASTBOOT_VARIABLE_CONFLICT", `设备返回了互相冲突的 ${key}，请重新读取`);
    }
    entries.set(key, value);
  }
  return Object.fromEntries(entries);
}

export function partitionsFromFastbootVariables(variables) {
  const names = new Set(Object.keys(variables).map(key => /^(?:partition-size|partition-type|is-logical):(.+)$/.exec(key)?.[1]).filter(Boolean));
  return [...names].sort((a, b) => a.localeCompare(b, "en")).map(name => ({
    name,
    capacity: parseCapacity(variables[`partition-size:${name}`]),
    type: variables[`partition-type:${name}`] || null,
    logical: variables[`is-logical:${name}`] === "yes" ? true : variables[`is-logical:${name}`] === "no" ? false : null,
  }));
}

export function resolveFlashTargets(partition, slot = "current") {
  const name = requirePartitionName(partition);
  if (/_a$|_b$/i.test(name)) return [name];
  if (slot === "a" || slot === "b") return [`${name}_${slot}`];
  if (slot === "both") return [`${name}_a`, `${name}_b`];
  if (slot === "current") return [name];
  throw new Error("槽位选择无效");
}

export function parseFastbootPartitionSize(output, partition) {
  const name = requirePartitionName(partition);
  return parseCapacity(parseFastbootVariables(output)[`partition-size:${name}`]);
}

export function requireFastbootCommandSuccess(action, result) {
  const output = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`.trim();
  if ((result?.exitCode != null && result.exitCode !== 0) || /\bFAILED\b/i.test(output) || /(?:^|\r?\n)\s*fastboot:\s*error:/i.test(output)) {
    const error = new Error(`Fastboot ${action}失败：${output || "Fastboot 未返回成功结果"}`);
    error.code = "FASTBOOT_COMMAND_FAILED";
    error.output = output;
    error.exitCode = result?.exitCode ?? null;
    throw error;
  }
  return output;
}

export class FastbootService {
  constructor({ executable, runner = runCommand } = {}) {
    if (!executable) throw new Error("Fastboot 工具路径不能为空");
    this.executable = executable;
    this.runner = runner;
  }

  execute(args, options) {
    return this.runner(this.executable, args, options);
  }

  async listDevices(options = {}) {
    const timeoutMs = requireBoundedTimeout(options.timeoutMs, 30_000, "Fastboot 设备发现");
    const result = await this.execute(["devices", "-l"], { timeoutMs });
    return parseFastbootDevices(`${result.stdout}\n${result.stderr}`);
  }

  async getMode(serial, options = {}) {
    const target = requireSerial(serial);
    const timeoutMs = requireBoundedTimeout(options.timeoutMs, 15_000, "Fastboot 模式读取");
    const result = await this.execute(["-s", target, "getvar", "is-userspace"], { timeoutMs });
    const value = parseFastbootGetvar(`${result.stdout}\n${result.stderr}`, "is-userspace");
    return value?.toLowerCase() === "yes" ? "fastbootd" : "bootloader";
  }

  async getDeviceInfo(serial, options = {}) {
    const target = requireSerial(serial);
    const timeoutMs = requireBoundedTimeout(options.timeoutMs, 15_000, "Fastboot 信息读取");
    const deadline = Date.now() + timeoutMs;
    const variables = ["product", "current-slot", "unlocked", "secure", "is-userspace"];
    const output = {};
    for (const name of variables) {
      if (Date.now() >= deadline) {
        output[name] = null;
        continue;
      }
      try {
        const result = await this.execute(["-s", target, "getvar", name], { timeoutMs: Math.max(1, deadline - Date.now()) });
        output[name] = parseFastbootGetvar(`${result.stdout}\n${result.stderr}`, name);
      } catch {
        output[name] = null;
      }
    }
    return {
      serial: target,
      product: output.product,
      currentSlot: output["current-slot"]?.toUpperCase() ?? null,
      bootloader: output.unlocked === "yes" ? "unlocked" : output.unlocked === "no" ? "locked" : "unknown",
      secure: output.secure,
      mode: output["is-userspace"]?.toLowerCase() === "yes" ? "fastbootd" : "bootloader",
    };
  }

  async getPartitionCapacity(serial, partition) {
    const target = requireSerial(serial);
    const name = requirePartitionName(partition);
    let result;
    try {
      result = await this.execute(["-s", target, "getvar", `partition-size:${name}`], { timeoutMs: 15_000 });
      requireFastbootCommandSuccess(`读取分区 ${name} 容量`, result);
    } catch (error) {
      const failure = new Error(`目标分区 ${name} 不存在或设备无法确认其容量，已阻断刷写`);
      failure.code = "FASTBOOT_PARTITION_NOT_FOUND";
      failure.stderr = error?.stderr || error?.message || "";
      throw failure;
    }
    const capacity = parseFastbootPartitionSize(`${result.stdout}\n${result.stderr}`, name);
    if (!capacity) {
      const error = new Error(`目标分区 ${name} 不存在或设备未返回可信容量，已阻断刷写`);
      error.code = "FASTBOOT_PARTITION_NOT_FOUND";
      throw error;
    }
    return { partition: name, capacity };
  }

  async getVariable(serial, name, { timeoutMs = 15_000 } = {}) {
    const target = requireSerial(serial);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*(?::[A-Za-z0-9][A-Za-z0-9_.-]*)?$/.test(String(name))) throw new Error("Fastboot 变量名称无效");
    const result = await this.execute(["-s", target, "getvar", name], { timeoutMs: requireBoundedTimeout(timeoutMs, 30_000, "Fastboot 变量读取") });
    const output = requireFastbootCommandSuccess(`读取 ${name}`, result);
    const value = parseFastbootVariables(output)[name];
    if (value === undefined || value === "") throw fastbootError("FASTBOOT_VARIABLE_UNAVAILABLE", `设备未提供 ${name}`);
    return { value, output };
  }

  async listPartitions(serial, { timeoutMs = 30_000 } = {}) {
    const target = requireSerial(serial);
    const result = await this.execute(["-s", target, "getvar", "all"], { timeoutMs: requireBoundedTimeout(timeoutMs, 30_000, "Fastboot 分区读取") });
    const rawOutput = requireFastbootCommandSuccess("读取分区与诊断变量", result);
    const variables = parseFastbootVariables(rawOutput);
    return { serial: target, partitions: partitionsFromFastbootVariables(variables), variables, rawOutput };
  }

  async getDiagnostics(serial, { timeoutMs = 30_000 } = {}) {
    const target = requireSerial(serial);
    const duration = requireBoundedTimeout(timeoutMs, 30_000, "Fastboot 诊断");
    const deadline = Date.now() + duration;
    let variables = {}, rawOutput = "";
    const errors = [];
    try {
      const all = await this.listPartitions(target, { timeoutMs: Math.min(10_000, duration) });
      variables = all.variables;
      rawOutput = all.rawOutput;
    } catch (error) { errors.push({ variable: "all", code: error.code || "FASTBOOT_DIAGNOSTIC_FAILED", message: error.message }); }
    for (const name of DIAGNOSTIC_VARIABLES) {
      if (variables[name]) continue;
      const remaining = deadline - Date.now();
      if (remaining <= 0) { errors.push({ variable: name, code: "FASTBOOT_DIAGNOSTIC_TIMEOUT", message: "诊断时间已用尽" }); continue; }
      try {
        const result = await this.getVariable(target, name, { timeoutMs: Math.min(5_000, remaining) });
        variables[name] = result.value;
        rawOutput += `${rawOutput ? "\n" : ""}${result.output}`;
      } catch (error) { errors.push({ variable: name, code: error.code || "FASTBOOT_DIAGNOSTIC_FAILED", message: error.message }); }
    }
    return { serial: target, variables, partitions: partitionsFromFastbootVariables(variables), rawOutput, errors };
  }

  async performAction({ serial, action, slot, partition, imagePath, protocol, confirmed = false } = {}) {
    const target = requireSerial(serial);
    if (!ADVANCED_ACTIONS.has(action)) throw new Error("不支持的 Fastboot 高级操作");
    if (confirmed !== true) throw fastbootError("FASTBOOT_ACTION_CONFIRMATION_REQUIRED", "此操作可能清除数据或影响设备启动，请先核对目标并明确确认");
    let args, inspection = null;
    if (action === "set-active") {
      if (!["a", "b"].includes(slot)) throw new Error("必须明确选择 A 或 B 槽位");
      const count = (await this.getVariable(target, "slot-count")).value;
      const hasSlot = (await this.getVariable(target, "has-slot:boot")).value;
      const currentSlot = (await this.getVariable(target, "current-slot")).value;
      if (count !== "2" || hasSlot !== "yes" || !["a", "b"].includes(currentSlot)) {
        throw fastbootError("FASTBOOT_SLOT_UNVERIFIED", "设备未确认双槽位、boot 槽位支持和当前槽位，已阻断切换");
      }
      inspection = { previousSlot: currentSlot, slot, slotCount: 2 };
      if (currentSlot === slot) return { serial: target, action, ...inspection, changed: false, verified: true, output: `当前已经是 ${slot.toUpperCase()} 槽位` };
      args = ["set_active", slot];
    } else if (action === "boot") {
      inspection = await inspectAndroidImage(imagePath);
      if (inspection.format !== "raw") throw new Error("临时启动必须使用未压缩的 Android boot 镜像");
      const handle = await open(inspection.path, "r");
      try {
        const header = Buffer.alloc(1660);
        const { bytesRead } = await handle.read(header, 0, header.length, 0);
        if (bytesRead < 48 || header.subarray(0, 8).toString("ascii") !== "ANDROID!" || header.readUInt32LE(40) > 4) {
          throw fastbootError("FASTBOOT_BOOT_IMAGE_INVALID", "文件不是支持的 Android boot 镜像，不能临时启动");
        }
        // Android boot header v0-v2 carries a page size; v3-v4 fixes it at 4096.
        // Check payload boundaries as well as magic so a header-only file cannot boot.
        const version = header.readUInt32LE(40), minimumHeader = [1632, 1648, 1660, 1580, 1584][version];
        const pageSize = version >= 3 ? 4096 : header.readUInt32LE(36);
        const kernelSize = header.readUInt32LE(8), ramdiskSize = header.readUInt32LE(version >= 3 ? 12 : 16);
        const secondSize = version >= 3 ? 0 : header.readUInt32LE(24);
        const align = size => Math.ceil(size / pageSize) * pageSize;
        if (bytesRead < minimumHeader || pageSize < minimumHeader || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0 ||
            (version >= 3 && header.readUInt32LE(20) !== minimumHeader) ||
            (version >= 1 && version <= 2 && header.readUInt32LE(1644) !== minimumHeader) ||
            !kernelSize || pageSize + kernelSize > inspection.fileSize ||
            (ramdiskSize && pageSize + align(kernelSize) + ramdiskSize > inspection.fileSize) ||
            (secondSize && pageSize + align(kernelSize) + align(ramdiskSize) + secondSize > inspection.fileSize)) {
          throw fastbootError("FASTBOOT_BOOT_IMAGE_INVALID", "boot 镜像头、内核或 ramdisk 范围无效，文件可能截断，不能临时启动");
        }
        inspection = { ...inspection, headerVersion: version, pageSize, kernelSize, ramdiskSize };
      } finally { await handle.close(); }
      args = ["boot", inspection.path];
    } else if (action === "erase" || action === "format") {
      const name = requireExactPartition(partition);
      const listing = await this.listPartitions(target);
      let entry = listing.partitions.find(item => item.name === name);
      if (!entry || !entry.capacity) throw fastbootError("FASTBOOT_PARTITION_UNVERIFIED", `设备分区表未确认 ${name} 存在且具有有效容量，已阻断操作`);
      // A destructive action must not silently let fastboot expand a base name
      // to whichever slot is current after the user reviewed their selection.
      if (!/_[ab]$/.test(name) && (listing.variables[`has-slot:${name}`] === "yes" || listing.partitions.some(item => item.name === `${name}_a` || item.name === `${name}_b`))) {
        throw fastbootError("FASTBOOT_EXPLICIT_SLOT_REQUIRED", `分区 ${name} 支持槽位，请选择明确的 ${name}_a 或 ${name}_b 后再操作`);
      }
      const fresh = await this.getPartitionCapacity(target, entry.name);
      if (fresh.capacity !== entry.capacity) throw fastbootError("FASTBOOT_PARTITION_CHANGED", "分区容量在读取后发生变化，请重新检查");
      if (action === "format") {
        const type = (await this.getVariable(target, `partition-type:${entry.name}`)).value;
        if (!["ext4", "f2fs"].includes(type)) throw fastbootError("FASTBOOT_FORMAT_UNSUPPORTED", `设备报告的文件系统 ${type} 不支持格式化；不会自动改为擦除`);
        if (entry.type && type !== entry.type) throw fastbootError("FASTBOOT_PARTITION_CHANGED", "分区文件系统在读取后发生变化，请重新检查");
        entry = { ...entry, type };
      }
      inspection = entry;
      args = [action, entry.name];
    } else {
      if (!["flashing", "oem"].includes(protocol)) throw new Error("必须明确选择 flashing 或 oem 协议，不会自动尝试另一种协议");
      if (protocol === "oem" && action.endsWith("-critical")) throw new Error("关键分区锁定操作只支持明确的 flashing 协议");
      args = [protocol, action.replace("-critical", "_critical")];
      inspection = { protocol, mayEraseData: true, requiresDeviceConfirmation: true };
    }
    const result = await this.execute(["-s", target, ...args], { timeoutMs: action === "format" ? 20 * 60_000 : 2 * 60_000 });
    const output = requireFastbootCommandSuccess(action, result);
    if (!/\bOKAY\b/i.test(output)) throw fastbootError("FASTBOOT_SUCCESS_UNCONFIRMED", "工具没有返回明确成功结果，请检查设备状态后再操作");
    if (action === "set-active") {
      const actual = (await this.getVariable(target, "current-slot")).value;
      if (actual !== slot) throw fastbootError("FASTBOOT_SLOT_VERIFY_FAILED", `切换命令已发送，但设备报告当前槽位仍为 ${actual}，请检查设备`);
      return { serial: target, action, ...inspection, changed: true, verified: true, output };
    }
    return { serial: target, action, inspection, output, commandAccepted: true };
  }

  async inspectFlash({ serial, partition, imagePath, slot = "current" }) {
    const target = requireSerial(serial);
    const image = await inspectAndroidImage(imagePath);
    const targetNames = resolveFlashTargets(partition, slot);
    const targets = [];
    for (const name of targetNames) targets.push(await this.getPartitionCapacity(target, name));
    const warnings = targets.filter(({ capacity }) => image.expandedSize > capacity).map(({ partition: name, capacity }) => ({
      code: "IMAGE_EXCEEDS_PARTITION",
      partition: name,
      imageSize: image.expandedSize,
      capacity,
      message: `镜像展开后大小 ${image.expandedSize} 超过分区 ${name} 容量 ${capacity}，继续可能导致设备变砖`,
    }));
    return { serial: target, image, targets, warnings };
  }

  async flashPartition({ serial, partition, imagePath, slot = "current", warningsConfirmed = false }) {
    const inspection = await this.inspectFlash({ serial, partition, imagePath, slot });
    if (inspection.warnings.length > 0 && warningsConfirmed !== true) {
      const error = new Error("镜像容量检查存在高风险警告，必须完成双重确认后才能刷写");
      error.code = "FASTBOOT_FLASH_CONFIRMATION_REQUIRED";
      throw error;
    }
    const results = [];
    for (const { partition: resolvedPartition } of inspection.targets) {
      const result = await this.execute(["-s", inspection.serial, "flash", resolvedPartition, inspection.image.path], { timeoutMs: 20 * 60_000 });
      results.push({
        partition: resolvedPartition,
        output: requireFastbootCommandSuccess(`刷写分区 ${resolvedPartition}`, result),
      });
    }
    return { serial: inspection.serial, image: inspection.image.path, imageSize: inspection.image.expandedSize, inspection, results };
  }

  async reboot(serial, target = "system") {
    const device = requireSerial(serial);
    const commands = {
      system: ["reboot"],
      recovery: ["reboot", "recovery"],
      bootloader: ["reboot", "bootloader"],
      fastbootd: ["reboot", "fastboot"],
    };
    if (!commands[target]) throw new Error("不支持的 Fastboot 重启目标");
    const result = await this.execute(["-s", device, ...commands[target]], { timeoutMs: 60_000 });
    return { serial: device, target, output: requireFastbootCommandSuccess("重启", result) };
  }
}
