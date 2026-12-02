# VioletToolBox 功能补齐进度

## 目标与边界

本任务目标仍是完整覆盖 [135 项参考能力](violet-feature-inventory.md)、保留 LS 既有功能，并按 Miuix 冰蓝组件模式完善生产交互。当前未完成整体目标。每项最终验收遵循 [差异矩阵](violet-parity-roadmap.md)，不得将本页阶段进展替代全量验收。

## 2026-10-04 第一组开发记录

- 两个仓库实际服务、可达入口、隐藏流程及依赖已对照整理。修正了增量 OTA、OCDT、LUN 格式化和手动 EDL Auth 等参考说明与实现差异。
- 新增 Miuix 模式 React 组件、冰蓝样式、工具中心检索和直达导航；保留设备标签、任务栏及既有真实工作台。
- ADB 快捷工具包含 DDR 信息、USB 模式、固定设置页/按键、DIAG、MIUI USB 配置及备份恢复、小米更新器冻结恢复、ADB 服务和临时目录修复。操作条件和 Root/品牌范围可见。
- Fastboot 新增分区读取、诊断、切槽、临时 boot、明确协议锁/解锁、擦除和格式化。命令绑定原设备；拒绝未知动作/无确认写入，解析失败与未知事实不作为成功。
- 任务排他扩展到新操作；ADB 服务重启影响所有设备，阻止其与传输/投屏重叠。
- 本轮修复 Vite 监听外部参考仓库生成的 DLL 而触发 EBUSY 崩溃的问题，外部依赖目录不再参与前端热更新监听。

## 2026-10-04 文件、应用与 OCDT 接入

- 文件管理新增共享存储内的重命名、复制、移动和新建文本。目标在打开对话框时固定；默认保留同名两份，拒绝同名重命名，文本按 UTF-8 字节数限制为 1 MiB。
- APK 导出保留 base 和全部 splits，记录来源设备、用户、版本、尺寸和 SHA-256；传输前后检查来源与安装状态，失败清理仅限本次产物。系统应用操作需要高级选项和具体包名确认，服务默认继续拒绝。
- 固件工具增加 OCDT 分析、生成和完整备份。提供 128 KiB/8 MiB、三个标准变体、来源配置与 OSIG 保留；新镜像构造与整文件备份分别呈现，原文件只读且现有目标拒绝覆盖。
- OCDT 已加入真实桌面接口、统一任务和取消。项目号、SHA-256、结构错误及签名警告在界面展示；不把有签名字节说成验签通过，也不据项目号推断可刷机型。
- 独立审查发现并修复发布成功后清理失败误报失败的问题。清理失败随成功结果作为警告；发布前主错误保留，已发布文件不会因稍后的取消被描述为未生成。
- 任务栏修正离线任务的取消入口，以及同名但不同设备任务被错误合并的问题。窗口缩至 900px 以下自动收起任务栏；用户仍可展开查看，任务状态保持。

## 验证记录与限制

Root 分区读取也已接入 ADB 工作台：先枚举 `su` 可读的 by-name 块节点，交叉核对 major:minor、sysfs、逻辑块大小与容量；确认计划在 5 分钟内、同一设备且单次使用。备份直接通过原始二进制流写入本机独立目录，读取前后重新检查身份与几何，记录 SHA-256 与完整/部分/取消结果。通过 mountinfo 判定直接挂载；未挂载不等于静止数据。该实现尚不包含 Root 分区写入/擦除、物理盘 GPT 和完整 TWRP 支持。

