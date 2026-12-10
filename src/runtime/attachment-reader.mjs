// Self-contained: evaluated in the ChatGPT page, scoped to the active composer.
export function readComposerAttachments() {
  const visible = e => { const rect=e.getBoundingClientRect(); return rect.width>0 && rect.height>0 && getComputedStyle(e).visibility!=='hidden' && getComputedStyle(e).display!=='none'; };
  const forms=Array.from(document.querySelectorAll('form[data-chatgpt-composer], form[data-type="unified-composer"], form'));
  const root=forms.find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(visible));
  if (!root) return { images:0, names:[], busy:false };
  const names=new Set();
  for (const e of root.querySelectorAll('[title],[data-filename],span,a,button')) {
    if (!visible(e) || e.closest('[contenteditable="true"]')) continue;
    const name=e.getAttribute('title') || e.getAttribute('data-filename') || (e.children.length===0 ? e.textContent.trim() : '');
    if (/\.(txt|pdf|docx?|csv|xlsx?|png|jpe?g|webp|gif)$/i.test(name)) names.add(name);
  }
  const images=Array.from(root.querySelectorAll('img')).filter(e=>visible(e)&&/blob:|data:image|backend-api\/estuary\/content/.test(e.currentSrc||e.src||'')).length;
  const busy=Array.from(root.querySelectorAll('[role="progressbar"],[aria-busy="true"]')).some(visible);
  const failed=Array.from(root.querySelectorAll('button,span,div')).some(e=>visible(e)&&!e.closest('[contenteditable="true"]')&&e.children.length===0&&/upload failed|上传失败|无法上传|failed to upload/i.test(e.textContent));
  return { images, names:[...names], busy, ...(failed?{failed:true}:{}) };
}
