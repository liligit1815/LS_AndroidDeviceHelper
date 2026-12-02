import path from "node:path";
import { fileURLToPath } from "node:url";
import { AdbService } from "./adb-service.mjs";
import { AdbUtilitiesService } from "./adb-utilities-service.mjs";
import { AdbFilesService } from "./adb-files-service.mjs";
import { AdbRecoveryFilesService } from "./adb-recovery-files-service.mjs";
import { AdbPartitionsService } from "./adb-partitions-service.mjs";
import { AdbGptService } from "./adb-gpt-service.mjs";
import { AdbPartitionWriteService } from "./adb-partition-write-service.mjs";
import { AdbResourcesService } from "./adb-resources-service.mjs";
import { AdbAppsService } from "./adb-apps-service.mjs";
import { AdbModulesService } from "./adb-modules-service.mjs";
import { PayloadService } from "./payload-service.mjs";
import { OcdtService } from "./ocdt-service.mjs";
import { SparseImageService } from "./sparse-image-service.mjs";
import { AdbCaptureService } from "./adb-capture-service.mjs";
import { ApkService } from "./apk-service.mjs";
import { FastbootService } from "./fastboot-service.mjs";
import { FastbootPlanService } from "./fastboot-plan-service.mjs";
import { DeviceAssociationService } from "./device-association-service.mjs";
import { QilService } from "./qil-service.mjs";
import { ScrcpyService } from "./scrcpy-service.mjs";
import { TaskCoordinator } from "./task-coordinator.mjs";
import { assertToolAvailable, defaultToolRoot } from "./tool-resolver.mjs";
import { terminateAllCommands } from "./command-runner.mjs";
import { nonInterruptibleDeviceTasks } from "./quit-policy.mjs";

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
    this.initializing = new Map();
    this.generation = 0;
    this.transitioning = false;
  }

  async service(key, factory) {
    const changed = () => Object.assign(new Error("工具服务正在切换或关闭，请稍后重新操作"), {code: "SERVICE_REGISTRY_CHANGED"});
    if (this.transitioning) throw changed();
    if (this.cache.has(key)) return this.cache.get(key);
    if (this.initializing.has(key)) return this.initializing.get(key);
    const generation = this.generation;
    const pending = Promise.resolve().then(async () => {
      if (this.transitioning || generation !== this.generation) throw changed();
      const instance = await factory();
      if (this.transitioning || generation !== this.generation) {
        if (instance?.dispose) await instance.dispose();
        else if (instance?.shutdown) await instance.shutdown();
        throw changed();
      }
      this.cache.set(key, instance);
      return instance;
    }).finally(() => { if (this.initializing.get(key) === pending) this.initializing.delete(key); });
    this.initializing.set(key, pending);
    return pending;
  }

  async setToolRoot(toolRoot) {
    if (this.transitioning) throw Object.assign(new Error("工具服务正在切换或关闭"), {code: "SERVICE_REGISTRY_CHANGED"});
    if (nonInterruptibleDeviceTasks(this.coordinator.list()).length || this.cache.get("partitionWrites")?.running?.size || this.cache.get("fastbootPlan")?.busy) {
      throw Object.assign(new Error("设备写入尚未结束，不能切换工具目录"), {code: "ACTIVE_DEVICE_WRITE"});
    }
    const nextRoot = path.resolve(toolRoot);
    this.transitioning = true; this.generation++; this.coordinator.pauseNewTasks();
    try {
      await Promise.allSettled([...this.initializing.values()]);
      for (const key of ["partitionWrites", "gpt", "sparseImage", "superImage", "partitions", "payload"]) {
        await this.cache.get(key)?.dispose();
        // A later service may reject migration. Never retain an already
        // disposed instance when the registry resumes accepting work.
        this.cache.delete(key);
      }
      const adb = this.cache.get("adb");
      if (adb?.shutdown) await adb.shutdown();
      this.toolRoot = nextRoot;
      this.cache.clear();
      return this.toolRoot;
    } finally { this.transitioning = false; this.coordinator.resumeNewTasks(); }
  }

  async executable(name) {
    return assertToolAvailable(name, { ...this.options, toolRoot: this.toolRoot });
  }

  async adb() {
    return this.service("adb", async () => new AdbService({ executable: await this.executable("adb") }));
  }

  async apk() {
    return this.service("apk", async () => new ApkService({ adbService: await this.adb() }));
  }

  async utilities() {
    return this.service("utilities", async () => new AdbUtilitiesService({ adb: await this.adb() }));
  }

  async files() {
    return this.service("files", async () => new AdbFilesService({ adb: await this.adb() }));
  }

  async recoveryFiles() {
    return this.service("recoveryFiles", async () => new AdbRecoveryFilesService({ adb: await this.adb(), files: await this.files() }));
  }

  async partitions() {
    return this.service("partitions", async () => new AdbPartitionsService({ adb: await this.adb(), getGptService: () => this.gpt() }));
  }

  async gpt() {
    return this.service("gpt", async () => new AdbGptService({ adb: await this.adb(), partitions: await this.partitions() }));
  }

  async partitionWrites() {
    return this.service("partitionWrites", async () => new AdbPartitionWriteService({ adb: await this.adb(), partitions: await this.partitions() }));
  }

  async resources() {
    return this.service("resources", async () => new AdbResourcesService({ adb: await this.adb() }));
  }

  async apps() {
    return this.service("apps", async () => new AdbAppsService({ adb: await this.adb(), apk: await this.apk() }));
  }

  async modules() {
    return this.service("modules", async () => new AdbModulesService({ adb: await this.adb(), apps: await this.apps() }));
  }

  async payload() {
    return this.service("payload", async () => new PayloadService({ executable: await this.executable("payload") }));
  }
  async ocdt() {
    return this.service("ocdt", () => new OcdtService());
  }
  async sparseImage() {
    return this.service("sparseImage", () => new SparseImageService());
  }
  async superImage() {
    return this.service("superImage", async () => {
      const {SuperImageService} = await import("./super-image-service.mjs");
      return new SuperImageService();
    });
  }
  async capture() {
    return this.service("capture", async () => new AdbCaptureService({ adb: await this.adb() }));
  }

  async fastboot() {
    return this.service("fastboot", async () => new FastbootService({ executable: await this.executable("fastboot") }));
  }

  async fastbootPlan() {
    return this.service("fastbootPlan", () => new FastbootPlanService({ getFastbootService: () => this.fastboot() }));
  }

  async scrcpy() {
    return this.service("scrcpy", async () => new ScrcpyService({
      executable: await this.executable("scrcpy"),
      adbExecutable: await this.executable("adb"),
    }));
  }

  async qil() {
    return this.service("qil", async () => new QilService({
      executable: await this.executable("qil"),
      toolRoot: this.toolRoot,
      catalogPath: this.catalogPath,
      coordinator: this.coordinator,
      backupJournalPath: this.options.backupJournalPath,
    }));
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
    if (this.transitioning) throw Object.assign(new Error("工具服务正在切换或关闭"), {code: "SERVICE_REGISTRY_CHANGED"});
    this.coordinator.pauseNewTasks();
    try {
      if (nonInterruptibleDeviceTasks(this.coordinator.list()).length || this.cache.get("partitionWrites")?.running?.size || this.cache.get("fastbootPlan")?.busy) {
        throw Object.assign(new Error("设备写入或模式切换尚未结束。可在任务栏请求取消后续步骤，等待当前步骤和校验完成后再退出。"), {code: "ACTIVE_DEVICE_WRITE"});
      }
      this.transitioning = true; this.generation++;
      await Promise.allSettled([...this.initializing.values()]);
      this.cache.get("payload")?.abortAll();
      await this.cache.get("sparseImage")?.dispose();
      this.cache.delete("sparseImage");
      await this.cache.get("superImage")?.dispose();
      this.cache.delete("superImage");
      await this.cache.get("gpt")?.dispose();
      this.cache.delete("gpt");
      const partitionWriteShutdown = this.cache.get("partitionWrites")?.dispose();
      this.cache.delete("partitionWrites");
      const partitionShutdown = this.cache.get("partitions")?.dispose();
      this.cache.delete("partitions");
      const processes = await terminateAllCommands(options);
      await partitionWriteShutdown;
      await partitionShutdown;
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
        this.transitioning = false;
        this.coordinator.resumeNewTasks();
      }
      return { ...processes, pendingTasks: taskCleanup.pending, waitedTasks: taskCleanup.waited, adbCleanup };
    } catch (error) {
      this.transitioning = false;
      this.coordinator.resumeNewTasks();
      throw error;
    }
  }
}