- 初次服务与 IPC 定向测试：35/35 通过（尚不含后续文件/应用扩展）。Fastboot 17 项新测试及原有 10 项 Fastboot 回归通过。
- 首次网页生产构建成功，保留 Sites 所需输出；这是本地构建，没有发布网站。
- 首次全套回归：349 项，335 通过、4 失败、10 跳过。4 个失败发生在测试创建 Windows 符号链接时的 EPERM（QFIL 1 项、工具目录迁移 3 项），尚未进入被测路径；跳过项是缺少外部工具/打包产物，不能记为通过。原始日志：`external/validation/core-tests.log`。后续变更需针对性复验。
- 当前缺少 `tool/` 及构建所需的部分外部资源，未进行连接手机、Root、刷写、回锁、数据擦除或安装器验证。不得将 mock runner 测试描述为硬件支持完成。
- 实际界面审查和 Miuix 对应关系见 [交互设计与截图记录](miuix-interaction-design.md)。本轮只检查对应页面和流程，不声称完整可访问性合规。
- 文件/应用扩展及相关回归 44/44 通过，包含在本地临时目录实际执行设备文件脚本、中文/引号路径、递归复制、变更检测和 Windows junction 越界拒绝；这不等价于 Android 真机验证。
- OCDT 模块 18/18 通过；连同 IPC 契约、任务排他与结果绑定，共 29/29 定向检查通过，日志 `external/validation/ocdt-integration-tests.log`。包含清理错误与取消的真实文件故障注入。
- 浏览器已检查 1024px 和 860px 布局边界、任务栏收起/展开、OCDT 布局与 OSIG 选项约束、无桌面接口时禁用执行。860px 截图：`external/validation/ui-new/03-ocdt-narrow.jpg`。
- 真实 Electron 44.0.0 / Windows x64 主进程 OCDT IPC 冒烟全部 9 组通过，使用真实注册处理器和服务，验证取消/同名输出/陈旧来源 hash/错误序列化/任务清理。脚本：`node scripts/smoke-ocdt-ipc.mjs`；报告：`external/validation/ocdt-ipc-2026-10-04T12-44-54-822Z-67b196ab.json`。未创建窗口或调用设备工具，不代表 renderer/preload 跨进程端到端已验证。
- UI 审查另修复损坏 TDCO 无项目号字段时的渲染异常；确认生成后立即返回页面，使后台任务的取消入口可达。
- Root 分区服务 16/16 通过，包含实际本机子进程传输 NUL/全字节值、短/超量输出、取消、超时、计划过期/身份变化、清理失败警告。连同 IPC 契约/任务互斥/显示逻辑 29/29 通过，日志 `external/validation/partitions-integration-tests.log`。没有读取真实手机分区。
- 接入上述功能后的全套回归：401 项，387 通过、4 失败、10 跳过。失败仍是同四个 Windows symlink 测试在创建 fixture 时 EPERM；没有通过跳过测试或放松检查掩盖失败。日志：`external/validation/core-tests-final.log`。生产构建及 Sites 输出检查通过；没有生成新版安装器、发布或推送提交。
- 浏览器完成全页面重载后未发现新的控制台错误；Root 搜索直达正确标签，无设备时扫描与备份禁用。界面截图：`external/validation/ui-new/05-root-partitions.jpg`。开发热更新期间曾出现 Context 失配错误，完整重载后未再出现；不将热更新过程描述为无错误。

## 2026-10-04 批量计划、投屏与旋转接入

- Fastboot 新增批量刷写分段页和工具中心入口，支持 BAT 或手工多镜像输入、顺序编辑、重要分区保护、清数据/锁状态单独开放、实际分区预检和一次确认。离线整理不依赖已安装 Fastboot。
- BAT 只转换为固定结构，不执行脚本或包内程序；保留 product、anti 和 CRC 条件。镜像/脚本文件路径、hash、设备身份、实际槽位、容量和模式在发送前重新核对。raw/sparse 容量不符不会通过确认放行。
- 写入任务在已发命令自然结束后响应取消，不在写入中杀进程；任一步失败停止后续清数据、回锁和重启。主进程向前端保留 success/failed/skipped 执行记录，切换设备不会改变计划目标。
- 投屏新增自定义/10 类有序设备标题、独立窗口宽高/坐标、视频缓冲、采集方向及 10–120 FPS。修正参考缓存滑块实际未接入参数的记录；LS 视频缓冲是功能扩展。准备标题时可取消原任务，避免与启动锁冲突。
- 快捷工具增加固定 Android 用户的旋转设置，读取旧值、按屏幕自然方向映射、写后回读并在部分失败时恢复。错误恢复详情和原设备/用户经 IPC 保留到结果页与任务记录。
- 界面采用现有 Miuix 模式组件；检查了 860px 窗口、关闭的默认破坏性选项、标题字段排序和无桌面桥时禁用操作。修复 provider 热更新导致 Context 失配的问题。
- 93 项定向检查全部通过（45 项 BAT/批量服务、30 项投屏/旋转/辅助操作、14 项任务与 IPC 契约、4 项 Sites）；日志 `external/validation/batch-mirror-integration-tests.log`。
- 真实 Electron 44.0.0 / Node 24.18.1 主进程批量接口 10 组冒烟通过，覆盖权限门槛、原目标绑定、伪造序列号、部分失败、边界取消、过期/单次令牌与任务清理。报告 `external/validation/fastboot-plan-ipc-2026-10-04T13-13-05-691Z-b50bfbae.json`。设备读写全部模拟，实际工具调用 0，不代表 renderer/preload 跨进程或真机已验收。
- 最终全套回归 459 项：445 通过、4 失败、10 跳过。4 项仍是既有 QFIL/工具迁移 symlink fixture 的 Windows EPERM；10 项缺少外部工具或发布产物。日志 `external/validation/core-tests-batch-mirror.log`。生产构建成功，`git diff --check` 无格式问题；未修改权限或放松测试。
- 明确剩余：当前批量计划不能自动跨模式继续、处理动态分区创建/删除/resize 或解释 `_ab` 厂商别名；小米全部脚本、DM 校验、欧加整包与模式调度仍在矩阵内。没有执行真实手机写入、生成安装器或发布。

