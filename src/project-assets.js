const path = require("node:path"), fs = require("node:fs/promises");
const { pathToFileURL } = require("node:url");
const { frontmatter } = require("./text-workflow");
async function ensureVaultFolders(folder) {
  let current = "";
  for (const part of folder.split("/")) {
    current = current ? current + "/" + part : part;
    if (!this.app.vault.getAbstractFileByPath(current)) await this.app.vault.createFolder(current);
  }
}
async function saveImageAssetIndexes(job) {
  if (!this.state.projectLayoutEnabled && !job.options.projectRoot) return;
  const layout = this.projectStorage(job.options.projectRoot);
  await this.ensureVaultFolders(layout.imageIndex);
  job.assetIndexPaths = [];
  for (let i = 0; i < job.imagePaths.length; i++) {
    const file = job.imagePaths[i];
    if(!file)continue;
    const stat = await fs.stat(file);
    const index = layout.imageIndex + "/图片-" + path.basename(file).replace(/\.[^.]+$/, "") + ".md";
    const content = frontmatter({ "所属项目": layout.name, "项目目录": layout.root, "资产形式": "图片", "资产角色": "成品", "状态": "待验收", "成品文件": file, "来源工作流": job.options.notePaths.map((p) => "[[" + p.replace(/\.md$/, "") + "]]"), "任务记录": "[[" + path.relative(this.root(), job.outputPath).replace(/\\/g, "/") + "/结果]]", "生成时间": stat.mtime.toISOString(), "SHA256": job.imageHashes?.[i] || "" }) + "\n# " + path.basename(file) + "\n\n[打开成品图片](" + pathToFileURL(file).href + ")\n\n文件保存在所选成品目录；此笔记是项目数据库索引。\n";
    const found = this.app.vault.getAbstractFileByPath(index);
    if (found) await this.app.vault.modify(found, content);
    else await this.app.vault.create(index, content);
    job.assetIndexPaths.push(index);
  }
  await this.persist();
}
module.exports = { ensureVaultFolders, saveImageAssetIndexes };
