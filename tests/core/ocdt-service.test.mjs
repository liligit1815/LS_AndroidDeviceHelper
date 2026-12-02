import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs, {mkdtemp, readFile, writeFile, readdir, rm, mkdir} from 'node:fs/promises';
import {syncBuiltinESMExports} from 'node:module';
import os from 'node:os';
import path from 'node:path';
import {analyzeOcdtBuffer, buildOcdtImage, OcdtService, OCDT_LAYOUTS} from '../../desktop/core/ocdt-service.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
// Independent fixed binary vector: project 0x1234 in the three TDCO fields.
// Tail encodes zero plaintext; no upstream device database or sample copied.
const HEADER = Buffer.from('5444434f010000001000000034000000', 'hex');
const CONFIG = Buffer.from('35779796c476567615b6968757567656979687575676569796875756765697968757567656979687575676569796875756765697', 'hex');
function fixture({layout = 'qcom-128k', signed = false} = {}) {
  const image = Buffer.alloc(OCDT_LAYOUTS[layout]);
  HEADER.copy(image); CONFIG.copy(image, 16);
  if (signed) {
    for (const offset of [0x1000, 0x2000]) {
      image.write('OSIG', offset); image.writeUInt32LE(1, offset + 4);
      image.fill(0x12, offset + 0x10, offset + 0x20);
      image.write('abcdef0123456789abcdef0123456789', offset + 0x20);
      image.copy(image, offset + 0x40, 0, 68);
      image.fill(0x5a, offset + 0x100, offset + 0x200);
    }
  }
  return image;
}
const generate = (overrides = {}) => buildOcdtImage({layout: 'qcom-128k', projectId: 4660, variant: 'standard', osigMode: 'unsigned', ...overrides});
async function temporary(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'lsadh-ocdt-test-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  return directory;
}

// Faults occur at real filesystem boundaries; the image is still written,
// validated and published through the production implementation.
async function withFilesystemFault(method, replacement, operation) {
  const original = fs[method];
  fs[method] = (...args) => replacement(original, ...args);
  syncBuiltinESMExports();
  try { return await operation(); }
  finally { fs[method] = original; syncBuiltinESMExports(); }
}

test('OCDT independently encoded fixture yields exact header, IDs and hash without authorizing hardware', () => {
  assert.equal(CONFIG.length, 52);
  const bytes = fixture(), before = Buffer.from(bytes), result = analyzeOcdtBuffer(bytes);
  assert.equal(result.structurallyValid, true);
  assert.equal(result.layout, 'qcom-128k');
  assert.deepEqual(result.tdco.projectIds, [4660, 4660, 4660]);
  assert.equal(result.tdco.variant, 'standard');
  assert.equal(result.sha256, digest(bytes));
  assert.equal(result.projectIdsNonEmpty, true);
  assert.equal(result.hardwareCompatibility, 'not-verified');
  assert.ok(result.warnings.some(item => item.code === 'osig-missing'));
  assert.deepEqual(bytes, before);
});

test('OCDT generation implements all three configuration variants in both exact layouts', () => {
  for (const layout of Object.keys(OCDT_LAYOUTS)) {
    for (const variant of ['standard', 'fill02', 'geyixue_fill']) {
      const built = generate({layout, variant, osigMode: layout === 'qcom-128k' ? 'unsigned' : 'none'});
      assert.equal(built.image.length, OCDT_LAYOUTS[layout]);
      assert.deepEqual(built.image.subarray(0, 16), HEADER);
      assert.equal(built.analysis.tdco.variant, variant);
      const expected = Buffer.from(CONFIG);
      if (variant === 'fill02') { expected[2] = 0xb7; expected[6] = 0x76; expected[10] = 0xb6; }
      if (variant === 'geyixue_fill') expected.fill(0, 22);
      assert.deepEqual(built.image.subarray(16, 68), expected);
      assert.deepEqual(built.analysis.tdco.projectIds, [4660, 4660, 4660]);
      assert.ok(built.analysis.structurallyValid);
    }
  }
});

