#!/usr/bin/env node
'use strict';

/**
 * CLI。
 *
 *   pacs-export resolve <url>        三层解析：deployment → registry → 探测
 *   pacs-export doctor               校验登记表与所有适配器
 *   pacs-export download <url>       下载到本地
 */

const fs = require('node:fs');
const path = require('node:path');

const { Registry } = require('../src/core/registry');
const { loadAdapters, probe } = require('../src/core/adapters');
const { validateAdapter } = require('../src/core/contract');
const { run } = require('../src/core/pipeline');
const { openBrowserSession } = require('../src/core/browser-session');
const { captureFingerprint } = require('../src/core/fingerprint');
const { AdapterError, CODES } = require('../src/core/errors');

const ROOT = path.resolve(__dirname, '..');

/* ------------------------------ 参数解析 ------------------------------ */

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const negated = key.startsWith('no-');
      const name = negated ? key.slice(3) : key;
      const next = argv[i + 1];
      if (!negated && next !== undefined && !next.startsWith('--')) {
        flags[name] = next;
        i++;
      } else {
        flags[name] = !negated;
      }
    } else {
      positional.push(a);
    }
  }
  return { flags, positional };
}

/* ------------------------------ 依赖加载 ------------------------------ */

function loadRegistry(flags = {}) {
  const includeRegistry = !(flags['no-registry'] === true || flags.noRegistry === true);
  return Registry.load(ROOT, { includeRegistry });
}

function adaptersOrEmpty() {
  try {
    return loadAdapters(ROOT);
  } catch (e) {
    console.error(`❌ ${e.message}`);
    return new Map();
  }
}

/* ------------------------------ resolve ------------------------------ */

async function cmdResolve(positional) {
  const url = positional[0];
  if (!url) {
    console.error('用法：pacs-export resolve <分享链接或主机名>');
    return 2;
  }
  const reg = loadRegistry();
  const r = reg.resolve(url);

  console.log(`输入      ${url}`);
  console.log(`解析结果  ${r.vendor || '未知'}`);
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
    const adapters = adaptersOrEmpty();
    console.log(`\n可用适配器：${[...adapters.keys()].join(', ') || '（无）'}`);
  }
  return 0;
}

/* ------------------------------ doctor ------------------------------ */

function cmdDoctor(flags = {}) {
  if (flags.report && typeof flags.report === 'string') {
    return cmdFingerprint([flags.report], flags);
  }
  let failures = 0;

  console.log('== 登记表 ==');
  let reg = null;
  try {
    reg = loadRegistry();
    console.log('✅ vendors.json / hosts.json / deployments 校验通过');
    console.log(
      `   厂商 ${reg.listVendors().length} 个，主机登记 ${reg.hosts.length} 条，部署配置 ${reg.deployments.length} 个`
    );
  } catch (e) {
    console.error(`❌ ${e.message}`);
    failures++;
  }

  console.log('\n== 适配器 ==');
  const adapters = adaptersOrEmpty();
  if (!adapters.size) console.log('（未发现适配器）');
  for (const a of adapters.values()) {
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
    console.log('\n== 登记表厂商 vs 已实现适配器 ==');
    for (const v of reg.listVendors()) {
      const implemented = adapters.has(v.id);
      console.log(`${implemented ? '✅' : '⚠️ '} ${v.id.padEnd(18)} ${v.status || '-'} / ${v.outputQuality || '-'}`);
    }
  }

  console.log(`\n${failures ? `❌ ${failures} 处问题` : '✅ 全部通过'}`);
  return failures ? 1 : 0;
}

/* ------------------------------ fingerprint ------------------------------ */

async function cmdFingerprint(positional, flags) {
  const url = positional[0];
  if (!url) {
    console.error('用法：pacs-export fingerprint <分享链接> [--out 文件] [--wait 毫秒] [--headed]');
    return 2;
  }
  const headed = flags.headed === true || flags.headed === 'true';
  const waitMs = Number(flags.wait || 12000);

  let browser = null;
  try {
    console.error(`打开页面${headed ? '（有头）' : ''}，等待 ${waitMs}ms 观察请求…`);
    browser = await openBrowserSession({
      url,
      headless: !headed,
      executablePath: flags.chrome,
    });
    await browser.ui.sleep(waitMs);

    const fp = await captureFingerprint({
      url,
      page: browser.page,
      capture: browser.capture,
      maxSamples: Number(flags.samples || 25),
    });

    const json = JSON.stringify(fp, null, 2);
    if (flags.out) {
      fs.writeFileSync(path.resolve(flags.out), json, 'utf8');
      console.error(`✅ 指纹已写入 ${path.resolve(flags.out)}（已通过隐私自检）`);
    } else {
      console.log(json);
    }
    console.error(`\n观察到 ${fp.endpoints.length} 个不同端点；建议能力：${JSON.stringify(fp.verdict.suggestedCapabilities)}`);
    return 0;
  } finally {
    if (browser && typeof browser.close === 'function') browser.close();
  }
}

