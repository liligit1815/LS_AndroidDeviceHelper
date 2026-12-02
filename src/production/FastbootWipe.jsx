import React from 'react';
import {Notice,bytes} from './components.jsx';

export function DirectoryWipeOptions({form,locked,edit}){
  return <details className="batch-options batch-wipe-options"><summary>刷写后清除数据</summary>
    <p className="field-help">会删除 userdata 中的应用、设置和个人文件，并处理 metadata。先加入计划核对范围，再允许并选择整组步骤。</p>
    <label className="checkline"><input type="checkbox" checked={!!form.directoryWipe} disabled={locked} onChange={event=>edit({directoryWipe:event.target.checked,...(!event.target.checked?{directoryWipeFrp:false,directoryWipeCache:false}:{})})}/>加入清数据流程（删除个人数据）</label>
    {form.directoryWipe&&<div className="batch-wipe-scope">
      <p className="field-help">在 Bootloader 中擦除 userdata、metadata，并按设备确认的 ext4 / f2fs 创建空文件系统。metadata 若报告 raw，只擦除并标明未格式化。</p>
      <label className="checkline"><input type="checkbox" checked={!!form.directoryWipeCache} disabled={locked} onChange={event=>edit({directoryWipeCache:event.target.checked})}/>同时擦除并格式化 cache 分区</label>
      <p className="field-help">{form.directoryWipeCache?'设备需确认 cache 存在及支持的文件系统；读取失败会停止。':'本次不处理 cache，因此不会显示已完成全范围清理。'}</p>
      <label className="checkline"><input type="checkbox" checked={!!form.directoryWipeFrp} disabled={locked} onChange={event=>edit({directoryWipeFrp:event.target.checked})}/>另外擦除 FRP 分区（需单独解除保护）</label>
      <p className="field-help">FRP 与个人数据分开处理；擦除命令成功不代表账号已解除或设备可以启动。</p>
      <Notice>会先准备全部空文件系统镜像，再开始本阶段的擦除。任一步失败即停止后续操作。此流程合并了参考项目的重复擦除，所选范围和每步结果会分别显示。</Notice>
    </div>}
  </details>;
}

const wipeStatus={completed:'所选范围已处理',partial:'清数据部分完成',failed:'清数据失败','not-started':'清数据尚未开始',omitted:'清数据整组未选择'};
const partitionStatus={formatted:'格式化命令已完成','erased-only':'仅已擦除','erased-but-not-formatted':'已擦除，格式化未完成',failed:'操作失败','not-started':'未开始',omitted:'未选择'};
function PreparationRecord({preparation}){
  const images=preparation.images?.length?preparation.images:preparation.failureResult?.images||[];
  const cleanup=preparation.cleanup||preparation.failureResult?.cleanup;
  return <li><strong>{preparation.phaseId} · {{prepared:'已生成并核验',preparing:'准备中',failed:'准备未完成'}[preparation.status]||preparation.status}</strong>
    {preparation.error&&<p>{preparation.error.message}</p>}
    {preparation.status==='failed'&&images.length>0&&<p>以下是失败前已生成的本地镜像记录；本阶段未开始擦除。</p>}
    {images.map(item=><div key={item.partition}><p>{item.partition} · {item.fsType} · 展开 {bytes(item.expandedSize)}</p><p className="ocdt-hash">{item.sha256}</p></div>)}
    {cleanup&&<p>本地暂存：{{removed:'已清理','already-disposed':'已清理',retained:'已保留，请检查',failed:'清理未完成'}[cleanup.status]||cleanup.status}{cleanup.directory&&['retained','failed'].includes(cleanup.status)?` · ${cleanup.directory}`:''}</p>}
    {cleanup?.warnings?.map((warning,index)=><p key={index}>{typeof warning==='string'?warning:warning.message}</p>)}
  </li>;
}
export function WipeGroupResults({groups=[],preparations=[],cleanupWarnings=[]}){
  return <>
    {groups.length>0&&<div className="batch-exclusions"><h3>清数据结果</h3><p className="field-help">按本次所选范围记录。命令完成不代表已验证系统启动、文件系统挂载或账号状态。</p><ul className="batch-steps">{groups.map(group=><li key={group.groupId}>
      <strong>{wipeStatus[group.status]||'清数据结果未确认'}</strong><p>{group.partitions?.join('、')}</p>
      {group.partitionResults?.map(item=><p key={item.partition}><strong>{item.partition}</strong> · {partitionStatus[item.status]||item.status}</p>)}
      {['partial','failed'].includes(group.status)&&<p className="batch-wipe-incomplete">已擦除的内容无法自动恢复；后续步骤和自动重启已停止。</p>}
    </li>)}</ul></div>}
    {preparations.length>0&&<details className="selection-summary"><summary>查看空文件系统镜像准备记录</summary><ul className="batch-steps">{preparations.map((preparation,index)=><PreparationRecord key={preparation.phaseId||index} preparation={preparation}/>)}</ul></details>}
    {cleanupWarnings.length>0&&<Notice>{cleanupWarnings.map((warning,index)=><p key={index}>{typeof warning==='string'?warning:warning.message}</p>)}</Notice>}
  </>;
}
