import { createHash, timingSafeEqual } from "node:crypto";

const GEOMETRY_MAGIC = 0x616c4467;
const HEADER_MAGIC = 0x414c5030;
const GEOMETRY_SIZE = 4096;
const RESERVED_BYTES = 4096;
const LOGICAL_SECTOR_SIZE = 512;
const PARTITION_ENTRY_SIZE = 52;
const EXTENT_ENTRY_SIZE = 24;
const GROUP_ENTRY_SIZE = 48;
const BLOCK_DEVICE_ENTRY_SIZE = 64;
const PARTITION_ATTR_SLOT_SUFFIXED = 1 << 1;
const PARTITION_ATTR_DISABLED = 1 << 3;
const BLOCK_DEVICE_SLOT_SUFFIXED = 1 << 0;

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest();
}

function checksumMatches(actual, source, zeroOffset, zeroLength) {
  const copy = Buffer.from(source);
  copy.fill(0, zeroOffset, zeroOffset + zeroLength);
  const expected = sha256(copy);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

function readUInt64Safe(buffer, offset, label) {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error(`${label} 超过安全整数范围`);
  return Number(value);
}

function readFixedAscii(buffer) {
  const zero = buffer.indexOf(0);
  const value = buffer.subarray(0, zero >= 0 ? zero : buffer.length).toString("ascii");
  if (!value || !/^[A-Za-z0-9_]+$/.test(value)) throw new Error("super 元数据包含无效分区名称");
  return value;
}

function slotSuffix(slotNumber) {
  return `_${String.fromCharCode(97 + slotNumber)}`;
}

export function parseSuperGeometry(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < RESERVED_BYTES + GEOMETRY_SIZE * 2) {
    throw new Error("super 几何数据不完整");
  }
  const offsets = [RESERVED_BYTES, RESERVED_BYTES + GEOMETRY_SIZE];
  const failures = [];
  for (const offset of offsets) {
    try {
      if (buffer.readUInt32LE(offset) !== GEOMETRY_MAGIC) throw new Error("magic 不匹配");
      const structSize = buffer.readUInt32LE(offset + 4);
      if (structSize !== 52 || offset + structSize > buffer.length) throw new Error("结构长度无效");
      const source = buffer.subarray(offset, offset + structSize);
      const actualChecksum = source.subarray(8, 40);
      if (!checksumMatches(actualChecksum, source, 8, 32)) throw new Error("SHA-256 校验失败");
      const metadataMaxSize = source.readUInt32LE(40);
      const metadataSlotCount = source.readUInt32LE(44);
      const logicalBlockSize = source.readUInt32LE(48);
      if (!metadataMaxSize || metadataMaxSize % LOGICAL_SECTOR_SIZE !== 0) throw new Error("metadata_max_size 未按 512 字节对齐");
      if (!metadataSlotCount || metadataSlotCount > 8) throw new Error("metadata_slot_count 无效");
      if (!logicalBlockSize || logicalBlockSize % LOGICAL_SECTOR_SIZE !== 0) throw new Error("logical_block_size 无效");
      return {
        metadataMaxSize,
        metadataSlotCount,
        logicalBlockSize,
        primaryMetadataOffset: RESERVED_BYTES + GEOMETRY_SIZE * 2,
        requiredPrefixBytes: RESERVED_BYTES + GEOMETRY_SIZE * 2 + metadataMaxSize * metadataSlotCount,
      };
    } catch (error) {
      failures.push(error.message);
    }
  }
  throw new Error(`super 主/备几何均无效：${failures.join("；")}`);
}

function parseDescriptor(header, offset, label, expectedEntrySize) {
  const descriptor = {
    offset: header.readUInt32LE(offset),
    numEntries: header.readUInt32LE(offset + 4),
    entrySize: header.readUInt32LE(offset + 8),
  };
  if (descriptor.entrySize !== expectedEntrySize) throw new Error(`${label}表项长度无效`);
  const byteLength = descriptor.numEntries * descriptor.entrySize;
  if (!Number.isSafeInteger(byteLength)) throw new Error(`${label}表长度溢出`);
  descriptor.byteLength = byteLength;
  return descriptor;
}

function validateDescriptor(descriptor, tablesSize, label) {
  if (descriptor.offset > tablesSize || descriptor.byteLength > tablesSize - descriptor.offset) {
    throw new Error(`${label}表越界`);
  }
}

