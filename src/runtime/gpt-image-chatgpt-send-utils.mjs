import { readComposerState } from './composer-state.mjs';
import { readUserTurnCount, readUserMessageKeys } from './message-state-reader.mjs';
export async function waitForComposer(page, { timeoutMs = 120000 } = {}) {
  const selectors = [
    'form[data-chatgpt-composer] [data-composer-markdown][contenteditable="true"]',
    'form [contenteditable="true"][role="textbox"]',
    '#prompt-textarea[contenteditable="true"]',
    '[contenteditable="true"][role="textbox"]',
    'div[contenteditable="true"]',
    'textarea[aria-label="与 ChatGPT 聊天"]',
    'textarea[aria-label*="ChatGPT"]',
    'textarea',
    '#prompt-textarea',
  ];
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    for (const selector of selectors) {
      const locator = page.locator(selector + ':not([readonly]):not([disabled]):visible').first();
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
  }, undefined, {timeout:1000}).catch(() => '');
  return String(domText || '').trim();
}

async function countUserTurns(page) { return page.evaluate(readUserTurnCount); }

export async function isGenerationBusy(page) { return page.evaluate(readComposerState).then(state=>state.status==='generating'); }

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
      try { await sendButton.click({force:true,timeout:Math.min(2000, Math.max(1,timeoutMs-(Date.now()-startedAt)))}); }
      catch(error) { if (!/Timeout/i.test(error.name || error.message)) throw error; }
      return true; // A timed-out click is checked against the new user message before any retry.
    }
    await page.waitForTimeout(500);
  }

  return false;
}

async function waitForSubmitConfirmed(page, composer, beforeUserTurnCount, beforeUrl, timeoutMs, beforeKeys = []) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    await page.waitForTimeout(500);
    const [composerText, userTurnCount, busy] = await Promise.all([
      waitForComposer(page,{timeoutMs:1000}).then(readComposerText).catch(()=>''),
      countUserTurns(page),
      isGenerationBusy(page),
    ]);
    const keys = await page.evaluate(readUserMessageKeys);
    if (keys.some(key => !beforeKeys.includes(key))) return { confirmedBy: 'user-message' };
    if (userTurnCount > beforeUserTurnCount) return { confirmedBy: 'user-message' };
    if (busy) return { confirmedBy: 'generation-busy' };
    const currentUrl = String(page.url?.() || '');
    if (!composerText && currentUrl !== beforeUrl && /\/c\//.test(currentUrl)) {
      return { confirmedBy: 'conversation-url' };
    }
  }

  return null;
}

export async function fillComposer(page, message, { timeoutMs = 90000, fillTimeoutMs = 2000, onTrace } = {}) {
  const started = Date.now(); let lastError;
  while (Date.now() - started < timeoutMs) {
    try {
      const composer = await waitForComposer(page, {timeoutMs: Math.min(2500, timeoutMs - (Date.now() - started))});
      const matches = value => value.replace(/\s/g,'') === String(message).replace(/\s/g,'');
      if (matches(await readComposerText(composer))) return composer;
      try { await composer.fill(message, {force:true,timeout:fillTimeoutMs}); }
      catch (error) {
        const live = await waitForComposer(page, {timeoutMs:2500});
        if (matches(await readComposerText(live))) return live;
        throw error;
      }
      const actual = await readComposerText(composer);
      if (actual.replace(/\s/g,'') !== String(message).replace(/\s/g,'')) throw new Error('输入框重载后文字未保留');
      return composer;
    } catch (error) { lastError=error;if(onTrace)await onTrace("composer:waiting-for-live-editor",{waitedMs:Date.now()-started,error:error.message.slice(0,180)}).catch(()=>{}); await page.waitForTimeout(150); }
  }
  throw new Error('填写ChatGPT当前输入框失败，未发送任何新请求：' + (lastError?.message || '页面持续重载'));
}

export async function sendComposerMessage(page, message, options = {}) {
  const composer = await fillComposer(page, message, options);
  const attempts = Math.max(1, Number(options.attempts || 3));
  const buttonWaitMs = Math.max(100, Number(options.buttonWaitMs || 30000));
  const confirmationTimeoutMs = Math.max(100, Number(options.confirmationTimeoutMs || 8000));
  const allowKeyboardFallback = options.allowKeyboardFallback !== false;
  const tracePrefix = String(options.tracePrefix || 'composer');
  let lastMethod = 'none';

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const beforeUserTurnCount = await countUserTurns(page);
    const beforeUrl = String(page.url?.() || '');
    const beforeKeys = await page.evaluate(readUserMessageKeys);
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
      const confirmed = await waitForSubmitConfirmed(page, composer, beforeUserTurnCount, beforeUrl, confirmationTimeoutMs, beforeKeys);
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
    if (!composerText) throw new Error('发送状态尚未核实但输入框已清空，停止重发以避免重复请求');
    await emitTrace(options, `${tracePrefix}:submit-not-confirmed`, {
      attempt,
      method: lastMethod,
      composerTextLength: composerText.length,
    });
  }

  throw new Error('发送 ChatGPT 消息后未确认成功：未检测到新用户消息、生成状态或会话地址变化。');
}