test('unsigned OSIG layouts are explicit and signature absence cannot be mistaken for verification', () => {
  const qcom = generate();
  assert.equal(qcom.analysis.osig.filter(block => block.present).length, 2);
  for (const block of qcom.analysis.osig) {
    assert.equal(block.version, 0);
    assert.equal(block.signaturePresent, false);
    assert.equal(block.signatureStatus, 'absent');
    assert.equal(block.tdcoCopy.offset, 0x50);
    assert.equal(block.tdcoCopy.headerValid, true);
    assert.equal(block.tdcoCopy.hasConfiguration, false);
  }
  assert.ok(qcom.analysis.warnings.some(item => item.code === 'unsigned-osig'));
  const mtk = generate({layout: 'mtk-8m', osigMode: 'unsigned'});
  assert.equal(mtk.analysis.osig[0].present, true);
  assert.equal(mtk.analysis.osig[1].present, false);
  assert.equal(mtk.analysis.osig[0].tdcoCopy.present, false);
  assert.throws(() => generate({osigMode: 'none'}), /128 KiB/);
  assert.throws(() => generate({osigMode: undefined}), /明确选择/);
});

test('analysis reports all malformed TDCO structural fields and refuses high-bit magic aliases', () => {
  const corruptions = [
    [bytes => { bytes[0] = 0xd4; }, 'magic'],
    [bytes => bytes.writeUInt16LE(2, 4), 'header-version'],
    [bytes => bytes.writeUInt16LE(1, 6), 'header-version'],
    [bytes => bytes.writeUInt32LE(0xfffffff0, 8), 'config-range'],
    [bytes => bytes.writeUInt32LE(0xffffffff, 12), 'config-range'],
    [bytes => bytes.writeUInt32LE(12, 8), 'config-range'],
    [bytes => bytes.writeUInt32LE(51, 12), 'config-range'],
  ];
  for (const [corrupt, code] of corruptions) {
    const bytes = fixture(); corrupt(bytes);
    const result = analyzeOcdtBuffer(bytes);
    assert.equal(result.structurallyValid, false);
    assert.ok(result.errors.some(item => item.code === code), code);
  }
  assert.equal(analyzeOcdtBuffer(Buffer.alloc(7)).structurallyValid, false);
  assert.ok(analyzeOcdtBuffer(fixture().subarray(0, 4096)).errors.some(item => item.code === 'size'));
  assert.throws(() => analyzeOcdtBuffer('TDCO'), /Buffer/);
});

test('empty, partly empty, custom and mixed project configuration are distinguished', () => {
  for (const fill of [0, 255]) {
    const bytes = fixture(); bytes.fill(fill, 16, 68);
    const result = analyzeOcdtBuffer(bytes);
    assert.equal(result.structurallyValid, false);
    assert.equal(result.projectIdsNonEmpty, false);
    assert.deepEqual(result.tdco.projectIds, [0, 0, 0]);
  }
  const partial = fixture(); partial[16] = 0x76; partial[17] = 0x56;
  assert.deepEqual(analyzeOcdtBuffer(partial).tdco.projectIds, [0, 4660, 4660]);
  assert.equal(analyzeOcdtBuffer(partial).structurallyValid, false);
  const mixed = fixture(); mixed[20] ^= 0x10;
  assert.equal(analyzeOcdtBuffer(mixed).tdco.variant, 'mixed_projid');
  assert.deepEqual(analyzeOcdtBuffer(mixed).tdco.projectIds, [4660, 4661, 4660]);
  const custom = fixture(); custom[29] ^= 0x10;
  assert.equal(analyzeOcdtBuffer(custom).tdco.variant, 'custom');
});

