export function readUserMessageKeys() {
  const current = typeof location !== 'undefined' ? location.pathname.match(/^\/c\/([^/]+)/)?.[1] : undefined;
  const turns = new Set();
  for(const e of document.querySelectorAll('[data-conversation-role="user"], [data-message-author-role="user"], [data-chatgpt-search-unit-key$=":user"], [data-turn="user"]')) {
    const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    if(current && owner && owner!==current) continue;
    const turn=e.closest('[data-turn-key],article[data-testid], [data-message-author-role="user"]')||e;
    if(turn.getBoundingClientRect().width>0) turns.add(turn);
  }
  return [...turns].map(e => e.getAttribute('data-turn-key') || e.getAttribute('data-chatgpt-search-unit-key') || e.getAttribute('data-message-id') || e.textContent);
}
export function readUserTurnCount() {
  const current=typeof location !== 'undefined' ? location.pathname.match(/^\/c\/([^/]+)/)?.[1] : undefined;
  return Array.from(document.querySelectorAll('[data-conversation-role="user"], [data-message-author-role="user"]')).filter(e=>{const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');return (!current||!owner||owner===current)&& (e.closest('[data-turn-key]')||e).getBoundingClientRect().width>0;}).length;
}
export function readGenerationBusy() {
  const current=location.pathname.match(/^\/c\/([^/]+)/)?.[1];
  return Array.from(document.querySelectorAll('button,[data-talvt-turn-state]')).some(e=>{
    if(e.getBoundingClientRect().width<=0) return false;
    const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    if(current&&owner&&owner!==current)return false;
    return /Stop generating|Stop responding|停止生成|停止回答/i.test((e.getAttribute('aria-label')||'')+' '+(e.textContent||'')) || ['in_progress','streaming'].includes(e.getAttribute('data-talvt-turn-state'));
  });
}
