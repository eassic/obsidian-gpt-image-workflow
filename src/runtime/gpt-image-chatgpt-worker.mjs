import {deliverCompleted,deliveryReport} from './partial-delivery.mjs';
import {readCurrentImageFailure} from './image-failure.mjs';
import {designAnalysisPrompt,parseDesignAnalysis,designInstruction} from './reference-design.mjs';
import {readImagePng} from './image-download.mjs';
import {fileURLToPath} from 'node:url';
import {matchesAspect,recognizeImage,assessTableImage} from './image-validation.mjs';
import {isPersistedConversationUrl,resumeCopyPage} from './conversation-location.mjs';
import { imageWindow } from './image-window.mjs';
import { prepareCopySession } from './copy-session-recovery.mjs';
import { collectCompletedReply } from './batch-collector.mjs';
import { readComposerState } from './composer-state.mjs';
import { acquireTaskPage } from './task-page.mjs';
import { waitForAttachment } from './attachment-wait.mjs';
import { createHash } from 'node:crypto';
import { runImageBatch } from './batch-runner.mjs';
import { deleteTaskConversations } from './conversation-cleanup.mjs';
import { readGeneratedImagesFromDocument } from './generated-image-reader.mjs';
import { resolveUploadInput } from './upload-input.mjs';
import { readComposerAttachments } from './attachment-reader.mjs';
import { readAssistantTextsFromDocument } from './response-reader.mjs';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import {
  formatWorkflowPageError,
  pickWorkflowErrorTexts,
} from './gpt-image-chatgpt-error-utils.mjs';
import {
  isGenerationBusy,
  sendComposerMessage,
  waitForComposer,
} from './gpt-image-chatgpt-send-utils.mjs';
import { gotoWithSingleRetry } from './gpt-image-chatgpt-navigation-utils.mjs';
import { buildImageGenerationSubmissionPrompt } from './gpt-image-chatgpt-prompt-utils.mjs';

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);
const debugBrowserReadyTimeoutMs = 120000;
const maxDebugBrowserRecoveryRestarts = 2;

function emit(type, payload = {}) {
  process.send?.({ type, ...payload });
}

async function writeTrace(tracePath, event, data = {}) {
  if (!tracePath) return;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    pid: process.pid,
    event,
    data,
  });
  await fs.mkdir(path.dirname(tracePath), { recursive: true }).catch(() => undefined);
  await fs.appendFile(tracePath, `${line}\n`, 'utf8').catch(() => undefined);
}

async function getLocalFileStats(filePaths) {
  const entries = [];
  for (const filePath of Array.isArray(filePaths) ? filePaths : []) {
    try {
      const stat = await fs.stat(filePath);
      entries.push({
        filePath,
        name: path.basename(filePath),
        ext: path.extname(filePath).toLowerCase(),
        size: stat.size,
        mtime: stat.mtime.toISOString(),
      });
    } catch (error) {
      entries.push({
        filePath,
        name: path.basename(filePath),
        error: formatError(error),
      });
    }
  }
  return entries;
}

function formatError(error) {
  if (!error) return 'none';
  const raw = error instanceof Error ? error.message : String(error);
  return raw
    .replace(/(?:browserType\.connectOverCDP:\s*){2,}/g, 'browserType.connectOverCDP: ')
    .slice(0, 2000);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldEmitWaitHeartbeat(lastHeartbeatAt, intervalMs = 15000) {
  return (Date.now() - lastHeartbeatAt) >= intervalMs;
}

async function maybeWriteWaitHeartbeat(tracePath, event, lastHeartbeatAt, data = {}) {
  if (!tracePath || !event || !shouldEmitWaitHeartbeat(lastHeartbeatAt)) {
    return lastHeartbeatAt;
  }
  await writeTrace(tracePath, event, data);
  return Date.now();
}

function resolveProfileDirectory(profileDir) {
  if (profileDir && String(profileDir).trim()) {
    return path.resolve(path.normalize(String(profileDir)));
  }
  return path.join(os.tmpdir(), 'gpt-web-gpt-image-profile');
}

async function loadPlaywright() {
  try {
    return await import('playwright-core');
  } catch (error) {
    throw new Error([
      '插件运行时不完整，缺少 Playwright Core，请重新解压完整插件包。',
      '请保留插件 runtime 文件夹，不需要安装 本插件。',
      formatError(error),
    ].join('\n'));
  }
}

async function connectToDebugBrowser(chromium, debugPort, onError) {
  try {
    return await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`, {timeout:15000});
  } catch (error) {
    onError?.(error);
    return null;
  }
}

function getDebugBrowserVersion(debugPort) {
  return new Promise((resolve) => {
    const request = http.get({
      hostname: '127.0.0.1',
      port: debugPort,
      path: '/json/version',
      timeout: 3000,
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => {
        try {
          resolve(JSON.parse(body));
        } catch {
          resolve(null);
        }
      });
    });
    request.on('timeout', () => {
      request.destroy();
      resolve(null);
    });
    request.on('error', () => resolve(null));
  });
}

async function findProfileDebugPorts(profileDir) {
  const escapedProfileDir = String(profileDir).replace(/'/g, "''");
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$needle = '${escapedProfileDir}'`,
    '$chromeProcesses = Get-CimInstance Win32_Process -Filter "name = \'chrome.exe\'"',
    '$ports = New-Object System.Collections.Generic.HashSet[int]',
    '$chromeProcesses | Where-Object { $_.CommandLine -like (\'*\' + $needle + \'*\') } | ForEach-Object {',
    "  if ($_.CommandLine -match '--remote-debugging-port=(\\d+)') { [void]$ports.Add([int]$matches[1]) }",
    '}',
    '$ports | Sort-Object',
  ].join(";\n");

  try {
    const result = await execFileAsync('powershell', ['-NoProfile', '-Command', script]);
    return result.stdout
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((port) => Number.isFinite(port) && port > 0);
  } catch {
    return [];
  }
}

async function findActiveProfileDebugEndpoint(profileDir, preferredPort, tracePath) {
  const candidatePorts = Array.from(new Set([
    Number(preferredPort) || 0,
    ...(await findProfileDebugPorts(profileDir)),
  ])).filter((port) => port > 0);

  const endpoints = [];
  for (const port of candidatePorts) {
    const endpoint = await getDebugBrowserVersion(port);
    endpoints.push({
      port,
      browser: endpoint?.Browser || null,
      reachable: Boolean(endpoint),
    });
    if (endpoint?.webSocketDebuggerUrl) {
      await writeTrace(tracePath, 'profile-debug-endpoint:found', {
        profileDir,
        preferredPort,
        port,
        browser: endpoint.Browser || 'unknown browser',
      });
      return {
        port,
        endpoint,
      };
    }
  }

  await writeTrace(tracePath, 'profile-debug-endpoint:none', {
    profileDir,
    preferredPort,
    candidates: endpoints,
  });
  return null;
}

async function getDebugTargetSnapshot(debugPort) {
  return await new Promise((resolve) => {
    const request = http.get({
      hostname: '127.0.0.1',
      port: debugPort,
      path: '/json/list',
      timeout: 3000,
    }, (response) => {
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
      });
      response.on('end', () => {
        try {
          const parsed = JSON.parse(body);
          resolve(Array.isArray(parsed) ? parsed : []);
        } catch {
          resolve([]);
        }
      });
    });
    request.on('timeout', () => {
      request.destroy();
      resolve([]);
    });
    request.on('error', () => resolve([]));
  });
}

function formatDebugTargets(targets) {
  if (!Array.isArray(targets) || targets.length < 1) return 'none';
  return targets
    .slice(0, 8)
    .map((target) => `${target.type || 'unknown'}:${String(target.title || '').slice(0, 80)}@${String(target.url || '').slice(0, 160)}`)
    .join(' | ');
}

async function resolveChromeExecutable() {
  const candidates = [
    process.env.CHROME_EXECUTABLE_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe')
      : null,
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }

  throw new Error('没有找到 chrome.exe。可以设置环境变量 CHROME_EXECUTABLE_PATH 指向 Chrome。');
}

async function startDebugChrome({ profileDir, debugPort, baseUrl, tracePath }) {
  const chromePath = await resolveChromeExecutable();
  const args = [
    `--remote-debugging-port=${debugPort}`,
    '--remote-debugging-address=127.0.0.1',
    '--remote-allow-origins=*',
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-session-crashed-bubble',
    '--window-position=100,100',
    '--window-size=1280,900',
    baseUrl,
  ];
  await writeTrace(tracePath, 'chrome-start', {
    debugPort,
    profileDir,
    chromePath,
    args,
  });
  const child = spawn(chromePath, args, { detached: true, stdio: 'ignore' });
  child.unref();
}

