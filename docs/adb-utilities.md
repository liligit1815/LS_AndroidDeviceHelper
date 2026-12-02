# ADB 辅助操作

本功能位于 `desktop/core/adb-utilities-service.mjs`，界面目录位于 `shared/adb-utilities.js`。VioletToolBox 只作为行为参考；服务、校验和测试独立实现，没有复制其实现代码。

## 集成约定

```js
const utilities = new AdbUtilitiesService({ adb });
const result = await utilities.execute({
  serial: selectedDevice.adbSerial,
  action: 'usb-mode',
  value: 'mtp',
  confirmed: true,
});
```

`execute` 只接受固定操作 ID。设备操作始终绑定明确的序列号；服务不选择“第一个设备”。所有会改变设备状态、打开页面或发送按键的操作要求布尔值 `confirmed: true`，调用方需展示目标、影响和确认。`repair-adb` 影响电脑上的全部 ADB 会话，是唯一不要求设备序列号的操作，确认内容必须说明其全局影响。

目录导出 `ADB_UTILITIES`、`ADB_KEY_EVENTS`、`ANDROID_SETTINGS`、`USB_MODES`、`SCREEN_ROTATIONS` 和 `getAdbUtility(id)`。每个操作包含标签、用途、前提、Root 要求、品牌限制、影响范围、风险、恢复方法；有选项的操作通过 `options` 提供闭集选项。界面可先根据设备信息提示可用性，但实际品牌、系统、Root 和配置检查始终由服务再次执行。

| 操作 ID | `value` | 行为与校验 |
| --- | --- | --- |
| `read-ddr` | 不需要 | 识别一加品牌后读取 `ro.boot.ddr_type`；0 / 1 对应 DDR4 / DDR5，其他值保留原文并返回 `supported: false` |
| `open-settings` | `ANDROID_SETTINGS` 中的 ID | 启动固定 Android 设置 Intent；要求 `am start -W` 返回 `Status: ok` |
| `key-event` | `ADB_KEY_EVENTS` 中的 ID | 仅发送目录中的固定按键码；成功表示命令已发送，不虚构手机页面结果 |
| `usb-mode` | `mtp` / `ptp` / `midi` / `charging` | 使用 `svc usb setFunctions`；回读 `sys.usb.state`，允许异步切换后有限重试 |
| `diag-enable` / `diag-disable` | 不需要 | 实际 Root UID 必须为 0；请求 `diag,adb` / `mtp,adb`，核验真实 USB 状态 |
| `miui-usb-security` | 不需要 | MIUI / HyperOS、Root、受支持的安全中心配置均满足后，备份并修改 USB 安装与调试配置，验证写入 |
| `miui-usb-security-restore` | 不需要 | 验证并还原同设备上的原始配置备份；成功后删除该备份 |
| `updater-freeze` / `updater-restore` | 不需要 | 只处理系统内置 `com.android.updater`；固定主用户 0，冻结保留数据，恢复重新启用，并核验主用户状态 |
| `repair-adb` | 不需要 | 复用现有 `AdbService.restartServer({ confirmed: true })` |
| `repair-adb-tmp` | 不需要 | Root 下恢复 `/data/local/tmp` 的 Shell 所有者、0771 权限及 SELinux 标签；不删除目录内容 |

## 结果与失败

返回结构包括 `action`、设备操作的 `serial`，以及特定操作结果。`verified` 只用于服务读取到了相应状态的操作；`sent` 表示按键命令已执行，`rebootRequired` 表示配置还需要用户重启手机。USB 状态通过验证，不表示电脑已安装诊断驱动或某诊断协议通过硬件测试。

命令的非零退出码、Android 在退出码 0 下输出的错误、权限拒绝、缺少成功回执和状态不匹配都会失败。USB 重配置造成失联也不会被当作成功。`ADB_UTILITY_VERIFY_FAILED` 表示请求已经发送但状态未被证实；不要自动重试有副作用的动作。`ADB_ROOT_REQUIRED` 表示实际 Root UID 未满足。设备不匹配返回 `ADB_UTILITY_UNSUPPORTED`，参数或确认缺失分别返回 `ADB_UTILITY_ARGUMENT` / `ADB_UTILITY_CONFIRMATION_REQUIRED`。

## 屏幕旋转（V019）

