# Fastboot 批量计划服务

日期：2026-10-04。实现：`desktop/core/fastboot-plan-service.mjs` 与 `fastboot-script-parser.mjs`，以及 Rawprogram、目录来源和脚本导出 helper。对应参考能力 V023/V036/V041/V042 的 BAT 导入、手工多镜像、选择保护及有顺序的刷写/后处理，并扩展 V040/V113/V114 的 Rawprogram、普通镜像目录、OTA 解包目录和离线脚本生成。

本服务解析 BAT 为结构化数据，绝不执行 BAT、`cmd.exe`、管道、环境展开或来源目录里的可执行文件。参考证据为 VioletToolBox `MainWindow.xaml.cs:19005–19836` 的导入、选择、脚本顺序及后处理流程。参考实现会略过未识别行并允许失败后继续部分操作；这里未识别的命令/条件阻断整个计划，任何步骤失败都停止余下操作。

## 生命周期与 API

```js
const service = new FastbootPlanService({
  getFastbootService: () => registry.fastboot(),
  // 可选测试注入；生产默认懒加载 FastbootFormatService。
  createFormatService: options => new FastbootFormatService(options),
});
```

也可传 `fastbootService` 实例；`runner(executable, argv, options)` 仅用于计划的写命令，便于模拟测试。设备读取通过实际 FastbootService。惰性工厂直到 `inspect` 或离线 `exportScript` 才解析工具，所以缺失 Fastboot 工具时仍能离线准备、修改选择和阅读诊断。导出只取得本地工具路径，不连接或查询设备。

跨模式等待默认 `transitionTimeoutMs:120000`、`pollIntervalMs:500`。可注入 `now` 与 `sleep(milliseconds, signal)` 做确定性模拟；这些参数是服务端构造参数，执行请求不能延长授权窗口或修改目标。等待原设备时每次只读调用不超过剩余期限和 3 秒，写命令本身没有强杀计时器。

### 离线准备

```js
const plan = await service.prepare({
  scriptPath: absoluteBatPath,
  // 默认根目录为 BAT 所在目录，也可明确选择包含 BAT 的固件根目录。
  rootDirectory: firmwareDirectory,
  selection: {
    // 省略 stepIds：默认选允许的步骤；显式 []：全部不选。
    stepIds: ['line-14', 'line-15'],
    includeDataWipe: false,
    includeRelock: false,
    unprotectedPartitions: [],
    acknowledgedExclusions: [],
  },
  signal,
  onProgress,
});
```

手工来源使用 `rootDirectory`、`expectedProduct` 和 `steps`，不能同时传 `scriptPath`。可选 `maximumAnti` 来自已核实的固件资料，不能填写从当前设备推测出的版本。

```js
const plan = await service.prepare({
  rootDirectory: firmwareDirectory,
  expectedProduct: 'example_device',
  maximumAnti: 4,
  steps: [
    {id: 'boot-a', action: 'flash', partition: 'boot_a', imagePath: bootImage},
    {id: 'boot-b', action: 'flash', partition: 'boot_b', imagePath: bootImage},
    {id: 'slot-a', action: 'set-active', slot: 'a'},
    {id: 'reboot', action: 'reboot', target: 'system'},
  ],
});
```

手工步骤的闭合集合：

| action | 参数 |
|---|---|
| `flash` | `partition`, `imagePath` |
| `erase` | `partition` |
| `format` | `partition`；类型、容量与生成参数只读设备实际报告 |
| `set-active` | `slot: 'a'|'b'` |
| `reboot` | `target: 'system'|'bootloader'|'fastbootd'|'recovery'` |
| `oem` | `operation: 'lock'|'unlock'|'cdms'` |
| `flashing` | `operation: 'lock'|'unlock'|'lock_critical'|'unlock_critical'` |

返回 `{planId,planHash,createdAt,rootDirectory,source,sourceKind,sourceFiles,directorySnapshot,directoryOptions,excluded,steps,phases,hasTransitions,slotGroups,requiresDualSlots,wipeGroups,checks,diagnostics,canInspect}`。`sourceKind` 是 `bat|manual|rawprogram|images|ota`。每个步骤保留顺序、重复操作、ID、`provenance` 和 BAT 行号；不会按分区去重。镜像数据为 `image:{path,fileSize,expandedSize,format,sha256,identity}`，Sparse 另含 `expandedSha256/checksums/dontCare`，Rawprogram 输入另算实际 `md5` 供声明校验。`identity` 是用于变化检测的文件元数据，不是设备兼容性证明。

`sourceFiles` 统一绑定 BAT、XML、anti 文本和可用的 Payload 提取报告，字段是 `{path,fileSize,sha256,identity,kind?}`。来源、目录成员快照、全部步骤来源证据和排除确认都纳入 plan hash，不能在检查或执行参数里覆盖。每次衍生先复核身份/成员清单；检查、阶段开始和每个步骤前重新核对来源 SHA-256。新增、删除或重命名顶层目录成员，包括未参与刷写的普通文件，也使目录计划失效。

