const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const flow = require('../src/workflow');

test('allow external output paths, reject ambiguous drive paths and incorrect copy batches', () => {
  for (const folder of ['../private', 'D:\\other', 'D:/', '//server/share/images']) assert.ok(flow.normalizeOptions({ outputFolder: folder }).outputFolder);
  assert.throws(() => flow.normalizeOptions({ outputFolder: 'D:images' }));
  assert.throws(() => flow.parseCopyItems('{"文案列表":[]}', 1));
  assert.throws(() => flow.parseCopyItems('{"文案列表":[{"正文文案":"正文"}]}', 1));
  const items = flow.parseCopyItems('```json\n{"文案列表":[{"正文文案":"真实文案","图片提示词":"蓝色"}]}\n```', 1);
  assert.match(flow.buildImagePrompt(flow.normalizeOptions({}), items, 0), /真实文案/);
});

test('PNG metadata removal keeps exact image data and refuses malformed files', () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000b49444154789c636000020000050001a5f645400000000049454e44ae426082', 'hex');
  const text = Buffer.from('000000057445587468656c6c6f00000000', 'hex');
  const withText = Buffer.concat([png.subarray(0, 33), text, png.subarray(33)]);
  assert.deepEqual(flow.stripPngMetadata(withText), png);
  assert.throws(() => flow.stripPngMetadata(png.subarray(0, 35)));
  assert.throws(() => flow.stripPngMetadata(Buffer.from('not an image')));
});

test('daily schedules do not catch up or run twice; once schedules run once when overdue', () => {
  const now = new Date(2026, 11, 1, 9, 0);
  assert.equal(flow.scheduleDue({ enabled: true, mode: 'daily', time: '09:00' }, now), true);
  assert.equal(flow.scheduleDue({ enabled: true, mode: 'daily', time: '09:00', lastDay: '2026-12-1' }, now), false);
  assert.equal(flow.scheduleDue({ enabled: true, mode: 'daily', time: '08:59' }, now), false);
  assert.equal(flow.scheduleDue({ enabled: false, mode: 'daily', time: '09:00' }, now), false);
  assert.equal(flow.scheduleDue({ enabled: true, mode: 'once', runAt: new Date(now - 60000).toISOString() }, now), true);
  assert.equal(flow.scheduleDue({ enabled: true, mode: 'once', runAt: now.toISOString(), lastRun: now.toISOString() }, now), false);
});

const originalLoad = Module._load;
class StubPlugin {}
Module._load = function(name, ...args) {
  if (name === 'obsidian') return { Plugin: StubPlugin, ItemView: class {}, PluginSettingTab: class {}, Setting: class {}, Notice: class {}, TFile: class {}, normalizePath: s => s.replace(/\\/g, '/') };
  return originalLoad.call(this, name, ...args);
};
const Plugin = require('../src/main');
Module._load = originalLoad;

