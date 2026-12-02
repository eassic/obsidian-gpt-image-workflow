import {test} from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';import {JSDOM} from 'jsdom';import {readGeneratedImagesFromDocument} from '../src/runtime/generated-image-reader.mjs';
test('new user attachment blobs are excluded while generated galleries in the same thread remain eligible',()=>{
 const {window}=new JSDOM('<div data-thread-user-message-navigation-content><div data-chatgpt-search-unit-key="id:0:user"><img src="blob:reference" alt="User attachment"></div><div data-response-body><div data-testid="generated-image-gallery"><img src="blob:generated" alt="Generated image 1"></div></div></div><img src="blob:unknown">');
 for(const i of window.document.images){Object.defineProperties(i,{naturalWidth:{value:1024},naturalHeight:{value:1536}});i.getBoundingClientRect=()=>({width:200,height:300});}
 const result=vm.runInNewContext('('+readGeneratedImagesFromDocument.toString()+')()',{document:window.document});assert.equal(result.length,1);assert.equal(result[0].src,'blob:generated');
});

test('cached galleries belonging to another conversation are rejected',()=>{
 const {window}=new JSDOM('<div data-chatgpt-conversation-selection-target="old"><div data-testid="generated-image-gallery"><img src="blob:old"></div></div><div data-chatgpt-conversation-selection-target="current"><div data-testid="generated-image-gallery"><img src="blob:new"></div></div>');
 for(const i of window.document.images){Object.defineProperties(i,{naturalWidth:{value:1024},naturalHeight:{value:1536}});i.getBoundingClientRect=()=>({width:200,height:300});}
 const result=vm.runInNewContext('('+readGeneratedImagesFromDocument.toString()+')()',{document:window.document,location:{pathname:'/c/current'}});assert.equal(result.length,1);assert.equal(result[0].src,'blob:new');
});

test('thumbnail rail outside main gallery exposes all ten originals, including lazy undecoded item',()=>{const {window}=new JSDOM('<div data-testid="generated-image-gallery"><img src="blob:10" alt="Generated image 10"></div>'+Array.from({length:10},(_,i)=>'<button aria-label="Show generated image '+(i+1)+'"><img src="blob:'+(i+1)+'"></button>').join(''));for(const i of window.document.images){Object.defineProperties(i,{naturalWidth:{value:i.src==='blob:10'?0:1086},naturalHeight:{value:i.src==='blob:10'?0:1448}});i.getBoundingClientRect=()=>({width:56,height:56});}const images=vm.runInNewContext('('+readGeneratedImagesFromDocument.toString()+')()',{document:window.document});assert.equal(new Set(images.map(i=>i.src)).size,10);assert.equal(images[0].ordinal,1);});
