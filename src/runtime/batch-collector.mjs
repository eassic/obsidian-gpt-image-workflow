export async function collectCompletedReply({readState,readImages,seen,timeoutMs,wait,onProgress=async()=>{},now=Date.now}) {
  const started=now();let signature='',stableSince=started,completedSince=null,lastProgress=-Infinity;
  while(now()-started<timeoutMs){
    const response=await readState(), images=await readImages();
    const key=images.map(i=>i.src).join('|');
    if(key!==signature){signature=key;stableSince=now();}
    if(response.responseComplete){completedSince ??= now();}else completedSince=null;
    const fresh=images.filter(i=>!seen.includes(i.src));
    if(now()-lastProgress>=15000){lastProgress=now();await onProgress(response,fresh,now()-started);}
    if(fresh.length&&response.responseComplete&&completedSince!==null&&now()-completedSince>=10000&&now()-stableSince>=10000)return fresh;
    await wait(2500);
  }
  throw new Error('等待当前会话回答完毕超时，已保留会话和断点；未将生成中的部分图片误判为整批完成');
}
