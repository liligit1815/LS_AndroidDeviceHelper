import path from 'node:path';
import {mkdir, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {crc32} from 'node:zlib';
import {buildLpLayout} from '../../desktop/core/lp-image-format.mjs';

export const superFixtureHash = bytes => createHash('sha256').update(bytes).digest('hex');
export function sparseFixture(chunks) {
  const data = [], expanded = [];
  for (const chunk of chunks) {
    const type = chunk.type ?? 'raw', bytes = type === 'raw' ? chunk.bytes : Buffer.alloc(chunk.blocks * 4096, type === 'fill' ? Buffer.from(chunk.fill ?? [0x61, 0x62, 0x63, 0x64]) : 0);
    if (bytes.length % 4096) throw new Error('Fixture requires full 4096-byte blocks');
    const header = Buffer.alloc(12), payload = type === 'raw' ? bytes : type === 'fill' ? bytes.subarray(0, 4) : Buffer.alloc(0);
    header.writeUInt16LE(({raw: 0xcac1, fill: 0xcac2, zero: 0xcac3})[type]); header.writeUInt32LE(bytes.length / 4096, 4); header.writeUInt32LE(12 + payload.length, 8);
    data.push(header, payload); expanded.push(bytes);
  }
  const raw = Buffer.concat(expanded), header = Buffer.alloc(28), checkpoint = Buffer.alloc(16);
  header.writeUInt32LE(0xed26ff3a); header.writeUInt16LE(1, 4); header.writeUInt16LE(28, 8); header.writeUInt16LE(12, 10); header.writeUInt32LE(4096, 12); header.writeUInt32LE(raw.length / 4096, 16); header.writeUInt32LE(chunks.length + 1, 20); header.writeUInt32LE(crc32(raw), 24);
  checkpoint.writeUInt16LE(0xcac4); checkpoint.writeUInt32LE(16, 8); checkpoint.writeUInt32LE(crc32(raw), 12);
  return {bytes: Buffer.concat([header, ...data, checkpoint]), raw};
}

/** Local bounded fixture only. Caller owns/cleans its supplied temp directory. */
export async function createSuperFixture(directory, {imageSize = 8 * 1024 * 1024} = {}) {
  const rootDirectory = path.join(directory, '固件 sources'), outputDirectory = path.join(directory, 'outputs');
  await mkdir(rootDirectory, {recursive: true}); await mkdir(outputDirectory, {recursive: true});
  const systemBytes = Buffer.alloc(4096, 0x35), vendor = sparseFixture([{type: 'fill', blocks: 1}, {type: 'zero', blocks: 1}, {type: 'raw', bytes: Buffer.alloc(4096, 0x77)}]);
  const systemPath = path.join(rootDirectory, 'system.img'), vendorPath = path.join(rootDirectory, 'vendor.img'), definitionPath = path.join(rootDirectory, 'super_def.json');
  await writeFile(systemPath, systemBytes); await writeFile(vendorPath, vendor.bytes);
  const definition = {block_devices: [{name: 'super', size: imageSize, alignment: 4096}], groups: [{name: 'main', maximum_size: imageSize - 1024 * 1024}], partitions: [{name: 'system_a', size: 8192, group_name: 'main', path: 'system.img'}, {name: 'vendor_a', size: 12288, group_name: 'main', path: 'vendor.img'}, {name: 'system_b', size: 0, group_name: 'main', path: ''}]};
  await writeFile(definitionPath, JSON.stringify(definition, null, 2));
  const layout = buildLpLayout({deviceSize: imageSize, blockDevices: [{name: 'super', sizeBytes: imageSize, alignment: 4096, alignmentOffset: 0, blockSize: 4096}], groups: [{name: 'main', maximumSize: definition.groups[0].maximum_size, flags: 0}], partitions: definition.partitions.map(partition => ({name: partition.name, sizeBytes: partition.size, groupName: partition.group_name, attributes: 1})), metadataMaxSize: 65536, metadataSlotCount: 2, logicalBlockSize: 4096});
  const expected = {system_a: Buffer.concat([systemBytes, Buffer.alloc(4096)]), vendor_a: vendor.raw, system_b: Buffer.alloc(0)};
  const raw = Buffer.alloc(layout.imageSize); layout.prefix.copy(raw); for (const placement of layout.placements) expected[placement.partitionName].copy(raw, placement.offsetBytes);
  const rawPath = path.join(rootDirectory, 'super.raw.img'), sparsePath = path.join(rootDirectory, 'super.sparse.img');
  await writeFile(rawPath, raw); await writeFile(sparsePath, sparseFixture([{type: 'raw', bytes: raw.subarray(0, 1024 * 1024)}, {type: 'zero', blocks: (raw.length - 1024 * 1024) / 4096}]).bytes);
  return {rootDirectory, outputDirectory, definitionPath, definition, systemPath, vendorPath, systemBytes, expected, layout, raw, rawPath, sparsePath};
}
