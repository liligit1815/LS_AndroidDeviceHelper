# LS AndroidDeviceHelper 功能基线与扩展边界

审查日期：2026-10-04。基线版本：1.0.8；基线提交：`1b316f535292567ccc8714febf0b58082d98f3d0`。本文记录扩展开始前的实际源码，不以 README、菜单名称或历史截图代替功能证据。后续实现应保留本基线，并在差异矩阵中更新交付状态。

参考项目位于 `external/reference/VioletToolBox/VioletToolBox/`。下表中的 `Violet/` 均指该目录。完整参考功能盘点由独立的参考项目分析补充；本文重点回答 LS 当前真正具备什么、哪些服务只有部分入口、哪些需要新增。

## 1. 当前架构

| 层 | 事实与入口 | 扩展约束 |
| --- | --- | --- |
| 生产界面 | `src/production/main.jsx` → `App.jsx` → `RuntimeProvider`；React 19 + Vite 6 + Tabler 图标 | 生产功能只接真实 bridge；独立 `src/prototype/` 不得连接 IPC |
| 页面 | `App.jsx` 的 `navigation` 为设备总览、ADB、Fastboot、9008、模块、固件、设置；ADB 子页为文件、软件、无线、投屏 | 保留设备横向标签；点击任何设备标签回设备总览；单设备手动刷新需等所有来源成功后才选中 |
| 交互状态 | `runtime.jsx` 的 `useDraft` 按设备 ID 保存草稿；`confirm` 捕获目标副本并在执行前检查在线/模式；`run` 记录任务结果 | 新操作应捕获设备、参数、输入文件的快照，不能等确认后重新读取当前选择 |
| IPC | `desktop/preload.cjs` 的冻结 `androidDeviceHelper` 对象；`desktop/ipc.mjs::registerIpcHandlers` 注册精确频道 | 只暴露明确功能方法，不向网页暴露任意进程/任意主机 shell 执行 |
| 服务 | `desktop/core/service-registry.mjs::ServiceRegistry` 懒加载 adb、files、resources、apps、modules、payload、capture、apk、fastboot、scrcpy、qil | 新能力适合独立服务，主进程仍统一控制任务和退出清理 |
| 外部工具 | `tool-resolver.mjs::WINDOWS_TOOLS` 固定 ADB、Fastboot、scrcpy、QIL、Payload Dumper 路径 | 当前只支持 Windows 11 x64；新工具必须有来源/版本/许可证/准备和校验流程 |
| 任务 | `task-coordinator.mjs::TaskCoordinator` 同设备文件/应用/模块/重启互斥；Fastboot 同设备互斥；EDL 全局互斥；最多 5 个指定占槽任务 | 新任务类型必须加入正确互斥集合；前端禁用按钮不是后端互斥的替代 |
| 运行安全 | `command-runner.mjs::runCommand` 使用 argv 数组、`shell:false`、`windowsHide:true`，支持超时、取消、有限日志 | Android shell 仍需专门转义；保持文本错误检查，不能仅依赖进程返回码 |
| 桌面隔离 | `desktop/main.mjs` 开启 `contextIsolation:true`、`nodeIntegration:false`、`sandbox:true` | 浏览器预览无 bridge 是正常行为，不能填入假设备冒充真实连接 |

## 2. 已实现且有生产入口

