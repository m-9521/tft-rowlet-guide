import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI_ARGS = process.argv.slice(2);
function cliArg(name) {
  const prefix = `--${name}=`;
  const hit = CLI_ARGS.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : null;
}

const DEFAULT_WWW = fs.existsSync(path.resolve(HERE, '..', 'www', 'data', 'catalog.json'))
  ? path.resolve(HERE, '..', 'www')
  : 'D:/opencode_prj/日常工作/tft-site-hex/www';
const DEFAULT_DATATFT = (() => {
  const root = path.join(HERE, 'raw', 'datatft');
  if (fs.existsSync(root)) {
    const versions = fs
      .readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^19\.\d+[a-z]?$/i.test(d.name))
      .map((d) => d.name)
      .sort()
      .reverse();
    let preferred = null;
    try {
      const np = path.join(HERE, 'normalized', 'datatft.json');
      if (fs.existsSync(np)) {
        const rows = JSON.parse(fs.readFileSync(np, 'utf8'));
        if (rows.length && rows[0].patch) preferred = String(rows[0].patch);
      }
    } catch { preferred = null; }
    const ordered = preferred ? [preferred, ...versions.filter((v) => v !== preferred)] : versions;
    for (const v of ordered) {
      const extra = path.join(root, v, 'emerald', '5d', 'extra');
      // 必须是非空 extra 目录（19.2 可能只有骨架空目录）
      if (fs.existsSync(extra) && fs.readdirSync(extra).some((f) => f.endsWith('.json'))) return extra;
    }
  }
  return 'D:/opencode_prj/日常工作/tft-site-v2/collector/raw/datatft/19.1c/emerald/5d/extra';
})();

const WWW = cliArg('www') || DEFAULT_WWW;
const DATA_DIR = path.join(WWW, 'data');
const CATALOG_PATH = path.join(DATA_DIR, 'catalog.json');
const OUT_INDEX = path.join(DATA_DIR, 'unit-items-index.json');
const OUT_UNIT_DIR = path.join(DATA_DIR, 'unit-items');
const DATATFT_DIR = cliArg('datatft-extra') || DEFAULT_DATATFT;
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const CONCURRENCY = Math.max(1, Math.min(8, Number(cliArg('concurrency')) || 4));
const TACTICS_PAGE = 'https://tactics.tools/units';
const TACTICS_STATS_BASE = 'https://d3.tft.tools/stats2/unit/1100/';
const OPGG_PAGE = 'https://op.gg/tft/meta-trends/champion';
const METATFT_QS = 'queue=1100&patch=current&days=2&rank=CHALLENGER,DIAMOND,GRANDMASTER,MASTER&permit_filter_adjustment=true';
const METATFT_UNITS_URL = 'https://api-hc.metatft.com/tft-stat-api/units?' + METATFT_QS;
const METATFT_DETAIL_URL = 'https://api-hc.metatft.com/tft-stat-api/unit_detail?' + METATFT_QS + '&unit=';
// DataTFT single-hero detail: strict serial + random spacing + exponential backoff + disk cache.
// --datatft-prefetch-only : 仅慢速补抓 DataTFT 英雄详情到缓存（可错峰 cron），不动其它源与本地产物
// --datatft-cache-only    : 主构建只读缓存/旧产物兜底，不发详情网络请求（run_daily 默认使用）
const DATATFT_SLOW_ONLY = CLI_ARGS.includes('--datatft-prefetch-only');
const DATATFT_CACHE_ONLY = CLI_ARGS.includes('--datatft-cache-only');
const DATATFT_CACHE_FILE = cliArg('datatft-cache') || path.join(HERE, 'cache', 'datatft_unit_details.json');
const DATATFT_CACHE_TTL_HOURS = Math.max(1, Math.min(168, Number(cliArg('datatft-cache-ttl-hours')) || 36));
const DATATFT_CACHE_TTL_MS = DATATFT_CACHE_TTL_HOURS * 3600 * 1000;
const DATATFT_DELAY_MIN_MS = 1200;
const DATATFT_DELAY_MAX_MS = 2500;
const DATATFT_BACKOFF_MS = [10000, 30000, 60000, 120000];
function detectDatatftPatch() {
  try {
    const p = path.join(HERE, 'normalized', 'datatft.json');
    if (fs.existsSync(p)) {
      const rows = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (rows.length && rows[0].patch) return rows[0].patch;
    }
  } catch { /* fall through */ }
  try {
    const root = path.join(HERE, 'raw', 'datatft');
    if (fs.existsSync(root)) {
      const vers = fs.readdirSync(root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && /^19\.\d+[a-z]?$/i.test(d.name))
        .map((d) => d.name).sort().reverse();
      if (vers.length) return vers[0];
    }
  } catch { /* fall through */ }
  return '19.1c';
}
const DATATFT_PATCH = detectDatatftPatch();

const CAT_MAP = {
  common: 'standard',
  aoen: 'artifact',
  guangming: 'radiant',
  zhuanzhi: 'emblem',
  zhuanzhiJgg: 'emblem',
  zhuanzhi2: 'emblem',
};

const catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, 'utf8'));
const catalogItemEntries = Object.entries(catalog.items || {});
const catalogUnitEntries = Object.entries(catalog.units || {});

const unmappedItems = new Map(); // raw token -> Map(source -> count)
const unmappedUnits = new Map();
const aliasedUnitsUsed = new Map();

function noteUnmapped(bucket, source, token) {
  const key = token === undefined ? '<undefined>' : String(token);
  let bySource = bucket.get(key);
  if (!bySource) {
    bySource = new Map();
    bucket.set(key, bySource);
  }
  bySource.set(source, (bySource.get(source) || 0) + 1);
}

function r(v, d) {
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  const f = 10 ** d;
  const x = Math.round(v * f) / f;
  return x === 0 ? 0 : x;
}

// ---------- Item mapping ----------
const itemByKey = new Map(); // canonical key -> { key, cn, en, id, cat, icon }
const itemLookup = new Map(); // key/raw_key/bridge_key/alias -> canonical key

for (const [mapKey, it] of catalogItemEntries) {
  const canonical = it.key || mapKey;
  const cat = CAT_MAP[it.type] || 'other';
  const icon = it.icon && fs.existsSync(path.join(WWW, it.icon)) ? it.icon : null;
  itemByKey.set(canonical, {
    key: canonical,
    cn: it.name_cn ?? null,
    en: it.name_en ?? null,
    id: it.equipId ?? null,
    cat,
    icon,
  });
  for (const k of [it.key, it.raw_key, it.bridge_key]) {
    if (k) itemLookup.set(k, canonical);
  }
}
for (const [alias, target] of Object.entries(catalog.item_aliases || {})) {
  if (itemByKey.has(target)) itemLookup.set(alias, target);
}

function resolveItem(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  return itemLookup.get(raw) || null;
}

// ---------- Unit mapping ----------
const unitByKey = new Map(catalogUnitEntries.map(([k, u]) => [k, { ...u, da_key: u.da_key || k }]));
const unitAlias = catalog.unit_aliases || {};
const aliasesFor = new Map(); // canonical da_key -> [alias...]
for (const [alias, target] of Object.entries(unitAlias)) {
  if (!unitByKey.has(target) || alias === target) continue;
  let list = aliasesFor.get(target);
  if (!list) {
    list = [];
    aliasesFor.set(target, list);
  }
  list.push(alias);
}

function resolveUnitKey(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  if (unitByKey.has(raw)) return raw;
  const target = unitAlias[raw];
  if (target && unitByKey.has(target)) return target;
  return null;
}

function resolveUnitWithAlias(raw, source) {
  const direct = resolveUnitKey(raw);
  if (direct) {
    if (raw !== direct) aliasedUnitsUsed.set(`${source}:${raw}`, direct);
    return direct;
  }
  noteUnmapped(unmappedUnits, source, raw);
  return null;
}

