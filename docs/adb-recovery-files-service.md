# Recovery ZIP 传输服务（V116）

`desktop/core/adb-recovery-files-service.mjs` 只把用户选定的本地 ZIP 传入指定 Recovery 设备的 `/sdcard`。不执行 ZIP 安装、ADB sideload、刷写、重启、`adb root`、`su` 或挂载操作，也不判断安装包的签名、完整内容或机型兼容性。

## API

```js
const recoveryFiles = new AdbRecoveryFilesService({adb, files});
const result = await recoveryFiles.push({
  serial: '明确选择的目标',
  files: ['C:\\packages\\update.zip'],
  signal,
  onProgress: ({completed, total}) => {},
});
```

`adb` 是生产 `AdbService`；`files` 是同一 ADB 实例的 `AdbFilesService`。构造器仅检查接口，不启动工具或访问设备。调用方不传目录、重名策略、访问模式或任意命令；服务固定 `directory:'/sdcard'`、`decision:'rename'`、`accessMode:'recovery'`。同一实例拒绝同 serial 的并发传输；全局跨服务的设备锁由调用方负责。

返回结构保留文件服务的 `results` 和 `cancelled`，并补充：

```js
{
  serial,
  accessMode: 'recovery',
  directory: '/sdcard',
  operation: 'transfer-only',
  installed: false,
  identity: {serial, accessMode, deviceSerial, bootSerial, bootId, productDevice, fingerprint},
  results: [{source, path, status: 'success', bytes}],
  cancelled: false,
  stopped: {code, message}, // 仅提前停止时存在
  notice: '仅将 ZIP 传入 Recovery 的 /sdcard；未安装、刷写或验证 ZIP 的设备兼容性。',
}
```

成功行使用 `status:'success'`。未完成行使用 `failed` 或 `cancelled`；提前停止后尚未开始的文件使用 `skipped`、`code:'ADB_RECOVERY_FILES_NOT_STARTED'`。首次身份检查或本地输入验证失败时抛错；传输过程中的失败保留已完成行并返回 `stopped`。取消返回 `cancelled:true`，`stopped.code` 为 `ADB_RECOVERY_FILES_CANCELLED`。预先取消时没有设备调用且 `results` 为空。

发布命令完成后，如果随后的身份/源文件复核失败，服务保留 `path`、`bytes`、`transferCompleted:true`，将该行标为 `failed`/`cancelled` 并标明 `identityVerified:false`，不会把它说成正常完成，也不会删除已发布文件。失败清理受阻时记录 `temporaryPath` 和 `cleanupWarning`，供人工识别可能遗留的临时文件。

## 检查与停止规则

- serial 必须是明确的非选项字符串，长度 1–128，只允许约定的 ADB serial 字符。所有 ADB 命令包含 `-s serial`。
- 在任何 ADB 访问前验证整个本地选择：1–1000 个绝对路径、大小可安全表示的普通文件、`.zip` 扩展名（大小写均可）、可识别 ZIP 起始标记。拒绝文件符号链接和空/截断标记；不解压、不执行 ZIP 内容。起始标记检查不等于完整 ZIP 校验。
- 保存本地真实路径、设备/文件编号、尺寸和修改/变更时间，在每个设备操作前后复核，发现源文件变化就停止。该元数据检查不是文件内容的密码学证明。
- 每次身份读取都先后调用实际 `adb.listDevices()`，要求无 ADB conflict，且只有一个完全匹配 serial 的记录、`state==='recovery'`。`device`、`sideload`、`offline`、缺失或重复记录都拒绝；不会回退普通 Android。
- 固定只读脚本读取 `/proc/sys/kernel/random/boot_id`、`ro.serialno`、`ro.boot.serialno`、`ro.product.device`、`ro.build.fingerprint`。响应采用 `LSADH_RECOVERY_FILES_V1` NUL 帧，要求完整结束、有效 UUID、至少一个硬件序列号和非空产品标识；显式要求命令 `exitCode===0`。Recovery 不需要为本功能获得 root，但必须允许读取这些证据及访问 `/sdcard`。
- 初始身份固定后，每个 ZIP 前后以及内部 list、push、publish、cleanup 操作前后都复核同一身份。任何身份读取失败、设备状态变化或身份字段变化使本次任务永久停止；此后连临时文件清理也不再发送。不会因稍后设备重新出现而恢复。
- 每次调用现有文件服务只传一个 ZIP。它先列目录决定改名，如 `update (1).zip`，传至随机 `.androiddevicehelper-<uuid>.part`，复核远端尺寸后发布。发布使用 `mv -T -n` 并检查临时源确已消失；不支持这些参数或目标出现冲突时失败，不退回覆盖命令。路径继续沿用 `/sdcard` 的真实路径边界检查。
- 取消会停止后续命令。为避免向未经再次核实的设备发清理命令，取消时可能保留 `.part`。已经成功发布并复核的文件仍保留成功记录。

## 共享文件服务内部 hooks

`AdbFilesService.push` 新增可选 `beforeDeviceOperation(context)` / `afterDeviceOperation(context)`，context 包含 `stage`（`list`、`push`、`publish`、`cleanup`）、`serial`、`source`、`directory`、`temporaryPath`，适用时还含 `path`、`bytes`。两个 hook 默认不启用；检查器必须是函数。命令失败时不调用其 after hook，失败清理仍必须通过自己的 before hook。发布后的 hook 失败保留已发布产物信息。

这些是主进程内部函数，不是 renderer/IPC 可配置字段；Recovery 服务自行提供封闭的身份检查器。普通文件管理保留既有调用方式。公共 push 的不覆盖发布也改成 `mv -T -n`，覆盖策略只有原本明确确认的 replace 才用 `-f`。

## 验证与边界

2026-10-04：`node --test tests/core/adb-recovery-files.test.mjs tests/core/adb-files.test.mjs` 共 26 项通过（Recovery 新增 16 项、既有文件服务 10 项）。新测试使用实际 `AdbFilesService`，仅替换 ADB 命令执行器及发现结果，覆盖正常改名、输入/身份帧拒绝、错误退出码、普通 Android/重复设备拒绝、同一 ADB 实例约束、逐阶段 hooks、传输中/发布前/发布后身份变化、保留先前结果、目的地并发冲突、取消、源文件变化、清理门控及实例内并发。固定身份脚本另经 Git Bash `-n` 解析通过，未执行设备脚本。

没有连接或操作真实手机，没有验证某款 Recovery 的命令可用性、共享存储挂载状态、存储空间、长时间 USB 传输或大文件上限。`/sdcard` 未挂载、加密不可访问、缺少 `readlink/stat/mv` 或命令不支持所需参数时会失败；服务不会尝试挂载或解密。文件传输超时沿用共享服务的每文件 1 小时，完成校验沿用远端尺寸检查，没有新增远端 SHA-256。设备发现单次最多 15 秒，取消需等在途发现返回。

ADB serial、Recovery 属性和 boot UUID 是读取到的关联证据，不是硬件密码学认证。身份检查与独立 ADB 命令之间存在协议层时间间隔，不能证明每个 USB 字节始终来自同一硬件；发现不一致时会停止，且不会在身份不明后清理或继续。测试结果不构成硬件兼容性或 ZIP 安装成功的证明。
