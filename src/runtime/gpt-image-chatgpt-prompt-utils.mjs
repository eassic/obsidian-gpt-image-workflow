export function buildImageGenerationSubmissionPrompt({ prompt, imageCount, attachedReferenceImageCount, attachedPromptFileCount, referenceRoleMode }) {
  const count = Math.max(1, Math.floor(Number(imageCount) || 1));
  let reference = '本次无参考图，请从零生成。';
  if (attachedReferenceImageCount > 0) {
    if (referenceRoleMode === 'template-and-content-source') reference = '第 1 张参考图只提供版式。第 2 张起分别提供各张输出图的文字内容，图片 i 对应参考图 i+1。不要把所有来源图内容合并在同一张图，也不要反复套用第 2 张图的内容。';
    else if (referenceRoleMode === 'template-and-style-source') reference = '第 1 张参考图为场景/版式模板，第 2 张及其余参考图为样式来源。所有输出共用这些参考图，实际文字和数据严格使用本次图片提示词中的新文案。';
    else reference = `参考图按序对应输出图；参考图少于 ${count} 张时循环对应，多余参考图忽略。`;
  }
  return [
    `请使用图像生成工具生成 ${count} 个独立 PNG 图片文件，必须在同一条助手回复中完成这 ${count} 张图片。若工具每次只能生成1张，请在本次回复内连续调用图像工具 ${count} 次，一次生成一张，直到全部完成，不要生成第一张后结束，不要等待我回复继续。每张均为独立图片，可呈现为同一回复中的多图缩略图画廊。直接出图，不要只描述，不要把多张内容合成一张拼图、长图或九宫格。完成前核对实际生成的独立图片数量。`,
    attachedPromptFileCount > 0 ? '请完整读取所附生图提示词文本文件，并严格执行其中的图文要求。' : '',
    reference, prompt,
  ].filter(Boolean).join('\n\n');
}