## 2026-10-04 Recovery 分区与跨模式刷写接入

- 参考仓库再次执行快进同步，仍为 main / 4018e635ab7846556f9861711de7e5cd47464b5c；路径为 external/reference/VioletToolBox，没有替换或嵌入主项目源码。
- ADB discovery 将实际 recovery 状态呈现为已连接的 Recovery；总览提供分区入口，普通 Android 应用/投屏保持各自运行条件。重启工作流区分 device 与 recovery，旧模式仍在线时不误报切换成功。
- 分区工具先选访问方式和目的，su 与 Recovery 直接 Root 分别核查；扫描升级完整块拓扑、holders/slaves/子分区和 Root/init 两个挂载命名空间。备份方案固定访问模式、启动身份和几何。
- Root/Recovery 原始镜像写入、全分区写零加入真实服务/IPC/UI。每项列明块节点、容量、镜像 hash、重要分区保护和操作范围。写入前复核源与设备，设备端固定 fd、fsync 并回读 SHA-256；部分成功、写入未确认、未执行和清理延迟分别保留。不能把擦除叫作格式化或安全销毁。
- 复查补上 /proc/swaps 独立门禁：活动交换分区及其关联后端、交换文件和无法验证的证据均阻断写入。完整且独占、未挂载的 dm 目标可用；不通过一律禁用 dm 简化能力。仍未提供 Sparse 展开、任意挂载命名空间证明或内核独占锁。
- Recovery ZIP 作为独立操作，无需扫描分区或 Root，只向固定 /sdcard 传输。重名另存；每阶段核对原设备、Recovery 状态与启动身份，变化后停止且不向身份不明的设备清理。页面展示逐项失败和暂存文件信息，明确没有安装 ZIP。此传输仍为尺寸校验，非远端密码学 hash 校验。
- Fastboot 批量计划支持 Bootloader↔Fastbootd 阶段。初始核查保留后续分区容量为未知；到达目标模式后严格匹配同 serial、serialno、product、锁/槽及来源 anti/CRC，再核查完整下一阶段，任一失败不写该阶段。超时/取消不借用唯一候选设备；执行记录保留阶段与真实几何。
- 分区写入和批量写入进行中，应用退出会等待当前步骤与校验完成；服务层也独立拒绝全局杀进程。修正重复退出事件绕过拦截。任务取消仍在当前已发步骤自然结束后停止后续项。
- 检查结果显式 canExecute/canInspect=false 时，任务栏显示需查看失败；uncertain 不会变成成功或干净取消。页面实例标识阻止切走再切回、旧异步检查回填后复用确认，草稿和执行结果仍保留。
- 定向服务证据：扫描/备份 23 项、写入 20 项、Recovery ZIP 16 项、既有共享文件 10 项、Fastboot 解析/计划 62 项通过；固定设备脚本另做语法检查，未执行设备命令。
- 真实 Electron 主进程写入接口 11 组通过，报告 external/validation/adb-partition-write-ipc-2026-10-04T13-45-01-406Z-6ed1694f.json；跨模式批量接口 12 组通过，报告 external/validation/fastboot-plan-ipc-2026-10-04T13-44-02-527Z-df635f1c.json。均为生产服务与注册回调、全部设备 I/O 模拟，不是 renderer/preload 跨进程端到端或真机认证。
- 全套回归 526 项：512 通过、4 失败、10 跳过。失败仍为先前四项 Windows symlink fixture 创建 EPERM；日志 external/validation/core-tests-recovery-phases.log。未改变权限或弱化测试。
- 浏览器复核 860px 布局、访问方式和操作切换、ZIP 无需扫描、无桌面桥时禁止执行。截图 ui-new/09-recovery-partitions.jpg、ui-new/10-recovery-zip.jpg；未注入虚拟设备或执行假成功流程。生产构建与 Sites 输出仍通过，未生成新版安装器。