| 功能族 | 当前用户入口与行为 | 后端证据 | 与 Violet 的关系 |
| --- | --- | --- | --- |
| 设备发现 | 顶栏刷新，并行发现 ADB/Fastboot/9008，保留各来源错误和逐源结果 | `src/lib/desktop-api.js::discoverDevices`；各服务 `listDevices`；`desktop/ipc.mjs::withWindowsUsbTopologies` | 已覆盖基础发现；LS 有多设备横向选择和显式目标绑定 |
| 设备信息 | 总览一张双列面板，品牌/机型/API/SoC/架构/产品/构建/序列号/槽位/锁状态/屏幕/内核等 | `Overview.jsx`；`adb-service.mjs::getDeviceInfo`；`fastboot-service.mjs::getDeviceInfo` | 大部分基本属性已覆盖；Violet 另有 SELinux、信息导出等细项 |
| 实时资源 | CPU、核频、内存、存储、电池温度/充电、运行时长，2 秒采样，可暂停 | `Overview.jsx::Resources`；`adb-resources-service.mjs::snapshot/collect` | LS 已有真实采样且逐指标区分 unavailable/warming，不能换成随机指标 |
| 重启 | 总览 `RebootMenu`，ADB 系统/Recovery/Bootloader/Fastbootd/受约束 EDL；Fastboot 四种重启 | `adb-service.mjs::reboot`；`fastboot-service.mjs::reboot`；`src/lib/reboot-workflow.mjs`；`edl-entry-policy.mjs` | Violet 还提供 sideload/关机/Fastboot OEM EDL；当前 LS 未提供这些额外动作 |
| 跨模式关联 | 重启前后按已捕获身份/USB 拓扑进行关联，无法唯一判定时不猜设备 | `device-association-service.mjs`；`reboot-detection.mjs`；`reboot-workflow.mjs` | 后续自动 Root/刷机流程应复用此机制 |
| 文件浏览 | ADB → 文件管理；路径导航、公共目录、搜索、隐藏项、选择、刷新、新建文件夹、删除 | `FileManager.jsx`；`adb-files-service.mjs::list/mkdir/remove` | 目前仅 `/sdcard` 共享存储，Violet 有 Root 系统区、重命名、新建文件、图片预览 |
| 文件传输 | 多文件导入、文件/目录递归导出，冲突保留两份/覆盖/跳过；任务取消与部分失败 | `adb-files-service.mjs::push/pull` | LS 已实现安全临时文件和字节数验证；缺电脑文件夹整目录导入、可视缩略图等细项 |
| 软件管理 | ADB → 软件管理；按用户空间查看用户/系统/停用应用，查询详情/图标/签名，批量启动/停止/启用/停用/清数据/卸载 | `SoftwareManager.jsx`；`adb-apps-service.mjs::list/detail/act` | 系统应用的停用/清数据/卸载被明确阻断；Violet 有系统应用操作和 APK 导出，不能视为等价完成 |
| APK 安装 | 软件管理 → 安装 APK；读取名称/版本/签名；覆盖、降级、测试包、运行时权限、安装后启动、目标用户 | `ApkService::inspect/inspectInstalled`；`AdbService::installApk` | 当前一次单个 APK；Violet 文件区支持顺序批量 APK 安装。签名不一致阻断、自动启动失败保留“安装成功但启动失败”状态 |
| 无线 ADB | ADB → 无线连接；配对码配对、IP/端口连接、断开、收藏端点 | `Wireless.jsx`；`AdbService::pair/connect/disconnect`；`wireless-favorites.js` | 基础已覆盖；列表不能存储配对码作为长期凭据 |
| 投屏 | ADB → 投屏控制；启动/停止、分辨率/FPS/码率、音频/剪贴板/常亮/置顶/全屏/方向，返回/主页/多任务/电源/长按电源/音量/静音/旋转/全屏 | `Mirror.jsx`；`ScrcpyService::start/stop/control/reconfigure`；`buildScrcpyArgs` | 主要控制已覆盖；旋转/全屏通过重开窗口实现。Violet 另有自动投屏、贴靠虚拟键条、设备属性标题、自定义窗口缩放/位置 |
| 截图 | 投屏页会话控制保存到选中电脑目录 | `AdbCaptureService::screenshot` | 能力存在；UI 当前要求投屏会话 ready 才启用，独立截图可改善入口 |
| 模块 | 主导航模块管理；Root 授权检查、Magisk/KernelSU/APatch 管理器选择、列表/检索、启停/移除、ZIP 检查安装、通过手机管理器打开 WebUI | `Modules.jsx`；`AdbModulesService::check/list/act/install/openManager`；`inspectModuleZip` | 核心已覆盖；Violet 的隐藏环境组合安装/配置不是 LS 现有模块管理的等价能力 |
| Fastboot 单镜像 | Fastboot 工作台；分区、槽位 current/A/B/both、镜像；检查容量/稀疏展开大小，再二次确认写入 | `Fastboot.jsx`；`FastbootService::inspectFlash/flashPartition`；`resolveFlashTargets` | 仅单镜像功能，不能将工作台名称等同可视化完整 Fastboot 分区管理 |
| 9008 校验 | 9008 工作台先选机型/内置或自选 Programmer，真实 Sahara/Firehose 检查；失败/运行状态按设备保留 | `Edl.jsx`；`QilService::probe/requireVerification`；`verifyEdlDiscoveryIdentity/verifyFirehoseFacts` | 保留精确匹配、存储和完整几何门槛。NX809J EDL CID 规则仅适用该型号，不可扩大成通用授权 |
| 9008 分区表 | 读取真实 GPT 与 dynamic super 元数据、按名称搜索 | `QilService::scanPartitions`；`super-metadata.mjs`；`mapLogicalSuperPartitions` | 已实现物理和逻辑分区，不需要从零重写 dynamic super 解析 |
| 9008 备份 | 选择可备份分区、选择目录、生成独立备份包、SHA-256 与尺寸校验、事务目录、崩溃恢复 | `QilService::backupPartitions`；`verifyBackupPayloads`；备份 journal 函数群 | 支持逻辑 extent 拼接。必须保留物理 super 与其子逻辑分区互斥、文件名冲突检测和所有权校验 |
| 9008 单分区刷写 | 物理和逻辑分区镜像检查、raw/sparse 支持、容量警告和精确目标 | `QilService::inspectPartitionFlash/flashPartition`；`createLogicalRawFlashPrograms`；sparse write run 解析 | 失败时作废会话 token；不能以功能扩展为由跳过当前门槛 |
| 9008 整包 | rawprogram/patch XML 目录检查、可信产品代号、镜像和 SHA256SUMS、明确完成后重启或清数据 | `QilService::inspectFlashBuild/flashBuild`；`inspectQfilPackage` | 已有 QFIL 风格整包；Violet 的选择性跳分区/定制擦除/更多机型策略仍需逐项补齐 |
| Payload | 固件工具；本地 bin/含 payload.bin 的 ZIP/目录/HTTP(S) 来源，分区列表选择，提取、取消、尺寸和哈希验证、报告 | `Payload.jsx`；`PayloadService::prepare/extract/status/cancel/release`；`readPayloadMetadata` | 当前完整 OTA，与 Violet 同样不支持差分 OTA。URL 先下载完整来源；不是远程 Range 读取/断点续传；普通 ZIP 条目提取等仍有差异 |
| 驱动与诊断 | 设置 → OPLUS Driver 3.2.1 安装、厂商安装包选择、USB 诊断、工具状态、ADB 服务修复、目录迁移 | `Settings.jsx`；`WindowsDriverService`；`WindowsUsbDiagnosticsService`；`tool-migration-service.mjs` | 仅一个捆绑 OPLUS 驱动入口是用户既定要求；不应照搬 Violet 的多个驱动包 |
| 任务结果与退出 | 右侧任务栏可折叠/恢复，按原设备保存日志/成功/失败/部分失败，桌面通知，退出前停止/清理所拥有进程 | `App.jsx::TaskRail`；`runtime.jsx::run`；`production-tasks.mjs`；`quit-policy.mjs`；`ServiceRegistry::shutdown` | 继续复用任务栏，不新增一套互不相通的后台任务 |

