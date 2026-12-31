'use strict';

/**
 * eFilm 网页查看器 2.0（/adicomview/）
 *
 * 采集方式：**api 直调**，不驱动界面。
 *
 * 这是重写后的版本。原先的实现靠"切序列 + 滚轮翻页 + 截获 XHR"，有两个无法克服的问题：
 * 1. 查看器会并发预取相邻序列，截获范围无法按序列隔离（数据会混）
 * 2. 同一张图会以多种分辨率被请求（缩略图 128px、显示尺寸、原始尺寸），
 *    去重后仍会同时存在，导致"页数对不上"
 *
 * 现在的做法基于三个实测事实：
 * 1. `getStudy` 一次返回该检查的**全部影像**，每条自带 `seriesNumber` 与 `filePath`
 * 2. 请求参数在**加密之前**可以被截获（包住 CryptoJS.AES.encrypt），里面就是 filePath
 * 3. 页面自带 `encryptAjaxParam` / `getAes` / `privateRSA`，可以在页面里构造合法请求
 *
 * 于是：枚举用 getStudy，取图用 getInfo + getJpeg，按 filePath 精确归属，
 * 想取多大分辨率就传多大的 rows/columns。既没有污染，也没有分辨率混杂。
 *
 * 隐私：`filePath` 里含有患者号与检查 UID，它只在页面上下文与内存中存在，
 * 不写入任何产出、不写入日志。
 */

const { AdapterError } = require('../../core/errors');

const SEL = {
  seriesItem: '.order-info-part',
  studyPanel: '.panelCanvas-study',
};

/** 分享链接失效时页面上常见的提示词 */
const EXPIRED_HINTS = ['分享链接不存在', '链接已失效', '链接已过期', '分享已过期', '分享已取消', '二维码已失效'];

/**
 * 在页面自身脚本之前注入：包住 CryptoJS.AES.encrypt 抓密文前的明文，
 * 并在 XHR.send 时把"最近一次明文"与该请求绑定。
 *
 * 为什么可行：`var CryptoJS = ...` 在全局赋值时会走我们预先定义的 setter。
 */
const TAP_SCRIPT = `(() => {
  if (window.__PACS_TAP) return;
  window.__PACS_TAP = { plain: [], req: [], templates: {}, urls: {} };
  const T = window.__PACS_TAP;

  let real;
  try {
    Object.defineProperty(window, 'CryptoJS', {
      configurable: true,
      get() { return real; },
      set(v) {
        real = v;
        try {
          const orig = v.AES.encrypt;
          v.AES.encrypt = function (msg) {
            try {
              let s = null;
              if (typeof msg === 'string') s = msg;
              else if (msg && msg.sigBytes !== undefined) s = v.enc.Utf8.stringify(msg);
              if (s) T.plain.push(String(s));
            } catch (e) {}
            return orig.apply(this, arguments);
          };
        } catch (e) {}
      }
    });
  } catch (e) {}

  const OX = XMLHttpRequest.prototype.open;
  const SX = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u) { this.__u = String(u); return OX.apply(this, arguments); };
  XMLHttpRequest.prototype.send = function (body) {
    try {
      const url = String(this.__u || '');
      const plain = T.plain[T.plain.length - 1] || null;
      T.req.push({ url, plain });
      for (const name of ['getStudy', 'getInfo', 'getJpeg', 'getInitParam']) {
        if (!T.urls[name] && url.indexOf(name) >= 0) T.urls[name] = url;
        if (!T.templates[name] && url.indexOf(name) >= 0 && plain) {
          try { T.templates[name] = JSON.parse(plain); } catch (e) {}
        }
      }
    } catch (e) {}
    return SX.apply(this, arguments);
  };
})();`;

