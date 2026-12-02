import { createHash } from 'node:crypto';

// AOSP liblp metadata_format.h, revision a3b721a32242006b59cb12bd62c9133632af3a2d.
// This codec deliberately performs no file or device I/O.
const SECTOR = 512;
const GEOMETRY_START = 4096;
const GEOMETRY_BYTES = 4096;
const METADATA_START = 12288;
const GEOMETRY_MAGIC = 0x616c4467;
const HEADER_MAGIC = 0x414c5030;
const MAX_METADATA = 16 * 1024 * 1024;
const MAX_PREFIX = 128 * 1024 * 1024;
const TABLES = [['partitions', 52], ['extents', 24], ['groups', 48], ['blockDevices', 64]];

function fail(code, message) { throw Object.assign(new Error(message), { code: `LP_${code}` }); }
function requireValue(condition, code, message) { if (!condition) fail(code, message); }
function integer(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER, multiple = 1 } = {}) {
  requireValue(Number.isSafeInteger(value) && value >= min && value <= max && value % multiple === 0,
    'INVALID_NUMBER', `${label} must be a safe integer in [${min}, ${max}] aligned to ${multiple}`);
  return value;
}
function add(a, b, label = 'sum') { return integer(a + b, label); }
function multiply(a, b, label = 'product') { return integer(a * b, label); }
function uint64(buffer, offset, label) {
  const value = buffer.readBigUInt64LE(offset);
  requireValue(value <= BigInt(Number.MAX_SAFE_INTEGER), 'UNSAFE_INTEGER', `${label} exceeds JavaScript safe integer range`);
  return Number(value);
}
function sha(buffer) { return createHash('sha256').update(buffer).digest(); }
function hash(buffer) { return sha(buffer).toString('hex'); }
function checkedChecksum(buffer, offset, expected, label) {
  const copy = Buffer.from(buffer);
  copy.fill(0, offset, offset + 32);
  requireValue(sha(copy).equals(expected), 'CHECKSUM', `${label} SHA-256 mismatch`);
}
function name(value, label) {
  requireValue(typeof value === 'string' && /^[A-Za-z0-9_]{1,36}$/.test(value), 'INVALID_NAME', `${label} must contain 1–36 ASCII letters, digits, or underscores`);
  return value;
}
function readName(buffer, offset, label) {
  const bytes = buffer.subarray(offset, offset + 36);
  const nul = bytes.indexOf(0);
  if (nul !== -1) requireValue(bytes.subarray(nul).every(byte => byte === 0), 'INVALID_NAME', `${label} has nonzero bytes after its NUL terminator`);
  return name(bytes.subarray(0, nul === -1 ? 36 : nul).toString('latin1'), label);
}
function uniqueNames(items, label) {
  const names = new Set();
  for (const item of items) {
    requireValue(!names.has(item.name), 'DUPLICATE_NAME', `Duplicate ${label} name: ${item.name}`);
    names.add(item.name);
  }
}
function errorInfo(error) { return { code: error.code ?? 'LP_INVALID_METADATA', message: error.message }; }
function parseGeometryCopy(prefix, offset) {
  const bytes = prefix.subarray(offset, offset + GEOMETRY_BYTES);
  requireValue(bytes.length === GEOMETRY_BYTES, 'TRUNCATED', 'Geometry block is truncated');
  requireValue(bytes.readUInt32LE(0) === GEOMETRY_MAGIC, 'GEOMETRY_MAGIC', 'LP geometry magic is invalid');
  requireValue(bytes.readUInt32LE(4) === 52, 'GEOMETRY_SIZE', 'Unsupported LP geometry structure size');
  checkedChecksum(bytes.subarray(0, 52), 8, bytes.subarray(8, 40), 'Geometry');
  const metadataMaxSize = integer(bytes.readUInt32LE(40), 'metadataMaxSize', { min: 512, max: MAX_METADATA, multiple: 512 });
  const metadataSlotCount = integer(bytes.readUInt32LE(44), 'metadataSlotCount', { min: 1, max: 32 });
  const logicalBlockSize = integer(bytes.readUInt32LE(48), 'logicalBlockSize', { min: 512, max: 0xffffffff, multiple: 512 });
  const metadataRegionSize = integer(METADATA_START + 2 * metadataMaxSize * metadataSlotCount, 'metadataRegionSize', { max: MAX_PREFIX });
  return { metadataMaxSize, metadataSlotCount, logicalBlockSize, metadataRegionSize, sha256: hash(bytes.subarray(0, 52)) };
}

