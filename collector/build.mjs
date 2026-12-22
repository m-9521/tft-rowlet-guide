// build.mjs — 一键重跑全链：
//   mapping → family → consensus → divergence → www/data/*.json（数值与旧版逐字节一致，除 generated_at）
//   → SQLite ingest（node:sqlite）→ 从库查询生成拆分载荷（families-index + family/*.json）
//   → 全站 .gz（nginx gzip_static）
// 用法：node collector/build.mjs
// 建议在 2C2G 下运行：node --max-old-space-size=512 collector/build.mjs

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { buildMapping, SITE_ROOT } from './mapping.mjs';
import { cluster } from './family.mjs';
import { buildConsensus } from './consensus.mjs';
import { buildDivergence } from './divergence.mjs';
import { openDb, DB_PATH } from './db.mjs';
import { ingest } from './ingest.mjs';
import { buildSplit, gzipWww } from './split.mjs';

const T0 = Date.now();

const HERE = path.dirname(fileURLToPath(import.meta.url));
const WWW_DATA = path.join(SITE_ROOT, 'www', 'data');
fs.mkdirSync(WWW_DATA, { recursive: true });

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const writeJson = (p, obj) => { fs.writeFileSync(p, JSON.stringify(obj), 'utf8'); };
const stamp = new Date().toISOString();

const cfg = readJson(path.join(HERE, 'sources.yaml'));
const pickRateBasis = Object.fromEntries(Object.entries(cfg.sources).map(([s, v]) => [s, v.pick_rate_basis ?? null]));

// sources.yaml 的 snapshot_at/patch/comp_count 是静态配置；真实抓取时间、补丁与条数以 normalized 逐行快照为准
const patchFamilyOf = (p) => { const m = String(p || '').match(/^(\d+\.\d+)/); return m ? m[1] : null; };
const patchRank = (p) => { const m = String(p || '').match(/^(\d+)\.(\d+)([a-z]?)$/i); return m ? [Number(m[1]), Number(m[2]), (m[3] || '').toLowerCase()] : [0, 0, '']; };
const patchNewer = (a, b) => { const A = patchRank(a), B = patchRank(b); if (A[0] !== B[0]) return A[0] > B[0]; if (A[1] !== B[1]) return A[1] > B[1]; return A[2] > B[2]; };
const normSnap = {};
const normFacts = {};
for (const s of Object.keys(cfg.sources)) {
  const p = path.join(HERE, 'normalized', s + '.json');
  if (!fs.existsSync(p)) continue;
  const doc = readJson(p);
  const rows = Array.isArray(doc) ? doc : (doc.observations || []);
  const snaps = rows.map(r => r && r.snapshot_at).filter(Boolean).sort();
  if (snaps.length) normSnap[s] = snaps[snaps.length - 1];
  const patchCounts = new Map();
  for (const r of rows) {
    const pt = r && r.patch;
    if (pt) patchCounts.set(pt, (patchCounts.get(pt) || 0) + 1);
  }
  let bestPatch = null, bestCount = 0;
  for (const [pt, cnt] of patchCounts) {
    if (cnt > bestCount || (cnt === bestCount && patchNewer(pt, bestPatch))) { bestPatch = pt; bestCount = cnt; }
  }
  const pf = bestPatch ? patchFamilyOf(bestPatch) : null;
  normFacts[s] = {
    ...(bestPatch ? { patch: bestPatch, patch_family: pf || rows.find(r => r && r.patch === bestPatch)?.patch_family || null } : {}),
    comp_count: rows.length,
  };
}

// 1) mapping
const mapping = buildMapping();
mapping.generated_at = stamp;
writeJson(path.join(HERE, 'mapping.json'), mapping);

// 2) families
const families = cluster(mapping, { pickRateBasis });
families.generated_at = stamp;

// 3) consensus（会就地写入 variant.effective_n / adj_avg_place，因此先于 families.json 落盘）
const consensus = buildConsensus(families, cfg);
consensus.generated_at = stamp;
writeJson(path.join(WWW_DATA, 'families.json'), families);
writeJson(path.join(WWW_DATA, 'consensus.json'), consensus);

