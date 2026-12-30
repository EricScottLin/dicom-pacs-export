'use strict';

/**
 * 适配器加载。
 *
 * 扫描 src/vendors/<id>/index.js，逐个做契约校验。
 * 以 `_` 开头的目录（如 `_template`）不加载。
 */

const fs = require('node:fs');
const path = require('node:path');
const { validateAdapter } = require('./contract');
const { AdapterError } = require('./errors');

/**
 * @param {string} rootDir 项目根目录
 * @param {{strict?: boolean}} [opts] strict=true 时任一适配器非法即抛错
 * @returns {Map<string, object>}
 */
function loadAdapters(rootDir, opts = {}) {
  const { strict = true } = opts;
  const dir = path.join(rootDir, 'src', 'vendors');
  const out = new Map();
  const problems = [];

  if (!fs.existsSync(dir)) return out;

  for (const name of fs.readdirSync(dir).sort()) {
    if (name.startsWith('_') || name.startsWith('.')) continue;
    const vendorDir = path.join(dir, name);
    let stat;
    try {
      stat = fs.statSync(vendorDir);
    } catch {
      continue;
    }
    if (!stat.isDirectory()) continue;

    const file = path.join(vendorDir, 'index.js');
    if (!fs.existsSync(file)) continue;

    let adapter;
    try {
      adapter = require(file);
    } catch (e) {
      problems.push({ id: name, error: `加载失败：${e.message}` });
      continue;
    }

    try {
      validateAdapter(adapter);
    } catch (e) {
      problems.push({ id: name, error: e.message, problems: e.detail && e.detail.problems });
      continue;
    }

    if (adapter.id !== name) {
      problems.push({ id: name, error: `目录名与 adapter.id 不一致（${adapter.id}）` });
      continue;
    }
    out.set(adapter.id, adapter);
  }

  if (strict && problems.length) {
    const detail = problems.map((p) => `${p.id}: ${p.error}`).join('；');
    throw new AdapterError('ADAPTER_INVALID', `有 ${problems.length} 个适配器不合法：${detail}`, { problems });
  }
  return out;
}

/**
 * 用所有可用适配器探测该 URL 属于谁。
 * @param {Map<string,object>} adapters
 * @param {{url: string, page?: object}} ctx
 * @returns {Promise<{vendor: string|null, score: number, evidence: string[], ranked: object[]}>}
 */
async function probe(adapters, ctx) {
  const ranked = [];
  for (const adapter of adapters.values()) {
    if (typeof adapter.probe !== 'function') continue;
    try {
      const r = await adapter.probe(ctx);
      const score = r && typeof r.score === 'number' ? r.score : 0;
      ranked.push({
        vendor: adapter.id,
        score,
        evidence: (r && r.evidence) || [],
      });
    } catch (e) {
      ranked.push({ vendor: adapter.id, score: 0, evidence: [], error: e.message });
    }
  }
  ranked.sort((a, b) => b.score - a.score);
  const best = ranked[0];
  if (!best || best.score < 0.5) {
    return { vendor: null, score: best ? best.score : 0, evidence: [], ranked };
  }
  return { vendor: best.vendor, score: best.score, evidence: best.evidence, ranked };
}

module.exports = { loadAdapters, probe };
