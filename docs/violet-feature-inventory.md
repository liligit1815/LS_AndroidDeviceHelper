# VioletToolBox 源码功能清单

核查日期：2026-10-04。参考目录：`external/reference/VioletToolBox`；提交：`4018e635ab7846556f9861711de7e5cd47464b5c`。下文源码路径均相对于该目录的 `VioletToolBox/`。这是对可达 UI、事件处理器、实际命令和子服务的静态审计，不代表在真机上验证通过，也不把 README 的“约 110 项”作为验收总数。

状态定义：**实现**表示存在实际执行路径；**外部依赖**表示还需要发布包工具、资源、远程服务或指定设备；**受限**表示源码明确限制；**隐藏/遗留**表示存在源码但默认 UI 不提供正常入口；**未实现**表示明确抛出未支持错误。一个“实现”功能仍可能有依赖或边界。项目功能覆盖验收必须分别验证输入、准备、执行、失败、取消和产物，不能仅检查按钮存在。

## 1. 主页、连接与全局辅助

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V001 | 轮询/手动发现 ADB、Fastboot、FastbootD、EDL；刷新状态、授权状态；开始/停止检测 | `MainWindow.xaml.cs:1633 InitializeDeviceStatusMonitoring`、`:7523 CheckDeviceStatus`、`:20355 RefreshDeviceButton_Click` | 实现；部分操作暂停全局检测 |
| V002 | 多设备开关和设备下拉选择，向命令注入所选序列号 | `MainWindow.xaml:1166`、`MainWindow.xaml.cs:919 GetSelectedDeviceSerial`、`:14415 BuildAdbArguments` | 实现；各老入口是否统一绑定不能从该辅助方法单独推出 |
| V003 | 设备型号、代号、序列号、Android、解锁、槽位、SELinux、内核、CPU、系统版本、构建日期 | `MainWindow.xaml.cs:7523`、`:8014 UpdateDeviceInfoUI`、`:8093 UpdateVersionInfoAsync` | 实现；按协议能力显示 |
| V004 | 电池电量/温度、充电状态；存储和内存容量/使用率 | `MainWindow.xaml.cs:1150 RefreshStorageMemoryAsync`、`:8368 UpdateBatteryFromDumpsysOutput`、`HorizontalBattery.xaml.cs` | 实现；ADB 依赖 |
| V005 | 点击设备信息复制、保存设备信息文本 | `MainWindow.xaml.cs:336 CopyTextBlockContent`、`:372 SaveDeviceInfoText_PreviewMouseLeftButtonDown` | 实现 |
| V006 | 重启系统、Bootloader、FastbootD、Recovery、EDL | `MainWindow.xaml.cs:4912` 至 `:5031` 的 Reboot 点击处理器 | 实现；支持方式依当前模式 |
| V007 | 更多指令：ADB sideload、Fastboot OEM EDL、ADB 关机 | `MainWindow.xaml:1110`、`MainWindow.xaml.cs:20387 RebootCommandComboBox_SelectionChanged` | 实现；厂商支持有差异 |
| V008 | 槽位切换，显示当前/目标槽位、确认和结果对话框 | `MainWindow.xaml.cs:5032 SwitchSlotButton_Click`、`:5117`、`:5295` | 实现 |
| V009 | 有线转无线，输入 IP/端口，依次执行 TCP/IP 模式和连接 | `Window1.xaml.cs:60 WiredToWirelessButton_Click` | 实现；非 Android 无线配对码流程，默认 5555；没有完整端口范围验证 |
| V010 | 工具自检开关、设备监测开关、连接指南、使用教程、USB3 补丁 | `MainWindow.xaml.cs:20238`、`:20255`、`:20435`、`:20623`、`:20642` | 实现/外部依赖；补丁依赖 `exe/fix_usb3.bat` |
| V011 | 打开带工具路径的 CMD、Windows 设备管理器 | `MainWindow.xaml.cs:6571 CmdButton_Click`、`:6599 DeviceManagerButton_Click` | 实现；Windows 专属 |
| V012 | 中英文界面切换、更新器、远程公告、关于/社交/教程链接 | `MainWindow.Localization.cs`、`MainWindow.xaml.cs:1464 StartUpdateProgram`、`MainWindow.BroadcastNotice.cs` | 实现/外部依赖；多语言 README 不等于运行时七语言支持 |
| V013 | 退出时清理提示、停止子进程/临时资源 | `MainWindow.xaml.cs:1690 CloseButton_Click`、`:1706 ShowCleanupDialogAndExit` | 实现 |

