import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { prepareQilOemTool, QIL_VERSION, verifyQilOemTool } from "../../scripts/prepare-qil-tool.mjs";

const digest = value => createHash("sha256").update(value).digest("hex");
const json = value => `${JSON.stringify(value, null, 2)}\n`;

async function fixture(t, patchCount = 3) {
  const root = await mkdtemp(path.join(os.tmpdir(), "lsadh-qil-package-test-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const patchRoot = path.join(root, "patches/qil");
  const sourceDirectory = path.join(root, "third_party", `qil-${QIL_VERSION}`);
  const toolDirectory = path.join(root, "tool/win32-x64/qil");
  await mkdir(patchRoot, { recursive: true });
  await mkdir(sourceDirectory, { recursive: true });
  const binary = Buffer.from("synthetic QIL binary: never executable");
  await writeFile(path.join(sourceDirectory, "qil.exe"), binary);
  const patches = Array.from({ length: patchCount }, (_, index) => {
    const bytes = Buffer.from(`reviewed synthetic patch ${index + 1}\n`);
    return { path: `000${index + 1}-fixture.patch`, sha256: digest(bytes), bytes };
  });
  for (const patch of patches) await writeFile(path.join(patchRoot, patch.path), patch.bytes);
  const provenance = {
    localVersion: QIL_VERSION,
    upstream: { commit: "1".repeat(40) },
    patches: patches.map(({ path: patchPath, sha256 }) => ({ path: patchPath, sha256 })),
  };
  const metadata = {
    version: QIL_VERSION,
    upstreamCommit: provenance.upstream.commit,
    binarySha256: digest(binary),
    patchFiles: Object.fromEntries(patches.map(patch => [patch.path, patch.sha256])),
  };
  const saveProvenance = () => writeFile(path.join(patchRoot, "provenance.json"), json(provenance));
  const saveMetadata = () => writeFile(path.join(patchRoot, "distribution.json"), json(metadata));
  await saveProvenance();
  await saveMetadata();
  const snapshot = async () => Object.fromEntries(await Promise.all([
    "qil.exe", "LOCAL_BUILD.json", ...patches.map(patch => `LOCAL_PATCHES/${patch.path}`),
  ].map(async relative => [relative, digest(await readFile(path.join(toolDirectory, relative)))])));
  return { root, patchRoot, sourceDirectory, toolDirectory, binary, patches, provenance, metadata, saveProvenance, saveMetadata, snapshot };
}

test("QIL preparation and verification pin the complete current source, binary, and packaged patch set", async t => {
  const f = await fixture(t);
  assert.deepEqual(await prepareQilOemTool(f.root), f.metadata);
  assert.deepEqual(await verifyQilOemTool(f.root), f.metadata);
  assert.deepEqual(await readFile(path.join(f.toolDirectory, "qil.exe")), f.binary);
  assert.equal(await readFile(path.join(f.toolDirectory, "LOCAL_BUILD.json"), "utf8"), json(f.metadata));
  for (const patch of f.patches) assert.deepEqual(await readFile(path.join(f.toolDirectory, "LOCAL_PATCHES", patch.path)), patch.bytes);
  const unpackedTools = path.join(f.root, "unpacked/tool");
  await cp(path.join(f.root, "tool"), unpackedTools, { recursive: true });
  assert.deepEqual(await verifyQilOemTool(f.root, unpackedTools), f.metadata);
});

test("a self-consistent old tool and distribution cannot hide a changed source patch", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  await writeFile(path.join(f.patchRoot, f.patches[2].path), "new source correction\n");
  await assert.rejects(verifyQilOemTool(f.root), /源补丁摘要不匹配/);
});

test("a newly declared third patch cannot be omitted by an old distribution and packaged tool", async t => {
  const f = await fixture(t, 2);
  await prepareQilOemTool(f.root);
  const before = await f.snapshot();
  const bytes = Buffer.from("new third protocol fix\n");
  const relative = "0003-storage-metadata.patch";
  await writeFile(path.join(f.patchRoot, relative), bytes);
  f.provenance.patches.push({ path: relative, sha256: digest(bytes) });
  await f.saveProvenance();
  await assert.rejects(verifyQilOemTool(f.root), /发布补丁清单与当前源补丁清单不一致/);
  await assert.rejects(prepareQilOemTool(f.root), /发布补丁清单与当前源补丁清单不一致/);
  assert.deepEqual(await f.snapshot(), before);
});

test("QIL rejects empty patch manifests even when the published and packaged records agree", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  f.metadata.patchFiles = {};
  await f.saveMetadata();
  await writeFile(path.join(f.toolDirectory, "LOCAL_BUILD.json"), json(f.metadata));
  await assert.rejects(verifyQilOemTool(f.root), /发布补丁清单与当前源补丁清单不一致/);
  f.provenance.patches = [];
  await f.saveProvenance();
  await assert.rejects(verifyQilOemTool(f.root), /补丁清单必须完整且非空/);
});

