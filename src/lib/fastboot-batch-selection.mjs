export function directorySlotCandidates(members=[]){
  const groups=new Map();
  for(const item of members){
    if(item.type!=='file'||! /\.(img|bin)$/i.test(item.name))continue;
    const name=item.name.replace(/\.(img|bin)$/i,''),key=name.toLowerCase();
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(name);
  }
  return [...groups.values()].filter(names=>names.length===1).map(names=>names[0]).filter(name=>name.length<=128&&/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(name)&&! /_(?:a|b|ab)$/i.test(name.replace(/_ab$/i,'')));
}

export function isBatchStepSelectable(step, selection){
  const gate=step.selectionRequired||{};
  return (!gate.dataWipe||selection.includeDataWipe)&&(!gate.relock||selection.includeRelock)&&(!gate.unprotectPartition||(selection.unprotectedPartitions||[]).includes(gate.unprotectPartition));
}

function groupKey(step){
  return step.wipeConstraint?.groupId?`wipe:${step.wipeConstraint.groupId}`:step.slotConstraint?.groupId?`slot:${step.slotConstraint.groupId}`:null;
}

export function isBatchStepGroupSelectable(steps,step,selection){
  const key=groupKey(step);
  return isBatchStepSelectable(step,selection)&&(!key||steps.filter(row=>groupKey(row)===key).every(row=>isBatchStepSelectable(row,selection)));
}

export function filterBatchStepIds(steps,selection){
  const ids=new Set(selection.stepIds||[]);
  for(const step of steps)if(!isBatchStepSelectable(step,selection))ids.delete(step.id);
  const groups=new Map();
  for(const step of steps){const group=groupKey(step);if(group){if(!groups.has(group))groups.set(group,[]);groups.get(group).push(step);}}
  for(const group of groups.values())if(!group.every(step=>ids.has(step.id)))for(const step of group)ids.delete(step.id);
  return steps.filter(step=>ids.has(step.id)).map(step=>step.id);
}

export function toggleBatchStep(steps,selection,stepId,checked){
  const step=steps.find(row=>row.id===stepId);
  if(!step)return filterBatchStepIds(steps,selection);
  const group=groupKey(step);
  const affected=group?steps.filter(row=>groupKey(row)===group):[step];
  const ids=new Set(selection.stepIds||[]);
  for(const row of affected)checked?ids.add(row.id):ids.delete(row.id);
  return filterBatchStepIds(steps,{...selection,stepIds:[...ids]});
}
