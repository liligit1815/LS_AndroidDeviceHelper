import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, readFile, writeFile, readdir, rm, rename} from 'node:fs/promises';
import {readdirSync, readFileSync, writeFileSync, renameSync, mkdirSync, symlinkSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {SuperImageService} from '../../desktop/core/super-image-service.mjs';
import {parseLpImageMetadata} from '../../desktop/core/lp-image-format.mjs';
import {createSuperFixture, sparseFixture, superFixtureHash as sha} from '../helpers/super-fixture.mjs';
import {officialLpFixture, LP_VECTOR_IMAGE_SIZE} from '../helpers/lp-fixture.mjs';

async function fixture(t, options) {
  const root = path.resolve(os.tmpdir()), directory = await mkdtemp(path.join(root, 'lsadh-super-service-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(directory)), root); assert.ok(path.basename(directory).startsWith('lsadh-super-service-')); await rm(directory, {recursive: true, force: true}); });
  const f = {...await createSuperFixture(directory), directory, service: new SuperImageService(options)};
  t.after(() => f.service.dispose());
  f.inspect = (extra = {}) => f.service.inspect({imagePath: f.rawPath, ...extra});
  f.prepare = () => f.service.prepareBuild({definitionPath: f.definitionPath, rootDirectory: f.rootDirectory});
  f.extract = (inspected, extra = {}) => f.service.extract({inspectionId: inspected.inspectionId, inspectionHash: inspected.inspectionHash, partitions: ['system_a', 'vendor_a', 'system_b'], outputDirectory: f.outputDirectory, ...extra});
  f.build = (plan, extra = {}) => f.service.build({planId: plan.planId, planHash: plan.planHash, outputDirectory: f.outputDirectory, ...extra});
  return f;
}
const ownDirectory = f => path.join(f.outputDirectory, readdirSync(f.outputDirectory).find(name => name.startsWith('Super_')));
const partialFile = f => { const directory = ownDirectory(f); return path.join(directory, readdirSync(directory).find(name => name.endsWith('.partial'))); };

test('raw Super inspection binds complete bytes, exposes selected metadata slot and preserves empty partitions', async t => {
  const f = await fixture(t), result = await f.inspect({slotNumber: 1});
  assert.equal(result.canExtract, true); assert.equal(result.selectedSlot, 1); assert.equal(result.source.sha256, sha(f.raw)); assert.equal(result.source.expandedSha256, sha(f.raw));
  assert.equal(result.source.format, 'raw'); assert.deepEqual(result.partitions.map(partition => [partition.name, partition.sizeBytes]), [['system_a', 8192], ['vendor_a', 12288], ['system_b', 0]]);
  assert.equal(result.groups.find(group => group.name === 'main').maximumSize, f.definition.groups[0].maximum_size); assert.equal(result.source.index, undefined); assert.ok(JSON.stringify(result).length < 65536);
  result.partitions[0].extents[0].startSector = 0;
  const extracted = await f.extract(result); assert.deepEqual(await readFile(extracted.results[0].path), f.expected.system_a, 'caller edits do not alter private extent authorization');
});

test('strict Sparse Super extraction returns RAW/FILL/ZERO data and explicit zero-sized raw output with hashes', async t => {
  const f = await fixture(t), inspected = await f.inspect({imagePath: f.sparsePath});
  assert.equal(inspected.source.format, 'sparse'); assert.equal(inspected.source.expandedSha256, sha(f.raw)); assert.equal(inspected.source.checksums.checkpointsVerified, 1);
  const result = await f.extract(inspected); assert.equal(result.status, 'complete');
  for (const row of result.results) { assert.equal(row.status, 'completed'); assert.equal(row.pathVerified, true); assert.equal(row.partialPath, null); assert.deepEqual(await readFile(row.path), f.expected[row.partition]); assert.equal(row.sha256, sha(f.expected[row.partition])); }
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')); assert.equal(manifest.status, 'complete'); assert.equal(manifest.results[2].sizeBytes, 0);
  const broken = await readFile(f.sparsePath); broken[broken.length - 1] ^= 1; await writeFile(f.sparsePath, broken);
  await assert.rejects(f.inspect({imagePath: f.sparsePath}), {code: 'SPARSE_IMAGE_CRC_MISMATCH'});
});

test('build raw and Sparse from actual raw/Sparse inputs verifies all metadata copies, partition hashes and zero padding', async t => {
  const f = await fixture(t), originalDefinition = await readFile(f.definitionPath);
  for (const format of ['raw', 'sparse']) {
    const plan = await f.prepare(); assert.equal(plan.canBuild, true); assert.equal(plan.images[0].paddingBytes, 4096); assert.equal(plan.images[1].format, 'sparse'); assert.equal(plan.images[2].format, 'empty'); assert.equal(plan.layout.prefix, undefined);
    const result = await f.build(plan, {format}); assert.equal(result.status, 'complete'); assert.equal(result.partitionVerification.length, 3); assert.ok(result.partitionVerification.every(row => row.verified));
    assert.equal(result.expandedSha256, sha(f.raw));
    const inspected = await f.inspect({imagePath: result.imagePath, slotNumber: 1}); assert.equal(inspected.source.format, format); assert.equal(inspected.source.expandedSha256, result.expandedSha256);
    const extracted = await f.extract(inspected); for (const row of extracted.results) assert.deepEqual(await readFile(row.path), f.expected[row.partition]);
    assert.equal(result.partitionVerification[0].paddingBytes, 4096); assert.equal(result.partitionVerification[0].sha256, sha(f.expected.system_a));
  }
  assert.deepEqual(await readFile(f.definitionPath), originalDefinition); assert.deepEqual(await readFile(f.systemPath), f.systemBytes);
});

test('input capacity and strict Sparse checks cannot silently grow a declared partition or treat an archive as raw', async t => {
  const f = await fixture(t), definition = structuredClone(f.definition); definition.partitions[1].size = 4096;
  await writeFile(f.definitionPath, JSON.stringify(definition)); await assert.rejects(f.prepare(), {code: 'SUPER_IMAGE_FORMAT'});
  await writeFile(f.definitionPath, JSON.stringify(f.definition)); const bad = await readFile(f.vendorPath); bad[bad.length - 1] ^= 1; await writeFile(f.vendorPath, bad); await assert.rejects(f.prepare(), {code: 'SPARSE_IMAGE_CRC_MISMATCH'});
  await writeFile(f.systemPath, Buffer.from('504b0304' + '00'.repeat(1024), 'hex')); await assert.rejects(f.prepare(), {code: 'SUPER_IMAGE_FORMAT'});
  assert.deepEqual(await readdir(f.outputDirectory), []);
});

test('changing definition or images invalidates stored plans and changing Super invalidates extraction before output', async t => {
  const f = await fixture(t), first = await f.prepare(); await writeFile(f.systemPath, Buffer.alloc(4096, 0x71));
  await assert.rejects(f.build(first), error => { assert.equal(error.code, 'SUPER_IMAGE_SOURCE_CHANGED'); assert.equal(error.superResult.directory, null); return true; });
  const next = await f.prepare(); await writeFile(f.definitionPath, JSON.stringify(f.definition) + '\n'); await assert.rejects(f.build(next), {code: 'SUPER_IMAGE_SOURCE_CHANGED'});
  const inspected = await f.inspect(); const image = Buffer.from(f.raw); image[image.length - 1] = 1; await writeFile(f.rawPath, image); await assert.rejects(f.extract(inspected), {code: 'SUPER_IMAGE_SOURCE_CHANGED'});
  assert.deepEqual(await readdir(f.outputDirectory), []);
});

test('hash-bound single-use tokens expire and release cannot be replayed', async t => {
  let now = 1; const f = await fixture(t, {now: () => now, ttlMs: 100});
  const inspected = await f.inspect(); await assert.rejects(f.extract({...inspected, inspectionHash: 'wrong'}), {code: 'SUPER_IMAGE_TOKEN'});
  await f.extract(inspected); await assert.rejects(f.extract(inspected), {code: 'SUPER_IMAGE_TOKEN'});
  const plan = await f.prepare(); now = 101; await assert.rejects(f.build(plan), {code: 'SUPER_IMAGE_TOKEN'});
  const another = await f.prepare(); assert.deepEqual(f.service.release({planId: another.planId}), {released: true}); assert.deepEqual(f.service.release({planId: another.planId}), {released: false}); await assert.rejects(f.build(another), {code: 'SUPER_IMAGE_TOKEN'});
});

test('Sparse disk estimate accounts for complete 1 MiB RAW regions of dispersed small images', async t => {
  const f = await fixture(t, {getAvailableBytes: async () => 2n * 1024n * 1024n}), definition = structuredClone(f.definition); definition.block_devices[0].alignment = 1024 * 1024;
  await writeFile(f.definitionPath, JSON.stringify(definition));
  const plan = await f.prepare();
  await assert.rejects(f.build(plan, {format: 'sparse'}), error => { assert.equal(error.code, 'SUPER_IMAGE_SPACE'); assert.equal(error.superResult.directory, null); return true; });
  assert.deepEqual(await readdir(f.outputDirectory), []);
});

test('cancelled build retains actual partial bytes, incomplete manifest and consumed plan, and skips publication', async t => {
  const f = await fixture(t), controller = new AbortController(), plan = await f.prepare();
  await assert.rejects(f.build(plan, {signal: controller.signal, onProgress: event => { if (event.phase === 'building-super') controller.abort(); }}), error => {
    assert.equal(error.code, 'SUPER_IMAGE_CANCELLED'); assert.equal(error.superResult.status, 'cancelled'); assert.equal(error.superResult.results[0].status, 'cancelled'); assert.ok(error.superResult.results[0].bytesWritten > 0); assert.equal(error.superResult.imagePath, null); return true;
  });
  const directory = ownDirectory(f), manifest = JSON.parse(await readFile(path.join(directory, 'manifest.json'), 'utf8')); assert.equal(manifest.status, 'cancelled'); assert.ok((await readFile(manifest.results[0].partialPath)).length > 0);
  await assert.rejects(f.build(plan), {code: 'SUPER_IMAGE_TOKEN'}); assert.equal(f.service.running.size, 0); assert.equal(f.service.controllers.size, 0);
});

test('extract cancellation preserves prior published partitions and does not mislabel later ones as completed', async t => {
  const f = await fixture(t), controller = new AbortController(), inspected = await f.inspect();
  await assert.rejects(f.extract(inspected, {signal: controller.signal, onProgress: event => { if (event.phase === 'extracting-partition' && event.partition === 'vendor_a') controller.abort(); }}), error => {
    assert.equal(error.code, 'SUPER_IMAGE_CANCELLED'); assert.deepEqual(error.superResult.results.map(row => row.status), ['completed', 'cancelled', 'pending']); assert.equal(error.superResult.results[0].sha256, sha(f.expected.system_a)); return true;
  });
});

test('publishing rejects replaced-inode and in-place modified partial files for build and extract', async t => {
  for (const operation of ['build', 'extract']) for (const replacement of ['inode', 'bytes']) {
    const f = await fixture(t), token = operation === 'build' ? await f.prepare() : await f.inspect(); let altered = false;
    const run = operation === 'build' ? f.build : f.extract;
    await assert.rejects(run(token, {onProgress: event => {
      if (event.phase !== 'publishing' || altered) return; altered = true; const partial = partialFile(f), bytes = readFileSync(partial); bytes[bytes.length - 1] ^= 1;
      if (replacement === 'inode') renameSync(partial, partial + '.displaced'); writeFileSync(partial, bytes);
    }}), error => { assert.equal(error.code, 'SUPER_IMAGE_SOURCE_CHANGED'); assert.equal(error.superResult.results[0].status, 'incomplete'); assert.equal(error.superResult.results[0].path, null); return true; });
    assert.ok(altered); assert.ok(!readdirSync(ownDirectory(f)).some(name => name.endsWith('.img')));
  }
});

test('late cancellation after final verified publication preserves completed truth', async t => {
  const f = await fixture(t), controller = new AbortController();
  const built = await f.build(await f.prepare(), {signal: controller.signal, onProgress: event => { if (event.phase === 'complete') controller.abort(); }}); assert.equal(built.status, 'complete'); assert.equal(built.results[0].pathVerified, true);
  const controller2 = new AbortController(), inspected = await f.inspect();
  const extracted = await f.extract(inspected, {signal: controller2.signal, partitions: ['system_a'], onProgress: event => { if (event.phase === 'complete') controller2.abort(); }}); assert.equal(extracted.status, 'complete');
});

test('dispose cancels active local work, awaits handles, and never repopulates token caches', async t => {
  const f = await fixture(t); let disposing;
  const pending = f.service.inspect({imagePath: f.rawPath, onProgress: event => { if (event.phase === 'hashing-source' && !disposing) disposing = f.service.dispose(); }});
  await assert.rejects(pending, {code: 'SUPER_IMAGE_CANCELLED'}); await disposing;
  assert.equal(f.service.running.size, 0); assert.equal(f.service.controllers.size, 0); assert.equal(f.service.inspections.size, 0); assert.equal(f.service.plans.size, 0);
  await assert.rejects(f.inspect(), {code: 'SUPER_IMAGE_STOPPED'});
});

function editMetadata(raw, layout, edit) {
  const bytes = Buffer.from(raw), geometry = layout.geometry;
  for (let slot = 0; slot < geometry.metadataSlotCount * 2; slot++) {
    const start = 12288 + slot * geometry.metadataMaxSize, headerSize = bytes.readUInt32LE(start + 8), header = bytes.subarray(start, start + headerSize), tables = bytes.subarray(start + headerSize, start + geometry.metadataMaxSize);
    edit(header, tables); createHash('sha256').update(tables.subarray(0, header.readUInt32LE(44))).digest().copy(header, 48); header.fill(0, 12, 44); createHash('sha256').update(header).digest().copy(header, 12);
  }
  return bytes;
}

test('ZERO LP extents extract actual zeros rather than reading sector zero', async t => {
  const f = await fixture(t), changed = editMetadata(f.raw, f.layout, (header, tables) => { const extent = header.readUInt32LE(92); tables.writeUInt32LE(1, extent + 8); tables.writeBigUInt64LE(0n, extent + 12); });
  await writeFile(f.rawPath, changed); const inspection = await f.inspect(); assert.equal(inspection.partitions[0].extents[0].type, 'zero');
  const result = await f.extract(inspection, {partitions: ['system_a']}); assert.deepEqual(await readFile(result.results[0].path), Buffer.alloc(8192));
});

test('Windows reserved LP partition names are analyzed but rejected before any extraction output', async t => {
  const f = await fixture(t), changed = editMetadata(f.raw, f.layout, (_header, tables) => { tables.fill(0, 0, 36); tables.write('CON', 0, 'ascii'); });
  await writeFile(f.rawPath, changed); const inspection = await f.inspect(); assert.equal(inspection.partitions[0].name, 'CON');
  await assert.rejects(f.extract(inspection, {partitions: ['CON']}), {code: 'SUPER_IMAGE_UNSUPPORTED'}); assert.deepEqual(await readdir(f.outputDirectory), []);
});

test('invalid slot and corrupt redundant metadata never become extract authorization', async t => {
  const f = await fixture(t); await assert.rejects(f.inspect({slotNumber: 9}));
  const broken = Buffer.from(f.raw); broken[12288 + 12] ^= 1; broken[12288 + f.layout.geometry.metadataSlotCount * f.layout.geometry.metadataMaxSize + 12] ^= 1; await writeFile(f.rawPath, broken);
  await assert.rejects(f.inspect({slotNumber: 0}));
  const other = await f.inspect({slotNumber: 1}); assert.equal(other.selectedSlot, 1); assert.ok(other.diagnostics.some(row => row.severity === 'warning'));
});

test('independent official serializer vector extracts ordered LINEAR plus ZERO extents exactly', async t => {
  const f = await fixture(t), prefix = officialLpFixture(), metadata = parseLpImageMetadata(prefix, {imageSize: LP_VECTOR_IMAGE_SIZE}), raw = Buffer.alloc(LP_VECTOR_IMAGE_SIZE);
  prefix.copy(raw); const expected = {};
  for (const partition of metadata.partitions) {
    expected[partition.name] = Buffer.concat(partition.extents.map(extent => { const bytes = Buffer.alloc(extent.numSectors * 512, extent.type === 'linear' ? partition.name === 'system_a' ? 0x59 : 0x73 : 0); if (extent.type === 'linear') bytes.copy(raw, extent.startSector * 512); return bytes; }));
  }
  await writeFile(f.rawPath, raw); const inspected = await f.inspect(); assert.equal(inspected.partitions[0].extents.length, 2);
  const result = await f.extract(inspected, {partitions: Object.keys(expected)}); for (const row of result.results) assert.deepEqual(await readFile(row.path), expected[row.partition]);
});

test('multi-device extents and Windows case collisions remain analyzable but cannot authorize extraction', async t => {
  for (const change of [
    (header, tables) => { const devices = header.readUInt32LE(116), extents = header.readUInt32LE(92); tables.copy(tables, devices + 64, devices, devices + 64); tables.fill(0, devices + 88, devices + 124); tables.write('super_b', devices + 88, 'ascii'); header.writeUInt32LE(2, 120); header.writeUInt32LE(header.readUInt32LE(44) + 64, 44); tables.writeUInt32LE(1, extents + 24 + 20); },
    (_header, tables) => { tables.fill(0, 52, 88); tables.write('SYSTEM_A', 52, 'ascii'); },
  ]) {
    const f = await fixture(t); await writeFile(f.rawPath, editMetadata(f.raw, f.layout, change)); const inspected = await f.inspect(); assert.equal(inspected.canExtract, false); assert.ok(inspected.diagnostics.some(row => row.code === 'SUPER_IMAGE_UNSUPPORTED'));
    await assert.rejects(f.extract(inspected, {partitions: [inspected.partitions[0].name]}), {code: 'SUPER_IMAGE_UNSUPPORTED'}); assert.deepEqual(await readdir(f.outputDirectory), []);
  }
});

test('source changes during building are caught again before publication even after bytes have been written', async t => {
  const f = await fixture(t), plan = await f.prepare(); let changed = false;
  await assert.rejects(f.build(plan, {onProgress: event => { if (event.phase === 'building-super' && !changed) { changed = true; writeFileSync(f.systemPath, Buffer.alloc(4096, 0x61)); } }}), error => { assert.equal(error.code, 'SUPER_IMAGE_SOURCE_CHANGED'); assert.equal(error.superResult.imagePath, null); assert.equal(error.superResult.results[0].status, 'incomplete'); assert.ok(error.superResult.results[0].bytesWritten > 0); return true; });
});

test('real ownership-marker junction replacement never writes or removes replacement contents', async t => {
  const f = await fixture(t), plan = await f.prepare(), innocent = path.join(f.directory, 'untouched'); mkdirSync(innocent); const marker = path.join(innocent, 'keep.txt'); writeFileSync(marker, 'keep'); let moved, attackError;
  await assert.rejects(f.build(plan, {onProgress: event => {
    if (event.phase !== 'building-super' || moved) return; const owned = path.join(ownDirectory(f), '.lsadh-owned.json'); moved = owned + '.moved'; try { renameSync(owned, moved); symlinkSync(innocent, owned, 'junction'); } catch (error) { attackError = error; }
  }}), error => { assert.equal(error.code, 'SUPER_IMAGE_OUTPUT_CHANGED'); assert.equal(error.superResult.directoryChanged, true); assert.equal(error.superResult.results[0].pathVerified, false); return true; });
  assert.equal(attackError, undefined, 'the test must perform an actual junction replacement, never skip a denied attack');
  assert.equal(await readFile(marker, 'utf8'), 'keep'); assert.deepEqual(await readdir(innocent), ['keep.txt']); assert.ok((await readdir(ownDirectory(f))).some(name => name.endsWith('.partial')));
});

test('known partition capacity rejects oversized Sparse headers and raw stat before reading full bytes', async t => {
  const f = await fixture(t), huge = Buffer.alloc(40);
  huge.writeUInt32LE(0xed26ff3a); huge.writeUInt16LE(1, 4); huge.writeUInt16LE(28, 8); huge.writeUInt16LE(12, 10); huge.writeUInt32LE(4096, 12); huge.writeUInt32LE(2 ** 28, 16); huge.writeUInt32LE(1, 20); huge.writeUInt16LE(0xcac3, 28); huge.writeUInt32LE(2 ** 28, 32); huge.writeUInt32LE(12, 36);
  for (const bytes of [huge, Buffer.alloc(12288)]) {
    await writeFile(f.systemPath, bytes); const events = [], controller = new AbortController();
    await assert.rejects(f.service.prepareBuild({definitionPath: f.definitionPath, rootDirectory: f.rootDirectory, signal: controller.signal, onProgress: event => { events.push(event); if (event.phase === 'verifying-sparse') controller.abort(); }}), {code: 'SUPER_IMAGE_FORMAT'});
    assert.equal(events.some(event => event.phase === 'verifying-sparse' || event.phase === 'hashing-source' && event.path === f.systemPath), false);
    assert.equal(f.service.plans.size, 0); assert.deepEqual(await readdir(f.outputDirectory), []);
  }
});
