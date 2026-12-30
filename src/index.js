'use strict';

/**
 * 对外公开的 API。CLI 与测试都从这里取。
 */

const { Registry } = require('./core/registry');
const { loadAdapters, probe } = require('./core/adapters');
const { validateAdapter } = require('./core/contract');
const { planSeries } = require('./core/plan');
const { run } = require('./core/pipeline');
const { Progress, materialize } = require('./core/writer');
const { openBrowserSession } = require('./core/browser-session');
const { buildSecondaryCapture, verifyDicom, parseJpeg } = require('./dcm/build');
const { AdapterError, CODES } = require('./core/errors');

module.exports = {
  Registry,
  loadAdapters,
  probe,
  validateAdapter,
  planSeries,
  run,
  Progress,
  materialize,
  openBrowserSession,
  buildSecondaryCapture,
  verifyDicom,
  parseJpeg,
  AdapterError,
  CODES,
};