## 2. 投屏与设备遥控

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V014 | 启动/停止 scrcpy、全自动投屏、指定设备 | `MainWindow.xaml.cs:5942 StartMirrorButton_Click`、`:6435 StopMirrorButton_Click`、`MainWindow.HiddenEnvironment.cs:2233 StartScrcpyWithLogging` | 实现/外部 scrcpy |
| V015 | 码率、最大 FPS、最大尺寸、固定分辨率预设/自定义窗口大小；缓存滑块仅更新文本 | `MainWindow.xaml.cs:6072 WindowSizeRadio_Checked`、`:6094 GetWindowMaxSize`、`:6168 BuildScrcpyLaunchArgumentsAsync`；`MainWindow.HiddenEnvironment.cs:2212 LoginCacheSlider_ValueChanged` | 码率/FPS/尺寸已实现；标为 60–90% 的选项实际传 `--max-size=648/756/864/972`，不是屏幕百分比。缓存滑块未接 scrcpy 缓冲参数，属参考占位 |
| V016 | 剪贴板同步、窗口置顶、屏幕常亮、全屏启动、旋转 0/90/180 度 | `MainWindow.xaml:2846`、`MainWindow.xaml.cs:6168` | 实现 |
| V017 | 投屏窗口标题组合：设备名称/槽位/Android/序列号/代号/版本/解锁/电温/电量/存储 | `MainWindow.xaml:3059`、`MainWindow.xaml.cs:6117 BuildScrcpyWindowTitleAsync` | 实现 |
| V018 | 虚拟导航栏跟随 scrcpy 窗口位置，返回/主页/最近任务 | `MainWindow.xaml.cs:5495 SendMirrorNavigationKeyAsync`、`:5530` 至 `:5860` | 实现；Windows 窗口跟踪 |
| V019 | 强制横屏、竖屏、自动旋转 | `MainWindow.xaml.cs:5418` 至 `:5446` | 实现；ADB settings |
| V020 | 返回、主页、最近任务、锁屏、音量加减/静音、截图 | `MainWindow.xaml.cs:5459` 至 `:5495`、`:5890` 至 `:5916`、`:7417`、`:7430` | 实现；另有亮/灭屏和 Power 处理器，但主页面默认按钮不全部暴露 |

## 3. 基本刷入和厂商快捷工具

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V021 | boot/init_boot/vendor_boot/recovery 镜像刷入，等待设备、自动重启 | `MainWindow.xaml:3381`、`MainWindow.xaml.cs:9633 FlashBootButton_Click` | 实现；必须满足设备解锁/分区要求 |
| V022 | `flashing unlock`、`oem unlock`、`flashing lock`、`oem lock` 选择并执行 | `MainWindow.xaml:3457`、`MainWindow.xaml.cs:9563 LockBLButton_Click` | 实现；执行命令不等于厂商解锁资格 |
| V023 | 小米官方 BAT 线刷：清数据、保留数据、清数据并回锁 | `MainWindow.xaml:3528`、`MainWindow.xaml.cs:12863 StartXiaomiFlashButton_Click` | 实现；解析/执行选定脚本 |
| V024 | 恢复出厂：擦 metadata 和 userdata，成功后重启 | `MainWindow.xaml.cs:21359 FormatDeviceButton_Click` | 实现；破坏性操作 |
| V025 | FRP 分区擦除后重启 | `MainWindow.xaml.cs:21428 EraseGoogleLockButton_Click` | 实现；只发厂商允许的 Fastboot 命令，不保证所有设备可用 |
| V026 | ADB 异常修复：重建设备 `/data/local/tmp` 并恢复权限/SELinux 上下文 | `MainWindow.xaml.cs:6650 FixAdbButton_Click` | 实现；Root；其范围比“修复驱动”窄 |
| V027 | 小米 USB 安全设置：属性及安全中心配置修改 | `MainWindow.xaml.cs:6715 EnableMiuiUsbButton_Click` | 实现；Root 和 MIUI 特定路径 |
| V028 | 一加 DDR 代际读取，`ro.boot.ddr_type` 值 0/1 对应 DDR4/DDR5 | `MainWindow.xaml.cs:6795 ReadOnePlusDdrButton_Click` | 实现；提示主要适配一加 7/8/9 系列 |
| V029 | 开启 DIAG 端口 | `MainWindow.xaml.cs:6847 EnableDiagPortButton_Click` | 实现；Root/厂商 USB 功能支持 |
| V030 | USB 切到 MTP 文件传输 | `MainWindow.xaml.cs:6918 SwitchToMtpButton_Click` | 实现；ADB `svc usb setFunctions mtp` |
| V031 | OCDT 本地文件分析、Project ID/机型/平台映射 | `MainWindow.xaml.cs:7101 AnalyzeOcdtButton_Click` | 实现；内置映射非通用设备认证 |

## 4. ADB/Fastboot 可视化分区刷写

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V032 | 从开机 Root ADB 读取分区表 | `MainWindow.xaml.cs:11042 AdbReadPartitionTableButton_Click` | 实现 |
| V033 | 从 Fastboot getvar 等输出读取分区、大小和模式 | `MainWindow.xaml.cs:10854 ReadPartitionTableButton_Click` | 实现；设备实际公开的变量决定范围 |
| V034 | 搜索/全选/单选、选中数量与总大小、双击分区指定文件 | `MainWindow.xaml.cs:1379 UpdatePartitionSelectionSummary`、`:4809`、`MainWindow.xaml:4005` | 实现 |
| V035 | ADB 回读分区；选择 IMG/BIN 格式 | `MainWindow.xaml.cs:11381 ReadPartitionButton_Click`、`MainWindow.FastbootGpt.cs:913 ShowPartitionBackupFormatDialog` | 实现；读取依 Root，不能等同通用 Fastboot fetch |
| V036 | 写入/擦除选中分区、停止操作 | `MainWindow.xaml.cs:11622 WritePartitionButton_Click`、`:1501 ErasePartitionsUsingAdb`、`:1566 ErasePartitionsUsingFastboot`、`MainWindow.FastbootGpt.cs:189` | 实现；停止按命令边界处理 |
| V037 | “备份字库”批量分区回读 | `MainWindow.xaml.cs:12323 BackupBasebandButton_Click` | 实现；逐项读取当前列表并跳过 userdata，不是连续物理全盘镜像，也不只是基带 |
| V038 | 备份物理磁盘主/备 GPT，识别 LUN/扇区，CRC 与几何校验 | `MainWindow.FastbootGpt.cs:58 BackupGptButton_Click`、`:515 ReadDeviceGptDisksAsync`、`:732 ValidateGptHeaderAndEntries` | 实现；Root ADB |
| V039 | 回读后按 LUN 生成 rawprogram XML | `MainWindow.FastbootGpt.cs:247 TryGenerateRawProgramXmlAsync`、`:351 GenerateRawProgramXmlFiles` | 实现 |
| V040 | 加载 rawprogram XML 映射镜像/分区；过滤 GPT 条目 | `MainWindow.xaml.cs:18705 ParseRawProgramXmlFiles`、`:18884 IsRawProgramGptEntry` | 实现 |
| V041 | 解析小米 BAT 可视化刷写；Slot A 精简模式、跳过 CRC、禁用 DM 校验 | `MainWindow.xaml.cs:19005 ParseXiaomiFlashScript`、`:19310 ParseAndExecuteFastbootCommands`、`:19566 DeviceRequiresCrcPartitionsAsync` | 实现；这些选项有脚本模式关联 |
| V042 | 分区保护（设备标识/基带等）、自动重启、切 A 槽、擦数据、回锁 | `MainWindow.xaml.cs:18573 IsFastbootVisualizationPartitionProtected`、`:19613 ExecutePostFlashCommands`、`MainWindow.xaml:4184` | 实现；LS 实现应保留更严格的既有目标绑定和确认 |

