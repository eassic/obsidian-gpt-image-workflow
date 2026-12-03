const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { discoverLocalFolders, applyFolderExclusions } = require('../src/sync-policy');

test('automatic exclusions target local payloads and preserve business notes and media choices', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'obsidian-sync-policy-'));
  async function file(name, content = 'x') { const p = path.join(root, name); await fs.mkdir(path.dirname(p), { recursive: true }); await fs.writeFile(p, content); }
  try {
    await file('10-业务/公司转让/说明.md');
    await file('10-业务/公司转让/代码/node_modules/package/index.js');
    await file('10-业务/公司转让/模型/models/model.onnx');
    await file('40-工具与自动化/软件/package.json', '{}');
    await file('40-工具与自动化/软件/index.js', Buffer.alloc(1100000));
    await file('10-业务/公司转让/04-任务记录/图片生成/大任务/trace.json', Buffer.alloc(1100000));
    await file('10-业务/公司转让/04-任务记录/图片生成/只有图片/image.png', Buffer.alloc(1100000));
    await file('20-个人成长/手工指定/.obsidian-local', '');
    await file('新建工具/pyproject.toml','');
    await file('新建工具/main.py',Buffer.alloc(1100000));
    const matches = await discoverLocalFolders(root, { thresholdMB: 1, taskThresholdMB: 1 });
    assert.deepEqual(matches.map(x => x.folder).sort(), ['10-业务/公司转让/代码/node_modules', '10-业务/公司转让/模型/models', '40-工具与自动化/软件', '10-业务/公司转让/04-任务记录/图片生成/大任务', '20-个人成长/手工指定','新建工具'].sort());
    const sync = { filter: { ignoreFolders: ['用户手工排除'], allowTypes: new Set(['pdf']) }, changeFilter(fn) { fn(this.filter); }, forceSaveData() { this.saved = true; } };
    const result = applyFolderExclusions(sync, matches);
    assert.equal(result.added.length, 6);
    assert(sync.filter.ignoreFolders.includes('用户手工排除'));
    assert.deepEqual([...sync.filter.allowTypes], ['pdf']);
    assert.equal(applyFolderExclusions(sync, matches).added.length, 0);
    assert.equal(applyFolderExclusions(null, matches).available, false);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
