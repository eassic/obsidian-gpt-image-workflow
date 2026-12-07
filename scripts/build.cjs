const fs = require('node:fs/promises');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '..');
const output = path.join(root, 'dist', 'gpt-web-batch-images');
(async () => {
  if (process.platform !== 'win32' || Number(process.versions.node.split('.')[0]) !== 22) {
    throw new Error('Build the Windows package using the official Windows Node.js 22 runtime.');
  }
  await fs.mkdir(output, { recursive: true });
  await esbuild.build({ entryPoints: [path.join(root, 'src/main.js')], bundle: true,
    define: { __GPT_DASHBOARD_CSS__: JSON.stringify(await fs.readFile(path.join(root, 'styles.css'), 'utf8')) },
    platform: 'node', external: ['obsidian', 'electron', '@electron/remote'], outfile: path.join(output, 'main.js') });
  for (const name of ['manifest.json', 'styles.css', 'README.md', 'NOTICE.md']) {
    await fs.copyFile(path.join(root, name), path.join(output, name));
  }
  await fs.copyFile(path.join(root, 'examples/notion-workflows.json'), path.join(output, 'notion-workflows.json'));
  const runtime = path.join(output, 'runtime');
  await fs.cp(path.join(root, 'src/runtime'), runtime, { recursive: true });
  await fs.mkdir(path.join(runtime, 'node_modules'), { recursive: true });
  await fs.cp(await fs.realpath(path.join(root, 'node_modules/playwright-core')), path.join(runtime, 'node_modules/playwright-core'), { recursive: true, dereference: true });
  await fs.copyFile(process.execPath, path.join(runtime, 'node.exe'));
  await fs.copyFile(path.join(root, 'licenses/NODE-LICENSE.txt'), path.join(runtime, 'NODE-LICENSE.txt'));
  console.log('Built standalone plugin:', output);
})().catch(error => { console.error(error); process.exitCode = 1; });
