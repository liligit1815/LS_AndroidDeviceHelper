# 第三方来源与许可记录

本目录在源码仓库中仅保留已有的许可文本、来源、摘要和构建记录。可执行文件与驱动二进制不提交。

`.gitattributes` 禁止自动转换本目录及 QIL 补丁的换行符，避免 Windows 检出后破坏已记录的 SHA-256。

- `qil-1.2.4/`：上游固定版本许可与来源；工具准备脚本会按 `SOURCE.json` 核对文本摘要，请勿自动重排、换行或修改这些许可文件。
- `qil-1.2.4-lsadh.3/`：定制 QIL 的原始许可和构建记录；补丁源码与发布摘要在 `patches/qil/`。
- `oplus-driver-3.2.1/`：用户提供的原厂安装器来源和摘要记录。
- `platform-tools/`：现有 Windows Platform Tools 随附 NOTICE。
- `scrcpy-4.1/`：现有 Windows scrcpy 随附 LICENSE。
- `payload-dumper-go-2.0.2/`：固定下载来源、摘要和随附 LICENSE。

完整构建所需二进制与目录说明见 [构建说明](../docs/building.md)。这些第三方记录不替代本项目自身的授权声明。
