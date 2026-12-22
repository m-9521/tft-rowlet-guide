// ingest.mjs — 把已落盘的 normalized/*.json + mapping.json + catalog/* + build 产物
// 幂等 ingest 进 SQLite（collector/tft.db）。不访问网络，只读本地文件。
//
// 用法:
//   node collector/ingest.mjs            # 独立重放（读现有文件，重建库内数据表）
//   import { ingest } from './ingest.mjs'（build.mjs 在写完 7 个 JSON 后调用）
//
// 幂等策略：所有数据表按主键 upsert，随后删除本轮未触达的行（ingested_run != 本次 run_id）。
// 因此重跑不会重复，源行减少时库也会同步收缩。runs / snapshots 是运行日志，按运行追加。
//
// 事实边界：
//   - normalized/augments.json 是 tftlabs 强化补充文件，其条目已并入 families.json 的
//     variant.augments；因此只登记进 snapshots，不另建行（入库的 augments 以 variant 为键）。
//   - variants.positioning_json 仅 tftlabs 有（raw/tftlabs/comps.json 的 board_json hex）；
//     其余源留 null。棋盘 championKey 经 mapping.unit_aliases 对齐到 roster 的 DA_* key，
//     任一处对不上整条置 null，不猜位置。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openDb, DB_PATH, TABLE_NAMES } from './db.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const SITE_ROOT = path.resolve(HERE, '..');
const WWW_DATA = path.join(SITE_ROOT, 'www', 'data');
const rel = (p) => path.relative(SITE_ROOT, p).replace(/\\/g, '/');
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => { try { return fs.existsSync(p); } catch { return false; } };
const sha256 = (p) => crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const nil = (v) => (v === undefined ? null : v);
const j = (v) => JSON.stringify(v ?? null);

function upsertMany(db, table, cols, rows, pk, runCol, runId) {
  if (!rows.length) return 0;
  const sql = `INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})` +
    ` ON CONFLICT(${pk.join(',')}) DO UPDATE SET ` +
    cols.filter((c) => !pk.includes(c)).map((c) => `${c}=excluded.${c}`).join(', ');
  const st = db.prepare(sql);
  for (const r of rows) st.run(...cols.map((c) => nil(r[c])));
  db.prepare(`DELETE FROM ${table} WHERE ${runCol} <> ?`).run(runId);
  return rows.length;
}

function fileSnap(p, { source, kind, rows = null, snapshotAt = null, patch = null, runId }) {
  if (!exists(p)) return null;
  const st = fs.statSync(p);
  return {
    run_id: runId, source, file: rel(p), sha256: sha256(p), bytes: st.size,
    mtime: st.mtime.toISOString(), snapshot_at: snapshotAt, rows, patch, kind,
  };
}

function boardHexes() {
  const out = new Map();
  const p = path.join(HERE, 'raw', 'tftlabs', 'comps.json');
  if (!exists(p)) return out;
  for (const c of readJson(p)) {
    if (!c.board_json || String(c.board_json).startsWith('$')) continue;
    let board;
    try { board = JSON.parse(c.board_json); } catch { continue; }
    if (!Array.isArray(board)) continue;
    out.set(String(c.slug), board);
  }
  return out;
}

