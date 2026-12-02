# 本地 Super 镜像服务

2026-10-05。`desktop/core/super-image-service.mjs` 实现 V109 的本地 Super 构造、分析与分区提取。它调用项目内的 [LP 编解码器](lp-image-format.md)、[Super 定义导入器](super-definition-source.md) 和严格 Android Sparse 解析器；不解析工具目录，不运行 lpmake，不调用 ADB、Fastboot 或真实设备。

## 能力与范围

- 构造成功且来源 `IMAGES` 目录可用时，可选择清理残留文件或搬移指定的 rawprogram XML。两项默认关闭，执行前会列出来源路径和处理方式。执行开始前取消可以重新审阅。执行开始后，任务结果记录已删除、已移动、仅复制及未执行的条目，再次使用同一凭据会被拒绝。

- 分析完整 raw 或 Android Sparse Super，明确选择 metadata slot，保留每份 geometry、metadata 主备副本的真实校验状态。
- 从所选 slot 的 LINEAR/ZERO extents 按实际顺序提取 raw 分区；ZERO 明确写零，零长度分区生成真正的零字节文件。
- 读取用户指定 `super_def` 与固件根目录，验证每幅来源镜像，预演组容量、分区容量和物理布局，生成完整 raw 或 Sparse Super。
- 构造包含两份 geometry、全部 metadata slots 的主备副本、实际分区字节、分区剩余零填充和未分配区域零填充；完成后重新解析全部副本，重新计算每个分区的实际摘要。

本轮只提取单物理块设备的完整镜像。跨设备 extents、物理设备容量与镜像展开容量不符、需要槽后缀重写的标记会作为明确诊断返回，`canExtract:false`。未依据单个文件猜测其它物理设备。Windows 大小写相异的同名分区会阻断提取；`CON`、`NUL`、`PRN`、`COM1` 等合法 LP 名称可保留分析，但不能作为提取文件名。

构造遵守定义导入器的当前边界：一个物理块设备、4096 字节逻辑块、零 alignment offset、分区 attributes 为 0/1、组及设备 flags 为 0。不复用未校验的厂商 `super_meta` 布局，不扩大声明容量，不修改来源镜像，不自动创建缺失的非零分区输入。厂商布局、整机可启动性与刷入兼容性不在本地字节校验的结论内。

## API

```js
import {SuperImageService} from './desktop/core/super-image-service.mjs';

const service = new SuperImageService({
  now: Date.now,                  // 测试可注入
  ttlMs: 30 * 60_000,
  getAvailableBytes,             // 可省略；默认真实 statfs 可用字节
});

await service.inspect({imagePath, slotNumber: 0, signal, onProgress});
await service.extract({
  inspectionId, inspectionHash, partitions: ['system_a'],
  outputDirectory, signal, onProgress,
});
await service.prepareBuild({definitionPath, rootDirectory, signal, onProgress});
await service.build({
  planId, planHash, outputDirectory,
  format: 'raw',                 // 'raw' 或 'sparse'
  signal, onProgress,
});
service.release({inspectionId, planId}); // => {released:boolean}
await service.dispose();
```

所有输入路径均为明确的绝对路径。输出使用所选目录中的新建 `Super_*` 子目录，不覆盖已有文件。`extract` 与 `build` 分别消费后端私有预检和计划；客户端只能传 ID 与对应摘要，不能提供替代 extents、输入路径或布局。令牌默认 30 分钟、单次有效；每种缓存最多 32 条。即使执行随后失败、取消或参数被拒绝，已匹配并消费的令牌也不能重放。`release` 删除缓存；`dispose` 清空全部缓存、取消本地读写并等待全部作业关闭，旧作业不能回填缓存。

### 分析与构造计划

`inspect` 返回：

```js
{
  inspectionId, inspectionHash, createdAt, expiresAt,
  source: {
    path, requestedPath, fileSize, sha256, identity,
    format: 'raw' | 'sparse', expandedSize, expandedSha256,
    checksums, // Sparse 才有；继承严格解析器的实际校验结果
  },
  geometry, selectedSlot, selectedCopy, slots, copies,
  groups, blockDevices,
  partitions: [{name, sizeBytes, groupName, attributes, extents}],
  diagnostics: [{severity: 'info' | 'warning' | 'error', code, message}],
  canExtract,
}
```

