// split.mjs — 从 SQLite 查询生成拆分载荷（families-index + 每家族一文件）+ 全站 .gz
//
// 目标（2C2G / 3Mbps）：首屏只拿 families-index.json（不含 roster/装备/强化），
// 家族详情按需拉 family/<family_id>.json。数值全部来自库内行，可独立复算：
//   node collector/build.mjs   （引擎产出 7 个 JSON → ingest → 本文件查询落拆分载荷 → .gz）
//
// 与 www/data/families.json 的关系：families.json 保持原样兼容；拆分载荷是同一批
// variants 的子集投影（families-index 去掉 roster/traits/items_resolved/augments，
// family 文件反向只留 roster/traits/positioning），字段值逐项相等，见 REPORT 的 diff 校验。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.mjs';
import { deriveAll } from './derive.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE_ROOT = path.resolve(HERE, '..');
const WWW = path.join(SITE_ROOT, 'www');
const WWW_DATA = path.join(WWW, 'data');
const FAMILY_DIR = path.join(WWW_DATA, 'family');
const writeJson = (p, obj) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(obj), 'utf8'); };
const parse = (s, dflt = null) => { try { return s == null ? dflt : JSON.parse(s); } catch { return dflt; } };

const VARIANT_COLS = `v.variant_id, v.source, v.source_comp_id, v.source_comp_name, v.name_cn,
  v.patch, v.region, v.tier, v.window, v.cohort, v.queue, v.sample_size,
  v.pick_rate_basis, v.curated_tier, v.team_code, v.team_code_basis, v.team_code_note,
  v.flags_json, v.snapshot_at, v.reason,
  v.is_situational, v.situational_reason, v.has_duplicate_units, v.adj_avg_place, v.effective_n, v.effective_n_basis,
  m.avg_place, m.top4_rate, m.win_rate, m.pick_rate`;

function variantObj(r) {
  return {
    variant_id: r.variant_id,
    source: r.source,
    source_comp_id: r.source_comp_id,
    source_comp_name: r.source_comp_name,
    name_cn: r.name_cn,
    patch: r.patch,
    region: r.region,
    tier: r.tier,
    window: r.window,
    cohort: r.cohort,
    queue: r.queue,
    sample_size: r.sample_size,
    metrics: { avg_place: r.avg_place, top4_rate: r.top4_rate, win_rate: r.win_rate, pick_rate: r.pick_rate },
    pick_rate_basis: r.pick_rate_basis,
    curated_tier: r.curated_tier,
    team_code: r.team_code,
    team_code_basis: r.team_code_basis,
    team_code_note: r.team_code_note,
    flags: parse(r.flags_json, []),
    is_situational: !!r.is_situational,
    situational_reason: r.situational_reason || null,
    has_duplicate_units: !!r.has_duplicate_units,
    adj_avg_place: r.adj_avg_place ?? null,
    effective_n: r.effective_n ?? null,
    effective_n_basis: r.effective_n_basis || null,
    snapshot_at: r.snapshot_at,
  };
}

