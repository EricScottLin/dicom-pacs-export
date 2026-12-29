'use strict';

/**
 * 通用 "wrapped-key" 加解密。
 *
 * 这类国产云影像平台的请求/响应信封形态高度一致（疑似同一套方案被多家复用）：
 *
 *   请求 { sign, signType:'SHA256', aesKey:<RSA(pub, 随机16字节)>, nonceStr,
 *          timestamp, encryptType:'AES', encryptData:<AES-CBC(明文 JSON) 的 hex> }
 *   响应 { status, message, encrypt: { 同一套字段 } }
 *
 * 要点：
 * - 请求与响应用**两把不同的**随机 AES 密钥，不能用请求的密钥解响应
 * - 签名 = HmacSHA256('aesKey=..&content=..&nonceStr=..&timestamp=..', aesKey)，输出大写 hex
 * - AES 为 CBC + PKCS7，IV 是前端 JS 里的常量（由适配器传入，不写死在这里）
 *
 * 本模块只做算法，不持有任何密钥。密钥一律来自页面运行时或信封本体。
 */

const crypto = require('node:crypto');
const { AdapterError } = require('../errors');

/** 默认对称算法。国密平台在 opts 里传 'sm4-cbc' */
const DEFAULT_CIPHER = 'aes-128-cbc';

/**
 * base64 DER → KeyObject。
 *
 * 注意：不能"公私都试一遍"。createPublicKey 接受私钥 DER 并派生出公钥，
 * 先试公钥会让私钥分支拿到 PublicKey，后续 privateDecrypt 报类型错误。
 * 因此按 kind 只调用对应的构造函数。
 */
function toKeyObject(b64, kind) {
  const der = Buffer.from(String(b64).trim(), 'base64');
  const isPublic = kind === 'public';
  const types = isPublic ? ['spki', 'pkcs1'] : ['pkcs1', 'pkcs8'];
  const factory = isPublic ? crypto.createPublicKey : crypto.createPrivateKey;
  for (const type of types) {
    try {
      return factory({ key: der, format: 'der', type });
    } catch {
      /* 换下一种编码 */
    }
  }
  throw new AdapterError('DECODE_FAILED', `无法解析${isPublic ? '公' : '私'}钥（DER 格式不匹配）`, {
    derLength: der.length,
  });
}

