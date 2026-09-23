import React, {useState} from 'react';
import {IconFolder,IconFileText,IconArrowLeft,IconArrowUp,IconRefresh,IconUpload,IconDownload,IconSearch,IconPlus,IconTrash,IconApps,IconPlayerPlay} from '@tabler/icons-react';
import {usePrototype,useDraft,Panel,Button,Field,FileField,Tabs,Empty,Notice} from './Prototype.jsx';
import {blockedReason} from './model.mjs';
import {initialFiles,parentPath,uniqueFileName,appDraft} from './management-model.mjs';

function TransferDialog({target,path,rows,files,onImported}) {
  const {confirmTask}=usePrototype();
  const exporting=rows.length>0;
  const [source,setSource]=useState('');
  const [destination,setDestination]=useState('');
  const [collision,setCollision]=useState('rename');
  const [fail,setFail]=useState(false);
  const name=source.split(/[\\/]/).at(-1)||'';
  const exists=files.some(f=>f.path===`${path}/${name}`);
  return <><p>目标设备：{target.name} · {target.serial}</p><p>{exporting ? `从手机传出：${rows.map(r=>r.path).join('、')}` : `传入手机目录：${path}`}</p>
    {exporting ? <FileField label="电脑保存目录" folder value={destination} onChange={setDestination}/> : <FileField label="电脑文件" value={source} onChange={setSource} extensions="*"/>}
    <Field label="同名文件处理"><select value={collision} onChange={e=>setCollision(e.target.value)}><option value="rename">保留两份（自动重命名）</option><option value="replace">覆盖同名文件</option><option value="skip">跳过同名文件</option></select></Field>
    {exists && <Notice>目标目录中存在 {name}，将按所选方式处理。</Notice>}
    <label className="checkline"><input type="checkbox" checked={fail} onChange={e=>setFail(e.target.checked)}/>演示传输失败</label>
    <Button tone="primary" disabled={exporting?!destination:!name} onClick={()=>{
      const finalName=collision==='rename'?uniqueFileName(name,files.filter(f=>parentPath(f.path)===path).map(f=>f.name)):name;
      confirmTask({target,mode:'ADB',title:exporting?'传出到电脑':'传入手机',risk:collision==='replace',failed:fail,
        details:exporting?`${rows.map(r=>r.path).join('、')} → ${destination}；同名处理：${collision}；模拟输出，不生成文件`:`${source} → ${path}/${finalName}；${exists&&collision==='skip'?'跳过同名文件':'同名处理：'+collision}`,
        onComplete:()=>!exporting&&!(exists&&collision==='skip')&&onImported({path:`${path}/${finalName}`,name:finalName,type:'file',size:'模拟文件',modified:'刚刚'})});
    }}>检查并{exporting?'传出':'传入'}</Button><p>仅演示传输流程，不读取、上传或写入实际文件。</p></>;
}

