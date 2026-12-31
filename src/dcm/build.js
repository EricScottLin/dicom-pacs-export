'use strict';

/**
 * 把"渲染过的 JPEG + 层信息"封装成 Part 10 DICOM（Secondary Capture）。
 *
 * 为什么需要：很多云影像平台只给查看器渲染出来的 JPEG。有了元数据（层位置、
 * 像素间距、层厚），就能让它变成合法 DICOM，进 RadiAnt / 3D Slicer / Horos。
 *
 * **必须诚实**：封装后像素是 8 位渲染图，不是原始 HU。因此：
 * - SOPClass 用 Secondary Capture，ImageType 标 DERIVED\SECONDARY
 * - RescaleSlope/Intercept 归一，Window 设为恒等（不再二次窗宽窗位）
 * - 原始窗宽窗位与源 SOP UID 写进私有标签，可追溯
 * - ImageComments 明确写"rendered，不可用于定量"
 */

const crypto = require('node:crypto');
const { AdapterError } = require('../core/errors');

const TS_EXPLICIT_VR_LE = '1.2.840.10008.1.2.1';
const TS_JPEG_BASELINE = '1.2.840.10008.1.2.4.50';
const SOP_SC = '1.2.840.10008.5.1.4.1.1.7'; // Secondary Capture Image Storage
const IMPL_CLASS_UID = '1.2.826.0.1.3680043.10.1337.1';
const IMPL_VERSION = 'PACS_EXPORT_0_1';
const PRIVATE_CREATOR = 'PACS-EXPORT 0.1';

/** 长 VR：占 2 字节保留 + 4 字节长度 */
const LONG_VR = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'UC', 'UN', 'UR', 'UT']);
/** 用 0x00 补齐的 VR，其余用空格 */
const NULL_PAD_VR = new Set(['UI', 'OB', 'UN']);

function padEven(buf, padByte) {
  return buf.length % 2 === 0 ? buf : Buffer.concat([buf, Buffer.from([padByte])]);
}

/** 生成一个标准 DICOM UID（2.25 前缀，UUID 派生） */
function newUid() {
  const b = crypto.randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return '2.25.' + BigInt('0x' + hex).toString();
}

/**
 * 编码一个数据元素。
 * @param {number} g group
 * @param {number} e element
 * @param {string} vr
 * @param {string|number|Buffer} value
 */
function encodeElement(g, e, vr, value) {
  let valBuf;
  if (vr === 'US') {
    valBuf = Buffer.alloc(2);
    valBuf.writeUInt16LE(Number(value) | 0, 0);
  } else if (vr === 'UL') {
    valBuf = Buffer.alloc(4);
    valBuf.writeUInt32LE(Number(value) >>> 0, 0);
  } else if (Buffer.isBuffer(value)) {
    valBuf = value;
  } else {
    const s = String(value);
    valBuf = Buffer.from(s, 'ascii');
    if (NULL_PAD_VR.has(vr)) {
      if (valBuf.length % 2) valBuf = Buffer.concat([valBuf, Buffer.from([0x00])]);
    } else if (valBuf.length % 2) {
      valBuf = Buffer.concat([valBuf, Buffer.from(' ')]);
    }
  }

  if (LONG_VR.has(vr)) {
    const h = Buffer.alloc(12);
    h.writeUInt16LE(g, 0);
    h.writeUInt16LE(e, 2);
    h.write(vr, 4, 'ascii');
    h.writeUInt16LE(0, 6); // reserved
    h.writeUInt32LE(valBuf.length, 8);
    return Buffer.concat([h, valBuf]);
  }
  const h = Buffer.alloc(8);
  h.writeUInt16LE(g, 0);
  h.writeUInt16LE(e, 2);
  h.write(vr, 4, 'ascii');
  h.writeUInt16LE(valBuf.length, 6);
  return Buffer.concat([h, valBuf]);
}

/** 未定义长度元素头（封装像素数据用） */
function encodeUndefinedElement(g, e, vr) {
  const h = Buffer.alloc(12);
  h.writeUInt16LE(g, 0);
  h.writeUInt16LE(e, 2);
  h.write(vr, 4, 'ascii');
  h.writeUInt16LE(0, 6);
  h.writeUInt32LE(0xffffffff, 8);
  return h;
}

/** Item 头 (FFFE,E000/FFFE,E0DD) */
function encodeItem(e, length) {
  const h = Buffer.alloc(8);
  h.writeUInt16LE(0xfffe, 0);
  h.writeUInt16LE(e, 2);
  h.writeUInt32LE(length >>> 0, 8 - 4);
  return h;
}

/**
 * 从 JPEG 字节里读尺寸与分量数（不依赖第三方解码库）。
 * 支持 SOF0/1/2/3/5/6/7/9/10/11/13/14/15 全系列。
 */
