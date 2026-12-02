# Root / Recovery 原始分区写入与零填充

2026-10-04，Violet 功能索引 V036 / V116。实现位于 `desktop/core/adb-partition-write-service.mjs`；设备扫描继续使用 `AdbPartitionsService` 的 V2 协议。该文档描述后端支持范围，不表示已完成任何机型的真实刷写认证。

参考 Violet `MainWindow.xaml.cs` 的 `WriteSelectedPartitionButton_Click`、Root 写入和 Root 擦除操作，仅对照功能行为，未复制实现。参考工具将镜像推到 `/tmp` 或下载目录后直接运行 `dd`，其一处擦除仅写入 4 MiB。本服务将擦除定义为 **整个目标分区零填充并读回核验**，不是格式化、discard 或安全擦除。

## API

```js
const service = new AdbPartitionWriteService({adb, partitions});
const inspection = await service.inspect({
  serial: 'SELECTED-ADB-SERIAL',
  accessMode: 'su', // 或 recovery；必须明确，不自动回退
  items: [
    {partitionId: 'V2扫描返回的24位ID', action: 'write', imagePath: '绝对路径'},
    {partitionId: '另一个分区ID', action: 'erase'},
  ],
  unprotectedPartitionIds: [],
  signal,
  onProgress,
});
await service.execute({
  serial: inspection.serial,
  accessMode: inspection.accessMode,
  inspectionId: inspection.inspectionId,
  inspectionHash: inspection.inspectionHash,
  confirmed: true,
  signal,
  onProgress,
});
service.release({inspectionId: inspection.inspectionId});
await service.dispose();
```

`inspect` 也接受单项顶层 `partitionId / action / imagePath`，且缺省 `action` 为 `write`。多项计划的每一项都须显式给出 `action`。相同分区不可重复，不接受擦除项附带镜像。上限 128 项；共用实际底层块节点的两个目标不能出现在同一计划中。两个独立物理分区可以共用父磁盘。

预检结果主要字段：

```js
{
  inspectionId, inspectionHash, serial, accessMode, identity,
  items: [{
    id, action, partition, // partition 是本次重新扫描的完整实际节点
    image: {path, fileSize, sha256}, // erase 没有 image
    bytes, protected, protectionReasons,
    topology, mountNamespaces,
  }],
  swapEvidence: {complete: true, entries: []},
  diagnostics, canExecute, createdAt, expiresAt,
  verification: 'fsync-and-sha256-readback',
  eraseMeaning: 'zero-fill-entire-partition-not-format-or-secure-erase',
}
```

保护项产生 `canExecute:false` 及逐项诊断；只有明确传入该分区 ID 解除保护后重新预检，才能获得可执行计划。未知身份、活动分区、无完整拓扑、错误源文件等直接拒绝预检。返回对象全部是副本。默认令牌有效期 5 分钟，仅保留最多 64 个预检；被实际接受的执行请求先消费令牌，再开始任何远程暂存。错误序列号、摘要或确认不会消费有效令牌。相同设备同时最多运行一个写入计划；IPC 任务协调器另外负责与其它 ADB 任务互斥。

构造参数可注入 `runner / now / ttlMs`。真实默认 runner 使用应用的子进程登记与 argv 启动 ADB，未使用 shell 启动选项，写入期间没有超时杀进程或 AbortSignal 处理。仅测试使用假 ADB/假写入 runner。不能将服务暴露为任意远端命令执行入口。

## 每层门禁

- 固定选定 serial、`accessMode`、两个设备 serial、boot ID、产品、系统 fingerprint、槽位与 Root UID。Root 使用 `su`；Recovery 要求 ADB 发现唯一对应 serial 且状态为 `recovery`，并由直接 adbd shell 验证 UID 0，不能回退到 `su`。
- 固定实际 `/dev/block/<kernel>`、major:minor、sysfs 路径、容量、512 字节扇区数与逻辑块大小；拒绝只凭 by-name 名称写入。
- 仅接受 V2 完整全局块拓扑及 Root shell / init 两个挂载命名空间。目标不能有 holder 或挂载。dm 目标允许存在 slaves，但每个底层节点只能被本目标依赖闭包使用、不能挂载或被外部 holder 共享；祖先整盘也不得挂载或被 holder 使用。具有子分区的整盘不能作为写入目标。
- 每次 `inspect` 与 `fresh` 都执行另一个固定只读程序，完整读取并严格解析 `/proc/swaps`，关联全图中的真实块 dev_t。目标、底层闭包或祖先磁盘作为 swap 时拒绝。未关联的块 swap、截断/错误输出、无读取权限或 swapfile 均拒绝；与目标无关且已明确关联的 zram swap 可以存在。swapfile 后端解析尚未支持，不能把它视为无活动。
- 镜像须是普通文件，SHA-256 覆盖全部源字节；容量不能超过实际目标。raw 按源长度检查，Android Sparse 先按目标容量检查文件头，再严格验证 RAW/FILL/DONT_CARE/CRC32、完整展开 CRC 与 SHA-256。执行前在本机 owned 临时目录展开为 raw、完整读回复核后才推送；DONT_CARE 明确填零。保留原源摘要与展开摘要，绝不将 Sparse 容器直接 `dd` 到设备；常见外层压缩文件仍拒绝。见 `docs/sparse-image-service.md`。
- 本次生成随机目录（Root 为 `/data/local/tmp/lsadh-partition-write-<UUID>`；Recovery 为 `/tmp/lsadh-partition-write-<UUID>`），固定 marker 与目录 dev/inode 证明所有权。源镜像只读；暂存推送前后与最终发送前重新计算本地 hash，设备上对打开的源 fd 验证 size 与 hash。
- 设备固定程序验证 Root 与全部身份、暂存所有权、挂载命名空间、依赖拓扑及 swap。打开目标 fd 后再次核对块类型、dev_t、容量、逻辑块大小、只读标志及 sysfs 扇区数；重新查拓扑与 swap 后才开始 `dd`。
- 固定程序先在 owned 暂存文件中验证实际工具支持 `iflag=count_bytes`、`conv=notrunc,fsync` 及 SHA-256。仅写真实镜像长度；未覆盖的分区尾部保持原值。擦除使用完整容量的 `/dev/zero` 数据。完成后对相同 fd 的同等长度范围读回 SHA-256，并再次核对身份、拓扑、swap 与容量。

