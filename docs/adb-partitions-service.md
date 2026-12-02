# Root ADB / Recovery 原始分区只读枚举与备份

日期：2026-10-04。实现：`desktop/core/adb-partitions-service.mjs`。测试：`tests/core/adb-partitions.test.mjs`。

本模块提供 V032、V035、V037 的 Root ADB 只读基础、V115 的 Recovery Root 读取路径，以及 V039 的可选 Rawprogram 导出：枚举真实分区、核查来源、备份选定分区，按实际物理 GPT 地址生成 XML。不是设备磁盘的原子时间点快照，不提供分区写入/擦除、整物理盘备份/修复，也不重新挂载、冻结文件系统或改变权限。独立 GPT 读取/备份由 `AdbGptService` 提供。尚未连接手机做硬件验证；本次验证仅为模拟服务、二进制 fixture、真实本机子进程和 shell 语法检查。

## 来源验证

每次扫描均明确传 `adb -s <serial>`，执行 Root `id -u` 必须为 0。序列号不接受空白/换行/参数形态，不自动选第一台设备。必须取得可重验的启动 UUID 和设备硬件属性序列号，记录产品、系统 fingerprint、当前槽位。

`accessMode:'su'|'recovery'` 是明确闭集，默认 su 保持现有行为。su 路径执行固定 `su -c` 脚本；recovery 路径直接执行 `sh -c`，不得使用 su 或自动 fallback。Recovery 扫描前/后、原始流前/后都通过真实 `AdbService.listDevices()` 的 `{devices,conflict}` 结果，要求恰好一个相同 serial 且 `state==='recovery'`，再结合直接 Shell 的实际 Root UID 0；普通 device、sideload、缺失/重复/冲突发现结果均拒绝。没有根据 UI 标签、设备名称或猜测 `adb get-state` 输出判断 Recovery，也不会请求 `adb root` 或重启设备。

失败代码 `ADB_PARTITIONS_RECOVERY_REQUIRED` 表示 Recovery 状态未确认。访问方式进入 identity、快照、确认计划、备份 manifest/结果；执行中始终从已确认计划取得同一方式，不能通过参数切换。Recovery 消失或切回 Android 即停止。此证据不表示 Recovery 支持任何特定厂商刷写协议。

扫描结果必须同时具有明确的 `exitCode:0`、空 stderr 和完整协议。即使 stdout 恰好包含完整协议，非零或未知退出码仍返回 `ADB_PARTITIONS_SCAN_FAILED`，不创建快照/计划。

枚举范围为 `/dev/block/by-name`、`/dev/block/bootdevice/by-name` 以及 platform 下最多三层的 by-name 目录。它不是所有 Android 块设备的无条件全集；没有暴露 by-name 的分区不会被猜出。多个目录指向同一节点会合并别名；同一个分区名指向不同节点会拒绝枚举。

逐分区核查：

1. 解析 alias 的 `readlink -f`；实际目标必须是 `/dev/block/` 下的直接节点，且 `test -b` 通过，禁止任意普通文件、嵌套路径或目录外部。
2. 读取 `stat` 的 major:minor，经 `/sys/dev/block/<major>:<minor>` 解析真实 sysfs 路径；核对末级 kernel 节点名和 sysfs `dev`。
3. 同时读取 sysfs `size`（**固定 512 字节单位**）和 `blockdev --getsize64`，两个容量必须精确一致；`blockdev --getss` 的逻辑块必须为支持范围内的 2 的幂，并整除容量。
4. 一次读取 Root Shell 的 `/proc/self/mountinfo` 和 init 的 `/proc/1/mountinfo`，记录两者 mount namespace 标识，按第 3 列 major:minor 查挂载，不按 alias 猜。原 `mounted/mountPoints` 继续表示 Root Shell 直接挂载，关联及 init 挂载另见下文。

`mounted:false` 仅表示 Root Shell 命名空间没有直接挂载该节点。`activity:'observed-active'` 表示观察到关联块设备或挂载，`activity:'unknown'` 表示没有观察到，绝不代表空闲、安全可写或一致性快照。其它命名空间、裸块 I/O、用户空间持有 FD 等无法仅靠本模块排除。

