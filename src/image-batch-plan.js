const { buildImagePrompt } = require("./workflow");
const { imageWindow, MAX_IMAGES_PER_ROUND } = require("./runtime/image-window.cjs");
function createImageTasks(options, items, references) {
  return items.map((item, index) => {
    let referencePaths = [];
    if (references.length) {
      if (options.countMode === "source-minus-template") referencePaths = [references[0], references[index + 1]];
      else if (options.referenceRoleMode === "template-and-style-source") referencePaths = references;
      else referencePaths = [references[index % references.length]];
    }
    const renderItem = referencePaths.length && options.countMode !== "source-minus-template" && options.referenceRoleMode !== "template-and-style-source" ? { ...item, imagePrompt: "视觉绑定：只借鉴本任务对应参考图的背景配色、字体层级、标题构图和表格线条，保留其独立视觉特征。不要使用文案阶段随机配色覆盖对应参考图，也不要套用其他编号的模板。固定表格结构、行数和新正文优先于参考图旧结构与旧文字；不复制参考图的数据、旧表头或底部优势区。" } : item;
    return { number: index + 1, title: item.title, exactText: item.exactText, referencePaths: referencePaths.filter(Boolean), prompt: buildImagePrompt({ ...options, count: 1, visualSeed: (Number(options.visualSeed) || 0) + index }, [renderItem], referencePaths.length).replace("【图片 1】", "【图片 " + (index + 1) + "】") };
  });
}
function planImageRounds(imageTasks) {
  return Array.from({ length: Math.ceil(imageTasks.length / MAX_IMAGES_PER_ROUND) }, (_, i) => ({ round: i + 1, ...imageWindow({ imageTasks }, i * MAX_IMAGES_PER_ROUND) }));
}
module.exports = { createImageTasks, planImageRounds };
