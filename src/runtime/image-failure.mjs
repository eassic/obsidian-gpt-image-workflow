// Restrict retryable errors to the latest response after the latest user message.
export function readCurrentImageFailure() {
  const users=[...document.querySelectorAll('[data-message-author-role="user"],[data-chatgpt-user-message],[data-conversation-role="user"],[data-chatgpt-search-unit-key$=":user"],[data-turn="user"]')];
  const current=location.pathname.match(/^\/c\/([^/]+)/)?.[1];
  const owned=e=>{const owner=e.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');return !current||!owner||owner.replace(/^chatgpt:/,'')===current;};
  const lastUser=users.filter(owned).at(-1);
  if(!lastUser)return ''; 
  const candidates=[...document.querySelectorAll('[data-message-author-role="assistant"],[data-chatgpt-assistant-response],[role="alert"],[data-testid*="error"]')];
  const transient=/image generation failed|error (?:while|when) (?:generating|creating)|unable to generate (?:the |this )?image|something went wrong|temporarily unavailable|server had an error|生成失败|生成图片时.*错误|图片生成.*失败|服务暂时不可用|出了点问题/i;
  const blocked=/rate limit|limit reached|usage limit|try again (?:in|after)|额度|次数上限|限制|稍后.*再试|登录|log in|sign in|policy|政策/i;
  const texts=candidates.filter(e=>{const r=e.getBoundingClientRect();return owned(e)&&r.width>0&&r.height>0&&(!lastUser||Boolean(lastUser.compareDocumentPosition(e)&Node.DOCUMENT_POSITION_FOLLOWING));}).map(e=>e.innerText||e.textContent||'');
  const denied=texts.find(t=>blocked.test(t));
  if(denied)return 'BLOCKED: '+denied.slice(0,1000);
  return texts.filter(t=>transient.test(t)).at(-1)?.slice(0,1000)||'';
}