test('OSIG exposes signature presence, copies, hashes and mismatches without claiming RSA validation', () => {
  const image = fixture({signed: true}), result = analyzeOcdtBuffer(image);
  const primary = result.osig[0];
  assert.equal(primary.md5, 'abcdef0123456789abcdef0123456789');
  assert.equal(primary.signatureStatus, 'present-unverified');
  assert.equal(primary.tdcoCopy.offset, 0x40);
  assert.equal(primary.tdcoCopy.matchesMain, true);
  image[0x2040 + 16] ^= 0x10;
  const changed = analyzeOcdtBuffer(image);
  assert.ok(changed.warnings.some(item => item.code === 'osig-config-mismatch'));
  assert.ok(changed.warnings.some(item => item.code === 'osig-backup-differs'));
  image[0x1000] = 0xcf;
  assert.equal(analyzeOcdtBuffer(image).osig[0].present, false);
});

test('preserving OSIG requires unchanged layout/configuration and the analyzed backup hash', () => {
  const sourceBuffer = fixture({signed: true}), sourceHash = digest(sourceBuffer);
  const valid = {sourceBuffer, expectedSourceSha256: sourceHash, osigMode: 'preserve'};
  const built = generate(valid);
  assert.deepEqual(built.image, sourceBuffer);
  assert.equal(built.analysis.osig[0].signatureStatus, 'present-unverified');
  assert.throws(() => generate({...valid, projectId: 4661}), /不能修改/);
  assert.throws(() => generate({...valid, variant: 'fill02'}), /不能修改/);
  assert.throws(() => generate({...valid, layout: 'mtk-8m'}), /布局/);
  assert.throws(() => generate({...valid, expectedSourceSha256: '0'.repeat(64)}), /SHA-256/);
  assert.throws(() => generate({...valid, expectedSourceSha256: undefined}), /SHA-256/);
  assert.throws(() => generate({sourceBuffer, expectedSourceSha256: sourceHash}), /不使用备份/);
  const noOsig = fixture();
  assert.throws(() => generate({...valid, sourceBuffer: noOsig, expectedSourceSha256: digest(noOsig)}), /缺少/);
});

test('special/mixed configuration can be preserved from an explicit source without a device database', () => {
  const sourceBuffer = fixture({signed: true}); sourceBuffer[20] ^= 0x10;
  const options = {
    layout: 'qcom-128k', variant: 'preserve-config', osigMode: 'preserve',
    sourceBuffer, expectedSourceSha256: digest(sourceBuffer), expectedProjectIds: [4660, 4661, 4660],
  };
  const built = buildOcdtImage(options);
  assert.deepEqual(built.image, sourceBuffer);
  assert.equal(built.analysis.tdco.variant, 'mixed_projid');
  assert.throws(() => buildOcdtImage({...options, expectedProjectIds: [4660, 4660, 4660]}), /三个 Project ID/);
  assert.throws(() => buildOcdtImage({...options, projectId: 4660}), /不能同时修改/);
});

test('generation rejects truncating, coercive and ambiguous project IDs and unknown options', () => {
  for (const projectId of [0, -1, 65536, 1.5, NaN, Infinity, true, null, '0x1234', '1e3', ' 12', '00012', {}, '12.0']) {
    assert.throws(() => generate({projectId}), /Project ID/);
  }
  assert.deepEqual(generate({projectId: '65535'}).analysis.tdco.projectIds, [65535, 65535, 65535]);
  assert.throws(() => generate({layout: '__proto__'}), /布局/);
  assert.throws(() => generate({variant: 'mixed_projid'}), /变体/);
  assert.throws(() => generate({osigMode: 'signed'}), /OSIG/);
});

test('service creates a verified image, never overwrites outputs and cleans its own staging directory', async t => {
  const outputDirectory = await temporary(t), service = new OcdtService();
  const options = {layout: 'qcom-128k', projectId: 4660, osigMode: 'unsigned', outputDirectory, fileName: '分析结果.img'};
  const result = await service.generate(options);
  assert.equal(result.sha256, digest(await readFile(result.path)));
  assert.equal(result.analysis.structurallyValid, true);
  const before = await readFile(result.path);
  await assert.rejects(service.generate({...options, projectId: 22}), /已存在/);
  assert.deepEqual(await readFile(result.path), before);
  assert.deepEqual(await readdir(outputDirectory), ['分析结果.img']);
  assert.equal((await service.analyze({inputPath: result.path})).sha256, result.sha256);
  for (const fileName of ['../escape.img', 'CON.img', 'colon:name.img', 'file.bin', 'bad.img.']) {
    await assert.rejects(service.generate({...options, fileName}));
  }
  await assert.rejects(service.generate({...options, outputDirectory: '.'}), /绝对路径/);
});

