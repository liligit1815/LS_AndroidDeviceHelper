import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';

test('Super preload forwards all five operations and preserves partial output/cancellation as plain data',async()=>{
  let api,response={ok:true,data:{status:'complete'}},calls=[];
  const source=await readFile(new URL('../../desktop/preload.cjs',import.meta.url),'utf8');
  runInNewContext(source,{require(name){assert.equal(name,'electron');return {contextBridge:{exposeInMainWorld(name,value){assert.equal(name,'androidDeviceHelper');api=value;}},ipcRenderer:{async invoke(channel,payload){calls.push({channel,payload});return response;}},webUtils:{}};}});
  assert.equal(Object.isFrozen(api.superImage),true);
  for(const [method,channel] of [['inspect','inspect'],['extract','extract'],['prepareBuild','prepare-build'],['build','build'],['release','release']]){
    const payload={planId:'p',planHash:'h',imagePath:'C:\\fixture.img'};assert.equal(await api.superImage[method](payload),response.data);
    assert.deepEqual(calls.at(-1),{channel:`super-image:${channel}`,payload});
  }
  response={ok:false,error:{name:'AbortError',code:'SUPER_IMAGE_CANCELLED',message:'已取消',superResult:{operation:'extract',status:'cancelled',cancelled:true,results:[{name:'system.img',path:'C:\\out\\system.img',status:'completed'},{name:'vendor.img',partialPath:'C:\\out\\vendor.img.partial',status:'incomplete',bytesWritten:512}],cleanup:{status:'retained'}}}};
  await assert.rejects(api.superImage.extract({inspectionId:'i'}),error=>{assert.equal(error.code,'SUPER_IMAGE_CANCELLED');assert.deepEqual(JSON.parse(JSON.stringify(error.superResult)),response.error.superResult);return true;});
});