export function buildSplit({ db, stamp }) {
  const unitIcon = new Map(db.prepare('SELECT unit_key, icon FROM unit_map').all().map((u) => [u.unit_key, u.icon]));
  const variantsOf = db.prepare(`SELECT ${VARIANT_COLS} FROM variants v LEFT JOIN metrics m ON m.variant_id = v.variant_id
    WHERE v.family_id = ? ORDER BY v.sort_no`);
  const allUnclassified = db.prepare(`SELECT ${VARIANT_COLS} FROM variants v LEFT JOIN metrics m ON m.variant_id = v.variant_id
    WHERE v.unclassified = 1 ORDER BY v.variant_id`).all();

  const famRows = db.prepare('SELECT * FROM families ORDER BY family_id').all();
  const families = famRows.map((f) => ({
    family_id: f.family_id,
    display_name: f.display_name,
    carry: { name: f.carry_name, cost: f.carry_cost, icon: unitIcon.get(f.carry_unit_key) ?? null },
    primary_trait: { name: f.primary_trait_name, icon: f.primary_trait_icon ?? null },
    sources: parse(f.sources_json, []),
    variant_count: f.variant_count,
    consensus: parse(f.consensus_json, null),
    variants: variantsOf.all(f.family_id).map(variantObj),
  }));

  const unclassified = allUnclassified.map((r) => ({ ...variantObj(r), family_id: 'UNCLASSIFIED', reason: r.reason }));

  const dbCount = (sql, ...args) => db.prepare(sql).get(...args).c;
  const nameCounts = new Map();
  for (const f of families) nameCounts.set(f.display_name, (nameCounts.get(f.display_name) || 0) + 1);
  const dupNames = [...nameCounts.entries()].filter(([, c]) => c > 1).map(([n, c]) => ({ display_name: n, families: c }));

  const counts = {
    observations: dbCount("SELECT count(*) c FROM observations WHERE batch = 'main_tree'"),
    observations_all: dbCount('SELECT count(*) c FROM observations'),
    observations_regions: dbCount("SELECT count(*) c FROM observations WHERE batch = 'opgg_regions'"),
    families: families.length,
    variants: dbCount('SELECT count(*) c FROM variants WHERE unclassified = 0'),
    unclassified: unclassified.length,
    distinct_carry: dbCount('SELECT count(DISTINCT carry_unit_key) c FROM families'),
    multi_variant_families: dbCount('SELECT count(*) c FROM families WHERE variant_count >= 2'),
    display_name_duplicates: dupNames.length,
    duplicate_display_names: dupNames,
    family_files: families.length + 1,
  };

  const index = { generated_at: stamp, counts, families, unclassified };
  writeJson(path.join(WWW_DATA, 'families-index.json'), index);

  // 每家族一文件（含 UNCLASSIFIED）
  fs.mkdirSync(FAMILY_DIR, { recursive: true });
  const expected = new Set(['UNCLASSIFIED.json']);
  const writeFamily = (familyId, rows) => {
    const variants = rows.map((r) => {
      const roster = parse(r.roster_json, []).map((u, idx) => ({
        chessId: u.chessId ?? null,
        unit_key: u.unit_key ?? null,
        name: u.name ?? null,
        cost: u.cost ?? null,
        star: u.star ?? null,
        slot_index: Number.isInteger(u.slot_index) ? u.slot_index : idx,
        icon: u.unit_key ? (unitIcon.get(u.unit_key) ?? null) : null,
        items: (u.items || []).slice(),
        items_resolved: (u.items_resolved || []).map((it) => ({
          raw: it.raw ?? null, raw_key: it.raw_key ?? null, name_cn: it.name_cn ?? null,
          equipId: it.equipId ?? null, icon: it.icon ?? null, evidence: it.evidence ?? null,
        })),
      }));
      const traits = parse(r.traits_json, []).map((t) => ({ key: t.key, name: t.name, name_en: t.name_en, count: t.count }));
      return {
        variant_id: r.variant_id, source: r.source, source_url: r.source_url,
        patch: r.patch ?? null,
        is_situational: !!r.is_situational, situational_reason: r.situational_reason || null,
        has_duplicate_units: !!r.has_duplicate_units,
        team_code: r.team_code ?? null, team_code_basis: r.team_code_basis ?? null, team_code_note: r.team_code_note ?? null,
        adj_avg_place: r.adj_avg_place ?? null, effective_n: r.effective_n ?? null,
        roster, traits, positioning: parse(r.positioning_json, null),
      };
    });
    const file = `${familyId}.json`;
    expected.add(file);
    const p = path.join(FAMILY_DIR, file);
    writeJson(p, { family_id: familyId, variants });
    return fs.statSync(p).size;
  };

  let familyBytes = 0, familyFiles = 0;
  for (const f of famRows) {
    const rows = db.prepare(`SELECT * FROM variants WHERE family_id = ? ORDER BY sort_no`).all(f.family_id);
    familyBytes += writeFamily(f.family_id, rows);
    familyFiles++;
  }
  const uRows = db.prepare(`SELECT * FROM variants WHERE unclassified = 1 ORDER BY variant_id`).all();
  familyBytes += writeFamily('UNCLASSIFIED', uRows);
  familyFiles++;

  for (const f of fs.readdirSync(FAMILY_DIR)) {
    if (f.endsWith('.json') && !expected.has(f)) fs.unlinkSync(path.join(FAMILY_DIR, f));
  }

  // 派生数据（每晚 build 自动生成）：原站深链 + 强化→阵容反向索引 + 开局定阵多源树
  let deriveRes = null;
  try {
    deriveRes = deriveAll({ wwwData: WWW_DATA, collectorDir: HERE, stamp, log: () => {} });
    const dl = deriveRes.links || {}, da = deriveRes.augment_lineups || {}, ot = deriveRes.opening_tree || {};
    console.log('derive ok', JSON.stringify({
      links: dl.error ? { error: dl.error } : { opgg: dl.opgg, metatft: dl.metatft, patched: (dl.familiesPatched || 0) + (dl.detailPatched || 0), files: dl.detailFiles, skipped: dl.metatftSkipped, notes: dl.notes },
      augment_lineups: da.error ? { error: da.error } : (da.counts ? { total: da.counts.augments_total, with_lineups: da.counts.with_lineups, entries: da.counts.recommendation_entries, families: da.counts.recommendation_families } : { skipped: da.skipped }),
      opening_tree: ot.error ? { error: ot.error } : { branches: ot.branches, conditions: ot.conditions, comps: ot.comps, families: ot.families, multi_source_comps: ot.multi_source_comps, comps_by_source: ot.comps_by_source },
      validation: deriveRes.validation && !deriveRes.validation.skipped ? { ok: deriveRes.validation.ok, errors: (deriveRes.validation.errors || []).length } : deriveRes.validation,
    }));
  } catch (e) {
    deriveRes = { error: String((e && e.stack) || e) };
    console.error('deriveAll failed:', deriveRes.error);
  }

  const indexPath = path.join(WWW_DATA, 'families-index.json');
  return {
    index_bytes: fs.statSync(indexPath).size,
    index_bytes_pretty: Buffer.byteLength(JSON.stringify(index)),
    family_files: familyFiles,
    family_avg_bytes: Math.round(familyBytes / familyFiles),
    counts,
    derive: deriveRes,
  };
}