async function isChromeProfileOpen(profileDir) {
  const escapedProfileDir = String(profileDir).replace(/'/g, "''");
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$needle = '${escapedProfileDir}'`,
    'Get-CimInstance Win32_Process -Filter "name = \'chrome.exe\'" |',
    "Where-Object { $_.CommandLine -like ('*' + $needle + '*') } |",
    'Select-Object -First 1 -ExpandProperty ProcessId',
  ].join(' ');

  try {
    const result = await execFileAsync('powershell', ['-NoProfile', '-Command', script]);
    return Boolean(result.stdout.trim());
  } catch {
    return false;
  }
}

async function findDebugChromeProcessIds(profileDir, debugPort) {
  const escapedProfileDir = String(profileDir).replace(/'/g, "''");
  const escapedPortFlag = `--remote-debugging-port=${debugPort}`.replace(/'/g, "''");
  const port = Math.max(1, Math.floor(Number(debugPort) || 0));
  const script = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$profile = '${escapedProfileDir}'`,
    `$portFlag = '${escapedPortFlag}'`,
    `$port = ${port}`,
    '$matches = New-Object System.Collections.Generic.HashSet[int]',
    '$chromeProcesses = Get-CimInstance Win32_Process -Filter "name = \'chrome.exe\'"',
    '$chromeProcesses | Where-Object { $_.CommandLine -like (\'*\' + $profile + \'*\') -or $_.CommandLine -like (\'*\' + $portFlag + \'*\') } | ForEach-Object { [void]$matches.Add([int]$_.ProcessId) }',
    '$portOwners = Get-NetTCPConnection -LocalPort $port -State Listen | Select-Object -ExpandProperty OwningProcess -Unique',
    'foreach ($ownerPid in $portOwners) {',
    '  $owner = $chromeProcesses | Where-Object { $_.ProcessId -eq $ownerPid } | Select-Object -First 1',
    '  if ($owner -and ($owner.CommandLine -like (\'*\' + $profile + \'*\') -or $owner.CommandLine -like (\'*\' + $portFlag + \'*\'))) { [void]$matches.Add([int]$owner.ProcessId) }',
    '}',
    '$matches | Sort-Object',
  ].join(";\n");

  try {
    const result = await execFileAsync('powershell', ['-NoProfile', '-Command', script]);
    return result.stdout
      .split(/\r?\n/)
      .map((line) => Number(line.trim()))
      .filter((pid) => Number.isFinite(pid) && pid > 0);
  } catch {
    return [];
  }
}

async function stopProcesses(processIds) {
  const uniqueIds = Array.from(new Set(processIds));
  await Promise.all(uniqueIds.map((pid) => execFileAsync('taskkill', ['/PID', String(pid), '/T', '/F']).catch(() => undefined)));
}

async function waitForDebugPortToClose(debugPort, timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const endpoint = await getDebugBrowserVersion(debugPort);
    if (!endpoint) return true;
    await delay(500);
  }
  return false;
}

async function restartDebugChrome({ profileDir, debugPort, baseUrl, reason, tracePath }) {
  const processIds = await findDebugChromeProcessIds(profileDir, debugPort);
  await writeTrace(tracePath, 'chrome-restart:start', {
    debugPort,
    profileDir,
    reason,
    processIds,
  });
  if (processIds.length < 1) {
    throw new Error([
      `Chrome 远程调试端口 ${debugPort} 已经被占用，但 本插件 无法定位可重启的专用 Chrome 进程。`,
      reason,
      '请关闭占用该端口的 Chrome，或在 设置 → GPT 生图浏览器连接 改用另一个端口。',
    ].join('\n'));
  }

  await stopProcesses(processIds);
  const portClosed = await waitForDebugPortToClose(debugPort, 20000);
  if (!portClosed) {
    const remainingProcessIds = await findDebugChromeProcessIds(profileDir, debugPort);
    if (remainingProcessIds.length > 0) {
      await stopProcesses(remainingProcessIds);
    }
    const closedAfterRetry = await waitForDebugPortToClose(debugPort, 10000);
    if (!closedAfterRetry) {
      throw new Error([
        `Chrome 远程调试端口 ${debugPort} 在重启前没有释放。`,
        reason,
        remainingProcessIds.length > 0
          ? `残留 Chrome 进程：${remainingProcessIds.join(', ')}`
          : '没有定位到可关闭的残留 Chrome 进程。',
        '请手动关闭这个专用 Chrome，或在 设置 → GPT 生图浏览器连接 改用另一个端口。',
      ].join('\n'));
    }
  }
  await startDebugChrome({ profileDir, debugPort, baseUrl, tracePath });
}

async function waitForDebugBrowser(chromium, { profileDir, debugPort, baseUrl, tracePath }) {
  const startedAt = Date.now();
  let lastConnectError = null;
  let lastEndpoint = null;
  let consecutiveEndpointConnectFailures = 0;
  let recoveryRestarts = 0;

  while (Date.now() - startedAt < debugBrowserReadyTimeoutMs) {
    lastEndpoint = await getDebugBrowserVersion(debugPort);
    const browser = await connectToDebugBrowser(chromium, debugPort, (error) => {
      lastConnectError = error;
    });
    if (browser) return browser;

    if (lastEndpoint) {
      consecutiveEndpointConnectFailures += 1;
    } else {
      consecutiveEndpointConnectFailures = 0;
    }

    if (
      lastEndpoint
      && consecutiveEndpointConnectFailures >= 3
      && recoveryRestarts < maxDebugBrowserRecoveryRestarts
    ) {
      recoveryRestarts += 1;
      await writeTrace(tracePath, 'wait-for-debug-browser:restart', {
        debugPort,
        browserVersion: lastEndpoint.Browser || 'unknown browser',
        consecutiveEndpointConnectFailures,
        lastConnectError: formatError(lastConnectError),
      });
      await restartDebugChrome({
        profileDir,
        debugPort,
        baseUrl,
        tracePath,
        reason: [
          `端口 HTTP 已响应：${lastEndpoint.Browser || 'unknown browser'}`,
          `但 Playwright 连续 ${consecutiveEndpointConnectFailures} 次无法接管`,
          `最后连接错误：${formatError(lastConnectError)}`,
        ].join('；'),
      });
      consecutiveEndpointConnectFailures = 0;
      lastConnectError = null;
      lastEndpoint = null;
      await delay(1500);
      continue;
    }

    await delay(1000);
  }

  throw new Error([
    `Chrome 远程调试端口 ${debugPort} 在 ${Math.round(debugBrowserReadyTimeoutMs / 1000)} 秒内没有就绪。`,
    lastEndpoint
      ? `端口 HTTP 已响应：${lastEndpoint.Browser || 'unknown browser'}，但 Playwright 未能接管。`
      : '端口 HTTP 未响应 /json/version。',
    `已尝试自动重启专用 Chrome ${recoveryRestarts} 次。`,
    `目标页快照：${formatDebugTargets(await getDebugTargetSnapshot(debugPort))}`,
    `最后连接错误：${formatError(lastConnectError)}`,
    `Trace 日志：${tracePath}`,
  ].join('\n'));
}

async function resolvePage(context, baseUrl, tracePath = '') {
  const pages = context.browser()?.contexts().flatMap(c => c.pages()) || context.pages();
  const existing = pages.find(candidate => !candidate.isClosed() && /^https:\/\/(?:www\.)?chatgpt\.com(?:\/|$)/i.test(candidate.url()));
  const page = existing || await context.newPage();
  await writeTrace(tracePath, 'session-page:selection', { reused:!!existing, url:page.url(), existingGptTabs:pages.filter(p=>/^https:\/\/chatgpt\.com/.test(p.url())).length });
  if (!String(page.url()).startsWith(baseUrl)) {
    await gotoWithSingleRetry(page, baseUrl, {
      tracePrefix: 'session-open',
      onTrace: (event, data) => writeTrace(tracePath, event, data),
    });
  }
  return page;
}