### Rawprogram 与镜像目录

```js
await service.prepare({rawprogramPaths: [xml1, xml2], rootDirectory, expectedProduct});
await service.prepare({imageDirectory, sourceKind: 'images', expectedProduct});
await service.prepare({imageDirectory, sourceKind: 'ota', expectedProduct});
await service.prepare({
  imageDirectory, sourceKind: 'ota', expectedProduct,
  directoryOptions: {dualSlotPartitions: ['boot', 'modem_ab'], autoReboot: true},
});
```

`scriptPath/steps/rawprogramPaths/imageDirectory` 必须且只能出现一种；目录以自身作为固件根目录。Rawprogram 只转换具有唯一 label 的完整命名分区镜像；不把 LUN、LBA、patch 或擦除指令变成 Fastboot 物理写入。保留 `provenance:{sourcePath,sourceLine,row,lun,startSector,numPartitionSectors,sectorSize,fileSectorOffset,declaredBytes,sparse,declaredHashes,originalAttributes}`。实际 raw 字节数或 Sparse 展开大小必须等于声明范围，sparse 标记与实际格式一致，声明的 SHA-256/MD5 必须符合真实文件。物理范围是来源证据，不是设备 GPT 映射或刷写授权；目标仍由 Fastboot 命名分区事实检查。

Sparse 一律复用 `inspectSparseImage` 的完整 chunk、累计 CRC32 和 Header checksum 检查，不再保留另一个只校验长度的算法。压缩文件须先解压。没有 checksum 的来源不会凭空生成来源真实性结论。

排除项为 `{id,code,message,sourcePath,partition?,severity,acknowledgeable,acknowledged}`。中性的 GPT 物理条目为 info 且不可承认；其余可明确定位的缺文件、分片、冲突或无法映射条目默认 error。只有 `selection.acknowledgedExclusions` 逐项包含允许承认的 ID，关联 `diagnostics.excludedId` 才降为 warning；来源本身仍完整绑定，并展示这不是完整执行原包。DTD/坏 XML/来源逃逸/不安全链接等结构或完整性问题不能通过确认降级。所有被排除条目均保留可审阅原因。

普通 `images` 目录按稳定顺序生成 flash 步骤，由实际设备模式预检；不会猜机型。`ota` 目录按参考流程先 `super/modem`（含明确双槽目标）的 bootloader 阶段，再进入 fastbootd 处理其余镜像。这些步骤携带来源明确的 `requiredMode`，取消所需模式切换会在离线准备时报错；即使全部取消后阶段镜像，也不会把剩余步骤移到未经核实的模式。进入每个阶段后仍先查询该阶段全部真实分区事实。逻辑分区只能 fastbootd；OTA 明确在 fastbootd 处理的物理分区也须该模式真实查询容量和属性成功，不能用未知值放行。

`directoryOptions` 仅用于新建目录计划，默认 `{dualSlotPartitions:[],autoReboot:false}`。双槽列表按原镜像文件基名选择，如 `boot.img` 填 `boot`、`modem_ab.img` 填 `modem_ab`；选中的同一镜像明确展开为 `<base>_a`、`<base>_b` 两步，绝不把 `_ab` 当成真实分区，也不改活动槽。未选择双槽的普通基名保持原有单目标规则，未明确选择的 `_ab` 仍是可见排除项。已有 `_a/_b` 文件不能用此选项扩展至另一槽；嵌套槽后缀、未知来源名或映射重叠拒绝或整来源排除，不猜镜像优先级。`autoReboot:true` 仅添加一次末尾 system 重启，所有刷写成功后才执行。

双槽步骤保留服务从目录 helper 接受的 `slotConstraint:{kind:'explicit-both',groupId,basePartition,slot:'a'|'b',requiredSlots:['a','b'],sourcePartition,sourceAlias?}`，以及 provenance 中的原镜像名、组 ID 与目标槽。手工/BAT/Rawprogram 不能注入此约束。计划 hash 包含规范化目录选项、组约束、镜像 hash 和阶段；衍生选择不能替换目录选项，改变映射须重新准备。每组必须同镜像、同阶段、完整选中 A/B 或整组取消，不能解除一半保护后把剩余一步当作完整双槽计划。

公开 `slotGroups` 为 `[{groupId,basePartition,sourcePartition,sourceAlias?,requiredSlots:['a','b'],stepIds,partitions,imagePath,imageSha256,selectionStatus:'complete'|'partial'|'omitted',phaseId?}]`。`requiresDualSlots` 表示至少一个完整选中双槽组；初始设备检查即要求真实 slot-count=2、has-slot:boot=yes 和有效 current-slot，后续阶段仍保持这些身份事实。目标基名还必须独立返回 has-slot=yes，A/B 容量分别取得，当前阶段任一目标不合格即不发送该阶段第一条写入。后阶段双槽目标仍待进入相应模式后完整核查，不借初始确认跳过容量检查。

