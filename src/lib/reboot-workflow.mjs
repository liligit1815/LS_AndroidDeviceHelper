function rebootError(message,cause,code){
  const error=new Error(message,{cause});
  error.code=cause?.code||code;
  for(const field of ['stdout','stderr','output','exitCode','timedOut','category']){
    if(cause?.[field]!==undefined)error[field]=cause[field];
  }
  return error;
}

export async function rebootAndWait(api,source,target,{modelCode,now=Date.now,delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))}={}){
  const mode=target==='edl'?'edl':['fastboot','fastbootd','bootloader'].includes(target)?'fastboot':'adb';
  // QIL device enumeration normally takes over five seconds even with no EDL
  // device connected. Allow that scan plus Windows USB topology lookup to finish.
  const scanTimeoutMs=mode==='edl'?15_000:3_000;
  async function scan(remainingMs=scanTimeoutMs){
    const timeoutMs=Math.min(scanTimeoutMs,remainingMs);
    if(mode==='adb'){const result=await api.adb.list({timeoutMs});return (result.devices||[]).map(d=>({...d,id:`adb:${d.serial}`,mode:'adb',name:d.model||d.device||d.serial,online:['device','recovery'].includes(d.state)}));}
    if(mode==='edl')return (await api.edl.list({timeoutMs})).map(d=>({...d,serial:d.id,id:`edl:${d.id}`,mode:'edl',name:d.port||d.id,online:true}));
    const list=await api.fastboot.list({timeoutMs});return Promise.all(list.map(async d=>({...d,id:`fastboot:${d.serial}`,mode:'fastboot',name:d.serial,online:true,details:await api.fastboot.info(d.serial,{timeoutMs:2000})})));
  }
  let before;
  try{before=await scan();}
  catch(error){throw rebootError(`重启前无法完成 ${mode==='edl'?'9008':mode.toUpperCase()} 设备检测，尚未发送重启命令：${error.message}`,error,'REBOOT_PRECHECK_FAILED');}
  const details=source.mode==='adb'?(source.state==='recovery'?{serial:source.serial,product:source.product,usbTopology:source.usbTopology}:await api.adb.info(source.serial)):source.mode==='fastboot'?await api.fastboot.info(source.serial):{};
  if(source.mode==='adb')await api.adb.reboot(source.serial,target,{modelCode});
  else if(source.mode==='fastboot')await api.fastboot.reboot(source.serial,target);
  else throw new Error('此模式暂不支持直接重启，请在设备上操作');
  const transition=await api.association.begin({source,details,targetMode:mode==='fastboot'&&target==='fastbootd'?'fastbootd':mode});
  let sourceDisappeared=source.mode!==mode,lastError=null,lastReason='';
  try{
    const deadline=now()+transition.windowMs;
    while(now()<deadline){
      let candidates=[];
      try{const discovered=await scan(deadline-now());if(!discovered.some(d=>d.serial===source.serial&&(mode!=='adb'||d.state===(source.state||'device'))))sourceDisappeared=true;
        candidates=discovered.filter(d=>source.mode!==mode||sourceDisappeared||mode==='fastboot'&&before.find(b=>b.serial===d.serial)?.details?.mode!==d.details?.mode).filter(d=>!before.some(b=>b.serial===d.serial)||d.serial===source.serial).filter(d=>mode!=='fastboot'||d.details?.mode===(target==='fastbootd'?'fastbootd':'bootloader'));
        if(mode==='adb')candidates=candidates.filter(d=>sourceDisappeared&&([target==='recovery'?'recovery':'device','unauthorized'].includes(d.state)));
        const result=await api.association.resolve({token:transition.token,candidates});
        if(result.status==='matched'){if(result.candidate.state==='unauthorized')throw new Error('设备已重启并重新出现，但需要在手机上确认 USB 调试授权');return {target,device:result.candidate,evidence:result.evidence};}
        if(result.status==='ambiguous')lastReason=result.reason;
      }catch(e){lastError=e;lastReason=e.message;if(e.code==='ASSOCIATION_TIMEOUT'||/USB 调试授权/.test(e.message))throw e;}
      if(now()<deadline)await delay(Math.min(1000,deadline-now()));
    }
    throw rebootError(`重启命令已发送，但未在等待窗口内确认设备重新连接。${lastReason?' '+lastReason:''} 请检查手机当前模式和驱动后手动刷新。`,lastError,'REBOOT_RECONNECT_TIMEOUT');
  }finally{await api.association.cancel(transition.token).catch(()=>{});}
}
