import React, {useId, useRef} from 'react';
import {IconChevronRight, IconSearch} from '@tabler/icons-react';

// React adaptation of Miuix Card, BasicComponent, SearchBar and TabRow patterns.
// Uses native semantics; this is not the Compose Multiplatform runtime.
export function MiuixCard({title, description, action, children, className=''}) {
  const id=useId();
  return <section className={`miuix-card ${className}`} aria-labelledby={title?id:undefined}>
    {(title||description||action)&&<header className="miuix-card-heading"><div>{title&&<h2 id={id}>{title}</h2>}{description&&<p>{description}</p>}</div>{action}</header>}
    {children}
  </section>;
}
export function MiuixPreference({icon:Icon,title,description,badge,children,onClick,disabled=false}) {
  const content=<>{Icon&&<span className="miuix-preference-icon"><Icon size={21}/></span>}<span className="miuix-preference-copy"><strong>{title}</strong>{description&&<small>{description}</small>}</span>{badge&&<span className="miuix-badge">{badge}</span>}{children}{onClick&&<IconChevronRight size={18} className="miuix-chevron"/>}</>;
  return onClick?<button type="button" className="miuix-preference" onClick={onClick} disabled={disabled}>{content}</button>:<div className="miuix-preference">{content}</div>;
}
export function MiuixSearch({value,onChange,placeholder='搜索功能、分区或操作',label='搜索功能',autoFocus=false}) {
  return <label className="miuix-search"><IconSearch size={20}/><input type="search" autoFocus={autoFocus} aria-label={label} placeholder={placeholder} value={value} onChange={e=>onChange(e.target.value)}/>{value&&<button type="button" aria-label="清空搜索" onClick={()=>onChange('')}>清空</button>}</label>;
}
export function MiuixSegmented({items,value,onChange,label='功能分类'}) {
  const ref=useRef(null);
  function move(event,index){
    let next=index;
    if(event.key==='ArrowRight')next=(index+1)%items.length;
    else if(event.key==='ArrowLeft')next=(index+items.length-1)%items.length;
    else if(event.key==='Home')next=0;
    else if(event.key==='End')next=items.length-1;
    else return;
    event.preventDefault();onChange(items[next][0]);ref.current.children[next]?.focus();
  }
  return <div className="miuix-segmented subtabs" role="tablist" aria-label={label} ref={ref}>{items.map(([key,name],index)=><button type="button" role="tab" key={key} aria-selected={key===value} tabIndex={key===value?0:-1} className={key===value?'selected':''} onClick={()=>onChange(key)} onKeyDown={event=>move(event,index)}>{name}</button>)}</div>;
}