参考依据是 `MainWindow.xaml.cs:19060` 的 `modem_ab` 展开与 `:19533` 的 SlotA 模式后缀替换；目录转换 `:17822` 原样使用文件基名，并不提供通用、已验真的 `_ab` 硬件语义。因此本服务要求用户明确选择来源映射，并验证设备真实双槽，不复刻参考中的隐式别名或无条件批处理循环。

OTA 目录若有本工具 `extraction-report.json`，检查报告结构和每个列出镜像的真实大小/摘要。外来目录没有报告时保留来源未验证警告；完整离线文件核对不能代替机型和设备预检。本服务不从差分 Payload 生成缺失镜像。

`phases` 按明确的 `reboot bootloader` / `reboot fastboot` 划分：`[{phaseId,index,mode:'current'|'bootloader'|'fastbootd',stepIds,enteredByStepId,transitionStepId}]`。初始阶段的 `current` 待设备检查确定，不能根据镜像名称猜测模式。被选步骤有 `phaseId`；模式切换步骤属于前一阶段，并有 `transition:{targetMode,nextPhaseId}`。即使最后一步切换模式，仍保留空的目的阶段，成功前必须实际验证已到达该模式。重新选择步骤会重新划分阶段并生成新的 plan hash。

每步包含 `selected`、`protected`、`reasons:string[]`、`selectionRequired:{dataWipe,relock,unprotectPartition?}`。`protected` 表示当前尚未解除的保护。`persist/persistbak/ocdt/fsc/fsg/modemst1/modemst2/frp/devinfo/xbl/xbl_config/abl/bootloader/ptable/gpt` 及其 A/B 后缀默认不选；只有明确列入 `unprotectedPartitions` 才能解除。所有 erase 与 userdata/metadata/cache 的覆盖需 `includeDataWipe:true`。解锁、回锁及 critical 锁操作需 `includeRelock:true`。这三类门限与显式 `stepIds` 同时生效，不能只勾选一步绕过保护。

### 目录清理与受限格式化

目录选项可加 `wipe:{enabled:true,includeFrp:false,includeCache:false}`，默认不清数据。此选项只加入可审阅步骤；实际执行仍须 `selection.includeDataWipe:true`，并完整选择清理组。`includeFrp:true` 单独列出 FRP 擦除，还必须通过 `unprotectedPartitions:['frp']` 门槛。这个选项不声称解除账号、锁或其它硬件保护。`autoReboot` 仍独立选择，默认 false，清理未完成不执行末尾重启。

固定策略名 `violet-deduplicated-v1`：全部镜像刷写后进入明确 Bootloader 阶段，依次为可选 `erase frp`、`erase metadata`、`erase userdata`、`format userdata`、可选 `erase cache` 和 `format cache`、`format metadata`。参考实现先独立擦除 metadata/userdata，再调用可能重复擦除的 `-w`；本方案明确去掉重复擦除，并将格式化逐项展开，不执行不透明 `-w`。没有有效来源镜像时不会构建单独清理计划。清理组未选时，其显式 Bootloader 切换仍可保留在最终步骤表中；这可能多一次可见重启，但不会发送任何该组擦除或格式化。用户可以取消非必需的过渡步骤并重新准备，不能取消已选清理所需的模式步骤。

步骤带 `wipeConstraint:{kind:'directory-wipe',groupId:'directory-wipe',partition,allowRawMetadata:boolean}`，仅接收真实目录 helper 构造的约束，`allowRawMetadata` 只对 metadata 为 true。完整约束、目录选项、最终选择纳入 plan hash；手工请求不能伪造。清理组必须整组选中或整组取消，删除一个 format/erase、未解除 FRP 保护造成的半组选中都会阻断，不把剩余几项称作完整清理。

`format` 是手工/目录可表达的受限动作，所有 format 都需要 dataWipe 门槛。目标必须报告 ext4/f2fs，严格查询真实分区容量、has-slot、is-logical、`erase-block-size`、`logical-block-size` 和 `max-download-size`。生成容量为非零、最高 16 TiB、4096 及设备块大小整除；块值必须是合法 uint32 幂次、logical 至少 512，erase 不小于 logical。`max-download-size` 必须为至少 8192 的安全整数，容纳一个 4096 数据块和 Sparse 头；未知值不能回退到默认值。目录清理的每个 erase/format 及单独 format 还要求 `snapshot-update-status` 明确为 `none`。活动或未知快照状态一律阻断，本轮没有型号白名单或强制取消快照的策略。

raw metadata 的明确策略是“只擦除”：仍保留 format 步骤供审阅，预检返回 `fsType:'raw',formatDisposition:'raw-erase-only'`。执行只有在同组同阶段 metadata erase 实际成功后才将 format 记为 `status:'not-applicable',effect:'raw-erase-only'`，不发送命令，不声称完成文件系统创建。其它 raw 格式化目标，包括手工 format metadata，都拒绝；未知/不支持类型也拒绝。可选 cache 查询失败不是“没有 cache”，需要用户明确不选 cache、重新准备计划，不能自动略过。

