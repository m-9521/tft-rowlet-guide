// LoLCHESS.GG meta decks adapter — overseas source B.
// CLI (run_daily spawns it with NO args):
//   node adapters/lolchess.mjs               # fetch /meta, write raw + normalized
//   node adapters/lolchess.mjs --dry-run     # ZERO network: re-parse existing raw snapshot, no writes
//   node adapters/lolchess.mjs --out=<dir>   # raw -> <dir>/lolchess/, normalized -> <dir>/normalized/
//   node adapters/lolchess.mjs --raw-out=<dir> --norm-out=<dir>
//   node adapters/lolchess.mjs --max-fetch=0 # alias of --dry-run
// Exit codes: 0 ok, 1 fatal, 3 normalized written from previous raw after a fetch failure.
//
// Source: https://lolchess.gg/meta (Next.js __NEXT_DATA__ dehydratedState queries:
//   championRefs, traitsRefs, itemRefs, getGuideDecks; augmentsRefs if present).
// LoLCHESS is a curated tier list: no win/placement/pick rates and no sample size (null, never inferred).
// positioning: slot.index 0..27 -> row = floor(index/7), col = index % 7 (7 columns, 4 rows).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadLatestH5, createAugmentRegistry } from '../augment_registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const SRC = 'lolchess';
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const SOURCE_URL = 'https://lolchess.gg/meta';
const SET = 19;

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
  const itemByUsNorm = new Map();
  const normName = s => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const e of h5.equips19 || []) {
    for (const n of (e.searchNames && e.searchNames.US) || []) {
      const k = normName(n);
      if (k && !itemByUsNorm.has(k)) itemByUsNorm.set(k, e.key);
    }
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
  function canonItem(raw, name) {
    if (raw != null) {
      const s = String(raw);
      if (itemKeys.has(s)) return s;
      const hit = itemByKeyLower.get(s.toLowerCase());
      if (hit) return hit;
    }
    if (name != null) {
      const n = normName(name);
      if (n && itemByUsNorm.has(n)) return itemByUsNorm.get(n);
    }
    return null;
  }

  // 海克斯强化统一复用 augment_registry.mjs（动态最新 h5 hexs19 + 异名别名 + ssszhutft 补充档案）
  const augReg = createAugmentRegistry(h5);
  const hexByHexId = augReg.byHexId;
  const matchHex = (raw) => augReg.match(raw);

  return { unitsByKey, traitByKey, itemKeys, h5, hexByHexId, matchHex, canonUnit, canonTrait, canonItem };
}

export function extractFromHtml(html) {
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('lolchess meta: __NEXT_DATA__ script not found');
  const j = JSON.parse(m[1]);
  return extractFromNextData(j);
}

export function extractFromNextData(j) {
  const qs = j?.props?.pageProps?.dehydratedState?.queries;
  if (!Array.isArray(qs)) throw new Error('lolchess meta: dehydratedState.queries missing');
  const dataOf = name => {
    const q = qs.find(x => Array.isArray(x?.queryKey) && x.queryKey[0] === name);
    return q?.state?.data ?? null;
  };
  const cr = dataOf('championRefs');
  const tr = dataOf('traitsRefs');
  const it = dataOf('itemRefs');
  const gd = dataOf('getGuideDecks');
  const au = dataOf('augmentsRefs');
  const augList = au ? (au.augments || au.augmentsRefs || (Array.isArray(au) ? au : null)) : null;
  const payload = {
    fetched_at: new Date().toISOString(),
    source_url: SOURCE_URL,
    guides: gd?.guides || [],
    getGuideDecks: { meta: gd?.meta ?? null, guideDecks: gd?.guideDecks || [] },
    championRefs: cr?.champions || [],
    traitsRefs: tr?.traits || [],
    itemRefs: it?.items || [],
    augmentsRefs: augList
  };
  validatePayload(payload);
  return payload;
}

function validatePayload(p) {
  if (!Array.isArray(p.championRefs) || !p.championRefs.length) throw new Error('lolchess raw: championRefs empty');
  if (!Array.isArray(p.traitsRefs) || !p.traitsRefs.length) throw new Error('lolchess raw: traitsRefs empty');
  if (!Array.isArray(p.itemRefs) || !p.itemRefs.length) throw new Error('lolchess raw: itemRefs empty');
  if (!Array.isArray(p.getGuideDecks?.guideDecks) || !p.getGuideDecks.guideDecks.length) throw new Error('lolchess raw: guideDecks empty');
}

