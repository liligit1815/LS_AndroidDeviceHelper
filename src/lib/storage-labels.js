export function formatStorageRegionLabel(storageType, lun) {
  const normalized = String(storageType ?? "").trim().toUpperCase();
  const numericLun = Number(lun);
  const region = Number.isInteger(numericLun) && numericLun >= 0 ? numericLun : String(lun ?? "?");
  if (normalized === "UFS") return `UFS LUN ${region}`;
  if (normalized === "EMMC") return `eMMC 物理区域 ${region}`;
  return `存储区域 ${region}`;
}