// 4) divergence
const divergence = buildDivergence(families, cfg, mapping);
divergence.generated_at = stamp;
writeJson(path.join(WWW_DATA, 'divergence.json'), divergence);

// 5) catalog.json（前端渲染用）
const catalog = {
  generated_at: stamp,
  set: 19,
  counts: mapping.counts,
  units: mapping.units,
  traits: mapping.traits,
  items: mapping.items,
  item_evidence: mapping.item_evidence,
  item_mapping_changes: mapping.item_mapping_changes,
  ambiguous_items: mapping.ambiguous_items,
  item_evidence_summary: mapping.item_evidence_summary,
  item_bridge: mapping.evidence.item_bridge,
  augments: mapping.augments,
  unit_aliases: mapping.unit_aliases,
  trait_aliases: mapping.trait_aliases,
  item_aliases: mapping.item_aliases,
  unmapped_units: mapping.unmapped_units,
  unmapped_traits: mapping.unmapped_traits,
  unmapped_items: mapping.unmapped_items,
  unmapped_augments: mapping.unmapped_augments,
  icon_note: 'icon 为 www 相对路径；null=本地暂无图标，前端用文字名+费用色占位；icon_status=needs_merge 表示 icons-overseas 已有源文件待合并。禁止外链 CDN。',
  augment_note: '强化中文名来自最新本地 h5 hexs19 + ssszhutft.com 核实补充档案（含已停用与 PBE 档案，全站复用 augment_registry.mjs）；未命中保留原文，不音译、不猜。',
};
writeJson(path.join(WWW_DATA, 'catalog.json'), catalog);

// 6) sources.json（源目录页证据链）
const sourcesDoc = {
  generated_at: stamp,
  set: 19,
  sources: Object.fromEntries(Object.entries(cfg.sources).map(([s, v]) => {
    const nf = normFacts[s] || {};
    return [s, {
      ...v,
      patch: nf.patch ?? v.patch,
      patch_family: nf.patch_family ?? v.patch_family,
      comp_count: nf.comp_count ?? v.comp_count,
      snapshot_at: normSnap[s] ?? v.snapshot_at,
    }];
  })),
  weights: cfg.weights,
  scoring: cfg.scoring || null,
  gates: cfg.gates,
  augments: cfg.augments,
  not_consumed: cfg.not_consumed || [],
  known_limitations: cfg.known_limitations || [],
  provenance: cfg.provenance,
  comparability: {
    region_is_grouping_dimension: cfg.gates.region_is_grouping_dimension,
    comparable_fields: cfg.gates.comparable_fields,
    mapping_rule: 'same source + same caliber (set/patch_family/tier/window/cohort/queue) split by region; cross-source cross-caliber → side_by_side only',
  },
};
writeJson(path.join(WWW_DATA, 'sources.json'), sourcesDoc);

