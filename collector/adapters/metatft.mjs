// MetaTFT comps adapter — overseas source B.
// CLI (run_daily spawns it with NO args):
//   node adapters/metatft.mjs               # fetch comps_data + comps_stats, write raw + normalized
//   node adapters/metatft.mjs --dry-run     # ZERO network: re-parse existing raw snapshots, no writes
//   node adapters/metatft.mjs --out=<dir>   # raw -> <dir>/metatft/, normalized -> <dir>/normalized/
//   node adapters/metatft.mjs --raw-out=<dir> --norm-out=<dir>
//   node adapters/metatft.mjs --max-fetch=0 # alias of --dry-run
// Exit codes: 0 ok, 1 fatal, 3 normalized written from previous raw after a fetch failure.
//
// Endpoints (verified 2026-12-15):
//   https://api-hc.metatft.com/tft-comps-api/comps_data
//   https://api-hc.metatft.com/tft-comps-api/comps_stats?queue=1100&patch=current&days=2&rank=CHALLENGER,DIAMOND,GRANDMASTER,MASTER&permit_filter_adjustment=true
// Unit conversion: pick_rate = count/totalBoards*100 (share of boards); avg_place/top4_rate/win_rate
// are recomputed from the 8 placement bins, never copied from display percentages.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadLatestH5, createAugmentRegistry } from '../augment_registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = 'metatft';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_URL = 'https://www.metatft.com/comps';
const COMPS_DATA_URL = 'https://api-hc.metatft.com/tft-comps-api/comps_data';
const COMPS_STATS_URL = 'https://api-hc.metatft.com/tft-comps-api/comps_stats?queue=1100&patch=current&days=2&rank=CHALLENGER,DIAMOND,GRANDMASTER,MASTER&permit_filter_adjustment=true';
const COMP_DETAILS_URL = 'https://api-hc.metatft.com/tft-comps-api/comp_details';
const RAW_PRO_FILE = 'pro_augments.json';
const RAW_EMBLEM_FILE = 'emblem_builds.json';
const SET = 19;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const round2 = x => Math.round((x + Number.EPSILON) * 100) / 100;
const round3 = x => Math.round((x + Number.EPSILON) * 1000) / 1000;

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
          'accept': 'application/json,text/plain,*/*',
          'accept-encoding': 'gzip, deflate',
          'accept-language': 'en-US,en;q=0.9',
          'referer': 'https://www.metatft.com/'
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

  const heroEnByKey = new Map();
  for (const h of h5.heros19 || []) {
    if (!h || !h.key) continue;
    heroEnByKey.set(h.key, (h.searchNames && h.searchNames.US && h.searchNames.US[0]) || h.displayName || h.title || null);
  }
  const traitEnByKey = new Map();
  for (const r of [...(h5.races19 || []), ...(h5.jobs19 || [])]) {
    if (!r || !r.key) continue;
    traitEnByKey.set(r.key, (r.searchNames && r.searchNames.US && r.searchNames.US[0]) || r.name || null);
  }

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
  const emblemKeys = new Set(Object.keys(emblem || {}).map(k => k.toLowerCase()));
  for (const e of equips) {
    if (e && e.key && (/emblem/i.test(e.key) || /zhuanzhi/i.test(String(e.type || '')))) emblemKeys.add(e.key.toLowerCase());
  }
  function isEmblemItem(raw) {
    if (raw == null) return false;
    const c = canonItem(raw) || String(raw);
    return emblemKeys.has(c.toLowerCase()) || /emblem/i.test(c);
  }
  function unitDisplay(key) {
    const c = canonUnit(key) || key;
    return heroEnByKey.get(c) || unitsByKey.get(c)?.name || String(key || '');
  }
  function traitDisplay(key) {
    const c = canonTrait(key) || key;
    return traitEnByKey.get(c) || traitByKey.get(c)?.name || String(key || '');
  }
  // 海克斯强化统一复用 augment_registry.mjs（动态最新 h5 hexs19 + 异名别名 + ssszhutft 补充档案）
  const augReg = createAugmentRegistry(h5);
  const hexByKey = augReg.byHexId;
  const canonHex = (raw) => augReg.match(raw);
  return { unitsByKey, traitByKey, itemKeys, emblem, h5, canonUnit, canonTrait, canonItem, isEmblemItem, canonUnitDisplay: unitDisplay, unitDisplay, traitDisplay, hexByKey, canonHex };
}

