import React from 'react';
import {IconMinus,IconSquare,IconX} from '@tabler/icons-react';
import {useRuntime} from './runtime.jsx';
export function WindowControls(){const {api,setError}=useRuntime();return api?<div className="window-controls">{[['minimize','最小化',IconMinus],['toggle-maximize','最大化或还原',IconSquare],['close','隐藏到系统托盘',IconX]].map(([action,label,Icon])=><button key={action} className="icon-button" aria-label={label} title={label} onClick={()=>api.system.windowControl(action).catch(e=>setError(e.message))}><Icon size={17}/></button>)}</div>:null;}
