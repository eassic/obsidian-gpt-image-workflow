const path = require("node:path");
function fold(el, title) {
  const d = el.createEl("details", { cls: "gpt-fold" });
  d.createEl("summary", { text: title });
  return d;
}
function createDashboard(el) {
  el.empty();
  el.addClass("gpt-generator-body");
  const grid = el.createDiv({ cls: "gpt-workspace" });
  const card = (title, cls) => {
    const c = grid.createDiv({ cls: "gpt-card " + cls });
    c.createEl("h3", { text: title });
    return c;
  };
  return { task: card("任务与素材", "gpt-task-card"), settings: card("生成设置", "gpt-settings-card"), queue: card("共享队列", "gpt-queue-card") };
}
function renderSharedQueue(view, el) {
  const p = view.plugin, queue = p.state.queue;
  el.createEl("small", { text: (p.running ? "正在执行" : p.paused ? "已暂停" : "空闲") + " · " + queue.filter((j) => j.status === "queued").length + " 个等待 · 图片与文案串行运行" });
  const controls = el.createDiv({ cls: "gpt-web-actions" });
  view.action(controls, p.paused ? "继续队列" : "暂停后续", () => {
    p.paused = !p.paused;
    if (!p.paused) void p.drain();
    p.refresh();
  });
  view.action(controls, "清空已结束", () => p.clearFinishedQueueItems());
  const list = el.createDiv({ cls: "gpt-queue-list" });
  const rank = (j) => j.status === "running" ? 0 : j.status === "queued" ? 1 : 2;
  queue.map((j, i) => ({ j, i })).sort((a, b) => rank(a.j) - rank(b.j) || (rank(a.j) < 2 ? a.i - b.i : b.i - a.i)).slice(0, 30).forEach(({ j: job }) => {
    const ended = ["succeeded", "cancelled"].includes(job.status), row = ended ? fold(list, (job.kind === "text" ? "文案 · " : "图片 · ") + job.title + " · " + job.status) : list.createDiv({ cls: "gpt-web-job" });
    if (!ended) row.createEl("strong", { text: (job.kind === "text" ? "文案 · " : "图片 · ") + job.title });
    row.createEl("p", { text: job.phase || job.status });
    if (job.error) fold(row, "查看失败原因").createEl("small", { text: job.error });
    if (job.cleanupError) row.createEl("small", { text: "结果已保存；会话清理失败：" + job.cleanupError });
    if (job.references?.length) fold(row, "本次 " + job.references.length + " 张参考图").createEl("small", { text: job.references.map((f) => path.basename(f)).join("；") });
    if (job.textSummary) view.action(row, "打开文案", () => view.openFile(job.textSummary));
    if (job.outputPath) view.action(row, "任务目录", () => require("electron").shell.openPath(job.outputPath));
    if (!job.superseded && ["failed", "interrupted"].includes(job.status)) view.action(row, "重试未完成", async () => {
      job.status = "queued";
      delete job.error;
      p.paused = false;
      await p.persist();
      void p.drain();
      p.refresh();
    });
    if (job.status === "succeeded" && job.conversationUrls?.length && (job.conversationsDeleted?.length || 0) < new Set(job.conversationUrls).size) view.action(row, "清理会话", () => p.cleanupTaskConversations(job));
    view.action(row, job.status === "running" ? "停止并删除" : "删除记录", () => p.deleteQueueItem(job.id));
  });
  if (!queue.length) list.createEl("p", { text: "暂无任务，开始生成后在这里查看进度。" });
}
function finishDashboard(el) {
  el.querySelectorAll(".setting-item").forEach((row) => {
    const d = row.querySelector(".setting-item-description");
    if (d?.textContent) row.title = d.textContent;
  });
  el.querySelectorAll("input[type=text]").forEach((input) => {
    input.title = input.value;
  });
}
module.exports = { fold, createDashboard, renderSharedQueue, finishDashboard };
