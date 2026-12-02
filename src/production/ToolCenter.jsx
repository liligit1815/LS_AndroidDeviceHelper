import React from 'react';
import {IconArrowUpRight,IconDeviceMobile,IconBolt,IconPuzzle,IconSettings} from '@tabler/icons-react';
import {useRuntime,useDraft} from './runtime.jsx';
import {MiuixCard,MiuixSearch} from './miuix.jsx';
import {Empty} from './components.jsx';
import {TOOL_CATALOG,searchTools} from '../lib/tool-catalog.mjs';
const icons={'设备管理':IconDeviceMobile,'刷写与恢复':IconBolt,'Root 与固件':IconPuzzle,'设置与诊断':IconSettings};
export function ToolCenter(){
  const {device,openTool}=useRuntime();
  const [form,setForm]=useDraft('tool-center',{query:'',group:'全部'});
  const groups=['全部',...new Set(TOOL_CATALOG.map(tool=>tool.group))],tools=searchTools(form.query,form.group);
  return <div className="tool-center"><header className="tool-center-heading"><div><span className="eyebrow">工作，从这里开始</span><h1>工具中心</h1><p>找到想做的事，操作前再核对设备。</p></div><span className="miuix-badge">{device?device.name:'可先浏览工具'}</span></header>
    <MiuixSearch autoFocus value={form.query} onChange={query=>setForm({query})} placeholder="搜索，例如：传文件、boot、无线连接"/>
    <div className="tool-filters" aria-label="工具分类">{groups.map(group=><button key={group} aria-pressed={form.group===group} className={form.group===group?'selected':''} onClick={()=>setForm({group})}>{group}</button>)}</div>
    <div className="tool-results-heading"><h2>{form.query?'搜索结果':form.group==='全部'?'全部工具':form.group}</h2><small>{tools.length} 项工具</small></div>
    <div className="tool-grid">{tools.map(tool=>{const Icon=icons[tool.group];return <button className="tool-card" key={tool.id} onClick={()=>openTool(tool)}><div className="tool-card-top"><span className="tool-card-icon"><Icon size={23}/></span><span className="miuix-badge">{tool.mode}</span></div><strong>{tool.name}</strong><p>{tool.description}</p><span className="tool-card-bottom">{tool.group}<IconArrowUpRight size={18}/></span></button>;})}</div>
    {!tools.length&&<MiuixCard><Empty title="没有找到相关工具" detail="试试分区名、功能名或设备模式，例如 boot、ADB、文件。"/></MiuixCard>}
  </div>;
}