## 5. 欧加线刷与恢复

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V043 | 全量包/售后包两种模式；本地 Payload、镜像文件夹、远程 URL | `MainWindow.xaml:9931`、`oujiaflash.cs:6627 SelectPayloadFileButton_Click`、`:6646 LoadPartitionsFromFolder` | 实现 |
| V044 | 快捷云提取 boot、init_boot、高通/MTK 修复 FastbootD 分区、整组线刷镜像 | `MainWindow.xaml:10022`、`oujiaflash.cs:6702 ExtractPartitionButton_Click` | 实现；全量包与 Range 网络能力依赖 |
| V045 | Payload 全量解包后填充可勾选分区表 | `MainWindow.xaml.cs:14090 Button_Click_1` 的 `HandlePayloadUnpack` 分支；`oujiaflash.cs:83` | 实现 |
| V046 | 普通全量线刷，识别高通/MTK、Bootloader/FastbootD 切换、分区存在及冲突验证 | `oujiaflash.cs:2736 FlashOujiaQualcommStandardPlanAsync`、`:3702 DetectOujiaProcessorPlatformAsync`、`:3995 ValidateOujiaPartitionTableCompatibility`、`:4169 ValidateOujiaFlashTargetCollisions` | 实现；真实设备能力依赖 |
| V047 | 强力线刷：重建/清理动态分区后写入，主要固定 A 槽 | `oujiaflash.cs:52 FixSuperCheckBox_Checked`、全量刷写计划方法群 | 实现；与 AB/仅 FBD 选项互斥 |
| V048 | AB 通刷、槽位选择/可用性检查 | `oujiaflash.cs:72 FlashABCheckBox_Checked`、`:3666 EnsureOujiaAbSlotSupportedAsync`、`:4786 ExecuteABFlashProcess` | 实现 |
| V049 | 仅 FastbootD 刷写 | `oujiaflash.cs:62 PureFBDCheckBox_Checked`、`:4341 PrepareOugaFastbootdDeviceAsync` | 实现；UI 明示不适合天玑设备 |
| V050 | 修复 FastbootD，按平台选择关键镜像并写到相应槽位 | `oujiaflash.cs:5963 ResolveFastbootdRepairImages`、`:6078 FixFastbootDButton_Click` | 实现 |
| V051 | ARB 检测：选本地固件镜像或当前设备，读取/解释防回滚索引 | `oujiaflash.cs:7121 ArbFuseCheckButton_Click`、`:7178 ShowArbDetectionModeDialog`、`:7491 DetectFirmwareImageArbAsync` | 实现；检测不是解除防回滚 |
| V052 | 售后散包 Fastboot / FastbootD 两种刷写计划 | `oujiaflash.cs:9379 AfterSalesStartFlashButton_Click` 及其分支 | 实现 |
| V053 | 全自动救砖：机型/版本选择，云售后包解析/提取，再执行刷写 | `oujiaflash.cs:10590 HandleAutoBrickRecoveryMode` | 实现/远程依赖；内置候选是指定一加机型，非任意品牌万能救砖 |
| V054 | Super 真死修复：云售后包 → version_info/NV ID → LP metadata → 空 Super → 回读结构/SHA256 校验 → Fastboot flash | `MainWindow.SuperRepair.cs:11`；`SuperRepair/RepairSuperWindow.xaml.cs:175 RepairButton_Click`；`SuperRepair/Core/EmptySuperImageBuilder.cs`、`EmptySuperImageVerifier.cs` | 实现/远程依赖；容量不符允许额外机型确认后继续，LS 不应直接继承此放行规则 |
| V055 | 清数据、自动重启、操作互斥、失败分区汇总、原始输出与保存日志 | `oujiaflash.cs:2930 ExecuteOujiaPostFlashActionsAsync`、`:3093` 至 `:3161`、`:5830 GenerateFlashLogFile` | 实现 |