/** 从命令行/环境变量组装认证信息 */
function buildAuth(flags) {
  if (flags.basic && String(flags.basic).includes(':')) {
    const [user, ...rest] = String(flags.basic).split(':');
    return { type: 'basic', user, password: rest.join(':') };
  }
  const token = flags.token || process.env.PACS_EXPORT_TOKEN;
  if (token) return { type: 'bearer', token };
  return null;
}

/* ------------------------------ download ------------------------------ */

async function cmdDownload(positional, flags) {
  const url = positional[0];
  if (!url) {
    console.error('用法：pacs-export download <分享链接> --out <目录> [--series 2,3] [--format dicom|raw]');
    return 2;
  }

  const outDir = path.resolve(flags.out || 'out');
  const verbose = !!flags.verbose;
  const log = (msg, level) => {
    if (level === 'warn' || verbose) console.error(`${level === 'warn' ? '⚠️ ' : ''}${msg}`);
  };

  const reg = loadRegistry(flags);
  const resolution = reg.resolve(url);
  const adapters = loadAdapters(ROOT);
  if (!adapters.size) {
    console.error('❌ 没有可用的适配器');
    return 3;
  }

  let vendorId = flags.vendor || resolution.vendor;
  // 只有"在页面里发请求"或"驱动页面"的适配器才需要浏览器。
  // DICOMweb / DIMSE 是直接走 HTTP / 网络协议，不需要。
  const needsBrowserAdapter = (a) => {
    if (!a) return false;
    const c = a.capabilities;
    return ['api', 'dom', 'ui'].includes(c.discover) || ['api', 'ui-driven'].includes(c.acquire);
  };

  let browser = null;
  let openCtx = { url };

  try {
    // 需要浏览器、或还不确定该用谁 → 先把页面打开（探测也要页面）
    const tentative = vendorId ? adapters.get(vendorId) : null;
    const wantBrowser = !tentative || needsBrowserAdapter(tentative);

    if (wantBrowser) {
      if (vendorId && !tentative) {
        console.error(`❌ 未找到适配器：${vendorId}`);
        return 2;
      }
      console.error(`打开浏览器${flags.headed === true || flags.headed === 'true' ? '（有头）' : ''}…`);
      browser = await openBrowserSession({
        url,
        headless: !(flags.headed === true || flags.headed === 'true'),
        executablePath: flags.chrome,
      });
      openCtx = browser;
    } else {
      // 非浏览器类来源（DICOMweb 等）：只需要地址与认证信息
      openCtx = {
        url,
        auth: buildAuth(flags),
      };
    }

    if (!vendorId) {
      console.error('未登记的地址，正在探测可用适配器…');
      const p = await probe(adapters, { url, page: browser ? browser.page : undefined });
      for (const r of p.ranked) {
        if (r.score > 0) console.error(`  ${r.vendor}: ${r.score.toFixed(2)} ${r.evidence.join('；')}`);
      }
      if (!p.vendor) {
        console.error('\n❌ 没有适配器能接管这个地址。');
        console.error('   可以把平台指纹贴到 issue（pacs-export doctor --report 尚未实现），或用 --vendor 指定。');
        return 3;
      }
      vendorId = p.vendor;
      console.error(`选定适配器：${vendorId}`);
    }

    const adapter = adapters.get(vendorId);
    if (!adapter) {
      console.error(`❌ 未找到适配器：${vendorId}`);
      return 2;
    }

    console.error(`\n开始下载 → ${outDir}`);
    const report = await run({
      adapter,
      openCtx,
      outDir,
      options: {
        seriesNumbers: flags.series,
        format: flags.format || 'dicom',
        keepPhi: flags['keep-phi'] === true || flags.keepPhi === true,
        query: {},
      },
      hooks: { log },
    });

    printReport(report);
    return report.ok ? 0 : 1;
  } finally {
    if (browser && typeof browser.close === 'function') browser.close();
  }
}