检查阶段只核查本阶段工具、版本/配置/DLL 摘要与设备几何；不会生成文件系统。执行进入该阶段后先调用本地 `FastbootFormatService.prepare`，一次生成该阶段所有 ext4/f2fs 镜像，并完整核查工具/配置、文件 hash、Sparse 边界/CRC、4096 块、展开大小等于目标容量及文件系统超级块。全部准备完成后再核对一次原设备身份和整个阶段的所有目标及工具证据，任何漂移都在本阶段第一次 erase 前停止，不用新值替换原基准。每步前继续复核身份、目标类型/几何/快照、来源与所有生成镜像。

真正格式化的写入为固定 `-s <serial> -S <limit> flash <partition> <generated-image>`，`limit=min(实际 max-download-size, 1 GiB)`，不来自 renderer。完整 Sparse 文件可大于单次传输上限；AOSP 对 `-S` 的语义是按上限 resparse，而不是要求整个文件小于上限。该实现依据 [固定提交的 fastboot.cpp](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/fastboot.cpp) 中 usage、`get_sparse_limit`、`resparse_file`；没有 `--force`、`-w` 或来源提供的自由参数。格式化成功仅代表生成镜像被 Fastboot 明确接受，不等于回读或挂载验证。

helper 注入接口为 `createFormatService({fastbootPath})`，返回对象提供 `inspectTools({types,signal})`、`prepare({targets:[{partition,fsType,capacity,eraseBlockSize,logicalBlockSize}],signal,onProgress})`、`verify(preparation,{signal})`、`disposePreparation(preparation)` 与 `dispose()`。生产 helper 的 preparation 由内部缓存绑定，镜像字段为 `{partition,path,fsType,capacity,fileSize,expandedSize,sha256,format:'sparse',...}`；服务不会接受 renderer 提交的生成镜像。检查证据是稳定内容，无随机 ID/时间戳；当前阶段检查到执行、生成后以及每步的工具/配置变化均阻断。具体本地生成实现见 `docs/fastboot-format-service.md`。

`wipeGroups` 公开 shape 为 `[{groupId,policy,stepIds,partitions:string[],selectionStatus:'complete'|'partial'|'omitted',phaseId?}]`。检查结果加 `verification:'verified'|'pending-phase'|'blocked'|'omitted'` 和 `targets`（完整步骤预检，包括 `fsType/formatDisposition/eraseBlockSize/logicalBlockSize/maxDownloadSize/snapshotStatus`）。后阶段依旧明确待模式切换核查，初始检查不能声称它已具备可格式化几何。

执行结果与 `error.planResult` 始终带 `wipeGroups`、`formatPreparation:[]` 和 `cleanupWarnings:[]`。组结果增加 `status:'completed'|'partial'|'failed'|'not-started'|'omitted'` 及 `partitionResults:[{partition,eraseStatus,formatStatus,status:'formatted'|'erased-only'|'erased-but-not-formatted'|'failed'|'not-started'|'omitted'}]`。只有该组全部成功或明确的 raw metadata 不适用步骤处理完毕才 completed；擦除成功后格式化失败、取消或未发送保留 `erased-but-not-formatted`，不执行末尾重启。结果行 `effect:'erased'|'formatted'|'raw-erase-only'` 区分真实作用。

`formatPreparation` 按阶段保存 `{phaseId,status:'preparing'|'prepared'|'failed',id?,images,cleanup?,error?,failureResult?}`，成功 images 仅包含 helper verify 通过且符合固定目标的证据，并标 `verified:true`。生成器 prepare 抛出的 `error.formatResult` 在 `failureResult` 原样保留部分已生成镜像及当时清理状态；最终清理若再次处理该目录，最新结果保存在 record.cleanup。临时文件清理失败只增加 `cleanupWarnings`，不能盖掉主要失败或将已经完成的设备操作改成失败。执行始终等待已发写命令自然结束，随后清理生成文件；进程关闭/磁盘移除的保证不由本服务扩大。`completed` 对 raw 不适用项计已处理步骤，行状态仍明确不是成功格式化。

`canInspect` 仅在全部诊断没有 error 且至少选择一个 flash 时为 true。选中的镜像缺失或无效会阻断；未选中的步骤仍展示其文件错误和未选原因。

重新选择无需重读多 GB 文件：

```js
const changed = await service.prepare({
  sourcePlanId: plan.planId,
  sourcePlanHash: plan.planHash,
  selection: nextSelection,
  signal,
});
```

派生会校验现有文件路径与元数据，复用原始 hash，并产生新的计划 ID/hash；后续检查和执行仍重新计算 hash。派生不改变来源、镜像、产品或回滚条件。`onProgress` 在 hash 读取时报告 `{phase:'hashing',path,bytes,totalBytes,processed,total}`（后一组是兼容字段），完成时报告 `phase:'prepared'`；这些是实际读取字节数。

### 设备检查

```js
const inspection = await service.inspect({
  planId: plan.planId,
  planHash: plan.planHash,
  serial,
  signal,
});
```