// ---------- Fetch helper ----------
async function fetchText(url, headers, { timeout = 10000, retries = 2 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, {
        headers: { 'Accept-Encoding': 'gzip, deflate', ...headers },
        signal: AbortSignal.timeout(timeout),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
  throw lastErr;
}

async function mapPool(items, limit, fn) {
  const results = new Array(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
  return results;
}

function compactCombos(list, limit, minN = 3) {
  const src = Array.isArray(list) ? list : [];
  if (!src.length) return [];
  let filtered = src.filter((x) => (x.n || 0) >= minN);
  if (!filtered.length) filtered = src;
  return filtered
    .slice()
    .sort((a, b) => (b.n || 0) - (a.n || 0))
    .slice(0, limit);
}

// ---------- Source 1: Tactics.tools ----------
async function fetchTacticsPage() {
  const html = await fetchText(TACTICS_PAGE, { 'user-agent': UA }, { timeout: 20000, retries: 2 });
  const m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) throw new Error('Tactics __NEXT_DATA__ not found');
  const nextData = JSON.parse(m[1]);
  const pageProps = nextData.props?.pageProps || {};
  const patch = pageProps.aperture?.patch?._0 ?? 16243;
  const lastUpdated = pageProps.statsData?.lastUpdated ?? null;
  const units = pageProps.statsData?.units || {};
  return { patch, lastUpdated, units };
}

function normalizeTactics(j) {
  const base = j.base || {};
  const out = {
    base: {
      count: base.count ?? 0,
      rate: r(base.rate, 4),
      place: r(base.place, 2),
      top4: r(base.top4, 1),
      won: r(base.won, 1),
      delta: r(j.baseAdjDelta, 3),
    },
    items: [],
    pairs: [],
    trios: [],
  };

  for (const e of j.items || []) {
    const raw = Array.isArray(e.items) ? e.items[0] : e.items;
    const k = resolveItem(raw);
    if (!k) {
      noteUnmapped(unmappedItems, 'tactics.items', raw);
      continue;
    }
    out.items.push({
      k,
      n: e.count,
      p: r(e.place, 2),
      t4: r(e.top4, 1),
      w: r(e.won, 1),
      d: r(e.adjDelta, 2),
    });
  }
  out.items.sort((a, b) => b.n - a.n);

  const collect = (sourceEntries, expectedLen, kind) => {
    const agg = new Map();
    for (const e of sourceEntries || []) {
      if (!Array.isArray(e.items) || e.items.length !== expectedLen) {
        noteUnmapped(unmappedItems, `tactics.${kind}`, Array.isArray(e.items) ? e.items.join(',') : e.items);
        continue;
      }
      const ks = [];
      let ok = true;
      for (const raw of e.items) {
        const k = resolveItem(raw);
        if (!k) {
          noteUnmapped(unmappedItems, `tactics.${kind}`, raw);
          ok = false;
          break;
        }
        ks.push(k);
      }
      if (!ok) continue;
      ks.sort();
      const key = ks.join('|');
      const n = Number(e.count) || 0;
      let cur = agg.get(key);
      if (!cur) {
        cur = { ks, n: 0, sp: 0, st4: 0, sw: 0, sd: 0 };
        agg.set(key, cur);
      }
      cur.n += n;
      cur.sp += (Number(e.place) || 0) * n;
      cur.st4 += (Number(e.top4) || 0) * n;
      cur.sw += (Number(e.won) || 0) * n;
      cur.sd += (Number(e.adjDelta) || 0) * n;
    }
    const list = [...agg.values()].map((t) => ({
      ks: t.ks,
      n: t.n,
      p: r(t.sp / t.n, 2),
      t4: r(t.st4 / t.n, 1),
      w: r(t.sw / t.n, 1),
      d: r(t.sd / t.n, 2),
    }));
    list.sort((a, b) => b.n - a.n);
    return list;
  };

  out.pairs = compactCombos(collect(j.itemPairs, 2, 'pairs'), 120, 3);
  out.trios = compactCombos(collect(j.itemTrios, 3, 'trios'), 150, 3);
  return out;
}

// ---------- Source 2: OP.GG ----------
function extractArrayAt(s, st) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let p = st; p < s.length; p++) {
    const ch = s[p];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(s.slice(st, p + 1));
        } catch (err) {
          return { __err: err.message };
        }
      }
    }
  }
  return null;
}

function extractObjectAt(s, st) {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let p = st; p < s.length; p++) {
    const ch = s[p];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return p + 1;
    }
  }
  return -1;
}

function decodeNextFlight(html) {
  let decoded = '';
  const re = /self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)/g;
  let m;
  let chunks = 0;
  while ((m = re.exec(html))) {
    try {
      decoded += JSON.parse('"' + m[1] + '"');
      chunks++;
    } catch {
      // ignore malformed flight chunk
    }
  }
  return { decoded, chunks };
}

function extractAllChampionArrays(s) {
  const out = [];
  const needle = '"champions":[';
  let idx = -1;
  while ((idx = s.indexOf(needle, idx + 1)) >= 0) {
    const st = s.indexOf('[', idx);
    const arr = extractArrayAt(s, st);
    if (Array.isArray(arr)) out.push(arr);
  }
  return out;
}

