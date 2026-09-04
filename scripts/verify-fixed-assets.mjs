import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { FIXED_RECOVERY_ASSETS } from "../shared/fixed-assets.js";

async function sha256File(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) hash.update(chunk);
  return hash.digest("hex");
}

export async function verifyFixedRecoveryAssets(applicationRoot) {
  const results = [];
  for (const [filename, expected] of Object.entries(FIXED_RECOVERY_ASSETS)) {
    const filePath = path.join(applicationRoot, "tool", "recovery", filename);
    const info = await stat(filePath).catch(() => null);
    const actualSha256 = info?.isFile() ? await sha256File(filePath) : null;
    if (!info?.isFile() || info.size !== expected.size || actualSha256 !== expected.sha256) {
      throw new Error(`发布包固定 Recovery 资产校验失败：${filename}`);
    }
    results.push({ filename, size: info.size, sha256: actualSha256 });
  }
  return results;
}

function isContainedPath(root, candidate) {
  const relative = path.relative(root, candidate);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

export async function verifyProgrammerAssets(applicationRoot, candidatesPath) {
  const parsed = JSON.parse(await readFile(candidatesPath, "utf8"));
  if (!Array.isArray(parsed?.models) || parsed.models.length !== 35) throw new Error("发布基线必须包含 35 个 Programmer 机型");
  const modelCodes = new Set(parsed.models.map((model) => String(model?.code || "").toUpperCase()));
  if (modelCodes.size !== 35 || modelCodes.has("")) throw new Error("Programmer 发布基线包含空值或重复机型");
  const programmerRoot = await realpath(path.join(applicationRoot, "tool", "programmers"));
  const verified = [];
  for (const model of parsed.models) {
    const primaryPath = path.resolve(programmerRoot, String(model.programmer || ""));
    const canonicalPrimary = await realpath(primaryPath).catch(() => null);
    if (!canonicalPrimary || !isContainedPath(programmerRoot, canonicalPrimary) || path.basename(canonicalPrimary) !== String(model?.artifact?.primaryFilename || "")) {
      throw new Error(`发布包内置 Programmer 主文件无效：${model.code}`);
    }
    const artifactRoot = path.dirname(canonicalPrimary);
    if (!Array.isArray(model?.artifact?.files) || model.artifact.files.length === 0) throw new Error(`Programmer 清单没有文件：${model.code}`);
    for (const expected of model.artifact.files) {
      const filename = String(expected?.filename || "");
      if (!filename || path.basename(filename) !== filename) throw new Error(`Programmer 清单文件名无效：${model.code}`);
      const filePath = await realpath(path.resolve(artifactRoot, filename)).catch(() => null);
      if (!filePath || !isContainedPath(artifactRoot, filePath) || !isContainedPath(programmerRoot, filePath)) throw new Error(`发布包缺少 Programmer 文件：${model.code}/${filename}`);
      const info = await stat(filePath);
      const actualSha256 = info.isFile() ? await sha256File(filePath) : null;
      if (!info.isFile() || info.size !== Number(expected.size) || actualSha256 !== String(expected.sha256).toLowerCase()) {
        throw new Error(`发布包 Programmer 完整性校验失败：${model.code}/${filename}`);
      }
      verified.push({ modelCode: model.code, filename, size: info.size, sha256: actualSha256 });
    }
  }
  return { modelCount: parsed.models.length, fileCount: verified.length, files: verified };
}