test('two-stage task writes prompts and result, malformed response stops before image stage and pauses queue', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'gpt-web-obsidian-test-'));
  const plugin = new Plugin();
  plugin.app = { vault: { create: async (file, text) => fs.writeFile(path.join(root, file), text) } };
  plugin.root = () => root; plugin.persist = async () => {}; plugin.refresh = () => {};
  const job = { id: 'success', title: '检查任务', options: flow.normalizeOptions({ stripMetadata: false }), references: [], context: '仅本次笔记', status: 'queued' };
  plugin.state = { queue: [job] };
  const modes = [];
  plugin.runWorker = async (job, mode, payload) => {
    modes.push(mode);
    if (mode === 'copy') { assert.match(payload.copyPrompt, /仅本次笔记/); return { copyResponse: '{"文案列表":[{"正文文案":"正文","图片提示词":"简洁排版"}]}' }; }
    for (const output of payload.outputFiles) await fs.writeFile(output, Buffer.alloc(30));
    return { outputFilePaths: payload.outputFiles };
  };
  await plugin.drain();
  assert.equal(job.status, 'succeeded'); assert.deepEqual(modes, ['copy', 'image']);
  const report = await fs.readFile(path.join(job.outputPath, '结果.md'), 'utf8');
  assert.match(report, /file:/); assert.match(report, /正文/);
  const externalRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'gpt-web-external-output-'));
  const external = { ...job, id: 'outside-vault', outputPath: undefined, copyComplete:false, imagePaths:[], imageHashes:[], status: 'queued', options: flow.normalizeOptions({ stripMetadata: false, outputFolder: externalRoot }) };
  plugin.state.queue = [external];
  await plugin.drain();
  assert.equal(external.status, 'succeeded');
  assert.equal(path.dirname(external.outputPath), path.join(root, 'GPT网页批量生图'));
  assert.equal(path.dirname(external.imagePaths[0]), externalRoot);
  assert.match(path.basename(external.imagePaths[0]), /^\d{8}-\d{6}(-\d+)?\.png$/);
  assert.deepEqual(await fs.readdir(externalRoot), [path.basename(external.imagePaths[0])]);
  assert.match(path.basename(external.outputPath), /^图片生成-生成1张图-/);
  const externalReport = await fs.readFile(path.join(external.outputPath, '结果.md'), 'utf8');
  assert.match(externalReport, /file:/);
  await fs.access(external.imagePaths[0]);
  await assert.rejects(fs.access(path.join(external.outputPath, 'image-1.png')));
  await plugin.deleteQueueItem(external.id);
  assert.equal(plugin.state.queue.length, 0);
  await fs.access(external.imagePaths[0]);
  await assert.rejects(fs.access(path.join(external.outputPath, 'image-1.png')));
  const failed = { ...job, id: 'failure', copyComplete:false, status: 'queued' };
  const next = { ...job, id: 'waiting', status: 'queued' };
  plugin.state.queue = [failed, next];
  plugin.runWorker = async (job, mode) => { assert.equal(mode, 'copy'); return { copyResponse: '{}' }; };
  await plugin.drain();
  assert.equal(failed.status, 'failed'); assert.equal(next.status, 'queued'); assert.equal(plugin.paused, true);
});

test('readable task names and concrete table validation reject placeholder data before images', () => {
  assert.equal(flow.taskFolderName({count:5,notePaths:['目录/公司转让-设计资源表格-分行业.md']},new Date('2026-12-01T00:00:00Z')), '图片生成-生成5张图-公司转让-设计资源表格-分行业-20261201');
  const text = '科技公司转让\n地区｜公司名称｜年限｜注册资金｜转让价\n' + Array.from({length:10},(_,i)=>`深圳｜深圳**科技有限公司｜${2011+i}年｜100万｜3500`).join('\n') + '\n可迁出｜资料齐全';
  const json = body => JSON.stringify({文案列表:[{正文文案:body,图片提示词:'平面表格'}]});
  assert.equal(flow.parseCopyItems(json(text),1,{requireConcreteTableData:true}).length,1);
  assert.throws(()=>flow.parseCopyItems(json(text.replace('3500','待核实')),1,{requireConcreteTableData:true}));
  assert.throws(()=>flow.parseCopyItems(json(text.replace('3500','1500')),1,{requireConcreteTableData:true}));
});

test('queue removal stops active worker; clearing history retains waiting and running tasks', async () => {
  const plugin = new Plugin(); plugin.persist = async () => {}; plugin.refresh = () => {};
  let stopped = 0; plugin.child = { kill: () => { stopped++; } };
  plugin.state = { queue: [{ id: 'active', status: 'running' }, { id: 'waiting', status: 'queued' }, { id: 'failed', status: 'failed' }, { id: 'done', status: 'succeeded' }] };
  await plugin.clearFinishedQueueItems();
  assert.deepEqual(plugin.state.queue.map(job => job.id), ['active', 'waiting']);
  await plugin.deleteQueueItem('active');
  assert.equal(stopped, 1); assert.equal(plugin.paused, true);
  assert.deepEqual(plugin.state.queue.map(job => job.id), ['waiting']);
  await plugin.deleteQueueItem('waiting'); assert.equal(plugin.state.queue.length, 0);
});

