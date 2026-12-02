import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { buildLpLayout, parseLpImageMetadata, readLpGeometry } from '../../desktop/core/lp-image-format.mjs';
import { officialLpFixture, LP_VECTOR_SHA256, LP_VECTOR_IMAGE_SIZE } from '../helpers/lp-fixture.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest();
function resign(bytes) {
  const headerSize = bytes.readUInt32LE(8), tableSize = bytes.readUInt32LE(44);
  sha(bytes.subarray(headerSize, headerSize + tableSize)).copy(bytes, 48);
  bytes.fill(0, 12, 44); sha(bytes.subarray(0, headerSize)).copy(bytes, 12);
}
function mutateCopies(prefix, edit, { resignCopies = true, slots = [0, 1], copies = ['primary', 'backup'] } = {}) {
  const geometry = readLpGeometry(prefix);
  for (const slot of slots) for (const copy of copies) {
    const offset = 12288 + (slot + (copy === 'backup' ? geometry.metadataSlotCount : 0)) * geometry.metadataMaxSize;
    const bytes = prefix.subarray(offset, offset + geometry.metadataMaxSize);
    const h = bytes.readUInt32LE(8);
    edit(bytes, { partitions: h + bytes.readUInt32LE(80), extents: h + bytes.readUInt32LE(92), groups: h + bytes.readUInt32LE(104), devices: h + bytes.readUInt32LE(116) });
    if (resignCopies) resign(bytes);
  }
  return prefix;
}
function rejected(prefix, reason, options = {}) {
  assert.throws(() => parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE, ...options }), error => error.code?.startsWith('LP_') && (!reason || error.message.includes(reason)));
}
function input(extra = {}) {
  return { deviceSize: 8 * 1024 * 1024, metadataMaxSize: 4096, metadataSlotCount: 2, partitions: [{ name: 'system_a', sizeBytes: 8192, attributes: 1, groupName: 'main' }, { name: 'empty_b', sizeBytes: 0 }], groups: [{ name: 'main', maximumSize: 16384 }], ...extra };
}

test('independent official serializer vector has the pinned SHA and parses every primary/backup slot', () => {
  const prefix = officialLpFixture();
  assert.equal(sha(prefix).toString('hex'), LP_VECTOR_SHA256);
  const parsed = parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE });
  assert.equal(parsed.version, '10.2'); assert.equal(parsed.headerFlags, 1);
  assert.equal(parsed.geometry.metadataRegionSize, 28672);
  assert.deepEqual(parsed.validation, { geometryCopiesValid: true, selectedMetadataCopiesValid: true, allSlotsValid: true, checksumsVerified: true });
  assert.deepEqual(parsed.partitions.map(p => [p.name, p.sizeBytes, p.groupName]), [['system_a', 8192, 'main'], ['vendor_b', 8192, 'main'], ['empty_b', 0, 'default']]);
  assert.deepEqual(parsed.partitions[0].extents, [{ type: 'linear', startSector: 2048, numSectors: 8, targetSource: 0, partitionOffsetBytes: 0 }, { type: 'zero', startSector: 0, numSectors: 8, targetSource: 0, partitionOffsetBytes: 4096 }]);
  assert.deepEqual(parsed.partitions[2].extents, []);
  assert.equal(parsed.slots.length, 2); assert.deepEqual(parsed.warnings, []);
});

test('both geometry checksum validations, fallback and conflict are explicit', () => {
  let prefix = officialLpFixture(); prefix[4096 + 8] ^= 1;
  let geometry = readLpGeometry(prefix); assert.equal(geometry.selectedCopy, 'backup'); assert.equal(geometry.warnings[0].code, 'LP_GEOMETRY_REDUNDANCY_LOST');
  prefix[8192 + 8] ^= 1; assert.throws(() => readLpGeometry(prefix), { code: 'LP_GEOMETRY_INVALID' });
  prefix = officialLpFixture(); const backup = prefix.subarray(8192, 8244); backup.writeUInt32LE(512, 48); backup.fill(0, 8, 40); sha(backup).copy(backup, 8);
  assert.throws(() => readLpGeometry(prefix), { code: 'LP_GEOMETRY_CONFLICT' });
});

