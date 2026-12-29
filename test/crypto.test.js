'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const wk = require('../src/core/crypto/wrapped-key');
const { AdapterError } = require('../src/core/errors');

const IV = '0102030405060708';

function makeKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 1024 });
  return {
    pubB64: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    privB64: privateKey.export({ format: 'der', type: 'pkcs1' }).toString('base64'),
    publicKey,
  };
}

/** 模拟服务端返回一个 wrapped-key 信封 */
function makeResponseEnvelope(plainObj, { privB64, pubB64 } = {}) {
  const { publicKey } = pubB64 ? { publicKey: crypto.createPublicKey({ key: Buffer.from(pubB64, 'base64'), format: 'der', type: 'spki' }) } : {};
  const aesKey = wk.randomStr(16);
  const aesKeyB64 = crypto
    .publicEncrypt({ key: publicKey, padding: crypto.constants.RSA_PKCS1_PADDING }, Buffer.from(aesKey, 'utf8'))
    .toString('base64');
  const nonce = wk.randomStr(32);
  const ts = Date.now();
  const encryptData = wk.aesEncryptHex(JSON.stringify(plainObj), aesKey, IV);
  return {
    status: '0',
    message: 'ok',
    encrypt: {
      sign: wk.signContent(aesKeyB64, encryptData, nonce, ts),
      signType: 'SHA256',
      aesKey: aesKeyB64,
      nonceStr: nonce,
      timestamp: String(ts),
      encryptType: 'AES',
      encryptData,
    },
  };
}

test('signContent 生成大写 hex 的 HmacSHA256', () => {
  const sig = wk.signContent('KEY', 'ABCD', 'nonce', 1234);
  assert.match(sig, /^[0-9A-F]{64}$/);
  // 同样的输入必须得到同样的结果
  assert.strictEqual(sig, wk.signContent('KEY', 'ABCD', 'nonce', 1234));
  // 任一字段变化必须导致签名变化
  assert.notStrictEqual(sig, wk.signContent('KEY', 'ABCE', 'nonce', 1234));
});

test('toKeyObject 正确区分公钥与私钥', () => {
  const { pubB64, privB64 } = makeKeyPair();
  assert.strictEqual(wk.toKeyObject(pubB64, 'public').type, 'public');
  assert.strictEqual(wk.toKeyObject(privB64, 'private').type, 'private');
  // 回归：createPublicKey 能接受私钥 DER，曾导致私钥分支拿到公钥
  assert.strictEqual(wk.toKeyObject(privB64, 'private').type, 'private');
});

test('响应信封往返：解密结果与原文一致且签名校验通过', () => {
  const { pubB64, privB64 } = makeKeyPair();
  const plain = { patientId: 'TEST001', windowCenter: 40, list: [1, 2, 3] };
  const env = makeResponseEnvelope(plain, { pubB64 });
  const out = wk.decryptEnvelope(env, { privateKeyB64: privB64, iv: IV });
  assert.deepStrictEqual(out.data, plain);
  assert.strictEqual(out.meta.verified, true);
});

test('请求信封：自签名可复算，且能被同一密钥对解开', () => {
  const { pubB64, privB64 } = makeKeyPair();
  const env = wk.encryptRequest({ hello: '世界' }, { publicKeyB64: pubB64, iv: IV });
  assert.strictEqual(env.sign, wk.signContent(env.aesKey, env.encryptData, env.nonceStr, env.timestamp));
  const key = wk.unwrapAesKey(env.aesKey, privB64);
  assert.strictEqual(wk.aesDecryptHex(env.encryptData, key, IV), JSON.stringify({ hello: '世界' }));
});

test('篡改密文会被签名校验拦截', () => {
  const { pubB64, privB64 } = makeKeyPair();
  const env = makeResponseEnvelope({ a: 1 }, { pubB64 });
  const bad = JSON.parse(JSON.stringify(env));
  bad.encrypt.encryptData = bad.encrypt.encryptData.replace(/^./, (c) => (c === 'A' ? 'B' : 'A'));
  assert.throws(() => wk.decryptEnvelope(bad, { privateKeyB64: privB64, iv: IV }), (e) => {
    assert.ok(e instanceof AdapterError);
    assert.strictEqual(e.code, 'DECODE_FAILED');
    return true;
  });
});

test('缺少密钥或 IV 时给出明确错误而不是崩溃', () => {
  const { pubB64, privB64 } = makeKeyPair();
  const env = makeResponseEnvelope({ a: 1 }, { pubB64 });
  assert.throws(() => wk.decryptEnvelope(env, { iv: IV }), /缺少私钥/);
  assert.throws(() => wk.decryptEnvelope(env, { privateKeyB64: privB64 }), /缺少 IV/);
  assert.throws(() => wk.decryptEnvelope({ status: '0' }, { privateKeyB64: privB64, iv: IV }), /encryptData/);
});

/* ------------------------------ 国密支持 ------------------------------ */

test('运行环境支持 SM4（Node 22 内置，无需第三方库）', () => {
  const caps = wk.supportedCiphers();
  assert.strictEqual(caps.sm4, true, '当前 Node 不支持 sm4-cbc，国密平台将无法解密');
  assert.strictEqual(caps.aes, true);
});

test('SM4 信封往返可用', () => {
  const { pubB64, privB64 } = makeKeyPair();
  const key = wk.randomStr(16);
  const plainObj = { vendor: 'sm4-platform', ok: true };
  const hex = wk.symmetricEncryptHex(JSON.stringify(plainObj), key, IV, 'sm4-cbc');
  const back = wk.symmetricDecryptHex(hex, key, IV, 'sm4-cbc');
  assert.deepStrictEqual(JSON.parse(back), plainObj);
  // 与 AES 结果不同，确认真的走了国密
  const aesHex = wk.symmetricEncryptHex(JSON.stringify(plainObj), key, IV, 'aes-128-cbc');
  assert.notStrictEqual(hex, aesHex);
});

test('默认算法仍是 AES，旧调用不受影响', () => {
  assert.strictEqual(wk.DEFAULT_CIPHER, 'aes-128-cbc');
  const key = wk.randomStr(16);
  assert.strictEqual(wk.aesEncryptHex('x', key, IV), wk.symmetricEncryptHex('x', key, IV));
});