test('image prompt enforces both safe margins after custom template and filenames use download time', () => {
  const prompt = flow.buildImagePrompt({imageTemplate:'全宽表格'},[{imagePrompt:'贴边排版',exactText:'内容'}],0);
  assert.match(prompt, /左侧 5% 和右侧 5%/);
  assert.match(prompt, /不得出现任何文字、表格边框或表格线/);
  assert.ok(prompt.indexOf('强制版式限制') > prompt.indexOf('贴边排版'));
  assert.equal(flow.imageFileStem(new Date('2026-12-01T10:12:34Z')), '20261201-181234');
});

test('folder reference reservation persists exact 5-file batches and preview consumes nothing', async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'reference-round-robin-'));
  for (let i=1;i<=12;i++) await fs.writeFile(path.join(folder,String(i).padStart(2,'0')+'.png'), 'fixture');
  await fs.writeFile(path.join(folder,'ignore.txt'),'not an image');
  const plugin = new Plugin(); plugin.state = {};
  const options = flow.normalizeOptions({generationMode:'reference-guided',referenceInputMode:'folder',referenceFolder:folder,count:5});
  assert.equal((await plugin.references(options)).length,5);assert.equal(plugin.state.referenceProgress,undefined);
  const first = await plugin.references(options,true);assert.equal(first.length,5);
  plugin.state = JSON.parse(JSON.stringify(plugin.state));
  const second = await plugin.references(options,true);assert.match(second[0], /06.png$/);assert.equal(new Set([...first,...second]).size,10);
  assert.deepEqual(plugin.state.lastReferenceSelection.indices,[6,7,8,9,10]);
  await fs.rm(folder,{recursive:true});
});

test('five-image batch reuses copy conversation and publishes five distinct PNG files', async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'batch-images-'));const plugin=new Plugin();plugin.root=()=>root;plugin.persist=async()=>{};plugin.refresh=()=>{};plugin.app={vault:{create:async(f,text)=>fs.writeFile(path.join(root,f),text)}};
 const job={id:'batch',title:'batch',options:flow.normalizeOptions({count:5,stripMetadata:false,deleteChatsAfterDownload:false}),references:['a','b','c','d','e'],context:'source',status:'queued'};plugin.state={queue:[job]};let copies=0,images=0;
 plugin.runWorker=async(j,mode,payload)=>{if(mode==='copy'){copies++;return {conversationUrl:'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111',copyResponse:JSON.stringify({文案列表:Array.from({length:5},(_,i)=>({正文文案:'正文'+i,图片提示词:'视觉'+i}))})};}images++;assert.equal(payload.batchMode,true);assert.equal(payload.conversationUrl,job.copyConversationUrl);assert.equal(payload.outputFiles.length,5);for(let i=0;i<5;i++)await fs.writeFile(payload.outputFiles[i],Buffer.alloc(30,i));return{outputFilePaths:payload.outputFiles,conversationUrl:payload.conversationUrl};};
 await plugin.drain();assert.equal(job.status,'succeeded');assert.equal(copies,1);assert.equal(images,1);assert.equal(new Set(job.imagePaths).size,5);
});

test('chat cleanup refuses missing or duplicate local images before invoking deletion', async()=>{const plugin=new Plugin();let calls=0;plugin.runWorker=async()=>{calls++;return {deleted:[]}};plugin.persist=async()=>{};await assert.rejects(plugin.cleanupTaskConversations({options:{count:2},imagePaths:[]}),/数量/);assert.equal(calls,0);});

test('cleanup finds user-renamed image by saved hash and deletes only after validation', async()=>{const crypto=require('node:crypto');const root=await fs.mkdtemp(path.join(os.tmpdir(),'renamed-artifact-'));const bytes=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(200)]);const renamed=path.join(root,'sph-renamed.png');await fs.writeFile(renamed,bytes);const plugin=new Plugin();plugin.persist=async()=>{};let calls=0;plugin.runWorker=async(j,mode)=>{assert.equal(mode,'cleanup');calls++;return{deleted:['owned-id']}};const job={options:{count:1},imagePaths:[path.join(root,'original.png')],imageHashes:[crypto.createHash('sha256').update(bytes).digest('hex')],conversationUrls:['owned']};await plugin.cleanupTaskConversations(job);assert.equal(calls,1);assert.equal(job.imagePaths[0],renamed);});

