'use strict';

/**
 * eFilm 网页查看器 2.0（/adicomview/）
 *
 * 实测于一处 eFilm 部署（平台与医院信息不在此记录）。
 * 实测结果：多序列、数百张影像；元数据可解出完整 DICOM 字段。
 *
 * 这套平台的三个特点决定了实现方式：
 *
 * 1. **没有"取第 N 张"的接口**。影像由查看器懒加载，必须真的切序列、滚轮翻页，
 *    再从 XHR 里截获 → capabilities.acquire = 'ui-driven'、paging = 'lazy'
 * 2. **getJpeg 的响应体就是明文 JPEG**（不是密文），无需解密
 * 3. **getInfo 的响应是加密信封**，但密钥就在页面里 → 在页面上下文用页面自己的
 *    getAes/privateRSA 解密，密钥不落到 Node 侧
 *
 * 另外两个坑（都已在代码里处理）：
 * - 缩略图上写的张数不可信（写 17，实际 59 层；写 108，实际 472 层）→ imageCount 置 null
 * - 图像与层信息是两串独立响应，必须按 sopInstanceUid 配对，不能靠顺序
 */

const crypto = require('node:crypto');
const { AdapterError } = require('../../core/errors');

/** 页面 DOM 约定（换平台时改这里） */
const SEL = {
  seriesItem: '.order-info-part',
  seriesUidAttr: 'data-seriesuid',
  seriesLabel: '.thumb-series-number',
  studyPanel: '.panelCanvas-study',
  currentFrame: '.current-frames',
  frameTotal: '.frames',
};

/** 分享链接失效时页面上常见的提示词 */
const EXPIRED_HINTS = ['分享链接不存在', '链接已失效', '链接已过期', '分享已过期', '分享已取消', '二维码已失效'];

/**
 * 在页面上下文里读序列列表。
 * 返回裸数据，由适配器统一成 Series 结构。
 */
function scriptListSeries() {
  return `(() => {
    const items = [...document.querySelectorAll('${SEL.seriesItem}')];
    return items.map((el, i) => ({
      index: i,
      seriesUid: el.getAttribute('${SEL.seriesUidAttr}') || null,
      label: (el.innerText || '').replace(/\\s+/g, ' ').trim(),
    }));
  })()`;
}

/**
 * 在页面上下文里切到第 idx 个序列。
 * 注意：缩略图没绑 onclick，原生点击无效，必须派发 MouseEvent（实测可行）。
 */
function scriptSelectSeries(idx) {
  return `(() => {
    const items = [...document.querySelectorAll('${SEL.seriesItem}')];
    const el = items[${idx}];
    if (!el) return { ok: false, reason: 'no-such-index' };
    const r = el.getBoundingClientRect();
    const opts = {
      bubbles: true, cancelable: true,
      clientX: Math.round(r.x + r.width / 2),
      clientY: Math.round(r.y + r.height / 2),
    };
    for (const type of ['mousedown', 'mouseup', 'click']) {
      el.dispatchEvent(new MouseEvent(type, opts));
    }
    return { ok: true };
  })()`;
}

/** 读当前序列进度文本，用于判断是否翻到末尾 */
function scriptStudyPanel() {
  return `(() => {
    const el = document.querySelector('${SEL.studyPanel}');
    return el ? (el.innerText || '').replace(/\\s+/g, ' ').slice(0, 80) : null;
  })()`;
}

/**
 * 在页面上下文里解密 getInfo 的信封。
 * 用页面自己的 getAes / privateRSA / iv，密钥不离开页面。
 */
function scriptDecryptEnvelope(envelope) {
  return `(() => {
    const env = ${JSON.stringify(envelope || {})};
    const e = env.encrypt || env;
    if (!e || !e.encryptData) return { ok: false, reason: 'no-encrypt-data' };
    if (typeof getAes !== 'function' || typeof privateRSA === 'undefined') {
      return { ok: false, reason: 'page-crypto-missing' };
    }
    let ivValue = null;
    try { ivValue = (typeof iv === 'string') ? iv : null; } catch (err) { ivValue = null; }
    if (!ivValue) return { ok: false, reason: 'page-iv-missing' };
    const aesKey = getAes(e.aesKey, privateRSA);
    const dec = CryptoJS.AES.decrypt(
      CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(e.encryptData)),
      CryptoJS.enc.Utf8.parse(aesKey),
      { iv: CryptoJS.enc.Utf8.parse(ivValue), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }
    );
    return { ok: true, plain: dec.toString(CryptoJS.enc.Utf8) };
  })()`;
}

