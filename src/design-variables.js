const {randomInt}=require('node:crypto');
function parseDesignCatalog(text){
 const section=String(text).split(/## 八[、.]/)[1];if(!section)throw Error('设计文档缺少第八节变量表');
 const catalog={};for(const line of section.split(/\r?\n/)){const c=line.split('|').map(s=>s.trim());if(c.length<5||!/^\d+/.test(c[2]))continue;const values=c[3].split('、').map(s=>s.trim()).filter(Boolean);if(values.length!==Number(c[2].match(/\d+/)[0]))throw Error('设计变量选项数量不一致：'+c[1]);catalog[c[1]]=values;}
 if(Object.keys(catalog).length!==10)throw Error('设计文档应包含10个设计变量');return catalog;
}
function parseStyleFeatures(text){
 const result={};for(const line of String(text).split('## 七')[0].split(/\r?\n/)){const c=line.split('|').map(s=>s.trim());if(/^\d{2}$/.test(c[1]||'')&&c[2]&&c[3])result[c[2]]=c[3];}return result;
}
function createDesignPlans(options,draw=randomInt){
 const catalog=options.designCatalog||{};
 return Array.from({length:options.count},(_,index)=>{const choices={...(options.designChoices||{}),...(options.designScope==='per-image'?options.imageDesignChoices?.[index]:{})};const plan={};for(const [key,values] of Object.entries(catalog)){const choice=choices[key];if(!choice||choice==='template')continue;if(choice==='random')plan[key]=values[draw(values.length)];else{if(!values.includes(choice))throw Error('设计变量选项已失效：'+key+' '+choice);plan[key]=choice;}}if(plan['基础设计风格']&&options.designFeatures?.[plan['基础设计风格']])plan['基础风格视觉特征']=options.designFeatures[plan['基础设计风格']];return plan;});
}
function designVariableInstruction(plan){return plan&&Object.keys(plan).length?'\n【本张已选设计变量】\n'+Object.entries(plan).map(([k,v])=>k+'：'+v).join('\n')+'\n这些变量覆盖模板和参考图中冲突的视觉样式；附加提示词优先。参考图仍提供未冲突的结构特征。结合以上变量形成统一原创设计，不仅换色。装饰纹理只用于背景和边缘，不能遮挡正文、破坏表格对齐或左右5%安全区；业务数据、列数、行数不受风格改变。':'';}
async function loadDesignSource(vault){
 const files=vault.getMarkdownFiles().filter(f=>f.name==='60种小红书图片差异化设计风格.md');
 if(files.length>1)throw Error('请保留一份60种小红书图片差异化设计风格.md');
 if(files.length){const text=await vault.read(files[0]);return {catalog:parseDesignCatalog(text),features:parseStyleFeatures(text),source:files[0].path};}
 const defaults=require('./default-design-catalog.json');return {...defaults,source:'插件内置默认风格库'};
}
module.exports={loadDesignSource,parseStyleFeatures,parseDesignCatalog,createDesignPlans,designVariableInstruction};
