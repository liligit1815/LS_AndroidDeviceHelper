export function createFastbootBatchDraft(overrides={}){
  return {source:'script',scriptPath:'',rawprogramPaths:[],imageDirectory:'',directoryCandidates:[],directoryDualSlots:[],directoryAutoReboot:false,directoryWipe:false,directoryWipeFrp:false,directoryWipeCache:false,rootDirectory:'',images:[],expectedProduct:'',setSlot:'',eraseUserdata:false,reboot:false,plan:null,selection:null,selectionDirty:false,inspection:null,inspectionTarget:null,inspectionVisit:null,pending:false,error:'',result:null,exportDirectory:'',exportSerial:'',exportResult:null,...overrides};
}
