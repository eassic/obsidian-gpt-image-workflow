// One task owns one image conversation; continuations never create another chat.
export async function runImageBatch({ outputFiles, state, ops, save }) {
  state.downloaded ||= [];
  state.seen ||= [];
  await ops.open(state);
  if (!state.submitted) { await ops.submitInitial(); state.submitted = true; state.url = await ops.url(); await save(state); }
  let rounds = 0;
  while (state.downloaded.length < outputFiles.length) {
    const images = await ops.collect(outputFiles.length - state.downloaded.length);
    for (const image of images) {
      if (state.seen.includes(image.src)) continue;
      state.seen.push(image.src);
      const index = state.downloaded.length;
      if (index >= outputFiles.length) break;
      const hash = await ops.download(image, outputFiles[index]);
      if (state.downloaded.some(item => item.hash === hash)) { await save(state); continue; }
      state.downloaded.push({ path: outputFiles[index], hash, src: image.src });
      await save(state);
    }
    if (state.downloaded.length === outputFiles.length) break;
    if (++rounds > outputFiles.length + 1) throw new Error('原会话补图次数已达上限，保留会话及已下载文件');
    await ops.continue(state.downloaded.length, outputFiles.length);
    await save(state);
  }
  return { outputFilePaths: state.downloaded.map(item => item.path), conversationUrl: state.url };
}