`identity` 的 `dev/ino/size/mtimeNs/ctimeNs` 为字符串。`source.sha256` 表示文件实际字节，`expandedSha256` 表示 Sparse 展开后的逻辑字节；raw 两者一致。摘要是来源一致性证据，不代表固件签名或厂商真实性。

`prepareBuild` 返回：

```js
{
  planId, planHash, createdAt, expiresAt, rootDirectory,
  sourceFiles, definition,
  images: [{
    partition, path, format: 'raw' | 'sparse' | 'empty', fileSize,
    expandedSize, sha256, expandedSha256,
    paddingBytes, partitionSha256,
  }],
  layout: {
    imageSize, geometry, partitions, placements, metadata,
    groups, blockDevices, allocatedEndBytes, allocatableSize,
  },
  diagnostics, excluded, canBuild,
}
```

`partitionSha256` 覆盖实际展开字节及补齐到声明容量的零字节。`empty` 明确为零长分区，不从同名文件猜输入。返回对象不含 Sparse 私有索引和 LP prefix Buffer；修改客户端对象不会改动后端计划。

### 执行、失败与取消

成功返回和 `error.superResult` 使用同一结果结构：

```js
{
  operation: 'build' | 'extract',
  status: 'complete' | 'failed' | 'cancelled', cancelled,
  directory, manifestPath, imagePath, // imagePath 只用于构造
  results: [{
    name, partition, path, partialPath, sizeBytes, bytesWritten,
    sha256, expandedSize, expandedSha256,
    status: 'pending' | 'incomplete' | 'cancelled' | 'completed',
    pathVerified,
  }],
  cleanup: {status: 'not-created' | 'retained', reason},
  warnings: [{code, message, path}],
  directoryChanged, manifestError,
}
```

字段根据已发生阶段出现；不能把缺失摘要或路径当作已校验。构造完成另有 `format/expandedSize/expandedSha256/sha256/metadata/checksums` 与 `partitionVerification`，其中每项包含 `name/sizeBytes/sha256/sourceImageSha256/sourceExpandedSha256/paddingBytes/verified`。提取已经完成的项保持 `completed`；当前项取消时为 `cancelled`，尚未开始的项仍为 `pending`。取消发生在最终校验发布之后，不把已完成产物改报取消。

文件先写 `.partial`，同步关闭后完整读回并验证。发布前再次绑定完整摘要和文件身份，通过排他硬链接发布，不覆盖同名结果；发布后再次验证实际路径、大小、摘要与 inode。只有验证通过才设置 `completed/pathVerified:true`。删除临时链接前再核对该路径仍指向同一 inode；未知替代文件不会被删除。链接清理或关闭失败记入 warning，不覆盖原始失败或已完成事实。

每个输出目录包含随机所有权标记和持续写入的 `manifest.json`。目录、标记或清单被替换时停止，`directoryChanged:true/pathVerified:false`，不把旧字符串路径当作产物位置证明。若发布后的验证失败，可能保留一个已有最终文件名但 `incomplete/pathVerified:false` 的对象；这种文件不代表成功。不会递归删除输出目录，错误和取消均保留实际部分文件及可安全更新的清单。

## 数据、空间和输入变化边界

raw 来源按固定缓冲读取。Sparse 先由共享严格解析器验证头部、块边界、RAW/FILL/DONT_CARE、CRC 检查点及完整展开摘要，再创建有界随机读取索引。DONT_CARE 始终视为零；不下载或创建与整个展开大小等大的临时 raw 文件。

已知定义容量时，raw 的 stat 和 Sparse 的头部展开大小在完整来源 hash、展开 hash 之前检查。即使一个 40 字节 Sparse 声明 1 TiB 的 DONT_CARE，给 8 KiB 分区也会立即拒绝。初步头部身份与随后完整快照必须相同，实际严格 Sparse 解析也持有相同容量上限。

当前保守资源界限：文件/展开范围最多 16 TiB，metadata prefix 最多 64 MiB，Sparse 块/索引最多 262144 项。构造还要求 `imageSize/4096 <= 0xffffffff`。超限明确报错，不通过不完整扫描放行。普通 I/O 缓冲为 1 MiB；prefix 与有界索引另占内存。完整摘要与发布前后复核会多次顺序读取大文件，不能将其视为常数时间操作。

