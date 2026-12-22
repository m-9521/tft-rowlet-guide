// derive.mjs — build/split 之后的派生数据生成（随每日 12:00 run_daily → build.mjs 自动执行）
//
// 解决两类「关联数据必须跟着主数据一起更新」的需求，零网络请求、幂等、只读本地构建产物：
//   A) 原站深链 source_url（families.json + family/*.json + .gz）
//      - OP.GG  : https://op.gg/tft/meta-trends/comps/<source_comp_id>（32 位 hex 阵容 id）
//      - MetaTFT: https://www.metatft.com/comps#<name 数组用 '-' 连接>，name 取自
//                 collector/raw/metatft/comps_data*.json 的 results.data.cluster_details[Cluster].name[].name
//                 （与 MetaTFT 前端 get_nav() 逐字一致，即每条阵容右上角 Copy Link 的链接）
//      - 其他源保持原 source_url；raw 缺失时跳过对应源并告警，不猜。
//   B) 海克斯强化 → 推荐阵容 反向索引（augment-lineups-index.json + augment-lineups.json + .gz）
//      - 强化目录与银/金/彩等级/回合/效果文本：官方 h5 hexs19（collector/raw/datatft/_source/h5-data-cn-19-*.json）
//      - 推荐关系：augments.json（与阵容详情页同一份源站推荐）逐条反转
//
// 调用位置：split.mjs 的 buildSplit() 末尾（build.mjs 与 `node collector/split.mjs` 都会经过）。
// 独立手动重算（排障用）：node collector/derive.mjs [--www=<www 根目录>] [--collector=<collector 目录>] [--metatft-raw=<comps_data.json>]

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildOpeningTree } from './opening_tree.mjs';
import { createAugmentRegistry } from './augment_registry.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));

const TIERS = [
  { key: 'silver', label: '白银', short: '银' },
  { key: 'gold', label: '黄金', short: '金' },
  { key: 'prismatic', label: '棱彩', short: '彩' },
  { key: 'archive', label: '档案/预览', short: '档' },
];

const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const writeJsonGz = (p, obj) => {
  const s = JSON.stringify(obj);
  fs.writeFileSync(p, s, 'utf8');
  fs.writeFileSync(p + '.gz', zlib.gzipSync(Buffer.from(s, 'utf8'), { level: 9 }));
};

/* ---------- 输入定位 ---------- */

export function normalizeWwwData(wwwOrData) {
  if (!wwwOrData) return null;
  const p = path.resolve(wwwOrData);
  if (exists(path.join(p, 'catalog.json'))) return p;
  if (exists(path.join(p, 'data', 'catalog.json'))) return path.join(p, 'data');
  return p;
}

function defaultWwwData(collectorDir) {
  // ECS 生产布局：/opt/tft/collector → /opt/tft/www/data；本地工作区：collector → ../www/data 或 ../../tft-site-hex/www/data
  const cands = [
    path.resolve(collectorDir, '..', 'www', 'data'),
    path.resolve(collectorDir, '..', '..', 'tft-site-hex', 'www', 'data'),
  ];
  for (const c of cands) if (exists(path.join(c, 'catalog.json'))) return c;
  return cands[0];
}

// h5 官方游戏数据（含 hexs19 强化目录）：取 _source 下最新且覆盖全部强化目录的 h5-data-cn-19-*.json
function findH5Source(collectorDir, catalogIds) {
  const dir = path.join(collectorDir, 'raw', 'datatft', '_source');
  if (!exists(dir)) return { doc: null, path: null, reason: 'raw/datatft/_source 不存在' };
  const files = fs.readdirSync(dir)
    .filter((f) => /^h5-data-cn-19.*\.json$/i.test(f))
    .map((f) => {
      const p = path.join(dir, f);
      let mtime = 0;
      try { mtime = fs.statSync(p).mtimeMs; } catch {}
      return { p, mtime };
    })
    .sort((a, b) => b.mtime - a.mtime);
  let best = null;
  for (const { p } of files) {
    let doc;
    try { doc = readJson(p); } catch { continue; }
    const groups = Array.isArray(doc && doc.hexs19) ? doc.hexs19 : null;
    if (!groups || !groups.length) continue;
    const have = new Set();
    for (const g of groups) for (const h of g || []) if (h && h.hexId) have.add(h.hexId);
    const coverage = catalogIds.filter((id) => have.has(id)).length;
    if (!best || coverage > best.coverage) best = { doc, path: p, coverage };
    if (coverage === catalogIds.length) break;
  }
  if (!best) return { doc: null, path: null, reason: '未找到可用 h5 hexs19 文件' };
  return best;
}

// MetaTFT 原始 comps_data（cluster_details[Cluster].name 是 Copy Link 的 nav 来源）
function loadMetatftClusters(collectorDir, metatftRawArg) {
  const cands = [];
  if (metatftRawArg) cands.push(path.resolve(metatftRawArg));
  const dir = path.join(collectorDir, 'raw', 'metatft');
  if (exists(dir)) {
    const prefer = ['comps_data.json', 'comps_data.live.json'];
    for (const f of prefer) if (exists(path.join(dir, f))) cands.push(path.join(dir, f));
    for (const f of fs.readdirSync(dir).filter((x) => /^comps_data.*\.json$/i.test(x))) {
      const p = path.join(dir, f);
      if (!cands.includes(p)) cands.push(p);
    }
  }
  for (const p of cands) {
    let doc;
    try { doc = readJson(p); } catch { continue; }
    const clusters = (((doc.results || {}).data || {}).cluster_details) || null;
    if (clusters && Object.keys(clusters).length) return { clusters, path: p };
  }
  return { clusters: null, path: null };
}

