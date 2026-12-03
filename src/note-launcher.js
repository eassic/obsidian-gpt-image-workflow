function noteLaunchActions(filePath, fields = {}) {
  if (fields['资产形式'] === '工作流' || (fields['资产角色'] === '模板' && fields['项目目录'])) {
    const mode = filePath.includes('/文案生成/') || fields['每组条数'] ? 'text' : 'image';
    return [{ kind: 'workflow', mode, label: mode === 'text' ? '使用此模板生成文案' : '使用此模板生成图片' }];
  }
  if (filePath.includes('/GPT网页批量生成/') && fields['资产角色'] === '工具说明') {
    return [{ kind: 'panel', mode: 'image', label: '打开图片生成' }, { kind: 'panel', mode: 'text', label: '打开文案生成' }, { kind: 'folder', tool: 'gpt-batch', location: 'project', label: '打开本机项目目录' }];
  }
  if (fields['资产角色'] === '工具说明' && /^[a-z0-9-]+$/.test(fields['工具ID'] || '')) {
    const actions = [{ kind: 'folder', tool: fields['工具ID'], location: 'launch', label: fields['启动按钮'] || (fields['工具类型'] === '脚本' ? '运行脚本' : '打开工具') }, { kind: 'folder', tool: fields['工具ID'], location: 'project', label: '打开本机项目目录' }];
    if (fields['支持运行目录']) actions.push({ kind: 'folder', tool: fields['工具ID'], location: 'runtime', label: '打开运行目录' });
    if (fields['支持素材目录']) actions.push({ kind: 'folder', tool: fields['工具ID'], location: 'assets', label: '打开素材目录' });
    return actions;
  }
  return [];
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

function attachNoteLaunchers(plugin, openFolder, onError) {
  let timer;
  function refresh() {
    for (const leaf of plugin.app.workspace.getLeavesOfType('markdown')) {
      const view = leaf.view, file = view.file, existing = view.containerEl.querySelector('.gpt-note-launcher');
      const fields = file ? plugin.app.metadataCache.getFileCache(file)?.frontmatter || {} : {};
      const actions = file ? noteLaunchActions(file.path, fields) : [];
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
        button.addEventListener('click', () => Promise.resolve().then(() => action.kind === 'workflow' ? launchWorkflow(plugin, file.path, action.mode) : action.kind === 'panel' ? plugin.open(action.mode) : openFolder(action.tool, action.location)).catch(onError));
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

module.exports = { noteLaunchActions, launchWorkflow, attachNoteLaunchers };