/* MetaTFT「Pro Augments」：来自 comp_details 的 results.proComps（职业选手/攻略作者
   关联到该阵容的 Pro Comp）。站点前端默认选中按 distance 升序的第一个 proComp，
   并在其 variations 里找 type==='tierlist' 且标题含 "augment" 的梯队表（tiers[].content[].apiName）。
   与站点读取逻辑一致；没有该梯队表则视为无 Pro Augments，不猜。 */
export function extractProAugments(compDetailsJson) {
  const pcs = compDetailsJson && compDetailsJson.results && compDetailsJson.results.proComps;
  if (!Array.isArray(pcs) || !pcs.length) return null;
  const sorted = pcs.slice().sort((a, b) => (Number(a && a.distance) || 0) - (Number(b && b.distance) || 0));
  const p = sorted[0];
  const c = p && p.content && p.content.content;
  const vars = c && Array.isArray(c.variations) ? c.variations : [];
  const tl = vars.find((v) => v && v.type === 'tierlist' && typeof v.title === 'string' && /augment/i.test(v.title));
  if (!tl || !Array.isArray(tl.tiers)) return null;
  const tiers = [];
  for (const t of tl.tiers) {
    if (!t || !Array.isArray(t.content)) continue;
    const items = t.content
      .filter((x) => x && x.apiName && (x.type === 'augment' || !x.type))
      .map((x) => String(x.apiName));
    if (items.length) tiers.push({ label: String(t.label == null ? '' : t.label), items });
  }
  if (!tiers.length) return null;
  return {
    title: (p.content && p.content.metadata && p.content.metadata.title) || null,
    author: (p.content && p.content.author && p.content.author.riotid) || null,
    variation_title: String(tl.title),
    tiers,
  };
}

export function proAugmentsToEntries(ex, cat) {
  if (!ex || !Array.isArray(ex.tiers)) return [];
  const out = [];
  const seen = new Set();
  for (const tier of ex.tiers) {
    for (const apiName of tier.items || []) {
      if (!apiName) continue;
      const h = cat && cat.canonHex ? cat.canonHex(apiName) : null;
      const hexId = h ? h.hexId : apiName;
      if (seen.has(hexId)) continue;
      seen.add(hexId);
      out.push({
        key: hexId,
        name: apiName,
        name_cn: h ? (h.name || null) : null,
        class: '特殊',
        stage: null,
        stage_source: 'none',
        basis: 'metatft_pro_augments',
        tier: tier.label || null
      });
    }
  }
  return out;
}

export function extractEmblemDetails(detailsJson, cat) {
  const res = detailsJson && detailsJson.results;
  if (!res || typeof res !== 'object') return null;
  const isEmb = (k) => {
    if (!k) return false;
    if (cat && typeof cat.isEmblemItem === 'function') return cat.isEmblemItem(k);
    return /emblem|TFT_Emblem_CHANGEME/i.test(String(k));
  };
  const overall = res.overall && typeof res.overall === 'object'
    ? {
        count: Number.isFinite(Number(res.overall.count)) ? Number(res.overall.count) : null,
        avg: Number.isFinite(Number(res.overall.avg)) ? Number(res.overall.avg) : null,
      }
    : null;
  const item_units = [];
  for (const it of Array.isArray(res.itemNames) ? res.itemNames : []) {
    if (!it || !isEmb(it.itemNames)) continue;
    const units = (Array.isArray(it.units) ? it.units : [])
      .map((u) => ({
        unit: String(u && (u.units || u.unit) || ''),
        count: Number(u && u.count) || 0,
        avg: Number.isFinite(Number(u && u.avg)) ? Number(u.avg) : null,
        place_change: Number.isFinite(Number(u && u.place_change)) ? Number(u.place_change) : null,
        unit_pick: Number.isFinite(Number(u && u.unit_pick)) ? Number(u.unit_pick) : null,
        item_pick: Number.isFinite(Number(u && u.item_pick)) ? Number(u.item_pick) : null,
      }))
      .filter((u) => u.unit && u.count > 0);
    item_units.push({
      emblem: String(it.itemNames),
      count: Number(it.count) || 0,
      avg: Number.isFinite(Number(it.avg)) ? Number(it.avg) : null,
      pcnt: Number.isFinite(Number(it.pcnt)) ? Number(it.pcnt) : null,
      units,
    });
  }
  const builds = [];
  for (const b of Array.isArray(res.builds) ? res.builds : []) {
    if (!b || !Array.isArray(b.buildName) || !b.buildName.some((k) => isEmb(k))) continue;
    builds.push({
      unit: String(b.unit || ''),
      buildName: b.buildName.slice(0, 3).map(String),
      count: Number(b.count) || 0,
      avg: Number.isFinite(Number(b.avg)) ? Number(b.avg) : null,
      place_change: Number.isFinite(Number(b.place_change)) ? Number(b.place_change) : null,
    });
  }
  if (!item_units.length && !builds.length) return null;
  return { overall, item_units, builds };
}