生成 Sparse 时，每个包含非零字节的 1 MiB 写入区间编码为 RAW，连续全零区间编码为 FILL 0，并写入完整 CRC。可用空间检查按照 metadata 与真实输入触达的所有 1 MiB 区间并集、RAW chunk headers、零区间 headers 及 CRC/header 计算保守上界，额外保留 1 MiB 清单余量。不能用输入文件大小之和低估分散小分区带来的完整 RAW 块。raw 构造和提取分别要求完整输出字节数加余量。运行中其它程序消耗空间仍可能导致真实写入失败，部分结果会保留。

来源每次快照绑定 canonical path、普通文件类型、文件身份及完整 SHA-256。读前/读后及发布前再次复核定义和镜像；同 inode 改字节、换 inode、截断或路径替换均不能成为已确认内容。输出验证包括严格重解析、与计划全部 prefix 字节比较、每个 metadata slot 解析、每个分区实际 extent 摘要及零 padding，不仅检查输出文件存在。

## 进度和错误

服务进度 `phase`：`hashing-source`、`verifying-sparse`、`reading-metadata`、`preparing-build`、`extracting-partition`、`building-super`、`verifying-output`、`verifying-partition`、`publishing`、`complete`。定义导入器还会转发 `super-definition-partition`。相关阶段附 `bytes/totalBytes`、`partition`、`completed/total`、`outputBytes` 或 `directory`；这些是阶段进度，不能把某个来源的 hash 百分比当作整个任务百分比。回调异常不控制服务流程；取消应使用 `AbortSignal`。

服务错误前缀为 `SUPER_IMAGE_`，主要为 `CANCELLED/TOKEN/SOURCE_CHANGED/UNSUPPORTED/SPACE/OUTPUT_CHANGED/VERIFY/INPUT/FORMAT/LIMIT/STOPPED/OUTPUT`。LP、定义、Sparse 的具体格式错误保留各自 `LP_`、`SUPER_DEFINITION_`、`SPARSE_IMAGE_` 代码。活跃作业的 AbortError 在出口统一为 `SUPER_IMAGE_CANCELLED`。执行已创建结果对象时错误附 `superResult`；预检及执行入参在创建输出前拒绝时可以没有产物结果。

## 验证记录

本轮代码定稿后运行：

```text
node --test tests/core/super-image-service.test.mjs tests/core/lp-image-format.test.mjs tests/core/super-definition-source.test.mjs
65 / 65 passed，0 skipped
```

其中服务 20 项、LP codec 19 项、定义导入 26 项。服务测试覆盖 raw/Sparse 双向构造与提取、两槽与空分区、LINEAR/ZERO 精确字节、容量与 CRC 拒绝、来源改变、令牌过期/单次消费/release、取消和 dispose、空间上界、发布前换 inode/同 inode 改字节、真实 Windows junction 替换所有权标记、Windows 文件名冲突，以及 1 TiB Sparse 在展开前拒绝。全部使用本机有限夹具，无真实设备操作。

`tests/helpers/super-fixture.mjs` 提供共享 8 MiB 夹具，含 raw、带 FILL/ZERO/RAW 与 CRC 的 Sparse 输入、零长分区及零 padding。服务也读取独立官方 C++ serializer 产出的 LP 夹具，以验证 LINEAR+ZERO 排列；codec 的 5/5 官方函数交叉核验及其固定源码依据另见 [LP 文档](lp-image-format.md)。

服务代码定稿后，集成任务执行 `scripts/smoke-super-image-ipc.mjs`：真实 Electron 主进程、生产 Registry、IPC handlers 与本服务共 17/17 通过；报告 `external/validation/super-image-ipc-2026-10-04T16-12-17-885Z-288a0765.json`。覆盖构造/双槽分析/提取精确摘要、令牌、来源与空间失败、取消部分产物、任务排他及 shutdown；工具解析次数为 0，结束后 tasks/controllers/inflight/service maps 全为 0，临时目录已删除。这是主进程 IPC 冒烟，不是窗口完整 E2E，也不代表真实设备验证。

根任务同时记录生产构建通过（6262 modules）、接口/任务/生命周期 30 项及 Sites 4 项通过；全量核心回归由根任务记录最终结果。有限本地测试不能表述为所有厂商 Super 或真实刷机兼容性已验证。