## 3. 已有服务，但入口受限或不能作为独立功能声称完成

1. `AdbService::planDownloadPush/pushToDownload` 暴露于 preload，属于旧 Download 单文件传输接口；当前生产文件页使用 `api.files.push/pull`。它不等于完整 Root 文件管理。
2. `QilService::clearDataAndReset` 已供整包刷写 `postAction:'clear-data'` 内部调用，当前没有独立恢复出厂 IPC/入口。可复用内部 GPT 精确范围擦除与 Recovery BCB 流程，但要新增明确用户意图、目标校验和测试。
3. `createFirehoseEraseXml` 是已有生成器，不表示用户可对任意分区或 LUN 执行擦除；当前无 `edl:erase-partitions`、LUN 格式化入口。
4. `createRawprogramXml`、GPT 备份 XML、`mapLogicalSuperPartitions` 和 liblp 解析是备份/现有刷写内部能力，不代表已具备 Super 制作、扩容/重建或 Super 救砖。
5. `AdbService::execute`、`FastbootService::execute` 是内部基础设施，没有公开终端功能。不能通过新增“任意命令”UI来替代数十个仍未设计/校验的功能。
6. `ApkService::inspectInstalled` 会读取设备基础 APK 以分析元数据/签名，没有面向用户的 APK 导出成果目录和 split APK 完整性语义。
7. 模块 `openManager` 打开手机对应管理器，不能描述为电脑内嵌 WebUI。
8. `Settings` 中工具迁移/路径选择是已有可靠能力；当前没有全新工具下载/安装源管理器。

