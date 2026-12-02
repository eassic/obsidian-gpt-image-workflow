// Self-contained so Playwright can evaluate this function in the page.
export function readAssistantTextsFromDocument() {
  const current=typeof location!=='undefined'?location.pathname.match(/^\/c\/([^/]+)/)?.[1]:undefined;
  const form=Array.from(document.querySelectorAll('form')).find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(e=>e.getBoundingClientRect().width>0));
  const alias=form?.querySelector('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
  const owners=new Set([current,alias,alias?.replace(/^chatgpt:/,'')].filter(Boolean));
  const modern = Array.from(document.querySelectorAll('[data-chatgpt-assistant-response]'));
  const messages = modern.length ? modern : Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));
  return messages.filter(element=>{const owner=element.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');return !owner||!owners.size||owners.has(owner);}).map(element => {
    const body = element.querySelector('[data-response-body]') || element;
    return String(body.innerText || body.textContent || '').trim();
  }).filter(Boolean);
}
