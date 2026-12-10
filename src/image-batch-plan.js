const { buildImagePrompt, referencesPerImage } = require("./workflow");
const { imageWindow, MAX_IMAGES_PER_ROUND } = require("./runtime/image-window.cjs");
function createImageTasks(options, items, references) {
  return items.map((item, index) => {
    let referencePaths = [];
    if (references.length) {
      referencePaths = Array.from({length:referencesPerImage(options)},(_,n)=>references[(index*referencesPerImage(options)+n)%references.length]);
    }
    const renderItem = referencePaths.length && options.countMode !== "source-minus-template" && options.referenceRoleMode !== "template-and-style-source" ? { ...item, imagePrompt: [
      "当前全部附件是本图的设计基础，历史附件和历史成品不是依据。保留当前各图可辨识的标题布局、表格设计特点和布局比例；不要照搬旧文字。",
      "先识别标题对齐与字形、副标题容器形状、网格及背景。根据本轮已核验的设计说明保留2到3个具体结构特征，再创新背景样式和主辅配色、字体字重、线条及强调色。不要把保留项全部推翻。",
      "不套用上一张的标题容器、表格处理和装饰组合。不默认使用蓝色渐变、胶囊副标题或底部波浪。不要使用文案策划阶段未观察参考图时预设的配色或布局。",
      "固定字段、行数、当前正文、安全区和禁用内容优先；参考图仅提供视觉，旧数据全部替换。",
    ].join("\n") } : item;
    return { designVariables: options.designPlans?.[index], additionalPrompt: options.prompt || "", number: index + 1, title: item.title, exactText: item.exactText, referencePaths: referencePaths.filter(Boolean), prompt: require("./design-variables").designVariableInstruction(options.designPlans?.[index]) + buildImagePrompt({ ...options, count: 1, visualSeed: (Number(options.visualSeed) || 0) + index }, [renderItem], referencePaths.length).replace("【图片 1】", "【图片 " + (index + 1) + "】") };
  });
}
function planImageRounds(imageTasks) {
  return Array.from({ length: Math.ceil(imageTasks.length / MAX_IMAGES_PER_ROUND) }, (_, i) => ({ round: i + 1, ...imageWindow({ imageTasks }, i * MAX_IMAGES_PER_ROUND) }));
}
module.exports = { createImageTasks, planImageRounds };
