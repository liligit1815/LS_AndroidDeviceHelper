export const initialFiles = [
  ...['Download','DCIM','Pictures','Documents','Music','Android'].map(name => ({path:`/sdcard/${name}`,name,type:'folder',size:'—',modified:'2026-09-10 09:30'})),
  {path:'/sdcard/Download/demo.apk',name:'demo.apk',type:'file',size:'28 MB',modified:'2026-09-10 09:25'},
  {path:'/sdcard/Download/readme.txt',name:'readme.txt',type:'file',size:'2 KB',modified:'2026-09-09 16:40'},
  {path:'/sdcard/DCIM/Camera',name:'Camera',type:'folder',size:'—',modified:'2026-09-10 08:12'},
  {path:'/sdcard/DCIM/Camera/IMG_001.jpg',name:'IMG_001.jpg',type:'file',size:'4.2 MB',modified:'2026-09-10 08:12'},
  {path:'/sdcard/Documents/设备说明.pdf',name:'设备说明.pdf',type:'file',size:'1.6 MB',modified:'2026-09-09 11:20'},
];
export const parentPath = path => path.slice(0,path.lastIndexOf('/')) || '/';
export function uniqueFileName(name, names) {
  const dot=name.lastIndexOf('.'); const base=dot>0?name.slice(0,dot):name; const ext=dot>0?name.slice(dot):'';
  let result=name, index=1; while(names.includes(result)) result=`${base} (${index++})${ext}`;
  return result;
}
export const initialApps = [
  {id:'com.example.notes',name:'冰蓝笔记',version:'2.3.1',size:'42 MB',system:false,enabled:true},
  {id:'com.example.music',name:'音乐播放器',version:'5.2.0',size:'86 MB',system:false,enabled:true},
  {id:'com.example.reader',name:'阅读器',version:'1.8.4',size:'31 MB',system:false,enabled:false},
  {id:'com.android.settings',name:'设置',version:'16',size:'28 MB',system:true,enabled:true},
  {id:'com.android.camera',name:'相机',version:'8.1',size:'112 MB',system:true,enabled:true},
  {id:'com.android.documentsui',name:'文件',version:'16',size:'18 MB',system:true,enabled:true},
];
export const appDraft = {tab:'list',apps:initialApps,query:'',filter:'user',selected:[],status:'ready',fail:false};
