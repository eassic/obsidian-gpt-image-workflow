const {referencesPerImage}=require('./workflow');
const { createHash, randomInt } = require('node:crypto');
function selectReferences(files, options, progress = {}, draw = randomInt) {
  const pool = [...new Set(files)];
  if (!pool.length) throw new Error('当前模式需要参考图，请上传图片或选择文件夹');
  const pinned = options.countMode === 'source-minus-template';
  if (pinned && pool.length < 2) throw new Error('需要首张模板图和至少一张来源图');
  const rotating = pinned ? pool.slice(1) : pool;
  if(referencesPerImage(options)>pool.length)throw new Error('复合参考图数量不足：每张成品需要'+referencesPerImage(options)+'张，当前只有'+pool.length+'张');
  const amount = Math.min(options.count * referencesPerImage(options), rotating.length);
  if (pinned && amount + 1 > 10) throw new Error('首张模板加来源图最多上传10张，请将生成数量设为9张或以下');
  const key = createHash('sha256').update(JSON.stringify([options.referenceInputMode, options.referenceFolder || '', pool])).digest('hex');
  const start = (progress[key]?.next || 0) % rotating.length;
  const random = options.referenceSelectionMode === 'random';
  const chosen=[];
  const needed=random&&!pinned?options.count*referencesPerImage(options):amount;
  let order=[];
  while(chosen.length<needed){
    if(!order.length){
      order=Array.from({length:rotating.length},(_,i)=>i);
      if(random)for(let i=order.length-1;i>0;i--){const j=draw(i+1);[order[i],order[j]]=[order[j],order[i]];}
    }
    if(random){
      // At a cycle boundary, avoid attaching the same file twice to one output.
      const groupStart=chosen.length-chosen.length%referencesPerImage(options);
      const used=chosen.slice(groupStart);
      const at=order.findIndex(i=>!used.includes(i));
      chosen.push(order.splice(at<0?0:at,1)[0]);
    } else {chosen.push((start+chosen.length)%rotating.length);order.pop();}
  }
  const selected=chosen.map(i=>rotating[i]);
  const indices=chosen.map(i=>i+1+Number(pinned));
  return { key, mode:random?'random':'sequential', files: pinned ? [pool[0], ...selected] : selected, next: random ? start : (start+amount)%rotating.length,
    total: pool.length, pinned, indices: pinned ? [1,...indices] : indices, count: pinned ? amount : options.count };
}
module.exports = { selectReferences };
