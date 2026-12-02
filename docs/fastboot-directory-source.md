# 镜像目录、OTA 解包目录与 Fastboot 脚本导出

2026-10-04。本功能的计划准备、目录扫描和导出均为离线操作，不调用手机。

## 目录来源

`importImageDirectorySource({imageDirectory, sourceKind:'images'|'ota', expectedProduct, directoryOptions, signal, onProgress})` 返回 `rootDirectory/steps/checks/sourceFiles/excluded/diagnostics/sourceKind/directorySnapshot/directoryOptions`。`verifyImageDirectorySource(snapshot,{signal})` 对目录身份与顶层成员再次核对。计划服务在派生、预检和执行中使用该快照，镜像本身继续由计划服务完成普通文件、根目录边界、身份、SHA-256、Sparse 展开大小与 CRC 校验。

- 只读取顶层 `.img`、`.bin` 普通文件；稳定排序，不递归追踪目录或链接。所有顶层成员纳入目录快照，包括未选镜像与说明文件。新增、删除、重命名、普通文件身份变化均使旧快照失效；子目录内容不属于本次顶层来源。
- 文件基名映射分区名；同名 `.img/.bin`、大小写冲突全部排除，不按先到顺序选一个。未知文件名显示可逐项确认的排除项；`_ab` 默认排除，但用户可用下述双槽来源选项明确展开，不能通过承认排除让 `_ab` 作为真实实体发送。链接、特殊文件、目录伪装镜像是不可确认绕过的结构错误。
- `excluded` 字段为 `{id,code,message,sourcePath,partition,acknowledgeable,severity}`，诊断通过 `excludedId` 关联。服务拥有逐项确认和保护分区选择门槛；来源模块不会自行放行 persist、ocdt、modemst、数据分区。
- 必须显式填写固件要求的 `expectedProduct`。目录名、文件名、连接设备与当前选择都不能证明固件机型。
- `images` 的镜像步骤不预设模式，先生成排序后的 flash 步骤。`ota` 来源按参考 V114 请求明确模式：super/modem（含明确 `_a/_b`）先进入 Bootloader，其余进入 Fastbootd。每步带 `requiredMode`，应用内计划服务仍须在对应阶段实测完整身份、槽位与几何。明确开启清数据时，两种来源都在镜像之后追加独立 Bootloader 阶段。

OTA 读取本工具 Payload 服务实际产出的 `extraction-report.json`，格式为 `{createdAt,partitions:[{name,size,sha256,verifiedAgainstSource}]}`。报告无机型字段，无签名，无单独的 complete 字段。存在报告时必须完整解析并重新计算每个报告镜像的长度和 SHA-256；缺失、多余、错误摘要、重复报告项均阻断。`verifiedAgainstSource:true` 仅表示报告声称曾与 Payload 中的源摘要匹配，此处再次证明产物与报告一致，不能据此声称厂商身份认证。false 项明确记作本地摘要校验。无报告的外来解包目录保持来源未验证说明与显式 product 要求。

## 明确的双槽来源与末尾重启

```js
directoryOptions: {
  dualSlotPartitions: ['boot', 'modem_ab'],
  autoReboot: false,
  wipe: {enabled: false, includeFrp: false, includeCache: false},
}
```

双槽/重启默认值为 `[]` / `false`，清数据三个字段也全部默认 false。省略 `wipe` 时返回旧的两字段对象以兼容已有调用方；显式 `wipe:{}` 会返回完整的三个 false。`wipe` 只能是对象，未知键或显式非布尔字段（包括 null、数字、字符串、undefined）均拒绝。不接受未定义的顶层选项名、重复来源名、非布尔重启值或不存在的来源镜像；匹配来源基名时忽略大小写，返回规范值保留实际来源名并稳定排序。此对象应由后台计划固化并计入计划 hash，修改选项需要重新整理来源，不能沿用旧设备确认。

`dualSlotPartitions` 只针对用户明确选择的**来源镜像基名**。例如 `boot.img` 可生成 `boot_a`、`boot_b` 两步；明确选择 `modem_ab.img` 可解释为 `modem_a`、`modem_b` 两步。两个步骤引用完全相同的原始镜像，保留来源目录快照与原文件名。未选择的 `super.img` / `userdata.img` 不会因为选择了 boot 而被猜成双槽。

原本明确命名的 `boot_a.img` / `boot_b.img` 保持各自单目标，不接受把它们再选为双槽来源：无法凭一个槽专用文件名证明同一镜像适合另一个槽。没有全目录无条件“双槽”开关，也不根据文件名猜测无槽设备能否支持双槽。