/* ---------- A) 原站深链 ---------- */

export function applySourceDeepLinks({ wwwData, collectorDir, metatftRaw, log = () => {} } = {}) {
  const res = { opgg: 0, metatft: 0, metatftDegraded: 0, metatftSkipped: 0, familiesPatched: 0, detailPatched: 0, detailFiles: 0, notes: [] };
  const famPath = path.join(wwwData, 'families.json');
  if (!exists(famPath)) { res.notes.push('families.json 不存在，跳过'); return res; }
  const families = readJson(famPath);

  const METATFT_BASE = 'https://www.metatft.com/comps';
  const SIT_FLAGS = ['situational', 'hero_augment', 'required_emblem', 'hidden_empty'];
  const clusterSituational = (c) => {
    if (!c) return false;
    if (String(c.name_string || '').includes('Augment')) return true;
    const tops = Array.isArray(c.top_itemNames) ? c.top_itemNames : [];
    if (tops.some((t) => t && Number(t.pcnt) >= 0.5 && /emblem/i.test(String(t.itemNames || '')))) return true;
    const cen = Array.isArray(c.centroid) ? c.centroid : [];
    const maxC = cen.reduce((m, x) => Math.max(m, Number(x) || 0), 0);
    return cen.length === 0 || maxC < 1;
  };

  const metatft = loadMetatftClusters(collectorDir, metatftRaw);
  if (!metatft.clusters) res.notes.push('MetaTFT raw comps_data 不存在，跳过 metatft 深链');
  const clusters = metatft.clusters || {};
  const deep = new Map(); // variant_id -> url

  const scan = (variants) => {
    for (const v of variants || []) {
      if (v.source === 'opgg') {
        const id = String(v.source_comp_id || '');
        if (!/^[0-9a-f]{32}$/.test(id)) { res.notes.push(`opgg 非法 comp_id ${v.variant_id}:${id}`); continue; }
        deep.set(v.variant_id, 'https://op.gg/tft/meta-trends/comps/' + id);
        res.opgg++;
      } else if (v.source === 'metatft') {
        if (!metatft.clusters) { res.metatftSkipped++; continue; }
        const c = clusters[String(v.source_comp_id)];
        // 情境/英雄强化/必需纹章/默认隐藏阵容：原站 Copy Link 为 #<nav>，但默认筛选(情境=关)不渲染该行，hash 无法定位展开 → 降级为榜单页
        const sit = v.is_situational === true || v.hero_augment === true ||
          (Array.isArray(v.flags) && v.flags.some((f) => SIT_FLAGS.includes(f))) || clusterSituational(c);
        if (sit) { deep.set(v.variant_id, METATFT_BASE); res.metatftDegraded++; res.metatft++; continue; }
        const nav = c && Array.isArray(c.name) ? c.name.map((x) => x && x.name).filter(Boolean).join('-') : '';
        if (!nav || !/^[A-Za-z0-9_-]+$/.test(nav)) { res.metatftSkipped++; res.notes.push(`metatft 缺 cluster/name ${v.variant_id}:${v.source_comp_id}`); continue; }
        deep.set(v.variant_id, METATFT_BASE + '#' + nav);
        res.metatft++;
      }
    }
  };
  for (const f of families.families || []) scan(f.variants);
  scan(families.unclassified);
  if (!deep.size) { res.notes.push('无 opgg/metatft 变体需处理'); return res; }

  // families.json
  let famChanged = false;
  const patchFam = (variants) => {
    for (const v of variants || []) {
      const u = deep.get(v.variant_id);
      if (u && v.source_url !== u) { v.source_url = u; res.familiesPatched++; famChanged = true; }
    }
  };
  for (const f of families.families || []) patchFam(f.variants);
  patchFam(families.unclassified);
  if (famChanged) writeJsonGz(famPath, families);

  // family/*.json（按 variant_id 映射；只重写有变化的文件）
  const famDir = path.join(wwwData, 'family');
  if (exists(famDir)) {
    for (const fn of fs.readdirSync(famDir).sort()) {
      if (!fn.endsWith('.json')) continue;
      const p = path.join(famDir, fn);
      let j;
      try { j = readJson(p); } catch { continue; }
      let changed = false;
      for (const v of j.variants || []) {
        const u = deep.get(v.variant_id);
        if (u && v.source_url !== u) { v.source_url = u; res.detailPatched++; changed = true; }
      }
      if (changed) { writeJsonGz(p, j); res.detailFiles++; }
    }
  }
  log(`derive.links opgg=${res.opgg} metatft=${res.metatft} (degraded=${res.metatftDegraded}) skipped=${res.metatftSkipped} patched=${res.familiesPatched}+${res.detailPatched}/${res.detailFiles}files`);
  return res;
}

