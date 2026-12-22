// OP.GG TFT meta-trends comps adapter — overseas source B.
// CLI (run_daily spawns it with NO args):
//   node adapters/opgg.mjs                     # fetch global + 15 regions, write raw + normalized
//   node adapters/opgg.mjs --dry-run           # ZERO network: parse existing snapshots, no writes
//   node adapters/opgg.mjs --regions=global,kr # subset (probe; global + 1 region = 2 requests)
//   node adapters/opgg.mjs --out=<dir>         # raw -> <dir>/opgg/, normalized -> <dir>/normalized/
//   node adapters/opgg.mjs --raw-out=<dir> --norm-out=<dir>
// Exit codes: 0 ok, 1 fatal, 3 normalized written but some region/steps failed (previous raw kept).
//
// Endpoint: https://op.gg/tft/meta-trends/comps?region=<r>&tier=PLATINUM%2B&window=72
//   Region enum from site i18n tft.region.name: global/na/me/euw/eune/oce/kr/jp/br/las/lan/ru/tr/sea/tw/vn
//   Primary parse: the Next.js RSC payload embedded in the SSR HTML carries the structured
//   comp objects (id / stats / units / flexUnits / traits + lookup tables), which is the same
//   data OP.GG's own page renders. DOM regex parsing stays as a fallback for markup drift.
//   Per-region denominator: metadata.gameCount (fallback "Analyzed boards").
// Unit conversion: display "Pick rate" = players-per-lobby; contract pick_rate = games/boards*100.
// Stars are not shown => null. One title may repeat with different deckIds; both kept.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = 'opgg';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_URL = 'https://op.gg/tft/meta-trends/comps';
const SET = 19;
const REGIONS = ['na', 'me', 'euw', 'eune', 'oce', 'kr', 'jp', 'br', 'las', 'lan', 'ru', 'tr', 'sea', 'tw', 'vn'];
const unesc = s => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const urlFor = r => `${SOURCE_URL}?region=${r}&tier=PLATINUM%2B&window=72`;

function parseArgs(argv) {
  const a = { dryRun: false, rawOut: path.join(ROOT, 'raw', SRC), normOut: path.join(ROOT, 'normalized'), timeoutMs: 90000, regions: null };
  for (const s of argv) {
    if (s === '--dry-run' || s === '--max-fetch=0') a.dryRun = true;
    else if (s.startsWith('--out=')) { const d = s.slice(6); a.rawOut = path.join(d, SRC); a.normOut = path.join(d, 'normalized'); }
    else if (s.startsWith('--raw-out=')) a.rawOut = s.slice(10);
    else if (s.startsWith('--norm-out=')) a.normOut = s.slice(11);
    else if (s.startsWith('--timeout-ms=')) a.timeoutMs = Number(s.slice(13)) || a.timeoutMs;
    else if (s.startsWith('--regions=')) a.regions = s.slice(10).split(',').map(x => x.trim()).filter(Boolean);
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
      return { text: await res.text(), date: res.headers.get('date') };
    } catch (e) {
      lastErr = e;
      if (e.status === 403 || e.status === 429) throw e;
      if (i < retries) { await sleep(1500 * (i + 1)); continue; }
      throw e;
    }
  }
  throw lastErr;
}

// OP.GG SSR embeds the full structured comp payload in Next.js RSC flight chunks.
// Reading it avoids regex-scraping rendered HTML (article order / hero-augment cards /
// duplicated units / HTML entities), and keeps id/name/stats/units/traits from one object.
function extractRscPayload(html) {
  const re = /self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g;
  const parts = [];
  let m;
  while ((m = re.exec(html))) {
    try { parts.push(JSON.parse(m[1])); } catch { /* skip malformed chunk */ }
  }
  if (!parts.length) return null;
  const stream = parts.join('');
  let from = 0;
  while (true) {
    const idx = stream.indexOf('"payload":', from);
    if (idx < 0) return null;
    from = idx + 10;
    const brace = stream.indexOf('{', from);
    if (brace < 0 || stream.slice(from, brace).trim() !== '') continue;
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = brace; j < stream.length; j++) {
      const ch = stream[j];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) { end = j + 1; break; }
      }
    }
    if (end < 0) continue;
    try {
      const payload = JSON.parse(stream.slice(brace, end));
      if (payload && payload.tables && payload.value && Array.isArray(payload.value.comps)) return payload;
    } catch { /* try next payload */ }
  }
}