每对步骤的附加约束是：

```js
slotConstraint: {
  kind: 'explicit-both',
  groupId: 'directory-dual-1',
  basePartition: 'modem',
  slot: 'a', // 另一条为 b
  requiredSlots: ['a', 'b'],
  sourcePartition: 'modem_ab',
  sourceAlias: 'modem_ab', // 仅原来源以 _ab 结尾时存在
}
```

`provenance` 同时记录 `sourcePartition`、`slotMapping:'explicit-both'`、`slotGroupId`、`targetSlot`。OTA 提取报告仍按原来源名（例如 modem_ab）核对，不能因为目标变成 modem_a/modem_b 而丢失来源 SHA 或把报告中没有的目标当作报告事实。

离线 helper 只产生候选。设备核查必须从可信 helper 步骤保存这些约束，并验证真实 `slot-count=2`、`has-slot:boot=yes`、每个 base 的 `has-slot=yes`，分别检查两个具体槽位的模式及容量。同组两步须有相同镜像摘要；只选半组不能继续声称整组双槽完成。未知或不支持槽位的设备不能因为用户选择此选项而跳过检查。

映射冲突会排除整个来源，而不是按扫描顺序选择。例如 `boot.img + boot_a.img` 存在当前槽解析歧义；选中双槽的 `boot_ab.img + boot.img` 或 `boot_ab.img + boot_b.img` 也会冲突。一个双槽来源不会留下未冲突的“半条”步骤。两个独立明确的 `boot_a.img + boot_b.img` 可以保留，不假定它们内容相同。被排除的来源继续由用户明确承认跳过，或者修正目录后重新导入。

`autoReboot:true` 仅在有候选镜像时，在所有 flash/OTA 模式及可选清数据阶段之后追加一条 `reboot system`，ID 为 `directory-final-reboot`。默认不追加。单独开启重启不会生成清数据、FRP 擦除、格式化、切槽或锁状态操作；实际执行失败或取消后的“不发后续命令”由计划服务保障。敏感来源继续保留已有计划默认保护，双槽映射不会把 persist/ocdt/modemst 等自动勾选为可写。映射后（含清数据、模式和末尾步骤）最多 2000 步，不截断一对槽位步骤。

## 明确的末尾清数据范围

`wipe.enabled:true` 才追加清数据；enabled 为 false 时，即使草稿保留 includeFrp/includeCache 为 true 也不产生任何清数据动作。没有有效镜像候选的空目录或全冲突目录仍保持错误空计划，不会因开启此选项变成单独清数据工具。此扩展只属于 images/OTA 来源，不扩大 manual 或 Rawprogram 的可执行动作范围。

步骤固定在全部镜像之后、可选末尾重启之前：

| 顺序 | 步骤 | 生效条件 |
| --- | --- | --- |
| 1 | `reboot bootloader`，ID `directory-mode-wipe-bootloader` | 开启清数据且存在候选镜像；到达模式后必须重新预检 |
| 2 | `erase frp` | 仅 includeFrp 为 true，独立敏感操作 |
| 3 | `erase metadata` | 必选清数据组成员 |
| 4 | `erase userdata` | 必选清数据组成员 |
| 5 | `format userdata` | 必须完成支持的文件系统生成与刷入，不允许转成只擦除 |
| 6 | `erase cache`、`format cache` | 仅 includeCache 为 true，两项同进同退 |
| 7 | `format metadata` | 保留透明候选；设备明确 raw 才记不适用，ext4/f2fs 必须真格式化，未知类型阻断 |

离线目录模块不检测文件系统、不填入 fsType、成功状态或设备事实。每个 erase/format 都有 `requiredMode:'bootloader'` 和如下约束；模式切换不带该约束：

```js
wipeConstraint: {
  kind: 'directory-wipe',
  groupId: 'directory-wipe',
  partition: 'metadata',
  allowRawMetadata: true, // 仅 metadata 的 erase/format 为 true，其余为 false
}
```

步骤 ID 为 `directory-wipe-<erase|format>-<partition>`。`provenance` 记录 sourceKind、directorySnapshotHash、`operation:'explicit-directory-wipe'`、`policy:'violet-deduplicated-v1'`、includeFrp 和 includeCache。该约束只允许计划服务从真实 helper 结果导入，不得信任 renderer 自造约束。计划服务须将整个清数据组全选或整体取消，不能保留 erase 丢掉 format 后声称完整；FRP 还需保留重要分区保护与明确数据清除确认，helper 不设置 selected/protected 放行。