export function normalize(stats, data, cat, proComps = {}) {
  const totalBoardsRaw = stats?.results?.find(r => r && r.cluster === '')?.places?.[0];
  const totalBoards = Number(totalBoardsRaw);
  if (!Number.isFinite(totalBoards) || totalBoards <= 0) throw new Error('metatft stats missing totalBoards (cluster "" row)');

  const rp = stats.resolved_patch;
  const rpText = typeof rp === 'string' ? rp : (rp && typeof rp === 'object' ? `${rp.patch || ''}${rp.b_patch_version || ''}` : '');
  const patch = ((String(rpText).match(/19\.\d+[a-z]?/i) || [''])[0]).toLowerCase() || '19.1c';
  const patchFamily = (patch.match(/^(\d+\.\d+)/) || [])[1] || null;

  const details = data?.results?.data?.cluster_details;
  if (!details || typeof details !== 'object') throw new Error('metatft comps_data missing results.data.cluster_details');

  const warnings = [];
  const unmatched_units = [], unmatched_items = [], unmatched_traits = [];
  let missingDetails = 0;
  const updatedMs = Number(stats.updated);
  const snapshotAt = Number.isFinite(updatedMs) && updatedMs > 1e12 ? new Date(updatedMs).toISOString() : new Date().toISOString();
  const rows = [];

  for (const row of stats.results || []) {
    if (!row || !row.cluster || !(Number(row.count) > 0)) continue;
    const cd = details[row.cluster];
    if (!cd) { missingDetails++; continue; }

    const cnt = Number(row.count);
    const p = Array.isArray(row.places) ? row.places : [];
    let placeSum = 0;
    for (let i = 0; i < 8; i++) placeSum += (i + 1) * (Number(p[i]) || 0);
    let top4Sum = 0;
    for (let i = 0; i < 4; i++) top4Sum += Number(p[i]) || 0;
    const avgPlace = round2(placeSum / cnt);
    const top4Rate = round2((top4Sum / cnt) * 100);
    const winRate = round2(((Number(p[0]) || 0) / cnt) * 100);
    const pickRate = round3((cnt / totalBoards) * 100);

    const builds = Array.isArray(cd.builds) ? cd.builds : [];
    const starsRaw = Array.isArray(cd.stars) ? cd.stars : [];

    // 保留重复单位（如好事成双）：仅按槽位/实例保留，不再按 canonUnit 去重
    const rawUnits = String(cd.units_string || '').split(',').map(s => s.trim()).filter(Boolean);
    const roster = rawUnits.map(rawKey => {
      const canon = cat.canonUnit(rawKey);
      const info = canon ? cat.unitsByKey.get(canon) : null;
      if (!canon) unmatched_units.push(rawKey);
      const unitKey = canon || rawKey;

      let items = [];
      const unitBuilds = builds
        .filter(b => b && (b.unit === rawKey || (canon && cat.canonUnit(b.unit) === canon)))
        .sort((a, b) => (Number(b.count) || 0) - (Number(a.count) || 0));
      const top = unitBuilds[0];
      if (top) {
        const bn = Array.isArray(top.buildName) && top.buildName.length ? top.buildName : (Array.isArray(top.build) ? top.build : []);
        items = bn.slice(0, 3).map(it => {
          const c = cat.canonItem(it);
          if (c) return c;
          unmatched_items.push(it);
          return it;
        });
      }

      const isStar3 = starsRaw.some(s => {
        const v = typeof s === 'string' ? s : (s && (s.name || s.unit || s.unit_key));
        if (v == null) return false;
        if (v === rawKey || v === unitKey) return true;
        const cv = cat.canonUnit(v);
        return !!(canon && cv && cv === canon);
      });

      return {
        chessId: info?.chessId ?? null,
        unit_key: unitKey,
        name: info?.name ?? null,
        cost: info?.cost ?? null,
        star: isStar3 ? 3 : null,
        items
      };
    });

    const traits = String(cd.traits_string || '').split(',').map(s => s.trim()).filter(Boolean).map(tok => {
      const m = tok.match(/^(.*)_(\d+)$/);
      const rawKey = m ? m[1] : tok;
      const count = m ? Number(m[2]) : 1;
      const canon = cat.canonTrait(rawKey);
      if (!canon) unmatched_traits.push(rawKey);
      const key = canon || rawKey;
      const name = cat.traitByKey.get(key)?.name || key;
      return { key, name, count };
    });

    const nameParts = Array.isArray(cd.name) ? cd.name : [];
    const firstUnit = nameParts.find(x => x && x.type === 'unit');
    const firstTrait = nameParts.find(x => x && x.type === 'trait');
    let declared_carry = firstUnit ? (cat.canonUnit(firstUnit.name) || firstUnit.name) : null;
    if (!declared_carry) {
      if (builds[0] && builds[0].unit) declared_carry = cat.canonUnit(builds[0].unit) || builds[0].unit;
    }
    const declared_trait = firstTrait ? (cat.canonTrait(firstTrait.name) || firstTrait.name) : null;

    const partName = x => {
      if (!x || !x.name) return '';
      if (x.type === 'trait') return cat.traitDisplay(cat.canonTrait(x.name) || x.name);
      if (x.type === 'unit') return cat.unitDisplay(cat.canonUnit(x.name) || x.name);
      return String(x.name);
    };
    let source_comp_name = nameParts.map(partName).filter(Boolean).join(' ').trim();
    if (!source_comp_name) {
      source_comp_name = [declared_trait ? cat.traitDisplay(declared_trait) : '', declared_carry ? cat.unitDisplay(declared_carry) : ''].filter(Boolean).join(' ').trim()
        || `MetaTFT comp ${row.cluster}`;
    }

    // 对齐 MetaTFT 原站「情境」筛选：英雄强化标签 / top_itemNames 中 pcnt>=0.5 的转职纹章 / centroid 最大值<1（默认隐藏）
    const nameString = String(cd.name_string || '');
    const hero_augment = /augment/i.test(nameString);
    const required_emblems = (Array.isArray(cd.top_itemNames) ? cd.top_itemNames : [])
      .filter(t => t && Number(t.pcnt) >= 0.5 && cat.isEmblemItem(t.itemNames))
      .map(t => String(t.itemNames));
    const centroidArr = Array.isArray(cd.centroid) ? cd.centroid : [];
    const centroidMax = centroidArr.reduce((m, x) => Math.max(m, Number(x) || 0), 0);
    const hidden_empty = centroidArr.length === 0 || centroidMax < 1;
    const is_situational = hero_augment || required_emblems.length > 0 || hidden_empty;
    const sitReasons = [];
    if (hero_augment) sitReasons.push('英雄强化专属');
    if (required_emblems.length) sitReasons.push('需特定转职');
    if (hidden_empty) sitReasons.push('原站默认隐藏');
    const situational_reason = sitReasons.length ? sitReasons.join('；') : null;
    const nav = nameParts.map(x => x && x.name).filter(Boolean).join('-');
    const validNav = /^[A-Za-z0-9_-]+$/.test(nav);
    // 常规阵容：与原站 Copy Link 一致的 #<name join '-'>；情境/英雄强化阵容原站默认榜单不展示、无法直达定位，降级为榜单页
    const source_url = is_situational || !validNav ? SOURCE_URL : `${SOURCE_URL}#${nav}`;
    const flags = [];
    if (hero_augment) flags.push('hero_augment');
    if (required_emblems.length) flags.push('required_emblem');
    if (hidden_empty) flags.push('hidden_empty');
    const hero_augment_key = (nameString.match(/DA_[A-Za-z0-9_]*HeroAugment[A-Za-z0-9_]*/i) || [''])[0] || null;

    rows.push({
      source: SRC,
      source_comp_id: String(row.cluster),
      source_comp_name,
      family_id: null,
      variant_id: null,
      set: SET,
      patch,
      patch_family: patchFamily,
      region: 'unspecified',
      tier: 'diamond_plus',
      cohort: null,
      queue: 'ranked',
      window: '2d',
      sample_size: cnt,
      ci: null,
      metrics: {
        avg_place: avgPlace,
        top4_rate: top4Rate,
        win_rate: winRate,
        pick_rate: pickRate
      },
      pick_rate_basis: `percent_of_boards = count/${totalBoards}*100`,
      roster,
      traits,
      augments: proAugmentsToEntries(proComps[String(row.cluster)], cat),
      declared_carry,
      declared_trait,
      snapshot_at: snapshotAt,
      source_url,
      is_situational,
      hero_augment,
      required_emblems,
      hero_augment_key,
      hidden_empty,
      situational_reason,
      flags
    });
  }

  if (missingDetails > 0) warnings.push(`cluster_details missing for ${missingDetails} stats row(s) (skipped)`);
  const uu = [...new Set(unmatched_units)];
  const ui = [...new Set(unmatched_items)];
  const ut = [...new Set(unmatched_traits)];
  if (uu.length) warnings.push(`unmapped units: ${uu.slice(0, 10).join(', ')}${uu.length > 10 ? ` (+${uu.length - 10})` : ''}`);
  if (ui.length) warnings.push(`unmapped items: ${ui.slice(0, 10).join(', ')}${ui.length > 10 ? ` (+${ui.length - 10})` : ''}`);
  if (ut.length) warnings.push(`unmapped traits: ${ut.slice(0, 10).join(', ')}${ut.length > 10 ? ` (+${ut.length - 10})` : ''}`);

  return { rows, patch, totalBoards, warnings, unmatched_units: uu, unmatched_items: ui, unmatched_traits: ut };
}

