# Rawprogram → Fastboot 离线来源导入

2026-10-04。实现文件为 `desktop/core/fastboot-rawprogram-source.mjs`。此模块只读取本地 XML、核对文件路径及声明约束，不加载 ADB/Fastboot，不生成 BAT，不执行设备命令。Fastboot 命令始终由批量计划服务根据已确认的命名分区构造。

## 参考行为与校准

VioletToolBox `MainWindow.xaml.cs:18705 ParseRawProgramXmlFiles` 将一个或多个 Rawprogram 的 `label` / `filename` 映射到可选分区表；`:18884 IsRawProgramGptEntry` 排除 GPT。参考拒绝非零 `file_sector_offset` 和重复 label；但有效项之后出现同 label 的缺文件项时，原先有效项可能残留。

LS 独立实现先收集全部 XML、再按 label 忽略大小写统一判定歧义。即使后项缺文件、文件名为空、偏移无效，前项也不会继续作为完整映射。正常非零 `start_sector` 是磁盘位置，允许保留；它不会变为 Fastboot 的文件或目标偏移。此实现未复制参考 GPL 源码。

## API 与结构

```js
const source = await importRawprogramSource({
  rawprogramPaths: [absoluteXmlPath, anotherAbsoluteXmlPath],
  rootDirectory: absoluteFirmwareDirectory,
  signal,
  onProgress,
});
```

返回：

```js
{
  kind: 'rawprogram',
  sourceKind: 'rawprogram',
  rootDirectory: canonicalRoot,
  sourceFiles: [{
    kind: 'rawprogram', path: canonicalXmlPath,
    fileSize, size: fileSize, sha256,
    identity: {dev, ino, size, mtimeNs, ctimeNs}, // 五项均为字符串
  }],
  steps: [{
    id: 'rawprogram-1-1', action: 'flash', line: 3,
    partition: 'boot_a', imagePath: canonicalImagePath,
    provenance: {
      sourcePath: canonicalXmlPath, sourceLine: 3, row: 1,
      lun: 0, startSector: 2048, numPartitionSectors: 8,
      sectorSize: 512, fileSectorOffset: 0, declaredBytes: 4096,
      sparse: false, // true / false；未声明时 null
      declaredHashes: [{algorithm: 'sha256', value: lowercaseHex}],
      originalAttributes: {/* 原属性名与解码后的值 */},
    },
  }],
  checks: [], // XML data 根上若明确 product，则保留 product 检查
  diagnostics: [],
  excluded: [{
    id, label, partition: label, filename, sourcePath, line, row,
    reason, message: reason, code, severity, acknowledgeable,
  }],
  complete: true,
  imageChecksPending: true,
}
```

`complete` 仅表示来源解析没有 error 诊断；它不表示镜像内容已经验证或设备可刷写。只要有候选步骤，`imageChecksPending` 就为 true。XML 原文件字节（含 BOM）的 SHA256 和 BigInt stat 身份一并记录；原输入顺序保留，同一 canonical XML 路径只导入一次。`row` 是文件中直接操作元素的 1 起始序号，`line` / `sourceLine` 是真实文件行号。ID 在相同输入文件顺序和 XML 内容下稳定，最终由计划 hash 绑定。

## 严格 XML 边界

- 只支持 XML 1.0、有效 UTF-8（允许 UTF-8 BOM），一个无命名空间的 `data` 根元素。支持注释和空的显式闭合 `program`；不支持嵌套操作或非空文本内容。
- 禁止 DTD、实体声明、自定义实体、CDATA、额外处理指令、namespace/`xmlns`/前缀属性、重复属性和仅大小写不同的属性。标准五种 XML 转义及合法数字字符引用只解码一次。
- 使用 XML 格式验证后再做受限结构解析。文件结构无法完整解释时直接抛错，不返回部分来源，也不能通过“承认跳过”继续。
- 最多 128 个输入，单 XML 4 MiB、总 XML 16 MiB，全部直接操作最多 2000 条；单元素最多 64 个属性，单属性原始值最多 8192 字符。UTF-16/其他编码需要由用户先转换成 UTF-8，不猜测编码。
- `data` 可声明字面 `product`；未声明或空字符串时不制造产品约束。多 XML 明确声明互相冲突的 product 为不可承认错误。外部 `expectedProduct` 由 `FastbootPlanService` 加入既有检查，不能从当前设备反推。

XML 根/source 文件越界、失去常规文件身份或读取期间变化均中止整个导入。每个 XML 的描述符和路径身份在读取前后核对，所有镜像路径解析完成后再复查全部 XML，避免长导入过程返回已变化来源。

## 条目与路径规则

只有无歧义的 `program` 条目产生 `flash <命名分区> <完整镜像>` 候选。不会将空 filename 转为擦除，不会从 `patch`/`erase` 转换命令，不自动插入解锁、回锁、重启或模式切换。

分区 label 必须符合明确的命名规则；同 label（忽略大小写）的全部操作参与分组。重复记录即使引用同一镜像也不自动去重。`PrimaryGPT`、`BackupGPT`、`GPT` label，或文件基名以 `gpt_main` / `gpt_backup` 开头的 program，作为 `RAWPROGRAM_GPT_EXCLUDED` 中性排除；不读取它们的镜像、也不计算 GPT 表达式。

