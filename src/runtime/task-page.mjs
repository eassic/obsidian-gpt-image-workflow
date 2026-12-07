const isGpt = page => !page.isClosed() && /^https:\/\/(?:www\.)?chatgpt\.com(?:\/|$)/i.test(page.url());
export async function acquireTaskPage(currentPage, taskId, create = true) {
  const context = currentPage.context(), tag = 'gpt-web-batch-images:' + taskId;
  const pages = context.browser()?.contexts().flatMap(c => c.pages()) || context.pages();
  const candidates = pages.filter(isGpt);
  // A task ID identifies the conversation checkpoint, not a requirement for a new tab.
  let selected;
  for (const page of candidates) {
    if (await page.evaluate(() => window.name).catch(() => null) === tag) { selected = page; break; }
  }
  selected ||= candidates.includes(currentPage) ? currentPage : candidates[0];
  if (!selected && !create) return currentPage;
  if (!selected && !currentPage.isClosed() && currentPage.url() === 'about:blank') selected = currentPage;
  if (!selected) selected = await context.newPage();
  if (create) await selected.evaluate(name => window.name = name, tag);
  return selected;
}
