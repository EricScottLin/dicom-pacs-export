'use strict';

/**
 * 三层解析：deployments（本地，最高优先级） → registry/hosts.json → 运行时 probe。
 *
 * 硬规则：登记表只是加速器，不是事实来源。这里返回的结论必须由调用方在
 * 运行时用适配器 probe/校验再确认一次；不一致就走 drift 流程，不阻塞用户。
 */

const fs = require('node:fs');
const path = require('node:path');
const { AdapterError } = require('./errors');

/** 登记条目超过这个月数未验证，降级为 stale */
const STALE_MONTHS = 18;

function monthsSince(dateStr) {
  if (!dateStr) return Infinity;
  const t = Date.parse(dateStr);
  if (Number.isNaN(t)) return Infinity;
  return (Date.now() - t) / (1000 * 60 * 60 * 24 * 30.4375);
}

/** 通配匹配：支持 `*.example.cn`，也支持精确主机 */
function matchHost(pattern, host) {
  if (!pattern || !host) return false;
  const p = String(pattern).trim().toLowerCase();
  const h = String(host).trim().toLowerCase();
  if (p === h) return true;
  if (p.startsWith('*.')) {
    const suffix = p.slice(1); // '.example.cn'
    return h.endsWith(suffix) && h.length > suffix.length;
  }
  return false;
}

