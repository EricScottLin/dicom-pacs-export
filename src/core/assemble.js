'use strict';

/**
 * 排序、去重、命名。
 *
 * 排序不能只靠 instanceNumber：不同厂商对层序的定义不一致，
 * 有的 instanceNumber 与空间位置反向。所以优先用
 * imagePositionPatient 在层法向量上的投影排序，退而求其次才用 instanceNumber。
 */

const crypto = require('node:crypto');

/** 行方向 × 列方向 = 层法向量 */
function sliceNormal(iop) {
  if (!Array.isArray(iop) || iop.length < 6) return null;
  const [rx, ry, rz, cx, cy, cz] = iop.map(Number);
  if ([rx, ry, rz, cx, cy, cz].some((v) => !Number.isFinite(v))) return null;
  const n = [ry * cz - rz * cy, rz * cx - rx * cz, rx * cy - ry * cx];
  const len = Math.hypot(...n);
  if (!len) return null;
  return n.map((v) => v / len);
}

/** 层位置：位置向量在法向量上的投影 */
function slicePosition(meta) {
  if (!meta) return null;
  const pos = meta.imagePositionPatient;
  if (!Array.isArray(pos) || pos.length < 3) return null;
  const n = sliceNormal(meta.imageOrientationPatient);
  if (!n) return null;
  return Number(pos[0]) * n[0] + Number(pos[1]) * n[1] + Number(pos[2]) * n[2];
}

function contentHash(bytes) {
  return crypto.createHash('sha1').update(bytes).digest('hex');
}

/**
 * 去重：同一序列里内容完全相同的帧只保留一份（懒加载会重复吐同一张）。
 * @returns {{frames: object[], dropped: number}}
 */
function dedupeFrames(frames) {
  const seen = new Set();
  const out = [];
  let dropped = 0;
  for (const f of frames) {
    const h = f.contentHash || (f.bytes ? contentHash(f.bytes) : null);
    if (!h) {
      out.push(f);
      continue;
    }
    const key = `${f.seriesUid || ''}/${h}`;
    if (seen.has(key)) {
      dropped++;
      continue;
    }
    seen.add(key);
    out.push({ ...f, contentHash: h });
  }
  return { frames: out, dropped };
}

/**
 * 排序：投影位置优先，其次 instanceNumber，再其次保持原顺序。
 * @returns {object[]} 新数组
 */
function sortFrames(frames) {
  return frames
    .map((f, i) => ({ f, i, pos: slicePosition(f.meta), num: instanceNumber(f.meta) }))
    .sort((a, b) => {
      if (a.pos !== null && b.pos !== null && a.pos !== b.pos) return a.pos - b.pos;
      if (a.pos === null && b.pos !== null) return 1;
      if (a.pos !== null && b.pos === null) return -1;
      if (a.num !== null && b.num !== null && a.num !== b.num) return a.num - b.num;
      return a.i - b.i;
    })
    .map((x) => x.f);
}

function instanceNumber(meta) {
  if (!meta) return null;
  const v = Number(meta.instanceNumber);
  return Number.isFinite(v) ? v : null;
}

/** 去掉路径分隔符与不可见字符，限制长度 */
function safeName(input, fallback = 'unnamed', maxLen = 60) {
  const s = String(input === undefined || input === null ? '' : input)
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, maxLen);
  return s || fallback;
}

/** 检查层目录名：<studyDate>_<modality>_<studyUid 后 6 位> */
function studyFolderName(meta, studyUid) {
  const date = safeName((meta && meta.studyDate) || 'unknown-date', 'unknown-date', 12);
  const modality = safeName((meta && meta.modality) || 'OT', 'OT', 8);
  const tail = uidTail(studyUid || (meta && meta.studyInstanceUid), 6);
  return `${date}_${modality}_${tail}`;
}

/** 序列目录名：SE<号>_<描述> */
function seriesFolderName(series, meta) {
  const num = series.seriesNumber || (meta && meta.seriesNumber) || '0';
  const desc = safeName(series.description || (meta && meta.seriesDescription) || 'series', 'series', 40);
  return `SE${safeName(num, '0', 6)}_${desc}`;
}

/** 文件名：IM<4位序>_<SOP UID 后 8 位>.<ext> */
function frameFileName(order, meta, ext) {
  const idx = String(order).padStart(4, '0');
  const tail = uidTail(meta && meta.sopInstanceUid, 8);
  return `IM${idx}_${tail}.${ext}`;
}

function uidTail(uid, n = 8) {
  if (!uid) return 'unknown';
  const clean = String(uid).replace(/[^0-9.]/g, '');
  const parts = clean.split('.').filter(Boolean);
  const tail = parts.slice(-2).join('');
  return safeName(tail.slice(-n) || clean.slice(-n) || 'unknown', 'unknown', n + 4);
}

module.exports = {
  sliceNormal,
  slicePosition,
  contentHash,
  dedupeFrames,
  sortFrames,
  safeName,
  studyFolderName,
  seriesFolderName,
  frameFileName,
  uidTail,
};
