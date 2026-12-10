const { Plugin, ItemView, PluginSettingTab, Setting, Notice, Modal, TFile, normalizePath, parseYaml } = require('obsidian');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { randomUUID, createHash } = require('node:crypto');
const { effectiveOptions, defaults, normalizeOptions, buildCopyPrompt, parseCopyItems, stripPngMetadata, scheduleDue, resolveOutputFolder, taskFolderName, imageFileStem } = require('./workflow');
const { selectReferences } = require('./reference-selection');
const {remapReferences}=require('./workflow-references');
const {createImageTasks,planImageRounds}=require('./image-batch-plan');
const {projectLayout}=require('./project-layout');
const {localToolDirectory,launchLocalTool}=require('./local-tools');
const {LocalSyncPolicy}=require('./sync-policy');
const {launchWorkflow,attachNoteLaunchers}=require('./note-launcher');
const {bootstrapFromWorkflows}=require('./vault-bootstrap');
const {auditToolLinks}=require('./tool-audit');
const {TEXT_VIEW}=require('./text-workflow');
const {TextView}=require('./text-view');
const VIEW = 'gpt-web-batch-images';
const {fold,createDashboard,renderSharedQueue,finishDashboard}=require('./dashboard');
const { fields: databaseFields, readFields, renderNote, renderDatabase, applyLiveFields } = require('./database');

