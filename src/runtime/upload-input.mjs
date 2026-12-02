export async function resolveUploadInput(page, { inputKind = 'image', timeoutMs = 30000 } = {}) {
  const startedAt = Date.now();
  let opened = false;
  while (Date.now() - startedAt < timeoutMs) {
    const form = page.locator('form').filter({ has: page.locator('[contenteditable="true"]:visible,textarea:visible') }).last();
    const selectors = [
      'input[type="file"]:not([accept]):not([capture])',
      'input[type="file"][accept=""]:not([capture])',
      ...(inputKind === 'image' ? ['input[type="file"][accept*="image"]:not([capture])'] : []),
    ];
    for (const selector of selectors) {
      const input = form.locator(selector).last();
      if (await input.count() > 0) return input;
    }
    if (!opened) {
      const plus = form.locator('button[data-testid="composer-plus-btn"],button[aria-label="Add files and more"],button[aria-label*="添加文件"],button[aria-label*="附件"]').first();
      if (await plus.isVisible().catch(() => false)) { await plus.click(); opened = true; }
    }
    await page.waitForTimeout(250);
  }
  throw new Error('等待上传控件就绪超时：当前输入框内未找到可用文件选择控件，请检查登录或页面加载状态');
}
