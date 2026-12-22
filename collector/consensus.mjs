// consensus.mjs — 多源共识榜（datatft/tactics/opgg/metatft；策展源无 metrics 不参与）
// 算法（契约 §3 + 贝叶斯收缩）：
//  1) 源内经验贝叶斯均名收缩：n = sample_size（优先）或 pick_rate_basis 的 comp_games（DataTFT），
//     否则用保守等效样本量；mu0 = 4.50（可配置），m = 该源合格变体中位样本量的 30% 并限制在 [300,1200]；
//     adj_avg_place = (n*avg_place + m*mu0) / (n+m)。原始 avg_place 保留不动。
//  2) 家族同源代表取 adj_avg_place 最低的合格变体；源内百分位按 adj_avg_place 升序 midrank（0–100）。
//  3) 跨源加权中位数 → raw_score；再按有效平台数向中性 50 收缩：
//     consensus_score = 50 + (raw_score - 50) * confidence(n_sources)。
//  4) 分歧度 divergence = max(percentile) − min(percentile)，并给出来源。
//  5) 小样本闸门：sample_size<50 → low_sample；sample 为 null 时按 sources.yaml 的代理阈值
//     （datatft 语义未定案 → sample_unverified，不臆造排除也不臆造通过）。
//  6) 异常值按 sources.yaml 的逐源规则 → anomaly，不参与排名。
//  7) 单源 → single_source；各参与源 patch 小版本不同（如 19.1c 与 19.2）允许并存，patch_mismatch 仅客观提示（写各源 patch），不扣分、不剔除。
//  8) 特殊条件阵容（is_situational）继续进主榜，不隐藏；仅在排名行输出 is_situational / situational_reason 供前端标注。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WWW_DATA = path.resolve(HERE, '..', 'www', 'data');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const r1 = (x) => x == null ? null : Math.round(x * 10) / 10;
const r4 = (x) => x == null ? null : Math.round(x * 10000) / 10000;
const round2 = (x) => x == null ? null : Math.round(x * 100) / 100;

function effectiveSample(v, cfg) {
  if (typeof v.sample_size === 'number' && Number.isFinite(v.sample_size) && v.sample_size >= 0) {
    return { n: v.sample_size, basis: 'sample_size' };
  }
  const m = /comp_games[^0-9]*(\d+)/i.exec(v.pick_rate_basis || '');
  if (m) return { n: Number(m[1]), basis: 'pick_rate_basis.comp_games' };
  const fallback = Number(cfg.scoring?.eb_shrinkage?.missing_n_default ?? 50);
  return { n: Number.isFinite(fallback) ? fallback : 50, basis: 'missing_n_default' };
}

function classify(source, v, cfg) {
  const flags = [];
  const srcFlags = v.flags || [];
  const specialFlags = [];
  const situational = v.is_situational === true || v.hero_augment === true ||
    srcFlags.includes('situational') || srcFlags.includes('hero_augment') ||
    srcFlags.includes('required_emblem') || srcFlags.includes('hidden_empty');
  if (situational) specialFlags.push('situational');
  const lowPickMax = cfg.gates.low_pick_max_pick_rate;
  const pickRate = v.metrics?.pick_rate;
  if (lowPickMax != null && pickRate != null && pickRate < lowPickMax) specialFlags.push('low_pick');
  let excluded = null;
  if (srcFlags.includes('low_sample')) { excluded = 'low_sample'; flags.push('low_sample'); }
  else if (srcFlags.includes('anomaly')) { excluded = 'anomaly'; flags.push('anomaly'); }
  if (!excluded) {
    const sample = v.sample_size;
    if (sample != null && sample < cfg.gates.low_sample_min_sample) {
      excluded = 'low_sample'; flags.push('low_sample');
    } else if (sample == null) {
      // datatft：A 的 pick_rate_basis 携带 comp_games(extra.base.count)，仅用于小样本闸门
      const proxyN = /comp_games[^=]*=(\d+)/.exec(v.pick_rate_basis || '');
      const proxy = cfg.gates.pick_rate_proxy_threshold?.[source];
      const pick = v.metrics?.pick_rate;
      if (proxyN) {
        if (Number(proxyN[1]) < cfg.gates.low_sample_min_sample) { excluded = 'low_sample'; flags.push('low_sample'); }
      } else if (proxy != null && pick != null && pick < proxy) {
        excluded = 'low_sample'; flags.push('low_sample');
      } else {
        flags.push('sample_unverified');
      }
    }
  }
  if (!excluded) {
    const m = v.metrics || {};
    let anomaly = false;
    if (source === 'datatft') {
      const pick = m.pick_rate;
      anomaly = (pick != null && pick < 0.02 && ((m.top4_rate != null && m.top4_rate >= 90) || (m.avg_place != null && m.avg_place <= 2)))
        || (m.win_rate != null && m.win_rate >= 40 && pick != null && pick < 0.1);
    } else {
      anomaly = (m.avg_place != null && m.avg_place <= 1.5 && m.top4_rate != null && m.top4_rate >= 95)
        || (m.win_rate != null && m.win_rate >= 50 && m.avg_place != null && m.avg_place <= 2);
    }
    if (anomaly) { excluded = 'anomaly'; flags.push('anomaly'); }
  }
  for (const f of specialFlags) if (!flags.includes(f)) flags.push(f);
  return { excluded, flags, specialFlags };
}