test('metadata backup fallback never conceals both-corrupt or conflicting valid copies', () => {
  let prefix = officialLpFixture(); prefix[12288 + 48] ^= 1;
  let parsed = parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE });
  assert.equal(parsed.selectedCopy, 'backup'); assert.equal(parsed.validation.selectedMetadataCopiesValid, false);
  prefix[12288 + 8192 + 48] ^= 1; rejected(prefix, 'LP_CHECKSUM');
  prefix = mutateCopies(officialLpFixture(), (bytes, offsets) => bytes.writeUInt32LE(0, offsets.partitions + 36), { copies: ['backup'] });
  assert.throws(() => parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE }), { code: 'LP_METADATA_COPY_CONFLICT' });
});

test('unselected corrupt slot is reported while the verified selected slot remains usable', () => {
  const prefix = mutateCopies(officialLpFixture(), bytes => bytes.writeUInt32LE(0, 0), { slots: [1], resignCopies: false });
  const parsed = parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE });
  assert.equal(parsed.validation.allSlotsValid, false); assert.equal(parsed.slots[1].valid, false);
  assert.ok(parsed.warnings.some(w => w.code === 'LP_SLOT_INVALID' && w.slotNumber === 1));
  rejected(prefix, null, { slotNumber: 1 });
});

test('metadata requires all copies in the provided prefix and exact expanded image size', () => {
  assert.throws(() => readLpGeometry(Buffer.alloc(12287)), { code: 'LP_TRUNCATED' });
  assert.throws(() => parseLpImageMetadata(officialLpFixture().subarray(0, 20000), { imageSize: LP_VECTOR_IMAGE_SIZE }), { code: 'LP_TRUNCATED' });
  rejected(officialLpFixture(), 'LP_IMAGE_SIZE', { imageSize: LP_VECTOR_IMAGE_SIZE + 4096 });
  assert.throws(() => parseLpImageMetadata(officialLpFixture(), { imageSize: LP_VECTOR_IMAGE_SIZE, slotNumber: 2 }), { code: 'LP_INVALID_NUMBER' });
});

test('header version, size, reserved bytes, header SHA and table SHA are independently validated', () => {
  const cases = [
    [b => b.writeUInt16LE(3, 6), true, 'LP_VERSION_UNSUPPORTED'],
    [b => b.writeUInt32LE(128, 8), true, 'LP_HEADER_SIZE'],
    [b => { b[132] = 1; }, true, 'LP_HEADER_RESERVED'],
    [b => { b[12] ^= 1; }, false, 'LP_CHECKSUM'],
    [(b, o) => { b[o.partitions] ^= 1; }, false, 'LP_CHECKSUM'],
  ];
  for (const [edit, resignCopies, code] of cases) rejected(mutateCopies(officialLpFixture(), edit, { resignCopies }), code);
});

test('descriptor overflows, overlap, gaps, wrong entry sizes and unaccounted bytes are rejected', () => {
  const cases = [
    [b => b.writeUInt32LE(0xffffffff, 84), 'LP_TABLE_BOUNDS'],
    [b => b.writeUInt32LE(0, 92), 'LP_TABLE_OVERLAP'],
    [b => b.writeUInt32LE(157, 92), 'LP_TABLE_OVERLAP'],
    [b => b.writeUInt32LE(48, 124), 'LP_ENTRY_SIZE'],
    [b => b.writeUInt32LE(389, 44), 'LP_TABLE_BOUNDS'],
  ];
  for (const [edit, code] of cases) rejected(mutateCopies(officialLpFixture(), edit), code);
});

