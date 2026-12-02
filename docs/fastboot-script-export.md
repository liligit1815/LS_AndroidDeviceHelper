# 可核对的 Fastboot BAT 导出

2026-10-04 更新：支持 Bootloader ↔ Fastbootd 多阶段刷写及明确双槽组。目录输入与 Payload 报告核验参见 [目录来源说明](fastboot-directory-source.md)。本轮没有实机命令或型号兼容性验证。

## 接口与产物

应用公共接口保持 `fastbootPlan.exportScript({planId,planHash,serial,outputDirectory,confirmed:true})`。计划服务验证后台保存的计划、有效期、来源、选择与保护门槛，再调用本地 helper：

```js
exportFastbootPlanScript({
  plan, serial, fastbootPath, outputDirectory, signal, onProgress,
  // 仅后台测试注入，公共 IPC 不开放此参数。
  transitionTimeoutMs: 120000, pollIntervalMs: 500,
})
```

无需连接设备或旧 inspection。输出在来源之外、同一卷的新 owned 目录，包含 `flash.bat`、固定 `runner.ps1`、`manifest.json`，不会复制大镜像。相对镜像引用、每个来源 SHA-256、来源成员、Fastboot 可执行文件绝对路径和 SHA-256 固化在清单内。BAT 仅对子 PowerShell 进程设置 ExecutionPolicy Bypass，不改变机器或用户策略。

成功返回 `status:'complete'`，路径、文件摘要、planId/hash、serial、warnings、`cleanup:{status:'retained',reason}`。失败且已创建目录时，`error.exportResult` 保留实际已写文件、可空路径、`status:'failed'|'cancelled'`、cancelled 与 cleanup。取消码为 `FASTBOOT_EXPORT_CANCELLED`。BAT 是最终发布边界，发布后迟到取消不会误报为未生成。输出目录每次发布前后检查 dev/ino、canonical 路径和目录类型；替换时 `directoryChanged:true`、`files[].pathVerified:false` 明示旧路径不再证明产物位置，不向替代目录继续发布。

## 可表达范围

允许 flash、`reboot bootloader/fastbootd` 阶段切换，以及最后的 system/recovery reboot。阶段由所选步骤重建，与公开 `phases`/`step.phaseId` 交叉核对。支持来源明确声明的 `requiredMode`：逻辑分区始终要求 Fastbootd；物理分区默认 Bootloader，OTA 来源明确声明 Fastbootd 时在该模式重新测量。这是模式要求，不是镜像兼容性证明。

仍拒绝 erase、set-active、OEM/flashing、动态分区 create/delete 和中途进入 system/recovery。参考功能中的清数据选项、FRP 擦除和 `-w` 不包含在本轮导出范围，不会用普通“清数据”暗含 FRP 擦除，也不宣称 V114 全部完成。

明确双槽约束为：

```js
slotConstraint: {
  kind: 'explicit-both', groupId, basePartition,
  sourcePartition, sourceAlias /* 可选 */,
  slot: 'a' /* 或 b */, requiredSlots: ['a', 'b'],
}
```

每组必须完整选择 A、B 两条，同一镜像路径和 hash、同一阶段和 requiredMode，目标严格为 `<base>_a` 与 `<base>_b`。半组选择、未知约束或公开 slotGroups 与步骤不符会在导出前拒绝；完整略过的组可在报告中保留 omitted。运行期必须明确报告 slot-count=2、has-slot:boot=yes、current-slot=a/b，目标 base 的 has-slot 也必须为 yes；两个目标的容量都先通过，才可刷第一槽。

## 运行时阶段检查

固定脚本只调用已绑定 `.exe`，使用原生参数数组，不解释来源脚本或任意命令。每次运行先验证清单、目录成员、所有顶层普通文件及选定来源摘要，并以 FileShare.Read 持有来源、清单和工具读取流；普通修改/替换将被阻止。设备查询与每步发送前继续核对清单及工具；每阶段和每步发送前重新核对全部来源。

