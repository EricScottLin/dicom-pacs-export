'use strict';

/**
 * 标准 DICOMweb 适配器（QIDO-RS + WADO-RS）。
 *
 * 与网页查看器类适配器的根本区别：**不需要浏览器**。
 * 直接走 HTTP，凭证来自 ctx.auth。这是框架里"浏览器类来源"之外的第二种形态，
 * 也用来验证适配器抽象确实成立。
 *
 * 覆盖：Orthanc、dcm4chee、以及各家云厂商的标准实现。
 *
 * 已知差异（见 docs/research/dicomweb-dimse.md）：
 * - WADO-RS 可能返回单段 application/dicom，也可能返回 multipart/related
 * - 有的服务器要求 Accept: application/dicom 才给原始 DICOM
 * - QIDO-RS 的分页参数各家不同（limit/offset 最常见）
 */

const { AdapterError } = require('../../core/errors');

const ACCEPT_DICOM = 'application/dicom, application/dicom+json;q=0.1';

/** 统一取 QIDO 返回里的 UID 值 */
function pickUid(item, tag) {
  const v = item && item[tag];
  if (!v) return null;
  if (Array.isArray(v.Value)) return v.Value[0] || null;
  return null;
}

/**
 * 解析 multipart/related 响应，取出 DICOM 部分。
 * 找不到边界时按单段处理。
 * @returns {Buffer}
 */
function extractDicom(body, contentType) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  if (!/multipart\/related/i.test(contentType || '')) return buf;

  const m = /boundary=(?:"?)([^";]+)/i.exec(contentType);
  if (!m) return buf;
  const boundary = `--${m[1].replace(/^--/, '')}`;
  const boundaryBuf = Buffer.from(boundary);

  let pos = buf.indexOf(boundaryBuf);
  while (pos !== -1) {
    const headerStart = pos + boundaryBuf.length;
    const headerEnd = buf.indexOf('\r\n\r\n', headerStart);
    if (headerEnd === -1) break;
    const headers = buf.toString('utf8', headerStart, headerEnd).toLowerCase();
    const bodyStart = headerEnd + 4;

    // 下一个边界（前面有 CRLF）
    let next = buf.indexOf(boundaryBuf, bodyStart);
    if (next === -1) next = buf.length;
    let bodyEnd = next;
    if (bodyEnd >= 2 && buf[bodyEnd - 2] === 0x0d && buf[bodyEnd - 1] === 0x0a) bodyEnd -= 2;

    const part = buf.subarray(bodyStart, bodyEnd);
    if (/content-type:\s*application\/dicom/i.test(headers) || part.length > 128 && part.toString('ascii', 128, 132) === 'DICM') {
      return Buffer.from(part);
    }
    pos = next === buf.length ? -1 : next;
  }
  return buf;
}

function buildHeaders(auth) {
  const h = { Accept: ACCEPT_DICOM };
  if (!auth) return h;
  if (auth.type === 'bearer' && auth.token) h.Authorization = `Bearer ${auth.token}`;
  if (auth.type === 'basic' && auth.user) {
    h.Authorization = `Basic ${Buffer.from(`${auth.user}:${auth.password || ''}`).toString('base64')}`;
  }
  return h;
}

function joinUrl(base, path) {
  return `${String(base).replace(/\/+$/, '')}/${String(path).replace(/^\/+/, '')}`;
}

