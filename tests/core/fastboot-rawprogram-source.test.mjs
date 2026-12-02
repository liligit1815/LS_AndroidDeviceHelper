import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, mkdir, writeFile, readFile, rm, realpath, lstat, symlink} from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {importRawprogramSource} from '../../desktop/core/fastboot-rawprogram-source.mjs';

const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const attrs = extra => ({SECTOR_SIZE_IN_BYTES: '512', file_sector_offset: '0', filename: 'boot.img', label: 'boot', num_partition_sectors: '8', physical_partition_number: '0', start_sector: '2048', ...extra});
const program = extra => `<program ${Object.entries(attrs(extra)).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}="${escape(value)}"`).join(' ')} />`;
const xml = (rows, rootAttributes = '') => `<?xml version="1.0" encoding="utf-8"?>\n<data${rootAttributes}>\n${rows}\n</data>\n`;
async function fixture(t) {
  const parent = await mkdtemp(path.join(os.tmpdir(), 'ls-rawprogram-')), canonicalParent = await realpath(parent);
  const root = path.join(parent, 'firmware'), outside = path.join(parent, 'outside');
  await mkdir(root); await mkdir(outside);
  t.after(async () => {
    assert.equal(await realpath(parent), canonicalParent);
    assert.equal(path.dirname(canonicalParent), await realpath(os.tmpdir()));
    await rm(parent, {recursive: true});
  });
  const file = async (name, contents) => { const result = path.join(root, name); await mkdir(path.dirname(result), {recursive: true}); await writeFile(result, contents); return result; };
  await file('boot.img', Buffer.alloc(4096, 0x39));
  const run = async (source, options = {}) => {
    const sourcePath = await file('rawprogram.xml', source);
    return importRawprogramSource({rawprogramPaths: [sourcePath], rootDirectory: root, ...options});
  };
  return {parent, root, outside, file, run};
}
const error = (result, code) => {
  const found = result.diagnostics.find(item => item.code === code);
  assert.ok(found, JSON.stringify(result)); assert.equal(result.complete, false); return found;
};

test('imports named flash only, retains physical provenance and complete XML identity/hash', async t => {
  const f = await fixture(t), source = '\ufeff' + xml(program({size_in_KB: '4.000', start_byte_hex: '0x100000', sparse: 'false'}));
  const result = await f.run(source), file = result.sourceFiles[0], step = result.steps[0];
  assert.equal(result.kind, 'rawprogram'); assert.equal(result.sourceKind, 'rawprogram'); assert.equal(result.rootDirectory, await realpath(f.root));
  assert.equal(result.complete, true); assert.equal(result.imageChecksPending, true); assert.deepEqual(result.checks, []); assert.deepEqual(result.diagnostics, []);
  assert.equal(file.sha256, createHash('sha256').update(source).digest('hex'));
  assert.equal(file.fileSize, Buffer.byteLength(source)); assert.equal(file.kind, 'rawprogram');
  const stat = await lstat(file.path, {bigint: true});
  for (const field of ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs']) assert.equal(file.identity[field], String(stat[field]));
  assert.equal(step.action, 'flash'); assert.equal(step.partition, 'boot'); assert.equal(step.imagePath, await realpath(path.join(f.root, 'boot.img')));
  assert.equal(step.id, 'rawprogram-1-1'); assert.equal(step.line, 3); assert.equal(step.provenance.sourceLine, 3); assert.equal(step.provenance.row, 1);
  assert.equal(step.provenance.startSector, 2048); assert.equal(step.provenance.lun, 0); assert.equal(step.provenance.declaredBytes, 4096);
  assert.equal(step.provenance.numPartitionSectors, 8); assert.equal(step.provenance.sectorSize, 512); assert.equal(step.provenance.fileSectorOffset, 0); assert.equal(step.provenance.sparse, false);
  assert.ok(!Object.hasOwn(step, 'offset')); assert.ok(!Object.hasOwn(step, 'lun')); assert.ok(!Object.hasOwn(step, 'command'));
});

test('resolves relative paths against each XML and handles path separators/encoded literals', async t => {
  const f = await fixture(t), image = await f.file('images/boot & data.img', Buffer.alloc(512));
  const first = await f.file('pack/rawprogram.xml', xml(program({filename: '..\\images\\boot & data.img', label: 'boot_a', num_partition_sectors: '1'})));
  const second = await f.file('pack2/rawprogram.xml', xml(program({filename: '../boot.img', label: 'boot_b', start_sector: '4096'})));
  const result = await importRawprogramSource({rootDirectory: f.root, rawprogramPaths: [second, first, second]});
  assert.equal(result.sourceFiles.length, 2); assert.equal(result.steps.length, 2); assert.equal(result.steps[1].imagePath, await realpath(image));
  assert.deepEqual(result.steps.map(row => row.partition), ['boot_b', 'boot_a']);
});

test('UTF-8 declaration, CRLF line numbers, comments, explicit close tags and references are deterministic', async t => {
  const f = await fixture(t);
  const source = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\r\n<data>\r\n<!-- inert > and & text -->\r\n' + program({label: 'b&#111;ot'}).replace('&amp;#111;', '&#111;').replace(' />', '></program>') + '\r\n</data>';
  const result = await f.run(source);
  assert.equal(result.steps[0].partition, 'boot'); assert.equal(result.steps[0].line, 4);
});

test('all XML labels are grouped before any path eligibility decision, even later missing entries', async t => {
  const f = await fixture(t), first = await f.file('one.xml', xml(program({label: 'boot'}))), second = await f.file('two.xml', xml(program({filename: 'missing.img', label: 'BOOT'})));
  for (const paths of [[first, second], [second, first]]) {
    const result = await importRawprogramSource({rawprogramPaths: paths, rootDirectory: f.root});
    assert.equal(result.steps.length, 0); assert.equal(result.excluded.length, 2);
    assert.ok(result.excluded.every(item => item.code === 'RAWPROGRAM_LABEL_AMBIGUOUS' && item.acknowledgeable));
    assert.ok(result.diagnostics.filter(item => item.excludedId).every(item => item.id === item.excludedId));
  }
});

test('duplicate labels, zero-offset identical rows and segmented rows are never deduplicated into a flash', async t => {
  const f = await fixture(t);
  for (const second of [program({}), program({file_sector_offset: '8'}), program({filename: ''})]) {
    const result = await f.run(xml(program({}) + '\n' + second));
    assert.equal(result.steps.length, 0); assert.equal(result.excluded.length, 2);
    assert.ok(result.excluded.every(item => item.code === 'RAWPROGRAM_LABEL_AMBIGUOUS'));
  }
});

test('GPT rows remain neutral and require no file or expression evaluation', async t => {
  const f = await fixture(t), result = await f.run(xml([
    program({label: 'PrimaryGPT', filename: 'missing.bin', start_sector: 'NUM_DISK_SECTORS-1.'}),
    program({label: 'BackupGPT', filename: '', file_sector_offset: '10'}),
    program({label: 'partition', filename: 'gpt_backup0.bin'}), program({}),
  ].join('\n')));
  assert.equal(result.steps.length, 1); assert.equal(result.complete, true); assert.equal(result.excluded.length, 3);
  assert.ok(result.excluded.every(item => item.code === 'RAWPROGRAM_GPT_EXCLUDED' && item.severity === 'info' && !item.acknowledgeable));
});

test('a GPT-looking filename cannot make another duplicate label silently eligible', async t => {
  const f = await fixture(t), result = await f.run(xml(program({filename: 'gpt_main0.bin'}) + program({})));
  assert.equal(result.steps.length, 0); error(result, 'RAWPROGRAM_LABEL_AMBIGUOUS');
});

test('missing and empty filenames are visible exclusions while independent valid rows survive', async t => {
  const f = await fixture(t), result = await f.run(xml(program({filename: 'missing.img', label: 'vendor', start_sector: '4096'}) + program({filename: '', label: 'userdata'}) + program({})));
  assert.equal(result.steps.length, 1); assert.equal(result.excluded.length, 2);
  for (const code of ['RAWPROGRAM_IMAGE_MISSING', 'RAWPROGRAM_FILENAME_EMPTY']) assert.equal(error(result, code).acknowledgeable, true);
  assert.ok(result.steps.every(item => item.action === 'flash'));
});

test('unsupported patch/erase operations are explicit and participate in duplicate label prevention', async t => {
  const f = await fixture(t), result = await f.run(xml('<patch label="boot" filename="boot.img" />\n' + program({}) + '\n<erase label="userdata" />'));
  assert.equal(result.steps.length, 0); error(result, 'RAWPROGRAM_OPERATION_UNSUPPORTED'); error(result, 'RAWPROGRAM_LABEL_AMBIGUOUS');
  assert.equal(result.excluded.length, 3); assert.ok(result.excluded.every(item => item.acknowledgeable));
});

test('precise decimal ranges accept nonzero LBA and high LUN without making Fastboot offset arguments', async t => {
  const f = await fixture(t);
  const result = await f.run(xml(program({SECTOR_SIZE_IN_BYTES: '4096', start_sector: '0099999', num_partition_sectors: '1', physical_partition_number: '65535', file_sector_offset: undefined})));
  assert.equal(result.steps[0].provenance.startSector, 99999); assert.equal(result.steps[0].provenance.lun, 65535);
  assert.equal(result.steps[0].provenance.declaredBytes, 4096); assert.equal(result.steps[0].provenance.fileSectorOffset, 0);
});

test('same-LUN conflicting ranges exclude both labels; adjacent and separate LUNs remain candidates', async t => {
  const f = await fixture(t);
  const conflict = await f.run(xml(program({}) + program({label: 'vendor', start_sector: '2050'})));
  assert.equal(conflict.steps.length, 0); assert.equal(conflict.excluded.length, 2);
  assert.ok(conflict.excluded.every(item => item.code === 'RAWPROGRAM_RANGE_OVERLAP' && item.acknowledgeable));
  const adjacent = await f.run(xml(program({}) + program({label: 'vendor', start_sector: '2056'}) + program({label: 'boot_b', physical_partition_number: '1'})));
  assert.equal(adjacent.steps.length, 3); assert.equal(adjacent.complete, true);
  const missingOverlap = await f.run(xml(program({}) + program({label: 'vendor', filename: 'missing.img'})));
  assert.equal(missingOverlap.steps.length, 0); error(missingOverlap, 'RAWPROGRAM_RANGE_OVERLAP'); error(missingOverlap, 'RAWPROGRAM_IMAGE_MISSING');
});

test('expressions, negative/hex/overflow/zero/missing ranges fail visibly', async t => {
  const f = await fixture(t);
  for (const values of [
    {start_sector: 'NUM_DISK_SECTORS-8.'}, {start_sector: '-1'}, {start_sector: '0x100'}, {start_sector: '9007199254740991'},
    {num_partition_sectors: '0'}, {num_partition_sectors: '9007199254740991'}, {num_partition_sectors: undefined},
    {SECTOR_SIZE_IN_BYTES: '768'}, {SECTOR_SIZE_IN_BYTES: '65537'}, {SECTOR_SIZE_IN_BYTES: undefined},
    {physical_partition_number: '65536'}, {physical_partition_number: undefined}, {file_sector_offset: '1'}, {file_sector_offset: '0.0'},
  ]) {
    const result = await f.run(xml(program(values)));
    assert.equal(result.steps.length, 0, JSON.stringify(values)); assert.equal(result.excluded.length, 1);
    assert.ok(['RAWPROGRAM_RANGE_INVALID', 'RAWPROGRAM_SEGMENT_UNSUPPORTED'].includes(result.excluded[0].code));
  }
});

test('optional byte/KB metadata must agree exactly with sector declarations', async t => {
  const f = await fixture(t);
  for (const values of [{start_byte_hex: '0x10'}, {start_byte_hex: '2048'}, {size_in_KB: '4.1'}, {size_in_KB: '4e0'}, {size_in_KB: '-4'}]) {
    error(await f.run(xml(program(values))), 'RAWPROGRAM_RANGE_CONFLICT');
  }
  assert.equal((await f.run(xml(program({num_partition_sectors: '3', size_in_KB: '1.5'})))).steps.length, 1);
});

test('declared hashes are normalized, preserved and conflicting or malformed digests exclude', async t => {
  const f = await fixture(t), sha = 'AB'.repeat(32), md5 = 'cd'.repeat(16);
  const result = await f.run(xml(program({sha256: sha, sha256sum: sha.toLowerCase(), md5, sparse: 'true'})));
  assert.deepEqual(result.steps[0].provenance.declaredHashes, [{algorithm: 'sha256', value: sha.toLowerCase()}, {algorithm: 'md5', value: md5}]);
  assert.equal(result.steps[0].provenance.sparse, true); assert.equal(result.imageChecksPending, true);
  // This source helper does not claim these fake digest values match image bytes.
  for (const values of [{sha256: 'bad'}, {md5: '00'.repeat(32)}, {sha256: sha, sha256sum: '00'.repeat(32)}]) error(await f.run(xml(program(values))), 'RAWPROGRAM_HASH_INVALID');
});

test('unknown sparse values, attributes and requested readback cannot be silently dropped', async t => {
  const f = await fixture(t);
  error(await f.run(xml(program({sparse: 'yes'}))), 'RAWPROGRAM_SPARSE_INVALID');
  error(await f.run(xml(program({sparse: '1'}))), 'RAWPROGRAM_SPARSE_INVALID');
  error(await f.run(xml(program({erase: 'true'}))), 'RAWPROGRAM_ATTRIBUTE_UNSUPPORTED');
  error(await f.run(xml(program({readbackverify: 'true'}))), 'RAWPROGRAM_OPERATION_UNSUPPORTED');
  assert.equal((await f.run(xml(program({readbackverify: 'false'})))).steps.length, 1);
});

test('XML declared product may be absent/empty or literal, and conflicting sources remain errors', async t => {
  const f = await fixture(t);
  assert.deepEqual((await f.run(xml(program({}), ' product=""'))).checks, []);
  assert.deepEqual((await f.run(xml(program({}), ' product="device_1"'))).checks, [{kind: 'product', value: 'device_1'}]);
  const one = await f.file('one.xml', xml(program({label: 'boot_a'}), ' product="one"'));
  const two = await f.file('two.xml', xml(program({label: 'boot_b'}), ' product="two"'));
  error(await importRawprogramSource({rawprogramPaths: [one, two], rootDirectory: f.root}), 'RAWPROGRAM_PRODUCT_CONFLICT');
  await assert.rejects(() => f.run(xml(program({}), ' product="device.*"')), {code: 'RAWPROGRAM_PRODUCT_INVALID'});
});

test('DTD, entities and processing instructions are rejected without entity expansion', async t => {
  const f = await fixture(t);
  const cases = [
    '<!DOCTYPE data [<!ENTITY x SYSTEM "file:///secret">]><data/>',
    '<!DOCTYPE data><data/>', '<data><program label="&custom;" /></data>',
    '<?xml-stylesheet href="http://invalid"?><data/>', '<data><?tool run="anything"?></data>',
    '<data><![CDATA[<program/>]]></data>',
  ];
  for (const source of cases) await assert.rejects(() => f.run(source), cause => /^RAWPROGRAM_XML_/.test(cause.code), source);
});

test('namespaces and duplicate/case-alias attributes cannot change element interpretation', async t => {
  const f = await fixture(t);
  for (const source of [
    '<data xmlns="urn:test"><program /></data>', '<data xmlns:p="urn:test"><p:program /></data>',
    '<p:data><program /></p:data>', '<data><program label="boot" label="vendor" /></data>',
    '<data><program label="boot" LABEL="vendor" /></data>', '<data><program xml:base="../" /></data>',
  ]) await assert.rejects(() => f.run(source), cause => /^RAWPROGRAM_XML_/.test(cause.code), source);
});

test('malformed/nested/multiple-root XML cannot yield a partial import', async t => {
  const f = await fixture(t);
  for (const source of [
    '<data>' + program({}), '<data></data><data/>', '<data><program><program /></program></data>',
    '<wrapper><data/></wrapper>', '<data>text</data>', '<data><!-- a -- b --></data>', '<data><program a=no /></data>',
    '<data><program a="&#0;" /></data>', '<data><program a="&#xD800;" /></data>', '<data>\x00</data>',
  ]) await assert.rejects(() => f.run(source), cause => /^RAWPROGRAM_XML_/.test(cause.code), source);
});

test('only XML 1.0 UTF-8 is accepted and invalid bytes cannot be replaced silently', async t => {
  const f = await fixture(t);
  await assert.rejects(() => f.run(Buffer.from([0xff, 0xfe, 0, 0])), {code: 'RAWPROGRAM_ENCODING_UNSUPPORTED'});
  await assert.rejects(() => f.run('<?xml version="1.0" encoding="windows-1252"?><data/>'), {code: 'RAWPROGRAM_ENCODING_UNSUPPORTED'});
  await assert.rejects(() => f.run('<?xml version="1.1"?><data/>'), {code: 'RAWPROGRAM_ENCODING_UNSUPPORTED'});
});

test('source files outside root and lexical/canonical escapes never produce a plan', async t => {
  const f = await fixture(t), outside = path.join(f.outside, 'outside.xml'); await writeFile(outside, xml(program({})));
  await assert.rejects(() => importRawprogramSource({rawprogramPaths: [outside], rootDirectory: f.root}), {code: 'RAWPROGRAM_PATH_OUTSIDE'});
  const junction = path.join(f.root, 'linked'); await symlink(f.outside, junction, 'junction');
  await assert.rejects(() => importRawprogramSource({rawprogramPaths: [path.join(junction, 'outside.xml')], rootDirectory: f.root}), {code: 'RAWPROGRAM_PATH_OUTSIDE'});
});

test('image absolute paths and escapes remain non-acknowledgeable; root-contained .. is allowed', async t => {
  const f = await fixture(t); await writeFile(path.join(f.outside, 'outside.img'), Buffer.alloc(512));
  for (const filename of ['../outside/outside.img', 'C:\\absolute.img', '\\\\server\\share\\x.img', '/absolute.img', 'C:relative.img']) {
    const row = error(await f.run(xml(program({filename}))), 'RAWPROGRAM_PATH_OUTSIDE'); assert.equal(row.acknowledgeable, false);
  }
  const junction = path.join(f.root, 'linked'); await symlink(f.outside, junction, 'junction');
  assert.equal(error(await f.run(xml(program({filename: 'linked/outside.img'}))), 'RAWPROGRAM_PATH_OUTSIDE').acknowledgeable, false);
  const nested = await f.file('xml/input.xml', xml(program({filename: '../boot.img'})));
  assert.equal((await importRawprogramSource({rawprogramPaths: [nested], rootDirectory: f.root})).steps.length, 1);
});

test('unsafe image paths, nonregular files, empty images and empty labels are explicit', async t => {
  const f = await fixture(t); await f.file('zero.img', Buffer.alloc(0)); await mkdir(path.join(f.root, 'folder'));
  for (const filename of ['%PATH%/boot.img', 'boot.img:stream', 'folder//boot.img', 'boot.img.', 'CON.img', ' boot.img', 'boot.img ']) error(await f.run(xml(program({filename}))), 'RAWPROGRAM_PATH_INVALID');
  assert.equal(error(await f.run(xml(program({filename: 'folder'}))), 'RAWPROGRAM_UNSAFE_FILE').acknowledgeable, false);
  error(await f.run(xml(program({filename: 'zero.img'}))), 'RAWPROGRAM_IMAGE_INVALID');
  for (const label of ['', '-boot', 'boot:0', 'boot/a', 'boot a']) error(await f.run(xml(program({label}))), 'RAWPROGRAM_LABEL_INVALID');
});

test('duplicate labels or invalid ranges cannot hide a non-acknowledgeable image escape', async t => {
  const f = await fixture(t);
  for (const rows of [program({}) + program({filename: '../outside/bad.img'}), program({filename: '../outside/bad.img', start_sector: 'unknown'})]) {
    const result = await f.run(xml(rows));
    assert.equal(result.steps.length, 0); assert.equal(error(result, 'RAWPROGRAM_PATH_OUTSIDE').acknowledgeable, false);
  }
});

test('source fingerprint changes during source read fail rather than accepting stale bytes', async t => {
  const f = await fixture(t); let modified = false;
  await assert.rejects(() => f.run(xml(program({})), {onProgress: progress => {
    if (!modified && progress.phase === 'rawprogram-source') { modified = true; writeFileSync(progress.path, xml(program({label: 'vendor'}))); }
  }}), {code: 'RAWPROGRAM_SOURCE_CHANGED'});
});

test('source changes after parsing while image paths are resolved are detected before return', async t => {
  const f = await fixture(t); let modified = false;
  await assert.rejects(() => f.run(xml(program({})), {onProgress: progress => {
    if (!modified && progress.phase === 'rawprogram-import') { modified = true; writeFileSync(path.join(f.root, 'rawprogram.xml'), '<data/>'); }
  }}), {code: 'RAWPROGRAM_SOURCE_CHANGED'});
});

test('cancellation before/read/row progress is explicit and progress exceptions are inert', async t => {
  const f = await fixture(t), pre = new AbortController(); pre.abort();
  await assert.rejects(() => importRawprogramSource({signal: pre.signal}), {code: 'FASTBOOT_PLAN_CANCELLED', name: 'AbortError'});
  for (const phase of ['rawprogram-source', 'rawprogram-import']) {
    const controller = new AbortController();
    await assert.rejects(() => f.run(xml(program({})), {signal: controller.signal, onProgress: item => { if (item.phase === phase) controller.abort(); }}), {code: 'FASTBOOT_PLAN_CANCELLED'});
  }
  assert.equal((await f.run(xml(program({})), {onProgress: () => { throw new Error('UI callback'); }})).steps.length, 1);
});

test('source/file/row/attribute limits reject adversarial oversized inputs', async t => {
  const f = await fixture(t);
  await assert.rejects(() => importRawprogramSource({rawprogramPaths: [], rootDirectory: f.root}), {code: 'RAWPROGRAM_SOURCE_INVALID'});
  await assert.rejects(() => importRawprogramSource({rawprogramPaths: Array(129).fill('a'), rootDirectory: f.root}), {code: 'RAWPROGRAM_SOURCE_INVALID'});
  await assert.rejects(() => f.run(Buffer.alloc(4 * 1024 * 1024 + 1, 32)), {code: 'RAWPROGRAM_SOURCE_INVALID'});
  await assert.rejects(() => f.run(xml('<program/>'.repeat(2001))), {code: 'RAWPROGRAM_LIMIT'});
  await assert.rejects(() => f.run(xml(program({filename: 'x'.repeat(8193)}))), {code: 'RAWPROGRAM_LIMIT'});
});

test('source remains byte-identical and import never creates or changes artifacts', async t => {
  const f = await fixture(t), source = xml(program({})), result = await f.run(source);
  assert.equal(await readFile(result.sourceFiles[0].path, 'utf8'), source);
  assert.deepEqual(await readFile(result.steps[0].imagePath), Buffer.alloc(4096, 0x39));
  assert.deepEqual(Object.keys(result.steps[0]).sort(), ['action', 'id', 'imagePath', 'line', 'partition', 'provenance']);
});
