'use strict';

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { run } = require('../src/core/pipeline');
const { planSeries } = require('../src/core/plan');
const { sortFrames, dedupeFrames, sliceNormal, slicePosition } = require('../src/core/assemble');
const { Progress, verifyOutput } = require('../src/core/writer');
const { AdapterError } = require('../src/core/errors');

const FIX = path.join(__dirname, 'fixtures');
const JPEG = fs.readFileSync(path.join(FIX, 'sample-gray.jpg'));

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pacs-pipe-'));
}

/** 给 JPEG 末尾加不同长度的填充，让每帧内容不同（解码头不看尾部） */
function jpegVariant(i) {
  return Buffer.concat([JPEG, Buffer.alloc(i, 0x20)]);
}

function makeMeta({ seriesUid, seriesNumber, z, instance }) {
  return {
    sopInstanceUid: `${seriesUid}.1.${instance}`,
    seriesInstanceUid: seriesUid,
    studyInstanceUid: '1.2.840.10008.1.1',
    frameOfReferenceUid: '1.2.840.10008.1.1.1',
    instanceNumber: instance,
    imagePositionPatient: [-100, -100, z],
    imageOrientationPatient: [1, 0, 0, 0, 1, 0],
    pixelSpacing: [0.7, 0.7],
    sliceThickness: 5,
    windowCenter: 40,
    windowWidth: 350,
    modality: 'CT',
    seriesNumber,
    seriesDescription: `series-${seriesNumber}`,
    studyDate: '20200101',
  };
}

/**
 * 假适配器：
 * - 序列 2：4 帧 JPEG，其中第 4 帧与第 1 帧相同（用于测去重），位置故意乱序（用于测排序）
 * - 序列 3：2 帧 DICOM 字节（测原样落盘）
 */
function makeFakeAdapter(overrides = {}) {
  const seriesUid2 = '1.2.840.10008.5.5.2';
  const seriesUid3 = '1.2.840.10008.5.5.3';
  const series2 = [
    { z: 30, inst: 1 },
    { z: 10, inst: 2 },
    { z: 20, inst: 3 },
    { z: 30, inst: 4 }, // 与第 1 帧内容相同
  ].map((x, i) => ({
    bytes: i === 3 ? jpegVariant(1) : jpegVariant(i + 1),
    mime: 'image/jpeg',
    meta: makeMeta({ seriesUid: seriesUid2, seriesNumber: '2', z: x.z, instance: x.inst }),
  }));

  const dicomBytes = (i) => {
    const buf = Buffer.alloc(160, 0);
    buf.write('DICM', 128, 'ascii');
    buf.write(`frame-${i}`, 132, 'utf8');
    return buf;
  };
  const series3 = [0, 1].map((i) => ({
    bytes: dicomBytes(i),
    mime: 'application/dicom',
    meta: null,
  }));

  const adapter = {
    id: 'fake-adapter',
    version: '0.0.1',
    contract: 1,
    capabilities: {
      auth: 'none',
      discover: 'api',
      acquire: 'api',
      crypto: 'none',
      payload: 'mixed',
      metaSource: 'dicom-tag',
      paging: 'offset',
      needsHuman: false,
    },
    async open() {
      return { kind: 'http', meta: {} };
    },
    async discover() {
      return [
        {
          studyUid: '1.2.840.10008.1.1',
          series: [
            { seriesUid: seriesUid2, seriesNumber: '2', description: 'series-2', imageCount: null },
            { seriesUid: seriesUid3, seriesNumber: '3', description: 'series-3', imageCount: 2 },
          ],
        },
      ];
    },
    async acquire(session, task) {
      const list = task.seriesUid === seriesUid2 ? series2 : series3;
      return task.index < list.length ? { ...list[task.index], seriesUid: task.seriesUid } : null;
    },
    async close() {},
    ...overrides,
  };
  return adapter;
}

const noopSleep = async () => {};

test('流水线：完整跑通、排序、去重、封装成 DICOM', async () => {
  const outDir = tmpDir();
  const report = await run({
    adapter: makeFakeAdapter(),
    openCtx: {},
    outDir,
    hooks: { sleep: noopSleep },
  });

  assert.strictEqual(report.ok, true, JSON.stringify(report.problems));
  assert.strictEqual(report.totals.series, 2);
  // 序列 2：4 帧里 1 帧重复 → 3；序列 3：2 帧
  assert.strictEqual(report.totals.written, 5);

  const s2 = report.series.find((s) => s.seriesNumber === '2');
  assert.strictEqual(s2.frames, 3);
  assert.strictEqual(s2.deduped, 1);

  // 文件确实存在且 DICOM 与 原始 DICOM 都能被校验
  const allFiles = walk(outDir).filter((f) => !f.includes('.progress.json'));
  assert.strictEqual(allFiles.length, 5);
  const problems = verifyOutput(outDir, allFiles.map((f) => path.relative(outDir, f)));
  assert.deepStrictEqual(problems, []);

  // 序列 2 的输出都是 .dcm（JPEG 被封装），序列 3 也是 .dcm（原样）
  for (const f of allFiles) assert.ok(f.endsWith('.dcm'), `${f} 应该是 .dcm`);
});

test('流水线：断点续传，第二次全部跳过', async () => {
  const outDir = tmpDir();
  const first = await run({ adapter: makeFakeAdapter(), openCtx: {}, outDir, hooks: { sleep: noopSleep } });
  assert.strictEqual(first.totals.written, 5);

  const second = await run({ adapter: makeFakeAdapter(), openCtx: {}, outDir, hooks: { sleep: noopSleep } });
  assert.strictEqual(second.totals.written, 0);
  assert.strictEqual(second.totals.skipped, 5);
  assert.strictEqual(second.ok, true);

  const p = Progress.load(outDir);
  assert.strictEqual(p.count, 5);
});

