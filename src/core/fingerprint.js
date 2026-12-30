'use strict';

/**
 * 平台指纹报告：把"这个网站怎么取数"抽象成**纯结构**，用于提交 issue、选适配器。
 *
 * 核心约束：**任何原始值都不出现在输出里**。
 * 只保留字段名、类型与长度分类，例如 `aesKey: "string:base64:44"`。
 * 输出前还会用 core/privacy.js 自检一遍，命中即拒绝输出。
 */

const { assertClean } = require('./privacy');

const FINGERPRINT_VERSION = 1;

/** 用来探测页面能力的全局变量名（都是通用技术栈名，不含业务信息） */
const PROBE_GLOBALS = [
  'CryptoJS',
  'JSEncrypt',
  'publicRSA',
  'privateRSA',
  'privateAES',
  'SM4Util',
  'staticKey',
  'Vue',
  'React',
  'jQuery',
  '$',
  'generateEncryptData',
  'encryptAjaxParam',
  'decryptAjaxResult',
  'axios',
];

/** 可能出现在请求/响应里的加密信封字段 */
const ENVELOPE_FIELDS = ['sign', 'signType', 'aesKey', 'nonceStr', 'timestamp', 'encryptType', 'encryptData'];

/**
 * 把字符串归类成"类型 + 长度"，绝不返回值本身。
 * @param {string} s
 */
function classifyString(s) {
  const str = String(s);
  const len = str.length;
  if (len === 0) return 'string:empty';
  if (/^1\.2\.(840|826)\.\d[\d.]*$/.test(str)) return 'string:uid';
  if (/^\d{4}-\d{2}-\d{2}([ T].*)?$/.test(str)) return 'string:date';
  if (/^\d{10,13}$/.test(str)) return 'string:timestamp';
  if (/^[0-9A-F]+$/.test(str) && len >= 16) return `string:hex:${len}`;
  if (/^[a-z0-9]+$/i.test(str) && len >= 24) return `string:alnum:${len}`;
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(str) && len >= 16) return `string:base64:${len}`;
  if (len <= 24) return 'string:short';
  return `string:mixed:${len}`;
}

/**
 * 把任意 JSON 值变成结构描述。深度上限防止巨大响应把报告撑爆。
 * @param {any} v
 * @param {number} [depth]
 */
function shapeOf(v, depth = 0) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';

  if (Array.isArray(v)) {
    if (!v.length) return 'array:empty';
    if (depth >= 2) return `array:${v.length}`;
    return { type: 'array', length: v.length, item: shapeOf(v[0], depth + 1) };
  }

  const t = typeof v;
  if (t === 'string') return classifyString(v);
  if (t === 'number') {
    if (Number.isInteger(v)) return v > 1e12 ? 'number:timestamp-ms' : 'number:int';
    return 'number:float';
  }
  if (t === 'boolean') return 'boolean';
  if (t === 'object') {
    if (depth >= 3) return 'object';
    const out = {};
    const keys = Object.keys(v).slice(0, 30);
    for (const k of keys) out[k] = shapeOf(v[k], depth + 1);
    return out;
  }
  return t;
}

/** 尝试把文本解析成 JSON，再转结构；解析失败就只给字节分类 */
function shapeOfPayload(text, bytes) {
  if (typeof text === 'string' && text) {
    try {
      return shapeOf(JSON.parse(text));
    } catch {
      return classifyString(text);
    }
  }
  if (bytes && bytes.length) return { binary: `${bytes.length}bytes` };
  return 'empty';
}

/** URL → 只保留路径与查询参数名 */
function pathShape(rawUrl) {
  let u;
  try {
    u = new URL(rawUrl, 'http://placeholder.invalid');
  } catch {
    return { path: '(unparsable)', queryKeys: [] };
  }
  return {
    path: u.pathname.replace(/\/[0-9A-Za-z_-]{16,}/g, '/<id>'),
    queryKeys: [...u.searchParams.keys()],
  };
}

/** 主机名打码：保留 TLD 与第一段，其余用 *** 代替 */
function maskHost(host) {
  if (!host) return null;
  const parts = String(host).split('.');
  if (parts.length < 3) return `***.${parts.slice(-1)[0]}`;
  return `${parts[0]}.***.${parts.slice(-1)[0]}`;
}

