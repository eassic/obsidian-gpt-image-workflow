const path=require('node:path');
function products(job,root){const files=job.kind==='text'?[job.textSummary,...(job.textGroups||[]).flatMap(g=>g.casePaths||[])]:job.imagePaths||[];return [...new Set(files.filter(f=>typeof f==='string'&&f.trim()).map(f=>path.resolve(root,f)))];}
async function reveal(file,shell,stat=require('node:fs/promises').stat){let info;try{info=await stat(file);}catch{throw Error('成品文件不存在或所在磁盘不可用：'+file);}if(!info.isFile())throw Error('该成品路径不是文件：'+file);shell.showItemInFolder(file);}
module.exports={products,reveal};