export function parseSuperMetadataSlot(buffer, geometry, slotNumber) {
  if (!Number.isInteger(slotNumber) || slotNumber < 0 || slotNumber >= geometry.metadataSlotCount) throw new Error("super 元数据槽位无效");
  const metadataOffset = geometry.primaryMetadataOffset + geometry.metadataMaxSize * slotNumber;
  if (metadataOffset + 128 > buffer.length) throw new Error(`super 元数据槽位 ${slotNumber} 不完整`);
  const headerSize = buffer.readUInt32LE(metadataOffset + 8);
  if (headerSize < 128 || headerSize > geometry.metadataMaxSize || metadataOffset + headerSize > buffer.length) throw new Error("super 元数据头长度无效");
  const header = buffer.subarray(metadataOffset, metadataOffset + headerSize);
  if (header.readUInt32LE(0) !== HEADER_MAGIC) throw new Error("super 元数据头 magic 无效");
  const majorVersion = header.readUInt16LE(4);
  const minorVersion = header.readUInt16LE(6);
  if (majorVersion !== 10 || minorVersion > 2) throw new Error(`不支持的 super 元数据版本 ${majorVersion}.${minorVersion}`);
  if (!checksumMatches(header.subarray(12, 44), header, 12, 32)) throw new Error("super 元数据头 SHA-256 校验失败");
  const tablesSize = header.readUInt32LE(44);
  if (tablesSize > geometry.metadataMaxSize - headerSize || metadataOffset + headerSize + tablesSize > buffer.length) throw new Error("super 元数据表不完整");
  const tables = buffer.subarray(metadataOffset + headerSize, metadataOffset + headerSize + tablesSize);
  if (!timingSafeEqual(header.subarray(48, 80), sha256(tables))) throw new Error("super 元数据表 SHA-256 校验失败");

  const descriptors = {
    partitions: parseDescriptor(header, 80, "逻辑分区", PARTITION_ENTRY_SIZE),
    extents: parseDescriptor(header, 92, "extent", EXTENT_ENTRY_SIZE),
    groups: parseDescriptor(header, 104, "分组", GROUP_ENTRY_SIZE),
    blockDevices: parseDescriptor(header, 116, "块设备", BLOCK_DEVICE_ENTRY_SIZE),
  };
  for (const [name, descriptor] of Object.entries(descriptors)) validateDescriptor(descriptor, tablesSize, name);

  const blockDevices = [];
  for (let index = 0; index < descriptors.blockDevices.numEntries; index += 1) {
    const offset = descriptors.blockDevices.offset + index * descriptors.blockDevices.entrySize;
    const source = tables.subarray(offset, offset + descriptors.blockDevices.entrySize);
    const flags = source.readUInt32LE(60);
    const baseName = readFixedAscii(source.subarray(24, 60));
    blockDevices.push({
      index,
      firstLogicalSector: readUInt64Safe(source, 0, "first_logical_sector"),
      sizeBytes: readUInt64Safe(source, 16, "块设备大小"),
      name: flags & BLOCK_DEVICE_SLOT_SUFFIXED ? `${baseName}${slotSuffix(slotNumber)}` : baseName,
      flags,
    });
  }
  if (blockDevices.length === 0) throw new Error("super 元数据未声明块设备");

  const extents = [];
  for (let index = 0; index < descriptors.extents.numEntries; index += 1) {
    const offset = descriptors.extents.offset + index * descriptors.extents.entrySize;
    const source = tables.subarray(offset, offset + descriptors.extents.entrySize);
    const targetType = source.readUInt32LE(8);
    const targetSource = source.readUInt32LE(20);
    if (![0, 1].includes(targetType)) throw new Error(`逻辑 extent ${index} 的 target_type 无效`);
    if (targetType === 0 && targetSource >= blockDevices.length) throw new Error(`逻辑 extent ${index} 的块设备索引越界`);
    extents.push({
      index,
      numSectors512: readUInt64Safe(source, 0, "extent 长度"),
      targetType,
      targetData512: readUInt64Safe(source, 12, "extent 起始扇区"),
      targetSource,
      blockDeviceName: targetType === 0 ? blockDevices[targetSource].name : null,
    });
  }

  const partitions = [];
  for (let index = 0; index < descriptors.partitions.numEntries; index += 1) {
    const offset = descriptors.partitions.offset + index * descriptors.partitions.entrySize;
    const source = tables.subarray(offset, offset + descriptors.partitions.entrySize);
    const baseName = readFixedAscii(source.subarray(0, 36));
    const attributes = source.readUInt32LE(36);
    const firstExtentIndex = source.readUInt32LE(40);
    const numExtents = source.readUInt32LE(44);
    if (!numExtents || firstExtentIndex + numExtents > extents.length) throw new Error(`逻辑分区 ${baseName} 的 extent 范围无效`);
    const partitionExtents = extents.slice(firstExtentIndex, firstExtentIndex + numExtents);
    partitions.push({
      index: index + 1,
      name: attributes & PARTITION_ATTR_SLOT_SUFFIXED ? `${baseName}${slotSuffix(slotNumber)}` : baseName,
      attributes,
      disabled: Boolean(attributes & PARTITION_ATTR_DISABLED),
      slotNumber,
      sizeBytes: partitionExtents.reduce((sum, extent) => sum + extent.numSectors512 * LOGICAL_SECTOR_SIZE, 0),
      extents: partitionExtents,
    });
  }

  return { slotNumber, majorVersion, minorVersion, geometry, blockDevices, partitions };
}

export function parseAllSuperMetadata(buffer) {
  const geometry = parseSuperGeometry(buffer);
  if (buffer.length < geometry.requiredPrefixBytes) throw new Error(`super 元数据前缀不足，需要至少 ${geometry.requiredPrefixBytes} 字节`);
  const slots = [];
  const failures = [];
  for (let slotNumber = 0; slotNumber < geometry.metadataSlotCount; slotNumber += 1) {
    try {
      slots.push(parseSuperMetadataSlot(buffer, geometry, slotNumber));
    } catch (error) {
      failures.push(`槽位 ${slotNumber}: ${error.message}`);
    }
  }
  if (slots.length === 0) throw new Error(`无法解析任何 super 元数据槽位：${failures.join("；")}`);
  const partitions = new Map();
  for (const slot of slots) {
    for (const partition of slot.partitions) {
      const current = partitions.get(partition.name);
      if (!current) partitions.set(partition.name, { ...partition, metadataSlots: [slot.slotNumber] });
      else if (!current.metadataSlots.includes(slot.slotNumber)) current.metadataSlots.push(slot.slotNumber);
    }
  }
  return { geometry, slots, partitions: [...partitions.values()], failures };
}

export const SUPER_METADATA_CONSTANTS = Object.freeze({
  GEOMETRY_MAGIC,
  HEADER_MAGIC,
  GEOMETRY_SIZE,
  RESERVED_BYTES,
  LOGICAL_SECTOR_SIZE,
});