/** 页面是否就绪：加密函数、私钥、IV、模板都齐了 */
function scriptReady() {
  return `(() => {
    const T = window.__PACS_TAP || {};
    const body = (document.body && document.body.innerText) || '';
    const expired = ${JSON.stringify(EXPIRED_HINTS)}.filter((h) => body.indexOf(h) >= 0);
    return {
      title: document.title,
      expired,
      hasCrypto: typeof encryptAjaxParam === 'function' && typeof getAes === 'function',
      hasKeys: typeof privateRSA !== 'undefined' && typeof iv === 'string',
      studyTemplate: !!T.templates && !!T.templates.getStudy,
      infoTemplate: !!T.templates && !!T.templates.getInfo,
      urls: (T && T.urls) || {},
      seriesThumbs: document.querySelectorAll('${SEL.seriesItem}').length,
    };
  })()`;
}

/**
 * 用截获到的 getStudy 明文模板重新加密并请求，拿回全部影像清单。
 * 只回传结构性字段，且 **不含 filePath 之外的标识**（filePath 只在页面内用）。
 */
function scriptFetchStudy() {
  return `(async () => {
    const T = window.__PACS_TAP || {};
    const url = T.urls.getStudy;
    const tpl = T.templates.getStudy;
    if (!url || !tpl) return { ok: false, reason: 'no-study-template' };

    const env = encryptAjaxParam(tpl);
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json;charset=UTF-8' },
      body: JSON.stringify(env),
    });
    if (!res.ok) return { ok: false, reason: 'http-' + res.status };
    const j = await res.json();
    if (!j || !j.encrypt) return { ok: false, reason: 'no-encrypt', status: j && j.status };

    const aes = getAes(j.encrypt.aesKey, privateRSA);
    const text = CryptoJS.AES.decrypt(
      CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(j.encrypt.encryptData)),
      CryptoJS.enc.Utf8.parse(aes),
      { iv: CryptoJS.enc.Utf8.parse(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }
    ).toString(CryptoJS.enc.Utf8);
    const data = JSON.parse(text);

    const series = (data.series || []).map((s, si) => ({
      index: si,
      seriesUid: s.uid || null,
      imageCount: (s.images || []).length,
      images: (s.images || []).map((im) => ({
        filePath: im.filePath,
        seriesNumber: im.seriesNumber != null ? String(im.seriesNumber) : null,
        instanceNumber: im.instanceNumber != null ? String(im.instanceNumber) : null,
        imageNumber: im.imageNumber != null ? String(im.imageNumber) : null,
        fileName: im.fileName || null,
      })),
    }));

    return {
      ok: true,
      studyUid: data.uid || null,
      seriesCount: data.seriesCount || series.length,
      imageCount: data.imageCount || 0,
      series,
    };
  })()`;
}

/**
 * 取一张图：先 getInfo 拿元数据（含原始 rows/columns），再用原始分辨率 getJpeg。
 * 模板来自截获的请求明文，只替换 filePath 与尺寸。
 *
 * @param {string} filePath
 */