检查前重新验证整个选中计划的输入，随后确认唯一在线 Fastboot 序列号、`serialno`、product、明确的 `is-userspace` 与 `unlocked`。只有已解锁设备可刷写。脚本或手工指定的 anti 必须读取为非负整数且不超过固件值；未知值不会当作 0。CRC 分区需要明确的 `crc: 1`。没有声明 anti 条件的来源不获得任何回滚兼容性结论。

当前阶段的每个分区都必须返回明确的槽位属性、`is-logical` 和可信非零容量。sparse 使用完整 chunk 边界解析后的展开大小；镜像过大是阻断错误，没有确认放行参数。裸分区名若支持槽位，会绑定检查时的明确槽位；前置 `set-active` 的影响按源顺序模拟。所有 A/B 相关计划还要求 slot-count=2、has-slot:boot=yes 和有效 current-slot。跨模式计划还必须绑定完整槽位事实：明确的上述 A/B 状态，或者 slot-count=0 且 has-slot:boot=no 的非 A/B 状态；未知值不放行。

后续模式阶段的 geometry 不在当前模式中强行查询，而是明确标记待阶段核查。它们不是已通过的分区；镜像离线结构和 hash 仍提前检查。返回 `{inspectionId,inspectionHash,planId,planHash,serial,identity,steps,phases,slotGroups,wipeGroups,diagnostics,canExecute,createdAt,requiresPhaseVerification,pendingPhaseCount,confirmationNotice}`。`identity` 含 `{serial,serialno,product,mode,unlocked,currentSlot,anti?,crc?,slotCount?,hasSlotBoot?}`。检查 `slotGroups` 保留计划组字段，并加 `verification:'verified'|'pending-phase'|'blocked'|'omitted'` 与 `targets`（对应两条完整步骤预检数据）；不能把 pending 双槽组显示为已验证。

每个当前阶段步骤含 `{stepId,action,phaseId,verification:'verified'|'blocked',currentSlot,partition?,capacity?,logical?,requiredMode?,hasSlot?}`；后续步骤 `verification:'pending-phase'`，分区步骤用 `requestedPartition` 保留来源分区，实际 `partition/capacity/logical/hasSlot/currentSlot` 为 null。UI 必须显示“待切换后核查”，不能显示“容量已通过”。`phases` 继承离线阶段字段并加 `status:'verified'|'pending'|'blocked'`、`steps` 与 `diagnostics`。

`canExecute` 表示当前阶段通过且离线计划没有错误，允许存在明确标记的后续 pending 阶段。确认必须显示 `confirmationNotice`：后续核查失败会停止，先前成功的写入不会撤销。这不是以确认覆盖未知容量；后阶段只有在切换后全部核查通过才能发送该阶段第一条写入。所有 diagnostics 为 `{severity:'error'|'warning'|'info',code,message,line?,stepId?,phaseId?}`。

### 一次性授权执行

```js
const result = await service.execute({
  planId: plan.planId,
  planHash: plan.planHash,
  inspectionId: inspection.inspectionId,
  inspectionHash: inspection.inspectionHash,
  serial: inspection.serial,
  confirmed: true,
  signal,
  onProgress,
});
```

`serial` 必须与检查绑定目标完全相同，IPC 必须以此序列号锁定任务。执行参数不能覆盖步骤、镜像、分区、容量或检查条件。检查令牌在执行开始时消费，失败或取消也不能重放；再次操作需要新的检查和确认。

执行先再次校验全部输入，进入每个阶段前完整检查该阶段的全部分区、展开容量、模式与镜像；第一阶段还必须与原检查的 geometry 完全一致。后阶段在模式切换后才取得真实 geometry 并建立阶段快照。每步发送前仍再验全部来源文件（BAT/XML/anti/提取报告）、目录成员和本步镜像、设备身份/模式/解锁/回滚/槽位及目标容量。文件复核在设备查询后完成，避免查询期间文件改变仍按旧 hash 发送。步骤严格按来源顺序执行；锁操作只允许在最后一个 flash 之后，任何后续 flash/erase/set-active 仍要求实际解锁。任何失败都停止后续步骤，不发送清数据、回锁或重启作为补救。

模式切换通过固定 `-s serial reboot fastboot` / `reboot bootloader`，等待命令自然结束且明确 OKAY，然后只重新发现原序列号。即使只剩另一台设备也不关联；不会使用 Association 的单候选推断。原 serial 必须唯一在线，`serialno/product/unlocked/slot-count/has-slot:boot/current-slot` 和来源声明的 anti/CRC 必须保持原值，仅 `is-userspace` 可变为计划目标。明确 `set-active` 后会先读回有效新槽位，再更新后阶段预期；来源所有条件保持，不会因切换而移除。未知、变化、重复 serial、超时或取消均停止后续写入。没有声明 anti 的来源仍不能获得回滚兼容性结论；手工 CRC 分区和 BAT 一样要求 crc=1。

