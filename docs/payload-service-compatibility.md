# Payload 提取工具与验证

本次固定使用 [ssut/payload-dumper-go 2.0.2](https://github.com/ssut/payload-dumper-go/releases/tag/2.0.2) 的 Windows amd64 通用构建。归档哈希与官方发布清单一致，具体值记录在 `third_party/payload-dumper-go-2.0.2/SOURCE.json`；工具保持默认 SHA-256 检查，不使用跳过校验参数。许可随工具提供。

元数据字段依据 [2.0.2 的 update_metadata.proto](https://github.com/ssut/payload-dumper-go/blob/2.0.2/update_metadata.proto)。本工具只开放完整 OTA；增量或部分更新在调用提取器前拒绝，不要求用户提供旧版本镜像。

来源为 ZIP 或网络文件时使用应用创建的缓存目录。提取先写入输出位置的临时子目录，核对每个镜像容量及来源提供的 SHA-256，再发布新的结果目录。来源未提供哈希时报告明确标记未与来源哈希比较。取消或失败清理未发布结果，不覆盖已有镜像。

已通过生成式小型 OTA 的真实 Windows 工具提取测试及替身服务失败测试；尚未完成各厂商大型固件包的兼容性验收。结果不能推断所有 OTA 均已验证。
