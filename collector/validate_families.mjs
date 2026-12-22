// validate_families.mjs — 家族/变体数据一致性校验（只读；也可由 derive.mjs 每日构建自动执行）
// 用法：node collector/validate_families.mjs [--www=<www 根目录|data 目录>] [--json]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateFamilies, normalizeWwwData } from './derive.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const argOf = (name) => { const hit = args.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : undefined; };
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

function locateWwwData(arg) {
  if (arg) return normalizeWwwData(path.resolve(arg));
  const cands = [
    path.resolve(HERE, '..', 'www', 'data'),
    path.resolve(HERE, '..', '..', 'tft-site-hex', 'www', 'data'),
  ];
  for (const c of cands) if (exists(path.join(c, 'catalog.json'))) return c;
  return cands[0];
}

const wd = locateWwwData(argOf('www'));
const report = validateFamilies({ wwwData: wd, log: args.includes('--json') ? () => {} : console.log });
if (args.includes('--json')) console.log(JSON.stringify({ wwwData: wd, ...report }, null, 2));
else console.log('wwwData', wd);
if (!report.ok && !report.skipped) process.exitCode = 2;
