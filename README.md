# LS 安卓助手

LS 安卓助手是面向 Windows 11 x64（内部版本 22000 及以上）的 Android 设备管理工具。可以在同一窗口切换手机，查看设备状态并跟踪后台任务。刷写、备份和文件传输始终绑定发起操作时选定的设备。

## 功能

| 工作区 | 能做什么 |
| --- | --- |
| 设备总览 | 识别 ADB、Fastboot、Fastbootd 和高通 9008 设备，查看机型、系统及 CPU、内存、电池等信息，按目标模式重启设备。 |
| ADB | 浏览手机共享存储，导入和导出文件，管理应用、安装 APK，通过无线调试配对或连接设备，截图并使用 scrcpy 投屏控制。 |
| Fastboot | 选择目标分区和 A/B 槽位，核对镜像与分区容量。从镜像目录或 rawprogram 配置生成批量方案，审阅步骤后执行或导出脚本。 |
| 高通 9008 | 校验机型、Programmer 和存储几何信息后，读取 GPT 分区表、备份分区，按分区镜像或刷机包执行刷写。 |
| Root 模块 | 通过 Magisk、KernelSU 或 APatch 安装、启停和移除模块，在手机端管理器中打开模块 WebUI。 |
| OTA 固件 | 读取本地 payload.bin、完整 OTA 压缩包、解压目录或在线完整 OTA，选择分区并提取镜像，保存校验记录。 |
| 镜像工具 | 展开 Android Sparse 镜像，分析 Super 并提取逻辑分区，按 super_def 定义构造镜像。构造成功后可逐项核对并整理来源文件。 |
| 设置与诊断 | 查看 USB 驱动与配套工具状态，安装 OPLUS 驱动，迁移工具目录并查看任务日志。 |

## 开发

界面使用 React 和 Vite，Electron 主进程负责设备通信。正式界面位于 `src/production/`，设备服务位于 `desktop/core/`。使用 Node.js 24 和 npm，在仓库根目录运行以下命令即可启动界面预览。

```powershell
npm ci
npm run dev
```

浏览器可预览界面，`/prototype.html` 提供独立的模拟设备演示。连接真实设备进行桌面开发时，先按构建说明准备外部工具，再在两个终端分别运行 `npm run dev -- --port 4173 --strictPort` 和 `npm run dev:desktop`。[构建与外部资源](docs/building.md)

| 命令 | 用途 |
| --- | --- |
| `npm test` | 构建界面并运行核心和网页预览测试。依赖外部二进制的检查在缺少资源时标为跳过。 |
| `npm run test:core` | 单独运行设备服务、任务和界面逻辑测试。 |
| `npm run prepare:tools -- --platform=win32-x64` | 使用已准备的外部资源生成 Windows 工具目录。 |
| `npm run dist:win` | 构建 Windows x64 安装程序并校验包内容。 |
