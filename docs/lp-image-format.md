# LP / Super 镜像编解码

实现位于 `desktop/core/lp-image-format.mjs`，只接收和返回本地内存数据，不执行工具、打开文件或访问设备。它独立于现有 QIL 使用的 `super-metadata.mjs`，没有改变旧解析器及其调用方。

## 格式依据

本轮依据 AOSP `platform/system/core` 的固定提交 `a3b721a32242006b59cb12bd62c9133632af3a2d`，覆盖 LP 10.0、10.1、10.2。主要依据为官方 [metadata_format.h](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fs_mgr/liblp/include/liblp/metadata_format.h)、[reader.cpp](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fs_mgr/liblp/reader.cpp)、[writer.cpp](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fs_mgr/liblp/writer.cpp)、[builder.cpp](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fs_mgr/liblp/builder.cpp) 与 [utility.cpp](https://android.googlesource.com/platform/system/core/+/a3b721a32242006b59cb12bd62c9133632af3a2d/fs_mgr/liblp/utility.cpp)。VioletToolBox 的 `EdlDynamicSuper/LpMake` 仅用于对照输入和分组行为；生产 JS 实现没有复制其实现。

完整物理 Super 镜像依次包含 4096 字节保留区、两份各 4096 字节的 geometry、全部 primary metadata slots、全部 backup metadata slots、对齐间隙与分区内容。LP extent 的扇区单位始终为 512 字节，不随逻辑块大小变化。10.0/10.1 header 为 128 字节，10.2 为 256 字节。geometry、header 和 tables 使用 SHA-256，而非 CRC32。

## 稳定 API

```js
readLpGeometry(prefix)
// prefix 至少包含前 12288 字节。
// => {metadataMaxSize, metadataSlotCount, logicalBlockSize,
//     metadataRegionSize, selectedCopy, copies, warnings}

parseLpImageMetadata(prefix, {imageSize, slotNumber = 0})
// prefix 必须覆盖 geometry.metadataRegionSize。
// imageSize 是完整 raw 或 Sparse 展开大小，不是 prefix.length。
// => {geometry, selectedSlot, selectedCopy, slots, copies, warnings,
//     version, majorVersion, minorVersion, headerSize, headerFlags,
//     tablesSize, descriptors, metadataSha256, groups, blockDevices,
//     partitions, validation}

buildLpLayout({
  deviceSize, // 可选；提供时必须等于唯一 blockDevice.sizeBytes
  blockDevices: [{
    name: 'super', sizeBytes, alignment: 1048576,
    alignmentOffset: 0, blockSize: 4096, flags: 0,
  }],
  metadataMaxSize: 65536, metadataSlotCount: 2,
  logicalBlockSize: 4096, alignment: 1048576,
  minorVersion: 0, headerFlags: 0,
  groups: [{name: 'main', maximumSize, flags: 0}],
  partitions: [{name: 'system_a', sizeBytes, attributes: 1, groupName: 'main'}],
})
// => {prefix: Buffer, imageSize, geometry, partitions, placements,
//     metadata, allocatedEndBytes, allocatableSize}
```

`metadataRegionSize = 12288 + metadataMaxSize × metadataSlotCount × 2`。构造返回的 prefix 只覆盖该区域，调用方负责把之后的间隙、未使用区域和分区剩余空间确定地填零。每个 metadata slot 的主备内容均写入同一份完整布局。

没有提供 `blockDevices` 时，可用 `deviceSize` 构造默认单个 `super` 设备。没有提供 `default` 组时自动添加无限容量的 `default`；其它组必须显式声明。省略的分区 `groupName` 为 `default`。`attributes` 是数值位掩码；构造仅接受 `0` 或只读 `1`。`imagePath`、`provenance` 等来源字段不参与编解码，服务层需独立绑定来源和摘要。

解析结果中：

- `partition` 为 `{name, groupName, sizeBytes, attributes, extents}`。
- `extent` 为 `{type:'linear'|'zero', startSector, numSectors, targetSource, partitionOffsetBytes}`。`startSector` 是物理扇区地址；ZERO 的 `startSector`、`targetSource` 均为零，内容必须由调用方填零。`partitionOffsetBytes` 是该 extent 在分区内的逻辑起点。
- `blockDevice` 为 `{name, sizeBytes, firstLogicalSector, alignment, alignmentOffset, flags}`。
- `group` 为 `{name, maximumSize, flags, usedBytes}`；`maximumSize:0` 表示不限制组容量。
- 构造的 `placement` 为 `{partitionName, partitionOffsetBytes, offsetBytes, lengthBytes, sourceIndex:0}`。`sourceIndex` 指唯一物理设备，不是分区输入数组索引；零长度分区没有 placement。

所有返回数值均为 JavaScript 安全整数；不把大于安全范围的 uint64 截断成 Number。错误 `code` 使用 `LP_` 前缀。

## 校验与副本状态

两份 geometry 独立校验。一份损坏可使用另一份，但发出冗余损失警告；两份都损坏或者两份 checksum 均有效却内容不同，明确拒绝。

全部 metadata slot 的 primary 和 backup 都独立检查。选定槽只有一份有效时返回该副本并警告；两份都有效却内容不同，拒绝猜测新旧。未选槽损坏或冲突会记入 `slots` 与 `warnings`，不把它描述为有效槽。选定槽损坏会抛错。不同槽之间允许不同布局；仅同槽主备必须一致。`validation.allSlotsValid` 表示每个槽都存在一致可用的副本，不表示所有冗余副本都完好；`copies` / `slots[].copies` 保留每份的结果。

校验包括：

- header/version/size、10.2 保留字段、各级 SHA-256；descriptor 大小、边界、乘法溢出、表间重叠或间隙、未归属的 tables 字节。
- ASCII 名称、NUL 后填零、名称唯一、已知 partition/group/device flags、默认组、group/extent 索引、extent 不能重复归属或无人归属。
- 全部 LINEAR extent 的实际块设备边界、保留区边界、逻辑块对齐、同一设备上的物理重叠；不同设备独立检查，不将 source 1 的地址解释成 source 0。
- ZERO extent 的 target 字段必须为零；extent 长度为正，零长度分区通过零个 extent 表达。
- 分区大小及组内实际用量、有限组最大值、设备可分配容量、安全整数运算；有效 device alignment / alignmentOffset 的扇区单位和范围。

10.2 header flags 是 AOSP 定义的可扩展信息字段；未知位保留并警告，不据此推断功能。已知 retrofit suffix flags 也原样保留，不自动把名称改成 `_a` / `_b`。包含此类标记的提取或重建应由服务层明确处理或拒绝。

解析物理 extent 起点和大小按 logicalBlockSize 检查。设备的 alignment 是更大的推荐分配单位，不能据此要求每一个已有碎片都在 1 MiB 边界上。非零 alignmentOffset 可分析并保留；本轮构造明确拒绝，避免自创堆叠设备的偏移规则。

## 构造范围与限制

本轮生成完整单盘 Super，分区依输入顺序放置，每个非空分区一个 LINEAR extent。分区起点按声明 alignment 对齐；零 alignment 使用 logicalBlockSize。分区大小必须本来就是逻辑块的整数倍，不会偷偷扩大用户输入。AOSP builder 的 ResizePartition 会向上取整；这里采用明确拒绝，让服务层展示需要修正的大小。

构造支持 LP 10.0–10.2、一个或多个 metadata slots、只读属性、分组限额、空分区；所有副本完成后用严格解析器重读。构造不接受多盘、retrofit suffix flags、非零 alignmentOffset 或未知属性。10.2 可显式传已知 `headerFlags` 0–3；其它版本必须为零。

解析可描述多盘 extent，但只验证给定完整镜像大小与第一个物理设备大小一致，不代表其它设备文件实际存在。服务层本轮只开放完整单盘镜像，必须继续拒绝跨设备提取和构造。`super_empty.img` 是另一种无完整保留区及主备布局的 metadata-only 容器，本 API 不把它当完整 Super 自动补全。

为限制不可信输入的内存消耗，metadataMaxSize 最大 16 MiB、slot count 最大 32、完整 metadata prefix 最大 128 MiB；以上限制会明确报错。服务层可以设置更小的读取上限。逻辑块、capacity、metadata/table 的数字均有安全范围检查。组最大值还必须不超过全部设备实际可分配空间；有限组之间的最大值不相加，因为主备组的容量额度可以重叠，真正已占用的 LINEAR 范围仍禁止重叠。

## 验证记录（2026-10-04/05）

`node --test tests/core/lp-image-format.test.mjs`：**19 / 19 通过，0 跳过**。其中的 `tests/helpers/lp-fixture.mjs` 使用固定独立向量，而非调用本模块生成期望值。其 28672 字节 prefix SHA-256 为：

```text
e773eeab310a02813824eeca0404253755d7a6f1a543ba0d2eb03f2d7c4740ce
```

独立向量由上述 AOSP pin 的 `SerializeGeometry` / `SerializeMetadata` 原始 C++ 函数体生成，包含 LP 10.2、两槽主备、LINEAR、ZERO、零长度分区和两个组。Windows MSVC 本地编译的校验程序还使用原始 `ParseGeometry`、`ReadMetadataHeader`、`ParseMetadata` 的内存读取路径。为 Windows 独立编译添加的适配仅包括内存对象容器、日志、packed 声明兼容及 BCrypt SHA-256；没有替换 AOSP 格式解析或序列化算法。原始源码和 Apache 许可原文保留在外部验证目录，生成工具不进入产品或 Git。

额外运行的 **5 / 5 cross-check 通过**：

1. JS 生成 LP 10.0、10.1、10.2，各三个槽位的六份主备 metadata，均通过官方 reader；经官方 serializer 回编码与原 metadata 逐字节相同。
2. 官方 serializer 的固定向量由 JS parser 完整解析；fixture 字节与原始 oracle 产物一致。
3. 损坏 header checksum 的负向样本确实被官方 reader 拒绝。

本地保留 `external/validation/lp-format-a3b721a/{build-oracle.mjs,oracle-build.json,cross-check.mjs,cross-check-report.json}`，包含来源文件/可执行程序/产物哈希、编译输出、每例的参数与官方输出。最终本次 oracle 可执行程序 SHA-256 为 `594e2c8c560ad860d566b34cb75890d514cb4b0f2ced7be2c12bf18e598d74a6`。可在有 MSVC 的此验证环境重建并复核，但测试套件不依赖外部二进制存在。

该程序是官方内存 reader/serializer 的 Windows 验证封装，**不是完整 lpdump/lpunpack**。证据证明 metadata 二进制兼容和校验行为，不证明真实硬件、设备刷写、分区内文件系统或厂商扩展的兼容性。本轮没有执行任何设备命令。