/** 从结构里找加密信封特征 */
function detectCrypto(globals, endpointShapes) {
  const hasEnvelope =
    endpointShapes.some((s) => ENVELOPE_FIELDS.filter((f) => JSON.stringify(s || {}).includes(f)).length >= 3) ||
    false;
  const hasSm4 = globals.includes('SM4Util');
  const hasJsEncrypt = globals.includes('JSEncrypt') || globals.includes('publicRSA');

  let scheme = 'none';
  if (hasEnvelope && hasJsEncrypt) scheme = 'wrapped-key';
  else if (hasSm4) scheme = 'page-fn';
  else if (hasEnvelope) scheme = 'envelope-unknown';

  const joined = JSON.stringify(endpointShapes);
  return {
    scheme,
    signature: joined.includes('HmacSHA256') || joined.includes('signType') ? 'sign+signType 字段' : '未观察到',
    cipher: hasEnvelope ? '响应体带 encryptData（疑似 AES/SM4-CBC）' : '未观察到',
    ivSource: hasEnvelope ? '未判定（需看前端实现）' : '不适用',
    globals: PROBE_GLOBALS.filter((g) => globals.includes(g)),
  };
}

/** 根据观察结果给出能力建议（明确标注是自动推断） */
function suggestCapabilities({ globals, endpoints, hasLoginForm, payloadHint, responseHasDicomFields }) {
  const hasListEndpoint = endpoints.some((e) => /(series|studies|study|list|info)/i.test(e.path) && e.method === 'POST');
  const hasImageEndpoint = endpoints.some(
    (e) => /image|jpeg|jpg|dicom|wado|frame/i.test(e.path) || /^image\//.test(e.contentType || '')
  );

  return {
    auth: hasLoginForm ? 'login-form' : 'share-link',
    discover: hasListEndpoint ? 'api' : 'ui',
    acquire: hasImageEndpoint ? 'api' : 'ui-driven',
    crypto: detectCrypto(globals, endpoints.map((e) => e.responseShape)).scheme,
    payload: payloadHint,
    metaSource: responseHasDicomFields ? 'dicom-tag' : 'separate-response',
    paging: hasImageEndpoint ? 'offset' : 'lazy',
    needsHuman: hasLoginForm,
    _note: '自动推断，必须人工核对后再写进适配器',
  };
}

/**
 * 采集指纹。
 *
 * @param {object} args
 * @param {string} args.url 分享链接
 * @param {object} args.page 适配器面向的 page 接口
 * @param {object} args.capture Capture 实例
 * @param {number} [args.maxSamples] 最多采样多少个不同端点
 */
