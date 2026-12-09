const fields = ['行业', '目标人群', '平台', '图片比例', '语气风格', '文字清晰度', '核心卖点', '禁用词', '参考文案', '参考图片方向', '状态', '更新时间'];
const databasePath = 'GPT网页批量生图/GPT生图.base';

function readFields(content, parseYaml) {
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  const properties = frontmatter ? parseYaml(frontmatter[1]) || {} : {};
  for (const field of fields) {
    if (Object.prototype.hasOwnProperty.call(properties, field)) continue;
    const escaped = field.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const section = content.match(new RegExp(`^## ${escaped}\\s*\\r?\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm'));
    const value = section?.[1]?.trim() || '';
    properties[field] = value === '（原字段为空）' ? '' : value;
  }
  return properties;
}

function renderNote(properties, source, root = 'GPT网页批量生图', targetDatabase = root+'/GPT生图.base') {
  return ['---', ...Object.entries(properties).map(([key, value]) => `${JSON.stringify(key)}: ${JSON.stringify(value ?? '')}`), '---', '',
    '在 [['+targetDatabase+'|图片工作流数据库]] 中查看、筛选和编辑各项字段。长提示词可打开对应单元格编辑。', '',
    `原始来源：[Notion GPT生图](${source})`, '',
    '这些字段保存业务规则和历史样例，不代表已核验的当前库存或价格。生图会读取这里的最新属性。', ''].join('\n').replaceAll('GPT网页批量生图',root);
}

function renderDatabase(root = 'GPT网页批量生图') {
  const order = ['file.name', ...fields.map(field => `note.${field}`)];
  return [
    'filters:', '  and:', '    - \'file.inFolder("GPT网页批量生图/工作流模板")\'', '    - \'file.ext == "md"\'',
    'properties:', '  file.name:', '    displayName: 标题',
    ...fields.flatMap(field => [`  ${JSON.stringify(`note.${field}`)}:`, `    displayName: ${JSON.stringify(field)}`]),
    'views:', '  - type: table', '    name: 全部工作流', '    rowHeight: tall', '    order:', ...order.map(key => `      - ${JSON.stringify(key)}`),
    '  - type: table', '    name: 提示词编辑', '    rowHeight: tall', '    order:',
    ...['file.name', 'note.参考文案', 'note.参考图片方向', 'note.禁用词', 'note.文字清晰度'].map(key => `      - ${JSON.stringify(key)}`), '',
  ].join('\n').replaceAll('GPT网页批量生图',root);
}

function applyLiveFields(options, properties) {
  const next = { ...options };
  if(properties['项目目录'])next.projectRoot=String(properties['项目目录']);
  next.tableSchema = properties['表格结构'] === '深圳资源9列' ? 'shenzhen-resource-9' : undefined;
  const rows=String(properties['表格数据行数']||'').match(/(\d+)\D+(\d+)/);
  next.tableMinRows=rows?Number(rows[1]):15;next.tableMaxRows=rows?Number(rows[2]):20;next.omitTableFooter=properties['底部说明']==='不显示'||next.tableSchema==='shenzhen-resource-9';
  next.templateMinRows=next.tableMinRows;next.templateMaxRows=next.tableMaxRows;
  next.requireConcreteTableData = properties['数据生成方式'] === '按规则组合具体数据';
  if (Object.prototype.hasOwnProperty.call(properties, '参考图片方向')) next.imageTemplate = String(properties['参考图片方向'] || '');
  const ratio = String(properties['图片比例'] || '').match(/\d+(?:\.\d+)?\s*:\s*\d+/)?.[0];
  if (ratio) next.aspectRatio = ratio.replace(/\s/g, '');
  const size = String(properties['图片比例'] || '').match(/(\d{3,5})\s*[*x×]\s*(\d{3,5})/i);
  if (size) next.size = `${size[1]}x${size[2]}`;
  return next;
}

module.exports = { fields, databasePath, readFields, renderNote, renderDatabase, applyLiveFields };
