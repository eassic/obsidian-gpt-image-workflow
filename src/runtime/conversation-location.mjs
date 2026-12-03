export function isPersistedConversationUrl(value) {
  return /^https:\/\/chatgpt\.com\/c\/[a-f0-9-]{36}$/i.test(String(value || ""));
}
export async function resumeCopyPage(page, url, taskId, navigate) {
  const owned = await page.evaluate((name) => window.name === name, "gpt-web-batch-images:" + taskId);
  if (owned && await page.evaluate(() => !!document.querySelector('[data-message-author-role="user"],[data-conversation-role="user"],h4[data-conversation-role="user"]'))) return;
  if (!isPersistedConversationUrl(url)) throw new Error("原请求只有临时会话地址，且原任务页面已不含回复；已停止恢复，没有重发。请检查会话后新建任务。");
  if (page.url() !== url) await navigate(page, url);
}
