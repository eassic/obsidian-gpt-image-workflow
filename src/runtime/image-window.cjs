const path = require("node:path");
const MAX_IMAGES_PER_ROUND = 1;
function imageWindow(payload, start) {
  const end = (Math.floor(start / MAX_IMAGES_PER_ROUND) + 1) * MAX_IMAGES_PER_ROUND;
  const tasks = payload.imageTasks?.slice(start, end);
  if (!tasks?.length) throw new Error("缺少逐图任务清单，不能重复发送整批文案");
  const referenceFiles = [...new Set(tasks.flatMap((t) => t.referencePaths))];
  const mapping = tasks.map((t) => "图片 " + t.number + " ↔ " + (t.referencePaths.length ? t.referencePaths.map((f) => "本条消息参考图 " + (referenceFiles.indexOf(f) + 1) + "（" + path.basename(f) + "）").join("、") : "无参考图") + " ↔ 仅使用下方图片 " + t.number + " 的独立正文").join("\n");
  return { tasks, referenceFiles, prompt: ["本轮只执行编号 " + tasks.map((t) => t.number).join("、") + "，共 " + tasks.length + " 张；每张独立输出。不要执行本轮以外的编号。", "逐图绑定清单：\n" + mapping, "本条消息只生成一张图片。只参考本条消息新上传的全部参考图，将它们的不同设计特征融合到这一张成品中；忽略本会话历史参考图和历史生成图片。只使用当前编号的独立正文，逐行原样渲染，不沿用任何历史公司资源数据。不得使用本条附件以外的参考图；禁止沿用上一张的表格数据。参考图只提供版式和视觉，旧图文字不得覆盖正文。", ...tasks.map((t) => t.prompt), "再次确认：本轮仅生成 " + tasks.length + " 张，对应编号 " + tasks.map((t) => t.number).join("、") + "。逐张核对标题和表格数据，不能重复使用第一份或上一份文案。"].join("\n\n") };
}
module.exports = { imageWindow, MAX_IMAGES_PER_ROUND };