## 6. 高通 EDL/9008

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V056 | COM 枚举/选择；Sahara 引导、本地 Programmer、云品牌/机型 Programmer、是否发送引导 | `MainWindow.EdlFlash.cs:416 RefreshEdlCloudLoadersAsync`、`:988 ResolveEdlLoaderPathAsync`、`:1398`、`:3799` | 实现/SharpEDL/驱动/Programmer；云清单不等于硬件已验证 |
| V057 | UFS/eMMC 选择，Firehose capability/session 生命周期，故障清除会话 | `MainWindow.xaml:7058`；`MainWindow.EdlSession.cs` | 实现 |
| V058 | 读 GPT，按 LUN/扇区/容量显示分区，搜索/全选、选择文件 | `MainWindow.EdlFlash.cs:4548 EdlReadGptButton_Click`、`:2493` 至 `:2610`、`:4872` | 实现 |
| V059 | 批量回读 IMG/BIN，生成 XML | `MainWindow.EdlFlash.cs:4608 EdlReadPartButton_Click`、`MainWindow.xaml:7604` | 实现 |
| V060 | 批量写入镜像/Rawprogram，Sparse 和动态 Super 处理 | `MainWindow.EdlFlash.cs:4668 EdlWritePartButton_Click`、`:3700 EdlFlashPackBrowseButton_Click`；`MainWindow.EdlDynamicSuper.cs:11 CreateDynamicSuperPlan`、`:26 WriteDynamicSuperPlan` | 实现；协议/profile/机型相关 |
| V061 | 擦分区、停止操作 | `MainWindow.EdlFlash.cs:4834 EdlErasePartButton_Click`、`:4044 EdlStopOperationButton_Click` | 实现 |
| V062 | 恢复出厂/刷后自动格式化 | `MainWindow.EdlFlash.cs:1617 EdlFactoryResetButton_Click`、`:1613` | 实现；数据破坏 |
| V063 | 写入 GPT、备份主/备 GPT | `MainWindow.EdlFlash.cs:1644 EdlWriteGptButton_Click`、`:1717 EdlBackupGptButton_Click` | 实现 |
| V064 | 选择 LUN 格式化 | `MainWindow.EdlFlash.cs:2187 EdlFormatLunButton_Click`、`DoFormatLuns` | **受限语义**：实际擦各分区头部（最多 1 MiB）及主/备 GPT，不是整盘逐字节安全擦除 |
| V065 | 基带/指纹备份；默认保护相关分区、可保护数据 | `MainWindow.EdlFlash.cs:1773 EdlBackupModemFingerprintButton_Click`、`:1589`；`MainWindow.xaml:7590` | 实现 |
| V066 | 强开 OEM、槽位读取/修改 | `MainWindow.EdlFlash.cs:1827 EdlForceOemButton_Click`、`:1873 EdlSlotManagementButton_Click` | 实现；设备格式和权限边界 |
| V067 | 读系统软件信息：从分区/动态 Super 中读取 build.prop，支持 EXT4/EROFS/LZ4 | `MainWindow.EdlFlash.cs:1881 EdlReadVersionInfoButton_Click`；`EdlVersionInfo/EdlBuildPropReader.cs`、`LpMetadataParser.cs`、`Ext4Reader.cs`、`ErofsReader.cs`、`Lz4Decompressor.cs` | 实现；不是运行 Android 的属性查询 |
| V068 | 重启系统/EDL/Recovery/FastbootD，刷后自动重启 | `MainWindow.EdlFlash.cs:4107 EdlResetComboBox_SelectionChanged`；`MainWindow.xaml:7470` | 实现 |
| V069 | 原生通信日志、诊断/错误状态、BUG 反馈文件上传 | `MainWindow.EdlFlash.cs:291 RunEdlNativeLogWriterAsync`；`MainWindow.EdlFeedback.cs:31`、`:543 UploadEdlFeedbackLogAsync` | 实现/远程上传；LS 应要求用户明确发送，不自动上传设备日志 |
| V070 | EDL 操作按钮长按拖拽排序 | `MainWindow.EdlFlash.cs:2352` 至 `:2433` | 实现，交互小功能 |
| V071 | 不同厂商 Firehose profile、VIP/特殊读取适配和 Mi NoAuth | `MainWindow.EdlSession.cs`、`MainWindow.EdlFlash.cs:11591 DoNoAuth` | 实现/严格依赖适配硬件；不能用参考代码替代 LS 硬件授权和几何验证 |
| V072 | 手动 EDL Auth | `MainWindow.EdlFlash.cs:11586 DoManualAuth` | **未实现**，明确抛 `NotSupportedException`；不得列作已经成功具备的能力 |

## 7. 降级助手

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V073 | 下载助手 APK 链接，或选择本地 APK，查询前安装/启动手机端 | `MainWindow.ColorOSAssistant.cs:515`、`:536`；`DowngradeTool.cs:702 StartPhoneApp` | 实现/外部 APK |
| V074 | ADB forward 和手机助手建立会话，读设备信息，查询 ColorOS 降级服务 | `DowngradeTool.cs:174 QueryDowngrade`、`:243 SocketConnectAndAuth`、`:319 GetDeviceInfo`、`:372 AdbForward` | 实现/手机助手/厂商服务 |
| V075 | 展示可降级版本、Android/ColorOS/OTA/大小；选中时解析包元数据；复制原始 URL | `MainWindow.ColorOSAssistant.cs:249 OnPackagesFound`、`:322 ReadSelectedColorOSPackageVersionInfoAsync`、`:447 CopyColorOSDownloadLink_Click` | 实现/网络 |
| V076 | 下载或使用本地降级包，大小/hash 校验，推送设备并发送安装请求 | `DowngradeTool.cs:584 ValidatePackageFileAsync`、`:780 DownloadPackageAsync`、`:935 RunAsync`、`:328 SendDowngradeInstall` | 实现；真正升级/降级能力仍由设备助手/固件决定 |

