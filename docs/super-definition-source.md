# OPLUS Super 定义导入

2026-10-04。`desktop/core/super-definition-source.mjs` 提供实际的只读 OPLUS `super_def` JSON 导入；不执行 lpmake、不访问手机、不生成零文件、不补齐或修改源镜像。Super 镜像构造、拆包、完整镜像校验和布局生成由独立服务负责。本次验证使用本地人工夹具，不代表已验证某个型号的厂商固件。

## API 与服务契约

```js
const input = await importSuperDefinition({
  definitionPath,   // 用户明确选择的 JSON 绝对路径
  rootDirectory,    // 用户明确选择的固件根目录绝对路径
  signal,
  onProgress,
});
```

返回对象：

```js
{
  source: {path, fileSize, sha256, identity},
  sourceFiles: [/* 同 source，供统一来源复核 */],
  rootDirectory,
  definition: {
    deviceSize,
    blockDevices: [{name, sizeBytes, alignment, alignmentOffset, blockSize}],
    metadataMaxSize: 65536,
    metadataSlotCount: 2,
    logicalBlockSize: 4096,
    alignment,
    groups: [{name, maximumSize, flags}],
    partitions: [{
      name, sizeBytes, groupName, attributes,
      imagePath, // canonical 本地绝对路径；真正零长分区为 null
      imageSource: {path, fileSize, identity}, // 零长分区为 null
      provenance: {
        definitionPath, row, declaredPath,
        resolution, searchedPaths,
      },
    }],
  },
  diagnostics,
  excluded,
}
```

`identity` 的 dev、ino、size、mtimeNs、ctimeNs 全部是字符串。定义文件的全部字节经过 SHA-256；镜像只记录普通文件身份和大小，**没有冒充完成镜像 SHA 或 Sparse 校验**。构造服务须在接收后核对 `imageSource.identity`，完整读取 raw/Sparse 并验证 CRC、摘要和展开容量，要求展开容量不超过 `sizeBytes`；不能像参考实现那样自动扩大定义或在原图尾部写 padding。LP metadata/extent 实际可分配空间还须由构造器核算，导入器的总量检查不是布局可放下的证明。

返回前重新读取小型 JSON，并重新解析全部候选镜像路径及身份；可发现读取期间修改、替换或新出现的同名候选。构造服务应复核此来源证据，不能信任 renderer 自造对象。`onProgress` 返回 `phase:'super-definition-partition'`、partition、completed、total，回调异常不改变解析。取消抛出 `SUPER_DEFINITION_CANCELLED`，没有本次生成产物需要清理。

## 接受的输入

示例：

```json
{
  "block_devices": [{"name":"super","size":"8,388,608","alignment":"0x100000","alignment_offset":0,"block_size":4096}],
  "groups": [{"name":"main","maximum_size":"4_194_304"}],
  "partitions": [
    {"name":"system_a","size":"4096","group_name":"main","path":"IMAGES/system.img"},
    {"name":"system_b","size":0,"group":"main","path":""},
    {"name":"bootloader","size":512,"is_dynamic":false,"path":"bootloader.bin"}
  ]
}
```

输入必须是有效 UTF-8 JSON，最大 4 MiB；拒绝重复字段（包括转义后相同的字段名）、未知字段、错误集合类型和过深嵌套。block_devices、groups、partitions 最多各 2048 项，其中 block_devices 必须恰好一项，多设备不采用第一项冒充完整支持。

- 顶层已知字段为 super_meta、nv_id、nv_text、block_devices、groups、partitions。nv_id/nv_text 仅接受字符串，不能用于推断兼容机型或自动选择变体。
- 块设备字段为 name、size、alignment、alignment_offset、block_size、flags。缺省名称 super、对齐 1048576、偏移 0、块大小 4096；显式 size 必須为正，不能缺失或解析失败后默认为 0。本轮只支持 4096 字节逻辑块和 flags=0；其它值明确报不支持。
- 组字段为 name、maximum_size、flags。组名必须明确；除内置 default 可省略 maximum_size 外，其它组必须提供合法数值。0 表示不单独限定组容量；非零容量不能超过块设备容量或低于组内声明总量。默认显式加入 `{name:'default',maximumSize:0,flags:0}`，输入 default 不允许非零限额。flags 只支持 0。
- 分区字段为 name、size、group_name、group、path、is_dynamic、attributes。group_name 与 group 同时存在时不得冲突，均空/缺失才采用 default；动态分区引用未声明组会失败。attributes 缺省 readonly=1，显式只支持 0 或 1；不默默删除槽位等其它属性位。is_dynamic 缺省 true，显式值必须是布尔。
- 数字接受精确非负 JSON 整数字面值、十进制字符串、`0x` 十六进制、标准三位逗号分隔十进制和不含空组的下划线分隔。可以首尾留空白，但不能混用逗号与下划线。拒绝负数、符号、单位、空串、非整数、科学计数及不精确数值；容量最大 16 TiB。设备容量、动态分区声明与非零组限额须 4096 对齐，不自动取整。
- LP 名称为 1–36 字节 ASCII；不截断非 ASCII 或超长名称。分区、组各自禁止重复及仅大小写不同的名字。内部 default 必须精确小写。

## 空分区、排除项和路径

`size=0` 且 path 空/缺失/null 表示真实零长动态分区，保留在布局中且 imagePath=null；即使目录存在同名镜像，也不擅自使用。零 size 同时声明非空 path 是冲突，要求修正定义，不能悄悄忽略镜像。非零分区绝不能用不存在或零字节文件冒充空分区；其 path 空时，仅尝试固定的 `<分区名>.img` 候选，找不到就失败。

