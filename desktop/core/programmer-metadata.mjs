import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

function unique(values) {
  return [...new Set(values.filter(Boolean))].sort((left, right) => left.localeCompare(right, "en"));
}

function collectMatches(text, expression, group = 1) {
  return [...String(text).matchAll(expression)].map((match) => match[group]?.trim()).filter(Boolean);
}

export function extractProgrammerMetadata(buffer, { filename = "programmer" } = {}) {
  if (!Buffer.isBuffer(buffer)) throw new Error("Programmer 元数据输入必须为 Buffer");
  const strings = [];
  let start = -1;
  for (let index = 0; index <= buffer.length; index += 1) {
    const value = index < buffer.length ? buffer[index] : 0;
    const printable = value === 9 || (value >= 0x20 && value <= 0x7e);
    if (printable && start < 0) start = index;
    if (!printable && start >= 0) {
      if (index - start >= 6) strings.push(buffer.subarray(start, index).toString("ascii"));
      start = -1;
    }
  }
  const text = strings.join("\n");
  const xmlText = path.extname(filename).toLowerCase() === ".xml" ? buffer.toString("utf8") : "";
  return {
    chipsets: unique(collectMatches(xmlText, /<chipset>\s*([^<]+?)\s*<\/chipset>/gi)),
    imageVariants: unique(collectMatches(text, /IMAGE_VARIANT_STRING=([^\s\0]+)/g)),
    qcImageVersions: unique(collectMatches(text, /QC_IMAGE_VERSION_STRING=([^\s\0]+)/g)),
    qcomPackages: unique(collectMatches(text, /QcomPkg[\\/]([A-Za-z0-9._-]+Pkg)/gi)),
    certificateHwIds: unique(collectMatches(text, /\b([0-9A-F]{16})\s+HW_ID\d*\b/gi).map((value) => value.toUpperCase())),
  };
}

async function inspectFile(filePath, baseDirectory) {
  const buffer = await readFile(filePath);
  const info = await stat(filePath);
  return {
    filename: path.relative(baseDirectory, filePath).split(path.sep).join("/"),
    size: info.size,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    metadata: extractProgrammerMetadata(buffer, { filename: filePath }),
  };
}

function mergeMetadata(files) {
  return {
    chipsets: unique(files.flatMap((file) => file.metadata.chipsets)),
    imageVariants: unique(files.flatMap((file) => file.metadata.imageVariants)),
    qcImageVersions: unique(files.flatMap((file) => file.metadata.qcImageVersions)),
    qcomPackages: unique(files.flatMap((file) => file.metadata.qcomPackages)),
    certificateHwIds: unique(files.flatMap((file) => file.metadata.certificateHwIds)),
  };
}

export async function inspectProgrammerArtifact(programmerPath) {
  const resolved = path.resolve(programmerPath);
  const rootDirectory = path.dirname(resolved);
  const primary = await inspectFile(resolved, rootDirectory);
  const files = [primary];
  if (path.extname(resolved).toLowerCase() === ".xml") {
    const xml = await readFile(resolved, "utf8");
    const imagePaths = unique(collectMatches(xml, /\bimage_path\s*=\s*["']([^"']+)["']/gi));
    for (const imagePath of imagePaths) {
      const childPath = path.resolve(rootDirectory, imagePath);
      const relative = path.relative(rootDirectory, childPath);
      if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error(`Sahara XML 包含越界 Programmer 路径：${imagePath}`);
      files.push(await inspectFile(childPath, rootDirectory));
    }
  }
  return {
    entryType: path.extname(resolved).toLowerCase() === ".xml" ? "sahara-xml" : "binary",
    primaryFilename: path.basename(resolved),
    files,
    evidence: mergeMetadata(files),
  };
}

export async function buildProgrammerCandidateMatrix(models, programmersRoot) {
  const root = path.resolve(programmersRoot);
  const rows = [];
  for (const model of models) {
    const artifact = await inspectProgrammerArtifact(path.resolve(root, model.programmer));
    const runtimeRules = {
      boardIds: model.firehoseMatch?.boardIds ?? [],
      hwids: model.firehoseMatch?.hwids ?? [],
      chipIds: model.firehoseMatch?.chipIds ?? [],
      edlChipIds: model.firehoseMatch?.edlChipIds ?? [],
    };
    // ADB ro.soc.id is an Android property, not a QIL EDL/Firehose hardware identifier.
    // Candidate status may only be promoted by explicit Firehose match rules.
    const hasRuntimeRule = Object.values(runtimeRules).some((values) => values.length > 0);
    rows.push({
      code: model.code,
      name: model.name,
      declaredSoc: model.soc,
      storage: model.storage,
      programmer: model.programmer,
      legacyVerified: model.legacyVerified === true,
      specialHeader: model.specialHeader === true,
      artifact,
      runtimeRules,
      status: hasRuntimeRule ? "runtime-hardware-rule-configured" : "legacy-programmer-verified-hardware-id-pending",
    });
  }
  return rows;
}