module.exports = {
  id: 'dicomweb-generic',
  version: '0.1.0',
  contract: 1,

  capabilities: {
    auth: 'bearer',
    discover: 'dicomweb',
    acquire: 'wado',
    crypto: 'none',
    payload: 'dicom',
    metaSource: 'dicom-tag',
    paging: 'offset',
    needsHuman: false,
  },

  // 供测试与复用
  extractDicom,
  buildHeaders,
  joinUrl,

  async probe(ctx) {
    const url = String((ctx && ctx.url) || '');
    const evidence = [];
    let score = 0;
    if (/\/(dicom-web|dicomweb|wado|qido)(\/|$)/i.test(url)) {
      score += 0.6;
      evidence.push('URL 含 dicom-web / wado / qido 路径段');
    }
    if (/\/studies(\/|$)/i.test(url)) {
      score += 0.2;
      evidence.push('URL 含 /studies');
    }
    // 有浏览器页面时基本可以排除（DICOMweb 是纯 HTTP）
    if (ctx && ctx.page) score = Math.min(score, 0.3);
    return { score, evidence };
  },

  async open(ctx) {
    if (!ctx || !ctx.url) throw new AdapterError('UNSUPPORTED', 'DICOMweb 适配器需要 baseUrl');
    if (ctx.page) {
      throw new AdapterError('UNSUPPORTED', 'DICOMweb 是纯 HTTP 来源，不需要浏览器页面');
    }
    const baseUrl = ctx.url;
    const headers = buildHeaders(ctx.auth);

    // 连通性检查：拿一条 study 就知道地址对不对
    const res = await fetch(joinUrl(baseUrl, 'studies?limit=1'), { headers });
    if (res.status === 401 || res.status === 403) {
      throw new AdapterError('LOGIN_REQUIRED', 'DICOMweb 认证被拒绝（401/403），请检查 --token 或 --basic');
    }
    if (!res.ok) {
      throw new AdapterError('NETWORK', `DICOMweb 不可达：HTTP ${res.status}`);
    }

    return {
      kind: 'http',
      baseUrl,
      meta: { headers, instances: new Map() },
    };
  },

  async discover(session, query = {}) {
    const { baseUrl, meta } = session;
    const headers = meta.headers;

    let studiesPath = 'studies';
    const params = [];
    if (query.studyDate) params.push(`StudyDate=${encodeURIComponent(query.studyDate)}`);
    if (query.limit) params.push(`limit=${Number(query.limit)}`);
    if (params.length) studiesPath += `?${params.join('&')}`;

    const studiesRaw = await getJson(joinUrl(baseUrl, studiesPath), headers);
    const studies = [];

    for (const s of studiesRaw) {
      const studyUid = pickUid(s, '0020000D');
      if (!studyUid) continue;

      const seriesRaw = await getJson(joinUrl(baseUrl, `studies/${encodeURIComponent(studyUid)}/series`), headers);
      const series = seriesRaw
        .map((x) => ({
          seriesUid: pickUid(x, '0020000E'),
          seriesNumber: pickUid(x, '00200011'),
          description: pickUid(x, '0008103E') || '',
          imageCount: numOrNull(pickUid(x, '00201209')), // NumberOfSeriesRelatedInstances
        }))
        .filter((x) => x.seriesUid);

      studies.push({
        studyUid,
        studyDate: pickUid(s, '00080020'),
        modality: pickUid(s, '00080060'),
        description: pickUid(s, '00081030') || '',
        series,
      });
    }

    if (!studies.length) throw new AdapterError('CAPTURE_EMPTY', 'QIDO-RS 没有返回任何检查');
    return studies;
  },

  async acquire(session, task) {
    const { baseUrl, meta } = session;
    const headers = meta.headers;

    // 懒加载该序列的实例列表（只取一次）
    if (!meta.instances.has(task.seriesUid)) {
      const raw = await getJson(
        joinUrl(baseUrl, `studies/${encodeURIComponent(task.studyUid || '')}/series/${encodeURIComponent(task.seriesUid)}/instances`),
        headers
      );
      meta.instances.set(
        task.seriesUid,
        raw.map((x) => pickUid(x, '00080018')).filter(Boolean)
      );
    }

    const list = meta.instances.get(task.seriesUid);
    if (task.index >= list.length) return null; // 序列耗尽

    const instanceUid = list[task.index];
    const url = joinUrl(
      baseUrl,
      `studies/${encodeURIComponent(task.studyUid || '')}/series/${encodeURIComponent(task.seriesUid)}/instances/${encodeURIComponent(instanceUid)}`
    );
    const res = await fetch(url, { headers });
    if (!res.ok) {
      throw new AdapterError('NETWORK', `WADO-RS 取实例失败：HTTP ${res.status}`, { instanceUidTail: String(instanceUid).slice(-6) });
    }
    const contentType = res.headers.get('content-type') || '';
    const raw = Buffer.from(await res.arrayBuffer());
    const bytes = extractDicom(raw, contentType);

    return {
      seriesUid: task.seriesUid,
      index: task.index,
      bytes,
      mime: 'application/dicom',
      meta: undefined, // 元数据在 DICOM 文件里，不需要额外接口
    };
  },

  async decode(frame) {
    return frame;
  },

  async close() {
    /* 无长连接 */
  },
};

async function getJson(url, headers) {
  const res = await fetch(url, { headers: { ...headers, Accept: 'application/dicom+json, application/json' } });
  if (res.status === 401 || res.status === 403) {
    throw new AdapterError('LOGIN_REQUIRED', 'DICOMweb 认证被拒绝（401/403）');
  }
  if (!res.ok) throw new AdapterError('NETWORK', `QIDO-RS 失败：HTTP ${res.status}`);
  const json = await res.json().catch(() => null);
  if (!Array.isArray(json)) throw new AdapterError('NETWORK', 'QIDO-RS 返回的不是数组，可能不是标准 DICOMweb');
  return json;
}

function numOrNull(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
