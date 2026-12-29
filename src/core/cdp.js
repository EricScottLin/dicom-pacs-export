'use strict';

/**
 * 极简 CDP 客户端 + 浏览器启动。
 *
 * 为什么不直接用 puppeteer / playwright：
 * - 它们会带一个上百 MB 的浏览器，或引入一堆运行时依赖
 * - 本项目目标零运行时依赖
 * - 我们只需要"启动、导航、求值、注入脚本、派发输入事件"这几件事
 *
 * 实现要点：
 * - Node 22 内置 WebSocket，不需要 ws 包
 * - 用 --remote-debugging-port=0 让浏览器自选端口，从 DevToolsActivePort 读回
 * - 注入脚本必须在导航**之前**调用 Page.addScriptToEvaluateOnNewDocument，
 *   否则页面自己的脚本先跑，就截不到了
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** 在 PATH 里找一个可执行文件（不引入 which 包） */
function whichSync(name) {
  const exts = process.platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD').split(';') : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, name + ext);
      try {
        fs.accessSync(p, fs.constants.X_OK);
        return p;
      } catch {
        /* 继续找 */
      }
    }
  }
  return null;
}

/** 常见浏览器位置；可用环境变量 PACS_EXPORT_CHROME 覆盖 */
const KNOWN_BROWSERS = [
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/snap/bin/chromium',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
];

const WHICH_NAMES = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'chrome'];