## 2026-10-04 GPT、Rawprogram 与 Sparse 接入

- 按参考 `BackupBasebandButton_Click` 纠正 V037 范围：实际逐项备份当前分区并跳过 userdata，不是连续物理全盘镜像。新增一键选择整套分区（跳过 userdata），会替换当前选择且不受搜索影响；仍显示全部选择和合计容量。
- GPT 工具独立于分区内容备份，读实际物理盘、512/4096 逻辑扇区、主备 Header/数组，校验 CRC、几何和 GUID。依据 UEFI，未用条目和名称终止符后的残留字节不被误判为损坏，原始字节全部保留。只读范围和实际 SCSI LUN 来源可追溯，不按 sda 字母推算 LUN。
- Rawprogram 是分区备份计划中的可选输出。全部所选镜像完成后，按 dev_t、父盘、分区号、起始字节、GPT 和 LUN 匹配，生成相关主备 GPT、XML、来源清单及摘要。前后新扫描不依赖长备份中已过期的令牌。无法映射项目列明原因；镜像完整不等于 XML 完整，页面和任务栏保留部分完成。
- 新增离线 Sparse 页面，检查完整镜像后显示输入/展开容量和双 SHA-256，再保存 raw 与来源清单。RAW/FILL/DONT_CARE/CRC32 块均解析，留空区域明确填零。Root/Recovery 写入复用展开能力，预检以真实目标容量提前拒绝超大 Sparse，原源与临时 raw 分别复核。
- 错误经 IPC 保留 GPT/Rawprogram 结果、Sparse 的实际字节/残留路径/清单异常，以及设备与电脑临时目录的独立清理状态。独立文件任务可取消；当前设备写入仍等待自然结束和回读后再停止下一项。
- 修复两个设备首次并发使用 GPT 时重复创建服务导致令牌丢失的问题。所有延迟初始化共享一次 Promise；工具目录切换与关闭期间禁止旧实例回填缓存，并清理在途实例。GPT scan/verify/backup 和 Sparse 作业都取消并等待自有任务。
- 定向证据：GPT 格式/服务 25 项、分区扫描/备份/Rawprogram 38 项、Sparse 15 项、分区写入 25 项；Registry 生命周期与退出策略 10 项通过。新增 GPT 文件写入/同步后的关闭警告测试，收尾异常不覆盖真实主结果。全部设备输入模拟，不是硬件验收。
- 真实 Electron 主进程 GPT/Rawprogram 12 组通过，最终报告 `external/validation/adb-gpt-ipc-2026-10-04T14-23-00-866Z-5084a50b.json`；Sparse 11 组通过，报告 `external/validation/sparse-image-ipc-2026-10-04T14-17-29-028Z-89d44ccb.json`。生产服务、注册回调和本地文件输出实际运行，设备工具请求为零。两组均非 renderer/preload 跨进程 E2E。
- 最终全量回归 590 项：576 通过、4 失败、10 跳过；日志 `external/validation/core-tests-gpt-sparse-final.log`。四项失败仍是 Windows symlink 样本创建 EPERM；未改变系统权限或弱化测试。生产构建与 Sites 4 项检查通过，保留 Sites 所需输出；未生成新安装器或改变发布版本。浏览器检查 860px 的真实入口、下拉切换、空状态和禁用行为，没有注入虚拟设备或伪造成功。截图 `ui-new/11-sparse-expand.jpg`、`ui-new/12-gpt-backup.jpg`。
- 复核参考 V113/V114：生成器实际输出 flash.bat；OTA 转线刷把 super/modem 放 Bootloader，其余放 Fastbootd。后续需要把来源和设备模式预检接入既有计划，不直接复刻忽略命令失败的执行循环。此两项尚未实现。
- V040 源码核对：Rawprogram 只适合把完整镜像映射到命名 Fastboot 分区，不能直接承接物理 LUN/LBA 语义。参考排除 GPT 与非零文件偏移；同 label 有效项之后遇缺文件项时，参考未撤回前项，LS 应先汇总所有 XML 再统一处理歧义。下一阶段需新增多 XML 来源与逐项 provenance，并将 XML/镜像摘要纳入计划和执行前复查；product 不能从当前设备倒推，Sparse 复用严格展开检查。不把空 filename 转为擦除，也不自动插入模式切换、解锁或回锁。

## 2026-10-04 Rawprogram、镜像目录与 OTA 计划接入