const adjOf = (v) => (v.adj_avg_place != null ? v.adj_avg_place : v.metrics.avg_place);

function percentileMap(rows) {
  // rows: [{variant, source}] with adj_avg_place; midrank percentile (higher = better)
  const sorted = rows.slice().sort((a, b) => adjOf(a.variant) - adjOf(b.variant) || a.variant.variant_id.localeCompare(b.variant.variant_id));
  const n = sorted.length;
  const out = new Map();
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && adjOf(sorted[j + 1].variant) === adjOf(sorted[i].variant)) j++;
    const midrank = (i + j) / 2 + 1; // 1-based
    const pct = n === 1 ? 50 : Math.round((1 - (midrank - 1) / (n - 1)) * 1000) / 10;
    for (let k = i; k <= j; k++) out.set(sorted[k].variant.variant_id, pct);
    i = j + 1;
  }
  return out;
}

function weightedMedian(pairs) {
  const total = pairs.reduce((s, p) => s + p.weight, 0);
  if (!total) return null;
  const sorted = pairs.slice().sort((a, b) => a.value - b.value);
  let acc = 0;
  for (const p of sorted) { acc += p.weight; if (acc >= total / 2) return p.value; }
  return sorted[sorted.length - 1].value;
}

function median(arr) {
  const a = arr.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const mid = Math.floor(a.length / 2);
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

function getConfidence(confMap, n) {
  if (confMap && typeof confMap === 'object') {
    if (confMap[n] != null) return Number(confMap[n]);
    if (confMap[String(n)] != null) return Number(confMap[String(n)]);
    if (n > 4 && confMap['4'] != null) return Number(confMap['4']);
  }
  const dflt = { 1: 0.78, 2: 0.90, 3: 0.96, 4: 1.00 };
  return dflt[n] ?? (n > 4 ? 1 : dflt[1]);
}

export function buildConsensus(familiesDoc, cfg) {
  const families = familiesDoc.families || [];
  const sources = cfg.gates.consensus_sources;
  const scoringCfg = cfg.scoring || {};
  const ebCfg = scoringCfg.eb_shrinkage || {};
  const confMap = scoringCfg.confidence_by_n_sources || { 1: 0.78, 2: 0.90, 3: 0.96, 4: 1.00 };
  const bySourceRows = new Map(sources.map((s) => [s, []]));
  const excludedLow = [];
  const excludedAnom = [];
  const variantInfo = new Map();

  for (const fam of families) {
    for (const v of fam.variants) {
      if (!bySourceRows.has(v.source)) continue;
      if (v.metrics?.avg_place == null) continue;
      const cls = classify(v.source, v, cfg);
      variantInfo.set(v.variant_id, { ...cls, fam, v });
      const entry = {
        family_id: fam.family_id, display_name: fam.display_name, source: v.source,
        variant_id: v.variant_id, source_comp_name: v.source_comp_name,
        sample_size: v.sample_size, pick_rate: v.metrics?.pick_rate ?? null,
        avg_place: v.metrics?.avg_place ?? null, reason: cls.excluded,
      };
      if (cls.excluded === 'low_sample') { excludedLow.push(entry); continue; }
      if (cls.excluded === 'anomaly') { excludedAnom.push(entry); continue; }
      bySourceRows.get(v.source).push({ variant: v, fam });
    }
  }

  // ---------- 第一层：源内经验贝叶斯均名收缩 ----------
  const sourceShrinkage = {};
  for (const s of sources) {
    const elig = bySourceRows.get(s).map((r) => r.variant);
    const eff = elig.map((v) => effectiveSample(v, cfg));
    const ns = eff.map((x) => x.n);
    const medN = median(ns);
    const mMode = ebCfg.m_mode || 'median_sample_ratio';
    let m;
    if (mMode === 'fixed') {
      m = Number(ebCfg.m_fixed ?? ebCfg.m ?? 500);
    } else {
      const raw = medN != null ? medN * Number(ebCfg.m_median_ratio ?? 0.3) : Number(ebCfg.m_fixed ?? ebCfg.m ?? 500);
      m = Math.min(Number(ebCfg.m_max ?? 1200), Math.max(Number(ebCfg.m_min ?? 300), raw));
    }
    if (!Number.isFinite(m)) m = 500;
    let mu0;
    if (ebCfg.mu0_mode === 'weighted_mean') {
      let sw = 0, sv = 0;
      for (let i = 0; i < elig.length; i++) {
        const n = eff[i].n;
        if (n > 0) { sw += n; sv += n * elig[i].metrics.avg_place; }
      }
      mu0 = sw > 0 ? sv / sw : Number(ebCfg.mu0 ?? 4.5);
    } else {
      const srcMu = ebCfg.mu0_by_source && ebCfg.mu0_by_source[s] != null ? Number(ebCfg.mu0_by_source[s]) : null;
      mu0 = Number.isFinite(srcMu) ? srcMu : Number(ebCfg.mu0 ?? 4.5);
    }
    if (!Number.isFinite(mu0)) mu0 = 4.5;

    // annotate every variant of this scoring source (including excluded) for audit
    let missingN = 0;
    for (const fam of families) {
      for (const v of fam.variants) {
        if (v.source !== s || v.metrics?.avg_place == null) continue;
        const es = effectiveSample(v, cfg);
        if (es.basis === 'missing_n_default') missingN++;
        const raw = v.metrics.avg_place;
        const adj = (es.n * raw + m * mu0) / (es.n + m);
        v.effective_n = es.n;
        v.effective_n_basis = es.basis;
        v.adj_avg_place = r4(adj);
        v._adj_unrounded = adj;
      }
    }
    sourceShrinkage[s] = {
      mu0: r4(mu0), m: Math.round(m * 100) / 100, median_sample: medN == null ? null : Math.round(medN * 100) / 100,
      n_eligible: elig.length, n_missing_effective_n: missingN,
      m_mode: mMode, mu0_mode: ebCfg.mu0_mode || 'fixed',
    };
  }
  // Use unrounded adj for sorting/percentiles to avoid rounding ties
  const adjUnrounded = (v) => (v._adj_unrounded != null ? v._adj_unrounded : adjOf(v));
  for (const arr of bySourceRows.values()) {
    for (const r of arr) if (r.variant._adj_unrounded == null) r.variant._adj_unrounded = adjOf(r.variant);
  }

  const pctBySource = new Map();
  for (const s of sources) {
    const rows = bySourceRows.get(s);
    rows.sort((a, b) => adjUnrounded(a.variant) - adjUnrounded(b.variant) || a.variant.variant_id.localeCompare(b.variant.variant_id));
    // inline percentile over unrounded adj
    const sorted = rows;
    const n = sorted.length;
    const out = new Map();
    let i = 0;
    while (i < n) {
      let j = i;
      while (j + 1 < n && adjUnrounded(sorted[j + 1].variant) === adjUnrounded(sorted[i].variant)) j++;
      const midrank = (i + j) / 2 + 1;
      const pct = n === 1 ? 50 : Math.round((1 - (midrank - 1) / (n - 1)) * 1000) / 10;
      for (let k = i; k <= j; k++) out.set(sorted[k].variant.variant_id, pct);
      i = j + 1;
    }
    pctBySource.set(s, out);
  }

  // ---------- 第二层：跨源加权中位数 + 平台覆盖置信收缩 ----------
  const ranking = [];
  for (const fam of families) {
    const contrib = [];
    for (const v of fam.variants) {
      const info = variantInfo.get(v.variant_id);
      if (!info || info.excluded) continue;
      const pct = pctBySource.get(v.source)?.get(v.variant_id);
      if (pct == null) continue;
      contrib.push({ v, pct, weight: cfg.weights[v.source]?.weight ?? 0, patch: v.patch, flags: info.flags || [] });
    }
    if (!contrib.length) continue;
    // 每源取 adj_avg_place 最低（同值依次比原始 avg_place、variant_id）
    const bestPerSource = new Map();
    for (const c of contrib) {
      const cur = bestPerSource.get(c.v.source);
      const ca = adjUnrounded(c.v), ua = cur ? adjUnrounded(cur.v) : Infinity;
      if (!cur || ca < ua ||
        (ca === ua && (c.v.metrics.avg_place < cur.v.metrics.avg_place ||
          (c.v.metrics.avg_place === cur.v.metrics.avg_place && c.v.variant_id.localeCompare(cur.v.variant_id) < 0)))) {
        bestPerSource.set(c.v.source, c);
      }
    }
    const used = [...bestPerSource.values()];
    const rawScore = weightedMedian(used.map((c) => ({ value: c.pct, weight: c.weight })));
    const confidence = getConfidence(confMap, used.length);
    const score = rawScore == null ? null : 50 + (rawScore - 50) * confidence;
    const maxC = used.reduce((a, b) => (b.pct > a.pct ? b : a));
    const minC = used.reduce((a, b) => (b.pct < a.pct ? b : a));
    const patches = [...new Set(used.map((c) => c.patch).filter(Boolean))];
    const patchMismatch = patches.length > 1;
    const singleSource = used.length === 1;
    const sampleUnverified = used.some((c) => (variantInfo.get(c.v.variant_id)?.flags || []).includes('sample_unverified'));
    const lowPickUsed = used.some((c) => (variantInfo.get(c.v.variant_id)?.flags || []).includes('low_pick'));
    const flags = [];
    if (singleSource) flags.push('single_source');
    if (patchMismatch) flags.push('patch_mismatch');
    if (sampleUnverified) flags.push('sample_unverified');
    if (lowPickUsed) flags.push('low_pick');
    const percentile_by_source = {};
    const raw_avg_place_by_source = {};
    const adj_avg_place_by_source = {};
    const effective_n_by_source = {};
    for (const s of sources) {
      const c = bestPerSource.get(s);
      percentile_by_source[s] = c ? r1(c.pct) : null;
      raw_avg_place_by_source[s] = c ? c.v.metrics.avg_place : null;
      adj_avg_place_by_source[s] = c ? c.v.adj_avg_place : null;
      effective_n_by_source[s] = c ? c.v.effective_n : null;
    }
    const caliber = used.map((c) => {
      const src = cfg.sources[c.v.source] || {};
      return `${c.v.source}: ${src.region ?? '?'}/${src.tier ?? '?'}/${src.window ?? 'null'}/${c.v.queue ?? '?'}, sample=${c.v.sample_size ?? 'null'}`;
    }).join(' | ');
    const sitUsed = used.filter((c) => c.v.is_situational === true);
    const is_situational = fam.is_situational === true || sitUsed.length > 0;
    const sitTokens = [];
    const addSitReason = (s) => { for (const tok of String(s || '').split('；')) if (tok && !sitTokens.includes(tok)) sitTokens.push(tok); };
    if (fam.situational_reason) addSitReason(fam.situational_reason);
    for (const c of sitUsed) if (c.v.situational_reason) addSitReason(c.v.situational_reason);
    const situational_reason = is_situational ? (sitTokens.join('；') || '需满足特定前置条件') : null;
    ranking.push({
      rank: 0,
      family_id: fam.family_id,
      display_name: fam.display_name,
      consensus_score: r1(score),
      raw_score: r1(rawScore),
      confidence: Math.round(confidence * 1000) / 1000,
      divergence: r1(maxC.pct - minC.pct),
      percentile_by_source,
      raw_avg_place_by_source,
      adj_avg_place_by_source,
      effective_n_by_source,
      n_sources: used.length,
      divergence_min_source: minC.v.source,
      divergence_max_source: maxC.v.source,
      best_variant_id: maxC.v.variant_id,
      patches_by_source: Object.fromEntries(used.map((c) => [c.v.source, c.patch])),
      caliber_note: caliber,
      is_situational,
      situational_reason,
      flags,
    });
  }

  ranking.sort((a, b) => (b.consensus_score ?? -1) - (a.consensus_score ?? -1)
    || b.n_sources - a.n_sources || a.divergence - b.divergence || a.family_id.localeCompare(b.family_id));
  ranking.forEach((r, i) => { r.rank = i + 1; });

  // 对账：每个家族必须落在 ranked / 仅小样本 / 仅异常 / 纯策展无率值 / 未归类 之一，绝不静默消失。
  const rankedIds = new Set(ranking.map((r) => r.family_id));
  const lowFams = new Set(excludedLow.map((e) => e.family_id));
  const anomalyFams = new Set(excludedAnom.map((e) => e.family_id));
  const lowSampleOnly = [];
  const anomalyOnly = [];
  const excludedNoMetrics = [];
  const unaccounted = [];
  for (const fam of families) {
    if (rankedIds.has(fam.family_id)) continue;
    if (anomalyFams.has(fam.family_id)) { anomalyOnly.push(fam.family_id); continue; }
    if (lowFams.has(fam.family_id)) { lowSampleOnly.push(fam.family_id); continue; }
    const hasMetrics = fam.variants.some((v) => v.metrics?.avg_place != null);
    if (!hasMetrics) {
      excludedNoMetrics.push({
        family_id: fam.family_id, display_name: fam.display_name, sources: fam.sources,
        variant_count: fam.variant_count, reason: '仅策展源收录，无率值，不参与共识排名',
        reason_code: 'curated_only_no_metrics', level: 'family',
      });
    } else {
      unaccounted.push({
        family_id: fam.family_id, display_name: fam.display_name, sources: fam.sources,
        variant_count: fam.variant_count, reason: '有 metrics 但无任何合格共识源口径（需人工核查）', level: 'family',
      });
    }
  }
  const reconciliation = {
    families_total: families.length,
    ranked: ranking.length,
    low_sample_only: lowSampleOnly.length,
    anomaly_only: anomalyOnly.length,
    situational_only: 0,
    low_pick_only: 0,
    curated_only_no_metrics: excludedNoMetrics.length,
    unaccounted: unaccounted.length,
    sum: ranking.length + lowSampleOnly.length + anomalyOnly.length + excludedNoMetrics.length + unaccounted.length,
    note: 'ranked + low_sample_only + anomaly_only + curated_only_no_metrics + unaccounted = families_total；剔除仅限 low_sample/anomaly；特殊条件阵容继续进主榜（is_situational 标注）。',
  };
  const excludedLowLeveled = excludedLow.map((e) => ({ ...e, level: 'variant', family_included: rankedIds.has(e.family_id) }));
  const excludedAnomLeveled = excludedAnom.map((e) => ({ ...e, level: 'variant', family_included: rankedIds.has(e.family_id) }));

  const counts = {
    families_total: families.length,
    ranked: ranking.length,
    single_source: ranking.filter((r) => r.flags.includes('single_source')).length,
    patch_mismatch: ranking.filter((r) => r.flags.includes('patch_mismatch')).length,
    sample_unverified: ranking.filter((r) => r.flags.includes('sample_unverified')).length,
    situational_flagged: ranking.filter((r) => r.is_situational).length,
    low_pick_flagged: ranking.filter((r) => r.flags.includes('low_pick')).length,
    excluded_low_sample: excludedLow.length,
    excluded_low_sample_entries: excludedLow.length,
    excluded_low_sample_families: lowFams.size,
    excluded_low_sample_only_families: lowSampleOnly.length,
    excluded_anomaly: excludedAnom.length,
    excluded_anomaly_entries: excludedAnom.length,
    excluded_anomaly_families: anomalyFams.size,
    excluded_situational: 0,
    excluded_situational_entries: 0,
    excluded_situational_families: 0,
    excluded_situational_only_families: 0,
    excluded_low_pick: 0,
    excluded_low_pick_entries: 0,
    excluded_low_pick_families: 0,
    excluded_low_pick_only_families: 0,
    excluded_no_metrics: excludedNoMetrics.length,
    excluded_unaccounted: unaccounted.length,
    reconciliation,
    sources_in_consensus: sources,
  };
  for (const fam of families) for (const v of fam.variants) delete v._adj_unrounded;
  for (const v of familiesDoc.unclassified || []) delete v._adj_unrounded;
  return {
    generated_at: null,
    algorithm: {
      percentile: 'per source, eligible observations sorted by adj_avg_place ascending; midrank percentile 0–100 (higher is better); n=1 → 50',
      family_representative: 'lowest adj_avg_place eligible variant per source (tie: raw avg_place, variant_id)',
      empirical_bayes: `adj_avg_place=(n*avg_place + m*mu0)/(n+m); n=effective sample (sample_size, else pick_rate_basis comp_games, else ${ebCfg.missing_n_default ?? 50}); mu0=${ebCfg.mu0 ?? 4.5}; m=${ebCfg.m_mode || 'median_sample_ratio'}（median_sample*${ebCfg.m_median_ratio ?? 0.3} clamped [${ebCfg.m_min ?? 300},${ebCfg.m_max ?? 1200}]）; 原始 avg_place 保留于 metrics 与 raw_avg_place_by_source`,
      consensus_score: `raw_score = weighted median of source percentiles (weights = tier_match × freshness × stability); consensus_score = 50 + (raw_score - 50) * confidence(n_sources); confidence=${JSON.stringify(confMap)}`,
      divergence: 'max percentile − min percentile across contributing sources',
      excluded_levels: 'excluded_low_sample / excluded_anomaly 为变体级（level=variant，含 family_included）；excluded_no_metrics 为家族级。对账见 counts.reconciliation。',
      gates: {
        low_sample: `sample_size < ${cfg.gates.low_sample_min_sample}; null sample uses sources.yaml proxy if defined, else sample_unverified`,
        anomaly: 'per-source rules in sources.yaml; excluded from ranking',
        situational: '特殊条件阵容（英雄强化/转职/神器/情境限定）不进排除列表，保留在主榜并由 is_situational / situational_reason 标注',
        low_pick: `pick_rate < ${cfg.gates.low_pick_max_pick_rate ?? 0.2}% 仅打 low_pick 标签，不剔除；小样本由第一层贝叶斯收缩处理`,
        patch_mismatch: 'patches differ across contributing sources (minor versions may coexist, e.g. 19.1c and 19.2) → objective flag only, no penalty/exclusion; per-source patches kept',
        pick_rate: 'pick_rate_basis 已由 A/B 定义（均为 players-per-board 份额百分比）；本轮共识不以 pick 排名，差异榜 delta 仅 avg_place/top4_rate/win_rate',
      },
      excluded_sources: cfg.gates.excluded_sources || {},
    },
    scoring: {
      eb_shrinkage_by_source: sourceShrinkage,
      confidence_by_n_sources: confMap,
      effective_n_note: '样本量优先 sample_size，其次 pick_rate_basis 的 comp_games（DataTFT），缺失时使用保守等效样本量并计入 n_missing_effective_n。',
    },
    weights: cfg.weights,
    ranking,
    excluded_low_sample: excludedLowLeveled,
    excluded_anomaly: excludedAnomLeveled,
    excluded_situational: [],
    excluded_low_pick: [],
    excluded_no_metrics: excludedNoMetrics,
    excluded_unaccounted: unaccounted,
    counts,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const cfg = readJson(path.join(HERE, 'sources.yaml'));
  const fam = readJson(path.join(WWW_DATA, 'families.json'));
  const out = buildConsensus(fam, cfg);
  out.generated_at = new Date().toISOString();
  fs.writeFileSync(path.join(WWW_DATA, 'consensus.json'), JSON.stringify(out, null, 2), 'utf8');
  console.log('consensus', JSON.stringify(out.counts));
}
