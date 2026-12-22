// TFT Labs adapter — overseas source B.
// CLI (run_daily spawns it with NO args):
//   node adapters/tftlabs.mjs                 # fetch /en + /en/augments, write raw + normalized
//   node adapters/tftlabs.mjs --dry-run       # ZERO network: parse existing snapshots, no writes
//   node adapters/tftlabs.mjs --out=<dir>     # raw -> <dir>/tftlabs/, normalized -> <dir>/normalized/
//   node adapters/tftlabs.mjs --raw-out=<dir> --norm-out=<dir>
// Exit codes: 0 ok, 1 fatal, 3 normalized written from previous raw after fetch failure.
//
// Endpoints (verified 2026-12-10):
//   https://www.tftlabs.cc/en            -> RSC flight payload with the comps array (board_json/augments)
//   https://www.tftlabs.cc/en/augments   -> RSC payload with the augment dictionary (name/rounds)
// TFT Labs is a curation tier list: no win/placement/pick rates and no sample size (null, never inferred).
// Augment columns: comp.augment_priority (돈/아이템/전투) = detail page "1st Gold / 2nd Items / 3rd Combat".
// class = source row label; stage = single offered round from the augment dict, else null.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = 'tftlabs';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_URL = 'https://www.tftlabs.cc/en';
const AUG_URL = 'https://www.tftlabs.cc/en/augments';
const CLASS_MAP = { '돈': '经济', '아이템': '装备', '전투': '战力' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

function parseArgs(argv) {
  const a = { dryRun: false, rawOut: path.join(ROOT, 'raw', SRC), normOut: path.join(ROOT, 'normalized'), timeoutMs: 90000 };
  for (const s of argv) {
    if (s === '--dry-run' || s === '--max-fetch=0') a.dryRun = true;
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
      const res = await fetch(url, { headers: { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
      if (res.status === 403) { const e = new Error(`HTTP 403 ${url}`); e.status = 403; throw e; }
      if (res.status === 429) {
        if (i >= 1) { const e = new Error(`HTTP 429 ${url}`); e.status = 429; throw e; }
        await sleep(5000); continue;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      if (e.status === 403 || e.status === 429) throw e;
      if (i < retries) { await sleep(1500 * (i + 1)); continue; }
      throw e;
    }
  }
  throw lastErr;
}

function decodeRsc(html) {
  const parts = [];
  for (const m of html.matchAll(/self\.__next_f\.push\(\[1,(".*?")\]\)<\/script>/gs)) {
    try { parts.push(JSON.parse(m[1])); } catch { /* skip malformed push */ }
  }
  return parts.join('');
}

function extractArray(s, start) {
  let depth = 0, instr = false, esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (instr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') instr = false;
    } else if (c === '"') instr = true;
    else if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) return s.slice(start, i + 1); }
  }
  return null;
}

export function extractComps(html) {
  const txt = decodeRsc(html);
  let best = [];
  const needle = '"comps":[';
  for (let j = txt.indexOf(needle); j >= 0; j = txt.indexOf(needle, j + 1)) {
    const arr = extractArray(txt, j + needle.length - 1);
    if (!arr || !arr.includes('"board_json"')) continue;
    try {
      const data = JSON.parse(arr);
      if (data.length > best.length) best = data;
    } catch { /* skip */ }
  }
  return best;
}

export function extractAugDict(html) {
  const txt = decodeRsc(html);
  const dict = {};
  for (const m of txt.matchAll(/\{"key":"(S19_[A-Za-z0-9_]+)","name_ko":"([^"]*)","name_en":"([^"]*)","icon":"([^"]*)","rarity":(\d+)/g)) {
    dict[m[1]] = { name_ko: m[2], name_en: m[3], icon: m[4], rarity: +m[5] };
  }
  for (const m of txt.matchAll(/\{"key":"(S19_[A-Za-z0-9_]+)"[^{}]*?"rounds":\[([^\]]*)\]/g)) {
    if (dict[m[1]]) dict[m[1]].rounds = [...m[2].matchAll(/"([^"]+)"/g)].map(x => x[1]);
  }
  return dict;
}

function patchFromHtml(html) {
  const m = html.match(/for patch (\d+\.\d+[A-Za-z]?)/i) || html.match(/patch (\d+\.\d+[a-z]?)/i);
  return m ? m[1] : null;
}

export function normalizeSnapshots({ comps, augDict, patch, data19, tun, snapshotAt, detailSlugs = null }) {
  const norm = k => k.replace(/^TFT_Item_/, '').replace(/^DA_/, '').toLowerCase();
  const itemNameByNorm = {};
  for (const [k, v] of Object.entries(data19.items)) itemNameByNorm[norm(k)] = v.name;
  const itemName = k => itemNameByNorm[norm(k)] || k.replace(/^TFT_Item_/, '').replace(/([a-z])([A-Z])/g, '$1 $2');

  const augName = key => {
    const d = augDict[key] || augDict[key.replace(/_\d+$/, '')];
    if (!d) return key;
    return d.name_ko || d.name_en || key;
  };
  const augStage = key => {
    const d = augDict[key] || augDict[key.replace(/_\d+$/, '')];
    return d && d.rounds && d.rounds.length === 1 ? d.rounds[0] : null;
  };
  const augmentsOf = c => {
    const out = [];
    const labels = c.augment_priority || [];
    (c.augments || []).forEach((row, i) => {
      for (const a of row) out.push({ name: augName(a.key), name_cn: '', class: CLASS_MAP[labels[i]] ?? null, stage: augStage(a.key), basis: 'curated', key: a.key });
    });
    return out;
  };

  const nameNorm = s => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  const keyByNorm = {};
  for (const [k, v] of Object.entries(data19.units)) keyByNorm[nameNorm(v.name)] = k;
  const toDA = k => {
    if (tun.units[k]) return k;
    if (keyByNorm[nameNorm(k)]) return keyByNorm[nameNorm(k)];
    return Object.keys(tun.units).find(x => nameNorm(x.replace(/^DA_/, '').replace(/19(_Indie)?$/, '')) === nameNorm(k)) || null;
  };
  const traitName = k => (data19.traits[k] && data19.traits[k].name) || k;

  const rows = [];
  const warnings = [];
  for (const c of comps) {
    let board;
    if (Array.isArray(c.board)) board = c.board;
    else {
      try { board = JSON.parse(c.board_json); } catch { warnings.push(`unresolved board for ${c.slug}`); continue; }
    }
    const roster = board.map(b => ({
      chessId: null,
      unit_key: b.championKey,
      name: null,
      cost: null,
      star: b.stars ?? null,
      items: (b.items || []).map(itemName)
    }));
    const traitCount = {};
    for (const b of board) {
      const key = toDA(b.championKey);
      const meta = key && tun.units[key];
      if (!meta) continue;
      for (const pair of meta.traits) for (const t of pair) traitCount[t] = (traitCount[t] || 0) + 1;
    }
    const traits = Object.entries(traitCount).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => ({ key: k, name: traitName(k), count: n }));

    const tlItems = board.flatMap(b => b.items || []);
    const required_emblems = [...new Set(tlItems.filter(x => /emblem/i.test(String(x))))];
    const tlHeroAug = /HeroAugment/i.test(JSON.stringify(c.augments || []));
    const hero_augment_key_raw = (() => {
      for (const row of (c.augments || [])) for (const a of (row || [])) if (a && /HeroAugment/i.test(String(a.key || ''))) return String(a.key);
      return null;
    })();
    const tlEmblem = required_emblems.length > 0;
    const tlArtifact = tlItems.some(x => /artifact|ornn/i.test(String(x)));
    const tlReasons = [];
    if (tlHeroAug) tlReasons.push('英雄强化专属');
    if (tlEmblem) tlReasons.push('需特定转职');
    if (tlArtifact) tlReasons.push('神器限定');
    const is_situational = tlReasons.length > 0;
    const situational_reason = tlReasons.length ? tlReasons.join('；') : null;
    const hasDetail = detailSlugs && detailSlugs.has(String(c.slug));

    rows.push({
      source: SRC,
      source_comp_id: c.slug,
      source_comp_name: c.title,
      family_id: null,
      variant_id: null,
      set: 19,
      patch: patch || 'unknown',
      patch_family: patch ? patch.match(/^(\d+\.\d+)/)?.[1] : null,
      region: 'unspecified',
      tier: null,
      cohort: null,
      queue: null,
      window: null,
      sample_size: null,
      ci: null,
      metrics: { avg_place: null, top4_rate: null, win_rate: null, pick_rate: null },
      roster,
      traits,
      is_situational,
      situational_reason,
      required_emblems,
      hero_augment: tlHeroAug,
      hero_augment_key: hero_augment_key_raw,
      augments: augmentsOf(c).map(({ key, ...a }) => a),
      snapshot_at: snapshotAt,
      source_url: hasDetail ? `https://www.tftlabs.cc/en/comps/${encodeURIComponent(String(c.slug))}` : SOURCE_URL,
      flags: []
    });
  }

  const augItems = comps.map(c => ({
    source: SRC,
    source_comp_id: c.slug,
    source_comp_name: c.title,
    augments: augmentsOf(c).map(({ key, ...a }) => a)
  })).filter(x => x.augments.length);

  const augOut = {
    generated_at: snapshotAt,
    coverage_note: [
      'tftlabs: comps with augment lists / total = ' + augItems.length + '/' + comps.length + '; class = source row label (돈→经济 / 아이템→装备 / 전투→战力),',
      'stage = augment offered in exactly one round (rounds len==1) else null; basis=curated; names from tftlabs own augment dictionary.',
      'legacy augment keys absent from the dictionary fall back to the raw key.',
      'tactics: comps API augment fields are empty — nothing collected.',
      'opgg: meta-trends comps expose no augment field; challenger-picks augment content is TFT Labs data and is not alignable to OP.GG comp clusters.',
      'No source publishes augment win rates here; nothing is ranked by performance.'
    ].join(' '),
    items: augItems,
    failed: [
      { source: 'tactics', reason: 'api.tft.tools comps groups have empty augmentSingles/aug1s/aug2s/aug3s; no augment UI on comp cards' },
      { source: 'opgg', reason: 'meta-trends comps carry no augment data; challenger-picks augment priority belongs to TFT Labs decks, not alignable to OP.GG comp clusters' }
    ]
  };

  return { rows, augOut, augItems: augItems.length, warnings };
}

