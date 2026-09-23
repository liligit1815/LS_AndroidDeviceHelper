// Read-only data substitutes for renderer checks. Never imported by the app.
exports.installReadFixtures = ipcMain => {
  const set=(channel,data)=>{ipcMain.removeHandler(channel);ipcMain.handle(channel,(_event,payload)=>({ok:true,data:typeof data==='function'?data(payload):data}));};
  set('adb:list',{devices:[{serial:'QA-ADB',model:'QA Device',state:'device'},{serial:'QA-OFFLINE',model:'Offline',state:'offline'}]});
  set('fastboot:list',[{serial:'QA-FASTBOOT'}]);set('edl:list',[{id:'COM3',port:'COM3'}]);
  set('edl:models',require('../../desktop/config/supported-models.json').models);
  set('edl:backup-recovery-status',{cleaned:0,recovered:0,stale:0,skipped:0});
  set('adb:info',({serial})=>({serial,model:'QA Device',brand:'Test fixture',androidVersion:'16',apiLevel:36,slot:'A',bootloader:'unlocked',rawProperties:{'ro.build.display.id':'QA only'},extraInfo:{}}));
  set('fastboot:info',{mode:'bootloader',currentSlot:'A',unlocked:true});
  set('files:list',({directory})=>({entries:directory==='/sdcard'?[{path:'/sdcard/Download',name:'Download',type:'folder',modifiedAt:'2026-09-10T00:00:00Z'},{path:'/sdcard/example.txt',name:'example.txt',type:'file',size:42,modifiedAt:'2026-09-10T00:00:00Z'}]:[]}));
  set('adb:users',[{id:0,name:'主用户'},{id:10,name:'工作空间'}]);
  set('apps:list',{apps:[{id:'org.example.app',name:'QA App',enabled:true,system:false,versionName:'1.0'}]});
  set('apps:detail',{id:'org.example.app',name:'QA App',enabled:true,system:false,versionName:'1.0',size:42});
  set('modules:check',{supported:true,managers:[{id:'magisk',name:'Magisk',version:'QA fixture'}]});
  set('modules:list',{modules:[{id:'qa_module',name:'QA Module',enabled:true,version:'1.0',author:'Test',webUI:true}]});
  set('scrcpy:list',[]);
};
