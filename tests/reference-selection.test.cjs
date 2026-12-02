const {test}=require('node:test');const assert=require('node:assert/strict');const {selectReferences}=require('../src/reference-selection');
const files=Array.from({length:23},(_,i)=>'image-'+(i+1)+'.png');
test('5 outputs upload 5 references and persistent cursor wraps without duplicates',()=>{
 const options={count:5,referenceInputMode:'folder',referenceFolder:'images'};const progress={};
 const first=selectReferences(files,options,progress);assert.deepEqual(first.files,files.slice(0,5));progress[first.key]={next:first.next};
 const restored=JSON.parse(JSON.stringify(progress));const second=selectReferences(files,options,restored);assert.deepEqual(second.indices,[6,7,8,9,10]);
 restored[first.key]={next:20};assert.deepEqual(selectReferences(files,options,restored).indices,[21,22,23,1,2]);
});
test('10 output selection advances to 11, previews do not mutate progress, manual lists are not truncated',()=>{
 const progress={};const options={count:10,referenceInputMode:'upload'};const first=selectReferences(files,options,progress);assert.equal(first.files.length,10);assert.deepEqual(progress,{});progress[first.key]={next:first.next};assert.deepEqual(selectReferences(files,options,progress).files,files.slice(10,20));
 const normalized=require('../src/workflow').normalizeOptions({referencePaths:files});assert.equal(normalized.referencePaths.length,23);
});
test('short pools upload only available unique files, template mode pins first and rotates sources',()=>{
 assert.equal(selectReferences(files.slice(0,3),{count:5}).files.length,3);
 const o={count:2,countMode:'source-minus-template'};const a=selectReferences(files,o);const b=selectReferences(files,o,{[a.key]:{next:a.next}});assert.deepEqual(a.indices,[1,2,3]);assert.deepEqual(b.indices,[1,4,5]);assert.throws(()=>selectReferences(files,{...o,count:10}),/9张/);
});
test('worker does not add prompt attachments or blindly retry uploads',()=>{
 const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../src/runtime/gpt-image-chatgpt-worker.mjs'),'utf8');assert.ok(source.includes('state.names.includes(expectedFilename)')); assert.ok(source.includes('options.referenceImages.length < 10'));assert.ok(!source.includes('attempt <= 2'));assert.ok(source.includes('新对话仍有残留附件'));
});