async function openChatgptSession({ baseUrl, lifecycleConfig, tracePath }) {
  const profileDir = resolveProfileDirectory(lifecycleConfig?.profileDir);
  const configuredDebugPort = Number(lifecycleConfig?.debugPort || 9322);
  let debugPort = configuredDebugPort;
  const shouldStartBrowser = lifecycleConfig?.startBrowserBeforeRun !== false;
  const shouldCloseBrowser = lifecycleConfig?.closeBrowserAfterRun === true;
  const enforceDedicatedHiddenBrowser = lifecycleConfig?.enforceDedicatedHiddenBrowser === true;

  await fs.mkdir(profileDir, { recursive: true });
  await writeTrace(tracePath, 'session-open:start', {
    baseUrl,
    profileDir,
    debugPort: configuredDebugPort,
    shouldStartBrowser,
    shouldCloseBrowser,
    enforceDedicatedHiddenBrowser,
  });

  const { chromium } = await loadPlaywright();
  let lastConnectError = null;
  let browser = null;
  let source = 'started-debug-browser';

  if (enforceDedicatedHiddenBrowser) {
    const existingProcessIds = await findDebugChromeProcessIds(profileDir, configuredDebugPort);
    const activeProfileEndpoint = await findActiveProfileDebugEndpoint(profileDir, debugPort, tracePath);
    if (existingProcessIds.length > 0 || activeProfileEndpoint) {
      const closePort = activeProfileEndpoint?.port || configuredDebugPort;
      await writeTrace(tracePath, 'session-open:terminate-existing-profile', {
        profileDir,
        configuredDebugPort,
        activeDebugPort: activeProfileEndpoint?.port || null,
        activeBrowser: activeProfileEndpoint?.endpoint?.Browser || null,
        processIds: existingProcessIds,
      });
      if (existingProcessIds.length < 1) {
        throw new Error([
          '检测到专用 GPT 生图浏览器已有可见或活跃会话，但 本插件 无法安全关闭它。',
          `专用 profile：${profileDir}`,
          `调试端口：${closePort}`,
          '任务已停止，请先关闭该专用浏览器后再试。',
        ].join('\n'));
      }
      await stopProcesses(existingProcessIds);
      const portClosed = await waitForDebugPortToClose(closePort, 20000);
      if (!portClosed) {
        const remainingProcessIds = await findDebugChromeProcessIds(profileDir, closePort);
        throw new Error([
          '本插件 尝试关闭旧的专用 GPT 生图浏览器失败，无法保证后台静默执行。',
          `专用 profile：${profileDir}`,
          `调试端口：${closePort}`,
          remainingProcessIds.length > 0 ? `残留 Chrome 进程：${remainingProcessIds.join(', ')}` : '端口仍未释放。',
          '任务已停止，请手动关闭旧窗口后重试。',
        ].join('\n'));
      }
      debugPort = configuredDebugPort;
    }
  } else {
    browser = await connectToDebugBrowser(chromium, debugPort, (error) => {
      lastConnectError = error;
    });
    source = browser ? 'existing-debug-browser' : 'started-debug-browser';
  }

  if (!browser) {
    const profileAlreadyOpen = await isChromeProfileOpen(profileDir);
    const activeProfileEndpoint = await findActiveProfileDebugEndpoint(profileDir, debugPort, tracePath);
    if (!enforceDedicatedHiddenBrowser && activeProfileEndpoint && activeProfileEndpoint.port !== debugPort) {
      debugPort = activeProfileEndpoint.port;
      browser = await connectToDebugBrowser(chromium, debugPort, (error) => {
        lastConnectError = error;
      });
      if (browser) {
        source = 'existing-profile-debug-browser';
      }
    }

    if (browser) {
      await writeTrace(tracePath, 'session-open:reuse-profile-port', {
        profileDir,
        configuredDebugPort,
        activeDebugPort: debugPort,
        browser: activeProfileEndpoint?.endpoint?.Browser || null,
      });
    }

    if (!browser && !enforceDedicatedHiddenBrowser && profileAlreadyOpen && activeProfileEndpoint && activeProfileEndpoint.port !== configuredDebugPort) {
      throw new Error([
        `GPT 生图专用 Chrome 个人资料已被另一个调试端口占用：${activeProfileEndpoint.port}。`,
        `当前配置端口是 ${configuredDebugPort}，但这个 profile 正在被 Chrome/${activeProfileEndpoint.endpoint?.Browser || 'unknown'} 使用。`,
        '请关闭这个专用 Chrome 后重试，或把设置中的调试端口改成当前活跃端口。',
      ].join('\n'));
    }

    if (browser) {
      // continue
    } else if (profileAlreadyOpen && !shouldStartBrowser) {
      throw new Error([
        'GPT 生图专用 Chrome 个人资料已经打开，但没有开启远程调试端口，本插件 暂时无法接管。',
        `请关闭这个专用 Chrome 后重新运行；本插件 会用端口 ${configuredDebugPort} 启动可复用浏览器。`,
      ].join('\n'));
    } else if (!shouldStartBrowser) {
      throw new Error('当前没有可连接的 GPT 生图专用 Chrome，且配置为任务开始前不自动开启浏览器。');
    } else {
      const beforeStartEndpoint = await getDebugBrowserVersion(debugPort);
      if (beforeStartEndpoint) {
        await restartDebugChrome({
          profileDir,
          debugPort,
          baseUrl,
          tracePath,
          reason: [
            `端口 ${debugPort} 已有 Chrome 响应：${beforeStartEndpoint.Browser || 'unknown browser'}`,
            `但 Playwright 未能接管：${formatError(lastConnectError)}`,
          ].join('；'),
        });
        browser = await waitForDebugBrowser(chromium, { profileDir, debugPort, baseUrl, tracePath });
        source = 'restarted-debug-browser';
      } else if (profileAlreadyOpen) {
        await restartDebugChrome({
          profileDir,
          debugPort,
          baseUrl,
          tracePath,
          reason: '专用 Chrome 个人资料已打开，但远程调试端口不可用。',
        });
        browser = await waitForDebugBrowser(chromium, { profileDir, debugPort, baseUrl, tracePath });
        source = 'restarted-profile-browser';
      } else {
        await startDebugChrome({ profileDir, debugPort, baseUrl, tracePath });
        browser = await waitForDebugBrowser(chromium, { profileDir, debugPort, baseUrl, tracePath });
        source = 'started-debug-browser';
      }
    }
  }

  if (!browser) {
    throw new Error(`无法连接到 Chrome 远程调试端口 ${debugPort}。`);
  }

  const context = browser.contexts()[0] || await browser.newContext();
  const page = await resolvePage(context, baseUrl, tracePath);

  await writeTrace(tracePath, 'session-open:ready', {
    source,
    debugPort,
    currentUrl: page.url(),
    contextCount: Array.isArray(browser.contexts?.()) ? browser.contexts().length : null,
  });

  return {
    browser,
    page,
    shouldCloseBrowser,
    async close() {
      if (shouldCloseBrowser) {
        await writeTrace(tracePath, 'session-close:browser-close', { debugPort });
        await browser.close().catch(() => undefined);
        return;
      }
      await writeTrace(tracePath, 'session-close:disconnect', { debugPort });
      if (typeof browser.disconnect === 'function') {
        await browser.disconnect().catch(() => undefined);
        return;
      }
      if (typeof browser?._connection?.close === 'function') {
        browser._connection.close();
      }
    },
  };
}

async function closeBlockingUpsells(page) {
  const closeButtons = [
    'button[data-testid="close-button"]',
    'button[aria-label="关闭"]',
    'button[aria-label="Close"]',
    'button:has-text("确定")',
  ];
  for (const selector of closeButtons) {
    const button = page.locator(selector).first();
    if (await button.isVisible().catch(() => false)) {
      await button.click().catch(() => undefined);
      await page.waitForTimeout(500);
    }
  }
}

async function openNewChat(page, baseUrl = 'https://chatgpt.com', options = {}) {
  const tracePath = typeof options.tracePath === 'string' ? options.tracePath : '';
  const tracePrefix = String(options.tracePrefix || 'open-chat');
  const gotoChatgpt = () => gotoWithSingleRetry(page, baseUrl, {
    tracePrefix,
    onTrace: (event, data) => writeTrace(tracePath, event, data),
  });

  if (!String(page.url()).startsWith(baseUrl)) {
    await gotoChatgpt();
  }

  await closeBlockingUpsells(page);
  const previousUrl = page.url();
  const newChatButton = page.locator('a[data-testid="create-new-chat-button"][href="/"], [data-testid="create-new-chat-button"]').first();
  if (await newChatButton.isVisible().catch(() => false)) {
    await newChatButton.click({ timeout: 10000 }).catch(async () => {
      await page.evaluate(() => {
        const target = document.querySelector('a[data-testid="create-new-chat-button"][href="/"], [data-testid="create-new-chat-button"]');
        target?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
      });
    });
  } else {
    await gotoChatgpt();
  }

  await page.waitForFunction(
    (url) => location.href !== url || !location.pathname.startsWith('/c/'),
    previousUrl,
    { timeout: 10000 },
  ).catch(() => undefined);

  if (page.url() === previousUrl && /\/c\//.test(String(previousUrl))) {
    await gotoChatgpt();
  }

  await page.waitForTimeout(1500);
  await closeBlockingUpsells(page);
  await waitForComposer(page);
  // Reload the fresh chat to discard unsent attachments left by interrupted runs.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await waitForComposer(page);
  if (await countVisibleAttachmentPreviews(page) > 0) throw new Error('新对话仍有残留附件，已停止上传，请清空后重试');
}