function scriptFetchOne(filePath) {
  return `(async () => {
    const T = window.__PACS_TAP || {};
    const fp = ${JSON.stringify(filePath)};
    if (!T.urls.getInfo || !T.urls.getJpeg || !T.templates.getInfo || !T.templates.getJpeg) {
      return { ok: false, reason: 'no-templates' };
    }

    const post = async (url, body) => {
      const env = encryptAjaxParam(body);
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json;charset=UTF-8' },
        body: JSON.stringify(env),
      });
      if (!res.ok) throw new Error('http-' + res.status);
      return res;
    };

    const decryptJson = (j) => {
      const aes = getAes(j.encrypt.aesKey, privateRSA);
      return CryptoJS.AES.decrypt(
        CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(j.encrypt.encryptData)),
        CryptoJS.enc.Utf8.parse(aes),
        { iv: CryptoJS.enc.Utf8.parse(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }
      ).toString(CryptoJS.enc.Utf8);
    };

    // 1) 元数据
    const infoBody = Object.assign({}, T.templates.getInfo, { filePath: fp });
    const infoRes = await post(T.urls.getInfo, infoBody);
    const infoJson = await infoRes.json();
    if (!infoJson || !infoJson.encrypt) return { ok: false, reason: 'info-no-encrypt' };
    let meta;
    try { meta = JSON.parse(decryptJson(infoJson)); } catch (e) { return { ok: false, reason: 'info-decode' }; }

    // 2) 原始分辨率的影像
    const rows = Number(meta.rows) || null;
    const columns = Number(meta.columns) || null;

    // 两个接口要的 filePath 风格不同：
    //   getInfo  : image/CT/<日期>/<...>
    //   getJpeg  : D:/imgTempDir/FTP/ImageLibN/image/CT/<日期>/<...>
    // 前缀从截获的模板里推导，不写死（不同部署可能不同）。
    const jpegBody = Object.assign({}, T.templates.getJpeg, { filePath: (function () {
      var iPath = T.templates.getInfo && T.templates.getInfo.filePath;
      var jPath = T.templates.getJpeg && T.templates.getJpeg.filePath;
      if (!iPath || !jPath) return fp;
      var marker = String(iPath).split('/').slice(0, 2).join('/');
      if (!marker) return fp;
      var idx = String(jPath).indexOf(marker);
      if (idx <= 0) return fp;
      var prefix = String(jPath).slice(0, idx);
      if (fp.indexOf(prefix) === 0) return fp;
      return prefix + fp;
    })() });
    if (rows && columns) { jpegBody.rows = rows; jpegBody.columns = columns; }

    const jpegRes = await post(T.urls.getJpeg, jpegBody);
    const ct = jpegRes.headers.get('content-type') || '';
    const buf = new Uint8Array(await jpegRes.arrayBuffer());
    let bin = '';
    const CH = 0x8000;
    for (let i = 0; i < buf.length; i += CH) bin += String.fromCharCode.apply(null, buf.subarray(i, i + CH));

    return { ok: true, meta, b64: btoa(bin), contentType: ct, requestedRows: rows, requestedColumns: columns };
  })()`;
}

/**
 * 批量取图：页面内用 Promise.all 并发，减少 CDP 往返与串行等待。
 *
 * @param {string[]} filePaths
 * @param {{keepPhi?: boolean}} [opts]
 */
