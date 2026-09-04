import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

const SETTINGS_FILE = "settings.json";

export async function readDesktopSettings(userDataPath) {
  try {
    const contents = await readFile(path.join(userDataPath, SETTINGS_FILE), "utf8");
    const value = JSON.parse(contents);
    return value && typeof value === "object" && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export async function writeDesktopSettings(userDataPath, settings) {
  await mkdir(userDataPath, { recursive: true });
  const filePath = path.join(userDataPath, SETTINGS_FILE);
  await writeFile(filePath, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  return filePath;
}