- 参考仓库再次快进同步，仍为 main / 4018e635ab7846556f9861711de7e5cd47464b5c，工作树干净，位于 external/reference/VioletToolBox。
- Fastboot 批量来源新增多 Rawprogram XML、镜像目录和 OTA 输出目录。XML 原字节摘要及声明范围、分区行号保留；两遍处理重复 label、分段、缺文件和范围冲突。GPT 中性跳过，普通排除逐项承认，真实越界或结构错误不可承认。LUN/LBA 始终仅为来源记录，不变成 Fastboot 写入偏移。
- XML、目录成员、提取报告和各镜像都绑定到计划及执行前复查。复用严格 Sparse 全块与 CRC 检查，并核对 Rawprogram 声明的展开尺寸、格式与摘要。目录中的新增、删除或改变，即使不是选中镜像，也会使旧计划失效。
- Payload 成功结果可交给全新批量草稿，不继承旧机型、检查或执行授权。本工具 extraction-report 必须与实际镜像一致；外来解包目录显示来源未验证。OTA 按 super/modem 先 Bootloader、其余 Fastbootd 生成阶段，每阶段仍读实际设备身份、模式与容量；删除必要切换会阻断。
- 离线导出真实 flash.bat、固定 PowerShell runner 和来源清单，无需连接手机；固定用户明确选择的 serial、本机 Fastboot 工具摘要和相对镜像路径。执行脚本先检查全部输入与全部目标，再要求键入 FLASH 加序列号，每步重新核查，任一失败停止。当前支持单模式 flash 与末尾重启；跨模式、擦除、切槽和 OEM 导出明确拒绝，可使用应用内逐阶段执行。
- 导出完整发布才显示成功；取消、写入失败和输出目录被替换分别保留实际证据。目录身份丢失时 UI 明确旧路径未验证，任务日志与 IPC 不丢失这些结果。修复真实后台 targetMode 字段错配造成 Fastbootd 等待文案错误；XML 自带机型条件时无需再次填写。
- 新增来源与导出服务测试 14 项、Rawprogram 29 项、目录 8 项、脚本导出 13 项通过。脚本测试实际执行生成的 PowerShell，只调用专用 C# 假 exe，检查真实 argv、特殊字符路径、全批/逐步预检、anti/CRC、失败停止与 uncertain 结果，不连接手机或调用真实 Fastboot。
- 真实 Electron 主进程接口 16 组通过，报告 external/validation/fastboot-plan-ipc-2026-10-04T14-49-16-304Z-13a3febf.json；新增 XML 变化、目录变化、离线导出及 manifest 生成后取消。实际设备工具请求 0，任务/控制器/在途作业均归零，临时目录已清理。这不是 renderer/preload 跨进程 E2E。
- 全套回归 655 项：641 通过、4 失败、10 跳过，日志 external/validation/core-tests-fastboot-sources.log。四项仍是已有 Windows symlink 样本创建 EPERM，未改变权限或放宽测试；目录/导出定向 21 项日志 external/validation/fastboot-source-export-tests.log。生产构建与 Sites 4 项通过，未修改发布版本或交付安装器。
- 860px 真实页面检查 Rawprogram/OTA 来源、说明与无桌面桥禁用行为，截图 ui-new/13-rawprogram-import.jpg、14-ota-plan.jpg。没有注入虚拟设备，带真实输入的结果/确认完整渲染仍需 E2E。V113/V114 仍缺 _ab 明确映射、更多包适配与完整收尾/导出范围，不能以当前服务与入口宣称全目标完成。

## 2026-10-04 显式双槽与多阶段脚本导出

