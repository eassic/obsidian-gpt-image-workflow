export function buildImageGenerationSubmissionPrompt({ prompt, imageCount, attachedReferenceImageCount, attachedPromptFileCount, referenceRoleMode }) {
  const count = Math.max(1, Math.floor(Number(imageCount) || 1));
  let reference = '本次无参考图，请从零生成。';
  if (attachedReferenceImageCount > 0) {
    if (referenceRoleMode === 'template-and-content-source') reference = '第 1 张参考图只提供版式。第 2 张起分别提供各张输出图的文字内容，图片 i 对应参考图 i+1。不要把所有来源图内容合并在同一张图，也不要反复套用第 2 张图的内容。';
    else if (referenceRoleMode === 'template-and-style-source') reference = '第 1 张参考图为场景/版式模板，第 2 张及其余参考图为样式来源。所有输出共用这些参考图，实际文字和数据严格使用本次图片提示词中的新文案。';
    else reference = `参考图按序对应输出图；参考图少于 ${count} 张时循环对应，多余参考图忽略。`;
  }
  return [
    `请使用图像生成工具生成 ${count} 个独立 PNG 图片文件，每次 1 张，分 ${count} 次生成。直接出图，不要只描述，不要拼图、长图、九宫格。`,
    attachedPromptFileCount > 0 ? '请完整读取所附生图提示词文本文件，并严格执行其中的图文要求。' : '',
    '下面每个【图片 N】是一项独立生图任务。每次只把当前编号的视觉要求和正文用于一张图片，按编号依次生成；不要把不同编号的内容放进同一张画布。',
    reference, prompt,
  ].filter(Boolean).join('\n\n');
}