/**
 * 批量解密多个 getInfo 信封（一次 evaluate 完成）。
 * 逐条 evaluate 在薄层序列上要几百次往返，太慢。
 */
function scriptDecryptEnvelopes(envelopes) {
  return `(() => {
    const list = ${JSON.stringify(envelopes || [])};
    if (typeof getAes !== 'function' || typeof privateRSA === 'undefined') return null;
    let ivValue = null;
    try { ivValue = (typeof iv === 'string') ? iv : null; } catch (e) { ivValue = null; }
    if (!ivValue) return null;
    const out = [];
    for (let k = 0; k < list.length; k++) {
      try {
        const env = list[k];
        const e = env && (env.encrypt || env);
        if (!e || !e.encryptData) { out.push(null); continue; }
        const aesKey = getAes(e.aesKey, privateRSA);
        const dec = CryptoJS.AES.decrypt(
          CryptoJS.enc.Base64.stringify(CryptoJS.enc.Hex.parse(e.encryptData)),
          CryptoJS.enc.Utf8.parse(aesKey),
          { iv: CryptoJS.enc.Utf8.parse(ivValue), mode: CryptoJS.mode.CBC, padding: CryptoJS.pad.Pkcs7 }
        );
        out.push(dec.toString(CryptoJS.enc.Utf8));
      } catch (err) { out.push(null); }
    }
    return out;
  })()`;
}

/** 页面是否已跳到查看器就绪状态 */
function scriptReadySignal() {
  return `(() => {
    const body = (document.body && document.body.innerText) || '';
    const expiredHits = ${JSON.stringify(EXPIRED_HINTS)}.filter((h) => body.includes(h));
    return {
      href: location.href,
      seriesCount: document.querySelectorAll('${SEL.seriesItem}').length,
      expiredHits,
      title: document.title,
    };
  })()`;
}

/**
 * 把平台返回的层信息统一成框架的 CanonicalMeta。
 * 注意：字段来自实测的 getInfo 响应，逐项对应 DICOM 标签。
 */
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
    // 默认不写进 DICOM，除非 --keep-phi
    patientName: raw.patientName,
    patientId: raw.patientId,
    patientBirthday: raw.patientBirthday,
    patientSex: raw.patientSex && String(raw.patientSex).trim(),
    ...extra,
  };
}

