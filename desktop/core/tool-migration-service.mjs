import { randomUUID } from "node:crypto";
import { access, lstat, mkdir, open, readdir, realpath, rename, rm } from "node:fs/promises";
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

function sameFileIdentity(left, right) {
  return Boolean(left && right && left.dev === right.dev && left.ino === right.ino);
}

async function removeOwnedPath(filePath, identity) {
  try {
    const current = await lstat(filePath, { bigint: true });
    if (sameFileIdentity(current, identity)) await rm(filePath, { force: true });
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
  }
}

async function openStableSource(source) {
  const before = await lstat(source, { bigint: true });
  if (!before.isFile()) throw migrationError("MIGRATION_SOURCE_CHANGED", `源工具文件已发生变化，无法继续复制：${source}`);
  const noFollow = Number.isInteger(constants.O_NOFOLLOW) ? constants.O_NOFOLLOW : 0;
  const handle = await open(source, constants.O_RDONLY | noFollow);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || !sameFileIdentity(before, opened)) {
      throw migrationError("MIGRATION_SOURCE_CHANGED", `源工具文件已在复制前发生变化：${source}`);
    }
    return { handle, initial: opened };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function copyStableRegularFile(source, destination) {
  const sourceFile = await openStableSource(source);
  let destinationHandle = null;
  let destinationIdentity = null;
  try {
    destinationHandle = await open(destination, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL, Number(sourceFile.initial.mode & 0o777n));
    destinationIdentity = await destinationHandle.stat({ bigint: true });
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (true) {
      const { bytesRead } = await sourceFile.handle.read(buffer, 0, buffer.length, position);
      if (bytesRead === 0) break;
      let written = 0;
      while (written < bytesRead) {
        const result = await destinationHandle.write(buffer, written, bytesRead - written, position + written);
        if (result.bytesWritten < 1) throw new Error(`写入目标工具文件失败：${destination}`);
        written += result.bytesWritten;
      }
      position += bytesRead;
    }
    await destinationHandle.sync();
    const completedSource = await sourceFile.handle.stat({ bigint: true });
    if (completedSource.size !== sourceFile.initial.size || completedSource.mtimeNs !== sourceFile.initial.mtimeNs || completedSource.ctimeNs !== sourceFile.initial.ctimeNs) {
      throw migrationError("MIGRATION_SOURCE_CHANGED", `源工具文件在复制过程中发生变化：${source}`);
    }
    const currentSource = await lstat(source, { bigint: true });
    if (!sameFileIdentity(currentSource, sourceFile.initial)) {
      throw migrationError("MIGRATION_SOURCE_CHANGED", `源工具文件在复制过程中被替换：${source}`);
    }
    return destinationIdentity;
  } catch (error) {
    await destinationHandle?.close().catch(() => {});
    destinationHandle = null;
    if (destinationIdentity) await removeOwnedPath(destination, destinationIdentity);
    throw error;
  } finally {
    await Promise.allSettled([sourceFile.handle.close(), destinationHandle?.close()]);
  }
}

async function overwriteWithAtomicReplacement(source, targetRoot, relativePath) {
  const destination = path.join(targetRoot, relativePath);
  const temporary = path.join(path.dirname(destination), `.${path.basename(destination)}.lsadh-${randomUUID()}.tmp`);
  let temporaryIdentity = null;
  try {
    temporaryIdentity = await copyStableRegularFile(source, temporary);
    const latest = await destinationStatus(targetRoot, relativePath);
    if (!latest.exists) throw migrationError("MIGRATION_TARGET_CHANGED", `同名目标文件已发生变化，请重新检查迁移内容：${relativePath}`, relativePath);
    await rename(temporary, destination);
    const replaced = await lstat(destination, { bigint: true });
    if (!sameFileIdentity(replaced, temporaryIdentity)) {
      throw migrationError("MIGRATION_TARGET_CHANGED", `目标工具文件在替换过程中发生变化：${relativePath}`, relativePath);
    }
  } catch (error) {
    if (temporaryIdentity) await removeOwnedPath(temporary, temporaryIdentity);
    throw error;
  }
}

async function copyToNumberedPath(source, targetRoot, relativePath) {
  for (let index = 1; index < 10_000; index += 1) {
    const renamedRelativePath = renamedConflictPath(relativePath, index);
    const status = await destinationStatus(targetRoot, renamedRelativePath);
    if (status.exists) continue;
    const destination = path.join(targetRoot, renamedRelativePath);
    await mkdir(path.dirname(destination), { recursive: true });
    try {
      await copyStableRegularFile(source, destination);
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
        if (decision === "overwrite") await overwriteWithAtomicReplacement(source, plan.targetRoot, relativePath);
        else await copyStableRegularFile(source, destination);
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
