'use strict';

/**
 * 流水线编排。
 *
 *   open → discover → plan → (acquire → decode)* → assemble → write → verify → report
 *
 * 职责边界：
 * - 适配器只管"怎么取"和"怎么解"
 * - core 管重试、终止、排序、去重、命名、写盘、断点续传、校验、汇总
 *
 * 重试只在 core 做，适配器里不允许写 sleep 循环。
 */

const path = require('node:path');
const { planSeries } = require('./plan');
const { dedupeFrames, sortFrames, studyFolderName, seriesFolderName, frameFileName, contentHash } = require('./assemble');
const { Progress, materialize, writeAtomic, verifyOutput } = require('./writer');
const { AdapterError } = require('./errors');

const DEFAULT_RETRY = { attempts: 3, baseDelayMs: 600 };

/**
 * @param {object} args
 * @param {object} args.adapter 已通过契约校验的适配器
 * @param {object} args.openCtx 传给 adapter.open 的上下文（page/ui/capture 等）
 * @param {string} args.outDir 输出目录
 * @param {object} [args.options] { seriesNumbers, format, keepPhi, query, maxFramesPerSeries }
 * @param {object} [args.hooks] { log, sleep, now }
 */
async function run({ adapter, openCtx, outDir, options = {}, hooks = {} }) {
  const log = hooks.log || (() => {});
  const sleep = hooks.sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const now = hooks.now || (() => Date.now());
  const retry = { ...DEFAULT_RETRY, ...(options.retry || {}) };

  const startedAt = now();
  const warnings = [];
  const problems = [];
  const seriesReports = [];
  let session = null;

  const withRetry = async (fn, label) => {
    let lastErr = null;
    for (let attempt = 1; attempt <= retry.attempts; attempt++) {
      try {
        return await fn();
      } catch (e) {
        lastErr = e;
        const err = e instanceof AdapterError ? e : null;
        const retryable = err ? err.retryable : false;
        if (err && err.fatal) throw err;
        if (!retryable || attempt === retry.attempts) break;
        const delay = retry.baseDelayMs * attempt;
        log(`${label} 第 ${attempt} 次失败（${err ? err.code : e.message}），${delay}ms 后重试`, 'warn');
        await sleep(delay);
      }
    }
    throw lastErr;
  };

  try {
    log(`打开会话（${adapter.id}）…`);
    session = await adapter.open(openCtx);

    log('读取检查与序列列表…');
    const studies = await adapter.discover(session, options.query || {});
    const planned = planSeries(studies, options);
    for (const w of planned.warnings) warnings.push(w);

    log(`共 ${planned.series.length} 个序列待处理`);

    const progress = Progress.load(outDir);

    let studyFolder = null;
    let totalAcquired = 0;

    for (const series of planned.series) {
      const label = `序列 ${series.seriesNumber || '?'}（${series.description || '无描述'}）`;
      log(`\n${label} 开始`);

      const frames = [];
      let acquireFailed = 0;

      for (let i = 0; i < series.maxFrames; i++) {
        let frame;
        try {
          frame = await withRetry(
            () => adapter.acquire(session, toTask(series, i)),
            `${label} 第 ${i + 1} 帧`
          );
        } catch (e) {
          if (e instanceof AdapterError && e.fatal) throw e;
          acquireFailed++;
          problems.push(`${label} 第 ${i + 1} 帧取数失败：${e.message}`);
          break;
        }
        if (!frame) break; // 适配器表示该序列已无更多帧

        if (adapter.decode) {
          frame = await withRetry(() => adapter.decode(frame, openCtx), `${label} 第 ${i + 1} 帧解码`);
        }
        if (!frame || !frame.bytes) {
          warnings.push(`${label} 第 ${i + 1} 帧没有数据，已跳过`);
          continue;
        }
        frame.seriesUid = frame.seriesUid || series.seriesUid;
        frames.push(frame);
        totalAcquired++;
      }

      if (!frames.length) {
        problems.push(`${label} 未取到任何影像`);
        seriesReports.push({ ...seriesSummary(series), frames: 0, written: 0, skipped: 0 });
        log(`${label} 未取到影像`);
        continue;
      }

      // 适配器可以在 session.meta 里留下采集诊断（例如"截获范围可能混入其他序列"）
      const diag = session && session.meta && session.meta.lastPrefetchDiag;
      if (diag && diag.scopingSuspected) {
        problems.push(
          `${label} 采集范围可疑：截获 ${diag.captured} 帧、元数据 ${diag.metadata} 条、` +
            `其中属于本序列 ${diag.matchedSeries} 条。影像可能混入了其他序列，结果不可直接采信。`
        );
      }

      const deduped = dedupeFrames(frames);
      const sorted = sortFrames(deduped.frames);
      if (deduped.dropped) log(`${label} 去重丢弃 ${deduped.dropped} 帧重复数据`);

      if (!studyFolder) {
        studyFolder = studyFolderName(sorted[0].meta, series.studyUid);
      }
      const seriesFolder = seriesFolderName(series, sorted[0].meta);
      const relDir = path.join(studyFolder, seriesFolder);

      let written = 0;
      let skipped = 0;
      let paddedFragments = 0;
      const writtenPaths = [];

      for (let i = 0; i < sorted.length; i++) {
        const frame = sorted[i];
        const hash = frame.contentHash || contentHash(frame.bytes);
        const key = `${series.seriesUid}/${hash}`;

        if (progress.has(key)) {
          skipped++;
          writtenPaths.push(progress.data.completed[key].path);
          continue;
        }

        let out;
        try {
          out = materialize(frame, { format: options.format, keepPhi: options.keepPhi });
        } catch (e) {
          problems.push(`${label} 第 ${i + 1} 帧无法输出：${e.message}`);
          continue;
        }
        for (const w of out.warnings) warnings.push(`${label}：${w}`);
        if (out.flags && out.flags.paddedFragment) paddedFragments++;

        const relPath = path.join(relDir, frameFileName(i + 1, frame.meta, out.ext));
        try {
          writeAtomic(path.join(outDir, relPath), out.bytes);
        } catch (e) {
          problems.push(`${label} 写盘失败：${relPath}（${e.message}）`);
          continue;
        }
        progress.add(key, relPath, out.bytes.length);
        written++;
        writtenPaths.push(relPath);
      }

      progress.save();

      const vp = verifyOutput(outDir, writtenPaths);
      for (const p of vp) problems.push(`${label} 校验：${p}`);

      seriesReports.push({
        ...seriesSummary(series),
        frames: sorted.length,
        written,
        skipped,
        deduped: deduped.dropped,
        failed: acquireFailed,
        folder: relDir,
      });
      if (paddedFragments) {
        warnings.push(
          `${label}：${paddedFragments} 帧的 JPEG 码流长度为奇数，已各补 1 字节填充以满足 DICOM 偶数长度要求`
        );
      }
      log(`${label} 完成：新增 ${written}，跳过 ${skipped}，共 ${sorted.length} 帧`);
    }

    const finishedAt = now();
    const report = {
      vendor: adapter.id,
      outDir,
      startedAt: new Date(startedAt).toISOString(),
      finishedAt: new Date(finishedAt).toISOString(),
      durationMs: finishedAt - startedAt,
      series: seriesReports,
      totals: {
        series: seriesReports.length,
        acquired: totalAcquired,
        written: seriesReports.reduce((s, r) => s + (r.written || 0), 0),
        skipped: seriesReports.reduce((s, r) => s + (r.skipped || 0), 0),
        failed: seriesReports.reduce((s, r) => s + (r.failed || 0), 0),
      },
      warnings,
      problems,
      ok: problems.length === 0,
    };
    return report;
  } finally {
    if (session && typeof adapter.close === 'function') {
      try {
        await adapter.close(session);
      } catch {
        /* 关闭失败不影响结果 */
      }
    }
  }
}

function toTask(series, index) {
  return {
    studyUid: series.studyUid,
    seriesUid: series.seriesUid,
    index,
    seriesNumber: series.seriesNumber,
    seriesDescription: series.description,
    total: series.expectedCount,
    adapterRef: series.adapterRef,
  };
}

function seriesSummary(series) {
  return {
    seriesNumber: series.seriesNumber,
    seriesUid: series.seriesUid,
    description: series.description,
  };
}

module.exports = { run, DEFAULT_RETRY };