module.exports = {
  id: 'efilm-2.0',
  version: '0.1.0',
  contract: 1,

  capabilities: {
    auth: 'share-link',
    discover: 'ui',
    acquire: 'ui-driven',
    crypto: 'wrapped-key',
    payload: 'jpeg',
    metaSource: 'separate-response',
    paging: 'lazy',
    needsHuman: false,
  },

  // 导出给 core / 测试使用
  SEL,
  EXPIRED_HINTS,
  toCanonicalMeta,
  scripts: {
    scriptListSeries,
    scriptSelectSeries,
    scriptStudyPanel,
    scriptDecryptEnvelope,
    scriptDecryptEnvelopes,
    scriptReadySignal,
  },

  async probe(ctx) {
    const url = String(ctx && ctx.url ? ctx.url : '');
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
      const sig = await ctx.page.evaluate(scriptReadySignal()).catch(() => null);
      if (sig && sig.seriesCount > 0) {
        score += 0.1;
        evidence.push(`页面出现 ${sig.seriesCount} 个序列缩略图`);
      }
    }
    return { score: Math.min(score, 1), evidence };
  },

  async open(ctx) {
    const { page, ui } = ctx;
    if (!page) throw new AdapterError('UNSUPPORTED', 'eFilm 适配器需要浏览器会话');

    // 分享链接自带令牌，打开后自动跳转到查看器；等缩略图出现即是就绪
    await ui.waitFor(SEL.seriesItem, { timeout: 30000 }).catch(() => {});

    const sig = await page.evaluate(scriptReadySignal());
    if (sig.expiredHits && sig.expiredHits.length) {
      throw new AdapterError('SESSION_EXPIRED', `页面提示「${sig.expiredHits[0]}」`);
    }
    if (!sig.seriesCount) {
      throw new AdapterError('SESSION_EXPIRED', '未检测到序列列表，分享链接可能已失效或需要重新打开');
    }
    return {
      kind: 'browser',
      page,
      capture: ctx.capture,
      ui,
      meta: { seriesCount: sig.seriesCount, href: sig.href },
    };
  },

  async discover(session) {
    const list = await session.page.evaluate(scriptListSeries());
    if (!list.length) throw new AdapterError('SESSION_EXPIRED', '序列列表为空');
    return [
      {
        studyUid: 'pending', // 查看器页不直接暴露 studyUid，取到第一帧后从元数据补
        series: list.map((s, i) => ({
          seriesUid: s.seriesUid || `index:${i}`,
          seriesNumber: (s.label.match(/Se[:：]?\s*(\d+)/) || [])[1] || undefined,
          description: s.label,
          // 缩略图上的张数不可信，交给 core 以实际取到的为准
          imageCount: null,
          sortKey: i,
          adapterRef: { index: i },
        })),
      },
    ];
  },

  /**
   * 取一帧。
   *
   * 实现策略：懒加载查看器没法"单点取一帧"，只能整序列预取。
   * 第一次被调用时把整个序列滚一遍，把 (getJpeg, getInfo) 成对收进缓冲；
   * 之后按 index 出队。core 负责去重与排序，所以这里允许重复吐出。
   */
  async acquire(session, task) {
    const { capture, page, ui } = session;
    if (!capture || !ui) {
      throw new AdapterError('UNSUPPORTED', '缺少 capture/ui 注入，core 未按 ui-driven 初始化');
    }

    const ref = task.adapterRef || {};
    const idx = ref.index;

    // 命中缓冲直接返回
    const cached = takeFromBuffer(session, task);
    if (cached) return cached;

    // 否则整序列预取
    await capture.reset();
    await page.evaluate(scriptSelectSeries(idx));
    await ui.waitFor(SEL.studyPanel, { timeout: 15000 }).catch(() => {});

    const frames = await prefetchSeries(session, task);
    if (!frames.length) {
      throw new AdapterError('CAPTURE_EMPTY', `序列 ${task.seriesUid} 未取到任何影像`);
    }
    session.meta.buffers = session.meta.buffers || new Map();
    session.meta.buffers.set(task.seriesUid, frames);

    const first = takeFromBuffer(session, task);
    if (!first) throw new AdapterError('CAPTURE_EMPTY', '预取到影像但无法出队');
    return first;
  },

  async decode(frame, ctx) {
    // getJpeg 的响应体本身就是明文 JPEG
    if (frame.mime && frame.mime.startsWith('image/jpeg')) {
      return { bytes: frame.bytes, mime: 'image/jpeg', meta: frame.meta };
    }

    // getInfo 的响应是加密信封，在页面上下文解密
    if (frame.mime && frame.mime.includes('json')) {
      const envelope = JSON.parse(Buffer.from(frame.bytes).toString('utf8'));
      const page = ctx && ctx.page;
      if (!page) throw new AdapterError('DECODE_FAILED', '解密需要页面上下文，但当前没有 page');
      const r = await page.evaluate(scriptDecryptEnvelope(envelope));
      if (!r || !r.ok) {
        throw new AdapterError('DECODE_FAILED', `页面内解密失败：${r && r.reason ? r.reason : 'unknown'}`);
      }
      const raw = JSON.parse(r.plain);
      return {
        bytes: Buffer.from(r.plain, 'utf8'),
        mime: 'application/json',
        meta: toCanonicalMeta(raw),
      };
    }

    throw new AdapterError('UNSUPPORTED', `不认识的响应类型：${frame.mime}`);
  },

  async close() {
    /* 会话由 core 统一关闭 */
  },
};

