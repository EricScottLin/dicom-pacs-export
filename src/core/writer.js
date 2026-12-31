'use strict';

/**
 * 写盘、断点续传、DICOM 封装决策。
 *
 * 断点续传的粒度是「已完成的内容哈希」：重跑时会重新取数（无法避免，
 * 懒加载平台必须重新翻页），但已写过的文件跳过，不会重复计算封装与磁盘写。
 */

const fs = require('node:fs');
const path = require('node:path');
const { buildSecondaryCapture } = require('../dcm/build');
const { AdapterError } = require('./errors');

const PROGRESS_FILE = '.progress.json';
const PROGRESS_VERSION = 1;

class Progress {
  constructor(dir) {
    this.dir = dir;
    this.file = path.join(dir, PROGRESS_FILE);
    this.data = { version: PROGRESS_VERSION, completed: {} };
    this.dirty = false;
  }

  static load(dir) {
    const p = new Progress(dir);
    try {
      const raw = JSON.parse(fs.readFileSync(p.file, 'utf8'));
      if (raw && raw.version === PROGRESS_VERSION && raw.completed) {
        p.data = raw;
      }
    } catch {
      /* 没有或不合法就从头开始 */
    }
    return p;
  }

  /** 已写过且文件还在 */
  has(key) {
    const rec = this.data.completed[key];
    if (!rec || !rec.path) return false;
    return fs.existsSync(path.join(this.dir, rec.path));
  }

  add(key, relPath, size) {
    this.data.completed[key] = { path: relPath, size, at: new Date().toISOString() };
    this.dirty = true;
  }

  save() {
    if (!this.dirty) return;
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    fs.renameSync(tmp, this.file);
    this.dirty = false;
  }

  get count() {
    return Object.keys(this.data.completed).length;
  }
}

/**
 * 决定一帧输出成什么。
 *
 * - 源是 DICOM：原样写出，不做任何改写
 * - 源是 JPEG/PNG 且有元数据：封装成 Part 10 DICOM
 * - 源是 JPEG 但缺元数据：只能存原图，并给出警告（不能谎称是 DICOM）
 *
 * @returns {{bytes: Buffer, ext: string, warnings: string[]}}
 */
function materialize(frame, options = {}) {
  const { format = 'dicom', keepPhi = false } = options;
  const mime = String(frame.mime || '').toLowerCase();
  const warnings = [];
  const flags = {};

  if (mime.includes('dicom')) {
    return { bytes: frame.bytes, ext: 'dcm', warnings, flags };
  }

  const isJpeg = mime.includes('jpeg') || mime.includes('jpg');
  const isPng = mime.includes('png');

  if (!isJpeg && !isPng) {
    if (mime.includes('pdf')) {
      return { bytes: frame.bytes, ext: 'pdf', warnings: ['该帧是 PDF，未做任何转换'], flags };
    }
    throw new AdapterError('UNSUPPORTED', `不认识的内容类型：${frame.mime || '(空)'}`);
  }

  const ext = isPng ? 'png' : 'jpg';

  if (format === 'raw') {
    return { bytes: frame.bytes, ext, warnings, flags };
  }

  if (!frame.meta || !Object.keys(frame.meta).length) {
    warnings.push('缺少元数据，只能保存为原始图片而无法封装成 DICOM');
    return { bytes: frame.bytes, ext, warnings, flags };
  }

  // buildSecondaryCapture 目前只支持 JPEG
  if (isPng) {
    warnings.push('PNG 暂不支持封装成 DICOM，已保存为原始图片');
    return { bytes: frame.bytes, ext, warnings, flags };
  }

  const built = buildSecondaryCapture({
    jpeg: frame.bytes,
    meta: frame.meta,
    options: { keepPhi },
  });
  for (const w of built.warnings) warnings.push(w);
  if (built.flags) Object.assign(flags, built.flags);
  return { bytes: built.buffer, ext: 'dcm', warnings, flags };
}

/** 原子写入：先写临时文件再改名，避免中断留下半个文件 */
function writeAtomic(absPath, bytes) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  const tmp = `${absPath}.tmp`;
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, absPath);
}

/** 校验一个目录下的产出：文件存在、DICOM 有魔数 */
function verifyOutput(dir, relPaths) {
  const problems = [];
  for (const rel of relPaths) {
    const abs = path.join(dir, rel);
    if (!fs.existsSync(abs)) {
      problems.push(`文件缺失：${rel}`);
      continue;
    }
    if (rel.endsWith('.dcm')) {
      const fd = fs.openSync(abs, 'r');
      const buf = Buffer.alloc(132);
      try {
        fs.readSync(fd, buf, 0, 132, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (buf.toString('ascii', 128, 132) !== 'DICM') {
        problems.push(`不是合法 DICOM（缺 DICM 魔数）：${rel}`);
      }
    }
  }
  return problems;
}

module.exports = { Progress, materialize, writeAtomic, verifyOutput, PROGRESS_FILE };
