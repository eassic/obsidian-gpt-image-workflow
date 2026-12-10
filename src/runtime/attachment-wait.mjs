import {readComposerAttachments} from './attachment-reader.mjs';
export function attachmentAccepted(state, {inputKind, beforeCount, expectedCount, filename}) {
  if (state.busy || state.failed) return false;
  if (inputKind === 'file' && filename) return state.names.includes(filename);
  const images=Math.max(state.images,state.names.filter(name=>/\.(png|jpe?g|webp|gif)$/i.test(name)).length);
  const count=inputKind==='image'?images:images+state.names.filter(name=>!/\.(png|jpe?g|webp|gif)$/i.test(name)).length;
  return count>=beforeCount+expectedCount;
}
export async function waitForAttachment(page, options) {
  let started=Date.now(); let state; let retries=0;
  while(Date.now()-started<options.timeoutMs){
    state=await page.evaluate(readComposerAttachments);
    if(state.failed){
      if(retries>=2)throw new Error('附件上传失败，重新上传2次仍未成功：'+(options.filename||options.inputKind));
      const clicked=await page.evaluate(clickFailedAttachmentRetry);
      if(!clicked)throw new Error('附件上传失败，未找到当前附件的重新上传按钮；保留附件，未发送提示词');
      retries++;started=Date.now();await options.onRetry?.(retries);await page.waitForTimeout(2000);continue;
    }
    if(attachmentAccepted(state,options))return;
    await page.waitForTimeout(1000);
  }
  // Recheck the actual DOM at the deadline instead of rejecting a completed upload.
  state=await page.evaluate(readComposerAttachments);
  if(attachmentAccepted(state,options))return;
  throw new Error('附件上传尚未确认完成：'+(options.filename||options.inputKind)+'；保留页面，不重复上传');
}

// Use the native retry action: it resends only the failed attachment, retaining successful ones.
export function clickFailedAttachmentRetry() {
  const visible=e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0;
  const root=Array.from(document.querySelectorAll('form')).find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(visible));
  if(!root)return false;
  const button=Array.from(root.querySelectorAll('button')).find(b=>visible(b)&&/^(retry|重试|重新上传)$/i.test((b.innerText||b.getAttribute('aria-label')||'').trim()));
  if(!button)return false;
  button.click();return true;
}
