'use strict';

/**
 * 统一错误模型。
 *
 * 约定：
 * - 适配器抛 AdapterError，不自己 sleep 重试
 * - core 根据 code 决定是否重试、是否终止、是否提示用户
 * - message 面向用户，中肯、可执行；detail 面向日志，必须已脱敏
 */

const CODES = {
  PROBE_MISS: '探测失败：无法确定该平台属于哪个适配器',
  SESSION_EXPIRED: '会话已失效：分享链接过期或未登录',
  LOGIN_REQUIRED: '需要先完成登录',
  CAPTURE_TIMEOUT: '等待页面响应超时',
  CAPTURE_EMPTY: '页面响应为空',
  DECODE_FAILED: '数据解密或解码失败',
  RATE_LIMITED: '请求过于频繁，被平台限制',
  UNSUPPORTED: '该平台的技术形态暂不支持',
  REGISTRY_INVALID: '登记表数据不合法',
  ADAPTER_INVALID: '适配器实现与能力声明不一致',
  NETWORK: '网络请求失败',
};

/** 可重试的错误码 */
const RETRYABLE = new Set([
  'CAPTURE_TIMEOUT',
  'CAPTURE_EMPTY',
  'NETWORK',
]);

/** 出现即终止的错误码（继续跑只会产生更多错误数据） */
const FATAL = new Set([
  'SESSION_EXPIRED',
  'LOGIN_REQUIRED',
  'UNSUPPORTED',
  'REGISTRY_INVALID',
  'ADAPTER_INVALID',
]);

class AdapterError extends Error {
  /**
   * @param {keyof CODES} code
   * @param {string} [message] 覆盖默认文案
   * @param {object} [detail] 已脱敏的上下文
   * @param {{cause?: Error}} [opts]
   */
  constructor(code, message, detail, opts = {}) {
    super(message || CODES[code] || code);
    this.name = 'AdapterError';
    this.code = code;
    this.detail = detail || {};
    this.retryable = RETRYABLE.has(code);
    this.fatal = FATAL.has(code);
    if (opts.cause) this.cause = opts.cause;
  }

  /** 面向终端用户的一行说明，不含实现细节 */
  toUserLine() {
    if (this.code === 'SESSION_EXPIRED') {
      return '分享链接已失效，请向医院重新获取链接后重试。';
    }
    if (this.code === 'LOGIN_REQUIRED') {
      return '该平台需要人工登录，请用 --headed 模式运行并完成登录。';
    }
    if (this.code === 'UNSUPPORTED') {
      return `暂不支持该平台：${this.message}。可提交平台指纹（pacs-export doctor --report）供后续适配。`;
    }
    return this.message;
  }
}

/** 断言：把普通错误包装成 AdapterError */
function wrap(code, err, detail) {
  if (err instanceof AdapterError) return err;
  return new AdapterError(code, err && err.message ? err.message : String(err), detail, { cause: err });
}

module.exports = { AdapterError, CODES, RETRYABLE, FATAL, wrap };
