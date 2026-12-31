'use strict';

const test = require('node:test');
const assert = require('node:assert');

const efilm = require('../src/vendors/efilm-2.0');
const { validateAdapter } = require('../src/core/contract');

test('efilm 适配器通过契约校验，且是 api 驱动', () => {
  assert.strictEqual(validateAdapter(efilm), true);
  assert.strictEqual(efilm.capabilities.discover, 'api');
  assert.strictEqual(efilm.capabilities.acquire, 'api');
  assert.strictEqual(efilm.capabilities.paging, 'none');
});

test('seriesNumberOf：从 fileName 前缀解析真实序列号', () => {
  // 实测：接口返回的 seriesNumber 字段是空的，真序列号在 fileName 前缀
  assert.strictEqual(efilm.seriesNumberOf({ fileName: '0601_000008_1.2.840.x', seriesNumber: '' }), '601');
  assert.strictEqual(efilm.seriesNumberOf({ fileName: '0002_000034_1.2.840.x' }), '2');
  assert.strictEqual(efilm.seriesNumberOf({ fileName: '0999_000001_1.2.840.x' }), '999');
});

test('seriesNumberOf：没有 fileName 前缀时退回 seriesNumber 字段', () => {
  assert.strictEqual(efilm.seriesNumberOf({ fileName: 'no-prefix.dcm', seriesNumber: '7' }), '7');
  assert.strictEqual(efilm.seriesNumberOf({ fileName: '', seriesNumber: 12 }), '12');
  assert.strictEqual(efilm.seriesNumberOf({}), '0');
});

test('toCanonicalMeta：竖线分隔的数组被正确切开，数值被转成 number', () => {
  const meta = efilm.toCanonicalMeta({
    sopInstanceUid: '1.2.826.0.1.3680043.10.1337.9.1',
    seriesInstanceUid: '1.2.826.0.1.3680043.10.1337.9',
    imagePositionPatient: '-162.700|-180.000|22.000',
    imageOrientationPatient: '1.000000|0.000000|0.000000|0.000000|1.000000|0.000000',
    pixelSpacing: '0.703125|0.703125',
    sliceThickness: '5',
    rows: '512',
    columns: '512',
    windowCenter: '40',
    windowWidth: '350',
    modality: 'CT ',
    seriesNumber: '5',
    studyDate: '20200101',
  });
  assert.deepStrictEqual(meta.imagePositionPatient, [-162.7, -180, 22]);
  assert.deepStrictEqual(meta.pixelSpacing, [0.703125, 0.703125]);
  assert.strictEqual(meta.imageOrientationPatient.length, 6);
  assert.strictEqual(meta.sliceThickness, 5);
  assert.strictEqual(meta.rows, 512);
  assert.strictEqual(meta.windowCenter, 40);
  assert.strictEqual(meta.modality, 'CT', '应去掉首尾空白');
  assert.strictEqual(meta.seriesNumber, '5');
});

test('toCanonicalMeta：缺字段时留 undefined 而不是塞奇怪的值', () => {
  const meta = efilm.toCanonicalMeta({ sopInstanceUid: 'x' });
  assert.strictEqual(meta.imagePositionPatient, undefined);
  assert.strictEqual(meta.sliceThickness, undefined);
  assert.strictEqual(meta.sopInstanceUid, 'x');
});

test('TAP_SCRIPT 不含任何硬编码密钥', () => {
  // 明文截获靠的是运行时挂钩，不是内置任何密钥
  assert.ok(!/BEGIN (RSA )?(PUBLIC|PRIVATE) KEY/.test(efilm.TAP_SCRIPT));
  assert.ok(!/[A-Za-z0-9+/]{60,}={0,2}/.test(efilm.TAP_SCRIPT));
});

/* -------------------- 批量缓存必须按序列隔离（回归） -------------------- */

test('批量缓存按序列隔离：不同序列的同一 index 不能互相串数据', async () => {
  let call = 0;
  const session = {
    meta: {},
    page: {
      // 不关心脚本内容，每次调用返回一条不同的“影像”
      evaluate: async () => {
        call++;
        const payload = Buffer.from(`frame-from-call-${call}`);
        return [{ ok: true, meta: { sopInstanceUid: `x.${call}` }, b64: payload.toString('base64'), contentType: 'image/jpeg' }];
      },
    },
  };
  const imagesA = [{ filePath: 'a/1' }, { filePath: 'a/2' }, { filePath: 'a/3' }];
  const imagesB = [{ filePath: 'b/1' }, { filePath: 'b/2' }, { filePath: 'b/3' }];

  const fa = await efilm.acquire(session, { seriesUid: 'se:1', index: 0, seriesNumber: '1', adapterRef: { images: imagesA } });
  const fb = await efilm.acquire(session, { seriesUid: 'se:2', index: 0, seriesNumber: '2', adapterRef: { images: imagesB } });

  assert.ok(fa && fb, '两次取图都应成功');
  assert.notDeepStrictEqual(fa.bytes, fb.bytes, '不同序列的第 0 帧不应是同一份数据（缓存串了）');
  assert.strictEqual(fa.meta.seriesNumber, '1');
  assert.strictEqual(fb.meta.seriesNumber, '2');
  assert.ok(call >= 2, '不同序列应各触发一次批量请求');
});

test('批量缓存命中：同序列重复取同一 index 不重复请求', async () => {
  let call = 0;
  const session = {
    meta: {},
    page: {
      evaluate: async () => {
        call++;
        const payload = Buffer.from(`frame-${call}`);
        return [{ ok: true, meta: {}, b64: payload.toString('base64'), contentType: 'image/jpeg' }];
      },
    },
  };
  const images = [{ filePath: 'a/1' }];
  await efilm.acquire(session, { seriesUid: 'se:9', index: 0, seriesNumber: '9', adapterRef: { images } });
  await efilm.acquire(session, { seriesUid: 'se:9', index: 0, seriesNumber: '9', adapterRef: { images } });
  assert.strictEqual(call, 1, '同一序列同一帧应走缓存');
});
