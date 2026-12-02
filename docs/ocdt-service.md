# OCDT 本地分析、生成与备份服务

日期：2026-10-04。实现位置：`desktop/core/ocdt-service.mjs`。本模块补充参考能力 V031（OCDT 分析）和 V117（OCDT 生成），提供独立的本地文件服务，不包含设备刷入、联网、驱动安装或 IPC/UI。调用方应接入统一任务和文件选择流程。

## 支持的行为

- 严格识别 128 KiB（`qcom-128k`）和 8 MiB（`mtk-8m`）两种布局，TDCO v1、保留字段、配置偏移和 52 字节配置范围。
- 解读三个 16 位 Project ID，区分空配置、部分项目号为零、项目号一致、不一致和自定义配置；结果包含源 SHA-256。
- 生成 `standard`、`fill02`、`geyixue_fill` 三种配置变体，两种输出尺寸均支持。
- 显式选择不带 OSIG（仅 8 MiB）、生成无签名 OSIG scaffold、或保留用户指定备份中的 OSIG。不会根据项目号猜测是否需要 OSIG。
- 分析主/备 OSIG、版本、Device ID、MD5 字段、TDCO 副本、256 字节 RSA 区域是否有数据、主备差异。只报告签名是否存在，不验证其加密签名，也不声称有厂商授权。
- 特殊/mixed 配置可从明确选择的原镜像保真复制，必须同时确认源 SHA-256 和三个项目号。不包含抄录的厂商机型/特殊配置表。
- 支持整文件保真备份 `clone`，保留未知区域的所有字节。生成模式仅构造已知布局，并不复制未定义区域；需要完整保留源文件时必须用 `clone`。
- 原文件只读；输出使用独占暂存文件，关闭/同步后重新读取、检查结构与 SHA-256，再以不可覆盖的硬链接发布。现有文件、目录或同名链接都会拒绝，绝不替换。

## 二进制格式依据与范围

依据是已拉取参考源码的文件格式行为（`MainWindow.xaml.cs` 的 `AnalyzeOcdtButton_Click`、`GenerateOcdtConfig`、`Generate8MbOcdt`、`Generate128KbOcdt` 以及 `ocdt_tool.py` 的格式注释）。这是独立实现，没有复制其 C#/Python 程序、机型数据库或特殊配置字节表。格式常量与算法用于互操作，不能视为 OPLUS 官方格式完整规范。

| 字段 | 位置/行为 |
|---|---|
| TDCO 标记 | 0x00，精确 ASCII 字节 `TDCO`，不接受高位字符别名 |
| 版本/保留字段 | 0x04/0x06，小端 16 位；当前仅 1/0 |
| 配置偏移/长度 | 0x08/0x0c，小端 32 位；当前仅 0x10/0x34 |
| 配置编码 | 52 字节；重复 ASCII `geyixue` 异或并交换每字节高低半字节；逆过程先交换半字节再异或 |
| 三个项目号 | 解码配置的 0/4/8 位置，小端 16 位 |
| fill02 | 解码配置的 2/6/10 为 0x02，其余按标准配置 |
| geyixue_fill | 解码配置 22–51 按整个配置下标重复密钥字节；编码后该区域为零 |
| OSIG | 文件 0x1000 主块、0x2000 备块，各 0x200 字节 |
| OSIG 内信息 | 版本 0x04，Device ID 0x10/16 字节，MD5 0x20/32 字节，签名区 0x100/256 字节 |

参考生成器的 128 KiB 无签名 OSIG 在块内 **0x50** 写 TDCO header，且实际 OSIG 版本为 **0**；其旧分析器从 0x40 读取副本。这里检测 0x40/0x50 的实际标记，分别说明“仅文件头”和“含配置副本”，不复制参考分析误判。参考 `geyixue_fill` 生成和检测的起始 key 下标也不一致；本实现依据实际生成字节确认变体，并有独立固定向量测试。

`structurallyValid: true` 仅表示已知 TDCO 布局和项目字段通过检查，不是设备可刷入证明。结果始终含 `hardwareCompatibility: 'not-verified'`。OSIG 的 `signatureStatus` 只能为 `absent` 或 `present-unverified`。未知 OSIG 版本、配置副本不一致、主备不同等均单独警告；解析器不会将“项目号非空”解释为“与设备匹配”。

## 服务接口

服务不需要构造参数：

```js
const service = new OcdtService();
const report = await service.analyze({inputPath: absoluteImagePath, signal});
```

`analyze` 返回结构/警告/项目号/布局/OSIG/文件路径/hash。可读取但结构错误的文件返回 `structurallyValid: false` 和 `errors`；非文件、相对路径、符号链接、超过 8 MiB、头部少于 16 字节或读取期间改变的文件抛出错误。不会改写输入。