- 对照参考重新确认：普通目录生成器只有逐文件 flash 与可选敏感排除；OTA 转线刷直接使用 modem_ab 等名称，并可重启或执行清数据组合。LS 本轮增加用户逐来源明确选择的同镜像 A/B 映射，不把 _ab 当作标准物理分区，也不把普通镜像名全部无条件扩展。
- directoryOptions 明确双槽来源基名及默认关闭的 autoReboot。镜像到 A/B 两步带可信 slotConstraint 与原始 Payload 报告名称；选项、同图摘要、阶段和组集合进入计划哈希。重复/冲突映射、已有后缀扩大、叠加别名和任意字段均阻断；敏感分区仍保持默认保护。
- 设备初检即确认双槽布局，即使双槽组在后续阶段也不会让非 A/B 设备先写普通镜像。进入所属模式后，在该阶段首次写入前核对两槽实际容量和属性；每步继续检查原身份、当前槽、来源与几何，不改变活动槽位。半组选中拒绝，整组略过允许并如实记录。
- 脚本导出升级为实际可运行的多阶段 BAT/PowerShell：Bootloader↔Fastbootd、明确双槽及末尾 system/recovery 重启。未来阶段保持 pending，只在固定原序列号回归并确认模式/产品/锁/槽/anti/CRC 后核查其全部目标。读取有界，已发送写入等待自然返回，不因转换等待超时杀掉写命令。
- 清单和运行报告 schemaVersion=2，记录 phases、slotGroups、每步 not-executed/uncertain/success、commandAccepted、modeVerified 与 transition-unverified。A 成功 B 失败明确 partial，第一槽已尝试失败不能称未开始，两个明确成功才称双槽完成。成功仍仅指 Fastboot 返回确认，未宣称设备回读摘要一致。
- UI 在首次整理后列出实际镜像供逐个选双槽，源目录改变清空选择。两槽一起勾选/取消，撤回任一保护时整组清除；结果分别列 completedSlots。末尾重启默认关闭，导出确认注明未来阶段未检查和先前写入不回滚。修正候选过滤，避免显示后端不能接受的叠加/过长/重复名称。
- 定向证据：目录 23 项、双槽服务 11 项、来源服务 15 项、实际生成脚本 21 项通过。脚本先跑 20 项全套，再跑 3 项受影响检查覆盖最后新增项与严格 serial、略过组报告；最后全量回归另记。根端选择/目录/双槽/任务 48 项通过，日志 external/validation/dual-slot-selection-tests.log。
- 最终真实 Electron 主进程 IPC 18 组通过，报告 external/validation/fastboot-plan-ipc-2026-10-04T15-10-13-800Z-eeb6e7d4.json。覆盖双槽部分失败跨 IPC 保留，以及 OTA 多阶段+双槽+末尾重启离线导出。设备工具请求 0，任务/控制器/在途作业 0，临时目录已删除；不是 renderer/preload 跨进程 E2E 或硬件认证。
- 最终全量回归 694 项：680 通过、4 失败、10 跳过；日志 external/validation/core-tests-dual-slot-phases.log。21 项脚本导出测试在此也完整再跑通过。四项失败仍为已有 QFIL/工具迁移 symlink fixture 创建 EPERM，未改变权限或弱化断言。
- 构建与 Sites 4 项通过，保留既有输出约定，未更改版本或交付安装器。860px 界面检查折叠选项、重启勾选/恢复关闭、桌面桥缺失时禁用行为；截图 ui-new/15-dual-slot-options.jpg。未注入假设备；完整有来源/设备结果渲染与实机仍待验收。
- 纠正 V114 台账遗漏：参考清数据实际包含 FRP、metadata、userdata 擦除和 -w；不能把单独 erase 说成格式化，也不能在泛化清数据下隐藏 FRP 范围。该组合和导出中的 erase/set-active/OEM 尚未完成，完整厂商包、其它矩阵项目继续保持待办。

## 2026-10-04 目录刷写后清数据与离线格式化生成