## 版本化只读拓扑

线协议升级为 `LSADH_PARTITIONS_V2`，严格 NUL 分隔，头包含访问方式/Root UID/身份，N 记录包含两个 mount namespace 标识，P 保留分区几何，T 枚举全部 `/sys/class/block` 节点及其 holders/slaves/父分区关系，E 为完整结束。V1、未知版本、截断、不完整拓扑一律拒绝，不把缺少新字段当“没有挂载”。输出总长最多 2 MiB，最多 4096 个拓扑节点及 8192 条总记录，图最大深度 128。

每个拓扑节点关联 `/sys/dev/block/<major>:<minor>`、真实 sysfs 路径和 kernelName。holders/slaves 必须可读、链接落在匹配的 sysfs 节点；标准磁盘分区由 `partition` 属性确认，允许缺少 slaves 目录，因为内核为普通分区创建 holders，slaves 属于整盘结构（[Linux partition core](https://github.com/torvalds/linux/blob/v6.12/block/partitions/core.c)、[Linux genhd](https://github.com/torvalds/linux/blob/v6.12/block/genhd.c)）。除此之外不存在/拒绝访问均不当空列表处理。

解析器验证节点名与设备编号唯一、所有引用均存在、holders/slaves 双向对应、父节点路径、无循环，且 P 与 T 的路径/设备编号/挂载列表一致。相同命名空间 ID 返回不同挂载列表也拒绝。扫描期间发生关系变化导致这些约束不满足时，应重新扫描，不修补或猜测。

返回的 `topology` 是 `{complete:true,mountScopes:['root-shell-namespace','init-namespace'],namespaces:{...},nodes}`。nodes 每项固定字段：

```js
{
  kernelName, major, minor, deviceNumber, // decimal "8:1"
  sysfsPath, holders: ['dm-0'], slaves: [], parent: 'sda',
  children: [], mountPoints: [], initMountPoints: ['/data']
}
```

每个分区新增 `holders,slaves,relatedNodes,relatedMounts,topologyComplete:true,topologyHash`。relatedNodes 包含目标、递归 holders 和磁盘子分区；还包括祖先磁盘本身及其 holders，用于发现整盘占用，但不把无关兄弟分区挂载混入目标。relatedMounts 每项为 `{kernelName,major,minor,mountPoint,scope}`，保留两命名空间来源。读备份的前后核查比较访问模式与相关 topologyHash，关系或挂载变化即停止。

这些字段是供写服务判定的只读证据，不是可写授权。写服务若允许未挂载 dm 目标，仍需在完整 nodes 上检查 slave 闭包、共享 holder 和挂载，再在写前重验；不能只看 `mounted:false`。本模块不进行 unmount、remount、冻结、创建 dm 或其它写操作。

## API

```js
const service = new AdbPartitionsService({adb});
const snapshot = await service.scan({serial, signal, accessMode:'su'});
// 供内部写服务每次读取最新证据，不创建用户可复用的扫描缓存：
const fresh = await service.readSnapshot(serial, signal, {accessMode:'recovery'});
```

返回：

```js
{
  protocolVersion:2, scanId, snapshotHash, serial, scannedAt, expiresAt, accessMode,
  identity: {deviceSerial, bootSerial, bootId, productDevice, fingerprint, slotSuffix, accessMode, rootUid:0},
  accessEvidence, topology,
  partitions: [{
    id, name, aliases, blockPath, kernelName, deviceNumberHex,
    major, minor, sysfsPath, sectors, size, logicalBlockSize,
    mounted, mountPoints, mountScope: 'root-shell-namespace', activity,
    holders, slaves, relatedNodes, relatedMounts, topologyComplete:true, topologyHash
  }],
  warnings: [{code, message}] // 被跳过的别名记录有 alias/reason
}
```

UI 选择扫描结果中的 ID 后生成不可变备份计划：

```js
const plan = service.inspectBackup({
  serial, scanId: snapshot.scanId,
  accessMode: snapshot.accessMode, // 可省略；传值必须与扫描一致
  partitionIds: selectedPartitionIds,
  format: 'img', // 或 bin，仅改变产物扩展名，内容都是 raw bytes
  includeRawprogram: false, // 可选，严格 boolean；进入计划摘要，执行时不可修改
});
```

返回 `{planId, scanId, snapshotHash, sourceSnapshotHash, serial, accessMode, identity, accessEvidence, partitions, format, totalBytes, createdAt, expiresAt, consistency, notice, warnings}`，每个分区增加 `fileName`。**执行时回传的是计划的 `snapshotHash`，不是扫描的 hash**。客户端不能直接指定 block path、容量或任意分区对象。客户端修改返回对象不会改变服务保留的快照。重复 ID、未扫描 ID、Windows 文件名/大小写冲突都会拒绝。

```js
const result = await service.backup({
  serial,
  planId: plan.planId,
  snapshotHash: plan.snapshotHash,
  accessMode: plan.accessMode, // 可省略；执行仍固定使用计划的方式
  outputDirectory: absoluteLocalDirectory,
  signal,
  onProgress: ({phase, partition, index, count, bytes, totalBytes}) => {},
  timeoutMs: 12 * 60 * 60 * 1000, // 可省略；每分区 1 秒至 24 小时
});
```

只有全部选中分区成功后才返回 `{directory, accessMode, manifestPath, complete:true, results, source, consistency:'live-read-not-atomic', notice}`。执行前重新扫描核对整个计划的访问模式/设备身份/启动/系统/槽位、各节点路径/major:minor/容量/块大小/相关拓扑挂载状态。每个分区开始前和读完后再次核对；身份或任何所选分区改变即停止，不猜测重连关联。manifest 的 schemaVersion 升为 2。

实际原始流使用 `adb exec-out`、Root 只读打开块节点 FD 3，重新校验已打开 FD 的设备编号和容量，然后读取该 FD。没有手机端临时文件，不会耗尽 `/sdcard`，不执行 `dd of=...`、擦除、mount 或 chmod。主机端通过统一 `startCommand` 记录自己拥有的子进程；取消先终止该进程，1.5 秒后必要时强制结束，不杀全局 ADB server。

## 输出与失败语义

输出根目录必须已存在且可写。服务预检可用空间，创建全新的 `ADB_Partitions_<随机后缀>` 子目录；不重用或清空用户目录。每个文件先写 `.part`，以 raw binary 传输，不将数据变成 UTF-8 字符串；实际字节数不能少于或超过快照容量。

原始流关闭后，从本地文件重新计算尺寸和 SHA-256，检查文件标识/时间未改变，同步文件，然后再次核查设备。只有通过全部核查才以不覆盖硬链接发布 `.img/.bin`，删除本任务的 `.part` 链接。硬链接不受支持的目标文件系统会明确失败，不能降级成覆盖现有文件的操作。

硬链接发布成功即记录该项 `status:'completed', published:true, size, sha256`。若之后删除 `.part` 链接失败，完整输出仍然有效；该项保留 `retainedPartialFile` 和 `warnings` 中的 `ADB_PARTITIONS_PARTIAL_CLEANUP_FAILED`。全部分区均成功发布时整个作业仍为 `complete:true`，界面应显示清理警告。此时遗留 `.part` 与正式输出指向同一个已校验文件，不能把它误报为读取未完成。构造器 `removePartial` 仅用于模拟该文件系统失败的测试注入；生产保持默认的本地 unlink，不向 IPC 暴露该钩子。

目录含：

- `manifest.started.json`：开始时的完整来源/计划，状态 in-progress。
- `result-0001.json` 等：每个成功文件的尺寸、SHA-256、来源分区 ID；完成一项写一份。
- `manifest.json`：作业结束摘要，`state` 为 complete/failed/cancelled，只有 complete 才有 `complete:true`。
- 当前未完成数据保留为 `.part`；已完成的文件保留。服务不自动删除有用备份。

若进程崩溃，没有最终 manifest 时只能据 started/result 文件判断已完成项，不能把整个目录解释为完整备份。本模块尚未实现跨应用重启断点继续；重试会创建新目录。

失败会抛错误，附 `error.backup = {directory,manifestPath,complete:false,cancelled,results,consistency}`。取消的明确 `code` 为 **`ADB_PARTITIONS_CANCELLED`**，同时 `name:'AbortError'`；调用方必须标为“已取消”，不能当普通失败或成功。取消在创建任务目录之前发生时没有 `error.backup`。状态为 reading 的分区会变成 cancelled 或 incomplete，其后未执行项仍为 pending。最终 manifest 无法写出时 `manifestPath:null`，之前的 started/result 和文件保留，不假装记录完整。

`sha256Meaning:'local-output-integrity-only'` 只证明保存到 PC 的产物内容。活动分区可能在读取中发生变化，即使尺寸和文件哈希正确，也不能声称文件系统一致、可恢复、或可直接回刷其它设备。服务没有执行第二次远端全盘 hash 读、文件系统冻结或应用停机。

## 任务与生命周期集成

- 必须按同设备磁盘读任务接入 TaskCoordinator，与设备重启、文件/应用/模块写入、影响连接的 utilities 互斥。服务有自身同设备备份互斥；这不替代调用方将其它任务加入统一冲突集合。
- 快照/计划默认 5 分钟有效，构造器内部可配 1 ms–10 min；最多各保留 32 份，过期和最老记录会清理。计划开始即消耗，失败也需要重新检查/生成计划。
- `release({scanId,planId})` 释放闲置上下文；释放 scan 同时释放关联计划。
- `await dispose()` 清理计划并取消/等待本服务活动备份；已结束的产物保留。之后该实例不接受新的扫描/计划/任务。
- UI 需显示明确来源、分区/总大小、mounted 的实际语义、IMG/BIN 不影响内容、完整性限制。不要把只读 Root 备份宣传为可写/可擦的分区工具。
- 单分区最大 16 TiB；所有容量先按大整数验证，选中总量不得超 `Number.MAX_SAFE_INTEGER`；最多 1024 个选中分区。磁盘空间检查只反映开始时，后续磁盘满仍是正常失败状态。
- 运行依赖 Android `getprop`、`readlink`、`stat`、`blockdev`、`awk`、`cat` 和完整可读 sysfs/Root Shell + init mountinfo；su 模式还需要 su，Recovery 需要实际 Root adbd。必要来源不支持/权限拒绝/输出不完整时关闭操作，不退回猜测容量或路径。
- 导出的 `requireAdbPartitionAccess(adb,serial,{accessMode,signal})` 只核查访问模式与 Recovery 发现证据；实际 Root UID 必须由扫描/读流/其它服务自身固定远端脚本核验。不要只调用此 helper 就宣称获得 Root。

## 验证边界

测试覆盖真实二进制输出 NUL/全字节值、本机子进程短读/超长/标准错误/超时/取消、子进程跟踪清理、Root 拒绝、非法链接目标、sysfs/容量/块大小/mountinfo、身份和挂载变化、备份前/后重验、输出 hash/manifest、部分成功取消、快照过期/释放/单次消费/缓存上限、16 TiB 单分区与总容量安全整数上限、文件名冲突。生成的两种 Android shell 脚本也通过本机 Git Bash 的 `bash -n` 语法检查。

V2 增量测试覆盖 Recovery 真正 state/唯一 serial/Root UID/前后状态变化、同方式备份/原始流、访问方式伪造拒绝、V1拒绝、递归 dm holders、init-only 挂载、整盘和子分区关联、无关兄弟隔离、缺失引用/单向关系/循环/重复设备/挂载冲突拒绝，以及拓扑变化阻断。

这些证据没有证明任意 Android Root 管理器、ADB exec-out 版本、设备节点/SELinux、Recovery 或厂商系统的真实兼容性。尚未进行手机 Root 授权、设备数据读取或备份，更没有设备写入操作。V035/V037 的完整真机验收和断点继续仍需后续工作；GPT 服务和 Rawprogram 的本机验证同样不能替代真机验证。

## V037 参考语义校准

参考 `MainWindow.xaml.cs:12323 BackupBasebandButton_Click` 的界面称为“备份字库”，实际从当前分区表取所有名称、跳过 `userdata`，逐项回读为 IMG/BIN，并收集真正成功的文件。它没有创建整物理盘镜像，也不是基于名称可推断的“仅基带”操作。因此 V037 的对应能力是批量选择并回读这些分区，不应把额外的整盘/分卷能力记成参考必需功能。

参考 `MainWindow.FastbootGpt.cs:247 TryGenerateRawProgramXmlAsync` / `:351 GenerateRawProgramXmlFiles` 在启用选项后读取 GPT、为相关 LUN 保存主备 GPT 原始范围，并生成 Rawprogram XML。参考按分区名称唯一匹配；本实现进一步使用真实 dev_t、父盘和几何证据，不能通过名称推断 LUN 或偏移。镜像保留实际备份文件名，不为生成 XML 强行改名。

## V039 Rawprogram 导出

主进程创建 `new AdbPartitionsService({adb,getGptService:async()=>gptService})`。工厂只在计划明确 `includeRawprogram:true` 时使用，避免 GPT 服务和分区服务的注册依赖循环。renderer 只选择这个布尔选项，不提供 GPT 映射、LUN、偏移、文件名或字节。计划生成仍为同步方法；实际 GPT I/O 是备份任务的一部分，受同一设备锁与取消信号管理。

备份前从注入的真实 `AdbGptService.scan()` 获得公开快照，再调用进程内 `resolveSnapshot()` 取得经服务保留的原始 GPT 字节。完成所有镜像后，重新核对每个已发布文件的普通文件身份、精确尺寸与 SHA-256，再重新执行 GPT scan/resolve 及分区核查。前后比较稳定 snapshotHash 和独立的身份/磁盘/GPT/节点/产物 SHA 证据摘要；不依赖已经过期的旧 token，因此小时级大分区备份不会因 GPT 扫描的 5 分钟有效期而失去收尾核验。

纯 helper `desktop/core/rawprogram-export.mjs` 将主/备字节重新交给严格 GPT 解析器，验证保护 MBR、Header 与数组 CRC、主备一致性、GUID 与范围；核对字节 SHA 和具体读取范围，不仅相信 `crcVerified:true`。每条分区映射同时要求：

- 实际 major/minor 唯一对应一个物理父盘子节点，块路径、kernel 名和 sysfs 路径一致。
- 真实父盘 major/minor、partitionNumber 与 GPT index 相符。
- 内核 startBytes、镜像大小、逻辑扇区大小与 GPT firstLba/lastLba/sectorCount 精确一致。
- 父盘 `status:'verified'`、`canGenerateRawprogram:true`，有唯一实际 SCSI `H:C:T:L` 来源，并且没有重复 LUN。

动态 dm、未知 eMMC LUN、重复 LUN、未映射节点或几何不符都列为 `excluded`。不从 `sda` 字母、镜像名或 GPT label 推断物理地址。整个所选镜像集合必须已完成；途中失败或取消不生成“部分成功的刷写 XML”。

`result.rawprogram`（失败时也在 `error.backup.rawprogram`）结构：

```js
{
  requested: true,
  status: 'generated',
  files: [{fileName, path, kind, size, sha256, /* 适用时有 lun/sectorSize/startLba/sectorCount */}],
  mappings: [{partitionId, fileName, major, minor, parentMajor, parentMinor, lun, startLba, lastLba, sectorCount, size, sha256, ...}],
  excluded: [{partitionId, name, fileName, code, reason}],
  provenance: {/* 来源身份、GPT、映射、文件校验值及活动读取限制 */},
  evidence: {preflightScanId, finalScanId, snapshotHash, stableEvidenceHash},
  // 不可用时有 code/reason；发布失败时可有 retainedXml。
}
```

| status | 含义 |
| --- | --- |
| `not-requested` | 计划未启用，不读取 GPT。 |
| `generated` | 所选镜像全部完成且全部有可信物理地址，XML 已发布。 |
| `partial` | 所选镜像**全部完成**，仅其中部分有可信映射；XML 只包含这些已完成镜像和相关主备 GPT，excluded 明列其余项目。不是“部分镜像备份成功”。 |
| `not-applicable` | 镜像完整，但没有任何可生成 XML 的映射；不输出 XML 或 GPT 依赖文件。 |
| `unavailable` | GPT 读取/前后复核、导出校验、输出冲突失败，或备份未全部完成；不能宣称 Rawprogram 已生成。 |

`complete` 继续只表示所选镜像备份完整。请求了 Rawprogram 而结果不是 `generated` 时，调用方应把整体任务呈现为部分完成，并单独展示镜像完整状态与导出原因；不要将 `complete:true` 自动等同于 XML 成功。

成功映射的同目录产物为 `gpt_main<LUN>.bin`、`gpt_backup<LUN>.bin`、`rawprogram<LUN>.xml`、`rawprogram-provenance.json`、`SHA256SUMS.rawprogram.txt`。files.kind 分别为 `gpt-primary`、`gpt-backup`、`rawprogram`、`provenance`、`checksums`。XML 文件名来自真正 `completed,published:true` 的镜像记录，GPT 文件由已读原始范围产生；其 start_sector 和扇区数也来自实际 Header。校验列表包含引用的镜像、主备 GPT、XML 与来源清单（不包含自身 hash）。

先独占新建全部依赖文件并回读校验，再发布完整 XML；每个 XML 先写临时文件、校验后以不覆盖硬链接发布。任何已有文件冲突都会保留旧文件并标 unavailable。多 XML 途中失败时，仅尝试删除本次已发布且路径身份仍一致的 XML，不能删除既有冲突文件；无法清理的名称放在 retainedXml，依赖产物可保留以供诊断。成功写出的依赖记录可以出现在 unavailable.files 中，但这不代表 XML 集合成功。来源清单和最终备份 manifest 保留映射与排除原因。

2026-10-04：分区测试 38 项、真实 GPT 服务/格式测试 23 项联合通过，共 61 项。覆盖 512/4096 扇区、真实主备二进制 CRC、标签与 by-name 不同仍按 dev_t 正确关联、XML 转义、真实成功文件名、未知/重复 LUN、dm 与几何排除、部分映射、输入伪造、字节损坏、长时间备份、前后 GPT 变化、产物冲突、备份失败/取消不生成 XML，以及真实 GPT 服务的 NUL 协议/私有字节/双次扫描接口。全部设备响应和原始范围读取均为模拟；没有进行手机读取或 Firehose 写入。生成 XML 不证明另一工具/设备会接受它，也不提供写入授权。

同日运行 `node scripts/smoke-adb-gpt-ipc.mjs`，真实 Electron 44.0.0 / Node 24.18.1 主进程加载生产 ServiceRegistry 与 101 个实际 IPC 注册器，12 组检查全部通过。覆盖风险门控、主备 GPT 原字节、Rawprogram 完整/部分映射/CRC 失败/未知 LUN、备份中途失败、tasks:cancel、publicError.backup 保留 rawprogram 与已完成结果、GPT 保存后身份变化、设备/模式/hash 绑定、释放/过期及 Recovery 状态。136 次 ADB 响应、71 次 GPT 范围读取和 13 次原始分区传输全部为模拟，实际工具请求为 0；任务、controller、inflight 最终均为 0，独立临时 profile 已按路径及 inode 检查后清理。

报告位于 `external/validation/adb-gpt-ipc-2026-10-04T14-17-31-090Z-0eab8171.json`（同名 `.log`）。这是注册回调 capture facade 的 Electron 主进程冒烟，**不是 renderer/preload 跨进程 E2E**，没有窗口、设备或驱动操作；风险确认仅为该一次性隔离 profile 的测试数据。

主项目已在 `src/production/AdbPartitions.jsx`、`desktop/ipc.mjs`、`desktop/preload.cjs` 和 `ServiceRegistry` 接入扫描、计划、备份、释放。失败清单字段经过 IPC 保留，设备任务互斥和取消接入任务栏；界面显示全部已选分区、尺寸及部分完成结果。当前只完成浏览器空状态/入口与服务/契约测试，尚未验证真实手机与 renderer/preload 全链路。
