import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import {mkdtemp, mkdir, rename, readFile, writeFile, readdir, rm, access} from 'node:fs/promises';
import {writeFileSync, readFileSync, renameSync, symlinkSync, readdirSync} from 'node:fs';
import {SuperImageService} from '../../desktop/core/super-image-service.mjs';
import {createSuperFixture, superFixtureHash as sha} from '../helpers/super-fixture.mjs';

async function exists(filename) { try { await access(filename); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function fixture(t, options = {}) {
  const temp = path.resolve(os.tmpdir()), directory = await mkdtemp(path.join(temp, 'lsadh-super-postprocess-'));
  t.after(async () => { assert.equal(path.dirname(path.resolve(directory)), temp); assert.ok(path.basename(directory).startsWith('lsadh-super-postprocess-')); await rm(directory, {recursive: true, force: true}); });
  const f = {...await createSuperFixture(directory), directory, service: new SuperImageService(options)}; t.after(() => f.service.dispose());
  f.images = path.join(f.rootDirectory, 'IMAGES'); f.xmlOutputDirectory = path.join(directory, 'xml-target'); await mkdir(f.images); await mkdir(f.xmlOutputDirectory);
  await rename(f.systemPath, path.join(f.images, 'system_a.img')); await rename(f.vendorPath, path.join(f.images, 'vendor_a.img')); f.systemPath = path.join(f.images, 'system_a.img'); f.vendorPath = path.join(f.images, 'vendor_a.img');
  f.definition.partitions[0].path = 'IMAGES/system_a.img'; f.definition.partitions[1].path = 'IMAGES/vendor_a.img'; await writeFile(f.definitionPath, JSON.stringify(f.definition));
  await mkdir(path.join(f.images, 'my_app', 'child'), {recursive: true}); await mkdir(path.join(f.images, 'my_empty')); await mkdir(path.join(f.images, 'system_a'));
  for (const [relative, text] of Object.entries({'my_app/child/content.bin': 'my content', 'system_a/note.txt': 'processed folder', 'system_a.bin': 'other extension', 'system_a.img.sha256': 'keep sidecar', 'super.img': 'keep original Super', 'keep.txt': 'keep', 'mything.txt': 'delete prefix', 'rawprogram0_BLANK_GPT.xml': '<data/>', 'RAWPROGRAM_WIPE_PARTITIONS.XML': '<wipe/>', 'rawprogram0.xml': '<keep/>', 'rawprogram0_BLANK_GPT.xml.bak': 'keep suffix'})) await writeFile(path.join(f.images, relative), text);
  f.build = async (extra = {}) => { const plan = await f.service.prepareBuild({definitionPath: f.definitionPath, rootDirectory: f.rootDirectory}); return f.service.build({planId: plan.planId, planHash: plan.planHash, outputDirectory: f.outputDirectory, ...extra}); };
  f.receipt = await f.build();
  f.prepare = (extra = {}) => f.service.preparePostprocess({buildId: f.receipt.buildId, buildHash: f.receipt.buildHash, cleanup: true, filterXml: false, ...extra});
  f.execute = (plan, extra = {}) => f.service.executePostprocess({postprocessId: plan.postprocessId, postprocessHash: plan.postprocessHash, confirmDelete: plan.cleanup, confirmMove: plan.filterXml, ...extra});
  return f;
}

test('only a successful build receipt enables an explicit immutable per-file reference-faithful plan', async t => {
  const f = await fixture(t); assert.equal(f.receipt.postprocessAvailable, true);
  await assert.rejects(f.prepare({cleanup: false}), {code: 'SUPER_POSTPROCESS_INPUT'});
  await assert.rejects(f.prepare({buildHash: 'forged'}), {code: 'SUPER_POSTPROCESS_TOKEN'});
  const plan = await f.prepare({filterXml: true, xmlOutputDirectory: f.xmlOutputDirectory}); assert.equal(plan.canExecute, true);
  assert.deepEqual(plan.items.filter(item => item.action === 'delete-file').map(item => item.relativePath).sort(), ['my_app\\child\\content.bin', 'mything.txt', 'system_a.bin', 'system_a.img', 'system_a\\note.txt', 'vendor_a.img'].map(name => name.replaceAll('\\', path.sep)).sort());
  assert.deepEqual(plan.items.filter(item => item.action === 'delete-directory').map(item => item.relativePath).sort(), ['my_app', 'my_app\\child', 'my_empty', 'system_a'].map(name => name.replaceAll('\\', path.sep)).sort());
  assert.deepEqual(plan.items.filter(item => item.action === 'move-xml').map(item => item.relativePath).sort(), ['RAWPROGRAM_WIPE_PARTITIONS.XML', 'rawprogram0_BLANK_GPT.xml']);
  assert.ok(plan.items.filter(item => item.kind === 'file').every(item => /^[0-9a-f]{64}$/.test(item.sha256)));
  plan.items[0].path = f.receipt.imagePath;
  assert.equal(await readFile(path.join(f.images, 'mything.txt'), 'utf8'), 'delete prefix');
  await assert.rejects(f.execute(plan, {confirmDelete: false}), {code: 'SUPER_POSTPROCESS_CONFIRMATION'});
  const result = await f.execute(plan); assert.equal(result.status, 'complete'); assert.equal(sha(await readFile(f.receipt.imagePath)), f.receipt.sha256);
});

test('cleanup permanently deletes only frozen leaves/directories and XML really moves to a unique directory without overwrite', async t => {
  const f = await fixture(t); await writeFile(path.join(f.xmlOutputDirectory, 'rawprogram0_BLANK_GPT.xml'), 'existing destination');
  const plan = await f.prepare({filterXml: true, xmlOutputDirectory: f.xmlOutputDirectory}), result = await f.execute(plan);
  assert.equal(result.status, 'complete'); assert.equal(result.deletedCount, 10); assert.equal(result.movedCount, 2);
  for (const row of result.results) {
    assert.equal(await exists(row.path), false);
    if (row.action === 'move-xml') { assert.equal(row.status, 'moved'); assert.equal(sha(await readFile(row.destinationPath)), row.sha256); assert.equal(row.partialPath, null); }
    else assert.equal(row.status, 'deleted');
  }
  for (const name of ['super.img', 'keep.txt', 'system_a.img.sha256', 'rawprogram0.xml', 'rawprogram0_BLANK_GPT.xml.bak']) assert.equal(await exists(path.join(f.images, name)), true);
  assert.equal(await readFile(path.join(f.xmlOutputDirectory, 'rawprogram0_BLANK_GPT.xml'), 'utf8'), 'existing destination');
  const manifest = JSON.parse(await readFile(result.manifestPath, 'utf8')); assert.equal(manifest.status, 'complete'); assert.deepEqual(manifest.results.map(row => row.status), result.results.map(row => row.status));
  await assert.rejects(f.execute(plan), {code: 'SUPER_POSTPROCESS_TOKEN'}); await assert.rejects(f.prepare(), {code: 'SUPER_POSTPROCESS_TOKEN'});
});

test('XML-only flow leaves every cleanup input and original Super intact', async t => {
  const f = await fixture(t), before = await readFile(f.systemPath), plan = await f.prepare({cleanup: false, filterXml: true, xmlOutputDirectory: f.xmlOutputDirectory});
  await assert.rejects(f.execute(plan, {confirmDelete: true}), {code: 'SUPER_POSTPROCESS_CONFIRMATION'});
  const result = await f.execute(plan); assert.equal(result.deletedCount, 0); assert.equal(result.movedCount, 2); assert.deepEqual(await readFile(f.systemPath), before); assert.equal(await exists(path.join(f.images, 'my_app')), true);
});

test('replacement review invalidates old plans; expiry, release and wrong hashes cannot authorize deletion', async t => {
  let now = 0; const f = await fixture(t, {now: () => now, ttlMs: 1000}), first = await f.prepare(), second = await f.prepare();
  await assert.rejects(f.execute(first), {code: 'SUPER_POSTPROCESS_TOKEN'}); await assert.rejects(f.execute(second, {postprocessHash: 'bad'}), {code: 'SUPER_POSTPROCESS_TOKEN'});
  now = 1001; await assert.rejects(f.execute(second), {code: 'SUPER_POSTPROCESS_TOKEN'}); assert.equal(await exists(f.systemPath), true);
  const g = await fixture(t), next = await g.prepare(); assert.deepEqual(g.service.release({buildId: g.receipt.buildId}), {released: true}); await assert.rejects(g.execute(next), {code: 'SUPER_POSTPROCESS_TOKEN'});
});

test('changed successful Super, manifest or original definition blocks all postprocessing', async t => {
  for (const target of ['imagePath', 'manifestPath', 'definitionPath']) {
    const f = await fixture(t), plan = await f.prepare(), filename = f.receipt[target] ?? f[target]; await writeFile(filename, Buffer.from('changed'));
    await assert.rejects(f.execute(plan), error => { assert.equal(error.code, 'SUPER_POSTPROCESS_SOURCE_CHANGED'); assert.equal(error.postprocessResult.deletedCount, 0); return true; });
    assert.equal(await exists(f.systemPath), true);
  }
});

test('new IMAGES descendants and adjacent root entries invalidate review instead of being swept into recursive deletion', async t => {
  for (const relative of ['IMAGES/my_app/child/new.bin', 'IMAGES/unrelated-new.txt', 'unexpected-root.txt']) {
    const f = await fixture(t), plan = await f.prepare(); await writeFile(path.join(f.rootDirectory, relative), 'new');
    await assert.rejects(f.execute(plan), {code: 'SUPER_POSTPROCESS_SOURCE_CHANGED'}); assert.equal(await exists(f.systemPath), true); assert.equal(await readFile(path.join(f.rootDirectory, relative), 'utf8'), 'new');
  }
});

test('real source directory junction replacement fails closed without touching its target', async t => {
  const f = await fixture(t), plan = await f.prepare(), innocent = path.join(f.directory, 'innocent'); await mkdir(innocent); await writeFile(path.join(innocent, 'keep'), 'keep');
  const selected = path.join(f.images, 'my_app'); await rename(selected, selected + '.moved'); symlinkSync(innocent, selected, 'junction');
  await assert.rejects(f.execute(plan), {code: 'SUPER_POSTPROCESS_PATH'}); assert.deepEqual(await readdir(innocent), ['keep']); assert.equal(await exists(f.systemPath), true);
});

test('all links including unrelated IMAGES junctions are rejected during review', async t => {
  const f = await fixture(t), destination = path.join(f.directory, 'elsewhere'); await mkdir(destination); symlinkSync(destination, path.join(f.images, 'unrelated-link'), 'junction');
  await assert.rejects(f.prepare(), {code: 'SUPER_POSTPROCESS_PATH'}); assert.equal(await exists(f.systemPath), true);
});

test('successful output inside a my-prefix cleanup subtree is protected and XML target must not overlap the source tree', async t => {
  const f = await fixture(t), nested = path.join(f.images, 'my_output'); await mkdir(nested); f.receipt = await f.build({outputDirectory: nested});
  const plan = await f.prepare(); assert.equal(plan.canExecute, false); assert.ok(plan.diagnostics.some(row => row.code === 'SUPER_POSTPROCESS_OUTPUT_PROTECTED')); await assert.rejects(f.execute(plan), {code: 'SUPER_POSTPROCESS_CONFIRMATION'});
  assert.equal(sha(await readFile(f.receipt.imagePath)), f.receipt.sha256);
  for (const target of [f.images, f.directory]) await assert.rejects(f.prepare({filterXml: true, xmlOutputDirectory: target}), {code: 'SUPER_POSTPROCESS_PATH'});
});

test('mid-execution new content stops after the exact completed deletion and never claims rollback', async t => {
  const f = await fixture(t), plan = await f.prepare(); let created;
  await assert.rejects(f.execute(plan, {onProgress: event => { if (event.phase === 'postprocess-item-complete' && !created) { created = true; writeFileSync(path.join(f.images, 'my_app', 'child', 'arrived.bin'), 'arrived'); } }}), error => {
    assert.equal(error.code, 'SUPER_POSTPROCESS_SOURCE_CHANGED'); assert.equal(error.postprocessResult.status, 'partial'); assert.equal(error.postprocessResult.deletedCount, 1); assert.equal(error.postprocessResult.results[0].status, 'deleted'); assert.ok(error.postprocessResult.results.slice(1).every(row => row.status === 'pending')); return true;
  });
  assert.equal(await readFile(path.join(f.images, 'my_app', 'child', 'arrived.bin'), 'utf8'), 'arrived'); await assert.rejects(f.prepare(), {code: 'SUPER_POSTPROCESS_TOKEN'});
});

test('cancellation before first item and between deletions keeps exact irreversible results', async t => {
  for (const after of [0, 1]) {
    const f = await fixture(t), plan = await f.prepare(), controller = new AbortController();
    await assert.rejects(f.execute(plan, {signal: controller.signal, onProgress: event => { if (event.phase === (after ? 'postprocess-item-complete' : 'postprocess-before-item')) controller.abort(); }}), error => { assert.equal(error.code, 'SUPER_POSTPROCESS_CANCELLED'); assert.equal(error.postprocessResult.status, 'cancelled'); assert.equal(error.postprocessResult.deletedCount, after); assert.equal(error.postprocessResult.results.filter(row => row.status === 'deleted').length, after); return true; });
    assert.equal(sha(await readFile(f.receipt.imagePath)), f.receipt.sha256);
  }
});

test('XML cancellation during copy retains original plus actual partial bytes, and after publication retains verified copy plus original', async t => {
  for (const phase of ['postprocess-copying', 'postprocess-copied']) {
    const f = await fixture(t); await writeFile(path.join(f.images, 'rawprogram0_BLANK_GPT.xml'), Buffer.alloc(2 * 1024 * 1024, 0x61));
    const plan = await f.prepare({cleanup: false, filterXml: true, xmlOutputDirectory: f.xmlOutputDirectory}), controller = new AbortController();
    await assert.rejects(f.execute(plan, {signal: controller.signal, onProgress: event => { if (event.phase === phase) controller.abort(); }}), error => {
      assert.equal(error.code, 'SUPER_POSTPROCESS_CANCELLED'); const row = error.postprocessResult.results[0]; assert.ok(row.bytesCopied > 0); assert.ok(row.partialPath); if (phase === 'postprocess-copied') { assert.equal(row.status, 'copied'); assert.equal(row.destinationVerified, true); } assert.equal(error.postprocessResult.movedCount, 0); return true;
    });
    for (const item of plan.items) assert.equal(await exists(item.path), true);
  }
});

test('modified copy before publication or modified source after copying prevents removal of the original', async t => {
  for (const change of ['partial', 'source']) {
    const f = await fixture(t), plan = await f.prepare({cleanup: false, filterXml: true, xmlOutputDirectory: f.xmlOutputDirectory}); let changed;
    await assert.rejects(f.execute(plan, {onProgress: event => {
      if (changed || event.phase !== (change === 'partial' ? 'postprocess-publishing' : 'postprocess-copied')) return; changed = true;
      if (change === 'source') writeFileSync(event.path, 'replacement source');
      else { const folder = path.join(f.xmlOutputDirectory, readdirSync(f.xmlOutputDirectory).find(name => name.startsWith('Super_Postprocess_'))), partial = path.join(folder, readdirSync(folder).find(name => name.endsWith('.partial'))); const bytes = readFileSync(partial); bytes[0] ^= 1; writeFileSync(partial, bytes); }
    }}), error => { assert.equal(error.code, 'SUPER_POSTPROCESS_SOURCE_CHANGED'); assert.equal(error.postprocessResult.movedCount, 0); if (change === 'source') assert.equal(error.postprocessResult.results[0].status, 'copied'); return true; });
    for (const item of plan.items) assert.equal(await exists(item.path), true);
  }
});

test('late cancellation after the last actual operation preserves complete status', async t => {
  const f = await fixture(t), plan = await f.prepare({cleanup: false, filterXml: true, xmlOutputDirectory: f.xmlOutputDirectory}), controller = new AbortController();
  const result = await f.execute(plan, {signal: controller.signal, onProgress: event => { if (event.phase === 'postprocess-item-complete' && event.completed === event.total) controller.abort(); }}); assert.equal(result.status, 'complete'); assert.equal(result.movedCount, 2);
});

test('pre-aborted review and execution preserve the build receipt and plan', async t => {
  const f = await fixture(t);
  const signal = AbortSignal.abort();
  const cancelled = {name: 'AbortError', code: 'SUPER_POSTPROCESS_CANCELLED'};
  await assert.rejects(f.prepare({signal}), cancelled);
  const plan = await f.prepare();
  await assert.rejects(f.execute(plan, {signal}), cancelled);
  assert.equal(await exists(f.systemPath), true);
  assert.equal((await f.execute(plan)).status, 'complete');
});

test('dispose cancels running and queued postprocessing before either can delete the first item', async t => {
  const f = await fixture(t);
  const plan = await f.prepare();
  const cancelled = {name: 'AbortError', code: 'SUPER_POSTPROCESS_CANCELLED'};
  let queued, disposing;
  const first = f.execute(plan, {onProgress(event) {
    if (event.phase === 'postprocess-before-item' && !queued) {
      queued = f.execute(plan).catch(error => error);
      disposing = f.service.dispose();
    }
  }});
  await assert.rejects(first, error => {
    assert.equal(error.code, cancelled.code);
    assert.equal(error.postprocessResult.status, 'cancelled');
    assert.equal(error.postprocessResult.deletedCount, 0);
    return true;
  });
  const queuedError = await queued;
  assert.equal(queuedError?.name, cancelled.name);
  assert.equal(queuedError.code, cancelled.code);
  await disposing;
  assert.equal(await exists(f.systemPath), true);
  assert.equal(f.service.running.size, 0);
  assert.equal(f.service.controllers.size, 0);
  assert.equal(f.service.postprocess.receipts.size, 0);
  assert.equal(f.service.postprocess.plans.size, 0);
  assert.equal(f.service.postprocess.running.size, 0);
  assert.equal(f.service.postprocess.controllers.size, 0);
  await assert.rejects(f.prepare(), {code: 'SUPER_IMAGE_STOPPED'});
  await assert.rejects(f.execute(plan), {code: 'SUPER_IMAGE_STOPPED'});
});