// 7) augments.json（tftlabs 策展已补采；中文名用本地 h5 hexs19 映射）
const augPath = path.join(HERE, 'normalized', 'augments.json');
const augNormDoc = fs.existsSync(augPath) ? readJson(augPath) : { items: [], coverage_note: '' };
let augByFamily = [];
let augUnclassified = [];
let augEntries = 0, augNameCn = 0, augStageFilled = 0, augComps = new Set();
for (const fam of families.families) {
  const vars = [];
  for (const v of fam.variants) {
    if (!v.augments || !v.augments.length) continue;
    vars.push({ variant_id: v.variant_id, source: v.source, source_comp_name: v.source_comp_name, augments: v.augments });
    augComps.add(v.source_comp_id);
    augEntries += v.augments.length;
    for (const a of v.augments) { if (a.name_cn) augNameCn++; if (a.stage_source === 'hexs19_round') augStageFilled++; }
  }
  if (vars.length) augByFamily.push({ family_id: fam.family_id, display_name: fam.display_name, variants: vars });
}
for (const v of families.unclassified) {
  if (!v.augments || !v.augments.length) continue;
  augUnclassified.push({ variant_id: v.variant_id, source: v.source, source_comp_name: v.source_comp_name, reason: v.reason, augments: v.augments });
  augComps.add(v.source_comp_id);
  augEntries += v.augments.length;
  for (const a of v.augments) { if (a.name_cn) augNameCn++; if (a.stage_source === 'hexs19_round') augStageFilled++; }
}
const augCoverage = `${augNormDoc.coverage_note || ''} 中文名映射：本地 h5 hexs19 ${mapping.counts.augments.matched_occurrences}/${mapping.counts.augments.input_occurrences} 次命中（${mapping.counts.augments.matched_keys}/${mapping.counts.augments.distinct_keys} 个 key）；未命中保留韩文原文并进 mapping.unmapped_augments。stage 由 hexs19 单轮补全 ${augStageFilled} 条（basis 标 +hexs19_round）。`;
const augments = {
  generated_at: stamp,
  by_family: augByFamily,
  unclassified_variants: augUnclassified,
  coverage_note: augCoverage,
  pending: augEntries === 0,
  sources_checked: { datatft: 'empty', tactics: 'not_collected', opgg: 'empty', tftlabs: augComps.size ? 'curated+hexs19_cn' : 'semantics_unconfirmed', metatft: 'cluster_top_augments', lolchess: 'curated+hexs19_cn', tftacademy: 'curated+hexs19_cn' },
  counts: {
    comps_with_augments: augComps.size,
    entries: augEntries,
    name_cn_filled: augNameCn,
    stage_filled_by_hexs19: augStageFilled,
    families_with_augments: augByFamily.length,
    unmapped_augment_keys: mapping.unmapped_augments.length,
  },
};
writeJson(path.join(WWW_DATA, 'augments.json'), augments);

// 7.5) patch-notes.json（版本更新页）：采集由 adapters/patch_notes.mjs 负责，这里只校验结构与统计
let patchNotesSummary = null;
{
  const pnPath = path.join(WWW_DATA, 'patch-notes.json');
  if (fs.existsSync(pnPath)) {
    try {
      const pn = readJson(pnPath);
      const nodes = Array.isArray(pn.patches) ? pn.patches : [];
      const invalid = nodes.filter((n) => !n || !n.patch || !n.published_at || !n.source || !n.source_url || !Array.isArray(n.sections)).map((n) => (n && n.patch) || '?');
      patchNotesSummary = {
        file: 'data/patch-notes.json',
        generated_at: pn.generated_at || null,
        latest_patch: pn.latest_patch || null,
        latest_major: pn.latest_major || null,
        versions: nodes.length,
        majors: nodes.filter((n) => !n.is_hotfix).length,
        hotfixes: nodes.filter((n) => n.is_hotfix).length,
        entries: nodes.reduce((n, x) => n + (Number.isFinite(x.entry_count) ? x.entry_count : (x.sections || []).reduce((m, s) => m + ((s.entries || []).length), 0)), 0),
        valid: invalid.length === 0,
        invalid_nodes: invalid.slice(0, 5),
      };
      if (invalid.length) console.warn('patch-notes.json schema warnings:', invalid.slice(0, 5).join(','));
    } catch (e) {
      patchNotesSummary = { file: 'data/patch-notes.json', error: String(e.message || e), valid: false };
      console.warn('patch-notes.json read failed:', e.message || e);
    }
  } else {
    patchNotesSummary = { file: 'data/patch-notes.json', present: false, note: '尚未运行 adapters/patch_notes.mjs' };
  }
}