test("QIL distribution and provenance must identify the same valid upstream commit", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  for (const commit of ["2".repeat(40), "not-a-commit", undefined]) {
    f.metadata.upstreamCommit = commit;
    await f.saveMetadata();
    await writeFile(path.join(f.toolDirectory, "LOCAL_BUILD.json"), json(f.metadata));
    await assert.rejects(verifyQilOemTool(f.root), /上游提交记录不一致/);
  }
});

test("QIL rejects altered packaged executables and patches independently", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  await writeFile(path.join(f.toolDirectory, "qil.exe"), "corrupted binary");
  await assert.rejects(verifyQilOemTool(f.root), /通信工具摘要不匹配/);
  await prepareQilOemTool(f.root);
  await writeFile(path.join(f.toolDirectory, "LOCAL_PATCHES", f.patches[2].path), "corrupted patch");
  await assert.rejects(verifyQilOemTool(f.root), /OEM 补丁摘要不匹配/);
});

test("QIL rejects a packaged build record that differs from the source distribution", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  await writeFile(path.join(f.toolDirectory, "LOCAL_BUILD.json"), json({ ...f.metadata, note: "unexpected build" }));
  await assert.rejects(verifyQilOemTool(f.root), /构建记录与发布配置不一致/);
});

test("preparation checks all source patches before replacing any existing packaged file", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  const before = await f.snapshot();
  const newBinary = Buffer.from("new valid synthetic binary");
  await writeFile(path.join(f.sourceDirectory, "qil.exe"), newBinary);
  f.metadata.binarySha256 = digest(newBinary);
  await f.saveMetadata();
  await writeFile(path.join(f.patchRoot, f.patches[2].path), "invalid last patch");
  await assert.rejects(prepareQilOemTool(f.root), /源补丁摘要不匹配/);
  assert.deepEqual(await f.snapshot(), before);
});

test("preparation checks the source binary before replacing any existing packaged file", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  const before = await f.snapshot();
  await writeFile(path.join(f.sourceDirectory, "qil.exe"), "polluted source binary");
  await assert.rejects(prepareQilOemTool(f.root), /缺少匹配的 QIL OEM 构建/);
  assert.deepEqual(await f.snapshot(), before);
});

test("invalid hashes and extra or mismatched patch declarations cannot bypass source verification", async t => {
  const f = await fixture(t);
  await prepareQilOemTool(f.root);
  const original = { ...f.metadata.patchFiles };
  for (const patchFiles of [
    { ...original, "0004-unknown.patch": "1".repeat(64) },
    { ...original, [f.patches[0].path]: "invalid-sha" },
    { ...original, [f.patches[0].path]: "1".repeat(64) },
    [],
  ]) {
    f.metadata.patchFiles = patchFiles;
    await f.saveMetadata();
    await assert.rejects(verifyQilOemTool(f.root), /补丁清单/);
  }
  f.metadata.patchFiles = original;
  f.metadata.binarySha256 = "invalid-sha";
  await f.saveMetadata();
  await assert.rejects(verifyQilOemTool(f.root), /构建信息/);
});

test("source patch declarations reject traversal and Windows case-insensitive duplicates before file access", async t => {
  const f = await fixture(t);
  const original = structuredClone(f.provenance.patches);
  for (const patches of [
    [{ path: "../outside.patch", sha256: "1".repeat(64) }],
    [original[0], { ...original[0], path: original[0].path.toUpperCase() }],
    [{ ...original[0], sha256: "invalid-sha" }],
  ]) {
    f.provenance.patches = patches;
    await f.saveProvenance();
    await assert.rejects(prepareQilOemTool(f.root), /源补丁清单包含无效路径、摘要或重复条目/);
  }
});
