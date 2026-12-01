export async function waitForComposer(page) {
  const selectors = [
    '#prompt-textarea[contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
    'textarea[aria-label="与 ChatGPT 聊天"]',
    'textarea[aria-label*="ChatGPT"]',
    'textarea',
    '#prompt-textarea',
  ];
  const startedAt = Date.now();

  while (Date.now() - startedAt < 120000) {
    for (const selector of selectors) {
      const locator = page.locator(selector).first();
      const count = await locator.count().catch(() => 0);
      if (count < 1) continue;
      const visible = await locator.isVisible().catch(() => false);
      const enabled = await locator.isEnabled().catch(() => true);
      if (visible && enabled) return locator;
    }
    await page.waitForTimeout(2000);
  }

  throw new Error(`没有找到 ChatGPT 输入框，当前页面标题：${await page.title()}，URL：${page.url()}`);
}

async function readComposerText(composer) {
  const inputValue = await composer.inputValue({ timeout: 1000 }).catch(() => null);
  if (typeof inputValue === 'string') return inputValue.trim();
  const domText = await composer.evaluate((element) => {
    if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
      return element.value || '';
    }
    return element.innerText || element.textContent || '';
  }).catch(() => '');
  return String(domText || '').trim();
}

async function countUserTurns(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('[data-message-author-role="user"], [data-turn="user"], article[data-testid*="user"], section[data-testid*="user"]'))
    .filter((element) => {
      const text = (element.innerText || '').trim();
      return Boolean(text);
    }).length).catch(() => 0);
}

export async function isGenerationBusy(page) {
  return page.evaluate(() => Array.from(document.querySelectorAll('button')).some((button) => {
    const label = button.getAttribute('aria-label') || '';
    const text = button.innerText || '';
    return /停止生成|停止回答|Stop generating|Stop responding/i.test(label)
      || /停止生成|停止回答|Stop generating|Stop responding/i.test(text);
  })).catch(() => false);
}

async function emitTrace(options, event, data = {}) {
  if (typeof options.onTrace !== 'function') return;
  await options.onTrace(event, data).catch(() => undefined);
}

async function clickSendButton(page, timeoutMs) {
  const sendButton = page.locator([
    'button[data-testid="send-button"]',
    'button#composer-submit-button',
    'button[aria-label="发送提示"]',
    'button[aria-label*="发送"]',
    'button[aria-label*="Send"]',
    'form[data-type="unified-composer"] button[type="submit"]',
  ].join(', ')).last();
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if ((await sendButton.isVisible().catch(() => false)) && (await sendButton.isEnabled().catch(() => false))) {
      await sendButton.click();
      return true;
    }
    await page.waitForTimeout(500);
  }

  return false;
}

async function waitForSubmitConfirmed(page, composer, beforeUserTurnCount, beforeUrl, timeoutMs) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    await page.waitForTimeout(500);
    const [composerText, userTurnCount, busy] = await Promise.all([
      readComposerText(composer),
      countUserTurns(page),
      isGenerationBusy(page),
    ]);
    if (userTurnCount > beforeUserTurnCount) return { confirmedBy: 'user-message' };
    if (busy) return { confirmedBy: 'generation-busy' };
    const currentUrl = String(page.url?.() || '');
    if (!composerText && currentUrl !== beforeUrl && /\/c\//.test(currentUrl)) {
      return { confirmedBy: 'conversation-url' };
    }
  }

  return null;
}

export async function sendComposerMessage(page, message, options = {}) {
  const composer = await waitForComposer(page);
  const attempts = Math.max(1, Number(options.attempts || 3));
  const buttonWaitMs = Math.max(100, Number(options.buttonWaitMs || 30000));
  const confirmationTimeoutMs = Math.max(100, Number(options.confirmationTimeoutMs || 8000));
  const allowKeyboardFallback = options.allowKeyboardFallback !== false;
  const tracePrefix = String(options.tracePrefix || 'composer');
  let lastMethod = 'none';

  await composer.fill(message);

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const beforeUserTurnCount = await countUserTurns(page);
    const beforeUrl = String(page.url?.() || '');
    await emitTrace(options, `${tracePrefix}:submit-attempt`, {
      attempt,
      beforeUserTurnCount,
      composerTextLength: (await readComposerText(composer)).length,
    });

    if (await clickSendButton(page, buttonWaitMs)) {
      lastMethod = 'button';
      await emitTrace(options, `${tracePrefix}:submit-clicked`, { attempt, method: lastMethod });
    } else if (allowKeyboardFallback) {
      lastMethod = 'keyboard';
      const liveComposer = await waitForComposer(page);
      await liveComposer.press('Enter');
      await emitTrace(options, `${tracePrefix}:submit-clicked`, { attempt, method: lastMethod });
    } else {
      lastMethod = 'none';
      await emitTrace(options, `${tracePrefix}:submit-not-ready`, { attempt });
    }

    if (lastMethod !== 'none') {
      const confirmed = await waitForSubmitConfirmed(page, composer, beforeUserTurnCount, beforeUrl, confirmationTimeoutMs);
      if (confirmed) {
        await emitTrace(options, `${tracePrefix}:submit-confirmed`, {
          attempt,
          method: lastMethod,
          confirmedBy: confirmed.confirmedBy,
        });
        return { attempt, method: lastMethod, confirmedBy: confirmed.confirmedBy };
      }
    }

    const composerText = await readComposerText(composer);
    await emitTrace(options, `${tracePrefix}:submit-not-confirmed`, {
      attempt,
      method: lastMethod,
      composerTextLength: composerText.length,
    });
  }

  throw new Error('发送 ChatGPT 消息后未确认成功：未检测到新用户消息、生成状态或会话地址变化。');
}
