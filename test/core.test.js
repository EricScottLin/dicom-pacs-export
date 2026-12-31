'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { buildSecondaryCapture, verifyDicom, parseJpeg } = require('../src/dcm/build');
const { Registry, matchHost, hostOf } = require('../src/core/registry');
const { validateAdapter } = require('../src/core/contract');
const efilm = require('../src/vendors/efilm-2.0');
const template = require('../src/vendors/_template');

const FIX = path.join(__dirname, 'fixtures');

/* ------------------------------ DICOM 封装 ------------------------------ */

test('parseJpeg 能读出尺寸与分量数', () => {
  const gray = parseJpeg(fs.readFileSync(path.join(FIX, 'sample-gray.jpg')));
  assert.deepStrictEqual([gray.width, gray.height, gray.components], [16, 16, 1]);
  const color = parseJpeg(fs.readFileSync(path.join(FIX, 'sample-color.jpg')));
  assert.deepStrictEqual([color.width, color.height, color.components], [16, 16, 3]);
});

test('非 JPEG 输入被明确拒绝', () => {
  assert.throws(() => parseJpeg(Buffer.from('not a jpeg')), /缺少 SOI/);
  assert.throws(() => parseJpeg(Buffer.alloc(0)), /缺少 SOI/);
});

test('灰度 JPEG 封装成合法 Part 10 DICOM', () => {
  const jpeg = fs.readFileSync(path.join(FIX, 'sample-gray.jpg'));
  const { buffer, warnings, info } = buildSecondaryCapture({
    jpeg,
    meta: {
      modality: 'CT',
      studyDate: '2026-12-23',
      studyTime: '100415',
      seriesNumber: '5',
      instanceNumber: '7',
      seriesDescription: 'test',
      imagePositionPatient: [-162.7, -180, 22],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      pixelSpacing: [0.703125, 0.703125],
      sliceThickness: 5,
      windowCenter: 40,
      windowWidth: 350,
      studyInstanceUid: '1.2.826.0.1.3680043.10.1337.100.1',
      seriesInstanceUid: '1.2.826.0.1.3680043.10.1337.100.1.5',
      sopInstanceUid: '1.2.826.0.1.3680043.10.1337.100.1.5.6',
      frameOfReferenceUid: '1.2.826.0.1.3680043.10.1337.100.1.5.6.7',
    },
  });
  assert.strictEqual(info.components, 1);
  assert.deepStrictEqual(warnings, []);
  const v = verifyDicom(buffer);
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.hasPixelDataTag, true);
  assert.strictEqual(buffer.toString('ascii', 128, 132), 'DICM');
  // 元数据齐全时不应报缺 PixelSpacing / ImagePositionPatient
  assert.ok(!warnings.some((w) => w.includes('PixelSpacing')));
});

test('缺少空间信息时给出 warnings 而不是静默产出', () => {
  const jpeg = fs.readFileSync(path.join(FIX, 'sample-gray.jpg'));
  const { warnings } = buildSecondaryCapture({ jpeg, meta: { modality: 'CT' } });
  assert.ok(warnings.some((w) => w.includes('PixelSpacing')));
  assert.ok(warnings.some((w) => w.includes('ImagePositionPatient')));
  assert.ok(warnings.some((w) => w.includes('StudyInstanceUID')));
});

test('verifyDicom 拒绝坏文件', () => {
  assert.strictEqual(verifyDicom(Buffer.alloc(10)).ok, false);
  assert.strictEqual(verifyDicom(Buffer.alloc(200)).ok, false);
});

/* ------------------------------ 登记表 ------------------------------ */

test('matchHost 支持精确与通配', () => {
  assert.strictEqual(matchHost('pacs.example.cn', 'pacs.example.cn'), true);
  assert.strictEqual(matchHost('*.example.cn', 'a.example.cn'), true);
  assert.strictEqual(matchHost('*.example.cn', 'example.cn'), false);
  assert.strictEqual(matchHost('pacs.example.cn', 'other.example.cn'), false);
  assert.strictEqual(matchHost('PACS.Example.CN', 'pacs.example.cn'), true);
});

test('hostOf 兼容带协议、不带协议、带路径的输入', () => {
  assert.strictEqual(hostOf('https://a.b.cn/x?y=1'), 'a.b.cn');
  assert.strictEqual(hostOf('a.b.cn'), 'a.b.cn');
  assert.strictEqual(hostOf(''), '');
});

