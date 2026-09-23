import React,{useEffect,useRef,useState} from 'react';
import {IconX} from '@tabler/icons-react';
import {useRuntime} from './runtime.jsx';
export function Button({icon:Icon,children,tone='',className='',...props}){return <button className={`button ${tone} ${className}`} {...props}>{Icon&&<Icon size={18}/>} {children}</button>;}
export function Panel({title,children}){return <section className="panel"><header className="panel-heading"><h2>{title}</h2></header>{children}</section>;}
export function Notice({children}){return <div className="notice warning" role="status">{children}</div>;}
export function Field({label,children}){return <label className="field"><span>{label}</span>{children}</label>;}
export function Tabs({items,value,onChange}){return <div className="subtabs">{items.map(([key,label])=><button key={key} className={key===value?'selected':''} onClick={()=>onChange(key)}>{label}</button>)}</div>;}
export function Empty({title,detail}){return <div className="empty"><strong>{title}</strong><p>{detail}</p></div>;}
export const bytes=value=>Number.isFinite(value)?value>=1024**3?`${(value/1024**3).toFixed(2)} GB`:value>=1024**2?`${(value/1024**2).toFixed(1)} MB`:value>=1024?`${(value/1024).toFixed(1)} KB`:`${value} B`:'不可读取';
export function OperationDialog(){
  const {dialog,setDialog}=useRuntime();const [checked,setChecked]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');const ref=useRef(null);
  useEffect(()=>{if(!dialog)return;setChecked(false);setError('');const previous=document.activeElement;ref.current?.focus();return()=>previous?.focus();},[dialog]);
  if(!dialog)return null;
  const close=()=>{if(!busy)setDialog(null);};
  return <div className="overlay"><section className="dialog" role="dialog" aria-modal="true" aria-label={dialog.title} tabIndex={-1} ref={ref} onKeyDown={e=>{if(e.key==='Escape')close();if(e.key==='Tab'){const nodes=[...ref.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),[tabindex="0"]')];if(!nodes.length){e.preventDefault();return;}const first=nodes[0],last=nodes.at(-1);if(e.shiftKey&&(document.activeElement===first||document.activeElement===ref.current)){e.preventDefault();last.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}}}}><header><h2>{dialog.title}</h2><button className="icon-button" aria-label="关闭弹窗" disabled={busy} onClick={close}><IconX size={20}/></button></header><div className="dialog-content">{dialog.target&&<p>目标设备：{dialog.target.name} · {dialog.target.serial} · {dialog.target.mode.toUpperCase()}</p>}<p style={{whiteSpace:'pre-wrap'}}>{dialog.details}</p>{dialog.body}{dialog.risk&&<label className="checkline"><input type="checkbox" checked={checked} disabled={busy} onChange={e=>setChecked(e.target.checked)}/>我已核对目标和操作内容</label>}{error&&<Notice>{error}</Notice>}</div><footer><Button disabled={busy} onClick={close}>{dialog.execute?'取消':'关闭'}</Button>{dialog.execute&&<Button tone={dialog.risk?'danger':'primary'} disabled={busy||dialog.risk&&!checked} onClick={async()=>{setBusy(true);try{await dialog.execute();setDialog(current=>current===dialog?null:current);}catch(e){setError(e.message);}finally{setBusy(false);}}}>{busy?'正在执行…':'确认执行'}</Button>}</footer></section></div>;
}
