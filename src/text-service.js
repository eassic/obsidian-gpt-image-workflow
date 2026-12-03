const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID, createHash } = require("node:crypto");
const { parseYaml } = require("obsidian");
const { imageFileStem } = require("./workflow");
const { textDefaults, groupCount, textPrompt, parseTextGroups, caseFingerprint, frontmatter, caseText, renderTextDatabase, defaultTextWorkflow } = require("./text-workflow");
async function folder(plugin, name) {
  let current = "";
  for (const part of name.split("/")) {
    current = current ? current + "/" + part : part;
    if (!plugin.app.vault.getAbstractFileByPath(current)) await plugin.app.vault.createFolder(current);
  }
}
async function write(plugin, file, text) {
  const found = plugin.app.vault.getAbstractFileByPath(file);
  if (found) await plugin.app.vault.modify(found, text);
  else await plugin.app.vault.create(file, text);
}
async function ensureTextSupport() {
  this.state.textOptions = { ...textDefaults, ...this.state.textOptions };
  const workRoot=this.workRoot();const supportStorage=this.state.projectLayoutEnabled?this.projectStorage():null;
  this.state.textOptions.workflowPath=require("./workflow-references").repairPaths([this.state.textOptions.workflowPath],this.app.vault.getMarkdownFiles())[0];
  if(!this.app.vault.getAbstractFileByPath(this.state.textOptions.workflowPath))this.state.textOptions.workflowPath=this.state.textOptions.workflowPath.replace(/^GPT网页批量生图(?=\/)/,workRoot);
  await folder(this,this.state.textOptions.workflowPath.split("/").slice(0,-1).join("/"));
  await folder(this,supportStorage?supportStorage.textResults:this.workRoot()+"/文案生成结果");
  const p = this.state.textOptions.workflowPath, found = this.app.vault.getAbstractFileByPath(p);
  if (!found || !(await this.app.vault.read(found)).trim()) {
    if (found) {
      const backup = path.join(this.pluginDir(), "migration-backups", "每组6个估值版本-初始化前.md");
      await fs.mkdir(path.dirname(backup), { recursive: true });
      await fs.writeFile(backup, await this.app.vault.read(found), "utf8");
    }
    await write(this, p, defaultTextWorkflow(workRoot));
  }
  if (!this.app.vault.getAbstractFileByPath(this.copyDatabasePath())) await this.app.vault.create(this.copyDatabasePath(), renderTextDatabase(workRoot,this.state.textOptions.workflowPath.split("/").slice(0,-1).join("/")));
  await this.persist();
}
async function readTextSources(options) {
  const workflow = this.app.vault.getAbstractFileByPath(options.workflowPath);
  if (!workflow || workflow.extension !== "md") throw Error("文案工作流笔记不存在");
  const content = await this.app.vault.read(workflow), match = content.match(/^---\r?\n([\s\S]*?)\r?\n---/), props = match ? parseYaml(match[1]) : {};
  const reference = String(props?.["知识库引用"] || "").replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0];
  if (!reference) throw Error("工作流缺少知识库引用");
  const knowledge = this.app.metadataCache.getFirstLinkpathDest(reference, options.workflowPath);
  if (!knowledge || knowledge.extension !== "md") throw Error("引用的知识库笔记不存在");
  const text = await this.app.vault.read(knowledge);
  if (!text.trim()) throw Error("知识库笔记为空");
  if (content.length + text.length > 1e5) throw Error("所选规则超过10万字符，请缩小笔记范围");
  return { workflow: content, knowledge: text, workflowPath: workflow.path, knowledgePath: knowledge.path,projectRoot:String(props?.["项目目录"]||this.state.projectRoot||"") };
}
async function enqueueText(raw) {
  const count = groupCount(raw.groupCount);
  await this.checkRuntime();
  const sources = await this.readTextSources(raw);
  const job = { id: randomUUID(), kind: "text", title: "公司转让文案 " + count + "组 / " + count * 6 + "条", status: "queued", source: "批量文案", groupCount: count, options: { count, deleteChatsAfterSave: raw.deleteChatsAfterSave !== false }, textOptions: { ...raw, groupCount: count }, sources, references: [], context: "", textGroups: [], createdAt: (/* @__PURE__ */ new Date()).toISOString() };
  this.state.queue.push(job);
  this.paused = false;
  await this.persist();
  this.refresh();
  void this.drain();
  return job;
}
async function runTextJob(job) {
  const storage=this.state.projectLayoutEnabled||job.sources.projectRoot?this.projectStorage(job.sources.projectRoot):null;
  if (!job.outputPath) {
    const name = "文案生成-生成" + job.groupCount + "组-"+path.basename(job.sources.workflowPath,".md")+"-" + imageFileStem();
    await folder(this, (storage?storage.textTasks:this.workRoot()+"/文案生成任务"));
    for (let n = 1; ; n++) {
      const candidate = path.join(this.root(), "GPT网页批量生图/文案生成任务", name + (n === 1 ? "" : "-" + n));
      try {
        await fs.mkdir(candidate);
        job.outputPath = candidate;
        job.textResultFolder = (storage?storage.textResults:this.workRoot()+"/文案生成结果")+"/" + path.basename(candidate);
        break;
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
      }
    }
  }
  await folder(this, job.textResultFolder + "/分组");
  await folder(this, job.textResultFolder + "/文案");
  job.textGroups ||= [];
  await this.persist();
  while (job.textGroups.length < job.groupCount) {
    if (job.removed) throw Error("任务已删除");
    const start = job.textGroups.length + 1, count = Math.min(2, job.groupCount - start + 1), responseFile = path.join(job.outputPath, "response-" + start + ".txt");
    let parsed, error = "";
    const previous = job.textGroups.flatMap((g) => g.fingerprints);
    for (let attempt = 0; attempt < 2; attempt++) {
      const prompt = textPrompt({ ...job.sources, start, count, request: job.textOptions.request, error });
      await fs.writeFile(path.join(job.outputPath, "prompt-" + start + (attempt ? "-repair" : "") + ".txt"), prompt, "utf8");
      job.phase = "正在生成第" + start + "–" + (start + count - 1) + "组 / 共" + job.groupCount + "组";
      await this.persist();
      this.refresh();
      let response;
      if (!attempt) response = await fs.readFile(responseFile, "utf8").catch((e) => {
        if (e.code === "ENOENT") return null;
        throw e;
      });
      if (response === void 0 || response === null) {
        job.pendingTextStart = start;
        const result = await this.runWorker(job, "copy", { copyPrompt: prompt, referenceFiles: [], copyExistingUrl: job.textConversationUrl, resumeCopyUrl: !attempt ? job.pendingCopyUrl : void 0,resumeOwnedCopy:!attempt&&job.copySubmissionPending }, job.outputPath);
        response = result.copyResponse;
        const url = result.conversationUrl || job.pendingCopyUrl;
        if (url) {
          job.textConversationUrl = url;
          job.conversationUrls = [url];
        }
        await fs.writeFile(responseFile, response, "utf8");
        delete job.pendingCopyUrl;delete job.copySubmissionPending;
        await this.persist();
      }
      try {
        parsed = parseTextGroups(response, start, count, previous);
        break;
      } catch (e) {
        error = e.message;
        if (attempt === 1) throw e;
      }
    }
    const records = [];
    job.textRecordTimes ||= {};
    job.textRecordTimes[start] ||= (/* @__PURE__ */ new Date()).toISOString();
    await this.persist();
    for (const group of parsed) {
      const label = String(group.number).padStart(3, "0"), casePaths = [], fingerprints = [], hashes = [];
      for (let i = 0; i < group.cases.length; i++) {
        const item = group.cases[i], file2 = job.textResultFolder + "/文案/第" + label + "组-" + (i + 1) + ".md";
        const metadata = { "所属项目":storage?.name||"公司转让","项目目录":storage?.root||this.workRoot(),"资产形式":"文案","资产角色":"成品", "记录类型": "估值文案", "任务ID": job.id, "组号": group.number, "组内序号": i + 1, ...item, "来源工作流": "[[" + job.sources.workflowPath.replace(/\.md$/, "") + "]]", "知识库引用": "[[" + job.sources.knowledgePath.replace(/\.md$/, "") + "]]", "生成时间": job.textRecordTimes[start], "状态": "已生成" };
        const content2 = frontmatter(metadata) + "\n" + caseText(item) + "\n";
        await write(this, file2, content2);
        casePaths.push(file2);
        fingerprints.push(caseFingerprint(item));
        hashes.push(createHash("sha256").update(content2).digest("hex"));
      }
      const file = job.textResultFolder + "/分组/第" + label + "组.md";
      const content = frontmatter({ "所属项目":storage?.name||"公司转让","项目目录":storage?.root||this.workRoot(),"资产形式":"文案","资产角色":"成品", "记录类型": "文案组", "任务ID": job.id, "组号": group.number, "文案条数": 6, "来源工作流": "[[" + job.sources.workflowPath.replace(/\.md$/, "") + "]]", "知识库引用": "[[" + job.sources.knowledgePath.replace(/\.md$/, "") + "]]", "生成时间": job.textRecordTimes[start], "状态": "已生成" }) + "\n# 第" + group.number + "组（6条）\n\n" + group.cases.map((item, i) => "## " + (i + 1) + "\n\n" + caseText(item) + "\n\n[[" + casePaths[i].replace(/\.md$/, "") + "|打开该条文案]]").join("\n\n");
      await write(this, file, content);
      records.push({ number: group.number, path: file, casePaths, fingerprints, hashes });
    }
    job.textGroups.push(...records);
    job.phase = "已保存" + job.textGroups.length + "/" + job.groupCount + "组，共" + job.textGroups.length * 6 + "条";
    await this.persist();
    this.refresh();
  }
  const summary = job.textResultFolder + "/全部文案.md";
  const sections = [];
  for (const group of job.textGroups) {
    const text = await this.app.vault.read(this.app.vault.getAbstractFileByPath(group.path));
    sections.push(text.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, ""));
  }
  await write(this, summary, (storage?frontmatter({'所属项目':storage.name,'项目目录':storage.root,'资产形式':'文案','资产角色':'成品','记录类型':'文案汇总','状态':'已生成'}):'')+"# 公司转让文案：" + job.groupCount + "组 / " + job.groupCount * 6 + "条\n\n" + sections.join("\n\n---\n\n"));
  job.textSummary = summary;
  if(storage){const record=path.relative(this.root(),job.outputPath).replace(/\\/g,'/')+'/任务记录.md';await write(this,record,frontmatter({'所属项目':storage.name,'项目目录':storage.root,'资产形式':'笔记','资产角色':'任务记录','状态':'已完成','生成组数':job.groupCount,'文案条数':job.groupCount*6})+'\n结果：[['+summary.replace(/\.md$/,'')+']]\n');}
  await this.verifyTextJob(job);
  if (job.options.deleteChatsAfterSave && job.conversationUrls?.length) {
    try {
      await this.cleanupTextConversations(job);
    } catch (e) {
      job.cleanupError = e.message;
    }
  }
  job.status = "succeeded";
  job.phase = "已完成" + job.groupCount + "组，共" + job.groupCount * 6 + "条文案";
}
async function verifyTextJob(job) {
  if (job.textGroups?.length !== job.groupCount) throw Error("文案组数未完成");
  for (const group of job.textGroups) {
    if (group.casePaths.length !== 6) throw Error("每组文案数量不是6条");
    for (let i = 0; i < 6; i++) {
      const text = await this.app.vault.read(this.app.vault.getAbstractFileByPath(group.casePaths[i]));
      if (createHash("sha256").update(text).digest("hex") !== group.hashes[i]) throw Error("文案文件已更改或未完整保存，保留会话");
    }
  }
}
async function cleanupTextConversations(job) {
  if(this.running && job.status!=="running")throw new Error("共享队列正在运行，请待当前任务完成后清理会话");
  await this.verifyTextJob(job);
  const pending = (job.conversationUrls || []).filter((url) => !job.conversationsDeleted?.includes(url.split("/").pop()));
  const result = pending.length ? await this.runWorker(job, "cleanup", { conversationUrls: pending, referenceFiles: [] }, job.outputPath) : { deleted: [] };
  job.conversationsDeleted = [.../* @__PURE__ */ new Set([...job.conversationsDeleted || [], ...result.deleted])];
  delete job.cleanupError;
  await this.persist();
}
module.exports = { ensureTextSupport, readTextSources, enqueueText, runTextJob, verifyTextJob, cleanupTextConversations };
