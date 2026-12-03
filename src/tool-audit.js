const fs=require('node:fs/promises');
const {localToolRecord}=require('./local-tools');
const {referencedTools,noteLaunchActions}=require('./note-launcher');

async function auditToolLinks(app,localAppData=process.env.LOCALAPPDATA){
  const issues=[],tools=[],workflows=[],using=[];const ids=new Map();
  const files=app.vault.getMarkdownFiles().filter(file=>!file.path.includes('/90-归档/')&&!file.path.includes('/99-本机安装记录/'));
  for(const file of files){
    const cache=app.metadataCache.getFileCache(file),fields=cache?.frontmatter||{};
    const refs=referencedTools(app,file,cache),actions=noteLaunchActions(file.path,fields,refs);
    if(refs.length)using.push({file:file.path,tools:refs.map(x=>x.id),actions:actions.map(x=>x.label)});
    for(const key of ['使用工具','依赖工具'])for(const ref of Array.isArray(fields[key])?fields[key]:fields[key]?[fields[key]]:[]){
      const match=String(ref).match(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/),target=match&&app.metadataCache.getFirstLinkpathDest(match[1],file.path);
      if(!target)issues.push({file:file.path,reason:key+'不是可解析的工具笔记双链'});
      else if(!app.metadataCache.getFileCache(target)?.frontmatter?.['工具ID'])issues.push({file:file.path,reason:key+'指向的工具说明缺少工具ID'});
    }
    if(fields['资产形式']==='工作流'){
      workflows.push({file:file.path,actions:actions.map(x=>x.label)});
      if(!refs.length)issues.push({file:file.path,reason:'工作流没有明确关联工具'});
      if(!actions.some(x=>x.kind==='folder'&&x.location==='launch'))issues.push({file:file.path,reason:'缺少独立的打开所用工具入口'});
    }
    if(fields['资产角色']!=='工具说明')continue;
    const id=fields['工具ID'];tools.push({file:file.path,id,actions:actions.map(x=>x.label)});
    if(!/^[a-z0-9-]+$/.test(id||'')){issues.push({file:file.path,reason:'工具ID缺失或格式无效'});continue;}
    if(ids.has(id))issues.push({file:file.path,reason:'工具ID重复',other:ids.get(id)});else ids.set(id,file.path);
    const text=await app.vault.read(file);
    if(!/手动|系统.{0,8}方法|命令面板|开始菜单/.test(text))issues.push({file:file.path,reason:'缺少系统手动打开方法'});
    try{
      const record=await localToolRecord(id,localAppData),action=record.launch;
      if(!action)issues.push({file:file.path,reason:'本机尚未登记启动动作'});
      else if(action.type==='obsidian-command'&&!app.commands.commands[action.command])issues.push({file:file.path,reason:'本机插件命令不存在或未启用'});
      else if(['application','script'].includes(action.type)&&!(await fs.stat(action.executable)).isFile())issues.push({file:file.path,reason:'本机程序路径不可用'});
    }catch(error){issues.push({file:file.path,reason:error.message});}
  }
  return {at:new Date().toISOString(),notesChecked:files.length,toolCount:tools.length,workflowCount:workflows.length,usingNoteCount:using.length,issues,tools,workflows,using};
}
module.exports={auditToolLinks};
