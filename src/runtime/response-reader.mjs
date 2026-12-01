// Self-contained so Playwright can evaluate this function in the page.
export function readAssistantTextsFromDocument() {
  const modern = Array.from(document.querySelectorAll('[data-chatgpt-assistant-response]'));
  const messages = modern.length ? modern : Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'));
  return messages.map(element => {
    const body = element.querySelector('[data-response-body]') || element;
    return String(body.innerText || body.textContent || '').trim();
  }).filter(Boolean);
}
