export function normalizeVisibleText(text) {
  return String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function dedupeVisibleTexts(texts, limit = 10) {
  const unique = [];
  const seen = new Set();
  for (const text of Array.isArray(texts) ? texts : []) {
    const normalized = normalizeVisibleText(text);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    unique.push(normalized);
    if (unique.length >= limit) break;
  }
  return unique;
}

export function isLikelyWorkflowErrorText(text) {
  const normalized = normalizeVisibleText(text);
  if (!normalized) return false;
  return [
    /image generation failed/i,
    /upstream service temporarily unavailable/i,
    /temporarily unavailable/i,
    /something went wrong/i,
    /server had an error/i,
    /failed\s*\((?:4|5)\d{2}\)/i,
    /生成失败/i,
    /服务暂时不可用/i,
    /发生了未知错误/i,
    /出了点问题/i,
  ].some((pattern) => pattern.test(normalized));
}

export function pickWorkflowErrorTexts(texts, limit = 10) {
  return dedupeVisibleTexts((Array.isArray(texts) ? texts : []).filter((text) => isLikelyWorkflowErrorText(text)), limit);
}

export function formatWorkflowPageError(errorTexts) {
  const unique = dedupeVisibleTexts(errorTexts, 4);
  if (unique.length < 1) return '';
  if (unique.length === 1) return unique[0];
  return `ChatGPT 页面返回错误：${unique.join(' | ')}`;
}
