# 模块服务接入依据

核对日期：2026-09-10。此记录说明接口依据，不代表三种管理器都已完成手机实测。

- [Magisk 工具文档](https://topjohnwu.github.io/Magisk/tools.html)：使用运行中守护进程版本查询及模块 ZIP 安装入口。
- [Magisk 模块结构](https://topjohnwu.github.io/Magisk/guides.html)：读取 module.prop 与 disable/remove 状态标记；删除为标记待重启移除，不直接递归删除模块目录。
- [KernelSU CLI 源码](https://github.com/tiann/KernelSU/blob/main/userspace/ksud/src/cli.rs) 与 [APatch CLI 源码](https://github.com/bmax121/APatch/blob/main/apd/src/cli.rs)：使用 module install/enable/disable/uninstall 子命令，避免把不同管理器的命令混用。

应用先验证 ADB Shell 的 Root 身份，再检测管理器命令。多个候选不会自动推断当前使用者，交由用户选择。未提供可用命令的版本明确报错。WebUI 入口打开手机管理器，由用户选择模块；隐藏/改包名的管理器需在手机上手动打开。

安装检查 ZIP 的根描述、路径和容量，执行后核对模块 ID/版本；启停和删除重新读取状态标记。单元测试替身验证错误传播、目标绑定和清理，但仍需实际 Magisk/KernelSU/APatch 版本兼容性验证。
