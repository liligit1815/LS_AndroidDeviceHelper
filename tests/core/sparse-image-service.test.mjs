import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, readdir, mkdir, rm, lstat} from 'node:fs/promises';
import {writeFileSync, readdirSync, renameSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {SparseImageService, inspectSparseImage, parseSparseHeader} from '../../desktop/core/sparse-image-service.mjs';
import {sparseFixture, fixtureCrc32} from '../helpers/sparse-fixture.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(t, options) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'lsadh-sparse-test-')); t.after(() => rm(root, {recursive: true, force: true}));
  const source = path.join(root, 'source.img'), output = path.join(root, 'output'); await mkdir(output);
  const data = sparseFixture(options); await writeFile(source, data.sparse); return {root, source, output, ...data};
}
const args = (plan, outputDirectory) => ({inspectionId: plan.inspectionId, inspectionHash: plan.inspectionHash, outputDirectory});

test('independent IEEE fixture vector and four chunk types verify exact expanded bytes/hash', async t => {
  assert.equal(fixtureCrc32(Buffer.from('123456789')), 0xcbf43926);
  const f = await fixture(t), plan = await new SparseImageService().inspect({imagePath: f.source});
  assert.equal(plan.format, 'android-sparse'); assert.equal(plan.source.sha256, sha(f.sparse)); assert.equal(plan.expandedSha256, sha(f.raw)); assert.equal(plan.expandedSize, 32);
  assert.deepEqual(plan.chunkCounts, {raw: 1, fill: 1, dontCare: 1, crc32: 2}); assert.equal(plan.checksums.header, 'verified'); assert.equal(plan.checksums.checkpointsVerified, 2); assert.equal(plan.checksums.expandedCrc32, f.crc32.toString(16).padStart(8, '0'));
  const emitted = []; await inspectSparseImage({imagePath: f.source, sink: async bytes => emitted.push(Buffer.from(bytes))});
  assert.deepEqual(Buffer.concat(emitted), Buffer.from('3031323334353637383941424344454612345678123456780000000000000000', 'hex'));
});

test('minor versions and sized header extensions are included in source hash and safely skipped', async t => {
  const f = await fixture(t, {fileHeaderSize: 40, chunkHeaderSize: 24, minorVersion: 12, checksum: false});
  const info = await inspectSparseImage({imagePath: f.source});
  assert.equal(info.minorVersion, 12); assert.equal(info.fileHeaderSize, 40); assert.equal(info.chunkHeaderSize, 24); assert.equal(info.source.sha256, sha(f.sparse)); assert.equal(info.expandedSha256, sha(f.raw)); assert.equal(info.checksums.header, 'not-present');
});

test('CRC chunks verify the cumulative stream and header checksum verifies the final entire stream', async t => {
  const f = await fixture(t);
  for (const offset of [24, 28 + 12 + 16 + 12]) {
    const corrupt = Buffer.from(f.sparse); corrupt[offset] ^= 1; await writeFile(f.source, corrupt);
    await assert.rejects(inspectSparseImage({imagePath: f.source}), {code: 'SPARSE_IMAGE_CRC_MISMATCH'});
  }
  const corrupt = Buffer.from(f.sparse); corrupt[40] ^= 1; await writeFile(f.source, corrupt);
  await assert.rejects(inspectSparseImage({imagePath: f.source}), {code: 'SPARSE_IMAGE_CRC_MISMATCH'});
});