test('流水线：--series 筛选只处理指定序列', async () => {
  const outDir = tmpDir();
  const report = await run({
    adapter: makeFakeAdapter(),
    openCtx: {},
    outDir,
    options: { seriesNumbers: '3' },
    hooks: { sleep: noopSleep },
  });
  assert.strictEqual(report.totals.series, 1);
  assert.strictEqual(report.series[0].seriesNumber, '3');
  assert.strictEqual(report.totals.written, 2);
});

test('流水线：可重试错误会被重试，不放弃', async () => {
  let calls = 0;
  const base = makeFakeAdapter();
  const adapter = {
    ...base,
    async acquire(session, task) {
      calls++;
      if (calls <= 2) throw new AdapterError('CAPTURE_TIMEOUT', '模拟超时');
      return base.acquire(session, task);
    },
  };
  const outDir = tmpDir();
  const report = await run({ adapter, openCtx: {}, outDir, hooks: { sleep: noopSleep } });
  assert.ok(calls > 2, '应该发生过重试');
  assert.strictEqual(report.ok, true, JSON.stringify(report.problems));
  assert.strictEqual(report.totals.written, 5);
});

test('流水线：致命错误立即终止并抛出', async () => {
  const base = makeFakeAdapter();
  const adapter = {
    ...base,
    async acquire() {
      throw new AdapterError('SESSION_EXPIRED', '链接失效');
    },
  };
  await assert.rejects(
    () => run({ adapter, openCtx: {}, outDir: tmpDir(), hooks: { sleep: noopSleep } }),
    (e) => e.code === 'SESSION_EXPIRED'
  );
});

test('流水线：一帧都取不到时记录问题而不是静默成功', async () => {
  const base = makeFakeAdapter();
  const adapter = { ...base, async acquire() { return null; } };
  const report = await run({ adapter, openCtx: {}, outDir: tmpDir(), hooks: { sleep: noopSleep } });
  assert.strictEqual(report.ok, false);
  assert.ok(report.problems.length >= 2);
});

/* ------------------------------ 纯函数 ------------------------------ */

test('sliceNormal：行×列得到单位法向量', () => {
  const n = sliceNormal([1, 0, 0, 0, 1, 0]);
  assert.ok(n);
  assert.ok(Math.abs(Math.hypot(...n) - 1) < 1e-9);
  // 轴向片 → 法向量应沿 z
  assert.ok(Math.abs(Math.abs(n[2]) - 1) < 1e-9);
  assert.strictEqual(sliceNormal([1, 0]), null);
  assert.strictEqual(sliceNormal(null), null);
});

test('slicePosition：位置在法向量上的投影', () => {
  const meta = { imageOrientationPatient: [1, 0, 0, 0, 1, 0], imagePositionPatient: [5, 7, -12.5] };
  assert.ok(Math.abs(Math.abs(slicePosition(meta)) - 12.5) < 1e-9);
  assert.strictEqual(slicePosition({}), null);
});

test('sortFrames：按投影位置排序，不受 instanceNumber 影响', () => {
  const frames = [
    { meta: { imageOrientationPatient: [1, 0, 0, 0, 1, 0], imagePositionPatient: [0, 0, 30], instanceNumber: 1 } },
    { meta: { imageOrientationPatient: [1, 0, 0, 0, 1, 0], imagePositionPatient: [0, 0, 10], instanceNumber: 2 } },
    { meta: { imageOrientationPatient: [1, 0, 0, 0, 1, 0], imagePositionPatient: [0, 0, 20], instanceNumber: 3 } },
  ];
  const sorted = sortFrames(frames);
  assert.deepStrictEqual(
    sorted.map((f) => Math.abs(slicePosition(f.meta))),
    [10, 20, 30]
  );
});

test('sortFrames：缺位置时退回 instanceNumber', () => {
  const frames = [{ meta: { instanceNumber: 3 } }, { meta: { instanceNumber: 1 } }, { meta: { instanceNumber: 2 } }];
  assert.deepStrictEqual(
    sortFrames(frames).map((f) => f.meta.instanceNumber),
    [1, 2, 3]
  );
});

test('dedupeFrames：内容相同的帧只留一份', () => {
  const a = { seriesUid: 's', bytes: Buffer.from('abc') };
  const b = { seriesUid: 's', bytes: Buffer.from('abc') };
  const c = { seriesUid: 's', bytes: Buffer.from('def') };
  const r = dedupeFrames([a, b, c]);
  assert.strictEqual(r.frames.length, 2);
  assert.strictEqual(r.dropped, 1);
});

test('planSeries：按序列号筛选、无号序列保留并警告', () => {
  const studies = [
    {
      studyUid: 'u',
      series: [
        { seriesUid: 'a', seriesNumber: '1', description: '' },
        { seriesUid: 'b', seriesNumber: '2', description: '' },
        { seriesUid: 'c', description: '' },
      ],
    },
  ];
  const r = planSeries(studies, { seriesNumbers: [2] });
  assert.deepStrictEqual(r.series.map((s) => s.seriesUid), ['b', 'c']);
  assert.ok(r.warnings.length > 0);
});

test('planSeries：空输入抛明确错误', () => {
  assert.throws(() => planSeries([]), /没有返回任何检查/);
  assert.throws(() => planSeries([{ studyUid: 'u', series: [] }]), /没有可下载的序列/);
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