function parseJpeg(buf) {
  if (!buf || buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) {
    throw new AdapterError('DECODE_FAILED', '不是合法 JPEG（缺少 SOI）');
  }
  const SOF = new Set([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf]);
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) {
      i++;
      continue;
    }
    const marker = buf[i + 1];
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2;
      continue;
    }
    const segLen = buf.readUInt16BE(i + 2);
    if (SOF.has(marker)) {
      if (i + 9 > buf.length) break;
      const precision = buf[i + 4];
      const height = buf.readUInt16BE(i + 5);
      const width = buf.readUInt16BE(i + 7);
      const components = buf[i + 9];
      return { width, height, precision, components, marker: '0x' + marker.toString(16) };
    }
    i += 2 + segLen;
  }
  throw new AdapterError('DECODE_FAILED', 'JPEG 里找不到 SOF 段，无法确定尺寸');
}

/** 把 DS 数值数组格式化成合法 DS 字符串 */
function ds(values) {
  return values
    .map((v) => {
      if (v === null || v === undefined || v === '') return '';
      const n = Number(v);
      if (!Number.isFinite(n)) return '';
      return String(Number(n.toFixed(6)));
    })
    .filter((s) => s !== '')
    .join('\\');
}

/**
 * 构建 Part 10 DICOM。
 * @param {{jpeg: Buffer, meta: object, dir?: string, options?: object}} args
 * @returns {{buffer: Buffer, warnings: string[]}}
 */
function buildSecondaryCapture({ jpeg, meta = {}, dir = '', options = {} }) {
  if (!Buffer.isBuffer(jpeg)) throw new AdapterError('DECODE_FAILED', 'jpeg 必须是 Buffer');
  const info = parseJpeg(jpeg);
  const warnings = [];

  const color = info.components >= 3;
  const keepPhi = !!options.keepPhi;
  const sopInstanceUid = meta.derivedSopInstanceUid || newUid();
  const studyUid = meta.studyInstanceUid || newUid();
  const seriesUid = meta.seriesInstanceUid || newUid();

  if (!meta.studyInstanceUid) warnings.push('源数据缺少 StudyInstanceUID，已生成新 UID');
  if (!meta.seriesInstanceUid) warnings.push('源数据缺少 SeriesInstanceUID，已生成新 UID');
  if (!meta.pixelSpacing) warnings.push('缺少 PixelSpacing，定量测量不可用');
  if (!meta.imagePositionPatient) warnings.push('缺少 ImagePositionPatient，空间定位不可靠');

  /** @type {Array<{g:number,e:number,vr:string,value:any}>} */
  const els = [];
  const add = (g, e, vr, value) => {
    if (value === undefined || value === null || value === '') return;
    els.push({ g, e, vr, value });
  };

  // --- 患者组（默认不写 PHI）---
  if (keepPhi) {
    add(0x0010, 0x0010, 'PN', meta.patientName);
    add(0x0010, 0x0020, 'LO', meta.patientId);
    add(0x0010, 0x0030, 'DA', meta.patientBirthday);
    add(0x0010, 0x0040, 'CS', meta.patientSex);
  }

  // --- 检查/序列/实例 ---
  add(0x0008, 0x0008, 'CS', color ? 'DERIVED\\SECONDARY' : 'DERIVED\\SECONDARY');
  add(0x0008, 0x0016, 'UI', SOP_SC);
  add(0x0008, 0x0018, 'UI', sopInstanceUid);
  add(0x0008, 0x0020, 'DA', meta.studyDate);
  add(0x0008, 0x0030, 'TM', meta.studyTime);
  add(0x0008, 0x0060, 'CS', meta.modality || 'OT');
  // 产物是我们生成的 Secondary Capture，Manufacturer 应指创建者而不是源设备；
  // 源设备厂商写进私有标签保留可追溯性。
  add(0x0008, 0x0070, 'LO', 'dicom-pacs-export');
  add(0x0008, 0x103E, 'LO', meta.seriesDescription);
  add(0x0020, 0x000D, 'UI', studyUid);
  add(0x0020, 0x000E, 'UI', seriesUid);
  add(0x0020, 0x0011, 'IS', meta.seriesNumber);
  add(0x0020, 0x0013, 'IS', meta.instanceNumber);
  add(0x0020, 0x0032, 'DS', Array.isArray(meta.imagePositionPatient) ? ds(meta.imagePositionPatient) : meta.imagePositionPatient);
  add(0x0020, 0x0037, 'DS', Array.isArray(meta.imageOrientationPatient) ? ds(meta.imageOrientationPatient) : meta.imageOrientationPatient);
  add(0x0020, 0x0052, 'UI', meta.frameOfReferenceUid);
  add(0x0020, 0x4000, 'LT', 'Rendered image exported by pacs-export; NOT for quantitative use'.slice(0, 200));
  add(0x0018, 0x0050, 'DS', meta.sliceThickness);
  add(0x0018, 0x0088, 'DS', meta.sliceThickness);

  // --- 图像像素描述 ---
  add(0x0028, 0x0002, 'US', color ? 3 : 1);
  add(0x0028, 0x0004, 'CS', color ? 'YBR_FULL_422' : 'MONOCHROME2');
  if (color) add(0x0028, 0x0006, 'US', 0);
  add(0x0028, 0x0010, 'US', info.height);
  add(0x0028, 0x0008, 'IS', '1'); // NumberOfFrames
  add(0x0028, 0x0011, 'US', info.width);
  add(0x0028, 0x0030, 'DS', Array.isArray(meta.pixelSpacing) ? ds(meta.pixelSpacing) : meta.pixelSpacing);
  add(0x0028, 0x0100, 'US', 8);
  add(0x0028, 0x0101, 'US', 8);
  add(0x0028, 0x0102, 'US', 7);
  add(0x0028, 0x0103, 'US', 0);
  add(0x0028, 0x1052, 'DS', '0');
  add(0x0028, 0x1053, 'DS', '1');
  // 恒等窗：像素已经渲染过，不再二次加窗
  add(0x0028, 0x1050, 'DS', '128');
  add(0x0028, 0x1051, 'DS', '256');

  // --- 私有标签：可追溯原始信息 ---
  add(0x0099, 0x0010, 'LO', PRIVATE_CREATOR);
  add(0x0099, 0x1001, 'LO', meta.sopInstanceUid);
  add(0x0099, 0x1002, 'DS', meta.windowCenter !== undefined ? String(meta.windowCenter) : '');
  add(0x0099, 0x1003, 'DS', meta.windowWidth !== undefined ? String(meta.windowWidth) : '');
  add(0x0099, 0x1004, 'LO', 'rendered-jpeg');
  add(0x0099, 0x1005, 'LO', meta.manufacturer);

  // 排序（DICOM 不强制，但按标签升序最稳）
  els.sort((a, b) => (a.g << 16 | a.e) - (b.g << 16 | b.e));

  const datasetParts = els.map((x) => encodeElement(x.g, x.e, x.vr, x.value));

  // --- 封装像素数据（JPEG 必须用未定义长度 + Item 结构）---
  // DICOM PS3.5：封装像素数据的 Item Length 必须是偶数。
  // JPEG 码流长度为奇数时，在 EOI 之后补一个 0x00（解码器会忽略），不能改写码流本身。
  const padded = jpeg.length % 2 !== 0;
  const fragment = padded ? Buffer.concat([jpeg, Buffer.from([0x00])]) : jpeg;

  const pixelFragments = Buffer.concat([
    encodeUndefinedElement(0x7fe0, 0x0010, 'OB'),
    encodeItem(0xe000, 0), // Basic Offset Table（单帧留空即可）
    encodeItem(0xe000, fragment.length),
    fragment,
  ]);
  const seqDelim = encodeItem(0xe0dd, 0);
  const pixelPart = Buffer.concat([pixelFragments, seqDelim]);
  datasetParts.push(pixelPart);

  const dataset = Buffer.concat(datasetParts);

  // --- File Meta Information（始终 explicit VR LE）---
  const metaEls = [
    encodeElement(0x0002, 0x0001, 'OB', Buffer.from([0x00, 0x01])),
    encodeElement(0x0002, 0x0002, 'UI', SOP_SC),
    encodeElement(0x0002, 0x0003, 'UI', sopInstanceUid),
    encodeElement(0x0002, 0x0010, 'UI', TS_JPEG_BASELINE),
    encodeElement(0x0002, 0x0012, 'UI', IMPL_CLASS_UID),
    encodeElement(0x0002, 0x0013, 'SH', IMPL_VERSION),
  ];
  const metaBody = Buffer.concat(metaEls);
  const groupLength = encodeElement(0x0002, 0x0000, 'UL', metaBody.length);

  const preamble = Buffer.alloc(128, 0);
  const dicm = Buffer.from('DICM', 'ascii');
  const buffer = Buffer.concat([preamble, dicm, groupLength, metaBody, dataset]);

  return {
    buffer,
    warnings,
    flags: { paddedFragment: padded },
    sopInstanceUid,
    transferSyntax: TS_JPEG_BASELINE,
    info,
  };
}

