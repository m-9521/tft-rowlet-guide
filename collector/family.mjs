// family.mjs — C1：164 条观测 → 家族(主C+壳) / 变体
//
// 聚类规则（可复算，主会话可独立重算）：
//  A. 主 C 判定（优先级：源声明 > 名称/棋盘证据）
//     - datatft：A 的 families.datatft.json 中 site 卡片 heroId 派生的 carry（源声明）。
//     - tftlabs：raw/tftlabs/comps.json 的 board_json[].carry===true（唯一一个）；
//       若 board_json 是 RSC 引用（"$xx"）或没有 carry，则用 carry_item_options_json[0].championKey（源声明）。
//     - tactics/opgg：源声明阵容名 = 「主羁绊 + 前两位 carry」。剥掉最长的英文羁绊前缀后，
//       按名出现顺序取 roster 英文名命中的第一个单位为主 C（客户端复算源声明公式）。
//     - 以上都拿不到 → UNCLASSIFIED(reason=carry_missing)。
//  B. 同主 C 内聚类（单链传递闭包）：
//     每条观测先定 primary_trait：源声明优先（datatft A 的 primary_trait / tactics+opgg 名公式），
//     tftlabs 无声明则取棋盘主导羁绊（count 最大，平票取声明或列表序）。
//     1) 硬规则（最高优先级）：carry.chessId 相同 且 primary_trait.key 相同 → 同族，
//        不再过任何棋盘相似阈值。棋盘/装备/星级/站位差异全部落为变体。
//     2) 兜底：primary_trait 不同，但棋盘足够相似（显著羁绊 Jaccard>=0.70 且单位 Jaccard>=0.55）
//        → 视为同一壳的不同源表述。Jaccard 只用于第 2 条，绝不否决第 1 条。
//     同 carry 不同 primary_trait 且棋盘不相似 → 保持不同家族（如阿狸·编舞师/爵士乐/K/DA）。
//  C. 家族壳标签：成员里出现次数最多的 primary_trait；平票取棋盘总计数更高者。
//  D. 无 traits 的观测 → UNCLASSIFIED(reason=trait_missing)。
//
// 这些阈值写在 CLUSTER_RULE 常量里，改这里即可复算。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonUnitKey, canonTraitKey, traitKeyByName, buildMapping, matchAugment, resolveItemWithPath, resolveItemByRawKey } from './mapping.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const SOURCE_ORDER = ['datatft', 'tactics', 'opgg', 'tftlabs'];
export const CLUSTER_RULE = {
  traitJaccard: 0.70,
  unitJaccard: 0.55,
  significantTraitMinCount: 2,
};

