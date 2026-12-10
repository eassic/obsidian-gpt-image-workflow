import path from 'node:path';
export function designAnalysisPrompt(task, previous = []) {
  return `现在只分析本条消息的${task.referencePaths.length}张附件（${task.referencePaths.map(p=>path.basename(p)).join("、")}），不要生成图片。每张附件都必须单独观察并说明其贡献，融合各图的结构特征生成一张图，禁止只分析第一张。历史图片不是当前参考。为图片编号${task.number}制定可执行设计说明。
只输出JSON：{"number":${task.number},"observed":["当前附件可见特征，至少3项"],"preserve":["必须保留的具体结构特征，2到3项"],"innovate":{"background":"具体背景方案","palette":"具体主辅颜色","typography":"具体字体字重方案","table":"具体线条、表头、行底色方案"},"avoid":["不得沿用的历史设计组合"]}。
保留标题布局、标题块形状、网格风格或比例关系等可辨识特征；创新只能在保留项基础上进行，不能全部推翻。表格字段与行列数以本条独立正文为准，不从参考图或历史任务继承。左右5%安全区优先。不要复制旧文字、旧数据、纸张褶皱或摄影质感。不要泛泛写参考当前图、重新设计、简洁美观，要写实际观察和具体方案。不得把所有图变成蓝色渐变加底部波浪。
本图已选设计变量（覆盖参考图冲突样式，保留项须避开冲突）：${JSON.stringify(task.designVariables||{})}\n本图正文（只用于确定字段与行列数）：${task.exactText || "以随后提供的独立正文为准"}\n附加提示词（优先于模板和参考图，保留项不得与之冲突）：${task.additionalPrompt || "无"}\n前面编号的设计方案仅用于避免重复，不是本图参考：${JSON.stringify(previous.slice(-3).map(p=>({number:p.number,preserve:p.preserve,innovate:p.innovate})))}`;
}
export function parseDesignAnalysis(text, number) {
  const match=String(text).match(/\{[\s\S]*\}/);
  const value=JSON.parse(match?.[0] || '{}');
  const strings=(a,min,max=Infinity)=>Array.isArray(a)&&a.length>=min&&a.length<=max&&a.every(x=>typeof x==='string'&&x.trim().length>=4);
  const errors=[];
  if(value.number!==number)errors.push(`编号不匹配：编号应为${number}，实际为${value.number}`);
  if(!strings(value.observed,3))errors.push('observed需至少3项有效观察');
  if(!strings(value.preserve,2,3))errors.push('preserve需2到3项保留特征');
  if(!strings(value.avoid,1))errors.push('avoid需至少1项避免重复说明');
  for(const key of ['background','palette','typography','table'])if(typeof value.innovate?.[key]!=='string'||value.innovate[key].trim().length<4)errors.push('innovate.'+key+'缺失或为空');
  if(errors.length)throw new Error('参考图设计说明校验失败：'+errors.join('；')+'；保留会话和原始回复');
  return value;
}
export function designInstruction(plan) {
  return '\n\n【当前附件专属设计说明；视觉执行以此为准，业务字段规则不变】\n'+JSON.stringify(plan,null,2)+'\n必须能从成品辨认上述保留项；创新项不能覆盖保留项。只生成当前编号1张图片，不输出分析。';
}
