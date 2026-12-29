'use strict';

/**
 * 通用页面操作。适配器优先用这些方法；确实不通用时再用 evaluate 写平台专属逻辑，
 * 但必须留在适配器目录内。
 *
 * 为什么点击/滚动要走 CDP 的 Input 域而不是 element.click()：
 * 很多查看器把事件绑在 canvas 上，并依赖真实坐标与事件序列（mousedown→mouseup→click）。
 * 用 JS 合成事件经常无效——eFilm 就是典型：缩略图没有 onclick，必须派发 MouseEvent。
 */

const { sleep } = require('./cdp');
const { AdapterError } = require('./errors');

/** 把参数序列化成可嵌入表达式里的 JSON */
function jsonArg(v) {
  return JSON.stringify(v === undefined ? null : v);
}

class Ui {
  /**
   * @param {import('./cdp').CdpClient} client
   * @param {{viewport?: {width:number,height:number}}} [opts]
   */
  constructor(client, opts = {}) {
    this.client = client;
    this.viewport = opts.viewport || { width: 1280, height: 900 };
  }

  sleep(ms) {
    return sleep(ms);
  }

  /**
   * 在页面上下文求值。传函数源码 + 参数，比拼接字符串安全。
   * @param {Function|string} fn
   * @param {...any} args
   */
  async evaluate(fn, ...args) {
    const src = typeof fn === 'function' ? fn.toString() : String(fn);
    const argList = args.map(jsonArg).join(', ');
    const expr = `(${src})(${argList})`;
    return this.client.evaluate(expr);
  }

  /** 元素中心坐标；元素不存在返回 null */
  async rectOf(selector) {
    return this.evaluate(
      (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) return null;
        return { x: r.x, y: r.y, w: r.width, h: r.height };
      },
      selector
    );
  }

  async text(selector) {
    return this.evaluate((sel) => {
      const el = document.querySelector(sel);
      return el ? (el.innerText || '').trim() : null;
    }, selector);
  }

  async exists(selector) {
    return !!(await this.evaluate((sel) => !!document.querySelector(sel), selector));
  }

  /** 轮询等待元素出现（有尺寸） */
  async waitFor(selector, opts = {}) {
    const { timeoutMs = 15000, intervalMs = 150 } = opts;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const r = await this.rectOf(selector).catch(() => null);
      if (r) return r;
      if (Date.now() >= deadline) return null;
      await sleep(intervalMs);
    }
  }

  /** 在坐标处派发真实鼠标点击 */
  async clickAt(x, y) {
    const base = { x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 };
    await this.client.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...base });
    await this.client.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...base });
    await this.client.send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...base });
  }

  /** 点击元素中心；元素不存在抛错而不是静默失败 */
  async click(selector) {
    const r = await this.rectOf(selector);
    if (!r) throw new AdapterError('UNSUPPORTED', `找不到可点击元素：${selector}`);
    await this.clickAt(r.x + r.w / 2, r.y + r.h / 2);
  }

  /**
   * 派发鼠标事件到元素（不依赖 CDP 坐标）。
   * 用于那些没绑 onclick、只监听 MouseEvent 的查看器。
   */
  async dispatchMouseOn(selector, types = ['mousedown', 'mouseup', 'click']) {
    return this.evaluate(
      (sel, typeList) => {
        const el = document.querySelector(sel);
        if (!el) return { ok: false, reason: 'no-element' };
        const r = el.getBoundingClientRect();
        const opts = {
          bubbles: true,
          cancelable: true,
          clientX: Math.round(r.x + r.width / 2),
          clientY: Math.round(r.y + r.height / 2),
        };
        for (const t of typeList) el.dispatchEvent(new MouseEvent(t, opts));
        return { ok: true };
      },
      selector,
      types
    );
  }

  /**
   * 在页面中心滚轮滚动。
   * @param {number} delta 正数向下
   * @param {{x?:number,y?:number}} [opts]
   */
  async scroll(delta, opts = {}) {
    const x = opts.x !== undefined ? opts.x : Math.round(this.viewport.width / 2);
    const y = opts.y !== undefined ? opts.y : Math.round(this.viewport.height * 0.4);
    await this.client.send('Input.dispatchMouseEvent', {
      type: 'mouseWheel',
      x,
      y,
      deltaX: 0,
      deltaY: delta,
    });
  }

  /**
   * 反复滚动直到条件满足或判定到底。
   * @param {() => Promise<boolean>} isDone
   * @param {{maxRounds?:number, idleRounds?:number, beforeRound?:() => Promise<void>}} [opts]
   */
  async scrollUntil(isDone, opts = {}) {
    const { maxRounds = 400, idleRounds = 8 } = opts;
    let idle = 0;
    let last = null;
    for (let i = 0; i < maxRounds; i++) {
      if (opts.beforeRound) await opts.beforeRound();
      await this.scroll(250);
      await sleep(220);
      const state = await isDone().catch(() => null);
      if (state === true) return { rounds: i + 1, reason: 'done' };
      const sig = JSON.stringify(state);
      idle = sig === last ? idle + 1 : 0;
      last = sig;
      if (idle >= idleRounds) return { rounds: i + 1, reason: 'idle' };
    }
    return { rounds: maxRounds, reason: 'max-rounds' };
  }

  /** 设置视口尺寸（影响布局与懒加载行为） */
  async setViewport(width, height) {
    this.viewport = { width, height };
    await this.client.send('Emulation.setDeviceMetricsOverride', {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: false,
    });
  }
}

module.exports = { Ui };
