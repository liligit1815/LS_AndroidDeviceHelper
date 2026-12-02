# V114 清数据语义与后续实现研究

研究日期：2026-10-04。仅阅读 Violet、LS 源码与 AOSP 官方来源，没有运行 Fastboot、格式化工具或任何设备命令。本文件是实现建议，不代表新增能力已交付；V114 的完整清数据流程仍未完成。

## 参考项目的实际行为

参考提交为 `4018e635ab7846556f9861711de7e5cd47464b5c`。`external/reference/VioletToolBox/VioletToolBox/MainWindow.xaml.cs` 的 `StartConvertFlashButton_Click` 在刷完目录后，读取独立的“清除数据”和“自动重启”复选框。

| 位置 | “清除数据”执行顺序 | 含义 |
| --- | --- | --- |
| 17940–17941 | `reboot-bootloader`，最多循环等待 6 次、每次 3 秒 | 先回 Bootloader；此分支没有在等待最终失败时明确终止 |
| 17942 | `erase frp` | 独立 FRP 擦除，不能隐藏在普通 userdata 格式化说明中 |
| 17943 | `erase metadata` | 独立 metadata 擦除 |
| 17944 | `erase userdata` | 独立 userdata 擦除 |
| 17945 | `-w` | 交给所用 Fastboot 版本解释的复合擦除/格式化流程 |
| 17949–17952 | 仅当另选“自动重启”时 `reboot` | 清数据与末尾重启是两个选项 |

`ExecuteFastbootCommandLive`（18129）每次重新读取当前选择的 serial；只等待进程退出，既不检查 ExitCode，也不返回结构化状态，并吞掉异常。调用方随后无条件记录完成。因此应对齐它提供的功能范围，不能沿用其“完成”判定或操作中重新绑定目标的方式。参考没有提供此流程已经成功运行于某一型号的证据。

## `-w`、`erase`、`format` 的边界

本次读取 AOSP `platform/system/core` 的 main，解析到提交 `a3b721a32242006b59cb12bd62c9133632af3a2d`。下述链接固定到该提交，不能据此断言本机未知版本的二进制完全相同。

独立 `fastboot -w` 构造 userdata、cache、metadata 三个 WipeTask，按此顺序执行；没有 FRP，也不会自行添加末尾重启。`format` 分支调用文件系统生成逻辑，再将生成镜像刷入；该分支没有先发送独立 erase。裸 `erase` 只发擦除命令，即使设备声明 ext4/f2fs 也不负责创建文件系统。[AOSP fastboot.cpp：Main 与 fb_perform_format](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/fastboot.cpp)

每个 WipeTask 先读 `partition-type:<name>`：查询失败或类型为空时直接结束该项；有类型时执行 erase，然后尝试格式化。格式化采用“允许不支持时跳过”的模式。故参考中 userdata、metadata 的显式 erase 与新版 `-w` 内的 erase 存在重复；是否保留重复应在设计与记录中明确，不能无说明地改成另一套操作。[AOSP task.cpp：WipeTask::Run](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/task.cpp)

`-w` 中不支持的文件系统可能仅提示已擦除但未自动格式化后继续；查询类型失败也可能被跳过。整个进程退出码为 0、日志出现 Finished，或某个步骤出现 OKAY，都不足以证明所有预期分区已完成格式化。格式化工具启动/生成失败、刷写失败则是另外的失败路径，不能笼统解释成“`-w` 忽略所有错误”。显式 `format` 使用严格模式，不应在不支持时降级为 erase。[AOSP fastboot.cpp：fb_perform_format](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/fastboot.cpp)

上述是独立 `-w` 路径。`flashall` / `update` 的镜像列表、fastboot-info 与 super 处理另有流程，不能将其附加行为隐式混入本功能。

## 文件系统与主机依赖

AOSP 的主机生成器只注册 ext4、f2fs。ext4 使用 Fastboot 所在目录的 mke2fs，创建 Android sparse 格式镜像，块大小固定 4096，并通过同目录 mke2fs.conf 设置配置来源；容量转换为 4096 字节块数。f2fs 调用同目录 make_f2fs，传入容量和 Android 配置。casefold、projid、compress 会影响生成参数，不能无设备兼容证据默认启用；这条空文件系统路径没有调用 e2fsdroid 或 sload_f2fs。[AOSP fs.cpp：generate_ext4_image / generate_f2fs_image](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/fs.cpp)

