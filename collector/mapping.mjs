// mapping.mjs — C1 数据引擎：单位/羁绊/装备映射层
// 只读 A/B 的 catalog / normalized / icons-overseas，不改它们。
// 输出 collector/mapping.json + www/data/catalog.json（由 build.mjs 落 catalog.json）。
//
// 映射依据（可复算）：
//  1) catalog/units.json 的 key 为权威 unit_key；alias-map.json 的 heroes 是业务别名；
//  2) tftlabs 用 Riot championKey，取自 icons-overseas/manifest.json 的英文键 → DA key；
//     manifest 缺失的两个（AkaliAP / SeraphineSuperstar）用归一化证据显式登记，见 SPECIAL_UNITS；
//  3) 英文名 → unit_key 另用 tactics/opgg 的 roster.name 交叉补充；
//  4) traits：tactics/tftlabs 的 traits[].key+name 建英文名→key；opgg 只有英文名；
//     catalog 中文名为权威显示名；大小写差异（DA_Oceansong19 vs DA_OceanSong19）按不区分大小写归一；
//  5) items：中文名直接命中 catalog/emblem-keymap；英文名先走 icons-overseas/manifest.json，
//     再按 key token 唯一匹配，最后进 unmapped（不猜）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE_ROOT = path.resolve(HERE, '..'); // tft-site-v2
export const WWW_DIR = path.join(SITE_ROOT, 'www'); // 当前站根：图标存在性以此为准
export const DEPLOY_WWW = path.resolve(SITE_ROOT, '..', 'tft-site-deploy', 'www'); // 旧部署包，仅作次要回退

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
// 图标存在性：先查当前 www（ECS 上 tft-site-deploy 不存在），再回退旧部署包
const wwwIconExists = (rel) => exists(path.join(WWW_DIR, rel)) || exists(path.join(DEPLOY_WWW, rel));

const catalogUnits = readJson(path.join(HERE, 'catalog', 'units.json'));
const catalogTraits = readJson(path.join(HERE, 'catalog', 'traits.json'));
const catalogEquips = readJson(path.join(HERE, 'catalog', 'equips.json'));
const aliasMap = readJson(path.join(HERE, 'catalog', 'alias-map.json'));
const emblemKeymap = readJson(path.join(HERE, 'catalog', 'emblem-keymap.json'));
const iconManifest = readJson(path.join(HERE, 'icons-overseas', 'manifest.json'));
const H5_PATH = path.join(HERE, 'raw', 'datatft', '_source', 'h5-data-cn-19-BDFwoaet.json');
const H5 = readJson(H5_PATH);
const H5_EQUIPS = H5.equips19 || [];
const H5_HEXES = (H5.hexs19 || []).flat();

const normalized = (name) => readJson(path.join(HERE, 'normalized', name));
const SOURCE_FILES = ['datatft.json', 'tactics.json', 'opgg.json', 'tftlabs.json'];

// ---------- 基础索引 ----------
const unitByKey = new Map(catalogUnits.map((u) => [u.key, u]));
const unitByKeyLower = new Map(catalogUnits.map((u) => [u.key.toLowerCase(), u]));
const traitByKey = new Map(catalogTraits.map((t) => [t.key, t]));
const traitByKeyLower = new Map(catalogTraits.map((t) => [t.key.toLowerCase(), t]));
const equipByKey = new Map();
for (const e of catalogEquips) equipByKey.set(e.key, e);
for (const [k, v] of Object.entries(emblemKeymap)) {
  if (!equipByKey.has(k)) equipByKey.set(k, { equipId: v.equipId, key: k, name: v.name, type: 'emblem', emblemTraitKey: v.traitKey });
}
const h5EquipByKey = new Map(H5_EQUIPS.map((e) => [e.key, e]));
const h5EquipById = new Map(H5_EQUIPS.map((e) => [e.equipId, e]));