诊断明确说明去重语义。未选择 cache 时追加 `FASTBOOT_DIRECTORY_WIPE_CACHE_EXCLUDED`，表明用户排除该范围，不能声称做完包含 cache 的完整 `-w`。未选择 FRP 时追加 `FASTBOOT_DIRECTORY_WIPE_FRP_EXCLUDED`，表明该敏感操作不执行，不能把它暗含在清 userdata 中。选了 cache 却未查明其存在/文件系统时，应由设备预检阻断，不能自动忽略；metadata 的 raw 不适用只能在 erase 真实成功且身份/几何不变后如实记录。

全部格式化依赖、镜像预生成、逐步设备复核、失败停止、写命令边界取消和清数据组结果属于计划/格式化服务验收范围。本目录测试只验证来源展开与证据契约，不以离线候选代替完整后台集成或实机结果。实现背景与主机依赖依据见 [清数据语义研究](fastboot-wipe-research.md)。

## V113 / V114 的参考边界

`MainWindow.xaml.cs:17701 GenerateFlashScriptButton_Click` 只扫描顶层 img/bin，按同名分区直接生成 flash；XAML `:9130` 默认勾选“排除敏感文件”，代码排除 persist、ocdt、fsc、fsg、modemst1、modemst2、persistbak。该入口没有通用双槽展开，也没有末尾自动重启。

`:17828 StartConvertFlashButton_Click` 将 super 与 modem/modem_ab 放在 Bootloader，其余放在 Fastbootd；其中 modem_ab 仍以原别名发送，并没有在这个方法中展开 A/B。`:19060` 是另一处 BAT 解析器对 modem_ab 的特判拆分；`:19533 GetXiaomiFlashTargetPartition` 仅在 SlotA 模式把 `_ab` 改为 `_a`。这些不能作为所有 `_ab` 在所有设备上真实存在的证据。本轮通用双槽映射和普通目录自动重启是明确的 LS 扩展。

V114 末尾真实存在两个选项：清除数据及自动重启。清除数据分支先回 Bootloader，再依次 `erase frp`、`erase metadata`、`erase userdata` 和 `-w`；自动重启分支发送普通 reboot。现代 AOSP 独立 `-w` 会再处理 userdata/cache/metadata，因此参考会重复擦除 userdata/metadata。本模块采用上面的透明去重流程，不能声称命令序列与 Violet 完全相同。FRP 和 cache 各有明确独立选择；仅当选定范围和设备条件全部满足后，后台才可报告该范围完成，不能把 erase 说成 format。

## 导出

`exportFastbootPlanScript({plan,serial,fastbootPath,outputDirectory,signal,onProgress})` 仅接收后台保存且校验过的计划。公共计划服务负责 planId/hash、有效期、确认、选择门槛与来源复核；helper 不接受任意命令文本。无需连接设备或旧 inspection，用户可手填准确 serial。当前支持 flash、Bootloader/Fastbootd 阶段切换及可选末尾 system/recovery reboot；仍拒绝 erase、format、set-active、OEM/flashing、动态分区创建/删除和中途进入 system/recovery。新增目录清数据不自动扩大离线脚本导出范围。

多阶段与明确双槽导出的完整接口、阶段检查、超时和真实 PowerShell 验证边界见 [Fastboot 脚本导出说明](fastboot-script-export.md)。下面保留通用产物与核查约定；具体导出能力以该专门文档为准。

输出使用新独立 `Fastboot_<时间>_<随机标识>` 目录，包含真正的 `flash.bat`、固定 `runner.ps1`、可核对的 `manifest.json`，不复制镜像。输出须位于来源外、同一卷，以保留相对引用并避免导出污染来源成员快照。Fastboot 使用本机固定 `.exe` 路径与导出时 SHA-256，工具缺失或更新后需重新导出。文件名中的空格、单引号、`&`、`%`、`!` 作为路径数据处理，不拼成命令。

BAT 启动 Windows PowerShell 子进程；ExecutionPolicy Bypass 仅作用于该进程，不修改用户或机器执行策略、注册表或配置。固定 runner 不使用 Invoke-Expression，不解释来源脚本，使用 Windows 原生命令参数。所有检查在运行时重做，旧 inspection 不提供运行授权：