## 4. 可确认的功能缺口与参考源码对应

| 缺口 | 参考源码证据 | LS 建议落点与前置条件 |
| --- | --- | --- |
| 常用 Android 操作 | `Violet/MainWindow.xaml.cs::ForcePortraitButton_Click/ForceLandscapeButton_Click/AutoRotateButton_Click/EnableMiuiUsbButton_Click/ReadOnePlusDdrButton_Click/EnableDiagPortButton_Click/SwitchToMtpButton_Click` | 独立 `adb-actions-service.mjs` + `AdbActions.jsx`；固定白名单动作、厂商识别/Root 检查、读取当前值、确认后应用/恢复 |
| ADB Root 分区读取/写入/擦除、基带备份 | `AdbReadPartitionTableButton_Click`、`WritePartitionsUsingAdb`、`ErasePartitionsUsingAdb`、`BackupBasebandButton_Click` | 新 `adb-partitions-service.mjs`；Root、真实 by-name/canonical block device、容量、挂载状态、目标槽位、风险确认与校验成果；不要直接开放任意 dd 文本 |
| Fastboot 分区读取/可视表、批量刷写/擦除、临时启动、BL 操作、切槽、脚本刷机 | `ReadPartitionTableButton_Click/ReadPartitionButton_Click/WritePartitionsUsingFastboot/ErasePartitionsUsingFastboot/FlashBootButton_Click/LockBLButton_Click/SwitchSlotButton_Click/ParseAndExecuteFastbootCommands`，`MainWindow.FastbootGpt.cs` | 扩展 `fastboot-service.mjs` 或拆 `fastboot-partitions-service.mjs`、`flash-plan-service.mjs`；先生成可审核计划，再调用精确 argv，解释设备不支持 fetch 的情形；锁 BL 不默认与刷机连动 |
| 小米/欧加整包流程、脚本转换 | `StartXiaomiFlashButton_Click/ExecuteXiaomiFlashScript/GenerateFlashScriptButton_Click/StartConvertFlashButton_Click`；`oujiaflash.cs` | `flash-plan-service.mjs` + `FlashPlan.jsx`；解析允许的 Fastboot 命令，不直接运行来源 .bat；路径必须在用户选中包内，显示所有将改写分区/清数据/回锁 |
| Root 文件区、新建文件、重命名、图片预览、文件夹导入、批量 APK | `RunSystemZoneRootCommandAsync/CreateSystemZoneFileMenuItem_Click/RenameSystemZoneItemMenuItem_Click/LoadSystemZoneImagePreviewAsync/InstallApksSequentially` | 扩展 files 服务但保持共享存储与 Root 模式显式分离；新增路径/链接/覆盖测试；APK 拆分包与多个独立 APK 不可混为一谈 |
| 导出 APK、系统应用高级操作、冻结更新器、复制包名 | `ExtractApkButton_Click/FreezeSelectedAppsButton_Click/UninstallSelectedAppsButton_Click/FreezeMiuiUpdaterButton_Click/CopySelectedPackagesButton_Click` | `adb-apps-service.mjs` + 软件管理；split APK 全导出，提供元数据/哈希报告；系统应用高级操作必须保留可恢复入口和精确目标 |
| 照片/视频画廊备份、联系人 VCF 导出/还原 | `MainWindow.BackupAssistant.cs::LoadPhonePhotoListAsync/LoadPhoneVideoListAsync/BtnBackup_Click/ExportContactsAsync/BtnRestoreContacts_Click` | `backup-service.mjs` + `BackupManager.jsx`；可复用安全文件导出；联系人 provider 权限需真实检测，不能仅假定 ADB 有 READ_CONTACTS |
| 一般下载、断点续传、替换过期 URL、暂停恢复 | `MainWindow.VioletDownload.cs::StartVioletDownloadAsync/VioletDownloadResumeButton_Click/VioletDownloadReplaceUrlButton_Click`；`Aria2DownloadService.cs` | 独立 `download-service.mjs`；Range/ETag/Last-Modified 和 sidecar 状态；不把 Payload 临时 HTTP 下载声称为下载管理 |
| ROM 索引、品牌/系列/机型/版本/类型筛选、联想查询、ColorOS 降级 | `RomDownload.cs`；`MainWindow.ColorOSAssistant.cs::RunDowngradeToolAsync`；`DowngradeTool.cs` | `firmware-catalog-service.mjs` / `downgrade-service.mjs`；外部数据源适配层、响应 schema、链接来源和失效状态；联网可用性须另验 |
| Payload 增强：远程随机读取、通用 ZIP、魅族格式 | `MainWindow.Payload.cs::TryPrepareRemoteGenericZipAsync/ExportGenericZipEntriesAsync/ResolveMeizuPayloadInputAsync`；`Payload_Dumper_C#/Core/RandomAccessReaders.cs` | payload 服务/metadata 扩展。保持完整 OTA 边界：`PayloadProcessing.cs` 第 475 行拒绝 `src_sha256_hash`，第 506 行拒绝 `SOURCE_*` 差分操作；`MainWindow.Payload.cs` 第 831 行将其解释为无法提取完整镜像。存在 `BsDiff.cs` 不代表支持差分 Payload，不列为参考功能缺口 |
| OFP/OPS 解包、分段 Super 合并 | `OppoOfpExtractor.cs`、`OnePlusOpsExtractor.cs`、`OfpSegmentedSuperMerger.cs`，`StartOfpExtractButton_Click/StartOpsExtractButton_Click/StartMergeOfpSuperButton_Click` | 独立 `firmware-container-service.mjs`；流式处理、输入识别、路径/空间/尺寸/校验报告；格式样本是验证依赖 |
| Super 制作与救砖 | `SuperMaker.cs`；`MainWindow.SuperRepair.cs`；`SuperRepair/Core/EmptySuperImageBuilder.cs/LpMetadataTemplateReader.cs/EmptySuperImageVerifier.cs` | 本地 `super-image-service.mjs` 与可审核 flash plan；不能直接把现有 super metadata 读取当作制作完成 |
| 离线 Magisk/Alpha、KSU/SukiSU/ReSukiSU LKM、APatch/FolkPatch、GKI/AnyKernel3、自动 Root | `MainWindow.xaml.cs::RunOfflinePatchAsync/ExecuteMagiskPatchAsync/GkiStartBuildButton_Click`；`MainWindow.OnePlusAutoRoot.cs` | 新 `boot-patch-service.mjs` + `BootPatch.jsx`；明确工具/资源版本、KMI 匹配、原镜像备份与输出哈希，自动刷入复用目标关联和计划确认 |
| AVB 分析/签名重建、OCDT 生成/分析 | `Avb/NativeAvbRebuilder.cs`；`AvbAnalyzeVbmetaButton_Click/RunAvbRebuildToolAsync/GenerateOcdtButton_Click/AnalyzeOcdtButton_Click`；`ocdt_tool.py` | 独立固件分析服务；不能只改扩展名或简单拷贝宣称有效产物；需正反向解析 fixture |
| EDL 高级擦除、GPT 写入/备份、槽位管理、OEM 特定操作、版本信息、动态 Super 重建、错误反馈 | `MainWindow.EdlFlash.cs`、`MainWindow.EdlSession.cs`、`MainWindow.EdlDynamicSuper.cs`；XAML `EdlFactoryResetButton_Click/EdlWriteGptButton_Click/EdlFormatLunButton_Click/EdlSlotManagementButton_Click/EdlReadVersionInfoButton_Click`；`EdlVersionInfo/` | 在既有 QIL 安全会话上增加明确操作。整 LUN 擦除与分区擦除是不同风险；版本读取需文件系统解析能力；自选 loader 不能代替硬件授权 |
| 隐藏环境组合模块、配套 App 安装/配置 | `MainWindow.HiddenEnvironment.cs` | 需要逐项透明列出安装内容、来源、版本、配置和回退；现有单 ZIP 模块安装可复用，但“安装若干 ZIP”不是环境状态验证 |
| 程序体验扩展 | Violet 的语言切换、主题、自动设备监测/自动投屏、详细标题、资源专区等 | 优先复用 LS 首次引导/任务/诊断；不可恢复多驱动捆绑或 Ubuntu 支持；外链、捐赠、关于信息不应伪装成设备功能 |