/* ---------- B) 海克斯强化 → 推荐阵容 反向索引 ---------- */

export function buildAugmentLineups({ wwwData, collectorDir, stamp, log = () => {} } = {}) {
  const res = { skipped: null };
  const need = ['catalog.json', 'augments.json', 'families-index.json', 'consensus.json'];
  for (const f of need) if (!exists(path.join(wwwData, f))) { res.skipped = `缺 ${f}`; log('derive.augments skipped: ' + res.skipped); return res; }
  const catalogDoc = readJson(path.join(wwwData, 'catalog.json'));
  const augmentDoc = readJson(path.join(wwwData, 'augments.json'));
  const famIndex = readJson(path.join(wwwData, 'families-index.json'));
  const consensus = readJson(path.join(wwwData, 'consensus.json'));
  const manifest = exists(path.join(wwwData, 'manifest.json')) ? readJson(path.join(wwwData, 'manifest.json')) : {};

  const catalog = catalogDoc.augments || {};
  const catalogIds = Object.keys(catalog);
  if (!catalogIds.length) { res.skipped = 'catalog.augments 为空'; log('derive.augments skipped: ' + res.skipped); return res; }

  const h5 = findH5Source(collectorDir, catalogIds);
  if (!h5.doc) { res.skipped = 'h5 不可用：' + h5.reason; log('derive.augments skipped: ' + res.skipped); return res; }
  const tierOf = new Map();
  const descOf = new Map();
  (h5.doc.hexs19 || []).forEach((group, gi) => {
    for (const h of group || []) {
      if (!h || !h.hexId) continue;
      tierOf.set(h.hexId, gi);
      descOf.set(h.hexId, h.desc || '');
    }
  });
  // 补充档案（ssszhutft.com 核实，如已停用 DA_Retribution 正义报复与 PBE 档案）：回退使用 catalog[id] 的 tier_idx / desc
  for (const id of catalogIds) {
    if (!tierOf.has(id)) {
      const c = catalog[id] || {};
      const ti = Number.isInteger(c.tier_idx) && c.tier_idx >= 0 && c.tier_idx <= 2 ? c.tier_idx : 3;
      tierOf.set(id, ti);
      if (!descOf.has(id)) descOf.set(id, c.desc || '');
    }
  }

  const famMeta = new Map((famIndex.families || []).map((f) => [f.family_id, f]));
  const uncMeta = new Map((famIndex.unclassified || []).map((u) => [u.variant_id, u]));
  const rankByFam = new Map((consensus.ranking || []).map((r) => [r.family_id, r.rank]));

  const augReg = createAugmentRegistry(h5.doc);
  const canonAugKey = (rawKey) => {
    if (!rawKey) return null;
    if (catalog[rawKey]) return rawKey;
    const m = augReg.match(rawKey);
    return m && catalog[m.hexId] ? m.hexId : null;
  };
  const rev = new Map(); // augment hexId -> familyKey -> recs[]
  const revSeenVar = new Set(); // key|variant_id 防同变体异名重复计入
  const unmatched = { entries: 0, keys: new Set(), variants: new Set(), families: new Set() };
  let matchedEntries = 0;
  const addRec = (key, famKey, rec) => {
    const dk = key + '|' + String(rec.variant_id || '');
    if (rec.variant_id && revSeenVar.has(dk)) return false;
    if (rec.variant_id) revSeenVar.add(dk);
    if (!rev.has(key)) rev.set(key, new Map());
    const m = rev.get(key);
    if (!m.has(famKey)) m.set(famKey, []);
    m.get(famKey).push(rec);
    return true;
  };
  for (const fam of augmentDoc.by_family || []) {
    for (const v of fam.variants || []) {
      for (const a of v.augments || []) {
        const key = canonAugKey(a.key);
        if (!key) {
          unmatched.entries++;
          if (a.key) unmatched.keys.add(a.key);
          if (v.variant_id) unmatched.variants.add(v.variant_id);
          unmatched.families.add(fam.family_id);
          continue;
        }
        if (addRec(key, fam.family_id, {
          variant_id: v.variant_id,
          source: v.source,
          source_comp_name: v.source_comp_name || '',
          class: a.class || null,
          stage: a.stage || null,
          stage_source: a.stage_source || null,
          tier: a.tier || null,
        })) matchedEntries++;
      }
    }
  }
  for (const u of augmentDoc.unclassified_variants || []) {
    for (const a of u.augments || []) {
      const key = canonAugKey(a.key);
      if (!key) {
        unmatched.entries++;
        if (a.key) unmatched.keys.add(a.key);
        if (u.variant_id) unmatched.variants.add(u.variant_id);
        continue;
      }
      if (addRec(key, 'UNC:' + u.variant_id, {
        variant_id: u.variant_id,
        source: u.source,
        source_comp_name: u.source_comp_name || '',
        class: a.class || null,
        stage: a.stage || null,
        stage_source: a.stage_source || null,
        tier: a.tier || null,
      })) matchedEntries++;
    }
  }

  const SOURCE_ORDER = ['tftlabs', 'lolchess', 'tftacademy', 'datatft', 'tactics', 'opgg', 'metatft'];
  const srcRank = (s) => { const i = SOURCE_ORDER.indexOf(s); return i < 0 ? SOURCE_ORDER.length : i; };
  const uniqSources = (recs) => [...new Set(recs.map((r) => r.source))].sort((a, b) => srcRank(a) - srcRank(b));

  const familiesOut = {};
  const byAugment = {};
  for (const [key, m] of rev) {
    const arr = [];
    for (const [famKey, recs] of m) {
      const sortedRecs = recs.slice().sort((a, b) =>
        (srcRank(a.source) - srcRank(b.source)) || String(a.variant_id).localeCompare(String(b.variant_id)));
      if (famKey.startsWith('UNC:')) {
        const vid = famKey.slice(4);
        const um = uncMeta.get(vid) || {};
        arr.push({
          family_id: null,
          unclassified: true,
          variant_id: vid,
          display_name: um.name_cn || um.source_comp_name || vid,
          sources: uniqSources(sortedRecs),
          recs: sortedRecs,
        });
        continue;
      }
      const fm = famMeta.get(famKey) || {};
      if (!familiesOut[famKey]) {
        familiesOut[famKey] = {
          display_name: fm.display_name || famKey,
          carry: fm.carry || null,
          ranked: rankByFam.has(famKey),
          rank: rankByFam.has(famKey) ? rankByFam.get(famKey) : null,
        };
      }
      arr.push({ family_id: famKey, sources: uniqSources(sortedRecs), recs: sortedRecs });
    }
    const famRank = (e) => (e.family_id && familiesOut[e.family_id] && familiesOut[e.family_id].rank) || 9999;
    arr.sort((a, b) =>
      ((a.unclassified ? 1 : 0) - (b.unclassified ? 1 : 0)) ||
      (famRank(a) - famRank(b)) ||
      (b.sources.length - a.sources.length) ||
      String(a.family_id || a.variant_id).localeCompare(String(b.family_id || b.variant_id)));
    byAugment[key] = arr;
  }

  const tierOrder = new Map(TIERS.map((t, i) => [t.key, i]));
  const augments = catalogIds.map((id) => {
    const c = catalog[id];
    const nLineups = byAugment[id] ? byAugment[id].length : 0;
    const srcs = new Set();
    let nEntries = 0;
    if (byAugment[id]) for (const e of byAugment[id]) for (const r of e.recs) { nEntries++; srcs.add(r.source); }
    const imgRel = c.img ? 'assets/images/hex2/' + c.img + '.png' : null;
    const imgOk = imgRel && exists(path.join(wwwData, '..', imgRel)) ? imgRel : null;
    return {
      id,
      name_cn: c.name_cn || c.name_en || id,
      name_en: c.name_en || '',
      tier: TIERS[tierOf.get(id)].key,
      rounds: Array.isArray(c.round) ? c.round.slice() : [],
      img: imgOk,
      status: c.status && c.status !== 'active' ? c.status : undefined,
      n_lineups: nLineups,
      n_sources: srcs.size,
      n_entries: nEntries,
    };
  });
  augments.sort((a, b) =>
    (tierOrder.get(a.tier) - tierOrder.get(b.tier)) ||
    (b.n_lineups - a.n_lineups) ||
    String(a.name_cn).localeCompare(String(b.name_cn), 'zh-CN') ||
    String(a.id).localeCompare(String(b.id)));

  const tierCounts = {};
  for (const a of augments) {
    const t = tierCounts[a.tier] || (tierCounts[a.tier] = { n: 0, with_lineups: 0 });
    t.n++;
    if (a.n_lineups > 0) t.with_lineups++;
  }
  const sourcesUsed = [...new Set(Object.values(byAugment).flatMap((arr) => arr.flatMap((e) => e.sources)))]
    .sort((a, b) => srcRank(a) - srcRank(b));
  const counts = {
    augments_total: augments.length,
    with_lineups: augments.filter((a) => a.n_lineups > 0).length,
    without_lineups: augments.filter((a) => a.n_lineups === 0).length,
    lineup_links: Object.values(byAugment).reduce((s, arr) => s + arr.length, 0),
    recommendation_entries: matchedEntries,
    recommendation_variants: new Set(Object.values(byAugment).flatMap((arr) => arr.flatMap((e) => e.recs.map((r) => r.variant_id)))).size,
    recommendation_families: Object.keys(familiesOut).length,
    recommendation_sources: sourcesUsed,
    unclassified_links: Object.values(byAugment).reduce((s, arr) => s + arr.filter((e) => e.unclassified).length, 0),
    unmapped_entries: unmatched.entries,
    unmapped_keys: unmatched.keys.size,
    unmapped_variants: unmatched.variants.size,
    unmapped_families: unmatched.families.size,
  };
  const generatedAt = stamp || new Date().toISOString();
  const activeTiers = TIERS.filter((t) => t.key !== 'archive' || ((tierCounts[t.key] && tierCounts[t.key].n) > 0));
  const indexDoc = {
    generated_at: generatedAt,
    set: catalogDoc.set || 19,
    patch: manifest.latest_patch || (manifest.sources && manifest.sources.opgg && manifest.sources.opgg.patch) || manifest.patch_family || null,
    data_as_of: {
      augments_generated_at: augmentDoc.generated_at || null,
      catalog_generated_at: catalogDoc.generated_at || null,
      manifest_generated_at: manifest.generated_at || null,
    },
    tiers: activeTiers.map((t) => Object.assign({}, t, tierCounts[t.key] || { n: 0, with_lineups: 0 })),
    rounds: [...new Set(augments.flatMap((a) => a.rounds))].sort(),
    counts,
    augments,
  };
  const descriptions = {};
  for (const id of catalogIds) descriptions[id] = descOf.get(id) || '';
  const detailDoc = { generated_at: generatedAt, families: familiesOut, descriptions, by_augment: byAugment };

  writeJsonGz(path.join(wwwData, 'augment-lineups-index.json'), indexDoc);
  writeJsonGz(path.join(wwwData, 'augment-lineups.json'), detailDoc);
  log(`derive.augments total=${counts.augments_total} with_lineups=${counts.with_lineups} entries=${matchedEntries} families=${counts.recommendation_families}`);
  return { counts, generated_at: generatedAt, skipped: null };
}

