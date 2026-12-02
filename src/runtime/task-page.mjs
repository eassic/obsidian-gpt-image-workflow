export async function acquireTaskPage(currentPage, taskId, create = true) {
  const context=currentPage.context(), tag='gpt-web-batch-images:'+taskId;
  for(const page of context.pages())if(await page.evaluate(()=>window.name).catch(()=>null)===tag)return page;
  if(!create)return currentPage;
  const root=await context.browser().newBrowserCDPSession();
  const probe=await context.newCDPSession(currentPage);const info=await probe.send('Target.getTargetInfo');await probe.detach();
  const options={url:'about:blank',background:true};if(info.targetInfo.browserContextId)options.browserContextId=info.targetInfo.browserContextId;
  const {targetId}=await root.send('Target.createTarget',options);await root.detach();
  const started=Date.now();
  while(Date.now()-started<15000){for(const page of context.pages()){
    const cdp=await context.newCDPSession(page);const info=await cdp.send('Target.getTargetInfo');await cdp.detach();
    if(info.targetInfo.targetId===targetId){await page.evaluate(name=>window.name=name,tag);return page;}
  }await new Promise(resolve=>setTimeout(resolve,100));}
  throw new Error('未能建立本任务后台标签页，保留任务断点');
}