function printReport(report) {
  console.log('\n== 结果 ==');
  console.log(`适配器  ${report.vendor}`);
  console.log(`输出    ${report.outDir}`);
  console.log(`耗时    ${(report.durationMs / 1000).toFixed(1)}s`);
  console.log('');
  console.log('序列  描述                 帧数  新增  跳过');
  for (const s of report.series) {
    const num = String(s.seriesNumber || '?').padEnd(5);
    const desc = (s.description || '').slice(0, 20).padEnd(21);
    console.log(`${num} ${desc} ${String(s.frames || 0).padStart(4)} ${String(s.written || 0).padStart(5)} ${String(s.skipped || 0).padStart(5)}`);
  }
  const t = report.totals;
  console.log('');
  console.log(`合计：${t.series} 个序列，${t.acquired} 帧，新增 ${t.written}，跳过 ${t.skipped}，失败 ${t.failed}`);
  if (report.warnings.length) {
    console.log(`\n⚠️ ${report.warnings.length} 条警告：`);
    for (const w of report.warnings.slice(0, 10)) console.log(`   - ${w}`);
    if (report.warnings.length > 10) console.log(`   …还有 ${report.warnings.length - 10} 条`);
  }
  if (report.problems.length) {
    console.log(`\n❌ ${report.problems.length} 个问题：`);
    for (const p of report.problems.slice(0, 10)) console.log(`   - ${p}`);
  }
}

/* ------------------------------ 入口 ------------------------------ */

function usage() {
  console.log(`dicom-pacs-export — 通用医院影像导出框架

用法：
  pacs-export resolve <分享链接或主机名>   解析该平台该用哪个适配器
  pacs-export download <分享链接>          下载到本地
  pacs-export doctor                      校验登记表与适配器契约
  pacs-export fingerprint <分享链接>       生成脱敏平台指纹（用于提 issue / 选适配器）
  pacs-export doctor --report <分享链接>   同上

fingerprint 选项：
  --out <文件>        输出到文件（默认打印到 stdout）
  --wait <毫秒>       观察多久的请求（默认 12000）
  --samples <n>       最多采样多少个端点（默认 25）

download 选项：
  --out <目录>        输出目录（默认 ./out）
  --series <2,3>      只下这些序列号
  --format <dicom>    dicom（默认，JPEG 会封装成 DICOM）| raw（保留原始图片）
  --keep-phi          把患者信息写入封装后的 DICOM（默认不写）
  --vendor <id>       指定适配器，跳过自动探测
  --headed            显示浏览器窗口（需要人工登录时用）
  --chrome <路径>     指定 Chromium/Chrome 可执行文件
  --token <token>     DICOMweb 的 Bearer token（也可用环境变量 PACS_EXPORT_TOKEN）
  --basic <user:pass> DICOMweb 的 Basic 认证
  --no-registry       离线模式：只用本地 deployments，不读公共登记表
  --verbose           打印逐帧进度

环境变量：
  PACS_EXPORT_CHROME  浏览器路径

错误码：${Object.keys(CODES).join(' / ')}`);
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  const { flags, positional } = parseArgs(rest);

  try {
    if (!cmd || cmd === '--help' || cmd === '-h' || cmd === 'help') {
      usage();
      return 0;
    }
    if (cmd === 'resolve') return await cmdResolve(positional);
    if (cmd === 'doctor') return await cmdDoctor(flags);
    if (cmd === 'fingerprint') return await cmdFingerprint(positional, flags);
    if (cmd === 'download') return await cmdDownload(positional, flags);

    console.error(`未知命令：${cmd}\n`);
    usage();
    return 2;
  } catch (e) {
    if (e instanceof AdapterError) {
      console.error(`❌ ${e.toUserLine()}`);
      if (e.detail && Object.keys(e.detail).length) console.error(JSON.stringify(e.detail, null, 2));
      return e.fatal ? 3 : 1;
    }
    if (e && e.code === 'PRIVACY_VIOLATION') {
      console.error(`❌ ${e.message}`);
      console.error('   已拒绝输出：报告里疑似包含原始值。请把这个情况提 issue。');
      return 3;
    }
    console.error(`❌ ${e && e.message ? e.message : e}`);
    if (process.env.PACS_EXPORT_DEBUG && e && e.stack) console.error(e.stack);
    return 1;
  }
}

main(process.argv.slice(2)).then((code) => process.exit(code));
