const {createDashboard,renderSharedQueue,finishDashboard}=require('./dashboard');
const { ItemView, Notice, Setting } = require("obsidian");
const { TEXT_VIEW, textDefaults, textDatabasePath, groupCount, textPrompt } = require("./text-workflow");
class TextView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
  }
  getViewType() {
    return TEXT_VIEW;
  }
  getDisplayText() {
    return "GPT网页—批量文案生成";
  }
  getIcon() {
    return "text";
  }
  async onOpen() {
    this.render();
  }
  action(el, label, fn) {
    const b = el.createEl("button", { text: label });
    b.onclick = async () => {
      b.disabled = true;
      try {
        await fn();
      } catch (e) {
        new Notice(e.message, 1e4);
      } finally {
        b.disabled = false;
      }
    };
    return b;
  }
  render(container = this.contentEl) {
    const p = this.plugin,ui=createDashboard(container);let el=ui.task;
    const options = p.state.textOptions || textDefaults;
    el.createEl("p", { text: "与生图共用全局队列，按加入顺序串行执行。输入生成组数 → 引用工作流和估值知识 → GPT网页生成 → 保存文案组与单条文案数据库。每组固定6条，只生成文字。" });
    const actions = el.createDiv({ cls: "gpt-web-actions" });
    this.action(actions, "打开文案数据库", () => p.openTextDatabase());
    this.action(actions, "打开工作流笔记", () => this.openFile(options.workflowPath));
    this.action(actions, "打开引用知识库", async () => this.openFile((await p.readTextSources(options)).knowledgePath));
    this.action(actions, "打开 ChatGPT / 首次登录", () => p.login());
    el=ui.settings;new Setting(el).setName("工作流笔记").addText((c) => c.setValue(options.workflowPath).onChange(async (value) => {
      options.workflowPath = value;
      await p.persist();
    }));
    new Setting(el).setName("生成组数（每组6条）").setDesc("输入N就生成N组，共6×N条；组数多时自动分批持续执行，不限制为10组。").addText((c) => {
      c.inputEl.type = "number";
      c.inputEl.min = "1";
      c.inputEl.step = "1";
      c.setValue(String(options.groupCount)).onChange(async (value) => {
        options.groupCount = Number(value);
        await p.persist();
      });
    });
    el=ui.task;const request = el.createEl("textarea", { placeholder: "补充要求（可选），例如行业、地区、买卖比例；组数以输入框为准" });
    request.value = options.request || "";
    request.onchange = async () => {
      options.request = request.value;
      await p.persist();
    };
    el=ui.settings;new Setting(el).setName("保存核验后删除本任务 GPT 会话").setDesc("文案组数、每组6条和文件完整性核验通过后才清理；失败时保留会话与断点。").addToggle((c) => c.setValue(options.deleteChatsAfterSave !== false).onChange(async (value) => {
      options.deleteChatsAfterSave = value;
      await p.persist();
    }));
    const preview = ui.task.createEl("details");
    preview.createEl("summary", { text: "提示词与知识库引用预览" });
    const area = preview.createEl("textarea");
    area.readOnly = true;
    this.action(preview, "读取最新规则并预览首批", async () => {
      const sources = await p.readTextSources(options);
      area.value = textPrompt({ ...sources, start: 1, count: Math.min(2, groupCount(options.groupCount)), request: options.request });
    });
    const submit=ui.task.createDiv({cls:"gpt-submit"});this.action(submit, "开始 GPT 网页批量生成文案", async () => {
      await p.enqueueText(options);
      this.render();
    });
    renderSharedQueue(this,ui.queue);finishDashboard(container);
  }
  async openFile(file) {
    const found = this.app.vault.getAbstractFileByPath(file);
    if (!found) throw Error("笔记或数据库不存在");
    await this.app.workspace.getLeaf("tab").openFile(found);
  }
}
module.exports = { TextView };