function loadTacticsAssets(rawDir) {
  const candidates = [rawDir, path.join(ROOT, 'raw', 'tactics')];
  const s19Path = candidates.map(d => path.join(d, 's19_data.js')).find(f => fs.existsSync(f));
  const tunPath = candidates.map(d => path.join(d, 'set190_traits_units.json')).find(f => fs.existsSync(f));
  if (!s19Path || !tunPath) throw new Error('tactics s19_data.js / set190_traits_units.json not found (needed for names/traits)');
  const s19 = fs.readFileSync(s19Path, 'utf8');
  return { data19: JSON.parse(s19.match(/JSON\.parse\(`([\s\S]*?)`\)/)[1]), tun: JSON.parse(fs.readFileSync(tunPath, 'utf8')) };
}

export async function collect(opts = {}) {
  const { rawDir, normOut, dryRun = false, timeoutMs = 90000 } = opts;
  const stats = { requests: 0, warnings: [], failures: [] };
  fs.mkdirSync(rawDir, { recursive: true });
  const enFile = path.join(rawDir, 'en.html');
  const compsFile = path.join(rawDir, 'comps.json');
  const augFile = path.join(rawDir, 'augments-en.html');
  const dictFile = path.join(rawDir, 'augment_dict.json');

  if (!dryRun) {
    try {
      const html = await httpGet(SOURCE_URL, { timeoutMs });
      stats.requests++;
      const comps = extractComps(html);
      if (comps.length < 10) throw new Error(`comps array too small (${comps.length})`);
      fs.writeFileSync(enFile, html, 'utf8');
      fs.writeFileSync(compsFile, JSON.stringify(comps, null, 1), 'utf8');
      await sleep(600);
    } catch (e) {
      stats.failures.push({ step: 'comps', error: e.message, status: e.status ?? null });
      stats.warnings.push('comps fetch failed; using previous snapshot');
    }
    try {
      const html = await httpGet(AUG_URL, { timeoutMs });
      stats.requests++;
      const dict = extractAugDict(html);
      if (Object.keys(dict).length < 50) throw new Error(`augment dict too small (${Object.keys(dict).length})`);
      fs.writeFileSync(augFile, html, 'utf8');
      fs.writeFileSync(dictFile, JSON.stringify(dict, null, 1), 'utf8');
    } catch (e) {
      stats.failures.push({ step: 'augments', error: e.message, status: e.status ?? null });
      stats.warnings.push('augment dict fetch failed; using previous snapshot');
    }
  }

  const comps = JSON.parse(fs.readFileSync(compsFile, 'utf8'));
  const augDict = JSON.parse(fs.readFileSync(dictFile, 'utf8'));
  const enHtml = fs.existsSync(enFile) ? fs.readFileSync(enFile, 'utf8') : '';
  const patch = enHtml ? patchFromHtml(enHtml) : null;
  const detailSlugs = new Set([...enHtml.matchAll(/href="\/en\/comps\/([^"?#]+)"/g)].map(m => m[1]));
  const { data19, tun } = loadTacticsAssets(rawDir);
  const snapshotAt = new Date().toISOString();
  const out = normalizeSnapshots({ comps, augDict, patch, data19, tun, snapshotAt, detailSlugs });
  stats.warnings.push(...out.warnings);

  if (!dryRun) {
    fs.mkdirSync(normOut, { recursive: true });
    fs.writeFileSync(path.join(normOut, `${SRC}.json`), JSON.stringify(out.rows, null, 1), 'utf8');
    fs.writeFileSync(path.join(normOut, 'augments.json'), JSON.stringify(out.augOut, null, 1), 'utf8');
  }
  return {
    ...stats,
    rows: out.rows.length,
    augments_comps: out.augItems,
    patch,
    wrote: !dryRun,
    norm_files: [path.join(normOut, `${SRC}.json`), path.join(normOut, 'augments.json')]
  };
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