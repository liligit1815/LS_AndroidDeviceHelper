// Read-only GPT validation. No guessed geometry, repairs or generated headers.
const MAX_ARRAY = 16 * 1024 * 1024;
const fail = (code, message) => Object.assign(new Error(message), {code: `ADB_GPT_${code}`});
const zeros = bytes => bytes.every(byte => byte === 0);
const table = Array.from({length: 256}, (_, value) => { for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
export function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = table[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function geometry(sectorSize, totalSectors) {
  if (![512, 4096].includes(sectorSize) || !Number.isSafeInteger(totalSectors) || totalSectors < 6 || !Number.isSafeInteger(totalSectors * sectorSize)) throw fail('GEOMETRY', 'GPT 磁盘逻辑块大小或总容量无效');
}
function uint64(bytes, offset) {
  const value = bytes.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw fail('GEOMETRY', 'GPT LBA 超出安全整数范围');
  return Number(value);
}
export function gptGuid(bytes) {
  if (bytes.length !== 16) throw fail('GUID', 'GUID 长度无效');
  return [bytes.readUInt32LE(0).toString(16).padStart(8, '0'), bytes.readUInt16LE(4).toString(16).padStart(4, '0'), bytes.readUInt16LE(6).toString(16).padStart(4, '0'), bytes.subarray(8, 10).toString('hex'), bytes.subarray(10).toString('hex')].join('-');
}
export function parseGptHeader(headerSector, {sectorSize, totalSectors, role} = {}) {
  geometry(sectorSize, totalSectors);
  if (!Buffer.isBuffer(headerSector) || headerSector.length !== sectorSize || !['primary', 'backup'].includes(role)) throw fail('HEADER', 'GPT Header 长度或角色无效');
  if (headerSector.subarray(0, 8).toString('ascii') !== 'EFI PART') throw fail('SIGNATURE', 'GPT Header 签名无效');
  const revision = headerSector.readUInt32LE(8), headerSize = headerSector.readUInt32LE(12), headerCrc32 = headerSector.readUInt32LE(16);
  if (revision !== 0x10000 || headerSize < 92 || headerSize > sectorSize || headerSector.readUInt32LE(20) !== 0 || !zeros(headerSector.subarray(92))) throw fail('HEADER', 'GPT Header 版本、保留字段或大小不受支持');
  const forCrc = Buffer.from(headerSector.subarray(0, headerSize)); forCrc.writeUInt32LE(0, 16);
  if (crc32(forCrc) !== headerCrc32) throw fail('HEADER_CRC', `${role} GPT Header CRC32 不匹配`);
  const currentLba = uint64(headerSector, 24), backupLba = uint64(headerSector, 32), firstUsableLba = uint64(headerSector, 40), lastUsableLba = uint64(headerSector, 48);
  const entryArrayLba = uint64(headerSector, 72), entryCount = headerSector.readUInt32LE(80), entrySize = headerSector.readUInt32LE(84), entryArrayCrc32 = headerSector.readUInt32LE(88);
  const entryArrayBytes = entryCount * entrySize, entryArraySectors = Math.ceil(entryArrayBytes / sectorSize);
  if (currentLba !== (role === 'primary' ? 1 : totalSectors - 1) || backupLba !== (role === 'primary' ? totalSectors - 1 : 1) ||
    firstUsableLba < 2 || firstUsableLba > lastUsableLba || lastUsableLba >= totalSectors - 1 || !entryCount || entryCount > 16384 || entrySize < 128 || entrySize > 4096 || (entrySize & (entrySize - 1)) ||
    entryArrayBytes < 16 * 1024 || entryArrayBytes > MAX_ARRAY || entryArrayLba < 2 || entryArrayLba + entryArraySectors > totalSectors - 1 ||
    (role === 'primary' ? entryArrayLba + entryArraySectors > firstUsableLba : entryArrayLba <= lastUsableLba || entryArrayLba + entryArraySectors > currentLba)) throw fail('GEOMETRY', `${role} GPT Header 中的 LBA、条目数组或可用范围无效`);
  if (zeros(headerSector.subarray(56, 72))) throw fail('GUID', 'GPT 磁盘 GUID 不能为零');
  return {revision, headerSize, headerCrc32, currentLba, backupLba, firstUsableLba, lastUsableLba, diskGuid: gptGuid(headerSector.subarray(56, 72)), entryArrayLba, entryCount, entrySize, entryArrayBytes, entryArraySectors, entryArrayCrc32};
}
function validateMbr(mbr, sectorSize, totalSectors) {
  if (!Buffer.isBuffer(mbr) || mbr.length !== sectorSize || mbr.readUInt16LE(510) !== 0xaa55 || !zeros(mbr.subarray(512))) throw fail('MBR', '保护 MBR 的签名或逻辑块长度无效');
  const entries = Array.from({length: 4}, (_, index) => mbr.subarray(446 + index * 16, 462 + index * 16));
  const protective = entries.filter(entry => entry[4] === 0xee);
  if (protective.length !== 1 || entries.some(entry => entry[4] !== 0xee && !zeros(entry)) || protective[0][0] !== 0 || protective[0].readUInt32LE(8) !== 1 || protective[0].readUInt32LE(12) !== Math.min(totalSectors - 1, 0xffffffff)) throw fail('MBR', '需要完整且唯一的保护 MBR；混合 MBR 或容量不一致不能通过');
}
function nameUtf16(bytes) {
  let end = bytes.length;
  for (let offset = 0; offset < bytes.length; offset += 2) {
    const value = bytes.readUInt16LE(offset);
    // UEFI defines a null-terminated name; bytes after its terminator are not
    // another name and need not be zero. Raw backup retains them unchanged.
    if (value === 0) { end = offset; break; }
    if (value < 32 || value === 127) throw fail('NAME', 'GPT 名称包含控制字符');
    if (value >= 0xd800 && value <= 0xdbff) {
      if (offset + 2 >= bytes.length || bytes.readUInt16LE(offset + 2) < 0xdc00 || bytes.readUInt16LE(offset + 2) > 0xdfff) throw fail('NAME', 'GPT 名称包含不完整 UTF-16 代理项');
      offset += 2;
    } else if (value >= 0xdc00 && value <= 0xdfff) throw fail('NAME', 'GPT 名称包含未配对 UTF-16 代理项');
  }
  return bytes.subarray(0, end).toString('utf16le');
}
export function validateGpt({mbr, primaryHeader, backupHeader, primaryEntries, backupEntries, sectorSize, totalSectors} = {}) {
  geometry(sectorSize, totalSectors); validateMbr(mbr, sectorSize, totalSectors);
  const primary = parseGptHeader(primaryHeader, {sectorSize, totalSectors, role: 'primary'}), backup = parseGptHeader(backupHeader, {sectorSize, totalSectors, role: 'backup'});
  for (const field of ['revision', 'headerSize', 'diskGuid', 'firstUsableLba', 'lastUsableLba', 'entryCount', 'entrySize', 'entryArrayCrc32']) if (primary[field] !== backup[field]) throw fail('INCONSISTENT', `GPT 主备 ${field} 不一致`);
  if (primary.entryArrayLba + primary.entryArraySectors > backup.entryArrayLba) throw fail('GEOMETRY', 'GPT 主备数组互相重叠');
  for (const [name, bytes, header] of [['primary', primaryEntries, primary], ['backup', backupEntries, backup]]) {
    if (!Buffer.isBuffer(bytes) || bytes.length !== header.entryArrayBytes) throw fail('ARRAY', `${name} GPT 条目数组长度无效`);
    if (crc32(bytes) !== header.entryArrayCrc32) throw fail('ARRAY_CRC', `${name} GPT 条目数组 CRC32 不匹配`);
  }
  if (!primaryEntries.equals(backupEntries)) throw fail('INCONSISTENT', 'GPT 主备条目数组字节不一致');
  const partitions = [], guids = new Set();
  for (let index = 0; index < primary.entryCount; index++) {
    const entry = primaryEntries.subarray(index * primary.entrySize, (index + 1) * primary.entrySize);
    // The zero type GUID alone marks an unused entry (UEFI table 5.6). Old
    // range/name/GUID bytes do not make it active and remain in the raw image.
    if (zeros(entry.subarray(0, 16))) continue;
    if (zeros(entry.subarray(16, 32)) || !zeros(entry.subarray(128))) throw fail('ENTRY', 'GPT 分区唯一 GUID 或扩展保留字段无效');
    const uniqueGuid = gptGuid(entry.subarray(16, 32)), firstLba = uint64(entry, 32), lastLba = uint64(entry, 40);
    if (guids.has(uniqueGuid) || uniqueGuid === primary.diskGuid) throw fail('GUID', 'GPT 分区唯一 GUID 重复或与磁盘 GUID 相同');
    guids.add(uniqueGuid);
    if (firstLba < primary.firstUsableLba || lastLba > primary.lastUsableLba || lastLba < firstLba) throw fail('RANGE', 'GPT 分区超出可用 LBA 范围');
    partitions.push({index: index + 1, name: nameUtf16(entry.subarray(56, 128)), typeGuid: gptGuid(entry.subarray(0, 16)), uniqueGuid, firstLba, lastLba, sectorCount: lastLba - firstLba + 1, attributes: entry.readBigUInt64LE(48).toString(16).padStart(16, '0')});
  }
  const sorted = [...partitions].sort((left, right) => left.firstLba - right.firstLba);
  for (let index = 1; index < sorted.length; index++) if (sorted[index].firstLba <= sorted[index - 1].lastLba) throw fail('OVERLAP', 'GPT 分区范围重叠');
  return {diskGuid: primary.diskGuid, sectorSize, totalSectors, crcVerified: true, primary, backup, partitions, validation: {protectiveMbr: true, primaryHeaderCrc: true, backupHeaderCrc: true, primaryArrayCrc: true, backupArrayCrc: true, arraysIdentical: true, rangesDisjoint: true, uniqueGuids: true}};
}
