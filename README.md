# AndroidDrviceHelper

面向 **Windows 11 x64** 的 Android 设备管理与调试桌面工具，将 ADB、Fastboot / Fastbootd、Qualcomm 9008、投屏、Root 模块管理和 OTA Payload 提取集中在一个界面中。

仓库名：`LS_AndroidDeviceHelper` · 当前应用版本：**1.0.8** · 技术栈：**Electron + React + Vite**

本仓库提供项目源码、测试、构建脚本与文档，不附带安装包、设备备份或厂商工具二进制。完整桌面程序的构建需要额外准备配套资源，详见[构建说明](docs/building.md)。

## 主要功能

| 功能 | 说明 |
| --- | --- |
| 设备总览 | 查看设备信息与资源状态，通过顶部设备标签切换目标设备 |
| ADB 工作台 | 共享存储文件管理、应用管理与 APK 安装、无线配对和连接、截图与 scrcpy 投屏 |
| Fastboot 工作台 | Fastboot / Fastbootd 设备操作、分区与槽位相关操作、刷写前检查 |
| 9008 工作台 | Programmer 与硬件身份校验、存储信息与 GPT 读取、分区备份和刷写 |
| Root 模块管理 | 支持 Magisk、KernelSU、APatch，模块 WebUI 通过手机端管理器打开 |
| 固件工具 | 从完整 OTA 的本地文件、目录或在线输入提取 Payload，并保留校验记录 |
| 设置与诊断 | 配套工具与驱动状态、诊断信息、后台任务进度 |

运行中的任务绑定到发起操作的设备，切换页面或设备不会更改该任务的目标。

## 系统要求

- **桌面程序：Windows 11 x64，系统内部版本 22000 或更高。**
- 不支持 Windows 10、Windows Server、Windows ARM64、Linux 或 macOS。
- 使用 ADB 功能需要手机开启 USB 调试并授权；Root 模块功能需要对应管理器及手机端授权。
- 真实设备操作需要 Electron 桌面环境、对应工具和正常工作的驱动。浏览器预览用于查看界面。

## 快速开始

开发环境使用 **Node.js 24、npm 和 Git**。在终端执行：

```powershell
git clone https://github.com/liligit1815/LS_AndroidDeviceHelper.git
cd LS_AndroidDeviceHelper
npm ci
npm run dev
```

打开终端显示的本地地址即可预览正式界面。独立模拟原型位于同一服务的 `/prototype.html`，不调用真实设备接口。

### 启动桌面开发环境

先按照[构建说明](docs/building.md)准备外部资源，再执行：

```powershell
npm run prepare:tools -- --platform=win32-x64
npm run dev -- --port 4173 --strictPort
```

保持上述服务运行，在另一个终端进入项目目录后执行：

```powershell
npm run dev:desktop
```

### 常用命令

| 命令 | 用途 |
| --- | --- |
| `npm run dev` | 启动网页开发预览 |
| `npm run build` | 构建网页资源 |
| `npm test` | 先构建网页，再执行自动测试 |
| `npm run test:core` | 单独执行核心测试 |
| `npm run dist:win` | 生成 Windows x64 安装包并检查包内容，需要完整外部资源 |
| `npm run verify:win-renderer` | 检查打包后的桌面界面 |

默认测试会明确跳过缺少外部二进制或已打包程序的检查，并显示原因；跳过不表示验证通过。资源清单、摘要、严格测试模式和完整打包步骤见[构建说明](docs/building.md)。

## 安装与升级

本仓库当前上传的是源码。若已取得对应版本的安装包，运行 `AndroidDrviceHelper-<版本号>-Windows-x64-Setup.exe` 安装；升级前退出旧版程序，再选择原安装目录。

完整安装包提供 ADB、Fastboot、定制 QIL、scrcpy 和 Payload 工具。安装过程会请求管理员授权并运行原厂 OPLUS Driver 3.2.1 安装器；实际驱动支持取决于设备硬件匹配和 Windows 的驱动绑定。需要重启时会提示，不会强制重启。

## 支持范围与验证状态

- **文件管理**面向 Android 共享存储（`/sdcard`），不将受保护系统目录视为可直接读写区域。
- **Payload 提取**支持完整 OTA，不支持增量 OTA 重建；提取结果写入新目录。
- **9008 功能**需要匹配的 Programmer、硬件身份及完整存储几何校验。出现 9008 COM 端口不代表设备已通过校验；机型目录也不等于所有机型均已实测。
- **NX809J** 已完成受控 ADB → 9008、真实硬件信息查询，并恢复 Android。该记录不覆盖实际分区刷写、其他机型、驱动重装或安装升级，详见[验证记录](docs/edl-nx809j-validation-1.0.8.md)。

涉及刷写、擦除或分区修改时，请先备份重要数据，并核对目标设备和所用文件。

## 项目结构

```text
LS_AndroidDeviceHelper/
├── src/production/      # 正式界面
├── src/prototype/       # 独立模拟原型
├── src/lib/             # 界面共用逻辑
├── desktop/             # Electron 主进程、设备服务与配置
├── shared/              # 共用策略与定义
├── public/              # 项目标识等静态资源
├── build/               # 安装器源脚本
├── scripts/             # 工具准备、构建与检查脚本
├── tests/               # 自动测试、辅助代码与文本样本
├── patches/qil/         # 定制 QIL 补丁与构建说明
├── third_party/         # 第三方许可、来源与摘要记录
├── docs/                # 构建、兼容性与验证文档
└── worker/              # 网页预览所需服务代码
```

`node_modules/`、`dist/`、`release/`、`tool/` 和 `external/` 为本地依赖、生成产物或外部输入，已由 `.gitignore` 排除。`build/` 包含必要的源脚本，应保留在仓库中。

## 文档与反馈

- [构建与外部资源](docs/building.md)
- [更新记录](CHANGELOG.md)
- [Root 模块兼容性](docs/module-service-compatibility.md)
- [Payload 兼容性](docs/payload-service-compatibility.md)
- [Programmer 机型矩阵](docs/programmer-candidate-matrix.md)
- [定制 QIL 补丁与构建](patches/qil/README.md)
- [历史验证与安装包摘要](design-qa.md)
- [第三方来源与许可](third_party/README.md)

问题反馈可提交到 [GitHub Issues](https://github.com/liligit1815/LS_AndroidDeviceHelper/issues)，请附上应用版本、Windows 版本、设备型号、操作步骤和错误提示；分享诊断信息前请移除设备序列号等个人信息。

历史记录中的附件路径描述当时的验证输出，源码仓库不附带这些附件。第三方组件遵循各自许可，相关记录不替代本项目自身的授权声明。