// ---------- .gz（nginx gzip_static） ----------
function walkJson(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walkJson(p));
    else if (e.name.endsWith('.json')) out.push(p);
  }
  return out;
}

export function gzipWww() {
  const targets = [
    ...walkJson(WWW_DATA),
    ...fs.readdirSync(WWW).filter((f) => f.endsWith('.html')).map((f) => path.join(WWW, f)),
    ...fs.readdirSync(path.join(WWW, 'assets')).filter((f) => f.endsWith('.js') || f.endsWith('.css')).map((f) => path.join(WWW, 'assets', f)),
    path.join(WWW, 'favicon.svg'),
  ].filter((p) => fs.existsSync(p));
  const generated = [], skipped = [];
  let gzBytes = 0, srcBytes = 0;
  for (const src of targets) {
    const gz = src + '.gz';
    const st = fs.statSync(src);
    srcBytes += st.size;
    let fresh = false;
    if (fs.existsSync(gz)) {
      const g = fs.statSync(gz);
      fresh = false;
    }
    if (!fresh) fs.writeFileSync(gz, zlib.gzipSync(fs.readFileSync(src), { level: 9 }));
    gzBytes += fs.statSync(gz).size;
    (fresh ? skipped : generated).push(path.relative(SITE_ROOT, src).replace(/\\/g, '/'));
  }
  return { files: targets.length, generated: generated.length, skipped: skipped.length, src_bytes: srcBytes, gz_bytes: gzBytes, generated_list: generated };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.includes('--gzip')) {
    console.log('gzip', JSON.stringify({ ...gzipWww(), generated_list: undefined }));
  } else {
    const db = openDb();
    const res = buildSplit({ db, stamp: new Date().toISOString() });
    db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    db.close();
    const gz = gzipWww();
    console.log('split from db ok', JSON.stringify({ ...res, gzip: { files: gz.files, generated: gz.generated, skipped: gz.skipped, gz_bytes: gz.gz_bytes } }));
  }
}