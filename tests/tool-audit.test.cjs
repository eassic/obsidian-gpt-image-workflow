const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os');
const {auditToolLinks}=require('../src/tool-audit');
test('vault audit validates explicit links, tool startup and manual fallback without launching tools',async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'obsidian-tool-audit-'));
 try{
  await fs.mkdir(path.join(temp,'SnowmanToolkit'));await fs.writeFile(path.join(temp,'SnowmanToolkit/device.json'),JSON.stringify({tools:{demo:{launch:{type:'obsidian-command',command:'demo:open'}}}}));
  const tool={path:'工具/说明.md',parent:{name:'工具'}},flow={path:'业务/02-工作流与模板/图片生成/模板.md',parent:{name:'图片生成'}};
  const caches=new Map([[tool.path,{frontmatter:{'资产角色':'工具说明','工具ID':'demo'}}],[flow.path,{frontmatter:{'资产形式':'工作流','使用工具':['[[工具/说明]]']}}]]);
  const app={vault:{getMarkdownFiles:()=>[tool,flow],read:async()=> '# 系统手动打开方法\n使用命令面板。'},metadataCache:{getFileCache:f=>caches.get(f.path),getFirstLinkpathDest:p=>p==='工具/说明'?tool:null},commands:{commands:{'demo:open':{}}}};
  const result=await auditToolLinks(app,temp);assert.equal(result.toolCount,1);assert.equal(result.workflowCount,1);assert.deepEqual(result.issues,[]);
  caches.get(flow.path).frontmatter['使用工具']=['未建链接的工具名'];
  const broken=await auditToolLinks(app,temp);assert(broken.issues.some(x=>x.reason.includes('双链')));assert(broken.issues.some(x=>x.reason.includes('没有明确关联工具')));
 }finally{await fs.rm(temp,{recursive:true,force:true});}
});
