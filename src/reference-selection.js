const { createHash } = require('node:crypto');
function selectReferences(files, options, progress = {}) {
  const pool = [...new Set(files)];
  if (!pool.length) throw new Error('当前模式需要参考图，请上传图片或选择文件夹');
  const pinned = options.countMode === 'source-minus-template';
  if (pinned && pool.length < 2) throw new Error('需要首张模板图和至少一张来源图');
  const rotating = pinned ? pool.slice(1) : pool;
  const amount = Math.min(options.count, rotating.length);
  if (amount + Number(pinned) > 10) throw new Error('首张模板加来源图最多上传10张，请将生成数量设为9张或以下');
  const key = createHash('sha256').update(JSON.stringify([options.referenceInputMode, options.referenceFolder || '', pool])).digest('hex');
  const start = (progress[key]?.next || 0) % rotating.length;
  const selected = Array.from({length:amount}, (_,i) => rotating[(start+i)%rotating.length]);
  const indices = Array.from({length:amount}, (_,i) => (start+i)%rotating.length + 1 + Number(pinned));
  return { key, files: pinned ? [pool[0], ...selected] : selected, next: (start+amount)%rotating.length,
    total: pool.length, pinned, indices: pinned ? [1,...indices] : indices, count: pinned ? amount : options.count };
}
module.exports = { selectReferences };
