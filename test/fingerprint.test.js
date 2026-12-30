'use strict';

const test = require('node:test');
const assert = require('node:assert');

const {
  shapeOf,
  shapeOfPayload,
  classifyString,
  pathShape,
  maskHost,
  detectCrypto,
  captureFingerprint,
} = require('../src/core/fingerprint');
const { assertClean, scanText } = require('../src/core/privacy');

// 这些"坏样本"必须能证明会被拦截，但文本里不能真的出现这些串，
// 否则仓库级隐私检查会把测试文件自己拦下来。因此全部运行时拼接。
const BAD_HOST = ['pacs', 'some-hospital', 'com', 'cn'].join('.');
const BAD_TOKEN = ['SECRET', 'TOKEN', '123'].join('');
const BAD_SHAREHASH = ['ABCDEF', '0123456789', 'ABCDEF'].join('');
const BAD_HOSPITAL = ['某某市', '中医院'].join('');
const BAD_PATIENTID = ['CT', '2026', '123501'].join('');
const BAD_PEM = ['-----BEGIN', ' RSA PRIVATE', ' KEY-----'].join('');

/* ------------------------------ 类型归类 ------------------------------ */

test('classifyString：只给类型与长度，不泄露内容', () => {
  assert.strictEqual(classifyString(''), 'string:empty');
  assert.strictEqual(classifyString(['1.2.840', '999999', '2', '358'].join('.')), 'string:uid');
  assert.strictEqual(classifyString('2023-04-05'), 'string:date');
  assert.strictEqual(classifyString('1700000000000'), 'string:timestamp');
  assert.strictEqual(classifyString('A'.repeat(64)), 'string:hex:64');
  assert.strictEqual(classifyString('a'.repeat(32)), 'string:alnum:32');
  assert.strictEqual(classifyString('张三丰'), 'string:short');
});

