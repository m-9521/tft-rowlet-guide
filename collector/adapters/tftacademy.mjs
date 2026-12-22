// TFT Academy tier list adapter — overseas source B.
// CLI (run_daily spawns it with NO args):
//   node adapters/tftacademy.mjs               # fetch /tierlist/comps, write raw + normalized
//   node adapters/tftacademy.mjs --dry-run     # ZERO network: re-parse existing raw snapshot, no writes
//   node adapters/tftacademy.mjs --out=<dir>   # raw -> <dir>/tftacademy/, normalized -> <dir>/normalized/
//   node adapters/tftacademy.mjs --raw-out=<dir> --norm-out=<dir>
//   node adapters/tftacademy.mjs --max-fetch=0 # alias of --dry-run
// Exit codes: 0 ok, 1 fatal, 3 normalized written from previous raw after a fetch failure.
//
// Source: https://tftacademy.com/tierlist/comps — SvelteKit <script type="application/json"
// data-sveltekit-fetched data-url="/api/tierlist/comps?set=19"> whose payload has
// {"body":"{\"guides\":[...]}"}; JSON.parse(JSON.parse(script).body).guides is saved to raw.
// TFT Academy is a curated tier list: no win/placement/pick rates and no sample size (null, never inferred).
// positioning: finalComp[].boardIndex 0..27 -> row = floor(boardIndex/7), col = boardIndex % 7.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadLatestH5, createAugmentRegistry } from '../augment_registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = 'tftacademy';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_URL = 'https://tftacademy.com/tierlist/comps';
const SET = 19;
const DEFAULT_PATCH = '19.1c';
const DEFAULT_PATCH_FAMILY = '19.1';

// Non-catalog board summons (positions are still shown in the board hex view, marked as 召唤物).
export const SUMMON_META = {
  TFT19_Demonvision_InfernalIdol: { key: 'TFT19_Demonvision_InfernalIdol', name: '地狱偶像', name_en: 'Infernal Idol', icon: 'assets/images/summons/InfernalIdol.jpg' },
  TFT19_Maracas: { key: 'TFT19_Maracas', name: '砂槌', name_en: 'Maracas', icon: 'assets/images/summons/Maracas.jpg' },
  TFT19_Bongos: { key: 'TFT19_Bongos', name: '邦戈鼓', name_en: 'Bongos', icon: 'assets/images/summons/Bongos.jpg' },
  TFT19_Rainstick: { key: 'TFT19_Rainstick', name: '雨棍', name_en: 'Rainstick', icon: 'assets/images/summons/Rainstick.jpg' },
  TFT19_Ukelele: { key: 'TFT19_Ukelele', name: '尤克里里', name_en: 'Ukelele', icon: 'assets/images/summons/Ukelele.jpg' },
  TFT19_Steeldrum: { key: 'TFT19_Steeldrum', name: '钢鼓', name_en: 'Steeldrum', icon: 'assets/images/summons/Steeldrum.jpg' },
  TFT19_Panflute: { key: 'TFT19_Panflute', name: '排箫', name_en: 'Panflute', icon: 'assets/images/summons/Panflute.jpg' },
  RakanClone: { key: 'RakanClone', name: '洛分身', name_en: 'Rakan Clone', icon: 'assets/images/heros/default/919497.jpg' },
};
export const SUMMON_BY_KEY = {
  InfernalIdol: SUMMON_META.TFT19_Demonvision_InfernalIdol,
  Oceansong19Bongos: SUMMON_META.TFT19_Bongos,
  Oceansong19Maracas: SUMMON_META.TFT19_Maracas,
  Oceansong19Rainstick: SUMMON_META.TFT19_Rainstick,
  Oceansong19Ukelele: SUMMON_META.TFT19_Ukelele,
  Oceansong19Steeldrums: SUMMON_META.TFT19_Steeldrum,
  Oceansong19Panflute: SUMMON_META.TFT19_Panflute,
  RakanClone: SUMMON_META.RakanClone,
  ...SUMMON_META,
};
const hexRC = (idx) => {
  if (!Number.isInteger(idx) || idx < 0 || idx > 27) return null;
  const r = Math.floor(idx / 7), c = idx % 7;
  return (r >= 0 && r < 4 && c >= 0 && c < 7) ? { row: r, col: c } : null;
};
const summonEntry = (meta, u, idx) => {
  const rc = hexRC(idx);
  if (!meta || !rc) return null;
  return {
    unit_key: meta.key, name: meta.name, name_en: meta.name_en, icon: meta.icon,
    cost: 0, star: Number.isInteger(u && u.stars) ? u.stars : null, items: [],
    is_summon: true, index: idx, row: rc.row, col: rc.col,
  };
};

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
      const res = await fetch(url, {
        headers: {
          'user-agent': UA,
          'accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          'accept-encoding': 'gzip, deflate',
          'accept-language': 'en-US,en;q=0.9'
        },
        redirect: 'follow',
        signal: AbortSignal.timeout(timeoutMs)
      });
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

