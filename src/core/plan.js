'use strict';

/**
 * 任务规划：把 discover 出来的 Study/Series 变成可执行的序列计划。
 *
 * 为什么按「序列」而不是按「每一帧」规划：
 * - 有的平台能直接给出层数（api 类），有的根本不知道（ui-driven 懒加载，缩略图数字还不可信）
 * - 统一成"逐帧向后取，直到适配器返回 null 为止"，两种都能跑
 */

const { AdapterError } = require('./errors');

/** 单序列最多尝试多少帧，防止适配器缺陷导致死循环 */
const HARD_MAX_FRAMES = 5000;

/**
 * @param {Array<object>} studies discover() 的返回
 * @param {{seriesNumbers?: Array<string|number>, maxFramesPerSeries?: number}} [options]
 * @returns {{series: Array<object>, warnings: string[]}}
 */
function planSeries(studies, options = {}) {
  const warnings = [];
  if (!Array.isArray(studies) || !studies.length) {
    throw new AdapterError('CAPTURE_EMPTY', 'discover() 没有返回任何检查');
  }

  const wanted = normalizeSeriesFilter(options.seriesNumbers);
  const out = [];

  for (const study of studies) {
    if (!study || !Array.isArray(study.series)) {
      warnings.push('跳过格式异常的 study（缺少 series 数组）');
      continue;
    }
    for (const series of study.series) {
      if (!series || !series.seriesUid) {
        warnings.push('跳过缺少 seriesUid 的序列');
        continue;
      }
      const num = series.seriesNumber === undefined || series.seriesNumber === null ? null : String(series.seriesNumber).trim();

      if (wanted && num !== null && !wanted.has(num)) continue;
      if (wanted && num === null) {
        // 没有序列号时无法按号筛选，保留并提示
        warnings.push(`序列 ${series.seriesUid} 没有序列号，已保留`);
      }

      out.push({
        studyUid: study.studyUid || null,
        seriesUid: String(series.seriesUid),
        seriesNumber: num,
        description: cleanDescription(series.description),
        expectedCount: Number.isFinite(series.imageCount) ? series.imageCount : null,
        maxFrames: options.maxFramesPerSeries || HARD_MAX_FRAMES,
        adapterRef: series.adapterRef || {},
        sortKey: series.sortKey,
      });
    }
  }

  if (!out.length) {
    if (wanted) {
      throw new AdapterError(
        'CAPTURE_EMPTY',
        `按 --series 筛选后没有剩余序列（筛选值：${[...wanted].join(',')}）`
      );
    }
    throw new AdapterError('CAPTURE_EMPTY', '没有可下载的序列');
  }

  // 序列按序列号排序，没有号的排最后
  out.sort((a, b) => {
    const na = a.seriesNumber === null ? Infinity : Number(a.seriesNumber);
    const nb = b.seriesNumber === null ? Infinity : Number(b.seriesNumber);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    if (na !== nb) return Number.isFinite(na) ? -1 : 1;
    return String(a.seriesUid).localeCompare(String(b.seriesUid));
  });

  return { series: out, warnings };
}

function normalizeSeriesFilter(input) {
  if (!input) return null;
  const arr = Array.isArray(input) ? input : String(input).split(',');
  const set = new Set(
    arr
      .map((x) => String(x).trim())
      .filter(Boolean)
      .map((x) => String(Number(x)))
  );
  return set.size ? set : null;
}

function cleanDescription(desc) {
  if (!desc) return '';
  return String(desc).replace(/\s+/g, ' ').trim().slice(0, 80);
}

module.exports = { planSeries, normalizeSeriesFilter, HARD_MAX_FRAMES };