- 目录/OTA 计划加入默认关闭的清数据流程，FRP 与 cache 独立选择。固定切回 Bootloader，将 userdata/metadata 擦除与条件格式化展开成可审阅步骤；采用有说明的去重策略，不将其称为与 Violet 原始重复 erase 和不透明 `-w` 完全相同的命令序列。未选择 cache 时保留范围说明。
- `wipeConstraint` 来源只信任目录导入，全部成员、顺序、所属模式和选择进入计划哈希。清数据须整组选择，数据门槛与 FRP 保护仍独立；半组选择阻断。整组未选明确显示 omitted，已列出的模式切换仍可见，不属于擦除。包含清数据候选的计划不导出脚本，需关闭选项重新整理纯刷写计划。
- 新 `FastbootFormatService` 在该阶段首个擦除前准备全部 ext4/f2fs 空文件系统镜像。固定 argv 和本地生成器/配置/动态依赖证据，检查暂存空间、Strict Sparse 结构、展开容量、摘要和文件系统超级块；生成失败、缺依赖、类型或几何不符都先停止。真实设备报告 raw 的 metadata 只擦除，格式化项明确 not-applicable；其它不支持类型不暗自降级。
- 长时间生成后再次核对整个阶段身份和所有目标，随后每步继续复核原 serial/product/模式/锁/槽、真实容量、文件系统、snapshot 状态、下载和块几何及本地输入。明确 `-S` 上限交给 Fastboot 分片，不因整幅 Sparse 文件超过单包上限而拒绝。snapshot 未明确 none 时阻断，未增加未知型号的放行规则。
- 结果保留逐分区 formatted、erased-only、erased-but-not-formatted、未开始和整组未选；擦除成功但格式化失败停止后续重启。取消等待已发设备命令自然结束，清理异常作为附加记录不掩盖主结果。IPC、任务和页面保留生成失败前产物、清理状态和组结果。
- 官方 Windows Platform Tools 37.0.1 实际下载至隔离验证目录，包 SHA-256 为 `45f4d63113e895ebde0c90f194099a4676b6ac653bd28d54314a9e022bbc1a99`。使用真实 mke2fs 1.47.2、f2fs-tools 1.16.0 在中文及空格目录分别生成 256 MiB 空文件系统；Strict Sparse/超级块容量/文件摘要复核与 owned 目录清理通过。包内容前后未变，Fastboot/设备命令为 0。报告：`external/validation/fastboot-format-official-20261004-233201/validation-report.json`。这是生成器的离线实测，不是手机格式化或设备兼容证据；未替换应用工具目录、安装器或版本。
- 生产 UI 将清数据与双槽/重启偏好分开折叠展示，说明 FRP/cache 范围和 raw metadata；撤回权限自动清除整组选择，换目录或新 Payload 草稿清空清数据选项。结果区显示实际影响及空文件系统准备/清理详情。860px、1400px 预览检查开关、附加范围清空、无桌面桥禁用，最后恢复关闭及默认视口。截图 `external/validation/ui-new/16-wipe-scope-options.jpg`、`17-wipe-desktop.jpg`；未向生产页注入假设备。
- 定向验证：目录 31 项、计划原有与新增清数据 80 项、空文件系统服务 17 项通过。根端选择/任务/API/IPC 契约 26 项通过；最终补充单分区准备进度文案后任务测试 10 项再次通过。生产构建 6261 模块成功，保留 Sites 所需三个输出；Sites 4 项通过，diff --check 无格式问题。
- 最终真实 Electron 主进程 IPC 22 组通过，报告 `external/validation/fastboot-plan-ipc-2026-10-04T15-37-24-979Z-d9ee6dab.json`。新增原子组/FRP 门槛、raw metadata 成功分流、格式化失败保留已擦除、生成失败及 snapshot 活动不发擦除、失败不重启、清理告警字段保留。主进程使用真实服务和注册回调，设备和生成器为隔离假件；本机实际生成器另见上述官方工具报告。设备工具请求 0、残留任务/控制器/在途作业 0、测试临时目录已移除；不是 renderer/preload 跨进程 E2E。
- 全量回归 735 项：721 通过、4 失败、10 跳过。日志 `external/validation/core-tests-fastboot-wipe.log`；失败仍为既有 `qil.test.mjs:1174` 及 `services.test.mjs:933/951/972` 在创建 Windows symlink fixture 时 EPERM，没有改系统权限或弱化断言。外部发布工具/产物相关的跳过项不能算通过，未生成或交付安装器。
- 整体目标仍未完成：完整厂商包/平台兼容、renderer/preload 跨进程交互、真实手机及安装器验证、其它差异矩阵能力继续保留原范围。当前只支持明确 ext4/f2fs 和 raw metadata 的清数据策略，不宣称账号解除、安全销毁、挂载或开机验证。

## 2026-10-04～05 Super 离线分析、提取与构造