镜像 filename 必须是相对 **该 XML 所在目录** 的路径。接受 `/` 或 `\`；允许 `..` 仅用于仍在根目录内的导航。拒绝绝对路径、UNC、驱动器相对路径、环境变量、ADS、Windows 保留名和模糊尾点/尾空格；首尾空白不会静默去除后指向另一个文件。常规文件与 canonical 路径都要核对；真实 junction 指向根外也会拒绝。文件不存在、空文件、目录及越界会有明确排除记录。

即使另一条同 label 或范围本身无效，也不能把已知越界隐藏成可承认的“重复条目”。GPT 已排除项不用于打开任何镜像路径。

## 声明约束与真实镜像验证的分工

以下字段按明确十进制整数解析，不计算算式或推测容量：

| 字段 | 约束 |
| --- | --- |
| `file_sector_offset` | 缺省 0，仅允许 0；非零为片段 |
| `start_sector` | 必填，允许 0 或正常非零；表达式不支持 |
| `num_partition_sectors` | 必填，必须大于 0 |
| `SECTOR_SIZE_IN_BYTES` | 必填，512–65536 之间的 2 的幂 |
| `physical_partition_number` | 必填，0–65535 的来源 LUN 数值，不是设备事实 |
| `declaredBytes` | 由 count × sectorSize 推导；所有字节起止和长度必须在安全整数范围 |

可选 `start_byte_hex`、`size_in_KB` 必须和这些范围精确一致；KB 小数使用整数分数核对，不依赖浮点容差。同 LUN 不同 label 的已知字节范围若相交，冲突候选不会导入；缺文件但有完整声明的行也参与冲突检查。相邻范围与不同 LUN 的相同位置不冲突。GPT 中性条目不参与普通分区重叠判断。

`sparse` 只允许 true/false；缺省为 null。支持 `sha256`/`sha256sum`、`md5`/`md5sum` 属性，相同算法的多个声明须一致且长度正确。`readbackverify=false` 可保留；true 不会被误表示为已支持的设备回读校验。未知 program 属性排除，避免忽略额外操作语义。

此 helper 只核对镜像文件的存在、非空和路径身份，不为导入再次读取数 GB 镜像。接入的 `FastbootPlanService` 对真实镜像执行既有 raw/sparse 解析、展开大小和摘要检查：

1. 实际完整展开字节数必须等于 `declaredBytes`，不能用较小片段或更大镜像绕过来源范围。
2. 若声明 sparse，必须和实际格式相同；Android sparse 的结构/CRC 由现有严格解析器检查。
3. 声明的 SHA256/MD5 必须等于实际文件摘要。来源 XML、provenance、排除项及镜像身份共同进入计划 hash。
4. 派生选择、设备检查和执行期间继续复查来源与镜像；修改 XML 后不能继续发送后续步骤。
5. 原设备 product、serial、槽位、容量、模式、解锁状态和明确确认仍由计划服务验证。XML LUN/LBA 不用于声称设备 GPT 对应，也不变为 Fastboot 参数。

## 明确跳过与取消

行级 `diagnostics` 有对应 `excludedId`。缺文件、重复 label、片段、无法解释的范围或操作等，默认 severity=error，只有 `acknowledgeable:true` 的 ID 才可由计划服务的 `selection.acknowledgedExclusions` 明确承认。承认只降为 warning 并保留排除清单，不能恢复无效写入步骤。GPT 的 info 排除无需承认。

XML 结构/声明/命名空间错误、来源文件不可信、真实路径越界、不安全文件身份不可通过承认放行；无候选镜像及 product 冲突也保持阻断。所有选择及承认均由私有后端计划绑定，renderer 不能传入自造映射替代解析。

取消抛 `FASTBOOT_PLAN_CANCELLED` / `AbortError`，不会返回成功的半份解析结果。进度回调失败不改变解析结果。未创建临时镜像或导入产物，也没有设备侧写入需要回滚。

## 验证范围

定向测试 `tests/core/fastboot-rawprogram-source.test.mjs` 覆盖 XML 字节摘要/身份、相对多目录、真实 Windows junction 逃逸、重复/后项缺文件、GPT 中性排除、正常非零 LBA、范围表达式/溢出/重叠、sparse/摘要声明、XML product、DTD/实体/命名空间/属性歧义/编码/嵌套、来源修改与取消。使用真实本地临时文件及模拟声明；没有连接或调用真实设备工具。

2026-10-04 定向 29/29 通过；与 `fastboot-plan-sources`、`fastboot-plan`、`fastboot-plan-transition` 联合运行 84/84 通过。联合检查同时覆盖实际镜像展开/摘要约束、排除项承认、XML 中途变化停止，以及原批量计划的身份、容量、阶段与取消保护。

这仅验证离线导入和相关计划接入行为，不构成厂商固件兼容性、真机刷写成功或 renderer/preload 跨进程验证。