function readIf(file, fallback = null) {
  try { return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fallback; } catch { return fallback; }
}

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

export function loadCatalog() {
  const dir = path.join(ROOT, 'catalog');
  const units = readJson(path.join(dir, 'units.json'));
  const traits = readJson(path.join(dir, 'traits.json'));
  const alias = readJson(path.join(dir, 'alias-map.json'));
  const itemsPath = fs.existsSync(path.join(dir, 'items.json')) ? path.join(dir, 'items.json') : path.join(dir, 'equips.json');
  const itemsRaw = readJson(itemsPath);
  const equips = Array.isArray(itemsRaw) ? itemsRaw : Object.values(itemsRaw || {});
  let emblem = {};
  try { emblem = readJson(path.join(dir, 'emblem-keymap.json')); } catch { emblem = {}; }
  const h5 = loadLatestH5(ROOT).doc;

  const unitsByKey = new Map(units.map(u => [u.key, u]));
  const unitsByKeyLower = new Map(units.map(u => [u.key.toLowerCase(), u]));
  const traitByKey = new Map(traits.map(t => [t.key, t]));
  const traitByKeyLower = new Map(traits.map(t => [t.key.toLowerCase(), t]));
  const aliasHeroes = alias.heroes || {};
  const aliasHeroesLower = new Map(Object.entries(aliasHeroes).map(([k, v]) => [k.toLowerCase(), v]));

  const itemKeys = new Set();
  for (const e of equips) if (e && e.key) itemKeys.add(e.key);
  for (const k of Object.keys(emblem || {})) itemKeys.add(k);
  for (const e of h5.equips19 || []) if (e && e.key) itemKeys.add(e.key);
  const itemByKeyLower = new Map([...itemKeys].map(k => [k.toLowerCase(), k]));
  const emblemTraitByItem = new Map();
  for (const e of equips) if (e && e.key && e.emblemTraitKey) emblemTraitByItem.set(e.key, e.emblemTraitKey);
  for (const [k, v] of Object.entries(emblem || {})) if (v && v.traitKey) emblemTraitByItem.set(k, v.traitKey);

  function canonUnit(raw) {
    if (raw == null) return null;
    const s = String(raw);
    if (unitsByKey.has(s)) return s;
    if (aliasHeroes[s] && unitsByKey.has(aliasHeroes[s].key)) return aliasHeroes[s].key;
    const l = s.toLowerCase();
    if (unitsByKeyLower.has(l)) return unitsByKeyLower.get(l).key;
    const ah = aliasHeroesLower.get(l);
    if (ah && unitsByKey.has(ah.key)) return ah.key;
    return null;
  }
  function canonTrait(raw) {
    if (raw == null) return null;
    const s = String(raw);
    if (traitByKey.has(s)) return s;
    const l = s.toLowerCase();
    return traitByKeyLower.has(l) ? traitByKeyLower.get(l).key : null;
  }
  function canonItem(raw) {
    if (raw == null) return null;
    const s = String(raw);
    if (itemKeys.has(s)) return s;
    return itemByKeyLower.get(s.toLowerCase()) || null;
  }

  // 海克斯强化统一复用 augment_registry.mjs（动态最新 h5 hexs19 + 异名别名 + ssszhutft 补充档案）
  const augReg = createAugmentRegistry(h5);
  const hexByHexId = augReg.byHexId;
  const matchHex = (raw) => augReg.match(raw);

  return { unitsByKey, traitByKey, itemKeys, h5, hexByHexId, matchHex, emblemTraitByItem, canonUnit, canonTrait, canonItem };
}

