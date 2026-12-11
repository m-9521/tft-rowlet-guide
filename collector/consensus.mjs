// consensus.mjs — C1：三源共识榜（datatft/tactics/opgg；tftlabs 无 metrics 不参与）
// 算法（契约 §3）：
//  1) 源内百分位：同源全部合格观测按 avg_place 升序，midrank 百分位（0–100，越高越强）。
//  2) 家族取该源内 avg_place 最低的合格变体作为该源代表。
//  3) 跨源加权中位数 → consensus_score；权重来自 sources.yaml（tier_match×freshness×stability）。
//  4) 分歧度 divergence = max(percentile) − min(percentile)，并给出来源。
//  5) 小样本闸门：sample_size<50 → low_sample；sample 为 null 时按 sources.yaml 的代理阈值
//     （datatft 语义未定案 → sample_unverified，不臆造排除也不臆造通过）。
//  6) 异常值按 sources.yaml 的逐源规则 → anomaly，不参与排名。
//  7) 单源 → single_source；patch 不同但 patch_family 相同 → patch_mismatch（写两边 patch）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WWW_DATA = path.resolve(HERE, '..', 'www', 'data');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const r1 = (x) => x == null ? null : Math.round(x * 10) / 10;

function classify(source, v, cfg) {
  const flags = [];
  const srcFlags = v.flags || [];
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
  return { excluded, flags };
}

function percentileMap(rows) {
  // rows: [{variant, source}] with avg_place; midrank percentile
  const sorted = rows.slice().sort((a, b) => a.variant.metrics.avg_place - b.variant.metrics.avg_place || a.variant.variant_id.localeCompare(b.variant.variant_id));
  const n = sorted.length;
  const out = new Map();
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && sorted[j + 1].variant.metrics.avg_place === sorted[i].variant.metrics.avg_place) j++;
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