function NewFolderDialog({path,target,files,onCreated}) {
  const {confirmTask}=usePrototype(); const [name,setName]=useState('新建文件夹');
  const invalid=!name.trim()||/[\\/:*?"<>|]/.test(name)||['.','..'].includes(name)||files.some(f=>f.path===`${path}/${name}`);
  return <><Field label="文件夹名称"><input value={name} onChange={e=>setName(e.target.value)}/></Field><p>{path} · {target.serial}</p>{invalid&&<small>名称无效或已经存在，请换一个名称。</small>}<Button tone="primary" disabled={invalid} onClick={()=>confirmTask({title:'新建文件夹',target,mode:'ADB',details:`${path}/${name}`,onComplete:()=>onCreated({path:`${path}/${name}`,name,type:'folder',size:'—',modified:'刚刚'})})}>创建文件夹</Button></>;
}

export function FileManager() {
  const {device,tasks,runTask,confirmTask,openDialog,toast}=usePrototype();
  const [form,setForm]=useDraft(`files-${device?.id||'none'}`,{path:'/sdcard',address:'/sdcard',history:[],files:initialFiles,selected:[],query:'',sort:'name',status:'ready',fail:false});
  const reason=blockedReason(device,'ADB'); const busy=tasks.some(t=>t.deviceId===device?.id&&t.status==='running');
  const disabled=!!reason||busy;
  const rows=form.files.filter(f=>parentPath(f.path)===form.path&&f.name.toLowerCase().includes(form.query.toLowerCase())).sort((a,b)=>(a.type===b.type?0:a.type==='folder'?-1:1)||(form.sort==='name'?a.name.localeCompare(b.name):b.modified.localeCompare(a.modified)));
  const selected=form.files.filter(f=>form.selected.includes(f.path));
  function go(path,back=false) {
    if(disabled)return;
    const normalized=path.replace(/\/+$/,'')||'/';
    if(normalized!=='/sdcard'&&!form.files.some(f=>f.path===normalized&&f.type==='folder')){toast('演示目录不存在，可从左侧选择设备目录');return;}
    setForm({path:normalized,address:normalized,history:back?form.history.slice(0,-1):[...form.history,form.path],selected:[],query:'',status:normalized.startsWith('/sdcard/Android')?'denied':'ready'});
  }
  function added(item) {setForm(current=>({files:[...current.files.filter(f=>f.path!==item.path),item],status:'ready'}));}
  function refresh(){setForm({status:'loading'});runTask('读取设备目录',device,form.path,{failed:form.fail,onComplete:()=>setForm({status:form.path.startsWith('/sdcard/Android')?'denied':'ready'})});}
  // Failed tasks must not leave the explorer permanently loading.
  const readFailed=form.status==='loading'&&!busy&&tasks.some(t=>t.deviceId===device?.id&&t.title==='读取设备目录'&&t.status==='failed');
  const state=readFailed?'error':form.status;
  const canBrowse=!reason&&state==='ready';
  return <section className="manager-surface" aria-label="设备文件管理">
    <div className="manager-toolbar"><Button icon={IconArrowLeft} aria-label="后退目录" disabled={disabled||!form.history.length} onClick={()=>go(form.history.at(-1),true)}/><Button icon={IconArrowUp} aria-label="上一级目录" disabled={disabled||form.path==='/sdcard'} onClick={()=>go(parentPath(form.path))}/><Button icon={IconRefresh} disabled={disabled} onClick={refresh}>刷新目录</Button><span className="toolbar-divider"/><Button icon={IconUpload} tone="primary" disabled={disabled||!canBrowse} onClick={()=>openDialog({title:'传入手机',body:<TransferDialog target={{...device}} path={form.path} rows={[]} files={form.files} onImported={added}/>})}>传入手机</Button><Button icon={IconDownload} disabled={disabled||!canBrowse||!selected.length} onClick={()=>openDialog({title:'传出到电脑',body:<TransferDialog target={{...device}} path={form.path} rows={selected.map(f=>({...f}))} files={form.files}/>})}>传出到电脑</Button><Button icon={IconPlus} disabled={disabled||!canBrowse} onClick={()=>openDialog({title:'新建文件夹',body:<NewFolderDialog target={{...device}} path={form.path} files={form.files} onCreated={added}/>})}>新建文件夹</Button><Button icon={IconTrash} disabled={disabled||!canBrowse||!selected.length} onClick={()=>{const paths=[...form.selected];confirmTask({title:'删除设备文件',mode:'ADB',risk:true,details:`删除 ${paths.join('、')}；包含所选文件夹内容（模拟）`,onComplete:()=>setForm(current=>({files:current.files.filter(f=>!paths.some(p=>f.path===p||f.path.startsWith(p+'/'))),selected:[]}))});}}>删除</Button></div>
    <div className="explorer-address"><IconFolder size={19}/><form onSubmit={e=>{e.preventDefault();go(form.address);}}><input aria-label="设备目录路径" value={form.address} disabled={disabled} onChange={e=>setForm({address:e.target.value})}/><Button disabled={disabled}>转到</Button></form><div className="manager-search"><IconSearch size={17}/><input aria-label="搜索当前文件夹" placeholder="搜索当前文件夹" value={form.query} onChange={e=>setForm({query:e.target.value,selected:[]})}/></div></div>
    <div className="explorer-layout"><aside className="folder-tree" aria-label="设备目录"><small>设备存储</small>{['/sdcard',...initialFiles.filter(f=>f.type==='folder'&&parentPath(f.path)==='/sdcard').map(f=>f.path)].map(path=><button key={path} className={form.path===path?'selected':''} disabled={disabled} onClick={()=>go(path)}><IconFolder size={18}/>{path==='/sdcard'?'内部共享存储':path.split('/').at(-1)}</button>)}<small>75.75 / 453.93 GB<br/>模拟存储信息</small></aside>
    <div className="explorer-content">{reason?<Empty title="无法读取设备文件" detail={reason}/>:state!=='ready'?<Empty title={state==='loading'?'正在读取目录…':state==='denied'?'此目录需要额外权限':'目录读取失败'} detail={state==='denied'?'Android 受限目录暂不可访问；可返回内部共享存储。':'模拟设备目录；可以刷新重试。'}/>:rows.length?<div className="table-scroll"><table className="manager-table"><thead><tr><th><input aria-label="全选当前文件" type="checkbox" disabled={busy} checked={rows.every(f=>form.selected.includes(f.path))} onChange={e=>setForm({selected:e.target.checked?rows.map(f=>f.path):[]})}/></th><th><button className="text-button" onClick={()=>setForm({sort:'name'})}>名称</button></th><th>大小</th><th><button className="text-button" onClick={()=>setForm({sort:'date'})}>修改时间</button></th></tr></thead><tbody>{rows.map(f=><tr key={f.path} className={form.selected.includes(f.path)?'row-selected':''} onDoubleClick={()=>f.type==='folder'&&go(f.path)}><td><input type="checkbox" aria-label={`选择文件 ${f.name}`} disabled={busy} checked={form.selected.includes(f.path)} onChange={e=>setForm({selected:e.target.checked?[...form.selected,f.path]:form.selected.filter(p=>p!==f.path)})}/></td><td><button className="file-name" disabled={busy} onClick={()=>f.type==='folder'?go(f.path):setForm({selected:[f.path]})}>{f.type==='folder'?<IconFolder size={21}/>:<IconFileText size={21}/>}<span>{f.name}</span></button></td><td>{f.size}</td><td>{f.modified}</td></tr>)}</tbody></table></div>:<Empty title={form.query?'没有匹配的文件':'此文件夹为空'} detail={form.query?'试试其他名称。':'点击“传入手机”添加演示文件。'}/>}</div></div>
    <footer className="manager-status"><span>{canBrowse?`${rows.length} 个项目 · 已选择 ${selected.length} 个`:'目录未就绪'} · {device?.serial||'未选择设备'}</span><label><input type="checkbox" checked={form.fail} onChange={e=>setForm({fail:e.target.checked})}/>演示读取失败</label></footer>
  </section>;
}

export function SoftwareManager({children}) {
  const {device,tasks,runTask,confirmTask,openDialog}=usePrototype();
  const [form,setForm]=useDraft(`apps-${device?.id||'none'}`,appDraft);
  const reason=blockedReason(device,'ADB'); const busy=tasks.some(t=>t.deviceId===device?.id&&t.status==='running');
  const rows=form.apps.filter(a=>(form.filter==='all'||(form.filter==='system'?a.system:!a.system))&&`${a.name} ${a.id}`.toLowerCase().includes(form.query.toLowerCase()));
  const selected=form.apps.filter(a=>form.selected.includes(a.id));
  const failed=form.status==='loading'&&!busy&&tasks.some(t=>t.deviceId===device?.id&&t.title==='读取应用列表'&&t.status==='failed');
  const available=!reason&&!busy&&form.status==='ready';
  function action(kind){const ids=selected.map(a=>a.id); confirmTask({title:kind,mode:'ADB',risk:['卸载应用','停用应用','清除应用数据'].includes(kind),failed:form.fail,details:`用户 0；${selected.map(a=>`${a.name} (${a.id})`).join('、')}${kind==='清除应用数据'?'；将移除所选应用的本地数据与登录状态':''}${kind==='卸载应用'?'；卸载所选用户应用':''}`,onComplete:()=>setForm(current=>({apps:kind==='卸载应用'?current.apps.filter(a=>!ids.includes(a.id)):current.apps.map(a=>ids.includes(a.id)&&['启用应用','停用应用'].includes(kind)?{...a,enabled:kind==='启用应用'}:a),selected:kind==='卸载应用'?[]:current.selected}))});}
  return <><div className="manager-subnav"><Tabs value={form.tab} onChange={tab=>setForm({tab})} items={[['list','设备应用'],['install','安装 APK']]}/><small>应用管理 · 当前用户 0</small></div>{form.tab==='install'?children:<section className="manager-surface" aria-label="软件管理列表"><div className="manager-toolbar"><Button icon={IconRefresh} disabled={!!reason||busy} onClick={()=>{setForm({status:'loading',selected:[]});runTask('读取应用列表',device,'模拟读取用户 0 的应用',{failed:form.fail,onComplete:()=>setForm({status:'ready'})});}}>刷新列表</Button><div className="manager-search"><IconSearch size={17}/><input aria-label="搜索应用" placeholder="应用名称或包名" value={form.query} onChange={e=>setForm({query:e.target.value,selected:[]})}/></div><select aria-label="应用类型" value={form.filter} onChange={e=>setForm({filter:e.target.value,selected:[]})}><option value="user">用户应用</option><option value="system">系统应用</option><option value="all">全部应用</option></select></div>
    <div className="manager-toolbar secondary"><Button icon={IconPlayerPlay} disabled={!available||selected.length!==1||!selected[0]?.enabled} onClick={()=>action('启动应用')}>启动</Button><Button disabled={!available||!selected.length} onClick={()=>action('强行停止应用')}>强行停止</Button><Button disabled={!available||!selected.length||selected.some(a=>a.system)} onClick={()=>action('启用应用')}>启用</Button><Button disabled={!available||!selected.length||selected.some(a=>a.system)} onClick={()=>action('停用应用')}>停用</Button><Button disabled={!available||!selected.length||selected.some(a=>a.system)} onClick={()=>action('清除应用数据')}>清除数据</Button><Button icon={IconTrash} disabled={!available||!selected.length||selected.some(a=>a.system)} onClick={()=>action('卸载应用')}>卸载</Button></div>
    {form.filter!=='user'&&<small className="manager-hint">系统应用可查看详情与运行控制；本原型不开放系统应用卸载、停用或清除数据。</small>}
    {reason?<Empty title="无法读取设备应用" detail={reason}/>:form.status!=='ready'?<Empty title={failed?'应用读取失败':'正在读取应用…'} detail="可点击刷新列表重试。"/>:rows.length?<div className="table-scroll"><table className="manager-table apps-table"><thead><tr><th><input aria-label="全选当前应用" type="checkbox" disabled={busy} checked={rows.every(a=>form.selected.includes(a.id))} onChange={e=>setForm({selected:e.target.checked?rows.map(a=>a.id):[]})}/></th><th>应用 / 包名</th><th>版本 / 大小</th><th>状态</th></tr></thead><tbody>{rows.map(a=><tr key={a.id} className={form.selected.includes(a.id)?'row-selected':''}><td><input aria-label={`选择应用 ${a.name}`} type="checkbox" disabled={busy} checked={form.selected.includes(a.id)} onChange={e=>setForm({selected:e.target.checked?[...form.selected,a.id]:form.selected.filter(id=>id!==a.id)})}/></td><td><button className="app-name" onClick={()=>openDialog({title:a.name,body:<><p>目标设备：{device.name} · {device.serial}</p><p>包名：{a.id}<br/>版本：{a.version}<br/>大小：{a.size}<br/>类型：{a.system?'系统应用':'用户应用'}<br/>状态：{a.enabled?'已启用':'已停用'}<br/>用户：0</p><Notice>应用详情为模拟数据；不读取真实应用隐私内容。</Notice></>})}><span className="app-icon"><IconApps size={23}/></span><span><strong>{a.name}</strong><small>{a.id}</small></span></button></td><td>{a.version}<small>{a.size}</small></td><td><span className={`badge ${a.enabled?'success':'neutral'}`}>{a.enabled?'已启用':'已停用'}</span></td></tr>)}</tbody></table></div>:<Empty title="没有匹配的应用" detail="调整搜索或筛选，或进入“安装 APK”添加演示应用。"/>}
    <footer className="manager-status"><span>{reason?'设备未就绪':`${rows.length} 个应用 · 已选择 ${selected.length} 个`} · {device?.serial||'未选择设备'}</span><label><input type="checkbox" checked={form.fail} onChange={e=>setForm({fail:e.target.checked})}/>演示执行失败</label></footer></section>}</>;
}