test('unknown attributes, bad names and wrong partition group or extent ownership are rejected', () => {
  const cases = [
    [(b, o) => b.writeUInt32LE(16, o.partitions + 36), 'LP_PARTITION_ATTRIBUTES'],
    [(b, o) => { b[o.partitions + 12] = 65; }, 'LP_INVALID_NAME'],
    [(b, o) => b.write('system_a', o.partitions + 52), 'LP_DUPLICATE_NAME'],
    [(b, o) => b.writeUInt32LE(9, o.partitions + 48), 'LP_GROUP_INDEX'],
    [(b, o) => b.writeUInt32LE(0xffffffff, o.partitions + 40), 'LP_EXTENT_INDEX'],
    [(b, o) => b.writeUInt32LE(0, o.partitions + 52 + 40), 'LP_SHARED_EXTENT'],
    [(b, o) => b.writeUInt32LE(1, o.partitions + 44), 'LP_UNOWNED_EXTENT'],
  ];
  for (const [edit, code] of cases) rejected(mutateCopies(officialLpFixture(), edit), code);
});

test('group capacity, default group and group/device flags fail closed', () => {
  const cases = [
    [(b, o) => b.writeBigUInt64LE(8192n, o.groups + 48 + 40), 'LP_GROUP_CAPACITY'],
    [(b, o) => b.writeBigUInt64LE(8192n, o.groups + 40), 'LP_DEFAULT_GROUP'],
    [(b, o) => b.writeUInt32LE(2, o.groups + 36), 'LP_GROUP_FLAGS'],
    [(b, o) => b.writeUInt32LE(2, o.devices + 60), 'LP_DEVICE_FLAGS'],
  ];
  for (const [edit, code] of cases) rejected(mutateCopies(officialLpFixture(), edit), code);
});

test('LINEAR/ZERO source, range, logical alignment and overlaps are validated', () => {
  const cases = [
    [(b, o) => b.writeUInt32LE(2, o.extents + 8), 'LP_EXTENT_TYPE'],
    [(b, o) => b.writeUInt32LE(1, o.extents + 20), 'LP_EXTENT_SOURCE'],
    [(b, o) => b.writeBigUInt64LE(16n, o.extents + 12), 'LP_EXTENT_BOUNDS'],
    [(b, o) => b.writeBigUInt64LE(16384n, o.extents + 12), 'LP_EXTENT_BOUNDS'],
    [(b, o) => b.writeBigUInt64LE(2049n, o.extents + 12), 'LP_INVALID_NUMBER'],
    [(b, o) => b.writeBigUInt64LE(7n, o.extents), 'LP_INVALID_NUMBER'],
    [(b, o) => b.writeBigUInt64LE(1n, o.extents + 24 + 12), 'LP_ZERO_EXTENT'],
    [(b, o) => b.writeBigUInt64LE(2048n, o.extents + 48 + 12), 'LP_PHYSICAL_OVERLAP'],
    [(b, o) => b.writeBigUInt64LE(9007199254740992n, o.extents), 'LP_UNSAFE_INTEGER'],
    [(b, o) => b.writeBigUInt64LE(0n, o.extents), 'LP_INVALID_NUMBER'],
  ];
  for (const [edit, code] of cases) rejected(mutateCopies(officialLpFixture(), edit), code);
});

test('device data start cannot overlap the reserved area; alignment offset is preserved and bounded', () => {
  rejected(mutateCopies(officialLpFixture(), (b, o) => b.writeBigUInt64LE(8n, o.devices)), 'LP_RESERVED_OVERLAP');
  rejected(mutateCopies(officialLpFixture(), (b, o) => b.writeUInt32LE(1048576, o.devices + 12)), 'LP_ALIGNMENT');
  const prefix = mutateCopies(officialLpFixture(), (b, o) => b.writeUInt32LE(512, o.devices + 12));
  assert.equal(parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE }).blockDevices[0].alignmentOffset, 512);
});