test('ten requested images receive ten distinct assigned background treatments',()=>{const items=Array.from({length:10},(_,i)=>({imagePrompt:'设计',exactText:'文案'+i}));const prompt=flow.buildImagePrompt({visualSeed:3},items,0);const variants=[...prompt.matchAll(/本张背景方案：([^\n]+)/g)].map(m=>m[1]);assert.equal(variants.length,10);assert.equal(new Set(variants).size,10);assert.match(prompt,/左侧 5% 和右侧 5%/);});

test('normal copy stage receives no references, image stage receives all selected references',async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'reference-stage-'));const plugin=new Plugin();plugin.root=()=>root;plugin.persist=async()=>{};plugin.refresh=()=>{};plugin.app={vault:{create:async(f,t)=>fs.writeFile(path.join(root,f),t)}};const job={id:'stage',title:'stage',options:flow.normalizeOptions({stripMetadata:false,deleteChatsAfterDownload:false}),references:['selected.png'],context:'note',status:'queued'};plugin.state={queue:[job]};plugin.runWorker=async(j,mode,payload)=>{if(mode==='copy'){assert.deepEqual(payload.referenceFiles,[]);return{conversationUrl:'https://chatgpt.com/c/11111111-1111-1111-1111-111111111111',copyResponse:JSON.stringify({文案列表:[{正文文案:'数据',图片提示词:'布局'}]})}};assert.deepEqual(payload.referenceFiles,['selected.png']);assert.equal(payload.referencesAlreadyInConversation,false);for(const f of payload.outputFiles)await fs.writeFile(f,Buffer.alloc(30));return{outputFilePaths:payload.outputFiles};};await plugin.drain();assert.equal(job.status,'succeeded');});

test('concrete table accepts original-template founding-year label while retaining numeric checks',()=>{const body='地区｜公司名称｜成立年份｜注册资金｜转让价\n'+Array.from({length:10},(_,i)=>'深圳｜深圳**科技有限公司｜'+(2011+i)+'年｜100万｜3500').join('\n');const encode=text=>JSON.stringify({文案列表:[{正文文案:text,图片提示词:'设计'}]});assert.equal(flow.parseCopyItems(encode(body),1,{requireConcreteTableData:true}).length,1);assert.throws(()=>flow.parseCopyItems(encode(body.replace('3500','待核实')),1,{requireConcreteTableData:true}));});

test('explicit per-image design is not overridden by a conflicting assigned background',()=>{const item={imagePrompt:'浅蓝到冷白渐变背景，藏蓝主色',exactText:'原始具体数字：3500'};const prompt=flow.buildImagePrompt({visualSeed:8},[item],0);assert.ok(prompt.includes(item.imagePrompt));assert.ok(prompt.includes(item.exactText));assert.ok(!prompt.includes('本张背景方案：浅玫瑰灰'));assert.match(prompt,/左侧 5% 和右侧 5%/);});

test('image and text share one drain: a second start cannot run GPT concurrently',async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'gpt-shared-queue-'));const p=new Plugin();p.root=()=>root;p.persist=async()=>{};p.refresh=()=>{};p.app={vault:{create:async(file,text)=>fs.writeFile(path.join(root,file),text)}};let release;const gate=new Promise(r=>release=r),events=[];p.runTextJob=async j=>{events.push('text-start');await gate;events.push('text-end');j.status='succeeded';};p.runWorker=async(j,mode,payload)=>{events.push('image-'+mode);if(mode==='copy')return{copyResponse:'{"文案列表":[{"正文文案":"正文","图片提示词":"设计"}]}'};for(const f of payload.outputFiles)await fs.writeFile(f,Buffer.alloc(30));return{outputFilePaths:payload.outputFiles};};const text={id:'text',kind:'text',status:'queued'},image={id:'image',title:'image',status:'queued',options:flow.normalizeOptions({stripMetadata:false}),context:'notes',references:[]};p.state={queue:[text,image]};const first=p.drain();await new Promise(r=>setTimeout(r,20));await p.drain();assert.deepEqual(events,['text-start']);assert.equal(image.status,'queued');release();await first;for(let i=0;i<100&&image.status!=='succeeded';i++)await new Promise(r=>setTimeout(r,10));assert.equal(image.status,'succeeded');assert.deepEqual(events,['text-start','text-end','image-copy','image-image']);await fs.rm(root,{recursive:true,force:true});});

