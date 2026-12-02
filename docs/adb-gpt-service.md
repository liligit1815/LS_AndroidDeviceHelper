# Root / Recovery 物理 GPT 读取

日期：2026-10-04。实现文件为 `desktop/core/adb-gpt-service.mjs`、`desktop/core/gpt-format.mjs`；对应参考能力 V038。参考源码 `VioletToolBox/MainWindow.FastbootGpt.cs:58/515/732` 包含主备 GPT 范围读取与 CRC 检查。本实现保留只读取元数据范围的做法，补充严格绑定、主备几何、范围与 GUID 校验；不继承 `ResolveLunNumber` 用 `sda -> 0` 或默认 0 的回退。现有 QIL `parseGpt` 未验证 Header/array CRC，不能作为本服务的可信解析器。

格式依据是 [UEFI 2.10 第 5 章 GPT 格式](https://uefi.org/specs/UEFI/2.10/05_GUID_Partition_Table_Format.html)。本服务支持 512 和 4096 字节逻辑块，验证保护 MBR、主备头及数组 CRC、互指和分区范围。它不会修复、生成或回写 GPT，也不会下载整个物理盘。

## 服务接口

```js
const service = new AdbGptService({adb, partitions});
const scan = await service.scan({serial, accessMode: 'su', signal, onProgress});
const result = await service.backup({
  serial, accessMode: 'su', scanId: scan.scanId, snapshotHash: scan.snapshotHash,
  outputDirectory, signal, onProgress,
});
service.release({scanId: scan.scanId});
await service.dispose();
```

`accessMode` 必须明确为 `su` 或 `recovery`。Recovery 要求实际 ADB 枚举中原 serial 唯一且状态为 recovery；不会改用 su。Root 和 Recovery 都在固定脚本中核查实际 UID 0、boot ID、硬件序列号、产品、指纹和槽位。`partitions` 复用 `AdbPartitionsService.readSnapshot` 的完整 V2 拓扑，没有反向调用 GPT。可以注入 `rangeReader`、`now`、`ttlMs` 进行模拟测试。

`scan` 返回 `{scanId,snapshotHash,serial,accessMode,identity,disks,partitions,diagnostics,canBackup,createdAt,expiresAt}`。`snapshotHash` 只来自稳定的身份、磁盘、GPT/产物摘要、分区映射和诊断，不含 ID 或时间；设备不变时跨扫描可比较。缓存默认有效 5 分钟，最多 8 份，原始 GPT 字节缓存合计不超过 128 MiB。单次采集元数据总量不超过 64 MiB，单个连续范围不超过 32 MiB；超限会阻断，不扩大为全盘读取。

磁盘记录字段：

```js
{
  id, kernelName, blockPath, major, minor, deviceNumberHex, sysfsPath,
  sectorSize, physicalBlockSize, sectors512, size, totalSectors,
  lun: null, // 或有证据的数字
  lunEvidence: null, // 或 {kind:'scsi-address',address,devicePath}
  status: 'verified', // 'not-gpt' 或 'invalid'
  canGenerateRawprogram,
  gpt: {
    diskGuid, sectorSize, totalSectors, crcVerified: true,
    primary, backup, validation,
    partitions: [{index,name,typeGuid,uniqueGuid,firstLba,lastLba,sectorCount,attributes}],
  },
  partitionNodes: [{
    kernelName, blockPath, major, minor, deviceNumberHex, sysfsPath,
    parentMajor, parentMinor, startBytes, size, partitionNumber,
    gptIndex: null, mappingReason,
  }],
  artifacts: [{kind:'primary',startLba,sectorCount,byteLength,sha256}],
}
```

公开 `artifacts` 不包含二进制 `bytes`；不存在把 raw 字节传到 renderer 的需求。`primary/backup` 含各自实际 current/alternate LBA、usable 范围、数组 LBA/数量/大小及 CRC。`attributes` 是 16 位十六进制字符串，避免丢失 64 位属性精度。

`scan.partitions` 是已有 by-name 分区的关联结果：`{partitionId,name,blockPath,major,minor,size,diskId,gptIndex,mapped,reason}`。映射必须同时符合真实块设备 dev_t、sysfs 物理父盘、内核分区编号、起始字节与长度；GPT 名称相同不构成关联依据。dm、未知或不一致节点保留 `mapped:false`。

每个物理盘来自完整 sysfs 块拓扑：没有分区父盘、没有 slaves、非 `/sys/devices/virtual/`，并且自身位于实际设备的 `/block/<kernel>`。另一个固定只读探针核对块节点、容量、逻辑/物理块大小、设备路径和全部内核子分区的 start/size。SCSI LUN 必须来自实际 `device`、`/sys/bus/scsi` 子系统以及 `/sys/class/scsi_device/H:C:T:L/device` 的同一设备路径；未知、扩展/保留地址或重复 LUN 均不能生成刷写映射。eMMC 名称本身不证明 `physical_partition_number=0`。即使有 LUN 证据，这也不是硬件刷写授权。

无 GPT 的磁盘明确记录 `not-gpt`。只有备份头或保护 MBR 而缺主头，属于 `invalid`，不会当作无 GPT 略过。任何盘的 GPT 校验失败都会使 `canBackup:false`；无效磁盘不会被悄悄从一份“完整备份”中排除。未知 LUN 不影响读取有效 GPT 原始块，但 `canGenerateRawprogram:false`。

## 可信格式与传输边界

- 校验保护 MBR 的 0xAA55、唯一 0xEE、起始 LBA 1 和完整保护长度；拒绝 hybrid MBR。
- 支持 GPT 1.0，Header 大小至少 92 且不超过逻辑块，保留字节为零。主头位于 LBA 1，备头位于末 LBA，两者互指。
- 使用 IEEE CRC32，Header CRC 字段清零计算；数组 CRC 只覆盖声明的精确条目字节，不把末尾扇区填充算入 CRC。
- 主备 disk GUID、usable 范围、entry 数量/大小、array CRC 和数组字节必须一致。数组、主备头、usable 区域不能重叠。
- 每项大小为 128 的 2 次幂倍数，最多 4096 字节；最多 16384 项，数组 16 KiB 至 16 MiB。拒绝超出安全整数范围的 LBA。
- 非空条目的 GUID 非零且唯一，分区范围在 usable 范围内、相互不重叠；跨物理盘重复磁盘/分区唯一 GUID 也阻断。有效名称中的损坏 UTF-16 和已用条目的非零扩展保留数据拒绝解释。
- 遵照 UEFI 表 5.6，type GUID 为零即未使用；残留 GUID、范围、名称不会被解释成活动分区。名称以首个 UTF-16 NUL 结束，不要求其后的残留字节全零。这些残留字节仍参与原数组 CRC、主备字节一致性检查，并原样进入 raw 文件，没有进行修补或清零。

二进制范围读取使用 `exec-out` 与固定 `dd if=/proc/self/fd/3 bs=... skip=... count=...`，目标只以只读文件描述符打开。写入位置、shell 文本、偏移和大小不来自 renderer。脚本前后重验身份、sysfs/dev_t、容量和块大小；本地主机逐字节统计实际输出，短读、多余数据、非零退出、信号退出和超时均失败。没有 UTF-8 解码 binary stdout；只读取消可终止本次读取进程。

一次正常 GPT 采集先读 LBA 0–1、末尾 Header，再读取实际主区域与实际备区域。连续 raw 主区域从 LBA 0 到主数组结束，备区域从备数组起点到末 LBA，保留真实扇区填充，不采用固定 34/33 或 6/5 扇区假设。初读 Header 必须与最终区域里的 Header 字节一致，采集前后物理盘/分区/设备身份也必须一致。

## 备份结果与真实性

`backup` 绑定 scan 的 serial、访问方式和 hash，开始后消费扫描令牌；失败或取消后不能重放。输出父目录必须是已存在绝对目录，服务在其中创建独占 `GPT_Backup_*` 子目录。原有用户文件不覆盖。导出文件以内核磁盘名命名，例如 `gpt_primary_sda.bin`、`gpt_backup_sda.bin`，避免未知或冲突 LUN 造成文件覆盖。

读取前重新采集并比较原 snapshot hash，落盘后再采集比较；同时重新核对本地文件大小与 SHA-256。文件先写本次 `.partial` 并 fsync，核对文件身份与摘要后通过独占硬链接发布，再删除临时链接。链接清理失败是保留提示，不把已发布 raw 文件改报未写出。写入和 fsync 已成功后的 close 异常记录为 `diagnostics` 中的 `ADB_GPT_CLEANUP` 警告；原始写入失败不能被后续 close 错误覆盖。最终清单自身的收尾警告只能随服务结果返回，不能追写刚发布的清单。输出目录身份变化会阻断后续发布。

返回 `{directory,manifestPath,complete:true,results,source,diagnostics,accessMode,consistency}`。每个结果为 `{id,name,diskId,fileName,filename,path,kind,startLba,sectorCount,sectorSize,size,sha256,status,published,...}`；成功状态为 `completed`。开始时写 `manifest.started.json`，全部验证完成才写 `manifest.json` 的 `complete:true`。这些都是原设备读取的 bytes，不是重新生成的 GPT。

失败或取消返回 `error.backup:{directory,manifestPath,complete:false,cancelled,accessMode,diagnostics,results,consistency}`，已有成功文件与其摘要保留，未完成文件不宣称有效。取消码为 `ADB_GPT_CANCELLED`。如果输出目录已被替换、无法安全写 manifest，则 `manifestPath:null`；不能把旧或别处的文件当作本次结果。

`dispose()` 清空所有缓存，并取消、等待活动 scan、verifySnapshot 与 backup。关闭期间不能生成新的有效 scan token；底层读取产生的原生 AbortError 也会统一为 `ADB_GPT_CANCELLED`。

活动设备的前后验证不能形成跨多个读取命令的硬件原子快照，所以 manifest 标记 `consistency:'live-read-not-atomic'`。完整成功只表示这些读到的原始 GPT 块、主备校验、身份复核和本地发布成功，不声称备份了分区内容或验证了恢复能力。

## V039 内部协作接口

`resolveSnapshot({serial,accessMode,scanId,snapshotHash})` 同步验证缓存绑定并返回独立 clone；其 `disks[].artifacts[].bytes` 是 Buffer，不能通过 IPC 公开。`verifySnapshot({...binding,signal,onProgress})` 重采集并比较稳定 hash。较长的分区备份应在前后分别新建 scan，再比较 snapshot hash，避免依赖过期令牌；还需逐项验证已完成分区镜像的实际大小/摘要与精确映射。GPT 文件、映射和 rawprogram 的发布由 V039 服务负责，本模块不会自动生成刷写 XML。

## 验证

`node --test tests/core/adb-gpt-format.test.mjs tests/core/adb-gpt-service.test.mjs`：25 项通过。涵盖 512/4096 主备范围、IEEE CRC 已知向量、损坏 Header/数组、保护 MBR、几何/重复 GUID/重叠/UTF-16、UEFI 未使用条目与名称尾部残留语义、真实 dev_t/父盘关联、未知/扩展/重复 LUN、稳定跨扫描 hash、令牌绑定/过期/单次消费、取消与部分发布、输出及源变动、关闭等待及 token 清除、初读和最终 Header 变化、文件收尾故障注入。

传输测试启动的仅是本机 Node 子进程，验证非 UTF-8 字节、短读/长读/非零退出和取消；固定脚本在本机 Git Bash 中只进行语法检查。没有连接真实手机、调用实际 ADB、读取设备块节点或执行 GPT 写入，不宣称硬件验证通过。