1. 核对清单摘要、来源成员清单、所有顶层普通文件 SHA-256 与长度、工具摘要与链接边界。读取流以 FileShare.Read 持有整个执行期，阻止普通写入或替换来源。
2. 仅匹配明确 serial，要求 getvar serialno 一致，product 完全一致、unlocked=yes、已知模式及明确 0 槽或 2 槽布局。保留计划中的 anti 上限与 CRC=1 守卫。
3. 每个阶段开始前，为该阶段全部选定镜像查询 has-slot、当前槽、实际分区、is-logical、容量；未知、模式不符、重复实际目标、超容量均拒绝该阶段所有写入。无后缀的槽位分区固定为此刻解析出的 `_a/_b`。未来阶段保持 pending，不在错误模式猜测几何；真实进入对应模式后才做完整预检。明确双槽组必须分别核实 A/B 两槽，再写第一槽。
4. 用户必须准确输入 `FLASH <serial>`；输入不符不发送重启或写入。模式切换只关联原 serial，并核对产品、锁状态、槽位、anti/CRC。每一步发送前再次核对身份、几何与所有文件摘要。失败后不发送下一条或末尾重启，先前阶段已完成的写入仍保留。
5. 写命令等待自然结束，无写入超时或自动 kill。非零、FAILED、Fastboot error 或缺少明确 OKAY 都不能记为成功。每次运行另存新的 `run-<GUID>.json`，发送前记录 uncertain，成功后才改 success；后续未发命令不会伪装成完成。

返回 `{directory,batPath,runnerPath,manifestPath,files:[{name,path,sha256,bytes}],warnings,planId,planHash,serial,status:'complete',cancelled:false,cleanup:{status:'retained',reason}}`。只有 complete 表示三个文件已发布。导出失败或取消若已创建目录，`error.exportResult` 保留真实路径、已写文件列表、`status:'failed'|'cancelled'`、cancelled 与 cleanup；不静默删除残留。尚未创建输出的输入校验失败没有残留。每次发布前后核对新目录 dev/ino、普通目录属性和 canonical 路径；目录被改名或替换时 `directoryChanged:true`、已有 `files[].pathVerified:false`，明确原路径不再证明文件所在位置，不向替代目录继续发布。BAT 最后发布，发布后的迟到取消仍返回完成，避免可运行产物被误报为未生成。

## 证据与限制

参考代码：`MainWindow.xaml.cs:17701`（目录生成 flash.bat）、`:17828`（解包目录分阶段）；参考功能范围被保留，但未复制其忽略写入失败与未绑定设备的执行方式。

首轮离线验证记录：目录模块 8 项，包括真实 Windows junction 拒绝、目录变更、重名/别名排除与实际 Payload 报告形状；导出模块 13 项，除静态产物与输出目录 junction 替换检查，还在 Windows PowerShell 中运行**实际生成的 runner**，唯一可调用的工具是测试现场编译的固定 C# 假可执行文件，无 USB、ADB、Fastboot 或真实手机访问。覆盖槽位解析后 argv、路径特殊字符、整批几何拒绝、产品/锁/未知槽/重复 serial/getvar 冲突、anti/CRC 严格守卫、确认失败、来源/清单变更、失败停止和 uncertain 记录、后续几何变化、零退出但没有 OKAY、取消发布边界。

同日新增双槽/自动重启后，目录定向测试扩大到 23 项并全部通过；新增覆盖显式来源列表、默认关闭、原 `_a/_b` 不扩大、`_ab` 的明确展开、映射冲突整组排除、同图两步可信来源、OTA 报告原名绑定、阶段顺序、敏感项保留保护、末尾重启及空计划不重启。测试只读取本地临时目录，不访问手机。双槽真实设备门槛及执行结果由批量计划服务的独立测试负责。

同日新增清数据来源展开后，目录定向测试为 31 项并全部通过。新增 8 项覆盖旧 shape 兼容、缺省不清数据、FRP/cache 四种组合、Bootloader 阶段及去重顺序、OTA/双槽/末尾重启组合、metadata 保留条件候选而不发明设备事实、空目录无破坏性独立计划、严格布尔/未知选项拒绝。导入进度只统计镜像候选数，不把清数据或重启算作已处理镜像。全部使用本地临时文件，无设备操作。

Fastboot 的成功输出不是分区回读摘要验证；脚本与本地清单也不是厂商签名证明。应用内执行和导出脚本均须进入每个实际模式后核查对应阶段，不能把未来阶段提前显示为已验证。运行脚本期间用户强行结束控制台、系统断电等不能保证设备命令自然结束；发送前的 uncertain 记录用于如实保留此类不确定结果。没有实机刷写验证，不宣称型号兼容性。
