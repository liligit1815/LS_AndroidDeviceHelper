import React from 'react';
import {useDraft} from './runtime.jsx';
import {Tabs} from './components.jsx';
import {Payload} from './Payload.jsx';
import {Ocdt} from './Ocdt.jsx';
import {SparseImage} from './SparseImage.jsx';
import {SuperImage} from './SuperImage.jsx';

export function Firmware(){
  const [form,setForm]=useDraft('firmware-page',{tab:'payload'});
  return <><Tabs label="固件工具" items={[["payload","Payload 提取"],["ocdt","OCDT 镜像"],["sparse","Sparse 展开"],["super","Super 镜像"]]} value={form.tab} onChange={tab=>setForm({tab})}/>{form.tab==='ocdt'?<Ocdt/>:form.tab==='sparse'?<SparseImage/>:form.tab==='super'?<SuperImage/>:<Payload/>}</>;
}
