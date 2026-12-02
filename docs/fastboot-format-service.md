# Fastboot 空文件系统离线预生成

2026-10-04。此服务只在主机生成文件，**不调用 Fastboot，不查询或写入设备**。计划服务必须先取得真实目标几何、身份、锁状态与 snapshot 状态，在当前阶段所有空文件系统准备成功后，才允许该阶段首个 erase/flash。生成成功不是已格式化设备。

## 固定 API

```js
const service = new FastbootFormatService({fastbootPath, runner?, tempRoot?});
const tools = await service.inspectTools({types: ['ext4', 'f2fs'], signal});
const preparation = await service.prepare({
  targets: [{partition, fsType, capacity, eraseBlockSize, logicalBlockSize}],
  signal, onProgress,
});
await service.verify(preparation, {signal});
const cleanup = await service.disposePreparation(preparation);
await service.dispose();
```

`inspectTools` 返回无随机 ID 或时间戳的稳定证据：`{available:true,sourceRevision,fastboot,tools,dependencies}`。每个文件有 path/fileSize/sha256/identity（dev/ino/size/mtimeNs/ctimeNs 字符串）。tools 中每项另有 fsType、实际 `-V` 输出 version、configuration（ext4 同目录 mke2fs.conf，f2fs 为 null）。配置没有语义版本号，version 使用其精确 SHA-256。dependencies 绑定同目录所有 `.dll` 普通文件的成员、身份与摘要，新增、移除或更改均使准备失效。Fastboot 文件只读取摘要，版本命令也不执行。

Windows 第一次启动新 EXE 可能仅更新执行元数据 ctime。在首次版本探测前后核对相同 dev/ino/size/mtime 和完整 SHA-256 后，固化探测后的身份；之后工具/配置/镜像的完整身份和摘要均严格绑定。没有把真实内容变化当作这类元数据变化放行。

`prepare` 返回 `{id,directory,manifestPath,tools,images,space,status:'ready'}`；images 每项包含 partition/fsType/capacity/eraseBlockSize/logicalBlockSize/path/fileSize/expandedSize/sha256/identity/format:'sparse'/expandedSha256/checksums/filesystem/generator/invocation。原始清单和私有归属令牌由服务持有；方法返回副本，篡改副本的任一字段、伪造 ID 或使用已经释放的准备记录均被拒绝。`verify` 重新检查目录归属、标记、工具、配置、DLL、清单和全部镜像，返回 `{verified:true,id}`。

`disposePreparation` 返回 `{status:'removed'|'retained',directory,warnings?}`，仅删除可证明归属的本次临时目录。目录被移动、替换为 junction 或内部出现链接/子目录时保留并返回 warnings，避免追随到其他目录。`dispose` 阻止新工作、取消离线任务、等待生成进程真正退出，再清理本服务的目录并返回清理结果。取消本地生成允许终止生成器，这与设备写命令必须自然等待的规则不同。

错误代码统一为 `FASTBOOT_FORMAT_*`，取消为 `FASTBOOT_FORMAT_CANCELLED`。已创建目录的失败附 `error.formatResult={id?,directory,images,status:'failed'|'cancelled',cancelled,cleanup}`。部分完成镜像和清理警告保留，清理错误不覆盖主要失败。上层执行服务仍须单独保留已经发生的设备擦除/写入结果。

## 固定生成语义

实现依据固定 AOSP 提交 `a3b721a32242006b59cb12bd62c9133632af3a2d` 的 [fastboot/fs.cpp](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fastboot/fs.cpp)。只接受 ext4/f2fs，不接受任意命令、文件系统选项、外部镜像或任意输出文件名。

