export class TaskConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "TaskConflictError";
    this.code = "TASK_CONFLICT";
    this.details = details;
  }
}

const SLOT_TASK_TYPES = new Set(["apk-install", "fastboot-flash", "fastboot-plan", "adb-partitions-write", "edl-flash", "edl-backup", "mirror"]);
const isFastbootTask = (type) => String(type).startsWith("fastboot-");
const adbFileConflict = new Set(["adb-files-read", "adb-files-write", "adb-partitions-read", "adb-partitions-write", "adb-reboot", "apk-install", "adb-apps-write", "adb-modules-write", "adb-utility"]);
const isAdbTask = type => String(type).startsWith("adb-") || type === "apk-install" || type === "mirror";

export class TaskCoordinator {
  constructor({ maxParallel = 5 } = {}) {
    this.maxParallel = maxParallel;
    this.tasks = new Map();
    this.controllers = new Map();
    this.inflightRuns = new Map();
    this.pauseDepth = 0;
    this.acceptingTasks = true;
  }

  list() {
    return [...this.tasks.values()].map((task) => ({ ...task }));
  }

  start({ id, deviceKey, type, title = null }) {
    if (!this.acceptingTasks) throw new TaskConflictError("应用正在退出，不能开始新任务");
    if (!id || !deviceKey || !type) throw new Error("任务参数不完整");
    if (this.tasks.has(id)) throw new TaskConflictError("任务 ID 已存在", { id });
    const active = this.list();
    if (type === "firmware-fastboot-plan" && active.some(task => task.type === type)) {
      throw new TaskConflictError("正在整理批量刷写计划，请等待结束或取消后重试");
    }
    if (type === "firmware-sparse" && active.some(task => task.type === type)) {
      throw new TaskConflictError("当前 Sparse 镜像任务尚未结束，请等待或取消后重试");
    }
    if (type === "firmware-super" && active.some(task => task.type === type)) {
      throw new TaskConflictError("当前 Super 镜像任务尚未结束，请等待或取消后重试");
    }
    if (String(type).startsWith("ocdt-") && active.some(task => task.type.startsWith("ocdt-"))) {
      throw new TaskConflictError("当前 OCDT 文件任务尚未结束，请等待或取消后重试");
    }
    if ((type === "adb-server-change" && active.some(task => isAdbTask(task.type))) ||
        (isAdbTask(type) && active.some(task => task.type === "adb-server-change"))) {
      throw new TaskConflictError("重启 ADB 服务会中断全部连接，请先结束所有 ADB 和投屏任务");
    }
    if ((["adb-utility", "adb-partitions-read", "adb-partitions-write"].includes(type) && active.some(task => task.deviceKey === deviceKey && task.type === "mirror")) ||
        (type === "mirror" && active.some(task => task.deviceKey === deviceKey && ["adb-utility", "adb-partitions-read", "adb-partitions-write"].includes(task.type)))) {
      throw new TaskConflictError("设备快捷工具可能改变连接，请先结束当前投屏或快捷操作");
    }
    if (type.startsWith("payload-") && active.some(task => task.type.startsWith("payload-"))) {
      throw new TaskConflictError("当前固件任务尚未结束，请等待或取消后重试");
    }
    if (adbFileConflict.has(type) && active.some(task => task.deviceKey === deviceKey && adbFileConflict.has(task.type))) {
      throw new TaskConflictError("当前设备已有文件、应用或重启任务，请等待结束后继续");
    }
    if (type.startsWith("edl-") && active.some((task) => task.type.startsWith("edl-"))) {
      throw new TaskConflictError("9008 仅允许单台设备执行任务");
    }
    if (isFastbootTask(type) && active.some((task) => task.deviceKey === deviceKey && isFastbootTask(task.type))) {
      throw new TaskConflictError("同一 Fastboot 设备已有任务执行中，请等待任务结束");
    }
    const occupiedSlots = active.filter((task) => SLOT_TASK_TYPES.has(task.type)).length;
    if (SLOT_TASK_TYPES.has(type) && occupiedSlots >= this.maxParallel) {
      throw new TaskConflictError(`并行任务已达到上限 ${this.maxParallel}`, { maxParallel: this.maxParallel });
    }
    const task = { id, deviceKey, type, title: title ? String(title) : null, startedAt: new Date().toISOString() };
    this.tasks.set(id, task);
    return { ...task };
  }

  finish(id) {
    const task = this.tasks.get(id) ?? null;
    this.tasks.delete(id);
    return task ? { ...task } : null;
  }

  finishAll() {
    const tasks = this.list();
    this.tasks.clear();
    return tasks;
  }

  pauseNewTasks() {
    this.pauseDepth += 1;
    this.acceptingTasks = false;
    return this.pauseDepth;
  }

  resumeNewTasks() {
    this.pauseDepth = Math.max(0, this.pauseDepth - 1);
    this.acceptingTasks = this.pauseDepth === 0;
    return this.pauseDepth;
  }

  update(id, progress) {
    const task = this.tasks.get(id);
    if (task) task.progress = { ...progress };
  }

  cancel(id) {
    const controller = this.controllers.get(id);
    if (!controller) throw new Error('此任务不支持取消或已经结束');
    controller.abort();
    return { requested: true };
  }

  run(definition, operation) {
    this.start(definition);
    const controller = definition.cancellable ? new AbortController() : null;
    if (controller) {
      this.controllers.set(definition.id, controller);
      this.tasks.get(definition.id).cancellable = true;
    }
    const running = Promise.resolve()
      .then(() => operation({ signal: controller?.signal, onProgress: value => this.update(definition.id, value) }))
      .finally(() => {
        this.controllers.delete(definition.id);
        this.finish(definition.id);
        this.inflightRuns.delete(definition.id);
      });
    this.inflightRuns.set(definition.id, running);
    return running;
  }

  async waitForRuns({ timeoutMs = 30_000 } = {}) {
    const active = [...this.inflightRuns.entries()];
    if (active.length === 0) return { waited: 0, pending: [] };
    let timeout;
    await Promise.race([
      Promise.allSettled(active.map(([, promise]) => promise)),
      new Promise((resolve) => { timeout = setTimeout(resolve, timeoutMs); }),
    ]);
    clearTimeout(timeout);
    return { waited: active.length, pending: [...this.inflightRuns.keys()] };
  }
}
