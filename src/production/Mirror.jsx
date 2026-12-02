import React,{useEffect,useState} from 'react';
import {useRuntime,useDraft,deviceProblem} from './runtime.jsx';
import {Button,Field,Notice} from './components.jsx';
import {MiuixCard} from './miuix.jsx';

const titleFields={model:'设备名称',slot:'启动槽位',android:'Android 版本',serial:'设备序列号',device:'设备代号',build:'系统版本',unlocked:'解锁属性',temperature:'电池温度',battery:'电量',storage:'存储用量'};
const defaults={maxSize:1920,maxFps:60,bitRateMbps:16,audio:true,clipboard:true,stayAwake:true,alwaysOnTop:false,fullscreen:false,lockOrientation:false,orientation:0,captureOrientation:'',titleMode:'default',customTitle:'',titleFields:['model','slot','android','serial'],windowWidth:'',windowHeight:'',windowX:'',windowY:'',videoBufferMs:0};

export function Mirror(){
  const {api,device,run,busy,pick,setDialog}=useRuntime();
  const [draft,setForm]=useDraft(`mirror:${device?.id}`,defaults),form={...defaults,...draft};
  const [sessions,setSessions]=useState([]),[error,setError]=useState(''),[pending,setPending]=useState(false);
  useEffect(()=>{let alive=true,timer;async function read(){if(!api)return;try{const value=await api.scrcpy.list();if(alive)setSessions(value);}catch(e){if(alive)setError(e.message);}if(alive)timer=setTimeout(read,1500);}read();return()=>{alive=false;clearTimeout(timer);};},[api]);
  const session=sessions.find(s=>s.serial===device?.serial),reason=deviceProblem(device);
  function launchOptions(){
    const options={...form,titleFields:[...form.titleFields]};
    for(const key of ['windowWidth','windowHeight','windowX','windowY','videoBufferMs','captureOrientation']){
      if(options[key]==='')delete options[key];
      else {if(!/^-?\d+$/.test(String(options[key])))throw new Error('窗口、方向和缓冲参数请输入整数');options[key]=Number(options[key]);}
    }
    return options;
  }
  async function operate(action){
    // Cancellation belongs to the original in-flight start task. Starting a
    // second runtime task here would collide with that task's device lock.
    if(action==='stop'&&session?.preparing){setError('');try{await api.scrcpy.stop(session.serial);setSessions(await api.scrcpy.list());}catch(e){setError(e.message);}return;}
    const target={...device};setPending(true);setError('');
    try{const options=action==='start'?launchOptions():null;await run(action==='start'?'启动投屏':action==='stop'?'停止投屏':'投屏控制',target,()=>action==='start'?api.scrcpy.start(target.serial,options):action==='stop'?api.scrcpy.stop(target.serial):api.scrcpy.control(target.serial,action),action);setSessions(await api.scrcpy.list());}
    catch(e){setError(e.message);}finally{setPending(false);}
  }
  async function screenshot(){const target={...device};setPending(true);setError('');try{const paths=await pick({folder:true});if(!paths.length)return;const result=await run('保存设备截图',target,()=>api.adb.screenshot({serial:target.serial,outputRoot:paths[0]}));setDialog({title:'截图已保存',target,details:result.path});}catch(e){setError(e.message);}finally{setPending(false);}}
  function toggleTitle(id,checked){setForm({titleFields:checked?[...form.titleFields,id]:form.titleFields.filter(key=>key!==id)});}
  function moveTitle(index,offset){const next=[...form.titleFields];[next[index],next[index+offset]]=[next[index+offset],next[index]];setForm({titleFields:next});}
  return <><div className="overview-columns mirror-workspace">
    <MiuixCard title="投屏参数">
      <p>运行状态：{session?.ready?'正在投屏':session?.preparing?'正在读取标题信息':session?'正在启动':'未启动'}</p>
      <div className="button-row"><Button tone="primary" disabled={!api||!!reason||busy||pending||!!session} onClick={()=>operate('start')}>启动投屏</Button><Button disabled={!api||!session||(pending&&!session.preparing)} onClick={()=>operate('stop')}>{session?.preparing?'取消准备':'停止投屏'}</Button></div>
      <div className="form-grid"><Field label="编码分辨率上限"><select value={form.maxSize} onChange={e=>setForm({maxSize:Number(e.target.value)})}>{[0,648,720,756,864,972,1080,1920,2560].map(n=><option key={n} value={n}>{n||'原生'}</option>)}</select></Field><Field label="帧率上限（10–120 FPS）"><input type="number" min="10" max="120" step="1" value={form.maxFps} onChange={e=>setForm({maxFps:Number(e.target.value)})}/></Field></div>
      <Field label={`视频码率 · ${form.bitRateMbps} Mbps`}><input type="range" min="1" max="100" value={form.bitRateMbps} onChange={e=>setForm({bitRateMbps:Number(e.target.value)})}/></Field>
      <div className="form-grid">{Object.entries({audio:'音频转发',clipboard:'剪贴板同步',stayAwake:'屏幕常亮',alwaysOnTop:'窗口置顶',fullscreen:'全屏启动',lockOrientation:'锁定采集方向'}).map(([id,label])=><label className="checkline" key={id}><input type="checkbox" checked={form[id]} onChange={e=>setForm({[id]:e.target.checked})}/>{label}</label>)}</div>
      <div className="form-grid"><Field label="电脑画面旋转"><select value={form.orientation} onChange={e=>setForm({orientation:Number(e.target.value)})}>{[0,90,180,270].map(n=><option key={n} value={n}>{n}°</option>)}</select></Field><Field label="设备视频采集方向"><select value={form.captureOrientation} onChange={e=>setForm({captureOrientation:e.target.value})}><option value="">使用初始方向</option>{[0,90,180,270].map(n=><option key={n} value={n}>{n}°</option>)}</select></Field></div>
      <small>参数在下次启动时生效。画面旋转不改变手机的系统旋转偏好；音频可用性取决于系统和应用。</small>
    </MiuixCard>
    <MiuixCard title="窗口与缓冲">
      <div className="form-grid">{[['windowWidth','初始宽度（像素）',0,8192],['windowHeight','初始高度（像素）',0,8192],['windowX','初始横坐标',-32767,32767],['windowY','初始纵坐标',-32767,32767]].map(([id,label,min,max])=><Field key={id} label={label}><input type="number" min={min} max={max} step="1" placeholder="自动" value={form[id]} onChange={e=>setForm({[id]:e.target.value})}/></Field>)}</div>
      <small>宽高留空或填 0 为自动；坐标留空由系统安排。负坐标可用于主屏左侧或上方的显示器。窗口尺寸不改变编码分辨率，系统仍会保持画面比例。</small>
      <Field label="视频缓冲（0–1000 毫秒）"><input type="number" min="0" max="1000" step="1" value={form.videoBufferMs} onChange={e=>setForm({videoBufferMs:e.target.value})}/></Field>
      <small>0 为无额外缓冲；增加缓冲可减轻网络抖动，同时增加画面延迟。</small>
    </MiuixCard>
    <MiuixCard title="窗口标题">
      <Field label="标题内容"><select value={form.titleMode} onChange={e=>setForm({titleMode:e.target.value})}><option value="default">应用名称与设备序列号</option><option value="custom">自定义标题</option><option value="device">组合设备信息</option></select></Field>
      {form.titleMode==='custom'&&<Field label="自定义标题"><input maxLength="256" value={form.customTitle} onChange={e=>setForm({customTitle:e.target.value})}/></Field>}
      {form.titleMode==='device'&&<><div className="form-grid">{Object.entries(titleFields).map(([id,label])=><label className="checkline" key={id}><input type="checkbox" checked={form.titleFields.includes(id)} onChange={e=>toggleTitle(id,e.target.checked)}/>{label}</label>)}</div><p>组合顺序</p>{form.titleFields.map((id,index)=><div className="button-row" key={id}><span>{index+1}. {titleFields[id]}</span><Button aria-label={`${titleFields[id]}上移`} disabled={index===0} onClick={()=>moveTitle(index,-1)}>上移</Button><Button aria-label={`${titleFields[id]}下移`} disabled={index===form.titleFields.length-1} onClick={()=>moveTitle(index,1)}>下移</Button></div>)}<small>启动时从所选设备读取一次。未提供的值如实标注；电量、温度和存储不是实时刷新数据，解锁属性不作为刷写授权。</small></>}
      {session?.titleInfo&&<><p>本次标题：{session.titleInfo.title}</p>{session.titleInfo.missing.length>0&&<Notice>设备未提供：{session.titleInfo.missing.map(id=>titleFields[id]).join('、')}</Notice>}</>}
    </MiuixCard>
    <MiuixCard title="会话控制"><p>画面显示在独立投屏窗口，可使用鼠标和键盘操作手机。</p><div className="control-grid"><Button disabled={!!reason||!session?.ready||pending||busy} onClick={screenshot}>截图</Button>{Object.entries({back:'返回',home:'主页',recents:'多任务',power:'电源','power-menu':'电源菜单','rotate-display':'旋转画面','volume-up':'音量 +','volume-down':'音量 −',mute:'静音切换','toggle-fullscreen':'切换全屏'}).map(([id,label])=><Button key={id} disabled={!!reason||!session?.ready||pending||busy} onClick={()=>operate(id)}>{label}</Button>)}</div><small>旋转和全屏调整会重开当前设备的投屏窗口。</small></MiuixCard>
  </div>{(reason||error)&&<Notice>{reason||error}</Notice>}</>;
}
