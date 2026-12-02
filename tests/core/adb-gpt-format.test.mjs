import test from 'node:test';
import assert from 'node:assert/strict';
import {crc32, parseGptHeader, validateGpt} from '../../desktop/core/gpt-format.mjs';
import {makeGpt, updateHeaderCrc, updateArrays} from './adb-gpt-fixture.mjs';

test('IEEE CRC32 known vector and independently sized 512/4096 primary/backup GPTs validate', () => {
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
  for (const sectorSize of [512, 4096]) {
    const fixture = makeGpt({sectorSize}), parsed = validateGpt(fixture);
    assert.equal(parsed.crcVerified, true); assert.equal(parsed.primary.currentLba, 1); assert.equal(parsed.backup.currentLba, 1023);
    assert.equal(parsed.partitions.length, 2); assert.equal(parsed.partitions[0].name, 'boot_a'); assert.equal(parsed.partitions[0].sectorCount, 8);
    assert.equal(parsed.partitions[0].attributes, '0000000000000000'); assert.ok(Object.values(parsed.validation).every(Boolean));
  }
});
test('protective MBR rejects hybrid, duplicate, missing signature and stale capacity', () => {
  for (const mutate of [f => f.mbr.writeUInt16LE(0, 510), f => { f.mbr[466] = 0x83; }, f => f.mbr.copy(f.mbr, 462, 446, 462), f => f.mbr.writeUInt32LE(9, 458), f => f.mbr.writeUInt32LE(0, 454)]) {
    const f = makeGpt(); mutate(f); assert.throws(() => validateGpt(f), {code: 'ADB_GPT_MBR'});
  }
});
test('header CRC, revision, reserved bytes, self/alternate LBAs and array geometry fail closed', () => {
  for (const [mutate, code, fix = true] of [
    [h => { h[56] ^= 1; }, 'ADB_GPT_HEADER_CRC', false],
    [h => h.writeUInt32LE(0x20000, 8), 'ADB_GPT_HEADER'],
    [h => h.writeUInt32LE(1, 20), 'ADB_GPT_HEADER'],
    [h => { h[100] = 1; }, 'ADB_GPT_HEADER'],
    [h => h.writeBigUInt64LE(2n, 24), 'ADB_GPT_GEOMETRY'],
    [h => h.writeBigUInt64LE(1022n, 32), 'ADB_GPT_GEOMETRY'],
    [h => h.writeBigUInt64LE(1000n, 72), 'ADB_GPT_GEOMETRY'],
    [h => h.writeUInt32LE(136, 84), 'ADB_GPT_GEOMETRY'],
    [h => h.writeUInt32LE(0xffffffff, 80), 'ADB_GPT_GEOMETRY'],
    [h => h.writeBigUInt64LE(0xffffffffffffffffn, 40), 'ADB_GPT_GEOMETRY'],
  ]) {
    const f = makeGpt(); mutate(f.primaryHeader); if (fix) updateHeaderCrc(f.primaryHeader);
    assert.throws(() => validateGpt(f), {code});
  }
});
test('backup header/array CRC and primary-backup agreement are separately verified', () => {
  let f = makeGpt(); f.backupHeader[56] ^= 1; assert.throws(() => validateGpt(f), {code: 'ADB_GPT_HEADER_CRC'});
  f = makeGpt(); f.primaryEntries[0] ^= 1; assert.throws(() => validateGpt(f), {code: 'ADB_GPT_ARRAY_CRC'});
  f = makeGpt(); f.backupEntries[0] ^= 1; assert.throws(() => validateGpt(f), {code: 'ADB_GPT_ARRAY_CRC'});
  f = makeGpt(); f.backupHeader[56] ^= 1; updateHeaderCrc(f.backupHeader); assert.throws(() => validateGpt(f), {code: 'ADB_GPT_INCONSISTENT'});
  f = makeGpt(); f.backupHeader.writeBigUInt64LE(BigInt(f.records[0].firstLba), 72); updateHeaderCrc(f.backupHeader); assert.throws(() => validateGpt(f), {code: 'ADB_GPT_GEOMETRY'});
  f = makeGpt(); f.primaryEntries = f.primaryEntries.subarray(0, -1); assert.throws(() => validateGpt(f), {code: 'ADB_GPT_ARRAY'});
});
test('zero/duplicate GUID, overlapping and out-of-range active partitions are rejected', () => {
  for (const [mutate, code] of [
    [e => e.fill(0, 16, 32), 'ADB_GPT_ENTRY'],
    [e => e.copy(e, 144, 16, 32), 'ADB_GPT_GUID'],
    [e => { e.writeBigUInt64LE(44n, 128 + 32); e.writeBigUInt64LE(50n, 128 + 40); }, 'ADB_GPT_OVERLAP'],
    [e => e.writeBigUInt64LE(1n, 32), 'ADB_GPT_RANGE'],
    [e => e.writeBigUInt64LE(1023n, 40), 'ADB_GPT_RANGE'],
  ]) { const f = makeGpt(); mutate(f.primaryEntries); updateArrays(f); assert.throws(() => validateGpt(f), {code}); }
});
test('names preserve valid UTF16 and whitespace but reject malformed active surrogate pairs', () => {
  const f = makeGpt(); f.primaryEntries.fill(0, 56, 128); f.primaryEntries.write('系统 😀 ', 56, 72, 'utf16le'); updateArrays(f);
  assert.equal(validateGpt(f).partitions[0].name, '系统 😀 ');
  for (const mutate of [e => e.writeUInt16LE(0xd800, 56), e => e.writeUInt16LE(0xdc00, 56)]) {
    const broken = makeGpt(); mutate(broken.primaryEntries); updateArrays(broken); assert.throws(() => validateGpt(broken), {code: 'ADB_GPT_NAME'});
  }
});
test('zero type GUID and name terminator follow UEFI semantics without discarding raw residual bytes', () => {
  const f = makeGpt();
  f.primaryEntries.fill(255, 256 + 16, 384); // Inactive entry: stale, noncanonical range/name/GUID.
  f.primaryEntries.writeUInt16LE(0, 56); f.primaryEntries.writeUInt16LE(0xd800, 58); // Stale name tail.
  updateArrays(f);
  const before = Buffer.from(f.primaryEntries), parsed = validateGpt(f);
  assert.equal(parsed.partitions.length, 2); assert.equal(parsed.partitions[0].name, '');
  assert.deepEqual(f.primaryEntries, before); assert.equal(parsed.crcVerified, true);
});
test('unsupported sectors and truncated blocks do not become fallback geometry', () => {
  const f = makeGpt(); assert.throws(() => validateGpt({...f, sectorSize: 2048}), {code: 'ADB_GPT_GEOMETRY'});
  assert.throws(() => parseGptHeader(f.primaryHeader.subarray(0, -1), {sectorSize: 512, totalSectors: 1024, role: 'primary'}), {code: 'ADB_GPT_HEADER'});
  assert.throws(() => validateGpt({...f, totalSectors: Number.MAX_SAFE_INTEGER}), {code: 'ADB_GPT_GEOMETRY'});
});
