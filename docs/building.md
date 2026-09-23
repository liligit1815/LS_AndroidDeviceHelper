# 构建与外部资源

源码仓库不包含安装包、手机备份、厂商工具二进制、Programmer、驱动安装器或已安装的 npm 依赖。网页构建和大多数自动测试可在安装 npm 依赖后执行；完整桌面打包需要另行准备下列输入。

## 网页开发与源码检查

使用 Node.js 24 和 npm，在仓库根目录执行：

```powershell
npm ci
npm test
npm run dev
```

默认界面由 `index.html` → `src/main.jsx` → `src/production/App.jsx` 加载；没有桌面桥接时不会操作设备。`prototype.html` 是独立模拟原型。`production.html` 保留给正式界面的开发检查脚本。

`npm test` 自动先构建网页，以便验证 Sites 输出；`npm run test:core` 可单独执行核心测试。`npm test` 中需要真实二进制或安装包的检查会明确显示 `SKIP` 和缺失路径，不计为通过。普通解析、权限保护、任务、接口和模拟服务测试仍执行。旧界面的字符串检查已随不再使用的 `src/App.jsx`、`src/styles.css` 退出仓库；正式界面的检查使用现有 `scripts/check-r5-ui.cjs`、原型隔离测试及正式业务逻辑测试。

## Windows 打包输入

仅支持 Windows 11 x64。下列路径均相对于仓库根目录；资源的记录摘要见 [build-inputs.json](build-inputs.json)。

| 资源 | 放置位置 | 用途 |
|---|---|---|
| Windows Platform Tools 压缩包 | `external/reference/platform-tools-latest-windows.zip` | ADB、Fastboot |
| scrcpy 4.1 Windows 压缩包 | `external/reference/scrcpy-win64-v4.1.zip` | 投屏与随附运行库 |
| 原版 QIL 1.2.4 Windows 压缩包 | `external/reference/qil_1.2.4_windows_x64.zip` | 基础工具目录，随后应用定制构建 |
| 中兴家族工具箱 1.2.8-beta2 资源 | `external/reference/中兴家族工具箱1.2.8-beta2/bin/res/` 和 `bin/tool/Android/` | 35 机型 Programmer、Recovery 数据；必须保留原目录结构 |
| 原始 OPLUS 3.2.1 安装器 | `third_party/oplus-driver-3.2.1/OPLUS-Driver-3.2.1.exe` | 安装器仅内置此驱动包 |
| 已验证的定制 QIL | `third_party/qil-1.2.4-lsadh.3/qil.exe` | 9008 厂商初始化与完整存储查询 |
| Magisk 29.0 APK（仅集成测试） | `external/reference/中兴家族工具箱1.2.8-beta2/Magisk29.0.apk` | 真实 APK 解析与图标测试 |

`LSADH_REFERENCE_ROOT` 可指定现有工具压缩包和中兴工具箱所在的外部目录；`LSADH_MAGISK_APK` 可指定测试 APK 的完整路径。未设置时使用表中位置。它们只影响输入位置，不跳过现有的驱动、Programmer、Recovery 和 QIL 校验。

资源来源及限制：Platform Tools 来自 Android SDK Platform Tools，scrcpy 来自 Genymobile/scrcpy，QIL 来自 qualcomm/qcom-image-loader；OPLUS 原安装器和中兴资源来自项目开发时使用的用户提供材料。仓库未提供这些用户材料的公共下载地址，也不保证其他版本或同名文件兼容。不要用文件名代替摘要核对。未取得匹配输入时不能完成相同版本的离线打包。

Payload 工具由准备脚本下载固定的 payload-dumper-go 2.0.2 Windows amd64，并核对归档和程序 SHA-256；其来源记录与许可证保存在 `third_party/payload-dumper-go-2.0.2/`。其余现有许可和来源记录保存在 `third_party/`。

QIL 的来源、补丁和重新构建说明见 [补丁说明](../patches/qil/README.md)。重新编译会受到构建时间和本机工具链影响，不保证得到相同字节；现有发布配置会拒绝摘要不同的程序。发布新构建时应先验证、更新相应构建记录与发布元数据，不能删除摘要检查来绕过。

## 打包与发布检查

准备好上述资源后执行：

```powershell
npm run prepare:tools -- --platform=win32-x64
npm run dist:win
npm run verify:win-renderer
```

`prepare:tools` 生成 `tool/`；打包生成 `dist/` 和 `release/`。这些都是本地产物，不应提交到源码仓库。`build/` 则包含安装器源脚本，必须保留。

桌面开发时，先准备工具，在一个终端运行 `npm run dev -- --port 4173 --strictPort`，再在另一个终端运行 `npm run dev:desktop`；这与桌面开发脚本的界面地址一致。浏览器模拟原型无需准备这些设备工具。

正式界面的隔离检查可在网页构建后运行 `node scripts/check-r5-ui.cjs --built --fixtures`。它使用测试替身检查页面和校验状态，不代表真实设备通信已经通过。

需要执行包括本地工具和解包安装包在内的全部测试时，先完成资源准备和打包，然后在 PowerShell 中运行：

```powershell
$env:LSADH_REQUIRE_RESOURCES = '1'
try { npm test } finally { Remove-Item Env:LSADH_REQUIRE_RESOURCES }
```

严格模式下，缺失外部资源会导致相应测试失败。资源检查不会把缺少设备实测当作已验证；真实刷写、驱动安装和升级仍须按发布记录的范围单独验收。

## 源码清理后的目录

2026-09-23 整理后，原 `ui-prototype/` 内容提升为仓库根目录；机型矩阵合并到 `docs/`，生成脚本也只在仓库内写入文档。旧截图、安装包、原始手机记录及参考备份退出源码目录。历史文档中保留的 `release/...` 路径描述原验证时的输出位置，仓库不附带这些历史附件。
