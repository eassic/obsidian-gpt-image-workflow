import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {JSDOM} from 'jsdom';
import {readComposerAttachments} from '../src/runtime/attachment-reader.mjs';
function read(html){
 const {window}=new JSDOM(html);for(const e of window.document.querySelectorAll('*'))e.getBoundingClientRect=()=>({width:e.closest('[hidden]')?0:160,height:e.closest('[hidden]')?0:40,top:10});
 return JSON.parse(JSON.stringify(vm.runInNewContext('('+readComposerAttachments.toString()+')()', {document:window.document,getComputedStyle:window.getComputedStyle.bind(window)})));
}
test('new span document cards at top of screen are accepted, title and text are deduplicated',()=>{
 const state=read('<form data-chatgpt-composer><span><span title="upload-123-prompt.txt">upload-123-prompt.txt</span><span>Document</span></span><div contenteditable="true"></div></form>');
 assert.deepEqual(state,{images:0,names:['upload-123-prompt.txt'],busy:false});
});
test('historical message cards and hidden home composer cannot count as current upload',()=>{
 const state=read('<span title="history.txt">history.txt</span><form hidden><span title="hidden.txt">hidden.txt</span><div contenteditable="true"></div></form><form data-chatgpt-composer><div contenteditable="true">prompt mentions fake.txt</div><img src="blob:image1"><span title="real.txt">real.txt</span><span role="progressbar"></span></form>');
 assert.deepEqual(state,{images:1,names:['real.txt'],busy:true});
});
test('empty composer does not accept attachments from conversation',()=>{assert.deepEqual(read('<span title="history.txt">history.txt</span><form><div contenteditable="true"></div></form>'),{images:0,names:[],busy:false});});