test('rejects raw input, unknown major/chunk/reserved flags and all structural length errors', async t => {
  const f = await fixture(t);
  for (const change of [
    b => b.writeUInt16LE(2, 4), b => b.writeUInt16LE(27, 8), b => b.writeUInt16LE(11, 10), b => b.writeUInt32LE(3, 12),
    b => b.writeUInt32LE(0, 16), b => b.writeUInt32LE(0xffffffff, 20), b => b.writeUInt16LE(0xffff, 28), b => b.writeUInt16LE(1, 30),
    b => b.writeUInt32LE(0, 32), b => b.writeUInt32LE(1, 36), b => b.writeUInt32LE(0xffffffff, 36), b => b.writeUInt32LE(3, 32),
    b => b.writeUInt32LE(7, 16), b => b.writeUInt32LE(9, 16),
  ]) {
    const broken = Buffer.from(f.sparse); change(broken); await writeFile(f.source, broken); await assert.rejects(inspectSparseImage({imagePath: f.source}), /Sparse|RAW/);
  }
  for (const broken of [Buffer.from('this is raw'), f.sparse.subarray(0, 20), f.sparse.subarray(0, -1), Buffer.concat([f.sparse, Buffer.alloc(1)])]) { await writeFile(f.source, broken); await assert.rejects(inspectSparseImage({imagePath: f.source})); }
  const header = Buffer.from(f.sparse.subarray(0, 28)); header.writeUInt32LE(0xfffffffc, 12); header.writeUInt32LE(0xffffffff, 16);
  assert.throws(() => parseSparseHeader(header, f.sparse.length), {code: 'SPARSE_IMAGE_LIMIT'});
});

test('FILL/DONT_CARE/CRC exact payload sizes and CRC output block counts are enforced', async t => {
  for (const type of ['fill', 'dontCare', 'crc32']) {
    const chunks = [{type: 'raw', bytes: Buffer.from('abcd')}, ...(type === 'crc32' ? [{type}] : [{type, blocks: 1, pattern: Buffer.from([1, 2, 3, 4])}])];
    const f = await fixture(t, {chunks});
    const last = 28 + 12 + 4, broken = Buffer.from(f.sparse);
    if (type === 'crc32') broken.writeUInt32LE(1, last + 4); else broken.writeUInt32LE(broken.readUInt32LE(last + 8) - 1, last + 8);
    await writeFile(f.source, broken); await assert.rejects(inspectSparseImage({imagePath: f.source}), {code: 'SPARSE_IMAGE_CHUNK'});
  }
});

test('expand writes verified raw in a unique directory and manifest without changing source', async t => {
  const f = await fixture(t), service = new SparseImageService(), plan = await service.inspect({imagePath: f.source});
  plan.source.sha256 = 'forged'; plan.expandedSize = 1;
  const result = await service.expand(args(plan, f.output));
  assert.equal(result.status, 'complete'); assert.equal(result.cancelled, false); assert.equal(result.expandedSize, f.raw.length); assert.equal(result.sha256, sha(f.raw)); assert.equal(result.partialPath, null);
  assert.deepEqual(await readFile(result.imagePath), f.raw); assert.deepEqual(await readFile(f.source), f.sparse); assert.equal((await lstat(result.imagePath)).size, f.raw.length);
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')); assert.equal(manifest.complete, true); assert.equal(manifest.dontCare, 'zero-filled'); assert.equal(manifest.source.sha256, sha(f.sparse)); assert.equal(manifest.sha256, sha(f.raw));
  const other = await service.inspect({imagePath: f.source}), second = await service.expand(args(other, f.output)); assert.notEqual(second.directory, result.directory);
  await assert.rejects(service.expand(args(plan, f.output)), {code: 'SPARSE_IMAGE_TOKEN'});
});

test('token hash, expiry, single-use concurrency and release are enforced', async t => {
  const f = await fixture(t); let time = 0; const service = new SparseImageService({now: () => time, ttlMs: 10});
  const plan = await service.inspect({imagePath: f.source});
  await assert.rejects(service.expand({...args(plan, f.output), inspectionHash: 'bad'}), {code: 'SPARSE_IMAGE_TOKEN'});
  const pending = service.expand(args(plan, f.output)); await assert.rejects(service.expand(args(plan, f.output)), {code: 'SPARSE_IMAGE_TOKEN'}); await pending;
  const expiring = await service.inspect({imagePath: f.source}); time = 11; await assert.rejects(service.expand(args(expiring, f.output)), {code: 'SPARSE_IMAGE_TOKEN'});
  const released = await service.inspect({imagePath: f.source}); assert.equal(service.release({inspectionId: released.inspectionId}), true); await assert.rejects(service.expand(args(released, f.output)), {code: 'SPARSE_IMAGE_TOKEN'});
});

