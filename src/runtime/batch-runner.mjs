// One task owns one image conversation; completed downloads never regenerate.
export const MAX_IMAGE_RETRIES = 2;
export async function runImageBatch({ outputFiles, state, ops, save }) {
  state.downloaded ||= []; state.seen ||= []; state.retries ||= {}; state.failed ||= [];
  const nextIndex=()=>{let i=0;while(i<outputFiles.length&&(state.downloaded.some(d=>d.path===outputFiles[i])||state.failed.some(f=>f.number===i+1)))i++;return i;};
  const reserveRetry = async (error, phase) => {
    const number=nextIndex()+1, key=String(number);
    if((state.retries[key]||0)>=MAX_IMAGE_RETRIES){if(ops.skipFailed){state.failed.push({number,reason:error.message,at:new Date().toISOString()});await save(state);return false;}throw new Error('第 '+number+' 张失败，已用完2次自动重试；保留会话和已下载图片。原因：'+error.message);}
    state.retries[key]=(state.retries[key]||0)+1;
    state.retryHistory ||= [];
    const entry={number,attempt:state.retries[key],phase,reason:error.message,at:new Date().toISOString()};
    state.retryHistory.push(entry); await save(state); await ops.onRetry?.(entry); return true;
  };
  await ops.open(state);
  if (!state.submitted) { if (!state.submissionStarted) await ops.submitInitial(); state.submitted = true; state.url = await ops.url(); await save(state); }
  while (nextIndex() < outputFiles.length) {
    const beforeCount = state.downloaded.length, beforeIndex=nextIndex();
    let images;
    try { images=await ops.collect(outputFiles.length-state.downloaded.length); }
    catch(error){
      // Only a confirmed failed response can be regenerated. Unknown/timeouts may still be running.
      if(error.code!=='IMAGE_GENERATION_FAILED')throw error;
      await reserveRetry(error,'generation');
      if(nextIndex()>=outputFiles.length)break;
      await ops.recover?.(nextIndex());
      await ops.continue(nextIndex(),outputFiles.length); await save(state); continue;
    }
    for (const image of images) {
      if (state.seen.includes(image.src)) continue;
      const index = nextIndex();
      if (index >= outputFiles.length) break;
      let hash;
      for(;;){
        try { hash=await ops.download(image,outputFiles[index]); break; }
        catch(error){ if(!await reserveRetry(error,'download'))break; }
      }
      state.seen.push(image.src);
      if(!hash || state.downloaded.some(item=>item.hash===hash)){await save(state);continue;}
      state.downloaded.push({path:outputFiles[index],hash,src:image.src}); await save(state);
      if(ops.singleImagePerSubmission)break;
    }
    if(nextIndex()>=outputFiles.length)break;
    if(ops.requireSingleReply)throw new Error('本次回复仅生成 '+state.downloaded.length+'/'+outputFiles.length+' 张独立图片，已保留会话及下载断点，未误报整批完成');
    if(state.downloaded.length===beforeCount&&nextIndex()===beforeIndex){await reserveRetry(new Error('回复结束但没有取得通过核验的新图片'),'generation');if(nextIndex()>=outputFiles.length)break;await ops.recover?.(nextIndex());}
    await ops.continue(nextIndex(),outputFiles.length); await save(state);
  }
  return {outputFilePaths:state.downloaded.map(item=>item.path),conversationUrl:state.url,failed:state.failed};
}
