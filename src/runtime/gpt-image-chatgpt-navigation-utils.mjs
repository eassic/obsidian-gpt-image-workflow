function formatNavigationError(error) {
  if (!error) return 'none';
  return error instanceof Error ? error.message : String(error);
}

async function emitTrace(options, event, data = {}) {
  if (typeof options.onTrace !== 'function') return;
  await options.onTrace(event, data).catch(() => undefined);
}

export async function gotoWithSingleRetry(page, url, options = {}) {
  const tracePrefix = String(options.tracePrefix || 'navigation');
  const retryDelayMs = Math.max(0, Number(options.retryDelayMs || 1500));
  const gotoOptions = {
    waitUntil: options.waitUntil || 'domcontentloaded',
    timeout: Math.max(1000, Number(options.timeoutMs || 30000)),
  };
  let lastError = null;

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await emitTrace(options, `${tracePrefix}:goto-start`, {
      attempt,
      url,
      currentUrl: typeof page.url === 'function' ? page.url() : '',
    });
    try {
      await page.goto(url, gotoOptions);
      await emitTrace(options, `${tracePrefix}:goto-done`, {
        attempt,
        url,
        currentUrl: typeof page.url === 'function' ? page.url() : '',
      });
      return;
    } catch (error) {
      lastError = error;
      if (/Timeout/i.test(error.name || error.message) && typeof page.locator === 'function') {
        const expected=new URL(url), actual=new URL(page.url());
        const ready=await page.locator('form [contenteditable="true"]:visible,form textarea:visible').first().isVisible().catch(()=>false);
        if (actual.origin===expected.origin && actual.pathname===expected.pathname && ready) {
          await emitTrace(options, tracePrefix+':goto-ready-after-timeout', {url}); return;
        }
      }
      if (attempt >= 2 || /Target .*closed|page.*closed|browser.*closed|disconnected/i.test(error.message)) break;
      await emitTrace(options, `${tracePrefix}:goto-retry`, {
        attempt,
        nextAttempt: attempt + 1,
        url,
        error: formatNavigationError(error),
        currentUrl: typeof page.url === 'function' ? page.url() : '',
      });
      await page.waitForTimeout(retryDelayMs);
    }
  }

  await emitTrace(options, `${tracePrefix}:goto-failed`, {
    url,
    error: formatNavigationError(lastError),
    currentUrl: typeof page.url === 'function' ? page.url() : '',
  });
  throw lastError;
}