async function readLatestAssistantMessage(page) {
  const texts = await page.evaluate(readAssistantTextsFromDocument);
  return texts[texts.length - 1] || "";
}

function looksLikeJsonObject(text) {
  const trimmed = String(text || '').trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const jsonText = fenced ? fenced[1].trim() : trimmed;
  const firstBrace = jsonText.indexOf('{');
  const lastBrace = jsonText.lastIndexOf('}');
  if (firstBrace < 0 || lastBrace < firstBrace) return false;
  try {
    JSON.parse(jsonText.slice(firstBrace, lastBrace + 1));
    return true;
  } catch {
    return false;
  }
}

async function countAssistantTurns(page) {
  return page.evaluate(readAssistantTextsFromDocument).then(texts => texts.length).catch(() => 0);
}

async function waitForAssistantTurn(page, beforeAssistantCount, timeoutMs, options = {}) {
  const startedAt = Date.now();
  let lastHeartbeatAt = 0;

  while (Date.now() - startedAt < timeoutMs) {
    await options.onPoll?.();
    await ensureNoVisibleWorkflowErrors(page, options);
    const currentAssistantCount = await countAssistantTurns(page);
    if (currentAssistantCount > beforeAssistantCount) return;
    if (options.previousText !== undefined) { const text=await readLatestAssistantMessage(page);if(text && text!==options.previousText)return; }
    const busy = await isGenerationBusy(page);
    lastHeartbeatAt = await maybeWriteWaitHeartbeat(options.tracePath, options.heartbeatEvent, lastHeartbeatAt, {
      waitKind: 'assistant-turn',
      waitedMs: Date.now() - startedAt,
      beforeAssistantCount,
      currentAssistantCount,
      busy,
    });
    await page.waitForTimeout(busy ? 1500 : 2000);
  }

  await ensureNoVisibleWorkflowErrors(page, options);
  const latestText = await readLatestAssistantMessage(page);
  throw new Error(`等待 ChatGPT 响应超时，最后读取到：${latestText.slice(0, 500)}`);
}

async function readVisibleWorkflowErrors(page) {
  const texts = await page.evaluate(() => {
    const isVisible = (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const style = window.getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') === 0) {
        return false;
      }
      const rect = element.getBoundingClientRect();
      return rect.width >= 24 && rect.height >= 12;
    };

    const semanticSelectors = [
      '[role="alert"]',
      '[aria-live="assertive"]',
      '[data-testid*="error"]',
      '[data-testid*="toast"]',
      '[data-message-author-role="assistant"]',
    ];

    const semanticMatches = Array.from(new Set(
      semanticSelectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))),
    ))
      .filter((element) => isVisible(element))
      .map((element) => element.innerText || element.textContent || '')
      .filter(Boolean);

    if (semanticMatches.length > 0) return semanticMatches;

    return Array.from(document.querySelectorAll('main div, main span, main p, main button'))
      .filter((element) => isVisible(element))
      .map((element) => element.innerText || element.textContent || '')
      .filter(Boolean);
  }).catch(() => []);

  return pickWorkflowErrorTexts(texts);
}

async function ensureNoVisibleWorkflowErrors(page, options = {}) {
  const errors = await readVisibleWorkflowErrors(page);
  if (errors.length < 1) return;
  if (options.tracePath && options.traceEvent) {
    await writeTrace(options.tracePath, options.traceEvent, { errors });
  }
  throw new Error(formatWorkflowPageError(errors));
}

async function waitForGenerationIdle(page, timeoutMs, options = {}) {
  const startedAt = Date.now();
  let lastText = await readLatestAssistantMessage(page);
  let stableChecks = 0;
  let lastHeartbeatAt = 0;

  while (Date.now() - startedAt < timeoutMs) {
    await options.onPoll?.();
    await ensureNoVisibleWorkflowErrors(page, options);
    await page.waitForTimeout(2500);
    const currentText = await readLatestAssistantMessage(page);
    const busy = await isGenerationBusy(page);
    lastHeartbeatAt = await maybeWriteWaitHeartbeat(options.tracePath, options.heartbeatEvent, lastHeartbeatAt, {
      waitKind: 'generation-idle',
      waitedMs: Date.now() - startedAt,
      busy,
      stableChecks,
    });

    if (currentText === lastText && !busy) stableChecks += 1;
    else stableChecks = 0;

    if (stableChecks >= 2) return;
    lastText = currentText;
  }

  await ensureNoVisibleWorkflowErrors(page, options);
}

async function waitForLatestAssistantJson(page, timeoutMs = 480000, options = {}) {
  const startedAt = Date.now();
  let latestText = '';
  let lastHeartbeatAt = 0;

  while (Date.now() - startedAt < timeoutMs) {
    await options.onPoll?.();
    await ensureNoVisibleWorkflowErrors(page, options);
    latestText = await readLatestAssistantMessage(page);
    if (looksLikeJsonObject(latestText)) return latestText;
    lastHeartbeatAt = await maybeWriteWaitHeartbeat(options.tracePath, options.heartbeatEvent, lastHeartbeatAt, {
      waitKind: 'assistant-json',
      waitedMs: Date.now() - startedAt,
      latestPreview: latestText.slice(0, 200),
    });
    await page.waitForTimeout(2000);
  }

  await ensureNoVisibleWorkflowErrors(page, options);
  throw new Error(`文案智能体超时未返回 JSON，最后读取到：${latestText.slice(0, 500)}`);
}

async function countVisibleImageAttachmentPreviews(page) {
  const state = await page.evaluate(readComposerAttachments);
  return Math.max(state.images, state.names.filter(name => /\.(png|jpe?g|webp|gif)$/i.test(name)).length);
}

async function countVisibleAttachmentPreviews(page) {
  const state = await page.evaluate(readComposerAttachments);
  return state.images + state.names.filter(name => !/\.(png|jpe?g|webp|gif)$/i.test(name)).length;
}

async function waitForAttachmentAccepted(page, beforeAttachmentCount, expectedCount, timeoutMs, inputKind, expectedFilename) {
  return waitForAttachment(page,{inputKind,beforeCount:beforeAttachmentCount,expectedCount,timeoutMs,filename:expectedFilename,onRetry:async attempt=>{emit('progress',{text:'附件上传失败，正在重新上传 '+attempt+'/2：'+expectedFilename});}});
}

async function readVisibleUploadErrors(page) {
  return await page.evaluate(() => {
    const patterns = [
      /无法上传/i,
      /上传失败/i,
      /failed to upload/i,
      /upload failed/i,
      /发生了未知错误/i,
      /unknown error/i,
    ];
    const texts = Array.from(document.querySelectorAll('div, span, p, button'))
      .map((element) => (element.innerText || '').trim())
      .filter(Boolean)
      .filter((text) => patterns.some((pattern) => pattern.test(text)))
      .map((text) => text.replace(/\s+/g, ' ').slice(0, 300));
    return Array.from(new Set(texts)).slice(0, 10);
  }).catch(() => []);
}

async function createUploadCopy(filePath) {
  const extension = path.extname(filePath) || '.png';
  const baseName = path.basename(filePath, extension)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .slice(0, 80);
  const outputPath = path.join(os.tmpdir(), `gpt-web-gpt-image-upload-${Date.now()}-${baseName}${extension}`);
  await fs.copyFile(filePath, outputPath);
  return outputPath;
}