## 5. 安全与正确性基线

- ADB 指令始终带 `-s serial`；设备 shell 文件脚本通过 `shellQuote`，路径只允许指定域。现有文件服务同时校验 Android `readlink -f` 和 Windows `realpath`，拒绝目录逃逸与符号链接导出。
- 高风险 IPC 通过 `protectedOperation` 读取与当前应用版本绑定的风险记录。新危险操作还应有针对该动作/设备/文件/分区的后端确认，不能只有首次风险免责声明。
- Fastboot 对 `FAILED(...)`/`fastboot: error:` 做文本失败识别；双槽写之前验证全部分区。扩大批量处理需先预检完整计划，某一步失败不得继续执行自动重启/回锁等后处理。
- 9008 的校验 token 同设备 ID/机型绑定，10 分钟有效；分区扫描另有 scan token；写失败作废相关 token。QIL 模型匹配/存储匹配/完整几何不能用 UI 复选框跳过。
- 备份、Payload 提取使用独立暂存目录，校验后才发布。失败/取消不把半成品显示成成功。恢复 journal 只清理持有匹配所有权标记的目录。
- 主机工具缺失与设备不支持必须返回可解释错误；执行日志来源明确，前端不伪造完成率。Violet 源码存在模拟进度函数，不应复制其假进度做法。
- UI `busy` 不能保护所有 IPC 调用。新增应用导出、下载、Root/分区服务必须在 `TaskCoordinator` 中归类并保证退出/取消清理。

