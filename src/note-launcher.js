function noteLaunchActions(filePath, fields = {}, tools = []) {
  if (fields['资产形式'] === '工作流' || (fields['资产角色'] === '模板' && fields['项目目录'])) {
    const mode = filePath.includes('/文案生成/') || fields['每组条数'] ? 'text' : 'image';
    const related = tools.length ? tools : [{ id: 'gpt-batch', label: 'GPT网页批量生成', notePath: '40-工具与自动化/GPT网页批量生成/说明-插件使用.md' }];
    return [{ kind: 'workflow', mode, label: mode === 'text' ? '使用此模板生成文案' : '使用此模板生成图片' }, ...related.flatMap(tool => [{ kind: 'folder', tool: tool.id, location: 'launch', label: '打开所用工具：' + tool.label }, { kind: 'note', notePath: tool.notePath, label: '使用说明 / 手动入口' }])];
  }
  if (filePath.includes('/GPT网页批量生成/') && fields['资产角色'] === '工具说明') {
    return [{ kind: 'panel', mode: 'image', label: '打开图片生成' }, { kind: 'panel', mode: 'text', label: '打开文案生成' }, { kind: 'folder', tool: 'gpt-batch', location: 'project', label: '打开本机项目目录' }, { kind: 'users', notePath: filePath, label: '查看使用者 / 反向入口' }, ...tools.flatMap(tool=>[{kind:'folder',tool:tool.id,location:'launch',label:'打开依赖：'+tool.label}])];
  }
  if (fields['资产角色'] === '工具说明' && /^[a-z0-9-]+$/.test(fields['工具ID'] || '')) {
    const actions = [{ kind: 'folder', tool: fields['工具ID'], location: 'launch', label: fields['启动按钮'] || (fields['工具类型'] === '脚本' ? '运行脚本' : '打开工具') }, { kind: 'folder', tool: fields['工具ID'], location: 'project', label: '打开本机项目目录' }];
    if (fields['支持运行目录']) actions.push({ kind: 'folder', tool: fields['工具ID'], location: 'runtime', label: '打开运行目录' });
    if (fields['支持素材目录']) actions.push({ kind: 'folder', tool: fields['工具ID'], location: 'assets', label: '打开素材目录' });
    actions.push({ kind: 'users', notePath: filePath, label: '查看使用者 / 反向入口' });
    return [...actions,...tools.map(tool=>({kind:'folder',tool:tool.id,location:'launch',label:'打开依赖：'+tool.label}))];
  }
  return tools.flatMap(tool => [{ kind: 'folder', tool: tool.id, location: 'launch', label: '打开工具：' + tool.label }, { kind: 'note', notePath: tool.notePath, label: '工具说明 / 手动入口' }]);
}

async function launchWorkflow(plugin, filePath, mode) {
  const file = plugin.app.vault.getAbstractFileByPath(filePath);
  if (!file || file.extension !== 'md' || !['image', 'text'].includes(mode)) throw new Error('工作流笔记或生成方式无效');
  if (mode === 'text') {
    plugin.state.textOptions = { ...plugin.state.textOptions, workflowPath: file.path };
  } else {
    const template = plugin.state.templates.find(t => t.options?.notePaths?.includes(file.path));
    if (template) await plugin.selectTemplate(template.id);
    else {
      plugin.state.options = await plugin.liveOptions({ ...plugin.state.options, title: file.basename, notePaths: [file.path], prompt: '按照所选工作流生成图文。' });
      plugin.state.selectedTemplateId = '';
    }
  }
  await plugin.persist();
  await plugin.open(mode);
}

function referencedTools(app, file, cache = app.metadataCache.getFileCache(file)) {
  const fields=cache?.frontmatter||{},tools=[];
  const refs=['使用工具','依赖工具'].flatMap(key=>Array.isArray(fields[key])?fields[key]:fields[key]?[fields[key]]:[]);
  refs.push(...[...(cache?.links||[]),...(cache?.frontmatterLinks||[])].map(link=>'[['+link.link+']]'));
  function collect(ref,depth=0){
    const match=String(ref).match(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/);
    const target=match&&app.metadataCache.getFirstLinkpathDest(match[1].split('#')[0],file.path);
    const targetFields=target&&app.metadataCache.getFileCache(target)?.frontmatter;
    const id=targetFields?.['工具ID'];
    if(id&&id!==fields['工具ID']&&!tools.some(tool=>tool.id===id))tools.push({id,label:target.parent.name,notePath:target.path});
    else if(depth===0&&targetFields?.['资产形式']==='工作流')for(const key of ['使用工具','依赖工具'])for(const dependency of Array.isArray(targetFields[key])?targetFields[key]:targetFields[key]?[targetFields[key]]:[])collect(dependency,1);
  }
  refs.forEach(ref=>collect(ref));
  return tools;
}

function attachNoteLaunchers(plugin, openFolder, onError, showUsers) {
  let timer;
  function refresh() {
    for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view, file = view.file, existing = view.containerEl.querySelector('.gpt-note-launcher');
      const cache = file ? plugin.app.metadataCache.getFileCache(file) : null;
      const fields = cache?.frontmatter || {};
      const tools = file ? referencedTools(plugin.app,file,cache) : [];
      const actions = file ? noteLaunchActions(file.path, fields, tools) : [];
      const signature = JSON.stringify([file?.path, actions]);
      if (existing?.dataset.signature === signature) continue;
      existing?.remove();
      if (!actions.length || !view.contentEl?.parentElement) continue;
      const row = view.containerEl.ownerDocument.createElement('div');
      row.className = 'gpt-note-launcher'; row.dataset.signature = signature;
      row.setAttribute('aria-label', '工作流与工具快捷入口');
      for (const action of actions) {
        const button = row.ownerDocument.createElement('button');
        button.type = 'button'; button.textContent = action.label;
        if (action.kind === 'workflow' || action.kind === 'panel') button.className = 'mod-cta';
        button.addEventListener('click', () => Promise.resolve().then(() => action.kind === 'workflow' ? launchWorkflow(plugin, file.path, action.mode) : action.kind === 'panel' ? plugin.open(action.mode) : action.kind === 'note' ? plugin.app.workspace.openLinkText(action.notePath, file.path) : action.kind==='users'?showUsers?.(action.notePath):openFolder(action.tool, action.location)).catch(onError));
        row.appendChild(button);
      }
      view.contentEl.parentElement.insertBefore(row, view.contentEl);
    }
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(refresh, 50); }
  for (const event of ['file-open', 'active-leaf-change', 'layout-change']) plugin.registerEvent(plugin.app.workspace.on(event, schedule));
  plugin.registerEvent(plugin.app.metadataCache.on('changed', schedule));
  plugin.register(() => { clearTimeout(timer); for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) leaf.view.containerEl.querySelector('.gpt-note-launcher')?.remove(); });
  refresh();
}

module.exports = { noteLaunchActions, launchWorkflow, referencedTools, attachNoteLaunchers };
