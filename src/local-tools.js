const path = require('node:path');
const fs = require('node:fs/promises');

async function localToolDirectory(tool, location = 'project', localAppData = process.env.LOCALAPPDATA) {
  if (!localAppData) throw new Error('无法确定本机工具配置位置');
  const fields = { project: 'projectDir', runtime: 'runtimeDir', assets: 'assetsDir' };
  if (!Object.hasOwn(fields, location)) throw new Error('不支持的工具目录类型');
  let config;
  try { config = JSON.parse(await fs.readFile(path.join(localAppData, 'SnowmanToolkit', 'device.json'), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') throw new Error('本机尚未安装工具，请从工具导航运行一键安装脚本'); throw error; }
  if (!Object.hasOwn(config.tools || {}, tool)) throw new Error('本机未登记此工具，请先运行安装脚本');
  const folder = config.tools[tool]?.[fields[location]];
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) throw new Error('本机工具目录配置无效');
  if (!(await fs.stat(folder)).isDirectory()) throw new Error('本机工具目录不存在');
  return folder;
}

module.exports = { localToolDirectory };
