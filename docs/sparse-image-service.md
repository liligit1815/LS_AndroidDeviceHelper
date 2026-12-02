# Android Sparse 校验与展开

2026-10-04。`desktop/core/sparse-image-service.mjs` 是本地流式实现，不调用 `simg2img`、设备命令或未安装的工具。它用于独立固件工具，也由 Root/Recovery 分区写入服务在本机临时目录中生成 raw 数据。两者使用独立的服务实例和生命周期。

## 格式规则

实现根据 [AOSP sparse_format.h](https://android.googlesource.com/platform/system/core/+/refs/heads/main/libsparse/sparse_format.h) 与 [sparse_read.cpp](https://android.googlesource.com/platform/system/core/+/refs/heads/main/libsparse/sparse_read.cpp) 独立编写，没有复用既有 QIL/Fastboot 仅检查布局的解析器。支持主版本 1、格式规定的后续 minor 版本及尺寸字段定义的扩展头；块大小必须为正的 4 倍数，不能误当作设备的 512/4096 字节逻辑块大小。

| 块 | 严格行为 |
| --- | --- |
| RAW | payload 必须等于块数乘以块大小，按原字节输出 |
| FILL | payload 必须恰好 4 字节，按文件中的 4 字节序列循环填充 |
| DONT_CARE | 不带 payload，离线输出范围全部显式写零 |
| CRC32 | 不产生输出块、payload 恰好 4 字节，核对该位置之前的累计展开 CRC32 |

校验算法为 IEEE CRC-32/ISO-HDLC，包含 DONT_CARE 的零字节。非零文件头 checksum 必须匹配完整展开数据；零表示未提供文件头 checksum，与 [AOSP 输出器的默认零字段](https://android.googlesource.com/platform/system/core/+/310da0b9904d33d58315a974351375bbc663bf89/libsparse/output_file.c) 兼容。所有 CRC32 chunk 均验证，不能选择跳过。没有任何 CRC 字段的合法镜像仍计算完整源 SHA-256 和展开 SHA-256，并明确报告缺少该 CRC 证据。

拒绝错误 magic/主版本、短头、非法保留字段、未知 chunk、错误 payload 长度、零长度数据 chunk、块数汇总不符、截断、尾随字节、CRC 不符及容量溢出。几何乘法先使用 BigInt，转换前检查上限。当前源文件和展开文件各最多 16 TiB，缓冲区最多 1 MiB；不会将整个镜像载入内存。较大空洞也需要真正计算零数据的 SHA-256，期间可取消。

## API

```js
const service = new SparseImageService();
const analysis = await service.inspect({imagePath, signal, onProgress});
const output = await service.expand({
  inspectionId: analysis.inspectionId,
  inspectionHash: analysis.inspectionHash,
  outputDirectory,
  signal,
  onProgress,
});
service.release({inspectionId: analysis.inspectionId});
await service.dispose();
```

输入/输出均须绝对路径。`inspect` 的返回值包括 `inspectionId / inspectionHash / source:{path,fileSize,sha256,identity} / format:'android-sparse' / expandedSize / expandedSha256 / blockSize / totalBlocks / totalChunks / chunkCounts / checksums / dontCare:'zero-filled' / createdAt / expiresAt / canExpand:true`。源文件 identity 包含设备号、inode、大小及纳秒时间戳，BigInt 转为可序列化字符串。raw 输入返回 `SPARSE_IMAGE_NOT_SPARSE`，不会把无需转换的文件报为 Sparse 转换成功。

`inspectSparseImage` 和 `parseSparseHeader` 是内部可复用导出。写入服务用 `maxExpandedSize` 传入已验证的实际分区容量，使超容量 Sparse 在文件头阶段就拒绝，而不会先遍历巨大空洞计算摘要。内部 `sink` 仅供后端展开流程使用，不允许 renderer 传入。

默认令牌有效期 30 分钟，缓存最多 64 项。所有结果为副本。`expand` 对照完整摘要，接受时即消费令牌，不能并发复用同一个令牌。错摘要不会消费有效令牌。`dispose` 清空令牌，取消并等待本服务拥有的离线扫描/展开任务，不影响其它实例或已经发送的设备写入。

## 输出、取消及残留

展开前后都核对源文件完整 SHA-256 与文件身份。开始输出前检查可用空间至少为展开容量再加 1 MiB 余量；展开时真实写入每个字节，源与输出无原地覆盖。输出父目录也绑定身份。

每次在指定目录下用 `mkdtemp` 新建独立 `Sparse_*` 目录，保存所有权记录、`image.raw.img.part` 和 `manifest.json`。输出完成后 fsync，重新读取整个 raw 验证 SHA-256，最后再次核对源文件；只有全部通过才使用不覆盖已有路径的硬链接发布 `image.raw.img` 并标记 manifest 完成。硬链接不受支持或同名最终文件已存在时明确失败，不回退到可覆盖操作。

成功对象的 `status:'complete'`、`cancelled:false`，包含 `directory / imagePath / partialPath / manifestPath / sha256 / source / expandedSize / bytesWritten / manifest / cleanup`。`partialPath` 通常为 null；发布成功后若只清理临时硬链接失败，已验证 raw 仍完整，`cleanup.reason` 保留清理说明。

失败或取消抛出错误并附 `error.expansionResult`：

```js
{
  inspectionId, inspectionHash,
  directory: null, imagePath: null, partialPath: null, manifestPath: null,
  status: 'failed', // 或 cancelled
  cancelled: false,
  bytesWritten, expandedSize,
  cleanup: {status: 'not-created'}, // 创建后为 retained
  error: {code, message},
  manifest, // 若可安全更新
  manifestError, // 若清单无法更新
  warnings, // 如清单句柄关闭异常；不覆盖原始成功或失败状态
}
```

以上路径在相应产物存在时为绝对路径。统一取消代码是 `SPARSE_IMAGE_CANCELLED`，错误名为 `AbortError`。失败保留本次 `.part` 与不完整清单，记录实际 `bytesWritten`；不把残留当成成功镜像。目录或清单被外部替换时停止写入清单，不跟随其它位置继续输出。成功与失败结果都不自动删除用户请求保存的输出。

## Root / Recovery 集成

分区预检保留 `image.sha256 / fileSize` 作为原 Sparse 源证据，并另存 `expandedSize / expandedSha256 / format / sourceIdentity / chunkCounts / checksums`；`item.bytes` 是展开后需要写入的长度。原 raw 输入结构及支持保留。

执行前在服务创建的 `lsadh-partition-raw-*` 主机临时目录中完成全部 Sparse 展开，校验后仅推送相应 raw。推送前后重新核对原 Sparse 与临时 raw，远端固定程序使用展开 SHA-256 和展开字节数校验。CRC 或临时 raw 损坏时不发送分区写命令。空洞在这个流程中明确写零，不保留目标原数据。

写入结果的 `cleanup` 仍是设备暂存清理；`hostCleanup:{status:'not-created'|'cleaned'|'deferred',directory?,reason?}` 单独报告主机临时目录。主机清理要求路径范围、目录 dev/inode、canonical path 与随机所有权 marker 一致，且只删除本次自建目录。设备写入期间取消时保留临时 raw，直到正在执行的设备命令自然结束才清理，不杀设备写进程。

## 验证范围

`tests/helpers/sparse-fixture.mjs` 使用独立逐位 IEEE 算法构造校验向量，另有标准 `123456789 → cbf43926` 锚点；生产使用 Node 原生 zlib CRC32。测试逐字节对比 RAW/FILL/DONT_CARE 的预期数据，不仅用同一算法互相证明。

`tests/core/sparse-image-service.test.mjs` 包括 15 项格式、CRC、容量、输入变动、发布不覆盖、读回损坏、空间不足、取消残留、缓存/令牌、dispose 与清单更换/关闭异常测试。`tests/core/adb-partition-write.test.mjs` 共 25 项，其中新增 Sparse 实际传输 raw 字节、双摘要、容量提前拒绝、损坏阻断与设备写入取消后的临时目录寿命测试。两组共 **40/40** 通过。所有设备 I/O 均模拟，未执行真机命令。

`node scripts/smoke-sparse-image-ipc.mjs` 通过真实 Electron 主进程、生产 IPC 注册回调、ServiceRegistry、实际 Sparse 服务及本机文件输出完成 **11 组** 验证。包含离线不依赖设备风险授权、固定独立 hex 向量、源变更、令牌过期、部分输出取消、任务互斥、manifest 身份变化、关闭警告与 registry.shutdown 等待离线任务清理。错误 `expansionResult` 的路径、已写字节、`manifestError` 与 `warnings` 经公开 IPC 序列化保留。

记录：`external/validation/sparse-image-ipc-2026-10-04T14-17-29-028Z-89d44ccb.json`（包含 Registry single-flight / transitioning 生命周期更新后的重跑）。该脚本捕获注册回调进行调用，不是 renderer/preload 跨进程端到端验证。`realToolRequests=0`；测试结束任务、controller、inflight 均为 0，隔离临时目录已清理。

当前限制：不支持多个 Sparse 文件按偏移合并；不解压外层压缩包；不修复 CRC 错误；不解析文件系统内容；未据此证明任意固件可启动、可信签名或任何型号的真机写入兼容性。其它服务原有 Sparse 路径没有自动继承本模块的严格 CRC 保证。
