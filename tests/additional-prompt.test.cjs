const {test}=require('node:test');const assert=require('node:assert/strict');const f=require('../src/workflow');const {createImageTasks}=require('../src/image-batch-plan');
const options={tableSchema:'shenzhen-resource-9',prompt:'背景增加科技商务UI元素。表格列数设置为5到7列。',count:1,tableMinRows:15,tableMaxRows:20,imageTemplate:'表格严格固定9列及顺序：序号｜区域｜行业方向｜成立年限｜纳税人类型｜票据情况｜银行情况｜异常记录｜区间。正文按估值规则。'};
const text='科技公司资源表\n序号｜区域｜行业方向｜成立年限｜区间\n'+Array.from({length:15},(_,i)=>`${i+1}｜福田｜科技｜1年｜3500-4000`).join('\n');
const response=t=>JSON.stringify({文案列表:[{标题:'科技公司资源表',正文文案:t,图片提示词:'清晰表格'}]});
test('resolve task before copy and images without altering template',()=>{
 const copy=f.buildCopyPrompt(options,options.imageTemplate);assert.ok(!copy.includes('固定9列'));assert.match(copy,/5到7列/);assert.match(copy,/最高优先级/);
 const items=f.parseCopyItems(response(text),1,options);assert.match(items[0].exactText,/深圳3500起/);
 const task=createImageTasks(options,items,['current.png'])[0];assert.match(task.prompt,/5到7列/);assert.match(task.prompt,/科技商务UI/);assert.ok(!task.prompt.includes('固定9列'));assert.equal(task.additionalPrompt,options.prompt);assert.match(options.imageTemplate,/固定9列/);
});
test('column override removed when extra prompt cleared; conflicting copy is regenerated only for its number',async()=>{
 const resolved=f.effectiveOptions(options);assert.equal(resolved.tableMaxColumns,7);assert.equal(f.effectiveOptions({...resolved,prompt:''}).tableMaxColumns,undefined);
 const {repairCopy}=require('../src/copy-repair');let calls=0;
 const result=await repairCopy(response(text.replace('序号｜区域｜行业方向｜成立年限｜区间','序号｜区域｜行业方向｜成立年限｜纳税人类型｜票据情况｜银行情况｜异常记录｜区间')),options,async(p,n)=>{calls++;assert.equal(n,1);assert.match(p,/5到7列/);return response(text);},async()=>{});assert.equal(calls,1);assert.equal(result.length,1);
});
test('five to seven accepts 5,6,7 columns and rejects 8,9',()=>{
 for(let n=5;n<=9;n++) {const extra=['纳税人类型','票据情况','银行情况','异常记录'].slice(0,n-5);const vals=['小规模','未开票','基本户未开','正常无异常'].slice(0,n-5);let t=text.replace('成立年限｜区间','成立年限｜'+(extra.length?extra.join('｜')+'｜':'')+'区间').replaceAll('1年｜3500','1年｜'+(vals.length?vals.join('｜')+'｜':'')+'3500');if(n<=7)assert.equal(f.parseCopyItems(response(t),1,options).length,1);else assert.throws(()=>f.parseCopyItems(response(t),1,options),/5到7列/);}
});