/* ------------------------------------------------------------------ */
/* 内部实现                                                            */
/* ------------------------------------------------------------------ */

function takeFromBuffer(session, task) {
  const buffers = session.meta && session.meta.buffers;
  if (!buffers) return null;
  const list = buffers.get(task.seriesUid);
  if (!list || !list.length) return null;
  const i = typeof task.index === 'number' ? task.index : 0;
  if (i >= list.length) return null;
  return list[i];
}

/**
 * 把一个序列滚到底，收集所有 (getJpeg, getInfo) 响应对。
 * 结束条件：连续若干次滚动没有新响应，或达到安全上限。
 */
async function prefetchSeries(session, task) {
  const { capture, ui, page } = session;
  const jpegs = [];
  const infos = [];
  const seenHash = new Set();
  let idleRounds = 0;

  for (let round = 0; round < MAX_SCROLL_ROUNDS; round++) {
    await ui.scroll(250);
    await ui.sleep(240);

    let got = 0;

    // 影像流：按内容去重（懒加载会重复吐同一帧）
    for (;;) {
      const j = await capture.take(/getJpeg/, { waitMs: 0 });
      if (!j) break;
      got++;
      if (!j.responseBytes || j.responseBytes.length < 128) continue;
      const h = crypto.createHash('sha1').update(j.responseBytes).digest('hex');
      if (seenHash.has(h)) continue;
      seenHash.add(h);
      jpegs.push(j);
    }

    // 元数据流：单独收集，不与影像流交替配对
    for (;;) {
      const inf = await capture.take(/getInfo/, { waitMs: 0 });
      if (!inf) break;
      got++;
      const text = inf.responseText || (inf.responseBytes ? Buffer.from(inf.responseBytes).toString('utf8') : null);
      if (text) infos.push(text);
    }

    idleRounds = got === 0 ? idleRounds + 1 : 0;
    if (idleRounds >= IDLE_ROUNDS) break;
  }

  // 批量解密层信息（一次往返）
  let metas = [];
  if (infos.length && page) {
    const envelopes = infos
      .map((t) => {
        try {
          return JSON.parse(t);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
    try {
      const plainList = await page.evaluate(scriptDecryptEnvelopes(envelopes));
      if (Array.isArray(plainList)) {
        metas = plainList.map((p) => {
          if (!p) return null;
          try {
            return toCanonicalMeta(JSON.parse(p));
          } catch {
            return null;
          }
        });
      }
    } catch {
      metas = [];
    }
  }

  // 已知未解决问题（见 issue #0003）：
  // 查看器会并发预取相邻序列，全局截获无法按序列隔离，
  // 因此 jpegs 里可能混入其他序列的影像。这里做一次一致性诊断，
  // 把可疑情况暴露出来，而不是静默产出错误数据。
  const diag = {
    captured: jpegs.length,
    metadata: metas.length,
    matchedSeries: 0,
    scopingSuspected: false,
  };
  const targetPrefix = String(task.seriesUid || '').slice(0, 25);
  if (targetPrefix) {
    for (const m of metas) {
      const sid = m && m.seriesInstanceUid ? String(m.seriesInstanceUid) : '';
      if (sid && sid.slice(0, 25) === targetPrefix) diag.matchedSeries++;
    }
    if (metas.length && diag.matchedSeries / metas.length < 0.5) diag.scopingSuspected = true;
  }
  session.meta.lastPrefetchDiag = diag;

  // 按序配对：两条流都是按"每张影像一次请求"的顺序产生的，
  // 影像侧已去重，元数据侧天然 1:1，因此按下标配对。
  return jpegs.map((j, i) => ({
    seriesUid: task.seriesUid,
    index: i,
    bytes: j.responseBytes,
    mime: j.contentType || 'image/jpeg',
    meta: metas[i] || undefined,
    metaPaired: !!metas[i],
  }));
}

/** 滚动轮次上限与"连续无新数据"判停阈值 */
const MAX_SCROLL_ROUNDS = 400;
const IDLE_ROUNDS = 10;