async function fetchOpggPage() {
  const html = await fetchText(
    OPGG_PAGE,
    { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' },
    { timeout: 25000, retries: 2 }
  );
  const { decoded, chunks } = decodeNextFlight(html);
  if (!decoded) throw new Error('OP.GG payload decode produced no content');

  const recIdx = decoded.indexOf('"recommendations":[');
  if (recIdx < 0) throw new Error('OP.GG recommendations not found');
  const recStart = decoded.indexOf('[', recIdx);
  const recommendations = extractArrayAt(decoded, recStart);
  if (!Array.isArray(recommendations)) throw new Error('OP.GG recommendations parse failed');

  const championArrays = extractAllChampionArrays(decoded);
  // stats champions array = entries carrying totalCount/avgPlacement
  let championStats = null;
  for (const arr of championArrays) {
    if (arr.length && arr[0] && typeof arr[0] === 'object' && 'totalCount' in arr[0] && 'avgPlacement' in arr[0]) {
      championStats = arr;
    }
  }
  if (!championStats) throw new Error('OP.GG champion stats array not found');
  const pm = html.match(/\(patch (\d+\.\d+[a-z]?)\)/i);
  return { championStats, recommendations, chunks, patch: pm ? pm[1] : null };
}

function normalizeOpggForUnit(statsEntry, recList) {
  const champAvg = Number(statsEntry.avgPlacement);
  const base = {
    count: statsEntry.totalCount,
    place: r(statsEntry.avgPlacement, 2),
    top4: r(Number(statsEntry.top4Rate) * 100, 1),
    won: r(Number(statsEntry.winRate) * 100, 1),
  };
  const items = [];
  for (const rec of recList || []) {
    const raw = Array.isArray(rec.itemNames) ? rec.itemNames[0] : rec.itemNames;
    const k = resolveItem(raw);
    if (!k) {
      noteUnmapped(unmappedItems, 'opgg.items', raw);
      continue;
    }
    const totalChampionCount = Number(rec.totalChampionCount) || Number(statsEntry.totalCount) || 0;
    const n = Number(rec.itemCount) || 0;
    items.push({
      k,
      n,
      pct: totalChampionCount ? r((n / totalChampionCount) * 100, 1) : null,
      p: r(rec.avgPlacement, 2),
      t4: r(Number(rec.top4Rate) * 100, 1),
      w: r(Number(rec.winRate) * 100, 1),
      d: r(Number(rec.avgPlacement) - champAvg, 2),
    });
  }
  items.sort((a, b) => b.n - a.n);
  return { base, items, pairs: [], trios: [] };
}

const OPGG_DETAIL_BASE = 'https://op.gg/tft/meta-trends/champion/';

async function fetchOpggDetail(opggKey) {
  const url = `${OPGG_DETAIL_BASE}${encodeURIComponent(opggKey)}`;
  const html = await fetchText(
    url,
    { 'user-agent': UA, 'accept-language': 'en-US,en;q=0.9' },
    { timeout: 20000, retries: 1 }
  );
  const { decoded } = decodeNextFlight(html);
  if (!decoded) throw new Error('OP.GG detail payload decode produced no content');
  return decoded;
}

function extractAllOpggRecs(decoded) {
  const out = [];
  const seen = new Set();
  const needle = '"itemNames":[';
  let idx = -1;
  while ((idx = decoded.indexOf(needle, idx + 1)) >= 0) {
    let searchFrom = idx;
    while (searchFrom > 0) {
      const start = decoded.lastIndexOf('{', searchFrom - 1);
      if (start < 0) break;
      const end = extractObjectAt(decoded, start);
      if (end > idx + needle.length) {
        const chunk = decoded.slice(start, end);
        if (chunk.includes('"avgPlacement":')) {
          try {
            const obj = JSON.parse(chunk);
            if (obj && typeof obj === 'object' && Array.isArray(obj.itemNames) && 'avgPlacement' in obj) {
              const token = `${start}:${end}`;
              if (!seen.has(token)) {
                seen.add(token);
                out.push(obj);
              }
              break;
            }
          } catch {
            // not a complete object; keep walking backward to an outer one
          }
        }
      }
      searchFrom = start;
    }
  }
  return out;
}

function normalizeOpggDetail(decoded, opggKey, uk, statsEntry) {
  const recs = extractAllOpggRecs(decoded).filter(
    (rec) => rec.characterId === opggKey || resolveUnitKey(rec.characterId) === uk
  );
  if (!recs.length) return null;

  const champAvg = Number(statsEntry.avgPlacement);
  const base = normalizeOpggForUnit(statsEntry, []).base;

  const itemByKey = new Map();
  const trioAgg = new Map();
  for (const rec of recs) {
    if (!Array.isArray(rec.itemNames)) continue;
    if (rec.itemNames.length === 1) {
      const raw = rec.itemNames[0];
      const k = resolveItem(raw);
      if (!k) {
        noteUnmapped(unmappedItems, 'opgg.items', raw);
        continue;
      }
      const n = Number(rec.itemCount) || 0;
      const prev = itemByKey.get(k);
      if (prev && (prev.n || 0) >= n) continue;
      const totalChampionCount = Number(rec.totalChampionCount) || Number(statsEntry.totalCount) || 0;
      itemByKey.set(k, {
        k,
        n,
        pct: totalChampionCount ? r((n / totalChampionCount) * 100, 1) : null,
        p: r(Number(rec.avgPlacement), 2),
        t4: r(Number(rec.top4Rate) * 100, 1),
        w: r(Number(rec.winRate) * 100, 1),
        d: r(Number(rec.avgPlacement) - champAvg, 2),
      });
    } else if (rec.itemNames.length === 3) {
      const ks = [];
      let ok = true;
      for (const raw of rec.itemNames) {
        const k = resolveItem(raw);
        if (!k) {
          noteUnmapped(unmappedItems, 'opgg.trios', raw);
          ok = false;
          break;
        }
        ks.push(k);
      }
      if (!ok) continue;
      ks.sort();
      const n = Number(rec.itemCount) || 0;
      if (n <= 0) continue;
      const key = ks.join('|');
      let cur = trioAgg.get(key);
      if (!cur) {
        cur = { ks, n: 0, sp: 0, st4: 0, sw: 0, sd: 0 };
        trioAgg.set(key, cur);
      }
      const place = Number(rec.avgPlacement) || 0;
      cur.n += n;
      cur.sp += place * n;
      cur.st4 += (Number(rec.top4Rate) || 0) * 100 * n;
      cur.sw += (Number(rec.winRate) || 0) * 100 * n;
      cur.sd += (place - champAvg) * n;
    }
  }

  const items = [...itemByKey.values()].sort((a, b) => (b.n || 0) - (a.n || 0));
  const triosRaw = [...trioAgg.values()].map((t) => ({
    ks: t.ks,
    n: t.n,
    p: r(t.sp / t.n, 2),
    t4: r(t.st4 / t.n, 1),
    w: r(t.sw / t.n, 1),
    d: r(t.sd / t.n, 2),
  }));
  const trios = compactCombos(triosRaw, 150, 3);
  base.builds = trios.length;
  return { base, items, pairs: [], trios };
}

// ---------- Source 3: DataTFT ----------
function addDatatftBuilds(acc, builds, compPlace) {
  for (const b of builds || []) {

      const uk = resolveUnitWithAlias(b.unitKey, 'datatft.units');
      if (!uk) continue;
      if (!Array.isArray(b.key) || b.key.length !== 3) {
        noteUnmapped(unmappedItems, 'datatft.trios', Array.isArray(b.key) ? b.key.join(',') : b.key);
        continue;
      }
      const ks = [];
      let ok = true;
      for (const raw of b.key) {
        const k = resolveItem(raw);
        if (!k) {
          noteUnmapped(unmappedItems, 'datatft.items', raw);
          ok = false;
          break;
        }
        ks.push(k);
      }
      if (!ok) continue;
      ks.sort();
      const count = Number(b.count) || 0;
      if (!count) continue;

      let unitMap = acc.get(uk);
      if (!unitMap) {
        unitMap = new Map();
        acc.set(uk, unitMap);
      }
      const trioKey = ks.join('|');
      let cur = unitMap.get(trioKey);
      if (!cur) {
        cur = { ks, n: 0, sp: 0, st4: 0, sw: 0, sd: 0 };
        unitMap.set(trioKey, cur);
      }
      cur.n += count;
      cur.sp += (Number(b.place) || 0) * count;
      cur.st4 += (Number(b.top4) || 0) * count;
      cur.sw += (Number(b.won) || 0) * count;
      cur.sd += ((Number(b.place) || 0) - compPlace) * count;
  }
}

async function postDatatftDetail(body, timeout = 30000) {
  let res;
  try {
    res = await fetch('https://api.datatft.com/data/explore/detail', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        origin: 'https://www.datatft.com',
        referer: 'https://www.datatft.com/comps',
        'user-agent': UA,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    });
  } catch (e) {
    const err = new Error(`network: ${e.message || e}`);
    err.network = true;
    throw err;
  }
  let text;
  try { text = await res.text(); } catch (e) {
    const err = new Error(`network reading body: ${e.message || e}`);
    err.network = true;
    throw err;
  }
  let json;
  try { json = JSON.parse(text); } catch { throw new Error(`non-JSON response (HTTP ${res.status})`); }
  if (res.status === 429 || (json && json.code === 42000)) {
    const err = new Error(json && json.code === 42000 ? 'api.datatft.com code 42000 (rate limited)' : `HTTP 429 (rate limited)`);
    err.rateLimited = true;
    err.status = res.status;
    throw err;
  }
  if (res.status >= 500) {
    const err = new Error(`HTTP ${res.status} transient server error`);
    err.network = true;
    throw err;
  }
  if (!res.ok || !json || json.success === false || !json.data) {
    throw new Error(`HTTP ${res.status} code=${json && json.code} message=${json && json.message}`);
  }
  return json;
}

// DataTFT single-hero detail cache: keyed by patch + hero_id; TTL 24~48h (default 36h).
function loadDatatftDetailCache(file = DATATFT_CACHE_FILE) {
  try {
    if (!fs.existsSync(file)) return { version: 1, entries: {} };
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!doc || typeof doc !== 'object') return { version: 1, entries: {} };
    if (!doc.entries || typeof doc.entries !== 'object') doc.entries = {};
    return doc;
  } catch (e) {
    console.warn('      DataTFT detail cache unreadable, starting empty:', e.message);
    return { version: 1, entries: {} };
  }
}

