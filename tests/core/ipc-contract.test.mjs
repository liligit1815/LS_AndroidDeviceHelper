import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectDirectory = path.resolve(testDirectory, "../..");

function captures(source, pattern) {
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

test("every preload invoke channel has exactly one main-process handler", async () => {
  const [preload, ipc] = await Promise.all([
    readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8"),
    readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8"),
  ]);
  const exposedChannels = captures(preload, /invoke\("([^"]+)"/g);
  const registeredChannels = captures(ipc, /register\(ipcMain,\s*"([^"]+)"/g);
  assert.equal(new Set(exposedChannels).size, exposedChannels.length, "预加载桥存在重复通道");
  assert.equal(new Set(registeredChannels).size, registeredChannels.length, "主进程存在重复处理器");
  assert.deepEqual([...new Set(exposedChannels)].sort(), [...new Set(registeredChannels)].sort());
  for (const channel of ["adb:utility", "fastboot:partitions", "fastboot:diagnostics", "fastboot:action", "apps:export", "files:act", "ocdt:analyze", "ocdt:generate", "ocdt:clone", "partitions:scan", "partitions:inspect-backup", "partitions:backup", "partitions:release", "partitions:inspect-write", "partitions:write", "partitions:release-write", "fastboot-plan:prepare", "fastboot-plan:inspect", "fastboot-plan:execute", "fastboot-plan:release"]) {
    assert.ok(exposedChannels.includes(channel), `缺少功能通道 ${channel}`);
  }
});

test("notification result event supports both delivery and exact listener cleanup", async () => {
  const [preload, ipc] = await Promise.all([
    readFile(path.join(projectDirectory, "desktop/preload.cjs"), "utf8"),
    readFile(path.join(projectDirectory, "desktop/ipc.mjs"), "utf8"),
  ]);
  assert.match(ipc, /webContents\.send\("notification:open-result", \{ id: notificationId, result \}\)/);
  assert.match(ipc, /closeNotification\(desktopNotifications, notificationId\)/);
  assert.doesNotMatch(ipc, /desktopNotifications\.get\(notificationId\)\?\.close\(\)/);
  assert.match(ipc, /forgetNotification\(desktopNotifications, notificationId, notification\)/);
  assert.match(ipc, /showTrackedNotification\(desktopNotifications, notificationId, notification\)/);
  assert.match(preload, /ipcRenderer\.on\("notification:open-result", handler\)/);
  assert.match(preload, /return \(\) => ipcRenderer\.removeListener\("notification:open-result", handler\)/);
});
