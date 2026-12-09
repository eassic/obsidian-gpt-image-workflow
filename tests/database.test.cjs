const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const YAML = require('yaml');
const db = require('../src/database');

test('migrate all 6 records without losing original field text, including **, quotes and newlines', () => {
  const source = JSON.parse(fs.readFileSync(`${__dirname}/../examples/notion-workflows.json`, 'utf8'));
  for (const row of source.rows) {
    const original = row.slice(1).map((value, index) => `## ${db.fields[index]}\n\n${value || '（原字段为空）'}`).join('\n\n');
    const properties = db.readFields(original, YAML.parse);
    db.fields.forEach((field, index) => assert.equal(properties[field], row[index + 1]));
    const roundtrip = db.readFields(db.renderNote(properties, source.source), YAML.parse);
    assert.deepEqual(roundtrip, properties);
  }
});

test('database edits override stale prompt and ratio, while preserving other task options', () => {
  const options = { imageTemplate: '旧提示词', aspectRatio: '3:4', size: '', count: 3 };
  const latest = db.applyLiveFields(options, { 参考图片方向: '修改后的提示词', 图片比例: '比例16:9 分辨率1920*1080' });
  assert.equal(latest.imageTemplate, '修改后的提示词');
  assert.equal(latest.aspectRatio, '16:9'); assert.equal(latest.size, ''); assert.equal(latest.count, 3);
  assert.equal(db.applyLiveFields({ ...options, size: '1024x1024' }, { 图片比例: '比例16:9 分辨率1920*1080' }).size, '1024x1024');
  assert.equal(db.applyLiveFields(options, { 参考图片方向: '' }).imageTemplate, '');
});

test('native database has both views and only queries the workflow folder', () => {
  const base = YAML.parse(db.renderDatabase());
  assert.equal(base.views.length, 2);
  assert.equal(base.views[0].order.length, 13);
  assert.match(base.filters.and[0], /file.inFolder\("GPT网页批量生图\/工作流模板"\)/);
});