1. 初始仅接受指定 serial 的唯一发现记录，getvar serialno 必须相同；product 完全一致、unlocked=yes、模式明确、槽位布局明确。anti 和 CRC 守卫不使用空值回退。
2. 初始模式只检查当前阶段几何。后续阶段显示 pending，并明确提示容量及实际目标须进入相应模式后检查。用户确认的是固定设备与完整计划，不会被告知未来几何已经通过。
3. 用户必须键入 `FLASH <serial>`。所有重启和写入均在此确认之后。每个阶段先检查全部选定镜像的 has-slot、实际目标、is-logical、容量和源摘要；重复实际目标、未知属性或超容量会阻止整个阶段的第一条写入。
4. 模式切换使用固定 serial。重启命令返回成功只记 `commandAccepted:true`；在限定窗口内重新发现同一 serial，并核对 serialno/product/unlocked/slot/anti/CRC 均与初始值相同，确认目标模式后才记 `modeVerified:true`。其他唯一设备不会替代原设备；身份变化或未知值立即失败，原设备未回归或模式未到达则超时。未来几何只在目标模式确认之后读取。
5. 每步发送前重新核对身份、当前模式、目标几何和全部输入。后一步目标在执行期间变化会阻止后一步。写命令没有超时 kill，会等待自然返回；非零、FAILED、Fastboot error 或无明确 OKAY 均保留 uncertain 并停止后项。

读取查询有 15 秒上限；模式等待中的每次查询受剩余转换窗口约束，整段用单调时钟计时。这个超时不应用于已经发送的写命令。

## 真实状态与限制

每次运行创建独立 `run-<GUID>.json`，schemaVersion=2。清单也为 schemaVersion=2，包含 phases 和 slotGroups。报告初始就列出所有步骤的 `not-executed` 与未来阶段 `pending`；发送前改为 uncertain，收到明确成功才改 success。重启已接受但未确认目标模式记作 `transition-unverified`，后续阶段继续 pending，已完成的先前步骤不会被抹去。

双槽组报告含 `status`、`completedSlots`、`outcomes:[{stepId,slot,partition,status}]`。两槽明确成功才是 completed；A 成功 B 失败是 partial；没有成功但已经尝试且结果 uncertain 是 failed；从未发送才是 not-started；整体略过是 omitted。各槽 uncertain 原样保留，这不是事务回滚承诺。

成功仅代表 Fastboot 明确报告命令成功，并不代表分区回读摘要验证。清单与本地 Payload 报告不是厂商签名证明。运行中用户强制结束控制台、系统关机或断电无法保证设备自然结束；发送前 uncertain 记录用于如实保留此类风险，不是自动恢复功能。

## 验证

测试使用现场编译的固定 C# 假 exe，运行**实际生成的 PowerShell**，不接触 USB、真实 Fastboot 或手机。覆盖：Bootloader→Fastbootd→Bootloader→Recovery 完整序列；未进入模式前禁止读取未来几何；进入后整阶段检查失败零写入；保留前阶段已写结果；只出现其他 serial 和模式不变化的超时；变化 serialno/product/锁/槽/anti/CRC 或未知布局；双槽完整预检、半组拒绝、B 容量错误阻止 A、A/B 失败状态区分。保留上一轮来源/工具/清单校验、特殊字符路径、输出 junction 替换、取消发布、FAILED/缺 OKAY 停止等回归。

本轮 `tests/core/fastboot-script-export.test.mjs` 共 21 项通过：先完成 20 项整套回归，再对最后新增的未来双槽全局门槛、严格大小写 serial 和公开完整/略过双槽报告运行 3 项定向验证。未来阶段含双槽要求时，非 A/B 设备在初始普通 flash 前即被拒绝；略过的双槽组报告 omitted，不被统计为写入完成。脚本测试均未调用真实 Fastboot。
