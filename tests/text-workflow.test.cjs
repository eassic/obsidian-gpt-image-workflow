const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const f = require("../src/text-workflow");
function response(start, count) {
  return JSON.stringify({ 文案组: Array.from({ length: count }, (_, g) => ({ 组号: start + g, 文案: Array.from({ length: 6 }, (_2, i) => ({ 序号: i + 1, 需求: "出售公司", 意向: "2万", 预算: "", 公司情况: "成立" + (start + g) + "年，案例" + i, 行业: "科技", 其他情况: "深圳第" + (start + g) + "组第" + i + "家公司", 实际估值: "1.8万–2.2万" })) })) });
}
test("text counts are groups without image ten-count limit; exact six records enforced", () => {
  assert.equal(f.groupCount(11), 11);
  for (const x of [0, 1.5, "abc"]) assert.throws(() => f.groupCount(x));
  assert.equal(f.parseTextGroups(response(3, 2), 3, 2).length, 2);
  assert.throws(() => f.parseTextGroups(response(3, 1), 3, 2));
  let bad = JSON.parse(response(1, 1));
  bad.文案组[0].文案.pop();
  assert.throws(() => f.parseTextGroups(JSON.stringify(bad), 1, 1));
  bad = JSON.parse(response(1, 1));
  bad.文案组[0].文案[0].实际估值 = "待核实";
  assert.throws(() => f.parseTextGroups(JSON.stringify(bad), 1, 1));
  const first = f.parseTextGroups(response(1, 1), 1, 1);
  assert.throws(() => f.parseTextGroups(response(1, 1), 1, 1, first[0].cases.map(f.caseFingerprint)));
});
test("native Bases has workflow, group and case views with knowledge references", () => {
  const db = require("yaml").parse(f.renderTextDatabase());
  assert.equal(db.views.length, 3);
  assert.ok(db.views[2].order.includes("知识库引用"));
  assert.match(f.defaultTextWorkflow(), /\[\[财税\/公司转让\/公司转让估值知识\]\]/);
});
const old = Module._load;
Module._load = function(name, ...a) {
  if (name === "obsidian") return {};
  return old.call(this, name, ...a);
};
const service = require("../src/text-service");
Module._load = old;
test("three groups save eighteen cases, reuse chat, resume only remaining group and verify hashes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "gpt-text-test-"));
  const entries = /* @__PURE__ */ new Map();
  const vault = { getAbstractFileByPath: (p) => entries.get(p), createFolder: async (p) => {
    await fs.mkdir(path.join(root, p), { recursive: true });
    entries.set(p, { path: p });
  }, create: async (p, t) => {
    await fs.writeFile(path.join(root, p), t);
    entries.set(p, { path: p });
  }, modify: async (p, t) => fs.writeFile(path.join(root, p.path), t), read: async (p) => fs.readFile(path.join(root, p.path), "utf8") };
  const plugin = { ...service,state:{}, app: { vault }, root: () => root,workRoot:()=>"GPT网页批量生图", persist: async () => {
  }, refresh: () => {
  } };
  let requests = [];
  let fail = true;
  plugin.runWorker = async (job2, mode, payload) => {
    assert.equal(mode, "copy");
    assert.deepEqual(payload.referenceFiles, []);
    const start = Number(payload.copyPrompt.match(/组号从(\d+)/)[1]);
    requests.push(start);
    if (start === 3 && fail) throw Error("network lost");
    if (start === 3) assert.equal(payload.copyExistingUrl, "https://chatgpt.com/c/12345678-1234-1234-1234-123456789abc");
    return { copyResponse: response(start, start === 1 ? 2 : 1), conversationUrl: "https://chatgpt.com/c/12345678-1234-1234-1234-123456789abc" };
  };
  const job = { id: "test", groupCount: 3, options: { deleteChatsAfterSave: false }, textOptions: {}, sources: { workflow: "每组6条", knowledge: "参考规则", workflowPath: "流程.md", knowledgePath: "知识.md" } };
  await assert.rejects(plugin.runTextJob(job), /network lost/);
  assert.equal(job.textGroups.length, 2);
  fail = false;
  await plugin.runTextJob(job);
  assert.deepEqual(requests, [1, 3, 3]);
  assert.equal(job.status, "succeeded");
  assert.equal(job.textGroups.flatMap((g) => g.casePaths).length, 18);
  await plugin.verifyTextJob(job);
  await vault.modify(entries.get(job.textGroups[0].casePaths[0]), "corrupt");
  await assert.rejects(plugin.verifyTextJob(job), /更改/);
  await fs.rm(root, { recursive: true, force: true });
});