function makeProject({ hosts, deployments = {}, vendors = ['a-vendor'] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pacsreg-'));
  fs.mkdirSync(path.join(root, 'registry'));
  fs.mkdirSync(path.join(root, 'deployments'));
  fs.writeFileSync(
    path.join(root, 'registry', 'vendors.json'),
    JSON.stringify({ version: 1, vendors: vendors.map((id) => ({ id, name: id })) })
  );
  fs.writeFileSync(path.join(root, 'registry', 'hosts.json'), JSON.stringify({ version: 1, entries: hosts }));
  for (const [slug, cfg] of Object.entries(deployments)) {
    fs.writeFileSync(path.join(root, 'deployments', `${slug}.json`), JSON.stringify(cfg));
  }
  return root;
}

test('登记表三条解析路径：deployment 优先、registry 命中、未登记需探测', () => {
  const root = makeProject({
    hosts: [
      { host: 'a.cn', vendor: 'a-vendor', confidence: 'confirmed', verifiedAt: '2026-12-01' },
      { host: 'b.cn', vendor: 'a-vendor', confidence: 'likely', verifiedAt: '2026-01-01' },
    ],
    deployments: { 'hosp-x': { vendor: 'a-vendor', baseUrl: 'https://c.cn' } },
  });
  const reg = Registry.load(root);

  const r1 = reg.resolve('https://c.cn/share?x=1');
  assert.strictEqual(r1.source, 'deployment');
  assert.strictEqual(r1.vendor, 'a-vendor');

  const r2 = reg.resolve('https://a.cn/x');
  assert.strictEqual(r2.source, 'registry');
  assert.strictEqual(r2.confidence, 'confirmed');
  assert.strictEqual(r2.needsProbe, false);

  const r3 = reg.resolve('https://unknown.cn/x');
  assert.strictEqual(r3.vendor, null);
  assert.strictEqual(r3.needsProbe, true);
});

test('过期条目降级为 stale 并要求探测', () => {
  const root = makeProject({
    hosts: [{ host: 'old.cn', vendor: 'a-vendor', confidence: 'confirmed', verifiedAt: '2020-01-01' }],
  });
  const r = Registry.load(root).resolve('https://old.cn/x');
  assert.strictEqual(r.confidence, 'stale');
  assert.strictEqual(r.needsProbe, true);
});

test('同 host 冲突条目不投票，直接要求探测', () => {
  const root = makeProject({
    hosts: [
      { host: 'dup.cn', vendor: 'a-vendor', confidence: 'likely', verifiedAt: '2026-12-01' },
      { host: 'dup.cn', vendor: 'a-vendor', confidence: 'likely', verifiedAt: '2026-12-01' },
    ],
  });
  const r = Registry.load(root).resolve('https://dup.cn/x');
  assert.strictEqual(r.needsProbe, true);
  assert.strictEqual(r.vendor, null);
  assert.match(r.reason, /冲突/);
});

test('登记表引用未注册厂商时拒绝加载', () => {
  const root = makeProject({
    hosts: [{ host: 'x.cn', vendor: 'ghost-vendor', confidence: 'likely' }],
  });
  assert.throws(() => Registry.load(root), /未注册厂商/);
});

test('confirmed 但没有 verifiedAt 被视为不一致', () => {
  const root = makeProject({
    hosts: [{ host: 'x.cn', vendor: 'a-vendor', confidence: 'confirmed' }],
  });
  assert.throws(() => Registry.load(root), /verifiedAt/);
});

/* ------------------------------ 契约校验 ------------------------------ */

test('真实适配器通过契约校验', () => {
  assert.strictEqual(validateAdapter(efilm), true);
});

test('能力声明与实际方法不一致时启动即失败', () => {
  const broken = {
    ...efilm,
    id: 'broken',
    acquire: undefined, // 声明了 ui-driven 却删掉 acquire
  };
  assert.throws(() => validateAdapter(broken), (e) => {
    assert.match(e.message, /校验失败/);
    assert.ok(e.detail.problems.some((p) => p.includes('acquire')));
    return true;
  });
});

test('非法能力取值被拒绝', () => {
  const bad = { ...efilm, id: 'bad', capabilities: { ...efilm.capabilities, acquire: 'telepathy' } };
  assert.throws(() => validateAdapter(bad), /不是合法取值/);
});

test('模板适配器的能力声明自洽', () => {
  // 模板故意只有声明、不实现 open 等，但结构必须合法
  assert.doesNotThrow(() => {
    const probeOnly = { ...template, open: async () => ({}) };
    validateAdapter(probeOnly);
  });
});

/* -------------------- 奇数长度 JPEG 的偶数补齐 -------------------- */

test('奇数长度 JPEG：补齐到偶数并标记 flag，不产生逐帧警告', () => {
  const jpeg = fs.readFileSync(path.join(FIX, 'sample-gray.jpg'));
  const odd = Buffer.concat([jpeg, Buffer.from([0x00])]);
  assert.strictEqual(odd.length % 2, 1, '构造失败：应为奇数长度');

  const r = buildSecondaryCapture({
    jpeg: odd,
    meta: {
      modality: 'CT',
      studyDate: '20200101',
      studyInstanceUid: '1.2.826.0.1.3680043.10.1337.1',
      seriesInstanceUid: '1.2.826.0.1.3680043.10.1337.2',
      sopInstanceUid: '1.2.826.0.1.3680043.10.1337.3',
      imagePositionPatient: [0, 0, 0],
      imageOrientationPatient: [1, 0, 0, 0, 1, 0],
      pixelSpacing: [0.7, 0.7],
    },
  });
  assert.strictEqual(r.flags.paddedFragment, true);
  assert.ok(!r.warnings.some((w) => w.includes('填充')), '填充应通过 flag 上报，不能产生逐帧警告');
  assert.strictEqual(verifyDicom(r.buffer).ok, true);
});

test('偶数长度 JPEG 不触发填充标记', () => {
  const jpeg = fs.readFileSync(path.join(FIX, 'sample-gray.jpg'));
  assert.strictEqual(jpeg.length % 2, 0);
  const r = buildSecondaryCapture({ jpeg, meta: { modality: 'CT' } });
  assert.strictEqual(r.flags.paddedFragment, false);
});