function saveDatatftDetailCache(doc, file = DATATFT_CACHE_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc), 'utf8');
  fs.renameSync(tmp, file);
}

function datatftCacheFresh(entry, now = Date.now()) {
  if (!entry || !entry.fetched_at) return false;
  const t = Date.parse(entry.fetched_at);
  return Number.isFinite(t) && (now - t) <= DATATFT_CACHE_TTL_MS;
}

function applyDatatftDetailData(acc, key, data) {
  if (!data) return false;
  const compPlace = Number(data.base && data.base.place);
  const builds = (Array.isArray(data.equipBuilds) ? data.equipBuilds : []).filter(
    (b) => b && Array.isArray(b.key) && b.key.length === 3 && resolveUnitWithAlias(b.unitKey, 'datatft.units') === key
  );
  if (Number.isFinite(compPlace) && builds.length) {
    addDatatftBuilds(acc, builds, compPlace);
    return true;
  }
  return false;
}

// Strict serial (concurrency=1), random 1200~2500ms spacing between requests, exponential backoff
// 10s -> 30s -> 60s -> 120s (max 4 retries) on 42000 / 429 / network jitter, cache-first + stale fallback.
async function fetchDatatftDetails(acc, missingKeys, opts = {}) {
  const cacheDoc = opts.cacheDoc || loadDatatftDetailCache();
  const cacheOnly = !!opts.cacheOnly;
  const info = {
    requested: missingKeys.length, ok: 0, new_fetch: 0, cache_hits: 0, failed_old_cache: 0,
    failed: [], blocked: false, cache_only: cacheOnly, requests: 0,
    cache_file: DATATFT_CACHE_FILE, cache_ttl_hours: DATATFT_CACHE_TTL_HOURS, patch: DATATFT_PATCH,
  };
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const randomDelay = () => DATATFT_DELAY_MIN_MS + Math.floor(Math.random() * (DATATFT_DELAY_MAX_MS - DATATFT_DELAY_MIN_MS + 1));
  let requests = 0;

  for (let i = 0; i < missingKeys.length; i++) {
    const key = missingKeys[i];
    const u = unitByKey.get(key);
    if (!u || !u.chessId) { info.failed.push(`${key}: no chessId`); continue; }
    const ck = `${DATATFT_PATCH}:${u.chessId}`;
    const cached = cacheDoc.entries ? cacheDoc.entries[ck] : null;

    // cache-first: fresh cache entries never hit network; cache-only mode also uses stale cache; blocked run uses stale fallback
    if (cached && cached.data && (datatftCacheFresh(cached) || cacheOnly || info.blocked)) {
      const fresh = datatftCacheFresh(cached);
      if (applyDatatftDetailData(acc, key, cached.data)) {
        if (fresh) info.cache_hits++;
        else info.failed_old_cache++;
        continue;
      }
    }
    if (cacheOnly || info.blocked) {
      info.failed.push(`${key}: ${info.blocked ? 'skipped after rate limit' : 'cache-only miss'}`);
      continue;
    }

    const body = { id: u.chessId, name: u.name_cn || u.name_en || key, filterTargetType: 'hero', key, version: DATATFT_PATCH, tier: 'emerald' };
    let json = null;
    let lastErr = null;
    for (let attempt = 0; attempt <= 4; attempt++) {
      try {
        if (requests > 0) await wait(randomDelay());
        requests++;
        json = await postDatatftDetail(body);
        break;
      } catch (err) {
        lastErr = err;
        const retryable = !!(err.rateLimited || err.status === 429 || err.network);
        if (attempt < 4 && retryable) {
          const bms = DATATFT_BACKOFF_MS[attempt];
          console.warn(`      DataTFT detail ${key}: ${err.message}; retry ${attempt + 1}/4 after ${Math.round(bms / 1000)}s`);
          await wait(bms);
          continue;
        }
        if (err.rateLimited || err.status === 429) info.blocked = true;
        break;
      }
    }

    if (json && json.data) {
      if (applyDatatftDetailData(acc, key, json.data)) {
        info.new_fetch++;
        cacheDoc.entries[ck] = {
          patch: DATATFT_PATCH, hero_id: u.chessId, unit_key: key,
          fetched_at: new Date().toISOString(), data: json.data,
        };
        saveDatatftDetailCache(cacheDoc);
        continue;
      }
      lastErr = new Error('no 3-item builds');
    }
    // anti-regression: fetch failed -> keep previously cached old data as fallback
    if (cached && cached.data && applyDatatftDetailData(acc, key, cached.data)) {
      info.failed_old_cache++;
      continue;
    }
    info.failed.push(`${key}: ${lastErr ? lastErr.message : 'unknown'}`);
  }
  info.requests = requests;
  info.ok = info.new_fetch + info.cache_hits + info.failed_old_cache;
  info.failed_count = info.failed.length;
  if (info.failed.length) console.warn(`      DataTFT detail failures (${info.failed.length}): ${info.failed.slice(0, 5).join('; ')}`);
  return info;
}

function loadDatatftExtraAcc() {
  const acc = new Map(); // canonical unit -> Map(trioKey -> { ks, n, sp, st4, sw, sd })
  if (!fs.existsSync(DATATFT_DIR)) return acc;
  const files = fs.readdirSync(DATATFT_DIR).filter((f) => f.endsWith('.json')).sort();
  for (const file of files) {
    const j = JSON.parse(fs.readFileSync(path.join(DATATFT_DIR, file), 'utf8'));
    const list = j.data?.explorerDataList || [];
    for (const ed of list) {
      const compPlace = Number(ed.data?.base?.place);
      if (!Number.isFinite(compPlace)) continue;
      addDatatftBuilds(acc, ed.data?.equipBuilds || [], compPlace);
    }
  }
  return acc;
}

function convertDatatftAccToUnits(acc) {
  const out = new Map(); // canonical unit -> { base, items, pairs, trios }
  for (const [uk, trioMap] of acc) {
    const triosRaw = [...trioMap.values()];
    triosRaw.sort((a, b) => b.n - a.n);
    const trios = compactCombos(
      triosRaw.map((t) => ({
        ks: t.ks,
        n: t.n,
        p: r(t.sp / t.n, 2),
        t4: r(t.st4 / t.n, 1),
        w: r(t.sw / t.n, 1),
        d: r(t.sd / t.n, 2),
      })),
      150,
      3
    );

    let totalN = 0;
    let sumP = 0;
    let sumT4 = 0;
    let sumW = 0;
    const pairAgg = new Map();
    const itemAgg = new Map();

    for (const t of triosRaw) {
      totalN += t.n;
      sumP += t.sp;
      sumT4 += t.st4;
      sumW += t.sw;

      const seenPairs = new Set();
      for (let i = 0; i < t.ks.length; i++) {
        for (let j = i + 1; j < t.ks.length; j++) {
          const pk = t.ks[i] + '|' + t.ks[j];
          if (seenPairs.has(pk)) continue;
          seenPairs.add(pk);
          let p = pairAgg.get(pk);
          if (!p) {
            p = { ks: [t.ks[i], t.ks[j]], n: 0, sp: 0, st4: 0, sw: 0, sd: 0 };
            pairAgg.set(pk, p);
          }
          p.n += t.n;
          p.sp += t.sp;
          p.st4 += t.st4;
          p.sw += t.sw;
          p.sd += t.sd;
        }
      }

      const seenItems = new Set(t.ks);
      for (const k of seenItems) {
        let it = itemAgg.get(k);
        if (!it) {
          it = { k, n: 0, sp: 0, st4: 0, sw: 0, sd: 0 };
          itemAgg.set(k, it);
        }
        it.n += t.n;
        it.sp += t.sp;
        it.st4 += t.st4;
        it.sw += t.sw;
        it.sd += t.sd;
      }
    }

    const items = [...itemAgg.values()]
      .map((it) => ({
        k: it.k,
        n: it.n,
        p: r(it.sp / it.n, 2),
        t4: r(it.st4 / it.n, 1),
        w: r(it.sw / it.n, 1),
        d: r(it.sd / it.n, 2),
      }))
      .sort((a, b) => b.n - a.n);

    const pairs = compactCombos(
      [...pairAgg.values()]
        .map((p) => ({
          ks: p.ks,
          n: p.n,
          p: r(p.sp / p.n, 2),
          t4: r(p.st4 / p.n, 1),
          w: r(p.sw / p.n, 1),
          d: r(p.sd / p.n, 2),
        }))
        .sort((a, b) => b.n - a.n),
      120,
      3
    );

    const base = {
      count: totalN,
      place: r(sumP / totalN, 2),
      top4: r(sumT4 / totalN, 1),
      won: r(sumW / totalN, 1),
      builds: trios.length,
    };

    out.set(uk, { base, items, pairs, trios });
  }
  return out;
}

