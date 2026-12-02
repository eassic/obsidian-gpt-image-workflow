export function readGeneratedImagesFromDocument() {
  const form=Array.from(document.querySelectorAll('form')).find(f=>Array.from(f.querySelectorAll('[contenteditable="true"],textarea')).some(e=>e.getBoundingClientRect().width>0));
  const alias=form?.querySelector('[data-above-composer-conversation-id]')?.getAttribute('data-above-composer-conversation-id');
  const owners=new Set([typeof location !== 'undefined' ? location.pathname.match(/^\/c\/([^/]+)/)?.[1] : undefined,alias,alias?.replace(/^chatgpt:/,'')].filter(Boolean));
  return Array.from(document.images).map((image,index) => {
    const rect=image.getBoundingClientRect();
    const conversation=image.closest('[data-chatgpt-conversation-selection-target]')?.getAttribute('data-chatgpt-conversation-selection-target');
    const user=Boolean(image.closest('[data-message-author-role="user"], [data-chatgpt-search-unit-key$=":user"]')) || /user attachment|用户附件/i.test(image.alt || '');
    const generated=Boolean(image.closest('[data-testid="generated-image-gallery"], [data-testid="generated-image-preview"], [data-chatgpt-assistant-response], [data-message-author-role="assistant"], [data-response-body]'));
    return {src:image.currentSrc||image.src||'',alt:image.alt||'',width:image.naturalWidth,height:image.naturalHeight,rectWidth:Math.round(rect.width),rectHeight:Math.round(rect.height),index,user,generated,wrongConversation:Boolean(conversation && owners.size && !owners.has(conversation)),composer:Boolean(image.closest('form,[contenteditable="true"]'))};
  }).filter(i=>i.src&&i.generated&&!i.wrongConversation&&!i.user&&!i.composer&&i.width>=512&&i.height>=512&&i.rectWidth>=32&&i.rectHeight>=32&&!/gpt-web-gpt-image-upload|avatar/i.test(i.alt));
}
