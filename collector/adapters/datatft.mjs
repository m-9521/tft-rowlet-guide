#!/usr/bin/env node
/**
 * DataTFT (CN) collector adapter — contract v1 (collector/CONTRACT.md).
 *
 * Pipeline: detect patch -> POST /team/list -> per-comp /team/strategy (+ extra)
 * -> raw snapshots -> catalog -> normalized observations -> families.
 *
 * Usage:
 *   node collector/adapters/datatft.mjs            # resume from raw cache
 *   node collector/adapters/datatft.mjs --force    # refetch everything for the patch
 *   node collector/adapters/datatft.mjs --skip-extra
 *
 * Rate discipline: strictly serial, >=450ms between API calls, hard stop on code 42000.
 * Only this session may call api.datatft.com (CONTRACT §8).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.resolve(__dirname, '..');
const RAW_BASE = path.join(COLLECTOR, 'raw', 'datatft');
const CATALOG_DIR = path.join(COLLECTOR, 'catalog');
const NORMALIZED_DIR = path.join(COLLECTOR, 'normalized');
const SITE = 'https://www.datatft.com';
const API = 'https://api.datatft.com';
const SEASON = '19';
const SET = 19;
const TIER = 'emerald';
const TIME_DAYS = 5;
const WINDOW = `${TIME_DAYS}d`;
const REGION = 'cn';
const QUEUE = 'ranked'; // inferred from tier filter; recorded in sources.datatft.yaml
const COHORT = null;
const API_INTERVAL_MS = 450;
const SLOTS_PER_GAME = 8; // playRate from DataTFT is average players per game, out of 8
const MIN_COMP_GAMES = 50; // low_sample when the comp has fewer than 50 games
const LOW_SAMPLE_SHARE_FALLBACK = 0.25; // only if extra base.count is unavailable
const ANOMALY_PICK_SHARE = 1.25; // 1.25% board share = raw playRate 0.1 players/game
const ANOMALY_TOP4 = 90;
const ANOMALY_PLACE = 2.0;
const ANOMALY_WIN = 40; // a 40%+ win rate on a low-pick comp is not physically plausible
// Display-name variants observed on 2026-12-07 and documented in the handover notes.
// 19.1c conditions now use catalog names, but titleApi still carries these legacy strings.
const LEGACY_TITLE_TRAIT_ALIASES = {
  五杀摇滚: 'DA_Pentakill19',
  海洋之歌: 'DA_OceanSong19',
  炫音返场: 'DA_Encore19',
  酷炫节拍: 'DA_Illbeats19',
  迅捷射手: 'DA_Trickshot19',
};

function toSharePercent(rawPlayRate) {
  return Number(((rawPlayRate * 100) / SLOTS_PER_GAME).toFixed(4));
}

function isAnomaly(comp, avgPlace, sharePercent) {
  const place = typeof avgPlace === 'number' ? avgPlace : Number(Number(comp.place).toFixed(2));
  if (sharePercent < LOW_SAMPLE_SHARE_FALLBACK && (comp.top4 >= ANOMALY_TOP4 || place <= ANOMALY_PLACE)) return true;
  if (comp.won >= ANOMALY_WIN && sharePercent < ANOMALY_PICK_SHARE) return true;
  return false;
}

function pickRateBasis(rawPlayRate, sharePercent, compGames, dataCount, opts = {}) {
  const denomLabel = opts.denomLabel || 'data.count';
  const gamesLabel = opts.gamesLabel || 'extra.base.count';
  const rawDisp = opts.rawDisplay != null ? opts.rawDisplay : rawPlayRate;
  return `share_percent=playRate/8*100 (x12.5); raw playRate=${rawDisp} avg players per game (0-8); denominator=${denomLabel}=${dataCount} games; comp_games(${gamesLabel})=${compGames ?? 'null'}`;
}

function pickRateOptsFromList(list) {
  if (!list || !list._detail_mode) return {};
  return {
    denomLabel: list.count_source || 'data.count',
    gamesLabel: 'detail.base.count',
    rawDisplay: null, // set per row below to keep output compact
  };
}

function extractCompGames(extras) {
  const m = new Map();
  for (const [id, raw] of extras) {
    const entries = raw?.data?.explorerDataList || [];
    const counts = entries.map((e) => e?.data?.base?.count).filter((n) => Number.isFinite(n));
    if (counts.length) m.set(id, Math.max(...counts));
  }
  return m;
}

const args = new Set(process.argv.slice(2));
const FORCE = args.has('--force');
const SKIP_EXTRA = args.has('--skip-extra');

const stats = {
  api_requests: 0,
  api_failures: 0,
  static_requests: 0,
  reused: { list: false, strategy: 0, extra: 0, detail: 0, rank: 0 },
  fetched: { list: 0, strategy: 0, extra: 0, detail: 0, rank: 0 },
  blocked: false,
};

class StopError extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'StopError';
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowCST = () => {
  const d = new Date(Date.now() + 8 * 3600 * 1000);
  return d.toISOString().replace('Z', '+08:00');
};
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = (p) => fs.existsSync(p);

function cmpZh(a, b) {
  return String(a).localeCompare(String(b), 'zh-Hans-CN');
}

/* ---------------------------------------------------------------- HTTP */

async function getStatic(url, { timeout = 90000 } = {}) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) tft-aggregator-collector', accept: '*/*' },
    signal: AbortSignal.timeout(timeout),
  });
  stats.static_requests++;
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return await res.text();
}

async function apiPost(endpoint, body, { timeout = 60000 } = {}) {
  const url = API + endpoint;
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    await sleep(API_INTERVAL_MS + Math.floor(Math.random() * 120));
    let res, text;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          origin: SITE,
          referer: `${SITE}/comps`,
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) tft-aggregator-collector',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
      text = await res.text();
    } catch (e) {
      lastErr = e;
      await sleep(3000);
      continue;
    }
    stats.api_requests++;
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      lastErr = new Error(`non-JSON response from ${endpoint} (HTTP ${res.status}, ${text.length} bytes)`);
      await sleep(3000);
      continue;
    }
    if (json && json.code === 42000) {
      stats.blocked = true;
      await fsp.mkdir(RAW_BASE, { recursive: true });
      await fsp.writeFile(
        path.join(RAW_BASE, '_blocked.json'),
        JSON.stringify({ blocked_at: nowCST(), endpoint, body, requests_so_far: stats.api_requests, response: json }, null, 2),
      );
      throw new StopError('api.datatft.com returned code 42000 (rate limited). Stopped immediately; single probe after 60s only.');
    }
    if (!res.ok || !json) {
      lastErr = new Error(`POST ${endpoint} -> HTTP ${res.status}`);
      await sleep(3000);
      continue;
    }
    return { json, http: res.status, bytes: Buffer.byteLength(text) };
  }
  throw lastErr || new Error(`POST ${endpoint} failed`);
}

/* ------------------------------------------------------- version detect */