调用 `execute({serial, action:'screen-rotation', value:'auto'|'portrait'|'landscape', user:10, confirmed:true})`。`user` 必须为明确的 0–2147483647 整数，不接受隐式当前用户、空值或字符串；UI 默认呈现主用户编号 0，并在确认时固定编号。服务通过 `pm list users` 验证该用户存在，后续所有设置读取、写入、回读、恢复都明确携带相同 `settings --user <id>`，不随前台用户切换而漂移。

先读取 `accelerometer_rotation` 和 `user_rotation`，只接受 0/1、0/1/2/3 或 `null`（原键缺失）。自动旋转仅设置前者为 1，保留原角度。横竖偏好读取 `wm size` 的 Physical size 判断自然方向，先停用自动旋转，再写 0 或 1；自然横屏平板的竖屏对应 1，不能把所有设备的 0 当成竖屏。尺寸未知或正方形拒绝猜测。这里只处理默认物理显示的系统偏好，折叠屏/OEM 行为仍需真机确认。

成功返回 `mode,user,previous,requested,observed,naturalOrientation,verified:true,verification:'settings-only',message`。`previous` 和 `observed` 保留两个设置的原始枚举值。应用存在独立方向偏好或系统策略时，设置回读正确也不等于应用一定旋转；这是 Android 的公开设置语义，见 [Settings.System.USER_ROTATION](https://developer.android.com/reference/android/provider/Settings.System#USER_ROTATION)。

任何写入/回读失败会按相反顺序尝试恢复所有尝试写入的键（包括退出时状态未知的那一次），原来缺失的键用 delete 恢复，再回读两个值。错误 `ADB_ROTATION_FAILED` 附 `user,mode,previous,requested,rollback:{attempted,verified,observed,errors}`，且错误消息明确原值是否恢复，便于当前 IPC 仅显示 message 时仍保留结论。失联或恢复失败不能报恢复成功；服务不自动重启、不请求 Root。读原值或识别自然方向失败发生在写入之前。

`tests/core/adb-screen-rotation.test.mjs` 覆盖明确用户、旧值、手机/平板自然方向、自动模式保留角度、缺失键恢复、写入后错误、回读不匹配和回滚失联。仅模拟 ADB，未连接设备操作。

## 小米配置备份

仅支持 MIUI / HyperOS 的固定安全中心偏好路径。修改前验证 XML 格式、文件大小、目标配置项结构和唯一性。保持无关 XML 字节，修改两个布尔值，同时设置 `persist.security.adbinput` 和 `persist.fastboot.enable`。原始 XML 和属性保存到设备 `/data/local/lsadh-miui-usb-backup`，目录仅 Root 可访问。重复开启不会覆盖已有备份。操作会暂时停止安全中心，写入后需要用户手动重启；UI 必须显示这一影响。

写入通过标准输入传递固定脚本和编码数据，避免 Windows 命令行长度限制；不会把用户自由文本拼接为 Shell 代码。写前检查文件 SHA-256，写后再次校验 XML 与属性。失败保留备份，允许用户使用恢复操作。恢复会撤销备份之后对该偏好文件发生的其他修改，确认必须提示。备份创建中途若发生设备断电或存储错误，完整性检查可能拒绝恢复，应保留诊断，不宣称自动回滚成功。

这项功能依赖厂商私有配置，成功回执证明文件和属性已修改，不保证任意 MIUI / HyperOS 版本都采用相同实现。系统禁止属性写入、SELinux 阻止访问或布局不受支持时报告真实失败。不会自动执行重启，也不会修改 Bootloader 锁状态。

## 验证记录（2026-10-04）

`node --test tests/core/adb-utilities.test.mjs` 验证固定序列号、白名单参数、确认门槛、实际 Root UID、厂商限制、Android 退出码 0 错误、USB 回读、更新器主用户状态、XML 与备份逻辑及成功回执。当前验证使用模拟 ADB，不是硬件兼容性证明。尚需使用用户授权的真机验证各厂商 ROM、重配置后的 ADB 重连和小米设置重启后的实际生效情况。

Android 公共命令参考：[AOSP InputShellCommand](https://android.googlesource.com/platform/frameworks/base/+/80c54abf5a10/services/core/java/com/android/server/input/InputShellCommand.java)、[AOSP UsbCommand](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/cmds/svc/src/com/android/commands/svc/UsbCommand.java)。设备特有属性和私有偏好键源于本地参考项目的功能分析，并采用严格适用条件及实机回读，不推断通用兼容性。