export function parseRawText(text) {
  const t = String(text || '').replace(/^\uFEFF/, '').trim();
  if (!t) throw new Error('lolchess raw empty');
  if (t.startsWith('<')) return extractFromHtml(t);
  const j = JSON.parse(t);
  if (j && j.props && j.props.pageProps) return extractFromNextData(j);
  // saved payload (or loosely shaped object)
  const payload = {
    fetched_at: j.fetched_at || null,
    source_url: j.source_url || SOURCE_URL,
    guides: j.guides || [],
    getGuideDecks: j.getGuideDecks || { meta: j.meta ?? null, guideDecks: j.guideDecks || [] },
    championRefs: Array.isArray(j.championRefs) ? j.championRefs : (j.championRefs?.champions || []),
    traitsRefs: Array.isArray(j.traitsRefs) ? j.traitsRefs : (j.traitsRefs?.traits || []),
    itemRefs: Array.isArray(j.itemRefs) ? j.itemRefs : (j.itemRefs?.items || []),
    augmentsRefs: j.augmentsRefs ?? null
  };
  validatePayload(payload);
  return payload;
}

export function normalize(payload, cat) {
  const guides = payload.guides || [];
  const patch = ((String(guides[0]?.name || '').match(/19\.\d+[a-z]?/i) || [''])[0]).toLowerCase() || '19.1c';
  const patchFamily = (patch.match(/^(\d+\.\d+)/) || [])[1] || null;

  const champByKey = new Map((payload.championRefs || []).map(c => [c.key, c]));
  const traitRefByKey = new Map((payload.traitsRefs || []).map(t => [t.key, t]));
  const itemRefByKey = new Map((payload.itemRefs || []).map(i => [i.key, i]));
  const augRefByKey = new Map();
  if (Array.isArray(payload.augmentsRefs)) {
    for (const a of payload.augmentsRefs) if (a && a.key) augRefByKey.set(a.key, a);
  } else if (payload.augmentsRefs && typeof payload.augmentsRefs === 'object') {
    for (const [k, v] of Object.entries(payload.augmentsRefs)) augRefByKey.set(k, { key: k, ...(v || {}) });
  }

  const unmatched_units = [], unmatched_items = [], unmatched_traits = [], unmatched_augments = [];
  const missingRefs = [];
  const invalidPositions = [];
  const warnings = [];
  const snapshotAt = new Date().toISOString();
  const rows = [];

  for (const deck of payload.getGuideDecks?.guideDecks || []) {
    const slots = Array.isArray(deck?.data?.slots) ? deck.data.slots : [];
    const roster = [];
    const posUnits = [];
    const posSummons = [];
    const traitCounts = new Map();
    const traitOrder = [];
    const traitFallbackName = new Map();
    const allUnits = []; // for carry fallback, with slot order
    const itemizedUnits = [];
    let traitSlotCount = 0;

    for (let slotOrder = 0; slotOrder < slots.length; slotOrder++) {
      const slot = slots[slotOrder] || {};
      const ref = champByKey.get(slot.champion);
      if (!ref) missingRefs.push(String(slot.champion));

      // traits count from championRefs[slot.champion].traits mapped via traitsRefs
      if (ref && Array.isArray(ref.traits)) {
        traitSlotCount++;
        for (const tKey of ref.traits) {
          const tref = traitRefByKey.get(tKey);
          const rawKey = tref?.ingameKey || tKey;
          const canon = cat.canonTrait(rawKey);
          const key = canon || rawKey;
          if (!canon) {
            unmatched_traits.push(rawKey);
            if (tref?.name && !traitFallbackName.has(key)) traitFallbackName.set(key, tref.name);
          }
          if (!traitCounts.has(key)) { traitCounts.set(key, 0); traitOrder.push(key); }
          traitCounts.set(key, traitCounts.get(key) + 1);
        }
      }

      const refIngame = ref ? ref.ingameKey : null;
      const canonKey = ref ? (cat.canonUnit(refIngame || slot.champion) || cat.canonUnit(slot.champion)) : null;
      if (!canonKey) {
        const meta = (ref && (SUMMON_BY_KEY[ref.key] || SUMMON_BY_KEY[ref.ingameKey])) || SUMMON_BY_KEY[slot.champion] || null;
        const sm = summonEntry(meta, { stars: slot.star }, slot.index);
        if (sm) { posSummons.push(sm); continue; }
        unmatched_units.push(String(ref ? (refIngame || slot.champion) : slot.champion));
        continue;
      }
      const info = cat.unitsByKey.get(canonKey);

      const items = (Array.isArray(slot.items) ? slot.items : []).slice(0, 3).map(k => {
        const iref = itemRefByKey.get(k);
        const ingame = iref?.ingameKey ?? k;
        const c = cat.canonItem(ingame, iref?.name || null);
        if (c) return c;
        unmatched_items.push(`${k}${iref?.ingameKey ? ` -> ${iref.ingameKey}` : ''}`);
        return ingame;
      });

      const star = Number.isInteger(slot.star) ? slot.star : null;
      const entry = {
        chessId: info.chessId,
        unit_key: canonKey,
        name: info.name,
        cost: info.cost,
        star,
        items
      };
      const slotIndex = roster.length;
      roster.push(entry);

      const idxNum = slot.index;
      let row = null, col = null;
      if (Number.isInteger(idxNum) && idxNum >= 0 && idxNum <= 27) {
        const r = Math.floor(idxNum / 7);
        const c = idxNum % 7;
        if (r >= 0 && r < 4 && c >= 0 && c < 7) { row = r; col = c; }
      }
      if (row === null || col === null) invalidPositions.push(`${deck.teamBuilderKey || deck.name}: index=${idxNum}`);
      else posUnits.push({
        unit_key: canonKey,
        chessId: info.chessId,
        name: info.name,
        cost: info.cost,
        star,
        items,
        index: idxNum,
        slot_index: slotIndex,
        row,
        col
      });

      const cand = { unit_key: canonKey, cost: Number(info.cost) || 0, star: star || 0, slotOrder };
      allUnits.push(cand);
      if (items.length) itemizedUnits.push(cand);
    }

    const traits = traitOrder.map(key => ({
      key,
      name: cat.traitByKey.get(key)?.name || traitFallbackName.get(key) || key,
      count: traitCounts.get(key)
    }));

    const byCarry = (a, b) => (b.cost - a.cost) || (b.star - a.star) || (a.slotOrder - b.slotOrder);
    const carryPool = itemizedUnits.length ? itemizedUnits.slice() : allUnits.slice();
    carryPool.sort(byCarry);
    const declared_carry = carryPool[0]?.unit_key || null;

    let declared_trait = null;
    let maxCount = -1;
    for (const key of traitOrder) {
      const c = traitCounts.get(key);
      if (c > maxCount) { maxCount = c; declared_trait = key; }
    }

    const augments = (Array.isArray(deck?.data?.augments) ? deck.data.augments : []).map(a => {
      const rawKey = typeof a === 'string' ? a : (a?.key || a?.apiName || a?.name || '');
      const aref = augRefByKey.get(rawKey) || (typeof a === 'object' && a ? a : null);
      const refName = aref?.name || null;
      const h = cat.matchHex(aref?.ingameKey || rawKey) || cat.matchHex(rawKey);
      if (h) {
        return {
          key: h.hexId,
          name: refName || (h.searchNames?.US || [])[0] || rawKey,
          name_cn: h.name || null,
          class: '特殊',
          stage: null,
          basis: 'lolchess_curated'
        };
      }
      unmatched_augments.push(rawKey);
      return {
        key: aref?.ingameKey || rawKey,
        name: refName || rawKey,
        name_cn: null,
        class: '特殊',
        stage: null,
        basis: 'lolchess_curated'
      };
    });

    const compKey = deck.teamBuilderKey || deck.slug || deck.id || null;
    const deckAugStr = JSON.stringify((deck.data && deck.data.augments) || []);
    const deckItems = ((deck.data && deck.data.slots) || []).flatMap(s => (s && s.items) || []);
    const lcHeroAug = /HeroAugment/i.test(deckAugStr);
    const required_emblems = [...new Set(roster.flatMap(u => u.items || []).filter(k => /emblem/i.test(String(k))))];
    const hero_augment_key = (augments.find(a => /HeroAugment/i.test(String(a.key || a.name || ''))) || {}).key || null;
    const lcEmblem = required_emblems.length > 0 || deckItems.some(x => /emblem/i.test(String(x)));
    const lcArtifact = deckItems.some(x => /artifact|ornn/i.test(String(x)));
    const lcReasons = [];
    if (lcHeroAug) lcReasons.push('英雄强化专属');
    if (lcEmblem) lcReasons.push('需特定转职');
    if (lcArtifact) lcReasons.push('神器限定');
    const is_situational = lcReasons.length > 0;
    const situational_reason = lcReasons.length ? lcReasons.join('；') : null;

    rows.push({
      source: SRC,
      source_comp_id: compKey,
      source_comp_name: deck.name || deck.title || null,
      family_id: null,
      variant_id: null,
      set: SET,
      patch,
      patch_family: patchFamily,
      region: 'kr',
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
      curated_tier: deck.tier || null,
      is_situational,
      situational_reason,
      required_emblems,
      hero_augment: lcHeroAug,
      hero_augment_key,
      positioning: { basis: 'lolchess_slot_index', units: posUnits, summons: posSummons },
      augments,
      snapshot_at: snapshotAt,
      source_url: compKey ? `https://lolchess.gg/builder/guide/${encodeURIComponent(compKey)}?type=guide` : SOURCE_URL,
      flags: []
    });
  }

  const dedupe = arr => [...new Set(arr)];
  const uu = dedupe(unmatched_units);
  const ui = dedupe(unmatched_items);
  const ut = dedupe(unmatched_traits);
  const ua = dedupe(unmatched_augments);
  const mr = dedupe(missingRefs);
  if (uu.length) warnings.push(`unmapped units (non-catalog slots skipped): ${uu.slice(0, 10).join(', ')}${uu.length > 10 ? ` (+${uu.length - 10})` : ''}`);
  if (ui.length) warnings.push(`unmapped items: ${ui.slice(0, 10).join(', ')}${ui.length > 10 ? ` (+${ui.length - 10})` : ''}`);
  if (ut.length) warnings.push(`unmapped traits: ${ut.slice(0, 10).join(', ')}${ut.length > 10 ? ` (+${ut.length - 10})` : ''}`);
  if (ua.length) warnings.push(`unmapped augments: ${ua.slice(0, 10).join(', ')}${ua.length > 10 ? ` (+${ua.length - 10})` : ''}`);
  if (mr.length) warnings.push(`slot champions missing in championRefs: ${mr.slice(0, 10).join(', ')}`);
  if (invalidPositions.length) warnings.push(`invalid slot.index dropped from positioning: ${invalidPositions.slice(0, 5).join('; ')}${invalidPositions.length > 5 ? ` (+${invalidPositions.length - 5})` : ''}`);

  return {
    rows, patch,
    warnings,
    unmatched_units: uu,
    unmatched_items: ui,
    unmatched_traits: ut,
    unmatched_augments: ua,
    invalid_positions: invalidPositions
  };
}

export async function collect(opts = {}) {
  const { rawDir, normOut, dryRun = false, timeoutMs = 90000 } = opts;
  const stats = { requests: 0, warnings: [], failures: [] };
  fs.mkdirSync(rawDir, { recursive: true });
  const rawFile = path.join(rawDir, 'meta.json');
  const cat = loadCatalog();

  if (!dryRun) {
    try {
      const res = await httpGet(SOURCE_URL, { timeoutMs });
      stats.requests++;
      const payload = extractFromHtml(res.text);
      payload.fetched_at = new Date().toISOString();
      fs.writeFileSync(rawFile, JSON.stringify(payload, null, 1), 'utf8');
    } catch (e) {
      stats.failures.push({ step: 'fetch', error: e.message, status: e.status ?? null });
      stats.warnings.push('fetch failed; falling back to cached raw snapshot');
    }
  }

  const rawTxt = readIf(rawFile);
  if (!rawTxt) throw new Error(`missing raw snapshot${dryRun ? ' (dry-run)' : ''}: ${rawFile}`);
  const payload = parseRawText(rawTxt);
  const out = normalize(payload, cat);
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
    patch: out.patch,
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