## 8. 模块安装、Root 环境

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V077 | 拖入/选择多个 ZIP、去重/清单/清空，依次推送并安装模块 | `MainWindow.HiddenEnvironment.cs:612 StartModuleInstallButton_Click`、`:897` 至 `:1086` | 实现；Root |
| V078 | 自动探测 Magisk/KernelSU/APatch 管理器，多管理器时选择 | `MainWindow.HiddenEnvironment.cs:612`、`:790 ShowRootManagerSelectionDialog` | 实现；管理器命令是否可用是前提 |
| V079 | 下载/选择隐藏环境资源 ZIP；四种 Alpha/SukiSU LKM/GKI 方案 | `MainWindow.HiddenEnvironment.cs:114`、`:151`、`:1100 StartHiddenRootButton_Click`；`MainWindow.xaml:4431` | 实现/外部资源；版本范围与方案相关 |
| V080 | 自动装方案模块、配置 SukiSU SELinux 隐藏/feature、内核匹配 Pathmask、替换环境密钥文件 | `MainWindow.HiddenEnvironment.cs:447`、`:500`、`:581`、`:1821 SelectPathmaskModule` | 实现/指定资源；不保证应用检测通过 |
| V081 | 可选额外 LSP、救砖模块 | `MainWindow.xaml:4504`、`MainWindow.HiddenEnvironment.cs:1100` | 实现/外部 ZIP 内容 |
| V082 | 选装检测/工具 APK：Momo、RURU、Hunter、Luna、紫色放大镜、密钥认证、应用检测、春秋检测、MT 管理器 | `MainWindow.xaml:4526`；`MainWindow.HiddenEnvironment.cs:169 InstallDetectAppsButton_Click` | 实现/外部包；不是主项目内置检测引擎 |

## 9. 多线程断点续传

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V083 | URL、保存路径、文件名、分段数、自定义请求头 | `MainWindow.VioletDownload.cs:173 StartVioletDownloadAsync`、`:325 BuildVioletDownloadAria2Arguments`、`:337`、`:348` | 实现/aria2c |
| V084 | 开始、暂停、恢复，保留 aria2 控制文件；失效 URL 替换后续传 | `MainWindow.VioletDownload.cs:58`、`:76`、`:104`、`:122` | 实现；新 URL 必须指向相同内容，不能仅凭同名宣称一致 |
| V085 | 速度/百分比/ETA/日志、打开保存目录、退出停止下载 | `MainWindow.VioletDownload.cs:45`、`:152`、`:371`、`:404` | 实现 |

## 10. 文件管理和 APK 安装

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V086 | 内部存储/根目录切换、路径显示、进入文件夹、返回上级、刷新 | `MainWindow.xaml.cs:16243 OpenSystemZoneFolderAsync`、`:16272 LoadFileListFromPath`、`:16718` 至 `:16762` | 实现；设备根目录需 Root |
| V087 | 文件名/时间/大小/图片缩略图、多选 | `MainWindow.xaml.cs:16422` 至 `:16698`、`:16204` | 实现 |
| V088 | 多文件/文件夹导入、拖放、递归创建目录，ADB Sync 真实进度 | `MainWindow.xaml.cs:14621 ExecuteAdbSyncPushAsync`、`:15276 FileListTextBox_Drop`、`:15455`、`:15536 HandleFileTransfer` | 实现 |
| V089 | 多选导出，Root 文件经 staging 路径传输并清理 | `MainWindow.xaml.cs:14682 ExecuteAdbSyncPullAsync`、`:14783` 至 `:14889`、`:15666 Button_Click_2` | 实现 |
| V090 | 新建文件/文件夹、重命名、单项或批量删除 | `MainWindow.xaml.cs:15844` 至 `:16008`、`:16785 DeleteSelectedFilesButton_Click` | 实现；删除部分进度为动画 |
| V091 | PC 批量 APK 安装（顺序执行、安装结果） | `MainWindow.xaml.cs:16946 InstallApkButton_Click`、`:17035 InstallApksSequentially` | 实现；安装过程部分进度为动画，支持扩展以实际 `IsRecognizedApkPackagePath` 为准 |