test('service clone retains every byte including unmodeled data and refuses changed or overwritten sources', async t => {
  const directory = await temporary(t), inputPath = path.join(directory, 'source.img'), service = new OcdtService();
  const source = fixture({signed: true}); source[0x3000] = 0x78;
  await writeFile(inputPath, source);
  const analyzed = await service.analyze({inputPath});
  const options = {inputPath, expectedSourceSha256: analyzed.sha256, outputDirectory: directory, fileName: 'backup.img'};
  const result = await service.clone(options);
  assert.deepEqual(await readFile(result.path), source);
  assert.deepEqual(await readFile(inputPath), source);
  await assert.rejects(service.clone({...options, fileName: 'source.img'}), /已存在/);
  const changed = Buffer.from(source); changed[0x3001] = 1; await writeFile(inputPath, changed);
  await assert.rejects(service.clone({...options, fileName: 'other.img'}), /已变化/);
});

test('file service preserves explicit source configuration and refuses renderer-supplied binary data', async t => {
  const outputDirectory = await temporary(t), sourcePath = path.join(outputDirectory, 'source.img'), service = new OcdtService();
  const original = fixture({signed: true}); original[20] ^= 0x10;
  await writeFile(sourcePath, original);
  const inspected = await service.analyze({inputPath: sourcePath});
  const result = await service.generate({
    layout: inspected.layout, variant: 'preserve-config', osigMode: 'preserve',
    sourcePath, expectedSourceSha256: inspected.sha256, expectedProjectIds: inspected.tdco.projectIds,
    outputDirectory, fileName: 'preserved.img',
  });
  assert.equal(result.source.sha256, inspected.sha256);
  assert.equal(result.osigMode, 'preserve');
  assert.deepEqual(await readFile(result.path), original);
  assert.deepEqual(await readFile(sourcePath), original);
  await assert.rejects(service.generate({
    layout: 'qcom-128k', projectId: 4660, osigMode: 'preserve', sourceBuffer: original, outputDirectory,
  }), /sourcePath/);
});

