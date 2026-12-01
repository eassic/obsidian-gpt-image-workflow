import { test } from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { readAssistantTextsFromDocument } from '../src/runtime/response-reader.mjs';
const require = createRequire(import.meta.url);
const { JSDOM } = require('jsdom');
function read(html) { return vm.runInNewContext(`(${readAssistantTextsFromDocument.toString()})()`, { document: new JSDOM(html).window.document }); }
test('new response layout reads assistant JSON, excludes prompt and toolbar', () => {
  const results = read('<div><h4 data-conversation-role="user">You said:</h4>{"文案列表":["prompt"]}</div><div data-chatgpt-assistant-response><h4>ChatGPT said:</h4><div data-response-body>{"文案列表":["answer"]}</div><button>Copy</button></div>');
  assert.equal(results.length, 1); assert.deepEqual(JSON.parse(results[0]), { 文案列表: ['answer'] });
});
test('legacy assistant role still works without accepting user messages', () => {
  assert.equal(read('<div data-message-author-role="user">user</div><div data-message-author-role="assistant">answer</div>')[0], 'answer');
});
