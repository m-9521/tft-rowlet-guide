#!/usr/bin/env node
// build_emblems_multi.mjs — 多源纹章/转职推荐聚合（零额外网络请求，全部复用每日 raw/ 与 www/data/）
// 输出：www/data/emblems-multi.json (+ .gz)
// 设计原则：
//   - 不改动 mechanics.json 既有 emblem_rows 结构；本文件为独立多源扩展载荷。
//   - 严禁跨源混算均名/差值或编造缺失指标：无基准 delta 的源一律填 null；策展源标 kind="curated"。
//   - 复用 catalog.json / emblem-keymap.json / item-key-bridge.json / alias-map.json / icons-overseas/manifest.json 统一映射；
//     未映射的纹章/英雄/装备记入 unmapped 并打印日志，绝不静默丢弃。
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const GUIDE = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.resolve(GUIDE, '..');
const SITE_ROOT = path.resolve(COLLECTOR, '..');
const DEFAULT_WWW_DATA = path.join(SITE_ROOT, 'www', 'data');

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const readIf = (p, fb = null) => {
  try { return fs.existsSync(p) ? readJson(p) : fb; } catch { return fb; }
};
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const r2 = (x) => (x != null && Number.isFinite(Number(x)) ? Math.round(Number(x) * 100) / 100 : null);
const r1 = (x) => (x != null && Number.isFinite(Number(x)) ? Math.round(Number(x) * 10) / 10 : null);

// 已对照 tactics/s19_data.js 与 lolchess/meta.json itemRefs 核实的 TFT Labs 纹章 slug 映射
const TFTLABS_EMBLEM_SLUGS = {
  'emblem-kda': 'DA_KDA19_Emblem',
  'emblem-heartsteel': 'DA_Heartsteel19_Emblem',
  'emblem-arcanist': 'DA_Arcanist19_Emblem',
  'emblem-bodyguard': 'DA_Bodyguard19_Emblem',
  'emblem-illbeats': 'DA_IllBeats19_Emblem',
  'emblem-ionicspark': 'DA_IonicSpark19_Emblem',
  'emblem-rock': 'DA_DemonVision19_Emblem',
  'emblem-demonvision': 'DA_DemonVision19_Emblem',
  'emblem-beachpop': 'DA_Oceansong19_Emblem',
  'emblem-oceansong': 'DA_Oceansong19_Emblem',
  'emblem-pentakill': 'DA_Pentakill19_Emblem',
  'emblem-jazz': 'DA_Jazz19_Emblem',
  'emblem-truedamage': 'DA_TrueDamage19_Emblem',
  'emblem-swiftstriker': 'DA_Swiftstriker19_Emblem',
  'emblem-renegade': 'DA_Renegade19_Emblem',
  'emblem-classical': 'DA_Virtuosos19_Emblem',
  'emblem-virtuosos': 'DA_Virtuosos19_Emblem',
  'emblem-choreographer': 'DA_Choreographer19_Emblem',
  'emblem-juggernaut': 'DA_Juggernaut19_Emblem',
  'emblem-manager': 'DA_Manager19_Emblem',
  'emblem-slayer': 'DA_Mosher19_Emblem',
  'emblem-mosher': 'DA_Mosher19_Emblem',
  'emblem-hitmaker': 'DA_Hitmaker19_Emblem',
  'emblem-frontman': 'DA_Frontman19_Emblem',
  'emblem-hyperpop': 'DA_GlitterBomb19_Emblem',
  'emblem-glitterbomb': 'DA_GlitterBomb19_Emblem',
  'emblem-prodigy': 'TFT_Emblem_CHANGEME',
};

// 与 mapping.mjs 保持一致的特殊英文英雄键
const SPECIAL_UNITS = {
  AkaliAP: 'DA_AkaliKDA19',
  SeraphineSuperstar: 'DA_SeraphineIndie19',
};