/** 轻量校验：preamble + DICM + meta 组长度 + 关键标签存在性 */
function verifyDicom(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 132) {
    return { ok: false, reason: '文件过短' };
  }
  if (buf.toString('ascii', 128, 132) !== 'DICM') {
    return { ok: false, reason: '缺少 DICM 魔数' };
  }
  // 解析 (0002,0000) 组长度
  if (buf.readUInt16LE(132) !== 0x0002 || buf.readUInt16LE(134) !== 0x0000) {
    return { ok: false, reason: 'File Meta 第一个元素不是 (0002,0000)' };
  }
  if (buf.toString('ascii', 136, 138) !== 'UL') {
    return { ok: false, reason: '(0002,0000) 的 VR 不是 UL' };
  }
  const metaLen = buf.readUInt32LE(140);
  const metaEnd = 144 + metaLen;
  if (metaEnd > buf.length) return { ok: false, reason: 'File Meta 长度越界' };

  const hasPixel = buf.includes(Buffer.from([0xe0, 0x7f, 0x10, 0x00]));
  return {
    ok: true,
    metaLength: metaLen,
    datasetBytes: buf.length - metaEnd,
    hasPixelDataTag: hasPixel,
  };
}

module.exports = {
  buildSecondaryCapture,
  parseJpeg,
  verifyDicom,
  newUid,
  ds,
  TS_EXPLICIT_VR_LE,
  TS_JPEG_BASELINE,
  SOP_SC,
};