test('retrofit suffix and v10.1 attributes are preserved, not guessed into names', () => {
  const prefix = mutateCopies(officialLpFixture(), (b, o) => { b.writeUInt32LE(15, o.partitions + 36); b.writeUInt32LE(1, o.groups + 48 + 36); b.writeUInt32LE(1, o.devices + 60); });
  const parsed = parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE, slotNumber: 1 });
  assert.equal(parsed.partitions[0].name, 'system_a'); assert.equal(parsed.partitions[0].attributes, 15);
  assert.ok(parsed.warnings.some(w => w.code === 'LP_SLOT_SUFFIX_REQUIRES_CONTEXT'));
});

test('builder produces complete duplicate slots for v10.0, v10.1 and v10.2', () => {
  for (const minorVersion of [0, 1, 2]) {
    const layout = buildLpLayout(input({ minorVersion, headerFlags: minorVersion === 2 ? 1 : 0 }));
    assert.equal(layout.prefix.length, 28672); assert.equal(layout.imageSize, 8388608);
    assert.deepEqual(layout.placements, [{ partitionName: 'system_a', partitionOffsetBytes: 0, offsetBytes: 1048576, lengthBytes: 8192, sourceIndex: 0 }]);
    for (const slotNumber of [0, 1]) {
      const parsed = parseLpImageMetadata(layout.prefix, { imageSize: layout.imageSize, slotNumber });
      assert.equal(parsed.version, `10.${minorVersion}`); assert.equal(parsed.slots.every(slot => slot.copies.primary.valid && slot.copies.backup.valid), true);
      assert.equal(parsed.partitions[1].sizeBytes, 0);
    }
  }
});

test('builder honors explicit block geometry, groups and per-partition alignment without size rounding', () => {
  const layout = buildLpLayout(input({ blockDevices: [{ name: 'super', sizeBytes: 8388608, alignment: 4096, alignmentOffset: 0, blockSize: 4096 }], partitions: [{ name: 'system_a', sizeBytes: 4096 }, { name: 'vendor_a', sizeBytes: 8192 }] }));
  assert.deepEqual(layout.placements.map(p => [p.offsetBytes, p.lengthBytes]), [[28672, 4096], [32768, 8192]]);
  assert.throws(() => buildLpLayout(input({ partitions: [{ name: 'system', sizeBytes: 512 }] })), { code: 'LP_INVALID_NUMBER' });
  const logical512 = buildLpLayout({ deviceSize: 8388608, logicalBlockSize: 512, partitions: [{ name: 'system', sizeBytes: 512 }] });
  assert.equal(logical512.partitions[0].sizeBytes, 512);
});

test('builder refuses multi-device, suffix semantics, mismatched geometry, excessive groups and nonzero offsets', () => {
  const cases = [
    [{ blockDevices: [{ name: 'a', sizeBytes: 8388608 }, { name: 'b', sizeBytes: 8388608 }] }, 'LP_MULTI_DEVICE_UNSUPPORTED'],
    [{ blockDevices: [{ name: 'super', sizeBytes: 4194304 }] }, 'LP_IMAGE_SIZE'],
    [{ blockDevices: [{ name: 'super', sizeBytes: 8388608, blockSize: 512 }] }, 'LP_LOGICAL_BLOCK_SIZE'],
    [{ blockDevices: [{ name: 'super', sizeBytes: 8388608, alignmentOffset: 512 }] }, 'LP_ALIGNMENT_OFFSET_UNSUPPORTED'],
    [{ groups: [{ name: 'main', maximumSize: 8388608 }] }, 'LP_GROUP_CAPACITY'],
    [{ groups: [{ name: 'main', flags: 1 }] }, 'LP_GROUP_FLAGS_UNSUPPORTED'],
    [{ partitions: [{ name: 'system', sizeBytes: 0, attributes: 2 }] }, 'LP_INVALID_NUMBER'],
    [{ partitions: [{ name: 'system', sizeBytes: 0, groupName: 'missing' }] }, 'LP_GROUP_INDEX'],
  ];
  for (const [extra, code] of cases) assert.throws(() => buildLpLayout(input(extra)), { code });
});

