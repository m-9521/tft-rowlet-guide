// tactics.tools adapter — overseas source B.
// Fetch + normalize. CLI is invoked by collector/run_daily.mjs with NO args:
//   node adapters/tactics.mjs               # fetch raw snapshots + write normalized/tactics.json
//   node adapters/tactics.mjs --dry-run     # ZERO network: parse existing snapshots, no writes
//   node adapters/tactics.mjs --out=<dir>   # raw -> <dir>/<src>/, normalized -> <dir>/normalized/
//   node adapters/tactics.mjs --raw-out=<dir> --norm-out=<dir>   # separate destinations (probe)
//   node adapters/tactics.mjs --max-fetch=0 # alias of --dry-run
// Exit codes: 0 ok, 1 fatal, 3 normalized written but a fetch step failed (previous raw kept).
//
// Endpoints (verified 2026-12-10):
//   page      https://tactics.tools/team-compositions         -> patch id + display patch (SSR select)
//   api       https://api.tft.tools/team-compositions/1/<patchId>   (rankGroup 1 = Diamond+)
//   set data  https://ap.tft.tools/static/s19/data.js         (unit/trait/item display names)
//
// Unit conversion (verified against card text):
//   "Play Rate" is players-per-lobby; contract pick_rate = count/total*100 (share of boards).
//   top4_rate = top4/count*100, win_rate = win/count*100, avg_place as-is.
// Names: reproduced site formula (main trait + top carries), validated 27/27 against DOM cards.
// set190_traits_units.json is derived from the site JS bundle, not a network endpoint: it is
// cached in raw/tactics and reused; if absent the run warns and trait counts/breakpoints degrade.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = 'tactics';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_URL = 'https://tactics.tools/team-compositions';
const SET = 19;
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseArgs(argv) {
  const a = { dryRun: false, rawOut: path.join(ROOT, 'raw', SRC), normOut: path.join(ROOT, 'normalized'), timeoutMs: 90000 };
  for (const s of argv) {
    if (s === '--dry-run') a.dryRun = true;
    else if (s === '--max-fetch=0') a.dryRun = true;
    else if (s.startsWith('--out=')) { const d = s.slice(6); a.rawOut = path.join(d, SRC); a.normOut = path.join(d, 'normalized'); }
    else if (s.startsWith('--raw-out=')) a.rawOut = s.slice(10);
    else if (s.startsWith('--norm-out=')) a.normOut = s.slice(11);
    else if (s.startsWith('--timeout-ms=')) a.timeoutMs = Number(s.slice(13)) || a.timeoutMs;
  }
  return a;
}