test('space and source hash/identity are checked before output creation', async t => {
  const f = await fixture(t), service = new SparseImageService({getAvailableBytes: async () => 1n}), plan = await service.inspect({imagePath: f.source});
  await assert.rejects(service.expand(args(plan, f.output)), error => error.code === 'SPARSE_IMAGE_SPACE' && error.expansionResult.directory === null && error.expansionResult.cleanup.status === 'not-created');
  assert.deepEqual(await readdir(f.output), []);
  const other = new SparseImageService(), original = await other.inspect({imagePath: f.source}); await writeFile(f.source, Buffer.concat([f.sparse, Buffer.from('changed')]));
  await assert.rejects(other.expand(args(original, f.output)), {code: 'SPARSE_IMAGE_SOURCE_CHANGED'}); assert.deepEqual(await readdir(f.output), []);
});

test('cancellation preserves a partial raw and incomplete manifest with honest bytes', async t => {
  const f = await fixture(t, {chunks: [{type: 'fill', blocks: 1024 * 1024, pattern: Buffer.from([1, 2, 3, 4])}]}), service = new SparseImageService(), plan = await service.inspect({imagePath: f.source});
  const controller = new AbortController();
  await assert.rejects(service.expand({...args(plan, f.output), signal: controller.signal, onProgress: data => { if (data.phase === 'expanding') controller.abort(); }}), error => {
    assert.equal(error.code, 'SPARSE_IMAGE_CANCELLED'); return true;
  });
  const [directory] = await readdir(f.output), manifest = JSON.parse(await readFile(path.join(f.output, directory, 'manifest.json'), 'utf8'));
  assert.equal(manifest.complete, false); assert.equal(manifest.status, 'cancelled'); assert.equal(manifest.bytesWritten, 1024 * 1024); assert.equal((await lstat(path.join(f.output, directory, 'image.raw.img.part'))).size, manifest.bytesWritten);
});

test('an existing final path is never overwritten and readback corruption is never published as success', async t => {
  for (const kind of ['collision', 'corrupt']) {
    const f = await fixture(t), service = new SparseImageService(), plan = await service.inspect({imagePath: f.source}); let injected = false;
    await assert.rejects(service.expand({...args(plan, f.output), onProgress: data => {
      if (data.phase !== 'expanding' || data.bytes !== data.totalBytes || injected) return; injected = true;
      const directory = path.join(f.output, readdirSync(f.output)[0]); writeFileSync(path.join(directory, kind === 'collision' ? 'image.raw.img' : 'image.raw.img.part'), 'existing unrelated content');
    }}), error => error.expansionResult.status === 'failed' && error.expansionResult.manifest.complete === false);
    if (kind === 'collision') assert.equal(await readFile(path.join(f.output, (await readdir(f.output))[0], 'image.raw.img'), 'utf8'), 'existing unrelated content');
  }
});

test('source mutation during expansion is detected and dispose cancels only this service jobs', async t => {
  const f = await fixture(t), service = new SparseImageService(), plan = await service.inspect({imagePath: f.source}); let changed = false;
  await assert.rejects(service.expand({...args(plan, f.output), onProgress: data => { if (data.phase === 'expanding' && !changed) { changed = true; writeFileSync(f.source, f.sparse); } }}), error => error.code === 'SPARSE_IMAGE_SOURCE_CHANGED');
  const other = await fixture(t, {chunks: [{type: 'dontCare', blocks: 2 * 1024 * 1024}]}), disposed = new SparseImageService(); let stopped;
  const inspecting = disposed.inspect({imagePath: other.source, onProgress: () => { stopped ??= disposed.dispose(); }});
  await assert.rejects(inspecting, {code: 'SPARSE_IMAGE_CANCELLED'}); await stopped; assert.equal(disposed.running.size, 0); assert.equal(disposed.controllers.size, 0); assert.equal(disposed.inspections.size, 0);
  await assert.rejects(disposed.inspect({imagePath: other.source}), {code: 'SPARSE_IMAGE_STOPPED'});
  assert.equal((await inspectSparseImage({imagePath: other.source})).expandedSize, other.raw.length);
});

