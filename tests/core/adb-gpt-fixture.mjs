import {crc32} from '../../desktop/core/gpt-format.mjs';

export function makeGpt({sectorSize = 512, totalSectors = 1024, seed = 1} = {}) {
  const entryCount = 128, entrySize = 128, entryArrayBytes = entryCount * entrySize, entryArraySectors = entryArrayBytes / sectorSize;
  const firstUsableLba = 2 + entryArraySectors, lastUsableLba = totalSectors - entryArraySectors - 2;
  const entries = Buffer.alloc(entryArrayBytes), diskGuid = Buffer.alloc(16, seed);
  const records = [{name: 'boot_a', firstLba: firstUsableLba + 8, sectorCount: 8}, {name: 'persist', firstLba: firstUsableLba + 32, sectorCount: 8}];
  records.forEach((record, index) => {
    const offset = index * entrySize; Buffer.alloc(16, 0x33).copy(entries, offset); Buffer.alloc(16, seed + index + 1).copy(entries, offset + 16);
    entries.writeBigUInt64LE(BigInt(record.firstLba), offset + 32); entries.writeBigUInt64LE(BigInt(record.firstLba + record.sectorCount - 1), offset + 40);
    entries.write(record.name, offset + 56, 72, 'utf16le');
  });
  const mbr = Buffer.alloc(sectorSize); mbr.writeUInt16LE(0xaa55, 510); mbr[450] = 0xee; mbr.writeUInt32LE(1, 454); mbr.writeUInt32LE(Math.min(totalSectors - 1, 0xffffffff), 458);
  const header = (currentLba, alternateLba, arrayLba) => {
    const bytes = Buffer.alloc(sectorSize); bytes.write('EFI PART'); bytes.writeUInt32LE(0x10000, 8); bytes.writeUInt32LE(92, 12);
    bytes.writeBigUInt64LE(BigInt(currentLba), 24); bytes.writeBigUInt64LE(BigInt(alternateLba), 32); bytes.writeBigUInt64LE(BigInt(firstUsableLba), 40); bytes.writeBigUInt64LE(BigInt(lastUsableLba), 48);
    diskGuid.copy(bytes, 56); bytes.writeBigUInt64LE(BigInt(arrayLba), 72); bytes.writeUInt32LE(entryCount, 80); bytes.writeUInt32LE(entrySize, 84); bytes.writeUInt32LE(crc32(entries), 88); updateHeaderCrc(bytes); return bytes;
  };
  const primaryHeader = header(1, totalSectors - 1, 2), backupHeader = header(totalSectors - 1, 1, totalSectors - entryArraySectors - 1);
  const full = Buffer.alloc(totalSectors * sectorSize); mbr.copy(full); primaryHeader.copy(full, sectorSize); entries.copy(full, 2 * sectorSize); entries.copy(full, (totalSectors - entryArraySectors - 1) * sectorSize); backupHeader.copy(full, (totalSectors - 1) * sectorSize);
  return {sectorSize, totalSectors, full, mbr, primaryHeader, backupHeader, primaryEntries: Buffer.from(entries), backupEntries: Buffer.from(entries), records, entryArraySectors};
}
export function updateHeaderCrc(bytes) { bytes.writeUInt32LE(0, 16); bytes.writeUInt32LE(crc32(bytes.subarray(0, bytes.readUInt32LE(12))), 16); }
export function updateArrays(fixture) {
  fixture.backupEntries = Buffer.from(fixture.primaryEntries);
  for (const header of [fixture.primaryHeader, fixture.backupHeader]) { header.writeUInt32LE(crc32(fixture.primaryEntries), 88); updateHeaderCrc(header); }
}
