import { access, copyFile, lstat, mkdir, readdir, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";

function migrationError(code, message, relativePath = null) {
  const error = new Error(message);
  error.code = code;
  if (relativePath) error.relativePath = relativePath;
  return error;
}

async function listFiles(root, directory = root) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(root, absolute));
    else if (entry.isFile()) files.push(path.relative(root, absolute));
    else if (entry.isSymbolicLink()) {
      const relativePath = path.relative(root, absolute);
      throw migrationError("MIGRATION_UNSAFE_SOURCE_LINK", `源工具目录包含符号链接，无法保证完整且安全地复制：${relativePath}`, relativePath);
    } else {
      const relativePath = path.relative(root, absolute);
      throw migrationError("MIGRATION_UNSUPPORTED_SOURCE_ENTRY", `源工具目录包含不支持的特殊文件：${relativePath}`, relativePath);
    }
  }
  return files;
}

export function renamedConflictPath(filePath, index) {
  const extension = path.extname(filePath);
  const base = filePath.slice(0, filePath.length - extension.length);
  return `${base} (${index})${extension}`;
}

function validateRoots(sourceRoot, targetRoot) {
  const source = path.resolve(String(sourceRoot || ""));
  const target = path.resolve(String(targetRoot || ""));
  if (!sourceRoot || !targetRoot) throw new Error("工具源目录和目标目录不能为空");
  if (source === target) throw new Error("目标目录不能与当前工具目录相同");
  const targetRelativeToSource = path.relative(source, target);
  if (targetRelativeToSource === "" || (!targetRelativeToSource.startsWith("..") && !path.isAbsolute(targetRelativeToSource))) {
    throw new Error("目标目录不能位于当前工具目录内部");
  }
  return { source, target };
}

async function resolveRoots(sourceRoot, targetRoot) {
  const initial = validateRoots(sourceRoot, targetRoot);
  await access(initial.source, constants.R_OK);
  await mkdir(initial.target, { recursive: true });
  await access(initial.target, constants.R_OK | constants.W_OK);
  const [source, target] = await Promise.all([realpath(initial.source), realpath(initial.target)]);
  return validateRoots(source, target);
}

async function destinationStatus(targetRoot, relativePath) {
  const parts = String(relativePath).split(path.sep).filter(Boolean);
  let current = targetRoot;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    let info;
    try {
      info = await lstat(current);
    } catch (error) {
      if (error?.code === "ENOENT") return { exists: false, path: current };
      throw error;
    }
    if (info.isSymbolicLink()) {
      throw migrationError("MIGRATION_UNSAFE_TARGET_LINK", `目标工具目录包含符号链接，已阻止写入：${relativePath}`, relativePath);
    }
    const final = index === parts.length - 1;
    if (!final && !info.isDirectory()) {
      throw migrationError("MIGRATION_TARGET_PATH_BLOCKED", `目标路径的上级位置不是目录：${relativePath}`, relativePath);
    }
    if (final && !info.isFile()) {
      throw migrationError("MIGRATION_TARGET_PATH_BLOCKED", `目标位置不是普通文件：${relativePath}`, relativePath);
    }
  }
  return { exists: true, path: path.join(targetRoot, relativePath) };
}

async function copyToNumberedPath(source, targetRoot, relativePath) {
  for (let index = 1; index < 10_000; index += 1) {
    const renamedRelativePath = renamedConflictPath(relativePath, index);
    const status = await destinationStatus(targetRoot, renamedRelativePath);
    if (status.exists) continue;
    const destination = path.join(targetRoot, renamedRelativePath);
    await mkdir(path.dirname(destination), { recursive: true });
    try {
      await copyFile(source, destination, constants.COPYFILE_EXCL);
      return destination;
    } catch (error) {
      if (error?.code === "EEXIST") continue;
      throw error;
    }
  }
  throw new Error(`无法为同名文件生成新名称：${path.join(targetRoot, relativePath)}`);
}

export async function buildToolMigrationPlan({ sourceRoot, targetRoot }) {
  const { source, target } = await resolveRoots(sourceRoot, targetRoot);
  const files = await listFiles(source);
  const conflicts = [];
  for (const relativePath of files) {
    if ((await destinationStatus(target, relativePath)).exists) conflicts.push(relativePath);
  }
  return { sourceRoot: source, targetRoot: target, files, conflicts, totalFiles: files.length };
}

export async function migrateToolDirectory({ sourceRoot, targetRoot, decisions = {} }) {
  const plan = await buildToolMigrationPlan({ sourceRoot, targetRoot });
  const missingDecisions = plan.conflicts.filter((relativePath) => !["overwrite", "skip", "rename"].includes(decisions[relativePath]));
  if (missingDecisions.length > 0) {
    const error = new Error(`仍有 ${missingDecisions.length} 个同名文件未处理`);
    error.code = "MIGRATION_DECISIONS_REQUIRED";
    error.conflicts = missingDecisions;
    throw error;
  }

  const results = [];
  for (const relativePath of plan.files) {
    const source = path.join(plan.sourceRoot, relativePath);
    let destination = path.join(plan.targetRoot, relativePath);
    const conflict = plan.conflicts.includes(relativePath);
    const decision = conflict ? decisions[relativePath] : "copy";
    if (decision === "skip") {
      results.push({ relativePath, action: "skipped" });
      continue;
    }
    if (decision === "rename") {
      destination = await copyToNumberedPath(source, plan.targetRoot, relativePath);
    } else {
      const latest = await destinationStatus(plan.targetRoot, relativePath);
      if (decision === "overwrite" && !latest.exists) {
        throw migrationError("MIGRATION_TARGET_CHANGED", `同名目标文件已发生变化，请重新检查迁移内容：${relativePath}`, relativePath);
      }
      await mkdir(path.dirname(destination), { recursive: true });
      try {
        await copyFile(source, destination, decision === "overwrite" ? 0 : constants.COPYFILE_EXCL);
      } catch (error) {
        if (error?.code === "EEXIST" && decision === "copy") {
          throw migrationError("MIGRATION_FILE_CONFLICT", `复制前出现新的同名文件，请重新选择处理方式：${relativePath}`, relativePath);
        }
        throw error;
      }
    }
    results.push({ relativePath, action: decision === "rename" ? "renamed" : conflict ? "overwritten" : "copied", destination });
  }
  return { ...plan, results, copied: results.filter((entry) => entry.action !== "skipped").length, skipped: results.filter((entry) => entry.action === "skipped").length };
}
