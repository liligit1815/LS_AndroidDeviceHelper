export function fastbootDriverWarning(diagnostics) {
  if (!diagnostics?.supported || diagnostics.error) return null;
  const missing = (diagnostics.devices ?? []).filter((device) => device.mode === "fastboot" && !device.driverAvailable);
  if (!missing.length) return null;
  const needsVendor = missing.some((device) => device.googleDriverCompatible !== true && device.recommendation !== "install-qcom-userspace-driver");
  return {
    title: "Fastboot 缺少可用驱动",
    message: `Windows 已发现 ${missing.length} 个 Fastboot USB 接口，但驱动未就绪，因此刷新无法列出设备。${needsVendor ? "内置驱动不匹配其中的设备，请安装匹配该硬件编号的厂商 Fastboot 驱动。" : "匹配的 OPLUS 驱动已随软件提供，请重新运行新版安装器并允许 Windows 管理员授权，完成自动驱动安装。"}安装后保持手机在 Fastboot 模式，再点击刷新。`,
    devices: missing,
  };
}
