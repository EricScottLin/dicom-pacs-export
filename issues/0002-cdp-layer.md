# 浏览器 CDP 层与 capture/ui 注入

**优先级**：P0 · ui-driven 适配器的前置
**编号**：#0002

`efilm-2.0` 声明了 `acquire: 'ui-driven'`，依赖 core 注入 `ctx.capture` 和 `ctx.ui`，
这两块还没写。

- `src/core/cdp.js`：启动浏览器、导航、求值、关闭
- `src/core/capture.js`：注入 XHR/fetch 拦截器，提供 reset/take/wait(pattern)
- `src/core/ui.js`：click/clickAt/scroll/scrollUntil/waitFor/text/evaluate
- 优先复用系统已装 Chromium；不引入 puppeteer/playwright 作为运行时依赖（加大可选依赖）

- [ ] 拦截器在导航前注入（`addInitScript` 等价能力）
- [ ] `wait(pattern, {timeout})` 超时抛 `CAPTURE_TIMEOUT`（可重试）
- [ ] `scrollUntil(fn)` 能正确判定"到底了"
- [ ] capture 缓冲有上限，避免长序列撑爆内存