// h5 hexs19：357 条强化（银/金/棱彩），hexId + 中英文检索名 + 单轮阶段
const augmentByKey = new Map();
const augmentByHexId = new Map();
const augmentAlias = new Map();
const normAugKey = (k) => String(k)
  .replace(/^S19_/i, '')
  .replace(/^DA_/i, '')
  .replace(/\.tft_set6.*$/i, '')
  .replace(/_tft_set6.*$/i, '')
  .replace(/_\d{6,}$/, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');
for (const h of H5_HEXES) {
  const entry = {
    hexId: h.hexId, name_cn: h.name || null, name_en: (h.searchNames?.US || [])[0] || null,
    round: Array.isArray(h.round) ? h.round.slice() : [], type: Array.isArray(h.type) ? h.type.slice() : [],
    img: h.img || null, code: h.code || null,
  };
  augmentByHexId.set(h.hexId, entry);
  augmentByKey.set(h.hexId, entry);
  const idn = normAugKey(h.hexId);
  if (!augmentAlias.has(idn)) augmentAlias.set(idn, h.hexId);
  for (const u of h.searchNames?.US || []) {
    const n = normAugKey(u);
    if (n && !augmentAlias.has(n)) augmentAlias.set(n, h.hexId);
  }
}
export function matchAugment(rawKey) {
  if (rawKey == null) return null;
  const hexId = augmentAlias.get(normAugKey(rawKey));
  return hexId ? augmentByHexId.get(hexId) : null;
}

const htmlDecode = (s) => s == null ? s : String(s).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const normName = (s) => htmlDecode(s).toLowerCase().replace(/['’\s.\-]/g, '');

// ---------- 单位别名 ----------
const unitAlias = new Map(); // raw key -> canonical key
for (const [raw, target] of Object.entries(aliasMap.heroes || {})) unitAlias.set(raw, target.key);
// manifest 英文名（同时包含 DA key 与英文 key）
const englishToUnitRaw = new Map();
for (const [k, v] of Object.entries(iconManifest.units || {})) {
  if (!k.startsWith('DA_')) englishToUnitRaw.set(k, v.key);
  else if (!unitByKey.has(k) && unitByKeyLower.has(k.toLowerCase())) unitAlias.set(k, unitByKeyLower.get(k.toLowerCase()).key);
}
// tftlabs championKey 需要额外的显式登记（manifest 缺失）
const SPECIAL_UNITS = {
  AkaliAP: {
    key: 'DA_AkaliKDA19',
    reason: 'tftlabs K/DA Ahri 棋盘含 AkaliAP 且 K/DA 计数与 DA_AkaliKDA19（仅 K/DA 单一羁绊）一致；manifest 未收录该英文键',
  },
  SeraphineSuperstar: {
    key: 'DA_SeraphineIndie19',
    reason: 'catalog 仅有一个萨勒芬妮单位 919147（DA_SeraphineIndie19，含 Superstar/Indie/RisingStar 三羁绊）；manifest 未收录该英文键',
  },
};
for (const [k, v] of Object.entries(SPECIAL_UNITS)) englishToUnitRaw.set(k, v.key);

// 从 tactics/opgg roster 的英文名补 unit_key（name_en 证据）
const rosterEnglish = new Map(); // normalized en -> raw unit_key
for (const f of ['tactics.json', 'opgg.json']) {
  for (const o of normalized(f)) {
    for (const u of o.roster || []) {
      if (u.name && u.unit_key && /[A-Za-z]/.test(u.name)) {
        const key = u.unit_key;
        if (!rosterEnglish.has(normName(u.name))) rosterEnglish.set(normName(u.name), key);
      }
    }
  }
}

export function canonUnitKey(raw) {
  if (raw == null) return null;
  if (unitByKey.has(raw)) return raw;
  if (unitAlias.has(raw)) {
    const t = unitAlias.get(raw);
    return unitByKey.has(t) ? t : canonUnitKey(t);
  }
  if (unitByKeyLower.has(raw.toLowerCase())) return unitByKeyLower.get(raw.toLowerCase()).key;
  if (englishToUnitRaw.has(raw)) return canonUnitKey(englishToUnitRaw.get(raw));
  if (rosterEnglish.has(normName(raw))) return canonUnitKey(rosterEnglish.get(normName(raw)));
  return null; // 无法映射，绝不猜
}

// ---------- 羁绊字典 ----------
// 英文名 -> key：tactics 优先（含唯一羁绊英文名），tftlabs 补齐
const traitEnglishToKey = new Map();
for (const f of ['tftlabs.json', 'tactics.json']) { // tactics 后写覆盖 tftlabs
  for (const o of normalized(f)) {
    for (const t of o.traits || []) {
      if (t.key && t.name && t.name !== t.key) traitEnglishToKey.set(t.name, t.key);
    }
  }
}
// opgg 的 Goth 在 tactics/tftlabs 没有同名；用 catalog 中文“哥特”+棋盘成员双证据登记
const SPECIAL_TRAITS = {
  Goth: { key: 'DA_Zeri19_UniqueTrait', reason: 'opgg 两条含 Goth 的棋盘均含 DA_Zeri19；catalog 中哥特为 DA_Zeri19_UniqueTrait' },
};
for (const [en, v] of Object.entries(SPECIAL_TRAITS)) traitEnglishToKey.set(en, v.key);

export function canonTraitKey(raw) {
  if (raw == null) return null;
  if (traitByKey.has(raw)) return raw;
  if (traitByKeyLower.has(raw.toLowerCase())) return traitByKeyLower.get(raw.toLowerCase()).key;
  const dec = htmlDecode(raw);
  if (traitEnglishToKey.has(dec)) return canonTraitKey(traitEnglishToKey.get(dec));
  return null;
}

export function traitKeyByName(name) {
  if (name == null) return null;
  const dec = htmlDecode(name);
  if (traitEnglishToKey.has(dec)) return canonTraitKey(traitEnglishToKey.get(dec));
  // 中文名
  const byCn = catalogTraits.find((t) => t.name === name || (t.otherNames || []).includes(name));
  return byCn ? byCn.key : null;
}

export function traitInfo(key) {
  const t = traitByKey.get(key);
  if (!t) return null;
  let nameEn = null;
  for (const [en, k] of traitEnglishToKey) if (canonTraitKey(k) === key) { nameEn = en; break; }
  return { key, name_cn: t.name, name_en: nameEn, kind: t.kind, id: t.id };
}

// ---------- 装备 ----------
const englishToItemKey = new Map();
for (const [en, v] of Object.entries(iconManifest.items || {})) englishToItemKey.set(en, v.key);
// h5 equips19 的 US 检索名（含缩写/别名）
for (const e of H5_EQUIPS) for (const u of e.searchNames?.US || []) if (!englishToItemKey.has(u)) englishToItemKey.set(u, e.key);
// tftlabs 的纹章 slug 显式登记
const SPECIAL_ITEMS = {
  'emblem-beachpop': { key: 'DA_Oceansong19_Emblem', reason: 'tftlabs 纹章 slug；Beach Pop 即海之歌(OceanSong)，manifest 的 Beach Pop Emblem → DA_Oceansong19_Emblem' },
  'emblem-heartsteel': { key: 'DA_Heartsteel19_Emblem', reason: 'tftlabs 纹章 slug；Heartsteel 即心之钢' },
  'emblem-kda': { key: 'DA_KDA19_Emblem', reason: 'tftlabs 纹章 slug；K/DA' },
  'emblem-pentakill': { key: 'DA_Pentakill19_Emblem', reason: 'tftlabs 纹章 slug；Pentakill 即五杀乐队' },
};
for (const [k, v] of Object.entries(SPECIAL_ITEMS)) englishToItemKey.set(k, v.key);

// 旧 Riot key → equipId 桥（equips16.5）；用于 tftlabs 的旧英文显示名
const ITEM_BRIDGE_PATH = path.join(HERE, 'catalog', 'item-key-bridge.json');
const ITEM_BRIDGE = exists(ITEM_BRIDGE_PATH) ? readJson(ITEM_BRIDGE_PATH) : { items: [], libs: [] };
const equipById = new Map();
for (const e of equipByKey.values()) equipById.set(e.equipId, e);
const bridgeByLib = new Map();
for (const b of ITEM_BRIDGE.items || []) {
  if (!bridgeByLib.has(b.lib)) bridgeByLib.set(b.lib, new Map());
  bridgeByLib.get(b.lib).set(b.key, b);
}
const legacyItemByNorm = new Map();
for (const b of ITEM_BRIDGE.items || []) {
  if (!b.s19_key || !equipByKey.has(b.s19_key) || !b.enName) continue;
  if (!legacyItemByNorm.has(normName(b.enName))) legacyItemByNorm.set(normName(b.enName), b);
}
const LEGACY_ITEM_NOTES = {
  TFT_Item_RapidFireCannon: 'raw/tftlabs/comps.json 棋盘 4/4（全文件 17 次）使用 TFT_Item_RapidFireCannon（无 Artifact key）→ bridge 624 红霸符；TFT_Item_Artifact_RapidFirecannon 才是 30009 疾射火炮。',
};

export function resolveItemByRawKey(rawKey) {
  if (rawKey == null) return { raw_key: null, key: null, equipId: null, name_cn: null, icon: null, path_a: null, path_b: null, path_c: null, verdict: 'ambiguous', method: 'missing' };
  if (rawKey.startsWith('emblem-')) {
    const sp = SPECIAL_ITEMS[rawKey];
    const e = sp ? equipByKey.get(sp.key) : null;
    const s19 = e ? equipById.get(e.equipId) : null;
    const icon = s19 ? `assets/images/equips/${s19.equipId}.png` : null;
    const iconExists = icon ? wwwIconExists(icon) : false;
    return {
      raw_key: rawKey, key: s19?.key ?? null, equipId: s19?.equipId ?? null, name_cn: s19?.name ?? null,
      icon: iconExists ? icon : null, path_a: null, path_b: null,
      path_c: { icon_exists: iconExists, icon_path: icon, da_key_downloaded: false, da_key_match: null, s19_key: s19?.key ?? null, s19_name: s19?.name ?? null },
      verdict: (s19 && iconExists) ? 'confirmed' : 'ambiguous', method: 'emblem_catalog',
    };
  }
  const a = bridgeByLib.get('equips16.5')?.get(rawKey) || null;
  const b = bridgeByLib.get('equips16')?.get(rawKey) || null;
  const secondary = a ? b : (b || bridgeByLib.get('equips18')?.get(rawKey) || bridgeByLib.get('equips11')?.get(rawKey) || null);
  const equipId = a?.equipId ?? b?.equipId ?? secondary?.equipId ?? null;
  const s19 = equipId != null ? equipById.get(equipId) : null;
  const icon = s19 ? `assets/images/equips/${s19.equipId}.png` : null;
  const iconExists = icon ? wwwIconExists(icon) : false;
  const daFile = s19 ? path.join(HERE, 'icons-overseas', 'items', `${s19.key}.png`) : null;
  const daDownloaded = daFile ? exists(daFile) : false;
  const pathA = a ? { lib: a.lib, equipId: a.equipId } : null;
  const pathB = b ? { lib: b.lib, equipId: b.equipId } : (secondary && secondary !== a ? { lib: secondary.lib, equipId: secondary.equipId } : null);
  const consistent = !!(pathA && pathB && pathA.equipId === pathB.equipId && s19 && iconExists);
  return {
    raw_key: rawKey, key: s19?.key ?? null, equipId, name_cn: s19?.name ?? null,
    icon: iconExists ? icon : null, path_a: pathA, path_b: pathB,
    path_c: {
      icon_exists: iconExists, icon_path: icon, da_key_downloaded: daDownloaded,
      da_key_match: daDownloaded ? true : null, s19_key: s19?.key ?? null, s19_name: s19?.name ?? null,
    },
    verdict: consistent ? 'confirmed' : 'ambiguous', method: 'key_bridge',
  };
}

const itemTokens = (s) => String(s).toLowerCase().replace(/['’.\-]/g, ' ').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
const splitCamel = (s) => s.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2');
const keyTokens = (key) => itemTokens(splitCamel(key.replace(/^(TFT_|DA_|Item_|Artifact_)+/i, '').replace(/19(_|$)/g, ' ').replace(/(Radiant)$/i, '')));

function itemKeyByTokenMatch(en) {
  const toks = itemTokens(en);
  if (!toks.length) return null;
  const hits = [];
  for (const e of equipByKey.values()) {
    const kt = keyTokens(e.key);
    if (kt.length === toks.length && kt.every((t, i) => t === toks[i])) hits.push(e.key);
  }
  return hits.length === 1 ? hits[0] : null;
}

export function resolveItemWithPath(raw) {
  if (raw == null) return { key: null, path: 'unmapped' };
  if (equipByKey.has(raw)) return { key: raw, path: 'catalog_key' };
  if (SPECIAL_ITEMS[raw]) return { key: canonItemKey(SPECIAL_ITEMS[raw].key), path: 'special_item_slug' };
  if (englishToItemKey.has(raw)) return { key: canonItemKey(englishToItemKey.get(raw)), path: 'searchNames.US_or_manifest' };
  for (const e of equipByKey.values()) if (e.name === raw) return { key: e.key, path: 'catalog_name_cn' };
  const bg = legacyItemByNorm.get(normName(raw));
  if (bg) return { key: bg.s19_key, path: 'bridge_legacy_key', bridge_key: bg.key, equipId: bg.equipId };
  const tk = itemKeyByTokenMatch(raw);
  if (tk) return { key: tk, path: 'key_token_match' };
  return { key: null, path: 'unmapped' };
}

export function canonItemKey(raw) {
  return resolveItemWithPath(raw).key;
}

function iconForUnit(chessId) {
  if (chessId == null) return { icon: null, icon_status: 'missing_chessId' };
  const rel = `assets/images/heros/default/${chessId}.jpg`;
  return wwwIconExists(rel)
    ? { icon: rel, icon_status: 'local' }
    : { icon: null, icon_status: 'needs_merge' };
}
function iconForItem(key, equipId) {
  if (equipId != null) {
    const rel = `assets/images/equips/${equipId}.png`;
    if (wwwIconExists(rel)) return { icon: rel, icon_status: 'local' };
  }
  const m = iconManifest.items && Object.entries(iconManifest.items).find(([, v]) => v.key === key);
  if (m) return { icon: null, icon_status: 'needs_merge', icon_source: `icons-overseas/${m[1].file}` };
  return { icon: null, icon_status: 'missing' };
}

// 羁绊图标：h5 基础数据 h5TraitIcons（官方矢量）→ www/assets/images/traits/<key>.svg
// 只在内容变化时写盘，保证构建可重复；49/49 与 catalog/traits.json 对齐。
function ensureTraitIcons() {
  const dir = path.join(WWW_DIR, 'assets', 'images', 'traits');
  const map = new Map();
  const icons = H5.h5TraitIcons || {};
  fs.mkdirSync(dir, { recursive: true });
  for (const [rawKey, def] of Object.entries(icons)) {
    if (!def || !def.body) continue;
    const key = rawKey.replace(/^custom-trait-/, '');
    const rel = `assets/images/traits/${key}.svg`;
    const svg = `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="${def.viewBox || '0 0 1024 1024'}">${def.body}</svg>\n`;
    const p = path.join(WWW_DIR, rel);
    let prev = null;
    try { prev = fs.readFileSync(p, 'utf8'); } catch { /* 首次生成 */ }
    if (prev !== svg) fs.writeFileSync(p, svg, 'utf8');
    map.set(key, rel);
  }
  return map;
}

// ---------- 构建 ----------
export function buildMapping() {
  // 收集所有源里出现的单位/羁绊/装备
  const unitOcc = new Map(); // raw -> {sources:Set, count}
  const traitOcc = new Map();
  const itemOcc = new Map();
  const obs = [];
  for (const f of SOURCE_FILES) {
    const source = f.replace('.json', '');
    for (const o of normalized(f)) {
      obs.push(o);
      for (const u of o.roster || []) {
        const r = u.unit_key;
        if (r == null) continue;
        if (!unitOcc.has(r)) unitOcc.set(r, { sources: new Set(), count: 0, names: new Set() });
        const rec = unitOcc.get(r); rec.sources.add(source); rec.count++; if (u.name) rec.names.add(u.name);
      }
      for (const t of o.traits || []) {
        const raw = t.key || t.name;
        if (raw == null) continue;
        const key = t.key ? `k:${t.key}` : `n:${htmlDecode(t.name)}`;
        if (!traitOcc.has(key)) traitOcc.set(key, { raw: t.key || t.name, isName: !t.key, sources: new Set(), count: 0 });
        const rec = traitOcc.get(key); rec.sources.add(source); rec.count++;
      }
      for (const u of o.roster || []) for (const it of u.items || []) {
        if (!itemOcc.has(it)) itemOcc.set(it, { sources: new Set(), count: 0 });
        const rec = itemOcc.get(it); rec.sources.add(source); rec.count++;
      }
    }
  }

  // 单位映射表（覆盖所有 catalog 单位，再补源外单位）
  const units = {};
  for (const u of catalogUnits) {
    const ic = iconForUnit(u.chessId);
    let nameEn = null;
    for (const [en, raw] of englishToUnitRaw) if (canonUnitKey(raw) === u.key) { nameEn = en; break; }
    units[u.key] = {
      chessId: u.chessId, da_key: u.key, tftCode: u.tftCode || null,
      name_cn: u.name, name_en: nameEn, cost: u.cost, icon: ic.icon, icon_status: ic.icon_status,
    };
  }

  const unmapped_units = [];
  let unitInput = 0, unitMapped = 0;
  for (const [raw, rec] of [...unitOcc.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    unitInput++;
    const key = canonUnitKey(raw);
    if (key && units[key]) unitMapped++;
    else {
      unmapped_units.push({
        raw_key: raw, sources: [...rec.sources].sort(), occurrences: rec.count,
        english_names: [...rec.names].sort(),
        reasons: [
          `raw key not found in catalog/units.json (${catalogUnits.length} units) after alias/manifest/championKey resolution`,
          'no unique match by English name from tactics/opgg rosters',
        ],
      });
    }
  }

  // 羁绊映射（key 与 英文名两种输入都要覆盖）
  const traitIcons = ensureTraitIcons();
  const traits = {};
  for (const t of catalogTraits) {
    let nameEn = null;
    for (const [en, k] of traitEnglishToKey) if (canonTraitKey(k) === t.key) { nameEn = en; break; }
    const icon = traitIcons.get(t.key) ?? null;
    traits[t.key] = { key: t.key, name_cn: t.name, name_en: nameEn, kind: t.kind, id: t.id, icon, icon_status: icon ? 'local' : 'missing' };
  }
  const unmapped_traits = [];
  let traitInput = 0, traitMapped = 0;
  for (const [sig, rec] of [...traitOcc.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    traitInput++;
    const key = rec.isName ? traitKeyByName(rec.raw) : canonTraitKey(rec.raw);
    if (key && traits[key]) traitMapped++;
    else {
      unmapped_traits.push({
        raw: rec.raw, input_type: rec.isName ? 'english_name' : 'key',
        sources: [...rec.sources].sort(), occurrences: rec.count,
        reasons: ['no catalog trait key after case-insensitive key match / English-name lexicon'],
      });
    }
  }

  // 装备映射
  const items = {};
  for (const e of equipByKey.values()) {
    const ic = iconForItem(e.key, e.equipId);
    const h5e = h5EquipByKey.get(e.key) || h5EquipById.get(e.equipId);
    let nameEn = (h5e?.searchNames?.US || [])[0] || null;
    if (!nameEn) for (const [en, k] of englishToItemKey) if (canonItemKey(k) === e.key) { nameEn = en; break; }
    items[e.key] = {
      key: e.key, equipId: e.equipId, name_cn: e.name, name_en: nameEn,
      type: e.type, emblemTraitKey: e.emblemTraitKey || null, icon: ic.icon, icon_status: ic.icon_status,
      mapping_path: null, bridge_key: null,
      ...(ic.icon_source ? { icon_source: ic.icon_source } : {}),
    };
  }
  const unmapped_items = [];
  let itemInput = 0, itemMapped = 0;
  for (const [raw, rec] of [...itemOcc.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    itemInput++;
    const res = resolveItemWithPath(raw);
    const key = res.key;
    if (key && items[key]) {
      itemMapped++;
      if (!items[key].mapping_path) { items[key].mapping_path = res.path; items[key].bridge_key = res.bridge_key || null; }
    } else {
      unmapped_items.push({
        raw, sources: [...rec.sources].sort(), occurrences: rec.count,
        reasons: [
          'not resolved by catalog key / searchNames.US / CN name / item-key-bridge / unique key-token match',
          'not guessed',
        ],
      });
    }
  }

  // 权威 key 证据（tftlabs raw key）+ 旧英文映射对比
  const rawTlDoc = readJson(path.join(HERE, 'raw', 'tftlabs', 'comps.json'));
  const normTlDoc = exists(path.join(HERE, 'normalized', 'tftlabs.json')) ? readJson(path.join(HERE, 'normalized', 'tftlabs.json')) : [];
  const normTlById = new Map(normTlDoc.map((o) => [String(o.source_comp_id), o]));
  const displayByRawKey = new Map();
  const rawKeySet = new Set();
  for (const c of rawTlDoc) {
    const o = normTlById.get(String(c.slug));
    const board = Array.isArray(c.board) ? c.board : [];
    for (let i = 0; i < board.length; i++) {
      const rawItems = board[i].items || [];
      for (let j = 0; j < rawItems.length; j++) {
        rawKeySet.add(rawItems[j]);
        if (o && o.roster[i] && o.roster[i].items[j]) displayByRawKey.set(rawItems[j], o.roster[i].items[j]);
      }
    }
  }
  const allItemKeysInRaw = new Set((JSON.stringify(rawTlDoc).match(/TFT_Item_[A-Za-z0-9_]+/g) || []));
  for (const k of allItemKeysInRaw) rawKeySet.add(k);

  function oldCanonByName(name) {
    if (name == null) return null;
    if (equipByKey.has(name)) return name;
    if (SPECIAL_ITEMS[name]) return SPECIAL_ITEMS[name].key;
    if (englishToItemKey.has(name)) return oldCanonByName(englishToItemKey.get(name));
    for (const e of equipByKey.values()) if (e.name === name) return e.key;
    return itemKeyByTokenMatch(name);
  }

  const item_evidence = {};
  const item_mapping_changes = [];
  for (const rawKey of [...rawKeySet].sort()) {
    const ev = resolveItemByRawKey(rawKey);
    const display = displayByRawKey.get(rawKey) ?? rawKey;
    const oldKey = oldCanonByName(display);
    const oldEquip = oldKey && items[oldKey] ? items[oldKey].equipId : null;
    const oldName = oldKey && items[oldKey] ? items[oldKey].name_cn : null;
    ev.source_display_name = display;
    ev.old_mapping = { key: oldKey || null, equipId: oldEquip, name_cn: oldName };
    ev.changed = oldEquip !== ev.equipId;
    if (LEGACY_ITEM_NOTES[rawKey]) ev.evidence_note = LEGACY_ITEM_NOTES[rawKey];
    item_evidence[rawKey] = ev;
    if (ev.changed) {
      item_mapping_changes.push({
        raw_key: rawKey, source_display_name: display,
        old: { key: oldKey || null, equipId: oldEquip, name_cn: oldName },
        new: { key: ev.key, equipId: ev.equipId, name_cn: ev.name_cn },
        verdict: ev.verdict,
      });
    }
    if (ev.key && items[ev.key]) {
      items[ev.key].mapping_path = 'tftlabs_raw_key';
      items[ev.key].raw_key = rawKey;
      items[ev.key].bridge_key = rawKey;
    }
  }
  const ambiguous_items = Object.values(item_evidence).filter((e) => e.verdict === 'ambiguous');
  const item_evidence_summary = {
    total_keys: Object.keys(item_evidence).length,
    confirmed: Object.values(item_evidence).filter((e) => e.verdict === 'confirmed').length,
    ambiguous: ambiguous_items.length,
    changed_from_old: item_mapping_changes.length,
  };

  // 英文↔中文别名表（供前端查名）
  const unit_aliases = {};
  for (const [raw, key] of unitAlias) if (units[key]) unit_aliases[raw] = key;
  for (const [en, raw] of englishToUnitRaw) { const k = canonUnitKey(raw); if (k && units[k]) unit_aliases[en] = k; }
  for (const [raw, rec] of unitOcc) { const k = canonUnitKey(raw); if (k && units[k]) unit_aliases[raw] = k; }
  const trait_aliases = {};
  for (const [en, raw] of traitEnglishToKey) { const k = canonTraitKey(raw); if (k && traits[k]) trait_aliases[en] = k; }
  for (const [, rec] of traitOcc) { const k = rec.isName ? traitKeyByName(rec.raw) : canonTraitKey(rec.raw); if (k && traits[k]) trait_aliases[rec.raw] = k; }
  const item_aliases = {};
  for (const [en, raw] of englishToItemKey) { const k = canonItemKey(raw); if (k && items[k]) item_aliases[en] = k; }
  for (const [k, e] of equipByKey) if (items[k]) item_aliases[e.name] = k;
  for (const b of ITEM_BRIDGE.items || []) {
    if (b.s19_key && items[b.s19_key]) {
      if (b.enName) item_aliases[b.enName] = b.s19_key;
      item_aliases[b.key] = b.s19_key;
    }
  }
  for (const [raw] of itemOcc) {
    const k = canonItemKey(raw);
    if (k && items[k]) {
      item_aliases[raw] = k;
      if (!items[k].name_en && /[A-Za-z]/.test(raw)) items[k].name_en = raw;
    }
  }

  // 强化映射：tftlabs raw augment key ↔ h5 hexs19（本地静态文件，不碰 API）
  const rawTl = readJson(path.join(HERE, 'raw', 'tftlabs', 'comps.json'));
  const augNormPath = path.join(HERE, 'normalized', 'augments.json');
  const augNorm = exists(augNormPath) ? readJson(augNormPath) : { items: [] };
  const augByComp = new Map((augNorm.items || []).map((it) => [it.source_comp_id, it.augments || []]));
  const augKeys = new Set(), augHitKeys = new Set();
  let augOcc = 0, augHitOcc = 0;
  const unmatchedAug = new Map();
  for (const c of rawTl) {
    const flat = [];
    for (const g of (Array.isArray(c.augments) ? c.augments : [])) for (const a of g) if (a && a.key) flat.push(a.key);
    const normList = augByComp.get(c.slug) || [];
    for (let i = 0; i < flat.length; i++) {
      augOcc++; augKeys.add(flat[i]);
      const hit = matchAugment(flat[i]);
      if (hit) { augHitOcc++; augHitKeys.add(flat[i]); }
      else {
        const rec = unmatchedAug.get(flat[i]) || { raw_key: flat[i], occurrences: 0, korean_names: new Set() };
        rec.occurrences++;
        const ko = normList[i] && normList[i].name;
        if (ko) rec.korean_names.add(ko);
        unmatchedAug.set(flat[i], rec);
      }
    }
  }
  const unmapped_augments = [...unmatchedAug.values()]
    .sort((a, b) => a.raw_key.localeCompare(b.raw_key))
    .map((x) => ({
      raw_key: x.raw_key, occurrences: x.occurrences, korean_names: [...x.korean_names].sort(),
      reasons: [
        'not in h5 hexs19 after stripping S19_ / .tft_set6* / trailing _digits and normalizing (legacy set6/PBE or renamed key)',
        'no exact hexId or searchNames.US match; not guessed',
      ],
    }));
  const augmentDict = {};
  for (const e of augmentByHexId.values()) augmentDict[e.hexId] = e;

  const mapping = {
    generated_at: null, // build.mjs 统一填
    set: 19,
    counts: {
      units: { input: unitInput, mapped: unitMapped, unmapped: unmapped_units.length },
      traits: { input: traitInput, mapped: traitMapped, unmapped: unmapped_traits.length },
      items: { input: itemInput, mapped: itemMapped, unmapped: unmapped_items.length },
      augments: {
        dictionary: augmentByHexId.size,
        input_occurrences: augOcc, matched_occurrences: augHitOcc, unmatched_occurrences: augOcc - augHitOcc,
        distinct_keys: augKeys.size, matched_keys: augHitKeys.size, unmapped_keys: unmapped_augments.length,
      },
      catalog_units: catalogUnits.length, catalog_traits: catalogTraits.length, catalog_equips: equipByKey.size,
    },
    units, traits, items,
    item_evidence,
    item_mapping_changes,
    ambiguous_items,
    item_evidence_summary,
    augments: augmentDict,
    unit_aliases, trait_aliases, item_aliases,
    unmapped_units, unmapped_traits, unmapped_items, unmapped_augments,
    evidence: {
      special_units: SPECIAL_UNITS,
      special_traits: SPECIAL_TRAITS,
      special_items: SPECIAL_ITEMS,
      icon_note: 'icon 为空表示 www 本地暂无文件；icon_status=needs_merge 表示 icons-overseas 有源文件待 C2 合并到 www/assets/。',
      augment_source: 'collector/raw/datatft/_source/h5-data-cn-19-BDFwoaet.json → hexs19（本地静态文件，非 API）',
      item_source: 'h5 equips19 searchNames.US 优先；未命中走 catalog/item-key-bridge.json（equips16.5 key→equipId）→ S19 中文名/equipId',
      item_bridge: { file: 'collector/catalog/item-key-bridge.json', items: (ITEM_BRIDGE.items || []).length, source: ITEM_BRIDGE.source || null },
    },
  };
  return mapping;
}

// 独立运行
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const m = buildMapping();
  m.generated_at = new Date().toISOString();
  fs.writeFileSync(path.join(HERE, 'mapping.json'), JSON.stringify(m, null, 2), 'utf8');
  console.log('mapping.json', JSON.stringify(m.counts));
}