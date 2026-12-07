import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import png from './png-metadata.cjs';
export async function deliverCompleted(state, folder, strip, persist) {
  if(!folder)return;
  await fs.mkdir(folder,{recursive:true});
  for(const item of state.downloaded||[]){
    if(item.finalPath&&item.finalHash){try{const saved=await fs.readFile(item.finalPath);if(createHash("sha256").update(saved).digest("hex")===item.finalHash)continue;}catch{}}
    let bytes=await fs.readFile(item.path);if(strip)bytes=png.stripPngMetadata(bytes);
    if(!item.finalPath){const d=new Date(),pad=n=>String(n).padStart(2,'0');const stem=d.getFullYear()+pad(d.getMonth()+1)+pad(d.getDate())+'-'+pad(d.getHours())+pad(d.getMinutes())+pad(d.getSeconds());for(let n=1;;n++){const target=path.join(folder,stem+(n===1?'':'-'+n)+'.png');try{const h=await fs.open(target,'wx');await h.close();item.finalPath=target;await persist();break;}catch(e){if(e.code!=='EEXIST')throw e;}}}
    await fs.writeFile(item.finalPath,bytes);item.finalHash=createHash('sha256').update(bytes).digest('hex');await persist();
  }
}
export function deliveryReport(state, total, error='') {
  const success=(state.downloaded||[]).filter(d=>d.finalHash);
  const done=new Set(success.map(d=>Number(path.basename(d.path).match(/image-(\d+)/)?.[1])));
  const pending=Array.from({length:total},(_,i)=>i+1).filter(n=>!done.has(n));
  return '# 图片任务交付报告\n\n更新时间：'+new Date().toISOString()+'\n\n计划 '+total+' 张；已交付 '+success.length+' 张；失败 '+(state.failed||[]).length+' 张；未完成 '+(total-success.length)+' 张。\n未交付编号：'+(pending.join('、')||'无')+'。\n\n'+(error?'停止原因：'+error+'\n\n':'')+'## 已交付文件\n\n'+success.map(d=>'- ['+path.basename(d.finalPath)+']('+pathToFileURL(d.finalPath).href+')').join('\n')+'\n\n## 失败记录\n\n'+(state.failed||[]).map(f=>'- 编号 '+f.number+'：'+f.reason+'（'+f.at+'）').join('\n')+'\n\n## 重试记录\n\n'+(state.retryHistory||[]).map(r=>'- 编号 '+r.number+'，第 '+r.attempt+' 次，'+r.phase+'：'+r.reason+'（'+r.at+'）').join('\n')+'\n\n## 会话\n\n'+[...new Set([...(state.conversationUrls||[]),state.url].filter(Boolean))].join('\n');
}