/* ---------- B2) 7 级大羁绊阵容命名 ---------- */
// 「大羁绊 + 强力单卡」型阵容（7 五杀/离子/海之歌/心之钢/摇滚恶魔、6 主宰/护卫/法师/舞者/主唱/古典乐、
// 5 真实伤害/天才/高能流行/非主流 等，以及 K/DA）不硬套「主C · 羁绊」家族名，按数据站常见写法改为
// 「<档位> 羁绊 · 主C」或「K/DA · 主C」。
// 识别依据：h5 traits 的最高档位 >=5 + 棋盘单位羁绊计数 / 源站 traits 计数（容 1 个纹章）；
// 7 档以上的羁绊取 7 档为门槛（10 档离子火花仍显示 7 档前缀）；K/DA 按「单位数 >=5 或 源站计数 >=7」。

function loadH5TraitInfo(collectorDir) {
  const dir = path.join(collectorDir, 'raw', 'datatft', '_source');
  if (!exists(dir)) return null;
  const files = fs.readdirSync(dir)
    .filter((f) => /^h5-data-cn-19.*\.json$/i.test(f))
    .map((f) => { const p = path.join(dir, f); let mtime = 0; try { mtime = fs.statSync(p).mtimeMs; } catch {} return { p, mtime }; })
    .sort((a, b) => b.mtime - a.mtime);
  for (const { p } of files) {
    let doc;
    try { doc = readJson(p); } catch { continue; }
    if (!Array.isArray(doc.races19) || !Array.isArray(doc.jobs19) || !Array.isArray(doc.heros19)) continue;
    const bigTraits = {};
    for (const r of [...doc.races19, ...doc.jobs19]) {
      const cn = r && r.searchNames && r.searchNames.CN && r.searchNames.CN[0];
      if (!cn) continue;
      const levels = (r.level || []).map((l) => l && l.level).filter((x) => typeof x === 'number');
      const max = levels.length ? Math.max(...levels) : 0;
      if (max >= 5) {
        const starBased = cn === 'K/DA';
        const target = starBased ? 7 : (max >= 7 ? 7 : max);
        bigTraits[cn] = {
          name_cn: cn,
          name_en: (r.searchNames && r.searchNames.US && r.searchNames.US[0]) || '',
          max_level: max,
          breakpoint: target,
          star_based: starBased,
          label_prefix: starBased ? '' : (target + ' '),
        };
      }
    }
    const unitTraits = new Map();
    for (const u of doc.heros19) {
      const id = Number(u && u.chessId);
      if (!Number.isFinite(id)) continue;
      unitTraits.set(id, [...(u.races || []), ...(u.jobs || [])]);
    }
    return { bigTraits, unitTraits };
  }
  return null;
}

