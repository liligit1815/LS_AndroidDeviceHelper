import React, { useEffect, useState } from 'react';
import { IconTerminal2, IconUpload, IconDownload, IconFolder, IconDeviceDesktop, IconPlayerPlay, IconPlayerStop, IconRefresh, IconSearch, IconTrash, IconPower, IconHome, IconArrowLeft, IconVolume, IconVolumeOff, IconCamera, IconRotate, IconMaximize, IconWifi, IconDatabase, IconShieldCheck, IconBox, IconSettings, IconStethoscope, IconExternalLink, IconCheck, IconPlus, IconClipboard, IconFileText } from '@tabler/icons-react';
import { usePrototype, useDraft, PageHeading, Panel, Button, Notice, Field, FileField, Tabs, Empty } from './Prototype.jsx';
import { blockedReason, partitions, initialModules } from './model.mjs';
import { FileManager, SoftwareManager } from './management.jsx';
import { appDraft } from './management-model.mjs';
function Checks({
  items,
  value,
  onChange
}) {
  return <div className="check-grid">{items.map(([key, label]) => <label className="checkline" key={key}><input type="checkbox" checked={!!value[key]} onChange={e => onChange({
        [key]: e.target.checked
      })} />{label}</label>)}</div>;
}
function TargetNotice({
  mode
}) {
  const {
    device
  } = usePrototype();
  const reason = blockedReason(device, mode);
  return reason ? <Notice tone="warning">{reason}</Notice> : <div className="target-line"><IconShieldCheck size={17} /> 操作目标：<strong>{device.name} · {device.serial}</strong><span>{device.mode}</span></div>;
}
function DataTable({
  rows,
  selected,
  onSelect,
  disabled = false
}) {
  return <div className="table-scroll"><table><thead><tr><th><input aria-label="全选分区" type="checkbox" disabled={disabled || !rows.length} checked={rows.length > 0 && rows.every(p => selected.includes(p.name))} onChange={e => onSelect(e.target.checked ? rows.map(p => p.name) : [])} /></th><th>分区名称</th><th>大小</th><th>状态</th></tr></thead><tbody>{rows.map(p => <tr key={p.name}><td><input aria-label={`选择 ${p.name}`} type="checkbox" disabled={disabled} checked={selected.includes(p.name)} onChange={e => onSelect(e.target.checked ? [...selected, p.name] : selected.filter(n => n !== p.name))} /></td><td className="mono">{p.name}</td><td>{p.size}</td><td><span className="badge neutral">可选择 · 模拟</span></td></tr>)}</tbody></table></div>;
}
export function AdbPage() {
  const ctx = usePrototype();
  const {
    device,
    confirmTask,
    runTask,
    mirrors,
    setMirrors,
    toast,
    setDevices
  } = ctx;
  const [form, setForm] = useDraft(`adb-${device?.id || 'none'}`, {
    tab: 'files',
    apk: '',
    replace: true,
    downgrade: false,
    grant: true,
    launch: false,
    user: '0',
    host: '',
    port: '',
    pair: '',
    method: 'pair',
    resolution: '1920',
    fps: '120',
    bitrate: '16',
    audio: true,
    clipboard: true,
    awake: true,
    top: false,
    fullscreen: false,
    rotation: '跟随设备',
    fail: false
  });
  const blocked = blockedReason(device, 'ADB');
  const busy = ctx.tasks.some(t => t.deviceId === device?.id && t.status === 'running');
  const mirror = mirrors[device?.id];
  const tab = ['files', 'software', 'wireless', 'mirror'].includes(form.tab) ? form.tab : form.tab === 'install' ? 'software' : 'files';
  const [, setAppForm] = useDraft(`apps-${device?.id || 'none'}`, appDraft);
  function startMirror() {
    const id = device.id;
    confirmTask({
      title: '启动投屏',
      details: `${form.resolution} / ${form.fps} FPS / ${form.bitrate} Mbps；独立投屏窗口`,
      mode: 'ADB',
      failed: form.fail,
      onComplete: () => setMirrors(prev => ({
        ...prev,
        [id]: true
      }))
    });
  }
  return <><Tabs value={tab} onChange={tab => setForm({
      tab
    })} items={[['files', '文件管理'], ['software', '软件管理'], ['wireless', '无线连接'], ['mirror', '投屏控制']]} />
 {tab === 'software' && <SoftwareManager><Panel title="安装应用" icon={IconUpload}><FileField label="APK 文件" value={form.apk} onChange={apk => setForm({
        apk
      })} extensions=".apk" />{form.apk && <div className="file-summary"><IconBox size={30} /><div><strong>{form.apk.split(/[\\/]/).at(-1)}</strong><p>示例应用 · com.example.demo · 版本 2.0 · SDK 26+</p><small>原型元数据，不代表所选文件的真实内容</small></div></div>}<Checks value={form} onChange={setForm} items={[['replace', '保留数据覆盖安装'], ['downgrade', '允许降级（需确认）'], ['grant', '授予运行时权限'], ['launch', '安装完成后启动']]} /><Field label="Android 用户空间"><select value={form.user} onChange={e => setForm({
          user: e.target.value
        })}><option value="0">主用户 · 0</option><option value="10">工作资料 · 10（演示）</option></select></Field><div className="form-footer"><Button tone="primary" icon={IconUpload} disabled={!!blocked || !form.apk.toLowerCase().endsWith('.apk') || busy} onClick={() => confirmTask({
          title: form.downgrade ? '确认降级安装' : '安装 APK',
          details: `${form.apk}；用户 ${form.user}；${form.replace ? '保留数据覆盖' : '普通安装'}${form.downgrade ? '；允许降级' : ''}${form.grant ? '；授予运行权限' : ''}${form.launch ? '；安装后启动' : ''}`,
          mode: 'ADB',
          risk: form.downgrade,
          failed: form.fail,
          onComplete: () => form.user === '0' ? setAppForm(current => ({apps:[...current.apps.filter(a=>a.id!=='com.example.demo'),{id:'com.example.demo',name:'示例应用',version:'2.0',size:'28 MB',system:false,enabled:true}],tab:'list',filter:'user',query:'',selected:[],status:'ready'})) : toast('已模拟安装到工作资料（用户 10）；当前应用列表展示主用户 0')
        })}>检查并安装</Button><FailureToggle value={form.fail} onChange={fail => setForm({
          fail
        })} /></div>{!form.apk && <small className="muted">请选择 APK 后继续。</small>}</Panel></SoftwareManager>}
 {tab === 'files' && <FileManager />}
 {tab === 'wireless' && <Panel title="无线调试连接" icon={IconWifi}><Tabs value={form.method} onChange={method => setForm({
        method
      })} items={[['pair', '配对码连接'], ['direct', 'IP 直接连接']]} /><div className="form-columns"><Field label="设备 IP"><input value={form.host} placeholder="192.168.1.108" onChange={e => setForm({
            host: e.target.value
          })} /></Field><Field label={form.method === 'pair' ? '配对端口' : '连接端口'}><input value={form.port} placeholder="例如 37123" onChange={e => setForm({
            port: e.target.value
          })} /></Field></div>{form.method === 'pair' && <Field label="六位配对码"><input value={form.pair} maxLength={6} placeholder="手机无线调试页面上的配对码" onChange={e => setForm({
          pair: e.target.value
        })} /></Field>}<Notice>手机和电脑需在同一局域网。配对端口和连接端口可能不同；完成配对后请使用连接端口。</Notice><div className="form-footer"><Button tone="primary" disabled={!/^(\d{1,3}\.){3}\d{1,3}$/.test(form.host) || form.host.split('.').some(v => Number(v) > 255) || !/^\d+$/.test(form.port) || Number(form.port) < 1 || Number(form.port) > 65535 || form.method === 'pair' && !/^\d{6}$/.test(form.pair)} onClick={() => {
          const endpoint = `${form.host}:${form.port}`;
          if (form.method === 'pair') {
            runTask('无线配对', null, endpoint, {
              failed: form.fail,
              onComplete: () => {
                setForm({
                  method: 'direct',
                  port: ''
                });
                toast('配对完成，请填写连接端口后连接');
              }
            });
          } else {
            runTask('无线连接', null, endpoint, {
              failed: form.fail,
              onComplete: () => {
                setDevices(prev => prev.some(d => d.serial === endpoint) ? prev : [...prev, {
                  ...prev[0],
                  id: `wifi-${endpoint}`,
                  name: '无线设备',
                  serial: endpoint,
                  mode: 'ADB',
                  state: 'online'
                }]);
                toast('已添加无线设备，请在顶部手动选择');
              }
            });
          }
        }}>{form.method === 'pair' ? '开始配对' : '连接设备'}</Button><FailureToggle value={form.fail} onChange={fail => setForm({
          fail
        })} /></div></Panel>}
 {tab === 'mirror' && <div className="two-column"><Panel title="投屏参数" icon={IconSettings}><div className="status-row"><span>运行状态</span><span className={`badge ${mirror ? 'success' : 'neutral'}`}>{mirror ? '运行中（模拟）' : '未启动'}</span></div><div className="button-row"><Button tone="primary" icon={IconPlayerPlay} disabled={!!blocked || mirror || busy} onClick={startMirror}>启动投屏</Button><Button icon={IconPlayerStop} disabled={!mirror} onClick={() => {
            const target = {
              ...device
            };
            runTask('停止投屏', target, '结束当前设备的模拟会话', {
              onComplete: () => setMirrors(prev => ({
                ...prev,
                [target.id]: false
              }))
            });
          }}>停止</Button></div><div className="form-columns"><Field label="最大分辨率"><select value={form.resolution} onChange={e => setForm({
              resolution: e.target.value
            })}><option value="1920">1920</option><option value="原生">设备原生</option><option value="1280">1280</option></select></Field><Field label="帧率"><select value={form.fps} onChange={e => setForm({
              fps: e.target.value
            })}><option>120</option><option>60</option><option>30</option></select></Field></div><Field label={`视频码率 · ${form.bitrate} Mbps`}><input type="range" min="4" max="32" step="4" value={form.bitrate} onChange={e => setForm({
            bitrate: e.target.value
          })} /></Field><Checks value={form} onChange={setForm} items={[['audio', '音频转发'], ['clipboard', '剪贴板同步'], ['awake', '屏幕常亮'], ['top', '窗口置顶'], ['fullscreen', '全屏启动']]} /><Field label="画面方向"><select value={form.rotation} onChange={e => setForm({
            rotation: e.target.value
          })}>{['跟随设备', '竖屏', '横屏', '反向横屏'].map(v => <option key={v}>{v}</option>)}</select></Field><small className="muted">启动参数在下次启动时生效。</small><FailureToggle value={form.fail} onChange={fail => setForm({
          fail
        })} /></Panel><Panel title="会话控制" icon={IconDeviceDesktop}><Empty title={mirror ? '独立投屏窗口运行中（模拟）' : '启动后使用下方控制'} detail="此处为控制面板。真实画面在独立 scrcpy 窗口中显示。" />{[['返回', IconArrowLeft], ['主页', IconHome], ['多任务', IconBox], ['电源', IconPower], ['截图', IconCamera], ['旋转', IconRotate], ['音量 +', IconVolume], ['音量 −', IconVolume], ['静音', IconVolumeOff], ['全屏', IconMaximize]].map(([label, Icon]) => <Button key={label} className="control-key" icon={Icon} disabled={!mirror || !!blocked} onClick={() => runTask(`投屏控制：${label}`, {
          ...device
        }, '仅向本次选择的模拟投屏会话发送操作')}>{label}</Button>)}</Panel></div>}
 {blocked && tab !== 'wireless' && <small className="muted">{blocked}</small>}
 </>;
}
function FailureToggle({
  value,
  onChange
}) {
  return <label className="checkline simulation"><input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} />演示执行失败</label>;
}
function ModuleInstall({
  target
}) {
  const [file, setFile] = useState('');
  const {
    confirmTask,
    setModules
  } = usePrototype();
  return <><p>目标：{target.name} · {target.serial}</p><FileField label="模块 ZIP 文件" value={file} onChange={setFile} extensions=".zip" /><Button tone="primary" disabled={!file.toLowerCase().endsWith('.zip')} onClick={() => confirmTask({
      title: '安装模块',
      details: file,
      mode: 'ADB',
      target,
      risk: true,
      onComplete: () => setModules(prev => ({
        ...prev,
        [target.id]: [...(prev[target.id] || []).filter(m => m.id !== 'demo_installed'), {
          id: 'demo_installed',
          name: '新安装的演示模块',
          description: file,
          version: '1.0',
          author: 'Demo',
          enabled: true,
          web: false
        }]
      }))
    })}>检查并安装模块</Button></>;
}
export function FlashPage({ mode }) {
  const {
    device,
    confirmTask,
    tasks,
    runTask,
    toast
  } = usePrototype();
  const [form, setForm] = useDraft(`flash-${mode}-${device?.id || 'none'}`, {
    operation: 'image',
    image: '',
    partition: 'boot',
    slot: 'a',
    custom: false,
    path: '',
    loaded: false,
    selected: [],
    verified: false,
    fail: false
  });
  const blocked = blockedReason(device, mode);
  const busy = tasks.some(t => t.deviceId === device?.id && t.status === 'running');
  const edl = mode === '9008';
  const edlReason = edl && !form.verified ? '9008 硬件尚未完成校验。' : null;
  const ready = !blocked && !busy && (!edl || form.verified);
  return <>{edl && <Panel title="硬件校验" icon={IconShieldCheck}><Notice tone="warning">当前正式版本仍需匹配的硬件规则。原型中的通过状态仅用于演示后续流程。</Notice>{blocked && <small className="muted">{blocked}</small>}<div className="button-row"><Button disabled={!!blocked || busy} onClick={() => runTask('9008 硬件校验', device, '模拟检查机型、Programmer 与硬件标识', {
          failed: form.fail,
          onComplete: () => setForm({
            verified: true
          })
        })}>演示硬件校验</Button><span className={`badge ${form.verified ? 'success' : 'warning'}`}>{form.verified ? '模拟校验通过' : '未校验'}</span></div><FailureToggle value={form.fail} onChange={fail => setForm({
        fail
      })} /></Panel>}<Tabs value={form.operation} onChange={operation => setForm({
      operation
    })} items={edl ? [['image', '分区刷写'], ['backup', '分区备份'], ['build', '整包刷写']] : [['image', '镜像刷写']]} />
 {form.operation === 'image' && <Panel title="刷入分区镜像" icon={IconUpload}><div className="form-columns"><Field label="目标分区">{form.custom ? <input value={form.partition} onChange={e => setForm({
            partition: e.target.value
          })} placeholder="例如 boot" /> : <select value={form.partition} onChange={e => setForm({
            partition: e.target.value
          })}>{['boot', 'init_boot', 'vendor_boot', 'vbmeta', 'recovery'].map(p => <option key={p}>{p}</option>)}</select>}</Field><Field label="目标槽位"><select value={form.slot} onChange={e => setForm({
            slot: e.target.value
          })}><option value="a">A 槽位</option><option value="b">B 槽位</option><option value="both">双槽位 · A 后 B</option></select></Field></div><label className="checkline"><input type="checkbox" checked={form.custom} onChange={e => setForm({
          custom: e.target.checked,
          partition: 'boot'
        })} />手动输入分区名称（高级）</label><FileField label="镜像文件" value={form.image} onChange={image => setForm({
        image
      })} /><Notice tone="warning">刷写将覆盖目标分区。设备、分区、槽位和镜像容量需在执行前校验。</Notice><Button tone="primary" icon={IconShieldCheck} disabled={!ready || !form.image.toLowerCase().endsWith('.img') || !/^[a-zA-Z0-9_-]+$/.test(form.partition)} onClick={() => confirmTask({
        title: '确认分区刷写',
        details: `文件：${form.image}；分区：${form.partition}；槽位：${form.slot === 'both' ? 'A + B' : form.slot.toUpperCase()}；模拟镜像 64 MB / 分区 96 MB`,
        mode: mode,
        risk: true,
        failed: form.fail
      })}>检查并刷写</Button>{(blocked || edlReason) && <small className="muted">{blocked || edlReason}</small>}<FailureToggle value={form.fail} onChange={fail => setForm({
        fail
      })} /></Panel>}
 {form.operation === 'backup' && <Panel title="分区备份" icon={IconDownload}><FileField label="备份保存目录" folder value={form.path} onChange={path => setForm({
        path
      })} /><Button icon={IconRefresh} disabled={!ready} onClick={() => runTask('读取分区表', device, '模拟读取 6 个分区', {
        failed: form.fail,
        onComplete: () => setForm({
          loaded: true
        })
      })}>读取分区表</Button>{form.loaded ? <DataTable rows={partitions} selected={form.selected} onSelect={selected => setForm({
        selected
      })} disabled={busy} /> : <Empty title="尚未读取分区表" detail="通过硬件校验后读取分区表，再选择备份范围。" />}<div className="form-footer"><Button tone="primary" disabled={!ready || !form.path || !form.selected.length} onClick={() => confirmTask({
          title: '确认分区备份',
          details: `分区：${form.selected.join('、')}；保存到 ${form.path}`,
          mode: '9008',
          onComplete: () => toast('模拟备份完成；未生成真实文件')
        })}>备份所选 {form.selected.length || ''} 个分区</Button><Button disabled={!form.loaded || busy} onClick={() => setForm({
          selected: partitions.map(p => p.name)
        })}>选择全部分区</Button></div></Panel>}
 {form.operation === 'build' && <Panel title="整包刷写" icon={IconDatabase}><FileField label="整包目录" folder value={form.path} onChange={path => setForm({
        path
      })} /><Notice tone="warning">需匹配的机型信息、rawprogram / patch、镜像及校验清单。当前页面仅演示预检和确认。</Notice><Button tone="primary" disabled={!ready || !form.path} onClick={() => confirmTask({
        title: '确认整包刷写',
        details: `整包：${form.path}；模拟清单校验通过；完成后保持当前模式`,
        mode: '9008',
        risk: true,
        failed: form.fail
      })}>检查整包并继续</Button></Panel>}</>;
}
export function ModulesPage() {
  const {
    device,
    modules,
    setModules,
    runTask,
    confirmTask,
    openDialog
  } = usePrototype();
  const [form, setForm] = useDraft(`modules-${device?.id || 'none'}`, {
    query: '',
    showDisabled: true,
    selected: [],
    status: 'initial',
    manager: 'KernelSU',
    file: '',
    fail: false
  });
  const reason = blockedReason(device, 'ADB');
  const data = modules[device?.id] || [];
  const rows = data.filter(m => (form.showDisabled || m.enabled) && `${m.name} ${m.id} ${m.author}`.toLowerCase().includes(form.query.toLowerCase()));
  const available = !reason && form.status === 'loaded' && form.manager === 'KernelSU';
  function read() {
    setForm({
      status: 'loading',
      selected: []
    });
    runTask('读取模块列表', device, form.manager === '无 Root' ? 'Root 权限检查失败' : form.manager === '不支持的管理器' ? '尚不支持此管理器' : 'Root 检查 → 管理器识别 → 模块列表', {
      failed: form.fail || form.manager !== 'KernelSU',
      onComplete: () => setForm(current => current.manager === form.manager ? {
        status: 'loaded'
      } : {})
    });
  }
  const {
    tasks
  } = usePrototype();
  useEffect(() => {
    if (form.status !== 'loading') return;
    const t = tasks.find(t => t.title === '读取模块列表' && t.deviceId === device?.id);
    if (t?.status === 'failed') setForm({
      status: 'error'
    });
  }, [tasks, device?.id, form.status]);
  function batch(action) {
    const id = device.id;
    const chosen = [...form.selected];
    confirmTask({
      title: `${action}模块`,
      details: chosen.join('、'),
      mode: 'ADB',
      risk: action === '删除',
      failed: form.fail,
      onComplete: () => {
        setModules(prev => ({
          ...prev,
          [id]: (prev[id] || []).flatMap(m => !chosen.includes(m.id) ? [m] : action === '删除' ? [] : [{
            ...m,
            enabled: action === '启用'
          }])
        }));
        setForm({
          selected: []
        });
      }
    });
  }
  return <><PageHeading title="模块管理" description="先检查权限与管理器，再对当前设备的模块进行操作。" /><TargetNotice mode="ADB" /><Panel title="模块列表" icon={IconBox} action={<span className="badge neutral">{form.manager}</span>}><div className="toolbar"><div className="search-input"><IconSearch size={18} /><input aria-label="搜索模块" value={form.query} placeholder="搜索名称、ID 或作者" onChange={e => setForm({
            query: e.target.value
          })} /></div><label className="checkline"><input type="checkbox" checked={form.showDisabled} onChange={e => setForm({
            showDisabled: e.target.checked
          })} />显示已禁用</label></div><div className="toolbar wrap"><Button icon={IconRefresh} disabled={!!reason || form.status === 'loading'} onClick={read}>{form.status === 'loading' ? '正在读取…' : '检查并读取'}</Button><Button icon={IconUpload} disabled={!available} onClick={() => openDialog({
          title: '选择模块包',
          body: <ModuleInstall target={{
            ...device
          }} />
        })}>安装模块</Button>{['启用', '停用', '删除'].map(action => <Button key={action} disabled={!available || !form.selected.length} onClick={() => batch(action)}>{action}</Button>)}</div>{form.status === 'initial' ? <Empty title="尚未读取模块" detail="点击检查并读取，先确认设备 Root 权限。" /> : form.status === 'loading' ? <Empty title="正在检查 Root 并读取模块…" /> : form.status === 'error' ? <Empty title="无法读取模块" detail={form.manager === '无 Root' ? '未获得 Root 权限' : form.manager === '不支持的管理器' ? '当前管理器尚未支持' : '模拟读取失败，可关闭失败演示后重试'} /> : !rows.length ? <Empty title={data.length ? '没有匹配的模块' : '设备暂无模块'} detail="调整搜索条件或安装模块。" /> : <div className="table-scroll"><table><thead><tr><th><input aria-label="全选模块" type="checkbox" checked={rows.every(m => form.selected.includes(m.id))} onChange={e => setForm({
                  selected: e.target.checked ? rows.map(m => m.id) : []
                })} /></th><th>模块信息</th><th>版本 / 作者</th><th>状态</th></tr></thead><tbody>{rows.map(m => <tr key={m.id}><td><input aria-label={`选择模块 ${m.name}`} type="checkbox" checked={form.selected.includes(m.id)} onChange={e => setForm({
                  selected: e.target.checked ? [...form.selected, m.id] : form.selected.filter(id => id !== m.id)
                })} /></td><td><strong>{m.name}</strong><small>{m.description}</small><small className="mono">{m.id}</small></td><td>{m.version}<small>{m.author}</small></td><td><span className={`badge ${m.enabled ? 'success' : 'neutral'}`}>{m.enabled ? '已启用' : '已停用'}</span>{m.web && <button className="text-button" onClick={() => openDialog({
                  title: `${m.name} · WebUI`,
                  body: <Notice>此处演示模块 WebUI 入口。真实开发时需单独确认受支持管理器及隔离方式。</Notice>
                })}>WebUI <IconExternalLink size={13} /></button>}</td></tr>)}</tbody></table></div>}<div className="table-footer"><span>共 {data.length} 个模块 · 已选择 {form.selected.length} 个</span><span>{data.filter(m => m.enabled).length} 个已启用</span></div><details className="simulation-settings"><summary>原型状态演示</summary><Field label="管理器 / 权限"><select value={form.manager} onChange={e => setForm({
            manager: e.target.value,
            status: 'initial'
          })}>{['KernelSU', '无 Root', '不支持的管理器'].map(v => <option key={v}>{v}</option>)}</select></Field><FailureToggle value={form.fail} onChange={fail => setForm({
          fail
        })} /><Button onClick={() => {
          setModules(prev => ({
            ...prev,
            [device?.id]: []
          }));
          setForm({
            status: 'loaded',
            selected: []
          });
        }}>演示空列表</Button><Button onClick={() => {
          setModules(prev => ({
            ...prev,
            [device?.id]: initialModules.map(m => ({
              ...m
            }))
          }));
          setForm({
            status: 'initial',
            selected: []
          });
        }}>恢复示例模块</Button></details></Panel></>;
}
export function PayloadPage() {
  const {
    runTask,
    tasks,
    confirmTask,
    toast
  } = usePrototype();
  const [form, setForm] = useDraft('payload', {
    kind: 'file',
    source: '',
    output: '',
    state: 'initial',
    selected: [],
    fail: false
  });
  const localRows = partitions.filter(p => p.name !== 'userdata').map(p => ({
    ...p,
    name: p.name.replace(/_a$/, '')
  }));
  const valid = form.kind === 'url' ? /^https?:\/\/\S+$/i.test(form.source) : !!form.source;
  useEffect(() => {
    if (form.state !== 'loading') return;
    const t = tasks.find(t => t.title === '读取 Payload 信息');
    if (t?.status === 'failed') setForm({
      state: 'error'
    });
  }, [tasks, form.state]);
  function sourceChange(source) {
    setForm({
      source,
      state: 'initial',
      selected: []
    });
  }
  return <><PageHeading title="Payload 解包" description="本地或在线读取分区信息，按需提取镜像。无需连接手机。" /><Panel title="来源与输出" icon={IconFolder}><Tabs value={form.kind} onChange={kind => setForm({
        kind,
        source: '',
        state: 'initial',
        selected: []
      })} items={[['file', '本地文件'], ['folder', '解压目录'], ['url', '在线来源']]} />{form.kind === 'url' ? <Field label="Payload / OTA 地址" hint="在线读取需要来源支持 HTTP Range。"><input value={form.source} placeholder="https://example.com/update.zip" onChange={e => sourceChange(e.target.value)} /></Field> : <FileField label="Payload 来源" value={form.source} onChange={sourceChange} folder={form.kind === 'folder'} extensions=".bin,.zip" />}<FileField label="输出目录" value={form.output} onChange={output => setForm({
        output
      })} folder /><div className="form-footer"><Button tone="primary" icon={IconSearch} disabled={!valid || form.state === 'loading'} onClick={() => {
          setForm({
            state: 'loading',
            selected: []
          });
          runTask('读取 Payload 信息', null, `来源：${form.source}`, {
            failed: form.fail,
            onComplete: () => setForm(current => current.source === form.source ? {
              state: 'loaded'
            } : {})
          });
        }}>{form.state === 'loading' ? '正在读取…' : '读取信息'}</Button><FailureToggle value={form.fail} onChange={fail => setForm({
          fail
        })} /></div></Panel><Panel title="分区信息" icon={IconDatabase}>{form.state === 'loaded' ? <DataTable rows={localRows} selected={form.selected} onSelect={selected => setForm({
        selected
      })} /> : <Empty title={form.state === 'loading' ? '正在读取分区信息…' : form.state === 'error' ? '无法读取 Payload' : '尚未读取 Payload'} detail={form.state === 'error' ? '模拟来源读取失败；请检查文件格式或在线来源的 HTTP Range 支持。' : '选择来源后点击读取信息。'} />}<div className="form-footer"><Button tone="primary" icon={IconDownload} disabled={form.state !== 'loaded' || !form.selected.length || !form.output} onClick={() => confirmTask({
          title: '提取分区镜像',
          target: null,
          details: `分区：${form.selected.join('、')}；输出：${form.output}；同名文件默认跳过`,
          failed: form.fail,
          onComplete: () => toast('模拟提取完成；未写入真实文件')
        })}>提取所选镜像</Button><span className="muted">已选择 {form.selected.length} 个分区 · 同名文件跳过</span></div></Panel></>;
}
export function SettingsPage() {
  const {
    device,
    diagnose,
    confirmTask,
    toast
  } = usePrototype();
  const [form, setForm] = useDraft('settings', {
    tab: 'drivers'
  });
  return <><PageHeading title="设置与诊断" description="检查工具与驱动环境，排查设备连接问题。" /><Tabs value={form.tab === 'tools' ? 'tools' : 'drivers'} onChange={tab => setForm({
      tab
    })} items={[['drivers', '驱动与连接'], ['tools', '工具环境']]} />{form.tab !== 'tools' ? <><Panel title="Windows 驱动" icon={IconSettings}><div className="driver-summary"><IconShieldCheck size={36} /><div><h3>OPLUS Driver 3.2.1</h3><p>ADB / Fastboot / Qualcomm 9008 传统 COM 驱动</p><small>与现有安装包使用同一驱动方案</small></div><span className="badge neutral">模拟状态</span></div><Notice>驱动安装与设备通信是两个步骤。安装后仍需要检查设备接口和通信结果。</Notice><Button tone="primary" icon={IconDownload} onClick={() => confirmTask({
          title: '安装 OPLUS 驱动',
          target: null,
          details: '演示管理员授权 → 驱动安装 → 安装结果；本原型不启动安装器'
        })}>演示驱动安装</Button></Panel><Panel title="USB 连接诊断" icon={IconStethoscope}><p>查看设备模式、Windows 接口及工具通信状态。</p><Button icon={IconStethoscope} onClick={() => diagnose(device)}>诊断当前设备</Button><Button icon={IconRefresh} onClick={() => toast('已刷新模拟 USB 接口信息')}>刷新 USB 状态</Button><div className="diagnostic-row"><span>COM3 · Qualcomm 9008</span><span className="badge warning">串口已枚举，通信未建立</span></div></Panel></> : <Panel title="内置工具" icon={IconTerminal2}><div className="table-scroll"><table><thead><tr><th>工具</th><th>用途</th><th>状态</th></tr></thead><tbody>{[['ADB', '设备调试、安装和传输'], ['Fastboot', 'Bootloader / Fastbootd 操作'], ['scrcpy', '独立窗口投屏'], ['QIL', '9008 通信与分区操作']].map(([name, use]) => <tr key={name}><td><strong>{name}</strong></td><td>{use}</td><td><span className="badge success">可用（模拟）</span></td></tr>)}</tbody></table></div><Button icon={IconRefresh} onClick={() => toast('内置工具模拟检查完成')}>检查工具环境</Button></Panel>}</>;
}
