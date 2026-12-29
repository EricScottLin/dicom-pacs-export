'use strict';

/**
 * 适配器契约校验：声明即校验。
 *
 * 核心理由：适配器作者最容易犯的错是"能力声明和实际实现对不上"——
 * 声明了 ui-driven 却没有 acquire，或者声明 crypto:page-fn 但没有 decode。
 * 这类错误不应该等到下载到一半才炸，启动时就该拒绝。
 */

const { AdapterError } = require('./errors');

const CAPABILITY_VALUES = {
  auth: ['none', 'share-link', 'login-form', 'bearer', 'basic', 'dimse-ae', 'manual'],
  discover: ['api', 'dom', 'ui', 'dicomweb', 'dimse', 'none'],
  acquire: ['api', 'ui-driven', 'wado', 'dimse-cget'],
  crypto: ['none', 'page-fn', 'wrapped-key', 'client-cert'],
  payload: ['dicom', 'jpeg', 'jpeg2000', 'png', 'pdf', 'mixed'],
  metaSource: ['dicom-tag', 'separate-response', 'inline', 'none'],
  paging: ['none', 'offset', 'cursor', 'lazy'],
};

/**
 * 根据能力声明推导必需的方法。
 * @param {object} caps
 * @returns {string[]}
 */
function requiredMethods(caps) {
  const req = new Set(['open']);
  if (caps.acquire === 'ui-driven') req.add('acquire');
  if (caps.acquire === 'api' || caps.acquire === 'wado' || caps.acquire === 'dimse-cget') req.add('acquire');
  if (caps.crypto === 'page-fn' || caps.crypto === 'wrapped-key') req.add('decode');
  if (caps.discover !== 'none') req.add('discover');
  return [...req];
}

/**
 * 校验适配器对象，不合格直接抛 ADAPTER_INVALID。
 * @param {object} adapter
 * @param {{vendorDirExists?: (id:string)=>boolean}} [opts]
 */
function validateAdapter(adapter, opts = {}) {
  const problems = [];

  if (!adapter || typeof adapter !== 'object') {
    throw new AdapterError('ADAPTER_INVALID', '适配器必须导出对象');
  }
  if (!adapter.id) problems.push('缺少 id');
  if (!Number.isInteger(adapter.contract)) problems.push('缺少 contract（契约版本号，整数）');
  if (adapter.contract !== undefined && adapter.contract !== 1) {
    problems.push(`contract=${adapter.contract} 与当前框架版本 1 不兼容`);
  }
  if (!adapter.capabilities || typeof adapter.capabilities !== 'object') {
    problems.push('缺少 capabilities');
    throw new AdapterError('ADAPTER_INVALID', '适配器声明不合法', { problems });
  }

  const caps = adapter.capabilities;
  for (const [key, allowed] of Object.entries(CAPABILITY_VALUES)) {
    if (caps[key] === undefined) {
      problems.push(`capabilities.${key} 未声明`);
    } else if (!allowed.includes(caps[key])) {
      problems.push(`capabilities.${key}='${caps[key]}' 不是合法取值（可选：${allowed.join(' / ')}）`);
    }
  }
  if (typeof caps.needsHuman !== 'boolean') {
    problems.push('capabilities.needsHuman 必须是布尔值');
  }

  const required = requiredMethods(caps);
  for (const m of required) {
    if (typeof adapter[m] !== 'function') {
      problems.push(`声明了 ${describeCap(caps, m)}，但缺少方法 ${m}()`);
    }
  }

  if (opts.vendorDirExists && !opts.vendorDirExists(adapter.id)) {
    problems.push(`找不到适配器目录 src/vendors/${adapter.id}`);
  }

  // 密钥不得硬编码（粗检，防止明显违规）
  const src = typeof adapter.toString === 'function' ? adapter.toString() : '';
  if (/BEGIN (RSA )?(PUBLIC|PRIVATE) KEY/.test(src)) {
    problems.push('适配器源码里出现 PEM 格式密钥，密钥必须从运行时读取');
  }

  if (problems.length) {
    throw new AdapterError(
      'ADAPTER_INVALID',
      `适配器 ${adapter.id || '?'} 校验失败：${problems.join('；')}`,
      { problems }
    );
  }
  return true;
}

function describeCap(caps, method) {
  if (method === 'acquire') return `acquire:'${caps.acquire}'`;
  if (method === 'decode') return `crypto:'${caps.crypto}'`;
  if (method === 'discover') return `discover:'${caps.discover}'`;
  return method;
}

module.exports = { validateAdapter, requiredMethods, CAPABILITY_VALUES };