async function buildDatatftData(opts = {}) {
  const acc = loadDatatftExtraAcc();
  const extraAvailable = fs.existsSync(DATATFT_DIR);
  const extraUnits = acc.size;
  let detail = {
    requested: 0, ok: 0, new_fetch: 0, cache_hits: 0, failed_old_cache: 0,
    failed: [], blocked: false, cache_only: !!opts.cacheOnly, requests: 0,
    cache_file: DATATFT_CACHE_FILE, cache_ttl_hours: DATATFT_CACHE_TTL_HOURS, patch: DATATFT_PATCH,
  };
  if (extraAvailable) {
    const missing = [...unitByKey.keys()].filter((uk) => !acc.has(uk));
    if (missing.length) {
      const fetched = await fetchDatatftDetails(acc, missing, { cacheDoc: opts.cacheDoc, cacheOnly: opts.cacheOnly });
      detail = { ...detail, ...fetched };
    }
  }
  detail.extra_units = extraUnits;
  return { byUnit: convertDatatftAccToUnits(acc), detail };
}

async function runDatatftPrefetchOnly() {
  console.log(`[DataTFT prefetch-only] patch=${DATATFT_PATCH} ttl=${DATATFT_CACHE_TTL_HOURS}h cache=${DATATFT_CACHE_FILE}`);
  const acc = loadDatatftExtraAcc();
  const extraUnits = acc.size;
  const cacheDoc = loadDatatftDetailCache();
  const missing = [...unitByKey.keys()].filter((uk) => !acc.has(uk));
  const info = missing.length ? await fetchDatatftDetails(acc, missing, { cacheDoc, cacheOnly: DATATFT_CACHE_ONLY }) : {
    requested: 0, ok: 0, new_fetch: 0, cache_hits: 0, failed_old_cache: 0, failed: [], blocked: false, requests: 0,
  };
  const covered = extraUnits + info.ok;
  console.log(`[DataTFT prefetch-only] extra=${extraUnits} requested=${info.requested} new_fetch=${info.new_fetch} cache_hits=${info.cache_hits} failed_old_cache=${info.failed_old_cache} failed=${info.failed.length} blocked=${info.blocked} coverage_cached=${covered}/${unitByKey.size}${DATATFT_CACHE_ONLY ? ' cache_only' : ''}`);
}

// ---------- Source 4: MetaTFT ----------
const metaUnitMap = new Map(); // canonical unit -> { sourceKey, baseStats }

function placesStats(places) {
  if (!Array.isArray(places)) return null;
  const p8 = new Array(8);
  let n = 0;
  let weighted = 0;
  let top4Sum = 0;
  for (let i = 0; i < 8; i++) {
    const c = Number(places[i]) || 0;
    p8[i] = c;
    n += c;
    weighted += (i + 1) * c;
    if (i < 4) top4Sum += c;
  }
  if (!n) return null;
  const place = weighted / n;
  return {
    n,
    p: r(place, 2),
    t4: r((top4Sum / n) * 100, 1),
    w: r((p8[0] / n) * 100, 1),
    rawP: place,
    places: p8,
  };
}

async function fetchMetatftUnits() {
  const text = await fetchText(METATFT_UNITS_URL, { 'user-agent': UA }, { timeout: 20000, retries: 2 });
  const j = JSON.parse(text);
  const results = Array.isArray(j.results) ? j.results : [];
  metaUnitMap.clear();
  for (const row of results) {
    const uk = resolveUnitWithAlias(row?.unit, 'metatft.units');
    if (!uk) continue;
    const st = placesStats(row?.places);
    if (!st) continue;
    if (metaUnitMap.has(uk)) continue;
    metaUnitMap.set(uk, { sourceKey: row.unit, baseStats: st });
  }
  return {
    updated: j.updated ?? null,
    resolved_patch: j.resolved_patch ?? null,
    units: results.length,
  };
}

function normalizeMetatft(detail, unitBasePlace) {
  const uk = resolveUnitKey(detail?.unit);
  const metaEntry = uk ? metaUnitMap.get(uk) : null;
  const metaStats = metaEntry?.baseStats || null;
  const detailStats = placesStats(detail?.places);
  const srcStats = metaStats || detailStats;

  let basePlace =
    typeof unitBasePlace === 'number' && Number.isFinite(unitBasePlace)
      ? unitBasePlace
      : srcStats
        ? srcStats.rawP
        : null;
  if (basePlace == null) {
    let wn = 0;
    let wsp = 0;
    for (const x of detail?.items || []) {
      const st = placesStats(x?.places);
      if (!st) continue;
      wn += st.n;
      wsp += st.rawP * st.n;
    }
    basePlace = wn ? wsp / wn : null;
  }

  const base = {
    count: srcStats ? srcStats.n : 0,
    place: srcStats ? srcStats.p : null,
    top4: srcStats ? srcStats.t4 : null,
    won: srcStats ? srcStats.w : null,
    builds: 0,
  };
  const deltaOf = (st) => (basePlace == null ? null : r(st.rawP - basePlace, 2));

  // items (merge duplicate canonical keys by summing places)
  const itemAgg = new Map();
  for (const x of detail?.items || []) {
    const raw = x?.itemName;
    const k = resolveItem(raw);
    if (!k) {
      noteUnmapped(unmappedItems, 'metatft.items', raw);
      continue;
    }
    const st = placesStats(x?.places);
    if (!st || st.n < 5) continue;
    let cur = itemAgg.get(k);
    if (!cur) {
      cur = { k, places: new Array(8).fill(0) };
      itemAgg.set(k, cur);
    }
    for (let i = 0; i < 8; i++) cur.places[i] += st.places[i];
  }
  const items = [];
  for (const cur of itemAgg.values()) {
    const st = placesStats(cur.places);
    if (!st || st.n < 5) continue;
    items.push({ k: cur.k, n: st.n, p: st.p, t4: st.t4, w: st.w, d: deltaOf(st) });
  }
  items.sort((a, b) => b.n - a.n);

  // builds -> 3-item trios + direct 2-item pairs
  const trioAgg = new Map();
  const directPairAgg = new Map();
  const accumulate = (agg, ks, places) => {
    const key = ks.join('|');
    let cur = agg.get(key);
    if (!cur) {
      cur = { ks, places: new Array(8).fill(0) };
      agg.set(key, cur);
    }
    for (let i = 0; i < 8; i++) cur.places[i] += places[i];
  };

  for (const b of detail?.builds || []) {
    const parts = typeof b?.buildNames === 'string' ? b.buildNames.split('|').filter(Boolean) : [];
    if (parts.length !== 3 && parts.length !== 2) continue;
    const st = placesStats(b?.places);
    if (!st || st.n < 5) continue;
    const ks = [];
    let ok = true;
    for (const raw of parts) {
      const k = resolveItem(raw);
      if (!k) {
        noteUnmapped(unmappedItems, 'metatft.items', raw);
        ok = false;
        break;
      }
      ks.push(k);
    }
    if (!ok) continue;
    ks.sort();
    accumulate(parts.length === 3 ? trioAgg : directPairAgg, ks, st.places);
  }

  const triosRaw = [];
  for (const cur of trioAgg.values()) {
    const st = placesStats(cur.places);
    if (!st || st.n < 5) continue;
    triosRaw.push({ ks: cur.ks, n: st.n, p: st.p, t4: st.t4, w: st.w, d: deltaOf(st) });
  }
  const trios = compactCombos(triosRaw, 150, 3);

  // derived pairs from count-weighted deduplicated trio sub-multisets
  const derivedPairAgg = new Map();
  for (const cur of trioAgg.values()) {
    const seen = new Set();
    for (let i = 0; i < cur.ks.length; i++) {
      for (let j = i + 1; j < cur.ks.length; j++) {
        const pk = cur.ks[i] + '|' + cur.ks[j];
        if (seen.has(pk)) continue;
        seen.add(pk);
        let p = derivedPairAgg.get(pk);
        if (!p) {
          p = { ks: [cur.ks[i], cur.ks[j]], places: new Array(8).fill(0) };
          derivedPairAgg.set(pk, p);
        }
        for (let t = 0; t < 8; t++) p.places[t] += cur.places[t];
      }
    }
  }

  const pairAgg = new Map();
  for (const [k, v] of directPairAgg) pairAgg.set(k, v);
  for (const [k, v] of derivedPairAgg) {
    if (!pairAgg.has(k)) pairAgg.set(k, v);
  }
  const pairsRaw = [];
  for (const cur of pairAgg.values()) {
    const st = placesStats(cur.places);
    if (!st || st.n < 5) continue;
    pairsRaw.push({ ks: cur.ks, n: st.n, p: st.p, t4: st.t4, w: st.w, d: deltaOf(st) });
  }
  const pairs = compactCombos(pairsRaw, 120, 3);

  base.builds = trios.length;
  return { base, items, pairs, trios };
}