const roundN = (v, n) => {
  const x = Number(v);
  if (!Number.isFinite(x)) return null;
  const f = 10 ** n;
  return Math.round(x * f) / f;
};

function parseRscPage(payload, html, region, dom) {
  const tbl = payload.tables || {};
  const val = payload.value || {};
  const champs = Array.isArray(tbl.champions) ? tbl.champions : [];
  const traitsTbl = Array.isArray(tbl.traits) ? tbl.traits : [];
  const itemsTbl = Array.isArray(tbl.items) ? tbl.items : [];
  const meta = val.metadata || {};
  const gen = val.generation || {};
  const allComps = Array.isArray(val.comps) ? val.comps : [];
  const totalBoards = Number.isFinite(Number(meta.gameCount)) && Number(meta.gameCount) > 0
    ? Number(meta.gameCount)
    : (dom.totalBoards || null);
  const snapshotAt = meta.updatedAt || dom.snapshotAt || null;
  const patch = gen.patch || dom.patch || null;
  if (!totalBoards) return { totalBoards: null, snapshotAt, patch, rows: [], parser: 'rsc' };

  // Rendered cards (non-hero-augment) are what OP.GG shows on the comps page.
  const domIds = new Set([...String(html || '').matchAll(/<article id="tft-comp-([^"]+)"/g)].map((x) => x[1]));
  const comps = domIds.size
    ? allComps.filter((c) => c && domIds.has(String(c.id)))
    : allComps.filter((c) => c && !(Array.isArray(c.requirementBadges) && c.requirementBadges.some((b) => b && b.type === 'augment')));

  const byId = new Map();
  for (const c of comps) {
    const id = String(c.id || '');
    const name = String(c.name || '').trim();
    const stats = c.stats || {};
    const gamesN = Number(stats.count) || 0;
    if (!id || !name || !gamesN || byId.has(id)) continue;

    const roster = [];
    // 保留重复棋子实例（如好事成双）；不再按 champion key 合并/丢弃
    const units = [...(Array.isArray(c.units) ? c.units : []), ...(Array.isArray(c.flexUnits) ? c.flexUnits : [])];
    for (const u of units) {
      const ch = u ? champs[u.champion] : null;
      if (!ch || !ch.key) continue;
      const itemNames = (Array.isArray(u.items) ? u.items : []).slice(0, 3)
        .map((idx) => { const it = itemsTbl[idx]; return it && it.name ? unesc(String(it.name)) : null; })
        .filter(Boolean);
      const unitName = ch.name ? unesc(String(ch.name)) : null;
      const star = Number.isInteger(u.star) ? u.star : (Number.isInteger(u.observedStar) ? u.observedStar : null);
      roster.push({ chessId: null, unit_key: ch.key, name: unitName, cost: null, star, items: itemNames });
    }
    if (!roster.length) continue;

    const traits = (Array.isArray(c.traits) ? c.traits : [])
      .map((t) => {
        const tr = t ? traitsTbl[t.trait] : null;
        return tr && tr.name ? { name: unesc(String(tr.name)), count: t.count } : null;
      })
      .filter(Boolean);

    const flags = gamesN < 50 ? ['low_sample'] : [];
    const badgeReasons = new Set();
    const required_emblems = [];
    let hero_augment_key = null;
    for (const b of (Array.isArray(c.requirementBadges) ? c.requirementBadges : [])) {
      if (!b) continue;
      const bt = String(b.type || '').toLowerCase();
      const bk = String(b.key || '');
      if (bt === 'augment' || /HeroAugment/i.test(bk)) {
        badgeReasons.add('英雄强化专属');
        if (/HeroAugment/i.test(bk)) hero_augment_key = bk;
      } else if (bt === 'emblem' || /Emblem/i.test(bk)) {
        badgeReasons.add('需特定转职');
        if (bk && !required_emblems.includes(bk)) required_emblems.push(bk);
      } else if (bt === 'artifact' || /Artifact/i.test(bk)) badgeReasons.add('神器限定');
    }
    const is_situational = badgeReasons.size > 0;
    const situational_reason = is_situational ? [...badgeReasons].join('；') : null;
    byId.set(id, {
      source: SRC,
      source_comp_id: id,
      source_comp_name: name,
      family_id: null,
      variant_id: null,
      set: SET,
      patch: patch || 'unknown',
      patch_family: patch ? (patch.match(/^(\d+\.\d+)/) || [])[1] || null : null,
      region,
      tier: 'platinum_plus',
      cohort: null,
      queue: 'ranked',
      window: '72h',
      sample_size: gamesN,
      ci: null,
      metrics: {
        avg_place: roundN(stats.avgPlacement, 2),
        top4_rate: roundN(Number(stats.top4Rate) * 100, 2),
        win_rate: roundN(Number(stats.winRate) * 100, 2),
        pick_rate: +((gamesN / totalBoards) * 100).toFixed(3)
      },
      pick_rate_basis: `percent_of_boards = games/${totalBoards}*100 (display Pick rate is players-per-lobby = pick*8/100)`,
      roster,
      traits,
      is_situational,
      situational_reason,
      required_emblems,
      hero_augment: !!hero_augment_key,
      hero_augment_key,
      augments: [],
      snapshot_at: snapshotAt,
      source_url: SOURCE_URL,
      flags
    });
  }
  return { totalBoards, snapshotAt, patch, rows: [...byId.values()], parser: 'rsc', rsc_comps: allComps.length, dom_articles: domIds.size };
}

function parsePageDom(html, region, dom) {
  const totalBoards = dom.totalBoards;
  const snapshotAt = dom.snapshotAt;
  const patch = dom.patch;
  if (!totalBoards) return { totalBoards: null, snapshotAt, patch, rows: [], parser: 'dom' };

  const blocks = html.split('<article id="tft-comp-').slice(1);
  const byId = new Map();
  for (const b of blocks) {
    const block = b.slice(0, 40000);
    const name = (block.match(/<h2[^>]*><a[^>]*>([^<]+)<\/a>/) || [])[1];
    const link = block.match(/deckId=([^&"]+)[^"]*region=([^&"]+)[^"]*tier=([^&"]+)&amp;window=(\d+)/);
    const id = link ? link[1] : null;
    if (!id || byId.has(id)) continue;

    const stat = label => {
      const m = block.match(new RegExp('>' + label + '<\\/dt><dd[^>]*>([^<]+)<\\/dd>'));
      return m ? m[1] : null;
    };
    const place = stat('Avg\\. place');
    const win = stat('Win rate');
    const top4 = stat('Top 4 rate');
    const games = stat('Games');
    if (!name || !games) continue;

    const traits = [...block.matchAll(/aria-label="(\d+) ([^"]+)"/g)].map(m => ({ name: m[2], count: +m[1] }));

    const itemNames = {};
    for (const m of block.matchAll(/meta-trends\/item\/(DA_[A-Za-z0-9_]+)\?[^"]*"><span[^>]*aria-label="([^"]+)"/g)) itemNames[m[1]] = m[2];
    const roster = [];
    let cur = null;
    for (const m of block.matchAll(/meta-trends\/champion\/(DA_[A-Za-z0-9_]+)\?|meta-trends\/item\/(DA_[A-Za-z0-9_]+)\?/g)) {
      if (m[1]) {
        if (cur) roster.push(cur);
        cur = { chessId: null, unit_key: m[1], name: null, cost: null, star: null, items: [] };
      } else if (m[2] && cur && cur.items.length < 3) cur.items.push(unesc(itemNames[m[2]] || m[2]));
    }
    if (cur) roster.push(cur);
    // 保留重复棋子实例，不合并同名棋子
    for (const m of block.matchAll(/meta-trends\/champion\/(DA_[A-Za-z0-9_]+)\?[^"]*"><span[^>]*aria-label="([^"]+)"/g)) {
      for (const u of roster) if (u.unit_key === m[1] && !u.name) u.name = unesc(m[2]);
    }

    const gamesN = +games.replace(/,/g, '');
    const flags = gamesN < 50 ? ['low_sample'] : [];
    byId.set(id, {
      source: SRC,
      source_comp_id: id,
      source_comp_name: unesc(name.trim()),
      family_id: null,
      variant_id: null,
      set: SET,
      patch: patch || 'unknown',
      patch_family: patch ? patch.match(/^(\d+\.\d+)/)?.[1] : null,
      region,
      tier: 'platinum_plus',
      cohort: null,
      queue: 'ranked',
      window: '72h',
      sample_size: gamesN,
      ci: null,
      metrics: {
        avg_place: place ? +place : null,
        top4_rate: top4 ? +parseFloat(top4) : null,
        win_rate: win ? +parseFloat(win) : null,
        pick_rate: +((gamesN / totalBoards) * 100).toFixed(3)
      },
      pick_rate_basis: `percent_of_boards = games/${totalBoards}*100 (display Pick rate is players-per-lobby = pick*8/100)`,
      roster,
      traits,
      is_situational: false,
      situational_reason: null,
      required_emblems: [],
      hero_augment_key: null,
      augments: [],
      snapshot_at: snapshotAt,
      source_url: SOURCE_URL,
      flags
    });
  }
  return { totalBoards, snapshotAt, patch, rows: [...byId.values()], parser: 'dom' };
}

export function parsePage(html, region, fallbackSnapshot) {
  const boardsM = html.match(/Analyzed boards<!-- -->.*?<strong[^>]*>([\d,]+)<\/strong>/);
  const domTm = html.match(/dateTime="([^"]+)"/);
  const dom = {
    totalBoards: boardsM ? +boardsM[1].replace(/,/g, '') : null,
    snapshotAt: domTm ? domTm[1] : fallbackSnapshot,
    patch: (html.match(/\(patch (\d+\.\d+[a-z]?)\)/i) || [])[1] || null
  };
  const payload = extractRscPayload(html);
  if (payload) {
    try {
      const r = parseRscPage(payload, html, region, dom);
      if (r.totalBoards && r.rows.length) return r;
    } catch { /* fall back to DOM parse */ }
  }
  return parsePageDom(html, region, dom);
}

function readIf(file, fallback = null) {
  try { return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fallback; } catch { return fallback; }
}

export async function collect(opts = {}) {
  const { rawDir, normOut, dryRun = false, timeoutMs = 90000 } = opts;
  const regionsWanted = opts.regions || REGIONS;
  const doGlobal = !opts.regions || opts.regions.includes('global');
  const stats = { requests: 0, warnings: [], failed_regions: [], stale_regions: [], rate_limited: false };
  fs.mkdirSync(rawDir, { recursive: true });

  const gFile = path.join(rawDir, 'meta-trends-comps.html');
  if (!dryRun && doGlobal) {
    try {
      const res = await httpGet(urlFor('global'), { timeoutMs });
      stats.requests++;
      const p = parsePage(res.text, 'global', null);
      if (!p.totalBoards || !p.rows.length) throw new Error('global page parse failed (boards/comps missing)');
      fs.writeFileSync(gFile, res.text, 'utf8');
      await sleep(1200);
    } catch (e) {
      stats.failed_regions.push({ region: 'global', status: e.status === 429 ? 'rate_limited' : 'error', evidence: e.message });
      stats.warnings.push('global fetch failed; using previous snapshot');
      if (e.status === 429) stats.rate_limited = true;
    }
  }

  if (!dryRun && !stats.rate_limited) {
    for (const r of regionsWanted) {
      if (r === 'global') continue;
      const dir = path.join(rawDir, 'regions', r);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'meta-trends-comps.html');
      try {
        const res = await httpGet(urlFor(r), { timeoutMs });
        stats.requests++;
        const p = parsePage(res.text, r, null);
        if (!p.totalBoards || !p.rows.length) throw new Error(`${r}: boards/comps missing`);
        fs.writeFileSync(file, res.text, 'utf8');
        await sleep(1300);
      } catch (e) {
        const prev = readIf(file);
        if (prev && parsePage(prev, r, null).rows.length) {
          stats.stale_regions.push({ region: r, evidence: `${e.message}; kept previous snapshot` });
        } else {
          stats.failed_regions.push({ region: r, status: e.status === 429 ? 'rate_limited' : 'error', evidence: e.message });
        }
        if (e.status === 429) { stats.rate_limited = true; stats.warnings.push(`429 at region ${r}; stopped remaining regions`); break; }
      }
    }
  }

  // normalize from disk (global + every region directory present)
  const gHtml = readIf(gFile);
  let global = { rows: [], totalBoards: null, patch: null, snapshotAt: null };
  if (gHtml) {
    global = parsePage(gHtml, 'global', null);
    if (global.totalBoards) { /* ok */ } else stats.warnings.push('global snapshot missing/invalid');
  } else stats.warnings.push('no global snapshot on disk');

  const regions = [];
  for (const r of REGIONS) {
    const file = path.join(rawDir, 'regions', r, 'meta-trends-comps.html');
    const html = readIf(file);
    if (!html) continue;
    const p = parsePage(html, r, null);
    if (!p.totalBoards) continue;
    const stale = stats.stale_regions.some(x => x.region === r);
    regions.push({ region: r, status: stale ? 'stale_snapshot' : 'ok', comp_count: p.rows.length, total_boards: p.totalBoards, snapshot_at: p.snapshotAt, observations: p.rows });
  }

  const out = {
    generated_at: new Date().toISOString(),
    caliber: { tier: 'platinum_plus', window: '72h', queue: 'ranked', patch: global.patch || 'unknown', set: SET, source: SRC, entry_url: SOURCE_URL, fetch_pattern: '?region=<r>&tier=PLATINUM%2B&window=72' },
    regions,
    failed_regions: stats.failed_regions
  };

  if (!dryRun) {
    fs.mkdirSync(normOut, { recursive: true });
    fs.writeFileSync(path.join(normOut, `${SRC}.json`), JSON.stringify(global.rows, null, 1), 'utf8');
    fs.writeFileSync(path.join(normOut, `${SRC}_regions.json`), JSON.stringify(out, null, 1), 'utf8');
  }
  return {
    ...stats,
    rows: global.rows.length,
    regions_ok: regions.length,
    region_rows: regions.reduce((a, x) => a + x.comp_count, 0),
    patch: global.patch,
    parser: global.parser || null,
    wrote: !dryRun,
    norm_files: [path.join(normOut, `${SRC}.json`), path.join(normOut, `${SRC}_regions.json`)]
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const res = await collect({ rawDir: args.rawOut, normOut: args.normOut, dryRun: args.dryRun, timeoutMs: args.timeoutMs, regions: args.regions });
  console.log('[done]', JSON.stringify({ source: SRC, mode: args.dryRun ? 'dry_run' : 'live', api_requests: res.requests, ...res }, null, 2));
  const hardFail = res.failed_regions.length > 0 && res.rows === 0;
  const partial = res.failed_regions.some(f => f.region !== 'global') || res.stale_regions.length > 0;
  if (hardFail) process.exitCode = 1;
  else if (partial || res.rate_limited) process.exitCode = 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(e => { console.error('[FATAL]', e.stack || e.message); process.exitCode = 1; });
}