## 11. 脱机修补、全自动 Root、GKI、AVB

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V092 | 本地管理器 APK + boot/init_boot 脱机 Magisk/Alpha 修补 | `MainWindow.xaml.cs:2465 RunOfflinePatchAsync`、`:20721 ExecuteMagiskPatchAsync` | 实现/magiskboot；解包 ramdisk、配置、重打包 |
| V093 | 修补选项：保留 verity/AVB、保留加密、vbmeta flags、Recovery、rootfs、目标架构 | `MainWindow.xaml:1668` 至 `:1698`；`MainWindow.xaml.cs:20936 CreateMagiskConfig` | 实现；应说明各项生效范围 |
| V094 | KernelSU/SukiSU/ReSukiSU 的 LKM 修补；KMI 自动或手动 | `MainWindow.OnePlusAutoRoot.cs:1199 GetSelectedAutoRootPatchScheme`、`:1244 ResolveOfflineLkmKmiAsync`、`:1504 ExecuteLkmPatchAsync` | 实现/`LKM_Patch` 工具与对应管理器资源 |
| V095 | APatch/FolkPatch 内核修补及 SuperKey 输入 | `MainWindow.OnePlusAutoRoot.cs:1343 ExecuteKernelPatchAsync` | 实现/`KernelPatch` 工具；仅 boot，不是 init_boot |
| V096 | 本地修补完成后自动 Fastboot/FastbootD 刷入、重启、安装管理器 APK | `MainWindow.OnePlusAutoRoot.cs:364 RunOfflinePatchAutoFlashAsync` | 实现；模式和解锁检查 |
| V097 | 一加全自动 Root：唯一 ADB 设备 → 品牌/机型/当前版本/KMI → ROM 匹配 → 原始 boot/init_boot 云提取 → 管理器下载 → 修补 → 解锁检查 → 刷入 → 开机等待 → APK 安装 | `MainWindow.OnePlusAutoRoot.cs:37 RunOnePlusAutoRootAsync`、`:1574 FindOnePlusRomAsync`、`:1947 EnsureBootloaderUnlockedAsync` | 实现/网络/指定一加字典；不是解锁工具；低内核版本分支会限制方案 |
| V098 | 停止 Root 作业、阶段进度、保留产物位置/手动安装提示、下载流量累计 | `MainWindow.OnePlusAutoRoot.cs:738`、`:760`、`:809`、`:2061` | 实现 |
| V099 | 从原 boot 和 AnyKernel3 ZIP 制作 GKI 镜像 | `MainWindow.xaml.cs:2267 GkiStartBuildButton_Click` | 实现/magiskboot/AK3 内容 |
| V100 | 分析 vbmeta 公钥/描述符，判断旧/新联想 AVB 签名方案 | `MainWindow.xaml.cs:3174 AvbAnalyzeVbmetaButton_Click`；`Avb/NativeAvbRebuilder.cs:28 AnalyzePublicKeys` | 实现 |
| V101 | 联想非链式签名（boot/init_boot/vbmeta） | `MainWindow.xaml.cs:3285 RunAvbRebuildToolAsync`；`Avb/NativeAvbRebuilder.cs:156 Rebuild` | 实现/原始镜像/PEM |
| V102 | 联想链式签名 | 同上，`MainWindow.xaml.cs:3492 IsAvbChainedMode` | 实现/PEM |
| V103 | 联想新版 AOSP chain：vbmeta、boot、recovery、vbmeta_system | `MainWindow.xaml.cs:3497 IsAvbNewAospMode`；`Avb/NativeAvbRebuilder.cs:114 RebuildAospChain` | 实现/PEM；输出复制到新位置，再验证 |

## 12. 应用管理

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V104 | 安装应用列表、标签/版本/包名、第三方/系统过滤、搜索、多选、复制包名 | `MainWindow.xaml.cs:3831 ReadAppListButton_Click`、`:4037` 至 `:4057`、`:4733`、`:4762` | 实现；含 aapt/设备元信息处理 |
| V105 | 查看冻结应用、批量冻结/解冻 | `MainWindow.xaml.cs:4151 FreezeSelectedAppsButton_Click`、`:4240`、`:4328` | 实现；包管理命令 |
| V106 | 提取指定 APK 到 PC | `MainWindow.xaml.cs:4479 ExtractApkButton_Click` | 实现；需确认 split APK 是否完整覆盖再声称完整备份 |
| V107 | 冻结/解冻小米系统更新 | `MainWindow.xaml.cs:4598`、`:4628` | 实现；固定厂商包名 |
| V108 | 清除应用数据、卸载所选应用 | `MainWindow.xaml.cs:4667 ClearAppDataButton_Click`、`:4092 UninstallSelectedAppsButton_Click` | 实现；影响范围需明确 |

## 13. 通用固件与 Recovery 工具

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V109 | OPLUS 散包 Super 合并，解析 super_def/分区/镜像、sparse 展开、调用打包器 | `MainWindow.xaml.cs:21502 StartSuperPackButton_Click`；`SuperMaker.cs:56 MakeSuperFromDirectoryAsync`、`:108 MakeSuperImgAsync` | 实现/打包工具；可选清理 my 分区 |
| V110 | OFP 解密/解包 | `MainWindow.xaml.cs:17263 StartOfpExtractButton_Click`；`OppoOfpExtractor.cs:46 ExtractAsync` | 实现；支持格式由解析器限定 |
| V111 | OPS 解密/解包 | `MainWindow.xaml.cs:17595 StartOpsExtractButton_Click`；`OnePlusOpsExtractor.cs:72 ExtractAsync` | 实现；支持格式由解析器限定 |
| V112 | OFP 分段 Super 查找/排序/映射 variant，合并成完整 Super | `MainWindow.xaml.cs:17503 StartMergeOfpSuperButton_Click`；`OfpSegmentedSuperMerger.cs:42 FindSegments`、`:75 FindMappedVariants`、`:199 MergeAsync` | 实现；非简单无条件文件拼接 |
| V113 | 镜像目录生成 Fastboot 线刷脚本；可排除 persist/ocdt/fsc/fsg/modemst 等敏感镜像 | `MainWindow.xaml.cs:17701 GenerateFlashScriptButton_Click` | 实现；界面称 TXT，**实际输出 `flash.bat`**；不能照搬易误解文案 |
| V114 | Payload 卡刷解包目录转通用 Fastboot 线刷、自动重启与清数据（FRP/metadata/userdata 擦除及 -w）选项 | `MainWindow.xaml.cs:17828 StartConvertFlashButton_Click` | 实现；镜像/分区适配由设备决定 |
| V115 | TWRP Recovery 分区表读取、回读选中分区 | `MainWindow.xaml.cs:17958 HandleReadPartitionTable`、`:18165 ReadOutPartitionButton_Click_New` | 实现；ADB Recovery/权限 |
| V116 | TWRP 分区写入、ZIP 推送 `/sdcard` | `MainWindow.xaml.cs:18364 WriteSelectedPartitionButton_Click`、`:18477 PushZipToSdcardButton_Click` | 实现；主 TWRP 卡片没有独立擦除按钮，README 的擦除不能据此认定有同区入口 |
| V117 | OCDT 生成：Project ID、MTK 8 MiB/高通 128 KiB、standard/fill02/geyixue_fill | `MainWindow.xaml.cs:6958 GenerateOcdtButton_Click`、`:7309 Generate8MbOcdt`、`:7365 Generate128KbOcdt`；`MainWindow.xaml:9440` | 实现；**本地 C# 生成**，README 称“在线”不准确 |

