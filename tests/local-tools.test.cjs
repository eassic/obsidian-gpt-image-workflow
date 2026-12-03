const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { localToolDirectory } = require('../src/local-tools');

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
