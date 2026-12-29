'use strict';

/**
 * 网络响应截获。
 *
 * 用于 acquire: 'ui-driven' 的适配器：有些平台没有"取第 N 张"的接口，
 * 影像由查看器懒加载，只能操作页面再从网络响应里截获。
 *
 * 设计要点：
 * - 拦截脚本必须在导航前注入（由 cdp.launch 的 initScripts 负责）
 * - 字节留在页面里，Node 侧按需取单条，避免一次把几百帧全搬到内存
 * - 缓冲有上限，长序列不会撑爆页面内存
 */

const { sleep } = require('./cdp');

/** 注入到页面的拦截器（在页面自身脚本之前执行） */
const CAPTURE_SCRIPT = `(() => {
  if (window.__PACS_CAP) return;
  const S = window.__PACS_CAP = { buf: [], n: 0, max: 3000 };

  function b64(u8) {
    let s = '';
    const CH = 0x8000;
    for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }
  function push(rec) {
    S.buf.push(rec);
    while (S.buf.length > S.max) S.buf.shift();
  }
  function isText(ct) {
    return ct.indexOf('json') >= 0 || ct.indexOf('text') >= 0 || ct.indexOf('xml') >= 0;
  }

  // ---- XMLHttpRequest ----
  const OX = XMLHttpRequest.prototype.open;
  const SX = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) {
    try { this.__u = String(u); this.__m = String(m); } catch (e) {}
    return OX.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function (body) {
    const x = this;
    try {
      const reqBody = (typeof body === 'string') ? body : null;
      x.addEventListener('load', function () {
        try {
          const ct = (x.getResponseHeader && x.getResponseHeader('content-type')) || '';
          const rec = {
            i: S.n++, url: String(x.__u || ''), method: String(x.__m || 'GET'),
            status: x.status, contentType: ct, requestBody: reqBody, text: null, b64: null,
          };
          const rt = x.responseType;
          if (rt === '' || rt === 'text') {
            rec.text = String(x.responseText || '').slice(0, 500000);
            push(rec);
          } else if (rt === 'arraybuffer' && x.response) {
            rec.b64 = b64(new Uint8Array(x.response));
            push(rec);
          } else if (rt === 'blob' && x.response) {
            x.response.arrayBuffer().then(function (ab) {
              rec.b64 = b64(new Uint8Array(ab));
              push(rec);
            }).catch(function () {});
          } else if (rt === 'json' && x.response) {
            try { rec.text = JSON.stringify(x.response); } catch (e) {}
            push(rec);
          } else {
            push(rec);
          }
        } catch (e) {}
      });
    } catch (e) {}
    return SX.apply(this, arguments);
  };

  // ---- fetch ----
  const F = window.fetch;
  if (typeof F === 'function') {
    window.fetch = function (input, init) {
      const url = String(input && input.url ? input.url : input);
      const method = (init && init.method) || (input && input.method) || 'GET';
      const reqBody = (init && typeof init.body === 'string') ? init.body : null;
      return F.apply(this, arguments).then(function (resp) {
        try {
          const ct = (resp.headers && resp.headers.get('content-type')) || '';
          resp.clone().arrayBuffer().then(function (ab) {
            const u8 = new Uint8Array(ab);
            const rec = {
              i: S.n++, url: url, method: method, status: resp.status,
              contentType: ct, requestBody: reqBody, text: null, b64: b64(u8),
            };
            if (isText(ct)) {
              try { rec.text = new TextDecoder().decode(u8).slice(0, 500000); } catch (e) {}
            }
            push(rec);
          }).catch(function () {});
        } catch (e) {}
        return resp;
      });
    };
  }

  // ---- 供驱动侧调用 ----
  S.list = function () {
    return S.buf.map(function (r) {
      return {
        i: r.i, url: r.url, method: r.method, status: r.status, contentType: r.contentType,
        textLen: r.text ? r.text.length : 0, b64Len: r.b64 ? r.b64.length : 0,
      };
    });
  };
  S.get = function (i) {
    for (let k = 0; k < S.buf.length; k++) {
      const r = S.buf[k];
      if (r.i === i) {
        return {
          i: r.i, url: r.url, method: r.method, status: r.status, contentType: r.contentType,
          requestBody: r.requestBody, text: r.text, b64: r.b64,
        };
      }
    }
    return null;
  };
  S.clear = function () { S.buf.length = 0; };
})();`;

function matches(pattern, url) {
  if (!pattern) return true;
  if (pattern instanceof RegExp) return pattern.test(url);
  if (typeof pattern === 'function') return !!pattern(url);
  return String(url).includes(String(pattern));
}

function toRecord(raw) {
  if (!raw) return null;
  return {
    url: raw.url,
    method: raw.method,
    status: raw.status,
    contentType: raw.contentType,
    requestBody: raw.requestBody,
    responseText: raw.text || null,
    responseBytes: raw.b64 ? Buffer.from(raw.b64, 'base64') : null,
  };
}

class Capture {
  /**
   * @param {import('./cdp').CdpClient} client
   */
  constructor(client) {
    this.client = client;
    this.cursor = 0;
    this.installed = false;
  }

  /** 确认拦截器已注入页面（在导航前由 launch 注入，这里只做校验） */
  async checkInstalled() {
    const ok = await this.client.evaluate('typeof window.__PACS_CAP === "object" && !!window.__PACS_CAP.list');
    this.installed = !!ok;
    return this.installed;
  }

  /** 清空缓冲并归零游标。切换序列前调用 */
  async reset() {
    await this.client.evaluate('(window.__PACS_CAP && window.__PACS_CAP.clear && window.__PACS_CAP.clear(), true)');
    this.cursor = 0;
  }

  async list() {
    return (await this.client.evaluate('window.__PACS_CAP ? window.__PACS_CAP.list() : []')) || [];
  }

  async get(i) {
    return toRecord(await this.client.evaluate(`window.__PACS_CAP ? window.__PACS_CAP.get(${Number(i)}) : null`));
  }

  /**
   * 取走第一条匹配且未被消费的响应。
   * @param {RegExp|Function|string} pattern 匹配 URL
   * @param {{waitMs?: number}} [opts] 没命中时最多等多久（默认 500ms）
   */
  async take(pattern, opts = {}) {
    const { waitMs = 500 } = opts;
    const deadline = Date.now() + waitMs;
    for (;;) {
      const list = await this.list();
      const hit = list.find((r) => r.i >= this.cursor && matches(pattern, r.url));
      if (hit) {
        const rec = await this.get(hit.i);
        this.cursor = hit.i + 1;
        return rec;
      }
      if (Date.now() >= deadline) return null;
      await sleep(50);
    }
  }

  /** 等到匹配的响应出现；超时抛 CAPTURE_TIMEOUT */
  async wait(pattern, opts = {}) {
    const { timeoutMs = 15000 } = opts;
    const rec = await this.take(pattern, { waitMs: timeoutMs });
    if (!rec) {
      const { AdapterError } = require('./errors');
      throw new AdapterError('CAPTURE_TIMEOUT', `等待响应超时（${timeoutMs}ms）`, {
        pattern: String(pattern),
      });
    }
    return rec;
  }
}

module.exports = { Capture, CAPTURE_SCRIPT, matches };