export function applyVerticalLabels({ wwwData, collectorDir = HERE, log = () => {} } = {}) {
  const res = { families: 0, variants: 0, files: 0 };
  const famPath = path.join(wwwData, 'families.json');
  if (!exists(famPath)) { log('derive.vertical skipped: families.json 不存在'); return res; }
  const h5 = loadH5TraitInfo(collectorDir);
  if (!h5 || !Object.keys(h5.bigTraits).length) { log('derive.vertical skipped: h5 traits 不可用'); return res; }
  const bigTraits = h5.bigTraits;
  const catDoc = exists(path.join(wwwData, 'catalog.json')) ? readJson(path.join(wwwData, 'catalog.json')) : null;
  const traitKeyByName = {};
  if (catDoc && catDoc.traits) for (const [k, t] of Object.entries(catDoc.traits)) if (t && t.name_cn) traitKeyByName[t.name_cn] = k;
  const unitChessId = new Map();
  if (catDoc && catDoc.units) for (const [k, u] of Object.entries(catDoc.units)) if (u && u.chessId != null) unitChessId.set(k, Number(u.chessId));

  const cnNum = { 5: '五', 6: '六', 7: '七' };
  const hasHint = (nameStr, target) => {
    const re = new RegExp('(?:^|[^0-9])' + target + '(?:[^0-9]|$)|' + (cnNum[target] || String(target)) + '|纹章|emblem', 'i');
    return re.test(nameStr);
  };
  const detectVertical = (v, primaryName) => {
    const rosterCounts = {};
    for (const u of v.roster || []) {
      if (!u) continue;
      const cid = u.chessId != null ? Number(u.chessId) : Number(unitChessId.get(u.unit_key));
      if (!Number.isFinite(cid)) continue;
      for (const n of h5.unitTraits.get(cid) || []) if (bigTraits[n]) rosterCounts[n] = (rosterCounts[n] || 0) + 1;
    }
    const sourceCounts = {};
    for (const t of v.traits || []) {
      if (!t) continue;
      let name = t.name_cn || t.name || '';
      if (!bigTraits[name] && t.key && catDoc && catDoc.traits && catDoc.traits[t.key]) name = catDoc.traits[t.key].name_cn || name;
      if (bigTraits[name]) sourceCounts[name] = Math.max(sourceCounts[name] || 0, Number(t.count) || 0);
    }
    const sourceName = String(v.source_comp_name || '');
    let best = null;
    for (const [name, info] of Object.entries(bigTraits)) {
      const rc = rosterCounts[name] || 0;
      const sc = sourceCounts[name] || 0;
      const eff = Math.max(rc, sc);
      const ok = info.star_based ? (rc >= 5 || sc >= 7) : (eff >= info.breakpoint || (eff >= info.breakpoint - 1 && hasHint(sourceName, info.breakpoint)));
      if (!ok) continue;
      const score = (name === primaryName ? 10000 : 0) + eff * 10 + rc;
      if (!best || score > best.score) best = { name, info, rc, sc, eff, score };
    }
    if (!best) return null;
    return {
      key: traitKeyByName[best.name] || null,
      name_cn: best.name,
      name_en: best.info.name_en || '',
      breakpoint: best.info.breakpoint,
      star_based: !!best.info.star_based,
      label_prefix: typeof best.info.label_prefix === 'string' ? best.info.label_prefix : (best.info.breakpoint + ' '),
      roster_count: best.rc,
      source_count: best.sc,
      effective_count: best.eff,
    };
  };

  const famDoc = readJson(famPath);
  const famDisplay = new Map();   // family_id -> new display_name
  const varUpdates = new Map();   // variant_id -> { name_cn, vertical_trait }
  let changedFam = false;
  const processVariant = (v, carryName, primaryName) => {
    const vt = detectVertical(v, primaryName);
    const prevVt = v.vertical_trait || null;
    if (vt) {
      v.vertical_trait = vt;
      const newName = (vt.label_prefix || '') + vt.name_cn + (carryName ? ' · ' + carryName : '');
      if (v.name_cn !== newName) { v.name_cn = newName; changedFam = true; }
      if (JSON.stringify(prevVt) !== JSON.stringify(vt)) changedFam = true;
      varUpdates.set(v.variant_id, { name_cn: newName, vertical_trait: vt });
      res.variants++;
    } else {
      if ('vertical_trait' in v) { delete v.vertical_trait; changedFam = true; }
      varUpdates.set(v.variant_id, { name_cn: v.name_cn || null, vertical_trait: null });
    }
  };
  for (const f of famDoc.families || []) {
    const carryName = (f.carry && (f.carry.name || f.carry.name_cn)) || '';
    const primaryName = f.primary_trait && f.primary_trait.name;
    let hasVerticalPrimary = false;
    for (const v of f.variants || []) {
      processVariant(v, carryName, primaryName);
      if (v.vertical_trait && primaryName && v.vertical_trait.name_cn === primaryName) hasVerticalPrimary = true;
    }
    if (primaryName && bigTraits[primaryName] && hasVerticalPrimary) {
      const newDisplay = (bigTraits[primaryName].label_prefix || '') + primaryName + (carryName ? ' · ' + carryName : '');
      if (f.display_name !== newDisplay) { f.display_name = newDisplay; changedFam = true; }
      famDisplay.set(f.family_id, newDisplay);
      res.families++;
    } else {
      famDisplay.set(f.family_id, f.display_name);
    }
  }
  for (const v of famDoc.unclassified || []) processVariant(v, '', null);
  if (changedFam) writeJsonGz(famPath, famDoc);

  // 家族详情 family/*.json：同步变体 name_cn / vertical_trait
  const famDir = path.join(wwwData, 'family');
  if (exists(famDir)) {
    for (const fn of fs.readdirSync(famDir).sort()) {
      if (!fn.endsWith('.json')) continue;
      const fp = path.join(famDir, fn);
      let j;
      try { j = readJson(fp); } catch { continue; }
      let changed = false;
      for (const v of j.variants || []) {
        const u = varUpdates.get(v.variant_id);
        if (!u) continue;
        if (u.vertical_trait) {
          if (v.name_cn !== u.name_cn) { v.name_cn = u.name_cn; changed = true; }
          if (JSON.stringify(v.vertical_trait || null) !== JSON.stringify(u.vertical_trait)) { v.vertical_trait = u.vertical_trait; changed = true; }
        } else if ('vertical_trait' in v) { delete v.vertical_trait; changed = true; }
      }
      if (changed) { writeJsonGz(fp, j); res.files++; }
    }
  }

  // families-index.json：家族 display_name + 变体摘要 name_cn
  const patchFamRef = (obj) => {
    if (!obj || typeof obj !== 'object') return false;
    const nd = obj.family_id && famDisplay.get(obj.family_id);
    if (nd && obj.display_name && obj.display_name !== nd) { obj.display_name = nd; return true; }
    return false;
  };
  const patchVariantRef = (obj) => {
    if (!obj || typeof obj !== 'object' || !obj.variant_id) return false;
    const u = varUpdates.get(obj.variant_id);
    if (u && u.vertical_trait && obj.name_cn !== u.name_cn) { obj.name_cn = u.name_cn; return true; }
    return false;
  };
  const fiPath = path.join(wwwData, 'families-index.json');
  if (exists(fiPath)) {
    const fi = readJson(fiPath);
    let changed = false;
    for (const f of fi.families || []) {
      const nd = famDisplay.get(f.family_id);
      if (nd && f.display_name !== nd) { f.display_name = nd; changed = true; }
      for (const v of f.variants || []) if (patchVariantRef(v)) changed = true;
    }
    for (const u of fi.unclassified || []) if (patchVariantRef(u)) changed = true;
    if (changed) writeJsonGz(fiPath, fi);
  }

  // consensus.json：ranking + excluded_* 的家族 display_name
  const conPath = path.join(wwwData, 'consensus.json');
  if (exists(conPath)) {
    const con = readJson(conPath);
    let changed = false;
    for (const key of ['ranking', 'excluded_low_sample', 'excluded_anomaly', 'excluded_no_metrics', 'excluded_unaccounted']) {
      for (const row of con[key] || []) if (patchFamRef(row)) changed = true;
    }
    if (changed) writeJsonGz(conPath, con);
  }

  // divergence.json：pairs / side_by_side 等里的家族 display_name（递归）
  const divPath = path.join(wwwData, 'divergence.json');
  if (exists(divPath)) {
    const div = readJson(divPath);
    let changed = false;
    const walk = (node) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) { for (const x of node) walk(x); return; }
      if (patchFamRef(node)) changed = true;
      for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v);
    };
    walk(div);
    if (changed) writeJsonGz(divPath, div);
  }

  // augments.json：by_family[].display_name
  const augPath = path.join(wwwData, 'augments.json');
  if (exists(augPath)) {
    const aug = readJson(augPath);
    let changed = false;
    for (const fam of aug.by_family || []) if (patchFamRef(fam)) changed = true;
    if (changed) writeJsonGz(augPath, aug);
  }

  log(`derive.vertical families=${res.families} variants=${res.variants} detail_files=${res.files}`);
  return res;
}