/** Read the complete geometry area (first 12288 image bytes). Never guesses a damaged copy. */
export function readLpGeometry(prefix) {
  requireValue(Buffer.isBuffer(prefix), 'INVALID_INPUT', 'LP prefix must be a Buffer');
  requireValue(prefix.length >= METADATA_START, 'TRUNCATED', 'Both geometry blocks must be present');
  const copies = {};
  const warnings = [];
  for (const [copy, offset] of [['primary', GEOMETRY_START], ['backup', GEOMETRY_START + GEOMETRY_BYTES]]) {
    try { copies[copy] = { valid: true, offset, ...parseGeometryCopy(prefix, offset) }; }
    catch (error) { copies[copy] = { valid: false, offset, error: errorInfo(error) }; }
  }
  requireValue(copies.primary.valid || copies.backup.valid, 'GEOMETRY_INVALID', 'Neither LP geometry copy is valid');
  if (copies.primary.valid && copies.backup.valid) {
    requireValue(copies.primary.sha256 === copies.backup.sha256, 'GEOMETRY_CONFLICT', 'Valid LP geometry copies disagree');
  } else {
    warnings.push({ code: 'LP_GEOMETRY_REDUNDANCY_LOST', message: 'Only one geometry copy is valid', copy: copies.primary.valid ? 'backup' : 'primary' });
  }
  const selectedCopy = copies.primary.valid ? 'primary' : 'backup';
  const { metadataMaxSize, metadataSlotCount, logicalBlockSize, metadataRegionSize } = copies[selectedCopy];
  return { metadataMaxSize, metadataSlotCount, logicalBlockSize, metadataRegionSize, selectedCopy, copies, warnings };
}