async function attachInputFiles(page, inputFiles, options = {}) {
  const candidates = (inputFiles || []).filter((item) => item?.value);
  if (candidates.length < 1) return [];

  const originalFilePaths = [];
  const inputKind = options.inputKind || 'image';
  let attachmentCount = inputKind === 'image'
    ? await countVisibleImageAttachmentPreviews(page)
    : await countVisibleAttachmentPreviews(page);
  const tracePath = typeof options.tracePath === 'string' ? options.tracePath : '';
  const sourceStats = await getLocalFileStats(candidates.map((item) => item.value));
  await writeTrace(tracePath, 'attachment-upload:queue', {
    inputKind,
    beforeAttachmentCount: attachmentCount,
    fileCount: candidates.length,
    files: sourceStats,
  });

  for (let index = 0; index < candidates.length; index += 1) {
    const candidate = candidates[index];
    const sourcePath = String(candidate.value || '');
    originalFilePaths.push(sourcePath);
    const attempt = 1; // Never repeat an upload whose outcome may already be successful.
    {
      const uploadPath = await createUploadCopy(sourcePath);
      await writeTrace(tracePath, 'attachment-upload:start', {
        inputKind,
        index,
        attempt,
        sourcePath,
        uploadPath,
        beforeAttachmentCount: attachmentCount,
      });
      try {
        const fileInput = await resolveUploadInput(page, { inputKind });
        try { await fileInput.setInputFiles([uploadPath], { timeout: 120000 }); }
        catch(error) {
          if (!/Timeout/i.test(error.name || error.message)) throw error;
          await waitForAttachmentAccepted(page, attachmentCount, 1, 5000, inputKind, path.basename(uploadPath));
        }
        await waitForAttachmentAccepted(page, attachmentCount, 1, 180000, inputKind, path.basename(uploadPath));
        attachmentCount += 1;
        emit('progress', {text:'已确认上传 '+(index+1)+'/'+candidates.length+' 个'+(inputKind==='image'?'参考图':'提示词附件')});
        const uploadErrors = await readVisibleUploadErrors(page);
        await writeTrace(tracePath, 'attachment-upload:success', {
          inputKind,
          index,
          attempt,
          sourcePath,
          uploadPath,
          attachmentCount,
          uploadErrors,
        });
      } catch (error) {
        const uploadErrors = await readVisibleUploadErrors(page);
        await writeTrace(tracePath, 'attachment-upload:failure', {
          inputKind,
          index,
          attempt,
          sourcePath,
          uploadPath,
          attachmentCount,
          uploadErrors,
          error: formatError(error),
        });
          throw new Error([
            `上传文件失败：${path.basename(sourcePath)}`,
            formatError(error),
          ].join('\n'));
      }
    }

  }

  await page.keyboard.press('Escape').catch(() => undefined);

  return originalFilePaths;
}

async function materializePromptFile(prompt) {
  const outputPath = path.join(os.tmpdir(), `gpt-web-gpt-image-prompt-${Date.now()}.txt`);
  await fs.writeFile(outputPath, prompt, 'utf8');
  return outputPath;
}

async function waitForImageGenerationSettled(page, timeoutMs, options = {}) {
  const startedAt = Date.now();
  let lastHeartbeatAt = 0;
  while (Date.now() - startedAt < timeoutMs) {
    await options.onPoll?.();
    await ensureNoVisibleWorkflowErrors(page, options);
    const busy = await isGenerationBusy(page);
    if (!busy) return;
    lastHeartbeatAt = await maybeWriteWaitHeartbeat(options.tracePath, options.heartbeatEvent, lastHeartbeatAt, {
      waitKind: 'image-generation-settled',
      waitedMs: Date.now() - startedAt,
      busy,
    });
    await page.waitForTimeout(2000);
  }

  await ensureNoVisibleWorkflowErrors(page, options);
}

function normalizeImageSourceKey(src) {
  const raw = String(src || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw);
    url.hash = '';
    return url.toString();
  } catch {
    return raw.split('#')[0];
  }
}

function uniqueImageSources(images) {
  const seen = new Set();
  const unique = [];
  for (const image of images) {
    const key = normalizeImageSourceKey(image.src);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(image);
  }
  return unique;
}

async function getGeneratedImageSources(page) {
  return uniqueImageSources(await page.evaluate(readGeneratedImagesFromDocument));
}

async function waitForNewGeneratedImages(page, beforeImageSources, expectedCount, timeoutMs, options = {}) {
  const beforeSourceSet = new Set(beforeImageSources.map((image) => normalizeImageSourceKey(image.src)).filter(Boolean));
  const startedAt = Date.now();
  let latestNewImages = [];
  let lastHeartbeatAt = 0;

  while (Date.now() - startedAt < timeoutMs) {
    await options.onPoll?.();
    await ensureNoVisibleWorkflowErrors(page, options);
    await page.waitForTimeout(2500);
    const allImages = await getGeneratedImageSources(page);
    latestNewImages = allImages.filter((image) => image.src && !beforeSourceSet.has(normalizeImageSourceKey(image.src)));
    lastHeartbeatAt = await maybeWriteWaitHeartbeat(options.tracePath, options.heartbeatEvent, lastHeartbeatAt, {
      waitKind: 'new-generated-images',
      waitedMs: Date.now() - startedAt,
      detectedImageCount: latestNewImages.length,
      expectedCount,
    });
    if (latestNewImages.length >= Math.max(1, expectedCount)) {
      await waitForImageGenerationSettled(page, 120000, options);
      const settledImages = await getGeneratedImageSources(page);
      const settledNewImages = settledImages.filter((image) => image.src && !beforeSourceSet.has(normalizeImageSourceKey(image.src)));
      const uniqueSettledNewImages = uniqueImageSources(settledNewImages);
      if (uniqueSettledNewImages.length >= Math.max(1, expectedCount)) {
        return uniqueSettledNewImages.slice(0, Math.max(1, expectedCount));
      }
    }
  }

  await ensureNoVisibleWorkflowErrors(page, options);
  const uniqueLatestNewImages = uniqueImageSources(latestNewImages);
  if (uniqueLatestNewImages.length > 0 && uniqueLatestNewImages.length < Math.max(1, expectedCount)) {
    throw new Error(`GPT 只检测到 ${uniqueLatestNewImages.length} 张唯一生成图，预期 ${expectedCount} 张。已停止下载，避免把同一张图重复保存。`);
  }
  if (uniqueLatestNewImages.length > 0) return uniqueLatestNewImages.slice(0, Math.max(1, expectedCount));
  throw new Error(`等待 GPT 生成图片超时：预期 ${expectedCount} 张，未检测到新的生成图。`);
}

async function downloadImageFromPage(page, imageSource, outputFilePath) {
  const download=await page.evaluate(readImagePng,imageSource.src);
  const dataUrl=download.dataUrl;
  const base64 = String(dataUrl).split(',')[1];
  const png = Buffer.from(base64,'base64');
  if (png.length < 24 || png.readUInt32BE(16)<512 || png.readUInt32BE(20)<512) throw new Error('生成图分辨率不足，未将低清缩略图保存为成品');
  await fs.mkdir(path.dirname(outputFilePath), { recursive: true });
  await fs.writeFile(outputFilePath, png);return download.method;
}

function sanitizeDownloadName(value) {
  return path.basename(String(value || 'chatgpt-image-group.zip'))
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .slice(0, 120) || 'chatgpt-image-group.zip';
}

async function detectImageExtension(filePath) {
  const handle = await fs.open(filePath, 'r').catch(() => null);
  if (!handle) return null;
  try {
    const buffer = Buffer.alloc(16);
    const result = await handle.read(buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, result.bytesRead);
    if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
      return '.png';
    }
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
      return '.jpg';
    }
    if (bytes.length >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP') {
      return '.webp';
    }
    if (bytes.length >= 6) {
      const signature = bytes.subarray(0, 6).toString('ascii');
      if (signature === 'GIF87a' || signature === 'GIF89a') return '.gif';
    }
    return null;
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function collectImageFiles(rootDir) {
  const entries = await fs.readdir(rootDir, { withFileTypes: true }).catch(() => []);
  const files = [];
  for (const entry of entries) {
    const absolutePath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      files.push(...await collectImageFiles(absolutePath));
    } else if (/\.(png|jpe?g|webp)$/i.test(entry.name) || await detectImageExtension(absolutePath)) {
      files.push(absolutePath);
    }
  }
  return files.sort((left, right) => left.localeCompare(right, 'zh-Hans-CN', { numeric: true }));
}

async function copyDownloadedArtifactToTargets(artifactPath, outputFilePaths) {
  const extension = path.extname(artifactPath).toLowerCase();
  if (extension === '.zip') {
    const extractDir = path.join(os.tmpdir(), `gpt-web-chatgpt-images-${Date.now()}`);
    await fs.mkdir(extractDir, { recursive: true });
    const extractZip = require('extract-zip');
    await extractZip(artifactPath, { dir: extractDir });
    const extractedImages = await collectImageFiles(extractDir);
    if (extractedImages.length < outputFilePaths.length) return null;
    const copied = [];
    for (let index = 0; index < outputFilePaths.length; index += 1) {
      const targetPath = outputFilePaths[index];
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.copyFile(extractedImages[index], targetPath);
      copied.push(targetPath);
    }
    return copied;
  }

  const detectedImageExtension = await detectImageExtension(artifactPath);
  if (outputFilePaths.length === 1 && (/\.(png|jpe?g|webp|gif)$/i.test(extension) || detectedImageExtension)) {
    await fs.mkdir(path.dirname(outputFilePaths[0]), { recursive: true });
    await fs.copyFile(artifactPath, outputFilePaths[0]);
    return [outputFilePaths[0]];
  }

  return null;
}

