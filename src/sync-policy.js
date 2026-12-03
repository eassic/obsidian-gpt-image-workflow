const fs = require('node:fs/promises');
const path = require('node:path');
const { createHash } = require('node:crypto');

const localNames = new Set(['node_modules', '.venv', 'venv', '__pycache__', '.cache', '.local', '_local', '_runtime', 'asr_libs', 'gpu_libs', '本机运行区', '本机任务', '99-本机安装记录']);
const media = new Set('bmp png jpg jpeg gif svg webp avif mp3 wav m4a 3gp flac ogg oga opus mp4 webm ogv mov mkv pdf'.split(' ').map(x => '.' + x));
const code = new Set(['.py', '.js', '.ts', '.tsx', '.ps1', '.exe', '.dll', '.pyd', '.so']);
const binary = new Set(['.bin', '.onnx', '.safetensors', '.gguf', '.exe', '.dll', '.pyd', '.so']);
const manifests = new Set(['package.json', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod']);
const categories = new Set(['00-导航与规范','10-业务','20-个人成长','30-资料与书籍','40-工具与自动化','99-收集箱']);
const empty = () => ({ bytes: 0, nonMediaBytes: 0, codeFiles: 0, binaries: 0, manifest: false });

async function discoverLocalFolders(root, options = {}) {
  const threshold = (options.thresholdMB ?? 64) * 1024 * 1024;
  const taskThreshold = (options.taskThresholdMB ?? 128) * 1024 * 1024;
  const results = [];
  async function walk(relative) {
    const absolute = path.join(root, relative);
    let entries;
    try { entries = await fs.readdir(absolute, { withFileTypes: true }); }
    catch (error) { if (error.code === 'ENOENT' || error.code === 'EACCES') return empty(); throw error; }
    const names = new Set(entries.map(e => e.name));
    if (relative && (localNames.has(path.posix.basename(relative)) || names.has('.obsidian-local'))) {
      results.push({ folder: relative, rule: names.has('.obsidian-local') ? 'explicit-local-marker' : 'local-runtime-folder', reason: names.has('.obsidian-local') ? '目录带有仅本机标记' : '依赖、缓存或明确的本机目录' });
      return empty();
    }
    const total = empty();
    total.manifest = names.has('.git') || [...manifests].some(name => names.has(name));
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const next = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) {
        if (entry.name === '.obsidian' || entry.name === '.trash' || entry.name === '.git') continue;
        const child = await walk(next);
        for (const key of ['bytes', 'nonMediaBytes', 'codeFiles', 'binaries']) total[key] += child[key];
      } else if (entry.isFile()) {
        let stat;
        try { stat = await fs.stat(path.join(root, next)); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        const ext = path.extname(entry.name).toLowerCase();
        total.bytes += stat.size;
        if (!media.has(ext)) total.nonMediaBytes += stat.size;
        if (code.has(ext)) total.codeFiles++;
        if (binary.has(ext)) total.binaries++;
      }
    }
    const parts = relative.split('/');
    // Never exclude a top-level category or an entire business based on size.
    const protectedFolder = !relative || (parts.length === 1 && categories.has(parts[0])) || (parts[0] === '10-业务' && parts.length === 2);
    const modelFolder = /^(models?|模型|模型文件)$/i.test(parts.at(-1)) && total.binaries > 0;
    const toolProject = total.manifest && total.codeFiles > 0 && total.nonMediaBytes >= threshold;
    const software = parts[0] === '40-工具与自动化' && parts.length >= 2 && total.binaries > 0 && total.nonMediaBytes >= threshold;
    const task = /\/04-任务记录\/[^/]+\/[^/]+$/.test(relative) && total.nonMediaBytes >= taskThreshold;
    if (!protectedFolder && (modelFolder || toolProject || software || task)) {
      results.push({ folder: relative, rule: modelFolder ? 'model-payload' : task ? 'large-local-task' : 'large-tool-project', reason: modelFolder ? '含模型或二进制载荷' : task ? '大型任务过程数据，非媒体部分达到阈值' : '大型代码项目或本机软件包', bytes: total.bytes, nonMediaBytes: total.nonMediaBytes });
      return empty();
    }
    return total;
  }
  await walk('');
  return results;
}

function applyFolderExclusions(sync, matches) {
  if (!sync?.filter || typeof sync.changeFilter !== 'function' || typeof sync.forceSaveData !== 'function') return { available: false, added: [] };
  const previous = new Set(sync.filter.ignoreFolders || []);
  const added = matches.filter(x => !previous.has(x.folder));
  if (added.length) {
    sync.changeFilter(filter => { filter.ignoreFolders = [...new Set([...(filter.ignoreFolders || []), ...added.map(x => x.folder)])]; });
    sync.forceSaveData();
  }
  return { available: true, added };
}

class LocalSyncPolicy {
  constructor(plugin) {
    this.plugin = plugin;
    this.root = plugin.root();
    const key = createHash('sha256').update(path.resolve(this.root).toLowerCase()).digest('hex').slice(0, 16);
    this.file = path.join(process.env.LOCALAPPDATA, 'SnowmanToolkit', 'sync-policies', key + '.json');
    this.settings = { enabled: true, thresholdMB: 64, taskThresholdMB: 128, managed: [] };
  }
  async start() {
    try { Object.assign(this.settings, JSON.parse(await fs.readFile(this.file, 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    this.plugin.registerEvent(this.plugin.app.vault.on('create', () => this.schedule()));
    this.plugin.registerEvent(this.plugin.app.vault.on('rename', () => this.schedule()));
    this.plugin.registerInterval(setInterval(() => this.scan().catch(error => { this.lastError = error.message; }), 60000));
    await this.scan();
  }
  schedule() {
    if (!this.settings.enabled || this.stopped) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.scan().catch(error => { this.lastError = error.message; }), 400);
  }
  async save() { await fs.mkdir(path.dirname(this.file), { recursive: true }); await fs.writeFile(this.file, JSON.stringify(this.settings, null, 2)); }
  async setEnabled(value) { this.settings.enabled = value; await this.save(); if (value) await this.scan(); }
  async scan() {
    if (!this.settings.enabled || this.stopped) return { disabled: true, added: [] };
    if (this.running) return this.running;
    this.running = this.performScan();
    try { return await this.running; } finally { this.running = null; }
  }
  async performScan() {
    const matches = await discoverLocalFolders(this.root, this.settings);
    for (const folder of ['40-工具与自动化/本机运行区', '40-工具与自动化/99-本机安装记录']) {
      if (!matches.some(x => x.folder === folder)) matches.push({ folder, rule: 'reserved-local-workspace', reason: '预先排除的本机运行区，新任务写入前即生效' });
    }
    const sync = this.plugin.app.internalPlugins?.getPluginById('sync')?.instance;
    const result = applyFolderExclusions(sync, matches);
    const managed = new Map(this.settings.managed.map(x => [x.folder, x]));
    for (const item of result.added) managed.set(item.folder, { ...item, addedAt: new Date().toISOString() });
    this.settings.managed = [...managed.values()];
    this.settings.lastScan = { at: new Date().toISOString(), available: result.available, matches, added: result.added.length };
    await this.save();
    return { ...result, matches };
  }
  stop() { this.stopped = true; clearTimeout(this.timer); }
}

module.exports = { discoverLocalFolders, applyFolderExclusions, LocalSyncPolicy };