module.exports = class GptWebBatchImages extends Plugin {
  async onload() {
    this.designCatalog={};this.designFeatures={};
    this.app.workspace.onLayoutReady(()=>{void this.loadDesignCatalog().then(()=>this.refresh()).catch(e=>new Notice(e.message,10000));});
    const style = document.createElement("style");
    style.id = "gpt-web-batch-images-dashboard-style";
    style.textContent = typeof __GPT_DASHBOARD_CSS__ === "string" ? __GPT_DASHBOARD_CSS__ : "";
    document.head.appendChild(style);
    this.register(() => style.remove());
    this.state = { options: { ...defaults }, templates: [], schedules: [], queue: [],
      chromePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', ...await this.loadData() };
    delete this.state.nodePath;
    if (!this.state.projectLayoutEnabled && !this.state.importedNotionTemplates && !this.state.databaseVersion) {
      const workflows = [];
      for (const file of this.app.vault.getMarkdownFiles().filter(f => f.path.includes('/02-工作流与模板/'))) workflows.push({ path: file.path, name: file.basename, fields: readFields(await this.app.vault.read(file), parseYaml) });
      const rules = this.app.vault.getAbstractFileByPath('00-导航与规范/00-总则-仓库与Agent协作规范.md');
      const preferred = rules ? readFields(await this.app.vault.read(rules), parseYaml)['默认业务目录'] : undefined;
      bootstrapFromWorkflows(this.state, workflows, preferred);
    }
    this.detectWorkRoot();
    this.state.options = normalizeOptions(this.state.options);
    this.state.preferredOutputFolder ??= this.state.options.outputFolder;
    if (this.state.selectedTemplateId === undefined) this.state.selectedTemplateId = this.state.templates.find(template =>
      template.options.title === this.state.options.title && JSON.stringify(template.options.notePaths) === JSON.stringify(this.state.options.notePaths))?.id || '';
    this.paused = true;
    for (const job of this.state.queue) {
      if (['running', 'queued'].includes(job.status)) { job.status = 'interrupted'; job.completedAt = new Date().toISOString(); job.error = '插件重新载入，未自动重发；请检查 ChatGPT 和下载文件后再重试'; }
    }
    await this.persist();
    this.registerView(VIEW, leaf => new ImageView(leaf, this));
    this.registerView(TEXT_VIEW, leaf => new TextView(leaf, this));

    this.addCommand({id:'open-text',name:'打开 GPT网页—批量文案生成',callback:()=>this.openText()});
    this.addCommand({id:'open-text-database',name:'打开批量文案数据库',callback:()=>this.openTextDatabase()});
    this.addRibbonIcon('image-plus', 'GPT网页批量生成', () => this.open());
    const openLocalTool = async (tool, location = 'project') => {
      try {
        if (location === 'launch') {
          const result = await launchLocalTool(tool, { app: this.app, shell: require('electron').shell, onComplete: result => new Notice(result.code === 0 ? '工具运行完成，日志仅保存在本机' : `工具运行结束（${result.code ?? result.signal}），请查看本机日志`, 10000) });
          if (result.kind === 'script') new Notice('工具已在后台启动，日志仅保存在本机');
          return;
        }
        const folder = await localToolDirectory(tool, location);
        const error = await require('electron').shell.openPath(folder);
        if (error) throw new Error(error);
      } catch (error) { new Notice(error.message, 10000); }
    };
    this.registerObsidianProtocolHandler('snowman-toolkit', params => openLocalTool(params.tool || 'reading-notes', params.open || 'project'));
    this.registerObsidianProtocolHandler('gpt-web-batch', async params => {
      try { if(params.action==='audit')return await this.showToolLinkAudit();const mode = params.mode === 'text' ? 'text' : 'image'; if (params.workflow) await launchWorkflow(this, params.workflow, mode); else await this.open(mode); }
      catch (error) { new Notice(error.message, 10000); }
    });
    this.addCommand({ id: 'open-local-tools', name: '打开本机工具项目目录', callback: () => openLocalTool('reading-notes') });
    this.addCommand({id:'audit-tools',name:'检查全仓库工具入口与关联',callback:()=>this.showToolLinkAudit().catch(error=>new Notice(error.message))});
    this.addCommand({ id: 'open', name: '打开批量生成面板', callback: () => this.open() });
    this.addCommand({ id: 'open-database', name: '打开 GPT生图数据库表格', callback: () => this.openDatabase() });
    this.addCommand({ id: 'use-note', name: '用当前笔记制作图文', callback: async () => {
      const file = this.app.workspace.getActiveFile();
      if (file?.extension === 'md') { this.state.options.notePaths = [file.path]; await this.persist(); }
      await this.open(); this.refresh();
    } });
    this.addSettingTab(new ImageSettings(this.app, this));
    this.addCommand({ id: 'import-templates', name: '导入 Notion 生图工作流模板', callback: () => this.importTemplates().catch(error => new Notice(error.message)) });
    if (!this.state.importedNotionTemplates) {
      try { await this.importTemplates(); }
      catch (error) { new Notice(`插件已加载；Notion 模板尚未导入：${error.message}`, 10000); }
    }
    await this.ensureDatabase();
    await this.ensureTextSupport();
    await this.syncWorkflowReferences();
    this.registerEvent(this.app.vault.on('rename',async(file,oldPath)=>{
      remapReferences(this.state,oldPath,file.path,this.root());this.detectWorkRoot();await this.syncWorkflowReferences();this.refresh();
    }));
    this.registerInterval(window.setInterval(() => this.tick().catch(error => new Notice(error.message)), 15000));
    this.localSyncPolicy = new LocalSyncPolicy(this);
    this.addCommand({ id: 'scan-local-sync', name: '扫描并排除本机工具与大型任务', callback: async () => {
      try { const result = await this.localSyncPolicy.scan(); new Notice(result.disabled ? '自动排除已关闭，请在插件设置中开启' : result.available ? `本机目录检查完成，新增排除 ${result.added.length} 个` : '当前Obsidian Sync接口不可用，未修改同步设置'); }
      catch (error) { new Notice(error.message); }
    } });
    this.addCommand({ id: 'open-local-sync-report', name: '打开本机同步排除记录', callback: () => require('electron').shell.openPath(this.localSyncPolicy.file) });
    try { await this.localSyncPolicy.start(); } catch (error) { new Notice('本机同步规则未启动：' + error.message); }
    attachNoteLaunchers(this,openLocalTool,error=>new Notice(error.message,10000),filePath=>{
      const file=this.app.vault.getAbstractFileByPath(filePath),data=file&&this.app.metadataCache.getBacklinksForFile(file)?.data;
      const modal=new Modal(this.app);modal.titleEl.setText('引用此工具的笔记与工作流');
      const paths=data instanceof Map?[...data.keys()]:Object.keys(data||{});
      if(!paths.length)modal.contentEl.createEl('p',{text:'暂无引用；在笔记的“使用工具”或“依赖工具”属性中添加本工具笔记链接。'});
      for(const source of paths){const note=this.app.vault.getAbstractFileByPath(source);if(!note)continue;const row=modal.contentEl.createDiv({cls:'gpt-web-actions'});row.createEl('button',{text:note.basename}).onclick=()=>{this.app.workspace.getLeaf('tab').openFile(note);modal.close();};const fields=this.app.metadataCache.getFileCache(note)?.frontmatter;if(fields?.['资产形式']==='工作流')row.createEl('button',{text:'使用此工作流'}).onclick=()=>{launchWorkflow(this,note.path,note.path.includes('/文案生成/')?'text':'image').catch(e=>new Notice(e.message));modal.close();};}
      modal.open();
    });
  }
  onunload() { this.stopped = true; this.child?.kill(); this.localSyncPolicy?.stop(); }
  async persist() { await this.saveData(this.state); }
  async showToolLinkAudit(){
    const report=await auditToolLinks(this.app);const folder=path.join(process.env.LOCALAPPDATA,'SnowmanToolkit','audits');await fs.mkdir(folder,{recursive:true});await fs.writeFile(path.join(folder,'tool-links-latest.json'),JSON.stringify(report,null,2));
    const modal=new Modal(this.app);modal.titleEl.setText('全仓库工具入口检查');modal.contentEl.createEl('p',{text:`工具 ${report.toolCount} 个，工作流 ${report.workflowCount} 个，关联笔记 ${report.usingNoteCount} 篇；发现 ${report.issues.length} 个问题。`});
    for(const issue of report.issues){const row=modal.contentEl.createDiv();row.createEl('button',{text:issue.file.split('/').pop()}).onclick=()=>this.app.workspace.openLinkText(issue.file,'');row.createEl('span',{text:' '+issue.reason});}
    if(!report.issues.length)modal.contentEl.createEl('p',{text:'已登记工具启动动作、工作流直达入口、说明及手动兜底检查通过。检查没有执行生成或启动外部应用。'});modal.open();return report;
  }
  refresh() { for(const type of [VIEW,TEXT_VIEW])this.app.workspace.getLeavesOfType(type).forEach(leaf => { if (typeof leaf.view.render === 'function') leaf.view.render(); }); }
  refreshQueue() { for(const type of [VIEW,TEXT_VIEW])for(const leaf of this.app.workspace.getLeavesOfType(type)){const el=leaf.view.contentEl?.querySelector('.gpt-queue-card');if(el){el.empty();el.createEl('h3',{text:'共享队列'});renderSharedQueue(leaf.view,el);}} }
  async open(mode = 'image') {
    if(!Object.keys(this.designCatalog||{}).length)await this.loadDesignCatalog();
    this.state.panelMode=mode;
    let leaf = this.app.workspace.getLeavesOfType(VIEW)[0];
    if (!leaf) { leaf = this.app.workspace.getLeaf('tab'); await leaf.setViewState({ type: VIEW, active: true }); }
    else if (typeof leaf.view.render !== 'function') { await leaf.setViewState({ type: 'empty' }); await leaf.setViewState({ type: VIEW, active: true }); }
    leaf.view.render();
    for(const old of this.app.workspace.getLeavesOfType(TEXT_VIEW))old.detach();
    this.app.workspace.revealLeaf(leaf);
  }
  async openText() { await this.ensureTextSupport();await this.open('text'); }
  async openTextDatabase() {await this.ensureTextSupport();await this.app.workspace.getLeaf('tab').openFile(this.app.vault.getAbstractFileByPath(this.copyDatabasePath()));}
  root() { return this.app.vault.adapter.getBasePath(); }
  workRoot(){return this.state.projectRoot||this.state.workRoot||'GPT网页批量生图';}
  projectStorage(root){return projectLayout(root||this.state.projectRoot);}
  detectWorkRoot(){if(this.state.projectLayoutEnabled){this.state.workRoot=this.state.projectRoot;return;}const files=this.app.vault.getFiles();const image=files.filter(f=>f.name==='GPT网页版批量生图.base');const text=files.filter(f=>f.name==='GPT网页版批量文案生成.base');const next=image.length===1?image[0].parent.path:text.length===1?text[0].parent.path:this.workRoot();const previous=this.workRoot();if(next!==previous)remapReferences(this.state,previous,next,this.root());this.state.workRoot=next;if(image.length===1)this.state.imageDatabasePath=image[0].path;if(text.length===1)this.state.textDatabasePath=text[0].path;}
  imageDatabasePath(){return this.state.imageDatabasePath||this.workRoot()+'/GPT生图.base';}
  copyDatabasePath(){return this.state.textDatabasePath||this.workRoot()+'/GPT网页版批量文案生成.base';}
  async loadDesignCatalog() {
    const design=await require('./design-variables').loadDesignSource(this.app.vault);
    this.designCatalog=design.catalog;this.designFeatures=design.features;this.designSource=design.source;
  }
  async pickReferenceFolder() {
    const { dialog, getCurrentWindow } = require('@electron/remote');
    const result = await dialog.showOpenDialog(getCurrentWindow(), {
      title: '选择参考图文件夹',
      defaultPath: this.state.options.referenceFolder || this.root(),
      properties: ['openDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return;
    this.state.options.referenceFolder = result.filePaths[0];
    this.state.options.referenceInputMode = 'folder';
    await this.persist(); this.refresh();
  }
  async openReferenceFolder() {
    const folder = this.state.options.referenceFolder;
    if (!folder?.trim()) throw new Error('请先选择参考图文件夹');
    if (!(await fs.stat(folder)).isDirectory()) throw new Error('参考图路径不是文件夹');
    const error = await require('electron').shell.openPath(folder);
    if (error) throw new Error('无法打开参考图文件夹：' + error);
  }
  async pickOutputFolder() {
    const { dialog, getCurrentWindow } = require('@electron/remote');
    const result = await dialog.showOpenDialog(getCurrentWindow(), {
      title: '选择生图输出文件夹',
      defaultPath: resolveOutputFolder(this.root(), this.state.options.outputFolder),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (result.canceled || !result.filePaths[0]) return;
    this.state.options.outputFolder = result.filePaths[0];
    this.state.preferredOutputFolder = result.filePaths[0];
    if(this.state.projectLayoutEnabled){this.state.projectOutputFolders||={};this.state.projectOutputFolders[this.state.options.projectRoot||this.state.projectRoot]=result.filePaths[0];}
    await this.persist(); this.refresh();
  }
  async openDatabase() {
    await this.ensureDatabase();
    const options=await this.liveOptions(this.state.options);const target=this.state.projectLayoutEnabled?this.projectStorage(options.projectRoot).imageDatabase:this.imageDatabasePath();
    const file = this.app.vault.getAbstractFileByPath(target);
    await this.app.workspace.getLeaf('tab').openFile(file);
  }
  async ensureDatabase() {
    const folder = this.state.projectLayoutEnabled?this.projectStorage().imageWorkflows:this.workRoot()+'/工作流模板';
    for (const dir of [this.workRoot(), folder]) if (!this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
    if (!this.state.databaseVersion) {
      const backup = path.join(this.pluginDir(), 'migration-backups', new Date().toISOString().replace(/[:.]/g, '-'));
      for (const file of this.app.vault.getMarkdownFiles().filter(file => file.parent?.path === folder)) {
        const content = await this.app.vault.read(file);
        const properties = readFields(content, parseYaml);
        await fs.mkdir(backup, { recursive: true });
        await fs.writeFile(path.join(backup, file.name), content, 'utf8');
        await this.app.vault.modify(file, renderNote(properties, 'https://www.notion.so',this.workRoot(),this.imageDatabasePath()));
      }
      this.state.databaseVersion = 1; await this.persist();
    }
    if (!this.app.vault.getAbstractFileByPath(this.imageDatabasePath())) await this.app.vault.create(this.imageDatabasePath(), renderDatabase(this.workRoot()));
  }
  async liveOptions(raw) {
    let options = normalizeOptions(raw);
    const workflowProperties = [];
    const resolvedPaths = [];
    for (const notePath of options.notePaths) {
      let file = this.app.vault.getAbstractFileByPath(notePath);
      if (!(file instanceof TFile)) {
        const name = notePath.split('/').pop();
        const matches = this.app.vault.getMarkdownFiles().filter(candidate => candidate.name === name);
        if (matches.length === 1) file = matches[0];
      }
      if (!(file instanceof TFile)) throw new Error(`笔记不存在或存在多个同名候选：${notePath}`);
      resolvedPaths.push(file.path);
      const content = await this.app.vault.read(file);
      if (/^---\r?\n/.test(content)) {
        const properties = readFields(content, parseYaml);
        if (properties['行业'] && Object.prototype.hasOwnProperty.call(properties, '参考图片方向')) workflowProperties.push(properties);
      }
    }
    options.notePaths = resolvedPaths;
    if (workflowProperties.length === 1) {options=applyLiveFields(options,workflowProperties[0]);if(this.state.projectLayoutEnabled&&options.projectRoot!==raw.projectRoot)options.outputFolder=this.state.projectOutputFolders?.[options.projectRoot]||this.projectStorage(options.projectRoot).imageResults;}
    return effectiveOptions(options);
  }
  async selectTemplate(id) {
    const template = this.state.templates.find(template => template.id === id);
    if (!template) throw new Error('工作流模板不存在');
    const options = await this.liveOptions(structuredClone(template.options));
    options.outputFolder = this.state.projectLayoutEnabled?(this.state.projectOutputFolders?.[options.projectRoot]||this.projectStorage(options.projectRoot).imageResults):(this.state.preferredOutputFolder||this.state.options.outputFolder);
    this.state.options = options;
    this.state.selectedTemplateId = id;
    await this.persist();
  }
  pluginDir() { return path.join(this.root(), this.app.vault.configDir, 'plugins', this.manifest.id); }
  runtimeDir() { return path.join(this.pluginDir(), 'runtime'); }
  nodePath() { return path.join(this.runtimeDir(), 'node.exe'); }
  workerPath() { return path.join(this.runtimeDir(), 'gpt-image-chatgpt-worker.mjs'); }
  profile() {
    const vaultId = createHash('sha256').update(this.root()).digest('hex').slice(0, 16);
    return path.join(process.env.LOCALAPPDATA || require('node:os').homedir(), 'GPTWebBatchImages', vaultId, 'chrome-profile');
  }
  async checkRuntime() {
    for (const file of [this.nodePath(), this.workerPath(), this.state.chromePath]) await fs.access(file);
    const playwrightPath = path.join(this.runtimeDir(), 'node_modules', 'playwright-core', 'package.json');
    await fs.access(playwrightPath);
    return '插件内置 Node、网页执行器、Playwright 和系统 Chrome 均存在';
  }
  async importTemplates() {
    const data = JSON.parse(await fs.readFile(path.join(this.pluginDir(), 'notion-workflows.json'), 'utf8'));
    if (!Array.isArray(data.rows) || !data.rows.length) throw new Error('原始字段迁移尚未完成，可先直接选择仓库笔记使用');
    const folder = 'GPT网页批量生图/工作流模板';
    for (const dir of ['GPT网页批量生图', folder]) if (!this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
    for (const row of data.rows) {
      const notePath = `${folder}/${row[0]}.md`;
      if (!this.app.vault.getAbstractFileByPath(notePath)) {
        const content = renderNote(Object.fromEntries(databaseFields.map((field, index) => [field, row[index + 1] || ''])), data.source,this.workRoot(),this.imageDatabasePath());
        await this.app.vault.create(notePath, content);
      }
      const id = `notion-${row[0]}`;
      if (!this.state.templates.some(template => template.id === id)) this.state.templates.push({ id, name: row[0], options: normalizeOptions({
        title: row[0], notePaths: [notePath], aspectRatio: '3:4', generationMode: 'reference-guided',
        referenceRoleMode: row[0].includes('打印表格') || row[0] === '财税知识分享图文' ? 'template-and-style-source' : 'per-image',
        countMode: row[0] === '财税知识分享图文' ? 'source-minus-template' : 'fixed',
        imageTemplate: row[10], prompt: `按照所选笔记《${row[0]}》的规则制作图文。`,
      }) });
    }
    this.state.importedNotionTemplates = true; await this.persist(); this.refresh();
  }
  async login() {
    await this.checkRuntime();
    await fs.mkdir(this.profile(), { recursive: true });
    const child = spawn(this.state.chromePath, [`--user-data-dir=${this.profile()}`, '--remote-debugging-port=9333', '--remote-debugging-address=127.0.0.1', '--no-first-run', '--new-window', '--window-position=100,100', '--window-size=1280,900', 'https://chatgpt.com'], { detached: true, stdio: 'ignore', windowsHide: false });
    child.on('error', error => new Notice(error.message)); child.unref();
    new Notice('已打开插件专用 Chrome。首次请登录 ChatGPT，完成后可加入队列。');
  }
  async context(options) {
    const sections = [];
    for (const filePath of options.notePaths) {
      const file = this.app.vault.getAbstractFileByPath(filePath);
      if (!(file instanceof TFile) || file.extension !== 'md') throw new Error(`笔记不存在：${filePath}`);
      sections.push(`# ${file.path}\n${await this.app.vault.read(file)}`);
    }
    const result = sections.join('\n\n');
    if (result.length > 100000) throw new Error('所选笔记超过 10 万字符，请减少范围；不会静默截断');
    return result;
  }
  async references(options, reserve = false) {
    if (options.generationMode === 'text-to-image') return [];
    let files = options.referencePaths;
    if (options.referenceInputMode === 'folder' || (!files.length && options.referenceFolder?.trim())) {
      options.referenceInputMode = 'folder';
      if (!options.referenceFolder) throw new Error('请选择参考图文件夹');
      files = (await fs.readdir(options.referenceFolder, { withFileTypes: true }))
        .filter(entry => entry.isFile() && /\.(png|jpe?g|webp)$/i.test(entry.name))
        .map(entry => path.join(options.referenceFolder, entry.name)).sort();
    }
    if (!files.length) throw new Error('当前模式需要参考图，请上传图片或选择文件夹');
    for (const file of files) await fs.access(file);
    const selection = selectReferences(files, options, this.state.referenceProgress || {});
    if (reserve) {
      this.state.referenceProgress ||= {};
      if(selection.mode!=='random')this.state.referenceProgress[selection.key] = { next: selection.next };
      this.state.lastReferenceSelection = { ...selection, at: new Date().toISOString() };
    }
    return selection.files;
  }
  async preview() {
    const options = await this.liveOptions(this.state.options);
    return buildCopyPrompt(options, await this.context(options));
  }
  async enqueue(raw, source = '手动') {
    const options = await this.liveOptions(raw);
    if([options.designChoices,...(options.designScope==='per-image'?Object.values(options.imageDesignChoices||{}):[])].some(c=>Object.values(c||{}).some(v=>v!=='template'))){
      const design=await require('./design-variables').loadDesignSource(this.app.vault);
      options.designCatalog=design.catalog;options.designFeatures=design.features;
    }
    options.visualSeed = Math.floor(Math.random() * 10);
    if (!options.prompt.trim() && !options.notePaths.length) throw new Error('请填写任务要求或选择笔记');
    await this.checkRuntime();
    const context = await this.context(options), references = await this.references(options, true);
    if (options.countMode === 'source-minus-template') {
      if (references.length < 2) throw new Error('本模板需要首张模板图和至少一张图文来源图');
      options.count = references.length - 1;
    }
    if(options.designCatalog)options.designPlans=require('./design-variables').createDesignPlans(options);
    this.state.queue.push({ id: randomUUID(), title: options.title || `图文-${new Date().toLocaleString()}`,
      status: 'queued', source, options, context, references, referenceSelection: options.generationMode === 'text-to-image' ? null : this.state.lastReferenceSelection, createdAt: new Date().toISOString() });
    this.paused = false;
    await this.persist(); this.refresh(); void this.drain();
  }
  runWorker(job, mode, extra, taskFolder) {
    if (job.removed) return Promise.reject(new Error('任务已从队列移除'));
    if(this.child)return Promise.reject(new Error('共享执行器正忙，不能并发操作 GPT 网页'));
    return new Promise((resolve, reject) => {
      const child = spawn(this.nodePath(), [this.workerPath()], {
        cwd: this.runtimeDir(), windowsHide: true,
        env: { ...process.env, CHROME_EXECUTABLE_PATH: this.state.chromePath },
        stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
      });
      this.child = child;
      let settled = false, errors = '';
      let timer, lastProgress;
      const armTimeout = () => { clearTimeout(timer); timer = setTimeout(() => finish(new Error('阶段长时间没有新进展，已暂停并保留断点；请检查网页，避免重复生成。')), mode === 'copy' ? 10 * 60000 : 25 * 60000); };
      const finish = (error, result) => {
        if (settled) return; settled = true; clearTimeout(timer); child.kill();
        if (this.child === child) this.child = null;
        if (error) reject(error); else resolve(result);
      };
      armTimeout();
      child.stderr.on('data', data => { errors = (errors + data).slice(-2000); });
      child.on('error', error => finish(error));
      child.on('exit', code => finish(new Error(`执行器退出 (${code}) ${errors}`)));
      child.on('message', message => {
        if (message.type === 'ready') child.send({ type: 'run-gpt-image-browser-task', payload: {
          taskId: job.id, mode, baseUrl: 'https://chatgpt.com', referenceFiles: job.references,
          referenceRoleMode: job.options.countMode === 'source-minus-template' ? 'template-and-content-source' : job.options.referenceRoleMode,
          lifecycleConfig: { startBrowserBeforeRun: true, closeBrowserAfterRun: false,
            debugPort: 9333, profileDir: this.profile(), enforceDedicatedHiddenBrowser: false },
          tracePath: path.join(taskFolder, `${mode}-trace.jsonl`), outputFiles: [], ...extra,
        } });
        if (message.type === 'progress') { if(message.delivered){job.imagePaths ||= [];job.imageHashes ||= [];for(const d of message.delivered){if(d.index>=0){job.imagePaths[d.index]=d.path;job.imageHashes[d.index]=d.hash;}}void this.persist();} if(message.copySubmitted){job.copySubmissionPending=true;void this.persist();} if(message.copyPending){if(job.kind==='text')job.pendingCopyUrl=message.conversationUrl;else job.resumeCopyUrl=message.conversationUrl;void this.persist();} const key = message.text || message.phase; if (key && key !== lastProgress) { lastProgress = key; armTimeout(); } if (message.conversationUrl) job.conversationUrls = [...new Set([...(job.conversationUrls || []),message.conversationUrl])]; job.phase = (mode === 'image' && !extra.batchMode ? '第 ' + ((job.imageStageIndex || 0) + 1) + '/' + job.options.count + ' 张 · ' : '') + (message.text || message.phase); this.refreshQueue(); }
        if (message.type === 'error') finish(new Error(message.error));
        if (message.type === 'result') finish(null, message);
      });
    });
  }
  async drain() {
    if (this.running || this.paused || this.stopped) return;
    const job = this.state.queue.find(item => item.status === 'queued');
    if (!job) return;
    this.running = true; require('./job-history').begin(job);
    try {
      await this.persist();
      if(job.kind==='text'){await this.runTextJob(job);new Notice(job.phase);return;}
      const imageFolder = resolveOutputFolder(this.root(), job.options.outputFolder);
      await fs.mkdir(imageFolder, { recursive: true });
      const storage=this.state.projectLayoutEnabled||job.options.projectRoot?this.projectStorage(job.options.projectRoot):null;
      const parent = path.join(this.root(), storage?storage.imageTasks:this.workRoot());
      await fs.mkdir(parent, { recursive: true });
      let absolute;
      if (job.taskStorageVersion === 2 && job.outputPath) absolute = resolveOutputFolder(this.root(), job.outputPath);
      else {
        const name = taskFolderName(job.options);
        for (let suffix = 1; ; suffix++) {
          const candidate = path.join(parent, suffix === 1 ? name : `${name}-${suffix}`);
          try { await fs.mkdir(candidate); absolute = candidate; break; }
          catch (error) { if (error.code !== 'EEXIST') throw error; }
        }
      }
      const relative = path.relative(this.root(), absolute);
      const inVault = relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
      await fs.mkdir(absolute, { recursive: true }); job.outputPath = absolute; job.taskStorageVersion = 2;
      await fs.writeFile(path.join(absolute, 'reference-selection.json'), JSON.stringify({ references: job.references, selection: job.referenceSelection }, null, 2), 'utf8');
      const copyPrompt = buildCopyPrompt(job.options, job.context);
      await fs.writeFile(path.join(absolute, 'copy-prompt.txt'), copyPrompt, 'utf8');
      job.phase = job.resumeCopyUrl ? '读取已完成的文案回复' : '生成文案与图片提示词'; this.refresh();
      const copy = (job.copyComplete || job.resumeImageUrl)
        ? { copyResponse: await fs.readFile(path.join(absolute, 'copy-response.txt'), 'utf8') }
        : await this.runWorker(job, 'copy', { copyPrompt, resumeCopyUrl: job.resumeCopyUrl, resumeOwnedCopy:job.copySubmissionPending, referenceFiles: job.options.countMode === 'source-minus-template' ? job.references : [] }, absolute);
      if (job.removed) throw new Error('任务已从队列移除');
      await fs.writeFile(path.join(absolute, 'copy-response.txt'), copy.copyResponse, 'utf8');
      job.copyComplete = true;delete job.copySubmissionPending;
      job.copyReferencesUploaded ??= job.options.countMode === 'source-minus-template';
      if (copy.conversationUrl) { job.copyConversationUrl = copy.conversationUrl; job.conversationUrls = [...new Set([...(job.conversationUrls || []), copy.conversationUrl])]; }
      await this.persist();
      const items = await require('./copy-repair').repairCopy(copy.copyResponse, job.options, async(prompt,number,attempt)=>{
        job.phase='正在修复第 '+number+' 张文案（'+attempt+'/3）';await this.persist();this.refresh();
        await fs.writeFile(path.join(absolute,'copy-repair-'+number+'-'+attempt+'-prompt.txt'),prompt,'utf8');
        const result=await this.runWorker(job,'copy',{copyPrompt:prompt,copyExistingUrl:job.copyConversationUrl,referenceFiles:[]},absolute);
        await fs.writeFile(path.join(absolute,'copy-repair-'+number+'-'+attempt+'-response.txt'),result.copyResponse,'utf8');return result.copyResponse;
      },async text=>fs.writeFile(path.join(absolute,'copy-response.txt'),text,'utf8'));
      const imageTasks=createImageTasks(job.options,items,job.references);
      await fs.writeFile(path.join(absolute,'design-variables.json'),JSON.stringify(job.options.designPlans||[],null,2),'utf8');
      const rounds=planImageRounds(imageTasks);
      for(const round of rounds)await fs.writeFile(path.join(absolute,'image-round-'+String(round.round).padStart(2,'0')+'-prompt.txt'),'请使用图像生成工具生成 '+round.tasks.length+' 个独立PNG图片文件，每次1张，分'+round.tasks.length+'次生成。\n\n'+round.prompt,'utf8');
      await fs.writeFile(path.join(absolute,'generation-plan.json'),JSON.stringify({maxPerRound:1,total:items.length,rounds:rounds.map(r=>({round:r.round,images:r.tasks.map(t=>t.number),referenceFiles:r.referenceFiles,promptFile:'image-round-'+String(r.round).padStart(2,'0')+'-prompt.txt'}))},null,2),'utf8');
      const imagePrompt=rounds.map(r=>'第'+r.round+'轮（'+r.tasks.length+'张）\n'+r.prompt).join('\n\n');
      await fs.writeFile(path.join(absolute, 'image-prompt.txt'), imagePrompt, 'utf8');
      job.phase = '文案已读取，正在提交图片生成'; await this.persist(); this.refresh();
      const outputs = items.map((_, index) => path.join(absolute, `image-${index + 1}.png`));
      job.imagePaths ||= [];
      const pending = items.map((_,index)=>index).filter(index=>!job.imagePaths[index]);
      if (pending.length) {
        const pendingPrompt = imagePrompt;
        const result = await this.runWorker(job, 'image', { batchMode:true, finalOutputFolder:imageFolder, stripMetadata:job.options.stripMetadata, imageTasks, aspectRatio:job.options.aspectRatio,tableSchema:job.options.tableSchema,tableMinColumns:effectiveOptions(job.options).tableMinColumns,tableMaxColumns:effectiveOptions(job.options).tableMaxColumns,tableMinRows:job.options.tableMinRows,tableMaxRows:job.options.tableMaxRows, imagePrompt:pendingPrompt, outputFiles:outputs, referenceFiles:job.references, conversationUrl:job.copyConversationUrl, referencesAlreadyInConversation:job.copyReferencesUploaded }, absolute);
        if (result.conversationUrl) job.conversationUrls = [...new Set([...(job.conversationUrls || []),result.conversationUrl])];
        if (result.outputFilePaths?.length !== items.length) throw new Error('下载数量不符，保留会话以便继续');
        await this.persist();
      }
      for (let index = 0; index < items.length; index++) {
        if (job.removed) throw new Error('任务已从队列移除');
        if (job.imagePaths[index]) { await fs.access(job.imagePaths[index]); continue; }
        const bytes = await fs.readFile(outputs[index]);
        if (bytes.length < 20) throw new Error('下载图片为空');
        if (job.options.stripMetadata) await fs.writeFile(outputs[index], stripPngMetadata(bytes));
        job.imageHashes ||= [];
        const imageHash = createHash('sha256').update(await fs.readFile(outputs[index])).digest('hex');
        if (job.imageHashes.some((hash, i) => i !== index && hash === imageHash)) throw new Error('第 ' + (index + 1) + ' 张与已完成图片重复，已停止保存');
        job.imageHashes[index] = imageHash;
        const stem = imageFileStem();
        for (let suffix = 1; ; suffix++) {
          const destination = path.join(imageFolder, stem + (suffix === 1 ? '' : '-' + suffix) + '.png');
          try { await fs.copyFile(outputs[index], destination, require('node:fs').constants.COPYFILE_EXCL); job.imagePaths[index] = destination; break; }
          catch (error) { if (error.code !== 'EEXIST') throw error; }
        }
        await fs.unlink(outputs[index]);
        await this.persist(); this.refresh();
      }
      let report = [`# ${job.title}`, `项目 ID：${job.options.projectId || '未指定'}`, `来源笔记：${job.options.notePaths.map(p => `[[${p}]]`).join('、') || '无'}`,
        ...items.map((item, index) => `## ${item.title || `图片 ${index + 1}`}\n\n${item.exactText}\n\n${item.imagePrompt}\n\n![图片 ${index + 1}](${require('node:url').pathToFileURL(job.imagePaths[index]).href})`),
        '## 本次图片提示词', '```text', imagePrompt, '```'].join('\n\n');
      if(storage)report=require('./text-workflow').frontmatter({'所属项目':storage.name,'项目目录':storage.root,'资产形式':'笔记','资产角色':'任务记录','状态':'已完成','生成数量':items.length})+report;
      if (job.removed) throw new Error('任务已从队列移除');
      if (inVault) { const reportPath = normalizePath(`${relative}/结果.md`); const existing = this.app.vault.getAbstractFileByPath?.(reportPath); if (existing) await this.app.vault.modify(existing, report); else await this.app.vault.create(reportPath, report); }
      else await fs.writeFile(path.join(absolute, '结果.md'), report, 'utf8');
      await this.saveImageAssetIndexes(job);
      if (job.options.deleteChatsAfterDownload && job.conversationUrls?.length) { try { await this.cleanupTaskConversations(job); } catch(error) { job.cleanupError = error.message; } }
      job.status = 'succeeded'; job.phase = `已保存 ${outputs.length} 张图片`; new Notice(`${job.title}：生成完成`);
    } catch (error) {
      job.status = 'failed'; job.technicalError = error.message;
      if(job.kind!=='text'&&job.outputPath){try{const checkpoint=JSON.parse(await fs.readFile(path.join(job.outputPath,'batch-state.json'),'utf8'));job.imagePaths ||= [];job.imageHashes ||= [];for(const d of checkpoint.downloaded||[]){const match=path.basename(d.path).match(/^image-(\d+)\.png$/);if(match&&d.finalHash){const index=Number(match[1])-1;job.imagePaths[index]=d.finalPath;job.imageHashes[index]=d.finalHash;}}await fs.copyFile(path.join(job.outputPath,'交付报告.md'),path.join(job.outputPath,'结果.md'));await this.saveImageAssetIndexes(job);}catch(reportError){job.deliveryReportError=reportError.message;}}
      job.error = /填写ChatGPT当前输入框失败|locator\.fill/.test(error.message) ? '提示词填写未确认，任务已暂停；保留当前网页和断点，未重复发送。详细原因已记录在任务日志。' : String(error.message).replace(/\u001b\[[0-9;]*m/g,''); this.paused = true;
      if (!job.removed) new Notice(`${job.kind==='text'?'文案生成':'生图'}失败，队列已暂停：${error.message}`, 12000);
    } finally {
      require('./job-history').finish(job); this.running = false;
      await this.persist(); this.refresh(); if (!this.stopped) void this.drain();
    }
  }
  async cleanupTaskConversations(job) {
    if(this.running && job.status!=='running')throw new Error('共享队列正在运行，请待当前任务完成后清理会话');
    if(job.kind==='text')return this.cleanupTextConversations(job);
    if (job.imagePaths?.length !== job.options.count) throw new Error('图片数量未核验，不能删除会话');
    const hashes = [];
    for (let index = 0; index < job.imagePaths.length; index++) {
      let file = job.imagePaths[index];
      let bytes;
      try { bytes = await fs.readFile(file); }
      catch (error) {
        if (error.code !== 'ENOENT' || !job.imageHashes?.[index]) throw error;
        const folder = path.dirname(file);
        for (const entry of await fs.readdir(folder, {withFileTypes:true})) {
          if (!entry.isFile() || !/\.(png|jpe?g)$/i.test(entry.name)) continue;
          const candidate = path.join(folder,entry.name), content = await fs.readFile(candidate);
          if (createHash('sha256').update(content).digest('hex') === job.imageHashes[index]) { file=candidate; bytes=content; job.imagePaths[index]=candidate; break; }
        }
        if (!bytes) throw new Error('已保存图片找不到或内容已更改，保留GPT会话');
      }
      if (bytes.subarray(0,8).toString('hex') !== '89504e470d0a1a0a' || bytes.length < 100) throw new Error('本地PNG未核验，不能删除会话');
      const hash = createHash('sha256').update(bytes).digest('hex');
      if (job.imageHashes?.[index] && job.imageHashes[index] !== hash) throw new Error('成品内容已更改，保留GPT会话');
      hashes.push(hash);
    }
    if (new Set(hashes).size !== job.options.count) throw new Error('成品图片重复，不能删除会话');
    const pending = (job.conversationUrls || []).filter(url => !job.conversationsDeleted?.includes(url.split('/').pop()));
    const result = pending.length ? await this.runWorker(job, 'cleanup', {conversationUrls:pending}, job.outputPath) : {deleted:[]};
    job.conversationsDeleted = [...new Set([...(job.conversationsDeleted || []),...result.deleted])]; delete job.cleanupError; await this.persist();
  }
  async deleteQueueItem(id) {
    const job = this.state.queue.find(item => item.id === id);
    if (!job) return;
    job.removed = true;
    if (job.status === 'running') {
      this.paused = true;
      this.child?.kill();
    }
    this.state.queue = this.state.queue.filter(item => item.id !== id);
    await this.persist(); this.refresh();
  }
  async clearFinishedQueueItems() {
    this.state.queue = this.state.queue.filter(item => ['queued', 'running'].includes(item.status));
    await this.persist(); this.refresh();
  }
  async tick() {
    if (this.stopped || this.ticking) return;
    this.ticking = true;
    try {
      const now = new Date();
      for (const schedule of this.state.schedules) {
        if (!scheduleDue(schedule, now)) continue;
        schedule.lastRun = now.toISOString(); schedule.lastDay = `${now.getFullYear()}-${now.getMonth() + 1}-${now.getDate()}`;
        if (schedule.mode === 'once') schedule.enabled = false;
        await this.persist();
        try { await this.enqueue(schedule.options, '定时'); schedule.error = ''; }
        catch (error) { schedule.error = error.message; schedule.enabled = false; new Notice(`定时任务已停用：${error.message}`); }
        await this.persist(); this.refresh();
      }
    } finally { this.ticking = false; }
  }
};

Object.assign(module.exports.prototype,require('./text-service'),require('./reference-service'),require('./project-assets'));

class ImageView extends ItemView {
  constructor(leaf, plugin) { super(leaf); this.plugin = plugin; }
  getViewType() { return VIEW; }
  getDisplayText() { return 'GPT网页批量生成'; }
  getIcon() { return 'image-plus'; }
  async onOpen() { this.render(); }
  action(parent, title, handler) {
    const button = parent.createEl('button', { text: title });
    button.onclick = async () => { button.disabled = true; try { await handler(); } catch (error) { new Notice(error.message, 10000); } finally { button.disabled = false; } };
    return button;
  }
  async openFile(file){return TextView.prototype.openFile.call(this,file);}
  render() {
    const el=this.contentEl;el.empty();el.addClass('gpt-web-images');
    const header=el.createDiv({cls:'gpt-generator-header'});header.createEl('h2',{text:'GPT网页批量生成'});
    const nav=header.createDiv({cls:'gpt-web-actions'});
    for(const [mode,label]of [['image','图片生成'],['text','文案生成']]){
      const b=this.action(nav,label,async()=>{this.plugin.state.panelMode=mode;await this.plugin.persist();this.render();});
      b.setAttribute('aria-pressed',String((this.plugin.state.panelMode||'image')===mode));
    }
    const body=el.createDiv({cls:'gpt-generator-body'});
    if(this.plugin.state.panelMode==='text')TextView.prototype.render.call(this,body);
    else this.renderImage(body);
  }
  renderImage(container = this.contentEl) {
    const ui=createDashboard(container);let el=ui.task;
    const plugin = this.plugin, state = plugin.state, options = state.options;
    const actions = el.createDiv({ cls: 'gpt-web-actions' });
    this.action(actions, '打开 GPT生图数据库表格', () => plugin.openDatabase());
    this.action(actions, '检查运行环境', async () => new Notice(await plugin.checkRuntime()));
    this.action(actions, '打开 ChatGPT / 首次登录', () => plugin.login());
    this.action(actions, '打开输出目录', () => require('electron').shell.openPath(resolveOutputFolder(plugin.root(), normalizeOptions(options).outputFolder)));

    el.createEl('label',{text:'选择提示词模板'});
    const templateRow = el.createDiv({ cls: 'gpt-web-actions gpt-template-row' });
    const templates = templateRow.createEl('select'); templates.createEl('option', { text: '选择提示词模板', value: '' });
    const templateGroups=new Map();state.templates.forEach(template=>{const project=template.options.projectRoot?.split('/').pop()||'未指定项目';let group=templateGroups.get(project);if(!group){group=templates.createEl('optgroup');group.setAttribute('label',project);templateGroups.set(project,group);}group.createEl('option',{text:template.name,value:template.id});});
    templates.value = state.selectedTemplateId || '';
    templates.onchange = async () => {
      if (!templates.value) return;
      try { await plugin.selectTemplate(templates.value); this.render(); }
      catch (error) { templates.value = state.selectedTemplateId || ''; new Notice(`模板加载失败：${error.message}`, 10000); }
    };
    const manage=fold(el,'保存或管理模板');
    const name = manage.createEl('input', { placeholder: '模板名称' });
    this.action(manage, '保存模板', async () => {
      if (!name.value.trim()) throw new Error('请输入模板名称');
      const saved = normalizeOptions({ ...options, referencePaths: [] });
      const existing = state.templates.find(t => t.name === name.value.trim());
      if (existing) existing.options = saved; else state.templates.push({ id: randomUUID(), name: name.value.trim(), options: saved });
      await plugin.persist(); this.render();
    });
    this.action(manage, '删除所选模板', async () => { state.templates = state.templates.filter(t => t.id !== templates.value); await plugin.persist(); this.render(); });
    manage.createEl('small', { text: '模板保留笔记、参数和参考图目录；单个工作流的最新数据库字段优先。' });

    const field = (label, key, choices) => {
      const setting = new Setting(el).setName(label);
      if (choices) setting.addDropdown(control => {
        choices.forEach(([value, text]) => control.addOption(value, text));
        control.setValue(String(options[key])).onChange(async value => { options[key] = key === 'count' ? Number(value) : value; await plugin.persist(); if(key==='count')this.render(); });
      });
      else setting.addText(control => control.setValue(String(options[key] || '')).onChange(async value => { options[key] = value; if(key==='referenceFolder' && value.trim())options.referenceInputMode='folder'; if(key==='outputFolder'){state.preferredOutputFolder=value;if(state.projectLayoutEnabled){state.projectOutputFolders||={};state.projectOutputFolders[options.projectRoot||state.projectRoot]=value;}} await plugin.persist(); }));
    };
    el=fold(manage,'项目与资产信息（可选）');field('资产标题', 'title'); field('项目 ID', 'projectId');el=ui.task;
    el.createEl('label', { text: '附加提示词（非必填）' });
    const request = el.createEl('textarea');
    request.placeholder = '此处填写图片生成提示词，该提示词优先级高于提示词模板中的提示词，填写后将根据附加提示词和提示词模板生成最终版的提示词，此项不填写则默认使用提示词模板中的提示词。';
    request.value = options.prompt; request.onchange = async () => { options.prompt = request.value; await plugin.persist(); };
    el=fold(ui.task,`知识库笔记 · 已选 ${options.notePaths.length} 篇`);
    el.createEl('small', { text: '选中笔记的原文和属性会随本次任务发送给 ChatGPT，作为文案和生图提示词的依据。选择工作流模板会自动选中其规则笔记，通常无需另选；额外笔记用于补充数据或规则。' });
    const filter = el.createEl('input', { placeholder: '搜索笔记或文件夹路径' });
    const notes = el.createDiv({ cls: 'gpt-web-note-list' });
    const drawNotes = () => {
      notes.empty(); const files = plugin.app.vault.getMarkdownFiles().filter(file =>
        (!file.path.startsWith(`${options.outputFolder}/`) || options.notePaths.includes(file.path) || state.templates.some(template => template.options.notePaths?.includes(file.path))) &&
        file.path.toLowerCase().includes(filter.value.toLowerCase())).sort((a, b) => Number(options.notePaths.includes(b.path)) - Number(options.notePaths.includes(a.path)));
      this.action(notes, '选择筛选结果（最多 50 篇）', async () => { if (files.length > 50) throw new Error('筛选结果超过 50 篇，请缩小范围'); options.notePaths = [...new Set([...options.notePaths, ...files.map(file => file.path)])]; await plugin.persist(); this.render(); });
      files.slice(0, 200).forEach(file => {
        const label = notes.createEl('label'); const input = label.createEl('input', { type: 'checkbox' }); input.checked = options.notePaths.includes(file.path);
        label.appendText(file.path); input.onchange = async () => { options.notePaths = input.checked ? [...new Set([...options.notePaths, file.path])] : options.notePaths.filter(p => p !== file.path); await plugin.persist(); };
      });
      if (files.length > 200) notes.createEl('p', { text: '仅显示前 200 篇，请搜索缩小范围。' });
    }; filter.oninput = drawNotes; drawNotes();
    const selection = el.createDiv({ cls: 'gpt-web-actions' });
    this.action(selection, '使用当前笔记', async () => { const file = plugin.app.workspace.getActiveFile(); if (!file || file.extension !== 'md') throw new Error('请先打开一篇 Markdown 笔记'); options.notePaths = [file.path]; await plugin.persist(); this.render(); });
    this.action(selection, '清空笔记', async () => { options.notePaths = []; await plugin.persist(); this.render(); });
    el.createEl('small', { text: options.notePaths.join('；') || '未选择笔记' });

    el=ui.settings;field('生成方式', 'generationMode', [['text-to-image', '文生图'], ['reference-guided', '参考图引导'], ['image-to-image', '图生图']]);
    el=fold(ui.task,'参考图 · '+(options.referenceInputMode==='folder'?'文件夹轮换':options.referencePaths.length+' 张已上传'));
    field('参考图来源', 'referenceInputMode', [['upload', '上传参考图'], ['folder', '参考图文件夹']]);
    field('参考图选择方式', 'referenceSelectionMode', [['sequential', '按文件名顺序轮换'], ['random', '随机轮换（用完再洗牌）']]);
    field('参考图形式', 'referenceForm', [['single', '单参考图'], ['composite', '复合参考图（多图融合生成1张）']]);
    field('每张成品参考图数量', 'referencesPerImage', Array.from({length:9},(_,i)=>[String(i+2),String(i+2)+'张']));
    field('参考图用途', 'referenceRoleMode', [['per-image', '逐张参考图'], ['template-and-style-source', '首张模板 + 其余风格来源']]);
    const uploads = el.createEl('input', { type: 'file' }); uploads.accept = 'image/png,image/jpeg,image/webp'; uploads.multiple = true;
    uploads.onchange = async () => {
      const { webUtils } = require('electron'); const files = Array.from(uploads.files || []);
      options.referencePaths = files.map(file => webUtils?.getPathForFile(file) || file.path);
      if(options.referencePaths.length)options.referenceInputMode='upload';
      await plugin.persist(); this.render();
    };
    el.createEl('small', { text: options.referencePaths.join('；') || '未上传参考图' });
    field('参考图文件夹（按所选方式取图）', 'referenceFolder');
    const folderActions=el.createDiv({cls:'gpt-web-actions'});
    this.action(folderActions,'选择参考图文件夹…',()=>plugin.pickReferenceFolder());
    this.action(folderActions,'打开参考图文件夹',()=>plugin.openReferenceFolder());
    const lastSelection = state.lastReferenceSelection;
    if (lastSelection) el.createEl('small', { text: '上次参考图：第 ' + lastSelection.indices.join('、') + ' 张（共 ' + lastSelection.total + ' 张）；' + (lastSelection.mode==='random'?'本任务随机，用完全部图片再洗牌循环；下个任务重新随机，不改变顺序轮换进度。':'顺序轮换；下次从第 '+(lastSelection.next + 1 + Number(lastSelection.pinned))+' 张开始，用完循环。') + '入队即记录，失败不自动重发。' });
    this.action(el, '清空参考图/文件夹', async () => { options.referencePaths = []; options.referenceFolder = ''; await plugin.persist(); this.render(); });
    const designs=fold(ui.settings,'设计变量 · 指定或随机');designs.open=true;
    designs.createEl('small',{text:'来源：'+(plugin.designSource==='插件内置默认风格库'||!plugin.designSource?'内置风格库':'风格MD文档')+'；MD优先。每张独立随机，重试沿用；附加提示词优先。'});
    new Setting(designs).setName('设计配置方式').addDropdown(c=>c.addOption('batch','整批统一配置').addOption('per-image','逐张独立配置').setValue(options.designScope||'batch').onChange(async v=>{options.designScope=v;await plugin.persist();this.render();}));
    let designChoices=options.designChoices||{};
    if(options.designScope==='per-image'){
      const index=Math.max(0,Math.min((options.count||1)-1,Number(state.designEditingIndex)||0));state.designEditingIndex=index;
      options.imageDesignChoices||={};options.imageDesignChoices[index]||={};designChoices=options.imageDesignChoices[index];
      new Setting(designs).setName('正在配置的图片').addDropdown(c=>{for(let i=0;i<(options.count||1);i++)c.addOption(String(i),'第'+(i+1)+'张');c.setValue(String(index)).onChange(async v=>{state.designEditingIndex=Number(v);await plugin.persist();this.render();});});
      designs.createEl('small',{text:'当前仅编辑第'+(index+1)+'张；未指定的变量继承整批配置。每张最终方案按图片编号保存，重试不改变。'});
      this.action(designs,'本张全部随机',async()=>{options.imageDesignChoices[index]=Object.fromEntries(Object.keys(plugin.designCatalog||{}).map(k=>[k,'random']));await plugin.persist();this.render();});
      this.action(designs,'本张继承整批',async()=>{options.imageDesignChoices[index]={};await plugin.persist();this.render();});
    }
    this.action(designs,'全部随机',async()=>{options.designChoices=Object.fromEntries(Object.keys(plugin.designCatalog||{}).map(k=>[k,'random']));await plugin.persist();this.render();});
    this.action(designs,'全部沿用模板',async()=>{options.designChoices={};await plugin.persist();this.render();});
    if(!Object.keys(plugin.designCatalog||{}).length)designs.createEl('small',{text:'设计变量尚未加载或来源文档格式有误，请检查来源文档并重新打开插件。'});
    for(const [key,values] of Object.entries(plugin.designCatalog||{})){
      const row=new Setting(designs).setName(key+'（'+values.length+'种）');
      row.addDropdown(c=>{
      if(options.designScope==='per-image')c.addOption('inherit','继承整批配置');c.addOption('template','沿用模板 / 参考图');c.addOption('random','随机');for(const value of values)c.addOption(value,value);
      c.setValue(designChoices[key]||(options.designScope==='per-image'?'inherit':'template')).onChange(async value=>{if(options.designScope==='per-image'){if(value==='inherit')delete designChoices[key];else designChoices[key]=value;}else{options.designChoices||={};options.designChoices[key]=value;}await plugin.persist();this.render();});
    });
      const chosen=designChoices[key]||(options.designScope==='per-image'?(options.designChoices?.[key]||'template'):'template');
      row.setDesc('当前：'+(chosen==='template'?'沿用模板 / 参考图':chosen==='random'?'每张成品独立随机':chosen)+(key==='基础设计风格'&&plugin.designFeatures?.[chosen]?' · '+plugin.designFeatures[chosen]:''));
    }
    const advanced=fold(ui.settings,'高级设置与提示词');el=advanced;field('模型偏好', 'model', [['gpt-image-2', 'gpt-image-2'], ['auto', 'ChatGPT 自动']]);
    el=ui.settings;field('图片比例', 'aspectRatio', ['3:4', '4:3', '9:16', '16:9', '1:1', '2.35:1', 'auto'].map(v => [v, v]));
    field('图片尺寸偏好', 'size', [['', '自动（按比例）'], ['1024x1024', '1024 × 1024'], ['1024x1536', '1024 × 1536'], ['1536x1024', '1536 × 1024']]);
    field('质量偏好', 'quality', ['auto', 'low', 'medium', 'high'].map(v => [v, v]));
    field('批量图文组数', 'count', Array.from({ length: 10 }, (_, i) => [String(i + 1), `${i + 1} 组 / ${i + 1} 张独立图片`]));
    field('生成数量规则', 'countMode', [['fixed', '使用上面指定的组数'], ['source-minus-template', '参考图张数减 1（首张为模板）']]);
    el.createEl('small',{text:'文生图：每次提交1份独立提示词。图生图：每次上传1张参考图及对应提示词。每次只生成1张，下载核验后继续下一张，全程同一会话。'});
    field('成品图片输出目录（支持任意本地文件夹）', 'outputFolder');
    this.action(el, '选择输出文件夹…', () => plugin.pickOutputFolder());
    el.createEl('small',{text:'PNG直接存到所选目录；任务资料仅留在仓库。'});
    new Setting(el).setName('下载核验成功后删除本任务 GPT 会话').setDesc('全部图片已保存且数量、格式和去重校验通过后才删除；失败时保留会话。不删除其他聊天。').addToggle(toggle => toggle.setValue(options.deleteChatsAfterDownload).onChange(async value => { options.deleteChatsAfterDownload = value; await plugin.persist(); }));
    new Setting(el).setName('下载后清理 PNG 文字/EXIF 元数据').setDesc('不修改图片像素，不移除可见水印。').addToggle(toggle => toggle.setValue(options.stripMetadata).onChange(async value => { options.stripMetadata = value; await plugin.persist(); }));

    const details = advanced.createEl('details'); details.createEl('summary', { text: '提示词模板与预览' });
    for (const [key, label] of [['copyTemplate', '文案生成提示词（留空使用默认）'], ['imageTemplate', '图片生成提示词（留空使用默认）']]) {
      details.createEl('p', { text: label }); const area = details.createEl('textarea'); area.value = options[key];
      area.onchange = async () => { options[key] = area.value; await plugin.persist(); };
    }
    const preview = details.createEl('textarea'); preview.readOnly = true; preview.placeholder = '点击预览，查看将发送给 ChatGPT 的文案提示词及所选原文。图片提示词在文案生成后保存。';
    this.action(details, '预览文案提示词', async () => { preview.value = await plugin.preview(); });
    this.action(details, '复制预览提示词', async () => { const text = await plugin.preview(); preview.value = text; await navigator.clipboard.writeText(text); new Notice('已复制提示词'); });
    const submit=ui.task.createDiv({cls:'gpt-submit'});submit.createEl('small',{text:'选中的笔记、要求和参考图会发送给ChatGPT。'});
    this.action(submit, '加入 ChatGPT 网页生图队列', () => plugin.enqueue(options));

    el=fold(ui.settings,'定时任务 · '+state.schedules.filter(s=>s.enabled).length+' 个启用');
    el.createEl('small', { text: '仅在 Obsidian 和插件运行时触发；每日任务不补跑错过的时间；一次任务到期后首次检查执行。默认未创建定时任务。' });
    const scheduleRow = el.createDiv({ cls: 'gpt-web-actions' });
    const mode = scheduleRow.createEl('select'); mode.createEl('option', { value: 'daily', text: '每天执行' }); mode.createEl('option', { value: 'once', text: '指定日期一次' });
    const at = scheduleRow.createEl('input', { type: 'time' }); at.value = '09:00'; mode.onchange = () => { at.type = mode.value === 'daily' ? 'time' : 'datetime-local'; at.value = mode.value === 'daily' ? '09:00' : ''; };
    this.action(scheduleRow, '创建并启用定时任务', async () => {
      if (!at.value || (mode.value === 'once' && Date.parse(at.value) <= Date.now())) throw new Error('请选择有效的未来时间');
      const saved = normalizeOptions(options); await plugin.context(saved); await plugin.references(saved); await plugin.checkRuntime();
      if (!saved.prompt.trim() && !saved.notePaths.length) throw new Error('请填写任务或选择笔记');
      state.schedules.push({ id: randomUUID(), enabled: true, mode: mode.value, time: mode.value === 'daily' ? at.value : '', runAt: mode.value === 'once' ? new Date(at.value).toISOString() : '', options: structuredClone(saved) });
      await plugin.persist(); this.render();
    });
    state.schedules.forEach(schedule => {
      const row = el.createDiv({ cls: 'gpt-web-job' }); row.createEl('span', { text: `${schedule.enabled ? '启用' : '停用'} · ${schedule.mode === 'daily' ? `每日 ${schedule.time}` : schedule.runAt} · ${schedule.options.title || '未命名'} ${schedule.error || ''}` });
      this.action(row, schedule.enabled ? '停用' : '启用', async () => { schedule.enabled = !schedule.enabled; await plugin.persist(); this.render(); });
      this.action(row, '删除', async () => { state.schedules = state.schedules.filter(s => s.id !== schedule.id); await plugin.persist(); this.render(); });
    });
    ui.settings.appendChild(advanced);renderSharedQueue(this,ui.queue);finishDashboard(container);
  }
}

class ImageSettings extends PluginSettingTab {
  constructor(app, plugin) { super(app, plugin); this.plugin = plugin; }
  display() {
    this.containerEl.empty();
    this.containerEl.createEl('h2', { text: 'GPT网页批量生图运行环境' });
    this.containerEl.createEl('p', { text: '插件自带 Node 和网页执行器，不依赖外部 Node 安装。仅支持桌面 Windows。Chrome 登录资料保存在本机 LocalAppData，不随笔记同步。' });
    for (const [key, label] of [['chromePath', 'Chrome 可执行文件']]) {
      new Setting(this.containerEl).setName(label).addText(text => text.setValue(this.plugin.state[key]).onChange(async value => { this.plugin.state[key] = value.trim(); await this.plugin.persist(); }));
    }
    this.containerEl.createEl('h3', { text: '本机工具与大型任务同步规则' });
    new Setting(this.containerEl).setName('自动排除本机运行目录').setDesc('默认开启；识别依赖、模型、缓存、大型工具和任务。只追加文件夹排除，不改变媒体类型开关、不删除云端文件。规则和记录仅保存在本机。').addToggle(toggle => toggle.setValue(this.plugin.localSyncPolicy?.settings.enabled ?? true).onChange(value => this.plugin.localSyncPolicy.setEnabled(value)));
    new Setting(this.containerEl).setName('检查同步排除').setDesc('大型工具默认64MB，任务非媒体数据默认128MB；业务根目录不会因体积被整体排除。').addButton(button => button.setButtonText('立即扫描').onClick(async () => { const result = await this.plugin.localSyncPolicy.scan(); new Notice(result.disabled ? '请先开启自动排除' : `新增排除 ${result.added.length} 个文件夹`); })).addButton(button => button.setButtonText('查看本机记录').onClick(() => require('electron').shell.openPath(this.plugin.localSyncPolicy.file)));
  }
}