## 6. 测试基线与应补验证

现有测试以 Node 内置 test runner 为主，适合纯解析、脚本参数和 fake runner 服务行为。本文只审查测试覆盖内容，未把“存在测试文件”视为测试已通过，也未声称实机回归完成。

| 现有测试 | 可证明的范围 | 不能单独证明 |
| --- | --- | --- |
| `services.test.mjs` | ADB/Fastboot argv、超时、文字失败、串号绑定、安装后启动、双槽预检、scrcpy 生命周期 | 厂商设备所有协议兼容性 |
| `adb-files.test.mjs` | 路径/文件名/转义、冲突、临时文件发布、符号链接、部分失败 | Root 系统区（当前没有）或各安卓版本文件权限 |
| `adb-apps.test.mjs`、`apk-service.test.mjs` | 应用操作、用户范围、元数据与 APK 检查 | 系统包高级删除或拆分 APK 导出（当前没有） |
| `adb-modules.test.mjs`、`module-zip.test.mjs` | Root 管理器探测、模块操作/ZIP 校验 | 所有第三方模块脚本的运行结果 |
| `qil*.test.mjs`、`super-metadata` 相关测试 | QIL 参数、硬件门槛、Programmer 哈希、GPT/LP 几何、备份事务、逻辑 extent、包检查 | 除已有 NX809J 记录外所有 catalog 机型的实测兼容 |
| `payload*.test.mjs` | full OTA 元数据、ZIP 根 payload、完整下载检测、输出尺寸/哈希、失败清理 | Range 下载、OFP/OPS/Super 创建（当前没有）；差分 OTA 不属于参考支持范围 |
| `ipc-contract.test.mjs` | 每个 preload invoke 恰好有一个 handler | handler 中每个业务字段完整验证 |
| `operation-target`、`reboot-*`、`device-association`、`desktop-api` | 目标快照、来源错误、跨模式身份、不误选 | 未连接硬件上的真实重启耗时 |
| `packaging`、`platform-support`、`windows-driver-*`、`automatic-drivers` | Windows-only、版本/包布局、OPLUS 规则和驱动流程结构 | 此工作区当前可产出完整安装包或驱动已真实安装 |
| `prototype-isolation`、`renderer-entry`、`sites-worker` | 原型/生产入口隔离及 Sites 产物约定 | 新页面易用性、键盘导航、不同窗口宽度视觉质量 |

