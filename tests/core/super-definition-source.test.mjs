import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {writeFileSync} from 'node:fs';
import {mkdtemp, mkdir, writeFile, readFile, rm, symlink} from 'node:fs/promises';
import {importSuperDefinition} from '../../desktop/core/super-definition-source.mjs';

const valid = () => ({block_devices: [{size: '8,388,608'}], groups: [{name: 'main', maximum_size: '4_194_304'}], partitions: [{name: 'system_a', size: '4096', group_name: 'main', path: 'IMAGES/system.img'}, {name: 'system_b', size: 0, group: 'main', path: ''}]});
async function fixture(t, definition = valid(), files = {'IMAGES/system.img': Buffer.alloc(4096, 1)}, definitionName = 'META/super_def.json') {
  const base = path.resolve(os.tmpdir()), root = await mkdtemp(path.join(base, 'lsadh-super-definition-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(root)), base); assert.ok(path.basename(root).startsWith('lsadh-super-definition-')); await rm(root, {recursive: true, force: true}); });
  const definitionPath = path.join(root, definitionName);
  for (const [relative, bytes] of Object.entries({...files, [definitionName]: typeof definition === 'string' || Buffer.isBuffer(definition) ? definition : JSON.stringify(definition)})) {
    const file = path.join(root, relative); await mkdir(path.dirname(file), {recursive: true}); await writeFile(file, bytes);
  }
  return {rootDirectory: root, definitionPath};
}
const read = options => importSuperDefinition(options);

test('OPLUS definition preserves all dynamic partitions and groups with explicit compatible defaults', async t => {
  const options = await fixture(t), result = await read(options), {definition} = result;
  assert.equal(result.rootDirectory, options.rootDirectory);
  assert.deepEqual(definition.blockDevices, [{name: 'super', sizeBytes: 8388608, alignment: 1048576, alignmentOffset: 0, blockSize: 4096}]);
  assert.equal(definition.deviceSize, 8388608); assert.equal(definition.metadataMaxSize, 65536); assert.equal(definition.metadataSlotCount, 2); assert.equal(definition.logicalBlockSize, 4096);
  assert.deepEqual(definition.groups, [{name: 'default', maximumSize: 0, flags: 0}, {name: 'main', maximumSize: 4194304, flags: 0}]);
  assert.deepEqual(definition.partitions.map(({name, sizeBytes, groupName, attributes}) => ({name, sizeBytes, groupName, attributes})), [{name: 'system_a', sizeBytes: 4096, groupName: 'main', attributes: 1}, {name: 'system_b', sizeBytes: 0, groupName: 'main', attributes: 1}]);
  assert.equal(definition.partitions[0].imagePath, path.join(options.rootDirectory, 'IMAGES', 'system.img'));
  assert.equal(definition.partitions[1].imagePath, null); assert.equal(definition.partitions[1].imageSource, null);
  assert.equal(result.excluded.length, 0); assert.ok(result.diagnostics.some(row => row.code === 'SUPER_DEFINITION_COMPATIBILITY_DEFAULTS'));
});

test('source digest and exact stat identity are returned; images have identity without pretending full hash verification', async t => {
  const options = await fixture(t), result = await read(options), bytes = await readFile(options.definitionPath);
  assert.equal(result.source.sha256, createHash('sha256').update(bytes).digest('hex')); assert.equal(result.source.fileSize, bytes.length);
  assert.deepEqual(result.sourceFiles, [result.source]);
  for (const value of Object.values(result.source.identity)) assert.equal(typeof value, 'string');
  const image = result.definition.partitions[0].imageSource;
  assert.equal(image.fileSize, 4096); assert.equal(image.sha256, undefined);
  for (const value of Object.values(image.identity)) assert.equal(typeof value, 'string');
});

test('decimal number, decimal string, hex, comma and underscore integers have the same exact meaning', async t => {
  for (const size of [8388608, '8388608', '0x800000', '0X80_0000', '8,388,608', '8_388_608']) {
    const definition = valid(); definition.block_devices[0].size = size; definition.partitions[0].size = '0x1000';
    const result = await read(await fixture(t, definition)); assert.equal(result.definition.deviceSize, 8388608); assert.equal(result.definition.partitions[0].sizeBytes, 4096);
  }
});

test('malformed, negative, rounded, mixed-separator and out-of-range numbers never become zero', async t => {
  for (const size of ['', null, false, {}, -1, 0, 1.5, Number.MAX_SAFE_INTEGER + 1, '0x', '8,,388,608', '83,88,608', '8_388,608', '_8388608', '8388608_', '8__388', '+8388608', '-0', '8MiB', '1e6', '0x_800000', String(16 * 1024 ** 4 + 4096)]) {
    const definition = valid(); definition.block_devices[0].size = size;
    await assert.rejects(read(await fixture(t, definition)), error => /^SUPER_DEFINITION_(?:NUMBER|JSON)_INVALID$/.test(error.code), String(size));
  }
  for (const token of ['4096.00000000000001', '4.096e3', '-0']) {
    const input = JSON.stringify(valid()).replace('"size":"4096"', `"size":${token}`);
    await assert.rejects(read(await fixture(t, input)), {code: 'SUPER_DEFINITION_JSON_INVALID'});
  }
});

test('JSON rejects duplicate keys including escaped duplicates and invalid UTF-8', async t => {
  for (const input of [JSON.stringify(valid()).replace('"size":"4096"', '"size":"4096","size":"0"'), JSON.stringify(valid()).replace('"size":"4096"', '"size":"4096","si\\u007ae":"0"'), '{"block_devices":[],"block_devices":[]}', Buffer.from([0xff, 0xfe, 0x7b, 0x7d])]) {
    await assert.rejects(read(await fixture(t, input)), {code: 'SUPER_DEFINITION_JSON_INVALID'});
  }
});

test('unknown fields and wrong collection shapes are reported instead of ignored', async t => {
  for (const mutate of [d => d.unknown = 1, d => d.block_devices[0].alignmentOffset = 0, d => d.groups[0].maximumSize = 1, d => d.partitions[0].attr = 1, d => d.super_meta = {size: 0, flags: 0}]) {
    const definition = valid(); mutate(definition); await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_FIELD_UNSUPPORTED'});
  }
  for (const field of ['block_devices', 'groups', 'partitions']) { const definition = valid(); definition[field] = {}; await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_SCHEMA_INVALID'}); }
});

test('zero or multiple block devices are rejected instead of silently selecting the first', async t => {
  for (const devices of [[], [{size: 8388608}, {size: 8388608, name: 'super_b'}]]) {
    const definition = valid(); definition.block_devices = devices; await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_MULTI_DEVICE_UNSUPPORTED'});
  }
});

test('explicit geometry, writable attributes and zero flags are preserved', async t => {
  const definition = valid(); definition.block_devices[0] = {name: 'custom_super', size: 8388608, alignment: 8192, alignment_offset: 4096, block_size: 4096, flags: 0}; definition.partitions[0].attributes = '0x0'; definition.groups[0].flags = 0;
  const result = await read(await fixture(t, definition));
  assert.equal(result.definition.blockDevices[0].name, 'custom_super'); assert.equal(result.definition.alignment, 8192); assert.equal(result.definition.blockDevices[0].alignmentOffset, 4096); assert.equal(result.definition.partitions[0].attributes, 0);
});

test('unsupported slot flags and partition attributes are never stripped', async t => {
  for (const mutate of [d => d.block_devices[0].flags = 1, d => d.groups[0].flags = 1, d => d.partitions[0].attributes = 2, d => d.partitions[0].attributes = 'readonly']) {
    const definition = valid(); mutate(definition); await assert.rejects(read(await fixture(t, definition)), error => ['SUPER_DEFINITION_FLAGS_UNSUPPORTED', 'SUPER_DEFINITION_ATTRIBUTES_UNSUPPORTED', 'SUPER_DEFINITION_NUMBER_INVALID'].includes(error.code));
  }
});

test('unsupported block sizes and invalid alignments fail explicitly without rounding', async t => {
  for (const block_size of [512, 8192, 0]) { const definition = valid(); definition.block_devices[0].block_size = block_size; await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_BLOCK_SIZE_UNSUPPORTED'}); }
  for (const patch of [{size: 8388609}, {alignment: 512}, {alignment: 8192, alignment_offset: 8192}, {alignment: 0, alignment_offset: 4096}, {alignment_offset: 512}]) {
    const definition = valid(); Object.assign(definition.block_devices[0], patch); await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_GEOMETRY_INVALID'});
  }
});

test('missing groups use an explicit default group while undefined named groups and conflicting aliases fail', async t => {
  const definition = valid(); delete definition.groups; delete definition.partitions[0].group_name; delete definition.partitions[1].group;
  assert.deepEqual((await read(await fixture(t, definition))).definition.groups, [{name: 'default', maximumSize: 0, flags: 0}]);
  const missing = valid(); delete missing.groups; await assert.rejects(read(await fixture(t, missing)), {code: 'SUPER_DEFINITION_GROUP_MISSING'});
  const conflict = valid(); conflict.partitions[0].group = 'other'; await assert.rejects(read(await fixture(t, conflict)), {code: 'SUPER_DEFINITION_GROUP_INVALID'});
  const duplicate = valid(); duplicate.groups.push({name: 'MAIN', maximum_size: 0}); await assert.rejects(read(await fixture(t, duplicate)), {code: 'SUPER_DEFINITION_DUPLICATE_NAME'});
});

test('group quotas and total device capacity use declared bytes without silent auto-enlargement', async t => {
  const group = valid(); group.partitions[0].size = 8192; group.groups[0].maximum_size = 4096; await assert.rejects(read(await fixture(t, group)), {code: 'SUPER_DEFINITION_GROUP_CAPACITY'});
  const device = valid(); delete device.groups; for (const part of device.partitions) { part.size = 8388608; part.path = 'IMAGES/system.img'; delete part.group; delete part.group_name; }
  await assert.rejects(read(await fixture(t, device)), {code: 'SUPER_DEFINITION_DEVICE_CAPACITY'});
  const aligned = valid(); aligned.partitions[0].size = 512; await assert.rejects(read(await fixture(t, aligned)), {code: 'SUPER_DEFINITION_PARTITION_INVALID'});
});

test('non-dynamic rows remain visible exclusions and do not require missing physical images', async t => {
  const definition = valid(); definition.partitions.push({name: 'bootloader', size: 512, group_name: 'physical', path: 'missing.bin', is_dynamic: false});
  const result = await read(await fixture(t, definition));
  assert.equal(result.definition.partitions.length, 2); assert.equal(result.excluded.length, 1);
  assert.equal(result.excluded[0].name, 'bootloader'); assert.equal(result.excluded[0].row, 3); assert.equal(result.excluded[0].sizeBytes, 512); assert.equal(result.excluded[0].severity, 'info'); assert.equal(result.excluded[0].acknowledgeable, false);
});

test('is_dynamic must be a real boolean and all-non-dynamic inputs cannot create a fake complete super', async t => {
  for (const is_dynamic of ['false', 0, null]) { const definition = valid(); definition.partitions[0].is_dynamic = is_dynamic; await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_SCHEMA_INVALID'}); }
  const definition = valid(); definition.partitions.forEach(part => part.is_dynamic = false); await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_NO_DYNAMIC_PARTITIONS'});
});

test('partition duplicates and overlong or non-ASCII names cannot truncate into LP metadata', async t => {
  const duplicate = valid(); duplicate.partitions[1].name = 'SYSTEM_A'; await assert.rejects(read(await fixture(t, duplicate)), {code: 'SUPER_DEFINITION_DUPLICATE_NAME'});
  for (const name of ['', 'x'.repeat(37), '系统', 'system a', 'a/b']) { const definition = valid(); definition.partitions[0].name = name; await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_NAME_INVALID'}); }
});

test('zero-sized no-path partition stays empty even if a same-name image exists', async t => {
  const options = await fixture(t, valid(), {'IMAGES/system.img': Buffer.alloc(4096), 'IMAGES/system_b.img': Buffer.alloc(4096)});
  const empty = (await read(options)).definition.partitions[1]; assert.equal(empty.imagePath, null); assert.deepEqual(empty.provenance.resolution, ['explicit-empty-partition']);
});

test('zero size with a declared path is a conflict and nonzero empty file is not an empty partition', async t => {
  const definition = valid(); definition.partitions[1].path = 'IMAGES/system.img'; await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_EMPTY_PARTITION_CONFLICT'});
  await assert.rejects(read(await fixture(t, valid(), {'IMAGES/system.img': Buffer.alloc(0)})), {code: 'SUPER_DEFINITION_IMAGE_INVALID'});
});

test('empty path for a nonzero partition resolves only an existing unique basename candidate', async t => {
  const definition = valid(); definition.partitions[0].path = '';
  const result = await read(await fixture(t, definition, {'IMAGES/system_a.img': Buffer.alloc(4096)})); assert.ok(result.definition.partitions[0].imagePath.endsWith('system_a.img'));
  await assert.rejects(read(await fixture(t, definition, {})), {code: 'SUPER_DEFINITION_IMAGE_MISSING'});
});

test('IMAGES prefix correction and definition-relative lookup are explicit provenance rules', async t => {
  const result = await read(await fixture(t, valid(), {'system.img': Buffer.alloc(4096)}));
  assert.ok(result.definition.partitions[0].provenance.resolution.includes('images-prefix-stripped'));
  const definition = valid(); definition.partitions[0].path = 'nested/system.img';
  const nested = await read(await fixture(t, definition, {'META/nested/system.img': Buffer.alloc(4096)}));
  assert.ok(nested.definition.partitions[0].provenance.resolution.includes('definition-relative'));
});

test('multiple matching direct or fallback paths are errors; recursive guessing is never performed', async t => {
  await assert.rejects(read(await fixture(t, valid(), {'IMAGES/system.img': Buffer.alloc(4096), 'system.img': Buffer.alloc(4096)})), error => error.code === 'SUPER_DEFINITION_IMAGE_AMBIGUOUS' && error.candidates.length === 2);
  await assert.rejects(read(await fixture(t, valid(), {'some/deep/system.img': Buffer.alloc(4096), 'another/deep/system.img': Buffer.alloc(4096)})), {code: 'SUPER_DEFINITION_IMAGE_MISSING'});
});

test('declared absolute, traversal, alternate-stream and Windows ambiguous paths are rejected', async t => {
  for (const imagePath of ['../system.img', '/system.img', 'C:/system.img', 'IMAGES/../system.img', 'IMAGES/system.img:stream', 'IMAGES//system.img', 'IMAGES/./system.img', 'IMAGES/NUL.img', 'IMAGES/system.img ', ' IMAGES/system.img']) {
    const definition = valid(); definition.partitions[0].path = imagePath; await assert.rejects(read(await fixture(t, definition)), {code: 'SUPER_DEFINITION_PATH_INVALID'}, imagePath);
  }
  const a = await fixture(t), b = await fixture(t); await assert.rejects(read({rootDirectory: a.rootDirectory, definitionPath: b.definitionPath}), {code: 'SUPER_DEFINITION_PATH_OUTSIDE'});
});

test('root and intermediate junctions are not used even when they lead back inside the selected root', async t => {
  const options = await fixture(t), outer = await fixture(t, valid(), {}), link = path.join(outer.rootDirectory, 'linked');
  await symlink(options.rootDirectory, link, 'junction'); await assert.rejects(read({rootDirectory: link, definitionPath: path.join(link, 'META', 'super_def.json')}), {code: 'SUPER_DEFINITION_UNSAFE_PATH'});
  const definition = valid(); definition.partitions[0].path = 'linked/system.img';
  const inner = await fixture(t, definition, {'real/system.img': Buffer.alloc(4096)}); await symlink(path.join(inner.rootDirectory, 'real'), path.join(inner.rootDirectory, 'linked'), 'junction');
  await assert.rejects(read(inner), {code: 'SUPER_DEFINITION_UNSAFE_PATH'});
});

test('vendor metadata reference is validated and visibly not reused as a geometry proof', async t => {
  const definition = valid(); definition.super_meta = {path: 'IMAGES/super_meta.raw', size: '0x1000'}; definition.nv_id = '123'; definition.nv_text = 'variant';
  const result = await read(await fixture(t, definition)); assert.ok(result.diagnostics.some(row => row.code === 'SUPER_DEFINITION_VENDOR_METADATA_NOT_REUSED'));
  assert.equal(result.definition.metadataMaxSize, 65536); assert.equal(result.sourceFiles.length, 1);
});

test('definition and image changes during import are detected without modifying inputs', async t => {
  const options = await fixture(t), before = await readFile(path.join(options.rootDirectory, 'IMAGES/system.img'));
  await assert.rejects(read({...options, onProgress: event => { if (event.completed === 1) writeFileSync(options.definitionPath, JSON.stringify({...valid(), nv_id: 'changed'})); }}), {code: 'SUPER_DEFINITION_SOURCE_CHANGED'});
  assert.deepEqual(await readFile(path.join(options.rootDirectory, 'IMAGES/system.img')), before);
  const second = await fixture(t); await assert.rejects(read({...second, onProgress: event => { if (event.completed === 1) writeFileSync(path.join(second.rootDirectory, 'IMAGES/system.img'), Buffer.alloc(8192)); }}), {code: 'SUPER_DEFINITION_SOURCE_CHANGED'});
});

test('a newly appearing ambiguous fallback during import is not silently ignored', async t => {
  const options = await fixture(t); await assert.rejects(read({...options, onProgress: event => { if (event.completed === 1) writeFileSync(path.join(options.rootDirectory, 'system.img'), Buffer.alloc(4096)); }}), {code: 'SUPER_DEFINITION_IMAGE_AMBIGUOUS'});
});

test('cancellation is explicit before and during import; callback exceptions cannot change parsing', async t => {
  const options = await fixture(t); await assert.rejects(read({...options, signal: AbortSignal.abort()}), {code: 'SUPER_DEFINITION_CANCELLED'});
  const controller = new AbortController(); await assert.rejects(read({...options, signal: controller.signal, onProgress: () => controller.abort()}), {code: 'SUPER_DEFINITION_CANCELLED'});
  assert.equal((await read({...options, onProgress: () => { throw new Error('UI'); }})).definition.partitions.length, 2);
});