async function openGeneratedImageDetail(page, targetSrc) {
  return await page.evaluate((src) => {
    const normalize = (value) => {
      try {
        const url = new URL(value);
        url.hash = '';
        return url.toString();
      } catch {
        return String(value || '').split('#')[0];
      }
    };
    const target = normalize(src);
    const images = Array.from(document.images)
      .map((image) => {
        const rect = image.getBoundingClientRect();
        return {
          image,
          key: normalize(image.currentSrc || image.src || ''),
          area: rect.width * rect.height,
          visible: rect.width >= 32 && rect.height >= 32,
        };
      })
      .filter((item) => item.visible && item.key === target)
      .sort((left, right) => right.area - left.area);
    const matched = images[0]?.image;
    if (!matched) return false;
    matched.scrollIntoView({ block: 'center', inline: 'center' });
    matched.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return true;
  }, targetSrc).catch(() => false);
}

async function findVisibleLocator(page, selectors) {
  for (const selector of selectors) {
    const locator = page.locator(selector).last();
    if (await locator.isVisible().catch(() => false)) return locator;
  }
  return null;
}

async function tryDownloadImageGroupFromDetail(page, imageSources, outputFilePaths) {
  if (imageSources.length < 1 || outputFilePaths.length < 1) return null;

  const opened = await openGeneratedImageDetail(page, imageSources[0].src);
  if (!opened) return null;

  try {
    await page.waitForTimeout(1500);
    const downloadButton = await findVisibleLocator(page, [
      'button[aria-label*="下载"]',
      'button[aria-label*="Download"]',
      '[role="button"][aria-label*="下载"]',
      '[role="button"][aria-label*="Download"]',
      'button:has-text("下载")',
    ]);
    if (!downloadButton) return null;
    await downloadButton.click();
    await page.waitForTimeout(800);

    const expectedCount = outputFilePaths.length;
    const groupMenuItem = await findVisibleLocator(page, [
      `text=下载本组中的 ${expectedCount} 张图片`,
      'text=下载本组中的',
      'text=Download all',
      'text=Download group',
    ]);
    if (!groupMenuItem) return null;

    const downloadPromise = page.waitForEvent('download', { timeout: 120000 });
    await groupMenuItem.click();
    const download = await downloadPromise;
    const suggestedName = sanitizeDownloadName(await download.suggestedFilename().catch(() => 'chatgpt-image-group.zip'));
    const artifactPath = path.join(os.tmpdir(), `gpt-web-chatgpt-download-${Date.now()}-${suggestedName}`);
    await download.saveAs(artifactPath);
    return await copyDownloadedArtifactToTargets(artifactPath, outputFilePaths);
  } finally {
    await page.keyboard.press('Escape').catch(() => undefined);
  }
}

async function generateImageAndDownload(page, prompt, outputFilePaths, options = {}) {
  const timeoutMs = options.timeoutMs ?? 420000;
  const imageCount = Math.max(1, outputFilePaths.length);
  const referenceRoleMode = ['template-and-style-source', 'template-and-content-source'].includes(options.referenceRoleMode) ? options.referenceRoleMode : 'per-image';
  const hasReferenceImages = Array.isArray(options.referenceImages) && options.referenceImages.length > 0;
  const promptFilePath = hasReferenceImages && options.referenceImages.length < 10 ? await materializePromptFile(prompt) : '';
  const tracePath = typeof options.tracePath === 'string' ? options.tracePath : '';
  const attachedReferenceImages = await attachInputFiles(page, (options.referenceImages || []).map((value) => ({
    type: 'local_path',
    value,
  })), { inputKind: 'image', tracePath });
  const attachedPromptFiles = promptFilePath
    ? await attachInputFiles(page, [{ type: 'local_path', value: promptFilePath }], { inputKind: 'file', tracePath })
    : []; // At 10 reference images, keep the prompt inline to avoid an eleventh attachment.
  const attachedFiles = [...attachedReferenceImages, ...attachedPromptFiles];
  const beforeImageSources = await getGeneratedImageSources(page);
  const imagePrompt = buildImageGenerationSubmissionPrompt({
    prompt,
    imageCount,
    attachedReferenceImageCount: attachedReferenceImages.length,
    attachedPromptFileCount: attachedPromptFiles.length,
    referenceRoleMode,
  });

  await writeTrace(tracePath, 'image:submit-start', {
    imageCount,
    beforeImageCount: beforeImageSources.length,
    attachedReferenceImageCount: attachedReferenceImages.length,
    attachedPromptFileCount: attachedPromptFiles.length,
  });
  await sendComposerMessage(page, imagePrompt, {
    tracePrefix: 'image',
    onTrace: (event, data) => writeTrace(tracePath, event, data),
  });
  await writeTrace(tracePath, 'image:submit-done', {
    imageCount,
  });
  const imageWaitOptions = {
    tracePath,
    traceEvent: 'image:page-error',
    heartbeatEvent: 'image:wait-heartbeat',
  };
  const imageSources = await waitForNewGeneratedImages(page, beforeImageSources, imageCount, timeoutMs, imageWaitOptions);
  await writeTrace(tracePath, 'image:new-sources-detected', {
    imageCount: imageSources.length,
    sources: imageSources.map((item) => ({
      src: item.src,
      width: item.width,
      height: item.height,
    })),
  });
  const groupDownloadedFiles = imageCount > 1
    ? await (async () => {
        await writeTrace(tracePath, 'image:group-download-attempt', {
          imageCount,
          outputFileCount: outputFilePaths.length,
        });
        return await tryDownloadImageGroupFromDetail(page, imageSources, outputFilePaths).catch(() => null);
      })()
    : null;

  if (groupDownloadedFiles && groupDownloadedFiles.length >= imageCount) {
    await writeTrace(tracePath, 'image:generation-settle-wait-start', {
      mode: 'group-download',
      imageCount,
    });
    await waitForImageGenerationSettled(page, 120000, imageWaitOptions);
    await writeTrace(tracePath, 'image:generation-settled', {
      mode: 'group-download',
      imageCount,
    });
    await writeTrace(tracePath, 'image:group-download-success', {
      outputFileCount: groupDownloadedFiles.length,
      outputFilePaths: groupDownloadedFiles,
    });
    return {
      imageSources,
      outputFilePaths: groupDownloadedFiles.slice(0, imageCount),
      downloadMethod: 'chatgpt-group-download',
      attachedFiles,
    };
  }

  await writeTrace(tracePath, 'image:group-download-fallback', {
    reason: 'group-download-unavailable',
    imageCount,
  });
  const downloadedFiles = [];
  for (let index = 0; index < imageSources.length; index += 1) {
    const targetPath = outputFilePaths[index] || outputFilePaths[0];
    await writeTrace(tracePath, 'image:download-start', {
      index,
      src: imageSources[index]?.src,
      targetPath,
    });
    await downloadImageFromPage(page, imageSources[index], targetPath);
    downloadedFiles.push(targetPath);
    await writeTrace(tracePath, 'image:download-success', {
      index,
      targetPath,
    });
  }

  await writeTrace(tracePath, 'image:generation-settle-wait-start', {
    mode: 'single-download',
    imageCount,
  });
  await waitForImageGenerationSettled(page, 120000, imageWaitOptions);
  await writeTrace(tracePath, 'image:generation-settled', {
    mode: 'single-download',
    imageCount,
  });
  return {
    imageSources,
    outputFilePaths: downloadedFiles,
    downloadMethod: 'image-source-fetch',
    attachedFiles,
  };
}

