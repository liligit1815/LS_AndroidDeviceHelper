const {spawn}=require('node:child_process');
const fs=require('node:fs');const path=require('node:path');const os=require('node:os');
if(!process.versions.electron){const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;const child=spawn(require('electron'),[__filename,...process.argv.slice(2)],{env,stdio:'inherit',windowsHide:true});child.on('exit',code=>process.exitCode=code??1);}else{
const {app,BrowserWindow,ipcMain,dialog}=require('electron');const {pathToFileURL}=require('node:url');
const root=path.resolve(__dirname,'..');const output=path.join(root,'release/r5-production-check/'+(process.argv.includes('--fixtures')?'ui-fixtures':'ui'));fs.mkdirSync(output,{recursive:true});app.setPath('userData',fs.mkdtempSync(path.join(os.tmpdir(),'lsadh-r5-ui-')));
const pause=ms=>new Promise(r=>setTimeout(r,ms));let registry;
(async()=>{await app.whenReady();const load=p=>import(pathToFileURL(path.join(root,p)).href);const {ServiceRegistry}=await load('desktop/core/service-registry.mjs');const {registerIpcHandlers}=await load('desktop/ipc.mjs');registry=new ServiceRegistry({toolRoot:path.join(root,'tool')});const win=new BrowserWindow({width:1366,height:768,frame:false,show:false,webPreferences:{preload:path.join(root,'desktop/preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,backgroundThrottling:false,offscreen:true}});const errors=[];win.webContents.on('console-message',d=>{if(d.level==='error'){errors.push(d.message);console.error(d.message)}});win.webContents.on('preload-error',(_e,_f,error)=>errors.push(error.message));registerIpcHandlers({ipcMain,dialog,registry,mainWindow:()=>win,app,requestQuit:()=>app.quit()});
let pendingEdlProbe=null;const edlProbeRequests=[];
if(process.argv.includes('--fixtures')){
  require('../tests/helpers/r5-ui-fixtures.cjs').installReadFixtures(ipcMain);
  // Replace the device operation before loading the renderer. These checks must
  // never fall through to the real Sahara / Firehose handler.
  ipcMain.removeHandler('edl:probe');
  ipcMain.handle('edl:probe',async(_event,payload)=>{
    edlProbeRequests.push(payload);
    if(payload?.deviceId!=='COM3'||payload?.modelCode!=='NX809J'||payload.programmerOverride||pendingEdlProbe){
      return {ok:false,error:{code:'QA_INVALID_EDL_PROBE',message:'Unexpected fixture probe target, model, programmer or duplicate request'}};
    }
    try {
      const data=await new Promise((resolve,reject)=>{pendingEdlProbe={resolve,reject};});
      return {ok:true,data};
    } catch(error) {
      return {ok:false,error:{message:error.message,code:error.code,stdout:error.stdout,output:error.output,timedOut:!!error.timedOut}};
    } finally {pendingEdlProbe=null;}
  });
}
if(process.argv.includes('--built'))await win.loadFile(path.join(root,'dist/client/index.html'));else await win.loadURL('http://127.0.0.1:4180/production.html');await pause(800);
const {ONBOARDING_KEY,createOnboardingRecord,RISK_TEXT}=await load('shared/first-run.js');
await win.webContents.executeJavaScript(`localStorage.setItem(${JSON.stringify(ONBOARDING_KEY)},${JSON.stringify(JSON.stringify(createOnboardingRecord()))});window.androidDeviceHelper.system.confirmRisk(true,${JSON.stringify(RISK_TEXT)})`);await win.reload();await pause(800);
const findings=[];
if(process.argv.includes('--fixtures')){
const click=async(selector,text)=>{await win.webContents.executeJavaScript(`(()=>{const element=[...document.querySelectorAll(${JSON.stringify(selector)})].find(n=>n.textContent.trim()===${JSON.stringify(text)});if(!element)throw Error('Missing '+${JSON.stringify(text)});element.click();})()`);await pause(300);};
const selectDeviceTab=async index=>{await win.webContents.executeJavaScript(`document.querySelectorAll('[role="tab"]')[${index}].click()`);await pause(300);const state=await win.webContents.executeJavaScript(`({page:document.querySelector('nav [aria-current="page"]').textContent.trim(),selected:document.querySelectorAll('[role="tab"]')[${index}].getAttribute('aria-selected')})`);if(state.page!=='设备总览'||state.selected!=='true')throw Error('Device tab did not select its device and open overview '+JSON.stringify(state));};
await click('button','刷新设备');
const selected=await win.webContents.executeJavaScript(`document.querySelector('[role="tab"][aria-selected="true"]')!==null`);if(selected)throw Error('Multi-device refresh auto selected a device');
await selectDeviceTab(0);await click('button','打开对应工作台');
await click('button','Download');
const empty=await win.webContents.executeJavaScript(`document.querySelector('main').innerText.includes('此文件夹为空')`);if(!empty)throw Error('Directory navigation failed');
await click('.subtabs button','软件管理');await click('.app-name','QA Apporg.example.app');await pause(300);
await click('.dialog footer button','关闭');await click('.subtabs button','安装 APK');await click('.subtabs button','无线连接');await click('.subtabs button','投屏控制');
await click('nav button','模块管理');await click('button','检查 Root 权限');
const moduleLoaded=await win.webContents.executeJavaScript(`document.querySelector('main').innerText.includes('QA Module')`);if(!moduleLoaded)throw Error('Module listing failed');
for(const [index,label] of [[2,'Fastboot 工作台'],[3,'9008 工作台'],[1,'ADB 工作台']]){await selectDeviceTab(index);await click('button','打开对应工作台');const nav=await win.webContents.executeJavaScript(`document.querySelector('nav [aria-current="page"]').textContent.trim()`);if(nav!==label)throw Error('Mode navigation failed '+nav);}
await selectDeviceTab(0);await pause(500);const detailsLoaded=await win.webContents.executeJavaScript(`document.querySelector('main').innerText.includes('Test fixture')`);if(!detailsLoaded)throw Error('Device details did not load');
const waitFor=async(expression,label)=>{for(let attempt=0;attempt<100;attempt++){if(await win.webContents.executeJavaScript(expression))return;await pause(100);}throw Error('Timed out: '+label);};
const edlState=()=>win.webContents.executeJavaScript(`(()=>{const main=document.querySelector('main'),buttons=[...main.querySelectorAll('button')],read=buttons.find(n=>n.textContent.trim()==='读取分区表'),probe=buttons.find(n=>['建立通信并校验','正在校验…'].includes(n.textContent.trim()));return {badge:main.querySelector('.panel .badge')?.textContent.trim(),readDisabled:read?.disabled,probeDisabled:probe?.disabled,probeText:probe?.textContent.trim(),text:main.innerText};})()`);
const assertEdl=async(label,badge,readDisabled)=>{const state=await edlState();if(state.badge!==badge||state.readDisabled!==readDisabled)throw Error(label+' '+JSON.stringify(state));findings.push({name:label,...state});return state;};
const startFixtureProbe=async()=>{await click('main button','建立通信并校验');await click('.dialog input[type="checkbox"]','');await click('.dialog footer button','确认执行');if(!pendingEdlProbe)throw Error('Fixture probe was not captured');};
await selectDeviceTab(3);await click('button','打开对应工作台');
await waitFor(`!![...document.querySelectorAll('main select option')].find(n=>n.value==='NX809J')`,'EDL model list');
await win.webContents.executeJavaScript(`(()=>{const select=[...document.querySelectorAll('main label.field')].find(n=>n.querySelector('span')?.textContent==='预选设备机型')?.querySelector('select');if(!select)throw Error('Missing EDL model selector');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(select,'NX809J');select.dispatchEvent(new Event('change',{bubbles:true}));})()`);await pause(300);
await startFixtureProbe();
const pendingState=await assertEdl('edl-probe-running','正在校验…',true);
if(!pendingState.probeDisabled||pendingState.probeText!=='正在校验…'||!pendingState.text.includes('最长约 2 分钟'))throw Error('Pending probe button or wait guidance is missing');
await click('nav button','设备总览');await click('nav button','9008 工作台');
await assertEdl('edl-probe-running-after-navigation','正在校验…',true);
await selectDeviceTab(0);await selectDeviceTab(3);await click('button','打开对应工作台');
await assertEdl('edl-probe-running-after-device-switch','正在校验…',true);
const failure=Object.assign(new Error('模拟通信校验超时：Sahara 未收到设备应答'),{code:'QA_EDL_PROBE_TIMEOUT',stdout:'QA stdout: Waiting for Sahara protocol',output:'QA output: read 0 bytes',timedOut:true});
pendingEdlProbe.reject(failure);
await waitFor(`document.querySelector('main .panel .badge')?.textContent==='校验失败'`,'EDL failure state');
const failedState=await assertEdl('edl-probe-failed','校验失败',true);
if(!failedState.text.includes(failure.message)||failedState.probeDisabled)throw Error('Failed probe reason or retry button is missing');
await win.webContents.executeJavaScript(`(()=>{const result=[...document.querySelectorAll('.task-result')].find(n=>n.textContent.includes('9008 硬件校验 · 失败'));if(!result)throw Error('Missing failed EDL task');result.click();})()`);await pause(300);
const failureLogs=await win.webContents.executeJavaScript(`document.querySelector('.dialog .log-output')?.textContent||''`);
for(const expected of [failure.message,failure.code,failure.stdout,failure.output])if(!failureLogs.includes(expected))throw Error('Failed EDL task omitted '+expected);
await click('.dialog footer button','关闭');
await startFixtureProbe();await assertEdl('edl-probe-retry-running','正在校验…',true);
pendingEdlProbe.resolve({deviceId:'COM3',token:'qa-edl-verification',model:{code:'NX809J'},hardwareVerification:{matched:true},facts:{storageType:'UFS'}});
await waitFor(`document.querySelector('main .panel .badge')?.textContent==='硬件校验通过'`,'EDL success state');
await assertEdl('edl-probe-success','硬件校验通过',false);
if(edlProbeRequests.length!==2||pendingEdlProbe)throw Error('Unexpected EDL fixture probe count or unfinished request');
await selectDeviceTab(0);
}
for(const [width,height,zoom] of [[1366,768,1],[1920,1080,1],[1366,768,1.25]]){win.setSize(width,height);win.webContents.setZoomFactor(zoom);await pause(100);for(const [index,name] of ['overview','adb','fastboot','edl','modules','payload','settings'].entries()){await win.webContents.executeJavaScript(`document.querySelectorAll('nav[aria-label="主菜单"] button')[${index}].click()`);await pause(700);const state=await win.webContents.executeJavaScript(`({text:document.querySelector('main').innerText,width:innerWidth,scroll:document.documentElement.scrollWidth,main:document.querySelector('main').getBoundingClientRect().width})`);if(!state.text||state.main<180)throw new Error('Workspace failed '+name);findings.push({width,height,zoom,name,...state});fs.writeFileSync(path.join(output,`${width}-${zoom}-${name}.png`),(await win.webContents.capturePage()).toPNG());}}
fs.writeFileSync(path.join(output,'report.json'),JSON.stringify({errors,findings},null,2));if(errors.length)throw new Error(errors.join('\n'));console.log('PASS: 21 page/viewport checks, screenshots and bridge loaded');await registry.shutdown();win.destroy();app.quit();})().catch(async error=>{console.error(error);await registry?.shutdown().catch(()=>{});app.exit(1)});
}

