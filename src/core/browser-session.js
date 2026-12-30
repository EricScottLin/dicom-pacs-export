'use strict';

/**
 * 浏览器会话封装：把 cdp / capture / ui 组装成适配器需要的 openCtx。
 *
 * 关键顺序：**先注入拦截器再导航**。否则页面自己的脚本先跑，就截不到它的请求。
 */

const { launch } = require('./cdp');
const { Capture, CAPTURE_SCRIPT } = require('./capture');
const { Ui } = require('./ui');

/**
 * @param {object} opts
 * @param {string} opts.url 要打开的地址
 * @param {boolean} [opts.headless]
 * @param {string} [opts.executablePath]
 * @param {{width:number,height:number}} [opts.viewport]
 * @param {string[]} [opts.initScripts] 额外注入脚本
 * @param {number} [opts.timeoutMs]
 */
async function openBrowserSession(opts = {}) {
  const {
    url,
    headless = true,
    executablePath,
    viewport = { width: 1280, height: 900 },
    initScripts = [],
    timeoutMs = 45000,
  } = opts;

  const session = await launch({
    headless,
    executablePath,
    initScripts: [CAPTURE_SCRIPT, ...initScripts],
  });

  const capture = new Capture(session.client);
  const ui = new Ui(session.client, { viewport });

  try {
    await ui.setViewport(viewport.width, viewport.height).catch(() => {});
    await session.page.navigate(url, { timeoutMs });
    const installed = await capture.checkInstalled();
    if (!installed) {
      throw new Error('网络拦截器没有注入成功，无法截获页面响应');
    }
  } catch (e) {
    session.close();
    throw e;
  }

  return {
    url, // 原始地址：适配器重新导航时必须用它，而不是当前页面路由
    page: session.page,
    client: session.client,
    capture,
    ui,
    viewport,
    close: () => session.close(),
  };
}

module.exports = { openBrowserSession };
