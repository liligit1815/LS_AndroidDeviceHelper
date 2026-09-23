# NX809J 9008 通信修复与验证记录

日期：2026-09-22。目标版本：1.0.8，Windows 11 x64。

归档说明：本文保留硬件规则的事实依据和验证限制。2026-09-23 源码整理时，原始设备日志与二进制附件移出项目；下文路径为验证当时的位置，不代表源码仓库附带原始记录。

## 已确认的失败原因

用户从 1.0.7 导出的任务记录包含设备返回 `Tool doesn't come from ZTE`。外层进程超时覆盖了这个更具体的错误。固定上游 QIL 1.2.4 的 Firehose 初始化没有附加厂商 OEM 字段。

用户确认 用户下载目录中的 `中兴家族工具箱1.2.8-beta2` 已成功刷写同一台手机。其 `bin/write.bat` 在 ZTE 配置分支发送 `Oem="ZTE"`；`bin/conf/dev.csv` 将 NX809J、NX741J、NX737J、NX789J、NX779J 指定为该分支。应用、仓库参考文件和用户工具箱中的 NX809J `prog_firehose_ddr.elf` 相同，SHA-256 为 `333a05c1039aa3bcdfc1e9688765b20c93438b3faf6e7c42cb25ed415806b2a6`。无需据此替换引导文件或驱动。

兼容修复以固定源码提交 `319ded696d0fc934a5eebfcbf40659e4b5ed062d` 为基础，显式启用受限的 `--firehose-oem=ZTE`，保持普通机型的默认初始化。来源、补丁及离线验证参见 `patches/qil/`。

## 真机验证范围

用户明确授权将当前有线 ADB 手机重启到 9008 并校验。测试仅运行设备枚举、重启、通信初始化和存储信息读取；未执行分区镜像写入、擦除或整包刷写。

- 17:17 的 ADB 信息确认唯一手机的 model/device 为 NX809J，board 为 canoe，SoC 为 SM8850；此时 EDL 列表为空。
- 17:25 经现有机型检查和重启关联流程，唯一新出现的目标为 COM4，EDL Chip ID 为 `046A`。关联依据是 `singleCandidateWithinWindow`，不是 USB 拓扑或 ADB 序列号跨模式相等。内部完整关联证据保存在 `release/edl-validation-1.0.8/reboot-association-initial.json`。
- 首轮 OEM 补丁构建摘要 `89edb1e334357f50999868deae6b905a7f80e83c9dfe4275e393a8f7c8ed90eb`。17:27 的实际调用越过了原来的厂商拒绝，设备返回 UFS 信息及 Samsung 存储型号，但在 `<response wManufacturerID="0x01ce" />` 中间回应处失败；这不是一次成功的完整校验。
- 上游解析将没有 `value` 的中间回应提前当作结束，并引用上一条日志残留内容。需要正确处理存储元数据并继续等待明确的最终 ACK/NAK，不能把中间回应或空值当作成功。
- 17:29 通过目标限定的 OEM reset 正常恢复 Android，随后 ADB 再次识别同一台 NX809J。

- 第二轮使用 `1.2.4-lsadh.2`，摘要 `0952ae3338c77cbcfc815f947e7047212f4b0af90b67d186a922cc5775f767e1`。17:39 再次完成唯一 ADB→EDL 关联，17:43 存储查询返回最终 ACK，进程退出 0；真实 UFS 存储型号 KLUFG8RHKF-F0H1、6 个物理存储单元。CLI 仍显示 `LUN Information: Not available from device`，因此没有生成校验令牌。
- 完整第二轮通信日志表明设备已返回 JSON 的块大小等信息，但上游默认参数仅查询整设备，未继续查询每个 LUN；不能以整设备结果伪造完整 LUN 表。日志保存在 `release/edl-validation-1.0.8/probe-second-logs/`，结构化结果在 `probe-second.json`。
- 第二轮后再次正常恢复 Android，ADB 确认同一 NX809J；恢复日志为 `reset-after-second.json`。

- 第三轮使用 `1.2.4-lsadh.3`，摘要 `c5625be0b677579e36e78b58d8751b492ed501ea03055336f0d32d38e8c3fff7`。17:53 再次从唯一 ADB 手机、空 EDL 基线建立新鲜关联；通信查询退出 0，完整读取 LUN 0–5，各自块大小和页大小均为设备返回的 4096。实际块数依次为 123871232、5120、5120、8192、1048576、8192。
- 第三轮原始输出和全部进程日志已留存于 `probe-third-raw.json`、`probe-third-logs/`。在此证据齐备之前仍保持无规则阻断。此后为 NX809J 显式记录 `firehoseMatch.edlChipIds: ["0x046A"]`；规则证据包含本样机的 Android 身份、三次独立受控模式切换和最终完整存储查询。硬件匹配方法沿用 `edl-chip-id+firehose-storage`，不冒充 Firehose 直接返回的 HWID/Board ID，也不代表 CID 为 NX809J 独有。

- 最终轮再次从同一 ADB 手机及空 EDL 基线重启，17:55 完成关联。使用正式生产目录和相同二进制执行 `probe`，约 21.7 秒完成：`hardwareVerification.matched=true`、`discoveryVerification.status=matched`，实际 UFS / 4096 / 6 均完整，成功生成校验授权令牌。记录为 `reboot-association-final.json`、`probe-final.json`、`probe-final-raw.json` 和 `probe-final-logs/`。
- 最终校验后发送同一目标的 OEM reset，手机正常返回 Android；ADB 再次识别原序列号和 NX809J 型号，传输状态为 `device`。记录为 `reset-after-final.json`，手机结束状态与用户开始测试前相同。

上述结果验证本台 NX809J 的进入 9008 和硬件校验；不代表分区刷写、其他机型或全部固件版本已验证。安装升级和驱动重新安装仍未进行。

## 硬件规则边界

OEM 初始化字段只是通信兼容参数，不参与硬件身份授权。NX809J 在本次测试开始时尚未配置 `firehoseMatch`。建立规则必须保留 ADB 实机身份、空 EDL 基线、新鲜模式切换关联、枚举 CID 以及真实 Firehose 返回的存储信息。Android SoC ID 不可替代 EDL Chip ID；样机 CID 不应宣称为某机型独有标识。

应用只接受设备实际返回的完整存储类型和几何信息。工具箱在某些信息路径中直接赋值 UFS、4096、6；这些常量没有被作为应用的实机校验依据。