function parseMetadataCopy(bytes, geometry, imageSize) {
  requireValue(bytes.length === geometry.metadataMaxSize && bytes.length >= 128, 'TRUNCATED', 'Metadata copy is truncated');
  requireValue(bytes.readUInt32LE(0) === HEADER_MAGIC, 'HEADER_MAGIC', 'LP metadata header magic is invalid');
  const majorVersion = bytes.readUInt16LE(4), minorVersion = bytes.readUInt16LE(6);
  requireValue(majorVersion === 10 && minorVersion <= 2, 'VERSION_UNSUPPORTED', `Unsupported LP version ${majorVersion}.${minorVersion}`);
  const headerSize = bytes.readUInt32LE(8), expectedSize = minorVersion === 2 ? 256 : 128;
  requireValue(headerSize === expectedSize, 'HEADER_SIZE', 'LP header size does not match its version');
  const header = bytes.subarray(0, headerSize);
  checkedChecksum(header, 12, bytes.subarray(12, 44), 'Metadata header');
  const tablesSize = bytes.readUInt32LE(44);
  requireValue(headerSize + tablesSize <= bytes.length, 'TABLE_BOUNDS', 'LP metadata tables exceed their metadata slot');
  const tables = bytes.subarray(headerSize, headerSize + tablesSize);
  requireValue(sha(tables).equals(bytes.subarray(48, 80)), 'CHECKSUM', 'Metadata tables SHA-256 mismatch');
  const flags = minorVersion === 2 ? bytes.readUInt32LE(128) : 0;
  if (minorVersion === 2) requireValue(bytes.subarray(132, 256).every(byte => byte === 0), 'HEADER_RESERVED', 'Expanded header reserved bytes are not zero');
  const descriptors = {};
  const ranges = [];
  for (const [i, [kind, entrySize]] of TABLES.entries()) {
    const at = 80 + i * 12;
    const offset = bytes.readUInt32LE(at), count = bytes.readUInt32LE(at + 4), actualSize = bytes.readUInt32LE(at + 8);
    requireValue(actualSize === entrySize, 'ENTRY_SIZE', `Unsupported ${kind} entry size`);
    const length = multiply(count, entrySize);
    requireValue(length <= 0x7fffffff && offset <= tablesSize && length <= tablesSize - offset, 'TABLE_BOUNDS', `${kind} table is outside tables_size`);
    descriptors[kind] = { offset, count, entrySize };
    if (length) ranges.push({ start: offset, end: offset + length });
  }
  ranges.sort((a, b) => a.start - b.start);
  let tableEnd = 0;
  for (const range of ranges) {
    requireValue(range.start === tableEnd, 'TABLE_OVERLAP', 'LP descriptor tables overlap or leave an unaccounted gap');
    tableEnd = range.end;
  }
  requireValue(tableEnd === tablesSize, 'TABLE_BOUNDS', 'LP tables_size contains unaccounted bytes');
  function entries(kind, parse) {
    const descriptor = descriptors[kind];
    return Array.from({ length: descriptor.count }, (_, index) => parse(tables, descriptor.offset + index * descriptor.entrySize, index));
  }
  const groups = entries('groups', (data, offset) => {
    const group = { name: readName(data, offset, 'Group'), flags: data.readUInt32LE(offset + 36), maximumSize: uint64(data, offset + 40, 'Group maximumSize') };
    requireValue((group.flags & ~1) === 0, 'GROUP_FLAGS', 'Unknown group flags');
    integer(group.maximumSize, 'Group maximumSize', { multiple: SECTOR });
    return group;
  });
  uniqueNames(groups, 'group');
  requireValue(groups.some(group => group.name === 'default' && group.maximumSize === 0 && group.flags === 0), 'DEFAULT_GROUP', 'LP metadata requires an unlimited, unsuffixed default group');
  const blockDevices = entries('blockDevices', (data, offset) => {
    const device = {
      firstLogicalSector: uint64(data, offset, 'First logical sector'), alignment: data.readUInt32LE(offset + 8), alignmentOffset: data.readUInt32LE(offset + 12),
      sizeBytes: uint64(data, offset + 16, 'Block device size'), name: readName(data, offset + 24, 'Block device'), flags: data.readUInt32LE(offset + 60),
    };
    integer(device.sizeBytes, 'Block device size', { min: geometry.logicalBlockSize, multiple: geometry.logicalBlockSize });
    integer(device.alignment, 'Device alignment', { max: 0xffffffff, multiple: SECTOR });
    integer(device.alignmentOffset, 'Device alignment offset', { max: 0xffffffff, multiple: SECTOR });
    requireValue(device.alignment === 0 ? device.alignmentOffset === 0 : device.alignmentOffset < device.alignment, 'ALIGNMENT', 'Device alignment offset must be smaller than its alignment');
    requireValue((device.flags & ~1) === 0, 'DEVICE_FLAGS', 'Unknown block device flags');
    requireValue(device.firstLogicalSector > 0 && multiply(device.firstLogicalSector, SECTOR) < device.sizeBytes, 'DEVICE_BOUNDS', 'Device first logical sector is outside the block device');
    return device;
  });
  requireValue(blockDevices.length > 0, 'NO_BLOCK_DEVICE', 'LP metadata contains no block device');
  uniqueNames(blockDevices, 'block device');
  requireValue(blockDevices[0].sizeBytes === imageSize, 'IMAGE_SIZE', 'Image size differs from the first block device size');
  requireValue(multiply(blockDevices[0].firstLogicalSector, SECTOR) >= geometry.metadataRegionSize, 'RESERVED_OVERLAP', 'First logical sector overlaps reserved geometry or metadata slots');
  const extents = entries('extents', (data, offset) => {
    const numSectors = uint64(data, offset, 'Extent sector count'), targetType = data.readUInt32LE(offset + 8), startSector = uint64(data, offset + 12, 'Extent physical sector'), targetSource = data.readUInt32LE(offset + 20);
    requireValue(targetType === 0 || targetType === 1, 'EXTENT_TYPE', 'Unsupported LP extent target type');
    const lengthBytes = multiply(numSectors, SECTOR);
    integer(lengthBytes, 'Extent length', { min: geometry.logicalBlockSize, multiple: geometry.logicalBlockSize });
    if (targetType === 1) {
      requireValue(startSector === 0 && targetSource === 0, 'ZERO_EXTENT', 'ZERO extents must have zero target_data and target_source');
    } else {
      const device = blockDevices[targetSource];
      requireValue(Boolean(device), 'EXTENT_SOURCE', 'Extent references a missing block device');
      const offsetBytes = multiply(startSector, SECTOR);
      requireValue(startSector >= device.firstLogicalSector && offsetBytes <= device.sizeBytes && lengthBytes <= device.sizeBytes - offsetBytes, 'EXTENT_BOUNDS', 'Linear extent exceeds its block device data area');
      // Physical sectors are the format's unit. The alignment fields describe optimal
      // placement, not a mandate for every fragmented extent to start on a 1 MiB boundary.
      integer(offsetBytes, 'Extent physical offset', { multiple: geometry.logicalBlockSize });
    }
    return { type: targetType === 0 ? 'linear' : 'zero', startSector, numSectors, targetSource };
  });
  const extentOwners = new Set(), physical = [];
  const partitions = entries('partitions', (data, offset, partitionIndex) => {
    const partitionName = readName(data, offset, 'Partition'), attributes = data.readUInt32LE(offset + 36);
    const allowedAttributes = minorVersion === 0 ? 3 : 15;
    requireValue((attributes & ~allowedAttributes) === 0, 'PARTITION_ATTRIBUTES', 'Partition attributes are unknown or incompatible with the metadata version');
    const first = data.readUInt32LE(offset + 40), count = data.readUInt32LE(offset + 44), groupIndex = data.readUInt32LE(offset + 48);
    requireValue(first <= extents.length && count <= extents.length - first, 'EXTENT_INDEX', 'Partition extent index range is invalid');
    requireValue(groupIndex < groups.length, 'GROUP_INDEX', 'Partition references a missing group');
    let sizeBytes = 0;
    const partitionExtents = [];
    for (let index = first; index < first + count; index++) {
      requireValue(!extentOwners.has(index), 'SHARED_EXTENT', 'An extent table entry belongs to more than one partition');
      extentOwners.add(index);
      const extent = extents[index];
      const length = multiply(extent.numSectors, SECTOR);
      partitionExtents.push({ ...extent, partitionOffsetBytes: sizeBytes });
      if (extent.type === 'linear') physical.push({ source: extent.targetSource, start: extent.startSector, end: add(extent.startSector, extent.numSectors), partitionIndex });
      sizeBytes = add(sizeBytes, length, 'Partition size');
    }
    return { name: partitionName, attributes, groupName: groups[groupIndex].name, sizeBytes, extents: partitionExtents };
  });
  uniqueNames(partitions, 'partition');
  requireValue(extentOwners.size === extents.length, 'UNOWNED_EXTENT', 'Extent table contains entries that belong to no partition');
  physical.sort((a, b) => a.source - b.source || a.start - b.start);
  for (let index = 1; index < physical.length; index++) {
    requireValue(physical[index].source !== physical[index - 1].source || physical[index].start >= physical[index - 1].end, 'PHYSICAL_OVERLAP', 'Linear extents overlap within or between partitions');
  }
  for (const group of groups) {
    group.usedBytes = partitions.filter(partition => partition.groupName === group.name).reduce((sum, partition) => add(sum, partition.sizeBytes, 'Group used bytes'), 0);
    requireValue(!group.maximumSize || group.usedBytes <= group.maximumSize, 'GROUP_CAPACITY', `Partitions exceed group ${group.name} maximum size`);
    const allocatable = blockDevices.reduce((sum, device) => add(sum, device.sizeBytes - multiply(device.firstLogicalSector, SECTOR), 'Allocatable device bytes'), 0);
    requireValue(group.maximumSize <= allocatable, 'GROUP_CAPACITY', `Group ${group.name} maximum size exceeds all allocatable device space`);
  }
  return { version: `${majorVersion}.${minorVersion}`, majorVersion, minorVersion, headerSize, headerFlags: flags, tablesSize, descriptors, groups, blockDevices, partitions, metadataSha256: hash(bytes.subarray(0, headerSize + tablesSize)) };
}

