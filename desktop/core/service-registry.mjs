import path from "node:path";
import { fileURLToPath } from "node:url";
import { AdbService } from "./adb-service.mjs";
import { AdbFilesService } from "./adb-files-service.mjs";
import { AdbResourcesService } from "./adb-resources-service.mjs";
import { AdbAppsService } from "./adb-apps-service.mjs";
import { AdbModulesService } from "./adb-modules-service.mjs";
import { PayloadService } from "./payload-service.mjs";
import { AdbCaptureService } from "./adb-capture-service.mjs";
import { ApkService } from "./apk-service.mjs";
import { FastbootService } from "./fastboot-service.mjs";
import { DeviceAssociationService } from "./device-association-service.mjs";
import { QilService } from "./qil-service.mjs";
import { ScrcpyService } from "./scrcpy-service.mjs";
import { TaskCoordinator } from "./task-coordinator.mjs";
import { assertToolAvailable, defaultToolRoot } from "./tool-resolver.mjs";
import { terminateAllCommands } from "./command-runner.mjs";

const desktopDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultCatalogPath = path.resolve(desktopDirectory, "../config/supported-models.json");

export class ServiceRegistry {
  constructor(options = {}) {
    this.options = options;
    this.toolRoot = options.toolRoot ?? defaultToolRoot(options);
    this.catalogPath = options.catalogPath ?? defaultCatalogPath;
    this.coordinator = new TaskCoordinator({ maxParallel: 5 });
    this.associations = new DeviceAssociationService();
    this.cache = new Map();
  }

  async setToolRoot(toolRoot) {
    await this.cache.get("payload")?.dispose();
    const adb = this.cache.get("adb");
    if (adb?.shutdown) await adb.shutdown();
    this.toolRoot = path.resolve(toolRoot);
    this.cache.clear();
    return this.toolRoot;
  }

  async executable(name) {
    return assertToolAvailable(name, { ...this.options, toolRoot: this.toolRoot });
  }

  async adb() {
    if (!this.cache.has("adb")) this.cache.set("adb", new AdbService({ executable: await this.executable("adb") }));
    return this.cache.get("adb");
  }

  async apk() {
    if (!this.cache.has("apk")) this.cache.set("apk", new ApkService({ adbService: await this.adb() }));
    return this.cache.get("apk");
  }

  async files() {
    if (!this.cache.has("files")) this.cache.set("files", new AdbFilesService({ adb: await this.adb() }));
    return this.cache.get("files");
  }

  async resources() {
    if (!this.cache.has("resources")) this.cache.set("resources", new AdbResourcesService({ adb: await this.adb() }));
    return this.cache.get("resources");
  }

  async apps() {
    if (!this.cache.has("apps")) this.cache.set("apps", new AdbAppsService({ adb: await this.adb(), apk: await this.apk() }));
    return this.cache.get("apps");
  }

  async modules() {
    if (!this.cache.has("modules")) this.cache.set("modules", new AdbModulesService({ adb: await this.adb(), apps: await this.apps() }));
    return this.cache.get("modules");
  }

  async payload() {
    if (!this.cache.has("payload")) this.cache.set("payload", new PayloadService({ executable: await this.executable("payload") }));
    return this.cache.get("payload");
  }
  async capture() {
    if (!this.cache.has("capture")) this.cache.set("capture", new AdbCaptureService({ adb: await this.adb() }));
    return this.cache.get("capture");
  }

  async fastboot() {
    if (!this.cache.has("fastboot")) this.cache.set("fastboot", new FastbootService({ executable: await this.executable("fastboot") }));
    return this.cache.get("fastboot");
  }

  async scrcpy() {
    if (!this.cache.has("scrcpy")) this.cache.set("scrcpy", new ScrcpyService({
      executable: await this.executable("scrcpy"),
      adbExecutable: await this.executable("adb"),
    }));
    return this.cache.get("scrcpy");
  }

  async qil() {
    if (!this.cache.has("qil")) this.cache.set("qil", new QilService({
      executable: await this.executable("qil"),
      toolRoot: this.toolRoot,
      catalogPath: this.catalogPath,
      coordinator: this.coordinator,
      backupJournalPath: this.options.backupJournalPath,
    }));
    return this.cache.get("qil");
  }

  async toolsStatus() {
    const names = ["adb", "fastboot", "scrcpy", "qil", "payload"];
    return Promise.all(names.map(async (name) => {
      try {
        const executable = await this.executable(name);
        return { name, available: true, path: executable };
      } catch (error) {
        return { name, available: false, path: error.path ?? null, error: error.message };
      }
    }));
  }

  async shutdown(options = {}) {
    this.coordinator.pauseNewTasks();
    try {
      this.cache.get("payload")?.abortAll();
      const processes = await terminateAllCommands(options);
      const taskCleanup = processes.remaining.length === 0
        ? await this.coordinator.waitForRuns({ timeoutMs: options.taskCleanupMs ?? 30_000 })
        : { waited: 0, pending: this.coordinator.list().map((task) => task.id) };
      let adbCleanup = null;
      if (processes.remaining.length === 0 && taskCleanup.pending.length === 0) {
        await this.cache.get("payload")?.dispose();
        const adb = this.cache.get("adb");
        if (adb?.shutdown) adbCleanup = await adb.shutdown();
        this.coordinator.finishAll();
      } else {
        this.coordinator.resumeNewTasks();
      }
      return { ...processes, pendingTasks: taskCleanup.pending, waitedTasks: taskCleanup.waited, adbCleanup };
    } catch (error) {
      this.coordinator.resumeNewTasks();
      throw error;
    }
  }
}
