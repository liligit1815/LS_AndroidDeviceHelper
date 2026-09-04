import { runCommand } from "./command-runner.mjs";
import { parseFastbootDevices, parseFastbootGetvar } from "./parsers.mjs";
import { inspectAndroidImage } from "./qil-service.mjs";
import { requireBoundedTimeout, requirePartitionName, requireSerial } from "./validators.mjs";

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
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = String(output).match(new RegExp(`(?:\\(bootloader\\)\\s*)?partition-size:${escaped}\\s*:\\s*(0x[0-9a-f]+|[0-9]+)`, "i"));
  if (!match) return null;
  const bytes = BigInt(match[1]);
  if (bytes <= 0n || bytes > BigInt(Number.MAX_SAFE_INTEGER)) return null;
  return Number(bytes);
}

export function requireFastbootCommandSuccess(action, result) {
  const output = `${result?.stdout ?? ""}\n${result?.stderr ?? ""}`.trim();
  if (/\bFAILED\s*\(/i.test(output) || /(?:^|\r?\n)\s*fastboot:\s*error:/i.test(output)) {
    const error = new Error(`Fastboot ${action}失败：${output || "Fastboot 未返回成功结果"}`);
    error.code = "FASTBOOT_COMMAND_FAILED";
    error.output = output;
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
