// UI labels and a closed operation catalog shared with the desktop service.
// This is an independent implementation; reference applications supply behavior only.
export const ADB_KEY_EVENTS = Object.freeze([
  {id:'home',label:'主页',code:3}, {id:'back',label:'返回',code:4},
  {id:'recents',label:'最近任务',code:187}, {id:'menu',label:'菜单',code:82},
  {id:'power',label:'电源',code:26}, {id:'wake',label:'唤醒屏幕',code:224},
  {id:'sleep',label:'关闭屏幕',code:223}, {id:'volume-up',label:'音量增加',code:24},
  {id:'volume-down',label:'音量减少',code:25}, {id:'mute',label:'静音切换',code:164},
  {id:'media-play-pause',label:'播放 / 暂停',code:85}, {id:'enter',label:'确认',code:66},
].map(Object.freeze));

export const ANDROID_SETTINGS = Object.freeze([
  {id:'settings',label:'系统设置',action:'android.settings.SETTINGS'},
  {id:'developer',label:'开发者选项',action:'android.settings.APPLICATION_DEVELOPMENT_SETTINGS'},
  {id:'device-info',label:'关于手机',action:'android.settings.DEVICE_INFO_SETTINGS'},
  {id:'wifi',label:'Wi-Fi 设置',action:'android.settings.WIFI_SETTINGS'},
  {id:'bluetooth',label:'蓝牙设置',action:'android.settings.BLUETOOTH_SETTINGS'},
  {id:'display',label:'显示设置',action:'android.settings.DISPLAY_SETTINGS'},
  {id:'security',label:'安全设置',action:'android.settings.SECURITY_SETTINGS'},
  {id:'applications',label:'应用管理',action:'android.settings.MANAGE_APPLICATIONS_SETTINGS'},
  {id:'storage',label:'存储设置',action:'android.settings.INTERNAL_STORAGE_SETTINGS'},
  {id:'accessibility',label:'无障碍设置',action:'android.settings.ACCESSIBILITY_SETTINGS'},
].map(Object.freeze));

export const USB_MODES = Object.freeze([
  {id:'mtp',label:'文件传输（MTP）',functions:'mtp'},
  {id:'ptp',label:'照片传输（PTP）',functions:'ptp'},
  {id:'midi',label:'MIDI',functions:'midi'},
  {id:'charging',label:'仅充电',functions:''},
].map(Object.freeze));

export const SCREEN_ROTATIONS = Object.freeze([
  {id:'auto',label:'自动旋转'},
  {id:'portrait',label:'竖屏偏好'},
  {id:'landscape',label:'横屏偏好'},
].map(Object.freeze));

