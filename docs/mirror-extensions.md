# 投屏参数和标题扩展

日期：2026-10-04。范围：V015/V017、采集方向细项；实际手机旋转偏好 V019 见 `adb-utilities.md`。实现独立编写，VioletToolBox 仅提供功能参考，没有复制其源码。

## 来源与差异

- Violet `MainWindow.xaml.cs:6117 BuildScrcpyWindowTitleAsync` 提供 10 类有序设备信息；`:6168 BuildScrcpyLaunchArgumentsAsync` 传入标题、独立窗口宽高和采集方向。
- `GetWindowMaxSize` 标为 60–90% 的预设实际映射 max-size 648/756/864/972，不能称桌面窗口比例。本项目保留这些数值作为“编码分辨率上限”。
- `MainWindow.HiddenEnvironment.cs:2212 LoginCacheSlider_ValueChanged` 只更新文本，没有 `--video-buffer` 调用。本项目视频缓冲和窗口坐标是实际新增能力，不能作为参考本身已经实现的证据。
- 项目 `scripts/prepare-tools.mjs` 固定准备 scrcpy 4.1。参数对照 [v4.1 窗口文档](https://github.com/Genymobile/scrcpy/blob/v4.1/doc/window.md)、[v4.1 视频文档](https://github.com/Genymobile/scrcpy/blob/v4.1/doc/video.md)、[v4.1 参数解析源码](https://github.com/Genymobile/scrcpy/blob/v4.1/app/src/cli.c)。当前工作树没有生成的 tool 目录，没有调用 scrcpy 或连接手机验证。

## API 和验证

`ScrcpyService.start(serial, options, onExit)` 保持原调用方式。新增 options：

| 字段 | 范围 / 含义 | scrcpy 参数 |
| --- | --- | --- |
| `titleMode` | default / custom / device；默认 default | 选择标题来源 |
| `customTitle` | 最多 256 字单行文本；custom 模式不能为空 | window-title |
| `titleFields` | 1–10 项互不重复的固定字段，有序；device 模式必填 | 生成一项 window-title |
| `windowWidth`, `windowHeight` | 整数 0–8192；省略或 0 自动，产品上限小于 scrcpy 的协议容量 | window-width / window-height |
| `windowX`, `windowY` | 整数 -32767–32767；省略自动；支持多屏负坐标 | window-x / window-y |
| `videoBufferMs` | 整数 0–1000 毫秒；0 不加视频缓冲 | video-buffer |
| `captureOrientation` | 0 / 90 / 180 / 270；省略保持默认 | capture-orientation |
| `lockOrientation` | 保留布尔开关；与采集角度合并成一个参数，如 @90 | capture-orientation |
| `maxFps` | 扩为 10–120 整数，覆盖参考的帧率档位 | max-fps |

原有 `orientation` 只旋转电脑端画面；`captureOrientation` 处理设备端采集方向；两者都不是 Android 用户的旋转设置。窗口宽高不改变视频编码尺寸，渲染仍由 scrcpy 保持画面比例。首次视频帧超时预算增加所选 videoBufferMs，避免人为缓冲被算作原有连接超时。

参数严格闭集，拒绝任意 argv、cwd 或 Shell 透传；文本作为一个 argv 项传给进程，文本中的空格/引号/类似参数的字符串不会变为新参数。控制字符和双向显示控制符被拒绝。serial 必須是明确有效的单个目标，不自动选择设备。未知参数、非法输入在 ADB 读取和进程创建前被阻断。

## 组合标题

有序字段固定为 `model, slot, android, serial, device, build, unlocked, temperature, battery, storage`。UI 复选选择并可上移/下移。每次启动（包括显示重启）从相同 `-s serial` 读取所需信息：getprop、dumpsys battery、df -k /data；不信任前端传入的设备属性。只选择 serial 时不需要属性读取。

标题信息在启动时取一次，不是实时仪表。电量按 level/scale 换算；温度按十分之一摄氏度；存储是 /data 已用/总量 GiB。锁状态取公开 boot 属性，冲突则未知，绝不用于设备写入授权。属性不存在或内容不可解析时显示“未提供”；ADB 命令失败则不启动会话。每字段去掉控制字符并限制 64 字。

会话和 start 返回新增 `titleInfo:{title,missing,source:'device-read-at-start'}`，默认/自定义标题时为 null。准备阶段在 `listSessions()` 呈现 `preparing:true,ready:false`，占用该设备会话位置，可用 stop 取消；取消后不会再启动窗口。启动和返回的参数数组独立复制，修改 UI 草稿/返回对象不会改变正在运行的会话。不同设备仍独立，重新配置保持所有标题/窗口/缓冲参数。

## 验证边界

新测试 `mirror-extensions.test.mjs` 验证参数映射、闭集/边界、标题顺序/缺失、真实目标 argv、准备阶段取消、快照隔离和会话重启保留。现有 `r5-mirror-options.test.mjs` 及 services 中所有 scrcpy 回归通过。测试进程和 ADB 都为模拟，未证明真机编解码、手机权限、Windows 多屏定位或具体 ROM 旋转行为。UI 使用生产 Miuix 组件，不修改全局样式；后续整体验收需要浏览器页面和授权硬件验证。

扩大到完整 `services.test.mjs` 时，3 项既有工具迁移用例在本机创建符号链接时报 EPERM，失败发生在测试夹具准备；与投屏或旋转逻辑无关，未修改这些测试来绕过权限。

集成复核补充：`Mirror` 的准备阶段取消直接终止原启动任务，避免第二个 UI 任务与设备锁冲突；窗口参数页和标题排序在 860px 浏览器验证，复选项两列并保留点击间距。浏览器没有注入虚拟设备，实际投屏会话仍待真机验收。
