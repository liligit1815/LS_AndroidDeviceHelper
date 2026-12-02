// Only routes backed by production components belong here. Planned parity work
// lives in the engineering matrix, not in enabled product actions.
export const TOOL_CATALOG = [
  {id:'files',name:'文件管理',description:'浏览手机文件，导入导出、复制移动、重命名与新建文本',group:'设备管理',mode:'ADB',page:'adb',tab:'files',keywords:'sdcard 传输 传文件 传照片 图片 视频 删除 文件夹'},
  {id:'apps',name:'应用与 APK',description:'安装和导出 APK，管理应用启停、卸载与数据清除',group:'设备管理',mode:'ADB',page:'adb',tab:'apps',keywords:'软件 安装包 pm 导出APK 导出应用 拆分 split 冻结 解冻 系统应用'},
  {id:'wireless',name:'无线连接',description:'通过配对码连接设备，保存常用连接地址',group:'设备管理',mode:'本地',page:'adb',tab:'wireless',keywords:'wifi tcpip 配对'},
  {id:'mirror',name:'投屏与截图',description:'控制手机画面，调整清晰度并保存截图',group:'设备管理',mode:'ADB',page:'adb',tab:'mirror',keywords:'scrcpy 屏幕 显示'},
  {id:'utilities',name:'设备快捷工具',description:'USB 模式、DDR 信息、按键、系统设置与品牌工具',group:'设备管理',mode:'ADB',page:'adb',tab:'utilities',keywords:'MTP 小米 MIUI HyperOS 一加 diag 调试 修复'},
  {id:'flash',name:'分区镜像刷写',description:'先检查镜像格式、分区容量与目标槽位，再确认刷写',group:'刷写与恢复',mode:'Fastboot',page:'fastboot',tab:'flash',keywords:'boot init_boot recovery vbmeta img'},
  {id:'batch-flash',name:'批量刷写计划',description:'从 BAT、Rawprogram、镜像目录或 OTA 结果整理步骤并核查设备',group:'刷写与恢复',mode:'Fastboot',page:'fastboot',tab:'batch',keywords:'小米 Xiaomi flash_all bat 包 线刷 脚本 多镜像 rawprogram XML 生成 脚本 导出 文件夹 OTA Payload'},
  {id:'partitions',name:'Fastboot 分区列表',description:'读取设备报告的分区容量与类型，筛选目标分区',group:'刷写与恢复',mode:'Fastboot',page:'fastboot',tab:'partitions',keywords:'getvar 可视 分区表'},
  {id:'advanced',name:'Fastboot 高级操作',description:'槽位切换、临时启动镜像、分区清理和 Bootloader 管理',group:'刷写与恢复',mode:'Fastboot',page:'fastboot',tab:'advanced',keywords:'解锁 回锁 擦除 格式化 boot slot'},
  {id:'edl',name:'9008 分区与救援',description:'校验硬件后读取 GPT、备份分区、刷写镜像或 XML 包',group:'刷写与恢复',mode:'9008',page:'edl',keywords:'EDL QIL Firehose 高通 rawprogram GPT'},
  {id:'modules',name:'Root 模块管理',description:'管理 Magisk、KernelSU、APatch 模块及手机端 WebUI',group:'Root 与固件',mode:'ADB · Root',page:'modules',keywords:'zip 启用 禁用 卸载'},
  {id:'root-partitions',name:'Root / Recovery 分区工具',description:'备份分区与 GPT、导出 Rawprogram，核查后写入或擦除',group:'Root 与固件',mode:'ADB · Root / Recovery',page:'adb',tab:'partitions',keywords:'by-name 读取 IMG BIN 回读 分区表 原始备份 TWRP 恢复 写入 擦除 GPT 主备 Rawprogram XML'},
  {id:'payload',name:'Payload 提取',description:'从本地文件或在线完整 OTA 中选择并提取镜像',group:'Root 与固件',mode:'本地',page:'payload',tab:'payload',keywords:'zip 解包 云端 URL 固件'},
  {id:'ocdt',name:'OCDT 镜像工具',description:'分析项目号与签名状态，生成镜像或完整备份原文件',group:'Root 与固件',mode:'本地',page:'payload',tab:'ocdt',keywords:'欧加 一加 OPLUS OPPO OSIG Project ID 128K 8M'},
  {id:'sparse',name:'Sparse 镜像展开',description:'检查 Android Sparse 数据块，保存原始镜像与校验清单',group:'Root 与固件',mode:'本地',page:'payload',tab:'sparse',keywords:'raw simg2img 稀疏 展开 转换 img'},
  {id:'super',name:'Super 镜像工具',description:'分析并提取逻辑分区，核查 super_def 后构造镜像',group:'Root 与固件',mode:'本地',page:'payload',tab:'super',keywords:'LP lpmake lpunpack 动态分区 拆包 打包 raw sparse IMAGES META'},
  {id:'settings',name:'工具与驱动诊断',description:'检查配套工具、USB 驱动与工作目录，定位连接问题',group:'设置与诊断',mode:'本地',page:'settings',keywords:'OPLUS 环境 日志 驱动 ADB'}
];
export function searchTools(query='',group='全部') {
  const terms=query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return TOOL_CATALOG.filter(tool=>(group==='全部'||tool.group===group)&&terms.every(term=>`${tool.name} ${tool.description} ${tool.group} ${tool.mode} ${tool.keywords}`.toLocaleLowerCase().includes(term)));
}
