function stripPngMetadata(buffer) {
  if (buffer.length < 20 || buffer.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('下载内容不是 PNG，未进行元数据清理');
  const chunks = [buffer.subarray(0, 8)];
  let offset = 8, ended = false;
  while (offset + 12 <= buffer.length) {
    const length = buffer.readUInt32BE(offset), next = offset + 12 + length;
    if (next > buffer.length) throw new Error('PNG 数据不完整');
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    if (!['tEXt', 'zTXt', 'iTXt', 'eXIf'].includes(type)) chunks.push(buffer.subarray(offset, next));
    offset = next;
    if (type === 'IEND') { ended = true; break; }
  }
  if (!ended) throw new Error('PNG 缺少结束标记');
  return Buffer.concat(chunks);
}

module.exports={stripPngMetadata};