`dd` 参数语义对照 [AOSP Toybox dd 源码](https://android.googlesource.com/platform/external/toybox/+/90937f6e7e180bc1c54e6e7e9e287f1fada9c203/toys/posix/dd.c)：`count_bytes` 将数量限制解释为字节，`notrunc` 禁止截断，`fsync` 刷新输出。设备工具能力仍由实际暂存探针验证；文档或主机工具版本不能代替设备上的支持证据。

## 取消、失败与清理

执行返回 `inspectionId / inspectionHash / serial / accessMode / status / cancelled / completed / total / results / cleanup`。失败抛出固定 `ADB_PARTITION_WRITE_*` 错误并附 `error.writeResult`，保留同样的计划归属与全部逐项结果。结果 `status` 的含义：

| 状态 | 含义 |
| --- | --- |
| `success` | 收到完整开始、完成和相符的读回 SHA-256 证据，且子进程正常结束 |
| `failed` | 设备固定程序明确在写入前拒绝操作 |
| `uncertain` | 写命令已发送，但没有完整成功证据；可能已经写入部分或全部数据 |
| `skipped` | 未发送该项的设备写命令 |

`commandSent / writeStarted / verified` 区分发命令、收到开始证据与完成校验。传输失联且无法判断是否开始时 `writeStarted:null`，不能解释成“没有写过”。任何失败立即停止后项。

取消只能在步骤边界生效。取消当前写入时报告 `waiting-for-current-step` 并等待它自然结束及读回校验，随后停止下一项。最后一项已成功后才到达的取消不会抹去成功。`writing / zeroing` 事件包含 `plannedBytes` 而非已写字节，不能用于虚构百分比；`step-complete` 才更新 `completed / total`。

清理不使用递归删除，只移除本计划固定文件及 marker 后 `rmdir`。清理前重新扫描并核对原设备全部身份与 owned 目录证据；更换设备、掉线或失去完整所有权时返回 `cleanup.status:'deferred'` 与目录，不能在其它设备上盲目清理。创建暂存目录后未收到完整所有权回执时同样保留“可能残留”的说明。`dispose()` 等待正在进行的操作自然结束，不杀写入进程。

Sparse 的本机临时目录独立记录在 `hostCleanup:{status:'not-created'|'cleaned'|'deferred',directory?,reason?}`，不混入设备 `cleanup`。只有本次目录范围、canonical path、dev/inode 与随机 marker 全部匹配才删除 owned 主机目录；其 raw 文件在设备写命令自然结束前保留。`image.sha256/fileSize` 始终指原来源；`image.expandedSha256/expandedSize` 与 `item.bytes` 说明实际写入 raw 的内容和长度。

## 验证与限制

执行 `node --test tests/core/adb-partition-write.test.mjs`：20 项通过，包括真实 V2 协议解析、Root/Recovery 访问、保护/容量/源hash、dm依赖、双命名空间、swap、单次令牌、部分失败、连接中断、不完整退出码、取消边界与清理身份。默认写 runner 通过实际本机 Node 子进程验证 argv 和退出码，未执行任何设备工具。

Root 写、Recovery 擦除和 swap 查询三个固定程序通过 Git Bash `-n` 语法检查，仅解析未执行。单元测试的远端输出是注入的固定证据；这不能替代真实 Android shell/toolbox/toybox 的兼容性、硬件写入和断电验证。

`scripts/smoke-adb-partition-write-ipc.mjs` 另检查真实 Electron 主进程、生产注册回调、ServiceRegistry、扫描解析和写入服务的连接。所有设备 I/O 由假 runner 提供且禁止真实工具查找，报告保存在 Git 排除的 `external/validation`。它通过捕获注册回调调用 IPC，不能描述成 renderer/preload 跨进程端到端验证。

本次扫描与写入组合单测 **43/43** 通过。真实 Electron 冒烟 **11 组** 通过，包括风险门、设备/访问方式/摘要绑定、单次确认、并发排他、部分不确定结果跨 IPC、等待当前写入的取消、活动写入时拒绝关机、swap 活动/未知证据、Recovery 零填充及任务清理。记录为 `external/validation/adb-partition-write-ipc-2026-10-04T13-45-01-406Z-6ed1694f.json`；其中所有设备操作均模拟。

后续 Sparse 增量已加入 5 项 writer 回归（writer 共 25 项）及独立 Sparse 服务测试。上方 20/43 与 11 组 Electron 记录保留原轮次事实。

当前未证明的情况包括：swapfile 后端解析、其它未扫描挂载命名空间、第三方进程同时直接写块设备、dm 映射在检查间隔内被外部修改、设备控制器断电持久性。检查不是内核独占锁或文件系统一致性快照；不会强行卸载、停止外部进程、改只读标志或宣称已通过真机认证。读回 hash 证明所读范围与所写数据一致，不能证明固件适配、签名可信或设备一定可启动。