// 8) manifest.json
const inputFiles = [
  'collector/normalized/datatft.json', 'collector/normalized/tactics.json',
  'collector/normalized/opgg.json', 'collector/normalized/tftlabs.json',
  'collector/normalized/metatft.json', 'collector/normalized/lolchess.json',
  'collector/normalized/tftacademy.json',
  'collector/normalized/opgg_regions.json', 'collector/normalized/augments.json',
  'collector/families.datatft.json', 'collector/raw/tftlabs/comps.json',
  'collector/catalog/units.json', 'collector/catalog/traits.json',
  'collector/catalog/equips.json', 'collector/catalog/alias-map.json',
  'collector/catalog/emblem-keymap.json', 'collector/icons-overseas/manifest.json',
  mapping.evidence.h5_file || 'collector/raw/datatft/_source/h5-data-cn-19-BDFwoaet.json',
  'collector/sources.yaml',
];
const inputs = {};
for (const rel of inputFiles) {
  const p = path.join(SITE_ROOT, rel);
  if (fs.existsSync(p)) inputs[rel] = { sha256: sha256(p), bytes: fs.statSync(p).size };
}
const outputFiles = ['families.json', 'consensus.json', 'divergence.json', 'catalog.json', 'sources.json', 'augments.json'];
if (fs.existsSync(path.join(WWW_DATA, 'patch-notes.json'))) outputFiles.push('patch-notes.json');
if (fs.existsSync(path.join(WWW_DATA, 'smeech-data.json'))) outputFiles.push('smeech-data.json');
const outputs = {};
for (const f of outputFiles) outputs[f] = { bytes: fs.statSync(path.join(WWW_DATA, f)).size };
outputs['mapping.json'] = { bytes: fs.statSync(path.join(HERE, 'mapping.json')).size };