function positioningFor(variant, boardMap, alias) {
  const roster = Array.isArray(variant.roster) ? variant.roster : [];
  const normHex = (u) => {
    if (u && u.hex && Number.isInteger(u.hex.row) && Number.isInteger(u.hex.col)) return { row: u.hex.row, col: u.hex.col };
    if (u && Number.isInteger(u.row) && Number.isInteger(u.col)) return { row: u.row, col: u.col };
    return null;
  };
  const validHex = (h) => h && h.row >= 0 && h.row < 4 && h.col >= 0 && h.col < 7;
  const findSlot = (unitKey, chessId, claimed) => {
    for (let i = 0; i < roster.length; i++) {
      if (claimed.has(i)) continue;
      const r = roster[i];
      if ((unitKey && r.unit_key === unitKey) || (chessId != null && r.chessId != null && String(r.chessId) === String(chessId))) return i;
    }
    return null;
  };
  if (variant.positioning && Array.isArray(variant.positioning.units) && variant.positioning.units.length) {
    const claimed = new Set();
    const units = [];
    for (const u of variant.positioning.units) {
      const hex = normHex(u);
      if (!validHex(hex)) continue;
      let slot = null;
      if (Number.isInteger(u.slot_index)) {
        const r = roster[u.slot_index];
        const matches = r && ((u.unit_key && r.unit_key === u.unit_key) || (u.chessId != null && r.chessId != null && String(u.chessId) === String(r.chessId)));
        if (matches && !claimed.has(u.slot_index)) slot = u.slot_index;
      }
      if (slot == null) slot = findSlot(u.unit_key, u.chessId, claimed);
      if (slot != null) claimed.add(slot);
      const r = slot != null ? roster[slot] : null;
      const star = u.star ?? r?.star ?? null;
      const items = Array.isArray(u.items) ? u.items.slice() : (Array.isArray(r?.items) ? r.items.slice() : []);
      units.push({
        unit_key: u.unit_key ?? r?.unit_key ?? null,
        chessId: u.chessId ?? r?.chessId ?? null,
        ...(slot != null ? { slot_index: slot } : {}),
        star,
        items,
        hex,
      });
    }
    if (units.length) return { basis: variant.positioning.basis || (variant.source + '_board_hex'), units };
  }
  if (variant.source !== 'tftlabs') return null;
  const board = boardMap.get(String(variant.source_comp_id));
  if (!board || board.length !== roster.length) return null;
  const canon = (k) => (k == null ? null : (alias[k] || k));
  const aligned = roster.every((u, i) => canon(board[i]?.championKey) === u.unit_key);
  if (!aligned) return null;
  const units = [];
  // tftlabs 源数据以 row=0 为后排、row=3 为前排；入库时垂直镜像至 row=0 前排（与 tftacademy/lolchess 一致），
  // 并标记 basis=tftlabs_board_hex_frontline，避免前端重复翻转。
  roster.forEach((u, i) => {
    const hex = board[i]?.hex;
    if (hex && Number.isInteger(hex.row) && Number.isInteger(hex.col) && validHex(hex)) {
      units.push({
        unit_key: u.unit_key, chessId: u.chessId ?? null, slot_index: i,
        star: u.star ?? null, items: (u.items || []).slice(),
        hex: { row: 3 - hex.row, col: hex.col },
      });
    }
  });
  return units.length ? { basis: 'tftlabs_board_hex_frontline', units } : null;
}

