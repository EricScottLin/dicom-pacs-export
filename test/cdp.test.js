'use strict';

/**
 * CDP / capture / ui 的集成测试。
 *
 * 不依赖任何真实医院系统：本地起一个 HTTP 服务，页面自己发 XHR 和 fetch，
 * 验证拦截器能抓到、UI 操作能生效。
 *
 * 没有可用的 Chromium 时自动跳过；指定路径：
 *   PACS_EXPORT_CHROME=/path/to/chrome node --test test/cdp.test.js
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const { launch, findBrowser, sleep } = require('../src/core/cdp');
const { Capture, CAPTURE_SCRIPT } = require('../src/core/capture');
const { Ui } = require('../src/core/ui');

const BROWSER = findBrowser();
const SKIP = !BROWSER;

const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>capture-test</title></head>
<body>
<button id="btn" style="width:120px;height:40px">点我</button>
<div id="scrollArea" style="height:2000px">可滚动</div>
<script>
  window.__clicked = 0;
  window.__wheel = 0;
  document.getElementById('btn').addEventListener('click', () => { window.__clicked++; });
  window.addEventListener('wheel', () => { window.__wheel++; }, { passive: true });

  // XHR（文本）
  (function () {
    const x = new XMLHttpRequest();
    x.open('GET', '/api/xhr');
    x.onload = () => { window.__xhrDone = x.responseText; };
    x.send();
  })();

  // fetch（二进制）
  fetch('/api/bin').then((r) => r.arrayBuffer()).then((ab) => {
    window.__binLen = ab.byteLength;
  });
</script>
</body></html>`;

function startServer() {
  const jpeg = fs.readFileSync(path.join(__dirname, 'fixtures', 'sample-gray.jpg'));
  const server = http.createServer((req, res) => {
    if (req.url === '/api/xhr') {
      res.writeHead(200, { 'content-type': 'application/json;charset=utf-8' });
      res.end(JSON.stringify({ hello: 'world', n: 42 }));
      return;
    }
    if (req.url === '/api/bin') {
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      res.end(jpeg);
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('CDP 层：启动浏览器、注入拦截器、抓到 XHR 与 fetch 响应', { skip: SKIP, timeout: 90000 }, async () => {
  const { server, port } = await startServer();
  const session = await launch({
    url: `http://127.0.0.1:${port}/`,
    initScripts: [CAPTURE_SCRIPT],
    headless: true,
  });
  try {
    const cap = new Capture(session.client);
    assert.strictEqual(await cap.checkInstalled(), true, '拦截器未注入');

    // 文本响应
    const xhr = await cap.wait(/\/api\/xhr/, { timeoutMs: 10000 });
    assert.match(xhr.responseText, /hello/);
    assert.strictEqual(xhr.contentType.includes('json'), true);

    // 二进制响应
    const bin = await cap.take(/\/api\/bin/, { waitMs: 10000 });
    assert.ok(bin, '没抓到 /api/bin');
    assert.ok(bin.responseBytes && bin.responseBytes.length > 100, '二进制内容为空');
    assert.strictEqual(bin.responseBytes[0], 0xff);
    assert.strictEqual(bin.responseBytes[1], 0xd8);

    // 游标：已经取过的不会被重复取到
    assert.strictEqual(await cap.take(/\/api\/xhr/, { waitMs: 100 }), null);

    // reset 后又可重取（先重新发一次请求）
    await cap.reset();
    await session.client.evaluate("fetch('/api/xhr').then(r=>r.text())");
    const again = await cap.wait(/\/api\/xhr/, { timeoutMs: 5000 });
    assert.match(again.responseText, /world/);
  } finally {
    session.close();
    server.close();
  }
});

test('UI 层：真实点击与滚轮生效', { skip: SKIP, timeout: 90000 }, async () => {
  const { server, port } = await startServer();
  const session = await launch({ url: `http://127.0.0.1:${port}/`, initScripts: [CAPTURE_SCRIPT] });
  try {
    const ui = new Ui(session.client);

    const rect = await ui.waitFor('#btn', { timeoutMs: 10000 });
    assert.ok(rect, '按钮没出现');

    await ui.click('#btn');
    await sleep(200);
    const clicked = await session.client.evaluate('window.__clicked');
    assert.strictEqual(clicked, 1, 'CDP 点击没有触发页面事件');

    await ui.scroll(300);
    await sleep(200);
    const wheel = await session.client.evaluate('window.__wheel');
    assert.ok(wheel >= 1, '滚轮事件没有触发');

    assert.strictEqual(await ui.exists('#not-there'), false);
    assert.match(await ui.text('#btn'), /点我/);

    // dispatchMouseOn：不依赖 CDP 坐标的合成事件路径
    const r = await ui.dispatchMouseOn('#btn');
    assert.strictEqual(r.ok, true);
    await sleep(200);
    assert.strictEqual(await session.client.evaluate('window.__clicked'), 2);
  } finally {
    session.close();
    server.close();
  }
});
