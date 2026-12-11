#!/usr/bin/env node
// Ensure no site-authored prose from strategy responses leaked into the page.
// Usage: node collector/guide/check_no_prose_guide.mjs [--page path] [--patch 19.1c]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUIDE = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.resolve(GUIDE, '..');
const SITE = path.resolve(COLLECTOR, '..');
const RAW = path.join(COLLECTOR, 'raw', 'datatft');
const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const exists = p => { try { return fs.existsSync(p); } catch { return false; } };
function cmpPatch(a, b) {
  const pa = a.match(/^(\d+)\.(\d+)([a-z]?)$/), pb = b.match(/^(\d+)\.(\d+)([a-z]?)$/);
  if (!pa || !pb) return a.localeCompare(b);
  return (+pa[1] - +pb[1]) || (+pa[2] - +pb[2]) || (pa[3] || '').localeCompare(pb[3] || '');
}
const patch = arg('--patch') || process.env.TFT_PATCH || (() => {
  const dirs = fs.readdirSync(RAW, { withFileTypes: true }).filter(d => d.isDirectory() && exists(path.join(RAW, d.name, 'emerald', '5d', 'list.json'))).map(d => d.name).sort(cmpPatch);
  return dirs[dirs.length - 1];
})();
const R = path.join(RAW, patch, 'emerald', '5d');
const PAGE = path.resolve(process.cwd(), arg('--page') || path.join(SITE, 'www', 'index.html'));
const html = fs.readFileSync(PAGE, 'utf8');
const files = fs.readdirSync(path.join(R, 'strategies'));
const fields = ['core', 'open', 'earlyDesc', 'midDesc', 'finalDesc'];
let checked = 0, hits = [];
for (const f of files) {
  const d = JSON.parse(fs.readFileSync(path.join(R, 'strategies', f), 'utf8')).data;
  for (const k of fields) {
    const v = d[k];
    if (typeof v === 'string' && v.trim().length > 8) {
      checked++;
      if (html.includes(v.trim())) hits.push([d.id, k, v.slice(0, 40)]);
    }
  }
  for (const t of (d.tips || [])) {
    const desc = t && t.description;
    if (typeof desc === 'string' && desc.trim().length > 8) {
      checked++;
      if (html.includes(desc.trim())) hits.push([d.id, 'tips', desc.slice(0, 40)]);
    }
  }
}
console.log('prose fields checked:', checked);
console.log('leaks:', hits.length, JSON.stringify(hits.slice(0, 5)));
process.exit(hits.length ? 1 : 0);