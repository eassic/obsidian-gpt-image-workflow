const { buildImagePrompt } = require("./workflow");
const { imageWindow, MAX_IMAGES_PER_ROUND } = require("./runtime/image-window.cjs");
function createImageTasks(options, items, references) {
  return items.map((item, index) => {
    let referencePaths = [];
    if (references.length) {
      referencePaths = [references[index % references.length]];
    }
    const renderItem = referencePaths.length && options.countMode !== "source-minus-template" && options.referenceRoleMode !== "template-and-style-source" ? { ...item, imagePrompt: [
      "当前参考图是本张视觉设计的唯一依据，历史生成图不是模板。这是一张重新设计的独立图片，不是上一张的换色或改字版本。",
      "先观察当前附件的五项版式特征：标题对齐与字形、副标题容器形状、画布底纹与外框、表头和网格线、行底纹与强调方式；直接在本张成品中体现这些特征，不要输出分析文字。不得把它们统一改造成胶囊副标题、渐变表头、灰色斑马纹加底部波浪的固定组合。",
      "只有当前参考图本身出现的装饰才可借鉴；当前图没有波浪、胶囊、卡片或阴影时，不得从上一张继承。保留当前图的布局差异，而不只是提取配色。",
      "固定字段、行数、新正文、安全留白和禁用内容优先于旧参考图；适配表格列数但不把整张画面的标题和背景重置为统一模板。参考图旧文字与旧数据全部替换。",
      "不要使用文案策划阶段未观察参考图时给出的任何配色或布局。当前图的标题字形、底色、外框和网格才是视觉依据；新正文在下方逐字提供。",
    ].join("\n") } : item;
    return { number: index + 1, title: item.title, exactText: item.exactText, referencePaths: referencePaths.filter(Boolean), prompt: buildImagePrompt({ ...options, count: 1, visualSeed: (Number(options.visualSeed) || 0) + index }, [renderItem], referencePaths.length).replace("【图片 1】", "【图片 " + (index + 1) + "】") };
  });
}
function planImageRounds(imageTasks) {
  return Array.from({ length: Math.ceil(imageTasks.length / MAX_IMAGES_PER_ROUND) }, (_, i) => ({ round: i + 1, ...imageWindow({ imageTasks }, i * MAX_IMAGES_PER_ROUND) }));
}
module.exports = { createImageTasks, planImageRounds };