- V109 接入实际 `super_def` 导入、LP 格式编解码与 `SuperImageService`，生产固件页和工具搜索可进入。明确选择定义与固件根目录；严格解析数值、分组、空分区与来源路径，拒绝缺图、歧义、越界、未知字段及不支持的布局，不把无效大小降成零或自动扩大分区。
- 从 raw 或 Android Sparse 完整 Super 分析所选元数据槽位，校验几何、主备 metadata、表范围、逻辑/物理 extent、分组容量及 SHA-256。新增独立选择提取功能，LINEAR 按实际范围读取，ZERO 明确填零；空分区生成零长文件。旧 QIL `super-metadata.mjs` 保持不变。
- 构造标准单块设备布局，支持 raw/Sparse 分区来源、声明容量内补零及真正的空分区。写出全部几何/槽位主备后，重新读取产物，逐项核对 metadata 与来源加补零的分区摘要。预检令牌有期限且执行单次消费；源文件变化阻断，已有输出不覆盖。多盘/retrofit suffix/非零 alignmentOffset/metadata-only Super 和厂商私有布局不能假称兼容。
- 输出新建归属目录，保留实际完整、未完成和未开始记录。Sparse 空间估算按写入粒度计算实际可能出现的 RAW 区间；发布前后绑定已校验文件身份与内容，源/目录/标记/清单变化均停止或标出无法确认。IPC、预加载桥、任务日志与页面保留逐项路径、实际字节、摘要、清单错误和清理警告；取消等待本地任务收尾。
- Registry 为 Super 延迟共享单实例，退出/工具目录切换会取消并等待自有作业。独立审查复现并修复“后续服务拒绝目录切换，已停止实例仍缓存”的问题：每个服务成功停止后立即移出缓存，失败后恢复工作时允许重建。设备写入门槛与退出策略未放宽。
- LP 19 项、定义导入 26 项通过；LP 另有 5 项 AOSP 官方函数交叉验证，覆盖 10.0/10.1/10.2 的主备 metadata 读取和逐字节重编码，包含固定独立向量与损坏 SHA 负例。报告 `external/validation/lp-format-a3b721a/cross-check-report.json`，完整来源/构建/哈希见 [LP 文档](lp-image-format.md)。它是原始 AOSP 内存 reader/serializer 加 Windows 宿主适配，不是完整 lpdump/lpunpack，也不证明文件系统或设备兼容。
- Super 服务 20 项与上述 45 项合计 **65/65** 通过，含 raw/Sparse 输出完整重读、独立官方 LINEAR/ZERO 向量、取消实际字节、源/输出替换、真实 junction、Windows 名称、过大 raw 与 1 TiB Sparse 对 8 KiB 容量的提前拒绝（零展开进度）。根端接口/预加载/任务/生命周期 **30/30** 通过。服务边界详见 [Super 服务文档](super-image-service.md)。
- 最终真实 Electron 主进程 IPC **17/17** 通过，报告 `external/validation/super-image-ipc-2026-10-04T16-12-17-885Z-288a0765.json`。实际服务与本地文件执行 raw/Sparse 构造、slot 0/1 分析/提取、摘要/过期/释放、源变化、空间不足、取消后完整/部分/待执行记录、互斥和 shutdown。设备工具请求为 0，任务/控制器/在途/服务计划与检查缓存全部归零，测试目录身份核对后移除；仅捕获真实主进程注册回调，不是 renderer/preload 跨进程 E2E。
- 最终全量回归 **805 项：791 通过、4 失败、10 跳过**，日志 `external/validation/core-tests-super.log`。失败仍为 `qil.test.mjs:1174`、`services.test.mjs:933/951/972` 创建 Windows symlink fixture 时 EPERM；没有弱化断言或修改系统权限。生产构建 6262 模块通过，Sites **4/4**，diff --check 通过；保留所需 Sites 输出。参考仓库再次同步确认 main 无修改，HEAD 仍为 `4018e635ab7846556f9861711de7e5cd47464b5c`。
- 浏览器检查了真实生产页的空状态、元数据说明、方向键切换、无桌面桥禁用和两种宽度。另在 `external/validation/super-ui-render-lkCa52` 生成 8 MiB 人工样本，真实服务完成 Sparse 构造、重分析、三分区提取，并捕捉取消后 `[completed, cancelled, pending]` 记录；这些真实记录在明确标识的隔离 React harness 检查路径、补零、空分区、回读校验与取消状态。不是生产页假设备注入，也不是 renderer/preload 跨进程 E2E。截图 `ui-new/18-super-build-narrow.jpg`、`19-super-build-desktop.jpg`、`21-super-cancel-result-fixture.png`、`22-super-extract-result-fixture.png`；控制台 error 为空，验证后恢复默认 viewport 并关闭隔离页。
- 截至 2026-10-05，V109 的清理与 XML 搬移尚待实现。

## 2026-12-02 Super 构造后整理复核

当前源码已接入这两项可选操作。Windows 测试覆盖了执行前取消后重新审阅、执行中取消、部分完成时保留结果、构造凭据失效后的页面状态。完整厂商固件兼容性仍需单独验收。[Super 服务文档](super-image-service.md)

## 仍需完成

以 135 项矩阵为权威待办。重点包括 Root/TWRP、GPT/XML/Sparse 真实环境及完整交互链路验证、Rawprogram 与镜像目录/OTA 真实包兼容、擦除/格式化组合与完整厂商包映射、欧加全量/售后与模式转换、EDL 其余操作、脱机补丁/AVB/GKI、OFP/OPS/Super、可恢复下载、ROM 资源与降级助手、媒体/通讯录备份，以及整体设备、外部资源和安装包验证。已增加入口与服务的能力仍需端到端和真机验收；全功能目标尚未完成。
