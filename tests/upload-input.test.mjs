import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {resolveUploadInput} from '../src/runtime/upload-input.mjs';
const executablePath=process.env.TEST_CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
test('upload input waits for hydration, scopes to active composer and supports new menu label', {skip:!existsSync(executablePath)}, async()=>{
 const browser=await chromium.launch({executablePath,headless:true});
 try {
  const page=await browser.newPage();
  await page.setContent('<form><div contenteditable="true">editor</div><input type="file" capture="environment" accept="image/*" id="camera"></form><form style="display:none"><input type="file" id="hidden"><div contenteditable="true"></div></form>');
  await page.evaluate(()=>setTimeout(()=>document.querySelector('form').insertAdjacentHTML('beforeend','<input type="file" id="files" aria-label="Attach files">'),300));
  assert.equal(await (await resolveUploadInput(page,{timeoutMs:3000})).getAttribute('id'),'files');
  await page.setContent('<form><div contenteditable="true">editor</div><button type="button" aria-label="Add files and more" onclick="this.parentElement.insertAdjacentHTML(\'beforeend\',\'<input type=file id=menu-file>\')">+</button></form>');
  assert.equal(await (await resolveUploadInput(page,{timeoutMs:3000})).getAttribute('id'),'menu-file');
  await page.setContent('<form><div contenteditable="true">editor</div></form>');
  await assert.rejects(resolveUploadInput(page,{timeoutMs:300}),/等待上传控件就绪超时/);
 } finally { await browser.close(); }
});