## 14. Payload / ZIP 文件提取

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V118 | 本地 payload.bin、ZIP、HTTP(S) URL 打开；读分区和版本元数据 | `MainWindow.Payload.cs:332 ReadInfoButton_Click`；`Payload_Dumper_C#/Core/PayloadProcessing.cs` | 实现；full OTA |
| V119 | URL/请求头准备，魅族链接解析，远程 ZIP Range 读取 | `MainWindow.Payload.cs:79 ResolveMeizuPayloadInputAsync`、`:115 PreparePayloadRemoteSourceAsync`；`Payload_Dumper_C#/Core/RandomAccessReaders.cs`、`ZipStoredEntryLocator.cs` | 实现/服务器 Range/可解析压缩格式 |
| V120 | 搜索、全选/部分选择分区，按需提取，输出路径选择、进度、速度、取消 | `MainWindow.Payload.cs:290`、`:480 ExportButton_Click`、`:667 PayloadStopOperationButton_Click`、`:719` | 实现；读信息阶段存在模拟进度，不能当真实下载百分比 |
| V121 | 非 Payload 普通 ZIP/售后包文件清单和选择性解压 | `MainWindow.Payload.cs:604 TryPrepareRemoteGenericZipAsync`、`:1109 TryHandleGenericZipOnOpenErrorAsync`、`:1184 ExportGenericZipEntriesAsync` | 实现；压缩方式限制 |
| V122 | 错误分类/错误编号/异常文件记录/取消清理部分文件 | `MainWindow.Payload.cs:775`、`:793`、`:920`、`:1259` | 实现 |
| V123 | 差分 OTA | `Payload_Dumper_C#/App.xaml.cs:67`；`Core/PayloadProcessing.cs:475`、`:506` | **不支持**；源码虽有 BsDiff 类也不能推断支持完整差分恢复 |

## 15. 备份助手

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V124 | 图片列表/缩略图、选择/全选、所选图片备份 | `MainWindow.BackupAssistant.cs:141 LoadPhonePhotoListAsync`、`:205 GetPhonePhotoFiles`、`:247 PreloadAllImagesAsync`、`:656 BtnBackup_Click` | 实现；是手机到 PC 的在线 ADB 备份，不是云端服务 |
| V125 | 视频列表/选择/批量备份 | `MainWindow.BackupAssistant.cs:862 SwitchToVideosMode`、`:1162 LoadPhoneVideoListAsync`、`:1198 GetPhoneVideoFiles`、`:1335` | 实现；目录与文件类型由枚举逻辑限定 |
| V126 | 联系人内容查询，生成 VCF，下载并展示姓名/号码 | `MainWindow.BackupAssistant.cs:1376 ExportContactsAsync`、`:1472 GenerateVcfOnPhone`、`:1649 ParseVcfFile` | 实现/设备 contacts provider 权限；并非联系人全部字段保真备份 |
| V127 | 选 VCF、推送手机、打开系统导入 | `MainWindow.BackupAssistant.cs:951 BtnRestoreContacts_Click`、`:1034 UploadVcfToPhone` | 实现；默认控件 collapsed，由联系人模式状态切换；须验证系统处理器可用 |

## 16. 下载专区、ROM 专区、外部资源

| ID | 功能与实际逻辑 | 源码证据 | 状态/边界 |
|---|---|---|---|
| V128 | 分类云资源目录：驱动、Root 管理器、4.x 内核、一加 AK3、欧加 AK3、Android AK3、实用 APK、用户上传 | `MainWindow.xaml.cs:608` 至 `:615` 的源配置；`:8438` 至 `:8859` 分类处理器 | 实现/远端清单；目录嵌套、双击打开/执行 |
| V129 | 资源下载/本地目录打开、链接打开、上传网站入口 | `MainWindow.xaml:5932`、`:5998`；`MainWindow.xaml.cs:8980` 起列表解析与文件操作 | 实现/网络；用户上传只是访问网站，未找到本机完整上传服务 |
| V130 | ROM 类型/品牌/系列/机型/版本级联检索；OTA、售后/线刷、boot 链接 | `RomDownload.cs:849 ToRomApiPackageType`、`:864` 至 `:914`、`:2378 LoadRomSelectSeriesAsync`、`:2620 RefreshRomSelectBrandOptions` | 实现/`violettool.top/rom-api`；品牌覆盖由服务返回，不宜硬编码为永远全部有包 |
| V131 | ROM 链接复制、多链接/请求头解析、下载、动态链接处理（ColorOS16/魅族） | `RomDownload.cs:3231`、`:3246`、`:3844 ResolveC16DownloadUrlAsync`、`:4127 RomDownloadButton_Click` | 实现/服务；有旧本地 `127.0.0.1` 动态解析后备路径，源码本身未含该服务部署 |
| V132 | 启动 Neko/NDM 下载器 | `RomDownload.cs:3539 LaunchNekoDownloader_Click`、`:3544 LaunchNdmDownloader_Click` | 外部可执行文件，不是内置下载器等价实现 |
| V133 | ROM 网络修复 | `RomDownload.cs:3549 RomNetworkRepairButton_Click` | 实现；改变网络相关系统状态，移植前需审阅具体动作与权限 |
| V134 | 联想 SN/MTM 查询、Y700 预置型号、复制刷机包信息 | `RomDownload.cs:1110 QueryLenovoMachineAsync`、`:1121 QueryLenovoPackageAsync`、`:1135 QueryLenovoPackageByInputAsync`；`MainWindow.xaml:6641` | 实现/联想接口 |
| V135 | Android/MTK/Qualcomm/LibUSB/OPPO 驱动下载旧入口 | `MainWindow.xaml.cs:6521` 至 `:6561` | 遗留/外链；**LS 不能恢复这些独立驱动包**，用户已要求唯一 OPLUS Driver 3.2.1 |

