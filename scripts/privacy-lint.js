#!/usr/bin/env node
'use strict';

/**
 * 隐私红线检查。
 *
 * 目的：防止"某次具体的医院部署信息"再次混进公开仓库。
 * 规则见 PRIVACY.md。这里只做**通用模式**匹配，不硬编码任何具体医院名
 * （硬编码就等于把要保护的东西写进仓库）。
 *
 * 用法：
 *   node scripts/privacy-lint.js          检查
 *   npm run lint:privacy
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const TEXT_EXT = new Set(['.md', '.js', '.mjs', '.cjs', '.json', '.yml', '.yaml', '.txt', '.ts', '.html', '.css']);

/** 白名单：标准 DICOM UID 与示例域名不算泄露 */
const ALLOW = [
  /1\.2\.840\.10008(\.\d+)+/g, // DICOM 标准 UID（SOP Class / Transfer Syntax）
  /1\.2\.826\.0\.1\.3680043\.10\.1337\.1/g, // 本项目自定义实现类 UID
  /pacs\.example\.cn/g,
  /example-hospital/g,
];

const RULES = [
  {
    id: 'share-link',
    re: /(shareInfo=[A-Za-z0-9]{16,}|efilmApi\/share\/QR\?no=[A-Za-z0-9]{8,}|\/share\/QR\?[^\s]*no=[A-Za-z0-9]{8,})/g,
    msg: '疑似分享链接或访问参数（含访问凭证）',
  },
  {
    id: 'instance-uid',
    re: /1\.2\.840\.\d{2,}\.\d+\.\d{4,}\.\d{6,}/g,
    msg: '疑似实例级 DICOM UID（可定位到具体检查）',
  },
  {
    id: 'hospital-name',
    re: /[\u4e00-\u9fa5]{2,}(人民医院|中医院|附属医院|中心医院|妇幼保健院|肿瘤医院|儿童医院|口腔医院)/g,
    msg: '疑似具体医院名称',
  },
  {
    id: 'hospital-domain',
    re: /\b(pacs|dicom|imaging|film)\.[a-z0-9-]{2,}\.(cn|com|net)\b/g,
    msg: '疑似真实 PACS 域名',
  },
  {
    id: 'patient-id',
    re: /\b(CT|MR|DR|US|PET|XA)[-_]?\d{8,}\b/gi,
    msg: '疑似患者号 / 检查号',
  },
  {
    id: 'exam-date-with-count',
    re: /\b20\d{2}-\d{2}-\d{2}\s*[^\n]{0,15}?\d{2,}\s*张/g,
    msg: '日期 + 张数组合（可组合定位到一次检查）',
  },
  {
    id: 'pem-key',
    re: /-----BEGIN (RSA |EC |OPENSSH )?(PUBLIC|PRIVATE) KEY-----/g,
    msg: 'PEM 格式密钥',
  },
  {
    id: 'long-token',
    re: /(\b[A-Fa-f0-9]{40,}\b|\b[A-Za-z0-9+/]{60,}={1,2}\b)/g,
    msg: '疑似长串凭证 / 密文',
  },
];

const ROOT = path.join(__dirname, '..');

function listFiles() {
  try {
    const out = execFileSync('git', ['-C', ROOT, 'ls-files'], { encoding: 'utf8' });
    return out.split('\n').filter(Boolean).map((f) => path.join(ROOT, f));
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

function stripAllowed(line) {
  let out = line;
  for (const a of ALLOW) out = out.replace(new RegExp(a.source, a.flags), '');
  return out;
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
    const line = stripAllowed(lines[i]);
    for (const rule of RULES) {
      const re = new RegExp(rule.re.source, rule.re.flags);
      const m = re.exec(line);
      if (!m) continue;
      violations.push({
        file: path.relative(ROOT, file),
        line: i + 1,
        rule: rule.id,
        msg: rule.msg,
        hit: m[0].slice(0, 40),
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
console.error('\n如果是标准 DICOM UID 或示例值，请加入 scripts/privacy-lint.js 的 ALLOW 列表。');
process.exit(1);