```js
const generated = await service.generate({
  layout: 'qcom-128k',          // 或 mtk-8m，不从设备名猜
  projectId: 4660,             // 数值或不带空格/前导零的十进制字符串，1–65535
  variant: 'standard',         // standard / fill02 / geyixue_fill
  osigMode: 'unsigned',        // none / unsigned / preserve；必须明确
  outputDirectory: absoluteOutputDirectory,
  fileName: 'ocdt-project-4660.img', // 可省略，会生成带随机后缀的新名称
  signal,
});
```

返回 `{path,size,sha256,analysis,operation:'generate',osigMode,source,sourcePreserved,notice}`。`sourcePreserved` 表示服务未修改来源，不表示产生了另一份源备份。输出目录必须存在且可写，文件名符合 Windows 规则、`.img` 扩展且不超过 180 字符。发布需要支持硬链接的本地文件系统（Windows NTFS 可用）；不支持时明确失败，不降级为会覆盖目标的重命名/复制。

保留特殊配置和 OSIG：

```js
const original = await service.analyze({inputPath: originalImage});
const generated = await service.generate({
  layout: original.layout,
  variant: 'preserve-config',
  expectedProjectIds: original.tdco.projectIds, // UI 必须展示并明确选择；不是硬件认证
  osigMode: 'preserve',
  sourcePath: original.path,
  expectedSourceSha256: original.sha256,
  outputDirectory: absoluteOutputDirectory,
  fileName: 'ocdt-preserved.img',
});
```

保留配置时不能同时指定新 `projectId`。保留 OSIG 时，目标的完整主 TDCO 字节必须与源相同，布局也必须相同；缺主 OSIG、128 KiB 缺备 OSIG或 OSIG 区域为未知数据都会拒绝。主备 OSIG 有差异时保留各自原字节而不是擅自复制覆盖。修改项目号或变体后继续复用原 OSIG 的请求会被阻止。

整文件备份：

```js
const backup = await service.clone({
  inputPath: original.path,
  expectedSourceSha256: original.sha256,
  outputDirectory: absoluteOutputDirectory,
  fileName: 'ocdt-original-backup.img',
  signal,
});
```

此方法要求有效的已支持 TDCO 结构，逐字节保留原始输入，包括未知区域；返回 `operation:'clone'`。损坏样本的取证复制不是这个服务的功能。`signal` 在读取、写出、校验及发布前生效；三种服务方法的取消异常统一为 `name: 'AbortError'`、`code: 'OCDT_CANCELLED'`，包括调用方自定义取消原因。一旦已成功发布，返回成功，不因紧接着的取消把有效文件说成未生成。

已发布产物的暂存目录若因占用或权限而无法清理，仍返回成功和真实的文件路径/hash，并在 `analysis.warnings` 添加 `staging-cleanup-failed`，包含待清理的暂存目录。发布前失败或取消时，清理异常不会覆盖原始错误；不会删除已经发布的文件来伪装为未完成。

## UI/IPC 接入要求

1. 把“分析已有镜像”“生成新镜像”“完整备份”作为明确动作。离线工具不需要选择或连接手机。
2. 显示尺寸布局、明确 Project ID、变体和 OSIG 策略；不要给出自动机型匹配或“可安全刷入”结论。
3. 仅将本地用户文件选择结果传给服务。分析后要显示源 hash 和项目字段，保留模式传回该 hash，文件改变就重新分析。
4. 无签名模式必须准确显示“无 RSA 签名，设备是否接受未知”。这也是参考实现能生成的形式，不应伪装为厂商签名已完成。
5. 结果显示已校验文件路径/hash和所有 warnings；失败/取消不使用虚拟百分比。完成输出不自动接刷写流程。
6. 不把整个二进制传入 renderer；文件服务明确拒绝 `sourceBuffer` 参数，纯 `buildOcdtImage` 仅供内部/fixture 使用。

## 当前验证

已运行 `node --test tests/core/ocdt-service.test.mjs`，18 个测试通过。覆盖独立固定二进制向量、两尺寸三变体、OSIG 0x40/0x50、副本/签名状态、空和 mixed 项目号、溢出/截断/高位伪 magic、源 hash 变化、变更配置拒绝保留签名、完整备份、输出冲突、目录冲突、只清理本次暂存目录。真实文件发布配合文件系统边界故障注入，验证发布后清理失败仍报告成功、清理失败不覆盖原始发布错误、取消错误码统一、写出时取消不发布文件、发布完成后取消不误报失败。

验证不覆盖：厂商私有签名验签、指定设备实际接受文件、机型与 Project ID 对照正确性、真实原厂完整 OCDT 样本的全部变体、IPC/UI。没有执行设备刷写。后续要扩大布局/格式，先加入可追溯样本及独立解析证据。