async function detectPatch() {
  const det = { detected_at: nowCST(), steps: {}, version_options: [], version: null, h5_file: null };
  let html = null;
  try {
    html = await getStatic(`${SITE}/`);
    det.steps.home = { ok: true, bytes: html.length };
  } catch (e) {
    det.steps.home = { ok: false, error: e.message };
  }

  let indexAsset = html && (html.match(/assets\/index-[A-Za-z0-9_-]+\.js/) || [])[0];
  let indexSrc = null;
  if (indexAsset) {
    try {
      indexSrc = await getStatic(`${SITE}/${indexAsset}`);
      det.steps.index = { asset: indexAsset, ok: true, bytes: indexSrc.length };
    } catch (e) {
      det.steps.index = { asset: indexAsset, ok: false, error: e.message };
    }
  }

  let bootstrapAsset = indexSrc && (indexSrc.match(/assets\/bootstrap-[A-Za-z0-9_-]+\.js/) || [])[0];
  if (!bootstrapAsset && html) bootstrapAsset = (html.match(/assets\/bootstrap-[A-Za-z0-9_-]+\.js/) || [])[0];
  if (bootstrapAsset) {
    try {
      const bsrc = await getStatic(`${SITE}/${bootstrapAsset}`);
      const arr = bsrc.match(/\[\{value:"19\.[^\]]*\]/);
      if (arr) {
        det.version_options = [...arr[0].matchAll(/value:"([^"]+)"/g)].map((m) => m[1]);
        det.version = det.version_options.find((v) => !v.startsWith('jcc')) || null;
      }
      det.steps.bootstrap = { asset: bootstrapAsset, ok: true, version_options: det.version_options };
    } catch (e) {
      det.steps.bootstrap = { asset: bootstrapAsset, ok: false, error: e.message };
    }
  }

  if (!det.version) {
    try {
      const shell = JSON.parse(await getStatic(`${SITE}/desktop-shell.json`));
      const v = shell?.platforms?.tft?.versions?.[SEASON] || null;
      if (v) {
        det.version = v;
        det.steps.desktop_shell_fallback = { ok: true, version: v };
      }
    } catch (e) {
      det.steps.desktop_shell_fallback = { ok: false, error: e.message };
    }
  }
  if (!det.version) throw new Error('Unable to detect current statistics version (bootstrap + desktop-shell both failed)');

  if (indexSrc) {
    const loadAsset = (indexSrc.match(/assets\/loadData-[A-Za-z0-9_-]+\.js/) || [])[0];
    if (loadAsset) {
      try {
        const lsrc = await getStatic(`${SITE}/${loadAsset}`);
        const m = lsrc.match(/h5-data-cn-19-[A-Za-z0-9_-]+\.json/);
        det.h5_file = m ? m[0] : null;
        det.steps.load_data = { asset: loadAsset, ok: true, h5_file: det.h5_file };
      } catch (e) {
        det.steps.load_data = { asset: loadAsset, ok: false, error: e.message };
      }
    }
  }
  if (!det.h5_file) throw new Error('Unable to locate h5-data-cn-19-*.json from loadData chunk');
  return det;
}

function h5IntegrityOk(j) {
  // equips19 会随小版本/热修增删（如 19.2b 移除 ProwlersClaw: 156→155），核心单位/羁绊固定、装备数做下限校验
  return !!j && j.heros19?.length === 94 && j.races19?.length === 35 && j.jobs19?.length === 14 && (j.equips19?.length || 0) >= 150;
}

async function fetchH5(det) {
  const dir = path.join(RAW_BASE, '_source');
  await fsp.mkdir(dir, { recursive: true });
  const file = path.join(dir, det.h5_file);
  if (exists(file) && !FORCE) {
    const j = readJson(file);
    if (h5IntegrityOk(j)) return { path: file, data: j, reused: true };
  }
  const text = await getStatic(`${SITE}/assets/${det.h5_file}`, { timeout: 180000 });
  const j = JSON.parse(text);
  if (!h5IntegrityOk(j)) {
    throw new Error(`h5 data failed integrity check: heros=${j.heros19?.length} races=${j.races19?.length} jobs=${j.jobs19?.length} equips=${j.equips19?.length}`);
  }
  await fsp.writeFile(file, text);
  return { path: file, data: j, reused: false };
}

/* ------------------------------------------------------------- fetching */

function rawDir(version) {
  return path.join(RAW_BASE, version, TIER, WINDOW);
}

function loadManifest(dir) {
  const p = path.join(dir, '_manifest.json');
  if (exists(p)) {
    try {
      return readJson(p);
    } catch {
      /* rewrite */
    }
  }
  return { source: 'datatft', files: {} };
}

async function saveManifest(dir, manifest) {
  await fsp.writeFile(path.join(dir, '_manifest.json'), JSON.stringify(manifest, null, 2));
}

function validateList(json) {
  if (json.code !== 1 || json.success !== true) throw new Error(`/team/list unexpected code=${json.code} success=${json.success}`);
  const d = json.data || {};
  if (!Array.isArray(d.list) || d.list.length === 0) {
    throw new Error('/team/list skeleton response (code=1 but missing data.list) — treated as failure');
  }
  const ownCount = Number(d.count);
  const snapshotTotal = Number(d.rosterSnapshot && d.rosterSnapshot.total);
  let countNum = NaN, countSource = null;
  if (Number.isFinite(ownCount) && ownCount > 0) { countNum = ownCount; countSource = 'data.count'; }
  else if (Number.isFinite(snapshotTotal) && snapshotTotal > 0) { countNum = snapshotTotal; countSource = 'rosterSnapshot.total'; }
  if (!Number.isFinite(countNum) || countNum <= 0) {
    throw new Error('/team/list missing data.count and rosterSnapshot.total — treated as failure');
  }
  d.count = countNum; // API sends a numeric string; keep a number downstream but never label it as sample size
  d.count_source = countSource;
  for (const c of d.list) {
    if (c && c.rosterGroup) continue; // 19.2 includeRosterGroups: aggregate rows, filtered out later
    if (typeof c.id !== 'number' || typeof c.title !== 'string') throw new Error(`/team/list row invalid id=${c.id}`);
    // 2026-12-17 upstream /team/list drops playRate/top4/won/place; 2026-12-18 (19.2) list also drops count per row.
    for (const k of ['playRate', 'top4', 'won', 'place']) {
      if (c[k] != null && (typeof c[k] !== 'number' || !Number.isFinite(c[k]))) throw new Error(`/team/list row ${c.id} invalid numeric ${k}`);
    }
  }
  return d;
}

function validateDetail(json, id) {
  if (json.code !== 1 || json.success !== true || !json.data || typeof json.data !== 'object') {
    throw new Error(`/team/detail ${id} invalid response (code=${json.code})`);
  }
  const b = json.data.base || {};
  for (const k of ['place', 'top4', 'won', 'count']) {
    if (typeof b[k] !== 'number' || !Number.isFinite(b[k])) throw new Error(`/team/detail ${id} base.${k} missing`);
  }
  return json.data;
}

async function pickListVersion(det) {
  const seen = new Set();
  const cands = [det.version, ...(det.version_options || [])].filter((v) => v && !seen.has(v) && seen.add(v));
  const ordered = cands.filter((v) => /^19\./.test(v) && !/^jcc/i.test(v));
  const errors = [];
  for (const v of ordered) {
    try {
      const body = { version: v, season: SEASON, tier: TIER, time: TIME_DAYS, includeRosterGroups: true };
      const { json } = await apiPost('/team/list', body);
      validateList(json);
      return { version: v, errors };
    } catch (e) {
      if (e instanceof StopError) throw e;
      errors.push(`${v}: ${e.message}`);
    }
  }
  throw new Error(`no usable /team/list version (${errors.join(' | ')})`);
}

function validateStrategy(json, id) {
  if (json.code !== 1 || json.success !== true || !json.data || json.data.id !== id || typeof json.data.title !== 'string') {
    throw new Error(`/team/strategy ${id} invalid response (code=${json.code})`);
  }
  return json.data;
}

function validateRank(json) {
  if (json.code !== 1 || json.success !== true || !json.data || !Array.isArray(json.data.list) || json.data.list.length === 0) {
    throw new Error(`/team/rank invalid response (code=${json.code})`);
  }
  for (const r of json.data.list) {
    if (typeof r.id !== 'number') throw new Error(`/team/rank row invalid id=${r.id}`);
  }
  // version may lag the stats patch and is not used for matching; keep the raw file
  // even if the field is missing (filename falls back to "unknown"). Do not mutate it.
  return json.data;
}

// Source-display order for the daily guide. The version field may lag the stats
// patch (e.g. 19.1b while /team/list is 19.1c); that is expected and the file is
// still stored. The guide matches by comp-id set, not by version.
async function fetchRankProbe(manifest) {
  const probesDir = path.join(RAW_BASE, '_probes');
  await fsp.mkdir(probesDir, { recursive: true });
  const today = nowCST().slice(0, 10).replace(/-/g, '');
  const body = { season: Number(SEASON) };

  if (!FORCE) {
    const cands = fs.readdirSync(probesDir)
      .filter((f) => /^rank-.*-\d{8}\.json$/.test(f) && f.endsWith(`-${today}.json`))
      .sort();
    for (let i = cands.length - 1; i >= 0; i--) {
      try {
        const raw = readJson(path.join(probesDir, cands[i]));
        const d = validateRank(raw);
        stats.reused.rank++;
        manifest.files.rank_probe = {
          file: `raw/datatft/_probes/${cands[i]}`,
          reused: true,
          version: d.version ?? null,
          update_time: d.updateTime ?? null,
          rows: d.list.length,
        };
        return;
      } catch {
        /* refetch invalid cache */
      }
    }
  }

  const { json, http, bytes } = await apiPost('/team/rank', body, { timeout: 45000 });
  const data = validateRank(json);
  const version = typeof data.version === 'string' && data.version ? data.version : 'unknown';
  const file = `rank-${version}-${today}.json`;
  await fsp.writeFile(path.join(probesDir, file), JSON.stringify(json));
  stats.fetched.rank++;
  manifest.files.rank_probe = {
    url: `${API}/team/rank`,
    body,
    file: `raw/datatft/_probes/${file}`,
    fetched_at: nowCST(),
    http,
    bytes,
    version,
    update_time: data.updateTime ?? null,
    rows: data.list.length,
  };
}

function validateExtra(json, id) {
  if (json.code !== 1 || json.success !== true || !json.data || !Array.isArray(json.data.explorerDataList)) {
    throw new Error(`/team/strategy/extra ${id} invalid response (code=${json.code})`);
  }
  return json.data;
}

async function fetchAll(version, det, h5) {
  const dir = rawDir(version);
  await fsp.mkdir(path.join(dir, 'strategies'), { recursive: true });
  await fsp.mkdir(path.join(dir, 'extra'), { recursive: true });
  const manifest = loadManifest(dir);
  manifest.source = 'datatft';
  manifest.version = version;
  manifest.season = SEASON;
  manifest.tier = TIER;
  manifest.window = WINDOW;
  manifest.snapshot_at = FORCE || !manifest.snapshot_at ? nowCST() : manifest.snapshot_at;
  manifest.request_bodies = {
    list: { version, season: SEASON, tier: TIER, time: TIME_DAYS, includeRosterGroups: true },
    rank: { season: Number(SEASON) },
    strategy: { id: '<comp id, number>' },
    extra: { id: '<comp id, number>' },
    detail: { teamId: '<comp id, number>', season: SEASON, tier: TIER, time: TIME_DAYS, version },
  };
  manifest.detection = det;
  manifest.h5_file = det.h5_file;
  manifest.h5_bytes = fs.statSync(h5.path).size;

  // ---- list
  const listFile = path.join(dir, 'list.json');
  let list;
  if (exists(listFile) && !FORCE) {
    list = validateList(readJson(listFile));
    stats.reused.list = true;
  } else {
    const body = { version, season: SEASON, tier: TIER, time: TIME_DAYS, includeRosterGroups: true };
    const { json, http, bytes } = await apiPost('/team/list', body);
    list = validateList(json);
    await fsp.writeFile(listFile, JSON.stringify(json));
    stats.fetched.list++;
    manifest.snapshot_at = nowCST();
    manifest.files.list = { url: `${API}/team/list`, body, fetched_at: nowCST(), http, bytes, count: list.count, count_source: list.count_source || null, rows: list.list.length };
    await saveManifest(dir, manifest);
  }
  // includeRosterGroups returns extra aggregate rosterGroup rows; only individual comps are normalized
  const rawListRows = Array.isArray(list.list) ? list.list : [];
  const compRows = rawListRows.filter((c) => c && !c.rosterGroup);
  if (!compRows.length) throw new Error('/team/list has no individual comp rows after rosterGroup filter');
  list.roster_groups_ignored = rawListRows.length - compRows.length;
  list.list = compRows;
  if (!manifest.files.list) {
    manifest.files.list = { url: `${API}/team/list`, body: manifest.request_bodies.list, fetched_at: null, reused: true, count: list.count, rows: list.list.length };
  }
  manifest.data_count = list.count;
  manifest.count_source = list.count_source || 'data.count';
  manifest.comp_count = list.list.length;
  manifest.roster_groups_ignored = list.roster_groups_ignored;

  // ---- rank probe (daily source-display order for the guide; +1 request/day)
  // 42000 still stops the whole run; any other rank failure only loses the display
  // order (the guide falls back), so do not block list/strategy collection for it.
  try {
    await fetchRankProbe(manifest);
  } catch (e) {
    if (e instanceof StopError) throw e;
    stats.rank_error = e.message;
    manifest.files.rank_probe_error = { at: nowCST(), error: e.message };
  }
  await saveManifest(dir, manifest);

  const ids = list.list.map((c) => c.id);

  // ---- strategies
  for (const id of ids) {
    const file = path.join(dir, 'strategies', `${id}.json`);
    if (exists(file) && !FORCE) {
      try {
        validateStrategy(readJson(file), id);
        stats.reused.strategy++;
        continue;
      } catch {
        /* refetch invalid cache */
      }
    }
    const body = { id };
    const { json, http, bytes } = await apiPost('/team/strategy', body);
    const data = validateStrategy(json, id);
    await fsp.writeFile(file, JSON.stringify(json));
    stats.fetched.strategy++;
    manifest.files[`strategy:${id}`] = {
      url: `${API}/team/strategy`,
      body,
      fetched_at: nowCST(),
      http,
      bytes,
      update_time: data.updateTime ?? null,
      tips: Array.isArray(data.tips) ? data.tips.length : null,
    };
    await saveManifest(dir, manifest);
  }

  // ---- extras
  if (!SKIP_EXTRA) {
    for (const id of ids) {
      const file = path.join(dir, 'extra', `${id}.json`);
      if (exists(file) && !FORCE) {
        try {
          validateExtra(readJson(file), id);
          stats.reused.extra++;
          continue;
        } catch {
          /* refetch invalid cache */
        }
      }
      const body = { id };
      const { json, http, bytes } = await apiPost('/team/strategy/extra', body, { timeout: 90000 });
      const data = validateExtra(json, id);
      await fsp.writeFile(file, JSON.stringify(json));
      stats.fetched.extra++;
      const buildCounts = data.explorerDataList.map((e) => (Array.isArray(e?.data?.equipBuilds) ? e.data.equipBuilds.length : 0));
      manifest.files[`extra:${id}`] = {
        url: `${API}/team/strategy/extra`,
        body,
        fetched_at: nowCST(),
        http,
        bytes,
        explorer_entries: data.explorerDataList.length,
        equip_builds: buildCounts,
      };
      await saveManifest(dir, manifest);
    }
  }

  // ---- 19.2+ API: /team/list omits per-comp stats; fetch /team/detail per comp (stats base + star/equip data)
  const needsDetail = list.list.some((c) => ['playRate', 'top4', 'won', 'place'].some((k) => typeof c[k] !== 'number' || !Number.isFinite(c[k])));
  list._detail_mode = !!needsDetail;
  if (needsDetail) {
    const detailDir = path.join(dir, 'details');
    await fsp.mkdir(detailDir, { recursive: true });
    for (const c of list.list) {
      const file = path.join(detailDir, `${c.id}.json`);
      let data = null;
      if (exists(file) && !FORCE) {
        try { data = validateDetail(readJson(file), c.id); stats.reused.detail++; } catch { data = null; }
      }
      if (!data) {
        const body = { teamId: c.id, season: SEASON, tier: TIER, time: TIME_DAYS, version };
        const { json, http, bytes } = await apiPost('/team/detail', body, { timeout: 60000 });
        data = validateDetail(json, c.id);
        await fsp.writeFile(file, JSON.stringify(json));
        stats.fetched.detail++;
        manifest.files[`detail:${c.id}`] = {
          url: `${API}/team/detail`, body, fetched_at: nowCST(), http, bytes,
          base_count: data.base && data.base.count != null ? data.base.count : null,
          equip_builds: Array.isArray(data.equipBuilds) ? data.equipBuilds.length : null,
        };
        await saveManifest(dir, manifest);
      }
    }  }
  await saveManifest(dir, manifest);
  return { dir, manifest, list };
}

/* -------------------------------------------------------------- catalog */

function buildCatalog(h5, shellRules) {
  const traitsAll = [
    ...h5.races19.map((t) => ({ ...t, kind: 'race', numericId: t.raceId })),
    ...h5.jobs19.map((t) => ({ ...t, kind: 'job', numericId: t.jobId })),
  ];
  const traitByKey = new Map(traitsAll.map((t) => [t.key, t]));
  const traitByName = new Map(traitsAll.map((t) => [t.name, t]));

  const traitIdMap = new Map();
  for (const t of traitsAll) traitIdMap.set(`${t.kind}_${t.numericId}`, t);

  const equipByKey = new Map(h5.equips19.map((e) => [e.key, e]));
  const equipById = new Map(h5.equips19.map((e) => [e.equipId, e]));

  const emblemKeymap = {};
  for (const e of h5.equips19) {
    if (!/_Emblem$|Emblem_CHANGEME$/.test(e.key)) continue;
    let t = null;
    const m = String(e.traitId || '').match(/^(race|job)_(\d+)$/);
    if (m) t = traitIdMap.get(`${m[1]}_${m[2]}`) || null;
    if (!t) {
      const guess = e.key.replace(/_Emblem$/, '');
      t = traitByKey.get(guess) || traitsAll.find((x) => x.key.toLowerCase() === guess.toLowerCase()) || null;
    }
    emblemKeymap[e.key] = {
      equipId: e.equipId,
      name: e.name,
      traitKey: t ? t.key : null,
      traitName: t ? t.name : null,
      traitId: e.traitId ?? null,
    };
  }

  const unitTraitKeys = new Map();
  for (const h of h5.heros19) {
    const list = traitsAll.filter((t) => Array.isArray(t.heros) && t.heros.includes(h.chessId));
    unitTraitKeys.set(h.chessId, list);
  }

  const units = h5.heros19.map((h) => {
    const ts = unitTraitKeys.get(h.chessId) || [];
    const u = {
      chessId: h.chessId,
      key: h.key,
      tftCode: h.tftCode ?? null,
      name: h.displayName,
      cost: h.price,
      traits: ts.map((t) => ({ key: t.key, name: t.name, kind: t.kind })),
      unlockDesc: h.unlockDesc ?? null,
    };
    if (shellRules?.unlock && shellRules.unlock.heroId === h.chessId) {
      u.structuredUnlock = {
        level: shellRules.unlock.level,
        traitCount: shellRules.unlock.traitCount,
        population: shellRules.unlock.population,
        source: 'desktop-shell.json gameData.seasonRules["19"].unlock',
      };
    }
    return u;
  });

  const conditionalTraitKeys = new Set(shellRules?.traits?.conditionalTraits || []);
const collabTraitKey = shellRules?.traits?.collabKey || null;
const traits = traitsAll.map((t) => {
  const row = {
    key: t.key,
    name: t.name,
    kind: t.kind,
    id: t.numericId,
    levels: (t.level || []).map((l) => ({ style: l.levelStyle, level: l.level, desc: l.levelDesc })),
    heros: t.heros || [],
    otherNames: t.otherNames || [],
  };
  if (conditionalTraitKeys.has(t.key)) {
    row.conditionalHero = shellRules.traits.conditionalHero;
    row.countsOnlyWithEmblem = true;
  }
  if (t.key === collabTraitKey) row.dynamicCollab = true;
  return row;
});

  const equips = h5.equips19.map((e) => ({
    equipId: e.equipId,
    key: e.key,
    name: e.name,
    type: e.type2 ?? null,
    effect: e.effect ?? null,
    emblemTraitKey: emblemKeymap[e.key]?.traitKey ?? null,
  }));

  // business alias key -> chessId (reversed heroAliases + observed keys)
  const heroByKey = new Map(h5.heros19.map((h) => [h.key, h]));
  const heroesAlias = {};
  for (const [canonical, alias] of Object.entries(shellRules?.heroAliases || {})) {
    const h = heroByKey.get(canonical);
    if (h) heroesAlias[alias] = { chessId: h.chessId, key: canonical };
  }
  for (const h of h5.heros19) {
    if (h.key !== h.key.trim()) heroesAlias[h.key.trim()] = { chessId: h.chessId, key: h.key };
  }

  const heroAugmentMeta = [];
  for (const h of (h5.hexs19 || []).flat()) {
    if (h && /HeroAugment/i.test(String(h.hexId || '')) && h.name) {
      heroAugmentMeta.push({ key: String(h.hexId), name_cn: String(h.name), name_en: String((h.searchNames && h.searchNames.US && h.searchNames.US[0]) || '') });
    }
  }
  const heroAugmentNames = heroAugmentMeta.map((x) => x.name_cn);

  return {
    traitsAll,
    traitByKey,
    traitByName,
    equipByKey,
    equipById,
    emblemKeymap,
    units,
    traits,
    equips,
    heroesAlias,
    heroById: new Map(units.map((u) => [u.chessId, u])),
    heroByKey: new Map(units.map((u) => [u.key, u])),
    heroAugmentNames,
    heroAugmentMeta,
    hexByCode: buildHexCodeMap(h5),
  };
}

/* DataTFT 阵容详情页「推荐海克斯」：不用额外接口，直接从 strategy.teamUrl 的
   「|」后 2 字符 hex 代码段还原（与官网 decryptTeam 的 mapHexs 读取逻辑一致）。
   hex 代码 → hexId/中文名 来自本地 h5 hexs19 的 code 字段；对不上的代码跳过不猜。 */
function buildHexCodeMap(h5) {
  const map = new Map();
  for (const h of (h5 && h5.hexs19 ? h5.hexs19 : []).flat()) {
    if (h && h.code && h.hexId) map.set(String(h.code), h);
  }
  return map;
}

export function decodeTeamUrlAugments(teamUrl, hexByCode) {
  const res = { augments: [], failed_codes: [] };
  if (!teamUrl || typeof teamUrl !== 'string' || !hexByCode) return res;
  let s = String(teamUrl)
    .replace(/https:\/\/(?:www|jcc)\.datatft\.com\/team-builder\//i, '')
    .replace(/https:\/\/(?:www|jcc)\.datatft\.com\/simulator\//i, '')
    .replace(/%7C/i, '|')
    .replace(' ', '');
  if (s.endsWith('.')) s = s.slice(0, -1);
  const sm = s.match(/s(\d{1,2})$/);
  if (sm) s = s.slice(0, -(sm[1].length + 1));
  try { s = decodeURIComponent(s); } catch { /* keep raw */ }
  const idx = s.indexOf('|');
  if (idx < 0) return res;
  const hexPart = s.slice(idx + 1);
  const seen = new Set();
  for (let t = 0; t + 1 < hexPart.length; t += 2) {
    const code = hexPart.substr(t, 2);
    const h = hexByCode.get(code);
    if (!h) { res.failed_codes.push(code); continue; }
    if (seen.has(h.hexId)) continue;
    seen.add(h.hexId);
    res.augments.push({
      key: h.hexId,
      name: (h.searchNames && Array.isArray(h.searchNames.US) && h.searchNames.US[0]) || h.name || h.hexId,
      name_cn: h.name || null,
      class: '特殊',
      stage: null,
      stage_source: 'none',
      basis: 'datatft_teamurl_hex',
    });
  }
  return res;
}

/* ---------------------------------------------------------- normalize */

function parseConditions(strategy) {
  if (!strategy || typeof strategy.conditions !== 'string' || !strategy.conditions) return { heroes: [], traits: [], raw: [] };
  try {
    const obj = JSON.parse(strategy.conditions);
    const rows = Array.isArray(obj.filterOptionResults) ? obj.filterOptionResults : [];
    return {
      heroes: rows.filter((r) => r.type === 'hero'),
      traits: rows.filter((r) => r.type === 'trait'),
      raw: rows,
    };
  } catch {
    return { heroes: [], traits: [], raw: [] };
  }
}

function computeTraitCounts(comp, cat, shellRules, conds) {
  const conditionalTraits = new Set(shellRules?.traits?.conditionalTraits || []);
  const conditionalHero = shellRules?.traits?.conditionalHero ?? null;
  const starKey = shellRules?.traits?.starKey || null;
  const ignored = new Set(shellRules?.ignoredUnits || []);
  const counts = new Map();
  const unitCounts = new Map();
  const directDiagnostics = {
    sona_conditional_skipped: 0,
    sona_conditional_applied: 0,
    emblem_items: 0,
    emblem_added_traits: 0,
    emblem_duplicate_innate: 0,
    ignored_units: 0,
    star_weighted_units: 0,
  };
  const emblemContrib = new Map();
  // Site rule (bootstrap trait engine): K/DA (starKey) counts the sum of star levels
  // (Number(stars) || 2), not the number of units. Other traits count one per unit.
  const starOf = (h) => {
    const n = Number(h.stars);
    return Number.isFinite(n) && n > 0 ? n : 2;
  };

  for (const h of comp.heros) {
    const unit = cat.heroById.get(Number(h.id));
    const name = unit?.name || '';
    if (ignored.has(name)) {
      directDiagnostics.ignored_units++;
      continue;
    }
    const unitTraitKeys = new Set();
    for (const [key, t] of cat.traitByKey) {
      if (!Array.isArray(t.heros) || !t.heros.includes(Number(h.id))) continue;
      if (Number(h.id) === conditionalHero && conditionalTraits.has(key)) {
        directDiagnostics.sona_conditional_skipped++;
        continue;
      }
      unitTraitKeys.add(key);
    }
    for (const itemKey of h.tftEquips || []) {
      const em = cat.emblemKeymap[itemKey];
      if (!em || !em.traitKey) continue;
      directDiagnostics.emblem_items++;
      if (unitTraitKeys.has(em.traitKey)) {
        directDiagnostics.emblem_duplicate_innate++;
      } else {
        unitTraitKeys.add(em.traitKey);
        directDiagnostics.emblem_added_traits++;
      }
      emblemContrib.set(em.traitKey, (emblemContrib.get(em.traitKey) || 0) + 1);
    }
    // Site engine counts each unit once per trait (innate OR emblem), and K/DA by star sum.
    for (const key of unitTraitKeys) {
      const inc = key === starKey ? starOf(h) : 1;
      if (key === starKey) directDiagnostics.star_weighted_units++;
      counts.set(key, (counts.get(key) || 0) + inc);
      unitCounts.set(key, (unitCounts.get(key) || 0) + 1);
    }
  }

  // dynamic collab (合奏) is not derivable from roster; use declared level when present
  const collabKey = shellRules?.traits?.collabKey || 'DA_Collab19';
  const collabCond = (conds.traits || []).find((r) => r.id === collabKey || r.key === collabKey);
  if (collabCond) {
    const n = parseInt(String(collabCond.traitLevelText || '').replace(/\+/g, ''), 10);
    if (Number.isFinite(n)) {
      counts.set(collabKey, Math.max(counts.get(collabKey) || 0, n));
      unitCounts.set(collabKey, Math.max(unitCounts.get(collabKey) || 0, n));
    }
  }

  const traits = [...counts.entries()]
    .map(([key, count]) => ({ key, name: cat.traitByKey.get(key)?.name || key, count }))
    .filter((t) => t.count > 0)
    .sort((a, b) => b.count - a.count || cmpZh(a.name, b.name));
  return { traits, unitCounts, diagnostics: directDiagnostics, emblemContrib };
}

function resolveTraitToken(token, cat, condNameAliases) {
  if (!token) return null;
  if (cat.traitByKey.has(token)) return cat.traitByKey.get(token);
  if (cat.traitByName.has(token)) return cat.traitByName.get(token);
  const alias = condNameAliases.get(token) || LEGACY_TITLE_TRAIT_ALIASES[token];
  if (alias) return cat.traitByKey.get(alias) || null;
  return null;
}

function applyDetailToComp(comp, detail, totalCount) {
  const base = detail && detail.base ? detail.base : {};
  comp.place = Number(base.place);
  comp.top4 = Number(base.top4);
  comp.won = Number(base.won);
  comp._detail_count = Number(base.count);
  if (Number.isFinite(comp._detail_count) && totalCount > 0) {
    // share_percent = count/total*100；等价于 raw playRate(avg players/game)=count/total*8 后 /8*100
    comp.playRate = (comp._detail_count / totalCount) * SLOTS_PER_GAME;
  }
  comp._stats_source = 'detail.base';
  const starMap = new Map();
  for (const s of detail.star_units || []) {
    if (!s || !s.key) continue;
    const tier = Number(s.tier), cnt = Number(s.count) || 0;
    if (!Number.isFinite(tier) || tier <= 0 || cnt <= 0) continue;
    const cur = starMap.get(s.key);
    if (!cur || cnt > cur.cnt || (cnt === cur.cnt && tier > cur.tier)) starMap.set(s.key, { tier, cnt });
  }
  const buildMap = new Map();
  for (const b of detail.equipBuilds || []) {
    if (!b || !b.unitKey) continue;
    const keys = (Array.isArray(b.key) ? b.key : [b.key]).filter(Boolean).slice(0, 3);
    if (!keys.length) continue;
    const cnt = Number(b.count) || 0;
    const cand = { keys, cnt, len: keys.length };
    const cur = buildMap.get(b.unitKey);
    const better = !cur || (cand.len === 3 && cur.len !== 3) ||
      (cand.len === cur.len && (cand.cnt > cur.cnt || (cand.cnt === cur.cnt && cand.len > cur.len)));
    if (better) buildMap.set(b.unitKey, cand);
  }
  for (const h of comp.heros || []) {
    if (!h || !h.key) continue;
    const st = starMap.get(h.key);
    if (st && (h.stars == null || h.stars === undefined)) h.stars = st.tier;
    const bd = buildMap.get(h.key);
    if (bd && (!Array.isArray(h.tftEquips) || !h.tftEquips.length)) h.tftEquips = bd.keys;
  }
  return comp;
}

function buildObservations(list, strategies, cat, shellRules, snapshotAt, compGames) {
  const rows = [];
  const perComp = new Map();
  for (const comp of list.list) {
    const strategy = strategies.get(comp.id) || null;
    const conds = parseConditions(strategy);
    const hexDecoded = decodeTeamUrlAugments(strategy && strategy.teamUrl, cat.hexByCode);
    const { traits, unitCounts, diagnostics } = computeTraitCounts(comp, cat, shellRules, conds);

    const roster = [];
    const unknownEquips = [];
    for (const h of comp.heros) {
      const unit = cat.heroById.get(Number(h.id));
      const items = [];
      for (const k of h.tftEquips || []) {
        const eq = cat.equipByKey.get(k);
        if (eq) items.push(eq.name);
        else {
          items.push(k);
          unknownEquips.push(k);
        }
      }
      roster.push({
        chessId: Number(h.id),
        unit_key: unit?.key ?? h.key ?? null,
        name: unit?.name ?? null,
        cost: unit?.cost ?? null,
        star: 'stars' in h ? h.stars : null,
        items,
      });
    }

    const avgPlace = Number(Number(comp.place).toFixed(2));
    const rawPickRate = comp.playRate;
    const pickRate = toSharePercent(rawPickRate);
    const games = compGames.get(comp.id) ?? null;
    const flags = [];
    if (games != null ? games < MIN_COMP_GAMES : pickRate < LOW_SAMPLE_SHARE_FALLBACK) flags.push('low_sample');
    if (isAnomaly(comp, avgPlace, pickRate)) flags.push('anomaly');

    const titleStr = String(comp.title || '');
    const heroMeta = cat.heroAugmentMeta || [];
    const heroKeyByName = (heroMeta.find((m) => m.name_cn && titleStr.includes(m.name_cn)) || {}).key || null;
    const carryUnitKey = cat.heroById.get(Number(comp.heroId))?.key || null;
    const heroKeyByCarry = carryUnitKey ? `DA_${carryUnitKey.replace(/^DA_/, '')}_HeroAugment` : null;
    const heroKeyValid = heroKeyByCarry && heroMeta.some((m) => m.key === heroKeyByCarry) ? heroKeyByCarry : null;
    const dtHeroAug = /强化/.test(titleStr) || !!heroKeyByName;
    const hero_augment_key = heroKeyByName || (dtHeroAug ? heroKeyValid : null);
    const required_emblems = [];
    let dtEmblem = false, dtArtifact = false;
    for (const h of comp.heros || []) {
      for (const k of h.tftEquips || []) {
        const eq = cat.equipByKey.get(k);
        if (cat.emblemKeymap[k] || /_Emblem$/i.test(String(k))) { dtEmblem = true; if (!required_emblems.includes(k)) required_emblems.push(k); }
        if ((eq && eq.type2 === 'aoen') || /Artifact/i.test(String(k))) dtArtifact = true;
      }
    }
    const dtReasons = [];
    if (dtHeroAug) dtReasons.push('英雄强化专属');
    if (dtEmblem) dtReasons.push('需特定转职');
    if (dtArtifact) dtReasons.push('神器限定');
    const is_situational = dtReasons.length > 0;
    const situational_reason = is_situational ? dtReasons.join('；') : null;

    rows.push({
      source: 'datatft',
      source_comp_id: String(comp.id),
      source_comp_name: comp.title,
      family_id: null,
      variant_id: null,
      set: SET,
      patch: null, // filled by caller
      patch_family: null,
      region: REGION,
      tier: TIER,
      cohort: COHORT,
      queue: QUEUE,
      window: WINDOW,
      sample_size: null,
      ci: null,
      metrics: {
        avg_place: avgPlace,
        top4_rate: comp.top4,
        win_rate: comp.won,
        pick_rate: pickRate,
      },
      pick_rate_basis: pickRateBasis(rawPickRate, pickRate, games, list.count, list._detail_mode ? { denomLabel: list.count_source || 'data.count', gamesLabel: 'detail.base.count', rawDisplay: Number(Number(rawPickRate).toFixed(4)) } : {}),
      roster,
      traits,
      augments: hexDecoded.augments,
      snapshot_at: snapshotAt,
      source_url: `${SITE}/comp/rank#${comp.id}`,
      is_situational,
      situational_reason,
      required_emblems,
      hero_augment: dtHeroAug,
      hero_augment_key,
      flags,
      _diagnostics: {
        unknown_equips: unknownEquips,
        trait_diagnostics: diagnostics,
        conditions_trait_count: conds.traits.length,
        conditions_hero_count: conds.heroes.length,
        has_strategy: !!strategy,
        raw_play_rate: rawPickRate,
        pick_rate_converted: pickRate,
        comp_games_extra_base: games,
        team_hex_augments: hexDecoded.augments.length,
        team_hex_failed_codes: hexDecoded.failed_codes,
      },
    });
    perComp.set(comp.id, { comp, strategy, conds, traits, unitCounts, roster });
  }
  return { rows, perComp };
}

/* --------------------------------------------------------------- family */

function buildFamilies(list, perComp, cat, shellRules, patch, compGames) {
  const condNameAliases = new Map();
  for (const { conds } of perComp.values()) {
    for (const r of conds.traits) {
      const key = r.id || r.key;
      if (cat.traitByKey.has(key) && r.name && r.name !== cat.traitByKey.get(key).name) {
        condNameAliases.set(r.name, key);
      }
    }
  }

  const TIER_RANK = { S: 5, A: 4, B: 3, C: 2, D: 1 };
  const records = [];
  for (const comp of list.list) {
    const info = perComp.get(comp.id);
    const unit = cat.heroById.get(Number(comp.heroId));
    const declared = (comp.titleApi || [])
      .map((t) => resolveTraitToken(t, cat, condNameAliases))
      .find(Boolean) || null;

    // Family shell is chosen by UNIT count, not the K/DA star-weighted display count,
// otherwise two K/DA boards with 2 units each would merge.
    const unitTraits = [...info.unitCounts.entries()]
      .map(([key, count]) => ({ key, name: cat.traitByKey.get(key)?.name || key, count }))
      .filter((t) => t.count > 0)
      .sort((a, b) => b.count - a.count || cmpZh(a.name, b.name));

    let primary = null;
    if (unitTraits.length > 0) {
      const top = unitTraits[0].count;
      const ties = unitTraits.filter((t) => t.count === top).map((t) => t.key);
      if (ties.length > 1 && declared && ties.includes(declared.key)) primary = declared;
      else {
        const condTie = info.conds.traits.map((r) => r.id || r.key).find((k) => ties.includes(k));
        primary = condTie ? cat.traitByKey.get(condTie) : cat.traitByKey.get(ties[0]);
      }
    } else if (declared) primary = declared;

    const shell = unitTraits.length ? cat.traitByKey.get(unitTraits[0].key) : null;
    const unclassifiedReason = !unit
      ? `heroId ${comp.heroId} not in catalog`
      : !primary
        ? 'no trait could be resolved (roster traits empty and no declared trait)'
        : null;

    records.push({
      comp,
      unit,
      declared,
      primary,
      shell,
      traits: info.traits,
      unitCounts: info.unitCounts,
      roster: info.roster,
      conds: info.conds,
      unclassifiedReason,
      source_family_key: unit && primary ? `${unit.chessId}::${primary.key}` : null,
    });
  }

  const grouped = new Map();
  const unclassified = [];
  for (const r of records) {
    if (r.unclassifiedReason) {
      unclassified.push(r);
      continue;
    }
    const k = r.source_family_key;
    if (!grouped.has(k)) grouped.set(k, []);
    grouped.get(k).push(r);
  }

  const familyList = [...grouped.entries()].map(([key, recs]) => {
    recs.sort(
      (a, b) =>
        b.comp.playRate - a.comp.playRate ||
        Number(a.comp.place) - Number(b.comp.place) ||
        a.comp.id - b.comp.id,
    );
    const best = recs[0];
    return {
      key,
      unit: best.unit,
      primary: best.primary,
      recs,
      bestPick: Math.max(...recs.map((r) => r.comp.playRate)),
      bestPlace: Math.min(...recs.map((r) => Number(r.comp.place))),
    };
  });
  familyList.sort((a, b) => b.bestPick - a.bestPick || a.bestPlace - b.bestPlace || cmpZh(a.unit.name, b.unit.name));

  const families = [];
  const compToIds = new Map();
  familyList.forEach((f, i) => {
    const familyId = `F${String(i + 1).padStart(3, '0')}`;
    const variants = f.recs.map((r, j) => {
      const variantId = `${familyId}-V${String(j + 1).padStart(2, '0')}`;
      compToIds.set(r.comp.id, { family_id: familyId, variant_id: variantId });
      const pickRate = toSharePercent(r.comp.playRate);
      const games = compGames.get(r.comp.id) ?? null;
      const flags = [];
      if (games != null ? games < MIN_COMP_GAMES : pickRate < LOW_SAMPLE_SHARE_FALLBACK) flags.push('low_sample');
      if (isAnomaly(r.comp, Number(Number(r.comp.place).toFixed(2)), pickRate)) flags.push('anomaly');
      return {
        variant_id: variantId,
        source_comp_id: String(r.comp.id),
        source_comp_name: r.comp.title,
        tier: r.comp.tier ?? null,
        score: r.comp.score ?? null,
        pick_rate: pickRate,
        pick_rate_basis: pickRateBasis(r.comp.playRate, pickRate, games, list.count, list._detail_mode ? { denomLabel: list.count_source || 'data.count', gamesLabel: 'detail.base.count', rawDisplay: Number(Number(r.comp.playRate).toFixed(4)) } : {}),
        avg_place: Number(Number(r.comp.place).toFixed(2)),
        top4_rate: r.comp.top4,
        win_rate: r.comp.won,
        sample_size: null,
        flags,
        // fields C needs for cross-source clustering (mirror of the observation row)
        carry: f.unit ? { chessId: f.unit.chessId, unit_key: f.unit.key, name: f.unit.name, tftCode: f.unit.tftCode ?? null } : null,
        primary_trait: f.primary ? { key: f.primary.key, name: f.primary.name } : null,
        declared_trait: r.declared ? { key: r.declared.key, name: r.declared.name } : null,
        source_family_key: f.key,
        roster: r.roster,
        traits: r.traits,
        source_url: `${SITE}/comp/rank#${r.comp.id}`,
      };
    });
    families.push({
      family_id: familyId,
      display_name: `${f.unit.name} · ${f.primary.name}`,
      carry: { chessId: f.unit.chessId, key: f.unit.key, name: f.unit.name, tftCode: f.unit.tftCode ?? null },
      primary_trait: {
        key: f.primary.key,
        name: f.primary.name,
        kind: f.primary.kind ?? null,
        count: f.recs[0].traits?.find((t) => t.key === f.primary.key)?.count ?? null,
        unit_count: f.recs[0].unitCounts?.get(f.primary.key) ?? null,
      },
      declared_trait: f.recs[0].declared ? { key: f.recs[0].declared.key, name: f.recs[0].declared.name } : null,
      source_family_key: f.key,
      variants,
    });
  });

  const unclassifiedOut = unclassified.map((r) => ({
    source_comp_id: String(r.comp.id),
    source_comp_name: r.comp.title,
    reason: r.unclassifiedReason,
    hero_id: r.comp.heroId,
    title_api: r.comp.titleApi ?? null,
    traits_computed: (r.traits || []).slice(0, 8),
  }));

  return {
    families,
    compToIds,
    unclassified: unclassifiedOut,
    condNameAliases: Object.fromEntries(condNameAliases),
    tierRank: TIER_RANK,
  };
}

/* ------------------------------------------------------- emblem derived */

function buildEmblemDataset(list, extras, cat, dir) {
  const detail = [];
  const statsOut = {
    comps_covered: 0,
    entries: 0,
    builds_total: 0,
    builds_with_emblem: 0,
    entries_at_200: 0,
    max_builds_per_entry: 0,
    alias_unit_keys: {},
    other_items_dist: { 0: 0, 1: 0, 2: 0, 3: 0 },
    builds_by_emblem_count: { 1: 0, 2: 0, 3: 0 },
    base_fallback_rows: 0,
    no_base_rows: 0,
  };
  const compTitle = new Map(list.list.map((c) => [c.id, c.title]));
  const samples = {};

  for (const [id, raw] of extras.entries()) {
    const data = raw.data;
    statsOut.comps_covered++;
    samples[String(id)] = { comp_id: String(id), title: compTitle.get(id) ?? null, entries: [] };
    for (const entry of data.explorerDataList || []) {
      statsOut.entries++;
      const d = entry.data || {};
      const builds = Array.isArray(d.equipBuilds) ? d.equipBuilds : [];
      if (builds.length > statsOut.max_builds_per_entry) statsOut.max_builds_per_entry = builds.length;
      if (builds.length >= 200) statsOut.entries_at_200++;
      const base = d.base && typeof d.base.place === 'number' ? d.base : null;
      const entryHero = cat.heroById.get(Number(entry.heroId));
      const entryHeroKey = entryHero?.key ?? null;
      const baseRebase = {'entry': 0, 'own': 0};
      samples[String(id)].entries.push({
        entry_hero_id: entry.heroId ?? null,
        entry_hero_key: entryHeroKey,
        base_count: base?.count ?? null,
        base_place: base?.place ?? null,
        builds: builds.length,
      });
      for (const b of builds) {
        statsOut.builds_total++;
        const keys = Array.isArray(b.key) ? b.key : [b.key].filter(Boolean);
        const emblems = keys.map((k) => cat.emblemKeymap[k]).filter((x) => x && x.traitKey);
        const nonEmblem = keys.length - emblems.length;
        if (nonEmblem in statsOut.other_items_dist) statsOut.other_items_dist[nonEmblem]++;
        else statsOut.other_items_dist[3]++;
        if (emblems.length === 0) continue;
        statsOut.builds_with_emblem++;
        statsOut.builds_by_emblem_count[Math.min(emblems.length, 3)]++;
        const unit = cat.heroByKey.get(b.unitKey);
        if (!unit) statsOut.alias_unit_keys[b.unitKey] = (statsOut.alias_unit_keys[b.unitKey] || 0) + 1;
        const canonicalKey = unit?.key ?? (cat.heroesAlias[b.unitKey] ? cat.heroesAlias[b.unitKey].key : b.unitKey);
        const fallback = entryHeroKey != null && canonicalKey !== entryHeroKey;
        if (fallback) statsOut.base_fallback_rows++;
        let delta = null;
        let basePlace = null;
        if (base) {
          basePlace = base.place;
          delta = Number((b.place - base.place).toFixed(4));
          baseRebase[fallback ? 'entry' : 'own']++;
        } else {
          statsOut.no_base_rows++;
        }
        detail.push({
          comp_id: String(id),
          comp_title: compTitle.get(id) ?? null,
          entry_hero_id: entry.heroId ?? null,
          entry_hero_key: entryHeroKey,
          unit_key: b.unitKey,
          unit_key_canonical: canonicalKey,
          unit_name: unit?.name ?? null,
          items: keys,
          emblems: emblems.map((e) => ({ traitKey: e.traitKey, traitName: e.traitName })),
          count: b.count ?? null,
          top4: b.top4 ?? null,
          won: b.won ?? null,
          place: b.place ?? null,
          base_place: basePlace,
          base_count: base?.count ?? null,
          base_scope: base ? (fallback ? 'entry_base (follow unit)' : 'own_unit_base') : null,
          delta_place: delta,
        });
      }
    }
  }

  // aggregate per comp x trait (best = min delta, tie -> higher count)
  const agg = new Map();
  for (const r of detail) {
    for (const em of r.emblems) {
      const k = `${r.comp_id}::${em.traitKey}`;
      if (!agg.has(k)) {
        agg.set(k, {
          comp_id: r.comp_id,
          comp_title: r.comp_title,
          trait_key: em.traitKey,
          trait_name: em.traitName,
          best: null,
          n_builds: 0,
          n_recommendable: 0,
        });
      }
      const a = agg.get(k);
      a.n_builds++;
      const countable = r.count != null && r.count >= 50 && r.delta_place != null;
      if (countable) a.n_recommendable++;
      if (r.delta_place == null) continue;
      const cand = {
        unit_key: r.unit_key_canonical,
        unit_name: r.unit_name,
        count: r.count,
        place: r.place,
        base_place: r.base_place,
        delta_place: r.delta_place,
        recommendable: countable,
      };
      if (!a.best || cand.delta_place < a.best.delta_place || (cand.delta_place === a.best.delta_place && (cand.count || 0) > (a.best.count || 0))) {
        a.best = cand;
      }
    }
  }
  const rows = [...agg.values()].sort(
    (a, b) => a.comp_id.localeCompare(b.comp_id) || (a.best?.delta_place ?? 99) - (b.best?.delta_place ?? 99),
  );

  const derivedDir = path.join(dir, 'derived');
  fs.mkdirSync(derivedDir, { recursive: true });
  fs.writeFileSync(path.join(derivedDir, 'emblem-detail.json'), JSON.stringify(detail));
  fs.writeFileSync(path.join(derivedDir, 'emblem-rows.json'), JSON.stringify(rows));
  statsOut.detail_rows = detail.length;
  statsOut.aggregate_rows = rows.length;
  statsOut.delta_positive_rows = detail.filter((r) => r.delta_place != null && r.delta_place > 0).length;
  statsOut.count_lt_50_rows = detail.filter((r) => r.count != null && r.count < 50).length;
  statsOut.truncation_note =
    'equipBuilds capped at 200 per unit, sorted by count desc: API result is the obtainable subset, not the page display set. Missing emblem != not applicable.';
  statsOut.base_semantics =
    '19.1c: explorer base is comp-level games (same count for every entry of a comp; e.g. 16346 base.count=674 ~= playRate/8*data.count). The 19.1b cache base (54,202/35,318/...) was a looser/different filter and is not comparable. The endpoint has no version/tier/time parameters (a probe with all three returned identical numbers). base.count drives the low_sample gate but is NOT promoted to observation.sample_size.';
  statsOut.other_items_note = 'other_items_dist = non-emblem items among the 3 slots (0 = all three are emblems).';
  statsOut.sample_file = 'derived/sample.json';
  fs.writeFileSync(path.join(derivedDir, 'sample.json'), JSON.stringify(samples, null, 2));
  fs.writeFileSync(path.join(derivedDir, 'emblem-stats.json'), JSON.stringify(statsOut, null, 2));
  return { detail, rows, stats: statsOut };
}

/* --------------------------------------------------------------- checks */

function runChecks(list, obsRows, familyResult, cat, version, dataCount, diagnostics, compGames) {
  const listIds = list.list.map((c) => String(c.id)).sort();
  const obsIds = obsRows.map((r) => r.source_comp_id).sort();
  const idSetEqual = listIds.length === obsIds.length && listIds.every((x, i) => x === obsIds[i]);
  const nameMismatch = [];
  const byId = new Map(list.list.map((c) => [String(c.id), c]));
  for (const r of obsRows) {
    const c = byId.get(r.source_comp_id);
    if (!c || c.title !== r.source_comp_name) nameMismatch.push(r.source_comp_id);
  }

  const tierRank = { S: 5, A: 4, B: 3, C: 2, D: 1 };
  const sorted = [...list.list].sort((a, b) => {
    const ta = tierRank[a.tier] || 0;
    const tb = tierRank[b.tier] || 0;
    if (ta !== tb) return tb - ta;
    const sa = a.score || 0;
    const sb = b.score || 0;
    if (sa !== sb) return sb - sa;
    return a.place - b.place;
  });
  const sourceOrder = list.list.map((c) => c.id);
  let orderDiff = 0;
  const orderDiffIds = [];
  sorted.forEach((c, i) => {
    if (sourceOrder[i] !== c.id) {
      orderDiff++;
      orderDiffIds.push(c.id);
    }
  });

  const spotIds = ['16346', '16415', '16424'];
  const spotChecks = spotIds.map((id) => {
    const c = byId.get(id);
    const r = obsRows.find((x) => x.source_comp_id === id);
    if (!c || !r) return { id, ok: false, reason: 'missing' };
    const converted = toSharePercent(c.playRate);
    const ok =
      r.metrics.pick_rate === converted &&
      r.metrics.top4_rate === c.top4 &&
      r.metrics.win_rate === c.won &&
      r.metrics.avg_place === Number(Number(c.place).toFixed(2));
    return {
      id,
      ok,
      source: { pick_raw_avg_players: c.playRate, pick_converted_share: converted, top4: c.top4, won: c.won, place: c.place },
      normalized: r.metrics,
    };
  });

  const gameRatios = list.list
    .map((c) => {
      const g = compGames.get(c.id);
      if (!Number.isFinite(g) || c.playRate <= 0) return null;
      return g / ((c.playRate * dataCount) / SLOTS_PER_GAME);
    })
    .filter(Boolean)
    .sort((a, b) => a - b);
  const medianRatio = gameRatios.length ? gameRatios[Math.floor(gameRatios.length / 2)] : null;
  const pickRateEvidence = {
    raw_unit: 'average players per game (0-8)',
    conversion: 'share_percent = raw/8*100',
    sum_share_percent: Number(
      list.list.reduce((a, c) => a + toSharePercent(c.playRate), 0).toFixed(3),
    ),
    games_vs_raw_ratio_median: medianRatio == null ? null : Number(medianRatio.toFixed(3)),
    games_vs_raw_ratio_min: gameRatios.length ? Number(gameRatios[0].toFixed(3)) : null,
    games_vs_raw_ratio_max: gameRatios.length ? Number(gameRatios[gameRatios.length - 1].toFixed(3)) : null,
    dom_evidence: 'label 出场率, bare value (0.07, no %); 37/38 titles match raw playRate; top4/win show %.',
    evidence_files: [
      '.scratch/tft-meta-work/a/playrate-static-evidence.txt',
      '.scratch/tft-meta-work/a/playrate-dom.json',
      '.scratch/tft-meta-work/a/dom-vs-raw.txt',
    ],
  };

  const assigned = new Map();
  for (const f of familyResult.families) for (const v of f.variants) assigned.set(v.source_comp_id, f.family_id);
  for (const u of familyResult.unclassified) assigned.set(u.source_comp_id, 'UNCLASSIFIED');
  const coverageMissing = listIds.filter((id) => !assigned.has(id));
  const coverageExtra = [...assigned.keys()].filter((id) => !byId.has(id));
  const dupes = [];
  const seen = new Set();
  for (const f of familyResult.families) {
    for (const v of f.variants) {
      if (seen.has(v.source_comp_id)) dupes.push(v.source_comp_id);
      seen.add(v.source_comp_id);
    }
  }

  const sonaComp = obsRows.find((r) => r.source_comp_id === '16415');
  const sonaDiag = diagnostics.find((d) => d.source_comp_id === '16415')?.trait_diagnostics ?? null;
  const sonaConditionalCounts = sonaComp
    ? sonaComp.traits.filter((t) => (cat ? ['DA_KDA19', 'DA_IonicSpark19', 'DA_TrueDamage19', 'DA_Heartsteel19', 'DA_Pentakill19'].includes(t.key) : false))
    : [];

  const lowSample = obsRows.filter((r) => r.flags.includes('low_sample')).length;
  const anomaly = obsRows.filter((r) => r.flags.includes('anomaly')).length;
  const variants = familyResult.families.reduce((a, f) => a + f.variants.length, 0);

  return {
    generated_at: nowCST(),
    patch: version,
    data_count: dataCount,
    observations: obsRows.length,
    list_rows: list.list.length,
    id_set_equal: idSetEqual,
    name_mismatches: nameMismatch,
    spot_checks: spotChecks,
    pick_rate_evidence: pickRateEvidence,
    comparator: {
      rule: 'pinList first -> tier desc(S5..D1) -> score desc -> place asc (no pinList in payload)',
      order_diff_count: orderDiff,
      order_diff_ids: orderDiffIds,
      note: 'team/list returns rows in id-ascending order, not display order, so this diff is expected. Against the site /team/rank display order (2026-12-10 probe, 38 ids) the comparator reproduces 36/38; the 2 diffs are the score=0 comps 16422/16423. See .scratch/tft-meta-work/a/REPORT.md.',
    },
    families: familyResult.families.length,
    variants,
    unclassified: familyResult.unclassified.length,
    coverage_missing: coverageMissing,
    coverage_extra: coverageExtra,
    duplicate_assignments: dupes,
    sona_rule: {
      comp: '16415',
      conditional_direct_skipped: sonaDiag?.sona_conditional_skipped ?? null,
      conditional_direct_applied: sonaDiag?.sona_conditional_applied ?? null,
      conditional_traits_present: sonaConditionalCounts,
      collab_count: sonaComp?.traits.find((t) => t.key === 'DA_Collab19')?.count ?? null,
    },
    low_sample_rows: lowSample,
    anomaly_rows: anomaly,
    unknown_equip_keys: [...new Set(diagnostics.flatMap((d) => d.unknown_equips || []))],
  };
}

/* ---------------------------------------------------------------- main */

async function main() {
  await fsp.mkdir(RAW_BASE, { recursive: true });
  await fsp.mkdir(CATALOG_DIR, { recursive: true });
  await fsp.mkdir(NORMALIZED_DIR, { recursive: true });

  const det = await detectPatch();
  console.log(`[detect] version=${det.version} options=${det.version_options.join(',')} h5=${det.h5_file}`);
  const h5 = await fetchH5(det);
  console.log(`[h5] ${h5.path} (${fs.statSync(h5.path).size} bytes, reused=${h5.reused})`);

  const shell = JSON.parse(await getStatic(`${SITE}/desktop-shell.json`));
  const shellRules = shell?.gameData?.seasonRules?.[SEASON] || null;
  if (!shellRules) throw new Error('desktop-shell.json missing gameData.seasonRules["19"]');

  const picked = await pickListVersion(det);
  if (picked.version !== det.version) {
    console.log(`[version] ${det.version} /team/list incomplete (${picked.errors[0] || 'missing stats'}); fallback to ${picked.version}`);
    det.version_requested = det.version;
    det.version_used = picked.version;
  }
  const version = picked.version;
  const patchFamily = (version.match(/^(\d+\.\d+)/) || [])[1] || version;
  const { dir, manifest, list } = await fetchAll(version, det, h5);
  console.log(`[list] comps=${list.list.length} data.count=${list.count} dir=${dir}`);

  // load strategies/extras from disk
  const strategies = new Map();
  for (const c of list.list) {
    const p = path.join(dir, 'strategies', `${c.id}.json`);
    if (!exists(p)) throw new Error(`missing strategy snapshot ${p}`);
    validateStrategy(readJson(p), c.id);
    strategies.set(c.id, readJson(p).data);
  }
  // 19.2+: stats/roster stars/equipment come from /team/detail; fallback hydrate from strategy if detail unavailable
  const details = new Map();
  if (list._detail_mode) {
    for (const c of list.list) {
      const p = path.join(dir, 'details', `${c.id}.json`);
      if (!exists(p)) throw new Error(`missing detail snapshot ${p}`);
      details.set(c.id, validateDetail(readJson(p), c.id));
    }
  }
  let hydratedDetail = 0, hydrated = 0;
  for (const c of list.list) {
    if (details.has(c.id)) {
      applyDetailToComp(c, details.get(c.id), list.count);
      hydratedDetail++;
    }
    const miss = ['playRate', 'top4', 'won', 'place'].filter((k) => typeof c[k] !== 'number' || !Number.isFinite(c[k]));
    if (!miss.length) continue;
    const st = strategies.get(c.id);
    if (st) {
      for (const k of miss) if (typeof st[k] === 'number' && Number.isFinite(st[k])) c[k] = st[k];
      hydrated++;
    }
  }
  const invalidListRows = [];
  for (const c of list.list) {
    const missing = ['playRate', 'top4', 'won', 'place'].filter((k) => typeof c[k] !== 'number' || !Number.isFinite(c[k]));
    if (missing.length) invalidListRows.push({ id: c.id, missing });
  }
  if (invalidListRows.length) {
    const dropIds = new Set(invalidListRows.map((x) => x.id));
    list.list = list.list.filter((c) => !dropIds.has(c.id));
    console.log(`[list] dropped ${invalidListRows.length} row(s) missing numeric metrics after strategy hydration: ${invalidListRows.map((x) => `${x.id}(${x.missing.join('+')})`).join(', ')}`);
  }
  if (!list.list.length) throw new Error('/team/list has no rows with numeric metrics even after strategy hydration');
  if (hydratedDetail) console.log(`[list] hydrated ${hydratedDetail} row(s) stats/roster from /team/detail base+star_units+equipBuilds`);
  if (hydrated) console.log(`[list] hydrated ${hydrated} row(s) metrics from /team/strategy (upstream list omitted stats)`);
  const extras = new Map();
  if (!SKIP_EXTRA) {
    for (const c of list.list) {
      const p = path.join(dir, 'extra', `${c.id}.json`);
      if (!exists(p)) throw new Error(`missing extra snapshot ${p}`);
      validateExtra(readJson(p), c.id);
      extras.set(c.id, readJson(p));
    }
  }

  const compGames = extractCompGames(extras);
  if (details.size) {
    for (const c of list.list) {
      const d = details.get(c.id);
      const cnt = d && d.base ? Number(d.base.count) : NaN;
      if (Number.isFinite(cnt) && cnt > 0) compGames.set(c.id, cnt);
    }
  }
  const cat = buildCatalog(h5.data, shellRules);

  // write catalog
  const catalogOut = {
    'units.json': cat.units,
    'traits.json': cat.traits,
    'equips.json': cat.equips,
    'alias-map.json': { heroes: cat.heroesAlias, traitNames: {} },
    'emblem-keymap.json': cat.emblemKeymap,
  };
  for (const [name, data] of Object.entries(catalogOut)) {
    await fsp.writeFile(path.join(CATALOG_DIR, name), JSON.stringify(data, null, 2));
  }

  const snapshotAt = manifest.snapshot_at || nowCST();
  const { rows, perComp } = buildObservations(list, strategies, cat, shellRules, snapshotAt, compGames);
  for (const r of rows) {
    r.patch = version;
    r.patch_family = patchFamily;
  }

  const familyResult = buildFamilies(list, perComp, cat, shellRules, version, compGames);
  for (const [id, ids] of familyResult.compToIds) {
    const r = rows.find((x) => x.source_comp_id === String(id));
    if (r) {
      r.family_id = ids.family_id;
      r.variant_id = ids.variant_id;
    }
  }
  for (const u of familyResult.unclassified) {
    const r = rows.find((x) => x.source_comp_id === u.source_comp_id);
    if (r) {
      r.family_id = 'UNCLASSIFIED';
      r.variant_id = null;
      if (!r.flags.includes('unclassified')) r.flags.push('unclassified');
    }
  }

  // trait name aliases from conditions (for downstream matching)
  catalogOut['alias-map.json'].traitNames = familyResult.condNameAliases;
  catalogOut['alias-map.json'].legacyTitleTraitNames = LEGACY_TITLE_TRAIT_ALIASES;
  catalogOut['alias-map.json'].notes =
    '19.1c conditions use catalog trait names; titleApi still carries legacy display names (see legacyTitleTraitNames). hero aliases are business keys seen in team/list and extra.';
  await fsp.writeFile(path.join(CATALOG_DIR, 'alias-map.json'), JSON.stringify(catalogOut['alias-map.json'], null, 2));

  // strip private diagnostics into a sidecar, keep contract rows clean
  const diagnostics = rows.map((r) => ({ source_comp_id: r.source_comp_id, ...r._diagnostics }));
  const cleanRows = rows.map((r) => {
    const { _diagnostics, ...rest } = r;
    return rest;
  });
  await fsp.writeFile(path.join(NORMALIZED_DIR, 'datatft.json'), JSON.stringify(cleanRows, null, 1));
  await fsp.writeFile(
    path.join(NORMALIZED_DIR, 'datatft.meta.json'),
    JSON.stringify(
      {
        source: 'datatft',
        version,
        patch_family: patchFamily,
        tier: TIER,
        window: WINDOW,
        data_count: list.count,
        snapshot_at: snapshotAt,
        trait_counting: {
          kda_star_sum: true,
          conditional_hero: shellRules?.traits?.conditionalHero ?? null,
          conditional_traits: shellRules?.traits?.conditionalTraits || [],
          collab_key: shellRules?.traits?.collabKey ?? null,
        },
        pick_rate_semantics: list._detail_mode ? {
          raw_field: 'detail.base.count / rosterSnapshot.total',
          raw_unit: 'per-comp games / total games',
          conversion: 'pick_rate(share_percent) = base.count / rosterSnapshot.total * 100 (equivalent to playRate=count/total*8 then /8*100)',
          denominator: `${list.count_source || 'rosterSnapshot.total'}=${list.count} games`,
          evidence: '19.2 /team/list omits data.count and per-comp place/top4/won/playRate; /team/detail base provides place/top4/won/count; rosterSnapshot.total provides denominator. Strategy endpoint only used for guide text/conditions/teamUrl.',
        } : {
          raw_field: 'playRate',
          raw_unit: 'average players per game (0-8)',
          conversion: 'pick_rate(share_percent) = playRate / 8 * 100  (x12.5)',
          denominator: `data.count=${list.count} games`,
          evidence:
            'DOM card label 出场率 shows raw value with no % (0.07); 37/38 titles match raw playRate exactly. extra base.count ~= playRate*data.count/8 (n=38, median ratio 1.01). Static Comp2 card renders e.team.playRate.',
        },
        flag_rules: {
          low_sample: `${list._detail_mode ? 'comp_games(detail.base.count)' : 'comp_games(extra.base.count)'} < 50; fallback when missing: pick_rate share < 0.25%`,
          anomaly: 'share < 0.25% and (top4>=90 or avg_place<=2), OR win_rate>=40 and share<1.25%',
        },
        raw_dir: path.relative(COLLECTOR, dir),
        files: {
          observations: 'normalized/datatft.json',
          families: 'families.datatft.json',
          catalog: 'catalog/',
        },
      },
      null,
      2,
    ),
  );
  await fsp.writeFile(path.join(NORMALIZED_DIR, 'datatft.diagnostics.json'), JSON.stringify(diagnostics, null, 1));

  const familiesOut = {
    source: 'datatft',
    set: SET,
    patch: version,
    patch_family: patchFamily,
    region: REGION,
    tier: TIER,
    window: WINDOW,
    generated_at: nowCST(),
    snapshot_at: snapshotAt,
    naming_rule:
      'family = heroId (site card hero) + dominant on-board trait by UNIT count (KDA star-weighted count is used only for the traits display, not for grouping); ties broken by source-declared titleApi trait, then conditions order. titleApi is stored as declared_trait because it can contain non-roster units or reversed order.',
    metric_notes: {
      pick_rate:
        'share percent = raw playRate / 8 * 100 (raw playRate is average players per game). Variants carry the same pick_rate_basis as observations.',
    },
    counts: {
      families: familyResult.families.length,
      variants: familyResult.families.reduce((a, f) => a + f.variants.length, 0),
      unclassified: familyResult.unclassified.length,
    },
    families: familyResult.families,
    unclassified: familyResult.unclassified,
  };
  await fsp.writeFile(path.join(COLLECTOR, 'families.datatft.json'), JSON.stringify(familiesOut, null, 2));

  let emblemStats = null;
  if (!SKIP_EXTRA) {
    const emblem = buildEmblemDataset(list, extras, cat, dir);
    emblemStats = emblem.stats;
    console.log(`[emblem] aggregate=${emblem.rows.length} detail=${emblem.detail.length}`);
  }

  const checks = runChecks(list, cleanRows, familyResult, cat, version, list.count, diagnostics, compGames);
  await fsp.writeFile(path.join(NORMALIZED_DIR, 'datatft.checks.json'), JSON.stringify(checks, null, 2));

  manifest.run = {
    finished_at: nowCST(),
    stats,
    observations: cleanRows.length,
    families: familyResult.families.length,
    unclassified: familyResult.unclassified.length,
    emblem: emblemStats,
  };
  await saveManifest(dir, manifest);

  const summary = {
    version,
    comps: list.list.length,
    data_count: list.count,
    count_source: list.count_source || 'data.count',
    detail_mode: !!list._detail_mode,
    details_fetched: stats.fetched.detail,
    details_reused: stats.reused.detail,
    observations: cleanRows.length,
    families: familyResult.families.length,
    unclassified: familyResult.unclassified.length,
    api_requests: stats.api_requests,
    reused: stats.reused,
    fetched: stats.fetched,
    rank_error: stats.rank_error ?? null,
    checks: {
      ids_equal: checks.id_set_equal,
      name_mismatches: checks.name_mismatches.length,
      order_diff: checks.comparator.order_diff_count,
      coverage_missing: checks.coverage_missing.length,
      dupes: checks.duplicate_assignments.length,
      low_sample: checks.low_sample_rows,
      anomaly: checks.anomaly_rows,
    },
  };
  console.log('[done]', JSON.stringify(summary, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(async (e) => {
    if (e instanceof StopError) {
      console.error(`[STOP] ${e.message}`);
      process.exitCode = 3;
      return;
    }
    console.error('[FATAL]', e.stack || e.message);
    process.exitCode = 1;
  });
}