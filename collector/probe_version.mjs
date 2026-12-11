// probe_version.mjs — 每小时只读版本探测（供 cron）
//
// 用法:
//   node collector/probe_version.mjs            # 真实探测，写 collector/version_state.json
//   node collector/probe_version.mjs --dry-run  # 不发起网络，读已落盘 normalized，写 version_state.dryrun.json
//   node collector/probe_version.mjs --state=path
//
// 退出码: 0=无变化/成功, 2=PATCH_CHANGED（可触发额外全量）, 1=探测失败
//
// datatft 只读静态资源（bootstrap 版本数组，不受 API 限流）；失败时回退已落盘快照。
// tactics/opgg/tftlabs 轻量 GET 入口页取 patch；失败时回退已落盘快照并标注 fallback_snapshot。
// 不访问 api.datatft.com。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const stateArg = args.find((a) => a.startsWith('--state='));
const STATE = stateArg ? path.resolve(stateArg.slice('--state='.length)) : path.join(HERE, DRY ? 'version_state.dryrun.json' : 'version_state.json');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };

const SOURCES = [
  { name: 'datatft', url: 'https://www.datatft.com/assets/bootstrap-BNNc-Fh_.js', kind: 'datatft_bootstrap' },
  { name: 'tactics', url: 'https://tactics.tools/team-compositions', kind: 'page' },
  { name: 'opgg', url: 'https://op.gg/tft/meta-trends/comps', kind: 'page' },
  { name: 'tftlabs', url: 'https://www.tftlabs.cc/en', kind: 'page' },
];

function snapshotPatch(name) {
  const p = path.join(HERE, 'normalized', `${name}.json`);
  if (!exists(p)) return null;
  const rows = readJson(p);
  return rows.length ? { patch: rows[0].patch ?? null, snapshot_at: rows[0].snapshot_at ?? null } : null;
}

const PATCH_RE = /\b(19\.\d+[a-z]?)\b/gi;
function pickPatch(text, kind) {
  if (kind === 'datatft_bootstrap') {
    const m = text.match(/value\s*:\s*"(19\.\d+[a-z]?)"/i) || text.match(/"(19\.\d+[a-z]?)"/i);
    return m ? m[1] : null;
  }
  const all = [...text.matchAll(PATCH_RE)].map((m) => m[1]);
  if (!all.length) return null;
  // 页面可能同时出现旧补丁；取排序后的最大值（19.1d > 19.1c）
  const rank = (p) => {
    const m = p.match(/^(\d+)\.(\d+)([a-z]?)$/i);
    return m ? [Number(m[1]), Number(m[2]), (m[3] || '').toLowerCase()] : [0, 0, ''];
  };
  all.sort((a, b) => { const A = rank(a), B = rank(b); return A[0] - B[0] || A[1] - B[1] || A[2].localeCompare(B[2]); });
  return all[all.length - 1];
}

async function getText(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', accept: 'text/html,application/javascript,*/*' },
      signal: ctrl.signal,
      redirect: 'follow',
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.text();
  } finally { clearTimeout(timer); }
}

const prevPath = DRY
  ? (exists(path.join(HERE, 'version_state.json')) ? path.join(HERE, 'version_state.json') : STATE)
  : STATE;
const prev = exists(prevPath) ? readJson(prevPath) : null;
const patches = {};
let requests = 0, errors = 0;

for (const s of SOURCES) {
  const snap = snapshotPatch(s.name);
  if (DRY) {
    patches[s.name] = { patch: snap?.patch ?? null, status: snap ? 'snapshot' : 'missing_snapshot', evidence: 'dry_run_no_network', snapshot_at: snap?.snapshot_at ?? null };
    continue;
  }
  try {
    const text = await getText(s.url);
    requests++;
    const p = pickPatch(text, s.kind);
    if (!p) throw new Error('patch not found in page');
    patches[s.name] = { patch: p, status: 'live', evidence: s.kind === 'datatft_bootstrap' ? 'static_bootstrap_version_array' : 'entry_page_regex', snapshot_at: snap?.snapshot_at ?? null };
  } catch (e) {
    requests++;
    errors++;
    patches[s.name] = { patch: snap?.patch ?? null, status: snap ? 'fallback_snapshot' : 'error', evidence: `probe_failed: ${String(e.message || e)}`, snapshot_at: snap?.snapshot_at ?? null };
  }
}

const prevPatches = (prev && prev.patches) || {};
const changedSources = [];
for (const s of SOURCES) {
  const before = prevPatches[s.name] && prevPatches[s.name].patch;
  const after = patches[s.name] && patches[s.name].patch;
  if (before && after && String(before).toLowerCase() !== String(after).toLowerCase()) changedSources.push(s.name);
}
const state = {
  probed_at: new Date().toISOString(),
  mode: DRY ? 'dry_run' : 'live',
  requests,
  errors,
  changed: changedSources.length > 0,
  changed_sources: changedSources,
  patches,
};
fs.mkdirSync(path.dirname(STATE), { recursive: true });
fs.writeFileSync(STATE, JSON.stringify(state, null, 2) + '\n', 'utf8');

for (const s of SOURCES) console.log(`${s.name}: ${patches[s.name].patch ?? 'null'} (${patches[s.name].status})`);
console.log(`state=${STATE} requests=${requests}`);
if (changedSources.length) { console.log(`PATCH_CHANGED ${changedSources.join(',')}`); process.exitCode = 2; }
else if (SOURCES.every((s) => !patches[s.name].patch)) { process.exitCode = 1; }
else process.exitCode = 0;