新功能必须按“解析/计划 → 服务执行 → IPC → 生产 UI → 状态/取消/失败 → fixture 回归 → 浏览器视觉 → 可用依赖/硬件验证”闭环交付。对设备破坏性操作不能为了测试而直接在用户设备执行。

## 7. 当前本地依赖事实

2026-10-04 盘点时 `node_modules/` 存在，根目录 `tool/` 不存在，`external/reference/` 只有 VioletToolBox 源码目录。根源码仓库有意识地忽略生成工具/二进制/安装包，不能据此判断源码功能缺失。

`scripts/prepare-tools.mjs` 还要求外部输入：`platform-tools-latest-windows.zip`、`scrcpy-win64-v4.1.zip`、`qil_1.2.4_windows_x64.zip`，以及旧中兴工具箱目录中的 catalog Programmer 和固定 Recovery 镜像；Windows driver 准备脚本要求用户提供 OPLUS Driver 3.2.1。QIL 定制版还需要其源码/补丁构建记录。恢复这些依赖后才能做完整桌面工具和安装器验收。

Violet 自身也不是仅有 C# 源码即可证明全部运行：`SmartTool.csproj` 引用 .NET 8/WPF、SharpEDL、Protobuf、压缩/密码库，且注释允许发行包另附 aria2/AVB 密钥等资源。离线 Root 调用 `magiskboot.exe`、`kptools.exe`、`ksud.exe`/KMI 模块；ROM 默认服务 `https://violettool.top/rom-api`，部分自动 Root APK 和隐藏环境组件也来自远端。源码中的地址不是可用性、授权或完整性证据，不应静默依赖对方私有服务。

## 8. 实现拆分建议

1. 先建立持久差异矩阵，按功能行为列状态：已有、实现中、已接 IPC/UI、自动测试已验、待外部依赖、待硬件验。不能用“页面上线”替代功能完成。
2. ADB 常用动作、文件管理增强、APK 导出可独立于固件算法开发；分别由独立 service + JSX 完成，桥接合并由主代理协调，避免同时编辑 `ipc.mjs/preload.cjs/App.jsx` 冲突。
3. Fastboot 以可审核操作计划为中心扩展：先参数/分区/脚本解析和预检，再执行/目标绑定；不同刷机入口共用同一计划结果，不各自重写命令串。
4. 下载与固件解析做本地任务（不绑定当前手机）：下载缓存/取消/恢复独立于 Payload；容器解包、Super、Boot、AVB/OCDT 分开测试。
5. 9008 继续用已有验证/扫描/备份事务；高级功能以单独 helper 扩充，保持 NX809J/ZTE 特定协议规则局部化。
6. UI 保留既有 LS 品牌、冰蓝、横向设备标签、右任务栏和工作台直接从功能开始的布局；新能力按 ADB/刷写/固件上下文收纳。Miuix 风格应落为可复用组件与设计 token，而非给 React 项目加入不能运行的 Android Compose 依赖。