export async function collect(opts = {}) {
  const { rawDir, normOut, dryRun = false, timeoutMs = 90000 } = opts;
  const stats = { requests: 0, warnings: [], failures: [] };
  fs.mkdirSync(rawDir, { recursive: true });
  const dataFile = path.join(rawDir, 'comps_data.json');
  const statsFile = path.join(rawDir, 'comps_stats.json');
  const cat = loadCatalog();

  if (!dryRun) {
    try {
      const d = await httpGet(COMPS_DATA_URL, { timeoutMs });
      stats.requests++;
      const dj = JSON.parse(d.text);
      if (!dj?.results?.data?.cluster_details) throw new Error('comps_data shape changed (cluster_details missing)');
      await sleep(500);
      const s = await httpGet(COMPS_STATS_URL, { timeoutMs });
      stats.requests++;
      const sj = JSON.parse(s.text);
      if (!Array.isArray(sj?.results)) throw new Error('comps_stats shape changed (results missing)');
      fs.writeFileSync(dataFile, d.text, 'utf8');
      fs.writeFileSync(statsFile, s.text, 'utf8');
    } catch (e) {
      stats.failures.push({ step: 'fetch', error: e.message, status: e.status ?? null });
      stats.warnings.push('fetch failed; falling back to cached raw snapshot');
    }
  }

  const dataTxt = readIf(dataFile);
  const statsTxt = readIf(statsFile);
  if (!dataTxt || !statsTxt) {
    throw new Error(`missing raw snapshot${dryRun ? ' (dry-run)' : ''}: ${!dataTxt ? dataFile : statsFile}`);
  }
  const data = JSON.parse(dataTxt);
  const st = JSON.parse(statsTxt);

  // Pro Augments + 纹章详情：逐 cluster 调 comp_details（同一次请求顺带提取 emblem_builds.json，零额外请求）
  const proFile = path.join(rawDir, RAW_PRO_FILE);
  const embFile = path.join(rawDir, RAW_EMBLEM_FILE);
  if (!dryRun) {
    try {
      const clusterDetails = data?.results?.data?.cluster_details || {};
      const clusters = Object.keys(clusterDetails);
      const clusterId = data?.results?.data?.cluster_id;
      if (clusters.length && clusterId != null) {
        let prev = null;
        try { const t = readIf(proFile); if (t) prev = JSON.parse(t); } catch { prev = null; }
        let prevEmb = null;
        try { const t = readIf(embFile); if (t) prevEmb = JSON.parse(t); } catch { prevEmb = null; }
        const outComps = Object.assign({}, (prev && prev.comps) || {});
        const outEmbs = Object.assign({}, (prevEmb && prevEmb.comps) || {});
        let ok = 0, found = 0, embFound = 0, failed = 0;
        for (const comp of clusters) {
          try {
            const url = `${COMP_DETAILS_URL}?comp=${encodeURIComponent(comp)}&cluster_id=${encodeURIComponent(clusterId)}`;
            const r = await httpGet(url, { timeoutMs: Math.min(Number(timeoutMs) || 90000, 30000), retries: 1 });
            stats.requests++;
            const parsedDetail = JSON.parse(r.text);
            const ex = extractProAugments(parsedDetail);
            if (ex) { outComps[comp] = ex; found++; } else { delete outComps[comp]; }
            const embEx = extractEmblemDetails(parsedDetail, cat);
            if (embEx) { outEmbs[comp] = embEx; embFound++; } else { delete outEmbs[comp]; }
            ok++;
          } catch (e) {
            failed++;
            stats.warnings.push(`comp_details ${comp} failed: ${e.message}`);
          }
          await sleep(150);
        }
        if (ok > 0) {
          const ts = new Date().toISOString();
          fs.writeFileSync(proFile, JSON.stringify({ generated_at: ts, cluster_id: clusterId, clusters: clusters.length, ok, found, failed, comps: outComps }), 'utf8');
          const rp = st?.resolved_patch;
          const rpText = typeof rp === 'string' ? rp : (rp && typeof rp === 'object' ? `${rp.patch || ''}${rp.b_patch_version || ''}` : '');
          const embPatch = ((String(rpText).match(/19\.\d+[a-z]?/i) || [''])[0]).toLowerCase() || null;
          fs.writeFileSync(embFile, JSON.stringify({ generated_at: ts, patch: embPatch, cluster_id: clusterId, clusters: clusters.length, ok, found: embFound, failed, comps: outEmbs }), 'utf8');
        }
        stats.pro_augments = { clusters: clusters.length, ok, found, failed };
        stats.emblem_builds = { clusters: clusters.length, ok, found: embFound, failed };
      }
    } catch (e) {
      stats.warnings.push('pro_augments/emblem_builds fetch failed: ' + e.message);
    }
  }
  let proComps = {};
  try { const t = readIf(proFile); if (t) { const pj = JSON.parse(t); proComps = (pj && pj.comps) || {}; } } catch { proComps = {}; }
  if (dryRun && !Object.keys(proComps).length) stats.warnings.push('pro_augments raw snapshot missing (dry-run): augments will be empty');

  const out = normalize(st, data, cat, proComps);
  stats.warnings.push(...out.warnings);

  if (!dryRun) {
    fs.mkdirSync(normOut, { recursive: true });
    fs.writeFileSync(path.join(normOut, `${SRC}.json`), JSON.stringify(out.rows, null, 1), 'utf8');
  }
  return {
    ...stats,
    rows: out.rows.length,
    patch: out.patch,
    total_boards: out.totalBoards,
    unmatched_units: out.unmatched_units,
    unmatched_items: out.unmatched_items,
    unmatched_traits: out.unmatched_traits,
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