/* ---------- C) 家族/变体数据一致性校验 ---------- */

export function validateFamilies({ wwwData, log = () => {} } = {}) {
  const report = { checked_at: new Date().toISOString(), skipped: null, ok: false, counts: {}, samples: {} };
  const famPath = path.join(wwwData, 'families.json');
  const catPath = path.join(wwwData, 'catalog.json');
  if (!exists(famPath)) { report.skipped = 'families.json 不存在'; return report; }
  let famDoc, catDoc = null;
  try { famDoc = readJson(famPath); } catch (e) { report.skipped = 'families.json 解析失败: ' + e.message; return report; }
  if (exists(catPath)) { try { catDoc = readJson(catPath); } catch { /* ignore */ } }
  const unitKeys = catDoc && catDoc.units ? new Set(Object.keys(catDoc.units)) : null;
  const traitKeys = catDoc && catDoc.traits ? new Set(Object.keys(catDoc.traits)) : null;
  const counts = {
    families: 0, variants: 0, unclassified: 0,
    bad_unit: 0, dup_unit: 0, missing_carry: 0, unknown_trait: 0,
    win_gt_top4: 0, invalid_metric: 0, roster_outlier: 0, cross_source_outliers: 0,
  };
  const sample = (k, x) => { const arr = report.samples[k] || (report.samples[k] = []); if (arr.length < 20) arr.push(x); };
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const checkVariant = (v, carryKey) => {
    counts.variants++;
    const roster = Array.isArray(v.roster) ? v.roster : [];
    const keys = roster.map((u) => u && u.unit_key).filter(Boolean);
    if (keys.length !== roster.length) { counts.bad_unit++; sample('bad_unit', { variant_id: v.variant_id, source: v.source, reason: 'missing unit_key' }); }
    if (unitKeys) {
      const bad = keys.filter((k) => !unitKeys.has(k));
      if (bad.length) { counts.bad_unit++; sample('bad_unit', { variant_id: v.variant_id, source: v.source, units: bad }); }
    }
    if (new Set(keys).size !== keys.length) {
      counts.dup_unit++;
      sample('dup_unit', { variant_id: v.variant_id, source: v.source, dups: [...new Set(keys.filter((k, i) => keys.indexOf(k) !== i))] });
    }
    if (roster.length < 5 || roster.length > 10) {
      counts.roster_outlier++;
      sample('roster_outlier', { variant_id: v.variant_id, source: v.source, size: roster.length });
    }
    if (carryKey && !keys.includes(carryKey)) {
      counts.missing_carry++;
      sample('missing_carry', { variant_id: v.variant_id, source: v.source, carry: carryKey });
    }
    if (traitKeys) {
      const badT = (v.traits || []).map((t) => t && t.key).filter((k) => k && !traitKeys.has(k));
      if (badT.length) { counts.unknown_trait++; sample('unknown_trait', { variant_id: v.variant_id, source: v.source, traits: badT }); }
    }
    const m = v.metrics || {};
    const badM = [];
    if (m.avg_place != null && (!isNum(m.avg_place) || m.avg_place < 1 || m.avg_place > 8)) badM.push('avg_place');
    for (const k of ['top4_rate', 'win_rate']) if (m[k] != null && (!isNum(m[k]) || m[k] < 0 || m[k] > 100)) badM.push(k);
    if (m.pick_rate != null && (!isNum(m.pick_rate) || m.pick_rate < 0)) badM.push('pick_rate');
    if (badM.length) { counts.invalid_metric++; sample('invalid_metric', { variant_id: v.variant_id, source: v.source, fields: badM }); }
    if (isNum(m.win_rate) && isNum(m.top4_rate) && m.win_rate > m.top4_rate + 1e-9) {
      counts.win_gt_top4++;
      sample('win_gt_top4', { variant_id: v.variant_id, source: v.source, win: m.win_rate, top4: m.top4_rate });
    }
  };
  for (const f of famDoc.families || []) {
    counts.families++;
    const carryKey = f.carry && f.carry.unit_key;
    const vs = f.variants || [];
    const sets = vs.map((v) => new Set((v.roster || []).map((u) => u && u.unit_key).filter(Boolean)));
    if (vs.length >= 2) {
      for (let i = 0; i < vs.length; i++) {
        let best = 0;
        for (let j = 0; j < vs.length; j++) {
          if (i === j) continue;
          const a = sets[i], b = sets[j];
          const inter = [...a].filter((x) => b.has(x)).length;
          const uni = new Set([...a, ...b]).size;
          const jac = uni ? inter / uni : 0;
          if (jac > best) best = jac;
        }
        if (sets[i].size && best < 0.5) {
          counts.cross_source_outliers++;
          sample('cross_source_outlier', { family_id: f.family_id, display_name: f.display_name, variant_id: vs[i].variant_id, source: vs[i].source, best_jaccard: Math.round(best * 100) / 100 });
        }
      }
    }
    for (const v of vs) checkVariant(v, carryKey);
  }
  for (const v of famDoc.unclassified || []) { counts.unclassified++; checkVariant(v, null); }
  report.counts = counts;
  report.ok = counts.bad_unit === 0 && counts.dup_unit === 0 && counts.missing_carry === 0 && counts.unknown_trait === 0 && counts.win_gt_top4 === 0 && counts.invalid_metric === 0;
  log(`derive.validate ok=${report.ok} families=${counts.families} variants=${counts.variants} bad_unit=${counts.bad_unit} dup_unit=${counts.dup_unit} missing_carry=${counts.missing_carry} unknown_trait=${counts.unknown_trait} win_gt_top4=${counts.win_gt_top4} invalid_metric=${counts.invalid_metric} roster_outlier=${counts.roster_outlier} cross_source_outlier=${counts.cross_source_outliers}`);
  return report;
}

