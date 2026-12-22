// db.mjs — SQLite 存储层（node:sqlite DatabaseSync，零原生依赖，2C2G 友好）
//
// 用法:
//   import { openDb, DB_PATH } from './db.mjs';
//   const db = openDb();            // 建库 + 建表 + PRAGMA
//   db.close();
//
// PRAGMA 说明（限内存，2GiB ECS）:
//   journal_mode=WAL      读写并发，写入更快；配合 daily 单写场景足够
//   synchronous=NORMAL     WAL 下崩溃安全且少 fsync（NORMAL 仍是持久化提交）
//   cache_size=-8000       页缓存上限 8MB（负数=KB）
//   mmap_size=0            关闭 mmap，避免常驻虚拟内存与本机噪声
//   temp_store=FILE       排序/临时表落盘，不用内存
//   busy_timeout=5000     与 cron 交错时最多等 5s 再报 busy

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DB_PATH = path.join(HERE, 'tft.db');

const PRAGMAS = [
  'journal_mode = WAL',
  'synchronous = NORMAL',
  'cache_size = -8000',
  'mmap_size = 0',
  'temp_store = FILE',
  'busy_timeout = 5000',
  'foreign_keys = OFF',
];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (
  source TEXT PRIMARY KEY,
  display_name TEXT, site TEXT, status TEXT,
  patch TEXT, patch_family TEXT, region TEXT, tier TEXT, window TEXT, cohort TEXT, queue TEXT,
  sample_size_available INTEGER, pick_rate_basis TEXT, comp_count INTEGER, snapshot_at TEXT,
  json TEXT NOT NULL,
  updated_run TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS observations (
  obs_key TEXT PRIMARY KEY,
  source TEXT NOT NULL, source_comp_id TEXT NOT NULL, source_comp_name TEXT,
  set_no INTEGER, patch TEXT, patch_family TEXT,
  region TEXT, tier TEXT, window TEXT, cohort TEXT, queue TEXT,
  sample_size INTEGER, ci TEXT,
  metrics_json TEXT NOT NULL, pick_rate_basis TEXT,
  roster_json TEXT NOT NULL, traits_json TEXT NOT NULL, augments_json TEXT NOT NULL,
  snapshot_at TEXT, source_url TEXT, flags_json TEXT NOT NULL,
  batch TEXT NOT NULL,
  ingested_run TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_obs_caliber ON observations(source, patch, region, tier, window);
CREATE INDEX IF NOT EXISTS idx_obs_comp ON observations(source, source_comp_id);

CREATE TABLE IF NOT EXISTS families (
  family_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  carry_unit_key TEXT, carry_chess_id INTEGER, carry_name TEXT, carry_cost INTEGER,
  primary_trait_key TEXT, primary_trait_name TEXT, primary_trait_name_en TEXT, primary_trait_icon TEXT,
  source_family_key TEXT,
  sources_json TEXT NOT NULL,
  variant_count INTEGER NOT NULL,
  consensus_json TEXT,
  ingested_run TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS variants (
  variant_id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  unclassified INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  source TEXT, source_comp_id TEXT, source_comp_name TEXT,
  set_no INTEGER, patch TEXT, patch_family TEXT,
  region TEXT, tier TEXT, window TEXT, cohort TEXT, queue TEXT,
  sample_size INTEGER, pick_rate_basis TEXT,
  curated_tier TEXT, team_code TEXT, team_code_basis TEXT, team_code_note TEXT,
  name_cn TEXT, name_cn_partial INTEGER,
  roster_json TEXT NOT NULL, traits_json TEXT NOT NULL, positioning_json TEXT,
  source_url TEXT, flags_json TEXT NOT NULL, snapshot_at TEXT,
  is_situational INTEGER DEFAULT 0, situational_reason TEXT,
  has_duplicate_units INTEGER DEFAULT 0,
  adj_avg_place REAL, effective_n INTEGER, effective_n_basis TEXT,
  sort_no INTEGER,
  ingested_run TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_var_family ON variants(family_id);

CREATE TABLE IF NOT EXISTS metrics (
  variant_id TEXT PRIMARY KEY,
  avg_place REAL, top4_rate REAL, win_rate REAL, pick_rate REAL,
  ingested_run TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS augments (
  variant_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  name TEXT, name_ko TEXT, name_cn TEXT, aug_key TEXT,
  class TEXT, stage TEXT, stage_source TEXT, basis TEXT,
  ingested_run TEXT NOT NULL,
  PRIMARY KEY (variant_id, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_aug_variant ON augments(variant_id);

CREATE TABLE IF NOT EXISTS unit_map (
  unit_key TEXT PRIMARY KEY,
  chess_id INTEGER, tft_code TEXT, name_cn TEXT, name_en TEXT,
  cost INTEGER, icon TEXT, icon_status TEXT,
  updated_run TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS item_map (
  item_key TEXT PRIMARY KEY,
  equip_id INTEGER, name_cn TEXT, name_en TEXT, type TEXT,
  emblem_trait_key TEXT, icon TEXT, icon_status TEXT,
  mapping_path TEXT, bridge_key TEXT, raw_key TEXT,
  updated_run TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  run_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  duration_ms INTEGER,
  max_rss_kb INTEGER,
  counts_json TEXT NOT NULL,
  snapshot_at_max TEXT,
  notes TEXT
);

CREATE TABLE IF NOT EXISTS snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  source TEXT NOT NULL,
  file TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  bytes INTEGER,
  mtime TEXT,
  snapshot_at TEXT,
  rows INTEGER,
  patch TEXT,
  kind TEXT,
  UNIQUE(run_id, file)
);
`;

export function openDb({ dbPath = DB_PATH } = {}) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  for (const p of PRAGMAS) db.exec(`PRAGMA ${p};`);
  db.exec(SCHEMA);
  // 老库迁移：families 增加 primary_trait_icon（CREATE TABLE IF NOT EXISTS 不会补列）
  const famCols = db.prepare('PRAGMA table_info(families)').all().map((c) => c.name);
  if (!famCols.includes('primary_trait_icon')) db.exec('ALTER TABLE families ADD COLUMN primary_trait_icon TEXT');
  const varCols = db.prepare('PRAGMA table_info(variants)').all().map((c) => c.name);
  if (!varCols.includes('is_situational')) db.exec('ALTER TABLE variants ADD COLUMN is_situational INTEGER DEFAULT 0');
  if (!varCols.includes('situational_reason')) db.exec('ALTER TABLE variants ADD COLUMN situational_reason TEXT');
  if (!varCols.includes('has_duplicate_units')) db.exec('ALTER TABLE variants ADD COLUMN has_duplicate_units INTEGER DEFAULT 0');
  if (!varCols.includes('adj_avg_place')) db.exec('ALTER TABLE variants ADD COLUMN adj_avg_place REAL');
  if (!varCols.includes('effective_n')) db.exec('ALTER TABLE variants ADD COLUMN effective_n INTEGER');
  if (!varCols.includes('effective_n_basis')) db.exec('ALTER TABLE variants ADD COLUMN effective_n_basis TEXT');
  return db;
}

export const TABLE_NAMES = [
  'sources', 'observations', 'families', 'variants', 'metrics',
  'augments', 'unit_map', 'item_map', 'runs', 'snapshots',
];