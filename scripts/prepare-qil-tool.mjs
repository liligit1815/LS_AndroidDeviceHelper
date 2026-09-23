import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const QIL_VERSION = "1.2.4-lsadh.3";
const distributionPath = "patches/qil/distribution.json";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const digest = async file => hash(await readFile(file));
const isSha256 = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const isCommit = value => typeof value === "string" && /^[a-f0-9]{40}$/.test(value);
const isPatchPath = value => typeof value === "string"
  && /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)*\.patch$/i.test(value);

async function readVerifiedSourceMetadata(projectRoot) {
  const patchRoot = path.join(projectRoot, "patches/qil");
  const distribution = await readFile(path.join(projectRoot, distributionPath));
  const metadata = JSON.parse(distribution.toString("utf8"));
  const provenance = JSON.parse(await readFile(path.join(patchRoot, "provenance.json"), "utf8"));
  if (metadata.version !== QIL_VERSION || !isSha256(metadata.binarySha256)
    || provenance.localVersion !== QIL_VERSION || !isCommit(metadata.upstreamCommit)
    || metadata.upstreamCommit !== provenance.upstream?.commit) {
    throw new Error("QIL OEM 构建信息或上游提交记录不一致");
  }
  if (!Array.isArray(provenance.patches) || provenance.patches.length === 0
    || !metadata.patchFiles || typeof metadata.patchFiles !== "object" || Array.isArray(metadata.patchFiles)) {
    throw new Error("QIL OEM 补丁清单必须完整且非空");
  }
  const expectedPatches = new Map();
  const windowsPaths = new Set();
  for (const patch of provenance.patches) {
    if (!isPatchPath(patch?.path) || !isSha256(patch?.sha256) || windowsPaths.has(patch.path.toLowerCase())) {
      throw new Error("QIL OEM 源补丁清单包含无效路径、摘要或重复条目");
    }
    expectedPatches.set(patch.path, patch.sha256);
    windowsPaths.add(patch.path.toLowerCase());
  }
  const declaredPatches = Object.entries(metadata.patchFiles);
  if (declaredPatches.length !== expectedPatches.size
    || declaredPatches.some(([relative, expected]) => !isSha256(expected) || expectedPatches.get(relative) !== expected)) {
    throw new Error("QIL OEM 发布补丁清单与当前源补丁清单不一致，禁止遗漏或替换补丁");
  }
  const patches = new Map(await Promise.all(declaredPatches.map(async ([relative, expected]) => {
    const bytes = await readFile(path.join(patchRoot, relative));
    if (hash(bytes) !== expected) throw new Error(`QIL OEM 源补丁摘要不匹配：${relative}`);
    return [relative, bytes];
  })));
  return { metadata, distribution, patches };
}

export async function verifyQilOemTool(projectRoot, toolRoot = path.join(projectRoot, "tool")) {
  const { metadata, distribution } = await readVerifiedSourceMetadata(projectRoot);
  const directory = path.join(toolRoot, "win32-x64/qil");
  if (await digest(path.join(directory, "qil.exe")) !== metadata.binarySha256) {
    throw new Error("QIL OEM 通信工具摘要不匹配，请重新准备已验证的 Windows 构建");
  }
  if (!(await readFile(path.join(directory, "LOCAL_BUILD.json"))).equals(distribution)) {
    throw new Error("QIL OEM 构建记录与发布配置不一致");
  }
  for (const [relative, expected] of Object.entries(metadata.patchFiles)) {
    if (await digest(path.join(directory, "LOCAL_PATCHES", relative)) !== expected) {
      throw new Error(`QIL OEM 补丁摘要不匹配：${relative}`);
    }
  }
  return metadata;
}

export async function prepareQilOemTool(projectRoot) {
  const { metadata, distribution, patches } = await readVerifiedSourceMetadata(projectRoot);
  const source = path.join(projectRoot, "third_party", `qil-${QIL_VERSION}`, "qil.exe");
  const binary = await readFile(source);
  if (hash(binary) !== metadata.binarySha256) {
    throw new Error("缺少匹配的 QIL OEM 构建；请先运行 scripts/build-qil-windows.ps1 并核对构建记录");
  }
  const target = path.join(projectRoot, "tool/win32-x64/qil");
  // All source bytes are checked before touching the generated tool directory.
  // Write those same bytes so a changed source cannot slip into a later copy.
  await mkdir(path.join(target, "LOCAL_PATCHES"), { recursive: true });
  await writeFile(path.join(target, "qil.exe"), binary);
  await writeFile(path.join(target, "LOCAL_BUILD.json"), distribution);
  for (const [relative, bytes] of patches) {
    const destination = path.join(target, "LOCAL_PATCHES", relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, bytes);
  }
  return verifyQilOemTool(projectRoot);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = await prepareQilOemTool(projectRoot);
  console.log(`Prepared QIL ${result.version}: ${result.binarySha256}`);
}