/* ---------- 组合入口 ---------- */

export function deriveAll({ wwwData, collectorDir = HERE, metatftRaw, stamp, log = console.log } = {}) {
  const wd = normalizeWwwData(wwwData) || defaultWwwData(collectorDir);
  const out = { wwwData: wd, links: null, augment_lineups: null };
  try {
    out.links = applySourceDeepLinks({ wwwData: wd, collectorDir, metatftRaw, log });
  } catch (e) {
    out.links = { error: String((e && e.stack) || e) };
    log('derive.links failed: ' + ((e && e.message) || e));
  }
  try {
    out.vertical_labels = applyVerticalLabels({ wwwData: wd, collectorDir, log });
  } catch (e) {
    out.vertical_labels = { error: String((e && e.stack) || e) };
    log('derive.vertical failed: ' + ((e && e.message) || e));
  }
  try {
    out.augment_lineups = buildAugmentLineups({ wwwData: wd, collectorDir, stamp, log });
  } catch (e) {
    out.augment_lineups = { skipped: null, error: String((e && e.stack) || e) };
    log('derive.augments failed: ' + ((e && e.message) || e));
  }
  try {
    out.validation = validateFamilies({ wwwData: wd, log });
  } catch (e) {
    out.validation = { skipped: null, error: String((e && e.stack) || e) };
    log('derive.validate failed: ' + ((e && e.message) || e));
  }
  try {
    out.opening_tree = buildOpeningTree({ wwwData: wd, collectorDir, log });
  } catch (e) {
    out.opening_tree = { error: String((e && e.stack) || e) };
    log('derive.opening_tree failed: ' + ((e && e.message) || e));
  }
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const argOf = (name) => { const hit = args.find((a) => a.startsWith(`--${name}=`)); return hit ? hit.slice(name.length + 3) : undefined; };
  const res = deriveAll({
    wwwData: argOf('www'),
    collectorDir: argOf('collector') ? path.resolve(argOf('collector')) : HERE,
    metatftRaw: argOf('metatft-raw'),
  });
  console.log('derive ok', JSON.stringify(res));
}
