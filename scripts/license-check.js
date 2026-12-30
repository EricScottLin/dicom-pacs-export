#!/usr/bin/env node
'use strict';

/**
 * 许可证合规检查（见 THIRD_PARTY.md）。
 *
 * 1. 运行时依赖必须为空，或在白名单内
 * 2. 根目录 LICENSE 存在且是 MIT
 * 3. 适配器文件若声明"移植/改编"，必须有来源与许可证行
 * 4. 源码里不得出现 GPL/AGPL/Commons Clause 的许可证文本
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

/** 允许的 SPDX（宽松许可证） */
const ALLOWED_SPDX = new Set(['MIT', 'ISC', 'Apache-2.0', 'BSD-2-Clause', 'BSD-3-Clause', '0BSD', 'Unlicense', 'CC0-1.0']);

/** 依赖白名单：包名 → 许可证（目前为空，保持零依赖） */
const ALLOWED_DEPS = {};

/** 禁止的许可证文本特征 */
const FORBIDDEN_TEXT = [
  { re: /GNU GENERAL PUBLIC LICENSE/i, name: 'GPL' },
  { re: /GNU AFFERO GENERAL PUBLIC LICENSE/i, name: 'AGPL' },
  { re: /Commons Clause/i, name: 'Commons Clause' },
];

/** 只要文件里出现这些词，就认为是从外部移植的，必须有来源声明 */
const PORT_MARKERS = [/移植/, /改编/, /改编自/, /adapted from/i, /ported from/i, /based on/i];
/** 可接受的来源声明 */
const ATTRIBUTION = [/来源[:：]/, /参考[:：]/, /原作者/, /source\s*:/i, /SPDX-License-Identifier/, /MIT/];

const problems = [];

/* ---------- 1. 依赖 ---------- */

const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const deps = { ...(pkg.dependencies || {}) };
for (const [name, ver] of Object.entries(deps)) {
  if (!ALLOWED_DEPS[name]) {
    problems.push(`运行时依赖 ${name}@${ver} 不在白名单内（本项目目标零依赖，见 THIRD_PARTY.md）`);
  }
}
const depCount = Object.keys(deps).length;

/* ---------- 2. LICENSE ---------- */

const licensePath = path.join(ROOT, 'LICENSE');
if (!fs.existsSync(licensePath)) {
  problems.push('缺少根目录 LICENSE');
} else {
  const text = fs.readFileSync(licensePath, 'utf8');
  if (!/MIT License/i.test(text)) problems.push('LICENSE 不是 MIT 协议');
  for (const f of FORBIDDEN_TEXT) {
    if (f.re.test(text)) problems.push(`LICENSE 里出现 ${f.name} 文本`);
  }
}

/* ---------- 3. 移植来源声明 ---------- */

const vendorDir = path.join(ROOT, 'src', 'vendors');
const adapters = [];
if (fs.existsSync(vendorDir)) {
  for (const name of fs.readdirSync(vendorDir)) {
    if (name.startsWith('_') || name.startsWith('.')) continue;
    const file = path.join(vendorDir, name, 'index.js');
    if (!fs.existsSync(file)) continue;
    adapters.push({ name, file, text: fs.readFileSync(file, 'utf8') });
  }
}

for (const a of adapters) {
  const header = a.text.slice(0, 3000);
  const claimsPort = PORT_MARKERS.some((re) => re.test(header));
  if (claimsPort && !ATTRIBUTION.some((re) => re.test(header))) {
    problems.push(`适配器 ${a.name} 声称移植/改编，但文件头没有来源与许可证声明`);
  }
  for (const f of FORBIDDEN_TEXT) {
    if (f.re.test(a.text)) problems.push(`适配器 ${a.name} 里出现 ${f.name} 许可证文本`);
  }
}

/* ---------- 4. 全量扫描禁止文本 ---------- */

function walk(dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['.git', 'node_modules', 'out', 'exports'].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (/\.(js|mjs|cjs|ts)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

const files = walk(ROOT);
let scanned = 0;
for (const file of files) {
  const rel = path.relative(ROOT, file);
  if (rel === path.join('LICENSE')) continue;
  if (rel === path.join('scripts', 'license-check.js')) continue; // 本文件必然包含这些许可证名
  const text = fs.readFileSync(file, 'utf8');
  scanned++;
  for (const f of FORBIDDEN_TEXT) {
    if (f.re.test(text)) {
      problems.push(`${path.relative(ROOT, file)} 里出现 ${f.name} 许可证文本`);
    }
  }
}

/* ---------- 结果 ---------- */

if (!problems.length) {
  console.log(
    `✅ 许可证检查通过（运行时依赖 ${depCount} 个，适配器 ${adapters.length} 个，扫描 ${scanned} 个文件）`
  );
  process.exit(0);
}

console.error(`❌ 发现 ${problems.length} 个许可证问题：\n`);
for (const p of problems) console.error(`  - ${p}`);
console.error('\n规则见 THIRD_PARTY.md。');
process.exit(1);
