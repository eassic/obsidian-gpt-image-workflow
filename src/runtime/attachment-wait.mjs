import {readComposerAttachments} from './attachment-reader.mjs';
export function attachmentAccepted(state, {inputKind, beforeCount, expectedCount, filename}) {
  if (state.busy) return false;
  if (inputKind === 'file' && filename) return state.names.includes(filename);
  const images=Math.max(state.images,state.names.filter(name=>/\.(png|jpe?g|webp|gif)$/i.test(name)).length);
  const count=inputKind==='image'?images:images+state.names.filter(name=>!/\.(png|jpe?g|webp|gif)$/i.test(name)).length;
  return count>=beforeCount+expectedCount;
}
export async function waitForAttachment(page, options) {
  const started=Date.now(); let state;
  while(Date.now()-started<options.timeoutMs){
    state=await page.evaluate(readComposerAttachments);
    if(attachmentAccepted(state,options))return;
    await page.waitForTimeout(1000);
  }
  // Recheck the actual DOM at the deadline instead of rejecting a completed upload.
  state=await page.evaluate(readComposerAttachments);
  if(attachmentAccepted(state,options))return;
  throw new Error('附件上传尚未确认完成：'+(options.filename||options.inputKind)+'；保留页面，不重复上传');
}
