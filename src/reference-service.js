const fs = require("node:fs/promises"), path = require("node:path");
const { parseYaml, stringifyYaml } = require("obsidian");
const { repairPaths, updateFolderFilters } = require("./workflow-references");
const { renderDatabase } = require("./database");
async function syncWorkflowReferences() {
  const files = this.app.vault.getMarkdownFiles();
  for (const options of [this.state.options, ...this.state.templates.map((t) => t.options), ...this.state.schedules.map((s) => s.options), ...this.state.queue.map((j) => j.options)]) if (options?.notePaths) options.notePaths = repairPaths(options.notePaths, files);
  if (this.state.textOptions?.workflowPath) this.state.textOptions.workflowPath = repairPaths([this.state.textOptions.workflowPath], files)[0];
  const groups = /* @__PURE__ */ new Map();
  for (const template of this.state.templates) {
    for (const p of template.options.notePaths || []) {
      const file = this.app.vault.getAbstractFileByPath(p);
      if (!file) continue;
      const content = await this.app.vault.read(file), match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
      const props = match ? parseYaml(match[1]) : {};
      if (props?.["项目目录"]) template.options.projectRoot = props["项目目录"];
      const root = this.state.projectLayoutEnabled ? template.options.projectRoot || this.state.projectRoot : "";
      if (!groups.has(root)) groups.set(root, /* @__PURE__ */ new Set());
      groups.get(root).add(p.split("/").slice(0, -1).join("/"));
    }
  }
  for (const [root, folders] of groups) {
    const expression = "(" + [...folders].map((p) => "file.inFolder(" + JSON.stringify(p) + ")").join(" || ") + ")";
    const targets = this.state.projectLayoutEnabled ? [this.projectStorage(root).imageDatabase] : ["GPT生图.base", "GPT网页版批量生图.base"].flatMap((name) => this.app.vault.getFiles().filter((f) => f.name === name).map((f) => f.path));
    for (const filePath of targets) {
      let file = this.app.vault.getAbstractFileByPath(filePath);
      if (!file) {
        await this.ensureVaultFolders(filePath.split("/").slice(0, -1).join("/"));
        file = await this.app.vault.create(filePath, renderDatabase(root));
      }
      const signature = JSON.stringify([...folders].sort());
      if (this.state.workflowDatabaseFolders?.[file.path] === signature) continue;
      const original = await this.app.vault.read(file), data = parseYaml(original);
      if (!data) continue;
      const prior = data.filters ? updateFolderFilters(data.filters, expression) : null;
      data.filters = { and: [...prior ? [prior] : [], 'file.ext == "md"', expression] };
      for (const view of data.views || []) if (view.filters) view.filters = updateFolderFilters(view.filters, expression);
      const backup = path.join(this.pluginDir(), "migration-backups", "workflow-paths-" + Date.now(), file.name);
      await fs.mkdir(path.dirname(backup), { recursive: true });
      await fs.writeFile(backup, original, "utf8");
      await this.app.vault.modify(file, stringifyYaml(data));
      this.state.workflowDatabaseFolders ||= {};
      this.state.workflowDatabaseFolders[file.path] = signature;
    }
  }
  const textFile = this.app.vault.getAbstractFileByPath(this.copyDatabasePath());
  if (textFile && this.state.textOptions?.workflowPath) {
    const original = await this.app.vault.read(textFile), data = parseYaml(original), workflowFolder = this.state.textOptions.workflowPath.split("/").slice(0, -1).join("/"), results = this.state.projectLayoutEnabled ? this.projectStorage().textResults : this.workRoot() + "/文案生成结果";
    const signature = JSON.stringify([workflowFolder, results]);
    if (this.state.textDatabaseFolders !== signature) {
      for (const view of data.views || []) if (view.filters) view.filters = updateFolderFilters(view.filters, "file.inFolder(" + JSON.stringify(view.name === "工作流模板" ? workflowFolder : results) + ")");
      const backup = path.join(this.pluginDir(), "migration-backups", "text-paths-" + Date.now(), textFile.name);
      await fs.mkdir(path.dirname(backup), { recursive: true });
      await fs.writeFile(backup, original, "utf8");
      await this.app.vault.modify(textFile, stringifyYaml(data));
      this.state.textDatabaseFolders = signature;
    }
  }
  await this.persist();
}
module.exports = { syncWorkflowReferences };
