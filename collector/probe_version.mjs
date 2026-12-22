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
// tactics/opgg/tftlabs/lolchess/tftacademy 轻量 GET 入口页按各站定向规则取 patch（允许 19.2 无字母后缀）；
// metatft 读 comps_stats 小包接口的 resolved_patch；失败时回退已落盘快照并标注 fallback_snapshot。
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
  { name: 'datatft', url: 'https://www.datatft.com/', kind: 'datatft_bootstrap' },
  { name: 'tactics', url: 'https://tactics.tools/team-compositions', kind: 'tactics_title' },
  { name: 'opgg', url: 'https://op.gg/tft/meta-trends/comps', kind: 'opgg_title' },
  { name: 'tftlabs', url: 'https://www.tftlabs.cc/en', kind: 'tftlabs_curated' },
  { name: 'metatft', url: 'https://api-hc.metatft.com/tft-comps-api/comps_stats?queue=1100&patch=current&days=2&rank=CHALLENGER,DIAMOND,GRANDMASTER,MASTER&permit_filter_adjustment=true', kind: 'metatft_resolved_patch' },
  { name: 'lolchess', url: 'https://lolchess.gg/meta', kind: 'lolchess_patch_version' },
  { name: 'tftacademy', url: 'https://tftacademy.com/tierlist/comps', kind: 'tftacademy_title' },
];

function snapshotPatch(name) {
  const p = path.join(HERE, 'normalized', `${name}.json`);
  if (!exists(p)) return null;
  const rows = readJson(p);
  return rows.length ? { patch: rows[0].patch ?? null, snapshot_at: rows[0].snapshot_at ?? null } : null;
}

// 严格补丁格式：19.<1-2位小版本><a-f字母后缀>。必须带字母后缀，
// 避免把 CSS 浮点（19.7、19.952）和 ISO 时间戳（19.432Z）误判为补丁号。
const PATCH_RE = /\b(19\.\d{1,2}[a-f])\b/gi;
function rankPatch(p) {
  const m = String(p).match(/^(\d+)\.(\d+)([a-z]?)$/i);
  return m ? [Number(m[1]), Number(m[2]), (m[3] || '').toLowerCase()] : [0, 0, ''];
}
function maxPatch(list) {
  const all = (list || []).filter(Boolean).slice().sort((a, b) => {
    const A = rankPatch(a), B = rankPatch(b);
    return A[0] - B[0] || A[1] - B[1] || A[2].localeCompare(B[2]);
  });
  return all.length ? all[all.length - 1].toLowerCase() : null;
}
function pickPatch(text, kind) {
  if (kind === 'datatft_bootstrap') {
    const m = text.match(/value\s*:\s*"(19\.\d{1,2}[a-f])"/i) || text.match(/"(19\.\d{1,2}[a-f])"/i);
    return m ? m[1] : null;
  }
  if (kind === 'metatft_resolved_patch') {
    const rp = text.match(/"resolved_patch"\s*:\s*\{([^}]*)\}/i);
    if (rp) {
      const p = rp[1].match(/"patch"\s*:\s*"(19\.\d{1,2}[a-z]?)"/i);
      const b = rp[1].match(/"b_patch_version"\s*:\s*"([a-z]?)"/i);
      if (p) return (p[1] + (b ? b[1] : '')).toLowerCase();
    }
  }
  if (kind === 'tactics_title') {
    const m = text.match(/<title>[^<]*?Patch\s*(19\.\d{1,2}[a-z]?)/i)
      || text.match(/patch-notes\/(19\.\d{1,2}[a-z]?)/i);
    if (m) return m[1].toLowerCase();
  }
  if (kind === 'opgg_title') {
    const m = text.match(/\(patch\s+(19\.\d{1,2}[a-z]?)\)/i);
    if (m) return m[1].toLowerCase();
    const vers = [...text.matchAll(/"patchVersion"\s*:\s*"(19\.\d{1,2}[a-z]?)"/gi)].map((x) => x[1]);
    const best = maxPatch(vers);
    if (best) return best;
  }
  if (kind === 'tftlabs_curated') {
    const m = text.match(/for patch\s+(19\.\d{1,2}[a-z]?)/i);
    if (m) return m[1].toLowerCase();
  }
  if (kind === 'lolchess_patch_version') {
    const vers = [...text.matchAll(/patchVersion\\*"\s*:\s*\\*"(19\.\d{1,2}[a-z]?)\\*"/gi)].map((x) => x[1]);
    const best = maxPatch(vers);
    if (best) return best;
  }
  if (kind === 'tftacademy_title') {
    const m = text.match(/<meta[^>]+name=["']title["'][^>]*content=["'][^"']*?Patch\s*(\d+\.\d+[a-z]?)/i)
      || text.match(/\(Patch\s*(\d+\.\d+[a-z]?)\)/i);
    if (m) return m[1].toLowerCase();
  }
  if (kind === 'opgg') {
    const m = text.match(/"patchVersion"\s*:\s*"(19\.\d{1,2}[a-f]?)"/i)
      || text.match(/"version"\s*:\s*"(19\.\d{1,2}[a-f]?)"/i);
    if (m) return m[1];
  }
  const all = [...text.matchAll(PATCH_RE)].map((m) => m[1]);
  const best = maxPatch(all);
  return best || null;
}
function evidenceOf(kind) {
  return ({
    datatft_bootstrap: 'static_bootstrap_version_array',
    metatft_resolved_patch: 'comps_stats_resolved_patch',
    tactics_title: 'entry_page_title',
    opgg_title: 'entry_page_title',
    tftlabs_curated: 'entry_page_curated_patch',
    lolchess_patch_version: 'entry_page_patchVersion_json',
    tftacademy_title: 'entry_page_meta_title',
  })[kind] || 'entry_page_regex';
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

async function probeDatatftBootstrap() {
  const site = 'https://www.datatft.com';
  let requests = 0;
  const home = await getText(site + '/'); requests++;
  const idx = (home.match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [])[0];
  let boot = null;
  if (idx) {
    const idxSrc = await getText(site + '/' + idx); requests++;
    boot = (idxSrc.match(/assets\/bootstrap-[A-Za-z0-9_-]+\.js/) || [])[0] || null;
  }
  if (!boot) boot = (home.match(/assets\/bootstrap-[A-Za-z0-9_-]+\.js/) || [])[0] || null;
  if (!boot) throw new Error('datatft bootstrap asset not found');
  const bs = await getText(site + '/' + boot); requests++;
  const vers = [...bs.matchAll(/value\s*:\s*"(19\.\d{1,2}[a-f]?)"/gi)].map((m) => m[1]);
  const best = maxPatch(vers);
  if (!best) throw new Error('datatft version array not found');
  return { patch: best, requests, asset: boot };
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
    let p;
    if (s.kind === 'datatft_bootstrap') {
      const r = await probeDatatftBootstrap();
      requests += r.requests;
      p = r.patch;
    } else {
      const text = await getText(s.url);
      requests++;
      p = pickPatch(text, s.kind);
    }
    if (!p) throw new Error('patch not found in page');
    patches[s.name] = { patch: p, status: 'live', evidence: evidenceOf(s.kind), snapshot_at: snap?.snapshot_at ?? null };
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