/** 找可用的 Chromium/Chrome；找不到返回 null（由调用方给出可执行的提示） */
function findBrowser() {
  const fromEnv = process.env.PACS_EXPORT_CHROME || process.env.CHROME_PATH;
  if (fromEnv && fs.existsSync(fromEnv)) return fromEnv;

  for (const n of WHICH_NAMES) {
    const p = whichSync(n);
    if (p) return p;
  }

  for (const p of KNOWN_BROWSERS) {
    if (fs.existsSync(p)) return p;
  }

  // Playwright / Puppeteer 本地缓存
  const bases = [
    path.join(os.homedir(), '.cache', 'ms-playwright'),
    path.join(os.homedir(), '.cache', 'puppeteer'),
  ];
  for (const base of bases) {
    if (!fs.existsSync(base)) continue;
    for (const entry of fs.readdirSync(base)) {
      for (const sub of ['chrome-linux64/chrome', 'chrome-linux/chrome', 'chrome-mac/Chromium.app/Contents/MacOS/Chromium']) {
        const p = path.join(base, entry, sub);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return null;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/** 轮询等待文件出现并可读 */
async function waitForFile(file, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const s = fs.readFileSync(file, 'utf8').trim();
      if (s) return s;
    } catch {
      /* 还没生成 */
    }
    await sleep(50);
  }
  throw new Error(`等待 ${file} 超时`);
}

async function httpJson(url, timeoutMs = 5000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.json();
}

/** CDP 消息客户端 */
class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.closed = false;
    this.ws = null;
  }

  async connect(timeoutMs = 15000) {
    const ws = new WebSocket(this.wsUrl);
    this.ws = ws;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP WebSocket 连接超时')), timeoutMs);
      ws.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      });
      ws.addEventListener('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`CDP WebSocket 错误：${e.message || 'unknown'}`));
      });
    });
    ws.addEventListener('message', (ev) => this._onMessage(ev.data));
    ws.addEventListener('close', () => {
      this.closed = true;
      for (const [, p] of this.pending) p.reject(new Error('CDP 连接已关闭'));
      this.pending.clear();
    });
    return this;
  }

  _onMessage(data) {
    let msg;
    try {
      msg = JSON.parse(typeof data === 'string' ? data : String(data));
    } catch {
      return;
    }
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${msg.error.message}${msg.error.data ? '：' + msg.error.data : ''}`));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method) {
      for (const fn of this.listeners.get(msg.method) || []) {
        try {
          fn(msg.params);
        } catch {
          /* 监听器异常不影响主流程 */
        }
      }
    }
  }

  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, new Set());
    this.listeners.get(method).add(fn);
    return () => this.listeners.get(method).delete(fn);
  }

  waitEvent(method, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error(`等待事件 ${method} 超时`));
      }, timeoutMs);
      const off = this.on(method, (params) => {
        clearTimeout(timer);
        off();
        resolve(params);
      });
    });
  }

  send(method, params = {}, timeoutMs = 30000) {
    if (this.closed) return Promise.reject(new Error('CDP 连接已关闭'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP ${method} 超时（${timeoutMs}ms）`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  /** 在页面上下文求值；异常会带上页面栈信息抛出 */
  async evaluate(expression, opts = {}) {
    const { awaitPromise = true, returnByValue = true, timeoutMs = 30000 } = opts;
    const r = await this.send(
      'Runtime.evaluate',
      { expression, awaitPromise, returnByValue, userGesture: true },
      timeoutMs
    );
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const msg = (d.exception && (d.exception.description || d.exception.value)) || d.text || '页面求值异常';
      throw new Error(String(msg).split('\n')[0]);
    }
    return r.result ? r.result.value : undefined;
  }

  close() {
    if (this.closed) return;
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

/**
 * 启动浏览器并打开一个页面。
 *
 * @param {object} opts
 * @param {string} [opts.url] 初始地址；给了 initScripts 时建议先留空再 navigate
 * @param {boolean} [opts.headless]
 * @param {string} [opts.executablePath]
 * @param {string[]} [opts.initScripts] 在**任何页面脚本之前**注入的脚本
 * @param {string[]} [opts.args] 额外浏览器参数
 */
async function launch(opts = {}) {
  const {
    headless = true,
    executablePath = findBrowser(),
    initScripts = [],
    args = [],
    url = 'about:blank',
    timeoutMs = 30000,
  } = opts;

  if (!executablePath) {
    throw new Error(
      '找不到 Chromium/Chrome。请安装 Chrome，或用环境变量 PACS_EXPORT_CHROME 指定可执行文件路径。'
    );
  }
  if (!fs.existsSync(executablePath)) {
    throw new Error(`指定的浏览器不存在：${executablePath}`);
  }

  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacs-cdp-'));
  const chromeArgs = [
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-sync',
    '--disable-dev-shm-usage',
    '--no-sandbox',
    '--window-size=1280,900',
    '--lang=zh-CN',
    ...(headless ? ['--headless=new'] : []),
    ...args,
    'about:blank',
  ];

  const child = spawn(executablePath, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
  const stderrChunks = [];
  child.stderr.on('data', (c) => {
    if (stderrChunks.length < 50) stderrChunks.push(c.toString());
  });
  let exited = null;
  child.on('exit', (code) => {
    exited = code;
  });

  const cleanup = () => {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };

  try {
    const portLine = await waitForFile(path.join(userDataDir, 'DevToolsActivePort'), timeoutMs);
    const port = Number(portLine.split('\n')[0]);
    if (!port) throw new Error('DevToolsActivePort 内容异常');

    // 等页面 target 出现
    let targets = [];
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (exited !== null) {
        throw new Error(`浏览器启动后立即退出（code=${exited}）：${stderrChunks.join('').slice(-500)}`);
      }
      targets = await httpJson(`http://127.0.0.1:${port}/json/list`).catch(() => []);
      if (targets.some((t) => t.type === 'page')) break;
      await sleep(80);
    }
    const pageTarget = targets.find((t) => t.type === 'page');
    if (!pageTarget) throw new Error('浏览器没有产生 page target');

    const client = await new CdpClient(pageTarget.webSocketDebuggerUrl).connect();
    await client.send('Page.enable');
    await client.send('Runtime.enable');

    for (const script of initScripts) {
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source: script });
    }

    if (url && url !== 'about:blank') {
      await navigate(client, url, { timeoutMs });
    }

    // 适配器面向的 page 接口（只暴露需要的能力，不泄露 client 细节）
    const page = {
      client,
      evaluate: (expr, o) => client.evaluate(expr, o),
      navigate: (u, o) => navigate(client, u, o),
      url: () => client.evaluate('location.href'),
      title: () => client.evaluate('document.title'),
    };

    return {
      client,
      page,
      child,
      port,
      userDataDir,
      executablePath,
      browserVersion: pageTarget.browserVersion || null,
      close: () => {
        client.close();
        cleanup();
      },
    };
  } catch (e) {
    cleanup();
    throw e;
  }
}

/** 导航并等待 load 事件 */
async function navigate(client, url, opts = {}) {
  const { timeoutMs = 30000 } = opts;
  const loaded = client.waitEvent('Page.loadEventFired', timeoutMs).catch(() => null);
  await client.send('Page.navigate', { url }, timeoutMs);
  await loaded;
  return true;
}

module.exports = { launch, navigate, findBrowser, CdpClient, sleep };
