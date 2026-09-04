export function evaluateQuitPolicy(activeTasks = []) {
  const tasks = Array.isArray(activeTasks) ? activeTasks : [];
  const driverTasks = tasks.filter((task) => task?.type === "driver-install");
  if (driverTasks.length > 0) {
    return {
      action: "wait-for-driver-install",
      count: driverTasks.length,
      message: "驱动安装仍在进行，无法退出，请等待任务结束",
    };
  }
  if (tasks.length > 0) {
    return { action: "confirm-force-quit", count: tasks.length };
  }
  return { action: "quit", count: 0 };
}