test('concurrent publication permits exactly one operation and preserves the winning output', async t => {
  const outputDirectory = await temporary(t), service = new OcdtService();
  const options = {layout: 'qcom-128k', osigMode: 'unsigned', outputDirectory, fileName: 'same.img'};
  const results = await Promise.allSettled([service.generate({...options, projectId: 1}), service.generate({...options, projectId: 2})]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  const winner = results.find(result => result.status === 'fulfilled').value;
  assert.equal(digest(await readFile(winner.path)), winner.sha256);
  assert.deepEqual(await readdir(outputDirectory), ['same.img']);
});

test('service rejects folders/oversized inputs, analyzes corrupted inputs read-only and honors cancellation', async t => {
  const directory = await temporary(t), service = new OcdtService(), inputPath = path.join(directory, 'invalid.img');
  await assert.rejects(service.analyze({inputPath: directory}), /常规/);
  await assert.rejects(service.analyze({inputPath: 'relative.img'}), /绝对路径/);
  await writeFile(inputPath, Buffer.alloc(OCDT_LAYOUTS['mtk-8m'] + 1));
  await assert.rejects(service.analyze({inputPath}), /长度/);
  await writeFile(inputPath, Buffer.alloc(128 * 1024));
  const report = await service.analyze({inputPath});
  assert.equal(report.structurallyValid, false);
  assert.deepEqual(await readFile(inputPath), Buffer.alloc(128 * 1024));
  const controller = new AbortController(); controller.abort();
  await assert.rejects(service.generate({layout: 'mtk-8m', projectId: 1, osigMode: 'none', outputDirectory: directory, signal: controller.signal}), {name: 'AbortError'});
  await mkdir(path.join(directory, 'existing.img'));
  await assert.rejects(service.generate({layout: 'mtk-8m', projectId: 1, osigMode: 'none', outputDirectory: directory, fileName: 'existing.img'}));
  assert.ok(!(await readdir(directory)).some(name => name.startsWith('.lsadh-ocdt-')));
});

test('cleanup failure preserves a published success and leaves its verified artifact discoverable', async t => {
  const outputDirectory = await temporary(t), service = new OcdtService();
  const result = await withFilesystemFault('rm', async () => {
    throw Object.assign(new Error('staging is temporarily busy'), {code: 'EBUSY'});
  }, () => service.generate({layout: 'qcom-128k', projectId: 4660, osigMode: 'unsigned', outputDirectory, fileName: 'published.img'}));
  assert.equal(digest(await readFile(result.path)), result.sha256);
  assert.equal(result.analysis.structurallyValid, true);
  const warning = result.analysis.warnings.find(item => item.code === 'staging-cleanup-failed');
  assert.ok(warning);
  assert.match(warning.message, /EBUSY/);
  assert.ok((await readdir(outputDirectory)).some(name => name.startsWith('.lsadh-ocdt-')));
});

test('cleanup failure never hides the original publication error or changes an existing file', async t => {
  const outputDirectory = await temporary(t), service = new OcdtService();
  const destination = path.join(outputDirectory, 'existing.img'), original = fixture();
  await writeFile(destination, original);
  await withFilesystemFault('rm', async () => {
    throw Object.assign(new Error('cleanup denied'), {code: 'EPERM'});
  }, () => assert.rejects(service.generate({layout: 'qcom-128k', projectId: 4661, osigMode: 'unsigned', outputDirectory, fileName: 'existing.img'}), error => {
    assert.match(error.message, /输出文件已存在/);
    assert.equal(error.cause.code, 'EEXIST');
    return true;
  }));
  assert.deepEqual(await readFile(destination), original);
});

test('all service cancellation exits have a stable code and staging cancellation publishes nothing', async t => {
  const outputDirectory = await temporary(t), service = new OcdtService();
  const controller = new AbortController(); controller.abort('cancelled by caller');
  for (const operation of [
    () => service.analyze({inputPath: path.join(outputDirectory, 'absent.img'), signal: controller.signal}),
    () => service.clone({inputPath: path.join(outputDirectory, 'absent.img'), signal: controller.signal}),
    () => service.generate({layout: 'qcom-128k', projectId: 1, osigMode: 'unsigned', outputDirectory, signal: controller.signal}),
  ]) await assert.rejects(operation(), {name: 'AbortError', code: 'OCDT_CANCELLED'});
  const duringWrite = new AbortController();
  await withFilesystemFault('open', async (originalOpen, filePath, flags, ...args) => {
    const handle = await originalOpen(filePath, flags, ...args);
    if (flags === 'wx') {
      const originalWrite = handle.writeFile.bind(handle);
      handle.writeFile = async (...writeArgs) => { duringWrite.abort(); return originalWrite(...writeArgs); };
    }
    return handle;
  }, () => assert.rejects(service.generate({layout: 'mtk-8m', projectId: 1, osigMode: 'none', outputDirectory, fileName: 'cancelled.img', signal: duringWrite.signal}), {name: 'AbortError', code: 'OCDT_CANCELLED'}));
  assert.deepEqual(await readdir(outputDirectory), []);
});

test('cancellation after atomic publication retains the successful verified result', async t => {
  const outputDirectory = await temporary(t), service = new OcdtService(), controller = new AbortController();
  const result = await withFilesystemFault('link', async (originalLink, ...args) => {
    await originalLink(...args);
    controller.abort();
  }, () => service.generate({layout: 'qcom-128k', projectId: 4660, osigMode: 'unsigned', outputDirectory, fileName: 'finished.img', signal: controller.signal}));
  assert.equal(controller.signal.aborted, true);
  assert.equal(digest(await readFile(result.path)), result.sha256);
  assert.deepEqual(await readdir(outputDirectory), ['finished.img']);
});