## 17. 平台、依赖与不能从源码证明的事项

`SmartTool.csproj` 的实际平台为 `net8.0-windows`、WPF、Windows Forms、`win-x64`、framework dependent。包依赖含 HandyControl 3.5.1（不是 Miuix）、SharpEDL 1.0.4、Google.Protobuf、SharpCompress、ZstdSharp、System.IO.Ports、System.Management、Newtonsoft.Json、BouncyCastle。README 写 Windows 10/11 是参考项目自身声明；LS 必须继续只支持 Windows 11 x64、build 22000+。

核心运行时外部依赖：`platform-tools/adb.exe`、`fastboot.exe`、scrcpy、magiskboot、aria2c、KernelPatch/LKM 工具、PEM 签名材料、Sahara/Firehose 相关组件与 Programmer、部分资源 APK/ZIP、下载器与更新器。项目文件只为部分依赖配置复制；README 明确要求从官方完整发布包补齐工具。因此“源码有流程”不等于本地 clone 可独立运行其所有功能。没有为本审计下载/运行未知 exe、安装驱动、触发刷写、上传日志或访问远端服务。

重要静态差异/缺陷不能作为要复制的设计：

- `MainWindow.xaml.cs:6898 GetAuthorizedAdbDeviceSerialAsync` 取设备清单首个匹配项；部分旧入口也只取首个 Fastboot 设备。`Window1`、备份助手若干命令没有 `-s`。LS 必须继续显式绑定目标设备，模式切换后重新关联，不复制不确定目标行为。
- `MainWindow.xaml.cs:3100 KillFastbootProcesses`、`oujiaflash.cs:5751 KillAllFastbootProcesses` / `:5782 KillAllAdbAndFastbootProcesses` 等全局进程终止不能变成 LS 默认策略；应只停止本任务拥有的进程。
- 手动 EDL Auth 明确未实现；各通信 profile/设备回读兼容性未实测。保留 LS 当前 CID/储存/完整几何验证，不能以 Programmer 名称/云列表替代验证。
- `MainWindow.Payload.cs:649 SimulatePayloadOverallProgressOnceAsync`、`:1279 RunPayloadReadProgressSimulationAsync` 和文件删除/安装进度动画是 UI 估算，LS 应区分不确定进度和真实字节进度。
- FRP、OEM、锁 BL、分区擦除、LUN 格式化和 Root 改写属于不同影响范围，不能统一成无说明的“优化”按钮。
- 主源码包含空 TextChanged/Checked 处理器（例如 `MainWindow.xaml.cs:13710` 起）以及历史重复处理器；它们不构成额外用户功能。
- “自动 Root”不自动取得 bootloader 解锁许可；联系人导出不保证拥有读取权限；“全自动救砖”不覆盖任意损坏和任意品牌；“LUN 格式化”不是安全清除；“OCDT 在线生成”实际在本地完成。
- 上游 GPL-3.0-or-later 许可应保留，既有第三方许可证字节不可改。这里记录行为和流程，不把上游源码整体迁入 LS。

## 18. UI 结构与交互规律（源码证据，非截图视觉验收）

`MainWindow.xaml:506` 起为左侧分组菜单：主页/投屏；刷写（基本、可视、欧加、EDL、降级）；工具（模块、断点、文件、修补、应用、安卓通用、Payload、备份）；资源（下载、ROM）；关于。页面通常用“输入/设置卡 + 分区/文件表 + 主动作 + 日志/进度”结构。部分专业功能使用独立窗口（无线连接、Super 修复、容量不一致确认、ARB 方式选择、槽位/机型/版本选择），页内控件状态随模式互斥。

可借鉴的操作逻辑：输入来源可本地/URL；先读取和选择再执行；表格支持搜索/全选/总大小；动作互斥；操作显示具体分区、速度、阶段和失败项；跨模式刷写自动等待明确设备；复杂修复按阶段呈现。不能照搬的部分：顶级导航过多、固定像素大量使用、多个区域重复 Payload/修复入口、操作术语与真实产物不一致、风险选项和普通选项并排、存在默认高风险选项、语言依赖按钮文本分发（`Button_Click_1`）。

LS 的实现方向应保持已接受 R5 导航、顶部横向设备标签和右侧任务栏；通过既有 ADB/Fastboot/9008/模块/固件分区中的功能标签和可搜索工具入口覆盖上述功能。冰蓝色和 Miuix 风格需要统一组件与状态语义，不能只修改上游紫色值。所有视觉结论在真正预览/截图之前只算源码推断。

## 19. 完整覆盖验收用法

上表 V001–V135 是当前参考提交的用户能力分解，按子功能而非营销数量计数。每行可以有多个具体选项；完整覆盖要求保留对应选项/真实执行路径/结果产物，也需要另行证明 LS 的原有能力未丢失。V072/V123、V135 和明确遗留行为须在差异矩阵保留原因，不伪装成功。服务不可达、依赖缺失、无真机验证应分别标出，不把“有入口”“有后端分支”“单元测试通过”合并成完整功能已交付。