/** Parse full reserved+geometry+metadata prefix; imageSize is expanded disk size, not prefix size. */
export function parseLpImageMetadata(prefix, { imageSize, slotNumber = 0 } = {}) {
  const geometry = readLpGeometry(prefix);
  integer(imageSize, 'imageSize', { min: geometry.metadataRegionSize, multiple: SECTOR });
  integer(slotNumber, 'slotNumber', { max: geometry.metadataSlotCount - 1 });
  requireValue(prefix.length >= geometry.metadataRegionSize, 'TRUNCATED', 'Not all primary and backup metadata slots are present');
  const slots = [], warnings = [...geometry.warnings];
  let selected;
  for (let slot = 0; slot < geometry.metadataSlotCount; slot++) {
    const copies = {}, parsed = {};
    for (const [copy, base] of [['primary', METADATA_START], ['backup', METADATA_START + geometry.metadataMaxSize * geometry.metadataSlotCount]]) {
      const offset = base + slot * geometry.metadataMaxSize;
      try {
        parsed[copy] = parseMetadataCopy(prefix.subarray(offset, offset + geometry.metadataMaxSize), geometry, imageSize);
        copies[copy] = { valid: true, offset, metadataSha256: parsed[copy].metadataSha256, version: parsed[copy].version };
      } catch (error) { copies[copy] = { valid: false, offset, error: errorInfo(error) }; }
    }
    const conflict = copies.primary.valid && copies.backup.valid && copies.primary.metadataSha256 !== copies.backup.metadataSha256;
    const valid = !conflict && (copies.primary.valid || copies.backup.valid);
    const selectedCopy = valid ? (copies.primary.valid ? 'primary' : 'backup') : null;
    slots.push({ slotNumber: slot, valid, selectedCopy, conflict, copies });
    if (!valid) warnings.push({ code: conflict ? 'LP_METADATA_COPY_CONFLICT' : 'LP_SLOT_INVALID', slotNumber: slot, message: conflict ? 'Valid primary and backup metadata differ; no copy was guessed' : 'Neither metadata copy is valid' });
    else if (!copies.primary.valid || !copies.backup.valid) warnings.push({ code: 'LP_METADATA_REDUNDANCY_LOST', slotNumber: slot, copy: copies.primary.valid ? 'backup' : 'primary', message: 'Only one metadata copy is valid' });
    if (slot === slotNumber) {
      requireValue(valid, conflict ? 'METADATA_COPY_CONFLICT' : 'SELECTED_SLOT_INVALID', `Selected metadata slot ${slot} is not consistently valid: ${JSON.stringify(copies)}`);
      selected = parsed[selectedCopy];
    }
  }
  if (selected.headerFlags & ~3) warnings.push({ code: 'LP_UNKNOWN_INFORMATIONAL_HEADER_FLAGS', message: 'Unknown informational header flags are preserved', flags: selected.headerFlags });
  if (selected.partitions.some(partition => partition.attributes & 2) || selected.groups.some(group => group.flags & 1) || selected.blockDevices.some(device => device.flags & 1)) warnings.push({ code: 'LP_SLOT_SUFFIX_REQUIRES_CONTEXT', message: 'Names are the stored names; retrofit slot suffix flags are preserved and are not silently applied' });
  return { geometry, selectedSlot: slotNumber, selectedCopy: slots[slotNumber].selectedCopy, slots, copies: slots[slotNumber].copies, warnings, ...selected,
    validation: { geometryCopiesValid: Object.values(geometry.copies).every(copy => copy.valid), selectedMetadataCopiesValid: Object.values(slots[slotNumber].copies).every(copy => copy.valid), allSlotsValid: slots.every(slot => slot.valid), checksumsVerified: true } };
}

