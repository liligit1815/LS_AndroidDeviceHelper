import test from 'node:test';
import assert from 'node:assert/strict';
import {directorySlotCandidates,filterBatchStepIds,toggleBatchStep,isBatchStepGroupSelectable} from '../../src/lib/fastboot-batch-selection.mjs';
import {createFastbootBatchDraft} from '../../src/lib/fastboot-batch-draft.mjs';

const steps=[{id:'mode',action:'reboot'},{id:'boot-a',slotConstraint:{groupId:'boot'}},{id:'boot-b',slotConstraint:{groupId:'boot'}},{id:'logo'}];
const selection={stepIds:['mode','logo'],unprotectedPartitions:[]};
test('directory choices exclude duplicate sources, explicit slots, nested aliases and names the backend cannot accept',()=>{
  const names=['boot.img','modem_ab.bin','boot_a.img','boot_a_ab.img','boot_ab_ab.img','bad name.img','dupe.img','DUPE.bin','report.json',`${'x'.repeat(129)}.img`];
  assert.deepEqual(directorySlotCandidates([...names.map(name=>({type:'file',name})),{type:'link',name:'linked.img'},{type:'directory',name:'dir.img'}]),['boot','modem_ab']);
});
test('selecting either explicit dual-slot row includes both slots and preserves transition order',()=>{
  const selected=toggleBatchStep(steps,selection,'boot-b',true);
  assert.deepEqual(selected,['mode','boot-a','boot-b','logo']);
  assert.deepEqual(toggleBatchStep(steps,{...selection,stepIds:selected},'boot-a',false),['mode','logo']);
});
test('protection cannot be bypassed by selecting the other slot or leaving half a group enabled',()=>{
  const protectedSteps=steps.map(step=>step.id==='boot-b'?{...step,selectionRequired:{unprotectPartition:'boot_b'}}:step);
  assert.deepEqual(toggleBatchStep(protectedSteps,selection,'boot-a',true),['mode','logo']);
  const allowed={...selection,unprotectedPartitions:['boot_b']};
  const selected=toggleBatchStep(protectedSteps,allowed,'boot-b',true);
  assert.deepEqual(selected,['mode','boot-a','boot-b','logo']);
  assert.deepEqual(filterBatchStepIds(protectedSteps,{...selection,stepIds:selected}),['mode','logo']);
});
test('unrelated selections remain independent and unknown or partial rows cannot survive',()=>{
  assert.deepEqual(filterBatchStepIds(steps,{...selection,stepIds:['mode','boot-a','missing','logo']}),['mode','logo']);
  assert.deepEqual(toggleBatchStep(steps,selection,'logo',false),['mode']);
  assert.deepEqual(toggleBatchStep(steps,selection,'unknown',true),['mode','logo']);
});

const wipeSteps=[
  {id:'boot',action:'flash'},
  {id:'wipe-mode',action:'reboot'},
  {id:'frp',action:'erase',wipeConstraint:{groupId:'cleanup'},selectionRequired:{dataWipe:true,unprotectPartition:'frp'}},
  {id:'userdata-erase',action:'erase',wipeConstraint:{groupId:'cleanup'},selectionRequired:{dataWipe:true}},
  {id:'userdata-format',action:'format',wipeConstraint:{groupId:'cleanup'},selectionRequired:{dataWipe:true}},
  {id:'reboot',action:'reboot'},
];
test('wipe selection includes every erase/format member only with data and FRP gates open',()=>{
  const draft={stepIds:['boot','wipe-mode','reboot'],includeDataWipe:true,unprotectedPartitions:[]};
  assert.equal(isBatchStepGroupSelectable(wipeSteps,wipeSteps[3],draft),false);
  assert.deepEqual(toggleBatchStep(wipeSteps,draft,'userdata-format',true),draft.stepIds);
  const allowed={...draft,unprotectedPartitions:['frp']};
  assert.equal(isBatchStepGroupSelectable(wipeSteps,wipeSteps[3],allowed),true);
  assert.deepEqual(toggleBatchStep(wipeSteps,allowed,'userdata-format',true),wipeSteps.map(step=>step.id));
  assert.deepEqual(toggleBatchStep(wipeSteps,{...allowed,stepIds:wipeSteps.map(step=>step.id)},'frp',false),draft.stepIds);
});
test('revoking either destructive gate removes the whole wipe group without removing ordinary work',()=>{
  const all={stepIds:wipeSteps.map(step=>step.id),includeDataWipe:true,unprotectedPartitions:['frp']};
  assert.deepEqual(filterBatchStepIds(wipeSteps,{...all,includeDataWipe:false}),['boot','wipe-mode','reboot']);
  assert.deepEqual(filterBatchStepIds(wipeSteps,{...all,unprotectedPartitions:[]}),['boot','wipe-mode','reboot']);
  assert.deepEqual(filterBatchStepIds(wipeSteps,{...all,stepIds:all.stepIds.filter(id=>id!=='userdata-format')}),['boot','wipe-mode','reboot']);
});
test('identical group IDs for slots and wiping cannot mix destructive selections',()=>{
  const independent=[...wipeSteps,{id:'slot-a',slotConstraint:{groupId:'cleanup'}},{id:'slot-b',slotConstraint:{groupId:'cleanup'}}];
  assert.deepEqual(toggleBatchStep(independent,{stepIds:[],includeDataWipe:false},'slot-a',true),['slot-a','slot-b']);
});
test('a fresh batch draft cannot inherit destructive options from a previous workflow',()=>{
  const previous=createFastbootBatchDraft({directoryWipe:true,directoryWipeFrp:true,directoryWipeCache:true});
  const next=createFastbootBatchDraft({source:'ota',imageDirectory:'X:/new-firmware'});
  assert.equal(previous.directoryWipe,true);
  for(const key of ['directoryWipe','directoryWipeFrp','directoryWipeCache','directoryAutoReboot'])assert.equal(next[key],false);
  assert.equal(next.plan,null);assert.equal(next.inspection,null);assert.equal(next.selection,null);
});
