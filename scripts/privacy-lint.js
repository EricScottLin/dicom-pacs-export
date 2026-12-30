#!/usr/bin/env node
'use strict';

/**
 * 隐私红线检查（仓库级）。
 *
 * 规则本体在 `src/core/privacy.js`，指纹报告输出前也用同一套规则自检，
 * 避免"两处规则不一致"。
 *
 * 用法：
 *   node scripts/privacy-lint.js
 *   npm run lint:privacy
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const { scanText } = require('../src/core/privacy');

const ROOT = path.join(__dirname, '..');
const TEXT_EXT = new Set(['.md', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.txt', '.ts', '.html', '.css']);

function listFiles() {
  try {
    const out = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' });
    return out
      .split('\n')
      .filter(Boolean)
      .map((f) => path.join(ROOT, f));
  } catch {
    const acc = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.name === '.git' || e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else acc.push(p);
      }
    };
    walk(ROOT);
    return acc;
  }
}

const files = listFiles().filter((f) => TEXT_EXT.has(path.extname(f).toLowerCase()));
const violations = [];

for (const file of files) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    continue;
  }
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const hits = scanText(lines[i]);
    for (const h of hits) {
      violations.push({
        file: path.relative(ROOT, file),
        line: i + 1,
        rule: h.rule,
        msg: h.msg,
        hit: h.hit,
      });
    }
  }
}

if (!violations.length) {
  console.log(`✅ 隐私检查通过（${files.length} 个文件）`);
  process.exit(0);
}

console.error(`❌ 发现 ${violations.length} 处疑似隐私泄露（规则见 PRIVACY.md）：\n`);
for (const v of violations) {
  console.error(`  ${v.file}:${v.line}  [${v.rule}] ${v.msg}`);
  console.error(`      命中：${v.hit}`);
}
console.error('\n如果是标准 DICOM UID 或示例值，请加入 src/core/privacy.js 的 ALLOW 列表。');
process.exit(1);