构建配置列出 mke2fs、make_f2fs、make_f2fs_casefold；Windows 还涉及 AdbWinApi/AdbWinUsbApi。mke2fs.conf 在此 Android.bp 的 required 中属于非 Windows 分支，而生成代码仍设置其路径；不能仅凭源码列表假定某个 Windows 发布包实际包含所有这些文件或具备相同配置，需对实际分发包核验。无需为了此功能增加整套未使用的工具。[AOSP Fastboot 构建依赖](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/Android.bp)

本工作区没有可用 `tool/`、平台工具 ZIP 或已验证的安装路径，因此未核实实际 Fastboot 版本、EXE 哈希、生成器版本及配置文件。`docs/build-inputs.json` 留有 2026-09-23 外部 ZIP 的历史 SHA256 `45f4d63113e895ebde0c90f194099a4676b6ac653bd28d54314a9e022bbc1a99`，不包含精确工具版本，也不是当前文件存在的证明。`scripts/prepare-tools.mjs` 会复制整个 platform-tools 目录；未来需在发布验证中记录真实版本、文件清单、哈希和格式化依赖。官方 latest 下载地址会随版本变化，Windows mke2fs 也曾有修复记录，不能用文件名 latest 代替版本绑定。[官方 Platform Tools 发行记录](https://developer.android.com/tools/releases/platform-tools)

## 设备证据与限制

`partition-type` 是设备报告的格式化类型，并非读取分区超级块后的独立检测。AOSP fastbootd 在没有 Fastboot HAL 时可以返回 raw；这不能直接解释为“盘上从来没有文件系统”。其容量来自实际打开的块设备；`is-logical`、`has-slot` 应分别核对，未知不能当 no。[AOSP variables.cpp：GetPartitionType / GetPartitionSize / GetPartitionIsLogical](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/device/variables.cpp)

AOSP fastbootd 在锁定设备上拒绝 erase；在 snapshot 更新中保护 userdata、metadata、misc。userdata 的 erase 还可能调用设备的 OEM 擦除后处理。因此 Bootloader 和 fastbootd 的同名命令不能被视为无条件等效，也不能将命令成功扩大成安全销毁、账号解除、设备可启动或已通过挂载验证。[AOSP commands.cpp：EraseHandler / OemPostWipeData](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/device/commands.cpp)

## 建议的结构化实现

以下为下一阶段建议，不是已有 API。复用现有计划、阶段、身份检查和一次性确认机制，新增受限动作；不接受自由命令或任意文件系统生成参数。

| 结构动作 | 明确效果与结果 | 限制 |
| --- | --- | --- |
| `erase` + 明确 partition | 仅记录该分区擦除命令已确认 | 绝不标成格式化；FRP 为独立敏感动作与确认项 |
| `format` + 明确 partition + 已核实 fsType | 生成空文件系统镜像并刷入；分别记录生成、传输、写入状态 | 只允许已核实 ext4/f2fs，不支持不改成 erase |
| 后台 `wipe` 计划展开 | 将固定版本的 userdata/cache/metadata 策略展开成可见子步骤 | 不以一个不透明 `-w` 进程掩盖跳过项；FRP 不属于此动作 |
| 阶段切换、末尾 reboot | 使用已有明确模式阶段与目标绑定 | 默认不重启；未完成清数据时不继续末尾重启 |

若提供“参考兼容流程”，预览应逐条列出 Bootloader 切换、FRP/metadata/userdata 显式擦除、随后 wipe 的各子动作及重复擦除关系。也可另提供明确说明的去重方案，但不能把它称为完全相同的命令序列。不要用一个泛化的“清数据”勾选隐藏 FRP。

建议先在任何设备擦除前完成以下准备，形成后端持有、不可由 renderer 伪造的检查快照：

1. 固定 serial、product、实际 `serialno`、解锁状态、模式、工具文件身份与版本；目标、选项、访问模式改变即使旧确认失效。参考流程要求 Bootloader，进入该阶段后重新核对全部目标；不因失败自动改走 fastbootd。
2. 每个目标读 `partition-type`、`partition-size`、`has-slot`、`is-logical`。容量严格为正整数并在实现上限内；不按名称猜存在、不自动扩槽。缺失、未知、协议错误分别记录。可选 cache 缺失只有可靠证据才可显示不适用，单纯 getvar 失败不能当“没有 cache”；用户排除后须形成新计划，保留偏离完整 wipe 的说明。
3. 读取 `snapshot-update-status`：snapshotted/merging 阻断；unknown/不支持不能当 none。初版可严格阻断，后续只能通过明确的型号/模式证据支持已知不具备此能力的设备。禁止自动 `--force` 或 cancel snapshot。
4. 格式化读取 `erase-block-size`、`logical-block-size` 与 `max-download-size`；校验范围、单位与幂次。AOSP 对块大小缺失/无效可用 0 默认值，应用如采用该路径必须记录为未提供优化信息，不能伪造实测值。ext4 4096 对齐及生成器最小容量需显式验证，不能静默截短。
5. 绑定生成器与配置的真实文件身份/哈希、独立临时目录与空间；预生成所需文件系统镜像，严格校验 sparse 结构、展开容量和摘要，全部就绪后才允许首个 erase。这样依赖缺失、路径含空格/中文、空间不足、生成器失败不会发生在已擦除 userdata 之后。此方案比直接调用 `format` 多一层准备，需要专门实现与本地夹具验证。
6. 每个破坏性子步骤前再核对身份、模式和几何；每步保留真实完成状态。取消采用写命令边界等待，已发命令不强杀、不宣称回滚；失败/身份变化后停止后项，保留 `erased-but-not-formatted` 等不可撤销结果。

其中第 5 项如暂未实现，只能诚实暴露现有单分区 format 的验证边界，不能把“生成器文件存在”称为预生成成功。已有 `FastbootService.performAction` 将 erase 与 format 分开，format 只接受设备报告的 ext4/f2fs，且要求成功响应；它没有本研究建议的完整清数据计划、依赖预生成、分项 wipe 结果。因此不是 V114 全流程的替代品。

## 后续验收范围

至少覆盖：userdata ext4/f2fs；metadata raw 只擦除；cache 缺失与查询失败区分；退出 0 但发生跳过；生成器缺失/配置变更/失败；空间不足和中文/空格路径；几何/身份/模式变化；snapshot 活动；明确 FRP 确认；擦除后格式化失败；取消当前命令后不发后项；未完成不自动重启；结果在 IPC、任务和页面中保留。先使用假 Fastboot 和本地生成文件夹具，工具恢复后再做不连接设备的生成器验证；真机清除数据验证必须单独安排，不能从单元测试或 AOSP 源码推导设备兼容结论。

## 2026-10-04 后续：官方 Windows 生成器已实际离线验证

上述“工作区没有可用工具”是最初研究时的情况，保留作为历史证据。后续从官方 Platform Tools 页面确认 Windows 直链，将当前官方包下载到独立 `external/validation/fastboot-format-official-20261004-233201/`，没有修改应用 toolRoot 或发布包。source.properties 为 37.0.1，ZIP SHA-256 为 `45f4d63113e895ebde0c90f194099a4676b6ac653bd28d54314a9e022bbc1a99`；实际同时包含 mke2fs.exe、mke2fs.conf、make_f2fs.exe 及必要本机动态库，没有补造配置。[官方下载页面](https://developer.android.com/tools/releases/platform-tools)

新 FastbootFormatService 默认 runner 在中文空格目录真实生成并验证 256MiB ext4 和 f2fs：mke2fs 1.47.2、mkfs.f2fs 1.16.0，Sparse 文件分别 57,492 和 90,352 字节，展开容量与超级块均确认 268,435,456 字节；verify 和 owned 清理成功。同目录 DLL 绑定后的最终报告为 `external/validation/fastboot-format-official-20261004-233201/validation-report.json`（2026-10-04 15:36:08 UTC），保留运行前后包内文件 hash 并确认未变，真实设备命令计数为 0。17 项 helper 测试也已通过。接口、参数、清理和验证限制详见 [离线预生成说明](fastboot-format-service.md)。

这补齐了本地预生成器质量证据，仍不等于手机擦除/刷写/挂载成功或 V114 整个流程已经通过实机验收。