/** 解出信封里的对称密钥。对应页面里的 getAes(aesKey, privateRSA) */
function unwrapAesKey(aesKeyB64, privateKeyB64) {
  let buf;
  try {
    const priv = toKeyObject(privateKeyB64, 'private');
    buf = crypto.privateDecrypt({ key: priv, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(aesKeyB64, 'base64'));
  } catch (e) {
    throw new AdapterError('DECODE_FAILED', 'RSA 解封对称密钥失败', {}, { cause: e });
  }
  const s = buf.toString('utf8');
  if (!s) throw new AdapterError('DECODE_FAILED', 'RSA 解封得到空密钥');
  return s;
}

/**
 * 对称加密。默认 AES-128-CBC；传 'sm4-cbc' 即走国密。
 *
 * Node 22 内置 sm4/sm3/SM2（node:crypto），因此国密平台同样零依赖。
 * 不必引入 sm-crypto（已 archived）或 gm-crypt（2023 年后未更新）。
 */
function symmetricEncryptHex(plain, keyUtf8, ivUtf8, cipherName = DEFAULT_CIPHER) {
  const cipher = crypto.createCipheriv(cipherName, Buffer.from(keyUtf8, 'utf8'), Buffer.from(ivUtf8, 'utf8'));
  return Buffer.concat([cipher.update(Buffer.from(plain, 'utf8')), cipher.final()]).toString('hex').toUpperCase();
}

/** 解密 hex 密文，返回 utf8 明文 */
function symmetricDecryptHex(hex, keyUtf8, ivUtf8, cipherName = DEFAULT_CIPHER) {
  try {
    const decipher = crypto.createDecipheriv(cipherName, Buffer.from(keyUtf8, 'utf8'), Buffer.from(ivUtf8, 'utf8'));
    return Buffer.concat([decipher.update(Buffer.from(hex, 'hex')), decipher.final()]).toString('utf8');
  } catch (e) {
    throw new AdapterError('DECODE_FAILED', `${cipherName} 解密失败`, { cipher: cipherName }, { cause: e });
  }
}

/** 兼容旧名：AES 是默认算法 */
const aesEncryptHex = (plain, keyUtf8, ivUtf8) => symmetricEncryptHex(plain, keyUtf8, ivUtf8);
const aesDecryptHex = (hex, keyUtf8, ivUtf8) => symmetricDecryptHex(hex, keyUtf8, ivUtf8);

/** 该运行环境支持哪些算法 */
function supportedCiphers() {
  const list = crypto.getCiphers();
  return {
    aes: list.includes('aes-128-cbc'),
    sm4: list.includes('sm4-cbc'),
  };
}

/** HmacSHA256 签名，输出大写 hex。对应 generateSign('SHA256', ...) */
function signContent(aesKeyB64, encryptDataHex, nonceStr, timestamp) {
  const content = `aesKey=${aesKeyB64}&content=${encryptDataHex}&nonceStr=${nonceStr}&timestamp=${timestamp}`;
  return crypto.createHmac('sha256', aesKeyB64).update(content, 'utf8').digest('hex').toUpperCase();
}

/** 常数时间比较签名 */
function safeEqualHex(a, b) {
  const ba = Buffer.from(String(a || ''), 'hex');
  const bb = Buffer.from(String(b || ''), 'hex');
  if (!ba.length || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function randomStr(len) {
  const chars = '1234567890abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += chars[bytes[i] % chars.length];
  return out;
}

/**
 * 解响应信封。
 * @param {object} envelope 形如 { status, message, encrypt:{...} }
 * @param {{privateKeyB64: string, iv: string, verifySign?: boolean}} opts
 * @returns {{plain: string, data: any, meta: object}}
 */
function decryptEnvelope(envelope, opts) {
  const env = envelope && envelope.encrypt ? envelope.encrypt : envelope;
  if (!env || !env.encryptData) {
    throw new AdapterError('DECODE_FAILED', '响应里没有 encryptData，可能不是 wrapped-key 信封');
  }
  const { privateKeyB64, iv } = opts;
  if (!privateKeyB64) throw new AdapterError('DECODE_FAILED', '缺少私钥，无法解封对称密钥');
  if (!iv) throw new AdapterError('DECODE_FAILED', '缺少 IV 参数');

  const aesKey = unwrapAesKey(env.aesKey, privateKeyB64);

  let verified = null;
  if (opts.verifySign !== false && env.sign) {
    const expect = signContent(env.aesKey, env.encryptData, env.nonceStr, String(env.timestamp));
    verified = safeEqualHex(expect, env.sign);
    if (verified === false) {
      throw new AdapterError('DECODE_FAILED', '响应签名校验失败，数据可能被篡改或算法不匹配', {
        gotSignPrefix: String(env.sign).slice(0, 8),
      });
    }
  }

  const plain = symmetricDecryptHex(env.encryptData, aesKey, iv, opts.cipher || DEFAULT_CIPHER);
  let data = null;
  try {
    data = JSON.parse(plain);
  } catch {
    /* 不是 JSON 就保持字符串 */
  }
  return { plain, data, meta: { verified, aesKeyLen: aesKey.length } };
}

/**
 * 构造请求信封（需要向平台发加密请求时用）。
 * @param {object} body 明文对象
 * @param {{publicKeyB64: string, iv: string}} opts
 */
function encryptRequest(body, opts) {
  const { publicKeyB64, iv } = opts;
  if (!publicKeyB64) throw new AdapterError('DECODE_FAILED', '缺少公钥，无法构造加密请求');
  if (!iv) throw new AdapterError('DECODE_FAILED', '缺少 IV 参数');

  const plain = typeof body === 'string' ? body : JSON.stringify(body);
  const aesKey = randomStr(16);
  const pub = toKeyObject(publicKeyB64, 'public');
  const aesKeyB64 = crypto.publicEncrypt({ key: pub, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(aesKey, 'utf8')).toString('base64');
  const nonceStr = randomStr(32);
  const timestamp = Date.now();
  const encryptData = symmetricEncryptHex(plain, aesKey, iv, opts.cipher || DEFAULT_CIPHER);

  return {
    sign: signContent(aesKeyB64, encryptData, nonceStr, timestamp),
    signType: 'SHA256',
    aesKey: aesKeyB64,
    nonceStr,
    timestamp,
    encryptType: 'AES',
    encryptData,
  };
}

module.exports = {
  DEFAULT_CIPHER,
  toKeyObject,
  unwrapAesKey,
  symmetricEncryptHex,
  symmetricDecryptHex,
  aesEncryptHex,
  aesDecryptHex,
  supportedCiphers,
  signContent,
  safeEqualHex,
  randomStr,
  decryptEnvelope,
  encryptRequest,
};