执行返回 `{planId,planHash,serial,status:'success',cancelled:false,results,phases,slotGroups,wipeGroups,formatPreparation,cleanupWarnings,completed,total}`。异常包含 `error.planResult`，其 `status` 为 `failed` 或 `cancelled`，并包含已执行/失败/未发送步骤。每项有 `{stepId,action,phaseId,partition?,status:'success'|'failed'|'skipped'|'not-applicable',output?,error?,reason?,commandAccepted?,transition?,transitionVerified?,observedIdentity?}`。发送前检查失败的本项是 `skipped`；已发送但失败/后验不一致的本项为 `failed`。`completed` 计成功步骤与已经严格核实的 raw metadata 不适用步骤，后者保留不同状态，不计为命令成功。阶段结果是离线阶段字段加 `{status:'pending'|'verified'|'failed',steps,diagnostics}`；部分核查后取消也保留已读 geometry 和取消诊断。阶段失败发生于发出第一条写入前时，所有阶段步骤仍是 skipped，错误归属阶段。IPC 应显式序列化 `planResult` 及其 `phases/slotGroups/wipeGroups/formatPreparation/cleanupWarnings`。

执行 `slotGroups` 保留计划组字段，增加 `status:'completed'|'partial'|'failed'|'not-started'|'omitted'`、`completedSlots` 和 `outcomes:[{stepId,slot,partition,status}]`。A/B 均成功才是 completed；仅一槽成功为 partial，即使第二槽尚未发送、失败或取消。没有成功且已发送步骤失败为 failed；无发送、全 skipped 才能是 not-started。整组未选是 omitted。相同语义用于导出脚本报告，不把“部分执行”显示为整组成功，也不会为未完成的槽自动补写。

写命令使用 argv、`shell:false`，没有取消信号或杀进程计时器。用户取消会发送进度 `phase:'waiting-for-current-step'`，等待当前命令自然结束，之后停止下一个步骤，错误码为 `FASTBOOT_PLAN_CANCELLED`。如果最后一步已成功结束，晚到的取消不把完成结果改为失败。未知成功输出、零退出但 `FAILED`、非零退出都不能继续。切槽和普通 lock/unlock 还要读取实际状态确认；critical 锁命令仅报告命令结果，不声称私有硬件授权或锁状态已验真。

等待重发现报告 `{phase:'waiting-for-mode',phaseId,targetMode,remainingMs,completed,total}`，阶段核查报告 `{phase:'verifying-phase',phaseId,targetMode,completed,total}`。模式重启已返回 OKAY、但取消发生在模式验真前时，步骤为 `failed` 且 `commandAccepted:true`，计划为 cancelled；不能谎报“重启未发送”或“切换成功”。最后一步模式重启已验真后，空目的阶段视为已验证，晚到取消保留成功。

应用仍必须拦截活动刷写中的退出/强制结束；本模块的取消保证不等同于操作系统、用户或应用全局退出逻辑不会结束进程。

`release({planId?,inspectionId?})` 释放缓存。计划最多 32 个、有效 30 分钟；检查最多 32 个、有效 5 分钟。实例同时只允许一次设备检查或执行。缓存不写入磁盘，重启后必须重新准备。

### 离线导出可执行脚本

```js
const exported = await service.exportScript({
  planId, planHash, serial, confirmed: true, outputDirectory, signal, onProgress,
});
```

无需 inspection 或在线设备，`serial` 必须由用户明确指定。只导出私有缓存中 hash 匹配且未过期、所有阻断项已处理的计划，调用参数不能改分区或镜像。解析本地 Windows Fastboot 工具并绑定其 SHA-256，不使用来源包里的未知可执行程序。导出与 inspect/execute/release 互斥，已有设备检查不会被本地导出消费；执行仍须原本的一次性授权。

支持完整镜像 flash、明确的 bootloader ↔ fastbootd 切换和可选末尾 system/recovery 重启，包括 OTA 多阶段及用户选择的同镜像 A/B 组。清理/格式化、擦除、切槽和 OEM 操作仍返回 `FASTBOOT_EXPORT_UNSUPPORTED`，不输出删减后冒充完整的脚本；中途 system/recovery 在准备时已阻断。任何带目录 wipeGroups 的计划，即使清理组整组 omitted 而只剩可见切换步骤，也明确拒绝导出，避免把原清理意图悄悄变成普通脚本。导出不切活动槽位。

导出新建独占目录，包含 `flash.bat`、可阅读的固定 `runner.ps1` 和 `manifest.json`；返回 `{directory,batPath,runnerPath,manifestPath,files,warnings,planId,planHash,serial,status,cancelled,cleanup}`。镜像使用同一卷上的相对路径，不复制；输出位于来源目录外，防止导出本身改变目录快照。BAT 只启动这个固定 runner，不执行导入 BAT 或任意 XML 命令。