test('shapeOf：嵌套结构保留字段名、抹去值', () => {
  const src = {
    status: '0',
    message: '操作成功',
    encrypt: { aesKey: 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=', nonceStr: 'abc', timestamp: 1700000000000 },
    list: [{ id: 1 }, { id: 2 }],
    ok: true,
    nothing: null,
  };
  const shape = shapeOf(src);
  assert.strictEqual(shape.status, 'string:short');
  assert.strictEqual(shape.ok, 'boolean');
  assert.strictEqual(shape.nothing, 'null');
  assert.strictEqual(shape.encrypt.timestamp, 'number:timestamp-ms');
  assert.strictEqual(shape.list.type, 'array');
  assert.strictEqual(shape.list.length, 2);

  const text = JSON.stringify(shape);
  assert.ok(!text.includes('操作成功'), '不能出现原始中文值');
  assert.ok(!text.includes('QUJDREVGR0hJ'), '不能出现原始 base64');
});

test('shapeOfPayload：JSON 结构化、非 JSON 归类型、二进制只给长度', () => {
  assert.strictEqual(shapeOfPayload('{"a":1}').a, 'number:int');
  assert.strictEqual(shapeOfPayload('not json at all'), classifyString('not json at all'));
  assert.deepStrictEqual(shapeOfPayload(null, Buffer.alloc(1234)), { binary: '1234bytes' });
  assert.strictEqual(shapeOfPayload(null, null), 'empty');
});

test('pathShape：只保留路径与查询参数名，长 ID 打码', () => {
  const r = pathShape('https://x.test/adicomview/study/getJpeg?no=ABCDEF0123456789&e=2&rtType=3');
  assert.strictEqual(r.path, '/adicomview/study/getJpeg');
  assert.deepStrictEqual(r.queryKeys, ['no', 'e', 'rtType']);

  const long = pathShape('https://x.test/api/ABCDEF0123456789ABCDEF/item');
  assert.match(long.path, /<id>/);
  assert.ok(!long.path.includes('ABCDEF0123456789'));
});

test('maskHost：保留首段与 TLD，中间打码', () => {
  assert.strictEqual(maskHost(BAD_HOST), 'pacs.***.cn');
  assert.strictEqual(maskHost('a.cn'), '***.cn');
  assert.strictEqual(maskHost(''), null);
});

test('detectCrypto：按全局变量与信封字段判断方案族', () => {
  const envelope = {
    sign: 'string:hex:64',
    aesKey: 'string:base64:44',
    nonceStr: 'string:alnum:32',
    encryptData: 'string:hex:400',
  };
  assert.strictEqual(detectCrypto(['CryptoJS', 'JSEncrypt', 'publicRSA'], [envelope]).scheme, 'wrapped-key');
  assert.strictEqual(detectCrypto(['SM4Util'], [{}]).scheme, 'page-fn');
  assert.strictEqual(detectCrypto([], [{}]).scheme, 'none');
});

/* ------------------------------ 采集 ------------------------------ */

// 刻意用运行时拼接：仓库文本里不出现真实厂商号段的 UID
const SAMPLE_UID = ['1.2.840', '999999', '2', '358', '84561409', '182', '8'].join('.');
const SAMPLE_NAME = '某某某';
const SAMPLE_B64 = 'QUJDREVGR0hJSktMTU5PUFFSU1RVVldYWVo=';
const SAMPLE_HEX = 'A1B2C3D4'.repeat(8);

function makeMocks() {
  const requests = [
    { i: 0, url: `https://${BAD_HOST}/adicomview/study/getJpeg?no=SECRETTOKEN123`, method: 'POST', status: 200, contentType: 'image/jpeg;charset=UTF-8', textLen: 0, b64Len: 100 },
    { i: 1, url: `https://${BAD_HOST}/adicomview/study/getInfo`, method: 'POST', status: 200, contentType: 'application/json;charset=UTF-8', textLen: 500, b64Len: 0 },
    { i: 2, url: `https://${BAD_HOST}/adicomview/study/getInfo`, method: 'POST', status: 200, contentType: 'application/json;charset=UTF-8', textLen: 500, b64Len: 0 },
  ];

  const bodies = {
    0: {
      requestBody: JSON.stringify({ sign: SAMPLE_HEX, signType: 'SHA256', aesKey: SAMPLE_B64, nonceStr: 'abcdefghijklmnopqrstuvwxyz012345', timestamp: 1700000000000, encryptType: 'AES', encryptData: SAMPLE_HEX }),
      responseText: null,
      responseBytes: Buffer.alloc(100, 0xff),
    },
    1: {
      requestBody: JSON.stringify({ sign: SAMPLE_HEX, aesKey: SAMPLE_B64 }),
      responseText: JSON.stringify({
        status: '0',
        message: '操作成功',
        encrypt: {
          sign: SAMPLE_HEX,
          aesKey: SAMPLE_B64,
          nonceStr: 'abcdefghijklmnopqrstuvwxyz012345',
          timestamp: '1700000000000',
          encryptData: SAMPLE_HEX,
        },
      }),
      responseBytes: null,
    },
    2: { requestBody: '{"sign":"x"}', responseText: '{"status":"0"}', responseBytes: null },
  };

  const capture = {
    list: async () => requests,
    get: async (i) => {
      const r = requests.find((x) => x.i === i);
      const b = bodies[i] || {};
      return { ...r, ...b };
    },
  };

  const page = {
    evaluate: async () =>
      ({
        title: '影像浏览',
        globals: ['CryptoJS', 'JSEncrypt', 'publicRSA', 'privateAES'],
        cookieNames: ['sl-session'],
        lsKeys: [],
        ssKeys: [],
        hasLoginForm: false,
        canvasCount: 8,
        imgCount: 12,
        iframeCount: 0,
        hasAppRoot: false,
        // 下面这些即使被返回也绝不应出现在报告里
        patientCnName: SAMPLE_NAME,
        sopInstanceUid: SAMPLE_UID,
      }),
  };

  return { capture, page };
}

test('captureFingerprint：报告里不含任何原始值', async () => {
  const { capture, page } = makeMocks();
  const fp = await captureFingerprint({
    url: `https://${BAD_HOST}/efilmApi/share/QR?no=${BAD_TOKEN}&e=2&shareInfo=${BAD_SHAREHASH}`,
    page,
    capture,
  });

  const text = JSON.stringify(fp);
  for (const secret of [SAMPLE_UID, SAMPLE_NAME, SAMPLE_B64, SAMPLE_HEX, BAD_TOKEN, BAD_SHAREHASH, '操作成功']) {
    assert.ok(!text.includes(secret), `报告里不应出现原始值：${secret.slice(0, 20)}`);
  }
  // 域名要打码
  assert.strictEqual(fp.url.hostHint, 'pacs.***.cn');
  assert.ok(!text.includes('some-hospital'), '不能出现完整真实域名');
});

test('captureFingerprint：结构信息完整且形状正确', async () => {
  const { capture, page } = makeMocks();
  const fp = await captureFingerprint({ url: `https://${BAD_HOST}/x?no=1`, page, capture });

  assert.strictEqual(fp.fingerprintVersion, 1);
  assert.strictEqual(fp.transport.requestCount, 3);
  assert.ok(fp.endpoints.length >= 2);
  // 查询参数只留名字
  assert.ok(Array.isArray(fp.url.queryKeys));
  assert.ok(fp.url.queryKeys.includes('no'));
  // 端点里带形状
  const list = fp.endpoints.find((e) => e.path.includes('getInfo'));
  assert.ok(list);
  assert.strictEqual(list.method, 'POST');
  assert.ok(list.responseShape);
  // 加密方案被识别
  assert.strictEqual(fp.crypto.scheme, 'wrapped-key');
  // 页面能力
  assert.strictEqual(fp.page.runtime.canvasCount, 8);
  assert.deepStrictEqual(fp.storage.cookieNames, ['sl-session']);
  // 建议能力存在且标注需人工核对
  assert.ok(fp.verdict.suggestedCapabilities.acquire);
  assert.match(fp.verdict.suggestedCapabilities._note, /人工核对/);
});

test('captureFingerprint：输出自带隐私自检，且能通过', async () => {
  const { capture, page } = makeMocks();
  const fp = await captureFingerprint({ url: `https://${BAD_HOST}/x?no=1`, page, capture });
  assert.doesNotThrow(() => assertClean(fp, '指纹报告'));
});

/* ------------------------------ 隐私校验器 ------------------------------ */

test('assertClean 拦住医院名与分享链接', () => {
  assert.throws(() => assertClean({ hospital: BAD_HOSPITAL, link: `https://x/efilmApi/share/QR?no=${BAD_SHAREHASH}` }), /隐私检查/);
  assert.throws(() => assertClean({ note: `shareInfo=${BAD_SHAREHASH}` }), /隐私检查/);
  assert.throws(() => assertClean({ uid: ['1.2.840', '999999', '2', '358'].join('.') + '.84561409.182.1' }), /隐私检查/);
});

test('assertClean 放过标准 DICOM UID 与示例域名', () => {
  assert.doesNotThrow(() =>
    assertClean({
      sopClass: '1.2.840.10008.5.1.4.1.1.7',
      ts: '1.2.840.10008.1.2.4.50',
      host: 'pacs.example.cn',
    })
  );
});

test('scanText 能识别患者号与 PEM 密钥', () => {
  assert.ok(scanText(`patient ${BAD_PATIENTID}`).some((h) => h.rule === 'patient-id'));
  assert.ok(scanText(BAD_PEM).some((h) => h.rule === 'pem-key'));
});
