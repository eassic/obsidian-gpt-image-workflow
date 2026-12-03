const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { localToolDirectory, launchLocalTool } = require('../src/local-tools');

test('shared tool links resolve this device configuration and reject unregistered paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-local-tools-'));
  try {
    await assert.rejects(localToolDirectory('reading-notes', 'project', root), /尚未安装/);
    await fs.mkdir(path.join(root, 'SnowmanToolkit'));
    const folder = path.join(root, 'chosen-installation');
    await fs.mkdir(folder);
    const config = path.join(root, 'SnowmanToolkit', 'device.json');
    await fs.writeFile(config, JSON.stringify({ tools: { 'reading-notes': { projectDir: folder } } }));
    assert.equal(await localToolDirectory('reading-notes', 'project', root), folder);
    await assert.rejects(localToolDirectory('../anything', 'project', root), /未登记/);
    await assert.rejects(localToolDirectory('reading-notes', 'command', root), /不支持/);
    await fs.writeFile(config, JSON.stringify({ tools: { 'reading-notes': { projectDir: '../outside' } } }));
    await assert.rejects(localToolDirectory('reading-notes', 'project', root), /配置无效/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test('tool IDs bridge local plugin commands and websites without accepting commands from notes', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-tool-actions-'));
  try {
    await fs.mkdir(path.join(root, 'SnowmanToolkit'));
    const config = path.join(root, 'SnowmanToolkit', 'device.json'), called = [];
    await fs.writeFile(config, JSON.stringify({ tools: { plugin: { launch: { type: 'obsidian-command', command: 'known:open' } }, web: { launch: { type: 'url', url: 'https://example.com' } }, unsafe: { launch: { type: 'url', url: 'file:///outside' } }, bad: { launch: { type: 'script', executable: '../bad' } } } }));
    const deps = { localAppData: root, app: { commands: { executeCommandById: id => { called.push(id); return true; } } }, shell: { openExternal: async url => called.push(url) } };
    assert.equal((await launchLocalTool('plugin', deps)).started, true);
    assert.equal((await launchLocalTool('web', deps)).started, true);
    assert.deepEqual(called, ['known:open', 'https://example.com/']);
    await assert.rejects(launchLocalTool('unsafe', deps), /仅支持/);
    await assert.rejects(launchLocalTool('bad', deps), /程序路径无效/);
    await assert.rejects(launchLocalTool('not-registered', deps), /未登记/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
