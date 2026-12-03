const { defaults, normalizeOptions } = require('./workflow');
const { applyLiveFields } = require('./database');
const { projectLayout } = require('./project-layout');

function bootstrapFromWorkflows(state, workflows, preferredRoot) {
  if (state.projectLayoutEnabled || state.importedNotionTemplates || state.databaseVersion) return false;
  const valid = workflows.filter(x => x.fields['项目目录'] && x.fields['资产形式'] === '工作流');
  if (!valid.length) return false;
  const roots = [...new Set(valid.map(x => String(x.fields['项目目录'])))];
  for (const root of roots) projectLayout(root);
  const root = roots.includes(preferredRoot) ? preferredRoot : roots[0];
  const image = valid.filter(x => x.path.includes('/图片生成/'));
  state.templates = image.map(x => ({ id: 'vault-' + x.path, name: x.name, options: normalizeOptions(applyLiveFields({ ...defaults, title: x.name, prompt: '按照所选工作流生成图文。', notePaths: [x.path], outputFolder: projectLayout(String(x.fields['项目目录'])).imageResults }, x.fields)) }));
  state.projectLayoutEnabled = true; state.projectRoot = root; state.workRoot = root;
  state.projectOutputFolders = Object.fromEntries(roots.map(x => [x, projectLayout(x).imageResults]));
  state.workflowDatabaseFolders = Object.fromEntries(roots.map(x => [projectLayout(x).imageDatabase, JSON.stringify([projectLayout(x).imageWorkflows])]));
  state.imageDatabasePath = projectLayout(root).imageDatabase; state.textDatabasePath = projectLayout(root).textDatabase;
  state.textDatabaseFolders = JSON.stringify([projectLayout(root).textWorkflows, projectLayout(root).textResults]);
  state.assetCatalogPath = '00-导航与规范/数字资产总览.base';
  const selected = state.templates.find(x => x.options.projectRoot === root) || state.templates[0];
  if (selected) { state.options = selected.options; state.selectedTemplateId = selected.id; state.preferredOutputFolder = selected.options.outputFolder; }
  const text = valid.find(x => x.path.startsWith(root + '/') && x.path.includes('/文案生成/'));
  if (text) state.textOptions = { groupCount: 1, deleteChatsAfterSave: true, workflowPath: text.path };
  state.importedNotionTemplates = true; state.databaseVersion = 1;
  return true;
}
module.exports = { bootstrapFromWorkflows };
