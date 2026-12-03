const {test}=require('node:test'),assert=require('node:assert/strict');
const {bootstrapFromWorkflows}=require('../src/vault-bootstrap');
test('new devices derive workflows from synced notes without copying old device paths',()=>{
 const rows=[{path:'10-业务/财税知识分享/02-工作流与模板/图片生成/分享.md',name:'分享',fields:{'项目目录':'10-业务/财税知识分享','资产形式':'工作流'}},{path:'10-业务/公司转让/02-工作流与模板/图片生成/资源表.md',name:'资源表',fields:{'项目目录':'10-业务/公司转让','资产形式':'工作流','图片比例':'3:4'}},{path:'10-业务/公司转让/02-工作流与模板/文案生成/估值.md',name:'估值',fields:{'项目目录':'10-业务/公司转让','资产形式':'工作流'}}];
 const state={};assert(bootstrapFromWorkflows(state,rows,'10-业务/公司转让'));
 assert.equal(state.projectRoot,'10-业务/公司转让');assert.equal(state.templates.length,2);assert.equal(state.options.outputFolder,'10-业务/公司转让/03-成品/图片');assert.equal(state.textOptions.workflowPath,rows[2].path);assert.equal(state.importedNotionTemplates,true);
 const snapshot=JSON.stringify(state);assert.equal(bootstrapFromWorkflows(state,rows,'10-业务/财税知识分享'),false);assert.equal(JSON.stringify(state),snapshot);
 assert.equal(bootstrapFromWorkflows({},[]),false);
});
