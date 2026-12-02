import {symlink} from 'node:fs/promises';
import path from 'node:path';

export function linkDirectory(target, link) {
  return symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');
}

// Keep a real file link wherever permitted. On Windows without that privilege,
// reach the same external file through a directory junction.
export async function linkExternalFile(file, directory) {
  const name = path.basename(file);
  try {
    await symlink(file, path.join(directory, name), 'file');
    return {linkName: name, relativeFile: name};
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
  }
  const linkName = 'linked-directory';
  await linkDirectory(path.dirname(file), path.join(directory, linkName));
  return {linkName, relativeFile: path.join(linkName, name)};
}
