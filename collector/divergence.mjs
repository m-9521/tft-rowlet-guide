// divergence.mjs — C1：跨服差异榜（契约 §4）
// region 是分组维度，不是闸门项；闸门管 set/patch_family/tier/window/cohort/queue。
// 主口径：同源同口径按 region 拆（首选 opgg 分地区）。B 的 normalized/opgg_regions.json
// 未到位时：pairs 留空，pending 写明；跨源跨口径只做 side_by_side（comparable=false + 原因）。
// 差值只写客观 Δ（avg_place / top4_rate / win_rate）+ 口径 + 样本，禁倾向词。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonUnitKey, canonTraitKey, traitKeyByName } from './mapping.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WWW_DATA = path.resolve(HERE, '..', 'www', 'data');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const r1 = (x) => x == null ? null : Math.round(x * 10) / 10;
const r2 = (x) => x == null ? null : Math.round(x * 100) / 100;
const normName = (s) => s == null ? '' : String(s).toLowerCase().replace(/['’\s.\-]/g, '');

function jaccard(A, B) { if (!A.size || !B.size) return 0; return [...A].filter((x) => B.has(x)).length / new Set([...A, ...B]).size; }

function gateCheck(a, b, cfg) {
  const reasons = [];
  for (const f of cfg.gates.comparable_fields) {
    const av = a[f] ?? null, bv = b[f] ?? null;
    if (av !== bv) reasons.push(`${f} 不可比: ${av ?? 'null'} vs ${bv ?? 'null'}`);
  }
  return reasons;
}

function variantSummary(v) {
  return {
    source: v.source, region: v.region, tier: v.tier, window: v.window,
    cohort: v.cohort, queue: v.queue, patch: v.patch, patch_family: v.patch_family ?? null,
    variant_id: v.variant_id, source_comp_name: v.source_comp_name,
    sample_size: v.sample_size, metrics: v.metrics,
  };
}

function deltaOf(a, b) {
  const d = {};
  for (const k of ['avg_place', 'top4_rate', 'win_rate']) {
    const av = a.metrics?.[k], bv = b.metrics?.[k];
    d[k] = (av == null || bv == null) ? null : r2(bv - av);
  }
  return d;
}

function parseNameCarry(name, roster, mapping) {
  const traitNames = Object.keys(mapping.trait_aliases).filter((en) => /[A-Za-z]/.test(en)).sort((a, b) => b.length - a.length);
  let prefix = null;
  for (const t of traitNames) if (name === t || name.startsWith(t)) { prefix = t; break; }
  const rest = prefix ? name.slice(prefix.length).trim() : name;
  const restN = normName(rest);
  let best = null;
  for (const u of roster || []) {
    const nr = normName(u.name);
    if (!nr) continue;
    const pos = restN.indexOf(nr);
    if (pos >= 0 && (best == null || pos < best.pos || (pos === best.pos && nr.length > best.len))) best = { pos, len: nr.length, key: u.unit_key };
  }
  return { carry: best ? canonUnitKey(best.key) : null, declaredTrait: prefix ? traitKeyByName(prefix) : null };
}

function matchFamily(row, families, mapping) {
  if (row.family_id) {
    const f = families.find((x) => x.family_id === row.family_id);
    if (f) return f;
  }
  const parsed = parseNameCarry(row.source_comp_name || '', row.roster, mapping);
  const carry = parsed.carry;
  if (!carry) return null;
  const sig = new Set((row.traits || []).map((t) => t.key ? canonTraitKey(t.key) : traitKeyByName(t.name)).filter(Boolean));
  const cands = families.filter((f) => f.carry.unit_key === carry);
  let best = null;
  for (const f of cands) {
    let score = 0;
    for (const v of f.variants) {
      const vs = new Set(v.traits.filter((t) => (t.count ?? 0) >= 2).map((t) => t.key));
      score = Math.max(score, jaccard(vs, sig));
    }
    if (parsed.declaredTrait && f.primary_trait.key === parsed.declaredTrait) score = Math.max(score, 0.6);
    if (!best || score > best.score) best = { f, score };
  }
  return best && best.score >= 0.5 ? best.f : null;
}

export function buildDivergence(familiesDoc, cfg, mapping) {
  const families = familiesDoc.families || [];
  const gate_rules = [
    'region 是分组维度，不是闸门项（跨服前提就是 region 不同）',
    `可比性闸门字段: ${cfg.gates.comparable_fields.join(' / ')}`,
    'patch 不同但 patch_family 相同 → 放行但打 patch_mismatch 并写出两边 patch',
    '跨源跨口径（tier/window/cohort/queue 任一不同）→ 只并列，不出 Δ',
    'pairs 以 opgg global 为基准（同源同口径）：Δ = region − global；地区两两之间同样满足闸门，可自行相减',
    '地区闸门：total_boards<20000 或低样本占比>=0.3 → 打 low_sample_region；total_boards<1000 或低样本占比>=0.5 → 整区排除出结论（本快照为 me）',
    '差值只写客观 Δ + 单位 + 口径 + 样本；禁倾向词',
  ];
  const pairs = [];
  const blocked = [];
  const regionsFile = path.join(HERE, 'normalized', 'opgg_regions.json');
  let pending = '';

  // 1) 同源分地区（opgg_regions.json：{regions:[{region,observations:[...]}]}）
  let regionMeta = [];
  let blockedLowSample = 0, blockedAnomalyRegion = 0, unmatchedRegion = 0;
  const lowSampleRegionPairs = [];
  const excludedRegionPairs = [];
  const pairsByRegion = {};
  let regionStats = [];
  if (exists(regionsFile)) {
    const raw = readJson(regionsFile);
    const regionGroups = raw.regions || [];
    const statsByRegion = new Map();
    for (const rg of regionGroups) {
      const obs = rg.observations || [];
      const low = obs.filter((o) => o.sample_size != null && o.sample_size < cfg.gates.low_sample_min_sample).length;
      const comps = obs.length || rg.comp_count || 0;
      const stat = {
        region: rg.region, status: rg.status, comp_count: comps, total_boards: rg.total_boards ?? null,
        low_sample_comps: low, low_sample_ratio: comps ? Math.round((low / comps) * 1000) / 1000 : null,
        low_sample_region: (rg.total_boards != null && rg.total_boards < 20000) || (comps > 0 && low / comps >= 0.3),
        excluded_region: (rg.total_boards != null && rg.total_boards < 1000) || (comps > 0 && low / comps >= 0.5),
      };
      statsByRegion.set(rg.region, stat);
      if (rg.status === 'ok') regionMeta.push({ region: rg.region, comp_count: rg.comp_count, total_boards: rg.total_boards });
    }
    regionStats = [...statsByRegion.values()].sort((a, b) => a.region.localeCompare(b.region));
    const byFam = new Map();
    for (const rg of regionGroups) {
      if (rg.status !== 'ok') continue;
      const stat = statsByRegion.get(rg.region);
      for (const row of rg.observations || []) {
        if (row.metrics?.avg_place == null) continue;
        if (row.sample_size != null && row.sample_size < cfg.gates.low_sample_min_sample) { blockedLowSample++; continue; }
        const m = row.metrics;
        const anomaly = (m.avg_place <= 1.5 && m.top4_rate != null && m.top4_rate >= 95) ||
          (m.win_rate != null && m.win_rate >= 50 && m.avg_place <= 2);
        if (anomaly) { blockedAnomalyRegion++; continue; }
        const fam = matchFamily(row, families, mapping);
        if (!fam) { unmatchedRegion++; continue; }
        if (!byFam.has(fam.family_id)) byFam.set(fam.family_id, new Map());
        const byRegion = byFam.get(fam.family_id);
        const cur = byRegion.get(row.region);
        if (!cur || m.avg_place < cur.metrics.avg_place) byRegion.set(row.region, row);
      }
    }
    // 以 opgg 全球盘（normalized/opgg.json, region=global）为基准：同源同口径，Δ = region − global。
    // 避免 15×15 冗余；两组原始地区之间仍全部满足闸门（见 gate_rules），可自行相减。
    const globalByFam = new Map();
    for (const fam of families) {
      for (const v of fam.variants) {
        if (v.source !== 'opgg' || v.region !== 'global' || v.metrics?.avg_place == null) continue;
        if (v.sample_size != null && v.sample_size < cfg.gates.low_sample_min_sample) continue;
        const cur = globalByFam.get(fam.family_id);
        if (!cur || v.metrics.avg_place < cur.metrics.avg_place) globalByFam.set(fam.family_id, v);
      }
    }
    for (const [fid, byRegion] of byFam) {
      const fam = families.find((f) => f.family_id === fid);
      const g = globalByFam.get(fid);
      if (!g) continue;
      const a = { source: 'opgg', region: 'global', tier: g.tier, window: g.window, cohort: g.cohort, queue: g.queue, patch: g.patch, patch_family: g.patch_family, set: g.set, source_comp_id: g.source_comp_id, source_comp_name: g.source_comp_name, variant_id: g.variant_id, sample_size: g.sample_size, metrics: g.metrics };
      for (const reg of [...byRegion.keys()].sort()) {
        const A = byRegion.get(reg);
        const stat = statsByRegion.get(reg);
        const b = { source: 'opgg', region: A.region, tier: A.tier, window: A.window, cohort: A.cohort, queue: A.queue, patch: A.patch, patch_family: A.patch_family, set: A.set, source_comp_id: A.source_comp_id, source_comp_name: A.source_comp_name, sample_size: A.sample_size, metrics: A.metrics };
        const reasons = gateCheck(a, b, cfg);
        if (reasons.length) { blocked.push({ family_id: fid, display_name: fam.display_name, a, b, reasons }); continue; }
        if (stat && stat.excluded_region) {
          excludedRegionPairs.push({
            family_id: fid, display_name: fam.display_name, a, b,
            region_stat: stat,
            reason: `region ${reg} excluded: total_boards=${stat.total_boards}, low_sample=${stat.low_sample_comps}/${stat.comp_count}`,
          });
          continue;
        }
        const flags = [];
        if (A.patch !== g.patch) flags.push('patch_mismatch');
        if (stat && stat.low_sample_region) flags.push('low_sample_region');
        pairs.push({
          family_id: fid, display_name: fam.display_name, a, b,
          delta: deltaOf(a, b), comparable: true, flags,
        });
        pairsByRegion[reg] = (pairsByRegion[reg] || 0) + 1;
      }
    }
    if (!byFam.size) pending = 'opgg_regions.json 存在但未能归族（需可解析的 source_comp_name/roster）；pairs 留空';
  } else {
    pending = 'opgg_regions 未到位；pairs 留空（主口径 Δ 待 B 补采后重跑，build.mjs 可直接重跑）';
  }

  // 2) 跨源跨口径：只并列，不出 Δ
  const side_by_side = [];
  for (const fam of families) {
    const withMetrics = fam.variants.filter((v) => v.metrics?.avg_place != null && (cfg.gates?.consensus_sources || ['datatft', 'tactics', 'opgg']).includes(v.source));
    if (withMetrics.length < 2) continue;
    const reps = new Map();
    for (const v of withMetrics) {
      const cur = reps.get(v.source);
      if (!cur || v.metrics.avg_place < cur.metrics.avg_place) reps.set(v.source, v);
    }
    const srcs = [...reps.keys()].sort();
    for (let i = 0; i < srcs.length; i++) for (let j = i + 1; j < srcs.length; j++) {
      const A = reps.get(srcs[i]), B = reps.get(srcs[j]);
      const a = variantSummary(A), b = variantSummary(B);
      const reasons = gateCheck({ ...a, set: 19, patch_family: '19.1' }, { ...b, set: 19, patch_family: '19.1' }, cfg);
      if (!reasons.length) continue; // 若意外全可比，则留给主口径逻辑，不在此硬造 Δ
      side_by_side.push({ family_id: fam.family_id, display_name: fam.display_name, a, b, comparable: false, reasons });
    }
  }

  const reasonDist = {};
  for (const s of side_by_side.concat(blocked)) for (const r of s.reasons) {
    const key = r.split(' ')[0];
    reasonDist[key] = (reasonDist[key] || 0) + 1;
  }
  return {
    generated_at: null,
    gate_rules,
    pairs,
    side_by_side,
    excluded_low_sample_regions: excludedRegionPairs,
    pending,
    counts: {
      pairs: pairs.length,
      side_by_side: side_by_side.length,
      excluded_low_sample_regions: excludedRegionPairs.length,
      blocked_pairs: blocked.length,
      blocked_reasons: reasonDist,
      opgg_regions_present: exists(regionsFile),
      regions: regionMeta,
      region_stats: regionStats,
      low_sample_regions: regionStats.filter((r) => r.low_sample_region).map((r) => r.region),
      excluded_regions: regionStats.filter((r) => r.excluded_region).map((r) => r.region),
      region_blocked_low_sample: blockedLowSample,
      region_blocked_anomaly: blockedAnomalyRegion,
      region_unmatched: unmatchedRegion,
      pairs_by_region: pairsByRegion,
      pairs_flagged_low_sample_region: pairs.filter((p) => (p.flags || []).includes('low_sample_region')).length,
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cfg = readJson(path.join(HERE, 'sources.yaml'));
  const fam = readJson(path.join(WWW_DATA, 'families.json'));
  const mapping = readJson(path.join(HERE, 'mapping.json'));
  const out = buildDivergence(fam, cfg, mapping);
  out.generated_at = new Date().toISOString();
  fs.writeFileSync(path.join(WWW_DATA, 'divergence.json'), JSON.stringify(out, null, 2), 'utf8');
  console.log('divergence', JSON.stringify(out.counts));
}