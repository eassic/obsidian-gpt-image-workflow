const path = require("node:path");
function projectLayout(root) {
  root = String(root || "").replace(/\\/g, "/").replace(/\/$/, "");
  if (!root || path.isAbsolute(root) || /^[A-Za-z]:/.test(root) || root.split("/").some((x) => !x || x === "." || x === "..")) throw new Error("项目目录必须是仓库内的相对路径");
  return { root, name: root.split("/").pop(), knowledge: root + "/01-知识与规则", imageWorkflows: root + "/02-工作流与模板/图片生成", textWorkflows: root + "/02-工作流与模板/文案生成", imageResults: root + "/03-成品/图片", textResults: root + "/03-成品/文案", imageTasks: root + "/04-任务记录/图片生成", textTasks: root + "/04-任务记录/文案生成", database: root + "/05-数据库", imageIndex: root + "/05-数据库/图片索引", imageDatabase: root + "/05-数据库/图片工作流.base", textDatabase: root + "/05-数据库/文案工作流与成品.base", archive: root + "/90-归档" };
}
module.exports = { projectLayout };