test('project mode stores task artifacts and image indexes inside the project while keeping PNGs in external root',async()=>{const root=await fs.mkdtemp(path.join(os.tmpdir(),'gpt-project-route-')),external=await fs.mkdtemp(path.join(os.tmpdir(),'gpt-project-png-'));const p=new Plugin();p.root=()=>root;p.persist=async()=>{};p.refresh=()=>{};p.app={vault:{getAbstractFileByPath:file=>require('node:fs').existsSync(path.join(root,file))?{path:file}:null,createFolder:async folder=>fs.mkdir(path.join(root,folder),{recursive:true}),create:async(file,text)=>fs.writeFile(path.join(root,file),text),modify:async(file,text)=>fs.writeFile(path.join(root,file.path),text)}};const job={id:'project',title:'example',status:'queued',options:flow.normalizeOptions({projectRoot:'项目/公司转让',outputFolder:external,stripMetadata:false,deleteChatsAfterDownload:false}),context:'rules',references:[]};p.state={projectLayoutEnabled:true,projectRoot:'项目/公司转让',queue:[job]};p.runWorker=async(j,mode,payload)=>{if(mode==='copy')return{copyResponse:'{"文案列表":[{"标题":"A","正文文案":"具体文案","图片提示词":"视觉"}]}'};for(const f of payload.outputFiles)await fs.writeFile(f,Buffer.alloc(30));return{outputFilePaths:payload.outputFiles};};await p.drain();assert.equal(job.status,'succeeded',job.error);assert.equal(path.dirname(job.outputPath),path.join(root,'项目/公司转让/04-任务记录/图片生成'));assert.equal(path.dirname(job.imagePaths[0]),external);assert.equal((await fs.readdir(external)).length,1);assert.ok(job.assetIndexPaths[0].startsWith('项目/公司转让/05-数据库/图片索引/'));await fs.rm(root,{recursive:true,force:true});await fs.rm(external,{recursive:true,force:true});});
test('project template selection isolates fiscal output from company-transfer output',async()=>{const p=new Plugin();p.persist=async()=>{};p.refresh=()=>{};p.liveOptions=async o=>o;p.state={projectLayoutEnabled:true,projectRoot:'项目/公司转让',projectOutputFolders:{'项目/公司转让':'I:/company-images'},preferredOutputFolder:'I:/company-images',options:{},templates:[{id:'fiscal',options:{projectRoot:'项目/财税知识分享'}},{id:'company',options:{projectRoot:'项目/公司转让'}}]};await p.selectTemplate('fiscal');assert.equal(p.state.options.outputFolder,'项目/财税知识分享/03-成品/图片');await p.selectTemplate('company');assert.equal(p.state.options.outputFolder,'I:/company-images');});
test('database initialization uses configured moved database path',async()=>{const p=new Plugin();p.state={databaseVersion:1,projectLayoutEnabled:true,projectRoot:'项目/公司转让',imageDatabasePath:'项目/公司转让/05-数据库/图片工作流.base'};const queried=[];p.app={vault:{getAbstractFileByPath:path=>{queried.push(path);return{path}},createFolder:async()=>{throw Error('unexpected folder')},create:async()=>{throw Error('unexpected file')}}};await p.ensureDatabase();assert.ok(queried.includes(p.state.imageDatabasePath));});