async function httpGet(url, { timeoutMs = 90000, retries = 2 } = {}) {
  let lastErr = null;
  for (let i = 0; i <= retries; i++) {
    try {
      const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9', referer: SOURCE_URL }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 403) { const e = new Error(`HTTP 403 ${url}`); e.status = 403; throw e; }
      if (res.status === 429) {
        if (i >= 1) { const e = new Error(`HTTP 429 ${url}`); e.status = 429; throw e; }
        await sleep(5000); continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return { text: await res.text(), date: res.headers.get('date'), status: res.status };
    } catch (e) {
      lastErr = e;
      if (e.status === 403 || e.status === 429) throw e;
      if (i < retries) { await sleep(1500 * (i + 1)); continue; }
      throw e;
    }
  }
  throw lastErr;
}

function latestApiFile(rawDir) {
  const files = fs.existsSync(rawDir) ? fs.readdirSync(rawDir).filter(f => /^api_team-compositions_1_\d+\.json$/.test(f)) : [];
  if (!files.length) return null;
  files.sort((a, b) => (a.match(/_(\d+)\.json$/)[1] | 0) - (b.match(/_(\d+)\.json$/)[1] | 0));
  return path.join(rawDir, files[files.length - 1]);
}

function readSetData(rawDir) {
  const p = path.join(rawDir, 's19_data.js');
  const txt = fs.readFileSync(p, 'utf8');
  return JSON.parse(txt.match(/JSON\.parse\(`([\s\S]*?)`\)/)[1]);
}

export function loadSnapshots({ rawDir }) {
  const apiPath = latestApiFile(rawDir);
  if (!apiPath) throw new Error(`no api_team-compositions_1_*.json under ${rawDir}`);
  const api = JSON.parse(fs.readFileSync(apiPath, 'utf8'));
  const patchId = Number(path.basename(apiPath).match(/_1_(\d+)\.json$/)[1]);
  const data19 = readSetData(rawDir);
  let tun;
  const tunLocal = path.join(rawDir, 'set190_traits_units.json');
  const tunFallback = path.join(ROOT, 'raw', SRC, 'set190_traits_units.json');
  const tunPath = fs.existsSync(tunLocal) ? tunLocal : tunFallback;
  const warnings = [];
  if (!fs.existsSync(tunLocal)) warnings.push(`set190_traits_units.json not in ${rawDir}; using cached ${tunPath}`);
  tun = JSON.parse(fs.readFileSync(tunPath, 'utf8'));
  const pagePath = path.join(rawDir, 'team-compositions.html');
  const displayPatch = fs.existsSync(pagePath) ? (fs.readFileSync(pagePath, 'utf8').match(/MuiInput-input[^>]*">(19\.\d+[a-z]?)<\/div>/) || [])[1] : null;
  return { api, patchId, data19, tun, displayPatch: displayPatch || null, warnings };
}

export function normalize({ api, patchId, data19, tun, displayPatch }) {
  const unitName = k => (data19.units[k] && data19.units[k].name) || k;
  const traitName = k => (data19.traits[k] && data19.traits[k].name) || k;
  const itemName = k => (data19.items[k] && data19.items[k].name) || k;
  const unitCost = k => (tun.units[k] ? tun.units[k].tier : null);
  const traitBreak = (k, idx) => (tun.traits[k] ? (tun.traits[k].tiers[Math.max(idx - 1, 0)] ?? 0) : 0);

  const compName = (traits, carryUnits) => {
    const cand = traits.filter(t => traitBreak(t[0], t[1]) > 2);
    let main = null;
    if (cand.length) {
      const sorted = [...cand].sort((a, b) => b[2] * traitBreak(b[0], b[1]) - a[2] * traitBreak(a[0], a[1]));
      main = sorted[0][0];
    }
    const c1 = carryUnits[0];
    let c2 = null;
    if (carryUnits.length > 1 && (1.5 * carryUnits[1][1] > carryUnits[0][1] || main === null)) c2 = carryUnits[1][0];
    const parts = [];
    if (main) parts.push(traitName(main));
    parts.push(unitName(c1[0]));
    if (c2) parts.push('& ' + unitName(c2));
    return parts.join(' ');
  };

  const patch = displayPatch || `patch-${patchId}`;
  const patchFamily = patch.match(/^(\d+\.\d+)/)?.[1] || null;
  const snapshotAt = new Date().toISOString();
  const total = api.count;
  const rows = [];
  const seenCodes = new Map();

  for (const g of api.groups) {
    const f = g.full;
    if (!f || !f.count) continue;
    // 保留重复棋子（如好事成双）：按源数组槽位，不再用 Set 去重
    const board = (Array.isArray(f.comps?.[0]?.units) ? f.comps[0].units : []).slice();

    const starByUnit = {};
    for (const [u, star, n] of f.units) {
      const prev = starByUnit[u];
      if (!prev || n > prev.n || (n === prev.n && star > prev.star)) starByUnit[u] = { star, n };
    }
    const itemsByUnit = {};
    for (const it of f.unitItems) (itemsByUnit[it.unitId] ||= []).push(it);
    const roster = board.map(u => ({
      chessId: null,
      unit_key: u,
      name: unitName(u),
      cost: unitCost(u),
      star: starByUnit[u] ? starByUnit[u].star : null,
      items: (itemsByUnit[u] || []).sort((a, b) => b.count - a.count).slice(0, 3).map(x => itemName(x.itemId))
    }));

    const traitCount = {};
    for (const u of board) {
      const meta = tun.units[u];
      if (!meta) continue;
      for (const pair of meta.traits) for (const t of pair) traitCount[t] = (traitCount[t] || 0) + 1;
    }
    for (const sp of f.comps[0].spatItems) {
      const t = sp.replace(/_Emblem$/, '').replace(/19_Emblem$/, '19');
      if (t !== sp) traitCount[t] = (traitCount[t] || 0) + 1;
    }
    const traits = Object.entries(traitCount).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => ({ key: k, name: traitName(k), count: n }));

    const top4 = (f.top4 / f.count) * 100;
    const win = (f.win / f.count) * 100;
    const pick = (f.count / total) * 100;
    const flags = [];
    if (f.count < 50) flags.push('low_sample');
    if (f.count < 10 && top4 >= 90) flags.push('anomaly');

    const n = (seenCodes.get(f.code) || 0) + 1;
    seenCodes.set(f.code, n);
    const compId = n === 1 ? f.code : `${f.code}#${n}`;
    const spatItems = Array.isArray(f.comps?.[0]?.spatItems) ? f.comps[0].spatItems.slice() : [];
    const is_situational = spatItems.length > 0;
    const situational_reason = is_situational ? '需特定转职' : null;

    rows.push({
      source: SRC,
      source_comp_id: compId,
      source_comp_name: compName(f.traits, f.carryUnits),
      family_id: null,
      variant_id: null,
      set: SET,
      patch,
      patch_family: patchFamily,
      region: 'unspecified',
      tier: 'diamond_plus',
      cohort: null,
      queue: 'ranked',
      window: 'patch', // patch dropdown = [Last 2 Days] + per-patch buckets; selected patch 16243=19.1d
      sample_size: f.count,
      ci: null,
      metrics: { avg_place: +f.place.toFixed(2), top4_rate: +top4.toFixed(2), win_rate: +win.toFixed(2), pick_rate: +pick.toFixed(3) },
      pick_rate_basis: `percent_of_boards = count/${total}*100 (display Play Rate is players-per-lobby = pick*8/100)`,
      roster,
      traits,
      required_emblems: spatItems,
      is_situational,
      situational_reason,
      augments: [],
      snapshot_at: snapshotAt,
      source_url: SOURCE_URL,
      flags
    });
  }
  return { rows, patch, patchId, total };
}

export async function collect(opts = {}) {
  const { rawDir, normOut, dryRun = false, timeoutMs = 90000 } = opts;
  const stats = { requests: 0, warnings: [], failures: [] };
  fs.mkdirSync(rawDir, { recursive: true });

  if (!dryRun) {
    // 1) page -> patch id + display patch
    try {
      const page = await httpGet(SOURCE_URL, { timeoutMs });
      stats.requests++;
      const nd = page.text.match(/<script id="__NEXT_DATA__" type="application\/json">(.*?)<\/script>/s);
      if (!nd) throw new Error('__NEXT_DATA__ missing');
      const aperture = JSON.parse(nd[1]).props.pageProps.aperture;
      const patchId = Number(aperture.patch._0);
      const display = (page.text.match(/MuiInput-input[^>]*">(19\.\d+[a-z]?)<\/div>/) || [])[1];
      if (!patchId || !display) throw new Error('patch id / display patch not found in page');
      fs.writeFileSync(path.join(rawDir, 'team-compositions.html'), page.text, 'utf8');

      // 2) comps api for discovered patch
      await sleep(500);
      const apiRes = await httpGet(`https://api.tft.tools/team-compositions/1/${patchId}`, { timeoutMs });
      stats.requests++;
      const api = JSON.parse(apiRes.text);
      if (!Array.isArray(api.groups) || !api.groups.length) throw new Error('comps api returned no groups');
      fs.writeFileSync(path.join(rawDir, `api_team-compositions_1_${patchId}.json`), apiRes.text, 'utf8');

      // 3) set data names (static asset)
      await sleep(500);
      const sdata = await httpGet('https://ap.tft.tools/static/s19/data.js', { timeoutMs });
      stats.requests++;
      if (!/window\.data19=JSON\.parse\(`/.test(sdata.text)) throw new Error('s19 data.js shape changed');
      fs.writeFileSync(path.join(rawDir, 's19_data.js'), sdata.text, 'utf8');
    } catch (e) {
      stats.failures.push({ step: 'fetch', error: e.message, status: e.status ?? null });
      stats.warnings.push('fetch failed; falling back to previous raw snapshot');
    }
  }

  const snaps = loadSnapshots({ rawDir });
  stats.warnings.push(...snaps.warnings);
  if (!snaps.displayPatch) stats.warnings.push('display patch not parsed from page snapshot; patch id used as label');
  const apiUnits = new Set();
  for (const g of snaps.api.groups) for (const [u] of (g.full.units || [])) apiUnits.add(u);
  const unknownSet = [...apiUnits].filter(u => !snaps.tun.units[u]);
  const unknownName = [...apiUnits].filter(u => !snaps.data19.units[u]);
  if (unknownSet.length) stats.warnings.push(`set190_traits_units.json misses ${unknownSet.length} units of this patch (e.g. ${unknownSet.slice(0, 3).join(',')}); refresh derived assets`);
  if (unknownName.length) stats.warnings.push(`s19_data.js has no display name for ${unknownName.length} units`);
  const out = normalize(snaps);
  if (!dryRun) {
    fs.mkdirSync(normOut, { recursive: true });
    fs.writeFileSync(path.join(normOut, `${SRC}.json`), JSON.stringify(out.rows, null, 1), 'utf8');
  }
  return { ...stats, rows: out.rows.length, patch: out.patch, patch_id: out.patchId, total: out.total, wrote: !dryRun, norm_file: path.join(normOut, `${SRC}.json`) };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const res = await collect({ rawDir: args.rawOut, normOut: args.normOut, dryRun: args.dryRun, timeoutMs: args.timeoutMs });
  console.log('[done]', JSON.stringify({ source: SRC, mode: args.dryRun ? 'dry_run' : 'live', api_requests: res.requests, ...res }, null, 2));
  if (res.failures.length) process.exitCode = 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('[FATAL]', e.stack || e.message); process.exitCode = 1; });
}