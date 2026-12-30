'use strict';

/**
 * DICOMweb 适配器测试：本地起一个最小 QIDO-RS + WADO-RS 服务，
 * 验证不需要浏览器也能走完整流水线。
 */

const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const adapter = require('../src/vendors/dicomweb-generic');
const { run } = require('../src/core/pipeline');
const { validateAdapter } = require('../src/core/contract');

const STUDY = '1.2.826.0.1.3680043.10.1337.900.1';
const SERIES = '1.2.826.0.1.3680043.10.1337.900.1.1';
const INSTANCES = [`${SERIES}.1`, `${SERIES}.2`];
const BOUNDARY = 'MIME_boundary_TEST';

/** 造一个最小合法 DICOM（preamble + DICM + 一点内容），用序号区分内容 */
function fakeDicom(i) {
  const buf = Buffer.alloc(200, 0);
  buf.write('DICM', 128, 'ascii');
  buf.write(`instance-${i}`, 132, 'utf8');
  return buf;
}

function multipartResponse(dicomBuf) {
  return Buffer.concat([
    Buffer.from(`--${BOUNDARY}\r\nContent-Type: application/dicom\r\n\r\n`),
    dicomBuf,
    Buffer.from(`\r\n--${BOUNDARY}--\r\n`),
  ]);
}

function startFakeDicomweb({ requireAuth = true } = {}) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;

    if (requireAuth && req.headers.authorization !== 'Bearer test-token') {
      res.writeHead(401);
      res.end('unauthorized');
      return;
    }

    const json = (obj) => {
      res.writeHead(200, { 'content-type': 'application/dicom+json' });
      res.end(JSON.stringify(obj));
    };

    if (p === '/dicom-web/studies') {
      return json([{ '0020000D': { Value: [STUDY] }, '00080020': { Value: ['20200101'] }, '00080060': { Value: ['CT'] } }]);
    }
    if (p === `/dicom-web/studies/${STUDY}/series`) {
      return json([
        {
          '0020000E': { Value: [SERIES] },
          '00200011': { Value: ['5'] },
          '0008103E': { Value: ['CT chest'] },
          '00201209': { Value: ['2'] },
        },
      ]);
    }
    if (p === `/dicom-web/studies/${STUDY}/series/${SERIES}/instances`) {
      return json(INSTANCES.map((uid) => ({ '00080018': { Value: [uid] } })));
    }
    for (let i = 0; i < INSTANCES.length; i++) {
      if (p === `/dicom-web/studies/${STUDY}/series/${SERIES}/instances/${INSTANCES[i]}`) {
        const body = multipartResponse(fakeDicom(i));
        res.writeHead(200, { 'content-type': `multipart/related; type="application/dicom"; boundary=${BOUNDARY}` });
        res.end(body);
        return;
      }
    }
    res.writeHead(404);
    res.end('not found');
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, base: `http://127.0.0.1:${server.address().port}/dicom-web` }));
  });
}

test('DICOMweb 适配器通过契约校验', () => {
  assert.strictEqual(validateAdapter(adapter), true);
  assert.strictEqual(adapter.capabilities.acquire, 'wado');
});

test('extractDicom：multipart 取出一段，单段原样返回', () => {
  const dicom = fakeDicom(7);
  const mp = multipartResponse(dicom);
  const got = adapter.extractDicom(mp, `multipart/related; type="application/dicom"; boundary=${BOUNDARY}`);
  assert.strictEqual(got.length, dicom.length);
  assert.strictEqual(got.toString('ascii', 128, 132), 'DICM');

  const plain = adapter.extractDicom(dicom, 'application/dicom');
  assert.deepStrictEqual(plain, dicom);
});

test('buildHeaders：bearer 与 basic 两种认证', () => {
  assert.strictEqual(adapter.buildHeaders({ type: 'bearer', token: 't' }).Authorization, 'Bearer t');
  const basic = adapter.buildHeaders({ type: 'basic', user: 'u', password: 'p' });
  assert.strictEqual(basic.Authorization, `Basic ${Buffer.from('u:p').toString('base64')}`);
  assert.strictEqual(adapter.buildHeaders(null).Authorization, undefined);
});

test('probe：DICOMweb 路径得分高，带页面时压低', async () => {
  const a = await adapter.probe({ url: 'https://x/dicom-web' });
  assert.ok(a.score > 0.5);
  const b = await adapter.probe({ url: 'https://x/dicom-web', page: {} });
  assert.ok(b.score <= 0.3, '有页面时不应抢网页查看器的活');
});

test('完整流水线：认证 → QIDO → WADO multipart → 落盘', async () => {
  const { server, base } = await startFakeDicomweb();
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pacs-dw-'));
  try {
    const report = await run({
      adapter,
      openCtx: { url: base, auth: { type: 'bearer', token: 'test-token' } },
      outDir,
      hooks: { sleep: async () => {} },
    });

    assert.strictEqual(report.ok, true, JSON.stringify(report.problems));
    assert.strictEqual(report.totals.series, 1);
    assert.strictEqual(report.totals.written, 2);

    const files = walk(outDir).filter((f) => f.endsWith('.dcm'));
    assert.strictEqual(files.length, 2);
    for (const f of files) {
      const buf = fs.readFileSync(f);
      assert.strictEqual(buf.toString('ascii', 128, 132), 'DICM', `${f} 不是合法 DICOM`);
    }
    // 目录名里应带上序列描述
    assert.ok(files[0].includes('SE5_'), files[0]);
  } finally {
    server.close();
  }
});

test('认证失败时给出明确的 LOGIN_REQUIRED', async () => {
  const { server, base } = await startFakeDicomweb();
  try {
    await assert.rejects(
      () =>
        run({
          adapter,
          openCtx: { url: base, auth: { type: 'bearer', token: 'wrong' } },
          outDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pacs-dw-')),
          hooks: { sleep: async () => {} },
        }),
      (e) => e.code === 'LOGIN_REQUIRED'
    );
  } finally {
    server.close();
  }
});

function walk(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}