// ---------- Output helpers ----------
function writeJsonWithGz(filePath, obj) {
  const json = JSON.stringify(obj);
  fs.writeFileSync(filePath, json, 'utf8');
  fs.writeFileSync(filePath + '.gz', zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 9 }));
}

function dumpUnmapped(map) {
  const out = {};
  for (const [token, bySource] of map) {
    out[token] = Object.fromEntries(bySource);
  }
  return out;
}

// ---------- Main ----------
async function main() {
  const generatedAt = new Date().toISOString();
  if (DATATFT_SLOW_ONLY) {
    await runDatatftPrefetchOnly();
    return;
  }

  // 1. Tactics.tools
  console.log('[1/5] Fetching Tactics.tools units page...');
  let tacticsPage = null;
  try {
    tacticsPage = await fetchTacticsPage();
    console.log(
      `      patch=${tacticsPage.patch} lastUpdated=${tacticsPage.lastUpdated} units=${Object.keys(tacticsPage.units).length}`
    );
  } catch (err) {
    console.error('      Tactics page failed:', err.message);
  }

  const tacticsByUnit = new Map();
  let tacticsOk = 0;
  if (tacticsPage) {
    const jobs = [];
    const unmatched = [];
    for (const [, u] of unitByKey) {
      const candidates = [u.da_key, ...(aliasesFor.get(u.da_key) || [])];
      const sourceKey = candidates.find((c) => Object.prototype.hasOwnProperty.call(tacticsPage.units, c)) || null;
      if (!sourceKey) {
        unmatched.push(u.da_key);
        continue;
      }
      jobs.push({ catalogKey: u.da_key, sourceKey });
    }
    if (unmatched.length) console.log('      Tactics unmatched catalog units:', unmatched.join(', '));
    console.log(`[2/5] Fetching Tactics.tools stats2 for ${jobs.length} units (concurrency ${CONCURRENCY})...`);

    let done = 0;
    const results = await mapPool(jobs, CONCURRENCY, async (job) => {
      const url = `${TACTICS_STATS_BASE}${encodeURIComponent(job.sourceKey)}/${tacticsPage.patch}/1`;
      try {
        const text = await fetchText(url, { 'user-agent': UA }, { timeout: 10000, retries: 2 });
        const j = JSON.parse(text);
        done++;
        if (done % 20 === 0 || done === jobs.length) console.log(`      tactics stats2 ${done}/${jobs.length}`);
        return { catalogKey: job.catalogKey, sourceKey: job.sourceKey, data: normalizeTactics(j) };
      } catch (err) {
        console.error(`      tactics stats2 FAILED ${job.sourceKey} (${job.catalogKey}): ${err.message}`);
        return { catalogKey: job.catalogKey, sourceKey: job.sourceKey, data: null };
      }
    });
    for (const res of results) {
      if (res.data) {
        tacticsByUnit.set(res.catalogKey, res.data);
        tacticsOk++;
      }
    }
  }

  // 2. OP.GG
  console.log('[3/5] Fetching OP.GG champion meta...');
  const opggByUnit = new Map();
  let opggOk = 0;
  let opggPatch = null;
  try {
    const opgg = await fetchOpggPage();
    opggPatch = opgg.patch || null;
    console.log(
      `      chunks=${opgg.chunks} championStats=${opgg.championStats.length} recommendations=${opgg.recommendations.length} patch=${opggPatch}`
    );
    const statsByUnit = new Map();
    for (const ch of opgg.championStats) {
      const opggKey = ch.characterId || ch.key;
      const uk = resolveUnitWithAlias(opggKey, 'opgg.champions');
      if (!uk) continue;
      statsByUnit.set(uk, { statsEntry: ch, opggKey });
    }
    const recsByUnit = new Map();
    for (const rec of opgg.recommendations) {
      const uk = resolveUnitWithAlias(rec.characterId, 'opgg.recommendations');
      if (!uk) continue;
      let list = recsByUnit.get(uk);
      if (!list) {
        list = [];
        recsByUnit.set(uk, list);
      }
      list.push(rec);
    }
    const jobs = [];
    for (const [uk] of unitByKey) {
      const hit = statsByUnit.get(uk);
      if (!hit) continue;
      jobs.push({ uk, statsEntry: hit.statsEntry, opggKey: hit.opggKey });
    }
    console.log(`      Fetching OP.GG champion detail for ${jobs.length} units (concurrency ${CONCURRENCY})...`);
    let done = 0;
    const results = await mapPool(jobs, CONCURRENCY, async (job) => {
      let detail = null;
      try {
        const decoded = await fetchOpggDetail(job.opggKey);
        detail = normalizeOpggDetail(decoded, job.opggKey, job.uk, job.statsEntry);
      } catch (err) {
        console.error(`      opgg detail FAILED ${job.opggKey} (${job.uk}): ${err.message}`);
      }
      done++;
      if (done % 20 === 0 || done === jobs.length) console.log(`      opgg detail ${done}/${jobs.length}`);
      if (detail && (detail.items.length || detail.trios.length)) {
        return { uk: job.uk, data: detail };
      }
      const fallback = normalizeOpggForUnit(job.statsEntry, recsByUnit.get(job.uk) || []);
      return { uk: job.uk, data: { ...fallback, pairs: [], trios: [] } };
    });
    for (const res of results) {
      if (res.data && (res.data.items.length || res.data.base.count)) {
        opggByUnit.set(res.uk, res.data);
        opggOk++;
      }
    }
  } catch (err) {
    console.error('      OP.GG failed:', err.message);
  }

  // 3. DataTFT
  console.log('[4/5] Reading DataTFT raw files...');
  const datatftRes = await buildDatatftData({ cacheOnly: DATATFT_CACHE_ONLY });
  const datatftByUnit = datatftRes.byUnit;
  const datatftDetail = datatftRes.detail;
  let prevDatatftOk = null;
  try {
    if (fs.existsSync(OUT_INDEX)) {
      const pi = JSON.parse(fs.readFileSync(OUT_INDEX, 'utf8'));
      const po = pi && pi.sources_meta && pi.sources_meta.datatft && pi.sources_meta.datatft.units_ok;
      if (Number.isFinite(Number(po))) prevDatatftOk = Number(po);
    }
  } catch { prevDatatftOk = null; }
  let fallbackPrevOutput = 0;
  for (const uk of unitByKey.keys()) {
    if (datatftByUnit.has(uk)) continue;
    try {
      const fp = path.join(OUT_UNIT_DIR, `${uk}.json`);
      if (!fs.existsSync(fp)) continue;
      const old = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (old && old.datatft && Array.isArray(old.datatft.trios) && old.datatft.trios.length) {
        datatftByUnit.set(uk, old.datatft);
        fallbackPrevOutput++;
      }
    } catch { /* ignore unreadable old unit file */ }
  }
  datatftDetail.fallback_prev_output = fallbackPrevOutput;
  datatftDetail.previous_output_units_ok = prevDatatftOk;
  let datatftOk = 0;
  for (const [uk, data] of datatftByUnit) {
    if (unitByKey.has(uk) && data.trios.length) datatftOk++;
  }
  const datatftCoverage = `${datatftOk}/${unitByKey.size}`;
  datatftDetail.coverage = datatftCoverage;
  console.log(
    `      DataTFT units with builds: ${datatftCoverage} (extra=${datatftDetail.extra_units}, detail_ok=${datatftDetail.ok}/${datatftDetail.requested}, new_fetch=${datatftDetail.new_fetch}, cache_hits=${datatftDetail.cache_hits}, failed_old_cache=${datatftDetail.failed_old_cache}, fallback_prev_output=${fallbackPrevOutput}, failed=${datatftDetail.failed.length}${datatftDetail.blocked ? ', rate_limited' : ''}${DATATFT_CACHE_ONLY ? ', cache_only' : ''})`
  );
  if (prevDatatftOk != null && datatftOk < prevDatatftOk) {
    console.warn(`      WARNING: DataTFT coverage ${datatftCoverage} < previous output ${prevDatatftOk}; check previous unit-items files/cache`);
  }

  // 4. MetaTFT
  console.log('[5/5] Fetching MetaTFT unit stats...');
  const metatftByUnit = new Map();
  let metatftOk = 0;
  let metaPatch = null;
  let metaUpdatedAt = null;
  try {
    const metaInfo = await fetchMetatftUnits();
    const rp = metaInfo.resolved_patch;
    if (typeof rp === 'string') metaPatch = rp || null;
    else if (rp && typeof rp === 'object') metaPatch = `${rp.patch || ''}${rp.b_patch_version || ''}` || null;
    const updMs = Number(metaInfo.updated);
    if (Number.isFinite(updMs) && updMs > 0) metaUpdatedAt = new Date(updMs < 1e12 ? updMs * 1000 : updMs).toISOString();
    console.log(
      `      units=${metaInfo.units} matched=${metaUnitMap.size} patch=${metaPatch} updated=${metaUpdatedAt}`
    );

    const jobs = [];
    for (const [catalogKey, entry] of metaUnitMap) {
      jobs.push({ catalogKey, sourceKey: entry.sourceKey, basePlace: entry.baseStats?.rawP ?? null });
    }
    console.log(`      Fetching MetaTFT unit_detail for ${jobs.length} units (concurrency ${CONCURRENCY})...`);
    let done = 0;
    const results = await mapPool(jobs, CONCURRENCY, async (job) => {
      const url = METATFT_DETAIL_URL + encodeURIComponent(job.sourceKey);
      try {
        const text = await fetchText(url, { 'user-agent': UA }, { timeout: 10000, retries: 2 });
        const j = JSON.parse(text);
        done++;
        if (done % 20 === 0 || done === jobs.length) console.log(`      metatft unit_detail ${done}/${jobs.length}`);
        return { catalogKey: job.catalogKey, sourceKey: job.sourceKey, data: normalizeMetatft(j, job.basePlace) };
      } catch (err) {
        console.error(`      metatft unit_detail FAILED ${job.sourceKey} (${job.catalogKey}): ${err.message}`);
        return { catalogKey: job.catalogKey, sourceKey: job.sourceKey, data: null };
      }
    });
    for (const res of results) {
      if (res.data && (res.data.items.length || res.data.trios.length || res.data.base.count)) {
        metatftByUnit.set(res.catalogKey, res.data);
        metatftOk++;
      }
    }
    console.log(`      MetaTFT units ok: ${metatftOk}`);
  } catch (err) {
    console.error('      MetaTFT failed:', err.message);
  }

  // 5. Build per-unit files + index
  fs.mkdirSync(OUT_UNIT_DIR, { recursive: true });
  const referencedItems = new Set();
  const indexUnits = [];
  let unitFilesWritten = 0;

  for (const [, u] of unitByKey) {
    const key = u.da_key;
    const tactics = tacticsByUnit.get(key) || null;
    const opgg = opggByUnit.get(key) || null;
    const datatft = datatftByUnit.get(key) || null;
    const metatft = metatftByUnit.get(key) || null;

    // collect referenced item keys
    if (tactics) {
      for (const it of tactics.items) referencedItems.add(it.k);
      for (const p of tactics.pairs) for (const k of p.ks) referencedItems.add(k);
      for (const t of tactics.trios) for (const k of t.ks) referencedItems.add(k);
    }
    if (opgg) {
      for (const it of opgg.items) referencedItems.add(it.k);
      for (const t of opgg.trios) for (const k of t.ks) referencedItems.add(k);
    }
    if (datatft) {
      for (const it of datatft.items) referencedItems.add(it.k);
      for (const p of datatft.pairs) for (const k of p.ks) referencedItems.add(k);
      for (const t of datatft.trios) for (const k of t.ks) referencedItems.add(k);
    }
    if (metatft) {
      for (const it of metatft.items) referencedItems.add(it.k);
      for (const p of metatft.pairs) for (const k of p.ks) referencedItems.add(k);
      for (const t of metatft.trios) for (const k of t.ks) referencedItems.add(k);
    }

    const unitIconOk = u.icon && fs.existsSync(path.join(WWW, u.icon));

    const unitPayload = {
      generated_at: generatedAt,
      key,
      cn: u.name_cn ?? null,
      en: u.name_en ?? null,
      cost: u.cost ?? null,
      icon: unitIconOk ? u.icon : null,
      tactics,
      opgg,
      datatft,
      metatft,
    };
    const baseName = key.replace(/[\\/:*?"<>|]/g, '_');
    writeJsonWithGz(path.join(OUT_UNIT_DIR, `${baseName}.json`), unitPayload);
    unitFilesWritten++;

    const pickArtifacts = (src) => {
      if (!src) return [];
      return src.items
        .filter((it) => it.n >= 50 && itemByKey.get(it.k)?.cat === 'artifact')
        .slice()
        .sort((a, b) => {
          const da = a.d ?? Infinity;
          const db = b.d ?? Infinity;
          if (da !== db) return da - db;
          return (b.n || 0) - (a.n || 0);
        })
        .slice(0, 3)
        .map((it) => ({ k: it.k, n: it.n, p: it.p, t4: it.t4, w: it.w, d: it.d }));
    };

    let topTrios = [];
    for (const src of [tactics, metatft, opgg, datatft]) {
      if (src && src.trios && src.trios.length) {
        topTrios = src.trios.slice(0, 3);
        break;
      }
    }

    let topArtifacts = [];
    for (const src of [tactics, metatft, opgg, datatft]) {
      topArtifacts = pickArtifacts(src);
      if (topArtifacts.length) break;
    }

    indexUnits.push({
      key,
      cn: u.name_cn ?? null,
      en: u.name_en ?? null,
      cost: u.cost ?? null,
      icon: unitIconOk ? u.icon : null,
      tactics: tactics
        ? {
            count: tactics.base.count,
            place: tactics.base.place,
            top4: tactics.base.top4,
            won: tactics.base.won,
          }
        : null,
      opgg: opgg
        ? {
            count: opgg.base.count,
            place: opgg.base.place,
            top4: opgg.base.top4,
            won: opgg.base.won,
            builds: opgg.base.builds ?? opgg.trios.length,
          }
        : null,
      datatft: datatft
        ? {
            count: datatft.base.count,
            place: datatft.base.place,
            top4: datatft.base.top4,
            won: datatft.base.won,
            builds: datatft.base.builds,
          }
        : null,
      metatft: metatft
        ? {
            count: metatft.base.count,
            place: metatft.base.place,
            top4: metatft.base.top4,
            won: metatft.base.won,
            builds: metatft.base.builds,
          }
        : null,
      top_trios: topTrios,
      top_artifacts: topArtifacts,
    });
  }

  indexUnits.sort((a, b) => {
    const dc = (b.cost ?? 0) - (a.cost ?? 0);
    if (dc !== 0) return dc;
    const ca = a.tactics?.count || a.opgg?.count || 0;
    const cb = b.tactics?.count || b.opgg?.count || 0;
    if (cb !== ca) return cb - ca;
    return String(a.key).localeCompare(String(b.key));
  });

  const itemMeta = {};
  for (const [k, meta] of itemByKey) {
    if (!referencedItems.has(k)) continue;
    itemMeta[k] = { cn: meta.cn, en: meta.en, cat: meta.cat, icon: meta.icon };
  }

  const tacticsUpdatedAt =
    tacticsPage && tacticsPage.lastUpdated ? new Date(tacticsPage.lastUpdated * 1000).toISOString() : null;

  const index = {
    generated_at: generatedAt,
    set: 19,
    sources_meta: {
      tactics: {
        display_name: 'Tactics.tools',
        region: '外服',
        tier: '钻石+',
        window: '19.1d 当前补丁',
        patch: tacticsPage ? tacticsPage.patch : 16243,
        units_ok: tacticsOk,
        updated_at: tacticsUpdatedAt,
      },
      opgg: {
        display_name: 'OP.GG',
        region: '全球',
        tier: '铂金+',
        window: '近72小时',
        patch: opggPatch || '19.1c',
        units_ok: opggOk,
        note: 'include trios',
      },
      datatft: {
        display_name: 'DataTFT',
        region: '国服',
        tier: '翡翠+',
        window: '近5天',
        patch: DATATFT_PATCH,
        units_ok: datatftOk,
        coverage: datatftCoverage,
        stats: {
          requested: datatftDetail.requested || 0,
          new_fetch: datatftDetail.new_fetch || 0,
          cache_hits: datatftDetail.cache_hits || 0,
          failed_old_cache: datatftDetail.failed_old_cache || 0,
          fallback_prev_output: fallbackPrevOutput,
          failed: (datatftDetail.failed || []).length,
          blocked: !!datatftDetail.blocked,
          cache_ttl_hours: DATATFT_CACHE_TTL_HOURS,
          cache_only: !!DATATFT_CACHE_ONLY,
        },
        note: DATATFT_CACHE_ONLY ? `extra + cache/prev fallback (${datatftOk}/${unitByKey.size})` : `extra + explore/detail (${datatftOk}/${unitByKey.size})`,
      },
      metatft: {
        display_name: 'MetaTFT',
        region: '外服',
        tier: '钻石+',
        window: '近2天',
        patch: metaPatch,
        units_ok: metatftOk,
        updated_at: metaUpdatedAt,
      },
    },
    item_meta: itemMeta,
    units: indexUnits,
  };
  writeJsonWithGz(OUT_INDEX, index);

  // Persist DataTFT coverage stats in manifest.json (明确统计)
  try {
    const manifestPath = path.join(DATA_DIR, 'manifest.json');
    if (fs.existsSync(manifestPath)) {
      const man = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      man.unit_items = {
        generated_at: generatedAt,
        datatft: {
          patch: DATATFT_PATCH,
          units_ok: datatftOk,
          total_units: unitByKey.size,
          coverage: datatftCoverage,
          new_fetch: datatftDetail.new_fetch || 0,
          cache_hits: datatftDetail.cache_hits || 0,
          failed_old_cache: datatftDetail.failed_old_cache || 0,
          fallback_prev_output: fallbackPrevOutput,
          failed: (datatftDetail.failed || []).length,
          blocked: !!datatftDetail.blocked,
          cache_ttl_hours: DATATFT_CACHE_TTL_HOURS,
          cache_only: !!DATATFT_CACHE_ONLY,
        },
      };
      writeJsonWithGz(manifestPath, man);
    }
  } catch (e) {
    console.warn('      manifest unit_items stats update failed:', e.message);
  }

  const totalGzWritten = 1 + unitFilesWritten;
  console.log('\n===== BUILD REPORT =====');
  console.log(`units_total: ${unitByKey.size}`);
  console.log(`tactics_ok: ${tacticsOk}`);
  console.log(`opgg_ok: ${opggOk}`);
  console.log(`datatft_ok: ${datatftOk}`);
  console.log(`metatft_ok: ${metatftOk}`);
  console.log(`unit_files_written: ${unitFilesWritten}`);
  console.log(`total_gz_written: ${totalGzWritten}`);
  console.log(`item_meta_keys: ${Object.keys(itemMeta).length}`);
  console.log(`unmapped_item_keys: ${JSON.stringify(dumpUnmapped(unmappedItems))}`);
  console.log(`unmapped_unit_keys: ${JSON.stringify(dumpUnmapped(unmappedUnits))}`);
  console.log(`aliased_source_unit_keys: ${JSON.stringify(Object.fromEntries(aliasedUnitsUsed))}`);

  const sampleKeys = ['DA_Ahri19', 'DA_Jinx19'];
  for (const sk of sampleKeys) {
    const unit = indexUnits.find((x) => x.key === sk);
    const idx = indexUnits.indexOf(unit);
    const file = path.join(OUT_UNIT_DIR, `${sk}.json`);
    const detail = JSON.parse(fs.readFileSync(file, 'utf8'));
    console.log(`\n----- SAMPLE ${sk} (index #${idx}) -----`);
    console.log(
      JSON.stringify(
        {
          key: unit.key,
          cn: unit.cn,
          en: unit.en,
          cost: unit.cost,
          tactics: unit.tactics,
          opgg: unit.opgg,
          datatft: unit.datatft,
          metatft: unit.metatft,
          tactics_items: detail.tactics ? detail.tactics.items.length : null,
          tactics_pairs: detail.tactics ? detail.tactics.pairs.length : null,
          tactics_trios: detail.tactics ? detail.tactics.trios.length : null,
          tactics_top_items: detail.tactics ? detail.tactics.items.slice(0, 3) : null,
          tactics_top_pairs: detail.tactics ? detail.tactics.pairs.slice(0, 2) : null,
          opgg_items: detail.opgg ? detail.opgg.items.length : null,
          opgg_top_items: detail.opgg ? detail.opgg.items.slice(0, 3) : null,
          datatft_items: detail.datatft ? detail.datatft.items.length : null,
          datatft_pairs: detail.datatft ? detail.datatft.pairs.length : null,
          datatft_trios: detail.datatft ? detail.datatft.trios.length : null,
          datatft_top_items: detail.datatft ? detail.datatft.items.slice(0, 3) : null,
          metatft_items: detail.metatft ? detail.metatft.items.length : null,
          metatft_pairs: detail.metatft ? detail.metatft.pairs.length : null,
          metatft_trios: detail.metatft ? detail.metatft.trios.length : null,
          metatft_top_items: detail.metatft ? detail.metatft.items.slice(0, 3) : null,
          top_trios: unit.top_trios,
          top_artifacts: unit.top_artifacts,
        },
        null,
        1
      )
    );
  }
}

main().catch((err) => {
  console.error('FATAL', err);
  process.exit(1);
});
