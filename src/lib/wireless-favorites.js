export const WIRELESS_FAVORITES_LIMIT = 20;

export function sortWirelessFavorites(favorites) {
  return [...favorites].sort((left, right) => String(right.lastConnectedAt ?? "").localeCompare(String(left.lastConnectedAt ?? "")));
}

export function upsertWirelessFavorite(favorites, entry) {
  const host = String(entry.host ?? "").trim();
  const port = Number(entry.port);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error("无线设备地址无效");
  const endpoint = `${host}:${port}`;
  const existing = favorites.find((item) => item.endpoint === endpoint);
  if (!existing && favorites.length >= WIRELESS_FAVORITES_LIMIT) {
    const error = new Error("无线设备收藏已达到 20 条上限");
    error.code = "FAVORITES_FULL";
    throw error;
  }
  const next = favorites.filter((item) => item.endpoint !== endpoint);
  next.push({
    endpoint,
    host,
    port,
    note: String(entry.note ?? existing?.note ?? "").trim().slice(0, 40),
    lastConnectedAt: entry.lastConnectedAt ?? new Date().toISOString(),
  });
  return sortWirelessFavorites(next);
}

export function removeWirelessFavorite(favorites, endpoint) {
  return favorites.filter((item) => item.endpoint !== endpoint);
}
