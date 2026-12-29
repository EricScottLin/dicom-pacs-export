#!/usr/bin/env node
'use strict';

/**
 * 最小 CLI。
 *
 * 当前只实现两个命令，目的是让"三层解析"和"契约校验"能真正跑起来验证：
 *   pacs-export resolve <url>   三层解析：deployment → registry → 需要探测
 *   pacs-export doctor          校验登记表与所有适配器
 *
 * 下载流水线（discover/acquire/assemble）尚未接入，见 issues/ 待办。
 */

const fs = require('node:fs');
const path = require('node:path');

const { Registry } = require('../src/core/registry');
const { validateAdapter } = require('../src/core/contract');
const { AdapterError, CODES } = require('../src/core/errors');

const ROOT = path.resolve(__dirname, '..');
const VENDOR_DIR = path.join(ROOT, 'src', 'vendors');

function loadAdapters() {
  const out = [];
  if (!fs.existsSync(VENDOR_DIR)) return out;
  for (const name of fs.readdirSync(VENDOR_DIR)) {
    if (name.startsWith('_')) continue;
    const dir = path.join(VENDOR_DIR, name);
    if (!fs.statSync(dir).isDirectory()) continue;
    const file = path.join(dir, 'index.js');
    if (!fs.existsSync(file)) continue;
    out.push(require(file));
  }
  return out;
}

function loadRegistry() {
  return Registry.load(ROOT);
}

function cmdResolve(argv) {
  const url = argv[0];
  if (!url) {
    console.error('用法：pacs-export resolve <分享链接或主机名>');
    process.exit(2);
  }
  const reg = loadRegistry();
  const r = reg.resolve(url);

  console.log(`输入      ${url}`);
  console.log(`解析结果  ${r.vendor ? r.vendor : '未知'}`);
  console.log(`来源      ${r.source || '无（需要运行时探测）'}`);
  console.log(`置信度    ${r.confidence || '-'}`);
  console.log(`需要探测  ${r.needsProbe ? '是' : '否'}`);
  if (r.reason) console.log(`说明      ${r.reason}`);
  if (r.entry && r.entry.label) console.log(`标签      ${r.entry.label}`);
  if (r.candidates) {
    console.log('冲突候选：');
    for (const c of r.candidates) console.log(`  - ${c.host} → ${c.vendor}（${c.label || '无标签'}）`);
  }

  if (r.needsProbe) {
    const adapters = loadAdapters().filter((a) => typeof a.probe === 'function');
    console.log(`\n可用于探测的适配器：${adapters.map((a) => a.id).join(', ') || '（无）'}`);
  }
  return 0;
}

function cmdDoctor() {
  let failures = 0;

  console.log('== 登记表 ==');
  let reg;
  try {
    reg = loadRegistry();
    console.log(`✅ vendors.json / hosts.json / deployments 校验通过`);
    console.log(`   厂商 ${reg.listVendors().length} 个，主机登记 ${reg.hosts.length} 条，部署配置 ${reg.deployments.length} 个`);
  } catch (e) {
    console.error(`❌ ${e.message}`);
    failures++;
  }

  console.log('\n== 适配器 ==');
  const adapters = loadAdapters();
  if (!adapters.length) console.log('（未发现适配器）');
  for (const a of adapters) {
    try {
      validateAdapter(a);
      const c = a.capabilities;
      console.log(
        `✅ ${a.id.padEnd(18)} ${c.auth}/${c.discover}/${c.acquire}/${c.crypto}/${c.payload}/${c.paging}` +
          (c.needsHuman ? ' [需人工]' : '')
      );
    } catch (e) {
      failures++;
      console.error(`❌ ${a.id || '(无 id)'}`);
      for (const p of (e.detail && e.detail.problems) || [e.message]) console.error(`     - ${p}`);
    }
  }

  if (reg) {
    console.log('\n== 登记表引用的厂商是否已实现 ==');
    const ids = new Set(adapters.map((a) => a.id));
    for (const v of reg.listVendors()) {
      const implemented = ids.has(v.id);
      console.log(`${implemented ? '✅' : '⚠️ '} ${v.id.padEnd(18)} ${v.status || '-'} / ${v.outputQuality || '-'}`);
    }
  }

  console.log(`\n${failures ? `❌ ${failures} 处问题` : '✅ 全部通过'}`);
  return failures ? 1 : 0;
}

function usage() {
  console.log(`pacs-export — 通用医院影像导出框架

用法：
  pacs-export resolve <分享链接或主机名>   三层解析该平台该用哪个适配器
  pacs-export doctor                      校验登记表与适配器契约
  pacs-export --help

错误码：${Object.keys(CODES).join(' / ')}`);
}

function main(argv) {
  const [cmd, ...rest] = argv;
  try {
    if (!cmd || cmd === '--help' || cmd === '-h') {
      usage();
      return 0;
    }
    if (cmd === 'resolve') return cmdResolve(rest);
    if (cmd === 'doctor') return cmdDoctor();
    console.error(`未知命令：${cmd}\n`);
    usage();
    return 2;
  } catch (e) {
    if (e instanceof AdapterError) {
      console.error(`❌ ${e.toUserLine()}`);
      if (e.detail && Object.keys(e.detail).length) console.error(JSON.stringify(e.detail, null, 2));
      return 1;
    }
    throw e;
  }
}

process.exit(main(process.argv.slice(2)));
