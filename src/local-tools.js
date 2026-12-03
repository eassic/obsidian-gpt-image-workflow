const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');

async function localToolRecord(tool, localAppData = process.env.LOCALAPPDATA) {
  if (!localAppData) throw new Error('无法确定本机工具配置位置');
  if (!/^[a-z0-9-]+$/.test(tool || '')) throw new Error('本机未登记此工具，请先运行安装脚本');
  let config;
  try { config = JSON.parse(await fs.readFile(path.join(localAppData, 'SnowmanToolkit', 'device.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('本机尚未安装工具，请从工具导航运行一键安装脚本'); throw error; }
  if (!Object.hasOwn(config.tools || {}, tool)) throw new Error('本机未登记此工具，请先运行安装脚本');
  return config.tools[tool];
}

async function localToolDirectory(tool, location = 'project', localAppData = process.env.LOCALAPPDATA) {
  const fields = { project: 'projectDir', runtime: 'runtimeDir', assets: 'assetsDir' };
  if (!Object.hasOwn(fields, location)) throw new Error('不支持的工具目录类型');
  const record = await localToolRecord(tool, localAppData);
  const folder = record?.[fields[location]];
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('本机工具目录配置无效');
  if (!(await fs.stat(folder)).isDirectory()) throw new Error('本机工具目录不存在');
  return folder;
}

async function launchLocalTool(tool, { app, shell, localAppData = process.env.LOCALAPPDATA, spawnProcess = spawn, onComplete = () => {} }) {
  const record = await localToolRecord(tool, localAppData), action = record.launch;
  if (!action) throw new Error('本机尚未登记启动方式，请查看工具说明中的手动打开方法');
  if (action.type === 'obsidian-command') {
    if (!app.commands.executeCommandById(action.command)) throw new Error('插件命令不可用，请在设置中启用对应插件，或使用说明页的手动入口');
    return { kind: action.type, started: true };
  }
  if (action.type === 'url') {
    const url = new URL(action.url);
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error('仅支持HTTP或HTTPS网页工具');
    await shell.openExternal(url.href);
    return { kind: action.type, started: true };
  }
  if (!['application', 'script'].includes(action.type)) throw new Error('本机启动方式不受支持');
  if (!path.isAbsolute(action.executable || '') || !(await fs.stat(action.executable)).isFile()) throw new Error('本机程序路径无效');
  if (action.args !== undefined && (!Array.isArray(action.args) || action.args.some(x => typeof x !== 'string'))) throw new Error('启动参数必须是字符串列表');
  const cwd = await localToolDirectory(tool, 'project', localAppData);
  const isScript = action.type === 'script';
  let log, output;
  if (isScript) {
    const logs = path.join(localAppData, 'SnowmanToolkit', 'logs', tool);
    await fs.mkdir(logs, { recursive: true });
    log = path.join(logs, new Date().toISOString().replace(/[:.]/g, '-') + '.log');
    output = await fs.open(log, 'a');
  }
  let child;
  try {
    child = spawnProcess(action.executable, action.args || [], { cwd, shell: false, detached: !isScript, windowsHide: isScript, stdio: isScript ? ['ignore', output.fd, output.fd] : 'ignore', env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' } });
    if (isScript) child.once('close', (code, signal) => onComplete({ tool, code, signal, log }));
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject); });
  } finally { await output?.close(); }
  if (!isScript) child.unref();
  return { kind: action.type, started: true, pid: child.pid, log };
}

module.exports = { localToolDirectory, localToolRecord, launchLocalTool };
