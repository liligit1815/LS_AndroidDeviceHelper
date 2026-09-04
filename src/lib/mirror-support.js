export function supportsMirrorAudio(details = {}) {
  const apiLevel = Number.parseInt(String(details?.apiLevel || "0"), 10);
  if (apiLevel > 0) return apiLevel >= 33;

  const androidMajor = Number.parseInt(String(details?.androidVersion || "0"), 10);
  return androidMajor >= 13;
}
