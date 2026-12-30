'use strict';

/**
 * 隐私红线规则（唯一实现）。
 *
 * `scripts/privacy-lint.js` 扫描仓库时用它，
 * 指纹报告（core/fingerprint.js）输出前也用它自检。
 *
 * 刻意**不硬编码任何具体医院名或域名**——硬编码就等于把要保护的东西写进仓库。
 * 这里只放"通用可识别模式"。
 */

/** 白名单：标准 DICOM UID 与示例域名不算泄露 */
const ALLOW = [
  /1\.2\.840\.10008(?:\.\d+)+/g, // DICOM 标准 UID（SOP Class / Transfer Syntax）
  /1\.2\.826\.0\.1\.3680043\.10\.1337(?:\.\d+)*/g, // 本项目私有号段（测试夹具也用它）
  /pacs\.example\.cn/g,
  /example-hospital/g,
];

const RULES = [
  {
    id: 'share-link',
    re: /(shareInfo=[A-Za-z0-9]{16,}|efilmApi\/share\/QR\?no=[A-Za-z0-9]{8,}|\/share\/QR\?[^\s]*no=[A-Za-z0-9]{8,})/g,
    msg: '疑似分享链接或访问参数（含访问凭证）',
  },
  {
    id: 'instance-uid',
    re: /1\.2\.840\.\d{2,}(?:\.\d+){3,}/g,
    msg: '疑似实例级 DICOM UID（可定位到具体检查）',
  },
  {
    id: 'hospital-name',
    re: /[\u4e00-\u9fa5]{2,}(人民医院|中医院|附属医院|中心医院|妇幼保健院|肿瘤医院|儿童医院|口腔医院)/g,
    msg: '疑似具体医院名称',
  },
  {
    id: 'hospital-domain',
    re: /\b(pacs|dicom|imaging|film)\.[a-z0-9-]{2,}\.(cn|com|net)\b/g,
    msg: '疑似真实 PACS 域名',
  },
  {
    id: 'patient-id',
    re: /\b(CT|MR|DR|US|PET|XA)[-_]?\d{8,}\b/gi,
    msg: '疑似患者号 / 检查号',
  },
  {
    id: 'exam-date-with-count',
    re: /\b20\d{2}-\d{2}-\d{2}\s*[^\n]{0,15}?\d{2,}\s*张/g,
    msg: '日期 + 张数组合（可组合定位到一次检查）',
  },
  {
    id: 'pem-key',
    re: /-----BEGIN (RSA |EC |OPENSSH )?(PUBLIC|PRIVATE) KEY-----/g,
    msg: 'PEM 格式密钥',
  },
  {
    id: 'long-token',
    re: /(\b[A-Fa-f0-9]{40,}\b|\b[A-Za-z0-9+/]{60,}={1,2}\b)/g,
    msg: '疑似长串凭证 / 密文',
  },
];

/** 去掉白名单片段，避免标准 UID / 示例值误报 */
function stripAllowed(text) {
  let out = String(text);
  for (const a of ALLOW) out = out.replace(new RegExp(a.source, a.flags), '');
  return out;
}

/**
 * 扫描一段文本。
 * @returns {Array<{rule: string, msg: string, hit: string}>}
 */
function scanText(text) {
  const clean = stripAllowed(text);
  const out = [];
  for (const rule of RULES) {
    const re = new RegExp(rule.re.source, rule.re.flags);
    let m;
    while ((m = re.exec(clean)) !== null) {
      out.push({ rule: rule.id, msg: rule.msg, hit: String(m[0]).slice(0, 40) });
      if (out.length > 200) return out; // 防爆
    }
  }
  return out;
}

/** 扫描对象（序列化后扫描） */
function scanObject(obj) {
  return scanText(typeof obj === 'string' ? obj : JSON.stringify(obj));
}

/** 断言干净；不干净则抛出带规则的错误 */
function assertClean(obj, label = '输出') {
  const hits = scanObject(obj);
  if (!hits.length) return true;
  const detail = hits
    .slice(0, 5)
    .map((h) => `[${h.rule}] ${h.msg}（命中 ${h.hit}）`)
    .join('；');
  const err = new Error(`${label}未通过隐私检查：${detail}`);
  err.code = 'PRIVACY_VIOLATION';
  err.hits = hits;
  throw err;
}

module.exports = { RULES, ALLOW, scanText, scanObject, assertClean, stripAllowed };