function scriptFetchBatch(filePaths) {
  return `(async () => {
    const T = window.__PACS_TAP || {};
    if (!T.urls.getInfo || !T.urls.getJpeg || !T.templates.getInfo || !T.templates.getJpeg) {
      return { ok: false, reason: 'no-templates' };
    }
    const paths = ${JSON.stringify(filePaths)};

    // 推导 getJpeg 需要的路径前缀。
    // 注意：不能假设两个模板来自同一张图——查看器的请求顺序不保证。
    // 做法是在 getJpeg 路径里定位 getInfo 路径的头部标记（如前两段 image/CT），
    // 其位置之前的部分就是需要的机器路径前缀。
    const jpegPath = (fp) => {
      const iPath = T.templates.getInfo && T.templates.getInfo.filePath;
      const jPath = T.templates.getJpeg && T.templates.getJpeg.filePath;
      if (!iPath || !jPath) return fp;
      const marker = String(iPath).split('/').slice(0, 2).join('/');
      if (!marker) return fp;
      const idx = String(jPath).indexOf(marker);
      if (idx <= 0) return fp;
      const prefix = String(jPath).slice(0, idx);
      if (fp.indexOf(prefix) === 0) return fp;
      return prefix + fp;
    };

    const post = async (url, body) => {
      const env = encryptAjaxParam(body);
      return fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json;charset=UTF-8' },
        body: JSON.stringify(env),
      });
    };

    const decryptJson = (j) => {
      const aes = getAes(j.encrypt.aesKey, privateRSA);
      return CryptoJS.AES.decrypt(
        CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(j.encrypt.encryptData)),
        CryptoJS.enc.Utf8.parse(aes),
        { iv: CryptoJS.enc.Utf8.parse(iv), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }
      ).toString(CryptoJS.enc.Utf8);
    };

    const b64 = (u8) => {
      let s = '';
      const CH = 0x8000;
      for (let i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      return btoa(s);
    };

    const one = async (fp) => {
      try {
        const infoRes = await post(T.urls.getInfo, Object.assign({}, T.templates.getInfo, { filePath: fp }));
        const infoJson = await infoRes.json();
        if (!infoJson || !infoJson.encrypt) return { ok: false, reason: 'info-no-encrypt' };
        let meta;
        try { meta = JSON.parse(decryptJson(infoJson)); } catch (e) { return { ok: false, reason: 'info-decode' }; }

        const rows = Number(meta.rows) || null;
        const columns = Number(meta.columns) || null;
        const withSize = (b) => { if (rows && columns) { b.rows = rows; b.columns = columns; } return b; };

        // 路径前缀是从截获模板推导出来的，个别情况下推导值不一定适用于每条记录
        // （实测偶发 HTTP 200 但响应体为空）。因此失败时回退到原始路径再试一次。
        const candidates = [jpegPath(fp), fp].filter((v, i, arr) => arr.indexOf(v) === i);
        let buf = null;
        let ct = '';
        for (const path of candidates) {
          const jpegRes = await post(T.urls.getJpeg, withSize(Object.assign({}, T.templates.getJpeg, { filePath: path })));
          ct = jpegRes.headers.get('content-type') || '';
          buf = new Uint8Array(await jpegRes.arrayBuffer());
          if (buf.length) break;
        }
        if (!buf || !buf.length) return { ok: false, reason: 'empty-body' };
        return { ok: true, meta, b64: b64(buf), contentType: ct, requestedRows: rows, requestedColumns: columns };
      } catch (e) {
        return { ok: false, reason: String(e && e.message ? e.message : e) };
      }
    };

    return await Promise.all(paths.map(one));
  })()`;
}

/* ------------------------------------------------------------------ */

/** 平台层信息 → 框架统一的 CanonicalMeta */
function toCanonicalMeta(raw, extra = {}) {
  const num = (v) => (v === null || v === undefined || v === '' ? undefined : Number(v));
  const split = (v) => {
    if (typeof v !== 'string' || !v.includes('|')) return v;
    const parts = v.split('|').map(Number);
    return parts.some(Number.isNaN) ? v : parts;
  };
  return {
    sopInstanceUid: raw.sopInstanceUid,
    sopClassUid: raw.sopClassUid,
    studyInstanceUid: raw.studyInstanceUid,
    seriesInstanceUid: raw.seriesInstanceUid || raw.seriesUid,
    frameOfReferenceUid: raw.frameOfReferenceUid,
    instanceNumber: num(raw.instanceNumber),
    imagePositionPatient: split(raw.imagePositionPatient),
    imageOrientationPatient: split(raw.imageOrientationPatient),
    pixelSpacing: split(raw.pixelSpacing),
    sliceThickness: num(raw.sliceThickness),
    rows: num(raw.rows),
    columns: num(raw.columns),
    windowCenter: num(raw.windowCenter),
    windowWidth: num(raw.windowWidth),
    rescaleSlope: num(raw.rescaleSlope),
    rescaleIntercept: num(raw.rescaleIntercept),
    modality: raw.modality && String(raw.modality).trim(),
    seriesNumber: raw.seriesNumber && String(raw.seriesNumber).trim(),
    seriesDescription: raw.seriesDescription && String(raw.seriesDescription).trim(),
    studyDate: raw.studyDate || raw.contentDate,
    studyTime: raw.studyTime,
    manufacturer: raw.manufacturer,
    patientName: raw.patientName,
    patientId: raw.patientId,
    patientBirthday: raw.patientBirthday,
    patientSex: raw.patientSex && String(raw.patientSex).trim(),
    ...extra,
  };
}