运行时重新确认工具和 manifest 摘要、全部来源文件摘要及目录成员、唯一在线 serial、serialno/product/unlocked/模式/slot-count/has-slot/current-slot 和明确 anti/CRC 条件。先检查当前阶段全部实际命名分区、逻辑标记和容量，明确显示后阶段尚待切换核查，再要求输入 `FLASH <serial>`。每次切换只等待原序列号，身份条件除目标模式外均不变；真实返回目标模式后先检查整阶段（含双槽的两个目标），全部通过才开始该阶段写入。每步仍重验身份、几何和全部来源。未知值、容量不足、源变化、非零退出、FAILED 或缺少明确 OKAY 都停止，不执行后续重启。读取有超时，已发送写入等待自然结束；使用本地报告保留实际结果，不声称设备分区回读校验。原始镜像和工具以只读共享句柄保持，降低运行期间被替换的风险。

manifest 与运行报告采用 schemaVersion 2，保留阶段和双槽组。模式重启被工具确认仅是 `commandAccepted:true`；原设备身份与目标模式确认后才有 `modeVerified:true`。未回归或身份不一致保留未验证切换及后阶段 pending，不能记录成功。具体离线 runner 设计和实际 PowerShell 模拟验证见 `docs/fastboot-script-export.md`。

失败/取消保留 `error.exportResult` 中已创建的部分文件；服务取消统一为 `FASTBOOT_PLAN_CANCELLED`。BAT 最后发布，之前取消不能留下成功导出的 BAT；已完成发布之后的晚到取消保留成功状态。运行脚本会再次验证来源，所以导出不是离开应用后仍永久有效的硬件授权。

## BAT 支持范围与明确待办

- 接受直接 `fastboot`/`fastboot.exe`、紧随其后的 `%*` 占位及 `%~dp0images` 路径。`%*` 从不展开，实际设备由应用固定的 `-s serial` 指定。不接受来源自带的 `-s/-w/--slot`、重定向、任意管道、变量或通配符。
- 支持完整的常见 product/CRC findstr 失败退出保护、固定 `CURRENT_ANTI_VER` 或 `images/anti_version.txt` 加载加 anti GTR/legacy anticheck 模板。条件转换为更严格的前置检查；原脚本的缺失值 fallback 不采纳。未识别的条件、跳转、循环、命令和失败尾缀均留下行号诊断并阻断。
- 来源文件必须是固件目录内的常规文件。词法路径和 realpath 双重检查，链接逃逸和叶文件符号链接拒绝；文件读前/读后身份与 hash 防止换源。不会调用包内工具。
- 支持明确 `bootloader ↔ fastbootd` 中途切换和同序列号阶段核查，包括先更新 super 后通过明确模式切换、重新读取后阶段 geometry 的流程。BAT/manual 不会自动插入模式重启、移动脚本步骤或猜测分区所属模式；OTA 目录按公开的固定规则生成显式阶段。逻辑分区要求 fastbootd；BAT/manual/普通目录物理分区要求 bootloader，OTA 明确 fastbootd 阶段的物理分区须在该模式真实取得全部目标事实。未知模式/逻辑属性不推断。
- 中途进入 Android/system 或 recovery 后的连接流程仍未实现，明确诊断并阻断；末尾 system/recovery 只记录重启命令结果，不声称已验证 Android/Recovery 启动。动态分区创建/删除/resize 仍不支持，来源包含这些命令会阻断；本轮没有复制 Violet `WaitForFastbootDevice` 接受任意 Fastboot 设备或强杀工具的流程（参考 `MainWindow.xaml.cs:2871–2935`、`:4959`）。
- `_ab` 是厂商别名而非标准 A/B 名称，拒绝其隐式映射。目录来源可以通过 `directoryOptions.dualSlotPartitions` 明确选择同镜像 A/B 并接受整组核查；BAT/manual/Rawprogram 的 literal `_ab` 仍阻断，不能为了绕过来源条件随意改名。
- 暂不解析任意 BAT 语法、`fastboot update` ZIP、OEM 任意命令、脚本分支和新设备的私有校验流程。遇到这些情况需要补来源样本、结构化语义及测试，不能直接运行脚本兜底。
- 选择性刷写和解除重要分区保护会改变原厂完整包的执行集合，UI 必须展示最终步骤与跳过理由，不能声称完整执行了原 BAT。

以上范围仍未完整对齐参考工具的所有厂商脚本和动态分区能力。测试仅使用本机临时文件与模拟 Fastboot 响应，没有执行真实刷写、回锁、擦除或设备切换。

## 验证记录

`node --test tests/core/fastboot-plan.test.mjs tests/core/fastboot-plan-transition.test.mjs tests/core/fastboot-plan-sources.test.mjs tests/core/fastboot-script-parser.test.mjs` 包含原 62 项和新来源/导出集成 14 项。保留真实 Windows junction 越界、原文件 SHA-256 变化、默认保护与派生选择、容量上限、单次授权、顺序槽位解析、失败停止和取消边界。新增 Rawprogram 范围/格式/声明摘要与严格 Sparse CRC、逐项排除承认、XML 中途变化、目录成员变化、OTA 明确阶段及过渡不可删除、物理 boot 在所声明 fastbootd 的真实查询、离线导出无设备访问、并发互斥与取消产物保留；BAT 外部 anti 文件也确实进入导出运行时来源摘要清单。