async function captureFingerprint({ url, page, capture, maxSamples = 25 }) {
  const requests = (await capture.list()) || [];

  // 按"方法 + 路径"聚合
  const groups = new Map();
  for (const r of requests) {
    const { path, queryKeys } = pathShape(r.url);
    const key = `${r.method} ${path}`;
    if (!groups.has(key)) {
      groups.set(key, {
        method: r.method,
        path,
        queryKeys,
        count: 0,
        contentTypes: new Set(),
        samples: [],
      });
    }
    const g = groups.get(key);
    g.count++;
    if (r.contentType) g.contentTypes.add(String(r.contentType).split(';')[0]);
    if (g.samples.length < 2) g.samples.push(r.i);
  }

  const endpoints = [];
  for (const g of [...groups.values()].slice(0, maxSamples)) {
    let requestShape = null;
    let responseShape = null;
    let contentType = [...g.contentTypes][0] || null;

    for (const i of g.samples) {
      const rec = await capture.get(i);
      if (!rec) continue;
      if (!requestShape && rec.requestBody) {
        try {
          requestShape = shapeOf(JSON.parse(rec.requestBody));
        } catch {
          requestShape = classifyString(rec.requestBody);
        }
      }
      if (!responseShape) {
        responseShape = shapeOfPayload(rec.responseText, rec.responseBytes);
      }
    }

    endpoints.push({
      path: g.path,
      method: g.method,
      count: g.count,
      queryKeys: g.queryKeys,
      contentType,
      requestShape,
      responseShape,
    });
  }

  const pageInfo = await page
    .evaluate(
      `(() => {
        const globals = ${JSON.stringify(PROBE_GLOBALS)}.filter((g) => { try { return typeof window[g] !== 'undefined'; } catch (e) { return false; } });
        const cookieNames = (document.cookie || '').split(';').map((c) => c.split('=')[0].trim()).filter(Boolean);
        const lsKeys = (() => { try { return Object.keys(localStorage); } catch (e) { return []; } })();
        const ssKeys = (() => { try { return Object.keys(sessionStorage); } catch (e) { return []; } })();
        const hasLoginForm = !!document.querySelector('input[type=password]');
        return {
          title: document.title,
          globals, cookieNames, lsKeys, ssKeys, hasLoginForm,
          canvasCount: document.querySelectorAll('canvas').length,
          imgCount: document.querySelectorAll('img').length,
          iframeCount: document.querySelectorAll('iframe').length,
          hasAppRoot: !!(document.querySelector('#app') || document.querySelector('#root')),
          href: location.href,
        };
      })()`
    )
    .catch(() => ({}));

  const joinedShapes = JSON.stringify(endpoints.map((e) => e.responseShape));
  const responseHasDicomFields = /sopInstanceUid|seriesInstanceUid|pixelSpacing/i.test(joinedShapes);

  let payloadHint = 'mixed';
  const cts = endpoints.map((e) => e.contentType || '').join(' ');
  if (/dicom/i.test(cts)) payloadHint = 'dicom';
  else if (/jpeg|jpg/i.test(cts)) payloadHint = 'jpeg';
  else if (/png/i.test(cts)) payloadHint = 'png';
  else if (/pdf/i.test(cts)) payloadHint = 'pdf';

  const u = new URL(url);
  const crypto = detectCrypto(pageInfo.globals || [], endpoints.map((e) => e.responseShape));

  const fp = {
    fingerprintVersion: FINGERPRINT_VERSION,
    generatedAt: new Date().toISOString(),
    generator: 'dicom-pacs-export/fingerprint',
    url: {
      scheme: u.protocol.replace(':', ''),
      hostHint: maskHost(u.hostname),
      pathPattern: u.pathname,
      queryKeys: [...u.searchParams.keys()],
    },
    transport: {
      kind: 'xhr',
      requestCount: requests.length,
      contentTypes: [...new Set(endpoints.map((e) => e.contentType).filter(Boolean))],
    },
    endpoints,
    page: {
      title: pageInfo.title || null,
      globals: pageInfo.globals || [],
      runtime: {
        canvasCount: pageInfo.canvasCount || 0,
        imgCount: pageInfo.imgCount || 0,
        iframeCount: pageInfo.iframeCount || 0,
        hasAppRoot: !!pageInfo.hasAppRoot,
      },
      hasLoginForm: !!pageInfo.hasLoginForm,
    },
    storage: {
      cookieNames: pageInfo.cookieNames || [],
      localStorageKeys: pageInfo.lsKeys || [],
      sessionStorageKeys: pageInfo.ssKeys || [],
    },
    crypto,
    verdict: {
      suggestedCapabilities: suggestCapabilities({
        globals: pageInfo.globals || [],
        endpoints,
        hasLoginForm: !!pageInfo.hasLoginForm,
        payloadHint,
        responseHasDicomFields,
      }),
      expired: false,
      notes: buildNotes({ pageInfo, payloadHint, responseHasDicomFields }),
    },
  };

  // 输出前自检：任何原始值漏进报告都会在这里被拦下
  assertClean(fp, '指纹报告');
  return fp;
}

function buildNotes({ pageInfo, payloadHint, responseHasDicomFields }) {
  const notes = [];
  if (!responseHasDicomFields) {
    notes.push('响应里没看到实例级 UID：端点存在不等于能按 UID 直调，若必须翻页才出图，acquire 应为 ui-driven');
  }
  if (payloadHint === 'jpeg') notes.push('取到的是渲染图（JPEG），不是原始 DICOM；封装后像素精度不可恢复');
  if (payloadHint === 'dicom') notes.push('响应含原始 DICOM');
  if (pageInfo.runtime && pageInfo.runtime.canvasCount > 3) notes.push('页面大量使用 canvas，查看器可能是自绘实现');
  if (!responseHasDicomFields) notes.push('未在响应里看到 DICOM 字段，元数据可能需要额外接口');
  notes.push('本报告只含结构信息，所有值已替换为类型描述');
  return notes;
}

module.exports = {
  captureFingerprint,
  shapeOf,
  shapeOfPayload,
  classifyString,
  pathShape,
  maskHost,
  detectCrypto,
  suggestCapabilities,
  FINGERPRINT_VERSION,
  PROBE_GLOBALS,
};