module.exports = {
  id: 'efilm-2.0',
  version: '0.2.0',
  contract: 1,

  capabilities: {
    auth: 'share-link',
    discover: 'api',
    acquire: 'api',
    crypto: 'wrapped-key',
    payload: 'jpeg',
    metaSource: 'separate-response',
    paging: 'none',
    needsHuman: false,
  },

  SEL,
  EXPIRED_HINTS,
  TAP_SCRIPT,
  toCanonicalMeta,
  seriesNumberOf,
  scripts: { scriptReady, scriptFetchStudy, scriptFetchOne, scriptFetchBatch },

  async probe(ctx) {
    const url = String((ctx && ctx.url) || '');
    const evidence = [];
    let score = 0;
    if (url.includes('/efilmApi/share/')) {
      score += 0.7;
      evidence.push('URL 含 /efilmApi/share/');
    }
    if (url.includes('/adicomview/')) {
      score += 0.2;
      evidence.push('URL 含 /adicomview/');
    }
    if (ctx && ctx.page) {
      const sig = await ctx.page.evaluate(scriptReady()).catch(() => null);
      if (sig && (sig.seriesThumbs > 0 || sig.studyTemplate)) {
        score += 0.1;
        evidence.push('页面出现查看器特征');
      }
    }
    return { score: Math.min(score, 1), evidence };
  },

  /**
   * open：安装明文截获器 → 重新导航（让拦截器先于页面脚本生效）→ 等模板就绪。
   */
  async open(ctx) {
    const { page, ui } = ctx;
    if (!page) throw new AdapterError('UNSUPPORTED', 'eFilm 适配器需要浏览器会话');

    const installed = await page.evaluate('typeof window.__PACS_TAP !== "undefined"').catch(() => false);
    if (!installed) {
      // 必须在页面自己的脚本之前注入，所以装完要重新导航一次
      await page.client.send('Page.addScriptToEvaluateOnNewDocument', { source: TAP_SCRIPT });
      const target = ctx.url || (await page.url());
      await page.navigate(target, { timeoutMs: 60000 });
      if (ui && typeof ui.sleep === 'function') await ui.sleep(8000);
    }

    // 等到加密函数与请求模板都就位
    const deadline = Date.now() + 45000;
    let sig = null;
    for (;;) {
      sig = await page.evaluate(scriptReady()).catch(() => null);
      if (sig && sig.expired && sig.expired.length) {
        throw new AdapterError('SESSION_EXPIRED', `页面提示「${sig.expired[0]}」`);
      }
      if (sig && sig.hasCrypto && sig.hasKeys && sig.studyTemplate && sig.infoTemplate) break;
      if (Date.now() > deadline) {
        throw new AdapterError(
          'SESSION_EXPIRED',
          '等待查看器就绪超时：没有截获到接口请求模板（getStudy/getInfo），分享链接可能已失效'
        );
      }
      if (ui && typeof ui.sleep === 'function') await ui.sleep(500);
    }

    return { kind: 'browser', page, ui, meta: { sig } };
  },

  async discover(session) {
    const r = await session.page.evaluate(scriptFetchStudy());
    if (!r || !r.ok) {
      throw new AdapterError('CAPTURE_EMPTY', `getStudy 失败：${(r && r.reason) || 'unknown'}`);
    }

    // 按序列号分组。
    // 注意：接口返回的 seriesNumber 字段实测为空，真正的序列号在 fileName 前缀里
    // （如 "0601_000008_..." → 序列 601，"0002_..." → 序列 2）。
    const groups = new Map();
    const all = [];
    for (const s of r.series) for (const im of s.images) all.push(im);
    for (const im of all) {
      const key = seriesNumberOf(im);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(im);
    }

    const series = [...groups.entries()].map(([num, images], i) => ({
      seriesUid: `se:${num}`,
      seriesNumber: num,
      description: `序列${num}`,
      imageCount: images.length,
      sortKey: Number(num),
      adapterRef: { seriesNumber: num, images },
    }));

    if (!series.length) throw new AdapterError('CAPTURE_EMPTY', 'getStudy 没有返回任何影像');
    return [{ studyUid: r.studyUid, series }];
  },

  async acquire(session, task) {
    const images = (task.adapterRef && task.adapterRef.images) || [];
    const idx = typeof task.index === 'number' ? task.index : 0;
    if (idx < 0 || idx >= images.length) return null; // 序列耗尽

    const batchSize = batchSizeOf();
    const cache = (session.meta.batchCache = session.meta.batchCache || new Map());
    // 缓存必须按序列隔离：不同序列的 index 会重复，混用会把 A 序列的影像写到 B 序列里。
    const key = (i) => `${task.seriesUid}:${i}`;

    if (!cache.has(key(idx))) {
      const start = idx - (idx % batchSize);
      const slice = images.slice(start, start + batchSize);
      let results;
      try {
        results = await session.page.evaluate(scriptFetchBatch(slice.map((x) => x.filePath)), {
          timeoutMs: 90000,
        });
      } catch (e) {
        // CDP 求值超时是常态（查看器自身也在并发拉图，连接池会被占满），
        // 必须转成可重试错误，否则一条序列会因为一次超时直接中断。
        throw new AdapterError('CAPTURE_TIMEOUT', `批量取图超时：${e.message}`, {
          batchStart: start,
          batchSize: slice.length,
        });
      }
      if (!results || !Array.isArray(results)) {
        throw new AdapterError('CAPTURE_EMPTY', '批量取图返回格式异常');
      }
      const failed = [];
      results.forEach((r, k) => {
        if (r && r.ok) cache.set(key(start + k), r);
        else failed.push(`#${k}: ${(r && r.reason) || 'unknown'}`);
      });
      if (failed.length && !cache.has(key(idx))) {
        throw new AdapterError('CAPTURE_EMPTY', `批量取图失败（${failed.slice(0, 3).join('; ')}）`);
      }
    }

    const r = cache.get(key(idx));
    if (!r) {
      throw new AdapterError('CAPTURE_EMPTY', `取图失败（第 ${idx + 1} 帧）`);
    }

    return {
      seriesUid: task.seriesUid,
      index: idx,
      bytes: Buffer.from(r.b64, 'base64'),
      mime: r.contentType || 'image/jpeg',
      // 序列号以 discover 的分组结果为准：实测 getInfo 返回的 seriesNumber
      // 会把多个序列都报成同一个值，不可信。
      meta: toCanonicalMeta(r.meta, {
        seriesNumber: task.seriesNumber || meta0(r.meta, 'seriesNumber'),
      }),
    };
  },

  async decode(frame) {
    // 图像已经是明文 JPEG；元数据在 acquire 里已解好
    return frame;
  },

  async close() {
    /* 会话由 core 关闭 */
  },
};

/** 从 fileName 前缀解析真实序列号，退而求其次用 seriesNumber 字段 */
function seriesNumberOf(im) {
  const fn = String(im.fileName || '');
  const m = /^(\d{2,6})_/.exec(fn);
  if (m) {
    const n = Number(m[1]);
    if (Number.isFinite(n)) return String(n);
  }
  const sn = im.seriesNumber;
  if (sn !== undefined && sn !== null && String(sn).trim() !== '') {
    const n = Number(sn);
    return Number.isFinite(n) ? String(n) : String(sn).trim();
  }
  return '0';
}

/** 批量大小：默认 4，可用环境变量覆盖（越大越快，越容易被风控） */
function batchSizeOf() {
  const n = Number(process.env.PACS_EXPORT_BATCH || 3);
  return Number.isFinite(n) && n >= 1 && n <= 16 ? Math.floor(n) : 3;
}

function meta0(raw, key) {
  const v = raw && raw[key];
  return v === null || v === undefined ? undefined : String(v).trim();
}