export function buildConsensus(familiesDoc, cfg) {
  const families = familiesDoc.families || [];
  const sources = cfg.gates.consensus_sources;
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

  const pctBySource = new Map();
  for (const s of sources) pctBySource.set(s, percentileMap(bySourceRows.get(s)));

  const ranking = [];
  for (const fam of families) {
    const contrib = [];
    for (const v of fam.variants) {
      const info = variantInfo.get(v.variant_id);
      if (!info || info.excluded) continue;
      const pct = pctBySource.get(v.source)?.get(v.variant_id);
      if (pct == null) continue;
      contrib.push({ v, pct, weight: cfg.weights[v.source]?.weight ?? 0, patch: v.patch });
    }
    if (!contrib.length) continue;
    // 每源取 avg_place 最低（通常也是最高百分位）的变体
    const bestPerSource = new Map();
    for (const c of contrib) {
      const cur = bestPerSource.get(c.v.source);
      if (!cur || (c.v.metrics.avg_place < cur.v.metrics.avg_place) ||
        (c.v.metrics.avg_place === cur.v.metrics.avg_place && c.pct > cur.pct)) bestPerSource.set(c.v.source, c);
    }
    const used = [...bestPerSource.values()];
    const score = weightedMedian(used.map((c) => ({ value: c.pct, weight: c.weight })));
    const maxC = used.reduce((a, b) => (b.pct > a.pct ? b : a));
    const minC = used.reduce((a, b) => (b.pct < a.pct ? b : a));
    const patches = [...new Set(used.map((c) => c.patch).filter(Boolean))];
    const patchMismatch = patches.length > 1;
    const singleSource = used.length === 1;
    const sampleUnverified = used.some((c) => (variantInfo.get(c.v.variant_id)?.flags || []).includes('sample_unverified'));
    const flags = [];
    if (singleSource) flags.push('single_source');
    if (patchMismatch) flags.push('patch_mismatch');
    if (sampleUnverified) flags.push('sample_unverified');
    const percentile_by_source = {};
    for (const s of sources) {
      const c = bestPerSource.get(s);
      percentile_by_source[s] = c ? r1(c.pct) : null;
    }
    const caliber = used.map((c) => {
      const src = cfg.sources[c.v.source] || {};
      return `${c.v.source}: ${src.region ?? '?'}/${src.tier ?? '?'}/${src.window ?? 'null'}/${c.v.queue ?? '?'}, sample=${c.v.sample_size ?? 'null'}`;
    }).join(' | ');
    ranking.push({
      rank: 0,
      family_id: fam.family_id,
      display_name: fam.display_name,
      consensus_score: r1(score),
      divergence: r1(maxC.pct - minC.pct),
      percentile_by_source,
      n_sources: used.length,
      divergence_min_source: minC.v.source,
      divergence_max_source: maxC.v.source,
      best_variant_id: maxC.v.variant_id,
      patches_by_source: Object.fromEntries(used.map((c) => [c.v.source, c.patch])),
      caliber_note: caliber,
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
    curated_only_no_metrics: excludedNoMetrics.length,
    unaccounted: unaccounted.length,
    sum: ranking.length + lowSampleOnly.length + anomalyOnly.length + excludedNoMetrics.length + unaccounted.length,
    note: 'ranked + low_sample_only + anomaly_only + curated_only_no_metrics + unaccounted = families_total；前四类互斥；low_sample/anomaly 的 excluded 明细是变体级，可能含已在榜家族。',
  };
  const excludedLowLeveled = excludedLow.map((e) => ({ ...e, level: 'variant', family_included: rankedIds.has(e.family_id) }));
  const excludedAnomLeveled = excludedAnom.map((e) => ({ ...e, level: 'variant', family_included: rankedIds.has(e.family_id) }));

  const counts = {
    families_total: families.length,
    ranked: ranking.length,
    single_source: ranking.filter((r) => r.flags.includes('single_source')).length,
    patch_mismatch: ranking.filter((r) => r.flags.includes('patch_mismatch')).length,
    sample_unverified: ranking.filter((r) => r.flags.includes('sample_unverified')).length,
    excluded_low_sample: excludedLow.length,
    excluded_low_sample_entries: excludedLow.length,
    excluded_low_sample_families: lowFams.size,
    excluded_low_sample_only_families: lowSampleOnly.length,
    excluded_anomaly: excludedAnom.length,
    excluded_anomaly_entries: excludedAnom.length,
    excluded_anomaly_families: anomalyFams.size,
    excluded_no_metrics: excludedNoMetrics.length,
    excluded_unaccounted: unaccounted.length,
    reconciliation,
    sources_in_consensus: sources,
  };
  return {
    generated_at: null,
    algorithm: {
      percentile: 'per source, all eligible observations sorted by avg_place ascending; midrank percentile 0–100 (higher is better); n=1 → 50',
      family_representative: 'lowest avg_place eligible variant per source',
      consensus_score: 'weighted median of source percentiles; weights = tier_match × freshness × stability (sources.yaml)',
      divergence: 'max percentile − min percentile across contributing sources',
      excluded_levels: 'excluded_low_sample 与 excluded_anomaly 为变体级（level=variant，含 family_included）；excluded_no_metrics 为家族级（level=family）。对账见 counts.reconciliation。',
      gates: {
        low_sample: `sample_size < ${cfg.gates.low_sample_min_sample}; null sample uses sources.yaml proxy if defined, else sample_unverified`,
        anomaly: 'per-source rules in sources.yaml; excluded from ranking',
        patch_mismatch: 'patches differ but patch_family equal → flagged with both patches',
        pick_rate: 'pick_rate_basis 已由 A/B 定义（均为 players-per-board 份额百分比）；本轮共识不以 pick 排名，差异榜 delta 仅 avg_place/top4_rate/win_rate',
      },
      tftlabs: 'excluded (curated, no metrics)',
    },
    weights: cfg.weights,
    ranking,
    excluded_low_sample: excludedLowLeveled,
    excluded_anomaly: excludedAnomLeveled,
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