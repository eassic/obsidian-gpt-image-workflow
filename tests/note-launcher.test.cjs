const { test } = require('node:test');
const assert = require('node:assert/strict');
const { noteLaunchActions, launchWorkflow } = require('../src/note-launcher');

test('workflow and tool notes have direct actions without command palette', () => {
  assert.equal(noteLaunchActions('10-业务/公司转让/02-工作流与模板/图片生成/模板.md', { '资产形式': '工作流' })[0].mode, 'image');
  assert.equal(noteLaunchActions('10-业务/公司转让/02-工作流与模板/文案生成/模板.md', { '资产形式': '工作流' })[0].mode, 'text');
  assert.equal(noteLaunchActions('40-工具与自动化/GPT网页批量生成/说明.md', { '资产角色': '工具说明' }).length, 4);
  assert.equal(noteLaunchActions('说明.md', { '资产角色': '工具说明', '工具ID': 'reading-notes' })[0].tool, 'reading-notes');
  assert.deepEqual(noteLaunchActions('普通笔记.md', {}), []);
  const related = [{ id: 'external-tool', label: '外部软件', notePath: '工具说明.md' }];
  assert.equal(noteLaunchActions('工作流.md', { '资产形式': '工作流' }, related)[1].tool, 'external-tool');
  assert.equal(noteLaunchActions('工作流.md', { '资产形式': '工作流' }, related)[2].kind, 'note');
});

test('launching selects the actual workflow and opens settings without enqueuing generation', async () => {
  const file = { path: '10-业务/公司转让/模板.md', basename: '模板', extension: 'md' }, calls = [];
  const plugin = { app: { vault: { getAbstractFileByPath: p => p === file.path ? file : null } }, state: { templates: [{ id: 'chosen', options: { notePaths: [file.path] } }], textOptions: { groupCount: 2 } }, selectTemplate: async id => calls.push(['select', id]), persist: async () => calls.push(['persist']), open: async mode => calls.push(['open', mode]) };
  await launchWorkflow(plugin, file.path, 'image');
  assert.deepEqual(calls, [['select', 'chosen'], ['persist'], ['open', 'image']]);
  calls.length = 0;
  await launchWorkflow(plugin, file.path, 'text');
  assert.equal(plugin.state.textOptions.workflowPath, file.path);
  assert.equal(plugin.state.textOptions.groupCount, 2);
  assert.deepEqual(calls, [['persist'], ['open', 'text']]);
  await assert.rejects(launchWorkflow(plugin, '../missing.md', 'image'), /无效/);
});
