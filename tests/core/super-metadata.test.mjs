import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseAllSuperMetadata, parseSuperGeometry } from "../../desktop/core/super-metadata.mjs";

function digest(buffer) {
  return createHash("sha256").update(buffer).digest();
}

function createGeometry({ metadataMaxSize = 4096, slots = 2, logicalBlockSize = 4096 } = {}) {
  const geometry = Buffer.alloc(52);
  geometry.writeUInt32LE(0x616c4467, 0);
  geometry.writeUInt32LE(52, 4);
  geometry.writeUInt32LE(metadataMaxSize, 40);
  geometry.writeUInt32LE(slots, 44);
  geometry.writeUInt32LE(logicalBlockSize, 48);
  digest(geometry).copy(geometry, 8);
  return geometry;
}

function createMetadataSlot(slotNumber) {
  const partition = Buffer.alloc(52);
  partition.write("system", 0, "ascii");
  partition.writeUInt32LE(1 << 1, 36);
  partition.writeUInt32LE(0, 40);
  partition.writeUInt32LE(1, 44);
  partition.writeUInt32LE(0, 48);

  const extent = Buffer.alloc(24);
  extent.writeBigUInt64LE(8n, 0);
  extent.writeUInt32LE(0, 8);
  extent.writeBigUInt64LE(BigInt(100 + slotNumber * 8), 12);
  extent.writeUInt32LE(0, 20);

  const group = Buffer.alloc(48);
  group.write("default", 0, "ascii");

  const blockDevice = Buffer.alloc(64);
  blockDevice.writeBigUInt64LE(128n, 0);
  blockDevice.writeUInt32LE(1048576, 8);
  blockDevice.writeBigUInt64LE(1024n * 1024n * 1024n, 16);
  blockDevice.write("super", 24, "ascii");

  const tables = Buffer.concat([partition, extent, group, blockDevice]);
  const header = Buffer.alloc(128);
  header.writeUInt32LE(0x414c5030, 0);
  header.writeUInt16LE(10, 4);
  header.writeUInt16LE(0, 6);
  header.writeUInt32LE(128, 8);
  header.writeUInt32LE(tables.length, 44);
  digest(tables).copy(header, 48);
  const descriptors = [
    [80, 0, 1, 52],
    [92, 52, 1, 24],
    [104, 76, 1, 48],
    [116, 124, 1, 64],
  ];
  for (const [offset, tableOffset, count, entrySize] of descriptors) {
    header.writeUInt32LE(tableOffset, offset);
    header.writeUInt32LE(count, offset + 4);
    header.writeUInt32LE(entrySize, offset + 8);
  }
  digest(header).copy(header, 12);
  return Buffer.concat([header, tables]);
}

function createSuperPrefix() {
  const metadataMaxSize = 4096;
  const slots = 2;
  const prefix = Buffer.alloc(4096 + 4096 * 2 + metadataMaxSize * slots);
  const geometry = createGeometry({ metadataMaxSize, slots });
  geometry.copy(prefix, 4096);
  geometry.copy(prefix, 8192);
  createMetadataSlot(0).copy(prefix, 12288);
  createMetadataSlot(1).copy(prefix, 12288 + metadataMaxSize);
  return prefix;
}

test("super geometry falls back to the backup copy and returns the exact prefix size", () => {
  const prefix = createSuperPrefix();
  prefix.writeUInt32LE(0, 4096);
  const geometry = parseSuperGeometry(prefix);
  assert.equal(geometry.metadataMaxSize, 4096);
  assert.equal(geometry.metadataSlotCount, 2);
  assert.equal(geometry.requiredPrefixBytes, prefix.length);
});

test("liblp metadata parser applies slot suffixes and resolves linear extents", () => {
  const parsed = parseAllSuperMetadata(createSuperPrefix());
  assert.equal(parsed.slots.length, 2);
  assert.deepEqual(parsed.partitions.map((partition) => partition.name), ["system_a", "system_b"]);
  assert.equal(parsed.partitions[0].sizeBytes, 4096);
  assert.deepEqual(parsed.partitions[0].metadataSlots, [0]);
  assert.equal(parsed.partitions[0].extents[0].blockDeviceName, "super");
  assert.equal(parsed.partitions[0].extents[0].targetData512, 100);
  assert.equal(parsed.partitions[1].extents[0].targetData512, 108);
});

test("liblp metadata parser blocks a corrupt table checksum", () => {
  const prefix = createSuperPrefix();
  prefix[12288 + 128] ^= 0xff;
  prefix[12288 + 4096 + 128] ^= 0xff;
  assert.throws(() => parseAllSuperMetadata(prefix), /无法解析任何 super 元数据槽位/);
});