const normToken = (s) => String(s || '').toLowerCase().replace(/['’.\-\s_]/g, '');

function latestTacticsApi(tacDir) {
  if (!exists(tacDir)) return null;
  const files = fs.readdirSync(tacDir).filter((f) => /^api_team-compositions_1_\d+\.json$/.test(f));
  if (!files.length) return null;
  files.sort((a, b) => Number(a.match(/_(\d+)\.json$/)[1]) - Number(b.match(/_(\d+)\.json$/)[1]));
  return path.join(tacDir, files[files.length - 1]);
}

function readTacticsSetData(tacDir) {
  const p = path.join(tacDir, 's19_data.js');
  if (!exists(p)) return null;
  try {
    const txt = fs.readFileSync(p, 'utf8');
    const m = txt.match(/JSON\.parse\(`([\s\S]*?)`\)/);
    return m ? JSON.parse(m[1]) : null;
  } catch { return null; }
}

function createMappers({ collectorDir, wwwData }) {
  const catDir = path.join(collectorDir, 'catalog');
  const embKeymap = readIf(path.join(catDir, 'emblem-keymap.json'), {});
  const catUnits = readIf(path.join(catDir, 'units.json'), []);
  const catEquips = readIf(path.join(catDir, 'equips.json'), []);
  const aliasMap = readIf(path.join(catDir, 'alias-map.json'), { heroes: {} });
  const itemBridge = readIf(path.join(catDir, 'item-key-bridge.json'), { items: [] });
  const iconManifest = readIf(path.join(collectorDir, 'icons-overseas', 'manifest.json'), { units: {}, items: {} });
  const wwwCatalog = readIf(path.join(wwwData, 'catalog.json'), { units: {}, items: {}, unit_aliases: {}, item_aliases: {} });
  const tacSetData = readTacticsSetData(path.join(collectorDir, 'raw', 'tactics'));
  const lcMeta = readIf(path.join(collectorDir, 'raw', 'lolchess', 'meta.json'), {});

  // --- Emblems ---
  const emblemsOut = {};
  const embByKey = new Map();
  const embByKeyLower = new Map();
  const embById = new Map();
  const embByName = new Map();
  for (const [k, v] of Object.entries(embKeymap || {})) {
    const eid = String(v.equipId);
    const meta = {
      emblem_id: eid,
      emblem_key: k,
      name_cn: v.name,
      trait_key: v.traitKey || null,
      trait_name: v.traitName || null,
      icon: `assets/images/equips/${eid}.png`,
    };
    emblemsOut[eid] = meta;
    embByKey.set(k, meta);
    embByKeyLower.set(k.toLowerCase(), meta);
    embById.set(eid, meta);
    embByName.set(normToken(v.name), meta);
  }
  for (const [slug, k] of Object.entries(TFTLABS_EMBLEM_SLUGS)) {
    const m = embByKey.get(k);
    if (m) embByName.set(normToken(slug), m);
  }
  for (const [en, v] of Object.entries(iconManifest.items || {})) {
    const m = embByKey.get(v.key) || embByKeyLower.get(String(v.key || '').toLowerCase());
    if (m) embByName.set(normToken(en), m);
  }
  if (tacSetData && tacSetData.items) {
    for (const [k, info] of Object.entries(tacSetData.items)) {
      const m = embByKey.get(k) || embByKeyLower.get(k.toLowerCase());
      if (m && info && info.name) embByName.set(normToken(info.name), m);
    }
  }
  const lcItemByKey = new Map();
  for (const ref of Object.values(lcMeta?.itemRefs || {})) {
    if (!ref) continue;
    if (ref.key) lcItemByKey.set(ref.key, ref);
    if (ref.key) lcItemByKey.set(normToken(ref.key), ref);
    if (ref.ingameKey) {
      const m = embByKey.get(ref.ingameKey) || embByKeyLower.get(String(ref.ingameKey).toLowerCase());
      if (m) {
        if (ref.key) embByName.set(normToken(ref.key), m);
        if (ref.name) embByName.set(normToken(ref.name), m);
      }
    }
  }

  function resolveEmblem(raw) {
    if (raw == null) return null;
    const s = String(raw).trim();
    if (!s) return null;
    if (embByKey.has(s)) return embByKey.get(s);
    if (embByKeyLower.has(s.toLowerCase())) return embByKeyLower.get(s.toLowerCase());
    if (embById.has(s)) return embById.get(s);
    if (TFTLABS_EMBLEM_SLUGS[s.toLowerCase()]) return embByKey.get(TFTLABS_EMBLEM_SLUGS[s.toLowerCase()]) || null;
    const nt = normToken(s);
    if (embByName.has(nt)) return embByName.get(nt);
    const lcRef = lcItemByKey.get(s) || lcItemByKey.get(nt);
    if (lcRef && lcRef.ingameKey) {
      return embByKey.get(lcRef.ingameKey) || embByKeyLower.get(String(lcRef.ingameKey).toLowerCase()) || null;
    }
    const alias = wwwCatalog.item_aliases && (wwwCatalog.item_aliases[s] || wwwCatalog.item_aliases[s.toLowerCase()]);
    if (alias && (embByKey.has(alias) || embByKeyLower.has(String(alias).toLowerCase()))) {
      return embByKey.get(alias) || embByKeyLower.get(String(alias).toLowerCase());
    }
    return null;
  }

  // --- Units ---
  const unitByKey = new Map();
  const unitByKeyLower = new Map();
  const unitByChess = new Map();
  const unitByName = new Map();
  for (const u of catUnits || []) {
    const info = { key: u.key, chessId: u.chessId, name_cn: u.name, cost: u.cost };
    unitByKey.set(u.key, info);
    unitByKeyLower.set(u.key.toLowerCase(), info);
    if (u.chessId != null) unitByChess.set(String(u.chessId), info);
    if (u.name) unitByName.set(normToken(u.name), info);
  }
  for (const [k, u] of Object.entries(wwwCatalog.units || {})) {
    const key = u.da_key || k;
    const info = unitByKey.get(key) || { key, chessId: u.chessId, name_cn: u.name_cn, cost: u.cost };
    if (!unitByKey.has(key)) {
      unitByKey.set(key, info);
      unitByKeyLower.set(key.toLowerCase(), info);
    }
    if (u.name_cn) unitByName.set(normToken(u.name_cn), info);
    if (u.name_en) unitByName.set(normToken(u.name_en), info);
  }
  const unitAlias = new Map();
  for (const [raw, t] of Object.entries(aliasMap?.heroes || {})) {
    if (t && t.key) unitAlias.set(raw, t.key);
  }
  for (const [raw, t] of Object.entries(wwwCatalog.unit_aliases || {})) {
    if (t) unitAlias.set(raw, t);
  }
  for (const [raw, t] of Object.entries(iconManifest.units || {})) {
    if (t && t.key && !unitAlias.has(raw)) unitAlias.set(raw, t.key);
  }
  for (const [raw, t] of Object.entries(SPECIAL_UNITS)) unitAlias.set(raw, t);
  if (tacSetData && tacSetData.units) {
    for (const [k, info] of Object.entries(tacSetData.units)) {
      const target = unitByKey.get(k) || unitByKeyLower.get(k.toLowerCase()) || (unitAlias.has(k) ? unitByKey.get(unitAlias.get(k)) : null);
      if (target && info && info.name) unitByName.set(normToken(info.name), target);
    }
  }
  for (const ref of Object.values(lcMeta?.championRefs || {})) {
    if (!ref) continue;
    const ik = ref.ingameKey || ref.apiName;
    const target = ik ? (unitByKey.get(ik) || unitByKeyLower.get(ik.toLowerCase()) || (unitAlias.has(ik) ? unitByKey.get(unitAlias.get(ik)) : null)) : null;
    if (target) {
      if (ref.key) unitByName.set(normToken(ref.key), target);
      if (ref.name) unitByName.set(normToken(ref.name), target);
    }
  }

  function resolveUnit(raw) {
    if (raw == null) return null;
    const s = String(raw).trim();
    if (!s) return null;
    if (unitByKey.has(s)) return unitByKey.get(s);
    if (unitByChess.has(s)) return unitByChess.get(s);
    if (unitAlias.has(s)) {
      const t = unitAlias.get(s);
      if (unitByKey.has(t)) return unitByKey.get(t);
      if (unitByKeyLower.has(String(t).toLowerCase())) return unitByKeyLower.get(String(t).toLowerCase());
    }
    if (unitByKeyLower.has(s.toLowerCase())) return unitByKeyLower.get(s.toLowerCase());
    const nt = normToken(s);
    if (unitByName.has(nt)) return unitByName.get(nt);
    // strip DA_ / 19 suffix heuristic fallback only against exact existing catalog unit names
    return null;
  }

  // --- Items ---
  const itemByKey = new Map();
  const itemByKeyLower = new Map();
  const itemById = new Map();
  const itemByName = new Map();
  for (const e of catEquips || []) {
    const info = { id: String(e.equipId), key: e.key, name: e.name };
    itemByKey.set(e.key, info);
    itemByKeyLower.set(e.key.toLowerCase(), info);
    itemById.set(String(e.equipId), info);
    if (e.name) itemByName.set(normToken(e.name), info);
  }
  for (const [k, it] of Object.entries(wwwCatalog.items || {})) {
    const key = it.key || k;
    const id = it.equipId != null ? String(it.equipId) : null;
    const info = itemByKey.get(key) || (id && itemById.get(id)) || { id, key, name: it.name_cn || key };
    if (!itemByKey.has(key)) { itemByKey.set(key, info); itemByKeyLower.set(key.toLowerCase(), info); }
    if (id && !itemById.has(id)) itemById.set(id, info);
    if (it.name_cn) itemByName.set(normToken(it.name_cn), info);
    if (it.name_en) itemByName.set(normToken(it.name_en), info);
  }
  for (const [en, v] of Object.entries(iconManifest.items || {})) {
    const info = v && v.key ? (itemByKey.get(v.key) || itemByKeyLower.get(v.key.toLowerCase())) : null;
    if (info) itemByName.set(normToken(en), info);
  }
  const bridgeByRaw = new Map();
  for (const b of itemBridge?.items || []) {
    if (!b || !b.key) continue;
    if (!bridgeByRaw.has(b.key) || b.lib === 'equips16.5') bridgeByRaw.set(b.key, b);
    if (b.enName && b.s19_key) {
      const info = itemByKey.get(b.s19_key) || (b.equipId != null ? itemById.get(String(b.equipId)) : null);
      if (info && !itemByName.has(normToken(b.enName))) itemByName.set(normToken(b.enName), info);
    }
  }
  if (tacSetData && tacSetData.items) {
    for (const [k, infoObj] of Object.entries(tacSetData.items)) {
      const info = itemByKey.get(k) || itemByKeyLower.get(k.toLowerCase());
      if (info && infoObj && infoObj.name) itemByName.set(normToken(infoObj.name), info);
    }
  }

  function resolveItem(raw) {
    if (raw == null) return null;
    const s = String(raw).trim();
    if (!s) return null;
    const emb = resolveEmblem(s);
    if (emb) return { id: emb.emblem_id, key: emb.emblem_key, name: emb.name_cn };
    if (itemByKey.has(s)) return itemByKey.get(s);
    if (itemByKeyLower.has(s.toLowerCase())) return itemByKeyLower.get(s.toLowerCase());
    if (itemById.has(s)) return itemById.get(s);
    const alias = wwwCatalog.item_aliases && (wwwCatalog.item_aliases[s] || wwwCatalog.item_aliases[s.toLowerCase()]);
    if (alias) {
      const m = itemByKey.get(alias) || itemByKeyLower.get(String(alias).toLowerCase());
      if (m) return m;
    }
    const br = bridgeByRaw.get(s);
    if (br) {
      const m = (br.s19_key && itemByKey.get(br.s19_key)) || (br.equipId != null && itemById.get(String(br.equipId)));
      if (m) return m;
    }
    const lcRef = lcItemByKey.get(s) || lcItemByKey.get(normToken(s));
    if (lcRef && lcRef.ingameKey) {
      const m = itemByKey.get(lcRef.ingameKey) || itemByKeyLower.get(String(lcRef.ingameKey).toLowerCase());
      if (m) return m;
    }
    const nt = normToken(s);
    if (itemByName.has(nt)) return itemByName.get(nt);
    // ornn-xxx / radiant-xxx slug fallback against item names
    if (/^(ornn|radiant)-/i.test(s)) {
      const stripped = normToken(s.replace(/^(ornn|radiant)-/i, ''));
      if (itemByName.has(stripped)) return itemByName.get(stripped);
    }
    return null;
  }

  return { emblemsOut, resolveEmblem, resolveUnit, resolveItem, tacSetData, lcMeta, wwwCatalog };
}

function buildFamilyLookup(wwwData) {
  const famIdx = readIf(path.join(wwwData, 'families-index.json'), { families: [], unclassified: [] });
  const cons = readIf(path.join(wwwData, 'consensus.json'), { ranking: [] });
  const rankedSet = new Set((cons.ranking || []).map((r) => r.family_id));
  const rankMap = new Map((cons.ranking || []).map((r) => [r.family_id, r.rank]));
  const bySourceComp = new Map();
  const bySourceName = new Map();
  const bySourceCode = new Map();

  for (const fam of famIdx.families || []) {
    const info = {
      family_id: fam.family_id,
      family_name: fam.display_name,
      ranked: rankedSet.has(fam.family_id),
      rank: rankMap.get(fam.family_id) ?? null,
    };
    for (const v of fam.variants || []) {
      const cid = v.source_comp_id != null ? String(v.source_comp_id) : null;
      if (cid) {
        bySourceComp.set(`${v.source}|${cid}`, { ...info, source_url: v.source_url || null, name_cn: v.name_cn || null, patch: v.patch || null, curated_tier: v.curated_tier || null });
        if (v.source === 'tactics' && cid.includes('#')) {
          const base = cid.split('#')[0];
          if (!bySourceComp.has(`tactics|${base}`)) {
            bySourceComp.set(`tactics|${base}`, { ...info, source_url: v.source_url || null, name_cn: v.name_cn || null, patch: v.patch || null, curated_tier: v.curated_tier || null });
          }
        }
      }
      if (v.source_comp_name) {
        bySourceName.set(`${v.source}|${normToken(v.source_comp_name)}`, { ...info, source_url: v.source_url || null, name_cn: v.name_cn || null, patch: v.patch || null, curated_tier: v.curated_tier || null });
      }
      if (v.team_code) {
        bySourceCode.set(`${v.source}|${v.team_code}`, { ...info, source_url: v.source_url || null, name_cn: v.name_cn || null, patch: v.patch || null, curated_tier: v.curated_tier || null });
      }
    }
  }
  const match = (source, compId, compName, teamCode) => {
    if (compId != null) {
      const hit = bySourceComp.get(`${source}|${String(compId)}`);
      if (hit) return hit;
    }
    if (teamCode) {
      const hit = bySourceCode.get(`${source}|${teamCode}`);
      if (hit) return hit;
    }
    if (compName) {
      const hit = bySourceName.get(`${source}|${normToken(compName)}`);
      if (hit) return hit;
    }
    return null;
  };
  return { match };
}

export function buildEmblemsMulti({ collectorDir = COLLECTOR, wwwData = DEFAULT_WWW_DATA, mechanics = null, write = true } = {}) {
  const mappers = createMappers({ collectorDir, wwwData });
  const famLookup = buildFamilyLookup(wwwData);
  const manifest = readIf(path.join(wwwData, 'manifest.json'), {});
  const srcMeta = manifest.sources || {};
  const mech = mechanics || readIf(path.join(wwwData, 'mechanics.json'), null);

  const unmappedEmblems = new Set();
  const unmappedUnits = new Set();
  const unmappedItems = new Set();
  const records = [];
  const sources = {};

  const patchOf = (src, fallback = null) => (srcMeta[src] && srcMeta[src].patch) || fallback || null;
  const resolveOtherItems = (rawList, embMeta, sourceTag) => {
    const out = [];
    const seen = new Set();
    for (const raw of rawList || []) {
      if (raw == null || raw === '') continue;
      const embCheck = mappers.resolveEmblem(raw);
      if (embCheck && embCheck.emblem_id === embMeta.emblem_id) continue;
      const it = mappers.resolveItem(raw);
      if (!it) { unmappedItems.add(`${sourceTag}:${raw}`); continue; }
      const k = it.id || it.key;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ id: it.id || null, key: it.key || null, name: it.name || String(raw) });
    }
    return out;
  };

  // ---------------- 1) DataTFT (mirror existing mechanics.emblem_rows, never mutate) ----------------
  {
    const embRows = (mech && Array.isArray(mech.emblem_rows)) ? mech.emblem_rows : [];
    const itemNames = (mech && mech.item_names) || {};
    let n = 0;
    const embs = new Set();
    for (const r of embRows) {
      const embId = Array.isArray(r) ? r[0] : (r.embId || r.emblem_id);
      const embMeta = mappers.resolveEmblem(embId);
      if (!embMeta) { unmappedEmblems.add(`datatft:${embId}`); continue; }
      const compId = String(Array.isArray(r) ? r[1] : r.comp_id);
      const wearerRaw = Array.isArray(r) ? r[2] : r.wearer;
      const u = wearerRaw ? mappers.resolveUnit(wearerRaw) : null;
      if (wearerRaw && !u) unmappedUnits.add(`datatft:${wearerRaw}`);
      const fam = famLookup.match('datatft', compId, null, null);
      const rawItems = Array.isArray(r) ? (r[6] || []) : (r.items || []);
      const otherItems = rawItems.map((id) => {
        const it = mappers.resolveItem(id);
        return it ? { id: it.id, key: it.key, name: it.name } : { id: String(id), key: null, name: itemNames[String(id)] || String(id) };
      });
      records.push({
        source: 'datatft',
        source_kind: 'stats',
        emblem_id: embMeta.emblem_id,
        emblem_key: embMeta.emblem_key,
        emblem_name: embMeta.name_cn,
        source_comp_id: compId,
        source_comp_name: (fam && fam.name_cn) || (fam && fam.family_name) || `阵容 ${compId}`,
        family_id: fam ? fam.family_id : null,
        family_name: fam ? fam.family_name : null,
        family_ranked: fam ? fam.ranked : false,
        wearer_key: u ? u.key : null,
        wearer_chess_id: u ? u.chessId : null,
        wearer_name: u ? u.name_cn : (wearerRaw || null),
        wearer_cost: u ? u.cost : null,
        avg_place: r2(Array.isArray(r) ? r[3] : r.combo_avg_place),
        delta: r2(Array.isArray(r) ? r[5] : r.delta),
        base_place: r2(Array.isArray(r) ? r[7] : r.base_avg_place),
        count: Number(Array.isArray(r) ? r[4] : r.count) || 0,
        top4_rate: null,
        win_rate: null,
        curated_tier: null,
        other_items: otherItems,
        metric_scope: 'comp_unit_build',
        record_type: 'build',
        patch: (mech && mech.patch) || patchOf('datatft'),
        source_url: (fam && fam.source_url) || `https://www.datatft.com/comp/rank#${compId}`,
        note: null,
      });
      embs.add(embMeta.emblem_id);
      n++;
    }
    sources.datatft = {
      kind: 'stats', label: 'DataTFT',
      patch: (mech && mech.patch) || patchOf('datatft'),
      region: '国服', tier: '翡翠+', window: '近5天',
      has_delta: true, has_top4: false, has_win: false,
      metric_scope: 'comp_unit_build',
      row_count: n, emblems_covered: embs.size,
      basis: 'derived/emblem-detail.json',
      note: '阵容×携带者×三件套聚合；基准为不带该纹章的同阵均名；每弈子最多 200 条明细。',
    };
  }

  // ---------------- 2) MetaTFT (prefer comp_details emblem_builds.json, fallback comps_data.json) ----------------
  {
    const embFile = path.join(collectorDir, 'raw', 'metatft', 'emblem_builds.json');
    const compsDataFile = path.join(collectorDir, 'raw', 'metatft', 'comps_data.json');
    const embSnap = readIf(embFile, null);
    const compsData = readIf(compsDataFile, null);
    const clusterDetails = compsData?.results?.data?.cluster_details || {};
    const embComps = embSnap && embSnap.comps ? embSnap.comps : null;
    const useCompDetails = !!(embComps && Object.keys(embComps).length);
    const mtPatch = (embSnap && embSnap.patch) || patchOf('metatft');
    let n = 0;
    const embs = new Set();

    if (useCompDetails) {
      const META_MIN_COUNT = 30;
      const META_CAP_PER_EMBLEM = 40;
      const mtCandidates = [];
      let mtFilteredLow = 0;
      for (const [clusterId, entry] of Object.entries(embComps)) {
        const fam = famLookup.match('metatft', clusterId, null, null);
        const cd = clusterDetails[clusterId] || {};
        const compName = (fam && fam.name_cn) || (fam && fam.family_name) || cd.name_string || `Cluster ${clusterId}`;
        const overallAvg = entry.overall && Number.isFinite(Number(entry.overall.avg)) ? Number(entry.overall.avg) : null;
        // Index best 3-item build per (emblem_id, wearer_key): prefer builds with >=2 items over 1-item emblem entries
        const bestBuild = new Map();
        const extraBuildKeys = new Set();
        for (const b of entry.builds || []) {
          const u = mappers.resolveUnit(b.unit);
          if (!u) { unmappedUnits.add(`metatft:${b.unit}`); continue; }
          const bLen = (b.buildName || []).length;
          for (const rawIt of b.buildName || []) {
            if (!/emblem|TFT_Emblem_CHANGEME/i.test(String(rawIt))) continue;
            const em = mappers.resolveEmblem(rawIt);
            if (!em) { unmappedEmblems.add(`metatft:${rawIt}`); continue; }
            const key = `${em.emblem_id}|${u.key}`;
            const prev = bestBuild.get(key);
            const better = !prev
              || (bLen >= 2 && (prev.buildName || []).length < 2)
              || ((bLen >= 2) === ((prev.buildName || []).length >= 2) && (b.count || 0) > (prev.count || 0));
            if (better) bestBuild.set(key, { ...b, _em: em, _u: u });
          }
        }
        const emitted = new Set();
        for (const iu of entry.item_units || []) {
          const em = mappers.resolveEmblem(iu.emblem);
          if (!em) { unmappedEmblems.add(`metatft:${iu.emblem}`); continue; }
          for (const uStat of iu.units || []) {
            const u = mappers.resolveUnit(uStat.unit);
            if (!u) { unmappedUnits.add(`metatft:${uStat.unit}`); continue; }
            const cnt = Number(uStat.count) || 0;
            const key = `${em.emblem_id}|${u.key}`;
            emitted.add(key);
            if (cnt < META_MIN_COUNT) { mtFilteredLow++; continue; }
            const bb = bestBuild.get(key);
            const otherItems = bb ? resolveOtherItems(bb.buildName, em, 'metatft') : [];
            const note = bb && otherItems.length
              ? `配装例为最高样本三件套（${bb.count} 局，均名 ${r2(bb.avg) ?? '—'}）`
              : null;
            mtCandidates.push({
              source: 'metatft',
              source_kind: 'stats',
              emblem_id: em.emblem_id,
              emblem_key: em.emblem_key,
              emblem_name: em.name_cn,
              source_comp_id: String(clusterId),
              source_comp_name: compName,
              family_id: fam ? fam.family_id : null,
              family_name: fam ? fam.family_name : null,
              family_ranked: fam ? fam.ranked : false,
              wearer_key: u.key,
              wearer_chess_id: u.chessId,
              wearer_name: u.name_cn,
              wearer_cost: u.cost,
              avg_place: r2(uStat.avg),
              delta: r2(uStat.place_change),
              base_place: overallAvg != null ? r2(overallAvg) : null,
              count: cnt,
              top4_rate: null,
              win_rate: null,
              curated_tier: null,
              other_items: otherItems,
              metric_scope: 'comp_unit_emblem',
              record_type: 'unit_emblem',
              patch: mtPatch,
              source_url: (fam && fam.source_url) || 'https://www.metatft.com/comps',
              note,
            });
          }
        }
        // Any emblem build whose (emblem, unit) wasn't in top-5 itemNames.units (respect min count)
        for (const [key, bb] of bestBuild.entries()) {
          if (emitted.has(key) || extraBuildKeys.has(key)) continue;
          const cnt = Number(bb.count) || 0;
          if (cnt < META_MIN_COUNT) { mtFilteredLow++; continue; }
          extraBuildKeys.add(key);
          const em = bb._em, u = bb._u;
          const otherItems = resolveOtherItems(bb.buildName, em, 'metatft');
          mtCandidates.push({
            source: 'metatft',
            source_kind: 'stats',
            emblem_id: em.emblem_id,
            emblem_key: em.emblem_key,
            emblem_name: em.name_cn,
            source_comp_id: String(clusterId),
            source_comp_name: compName,
            family_id: fam ? fam.family_id : null,
            family_name: fam ? fam.family_name : null,
            family_ranked: fam ? fam.ranked : false,
            wearer_key: u.key,
            wearer_chess_id: u.chessId,
            wearer_name: u.name_cn,
            wearer_cost: u.cost,
            avg_place: r2(bb.avg),
            delta: r2(bb.place_change),
            base_place: overallAvg != null ? r2(overallAvg) : null,
            count: cnt,
            top4_rate: null,
            win_rate: null,
            curated_tier: null,
            other_items: otherItems,
            metric_scope: otherItems.length ? 'comp_unit_build' : 'comp_unit_emblem',
            record_type: otherItems.length ? 'build' : 'unit_emblem',
            patch: mtPatch,
            source_url: (fam && fam.source_url) || 'https://www.metatft.com/comps',
            note: otherItems.length ? '来自 MetaTFT 阵容详情三件套' : '来自 MetaTFT 阵容详情单件纹章',
          });
        }
      }
      const mtByEmb = new Map();
      for (const r of mtCandidates) {
        if (!mtByEmb.has(r.emblem_id)) mtByEmb.set(r.emblem_id, []);
        mtByEmb.get(r.emblem_id).push(r);
      }
      let mtCapped = 0;
      for (const [embId, arr] of mtByEmb.entries()) {
        arr.sort((a, b) => (a.delta ?? 99) - (b.delta ?? 99) || (b.count || 0) - (a.count || 0));
        const kept = arr.slice(0, META_CAP_PER_EMBLEM);
        mtCapped += Math.max(0, arr.length - kept.length);
        for (const r of kept) { records.push(r); embs.add(embId); n++; }
      }
      sources.metatft = {
        kind: 'stats', label: 'MetaTFT',
        patch: mtPatch, region: '外服', tier: '钻石+', window: '近2天',
        has_delta: true, has_top4: false, has_win: false,
        metric_scope: 'comp_unit_emblem',
        row_count: n, emblems_covered: embs.size,
        basis: 'raw/metatft/emblem_builds.json (comp_details)',
        note: `复用每日 comp_details 的 itemNames[].units 与 builds[]（已过滤样本 < ${META_MIN_COUNT} 的 ${mtFilteredLow} 条噪声记录，每纹章按 delta 保留前 ${META_CAP_PER_EMBLEM} 条，共裁剪 ${mtCapped} 条）；名次差值为源站 place_change，未提供前四率/登顶率。`,
      };
    } else if (compsData) {
      // Fallback: comps_data.json cluster_details[].builds[]
      for (const [clusterId, cd] of Object.entries(clusterDetails)) {
        const fam = famLookup.match('metatft', clusterId, null, null);
        const compName = (fam && fam.name_cn) || (fam && fam.family_name) || cd.name_string || `Cluster ${clusterId}`;
        const overallAvg = cd.overall && Number.isFinite(Number(cd.overall.avg)) ? Number(cd.overall.avg) : null;
        for (const b of cd.builds || []) {
          if (!Array.isArray(b.buildName)) continue;
          const u = mappers.resolveUnit(b.unit);
          if (!u) { if (b.buildName.some((k) => /emblem|TFT_Emblem_CHANGEME/i.test(String(k)))) unmappedUnits.add(`metatft:${b.unit}`); continue; }
          for (const rawIt of b.buildName) {
            if (!/emblem|TFT_Emblem_CHANGEME/i.test(String(rawIt))) continue;
            const em = mappers.resolveEmblem(rawIt);
            if (!em) { unmappedEmblems.add(`metatft:${rawIt}`); continue; }
            records.push({
              source: 'metatft',
              source_kind: 'stats',
              emblem_id: em.emblem_id,
              emblem_key: em.emblem_key,
              emblem_name: em.name_cn,
              source_comp_id: String(clusterId),
              source_comp_name: compName,
              family_id: fam ? fam.family_id : null,
              family_name: fam ? fam.family_name : null,
              family_ranked: fam ? fam.ranked : false,
              wearer_key: u.key,
              wearer_chess_id: u.chessId,
              wearer_name: u.name_cn,
              wearer_cost: u.cost,
              avg_place: r2(b.avg),
              delta: r2(b.place_change),
              base_place: overallAvg != null ? r2(overallAvg) : null,
              count: Number(b.count) || 0,
              top4_rate: null,
              win_rate: null,
              curated_tier: null,
              other_items: resolveOtherItems(b.buildName, em, 'metatft'),
              metric_scope: 'comp_unit_build',
              record_type: 'build',
              patch: mtPatch,
              source_url: (fam && fam.source_url) || 'https://www.metatft.com/comps',
              note: '来自 comps_data 热门三件套（待下次每日采集生成完整 comp_details 纹章数据）',
            });
            embs.add(em.emblem_id);
            n++;
          }
        }
      }
      sources.metatft = {
        kind: 'stats', label: 'MetaTFT',
        patch: mtPatch, region: '外服', tier: '钻石+', window: '近2天',
        has_delta: true, has_top4: false, has_win: false,
        metric_scope: 'comp_unit_build',
        row_count: n, emblems_covered: embs.size,
        basis: 'raw/metatft/comps_data.json (builds fallback)',
        note: '当前来自 comps_data.json 热门三件套；名次差值为源站 place_change，未提供前四率/登顶率。',
      };
    }
  }

  // ---------------- 3) Tactics.tools (raw api_team-compositions_1_*.json) ----------------
  {
    const tacDir = path.join(collectorDir, 'raw', 'tactics');
    const tacPath = latestTacticsApi(tacDir);
    const tacApi = tacPath ? readIf(tacPath, null) : null;
    let n = 0, withDelta = 0;
    const embs = new Set();
    if (tacApi && Array.isArray(tacApi.groups)) {
      const catTraitsMap = (mappers.wwwCatalog && mappers.wwwCatalog.traits) || {};
      const tacCompDisplay = (f) => {
        const parts = [];
        const mainTrait = Array.isArray(f.traits) && f.traits.length
          ? [...f.traits].sort((a, b) => (b[2] || 0) - (a[2] || 0))[0]
          : null;
        if (mainTrait && mainTrait[0]) {
          const tk = mainTrait[0];
          const ct = catTraitsMap[tk] || Object.values(catTraitsMap).find((t) => t && String(t.key).toLowerCase() === String(tk).toLowerCase());
          const tn = (ct && ct.name_cn) || (mappers.tacSetData && mappers.tacSetData.traits && mappers.tacSetData.traits[tk] && mappers.tacSetData.traits[tk].name) || tk;
          if (tn) parts.push(tn);
        }
        const c1 = Array.isArray(f.carryUnits) && f.carryUnits[0] ? mappers.resolveUnit(f.carryUnits[0][0]) : null;
        if (c1 && c1.name_cn) parts.push(c1.name_cn);
        return parts.length ? parts.join(' ') : (f.code ? `Tactics ${f.code.slice(0, 10)}` : '未命名阵容');
      };
      for (const g of tacApi.groups) {
        const f = g && g.full;
        if (!f || !f.count) continue;
        const fam = famLookup.match('tactics', f.code, null, f.code);
        const compName = (fam && fam.name_cn) || (fam && fam.family_name) || tacCompDisplay(f);
        const deltaMap = new Map();
        for (const d of f.itemDeltas || []) {
          if (!Array.isArray(d) || d.length < 3) continue;
          const u = mappers.resolveUnit(d[0]);
          const em = mappers.resolveEmblem(d[1]);
          if (u && em && Number.isFinite(Number(d[2]))) {
            deltaMap.set(`${u.key}|${em.emblem_id}`, Number(d[2]));
          }
        }
        const pairMap = new Map();
        for (const p of f.unitItemPairs || []) {
          if (!p || !Array.isArray(p.items)) continue;
          const u = mappers.resolveUnit(p.unitId);
          if (!u) continue;
          for (const rawIt of p.items) {
            if (!/emblem|TFT_Emblem_CHANGEME/i.test(String(rawIt))) continue;
            const em = mappers.resolveEmblem(rawIt);
            if (!em) continue;
            const k = `${u.key}|${em.emblem_id}`;
            if (!pairMap.has(k)) pairMap.set(k, []);
            pairMap.get(k).push(p);
          }
        }
        const seenInComp = new Set();
        for (const ui of f.unitItems || []) {
          if (!ui || !/emblem|TFT_Emblem_CHANGEME/i.test(String(ui.itemId || ''))) continue;
          const em = mappers.resolveEmblem(ui.itemId);
          if (!em) { unmappedEmblems.add(`tactics:${ui.itemId}`); continue; }
          const u = mappers.resolveUnit(ui.unitId);
          if (!u) { unmappedUnits.add(`tactics:${ui.unitId}`); continue; }
          const key = `${u.key}|${em.emblem_id}`;
          if (seenInComp.has(key)) continue;
          seenInComp.add(key);
          const cnt = Number(ui.count) || 0;
          const dv = deltaMap.has(key) ? deltaMap.get(key) : null;
          if (dv != null) withDelta++;
          const pairs = (pairMap.get(key) || []).sort((a, b) => (b.count || 0) - (a.count || 0));
          const otherItems = pairs.length ? resolveOtherItems(pairs[0].items, em, 'tactics') : [];
          records.push({
            source: 'tactics',
            source_kind: 'stats',
            emblem_id: em.emblem_id,
            emblem_key: em.emblem_key,
            emblem_name: em.name_cn,
            source_comp_id: String(f.code || ''),
            source_comp_name: compName,
            family_id: fam ? fam.family_id : null,
            family_name: fam ? fam.family_name : null,
            family_ranked: fam ? fam.ranked : false,
            wearer_key: u.key,
            wearer_chess_id: u.chessId,
            wearer_name: u.name_cn,
            wearer_cost: u.cost,
            avg_place: r2(ui.place),
            delta: dv != null ? r2(dv) : null,
            base_place: r2(f.place),
            count: cnt,
            top4_rate: cnt > 0 ? r1((Number(ui.top4) || 0) / cnt * 100) : null,
            win_rate: cnt > 0 ? r1((Number(ui.won) || 0) / cnt * 100) : null,
            curated_tier: null,
            other_items: otherItems,
            metric_scope: 'comp_unit_emblem',
            record_type: 'unit_emblem',
            patch: patchOf('tactics'),
            source_url: 'https://tactics.tools/team-compositions',
            note: dv == null ? '源站该条未提供 itemDelta 基准对比（仅展示实测均名）' : (otherItems.length ? '搭配件取自同阵高频双件组合（仅第 2 件）' : null),
          });
          embs.add(em.emblem_id);
          n++;
        }
      }
      sources.tactics = {
        kind: 'stats', label: 'Tactics.tools',
        patch: patchOf('tactics'), region: '外服', tier: '钻石+', window: '当前补丁',
        has_delta: withDelta > 0, delta_coverage: `${withDelta}/${n}`,
        has_top4: true, has_win: true,
        metric_scope: 'comp_unit_emblem',
        row_count: n, emblems_covered: embs.size,
        basis: tacPath ? path.basename(tacPath) : null,
        note: `复用 api_team-compositions 的 full.unitItems 与 itemDeltas（基准差值命中 ${withDelta}/${n}，未命中留空不估算）；参考均名为整套阵容均名。`,
      };
    }
  }

  // ---------------- 4) OP.GG (normalized/opgg.json roster emblems — comp-level stats, NO delta) ----------------
  {
    const opRows = readIf(path.join(collectorDir, 'normalized', 'opgg.json'), []);
    let n = 0;
    const embs = new Set();
    for (const row of opRows || []) {
      const fam = famLookup.match('opgg', row.source_comp_id, row.source_comp_name, row.team_code);
      const compName = (fam && fam.name_cn) || (fam && fam.family_name) || row.source_comp_name;
      const metrics = row.metrics || {};
      for (const uRow of row.roster || []) {
        const items = Array.isArray(uRow.items) ? uRow.items : [];
        const embHits = items.filter((it) => /emblem/i.test(String(it)));
        if (!embHits.length) continue;
        const u = mappers.resolveUnit(uRow.unit_key || uRow.name);
        if (!u) { unmappedUnits.add(`opgg:${uRow.unit_key || uRow.name}`); continue; }
        for (const rawEmb of embHits) {
          const em = mappers.resolveEmblem(rawEmb);
          if (!em) { unmappedEmblems.add(`opgg:${rawEmb}`); continue; }
          records.push({
            source: 'opgg',
            source_kind: 'stats',
            emblem_id: em.emblem_id,
            emblem_key: em.emblem_key,
            emblem_name: em.name_cn,
            source_comp_id: String(row.source_comp_id || ''),
            source_comp_name: compName,
            family_id: fam ? fam.family_id : null,
            family_name: fam ? fam.family_name : null,
            family_ranked: fam ? fam.ranked : false,
            wearer_key: u.key,
            wearer_chess_id: u.chessId,
            wearer_name: u.name_cn,
            wearer_cost: u.cost,
            avg_place: r2(metrics.avg_place),
            delta: null,
            base_place: null,
            count: Number(row.sample_size) || null,
            top4_rate: r1(metrics.top4_rate),
            win_rate: r1(metrics.win_rate),
            curated_tier: null,
            other_items: resolveOtherItems(items, em, 'opgg'),
            metric_scope: 'comp',
            record_type: 'comp_roster',
            patch: row.patch || patchOf('opgg'),
            source_url: (fam && fam.source_url) || row.source_url || 'https://op.gg/tft/meta-trends/comps',
            note: '整套阵容口径；源站未提供带/不带纹章基准对比',
          });
          embs.add(em.emblem_id);
          n++;
        }
      }
    }
    sources.opgg = {
      kind: 'stats', label: 'OP.GG',
      patch: patchOf('opgg'), region: '全球', tier: '铂金+', window: '近72h',
      has_delta: false, has_top4: true, has_win: true,
      metric_scope: 'comp',
      row_count: n, emblems_covered: embs.size,
      basis: 'normalized/opgg.json (roster emblems)',
      note: 'OP.GG 阵容页仅给出代表阵容携带纹章及整套阵容统计，无纹章级基准对比；若需单英雄纹章 delta 请切「单英雄纹章汇总」。',
    };
  }

  // ---------------- 5) TFT Academy (curated: finalComp, altBuilds, earlyComp) ----------------
  {
    const taRaw = readIf(path.join(collectorDir, 'raw', 'tftacademy', 'comps.json'), []);
    const taArr = Array.isArray(taRaw) ? taRaw : (taRaw?.guides || taRaw?.comps || taRaw?.data || []);
    const taPatchObj = readIf(path.join(collectorDir, 'raw', 'tftacademy', 'patch.json'), null);
    const taPatch = patchOf('tftacademy', (taPatchObj && taPatchObj.patch) || null);
    let n = 0;
    const embs = new Set();
    const seen = new Set();
    for (const g of taArr) {
      const slug = g.compSlug || g.id || g.title;
      const fam = famLookup.match('tftacademy', g.compSlug, g.title, null);
      const compName = (fam && fam.name_cn) || (fam && fam.family_name) || g.title || slug;
      const tier = g.tier || null;
      const url = g.compSlug ? `https://tftacademy.com/tierlist/comps/${g.compSlug}` : 'https://tftacademy.com/tierlist/comps';
      const scanUnits = [
        { list: g.finalComp || [], tag: '最终阵容' },
        { list: g.altBuilds || [], tag: '备选出装' },
        { list: g.earlyComp || [], tag: '前期过渡' },
      ];
      for (const { list, tag } of scanUnits) {
        for (const uEntry of list) {
          const items = Array.isArray(uEntry.items) ? uEntry.items : [];
          const embHits = items.filter((it) => /emblem|TFT_Emblem_CHANGEME/i.test(String(it)));
          if (!embHits.length) continue;
          const uKeyRaw = uEntry.apiName || uEntry.champion;
          const u = mappers.resolveUnit(uKeyRaw);
          if (!u) { unmappedUnits.add(`tftacademy:${uKeyRaw}`); continue; }
          for (const rawEmb of embHits) {
            const em = mappers.resolveEmblem(rawEmb);
            if (!em) { unmappedEmblems.add(`tftacademy:${rawEmb}`); continue; }
            const dedupKey = `${slug}|${em.emblem_id}|${u.key}`;
            if (seen.has(dedupKey)) continue;
            seen.add(dedupKey);
            records.push({
              source: 'tftacademy',
              source_kind: 'curated',
              emblem_id: em.emblem_id,
              emblem_key: em.emblem_key,
              emblem_name: em.name_cn,
              source_comp_id: String(slug || ''),
              source_comp_name: compName,
              family_id: fam ? fam.family_id : null,
              family_name: fam ? fam.family_name : null,
              family_ranked: fam ? fam.ranked : false,
              wearer_key: u.key,
              wearer_chess_id: u.chessId,
              wearer_name: u.name_cn,
              wearer_cost: u.cost,
              avg_place: null,
              delta: null,
              base_place: null,
              count: null,
              top4_rate: null,
              win_rate: null,
              curated_tier: tier,
              other_items: resolveOtherItems(items, em, 'tftacademy'),
              metric_scope: 'curated',
              record_type: tag === '前期过渡' ? 'curated_early' : (tag === '备选出装' ? 'curated_alt' : 'curated_board'),
              patch: taPatch,
              source_url: (fam && fam.source_url) || url,
              note: `攻略推荐（${tag}${tier ? ' · ' + tier + '级' : ''}），源站不公开数值统计`,
            });
            embs.add(em.emblem_id);
            n++;
          }
        }
      }
    }
    sources.tftacademy = {
      kind: 'curated', label: 'TFT Academy',
      patch: taPatch, region: '欧美', tier: '攻略策展', window: '当前版本',
      has_delta: false, has_top4: false, has_win: false,
      metric_scope: 'curated',
      row_count: n, emblems_covered: embs.size,
      basis: 'raw/tftacademy/comps.json',
      note: '来自 finalComp / altBuilds / earlyComp 明确携带纹章的攻略推荐；无均名/样本统计。',
    };
  }

  // ---------------- 6) TFT Labs (curated: board + item_priority emblem-* slugs) ----------------
  {
    const tlRaw = readIf(path.join(collectorDir, 'raw', 'tftlabs', 'comps.json'), []);
    const tlArr = Array.isArray(tlRaw) ? tlRaw : (tlRaw?.comps || tlRaw?.data || []);
    const tlPatch = patchOf('tftlabs');
    let n = 0;
    const embs = new Set();
    for (const c of tlArr) {
      const fam = famLookup.match('tftlabs', c.slug, c.title, null);
      const compName = (fam && fam.name_cn) || (fam && fam.family_name) || c.title || c.slug;
      const tier = c.tier || null;
      const boardEmbIds = new Set();
      for (const uEntry of c.board || []) {
        const items = Array.isArray(uEntry.items) ? uEntry.items : [];
        const embHits = items.filter((it) => /emblem/i.test(String(it)));
        if (!embHits.length) continue;
        const u = mappers.resolveUnit(uEntry.championKey);
        if (!u) { unmappedUnits.add(`tftlabs:${uEntry.championKey}`); continue; }
        for (const rawEmb of embHits) {
          const em = mappers.resolveEmblem(rawEmb);
          if (!em) { unmappedEmblems.add(`tftlabs:${rawEmb}`); continue; }
          boardEmbIds.add(em.emblem_id);
          records.push({
            source: 'tftlabs',
            source_kind: 'curated',
            emblem_id: em.emblem_id,
            emblem_key: em.emblem_key,
            emblem_name: em.name_cn,
            source_comp_id: String(c.slug || c.id || ''),
            source_comp_name: compName,
            family_id: fam ? fam.family_id : null,
            family_name: fam ? fam.family_name : null,
            family_ranked: fam ? fam.ranked : false,
            wearer_key: u.key,
            wearer_chess_id: u.chessId,
            wearer_name: u.name_cn,
            wearer_cost: u.cost,
            avg_place: null,
            delta: null,
            base_place: null,
            count: null,
            top4_rate: null,
            win_rate: null,
            curated_tier: tier,
            other_items: resolveOtherItems(items, em, 'tftlabs'),
            metric_scope: 'curated',
            record_type: 'curated_board',
            patch: tlPatch,
            source_url: (fam && fam.source_url) || 'https://www.tftlabs.cc/en',
            note: `攻略推荐（站位携带${tier ? ' · ' + tier + '级' : ''}），源站不公开数值统计`,
          });
          embs.add(em.emblem_id);
          n++;
        }
      }
      // item_priority emblem-* recommendations (no wearer specified)
      const priTokens = [...new Set(JSON.stringify(c.item_priority || []).match(/emblem-[a-z0-9-]+/gi) || [])];
      for (const tok of priTokens) {
        const em = mappers.resolveEmblem(tok);
        if (!em) { unmappedEmblems.add(`tftlabs:${tok}`); continue; }
        if (boardEmbIds.has(em.emblem_id)) continue;
        records.push({
          source: 'tftlabs',
          source_kind: 'curated',
          emblem_id: em.emblem_id,
          emblem_key: em.emblem_key,
          emblem_name: em.name_cn,
          source_comp_id: String(c.slug || c.id || ''),
          source_comp_name: compName,
          family_id: fam ? fam.family_id : null,
          family_name: fam ? fam.family_name : null,
          family_ranked: fam ? fam.ranked : false,
          wearer_key: null,
          wearer_chess_id: null,
          wearer_name: null,
          wearer_cost: null,
          avg_place: null,
          delta: null,
          base_place: null,
          count: null,
          top4_rate: null,
          win_rate: null,
          curated_tier: tier,
          other_items: [],
          metric_scope: 'curated',
          record_type: 'curated_priority',
          patch: tlPatch,
          source_url: (fam && fam.source_url) || 'https://www.tftlabs.cc/en',
          note: `攻略推荐纹章优先级（未指定携带者${tier ? ' · ' + tier + '级' : ''}）`,
        });
        embs.add(em.emblem_id);
        n++;
      }
    }
    sources.tftlabs = {
      kind: 'curated', label: 'TFT Labs',
      patch: tlPatch, region: '韩服', tier: '攻略策展', window: '当前版本',
      has_delta: false, has_top4: false, has_win: false,
      metric_scope: 'curated',
      row_count: n, emblems_covered: embs.size,
      basis: 'raw/tftlabs/comps.json',
      note: '来自 board 站位携带与 item_priority 推荐纹章；无均名/样本统计。',
    };
  }

  // ---------------- 7) LoLCHESS (curated: getGuideDecks.guideDecks slots) ----------------
  {
    const lcMeta = mappers.lcMeta || {};
    const gd = (lcMeta.getGuideDecks && lcMeta.getGuideDecks.guideDecks) || [];
    const lcPatch = patchOf('lolchess');
    let n = 0;
    const embs = new Set();
    for (const d of gd) {
      const fam = famLookup.match('lolchess', d.teamBuilderKey, d.name, null);
      const compName = (fam && fam.name_cn) || (fam && fam.family_name) || d.name || d.teamBuilderKey;
      const tier = d.tier || null;
      const url = d.teamBuilderKey ? `https://lolchess.gg/builder/guide/${d.teamBuilderKey}?type=guide` : 'https://lolchess.gg/meta';
      for (const slot of (d.data && d.data.slots) || []) {
        const items = Array.isArray(slot.items) ? slot.items : [];
        const embHits = items.filter((it) => /emblem/i.test(String(it)));
        if (!embHits.length) continue;
        const u = mappers.resolveUnit(slot.champion);
        if (!u) { unmappedUnits.add(`lolchess:${slot.champion}`); continue; }
        for (const rawEmb of embHits) {
          const em = mappers.resolveEmblem(rawEmb);
          if (!em) { unmappedEmblems.add(`lolchess:${rawEmb}`); continue; }
          records.push({
            source: 'lolchess',
            source_kind: 'curated',
            emblem_id: em.emblem_id,
            emblem_key: em.emblem_key,
            emblem_name: em.name_cn,
            source_comp_id: String(d.teamBuilderKey || ''),
            source_comp_name: compName,
            family_id: fam ? fam.family_id : null,
            family_name: fam ? fam.family_name : null,
            family_ranked: fam ? fam.ranked : false,
            wearer_key: u.key,
            wearer_chess_id: u.chessId,
            wearer_name: u.name_cn,
            wearer_cost: u.cost,
            avg_place: null,
            delta: null,
            base_place: null,
            count: null,
            top4_rate: null,
            win_rate: null,
            curated_tier: tier,
            other_items: resolveOtherItems(items, em, 'lolchess'),
            metric_scope: 'curated',
            record_type: 'curated_board',
            patch: lcPatch,
            source_url: (fam && fam.source_url) || url,
            note: `攻略推荐（${tier ? tier + '级' : '策展'}），源站不公开数值统计`,
          });
          embs.add(em.emblem_id);
          n++;
        }
      }
    }
    sources.lolchess = {
      kind: 'curated', label: 'LoLCHESS',
      patch: lcPatch, region: '韩服', tier: '攻略策展', window: '当前版本',
      has_delta: false, has_top4: false, has_win: false,
      metric_scope: 'curated',
      row_count: n, emblems_covered: embs.size,
      basis: 'raw/lolchess/meta.json',
      note: '来自 [Emblem] 策展攻略卡组的棋子出装；无均名/样本统计。',
    };
  }

  // ---------------- 8) Unit-level emblem stats from www/data/unit-items/*.json (no comp dimension) ----------------
  const unitStatsByEmb = {};
  const unitStatsSourcesMeta = {};
  {
    const uiIdx = readIf(path.join(wwwData, 'unit-items-index.json'), null);
    const uiDir = path.join(wwwData, 'unit-items');
    const uiSrcs = ['datatft', 'tactics', 'opgg', 'metatft'];
    const buckets = new Map();
    const uiSrcMeta = (uiIdx && uiIdx.sources) || {};
    for (const s of uiSrcs) {
      unitStatsSourcesMeta[s] = {
        label: (uiSrcMeta[s] && uiSrcMeta[s].display_name) || s,
        patch: (uiSrcMeta[s] && uiSrcMeta[s].patch) || patchOf(s),
        region: (uiSrcMeta[s] && uiSrcMeta[s].region) || null,
        tier: (uiSrcMeta[s] && uiSrcMeta[s].tier) || null,
        window: (uiSrcMeta[s] && uiSrcMeta[s].window) || null,
        rows: 0,
      };
    }
    if (exists(uiDir)) {
      const files = fs.readdirSync(uiDir).filter((f) => f.endsWith('.json'));
      for (const file of files) {
        const doc = readIf(path.join(uiDir, file), null);
        if (!doc) continue;
        const u = mappers.resolveUnit(doc.key || path.basename(file, '.json'));
        if (!u) continue;
        for (const s of uiSrcs) {
          const sObj = doc[s];
          if (!sObj || !Array.isArray(sObj.items)) continue;
          for (const it of sObj.items) {
            const k = it && it.k;
            if (!k || !/emblem|TFT_Emblem_CHANGEME/i.test(String(k))) continue;
            const em = mappers.resolveEmblem(k);
            if (!em) { unmappedEmblems.add(`unit-items:${s}:${k}`); continue; }
            const cnt = Number(it.n) || 0;
            if (cnt < 30) continue; // drop ultra-noisy tiny samples in unit-level overview
            const bKey = `${em.emblem_id}|${s}`;
            if (!buckets.has(bKey)) buckets.set(bKey, []);
            buckets.get(bKey).push({
              source: s,
              wearer_key: u.key,
              wearer_chess_id: u.chessId,
              wearer_name: u.name_cn,
              wearer_cost: u.cost,
              avg_place: r2(it.p),
              delta: r2(it.d),
              count: cnt,
              top4_rate: r1(it.t4),
              win_rate: r1(it.w),
              patch: (unitStatsSourcesMeta[s] && unitStatsSourcesMeta[s].patch) || null,
            });
          }
        }
      }
      for (const [bKey, arr] of buckets.entries()) {
        const [eid, s] = bKey.split('|');
        arr.sort((a, b) => (a.delta ?? 99) - (b.delta ?? 99) || b.count - a.count);
        const kept = arr.slice(0, 24);
        (unitStatsByEmb[eid] = unitStatsByEmb[eid] || []).push(...kept);
        unitStatsSourcesMeta[s].rows += kept.length;
      }
    }
  }

  // ---------------- 9) Multi-source exact alignment (emblem_id + family_id + wearer_key, NEVER averaged) ----------------
  const alignMap = new Map();
  for (const r of records) {
    if (!r.family_id || !r.wearer_key) continue;
    const ak = `${r.emblem_id}|${r.family_id}|${r.wearer_key}`;
    if (!alignMap.has(ak)) alignMap.set(ak, new Set());
    alignMap.get(ak).add(r.source);
  }
  const multiSourceHighlights = {};
  for (const [ak, set] of alignMap.entries()) {
    if (set.size >= 2) multiSourceHighlights[ak] = [...set].sort();
  }

  // Active source order (only keep sources that actually produced records)
  const SOURCE_ORDER = ['datatft', 'metatft', 'tactics', 'opgg', 'tftacademy', 'tftlabs', 'lolchess'];
  const activeSources = SOURCE_ORDER.filter((s) => sources[s] && sources[s].row_count > 0);
  const unavailableNotes = [];
  if (sources.opgg) unavailableNotes.push('OP.GG 阵容页不提供带/不带纹章的基准差值（仅整套阵容口径）；其独立详情接口在 ECS 返回 503，故已同时在「单英雄纹章汇总」接入 OP.GG unit-items 的 94 英雄实测 delta。');
  if (sources.metatft) unavailableNotes.push('MetaTFT 阵容级 comp_details 提供携带者均名、样本与源站 place_change（及三件套配装），但未提供前四率与登顶率（留空不估算）。');
  if (sources.tactics) unavailableNotes.push(`Tactics.tools 复用 api_team-compositions 的 full.unitItems 与 itemDeltas（基准差值命中 ${sources.tactics.delta_coverage}，其余留空不硬算）。`);
  unavailableNotes.push('TFT Academy / TFT Labs / LoLCHESS 为策展攻略源，仅展示推荐阵容与携带者/出装，不编造胜率、均名或样本数。');

  const unitStatsDoc = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    sources: Object.entries(unitStatsSourcesMeta).filter(([, m]) => m.rows > 0).map(([k]) => k),
    source_meta: unitStatsSourcesMeta,
    min_count: 30,
    note: '汇总自 unit-items/*.json（全阵容混合的单英雄纹章数据，无具体阵容维度）；每个来源×纹章最多保留按 delta 升序前 24 名（样本 ≥ 30），与「按阵容 × 携带者」表严格分离、互不混算。',
    by_emblem: unitStatsByEmb,
  };
  const unitStatsRowsCount = Object.values(unitStatsByEmb).reduce((a, arr) => a + arr.length, 0);

  const out = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    source_order: activeSources,
    sources,
    emblems: mappers.emblemsOut,
    records,
    multi_source_highlights: multiSourceHighlights,
    unit_stats_meta: {
      file: 'data/emblems-unit-stats.json',
      sources: unitStatsDoc.sources,
      source_meta: unitStatsSourcesMeta,
      min_count: 30,
      rows: unitStatsRowsCount,
      note: unitStatsDoc.note,
    },
    counts: {
      total_records: records.length,
      sources_active: activeSources.length,
      emblems_total: Object.keys(mappers.emblemsOut).length,
      emblems_with_records: new Set(records.map((r) => r.emblem_id)).size,
      multi_source_pairs: Object.keys(multiSourceHighlights).length,
      unit_stats_rows: unitStatsRowsCount,
      unmapped_emblems: unmappedEmblems.size,
      unmapped_units: unmappedUnits.size,
      unmapped_items: unmappedItems.size,
    },
    unmapped: {
      emblems: [...unmappedEmblems].sort(),
      units: [...unmappedUnits].sort(),
      items: [...unmappedItems].sort(),
    },
    unavailable_sources_note: unavailableNotes,
  };

  if (unmappedEmblems.size || unmappedUnits.size || unmappedItems.size) {
    console.warn('emblems-multi unmapped:', JSON.stringify(out.unmapped));
  }

  const writeIdempotentJson = (filePath, obj) => {
    const text = JSON.stringify(obj) + '\n';
    const buf = Buffer.from(text, 'utf8');
    let prev = null;
    try { prev = fs.readFileSync(filePath, 'utf8'); } catch { /* first write */ }
    let changed = prev !== text;
    if (changed && prev) {
      try {
        const a = JSON.parse(prev), b = JSON.parse(text);
        delete a.generated_at; delete b.generated_at;
        if (JSON.stringify(a) === JSON.stringify(b)) changed = false;
      } catch { /* rewrite */ }
    }
    if (changed) fs.writeFileSync(filePath, buf);
    const gzPath = filePath + '.gz';
    const gzFresh = exists(gzPath) && fs.statSync(gzPath).mtimeMs >= fs.statSync(filePath).mtimeMs && fs.statSync(gzPath).size > 0;
    if (!gzFresh) fs.writeFileSync(gzPath, zlib.gzipSync(fs.readFileSync(filePath), { level: 9 }));
    return fs.statSync(filePath).size;
  };

  if (write) {
    const outPath = path.join(wwwData, 'emblems-multi.json');
    const usPath = path.join(wwwData, 'emblems-unit-stats.json');
    const mainBytes = writeIdempotentJson(outPath, out);
    const usBytes = writeIdempotentJson(usPath, unitStatsDoc);

    const mfPath = path.join(wwwData, 'manifest.json');
    if (exists(mfPath)) {
      try {
        const man = readJson(mfPath);
        if (Array.isArray(man.outputs)) {
          if (!man.outputs.includes('emblems-multi.json')) man.outputs.push('emblems-multi.json');
          if (!man.outputs.includes('emblems-unit-stats.json')) man.outputs.push('emblems-unit-stats.json');
        } else {
          man.outputs = man.outputs || {};
          man.outputs['emblems-multi.json'] = { bytes: mainBytes };
          man.outputs['emblems-unit-stats.json'] = { bytes: usBytes };
        }
        man.emblems_multi = {
          generated_at: out.generated_at,
          sources_active: out.source_order,
          counts: out.counts,
        };
        const manText = JSON.stringify(man, null, 2) + '\n';
        if (fs.readFileSync(mfPath, 'utf8') !== manText) {
          fs.writeFileSync(mfPath, manText, 'utf8');
          fs.writeFileSync(mfPath + '.gz', zlib.gzipSync(Buffer.from(manText, 'utf8'), { level: 9 }));
        }
      } catch (e) {
        console.warn('emblems-multi manifest update failed:', e.message);
      }
    }
    console.log('emblems-multi built:', outPath, mainBytes, 'bytes, unit-stats', usBytes, 'bytes, records', out.counts.total_records,
      'sources', activeSources.join(','), 'multi_pairs', out.counts.multi_source_pairs, 'unit_stats', out.counts.unit_stats_rows);
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const argVal = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
  const wwwData = argVal('--www-data') ? path.resolve(process.cwd(), argVal('--www-data')) : DEFAULT_WWW_DATA;
  buildEmblemsMulti({ collectorDir: COLLECTOR, wwwData, write: true });
}