const normName = (s) => s == null ? '' : String(s).toLowerCase().replace(/['’\s.\-]/g, '');
const jaccard = (A, B) => (A.size === 0 || B.size === 0) ? 0 : [...A].filter((x) => B.has(x)).length / new Set([...A, ...B]).size;

function loadDatatftDraft() {
  const f = readJson(path.join(HERE, 'families.datatft.json'));
  const byComp = new Map();
  for (const fam of f.families || []) {
    for (const v of fam.variants || []) {
      byComp.set(String(v.source_comp_id), {
        carry: fam.carry && fam.carry.key,
        primary_trait: fam.primary_trait && fam.primary_trait.key,
        declared_trait: fam.declared_trait && fam.declared_trait.key,
        source_family_key: fam.source_family_key || '',
      });
    }
  }
  return byComp;
}

const AUG_FILE = path.join(HERE, 'normalized', 'augments.json');
function loadSupplementalAugments() {
  const m = new Map();
  if (!fs.existsSync(AUG_FILE)) return m;
  const doc = readJson(AUG_FILE);
  for (const it of doc.items || []) m.set(`${it.source}|${it.source_comp_id}`, it.augments || []);
  return m;
}

function loadTftlabsRaw() {
  const comps = readJson(path.join(HERE, 'raw', 'tftlabs', 'comps.json'));
  const m = new Map();
  for (const c of comps) {
    let carry = null;
    let carryBasis = null;
    const bj = c.board_json;
    if (bj && !String(bj).startsWith('$')) {
      try {
        const board = JSON.parse(bj);
        const carries = board.filter((b) => b.carry).map((b) => b.championKey);
        if (carries.length === 1) { carry = carries[0]; carryBasis = 'board_carry_flag'; }
      } catch { /* keep null */ }
    }
    if (!carry && c.carry_item_options_json && !String(c.carry_item_options_json).startsWith('$')) {
      try {
        const co = JSON.parse(c.carry_item_options_json);
        if (Array.isArray(co) && co.length) { carry = co[0].championKey; carryBasis = 'carry_item_options'; }
      } catch { /* keep null */ }
    }
    m.set(c.slug, {
      carry, carryBasis, curated_tier: c.tier ?? null,
      augmentKeys: (Array.isArray(c.augments) ? c.augments : []).flat().map((a) => a && a.key).filter(Boolean),
      boardItems: (Array.isArray(c.board) ? c.board : []).map((u) => (u.items || []).slice()),
    });
  }
  return m;
}

// 源声明名解析：最长的英文羁绊前缀 + 名中第一个 roster 单位
function buildNameParser(mapping) {
  const traitNames = Object.entries(mapping.trait_aliases).filter(([en]) => /[A-Za-z]/.test(en)).map(([en]) => en);
  traitNames.sort((a, b) => b.length - a.length);
  return function parseCompName(name, rosterNames) {
    let prefix = null;
    for (const t of traitNames) {
      if (name === t || name.startsWith(t + ' ') || name.startsWith(t)) { prefix = t; break; }
    }
    const rest = prefix ? name.slice(prefix.length).trim() : name;
    const restNorm = normName(rest);
    const found = [];
    for (const rn of rosterNames) {
      const nr = normName(rn);
      if (!nr) continue;
      const pos = restNorm.indexOf(nr);
      if (pos >= 0) found.push({ pos, len: nr.length, name: rn });
    }
    found.sort((a, b) => a.pos - b.pos || b.len - a.len);
    return { declaredTrait: prefix ? traitKeyByName(prefix) : null, carryName: found.length ? found[0].name : null };
  };
}

function variantOf(source, o, mapping, ctx) {
  const roster = (o.roster || []).map((u, uid) => {
    const key = canonUnitKey(u.unit_key);
    const meta = key ? mapping.units[key] : null;
    return {
      chessId: u.chessId ?? meta?.chessId ?? null,
      unit_key: key || u.unit_key || null,
      name: meta?.name_cn ?? u.name ?? null,
      cost: u.cost ?? meta?.cost ?? null,
      star: u.star ?? null,
      items: (u.items || []).slice(),
      items_resolved: (u.items || []).map((raw, idx) => {
        let rawKey = null, res = null, evidencePath = null;
        if (source === 'tftlabs') rawKey = ctx.tftlabsRaw.get(String(o.source_comp_id))?.boardItems?.[uid]?.[idx] ?? null;
        else if (source === 'tactics') rawKey = ctx.tacticsItemMap.get(normName(raw)) ?? null;
        else if (source === 'opgg') rawKey = ctx.opggItemMap.get(normName(raw)) ?? null;
        else if (source === 'datatft') rawKey = ctx.datatftItems.get(String(o.source_comp_id))?.get(u.unit_key)?.[idx] ?? null;
        if (source === 'tftlabs' && rawKey) {
          const ev = resolveItemByRawKey(rawKey);
          if (ev.key) return { raw, raw_key: rawKey, name_cn: ev.name_cn, equipId: ev.equipId, icon: ev.icon, evidence: ev.verdict, evidence_path: 'tftlabs_raw_key' };
        } else if (rawKey && mapping.items[rawKey]) {
          res = { key: rawKey }; evidencePath = 'source_raw_key';
        }
        if (!res) { res = resolveItemWithPath(raw); evidencePath = res.path; }
        const it = res.key ? mapping.items[res.key] : null;
        return {
          raw, raw_key: rawKey || res.key || null, name_cn: it?.name_cn ?? null,
          equipId: it?.equipId ?? null, icon: it?.icon ?? null,
          evidence: it ? 'confirmed' : 'ambiguous', evidence_path: evidencePath,
        };
      }),
    };
  });
  const traits = (o.traits || []).map((t) => {
    const key = t.key ? canonTraitKey(t.key) : traitKeyByName(t.name);
    const meta = key ? mapping.traits[key] : null;
    return { key: key || t.key || null, name: meta?.name_cn ?? t.name ?? null, name_en: meta?.name_en ?? (t.key ? t.name : null), count: t.count ?? null };
  }).filter((t) => t.key);
  return {
    variant_id: null,
    source,
    source_comp_id: String(o.source_comp_id),
    source_comp_name: o.source_comp_name,
    set: o.set ?? null,
    patch: o.patch ?? null,
    patch_family: o.patch_family ?? null,
    region: o.region ?? null,
    tier: o.tier ?? null,
    window: o.window ?? null,
    cohort: o.cohort ?? null,
    queue: o.queue ?? null,
    sample_size: o.sample_size ?? null,
    metrics: {
      avg_place: o.metrics?.avg_place ?? null,
      top4_rate: o.metrics?.top4_rate ?? null,
      win_rate: o.metrics?.win_rate ?? null,
      pick_rate: o.metrics?.pick_rate ?? null,
    },
    pick_rate_basis: o.pick_rate_basis ?? ctx.pickRateBasis[source] ?? null,
    roster,
    traits,
    curated_tier: source === 'tftlabs' ? ctx.tftlabsRaw.get(String(o.source_comp_id))?.curated_tier ?? null : null,
    augments: (() => {
      if (source !== 'tftlabs') return (o.augments || []).slice();
      const list = ctx.augmentByComp.get(`${source}|${String(o.source_comp_id)}`) || o.augments || [];
      const rawKeys = ctx.tftlabsRaw.get(String(o.source_comp_id))?.augmentKeys || [];
      return list.map((a, i) => {
        const rawKey = rawKeys[i] || (a.name && /^S19_/i.test(a.name) ? a.name : null);
        const hex = rawKey ? matchAugment(rawKey) : null;
        let stage = a.stage ?? null;
        let stageSource = stage != null ? 'source' : 'none';
        if (hex && stage == null && Array.isArray(hex.round) && hex.round.length === 1) { stage = hex.round[0]; stageSource = 'hexs19_round'; }
        return {
          name: a.name ?? null,
          name_ko: a.name ?? null,
          name_cn: hex ? hex.name_cn : null,
          key: hex ? hex.hexId : (rawKey || null),
          class: a.class ?? null,
          stage,
          stage_source: stageSource,
          basis: stageSource === 'hexs19_round' ? `${a.basis || 'curated'}+hexs19_round` : (a.basis ?? null),
        };
      });
    })(),
    source_url: o.source_url ?? null,
    flags: (o.flags || []).slice(),
    snapshot_at: o.snapshot_at ?? null,
  };
}

function buildNameCn(source, o, carry, primaryTrait, mapping) {
  if (source === 'datatft') return { name_cn: o.source_comp_name ?? null, partial: false };
  const traitCn = primaryTrait ? mapping.traits[primaryTrait]?.name_cn ?? null : null;
  const carryCn = carry ? mapping.units[carry]?.name_cn ?? null : null;
  if (source === 'tftlabs') {
    if (traitCn && carryCn) return { name_cn: `${traitCn} ${carryCn}`, partial: false };
    if (traitCn) return { name_cn: `${traitCn} 阵容（部分未映射）`, partial: true };
    return { name_cn: null, partial: true };
  }
  // tactics/opgg：源名 = 主羁绊 + 前两位 carry；逐段替换为中文
  const name = o.source_comp_name || '';
  const aliases = Object.keys(mapping.trait_aliases).filter((en) => /[A-Za-z]/.test(en)).sort((a, b) => b.length - a.length);
  let prefix = null;
  for (const t of aliases) if (name === t || name.startsWith(t)) { prefix = t; break; }
  const traitKey = prefix ? traitKeyByName(prefix) : primaryTrait;
  const cnTrait = traitKey ? mapping.traits[traitKey]?.name_cn ?? null : traitCn;
  let rest = prefix ? name.slice(prefix.length).trim() : name;
  const reps = [];
  for (const u of o.roster || []) {
    if (!u.name || !/[A-Za-z]/.test(u.name)) continue;
    const cn = mapping.units[canonUnitKey(u.unit_key)]?.name_cn;
    if (!cn) continue;
    const pos = rest.indexOf(u.name);
    if (pos >= 0) reps.push({ pos, len: u.name.length, cn });
  }
  reps.sort((a, b) => b.pos - a.pos);
  let localized = rest;
  for (const r of reps) localized = localized.slice(0, r.pos) + r.cn + localized.slice(r.pos + r.len);
  let partial = /[A-Za-z]/.test(localized);
  if (cnTrait && localized.trim()) return { name_cn: `${cnTrait} ${localized}`, partial };
  if (cnTrait && carryCn) return { name_cn: `${cnTrait} ${carryCn}`, partial: false };
  return { name_cn: null, partial: true };
}

function generateTeamCode(roster, mapping, chessIdToTft) {
  const ids = [];
  let unmapped = false, missingTft = false;
  for (const u of roster) {
    const meta = u.unit_key ? mapping.units[u.unit_key] : null;
    const cid = u.chessId ?? meta?.chessId ?? null;
    if (cid == null) { unmapped = true; continue; }
    if (!ids.includes(cid)) ids.push(cid);
  }
  if (unmapped) return { code: null, uniqueCount: ids.length, note: 'roster 有未映射单位' };
  if (ids.length > 10) return { code: null, uniqueCount: ids.length, note: `唯一棋子 ${ids.length} > 10` };
  const parts = [];
  for (const cid of ids) {
    const t = chessIdToTft.get(cid);
    if (!t) { missingTft = true; break; }
    parts.push(String(t).padStart(3, '0'));
  }
  if (missingTft) return { code: null, uniqueCount: ids.length, note: '有棋子缺 tftCode' };
  const code = '02' + parts.join('').padEnd(30, '0') + 'TFTSet19';
  if (code.length !== 40) return { code: null, uniqueCount: ids.length, note: `code 长度 ${code.length} ≠ 40` };
  return { code, uniqueCount: ids.length, note: null };
}

function loadDatatftCodes() {
  const m = new Map();
  const normPath = path.join(HERE, 'normalized', 'datatft.json');
  if (!fs.existsSync(normPath)) return m;
  const rows = readJson(normPath);
  if (!rows.length) return m;
  const patch = rows[0].patch || '19.1c', tier = rows[0].tier || 'emerald', win = rows[0].window || '5d';
  const p = path.join(HERE, 'raw', 'datatft', String(patch), String(tier), String(win), 'list.json');
  if (!fs.existsSync(p)) return m;
  const doc = readJson(p);
  for (const c of doc?.data?.list || []) if (c.tftCode) m.set(String(c.id), c.tftCode);
  return m;
}

function loadDatatftRawItems() {
  const out = new Map();
  const normPath = path.join(HERE, 'normalized', 'datatft.json');
  if (!fs.existsSync(normPath)) return out;
  const rows = readJson(normPath);
  if (!rows.length) return out;
  const patch = rows[0].patch || '19.1c', tier = rows[0].tier || 'emerald', win = rows[0].window || '5d';
  const p = path.join(HERE, 'raw', 'datatft', String(patch), String(tier), String(win), 'list.json');
  if (!fs.existsSync(p)) return out;
  for (const c of readJson(p)?.data?.list || []) {
    const byUnit = new Map();
    for (const h of c.heros || []) if (h.key) byUnit.set(h.key, (h.tftEquips || []).slice());
    out.set(String(c.id), byUnit);
  }
  return out;
}

function loadTacticsItemMap() {
  const m = new Map();
  const p = path.join(HERE, 'raw', 'tactics', 's19_data.js');
  if (!fs.existsSync(p)) return m;
  try {
    const txt = fs.readFileSync(p, 'utf8');
    const data = JSON.parse(txt.match(/JSON\.parse\(`([\s\S]*)`\)/)[1]);
    const byName = new Map();
    for (const [k, v] of Object.entries(data.items || {})) {
      const n = normName(v.name);
      if (!byName.has(n)) byName.set(n, new Set());
      byName.get(n).add(k);
    }
    for (const [n, keys] of byName) if (keys.size === 1) m.set(n, [...keys][0]);
  } catch { /* skip */ }
  return m;
}

function loadOpggItemMap() {
  const m = new Map();
  const p = path.join(HERE, 'raw', 'opgg', 'meta-trends-comps.html');
  if (!fs.existsSync(p)) return m;
  try {
    const html = fs.readFileSync(p, 'utf8');
    const unesc = (s) => s.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&quot;/g, '"');
    const byName = new Map();
    for (const mm of html.matchAll(/meta-trends\/item\/(DA_[A-Za-z0-9_]+)\?[^"]*"><span[^>]*aria-label="([^"]+)"/g)) {
      const n = normName(unesc(mm[2]));
      if (!byName.has(n)) byName.set(n, new Set());
      byName.get(n).add(mm[1]);
    }
    for (const [n, keys] of byName) if (keys.size === 1) m.set(n, [...keys][0]);
  } catch { /* skip */ }
  return m;
}

export function cluster(mapping, opts = {}) {
  const pickRateBasis = opts.pickRateBasis || {};
  const dtDraft = loadDatatftDraft();
  const tftlabsRaw = loadTftlabsRaw();
  const augmentByComp = loadSupplementalAugments();
  const parseName = buildNameParser(mapping);
  const datatftCodes = loadDatatftCodes();
  const datatftItems = loadDatatftRawItems();
  const tacticsItemMap = loadTacticsItemMap();
  const opggItemMap = loadOpggItemMap();
  const chessIdToTft = new Map();
  for (const u of Object.values(mapping.units)) if (u.chessId != null && u.tftCode) chessIdToTft.set(u.chessId, String(u.tftCode));
  const ctx = { pickRateBasis, tftlabsRaw, augmentByComp, datatftCodes, datatftItems, tacticsItemMap, opggItemMap, chessIdToTft };
  const observations = [];
  const perSource = {};
  for (const f of ['datatft.json', 'tactics.json', 'opgg.json', 'tftlabs.json']) {
    const source = f.replace('.json', '');
    let rows = readJson(path.join(HERE, 'normalized', f));
    // 家族树只吃 opgg global 36 条；分区 528 条只进差异榜
    if (source === 'opgg') rows = rows.filter((o) => o.region === 'global');
    perSource[source] = rows.length;
    for (const o of rows) observations.push({ source, o });
  }
  let regionalExcluded = 0;
  const regionsPath = path.join(HERE, 'normalized', 'opgg_regions.json');
  if (fs.existsSync(regionsPath)) {
    const rdoc = readJson(regionsPath);
    regionalExcluded = (rdoc.regions || []).reduce((s, r) => s + (r.observations || []).length, 0);
  }

  const records = [];
  const unclassified = [];
  const teamCodeCheck = { datatft_total: 0, source_present: 0, generated_available: 0, generated_equal: 0, generated_mismatch: 0, mismatch_ids: [] };
  for (const { source, o } of observations) {
    const variant = variantOf(source, o, mapping, ctx);
    let carry = null, declaredTrait = null, carryBasis = null;
    if (source === 'datatft') {
      const d = dtDraft.get(String(o.source_comp_id));
      if (d) { carry = canonUnitKey(d.carry); declaredTrait = canonTraitKey(d.primary_trait); carryBasis = 'datatft_family_draft'; }
    } else if (source === 'tftlabs') {
      const t = tftlabsRaw.get(String(o.source_comp_id));
      if (t && t.carry) { carry = canonUnitKey(t.carry); carryBasis = t.carryBasis; }
    } else {
      const rosterNames = (o.roster || []).map((u) => u.name).filter(Boolean);
      const parsed = parseName(o.source_comp_name, rosterNames);
      declaredTrait = parsed.declaredTrait;
      if (parsed.carryName) {
        const raw = (o.roster || []).find((u) => u.name === parsed.carryName)?.unit_key;
        carry = canonUnitKey(raw);
        carryBasis = 'source_name_formula';
      }
    }
    const traitsCanon = variant.traits;
    const dominant = (() => {
      if (!traitsCanon.length) return null;
      const mx = Math.max(...traitsCanon.map((t) => t.count ?? 0));
      const ties = traitsCanon.filter((t) => (t.count ?? 0) === mx).map((t) => t.key);
      if (declaredTrait && ties.includes(declaredTrait)) return declaredTrait;
      return ties[0];
    })();
    // 每条观测的“主羁绊”：源声明优先；无声明（tftlabs）用棋盘主导羁绊
    const primaryTrait = declaredTrait || dominant;
    const nameInfo = buildNameCn(source, o, carry, primaryTrait, mapping);
    variant.name_cn = nameInfo.name_cn;
    variant.name_cn_partial = nameInfo.partial;
    const tc = generateTeamCode(variant.roster, mapping, ctx.chessIdToTft);
    if (source === 'datatft') {
      teamCodeCheck.datatft_total++;
      const srcCode = ctx.datatftCodes.get(String(o.source_comp_id)) || null;
      if (srcCode) teamCodeCheck.source_present++;
      if (tc.code) {
        teamCodeCheck.generated_available++;
        if (srcCode) {
          if (srcCode === tc.code) teamCodeCheck.generated_equal++;
          else { teamCodeCheck.generated_mismatch++; teamCodeCheck.mismatch_ids.push(String(o.source_comp_id)); }
        }
      }
      variant.team_code = srcCode || tc.code;
      variant.team_code_basis = srcCode ? 'source' : (tc.code ? 'generated' : 'unavailable');
      variant.team_code_note = variant.team_code ? null : tc.note;
    } else {
      variant.team_code = tc.code;
      variant.team_code_basis = tc.code ? 'generated' : 'unavailable';
      variant.team_code_note = tc.note;
    }
    const sig = new Set(traitsCanon.filter((t) => (t.count ?? 0) >= CLUSTER_RULE.significantTraitMinCount).map((t) => t.key));
    const units = new Set(variant.roster.map((u) => u.unit_key).filter(Boolean));
    if (!carry) { unclassified.push({ ...variant, family_id: 'UNCLASSIFIED', reason: 'carry_missing' }); continue; }
    if (!traitsCanon.length) { unclassified.push({ ...variant, family_id: 'UNCLASSIFIED', reason: 'trait_missing' }); continue; }
    records.push({ variant, carry, declaredTrait, dominant, primaryTrait, sig, units, carryBasis });
  }

  // 同主 C 内聚类：
  //  1) 硬规则（最高优先级）：carry 相同且 primaryTrait 相同 → 直接同族，不再过任何棋盘阈值。
  //  2) 兜底：仅当任一侧 primaryTrait 缺失时，才用棋盘 Jaccard 判断是否同一壳。
  //     本轮所有观测都能确定 primaryTrait，因此兜底不触发；Jaccard 绝不否决第 1 条。
  const canMerge = (a, b) => {
    if (a.primaryTrait && b.primaryTrait) return a.primaryTrait === b.primaryTrait;
    const tJ = jaccard(a.sig, b.sig), uJ = jaccard(a.units, b.units);
    return tJ >= CLUSTER_RULE.traitJaccard && uJ >= CLUSTER_RULE.unitJaccard;
  };
  const byCarry = new Map();
  for (const r of records) {
    if (!byCarry.has(r.carry)) byCarry.set(r.carry, []);
    byCarry.get(r.carry).push(r);
  }
  const clusters = [];
  for (const [carry, rs] of byCarry) {
    const parent = rs.map((_, i) => i);
    const find = (x) => { while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; } return x; };
    for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) {
      if (canMerge(rs[i], rs[j])) { const a = find(i), b = find(j); if (a !== b) parent[b] = a; }
    }
    const comp = new Map();
    for (let i = 0; i < rs.length; i++) {
      const root = find(i);
      if (!comp.has(root)) comp.set(root, []);
      comp.get(root).push(rs[i]);
    }
    for (const members of comp.values()) clusters.push({ carry, members });
  }

  // 家族壳标签 + 排序
  function shellTrait(members) {
    const primaryCount = new Map();
    const totalCount = new Map();
    const dominantCount = new Map();
    for (const m of members) {
      if (m.primaryTrait) primaryCount.set(m.primaryTrait, (primaryCount.get(m.primaryTrait) || 0) + 1);
      if (m.dominant) dominantCount.set(m.dominant, (dominantCount.get(m.dominant) || 0) + 1);
      for (const t of m.variant.traits) totalCount.set(t.key, (totalCount.get(t.key) || 0) + (t.count || 0));
    }
    const pick = (m) => {
      if (!m.size) return null;
      return [...m.entries()].sort((a, b) => b[1] - a[1] || (totalCount.get(b[0]) || 0) - (totalCount.get(a[0]) || 0) || a[0].localeCompare(b[0]))[0][0];
    };
    return pick(primaryCount) || pick(dominantCount) || null;
  }

  clusters.sort((a, b) => a.carry.localeCompare(b.carry) || (shellTrait(a.members) || '').localeCompare(shellTrait(b.members) || ''));
  const families = clusters.map((cl, idx) => {
    const family_id = `F${String(idx + 1).padStart(3, '0')}`;
    const meta = mapping.units[cl.carry] || {};
    const shellKey = shellTrait(cl.members);
    const shell = shellKey ? (mapping.traits[shellKey] || {}) : {};
    const variants = cl.members.map((m) => m.variant).sort((x, y) =>
      SOURCE_ORDER.indexOf(x.source) - SOURCE_ORDER.indexOf(y.source) ||
      (y.sample_size ?? -1) - (x.sample_size ?? -1) ||
      String(x.source_comp_id).localeCompare(String(y.source_comp_id))
    );
    variants.forEach((v, i) => { v.variant_id = `${family_id}-V${String(i + 1).padStart(2, '0')}`; });
    const sources = [...new Set(variants.map((v) => v.source))].sort((a, b) => SOURCE_ORDER.indexOf(a) - SOURCE_ORDER.indexOf(b));
    const dtMember = cl.members.find((m) => m.variant.source === 'datatft');
    const dtKey = dtMember ? dtDraft.get(dtMember.variant.source_comp_id)?.source_family_key || '' : '';
    return {
      family_id,
      display_name: `${meta.name_cn || meta.name_en || cl.carry} · ${shell.name_cn || shellKey}`,
      carry: { unit_key: cl.carry, chessId: meta.chessId ?? null, name: meta.name_cn ?? null, cost: meta.cost ?? null },
      primary_trait: { key: shellKey, name: shell.name_cn ?? null, name_en: shell.name_en ?? null },
      source_family_key: dtKey,
      sources,
      variant_count: variants.length,
      variants,
    };
  });

  const uVariants = unclassified.map((v, i) => ({ ...v, variant_id: `U${String(i + 1).padStart(3, '0')}` }));
  const variantsTotal = families.reduce((s, f) => s + f.variant_count, 0);
  const nameCounts = new Map();
  for (const f of families) nameCounts.set(f.display_name, (nameCounts.get(f.display_name) || 0) + 1);
  const duplicateNames = [...nameCounts.entries()].filter(([, c]) => c > 1).map(([n, c]) => ({ display_name: n, families: c }));
  return {
    generated_at: null,
    counts: {
      observations: observations.length,
      families: families.length,
      variants: variantsTotal,
      unclassified: uVariants.length,
      distinct_carry: byCarry.size,
      multi_variant_families: families.filter((f) => f.variant_count >= 2).length,
      display_name_duplicates: duplicateNames.length,
      duplicate_display_names: duplicateNames,
    },
    clustering_rule: `hard merge (highest priority): same canonical carry.chessId AND same primary_trait.key → same family, NO similarity threshold; primary_trait = source-declared trait (datatft A primary / tactics+opgg name formula) or board-dominant trait (tftlabs). fallback only for different primary traits: board similarity traitJaccard>=${CLUSTER_RULE.traitJaccard} && unitJaccard>=${CLUSTER_RULE.unitJaccard} → treat as same shell under different source naming. Same carry with different primary traits and low board similarity stay separate families. significant traits = count>=${CLUSTER_RULE.significantTraitMinCount}; family shell = modal primary trait (tie: higher total board count).`,
    input_scope: {
      per_source: perSource,
      total: observations.length,
      regional_observations_excluded: regionalExcluded,
      note: '家族→变体树只吃 164 条主口径（opgg 仅 global 36）；opgg_regions 的分区观测只进 divergence，不参与聚类。',
    },
    team_code_check: teamCodeCheck,
    families,
    unclassified: uVariants,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const mapping = buildMapping();
  const out = cluster(mapping, { pickRateBasis: { datatft: 'unknown_pending_A', tactics: 'board_share_pct', opgg: 'board_share_pct', tftlabs: null } });
  out.generated_at = new Date().toISOString();
  fs.writeFileSync(path.join(HERE, 'families.out.json'), JSON.stringify(out, null, 2), 'utf8');
  console.log('families', JSON.stringify(out.counts));
}