来源 helper 与实际脚本执行另见 `tests/core/fastboot-rawprogram-source.test.mjs`、`tests/core/fastboot-directory-source.test.mjs`、`tests/core/fastboot-script-export.test.mjs`。全部验证使用本机临时文件及模拟 Fastboot，不连接手机或运行真实刷写。

2026-10-04 收口运行以上七个测试文件：**126/126 通过，0 跳过**。其中导出的实际 Windows PowerShell runner 使用固定假可执行文件验证运行时整批守卫、确认、失败停止、容量变动、anti/CRC 和无 OKAY 输出；没有把仅文本生成检查算作执行验证。

`node scripts/smoke-fastboot-plan-ipc.mjs` 的真实 Electron 主进程检查已通过 10 组：注册生产 IPC、使用真实 Registry/计划服务/Fastboot 解析器，设备 runner 替换为模拟响应。涵盖惰性工具解析、风险门槛、设备绑定、部分失败结果序列化、取消和任务清理、释放与有效期。2026-10-04 记录在 `external/validation/fastboot-plan-ipc-2026-10-04T13-13-05-691Z-b50bfbae.json`；外部验证日志不纳入 Git。该检查不代表真实设备或 renderer/preload 传输已验证。

同日新来源与导出扩展后的主进程检查已通过 **16 组**，记录为 `external/validation/fastboot-plan-ipc-2026-10-04T14-49-16-304Z-13a3febf.json`。新增离线导入、排除确认、目录阶段、离线导出、取消残留和输出目录身份变化的错误传递。

同日继续扩展目录显式双槽与多阶段脚本：`fastboot-plan-slots.test.mjs` 新增 11 项，通过默认单目标、明确别名映射、半组选中阻断、双保护门槛、布局证据、两槽容量、后阶段容量、A 失败/部分完成、每步身份及文件变动、取消边界。来源集成增至 15 项，包含通过真实 helper 离线导出 OTA 阶段和双槽约束且不查询设备。目录 helper 23 项通过。导出 helper 共 21 项通过（20 项整套回归后，再跑 3 项定向覆盖新增 1 项及修订样本），实际 PowerShell 包含三阶段执行、模式身份变化、重新发现超时、未来双槽要求在初始普通写入前阻断非 A/B 设备，以及完整/失败/略过组的真实报告。

本轮八个相关文件累计 **161 个不同测试通过**，没有实机命令：`fastboot-plan.test.mjs` 25、`fastboot-plan-transition.test.mjs` 17、`fastboot-plan-sources.test.mjs` 15、`fastboot-plan-slots.test.mjs` 11、`fastboot-script-parser.test.mjs` 20、`fastboot-rawprogram-source.test.mjs` 29、`fastboot-directory-source.test.mjs` 23、`fastboot-script-export.test.mjs` 21。路径均在 `tests/core/`；这是一组完整回归与新增定向验证的合并记录，不声称单次 161 项联合运行。

双槽与多模式导出定稿后的真实 Electron IPC 检查通过 **18 组**：`external/validation/fastboot-plan-ipc-2026-10-04T15-10-13-800Z-eeb6e7d4.json`。没有运行实际设备工具，任务/controllers/inflight 均归零，本次临时目录已清理。此前 16 组记录保留作历史；该结果不等同实机验证。

同日 V114 清理阶段增加 `tests/core/fastboot-plan-wipe.test.mjs` **12/12 通过**，其余四个计划测试文件 **68/68 通过**。新样本覆盖默认略过、FRP 独立保护、半组选中阻断、raw metadata 仅擦除、ext4/f2fs/cache 全部预生成、比单包传输上限大的镜像使用固定 `-S` 参数、未知/活动 snapshot、工具缺失、容量/类型/块/传输上限变化、生成失败部分证据、生成期间全阶段重验、擦除后格式化失败、取消边界和清理失败不掩盖主结果。所有设备操作与生成器在这些计划测试中均为明确注入的假件，生成假文件仅用于 service 契约与本地 hash 变化验证，不把假件字节当成真实文件系统。

本地主机生成器的真实 Sparse/超级块/CRC/工具与 DLL 证据单独由 `fastboot-format-service.test.mjs` 和 `docs/fastboot-format-service.md` 记录。主代理另报告扩展后的真实 Electron IPC **22 组通过**，使用生产 IPC/Registry 与真实合法 Sparse 假文件及受限假 runner；同样没有实际设备工具调用。真实 Windows 官方格式化工具的离线生成验证不能替代任何手机清数据或开机兼容性验证。

FormatService 最终测试 **17/17 通过**，官方 Windows Platform Tools 37.0.1 的默认生成器在绑定 DLL 后，分别生成并校验 ext4/f2fs 256 MiB 镜像，完成 verify/cleanup；运行前后包哈希一致。独立报告为 `external/validation/fastboot-format-official-20261004-233201/validation-report.json`（15:36:08Z）。仅运行本地文件系统生成器，0 次 Fastboot 或设备命令。