test('inspection cache remains bounded', async t => {
  const f = await fixture(t), service = new SparseImageService();
  for (let i = 0; i < 68; i++) await service.inspect({imagePath: f.source}); assert.equal(service.inspections.size, 64); await service.dispose(); assert.equal(service.inspections.size, 0);
});

test('dispose cancels an active expansion and waits for its incomplete manifest and closed handles', async t => {
  const f = await fixture(t, {chunks: [{type: 'dontCare', blocks: 2 * 1024 * 1024}]}), service = new SparseImageService(), plan = await service.inspect({imagePath: f.source}); let stopped;
  await assert.rejects(service.expand({...args(plan, f.output), onProgress: data => { if (data.phase === 'expanding') stopped ??= service.dispose(); }}), error => error.code === 'SPARSE_IMAGE_CANCELLED' && error.expansionResult.cancelled && error.expansionResult.manifest.complete === false);
  await stopped; assert.equal(service.controllers.size, 0); assert.equal(service.running.size, 0);
  const [directory] = await readdir(f.output); assert.equal(JSON.parse(await readFile(path.join(f.output, directory, 'manifest.json'), 'utf8')).status, 'cancelled');
});

test('manifest replacement cannot be overwritten and reports its identity failure separately', async t => {
  const f = await fixture(t), service = new SparseImageService(), plan = await service.inspect({imagePath: f.source}); let changed = false;
  await assert.rejects(service.expand({...args(plan, f.output), onProgress: data => {
    if (changed || data.phase !== 'expanding' || data.bytes !== data.totalBytes) return; changed = true;
    const directory = path.join(f.output, readdirSync(f.output)[0]), manifest = path.join(directory, 'manifest.json'); renameSync(manifest, path.join(directory, 'original-manifest.json')); writeFileSync(manifest, 'unrelated replacement');
  }}), error => error.code === 'SPARSE_IMAGE_OUTPUT_CHANGED' && typeof error.expansionResult.manifestError === 'string' && error.expansionResult.status === 'failed');
  assert.equal(await readFile(path.join(f.output, (await readdir(f.output))[0], 'manifest.json'), 'utf8'), 'unrelated replacement');
});

test('manifest close failure preserves a published success and does not replace a cancellation error', async t => {
  const f = await fixture(t), service = new SparseImageService({closeManifestFile: async handle => { await handle.close(); throw new Error('injected close failure'); }});
  let plan = await service.inspect({imagePath: f.source});
  const result = await service.expand(args(plan, f.output)); assert.equal(result.status, 'complete'); assert.equal(result.manifest.complete, true); assert.equal(result.warnings[0].code, 'SPARSE_IMAGE_MANIFEST_CLOSE'); assert.deepEqual(await readFile(result.imagePath), f.raw);
  plan = await service.inspect({imagePath: f.source}); const controller = new AbortController();
  await assert.rejects(service.expand({...args(plan, f.output), signal: controller.signal, onProgress: data => { if (data.phase === 'expanding') controller.abort(); }}), error => error.code === 'SPARSE_IMAGE_CANCELLED' && error.expansionResult.status === 'cancelled' && error.expansionResult.manifest.complete === false && error.expansionResult.warnings[0].code === 'SPARSE_IMAGE_MANIFEST_CLOSE');
});