export const ADB_UTILITIES = Object.freeze([
  {id:'read-ddr',label:'读取一加 DDR 类型',description:'读取设备公开的 DDR 属性；未知值保留原文。',requiresRoot:false,brand:'oneplus',scope:'device',confirmation:false,prerequisite:'一加设备；部分 7 / 8 / 9 系列提供此属性',risk:'仅读取，不修改设备。',reversibility:'无需恢复'},
  {id:'open-settings',label:'打开系统设置页',description:'在手机上打开指定设置页。',requiresRoot:false,scope:'device',confirmation:true,options:ANDROID_SETTINGS,prerequisite:'已授权的 ADB 设备；系统提供对应页面',risk:'会切换手机当前前台页面。',reversibility:'在手机上返回即可'},
  {id:'key-event',label:'发送常用按键',description:'向当前手机发送一次按键。',requiresRoot:false,scope:'device',confirmation:true,options:ADB_KEY_EVENTS,prerequisite:'已授权的 ADB 设备；部分系统需开启 USB 调试安全设置',risk:'按键会作用于手机当前页面；电源键可能关闭屏幕。',reversibility:'根据手机当前状态操作'},
  {id:'screen-rotation',label:'屏幕旋转偏好',description:'为明确指定的 Android 用户设置自动旋转或系统横竖屏偏好，并回读验证。',requiresRoot:false,scope:'device',confirmation:true,options:SCREEN_ROTATIONS,prerequisite:'系统允许 Shell 写入显示设置；指定用户存在',risk:'改变该用户的自动旋转和锁定方向；应用及厂商策略可能覆盖，不能保证所有应用旋转。',reversibility:'可重新设置；部分失败时尝试恢复本次读取的原值并报告结果'},
  {id:'usb-mode',label:'切换 USB 功能',description:'设置当前 USB 连接的文件、照片、MIDI 或充电模式。',requiresRoot:false,scope:'device',confirmation:true,options:USB_MODES,prerequisite:'系统允许 Shell 管理 USB；手机已解锁',risk:'USB 可能短暂断开；仅充电会关闭文件传输。',reversibility:'可重新选择文件传输'},
  {id:'diag-enable',label:'开启诊断端口',description:'请求开启设备 USB DIAG 诊断接口并保留 ADB。',requiresRoot:true,scope:'device',confirmation:true,prerequisite:'已授予 Shell Root；设备固件支持 diag,adb',risk:'会改变 USB 接口并暴露诊断访问能力；连接可能短暂中断。',reversibility:'使用关闭诊断端口恢复到 MTP + ADB'},
  {id:'diag-disable',label:'关闭诊断端口',description:'移除 DIAG 接口，恢复 MTP + ADB。',requiresRoot:true,scope:'device',confirmation:true,prerequisite:'已授予 Shell Root；设备仍可通过 ADB 连接',risk:'USB 连接可能短暂中断。',reversibility:'可重新开启诊断端口'},
  {id:'miui-usb-security',label:'开启小米 USB 安全设置',description:'修改受支持的 MIUI / HyperOS 调试属性和 USB 安装配置；保留原始备份。',requiresRoot:true,brand:'xiaomi',scope:'device',confirmation:true,prerequisite:'MIUI / HyperOS；已授予 Shell Root；存在受支持的安全中心配置文件',risk:'会暂时停止安全中心、放宽 USB 输入和安装限制并停用安装拦截；需要重启手机后验证。',reversibility:'可使用恢复小米 USB 安全设置还原工具保存的备份'},
  {id:'miui-usb-security-restore',label:'恢复小米 USB 安全设置',description:'还原本工具保存的安全中心配置和属性。',requiresRoot:true,brand:'xiaomi',scope:'device',confirmation:true,prerequisite:'同一设备上存在本工具创建的完整备份；已授予 Shell Root',risk:'会暂时停止安全中心，备份之后发生的同文件配置改动也会被撤销；需要重启手机。',reversibility:'可再次开启 USB 安全设置'},
  {id:'updater-freeze',label:'冻结小米系统更新',description:'保留应用数据，仅对主用户移除系统更新器。',requiresRoot:false,brand:'xiaomi',scope:'device',confirmation:true,prerequisite:'MIUI / HyperOS；存在系统应用 com.android.updater',risk:'主用户将无法正常接收和安装系统更新。',reversibility:'使用恢复小米系统更新重新安装系统内置更新器'},
  {id:'updater-restore',label:'恢复小米系统更新',description:'为主用户重新启用系统内置更新器。',requiresRoot:false,brand:'xiaomi',scope:'device',confirmation:true,prerequisite:'MIUI / HyperOS；系统中仍有 com.android.updater',risk:'恢复后系统可再次检查更新。',reversibility:'可重新冻结'},
  {id:'repair-adb',label:'重启电脑 ADB 服务',description:'重启内置 ADB 服务以重新建立连接。',requiresRoot:false,scope:'host',confirmation:true,prerequisite:'请先结束所有设备的 ADB 传输、投屏和其他任务',risk:'会影响电脑上全部 ADB 设备和使用 ADB 的程序。',reversibility:'服务重启后重新发现设备'},
  {id:'repair-adb-tmp',label:'修复设备 ADB 临时目录',description:'修复 /data/local/tmp 的所有者、权限和 SELinux 标签，保留目录内容。',requiresRoot:true,scope:'device',confirmation:true,prerequisite:'已授予 Shell Root；仅用于目录权限异常导致的推送或投屏故障',risk:'更改临时目录权限；无法修复全部 ADB 或投屏故障。',reversibility:'不删除临时文件；目录恢复为 Android 常用权限'},
].map(Object.freeze));

export function getAdbUtility(id) {
  return ADB_UTILITIES.find(item=>item.id===id)||null;
}