const caveats = [
  'datatft pick_rate_basis 已由 A 定案（share_percent=playRate/8×100，分母 419136 games，总和 50.1%）；与 tactics/opgg 的 percent_of_boards 同为份额百分比，但各源收录阵容覆盖不同，pick 仅展示不排名，差异榜 Δ 不含 pick。',
  'datatft sample_size 不公开；小样本闸门用 pick_rate_basis 内的 comp_games(extra.base.count) 作代理（<50 剔除），不写入 sample_size。A 另标 2 条 low_sample、1 条 anomaly。',
  'tftlabs 为策展源（字母梯度+棋盘，无 metrics）→ 只进家族→变体树，不进共识榜/差异榜；梯度存 curated_tier。',
  'tftlabs 6 条无法确定主 C（board_json 为 RSC 引用且 carry_item_options 空）→ UNCLASSIFIED(carry_missing)。',
  'tftlabs 使用 raw/tftlabs/comps.json 的原始 TFT_Item_* key 精确映射：42 个 distinct key 全部 confirmed（A equips16.5 + B equips16 + C equips19/本地图标），4 个纹章 slug 经 catalog/emblem-keymap 确认；board 上 34 个装备 key 中 13 个相对旧英文名映射被修正（10 件原先未映射 + RapidFire 30009→624、RedBuff 624→583、Statikk 31005→31008），0 ambiguous。',
  '家族→变体树严格只吃 164 条主口径（datatft38+tactics39+opgg global36+tftlabs51）；opgg_regions 的 528 条分区观测只进差异榜，不做变体。',
  '跨服主口径用 opgg_regions.json（15 地区、528 条）以 opgg global 为基准出 Δ（同源同口径）；global 快照 17:10 与分区 17:24 不同刻，global≠各区求和(928,382)，不互推。',
  '地区小样本闸门：me（352 boards，36/37 低样本）整区排除出结论；ru/lan/las/oce 的 Δ 打 low_sample_region 标记，前端应折叠或降序。',
  'tactics/opgg 也走各自 raw 权威 key：tactics 154 个名称→DA key 唯一、opgg 34 个名称→DA key 唯一；items_resolved 分别 159/159、418/418 走 source_raw_key，未回退。装备证据逐件见 mapping.item_evidence / catalog.item_evidence；图标 assets/images/equips/<id>.png 46/46 存在。',
  'tactics 无时间窗口可比性仍与 5d/72h 不同（window=patch vs 5d/72h）→ 跨源只并列不出 Δ。',
  'augments：tftlabs 落盘 37 套/273 条（B 的 coverage_note 写 51/51，与 items 长度不符，按 37 计）；中文名用本地 h5 hexs19 映射命中 168/273 次（61.5%），未命中保留韩文原文；stage 由 hexs19 单轮补全 0 条（匹配到的 null-stage 项均非单轮）；tactics/opgg 为空；不做胜率排名。',
  `各源补丁/条数以本次 normalized 实际抓取为准：${Object.keys(cfg.sources).map((s) => `${s}=${(normFacts[s] && normFacts[s].patch) || cfg.sources[s].patch}（${(normFacts[s] && normFacts[s].patch_family) || cfg.sources[s].patch_family}，${(normFacts[s] && normFacts[s].comp_count) ?? cfg.sources[s].comp_count} 条）`).join('；')}。允许各源小版本并存（如 19.1c 与 19.2），variant 保留各自 patch；补丁不一致的共识行仅打 patch_mismatch 客观提示，不扣分、不剔除。`,
  `MetaTFT 情境/英雄强化判定对齐原站「情境」筛选（name_string 含 Augment / top_itemNames 中 pcnt≥0.5 的转职纹章 / centroid 最大值<1 默认隐藏）；此类阵容在 normalized 标 is_situational/situational_reason，原站默认榜不展示故 source_url 降级为榜单页；其他平台同步标注英雄强化/需特定转职/神器/情境限定。特殊条件阵容保留在主榜正常展示并由前端「特殊条件」徽章标注，开局定阵树归入对应专属条件分支。`,
  `评分重构：第一层源内经验贝叶斯均名收缩（adj_avg_place=(n*avg_place+m*mu0)/(n+m)，n 优先 sample_size / comp_games，mu0=${cfg.scoring?.eb_shrinkage?.mu0 ?? 4.5}，m 按中位样本量×${cfg.scoring?.eb_shrinkage?.m_median_ratio ?? 0.3} 限制 [${cfg.scoring?.eb_shrinkage?.m_min ?? 300},${cfg.scoring?.eb_shrinkage?.m_max ?? 1200}]）；原始 avg_place 保留展示。第二层跨源加权中位数 raw_score 按平台数置信系数 ${JSON.stringify(cfg.scoring?.confidence_by_n_sources || { 1: 0.78, 2: 0.90, 3: 0.96, 4: 1.00 })} 向 50 收缩得 consensus_score。`,
  '家族数超过 20–40 目标：四源枚举的是不同具体阵容，按真实数据报数（不凑数、不硬合并）。',
  'tftlabs 的 traits 为适配器按棋盘计数（非源声明），仅用于结构聚类。',
  ...(cfg.known_limitations || []),
];
const patchFamilyCounts = new Map();
for (const s of Object.keys(cfg.sources)) {
  const pf = (normFacts[s] && normFacts[s].patch_family) || cfg.sources[s].patch_family;
  if (pf) patchFamilyCounts.set(pf, (patchFamilyCounts.get(pf) || 0) + 1);
}
const topPatchFamily = [...patchFamilyCounts.entries()].sort((a, b) => b[1] - a[1] || (patchNewer(a[0], b[0]) ? -1 : 1))[0]?.[0] || '19.1';
const latestPatch = Object.values(normFacts).map((nf) => nf && nf.patch).filter(Boolean).sort((a, b) => (patchNewer(a, b) ? -1 : patchNewer(b, a) ? 1 : 0))[0] || null;
const manifest = {
  generated_at: stamp,
  set: 19,
  latest_patch: latestPatch,
  patch_family: topPatchFamily,
  build: 'node collector/build.mjs',
  sources: Object.fromEntries(Object.entries(cfg.sources).map(([s, v]) => {
    const nf = normFacts[s] || {};
    return [s, {
      status: v.status, patch: nf.patch ?? v.patch, patch_family: nf.patch_family ?? v.patch_family,
      region: v.region, tier: v.tier, window: v.window,
      window_note: v.window_note ?? null,
      cohort: v.cohort, queue: v.queue, sample_size_available: v.sample_size_available,
      sample_size_note: v.sample_size_note ?? null,
      pick_rate_basis: v.pick_rate_basis, pick_rate_note: v.pick_rate_note ?? null,
      comp_count: nf.comp_count ?? v.comp_count, snapshot_at: normSnap[s] ?? v.snapshot_at,
      regional: v.regional ?? null,
      known_limits: v.known_limits,
    }];
  })),
  family_tree_input: families.input_scope,
  not_consumed: {
    count: (cfg.not_consumed || []).length,
    names: (cfg.not_consumed || []).map((s) => s.name),
    detail: 'www/data/sources.json → not_consumed',
  },
  gates: cfg.gates,
  counts: {
    observations: families.counts.observations,
    families: families.counts.families,
    variants: families.counts.variants,
    unclassified: families.counts.unclassified,
    unmapped_units: mapping.unmapped_units.length,
    unmapped_traits: mapping.unmapped_traits.length,
    unmapped_items: mapping.unmapped_items.length,
    item_evidence_keys: mapping.item_evidence_summary.total_keys,
    item_evidence_confirmed: mapping.item_evidence_summary.confirmed,
    item_evidence_ambiguous: mapping.item_evidence_summary.ambiguous,
    item_mapping_changes: mapping.item_evidence_summary.changed_from_old,
    consensus_ranked: consensus.counts.ranked,
    consensus_single_source: consensus.counts.single_source,
    consensus_patch_mismatch: consensus.counts.patch_mismatch,
    consensus_situational_flagged: consensus.counts.situational_flagged ?? 0,
    consensus_low_pick_flagged: consensus.counts.low_pick_flagged ?? 0,
    consensus_excluded_situational: consensus.counts.excluded_situational ?? 0,
    consensus_excluded_low_pick: consensus.counts.excluded_low_pick ?? 0,
    divergence_pairs: divergence.counts.pairs,
    divergence_side_by_side: divergence.counts.side_by_side,
    augment_comps: augComps.size,
    augment_entries: augEntries,
    augment_name_cn_filled: augNameCn,
    augment_stage_filled: augStageFilled,
    augment_families: augByFamily.length,
    regional_observations_excluded: families.input_scope?.regional_observations_excluded ?? null,
    regional_pairs: divergence.counts.pairs,
    regional_pairs_low_sample_flagged: divergence.counts.pairs_flagged_low_sample_region,
    regional_excluded_pairs: divergence.counts.excluded_low_sample_regions,
  },
  mapping_coverage: mapping.counts,
  scoring: consensus.scoring || null,
  comparability: {
    region_is_grouping_dimension: true,
    comparable_fields: cfg.gates.comparable_fields,
    pending: divergence.pending,
  },
  inputs,
  outputs,
  patch_notes: patchNotesSummary,
  caveats,
};
writeJson(path.join(WWW_DATA, 'manifest.json'), manifest);

// 9) SQLite 存储层：把本轮 7 个 JSON + normalized/mapping/catalog 幂等 ingest
const db = openDb();
const ingestRes = ingest({ db, runId: `ingest-${stamp}-${process.pid}`, startedAt: T0, notes: { build: true } });

// 10) 拆分载荷从库查询生成（families-index + family/*.json）
const splitRes = buildSplit({ db, stamp });
db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
db.close();

// 11) 全站 .gz（源文件更新则重产）
const gzRes = gzipWww();

const ru = process.resourceUsage();
console.log('build ok', JSON.stringify(manifest.counts));
console.log('build db ok', JSON.stringify({
  ingest: ingestRes.counts,
  tables: ingestRes.db_counts,
  split: { index_bytes: splitRes.index_bytes, family_files: splitRes.family_files, family_avg_bytes: splitRes.family_avg_bytes },
  gzip: { files: gzRes.files, generated: gzRes.generated, skipped: gzRes.skipped, gz_bytes: gzRes.gz_bytes },
}));
console.log(`build stats duration_ms=${Date.now() - T0} max_rss_kb=${ru.maxRSS} db=${DB_PATH}`);
console.log('www/data:', fs.readdirSync(WWW_DATA).sort().join(', '));