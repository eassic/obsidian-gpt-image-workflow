// One task owns one image conversation; continuations never create another chat.
export async function runImageBatch({ outputFiles, state, ops, save }) {
  state.downloaded ||= [];
  state.seen ||= [];
  await ops.open(state);
  if (!state.submitted) { if (!state.submissionStarted) await ops.submitInitial(); state.submitted = true; state.url = await ops.url(); await save(state); }
  let rounds = 0;
  while (state.downloaded.length < outputFiles.length) {
    const beforeCount = state.downloaded.length;
    const images = await ops.collect(outputFiles.length - state.downloaded.length);
    for (const image of images) {
      if (state.seen.includes(image.src)) continue;
      state.seen.push(image.src);
      const index = state.downloaded.length;
      if (index >= outputFiles.length) break;
      const hash = await ops.download(image, outputFiles[index]);
      if(!hash){await save(state);continue;}
      if (state.downloaded.some(item => item.hash === hash)) { await save(state); continue; }
      state.downloaded.push({ path: outputFiles[index], hash, src: image.src });
      await save(state);
      if (ops.singleImagePerSubmission) break; // One accepted download completes this submission before advancing.
    }
    if (state.downloaded.length === outputFiles.length) break;
    if (ops.requireSingleReply) throw new Error('本次回复仅生成 '+state.downloaded.length+'/'+outputFiles.length+' 张独立图片，已保留会话及下载断点，未误报整批完成');
    if (++rounds > outputFiles.length + 1) throw new Error('原会话补图次数已达上限，保留会话及已下载文件');
    if(ops.singleImagePerSubmission && state.downloaded.length===beforeCount){state.retries ||= {};const key=String(beforeCount+1);state.retries[key]=(state.retries[key]||0)+1;await save(state);if(state.retries[key]>1)throw new Error('第 '+key+' 张连续校验未通过，已停止自动重做；保留图片与校验报告，请检查后手动重试');}
    await ops.continue(state.downloaded.length, outputFiles.length);
    await save(state);
  }
  return { outputFilePaths: state.downloaded.map(item => item.path), conversationUrl: state.url };
}
