function requireNotificationStore(store) {
  if (!(store instanceof Map)) throw new TypeError("通知存储必须是 Map");
  return store;
}

export function closeNotification(store, id) {
  const notifications = requireNotificationStore(store);
  const key = String(id || "");
  const notification = notifications.get(key);
  if (!notification) return { closed: false, failed: false };

  notifications.delete(key);
  try {
    notification.removeAllListeners?.("click");
  } catch {
    // 清除通知仍继续，避免失效的点击回调保留在应用内。
  }
  try {
    notification.close?.();
    return { closed: true, failed: false };
  } catch (error) {
    return { closed: false, failed: true, message: error?.message || String(error) };
  }
}

export function forgetNotification(store, id, notification) {
  const notifications = requireNotificationStore(store);
  const key = String(id || "");
  if (notifications.get(key) !== notification) return false;
  return notifications.delete(key);
}

export function showTrackedNotification(store, id, notification) {
  const notifications = requireNotificationStore(store);
  const key = String(id || "");
  if (!notification || typeof notification.show !== "function") throw new TypeError("通知实例不可显示");
  notifications.set(key, notification);
  try {
    notification.show();
    return true;
  } catch (error) {
    closeNotification(notifications, key);
    throw error;
  }
}

export function closeAllNotifications(store) {
  const notifications = requireNotificationStore(store);
  const results = [...notifications.keys()].map((id) => ({ id, ...closeNotification(notifications, id) }));
  return {
    closed: results.filter((entry) => entry.closed).length,
    failed: results.filter((entry) => entry.failed),
  };
}
