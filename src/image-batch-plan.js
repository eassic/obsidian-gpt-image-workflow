const { buildImagePrompt } = require("./workflow");
const { imageWindow, MAX_IMAGES_PER_ROUND } = require("./runtime/image-window.cjs");
function createImageTasks(options, items, references) {
  return items.map((item, index) => {
    let referencePaths = [];
    if (references.length) {
      referencePaths = [references[index % references.length]];
    }
    const renderItem = referencePaths.length && options.countMode !== "source-minus-template" && options.referenceRoleMode !== "template-and-style-source" ? { ...item, imagePrompt: [
      "当前唯一参考图只提供设计灵感，不是需要复刻的模板。忽略历史参考图和历史成品；每张都要重新设计，不是上一张的换色或改字版本。",
      "先理解当前参考图的标题对齐与字形、副标题容器形状、背景与外框、表头网格和行底纹；只借鉴其中1到2项抽象设计思路，不复制具体底纹、装饰位置或整套构图。不要输出分析文字，直接生成图片。",
      "原创改造为硬性要求：在参考图基础上重新设计背景样式和主辅配色；另外从标题排版、副标题形状、外框装饰、表头行底纹中至少重设计两项。保持与该参考图的设计关联，但一眼能看出是新的设计，不能仅更换颜色或文字。",
      "允许新增适合当前内容的几何、点阵、细线或简洁渐变元素，重新组织位置、密度和留白。不要整批统一为胶囊副标题、灰白条纹表格、底部波浪，也不要挪用其他编号的视觉骨架。",
      "固定字段、行数、新正文、安全留白和禁用内容优先。参考图旧标题、旧文字与旧数据全部替换。不要使用文案策划阶段未观察参考图时预设的配色或布局；在本次生图时结合当前参考图原创设计。",
    ].join("\n") } : item;
    return { number: index + 1, title: item.title, exactText: item.exactText, referencePaths: referencePaths.filter(Boolean), prompt: buildImagePrompt({ ...options, count: 1, visualSeed: (Number(options.visualSeed) || 0) + index }, [renderItem], referencePaths.length).replace("【图片 1】", "【图片 " + (index + 1) + "】") };
  });
}
function planImageRounds(imageTasks) {
  return Array.from({ length: Math.ceil(imageTasks.length / MAX_IMAGES_PER_ROUND) }, (_, i) => ({ round: i + 1, ...imageWindow({ imageTasks }, i * MAX_IMAGES_PER_ROUND) }));
}
module.exports = { createImageTasks, planImageRounds };