export function ingest({ db, runId = `ingest-${new Date().toISOString()}-${process.pid}`, startedAt = Date.now(), notes = null } = {}) {
  const cfg = readJson(path.join(HERE, 'sources.yaml'));
  const mapping = readJson(path.join(HERE, 'mapping.json'));
  const familiesDoc = readJson(path.join(WWW_DATA, 'families.json'));
  const consensusDoc = exists(path.join(WWW_DATA, 'consensus.json')) ? readJson(path.join(WWW_DATA, 'consensus.json')) : { ranking: [] };
  const consensusByFamily = new Map((consensusDoc.ranking || []).map((r) => [r.family_id, {
    consensus_score: r.consensus_score, divergence: r.divergence,
    percentile_by_source: r.percentile_by_source, n_sources: r.n_sources, flags: r.flags,
  }]));

  const snapshots = [];
  const counts = {};

  // ---------- sources ----------
  const srcRows = Object.entries(cfg.sources).map(([source, v]) => ({
    source, display_name: v.display_name, site: v.site, status: v.status,
    patch: v.patch, patch_family: v.patch_family ?? null, region: v.region, tier: v.tier, window: v.window,
    cohort: v.cohort, queue: v.queue, sample_size_available: v.sample_size_available ? 1 : 0,
    pick_rate_basis: v.pick_rate_basis, comp_count: v.comp_count, snapshot_at: v.snapshot_at,
    json: JSON.stringify(v), updated_run: runId,
  }));
  counts.sources = upsertMany(db, 'sources',
    ['source', 'display_name', 'site', 'status', 'patch', 'patch_family', 'region', 'tier', 'window', 'cohort', 'queue',
      'sample_size_available', 'pick_rate_basis', 'comp_count', 'snapshot_at', 'json', 'updated_run'],
    srcRows, ['source'], 'updated_run', runId);
  snapshots.push(fileSnap(path.join(HERE, 'sources.yaml'), { source: 'config', kind: 'config', runId }));

  // ---------- observations（主口径 164 + opgg 分区 528） ----------
  const obsRows = [];
  const obsSources = [];
  let snapshotMax = null;
  const mainFiles = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];
  for (const source of mainFiles) {
    const p = path.join(HERE, 'normalized', `${source}.json`);
    if (!exists(p)) continue;
    const rows = readJson(p);
    obsSources.push({ source, rows });
    snapshots.push(fileSnap(p, { source, kind: 'normalized', rows: rows.length, snapshotAt: rows[0]?.snapshot_at ?? null, patch: rows[0]?.patch ?? null, runId }));
    for (const o of rows) {
      obsRows.push({
        obs_key: [source, o.source_comp_id, o.region || '', o.tier || '', o.window || '', o.cohort || '', o.queue || '', o.patch || '', o.set ?? ''].join('|'),
        source, source_comp_id: String(o.source_comp_id), source_comp_name: o.source_comp_name,
        set_no: o.set, patch: o.patch, patch_family: o.patch_family,
        region: o.region, tier: o.tier, window: o.window, cohort: o.cohort, queue: o.queue,
        sample_size: o.sample_size, ci: o.ci == null ? null : JSON.stringify(o.ci),
        metrics_json: JSON.stringify(o.metrics || {}), pick_rate_basis: o.pick_rate_basis ?? null,
        roster_json: JSON.stringify(o.roster || []), traits_json: JSON.stringify(o.traits || []),
        augments_json: JSON.stringify(o.augments || []),
        snapshot_at: o.snapshot_at, source_url: o.source_url, flags_json: JSON.stringify(o.flags || []),
        batch: 'main_tree', ingested_run: runId,
      });
      if (o.snapshot_at && (!snapshotMax || o.snapshot_at > snapshotMax)) snapshotMax = o.snapshot_at;
    }
  }
  const regionsPath = path.join(HERE, 'normalized', 'opgg_regions.json');
  if (exists(regionsPath)) {
    const doc = readJson(regionsPath);
    const rows = (doc.regions || []).flatMap((r) => (r.observations || []).map((o) => ({ ...o, region: o.region ?? r.region })));
    snapshots.push(fileSnap(regionsPath, { source: 'opgg', kind: 'normalized', rows: rows.length, patch: doc.caliber?.patch ?? null, runId }));
    for (const o of rows) {
      const source = 'opgg';
      obsRows.push({
        obs_key: [source, o.source_comp_id, o.region || '', o.tier || '', o.window || '', o.cohort || '', o.queue || '', o.patch || '', o.set ?? ''].join('|'),
        source, source_comp_id: String(o.source_comp_id), source_comp_name: o.source_comp_name,
        set_no: o.set, patch: o.patch, patch_family: o.patch_family,
        region: o.region, tier: o.tier, window: o.window, cohort: o.cohort, queue: o.queue,
        sample_size: o.sample_size, ci: o.ci == null ? null : JSON.stringify(o.ci),
        metrics_json: JSON.stringify(o.metrics || {}), pick_rate_basis: o.pick_rate_basis ?? null,
        roster_json: JSON.stringify(o.roster || []), traits_json: JSON.stringify(o.traits || []),
        augments_json: JSON.stringify(o.augments || []),
        snapshot_at: o.snapshot_at, source_url: o.source_url, flags_json: JSON.stringify(o.flags || []),
        batch: 'opgg_regions', ingested_run: runId,
      });
      if (o.snapshot_at && (!snapshotMax || o.snapshot_at > snapshotMax)) snapshotMax = o.snapshot_at;
    }
  }
  const uniqObs = new Map(obsRows.map((r) => [r.obs_key, r]));
  if (uniqObs.size !== obsRows.length) throw new Error(`obs_key collision: ${obsRows.length} rows → ${uniqObs.size} keys`);
  counts.observations = upsertMany(db, 'observations',
    ['obs_key', 'source', 'source_comp_id', 'source_comp_name', 'set_no', 'patch', 'patch_family', 'region', 'tier', 'window',
      'cohort', 'queue', 'sample_size', 'ci', 'metrics_json', 'pick_rate_basis', 'roster_json', 'traits_json',
      'augments_json', 'snapshot_at', 'source_url', 'flags_json', 'batch', 'ingested_run'],
    obsRows, ['obs_key'], 'ingested_run', runId);
  counts.observations_main = obsRows.filter((r) => r.batch === 'main_tree').length;
  counts.observations_regions = obsRows.filter((r) => r.batch === 'opgg_regions').length;

  snapshots.push(fileSnap(path.join(HERE, 'normalized', 'augments.json'), { source: 'tftlabs', kind: 'normalized_supplement', runId }));

  // ---------- families / variants / metrics / augments ----------
  const boardMap = boardHexes();
  const alias = mapping.unit_aliases || {};
  const famRows = [], varRows = [], metRows = [], augRows = [];
  const addVariant = (v, familyId, unclassified, reason, sortNo) => {
    varRows.push({
      variant_id: v.variant_id, family_id: familyId, unclassified: unclassified ? 1 : 0, reason: reason ?? null,
      source: v.source, source_comp_id: v.source_comp_id, source_comp_name: v.source_comp_name,
      set_no: v.set, patch: v.patch, patch_family: v.patch_family,
      region: v.region, tier: v.tier, window: v.window, cohort: v.cohort, queue: v.queue,
      sample_size: v.sample_size, pick_rate_basis: v.pick_rate_basis,
      curated_tier: v.curated_tier, team_code: v.team_code, team_code_basis: v.team_code_basis, team_code_note: v.team_code_note,
      name_cn: v.name_cn, name_cn_partial: v.name_cn_partial ? 1 : 0,
      roster_json: JSON.stringify(v.roster || []), traits_json: JSON.stringify(v.traits || []),
      positioning_json: (() => { const pos = positioningFor(v, boardMap, alias); return pos ? JSON.stringify(pos) : null; })(),
      source_url: v.source_url, flags_json: JSON.stringify(v.flags || []), snapshot_at: v.snapshot_at,
      is_situational: v.is_situational ? 1 : 0, situational_reason: v.situational_reason ?? null,
      has_duplicate_units: v.has_duplicate_units ? 1 : 0,
      adj_avg_place: v.adj_avg_place ?? null, effective_n: v.effective_n ?? null, effective_n_basis: v.effective_n_basis ?? null,
      sort_no: sortNo, ingested_run: runId,
    });
    metRows.push({
      variant_id: v.variant_id,
      avg_place: v.metrics?.avg_place ?? null, top4_rate: v.metrics?.top4_rate ?? null,
      win_rate: v.metrics?.win_rate ?? null, pick_rate: v.metrics?.pick_rate ?? null,
      ingested_run: runId,
    });
    (v.augments || []).forEach((a, i) => augRows.push({
      variant_id: v.variant_id, ordinal: i,
      name: a.name ?? null, name_ko: a.name_ko ?? null, name_cn: a.name_cn ?? null,
      aug_key: a.key ?? null, class: a.class ?? null, stage: a.stage ?? null,
      stage_source: a.stage_source ?? null, basis: a.basis ?? null, ingested_run: runId,
    }));
  };
  for (const fam of familiesDoc.families || []) {
    famRows.push({
      family_id: fam.family_id, display_name: fam.display_name,
      carry_unit_key: fam.carry?.unit_key ?? null, carry_chess_id: fam.carry?.chessId ?? null,
      carry_name: fam.carry?.name ?? null, carry_cost: fam.carry?.cost ?? null,
      primary_trait_key: fam.primary_trait?.key ?? null, primary_trait_name: fam.primary_trait?.name ?? null,
      primary_trait_name_en: fam.primary_trait?.name_en ?? null,
      primary_trait_icon: (fam.primary_trait?.key && mapping.traits?.[fam.primary_trait.key]?.icon) || null,
      source_family_key: fam.source_family_key || null,
      sources_json: JSON.stringify(fam.sources || []), variant_count: fam.variant_count,
      consensus_json: consensusByFamily.has(fam.family_id) ? JSON.stringify(consensusByFamily.get(fam.family_id)) : null,
      ingested_run: runId,
    });
    fam.variants.forEach((v, i) => addVariant(v, fam.family_id, false, null, i));
  }
  (familiesDoc.unclassified || []).forEach((v, i) => addVariant(v, 'UNCLASSIFIED', true, v.reason ?? null, i));
  counts.families = upsertMany(db, 'families',
    ['family_id', 'display_name', 'carry_unit_key', 'carry_chess_id', 'carry_name', 'carry_cost',
      'primary_trait_key', 'primary_trait_name', 'primary_trait_name_en', 'primary_trait_icon', 'source_family_key',
      'sources_json', 'variant_count', 'consensus_json', 'ingested_run'],
    famRows, ['family_id'], 'ingested_run', runId);
  counts.variants = upsertMany(db, 'variants',
    ['variant_id', 'family_id', 'unclassified', 'reason', 'source', 'source_comp_id', 'source_comp_name', 'set_no',
      'patch', 'patch_family', 'region', 'tier', 'window', 'cohort', 'queue', 'sample_size', 'pick_rate_basis',
      'curated_tier', 'team_code', 'team_code_basis', 'team_code_note', 'name_cn', 'name_cn_partial',
      'roster_json', 'traits_json', 'positioning_json', 'source_url', 'flags_json', 'snapshot_at',
      'is_situational', 'situational_reason', 'has_duplicate_units', 'adj_avg_place', 'effective_n', 'effective_n_basis', 'sort_no', 'ingested_run'],
    varRows, ['variant_id'], 'ingested_run', runId);
  counts.variants_classified = varRows.filter((r) => !r.unclassified).length;
  counts.variants_unclassified = varRows.filter((r) => r.unclassified).length;
  counts.metrics = upsertMany(db, 'metrics',
    ['variant_id', 'avg_place', 'top4_rate', 'win_rate', 'pick_rate', 'ingested_run'], metRows, ['variant_id'], 'ingested_run', runId);
  counts.augments = upsertMany(db, 'augments',
    ['variant_id', 'ordinal', 'name', 'name_ko', 'name_cn', 'aug_key', 'class', 'stage', 'stage_source', 'basis', 'ingested_run'],
    augRows, ['variant_id', 'ordinal'], 'ingested_run', runId);

  // ---------- unit_map / item_map ----------
  const unitRows = Object.entries(mapping.units).map(([key, u]) => ({
    unit_key: key, chess_id: u.chessId ?? null, tft_code: u.tftCode ?? null,
    name_cn: u.name_cn ?? null, name_en: u.name_en ?? null, cost: u.cost ?? null,
    icon: u.icon ?? null, icon_status: u.icon_status ?? null, updated_run: runId,
  }));
  const itemRows = Object.entries(mapping.items).map(([key, it]) => ({
    item_key: key, equip_id: it.equipId ?? null, name_cn: it.name_cn ?? null, name_en: it.name_en ?? null,
    type: it.type ?? null, emblem_trait_key: it.emblemTraitKey ?? null, icon: it.icon ?? null,
    icon_status: it.icon_status ?? null, mapping_path: it.mapping_path ?? null,
    bridge_key: it.bridge_key ?? null, raw_key: it.raw_key ?? null, updated_run: runId,
  }));
  counts.units = upsertMany(db, 'unit_map',
    ['unit_key', 'chess_id', 'tft_code', 'name_cn', 'name_en', 'cost', 'icon', 'icon_status', 'updated_run'],
    unitRows, ['unit_key'], 'updated_run', runId);
  counts.items = upsertMany(db, 'item_map',
    ['item_key', 'equip_id', 'name_cn', 'name_en', 'type', 'emblem_trait_key', 'icon', 'icon_status', 'mapping_path', 'bridge_key', 'raw_key', 'updated_run'],
    itemRows, ['item_key'], 'updated_run', runId);
  snapshots.push(fileSnap(path.join(HERE, 'mapping.json'), { source: 'mapping', kind: 'mapping', runId }));
  for (const f of ['units.json', 'traits.json', 'equips.json', 'alias-map.json', 'emblem-keymap.json', 'item-key-bridge.json']) {
    snapshots.push(fileSnap(path.join(HERE, 'catalog', f), { source: 'catalog', kind: 'catalog', runId }));
  }
  snapshots.push(fileSnap(path.join(HERE, 'raw', 'tftlabs', 'comps.json'), { source: 'tftlabs', kind: 'raw_support', runId, rows: boardMap.size }));
  snapshots.push(fileSnap(path.join(WWW_DATA, 'families.json'), { source: 'build', kind: 'build_output', runId, rows: varRows.length }));
  snapshots.push(fileSnap(path.join(WWW_DATA, 'consensus.json'), { source: 'build', kind: 'build_output', runId, rows: (consensusDoc.ranking || []).length }));

  // ---------- snapshots + runs ----------
  const snapStmt = db.prepare(`INSERT OR REPLACE INTO snapshots
    (run_id, source, file, sha256, bytes, mtime, snapshot_at, rows, patch, kind)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (const s of snapshots.filter(Boolean)) {
    snapStmt.run(s.run_id, s.source, s.file, s.sha256, s.bytes, s.mtime, s.snapshot_at, s.rows, s.patch, s.kind);
  }

  const ru = process.resourceUsage();
  db.prepare(`INSERT OR REPLACE INTO runs
    (run_id, kind, started_at, finished_at, duration_ms, max_rss_kb, counts_json, snapshot_at_max, notes)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(
    runId, 'ingest', new Date(startedAt).toISOString(), new Date().toISOString(),
    Date.now() - startedAt, ru.maxRSS, JSON.stringify(counts), snapshotMax,
    notes == null ? null : JSON.stringify(notes),
  );

  return { runId, counts, snapshot_at_max: snapshotMax, db_counts: tableCounts(db) };
}

export function tableCounts(db) {
  const out = {};
  for (const t of TABLE_NAMES) out[t] = db.prepare(`SELECT count(*) AS c FROM ${t}`).get().c;
  return out;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const db = openDb();
  const t0 = Date.now();
  const res = ingest({ db, notes: { mode: 'standalone' } });
  db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
  db.close();
  console.log('ingest ok', JSON.stringify(res.counts));
  console.log('db_counts', JSON.stringify(res.db_counts), `duration_ms=${Date.now() - t0} db=${DB_PATH}`);
}