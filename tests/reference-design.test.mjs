import {test} from 'node:test';
import assert from 'node:assert/strict';
import {designAnalysisPrompt,parseDesignAnalysis,designInstruction} from '../src/runtime/reference-design.mjs';
test('design plan is bound to current image and requires concrete preserved features',()=>{
 const task={number:2,referencePaths:['/current.png']};
 assert.match(designAnalysisPrompt(task,[{number:1,preserve:['旧布局']}]),/current.png/);
 const plan={number:2,observed:['黑色方正网格','标题左侧对齐','表头浅色底纹'],preserve:['标题左侧对齐','黑色方正网格'],innovate:{background:'暖灰色细点底纹',palette:'深棕与暖橙配色',typography:'直立粗体中文标题',table:'细线浅橙色表头'},avoid:['上一张蓝色波浪']};
 assert.deepEqual(parseDesignAnalysis(JSON.stringify(plan),2),plan);
 assert.throws(()=>parseDesignAnalysis(JSON.stringify(plan),3),/编号不匹配/);
 assert.throws(()=>parseDesignAnalysis(JSON.stringify({...plan,preserve:[]}),2));
 assert.match(designInstruction(plan),/黑色方正网格/);
});