function align(value, unit) { return integer(Math.ceil(value / unit) * unit, 'Aligned offset'); }
function encodeName(buffer, offset, value) { buffer.write(name(value, 'Name'), offset, 36, 'ascii'); }
function write64(buffer, offset, value) { buffer.writeBigUInt64LE(BigInt(value), offset); }

/** Construct one complete physical super layout. File content is supplied by the caller at placements. */
export function buildLpLayout(options = {}) {
  const metadataMaxSize = integer(options.metadataMaxSize ?? 65536, 'metadataMaxSize', { min: 512, max: MAX_METADATA, multiple: SECTOR });
  const metadataSlotCount = integer(options.metadataSlotCount ?? 2, 'metadataSlotCount', { min: 1, max: 32 });
  const logicalBlockSize = integer(options.logicalBlockSize ?? 4096, 'logicalBlockSize', { min: SECTOR, max: 0xffffffff, multiple: SECTOR });
  const metadataRegionSize = integer(METADATA_START + metadataMaxSize * metadataSlotCount * 2, 'metadataRegionSize', { max: MAX_PREFIX });
  const minorVersion = integer(options.minorVersion ?? 0, 'minorVersion', { max: 2 });
  const headerFlags = integer(options.headerFlags ?? 0, 'headerFlags', { max: 3 });
  requireValue(minorVersion === 2 || headerFlags === 0, 'HEADER_FLAGS', 'Header flags require LP version 10.2');
  const inputDevices = options.blockDevices ?? (options.deviceSize ? [{ name: 'super', sizeBytes: options.deviceSize }] : []);
  requireValue(Array.isArray(inputDevices) && inputDevices.length === 1, 'MULTI_DEVICE_UNSUPPORTED', 'Full Super construction requires exactly one block device');
  const inputDevice = inputDevices[0];
  const imageSize = integer(inputDevice.sizeBytes, 'Block device size', { min: logicalBlockSize, multiple: logicalBlockSize });
  if (options.deviceSize !== undefined) requireValue(options.deviceSize === imageSize, 'IMAGE_SIZE', 'deviceSize disagrees with the block device size');
  if (inputDevice.blockSize !== undefined) requireValue(inputDevice.blockSize === logicalBlockSize, 'LOGICAL_BLOCK_SIZE', 'Block device blockSize disagrees with logicalBlockSize');
  requireValue((inputDevice.flags ?? 0) === 0, 'DEVICE_FLAGS_UNSUPPORTED', 'Full Super construction does not apply retrofit device suffix flags');
  const alignment = integer(inputDevice.alignment ?? options.alignment ?? 1048576, 'alignment', { max: 0xffffffff, multiple: SECTOR });
  const alignmentOffset = integer(inputDevice.alignmentOffset ?? 0, 'alignmentOffset', { max: 0xffffffff, multiple: SECTOR });
  requireValue(alignmentOffset === 0, 'ALIGNMENT_OFFSET_UNSUPPORTED', 'Construction requires zero alignment offset; nonzero offsets are preserved only during analysis');
  requireValue(!alignment || alignment % logicalBlockSize === 0, 'ALIGNMENT', 'Construction alignment must be a multiple of logicalBlockSize');
  const firstOffset = align(metadataRegionSize, alignment || logicalBlockSize);
  requireValue(firstOffset <= imageSize - logicalBlockSize, 'DEVICE_TOO_SMALL', 'Super device has no logical block remaining after metadata reservation and alignment');
  const blockDevice = { name: name(inputDevice.name ?? 'super', 'Block device name'), sizeBytes: imageSize, alignment, alignmentOffset, firstLogicalSector: firstOffset / SECTOR, flags: 0 };
  requireValue(Array.isArray(options.groups ?? []), 'INVALID_INPUT', 'groups must be an array');
  const groups = (options.groups ?? []).map(group => {
    requireValue((group.flags ?? 0) === 0, 'GROUP_FLAGS_UNSUPPORTED', 'Full Super construction does not apply group slot suffix flags');
    return { name: name(group.name, 'Group name'), maximumSize: integer(group.maximumSize ?? 0, 'Group maximumSize', { multiple: SECTOR }), flags: 0 };
  });
  if (!groups.some(group => group.name === 'default')) groups.unshift({ name: 'default', maximumSize: 0, flags: 0 });
  uniqueNames(groups, 'group');
  requireValue(groups.find(group => group.name === 'default').maximumSize === 0, 'DEFAULT_GROUP', 'Default group must be unlimited');
  const allocatableSize = imageSize - firstOffset;
  for (const group of groups) requireValue(group.maximumSize <= allocatableSize, 'GROUP_CAPACITY', `Group ${group.name} maximumSize exceeds allocatable device space`);
  requireValue(Array.isArray(options.partitions), 'INVALID_INPUT', 'partitions must be an array');
  const partitions = [], placements = [], extents = [];
  let cursor = firstOffset;
  for (const input of options.partitions) {
    const partitionName = name(input.name, 'Partition name'), sizeBytes = integer(input.sizeBytes, 'Partition sizeBytes', { multiple: logicalBlockSize });
    const attributes = integer(input.attributes ?? 0, 'Partition attributes', { max: 1 });
    const groupName = input.groupName ?? 'default', groupIndex = groups.findIndex(group => group.name === groupName);
    requireValue(groupIndex !== -1, 'GROUP_INDEX', `Unknown partition group: ${groupName}`);
    const firstExtentIndex = extents.length;
    if (sizeBytes) {
      cursor = align(cursor, alignment || logicalBlockSize);
      requireValue(cursor <= imageSize && sizeBytes <= imageSize - cursor, 'CAPACITY', `Partition ${partitionName} does not fit in Super`);
      placements.push({ partitionName, partitionOffsetBytes: 0, offsetBytes: cursor, lengthBytes: sizeBytes, sourceIndex: 0 });
      extents.push({ type: 'linear', startSector: cursor / SECTOR, numSectors: sizeBytes / SECTOR, targetSource: 0 });
      cursor = add(cursor, sizeBytes);
    }
    partitions.push({ name: partitionName, sizeBytes, attributes, groupName, groupIndex, firstExtentIndex, extentCount: sizeBytes ? 1 : 0 });
  }
  uniqueNames(partitions, 'partition');
  for (const group of groups) {
    const used = partitions.filter(partition => partition.groupName === group.name).reduce((sum, partition) => add(sum, partition.sizeBytes), 0);
    requireValue(!group.maximumSize || used <= group.maximumSize, 'GROUP_CAPACITY', `Partitions exceed group ${group.name} maximum size`);
  }
  const tableSizes = [partitions.length * 52, extents.length * 24, groups.length * 48, 64];
  const tablesSize = tableSizes.reduce((a, b) => a + b, 0), headerSize = minorVersion === 2 ? 256 : 128;
  requireValue(headerSize + tablesSize <= metadataMaxSize, 'METADATA_CAPACITY', 'Serialized tables exceed metadataMaxSize');
  const metadata = Buffer.alloc(headerSize + tablesSize);
  metadata.writeUInt32LE(HEADER_MAGIC, 0); metadata.writeUInt16LE(10, 4); metadata.writeUInt16LE(minorVersion, 6);
  metadata.writeUInt32LE(headerSize, 8); metadata.writeUInt32LE(tablesSize, 44);
  if (minorVersion === 2) metadata.writeUInt32LE(headerFlags, 128);
  let tableOffset = 0;
  for (const [index, [, entrySize]] of TABLES.entries()) {
    const at = 80 + index * 12;
    metadata.writeUInt32LE(tableOffset, at); metadata.writeUInt32LE(tableSizes[index] / entrySize, at + 4); metadata.writeUInt32LE(entrySize, at + 8);
    tableOffset += tableSizes[index];
  }
  let at = headerSize;
  for (const partition of partitions) {
    encodeName(metadata, at, partition.name); metadata.writeUInt32LE(partition.attributes, at + 36);
    metadata.writeUInt32LE(partition.firstExtentIndex, at + 40); metadata.writeUInt32LE(partition.extentCount, at + 44); metadata.writeUInt32LE(partition.groupIndex, at + 48); at += 52;
  }
  for (const extent of extents) { write64(metadata, at, extent.numSectors); metadata.writeUInt32LE(0, at + 8); write64(metadata, at + 12, extent.startSector); metadata.writeUInt32LE(0, at + 20); at += 24; }
  for (const group of groups) { encodeName(metadata, at, group.name); write64(metadata, at + 40, group.maximumSize); at += 48; }
  write64(metadata, at, blockDevice.firstLogicalSector); metadata.writeUInt32LE(alignment, at + 8); metadata.writeUInt32LE(alignmentOffset, at + 12); write64(metadata, at + 16, imageSize); encodeName(metadata, at + 24, blockDevice.name);
  sha(metadata.subarray(headerSize)).copy(metadata, 48); sha(metadata.subarray(0, headerSize)).copy(metadata, 12);
  const geometryBytes = Buffer.alloc(GEOMETRY_BYTES);
  geometryBytes.writeUInt32LE(GEOMETRY_MAGIC, 0); geometryBytes.writeUInt32LE(52, 4); geometryBytes.writeUInt32LE(metadataMaxSize, 40); geometryBytes.writeUInt32LE(metadataSlotCount, 44); geometryBytes.writeUInt32LE(logicalBlockSize, 48); sha(geometryBytes.subarray(0, 52)).copy(geometryBytes, 8);
  const prefix = Buffer.alloc(metadataRegionSize);
  geometryBytes.copy(prefix, GEOMETRY_START); geometryBytes.copy(prefix, GEOMETRY_START + GEOMETRY_BYTES);
  for (let slot = 0; slot < metadataSlotCount; slot++) {
    metadata.copy(prefix, METADATA_START + slot * metadataMaxSize);
    metadata.copy(prefix, METADATA_START + (slot + metadataSlotCount) * metadataMaxSize);
  }
  const parsed = parseLpImageMetadata(prefix, { imageSize });
  return { prefix, imageSize, geometry: parsed.geometry, partitions: parsed.partitions, placements, metadata: parsed, allocatedEndBytes: cursor, allocatableSize };
}