async function runBrowserTask(payload) {
  const baseUrl = String(payload.baseUrl || 'https://chatgpt.com');
  const tracePath = String(payload.tracePath || '');
  const outputFiles = Array.isArray(payload.outputFiles) ? payload.outputFiles : [];
  const mode = ['image','cleanup'].includes(payload.mode) ? payload.mode : 'copy';

  emit('progress', { phase: 'starting', text: '[worker] 启动浏览器会话', tracePath });
  await writeTrace(tracePath, 'task:start', {
    mode,
    baseUrl,
    referenceFileCount: Array.isArray(payload.referenceFiles) ? payload.referenceFiles.length : 0,
    outputFileCount: outputFiles.length,
    referenceFiles: await getLocalFileStats(Array.isArray(payload.referenceFiles) ? payload.referenceFiles : []),
  });

  let session = await openChatgptSession({
    baseUrl,
    lifecycleConfig: payload.lifecycleConfig || {},
    tracePath,
  });

  try {
    if(mode!=='copy'||payload.resumeCopyUrl||payload.resumeOwnedCopy)session.page = await acquireTaskPage(session.page,payload.taskId,mode==='copy'?isPersistedConversationUrl(payload.resumeCopyUrl):mode!=='cleanup');
    if (mode === 'copy' && (payload.resumeCopyUrl||payload.resumeOwnedCopy)) {
      await resumeCopyPage(session.page,payload.resumeCopyUrl,payload.taskId,gotoWithSingleRetry);
      const waitOptions = { tracePath, traceEvent: 'copy:page-error', heartbeatEvent: 'copy:wait-heartbeat' };
      await waitForGenerationIdle(session.page, 480000, waitOptions);
      const copyResponse = await waitForLatestAssistantJson(session.page, 480000, waitOptions);
      await writeTrace(tracePath, 'copy:recovered-existing-response', { url: payload.resumeCopyUrl, length: copyResponse.length });
      emit('result', { copyResponse, conversationUrl:session.page.url(),outputFilePaths: [], downloadMethod: 'none', tracePath });
      return;
    }
    if (mode === 'copy') {
      emit('progress', { phase: 'copy', text: '[worker] 正在生成文案 JSON', tracePath });
      await writeTrace(tracePath, 'copy:open-chat:start', {
        baseUrl,
      });
      session = await prepareCopySession(session,async current=>{
        current.page=await acquireTaskPage(current.page,payload.taskId);
        const session=current;
        if(payload.copyExistingUrl){if(!/^https:\/\/chatgpt\.com\/c\/[a-f0-9-]{36}$/i.test(payload.copyExistingUrl))throw new Error('无效文案会话');if(session.page.url()!==payload.copyExistingUrl)await gotoWithSingleRetry(session.page,payload.copyExistingUrl);await waitForComposer(session.page);}else await openNewChat(session.page, baseUrl, {tracePath,tracePrefix:'copy:open-chat'});
      },()=>openChatgptSession({baseUrl,lifecycleConfig:payload.lifecycleConfig||{},tracePath}),async error=>{
        await writeTrace(tracePath,'copy:prepare-page-recovery',{error:formatError(error),beforeSubmission:true});
        emit('progress',{text:'文案尚未发送，正在重新连接并恢复任务网页'});
      });
      await session.page.evaluate(name=>window.name=name,'gpt-web-batch-images:'+payload.taskId);
      await writeTrace(tracePath, 'copy:open-chat:done', {
        url: session.page.url(),
      });
      await attachInputFiles(session.page, (payload.referenceFiles || []).map(value => ({ type: 'local_path', value })), { inputKind: 'image', tracePath });
      const copyPrompt = String(payload.copyPrompt || '');
      const copyWaitOptions = {
        tracePath,
        traceEvent: 'copy:page-error',
        heartbeatEvent: 'copy:wait-heartbeat',
      };
      const copyStartedAt = Date.now();
      const getRemainingCopyTimeoutMs = () => Math.max(1000, 480000 - (Date.now() - copyStartedAt));
      const beforeAssistantCount = await countAssistantTurns(session.page);
      copyWaitOptions.previousText = await readLatestAssistantMessage(session.page);
      await writeTrace(tracePath, 'copy:submit-start', {
        beforeAssistantCount,
        promptLength: copyPrompt.length,
      });
      await sendComposerMessage(session.page, copyPrompt, {
        tracePrefix: 'copy',onTrace:(event,data)=>writeTrace(tracePath,event,data),
      });
      emit('progress',{text:'文案请求已进入当前会话，正在核验回复',copySubmitted:true,...(isPersistedConversationUrl(session.page.url())?{conversationUrl:session.page.url(),copyPending:true}:{})});
      let lastCopyUrl='';copyWaitOptions.onPoll=async()=>{const url=session.page.url();if(isPersistedConversationUrl(url)&&url!==lastCopyUrl){lastCopyUrl=url;emit('progress',{text:'文案请求已进入持久会话，正在核验回复',conversationUrl:url,copyPending:true});}};
      await writeTrace(tracePath, 'copy:submit-done', {
        beforeAssistantCount,
      });
      await writeTrace(tracePath, 'copy:assistant-turn-wait-start', {
        beforeAssistantCount,
      });
      await waitForAssistantTurn(session.page, beforeAssistantCount, getRemainingCopyTimeoutMs(), copyWaitOptions);
      await writeTrace(tracePath, 'copy:assistant-turn-detected', {
        assistantCount: await countAssistantTurns(session.page),
      });
      await writeTrace(tracePath, 'copy:generation-idle-wait-start', {});
      await waitForGenerationIdle(session.page, getRemainingCopyTimeoutMs(), copyWaitOptions);
      await writeTrace(tracePath, 'copy:generation-idle', {});
      await writeTrace(tracePath, 'copy:json-wait-start', {});
      const copyResponse = await waitForLatestAssistantJson(session.page, getRemainingCopyTimeoutMs(), copyWaitOptions);
      await session.page.evaluate(name=>window.name=name,'gpt-web-batch-images:'+payload.taskId);
      await writeTrace(tracePath, 'copy:json-detected', {
        responseLength: String(copyResponse || '').length,
      });
      await writeTrace(tracePath, 'copy:response', {
        preview: String(copyResponse || '').slice(0, 500),
      });
      emit('result', {
        copyResponse,
        conversationUrl: session.page.url(),
        outputFilePaths: [],
        downloadMethod: 'none',
        tracePath,
      });
      return;
    }

    if (mode === 'cleanup') {
      const deleted = await deleteTaskConversations(session.page, payload.conversationUrls || []);
      if(await session.page.evaluate(name=>window.name===name,'gpt-web-batch-images:'+payload.taskId).catch(()=>false))await session.page.close();
      emit('result', { deleted, outputFilePaths: [] }); return;
    }
    if (payload.batchMode) {
      const checkpointPath = path.join(path.dirname(outputFiles[0]), 'batch-state.json');
      let state = await fs.readFile(checkpointPath, 'utf8').then(JSON.parse).catch(error => { if (error.code === 'ENOENT') return {}; throw error; });
      const persistState=async()=>fs.writeFile(checkpointPath,JSON.stringify(state,null,2),'utf8');
      const save = async value => { await persistState(); await deliverCompleted(value,payload.finalOutputFolder,payload.stripMetadata,persistState);await fs.writeFile(path.join(path.dirname(outputFiles[0]),'交付报告.md'),deliveryReport(value,outputFiles.length),'utf8');if(value.url)emit('progress',{conversationUrl:value.url,delivered:(value.downloaded||[]).filter(d=>d.finalHash).map(d=>({index:outputFiles.indexOf(d.path),path:d.finalPath,hash:d.finalHash})),text:'已交付 '+(value.downloaded||[]).length+'/'+outputFiles.length+' 张'}); };
      const submitWindow=async done=>{
        state.seen=[...new Set([...(state.seen||[]),...(await getGeneratedImageSources(session.page)).map(i=>i.src)])];
        const window=imageWindow(payload,done);
        if(window.tasks.length!==1||window.referenceFiles.length>10)throw new Error('逐张执行约束失败：每条消息只能包含1份任务及最多10张参考图');
        if(!state.window||state.window.start!==done||state.window.confirmed)state.window={start:done,referencesAttached:false,design:(state.designPlans||[]).find(p=>p.number===done+1)};
        await save(state);
        if(!state.window.referencesAttached && !state.window.analysisStarted){
          await attachInputFiles(session.page,window.referenceFiles.map(value=>({type:'local_path',value})),{inputKind:'image',tracePath});
          state.window.referencesAttached=true;await save(state);
        }
        if(window.referenceFiles.length && !state.window.design) {
          const number=window.tasks[0].number;
          emit('progress',{text:'正在识别第 '+number+' 张参考图并制定专属设计方案'});
          const waitOptions={tracePath,heartbeatEvent:'design:wait-heartbeat'};
          if(!state.window.analysisStarted){
            const previous=state.designPlans||[];
            const analysisPrompt=designAnalysisPrompt(window.tasks[0],previous);
            state.window.analysisStarted=true;
            state.window.beforeAnalysisCount=await countAssistantTurns(session.page);
            state.window.previousAnalysisText=await readLatestAssistantMessage(session.page);
            await save(state);
            await fs.writeFile(path.join(path.dirname(outputFiles[0]),'reference-design-'+number+'-prompt.txt'),analysisPrompt,'utf8');
            await sendComposerMessage(session.page,analysisPrompt,{tracePrefix:'reference-design',onTrace:(event,data)=>writeTrace(tracePath,event,data)});
            state.window.referencesAttached=false;state.url=session.page.url();await save(state);
          }
          waitOptions.previousText=state.window.previousAnalysisText;
          await waitForAssistantTurn(session.page,state.window.beforeAnalysisCount,480000,waitOptions);
          await waitForGenerationIdle(session.page,480000,waitOptions);
          const text=await waitForLatestAssistantJson(session.page,480000,waitOptions);
          await fs.writeFile(path.join(path.dirname(outputFiles[0]),'reference-design-'+number+'-response.txt'),text,'utf8');
          const design=parseDesignAnalysis(text,number);
          state.window.design=design;state.designPlans=[...(state.designPlans||[]).filter(p=>p.number!==number),design];
          await fs.writeFile(path.join(path.dirname(outputFiles[0]),'reference-design-'+number+'.json'),JSON.stringify(design,null,2),'utf8');
          await save(state);
        }
        if(window.referenceFiles.length && !state.window.referencesAttached){
          await attachInputFiles(session.page,window.referenceFiles.map(value=>({type:'local_path',value})),{inputKind:'image',tracePath});
          state.window.referencesAttached=true;await save(state);
        }
        await writeTrace(tracePath,'batch:window-plan',{numbers:window.tasks.map(t=>t.number),references:window.referenceFiles,count:window.tasks.length});
        const prompt=buildImageGenerationSubmissionPrompt({prompt:window.prompt+(state.window.design?designInstruction(state.window.design):''),imageCount:window.tasks.length,attachedReferenceImageCount:window.referenceFiles.length,attachedPromptFileCount:0,referenceRoleMode:payload.referenceRoleMode});
        await fs.writeFile(path.join(path.dirname(outputFiles[0]),'image-round-'+String(done+1).padStart(2,'0')+'-submitted.txt'),prompt,'utf8');
        await sendComposerMessage(session.page,prompt,{tracePrefix:'batch-window',onTrace:(event,data)=>writeTrace(tracePath,event,data)});
        state.window.confirmed=true;state.url=session.page.url();await save(state);
      };
      let result;
      try { result = await runImageBatch({ outputFiles, state, save, ops: {
        requireSingleReply: false, skipFailed:true,
        recover:async index=>{
          state.conversationUrls=[...new Set([...(state.conversationUrls||[]),state.url].filter(isPersistedConversationUrl))];
          emit('progress',{text:'当前生成失败，正在原标签页新建会话，从编号 '+(index+1)+' 继续'});
          await openNewChat(session.page,baseUrl,{tracePath});
          state.url=session.page.url();state.seen=[];delete state.window;await save(state);
        },
        onRetry:async entry=>{emit('progress',{text:'第 '+entry.number+' 张失败，正在自动重试 '+entry.attempt+'/2（'+(entry.phase==='download'?'重新下载，不重新生图':'仅重做当前图片')+'）：'+entry.reason});await writeTrace(tracePath,'image:auto-retry',entry);await session.page.waitForTimeout(5000);},
        open: async value => {
          const existing = value.url || payload.conversationUrl;
          if (existing) { if (!/^https:\/\/chatgpt\.com\/c\/[a-f0-9-]{36}$/i.test(existing)) throw new Error('无效会话链接'); if (session.page.url() !== existing) await gotoWithSingleRetry(session.page, existing);  await waitForComposer(session.page); await session.page.evaluate(name=>window.name=name,'gpt-web-batch-images:'+payload.taskId); }
          else await openNewChat(session.page, baseUrl, {tracePath});
          if(value.submitted && value.window && !value.window.confirmed)await submitWindow(value.window.start);
        },
        url: async () => session.page.url(),
        submitInitial: async () => {
          state.seen=[...new Set([...(state.seen||[]),...(await getGeneratedImageSources(session.page)).map(image=>image.src)])];
          state.submissionStarted=true;state.url=session.page.url();await save(state);await submitWindow(0);
        },
        singleImagePerSubmission:true,
        collect: async remaining => collectCompletedReply({
          timeoutMs:Math.max(420000,remaining*120000),seen:state.seen || [],
          readState:async()=>{const response=await session.page.evaluate(readComposerState);if((response.responseComplete||response.status==='idle')&&!response.hasDraft){const failure=await session.page.evaluate(readCurrentImageFailure);if(failure){const error=new Error(failure);if(!failure.startsWith('BLOCKED:'))error.code='IMAGE_GENERATION_FAILED';throw error;}}return response;},
          readImages:async()=>(await getGeneratedImageSources(session.page)).filter(i=>matchesAspect(i,payload.aspectRatio)),wait:ms=>session.page.waitForTimeout(ms),
          onProgress:async(response,fresh,waitedMs)=>{
            const detected=Math.min(outputFiles.length,state.downloaded.length+fresh.length);
            emit('progress',{text:'正在等待本次回复，已检测 '+detected+'/'+outputFiles.length+' 张'+(response.status==='generating'?'（仍在生成）':''),conversationUrl:state.url});
            await writeTrace(tracePath,'batch:generation-heartbeat',{detected,expected:outputFiles.length,status:response.status,responseComplete:response.responseComplete,waitedMs});
          }
        }),
        download: async (image,target)=>{
          await downloadImageFromPage(session.page,image,target);
          if(payload.tableSchema==='shenzhen-resource-9'){
            const index=outputFiles.indexOf(target);emit('progress',{text:'正在核验第 '+(index+1)+' 张：单表、标题、行数与独立行业数据'});
            const ocr=await recognizeImage(target,path.join(path.dirname(fileURLToPath(import.meta.url)),'recognize-image.ps1'));
            const validation=assessTableImage(ocr,payload.imageTasks[index],payload);await fs.writeFile(path.join(path.dirname(target),'validation-'+Date.now()+'.json'),JSON.stringify({target,validation,ocr},null,2),'utf8');
            if(!validation.valid){await fs.rename(target,path.join(path.dirname(target),'rejected-'+Date.now()+'.png'));emit('progress',{text:'已排除不合格候选图：'+validation.reasons.join('；')});return null;}
          }
          return createHash('sha256').update(await fs.readFile(target)).digest('hex');
        },
        continue: async (done,total) => {
          emit('progress',{text:'同一会话已保存 '+done+'/'+total+' 张，正在补齐剩余图片'});
          await submitWindow(done);
        }
      }});
      } catch(error){await fs.writeFile(path.join(path.dirname(outputFiles[0]),'交付报告.md'),deliveryReport(state,outputFiles.length,error.message),'utf8');throw error;}
      if(state.failed?.length)throw new Error('部分完成：已交付 '+state.downloaded.length+'/'+outputFiles.length+' 张；失败编号 '+state.failed.map(f=>f.number).join('、')+'，详见交付报告');
      emit('result', {...result,downloadMethod:'same-conversation-batch',tracePath}); return;
    }
    if (payload.resumeImageUrl) {
      if (!/^https:\/\/chatgpt\.com\/c\//.test(payload.resumeImageUrl)) throw new Error('恢复链接必须是ChatGPT对话');
      await gotoWithSingleRetry(session.page, payload.resumeImageUrl);
      const images = await waitForNewGeneratedImages(session.page, [], outputFiles.length, Math.max(420000, outputFiles.length * 120000), { tracePath });
      for (let index = 0; index < images.length; index++) await downloadImageFromPage(session.page, images[index], outputFiles[index]);
      emit('result', { outputFilePaths: outputFiles, downloadMethod: 'existing-conversation', tracePath });
      return;
    }
    emit('progress', { phase: 'image', text: '[worker] 正在生成并下载图片', tracePath });
    await writeTrace(tracePath, 'image:open-chat:start', {
      baseUrl,
    });
    await openNewChat(session.page, baseUrl, {
      tracePath,
      tracePrefix: 'image:open-chat',
    });
    await writeTrace(tracePath, 'image:open-chat:done', {
      url: session.page.url(),
    });
    const downloadResult = await generateImageAndDownload(session.page, String(payload.imagePrompt || ''), outputFiles, {
      timeoutMs: Math.max(420000, outputFiles.length * 120000),
      referenceImages: Array.isArray(payload.referenceFiles) ? payload.referenceFiles : [],
      referenceRoleMode: payload.referenceRoleMode,
      tracePath,
    });
    await writeTrace(tracePath, 'image:download-result', {
      downloadMethod: downloadResult.downloadMethod,
      outputFilePaths: downloadResult.outputFilePaths,
    });

    emit('result', {
      copyResponse: '',
      outputFilePaths: downloadResult.outputFilePaths,
      downloadMethod: downloadResult.downloadMethod,
      tracePath,
    });
  } finally {
    await session.close().catch((error) => writeTrace(tracePath, 'session-close:error', { error: formatError(error) }));
  }
}

process.on('message', async (message) => {
  if (!message || typeof message !== 'object') return;
  if (message.type !== 'run-gpt-image-browser-task') return;

  try {
    await runBrowserTask(message.payload || {});
  } catch (error) {
    const tracePath = String(message?.payload?.tracePath || '');
    await writeTrace(tracePath, 'task:error', {
      error: formatError(error),
    });
    emit('error', {
      error: formatError(error),
      tracePath,
    });
  }
});

emit('ready', { pid: process.pid });