- ext4 使用同目录 mke2fs.exe：`-t ext4 -b 4096 -E android_sparse,stride=<值>,stripe-width=<值> -O uninit_bg <owned文件> <capacity/4096>`。stride 为 `max(2,floor(logicalBlockSize/4096))`，stripe-width 为 `max(stride,floor(eraseBlockSize/4096))`；环境明确绑定同目录 MKE2FS_CONFIG。默认 runner 不继承其它 MKE2FS 环境覆盖值，仅保留 Windows 加载器基本环境。
- f2fs 使用同目录 make_f2fs.exe：`-S <capacity字节> -g android <owned文件>`。未添加 casefold、projid、compression 等可选开关；`-g android` 自身的默认特性由已记录版本的生成器决定，不声称该选项完全不启用任何 Android 默认特性。
- 版本只用生成器官方支持的 `-V`。相关官方实现：[mke2fs](https://android.googlesource.com/platform/external/e2fsprogs/+/fa4c9818acbbf9d485e8b9d19b36260cd4d0f3ed/misc/mke2fs.c)、[mkfs.f2fs](https://android.googlesource.com/platform/external/f2fs-tools/+/06727cadff1dfba9e2aa89689dca906711ff5be0/mkfs/f2fs_format_main.c)。缺少生成器/配置、版本不可辨认、外部 include 配置或异常退出均不能视作可用。

容量必须正数、4096 对齐、不超过 16 TiB；块大小必须为 512 至 uint32 范围的 2 次幂，erase 块不小于 logical 块、两者整除容量。不静默截短容量，不设置未经验证的人造文件系统最小容量；真正太小的目标由实际生成器在设备擦除前明确拒绝。

空间检查采用最低暂存余量：每个目标 `min(capacity,64MiB)` 累计最多 512MiB，再加 16MiB 保留；每项生成前另检查至少 16MiB。这个估算不是完整镜像大小担保，避免要求 sparse 空文件系统占用整个 userdata 的原始容量。后续磁盘耗尽或工具失败仍发生在 prepare 返回之前，整组不会获准开始设备擦除。

结果必须是严格合法的 Android Sparse，复用已有解析器验证所有块类型、长度、块汇总、展开容量、可选 CRC checkpoint/header checksum；没有声明 CRC 不等于损坏。展开容量须与目标完全一致，块大小须 4096。额外检查展开数据的 ext4/f2fs 超级块 magic、块大小及总块数。记录压缩文件 SHA-256 与完整展开 SHA-256；不把“有 magic”独立当作格式化成功，也不声称完成 fsck、挂载、空目录语义或设备兼容性验证。

Progress phase 为 `generating-filesystem`、`verifying-generated-filesystem`、`filesystem-ready`，均带 partition；前后阶段有 completed/total，中间 Sparse 校验有真实 bytes/totalBytes。这些字节是主机镜像校验进度，不是设备已写入字节。

## 验证记录

`tests/core/fastboot-format-service.test.mjs`：17 项通过。涵盖两种固定 argv/env、工具版本/配置/依赖变化、缺失依赖、空间不足、几何、Sparse/超级块错误、合法无 CRC 镜像、整组失败、令牌篡改、junction 清理边界、取消与 dispose 等待。default runner 另以真实启动的固定 C# 假 EXE 验证中文、空格和特殊字符路径；不靠注入 runner 假设生产进程可以执行。

随后通过 [官方 Platform Tools 页面](https://developer.android.com/tools/releases/platform-tools) 确认 Windows 下载地址，下载到独立 `external/validation/fastboot-format-official-20261004-233201/`，未修改应用 toolRoot 或发布包，未运行 Fastboot 或连接手机。

| 证据 | 实际值 |
| --- | --- |
| source.properties | Pkg.Revision=37.0.1 |
| 官方 ZIP SHA-256 | `45f4d63113e895ebde0c90f194099a4676b6ac653bd28d54314a9e022bbc1a99` |
| mke2fs 实际版本 | 1.47.2 (1-Jan-2025)，EXT2FS Library android-platform-15.0.0_r5-314-ga1f793f6b |
| make_f2fs 实际版本 | mkfs.f2fs 1.16.0 (2023-04-11) |
| mke2fs.exe SHA-256 | `308304852b1f1a1449e9d9115332ab908b8a54b99f460ed1df5d109decef5be7` |
| mke2fs.conf SHA-256 | `ad58a58dcdd24d85055814ca9cac67db89d4e67c434e96774bdce0d0a007d067` |
| make_f2fs.exe SHA-256 | `a1d8e18474636972e4ebaf2617ac17c880e76642fad7fa3e51ae5cd3c1fe5d17` |

最终同目录 DLL 绑定后的报告：`external/validation/fastboot-format-official-20261004-233201/validation-report.json`，2026-10-04 15:36:08 UTC。报告保留原包完整文件清单、运行前后全部文件 SHA-256、依赖快照、固定参数和输出摘要，`packageFilesUnchanged:true`、`realDeviceCommands:0`。使用新 helper 的默认 runner 在中文空格目录真实生成两个 256MiB 空文件系统：ext4 的 Sparse 文件 57,492 字节，f2fs 90,352 字节，两者展开均为 268,435,456 字节、65536 个 4096 字节块；严格解析、verify 和 owned 清理均通过。生成镜像已清理，包与验证报告仅作为本机外部验证资料保留，不进入 Git 或发布产物。

此证据证明这份官方 Windows 包能执行本次固定的本地生成流程；不能推导其他工具版本、实际手机的刷写/挂载兼容性或完整 V114 清数据能力。