/** 从 URL 抽主机；容忍用户只给了主机名 */
function hostOf(url) {
  if (!url) return '';
  try {
    return new URL(url.includes('://') ? url : `https://${url}`).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function readJson(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (e) {
    throw new AdapterError('REGISTRY_INVALID', `${label} 读取失败：${file}`, { file }, { cause: e });
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new AdapterError('REGISTRY_INVALID', `${label} 不是合法 JSON：${file}`, { file }, { cause: e });
  }
}

class Registry {
  constructor({ vendors, hosts, deployments, rootDir }) {
    this.vendors = vendors || {};
    this.hosts = Array.isArray(hosts) ? hosts : [];
    this.deployments = deployments || [];
    this.rootDir = rootDir || process.cwd();
  }

  /**
   * 从项目根目录加载。
   * @param {string} rootDir
   */
  /**
   * @param {string} [rootDir]
   * @param {{includeRegistry?: boolean}} [opts] includeRegistry=false 时只用本地部署配置（离线模式）
   */
  static load(rootDir = process.cwd(), opts = {}) {
    const { includeRegistry = true } = opts;
    const vendorsFile = path.join(rootDir, 'registry', 'vendors.json');
    const hostsFile = path.join(rootDir, 'registry', 'hosts.json');
    const depDir = path.join(rootDir, 'deployments');

    const vendorsRaw = readJson(vendorsFile, '厂商目录');
    const hostsRaw = includeRegistry ? readJson(hostsFile, '主机登记表') : { entries: [] };

    const vendors = {};
    for (const v of vendorsRaw.vendors || []) {
      if (!v.id) throw new AdapterError('REGISTRY_INVALID', '厂商条目缺少 id');
      vendors[v.id] = v;
    }

    const deployments = [];
    if (fs.existsSync(depDir)) {
      for (const f of fs.readdirSync(depDir)) {
        if (!f.endsWith('.json')) continue;
        const cfg = readJson(path.join(depDir, f), '部署配置');
        const slug = f.replace(/\.json$/, '');
        if (!cfg.vendor) {
          throw new AdapterError('REGISTRY_INVALID', `部署配置 ${f} 缺少 vendor`);
        }
        deployments.push({ slug, file: path.join(depDir, f), config: cfg });
      }
    }

    const reg = new Registry({
      vendors,
      hosts: hostsRaw.entries || [],
      deployments,
      rootDir,
    });
    reg.validate();
    return reg;
  }

  /** 一致性校验：登记表不能引用不存在的厂商 */
  validate() {
    const problems = [];
    for (const e of this.hosts) {
      if (!e.host) problems.push('登记条目缺少 host');
      if (!e.vendor) problems.push(`登记条目 ${e.host || '?'} 缺少 vendor`);
      else if (!this.vendors[e.vendor]) {
        problems.push(`登记条目 ${e.host} 指向未注册厂商 ${e.vendor}`);
      }
      if (e.confidence === 'confirmed' && !e.verifiedAt) {
        problems.push(`登记条目 ${e.host} 标为 confirmed 但没有 verifiedAt`);
      }
    }
    for (const d of this.deployments) {
      if (!this.vendors[d.config.vendor]) {
        problems.push(`部署配置 ${d.slug} 指向未注册厂商 ${d.config.vendor}`);
      }
    }
    if (problems.length) {
      throw new AdapterError(
        'REGISTRY_INVALID',
        `登记表存在不一致：${problems.join('；')}`,
        { problems }
      );
    }
    return true;
  }

  getVendor(id) {
    return this.vendors[id] || null;
  }

  listVendors() {
    return Object.values(this.vendors);
  }

  /** 本地部署配置按 baseUrl 主机匹配 */
  matchDeployment(url) {
    const host = hostOf(url);
    if (!host) return null;
    for (const d of this.deployments) {
      const cfgHost = hostOf(d.config.baseUrl);
      if (cfgHost && cfgHost === host) {
        return { slug: d.slug, config: d.config, source: 'deployment' };
      }
    }
    return null;
  }

  /** 公共登记表匹配，返回已按新鲜度修正的置信度 */
  matchHost(url) {
    const host = hostOf(url);
    if (!host) return null;
    const hits = this.hosts.filter((e) => matchHost(e.host, host));
    if (!hits.length) return null;

    // 同一 host 多条目 = 冲突，不投机取巧，交回 probe
    if (hits.length > 1) {
      return {
        conflict: true,
        candidates: hits.map((e) => ({ host: e.host, vendor: e.vendor, label: e.label })),
      };
    }

    const entry = hits[0];
    const age = monthsSince(entry.verifiedAt);
    let confidence = entry.confidence || 'likely';
    if (age > STALE_MONTHS) confidence = 'stale';

    return {
      conflict: false,
      host,
      vendor: entry.vendor,
      label: entry.label || null,
      confidence,
      ageMonths: Number.isFinite(age) ? Math.round(age) : null,
      entry,
      source: 'registry',
    };
  }

  /**
   * 三层解析。
   * @returns {{
   *   vendor: string|null,
   *   source: 'deployment'|'registry'|null,
   *   confidence: 'confirmed'|'likely'|'stale'|null,
   *   deployment?: object,
   *   entry?: object,
   *   needsProbe: boolean,
   *   reason?: string,
   *   candidates?: object[]
   * }}
   */
  resolve(url) {
    const dep = this.matchDeployment(url);
    if (dep) {
      return {
        vendor: dep.config.vendor,
        source: 'deployment',
        confidence: 'confirmed',
        deployment: dep.config,
        needsProbe: false,
        reason: `本地部署配置 ${dep.slug}.json`,
      };
    }

    const hit = this.matchHost(url);
    if (!hit) {
      return {
        vendor: null,
        source: null,
        confidence: null,
        needsProbe: true,
        reason: '未登记的主机，需要运行时探测',
      };
    }

    if (hit.conflict) {
      return {
        vendor: null,
        source: null,
        confidence: null,
        needsProbe: true,
        reason: `同一主机存在 ${hit.candidates.length} 条冲突登记，改用探测`,
        candidates: hit.candidates,
      };
    }

    if (hit.confidence === 'stale') {
      return {
        vendor: hit.vendor,
        source: 'registry',
        confidence: 'stale',
        entry: hit.entry,
        needsProbe: true,
        reason: `登记条目已 ${hit.ageMonths} 个月未验证，需要运行时确认`,
      };
    }

    return {
      vendor: hit.vendor,
      source: 'registry',
      confidence: hit.confidence,
      entry: hit.entry,
      needsProbe: hit.confidence === 'likely',
      reason: `登记表命中 ${hit.host}（${hit.confidence}）`,
    };
  }
}

module.exports = { Registry, matchHost, hostOf, monthsSince, STALE_MONTHS };
