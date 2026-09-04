export class TaskConflictError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "TaskConflictError";
    this.code = "TASK_CONFLICT";
    this.details = details;
  }
}

const SLOT_TASK_TYPES = new Set(["apk-install", "fastboot-flash", "edl-flash", "edl-backup", "mirror"]);
const isFastbootTask = (type) => String(type).startsWith("fastboot-");

export class TaskCoordinator {
  constructor({ maxParallel = 5 } = {}) {
    this.maxParallel = maxParallel;
    this.tasks = new Map();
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

  run(definition, operation) {
    this.start(definition);
    const running = Promise.resolve()
      .then(operation)
      .finally(() => {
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