test('builder rejects partition/group capacity, metadata overflow and duplicate names', () => {
  assert.throws(() => buildLpLayout(input({ partitions: [{ name: 'system', sizeBytes: 8388608 }] })), { code: 'LP_CAPACITY' });
  assert.throws(() => buildLpLayout(input({ groups: [{ name: 'main', maximumSize: 4096 }] })), { code: 'LP_GROUP_CAPACITY' });
  assert.throws(() => buildLpLayout(input({ partitions: Array.from({ length: 80 }, (_, i) => ({ name: `p${i}`, sizeBytes: 0 })) })), { code: 'LP_METADATA_CAPACITY' });
  assert.throws(() => buildLpLayout(input({ partitions: [{ name: 'p', sizeBytes: 0 }, { name: 'p', sizeBytes: 0 }] })), { code: 'LP_DUPLICATE_NAME' });
  assert.throws(() => buildLpLayout(input({ deviceSize: 1048576 })), { code: 'LP_DEVICE_TOO_SMALL' });
});

test('multi-device analysis checks each source separately, while construction cannot silently use the first', () => {
  const prefix = mutateCopies(officialLpFixture(), (b, o) => {
    b.copy(b, o.devices + 64, o.devices, o.devices + 64);
    b.fill(0, o.devices + 64 + 24, o.devices + 64 + 60);
    b.write('super_b', o.devices + 64 + 24, 'ascii');
    b.writeUInt32LE(2, 120); b.writeUInt32LE(b.readUInt32LE(44) + 64, 44);
    b.writeUInt32LE(1, o.extents + 48 + 20);
    b.writeBigUInt64LE(2048n, o.extents + 48 + 12);
  });
  const parsed = parseLpImageMetadata(prefix, { imageSize: LP_VECTOR_IMAGE_SIZE });
  assert.equal(parsed.blockDevices.length, 2);
  assert.equal(parsed.partitions[1].extents[0].targetSource, 1);
  assert.equal(parsed.partitions[0].extents[0].startSector, parsed.partitions[1].extents[0].startSector);
  rejected(mutateCopies(Buffer.from(prefix), (b, o) => b.writeUInt32LE(2, o.extents + 48 + 20)), 'LP_EXTENT_SOURCE');
  rejected(mutateCopies(Buffer.from(prefix), (b, o) => b.writeBigUInt64LE(16384n, o.extents + 48 + 12)), 'LP_EXTENT_BOUNDS');
});

test('v10.1 permits updated/disabled attributes; v10.0 and unsafe group sizes cannot accept them', () => {
  const layout = buildLpLayout(input({ minorVersion: 1 }));
  let prefix = mutateCopies(layout.prefix, (b, o) => b.writeUInt32LE(13, o.partitions + 36));
  assert.equal(parseLpImageMetadata(prefix, { imageSize: layout.imageSize }).partitions[0].attributes, 13);
  prefix = mutateCopies(Buffer.from(prefix), b => b.writeUInt16LE(0, 6));
  rejected(prefix, 'LP_PARTITION_ATTRIBUTES');
  rejected(mutateCopies(officialLpFixture(), (b, o) => b.writeBigUInt64LE(BigInt(LP_VECTOR_IMAGE_SIZE), o.groups + 48 + 40)), 'LP_GROUP_CAPACITY');
});

test('full 36-byte names, zero alignment, three slots and all-empty tables remain valid', () => {
  const partitionName = 'p'.repeat(36);
  const layout = buildLpLayout({ deviceSize: 1048576, alignment: 0, metadataSlotCount: 3, metadataMaxSize: 4096, partitions: [{ name: partitionName, sizeBytes: 4096 }] });
  assert.equal(layout.geometry.metadataRegionSize, 36864);
  assert.equal(layout.placements[0].offsetBytes, 36864);
  assert.equal(parseLpImageMetadata(layout.prefix, { imageSize: layout.imageSize, slotNumber: 2 }).partitions[0].name, partitionName);
  const empty = buildLpLayout({ deviceSize: 8388608, partitions: [] });
  assert.deepEqual(empty.placements, []); assert.deepEqual(empty.metadata.partitions, []);
});
