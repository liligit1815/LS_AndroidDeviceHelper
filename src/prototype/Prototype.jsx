import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import { IconDeviceMobile, IconTerminal2, IconDatabase, IconPuzzle, IconBox, IconSettings, IconRefresh, IconStethoscope, IconPlayerPlay, IconChevronRight, IconChevronLeft, IconChevronsRight, IconCheck, IconAlertTriangle, IconX, IconFileText, IconCpu, IconDeviceSdCard, IconBattery3, IconLink, IconListCheck, IconPlus, IconSearch, IconFolder, IconDownload, IconUpload, IconPlayerPause, IconArrowLeft, IconCopy, IconWifi, IconPower, IconDeviceDesktop, IconHome, IconVolume, IconVolumeOff, IconCamera, IconRotate, IconMaximize, IconTrash, IconCircleCheck, IconExternalLink } from '@tabler/icons-react';
import { initialDevices, states, reasons, blockedReason, makeTask, advanceTasks, initialModules, deviceWorkspace, rebootTargets } from './model.mjs';
import { AdbPage, FlashPage, ModulesPage, PayloadPage, SettingsPage } from './pages.jsx';
import pkg from '../../package.json';
const Context = createContext(null);
export const usePrototype = () => useContext(Context);
export const icons = {
  device: IconDeviceMobile,
  adb: IconTerminal2,
  fastboot: IconTerminal2,
  edl: IconDatabase,
  modules: IconPuzzle,
  payload: IconBox,
  settings: IconSettings
};
export const navigation = [['device', '设备总览'], ['adb', 'ADB 工作台'], ['fastboot', 'Fastboot 工作台'], ['edl', '9008 工作台'], ['modules', '模块管理'], ['payload', '固件工具'], ['settings', '设置与诊断']];
export function Button({
  children,
  icon: Icon,
  tone = '',
  className = '',
  ...props
}) {
  return <button className={`button ${tone} ${className}`} {...props}>{Icon && <Icon size={18} />} {children}</button>;
}
export function Notice({
  children,
  tone = 'info'
}) {
  return <div className={`notice ${tone}`}><IconAlertTriangle size={18} /><div>{children}</div></div>;
}
export function Panel({
  title,
  icon: Icon,
  action,
  children,
  className = ''
}) {
  return <section className={`panel ${className}`}><header className="panel-heading"><h2>{Icon && <Icon size={19} />} {title}</h2>{action}</header>{children}</section>;
}
export function Field({
  label,
  children,
  hint
}) {
  return <label className="field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Tabs({
  items,
  value,
  onChange
}) {
  return <div className="subtabs">{items.map(([id, label]) => <button key={id} className={value === id ? 'selected' : ''} onClick={() => onChange(id)}>{label}</button>)}</div>;
}
export function Empty({
  title = '暂无内容',
  detail,
  children
}) {
  return <div className="empty"><IconFileText size={42} stroke={1.3} /><strong>{title}</strong><p>{detail}</p>{children}</div>;
}
export function FileField({
  label,
  value,
  onChange,
  extensions = '.img',
  folder = false
}) {
  const picker = useRef();
  const {
    toast
  } = usePrototype();
  return <Field label={label} hint="可选择本地文件或输入演示路径；原型不会读取文件内容。"><div className="input-action"><input aria-label={label} value={value} placeholder={folder ? '例如 E:\\备份\\NX809J' : '选择文件，或输入演示路径'} onChange={e => onChange(e.target.value)} /><Button icon={IconFolder} onClick={() => folder ? (onChange('E:\\AndroidDrviceHelper\\演示目录'), toast('已填入演示目录，可直接修改路径')) : picker.current.click()}>浏览</Button><input ref={picker} hidden type="file" accept={extensions} onChange={e => e.target.files[0] && onChange(e.target.files[0].name)} /></div></Field>;
}
export function useDraft(key, initial) {
  const {
    drafts,
    setDrafts
  } = usePrototype();
  return [drafts[key] ?? initial, patch => setDrafts(prev => ({
    ...prev,
    [key]: {
      ...(prev[key] ?? initial),
      ...(typeof patch === 'function' ? patch(prev[key] ?? initial) : patch)
    }
  }))];
}
function Dialog({
  dialog,
  onClose
}) {
  const ref = useRef();
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const previous = document.activeElement;
    ref.current?.focus();
    const handler = e => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
      if (e.key === 'Tab') {
        const els = [...ref.current.querySelectorAll('button,input,select,textarea,[tabindex="0"]')].filter(el => !el.disabled);
        const first = els[0],
          last = els.at(-1);
        if (e.shiftKey && (document.activeElement === first || document.activeElement === ref.current)) {
          e.preventDefault();
          last?.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first?.focus();
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => {
      document.removeEventListener('keydown', handler);
      previous?.focus();
    };
  }, []);
  return <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}><section className="dialog" role="dialog" aria-modal="true" aria-labelledby="dialog-title" ref={ref} tabIndex={-1}><header><h2 id="dialog-title">{dialog.title}</h2><button aria-label="关闭弹窗" className="icon-button" onClick={onClose}><IconX size={20} /></button></header><div className="dialog-content">{dialog.body}{dialog.risk && <label className="checkline"><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} />我已核对目标设备、文件与操作范围（模拟操作）</label>}</div><footer><Button onClick={onClose}>{dialog.confirm ? '取消' : '关闭'}</Button>{dialog.confirm && <Button tone={dialog.risk ? 'danger' : 'primary'} disabled={busy || dialog.risk && !checked} onClick={async () => {
          setBusy(true);
          try {
            await dialog.confirm();
            onClose();
          } finally {
            setBusy(false);
          }
        }}>{dialog.label || '确认模拟执行'}</Button>}</footer></section></div>;
}
function Sparkline({
  values
}) {
  const ref = useRef();
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas.getContext('2d');
    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    canvas.width = width * ratio;
    canvas.height = 44 * ratio;
    ctx.scale(ratio, ratio);
    ctx.clearRect(0, 0, width, 44);
    ctx.strokeStyle = '#149ddd';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    values.forEach((v, i) => {
      const x = i * width / (values.length - 1),
        y = 42 - v * .7;
      i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
    });
    ctx.stroke();
  }, [values]);
  return <canvas ref={ref} className="sparkline" role="img" aria-label={`最近 CPU 使用率趋势，当前 ${values.at(-1)}%`} />;
}
function Resources() {
  const {
    device,
    page
  } = usePrototype();
  const [paused, setPaused] = useState(false);
  const [values, setValues] = useState([17, 19, 15, 24, 18, 17, 34, 21, 19, 18, 23, 17, 15, 22, 17]);
  const [updated, setUpdated] = useState(new Date());
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const h = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', h);
    return () => document.removeEventListener('visibilitychange', h);
  }, []);
  useEffect(() => {
    setValues([17, 19, 15, 24, 18, 17, 34, 21, 19, 18, 23, 17, 15, 22, 17]);
    setUpdated(new Date());
  }, [device?.id]);
  const available = device?.mode === 'ADB' && device?.state === 'online';
  useEffect(() => {
    if (paused || !visible || !available || page !== 'device') return;
    const id = setInterval(() => {
      setValues(prev => [...prev.slice(1), 14 + Math.floor(Math.random() * 13)]);
      setUpdated(new Date());
    }, 2000);
    return () => clearInterval(id);
  }, [paused, visible, available, page, device?.id]);
  const unavailable = device?.state !== 'online' ? '设备当前不可用' : '当前模式不支持';
  return <section className="resource-strip"><div className="resource-update"><button disabled={!available} onClick={() => setPaused(p => !p)}>{paused ? <IconPlayerPlay size={14} /> : <IconRefresh size={14} />} {paused ? '已暂停 · 继续' : '实时更新中 · 暂停'}</button><span>更新于 {updated.toLocaleTimeString('zh-CN', {
          hour12: false
        })}</span></div><div className="metrics"><div className="metric"><h3><IconCpu /> CPU</h3>{available ? <><div className="cpu-value"><strong>{values.at(-1)}%</strong><Sparkline values={values} /></div><small>787 MHz · 8 核</small></> : <p>{unavailable}</p>}</div><Metric icon={IconDeviceSdCard} label="运行内存" value={available ? `${device.usedMemory} / ${device.memory} GB` : null} percent={device ? Math.round(device.usedMemory / device.memory * 100) : 0} detail={available ? `已使用 ${device.usedMemory} GB` : unavailable} /><Metric icon={IconDatabase} label="存储空间" value={available ? `${device.usedDisk} / ${device.disk} GB` : null} percent={device ? Math.round(device.usedDisk / device.disk * 100) : 0} detail={available ? `UFS · 剩余 ${(device.disk - device.usedDisk).toFixed(2)} GB` : unavailable} /><Metric icon={IconBattery3} label="电池" value={available ? `${device.battery}%` : null} percent={device?.battery} detail={available ? '33°C · 未充电' : unavailable} green /></div></section>;
}
function Metric({
  icon: Icon,
  label,
  value,
  percent,
  detail,
  green
}) {
  return <div className="metric"><h3><Icon /> {label}</h3>{value ? <><div className="metric-value"><strong>{value}</strong>{!green && <b>{percent}%</b>}</div><progress aria-label={`${label}使用比例`} max="100" value={percent} className={green ? 'green' : ''} /></> : null}<small>{detail}</small></div>;
}
function InfoRows({
  rows
}) {
  return <dl className="info-rows">{rows.map(([label, value]) => <div key={label}><dt>{label}</dt><dd title={String(value)}>{value}</dd></div>)}</dl>;
}
function RebootMenu() {
  const {device, tasks, drafts, rebootDevice} = usePrototype();
  const busy = tasks.some(task => task.deviceId === device?.id && task.status === 'running');
  const reason = blockedReason(device) || (busy ? '请等待当前设备的任务完成' : '') || (device?.mode === '9008' && !drafts[`flash-9008-${device.id}`]?.verified ? '请先在 9008 工作台完成硬件校验' : '');
  return <label className="reboot-menu" title={reason || '选择重启目标后核对并确认'}><IconPower size={17}/><select aria-label="重启设备到指定模式" value="" disabled={!!reason} onChange={event => rebootDevice(device, event.target.value)}><option value="" disabled>重启设备…</option>{rebootTargets.map(item => <option key={item.id} value={item.id}>重启至 {item.label}</option>)}</select></label>;
}
function Overview() {
  const ctx = usePrototype();
  const {
    device,
    navigate,
    refresh,
    openDialog
  } = ctx;
  if (!device) return <><PageHeading title="设备总览" description="先刷新设备，再选择需要操作的设备。" /><Panel title="连接你的 Android 设备" icon={IconDeviceMobile}><Empty title="尚未选择设备" detail="顶部列出已发现设备，点击标签后查看详情。普通刷新不会替你选择设备。"><Button tone="primary" icon={IconRefresh} onClick={refresh}>刷新设备</Button></Empty></Panel></>;
  const adb = device.mode === 'ADB',
    online = device.state === 'online';
  const unavailable = online ? '当前模式不支持' : '设备当前不可用';
  const rows = [['品牌', adb ? device.brand : '未获取'], ['设备型号', device.name], ['Android 版本', adb && online ? '16 (API 36)' : unavailable], ['SoC / 平台', adb && online ? 'SM8850' : unavailable], ['CPU 架构', adb && online ? 'arm64-v8a' : unavailable], ['分辨率', adb && online ? '1216 × 2688' : unavailable], ['屏幕密度', adb && online ? '520 dpi' : unavailable], ['存储类型', online ? 'UFS' : unavailable], ['当前槽位', device.mode === '9008' ? '当前模式不支持' : 'A（当前）'], ['Bootloader', device.mode === '9008' ? '未校验' : '已解锁'], ['内核版本', adb && online ? '6.12.23-android16-5-ga82fc641d6d2' : unavailable], ['安全补丁', adb && online ? '2026-08-01' : unavailable]];
  const infoRows = [...rows, ['序列号 / 端口', device.serial], ['设备代号', adb && online ? 'NX809J' : '未获取'], ['产品代号', adb && online ? 'NX809J' : '未获取'], ['系统版本', adb && online ? 'RedMagicOS 11.5.7MR1' : unavailable]];
  return <><section className="device-hero"><div><span className={`badge ${online ? 'success' : 'warning'}`}><IconCircleCheck size={14} />{states[device.state]} ({device.mode})</span><h1>{device.name} <span>{device.brand}</span></h1><p>{adb ? 'Android 16　 |　 API 36　 |　 USB ' + (online ? '已授权' : '未就绪') : device.mode === '9008' ? 'COM 串口已发现，仍需建立通信与硬件校验' : 'Bootloader 设备 · 请核对分区和槽位'}</p></div><div className="hero-actions"><small>序列号　 {device.serial}</small><div className="button-row"><RebootMenu /><Button tone="primary" icon={IconPlayerPlay} onClick={() => navigate(deviceWorkspace(device))}>{adb ? '打开 ADB 工作台' : device.mode === '9008' ? '打开 9008 工作台' : '打开 Fastboot 工作台'}</Button></div></div></section>{!online && <Notice tone="warning">{reasons[device.state]}</Notice>}<Resources /><div className="overview-columns device-information"><Panel title="设备信息" icon={IconBox}><div className="device-info-columns"><InfoRows rows={infoRows.slice(0,8)} /><InfoRows rows={infoRows.slice(8)} /></div><Button className="panel-bottom" onClick={() => openDialog({
          title: `完整设备信息 · ${device.name}`,
          body: <><InfoRows rows={[...rows, ['系统版本', adb && online ? 'RedMagicOS 11.5.7MR1' : unavailable], ['构建编号', adb && online ? 'DEMO.20260901.01' : unavailable], ['运行时间', adb && online ? '2 小时 36 分钟' : unavailable], ['电池健康状态', adb && online ? '良好（模拟）' : unavailable], ['主板信息', '读取失败'], ['受限系统信息', '无权限'], ['核心频率 C0 / C1', adb && online ? '787 / 787 MHz' : unavailable], ['核心频率 C2 / C3', adb && online ? '2745 / 1785 MHz' : unavailable], ['核心频率 C4 / C5', adb && online ? '998 / 787 MHz' : unavailable], ['核心频率 C6 / C7', adb && online ? '883 / 883 MHz' : unavailable]]} /><Notice>数据均为演示；真实开发时按当前模式和读取权限展示。</Notice></>
        })}>查看全部信息 <IconChevronRight size={16} /></Button></Panel></div></>;
}
export function PageHeading({
  title,
  description,
  children
}) {
  const {
    device
  } = usePrototype();
  return <header className="page-heading"><div><small>AndroidDrviceHelper / {device ? `${device.name} · ${device.mode}` : '未选择设备'}</small><h1>{title}</h1><p>{description}</p></div>{children}</header>;
}
export function Prototype() {
  const [devices, setDevices] = useState(initialDevices.map(d => ({
    ...d
  })));
  const [selected, setSelected] = useState('nx');
  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const [page, setPage] = useState('device');
  const [collapsed, setCollapsed] = useState(false);
  const [dialog, setDialog] = useState(null);
  const [message, setMessage] = useState('');
  const [drafts, setDrafts] = useState({});
  const [modules, setModules] = useState({
    nx: initialModules.map(m => ({
      ...m
    })),
    test: []
  });
  const [mirrors, setMirrors] = useState({});
  const [tasks, setTasks] = useState([{
    id: 'initial-ok',
    title: '设备信息读取完成',
    deviceId: 'nx',
    deviceName: 'NX809J · DEMO-NX809J',
    status: 'success',
    progress: 100,
    time: '14:32:06',
    details: '已读取设备基本信息（模拟）',
    logs: ['模拟读取设备信息完成']
  }, {
    id: 'initial-com',
    title: '9008 通信未建立',
    deviceId: 'com',
    deviceName: '9008 · COM3',
    status: 'failed',
    progress: 100,
    time: '14:27:41',
    details: '已枚举 COM3，但尚未建立 9008 通信',
    logs: ['Windows 已枚举 COM3', '通信未建立；未授予任何读写权限']
  }]);
  const callbacks = useRef(new Map());
  const seq = useRef(0);
  const devicesRef = useRef(devices);
  devicesRef.current = devices;
  const toastTimer = useRef();
  const device = devices.find(d => d.id === selected) || null;
  function toast(text) {
    setMessage(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setMessage(''), 3800);
  }
  useEffect(() => () => clearTimeout(toastTimer.current), []);
  useEffect(() => {
    const id = setInterval(() => setTasks(prev => advanceTasks(prev, devicesRef.current)), 500);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    for (const t of tasks) {
      if (t.status === 'running' || !callbacks.current.has(t.id)) continue;
      const cb = callbacks.current.get(t.id);
      callbacks.current.delete(t.id);
      if (t.status === 'success') cb?.();
    }
  }, [tasks]);
  function runTask(title, target, details = '', options = {}) {
    const id = `task-${++seq.current}`;
    if (options.onComplete) callbacks.current.set(id, options.onComplete);
    setTasks(prev => [{
      ...makeTask(id, title, target, details, options.failed),
      mode: target?.mode,
      requiresDevice: Boolean(target) && !title.startsWith('停止')
    }, ...prev]);
    setCollapsed(false);
    toast('已开始模拟任务，进度显示在右侧');
    return id;
  }
  function navigate(next) {
    setPage(next);
  }
  function refresh() {
    if (tasks.some(t => t.title === '刷新设备' && t.status === 'running')) return;
    runTask('刷新设备', null, '并行演示 ADB、Fastboot、9008 扫描；不会自动选择设备');
  }
  function selectDevice(target) {
    setSelected(target.id);
    selectedRef.current = target.id;
    navigate(deviceWorkspace(target));
  }
  function rebootDevice(target, targetId) {
    const destination = rebootTargets.find(item => item.id === targetId);
    if (!destination || !target) return;
    const snapshot = {...target};
    confirmTask({
      title: `重启至 ${destination.label}`,
      details: `目标：${destination.label}；模拟重连同一台设备${destination.id === 'edl' ? '；正式功能仍需受支持机型与身份校验' : ''}`,
      mode: ['Fastboot', 'Fastbootd'].includes(snapshot.mode) ? 'Fastboot' : snapshot.mode,
      target: snapshot,
      risk: true,
      onComplete: () => {
        const updated = {...snapshot, mode: destination.mode, bootTarget: destination.label, state: destination.mode === '9008' ? 'communication' : 'online'};
        setDevices(current => current.map(d => d.id === snapshot.id ? updated : d));
        setMirrors(current => ({...current, [snapshot.id]: false}));
        setDrafts(current => ({...current, [`flash-9008-${snapshot.id}`]: undefined}));
        if (selectedRef.current === snapshot.id) navigate(deviceWorkspace(updated));
      }
    });
  }
  function diagnose(target) {
    setDialog({
      title: `连接诊断 · ${target?.name || '未选择设备'}`,
      body: <><InfoRows rows={[['目标设备', target?.serial || '无'], ['当前模式', target?.mode || '未知'], ['Windows 接口', target ? '已枚举（模拟）' : '未发现'], ['连接结果', target ? states[target.state] : '请先连接设备']]} /><Notice tone={target?.state === 'online' ? 'info' : 'warning'}>{target?.state === 'online' ? '当前设备可以使用对应模式下的功能。' : reasons[target?.state] || '连接 USB 后点击刷新，再选择设备。'}</Notice><p>Fastboot 和 ADB 使用不同接口。COM 端口被系统识别也不代表已经建立 9008 通信。</p><Button icon={IconSettings} onClick={() => {
          setDialog(null);
          navigate('settings');
        }}>打开驱动与诊断</Button></>
    });
  }
  function confirmTask({
    title,
    details,
    mode,
    risk = false,
    failed = false,
    onComplete,
    target = device
  }) {
    const snapshot = target ? {
      ...target
    } : null;
    const reason = mode ? blockedReason(snapshot, mode) : '';
    if (reason) {
      toast(reason);
      return;
    }
    setDialog({
      title,
      body: <><InfoRows rows={[['目标设备', snapshot ? `${snapshot.name} · ${snapshot.serial}` : '本地电脑'], ['操作模式', snapshot?.mode || '离线工具'], ['操作内容', details]]} /><Notice tone={risk ? 'warning' : 'info'}>这是可点击原型，只演示流程，不执行真实命令。</Notice></>,
      risk,
      confirm: () => {
        const live = snapshot ? devicesRef.current.find(d => d.id === snapshot.id) : null;
        if (mode && (blockedReason(live, mode) || live.mode !== snapshot.mode)) {
          toast('原目标设备状态已变化，本次操作已阻止');
          return;
        }
        runTask(title, snapshot, details, {
          failed,
          onComplete
        });
      }
    });
  }
  function showTask(task) {
    setDialog({
      title: task.title,
      body: <><InfoRows rows={[['目标设备', task.deviceName], ['状态', task.status === 'running' ? '执行中' : task.status === 'success' ? '完成' : '失败'], ['时间', task.time]]} /><pre className="log-output">{task.logs.join('\n')}</pre><Button icon={IconCopy} onClick={async () => {
          try {
            await navigator.clipboard.writeText(`${task.title}\n${task.deviceName}\n${task.logs.join('\n')}`);
            toast('日志已复制');
          } catch {
            toast('复制不可用，请选择日志文字复制');
          }
        }}>复制日志</Button></>
    });
  }
  const ctx = {
    device,
    devices,
    setDevices,
    selected,
    setSelected,
    page,
    navigate,
    tasks,
    runTask,
    confirmTask,
    openDialog: setDialog,
    toast,
    refresh,
    diagnose,
    drafts,
    setDrafts,
    modules,
    setModules,
    mirrors,
    setMirrors,
    rebootDevice
  };
  function changeScenario(value) {
    if (value === 'none') {
      setSelected(null);
      return;
    }
    if (!device) {
      setSelected('nx');
      setDevices(prev => prev.map(d => d.id === 'nx' ? {
        ...d,
        state: value
      } : d));
      return;
    }
    setDevices(prev => prev.map(d => d.id === selected ? {
      ...d,
      state: value
    } : d));
  }
  const active = tasks.filter(t => t.status === 'running');
  const finished = tasks.filter(t => t.status !== 'running');
  return <Context.Provider value={ctx}><div className={`prototype-shell ${collapsed ? 'rail-collapsed' : ''}`}><aside className="sidebar"><a className="brand" href="#" onClick={e => {
          e.preventDefault();
          navigate('device');
        }}><img src="/assets/ls-logo.png" alt="LS" /><strong>AndroidDrviceHelper</strong><span>让 Android 更简单</span></a><nav aria-label="主菜单">{navigation.map(([id, label]) => {
            const Icon = icons[id];
            return <button key={id} className={`nav-item ${page === id ? 'selected' : ''}`} aria-current={page === id ? 'page' : undefined} onClick={() => navigate(id)}><Icon size={21} /><span>{label}</span></button>;
          })}</nav><div className="sidebar-bottom"><span>原型 R5 · 基于 {pkg.version}</span><small>仅支持 Windows 11 x64</small></div></aside><header className="topbar"><div className="device-tabs" role="tablist" aria-label="设备切换">{devices.map(d => <button key={d.id} role="tab" aria-selected={selected === d.id} onClick={() => selectDevice(d)} className={`device-tab ${selected === d.id ? 'selected' : ''}`}><IconDeviceMobile size={20} /><i className={d.state === 'online' ? 'online' : 'warning'} /><span>{d.name} · {d.mode === '9008' ? d.serial : d.mode}</span></button>)}</div><div className="preview-controls"><span>设计预览 · 模拟数据</span><select aria-label="演示设备状态" value={device?.state || 'none'} onChange={e => changeScenario(e.target.value)}><option value="none">未选择设备</option>{Object.entries(states).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div><Button className="topbar-refresh" icon={IconRefresh} disabled={tasks.some(t => t.title === '刷新设备' && t.status === 'running')} onClick={refresh}>刷新设备</Button></header><main className="workspace" key={page} id="workspace">{page === 'device' ? <Overview /> : page === 'adb' ? <AdbPage /> : page === 'fastboot' ? <FlashPage mode="Fastboot" /> : page === 'edl' ? <FlashPage mode="9008" /> : page === 'modules' ? <ModulesPage /> : page === 'payload' ? <PayloadPage /> : <SettingsPage />}</main><aside className="task-rail" aria-label="任务与结果"><div className="rail-heading">{!collapsed && <h2><IconListCheck size={19} />任务与结果</h2>}<button className="icon-button" aria-label={collapsed ? '展开任务栏' : '收起任务栏'} onClick={() => setCollapsed(p => !p)}>{collapsed ? <IconChevronLeft size={19} /> : <IconChevronsRight size={19} />}</button></div>{collapsed ? <button className="rail-count" aria-label={`查看 ${active.length} 个执行中任务`} onClick={() => setCollapsed(false)}><IconListCheck size={20} /><span>{active.length}</span></button> : <><section className="active-tasks"><h3>当前任务 <span>{active.length || ''}</span></h3>{!active.length ? <Empty title="暂无进行中的任务" detail="在左侧功能中选择操作开始" /> : active.map(t => <button key={t.id} className="task-running" onClick={() => showTask(t)}><strong>{t.title}</strong><small>{t.deviceName}</small><progress max="100" value={t.progress} /><span>{t.progress}% · 查看详情</span></button>)}</section><section className="recent-tasks"><header><h3>近期结果</h3><button className="text-button" disabled={!finished.length} onClick={() => setTasks(prev => prev.filter(t => t.status === 'running'))}>清空</button></header>{!finished.length ? <p className="muted">本次会话暂无结果</p> : finished.slice(0, 7).map(t => <button className="task-result" key={t.id} onClick={() => showTask(t)}>{t.status === 'success' ? <IconCircleCheck className="success-text" size={21} /> : <IconAlertTriangle className="warning-text" size={21} />}<div><strong>{t.title}</strong><small>{t.deviceName}</small><span>{t.details}</span></div><time>{t.time}</time></button>)}</section><Button className="all-tasks" onClick={() => setDialog({
            title: '全部任务与结果',
            body: <div className="all-task-list">{tasks.length ? tasks.map(t => <button key={t.id} onClick={() => showTask(t)}><strong>{t.title}</strong><span>{t.deviceName} · {t.status === 'running' ? '执行中' : t.status === 'success' ? '完成' : '失败'}</span><IconChevronRight size={16} /></button>) : <Empty title="暂无任务" />}</div>
          })}>查看全部记录 <IconChevronRight size={16} /></Button></>}</aside></div>{message && <div className="toast" role="status">{message}</div>}{dialog && <Dialog key={dialog.title} dialog={dialog} onClose={() => setDialog(current => current === dialog ? null : current)} />}</Context.Provider>;
}