export function extractPatchFromHtml(html) {
  const m = html.match(/<meta[^>]+name=["']title["'][^>]*content=["'][^"']*?Patch\s*(\d+\.\d+[a-z]?)/i)
    || html.match(/Patch\s+(\d+\.\d+[a-z]?)/i);
  return m ? m[1].toLowerCase() : null;
}

export function extractGuidesFromHtml(html) {
  const re = /<script([^>]*)>([\s\S]*?)<\/script>/g;
  let m;
  const errs = [];
  while ((m = re.exec(html)) !== null) {
    const attrs = m[1] || '';
    const bodyTxt = m[2] || '';
    if (!bodyTxt.includes('finalComp') || !bodyTxt.includes('guides')) continue;
    try {
      const outer = JSON.parse(bodyTxt);
      let inner = outer;
      if (typeof outer?.body === 'string') inner = JSON.parse(outer.body);
      else if (outer?.guides === undefined && typeof outer?.body === 'object') inner = outer.body;
      const gs = inner?.guides;
      if (Array.isArray(gs) && gs.length && gs.some(g => g && g.finalComp)) {
        return { guides: gs, attrs };
      }
    } catch (e) {
      errs.push(e.message);
    }
  }
  throw new Error(`tftacademy page: guides script not found${errs.length ? ` (${errs[0]})` : ''}`);
}

export function normalize(guides, cat, opts = {}) {
  const unmatched_units = [], unmatched_items = [], unmatched_traits = [], unmatched_augments = [], invalidPositions = [];
  const warnings = [];
  const snapshotAt = new Date().toISOString();
  const patch = String(opts.patch || DEFAULT_PATCH).toLowerCase();
  const patchFamily = (patch.match(/^(\d+\.\d+)/) || [])[1] || DEFAULT_PATCH_FAMILY;
  const rows = [];

  for (const g of Array.isArray(guides) ? guides : []) {
    if (!g) continue;
    const finalComp = Array.isArray(g.finalComp) ? g.finalComp : [];
    const valid = [];
    const posSummons = [];

    for (const u of finalComp) {
      const rawUnit = u?.apiName;
      const canon = cat.canonUnit(rawUnit);
      if (!canon) {
        const sm = summonEntry(SUMMON_META[rawUnit], u, u && u.boardIndex);
        if (sm) { posSummons.push(sm); continue; }
        unmatched_units.push(String(rawUnit));
        continue;
      }
      const info = cat.unitsByKey.get(canon);
      const items = (Array.isArray(u.items) ? u.items : []).slice(0, 3).map(it => {
        const c = cat.canonItem(it);
        if (c) return c;
        unmatched_items.push(String(it));
        return it;
      });
      const star = Number.isInteger(u.stars) ? u.stars : null;
      const bi = u.boardIndex;
      let row = null, col = null;
      if (Number.isInteger(bi) && bi >= 0 && bi <= 27) {
        const r = Math.floor(bi / 7);
        const c = bi % 7;
        if (r >= 0 && r < 4 && c >= 0 && c < 7) { row = r; col = c; }
      }
      if (row === null || col === null) invalidPositions.push(`${g.compSlug || g.id}: ${rawUnit} boardIndex=${bi}`);
      valid.push({
        chessId: info.chessId,
        unit_key: canon,
        name: info.name,
        cost: info.cost,
        star,
        items,
        boardIndex: Number.isInteger(bi) ? bi : null,
        row,
        col,
        slot_index: valid.length
      });
    }

    // 保留重复棋子（如好事成双 / 多张同名单位）：槽位实例以 slot_index / boardIndex 区分，不按 unit_key 去重
    const roster = valid.map(v => ({
      chessId: v.chessId, unit_key: v.unit_key, name: v.name, cost: v.cost, star: v.star, items: v.items
    }));
    const posUnits = valid.filter(v => v.row !== null && v.col !== null).map(v => ({
      unit_key: v.unit_key, chessId: v.chessId, name: v.name, cost: v.cost, star: v.star, items: v.items,
      index: v.boardIndex, slot_index: v.slot_index, row: v.row, col: v.col
    }));

    // traits: catalog unit traits + emblem items worn on the board
    const traitCounts = new Map();
    const traitOrder = [];
    const traitFallbackName = new Map();
    const addTrait = (rawKey, fallbackName) => {
      const canon = cat.canonTrait(rawKey);
      const key = canon || String(rawKey);
      if (!canon) {
        unmatched_traits.push(String(rawKey));
        if (fallbackName && !traitFallbackName.has(key)) traitFallbackName.set(key, fallbackName);
      }
      if (!traitCounts.has(key)) { traitCounts.set(key, 0); traitOrder.push(key); }
      traitCounts.set(key, traitCounts.get(key) + 1);
    };
    for (const u of valid) {
      const info = cat.unitsByKey.get(u.unit_key);
      for (const t of info.traits || []) addTrait(t.key, t.name);
      for (const it of u.items) {
        const et = cat.emblemTraitByItem.get(it);
        if (et) addTrait(et, null);
      }
    }
    const traits = traitOrder.map(key => ({
      key,
      name: cat.traitByKey.get(key)?.name || traitFallbackName.get(key) || key,
      count: traitCounts.get(key)
    }));

    // declared_carry: canonical mainChampion if in catalog, else highest-cost itemized unit
    let declared_carry = cat.canonUnit(g.mainChampion?.apiName) || null;
    if (!declared_carry) {
      const itemized = valid.filter(u => u.items.length > 0);
      const pool = itemized.length ? itemized : valid;
      let best = null;
      for (const u of pool) {
        if (!best || (Number(u.cost) || 0) > (Number(best.cost) || 0)) best = u;
      }
      declared_carry = best?.unit_key || null;
    }

    // declared_trait: highest-count trait, tiebreak finalComp.find(x => x.trait)
    let declared_trait = null;
    let maxCount = -1;
    const tied = [];
    for (const key of traitOrder) {
      const c = traitCounts.get(key);
      if (c > maxCount) { maxCount = c; tied.length = 0; tied.push(key); }
      else if (c === maxCount) tied.push(key);
    }
    if (tied.length) {
      declared_trait = tied[0];
      if (tied.length > 1) {
        const prefEntry = finalComp.find(x => x && x.trait);
        if (prefEntry) {
          const pk = cat.canonTrait(prefEntry.trait) || prefEntry.trait;
          if (tied.includes(pk)) declared_trait = pk;
        }
      }
    }

    const augments = (Array.isArray(g.augments) ? g.augments : [])
      .filter(a => a && a.disabled !== true)
      .map(a => {
        const api = a.apiName || a.key || a.name || '';
        const h = cat.matchHex(api);
        if (h) {
          return {
            key: h.hexId,
            name: (h.searchNames?.US || [])[0] || api,
            name_cn: h.name || null,
            class: '特殊',
            stage: null,
            basis: 'tftacademy_curated'
          };
        }
        unmatched_augments.push(String(api));
        return { key: String(api), name: String(api), name_cn: null, class: '特殊', stage: null, basis: 'tftacademy_curated' };
      });

    const compId = g.compSlug || g.id || null;
    const itemKeysForSpecial = roster.flatMap(u => u.items || []);
    const required_emblems = [...new Set(itemKeysForSpecial.filter(k => /emblem/i.test(String(k)) || cat.emblemTraitByItem.has(cat.canonItem(k) || k)))];
    const heroAugEntry = augments.find(a => /HeroAugment/i.test(String(a.key || a.name || '')));
    const hero_augment_key = (heroAugEntry && heroAugEntry.key) || null;
    const hasHeroAug = !!hero_augment_key || (g.augmentTypes || []).some(x => String(x).toUpperCase() === 'HERO');
    const hasEmblem = required_emblems.length > 0;
    const hasArtifact = itemKeysForSpecial.some(k => /artifact/i.test(String(k)));
    const isX = String(g.tier || '').toUpperCase() === 'X';
    const sitReasons = [];
    if (hasHeroAug) sitReasons.push('英雄强化专属');
    if (hasEmblem) sitReasons.push('需特定转职');
    if (hasArtifact) sitReasons.push('神器限定');
    if (!sitReasons.length && isX) sitReasons.push('情境限定（TFT Academy X 级）');
    const is_situational = sitReasons.length > 0;
    const situational_reason = sitReasons.length ? sitReasons.join('；') : null;
    rows.push({
      source: SRC,
      source_comp_id: compId,
      source_comp_name: g.title || g.metaTitle || null,
      family_id: null,
      variant_id: null,
      set: SET,
      patch,
      patch_family: patchFamily,
      region: 'global',
      tier: null,
      cohort: null,
      queue: null,
      window: null,
      sample_size: null,
      ci: null,
      metrics: { avg_place: null, top4_rate: null, win_rate: null, pick_rate: null },
      pick_rate_basis: null,
      roster,
      traits,
      declared_carry,
      declared_trait,
      curated_tier: g.tier || null,
      is_situational,
      situational_reason,
      required_emblems,
      hero_augment: hasHeroAug,
      hero_augment_key,
      positioning: { basis: 'tftacademy_board_index', units: posUnits, summons: posSummons },
      augments,
      snapshot_at: snapshotAt,
      source_url: `${SOURCE_URL}/${g.compSlug || ''}`,
      flags: []
    });
  }

  const dedupe = arr => [...new Set(arr)];
  const uu = dedupe(unmatched_units);
  const ui = dedupe(unmatched_items);
  const ut = dedupe(unmatched_traits);
  const ua = dedupe(unmatched_augments);
  if (uu.length) warnings.push(`non-catalog units dropped (summons): ${uu.slice(0, 10).join(', ')}${uu.length > 10 ? ` (+${uu.length - 10})` : ''}`);
  if (ui.length) warnings.push(`unmapped items: ${ui.slice(0, 10).join(', ')}${ui.length > 10 ? ` (+${ui.length - 10})` : ''}`);
  if (ut.length) warnings.push(`unmapped traits: ${ut.slice(0, 10).join(', ')}${ut.length > 10 ? ` (+${ut.length - 10})` : ''}`);
  if (ua.length) warnings.push(`unmapped augments: ${ua.slice(0, 10).join(', ')}${ua.length > 10 ? ` (+${ua.length - 10})` : ''}`);
  if (invalidPositions.length) warnings.push(`invalid boardIndex dropped from positioning: ${invalidPositions.slice(0, 5).join('; ')}${invalidPositions.length > 5 ? ` (+${invalidPositions.length - 5})` : ''}`);

  return { rows, warnings, unmatched_units: uu, unmatched_items: ui, unmatched_traits: ut, unmatched_augments: ua };
}

export async function collect(opts = {}) {
  const { rawDir, normOut, dryRun = false, timeoutMs = 90000 } = opts;
  const stats = { requests: 0, warnings: [], failures: [] };
  fs.mkdirSync(rawDir, { recursive: true });
  const rawFile = path.join(rawDir, 'comps.json');
  const patchFile = path.join(rawDir, 'patch.json');
  const cat = loadCatalog();

  if (!dryRun) {
    try {
      const res = await httpGet(SOURCE_URL, { timeoutMs });
      stats.requests++;
      const { guides } = extractGuidesFromHtml(res.text);
      const pagePatch = extractPatchFromHtml(res.text);
      fs.writeFileSync(rawFile, JSON.stringify(guides, null, 1), 'utf8');
      fs.writeFileSync(patchFile, JSON.stringify({ patch: pagePatch, fetched_at: new Date().toISOString() }, null, 1), 'utf8');
    } catch (e) {
      stats.failures.push({ step: 'fetch', error: e.message, status: e.status ?? null });
      stats.warnings.push('fetch failed; falling back to cached raw snapshot');
    }
  }

  const rawTxt = readIf(rawFile);
  if (!rawTxt) throw new Error(`missing raw snapshot${dryRun ? ' (dry-run)' : ''}: ${rawFile}`);
  let rawPatch = null;
  try { const pj = JSON.parse(readIf(patchFile, 'null') || 'null'); rawPatch = pj && pj.patch || null; } catch { rawPatch = null; }
  if (!rawPatch) stats.warnings.push('patch metadata missing in raw/tftacademy/patch.json; fallback to default patch label');
  const parsed = JSON.parse(rawTxt);
  const guides = Array.isArray(parsed) ? parsed : (parsed?.guides || []);
  if (!guides.length) throw new Error(`tftacademy raw has no guides: ${rawFile}`);
  const out = normalize(guides, cat, { patch: rawPatch || undefined });
  stats.warnings.push(...out.warnings);

  if (!dryRun) {
    fs.mkdirSync(normOut, { recursive: true });
    fs.writeFileSync(path.join(normOut, `${SRC}.json`), JSON.stringify(out.rows, null, 1), 'utf8');
  }

  let rowMin = null, rowMax = null, colMin = null, colMax = null;
  for (const r of out.rows) for (const u of r.positioning.units) {
    if (rowMin === null || u.row < rowMin) rowMin = u.row;
    if (rowMax === null || u.row > rowMax) rowMax = u.row;
    if (colMin === null || u.col < colMin) colMin = u.col;
    if (colMax === null || u.col > colMax) colMax = u.col;
  }

  return {
    ...stats,
    rows: out.rows.length,
    patch: out.rows[0]?.patch || rawPatch || DEFAULT_PATCH,
    unmatched_units: out.unmatched_units,
    unmatched_items: out.unmatched_items,
    unmatched_traits: out.unmatched_traits,
    unmatched_augments: out.unmatched_augments,
    hex_row_range: [rowMin, rowMax],
    hex_col_range: [colMin, colMax],
    wrote: !dryRun,
    norm_file: path.join(normOut, `${SRC}.json`)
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
