'use strict';

/**
 * 适配器模板。
 *
 * 复制整个目录为 src/vendors/<vendor-id>/，然后按 TODO 逐项填写。
 * 填完跑 `pacs-export doctor --adapter <vendor-id>`，契约不通过会直接报错。
 *
 * 原则：
 * - 不写盘、不排序、不去重、不重试（这些是 core 的活）
 * - 不持有任何密钥；密钥从页面运行时或信封里取
 * - 不用 setTimeout 轮询等待；用 ctx.capture.wait / ctx.ui.waitFor
 */

const { AdapterError } = require('../../core/errors');

/** @type {import('../../core/contract').Adapter} */
module.exports = {
  id: '_template',
  version: '0.0.0',
  contract: 1,

  capabilities: {
    auth: 'share-link', // TODO
    discover: 'api', // TODO
    acquire: 'api', // TODO
    crypto: 'none', // TODO
    payload: 'dicom', // TODO
    metaSource: 'dicom-tag', // TODO
    paging: 'offset', // TODO
    needsHuman: false,
  },

  /**
   * 可选。自动识别这个 URL 该不该由本适配器接管。
   * 保守给分：不认识就返回 0，不要抢别人的活。
   */
  async probe(ctx) {
    const url = String(ctx.url || '');
    if (!url.includes('CHANGE_ME')) return { score: 0, evidence: [] };
    return { score: 0.8, evidence: ['URL 命中特征路径 CHANGE_ME'] };
  },

  /**
   * 建立会话。ctx.page 由 core 提供（浏览器类来源）。
   * 等到"确实可以取数"的信号，而不是固定 sleep。
   */
  async open(ctx) {
    // TODO: 等待列表元素出现 / 页面全局变量就绪 / 失效提示出现
    // 失效时抛 new AdapterError('SESSION_EXPIRED')
    throw new AdapterError('UNSUPPORTED', '模板适配器未实现 open()');
  },

  /** 枚举检查与序列 */
  async discover(session, query) {
    // TODO: 返回 [{ studyUid, series: [{ seriesUid, seriesNumber, description, imageCount }] }]
    throw new AdapterError('UNSUPPORTED', '模板适配器未实现 discover()');
  },

  /**
   * 取一帧。
   * ui-driven 类：ctx.capture.reset() → 触发加载 → await ctx.capture.wait(/pattern/)
   * api 类：ctx.page 里 fetch 取图接口
   */
  async acquire(session, task) {
    // TODO: 返回 { seriesUid, index, bytes, mime, meta }
    throw new AdapterError('UNSUPPORTED', '模板适配器未实现 acquire()');
  },

  /** 解密/解码。crypto:'none' 时可省略 */
  async decode(frame, ctx) {
    return { bytes: frame.bytes, mime: frame.mime, meta: frame.meta };
  },

  /** 可选。释放会话资源 */
  async close(session) {
    /* noop */
  },
};
