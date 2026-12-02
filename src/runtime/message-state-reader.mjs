export function readUserMessageKeys() {
  const current = typeof location !== 'undefined' ? location.pathname.match(/^\/c\/([^/]+)/)?.[1] : undefined;

  const form=Array.from(document.querySelectorAll('form')).find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(e=>e.getBoundingClientRect().width>0));
  const alias=form?.querySelector('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
  const owners=new Set([current,alias,alias?.replace(/^chatgpt:/,'')].filter(Boolean));
  const turns = new Set();
  for(const e of document.querySelectorAll('[data-conversation-role="user"], [data-message-author-role="user"], [data-chatgpt-search-unit-key$=":user"], [data-turn="user"]')) {
    const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    if(owners.size && owner && !owners.has(owner)) continue;
    const turn=e.closest('[data-turn-key],article[data-testid], [data-message-author-role="user"]')||e;
    if(turn.getBoundingClientRect().width>0) turns.add(turn);
  }
  return [...turns].map(e => e.getAttribute('data-turn-key') || e.getAttribute('data-chatgpt-search-unit-key') || e.getAttribute('data-message-id') || e.textContent);
}
export function readUserTurnCount() {
  const current=typeof location !== 'undefined' ? location.pathname.match(/^\/c\/([^/]+)/)?.[1] : undefined;

  const form=Array.from(document.querySelectorAll('form')).find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(e=>e.getBoundingClientRect().width>0));
  const alias=form?.querySelector('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
  const owners=new Set([current,alias,alias?.replace(/^chatgpt:/,'')].filter(Boolean));
  return Array.from(document.querySelectorAll('[data-conversation-role="user"], [data-message-author-role="user"]')).filter(e=>{const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');return (!owners.size||!owner||owners.has(owner))&& (e.closest('[data-turn-key]')||e).getBoundingClientRect().width>0;}).length;
}
export function readGenerationBusy() {
  const current=location.pathname.match(/^\/c\/([^/]+)/)?.[1];

  const form=Array.from(document.querySelectorAll('form')).find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(e=>e.getBoundingClientRect().width>0));
  const alias=form?.querySelector('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
  const owners=new Set([current,alias,alias?.replace(/^chatgpt:/,'')].filter(Boolean));
  return Array.from(document.querySelectorAll('button,[data-talvt-turn-state]')).some(e=>{
    if(e.getBoundingClientRect().width<=0) return false;
    const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    if(owners.size&&owner&&!owners.has(owner))return false;
    return /Stop generating|Stop responding|停止生成|停止回答/i.test((e.getAttribute('aria-label')||'')+' '+(e.textContent||'')) || ['in_progress','streaming'].includes(e.getAttribute('data-talvt-turn-state'));
  });
}
