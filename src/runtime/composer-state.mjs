// Read only the rendered, current composer. Never click its Stop/Send/Voice buttons here.
export function readComposerState() {
  const visible=e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&(typeof getComputedStyle!=='function'||getComputedStyle(e).visibility!=='hidden');};
  const form=Array.from(document.querySelectorAll('form')).find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(visible));
  if(!form)return {status:'unknown',responseComplete:false,hasDraft:false};
  const current=location.pathname.match(/^\/c\/([^/]+)/)?.[1];
  const alias=form.querySelector('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
  const owners=new Set([current,alias,alias?.replace(/^chatgpt:/,'')].filter(Boolean));
  const buttons=Array.from(form.querySelectorAll('button')).filter(visible);
  const action=button=>{
    const label=button.getAttribute('aria-label')||'';
    if(button.hasAttribute('data-composer-voice-start')||/^(Start Voice|启动语音|开始语音)$/i.test(label))return 'voice';
    if(button.hasAttribute('data-composer-stop')||button.getAttribute('data-testid')==='stop-button'||/^(Stop|停止)$|Stop generating|Stop responding|停止生成|停止回答/i.test(label))return 'stop';
    if(button.type==='submit'&&/Send|发送/i.test(label))return 'send';
    // Current UI component explicitly renders action.kind = stop/send. Read that rendered action as fallback.
    let fiber=button[Object.keys(button).find(key=>key.startsWith('__reactFiber'))];
    for(let i=0;i<15&&fiber;i++,fiber=fiber.return){const kind=fiber.memoizedProps?.action?.kind;if(kind==='stop'||kind==='send')return kind;}
    return '';
  };
  const actions=buttons.map(b=>({kind:action(b),label:b.getAttribute('aria-label')}));
  const stop=actions.some(a=>a.kind==='stop'),voice=actions.some(a=>a.kind==='voice'),send=actions.some(a=>a.kind==='send');
  const owned=e=>{const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');return !owner||!owners.size||owners.has(owner);};
  const turns=Array.from(document.querySelectorAll('[data-talvt-turn-state]')).filter(e=>owned(e)&&(visible(e)||Array.from(e.querySelectorAll('*')).some(visible)));
  const lastTurn=turns.at(-1)?.getAttribute('data-talvt-turn-state');
  const busy=stop||['in_progress','streaming'].includes(lastTurn);
  const editor=Array.from(form.querySelectorAll('[contenteditable="true"],textarea')).find(visible);
  const hasText=Boolean((editor?.value||editor?.innerText||editor?.textContent||'').trim());
  const attachments=Array.from(form.querySelectorAll('img,[title]')).some(e=>visible(e)&&(e.tagName==='IMG'||/\.(png|jpe?g|webp|txt|pdf)$/i.test(e.getAttribute('title')||'')));
  const hasDraft=hasText||attachments;
  const hasReply=Array.from(document.querySelectorAll('[data-chatgpt-assistant-response],[data-message-author-role="assistant"],[data-testid="generated-image-gallery"]')).some(owned);
  const responseComplete=!busy&&hasReply&&(lastTurn==='complete'||voice||send);
  return {status:busy?'generating':hasDraft||send?'draft':voice?'idle':'unknown',responseComplete,hasDraft,lastTurn: lastTurn||null,actions};
}