`is_dynamic:false` 的合法行作为可审阅 `excluded` 返回，含稳定 id、原行号、分区名、声明路径、容量、原因、`severity:'info'` 与 `acknowledgeable:false`。这是定义明确排除的物理分区范围，不是动态镜像缺失被降级。它不参与动态组容量、无需本地物理镜像存在；没有任何动态分区的定义会失败。构造服务应显示这些排除，不需要用户把范围外分区逐一确认成可用输入。

定义文件必须位于明确选择的根目录内。声明镜像路径只接受无 `..`/`.` 跳级、无绝对地址、设备名、替代数据流、尾部空格/点或特殊路径控制字符的相对路径，支持 `/` 与 `\`。根目录、定义、候选镜像及中间组件均核查 lstat/realpath，拒绝文件/目录链接及越界。Windows 单纯大小写差异会规范成实际路径，不当成链接。

搜索采用有限、可列出的参考候选，不递归扫描或取任意同名文件：

1. 有 path 时，分别尝试相对定义目录、包根目录和用户根目录的路径；定义位于 META 时，包根为其父目录。
2. path 以 IMAGES 开头时，另尝试从用户根目录去掉这一前缀，支持用户提供的实际图目录布局。
3. 尝试用户根目录、包根 IMAGES、包根、定义目录下的文件基名。空 path 使用分区名加 `.img`。

所有实际存在的候选会一起核对；匹配多个不同路径即抛 `SUPER_DEFINITION_IMAGE_AMBIGUOUS` 并带 candidates，不采用第一项。某个候选是链接/非普通文件也不能静默跳过后选另一个。无固定候选则报 `SUPER_DEFINITION_IMAGE_MISSING`；只在任意深层子目录存在同名文件不会触发隐式递归回退。解析证据中记录搜索路径及命中规则。

## 参考依据与兼容限制

参考提交 `4018e635ab7846556f9861711de7e5cd47464b5c`：

- `SuperMaker.cs` 的 `MakeSuperFromDirectoryAsync` 优先 META/super_def*.json、再选 META 中非 config/manifest 的 JSON，随后根目录 super_def；本导入器要求用户明确选择定义，不继承任意首个 JSON 选择。
- `MakeSuperImgAsync` 使用 block_devices 第一项，metadata-size=65536、metadata-slots=2、固定 readonly 分区；它还会缺图生成空分区、将源文件 padding、扩大分区 size。本模块保留有依据的默认参数，不复制这些不透明修改和缺图回退。
- `EdlDynamicSuper/SuperDefParser.cs` 保留块大小、alignment_offset、is_dynamic 与 group_name/group；默认 block_size=4096、alignment=1048576、alignment_offset=0。本模块采用这些明确默认值，同时拒绝其原代码会默认成 0 的坏数字。显式 attributes=0/1 与 flags=0 是 LS 的严格结构化输入支持，不声称参考 JSON 曾保留其它属性。
- `EdlDynamicSuper/DynamicSuperPlan.cs` 的 `ResolveImagePath` 搜索定义目录、包根、程序目录与 IMAGES；原方法选择第一个实际文件，本模块在受限根内枚举全部候选并拒绝歧义。原免合并路径可读取 super_meta 的 vendor geometry/header/布局；**本次本地重建不复用此厂商布局**。

`super_meta` 的 path/size 声明会验证字段与数值，并发 `SUPER_DEFINITION_VENDOR_METADATA_NOT_REUSED` 警告。没有解析其实际二进制，不能将兼容默认 65536/2/4096 称为实测厂商 geometry；也不保证重建 extent 排列、元数据字节与 vendor 原图相同。单设备、默认标准布局和 readonly/普通属性的边界需要保留在功能矩阵中。设备写入、厂商变体判断、多个块设备与槽位属性本轮未实现。

## V109 构造后的可选文件整理

参考 `MainWindow.xaml.cs:21529` 的“清理残留文件”只在打包返回成功后运行：从输出 IMAGES 顶层删除所有 my 开头的文件和目录（目录递归），并删除名称/文件基名在 maker.ProcessedPartitions 中的项目；只特别保留 super.img。ProcessedPartitions 是遍历过的定义分区名，不等于实际成功读入的镜像列表，因此不能将其误述成严格删除“已用镜像”。

`:21599` 的“过滤多余 XML”不解析 XML：仅将输出 IMAGES 顶层匹配 `rawprogram*_BLANK_GPT.xml` 与 `rawprogram*_WIPE_PARTITIONS.xml` 的文件移到桌面“擦除与重构LUN”目录，目标同名时先删除再移动。XAML 9013/9014 两项都没有默认勾选。

定义导入只读取来源文件。成功构造 Super 后，可以在固件页面分别勾选清理和 XML 搬移，核对逐项清单后执行。被选中的目录按已核对的条目逐项清理，XML 保存到用户所选目录下的新子目录。详情见[本地 Super 镜像服务](super-image-service.md)。

## 本机验证

`node --test tests/core/super-definition-source.test.mjs`：26 项全部通过。覆盖完整分区与组、源 SHA/身份、合法与损坏数值、重复 JSON 字段、未知字段、多设备拒绝、属性/几何限制、组限额、非动态排除、空分区与缺图区分、IMAGES 路径修正、多候选歧义、拒绝递归猜测、越界/Windows 路径/真实目录 junction、vendor metadata 明示不复用、解析期间变动及取消。全部使用本地临时夹具，没有调用任何设备或厂商工具。
