#!/usr/bin/env node
// Build the S19 guide page (www/index.html) from collector snapshots.
// Usage:
//   node collector/guide/build_guide.mjs [--out www/index.html] [--patch 19.1c] [--signals path]
// Exit 0 always when the page is written; prints SIGNALS_PENDING when signals for the patch are missing.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { buildEmblemsMulti } from './build_emblems_multi.mjs';

const GUIDE = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.resolve(GUIDE, '..');
const SITE = path.resolve(COLLECTOR, '..');
const RAW = path.join(COLLECTOR, 'raw', 'datatft');
const CATALOG = path.join(COLLECTOR, 'catalog');
const DEFAULT_OUT = path.join(SITE, 'www', 'data', 'mechanics.json');

const j = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const exists = p => { try { return fs.existsSync(p); } catch { return false; } };
const arg = name => { const i = process.argv.indexOf(name); return i >= 0 ? process.argv[i + 1] : null; };

function cmpPatch(a, b) {
  const pa = a.match(/^(\d+)\.(\d+)([a-z]?)$/), pb = b.match(/^(\d+)\.(\d+)([a-z]?)$/);
  if (!pa || !pb) return a.localeCompare(b);
  return (+pa[1] - +pb[1]) || (+pa[2] - +pb[2]) || (pa[3] || '').localeCompare(pb[3] || '');
}
function pickPatch() {
  const forced = arg('--patch') || process.env.TFT_PATCH;
  if (forced) return forced;
  const dirs = fs.readdirSync(RAW, { withFileTypes: true }).filter(d => d.isDirectory() && exists(path.join(RAW, d.name, 'emerald', '5d', 'list.json'))).map(d => d.name).sort(cmpPatch);
  if (!dirs.length) throw new Error('no raw/datatft/<patch>/emerald/5d/list.json');
  return dirs[dirs.length - 1];
}
const PATCH = pickPatch();
const R = path.join(RAW, PATCH, 'emerald', '5d');
const OUT = path.resolve(process.cwd(), arg('--out') || DEFAULT_OUT);
const SIGNALS_FILE = path.resolve(process.cwd(), arg('--signals') || path.join(GUIDE, 'open_signals.json'));
const TPL = path.join(GUIDE, 'page_template.html');

const listDoc = j(path.join(R, 'list.json'));
const rawListRows = Array.isArray(listDoc.data.list) ? listDoc.data.list : [];
const list = rawListRows.filter(x => x && !x.rosterGroup);
const listById = Object.fromEntries(list.map(x => [x.id, x]));
const totalCount = Number(
  listDoc.data.count || (listDoc.data.rosterSnapshot && listDoc.data.rosterSnapshot.total) || 0
);
const DETAIL_DIR = path.join(R, 'details');
const detailFor = (id) => {
  try {
    const p = path.join(DETAIL_DIR, `${id}.json`);
    return exists(p) ? j(p).data : null;
  } catch { return null; }
};
// 19.2+: /team/list omits per-comp stats and roster stars/equips; overlay from /team/detail base + normalized fallback
const normPath = path.join(COLLECTOR, 'normalized', 'datatft.json');
const normRows = exists(normPath) ? j(normPath) : [];
const normById = Object.fromEntries(normRows.map(r => [String(r.source_comp_id), r]));
for (const c of list) {
  const hasStats = ['place', 'top4', 'won', 'playRate'].every(k => typeof c[k] === 'number' && Number.isFinite(c[k]));
  if (!hasStats) {
    const det = detailFor(c.id);
    const b = det && det.base;
    if (b && totalCount > 0 && ['place', 'top4', 'won', 'count'].every(k => typeof b[k] === 'number' && Number.isFinite(b[k]))) {
      if (typeof c.place !== 'number' || !Number.isFinite(c.place)) c.place = b.place;
      if (typeof c.top4 !== 'number' || !Number.isFinite(c.top4)) c.top4 = b.top4;
      if (typeof c.won !== 'number' || !Number.isFinite(c.won)) c.won = b.won;
      if (typeof c.playRate !== 'number' || !Number.isFinite(c.playRate)) c.playRate = b.count / totalCount * 8;
      c._detail_count = b.count;
    } else if (normById[String(c.id)]) {
      const m = normById[String(c.id)].metrics || {};
      if ((typeof c.place !== 'number' || !Number.isFinite(c.place)) && m.avg_place != null) c.place = m.avg_place;
      if ((typeof c.top4 !== 'number' || !Number.isFinite(c.top4)) && m.top4_rate != null) c.top4 = m.top4_rate;
      if ((typeof c.won !== 'number' || !Number.isFinite(c.won)) && m.win_rate != null) c.won = m.win_rate;
      if ((typeof c.playRate !== 'number' || !Number.isFinite(c.playRate)) && m.pick_rate != null) c.playRate = m.pick_rate * 8 / 100;
    }
  }
  if (!Array.isArray(c.heros) || !c.heros.length) {
    const nr = normById[String(c.id)];
    if (nr && Array.isArray(nr.roster)) c.heros = nr.roster.map(u => ({ id: String(u.chessId), key: u.unit_key }));
  }
}
const units = j(path.join(CATALOG, 'units.json'));
const catTraits = j(path.join(CATALOG, 'traits.json'));
const equips = j(path.join(CATALOG, 'equips.json'));
const keymap = j(path.join(CATALOG, 'emblem-keymap.json'));
const detail = j(path.join(R, 'derived', 'emblem-detail.json'));
const derivedRows = j(path.join(R, 'derived', 'emblem-rows.json'));
const estats = j(path.join(R, 'derived', 'emblem-stats.json'));
const sampleDoc = j(path.join(R, 'derived', 'sample.json'));
const notesAll = exists(path.join(GUIDE, 'patch_notes.json')) ? j(path.join(GUIDE, 'patch_notes.json')) : {};
const notes = notesAll[PATCH] || {};
const smeechDoc = j(path.join(GUIDE, 'smeech_rule.json'));
const signalsAll = j(SIGNALS_FILE);
const sigRaw = signalsAll[PATCH] || null;
const sigMap = Array.isArray(sigRaw) ? Object.fromEntries(sigRaw.filter(x => x && x.id != null).map(x => [String(x.id), x.signal])) : sigRaw;
const pending = !sigMap || !Object.keys(sigMap).length;

const errs = [];
const ok = (c, m) => { if (!c) errs.push(m); };
function pickLatestH5(srcDir = path.join(RAW, '_source')) {
  if (!exists(srcDir)) throw new Error('no raw/datatft/_source directory');
  const all = fs.readdirSync(srcDir).filter(f => /^h5-data-cn-\d+-.*\.json$/.test(f));
  const s19 = all.filter(f => /^h5-data-cn-19-.*\.json$/.test(f));
  const candidates = (s19.length ? s19 : all).map(file => {
    const full = path.join(srcDir, file);
    return { file, full, mtimeMs: fs.statSync(full).mtimeMs };
  });
  if (!candidates.length) throw new Error('no h5-data-cn-*.json in raw/datatft/_source');
  const cache = new Map();
  const readCand = (item) => {
    if (cache.has(item.file)) return cache.get(item.file);
    let res;
    try {
      const data = j(item.full);
      res = { ok: true, data, dbTime: Number(data && data.databaseUpdateTime) || 0 };
    } catch {
      res = { ok: false, data: null, dbTime: 0 };
    }
    cache.set(item.file, res);
    return res;
  };
  candidates.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    const tb = readCand(b).dbTime;
    const ta = readCand(a).dbTime;
    if (tb !== ta) return tb - ta;
    return b.file.localeCompare(a.file);
  });
  for (const item of candidates) {
    const r = readCand(item);
    const d = r.data;
    if (r.ok && d && Array.isArray(d.heros19) && d.heros19.length > 0 && Array.isArray(d.races19) && Array.isArray(d.jobs19)) {
      return { file: item.file, full: item.full, mtimeMs: item.mtimeMs, data: d };
    }
  }
  throw new Error('no valid h5-data-cn-*.json in raw/datatft/_source');
}
const h5Picked = pickLatestH5();
const h5File = h5Picked.file;
const h5 = h5Picked.data;
console.log('guide h5 selected:', h5File, 'mtime=' + new Date(h5Picked.mtimeMs).toISOString(), 'databaseUpdateTime=' + (h5.databaseUpdateTime ?? 'null'));

// ---------- catalogs ----------
const unitByChess = Object.fromEntries(units.map(u => [String(u.chessId), u]));
const traitNameByKey = {};
units.forEach(u => (u.traits || []).forEach(t => { traitNameByKey[t.key] = t.name; }));
const equipByKey = Object.fromEntries(equips.map(e => [e.key, e]));
const equipNameById = Object.fromEntries(equips.map(e => [String(e.equipId), e.name]));
const kmByTrait = {};
Object.entries(keymap).forEach(([k, v]) => { kmByTrait[v.traitKey] = { key: k, id: String(v.equipId), name: v.name }; });
ok(Object.keys(keymap).length === 22, 'keymap emblems != 22');

const unlockables = units.filter(u => u.unlockDesc);
const unlockIds = new Set(unlockables.map(u => String(u.chessId)));
const UNLOCK_NAME = {};
unlockables.forEach(u => { UNLOCK_NAME[String(u.chessId)] = u.name; });
if (UNLOCK_NAME['919952'] === '阿卡丽' && UNLOCK_NAME['919953'] === '阿卡丽') {
  UNLOCK_NAME['919952'] += '（K/DA）';
  UNLOCK_NAME['919953'] += '（真实伤害）';
}

const DIFF = { 1: '简单', 2: '适中', 3: '困难' };
const LINE = { 'Fast 8': '速升8级', 'Lvl 5 Roll': '4/5级追三星', 'Lvl 6 Roll': '6级追三星', 'Lvl 7/8 Roll': '7/8级追三星', 'Lvl 6/7 Roll': '6/7级追三星' };
const h5Heroes = Object.fromEntries(h5.heros19.map(h => [h.chessId, h]));
const stratById = {};
fs.readdirSync(path.join(R, 'strategies')).filter(f => f.endsWith('.json')).forEach(f => {
  const s = j(path.join(R, 'strategies', f)).data;
  stratById[Number(s.id)] = s;
});

// ---------- rank order: matching rank probe, else comparator ----------
const rankProbe = (() => {
  if (!exists(path.join(RAW, '_probes'))) return null;
  const files = fs.readdirSync(path.join(RAW, '_probes')).filter(f => /^rank-.*\.json$/.test(f)).sort();
  const target = [...list.map(x => x.id)].sort().join(',');
  for (let i = files.length - 1; i >= 0; i--) {
    try {
      const raw = j(path.join(RAW, '_probes', files[i]));
      const d = raw.data || raw;
      const ids = (d.list || []).map(x => x.id);
      if (ids.length === list.length && [...ids].sort().join(',') === target) return { doc: d, file: files[i] };
    } catch (e) {}
  }
  return null;
})();
const TIER_ORDER = ['S', 'A', 'B', 'C', 'D'];
const rankIds = rankProbe ? rankProbe.doc.list.map(x => x.id)
  : [...list].sort((a, b) => (TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier)) || (b.score - a.score) || (a.place - b.place)).map(x => x.id);
const rankUpdateTime = rankProbe ? rankProbe.doc.updateTime : null;
const rankVersion = rankProbe ? rankProbe.doc.version : null;

// ---------- per comp ----------
const compGames = {};
Object.values(sampleDoc).forEach(c => { compGames[Number(c.comp_id)] = Math.max(...c.entries.map(e => e.base_count)); });
for (const c of list) {
  const det = detailFor(c.id);
  const cnt = det && det.base ? Number(det.base.count) : NaN;
  if (Number.isFinite(cnt) && cnt > 0) compGames[Number(c.id)] = cnt;
  else if (Number.isFinite(c._detail_count)) compGames[Number(c.id)] = c._detail_count;
}
const DATA = rankIds.map((id, i) => {
  const c = listById[id];
  const s = stratById[id];
  ok(!!c && !!s, 'missing comp/strategy ' + id);
  const conds = s && s.conditions ? JSON.parse(s.conditions).filterOptionResults : [];
  const parts = [];
  conds.forEach(x => {
    if (x.type === 'hero') {
      let p = x.name;
      if (x.levelValue !== '任意') p += ' ' + x.levelValue + '星';
      if (x.equipValue === '3') p += ' 3装';
      parts.push(p);
    } else {
      const nm = traitNameByKey[x.key] || traitNameByKey[x.id] || x.name;
      parts.push(nm + ' ' + x.traitLevelText + '层');
    }
  });
  const roster = [...new Set((c.heros || []).map(h => String(h.id)))];
  const genCode = '02' + roster.map(rid => String(unitByChess[rid] ? unitByChess[rid].tftCode : '').padStart(3, '0')).join('').padEnd(30, '0') + 'TFTSet19';
  const srcCode = typeof c.tftCode === 'string' ? c.tftCode : '';
  ok(roster.length <= 10, 'comp ' + id + ' has >10 unique units');
  ok(/^02[0-9a-f]{30}TFTSet19$/i.test(srcCode), 'bad source tftCode ' + id);
  ok(genCode === srcCode, 'generated code != source for ' + id);
  const code = (roster.length <= 10 && /^02[0-9a-f]{30}TFTSet19$/i.test(srcCode)) ? srcCode : null;
  const codeReason = code ? null : (roster.length > 10 ? '该阵容有 ' + roster.length + ' 个唯一棋子，超过 10 个上限' : '源数据无有效阵容码');
  const unlock = roster.filter(rid => unlockIds.has(rid)).map(rid => UNLOCK_NAME[rid]);
  const sig = sigMap && typeof sigMap[String(id)] === 'string' ? sigMap[String(id)].trim() : '';
  const sigPending = !sig;
  if (!sigPending && sig.length > 30) errs.push('open signal too long ' + id + ' (' + sig.length + ')');
  const games = compGames[id] === undefined ? null : compGames[id];
  const share = c.playRate / 8 * 100;
  const lowSample = games !== null ? games < 50 : share < 0.25;
  const anomaly = (share < 0.25 && (c.top4 >= 90 || c.place <= 2)) || (c.won >= 40 && share < 1.25);
  const noteRaw = notes.anomaly_notes && notes.anomaly_notes[String(id)];
  const noteData = typeof noteRaw === 'string' ? noteRaw : (noteRaw && noteRaw.data) || '与其余套量级不匹配，';
  const row = {
    rank: i + 1, id, tier: c.tier, name: c.title,
    pr: c.playRate, top4: c.top4, wn: c.won, pl: c.place,
    line: LINE[(c.tags || [])[0]] || (c.tags || [])[0] || '',
    diff: DIFF[s.difficulty] || String(s.difficulty),
    games, lowSample, code, codeReason,
    gate: parts.join(' / '), openSignal: sig || '⚠ 待归纳（补丁已变）', unlock,
    smeech: roster.includes('919958'),
    anomaly: anomaly
      ? ('源站 playRate ' + c.playRate + '（每局平均 ' + c.playRate + ' 人，份额 ' + (+share.toFixed(3)) + '%）却对应前四 ' + c.top4.toFixed(1) + '% / 登顶 ' + c.won.toFixed(1) + '% / 均名 ' + c.place.toFixed(2) + '；' +
        noteData + '疑似极小样本，不可当作强度依据')
      : null
  };
  if (sigPending) row.sigPending = true;
  return row;
});
const pendingAny = DATA.some(d => d.sigPending);
const pendingCount = DATA.filter(d => d.sigPending).length;
ok(DATA.length === list.length, 'DATA length mismatch');
ok(DATA.every((d, i) => d.rank === i + 1), 'rank sequence');

// ---------- emblem aggregates ----------
const aggMap = new Map();
detail.forEach(row => {
  (row.emblems || []).forEach(em => {
    const km = kmByTrait[em.traitKey];
    if (!km) { ok(false, 'emblem trait unmapped ' + em.traitKey); return; }
    const other = (row.items || []).filter(k => k !== km.key).map(k => (equipByKey[k] ? equipByKey[k].equipId : k));
    const cand = { emblemId: km.id, teamId: Number(row.comp_id), wearerName: row.unit_name, place: row.place, count: row.count, delta: row.delta_place, otherItems: other, basePlace: row.base_place };
    const key = km.id + '|' + row.comp_id;
    const prev = aggMap.get(key);
    if (!prev || cand.delta < prev.delta || (cand.delta === prev.delta && cand.count > prev.count)) aggMap.set(key, cand);
  });
});
const EMBROWS = [...aggMap.values()].map(r => [r.emblemId, r.teamId, r.wearerName, r.place, r.count, r.delta, r.otherItems.map(String), r.basePlace]);
ok(EMBROWS.length === estats.aggregate_rows, 'EMBROWS != aggregate_rows');
derivedRows.forEach(dr => {
  const km = kmByTrait[dr.trait_key];
  const ours = km && EMBROWS.find(r => r[0] === km.id && r[1] === Number(dr.comp_id));
  ok(!!ours, 'derived row missing ' + dr.comp_id + '/' + dr.trait_key);
});

const EMBNAME = {};
Object.entries(keymap).forEach(([k, v]) => { EMBNAME[String(v.equipId)] = v.name; });
const embIdsInRows = [...new Set(EMBROWS.map(r => r[0]))];
const perEmblem = {};
Object.keys(EMBNAME).forEach(id => { perEmblem[id] = { best: null }; });
EMBROWS.forEach(r => {
  const p = perEmblem[r[0]];
  if (!p.best || r[5] < p.best[5] || (r[5] === p.best[5] && r[4] > p.best[4])) p.best = r;
});
const eligibleAgg = EMBROWS.filter(r => r[4] >= 50);
const reliableBest = EMBROWS.filter(r => r[4] >= 50 && r[5] < 0);
const bestSmall = Object.values(perEmblem).filter(p => p.best && p.best[4] < 50).length;
const smallAggRows = EMBROWS.filter(r => r[4] < 50).length;
const deltaPosAggRows = EMBROWS.filter(r => r[5] > 0).length;
const detailHigh = detail.filter(r => r.count >= 50);
const detailHighNeg = detailHigh.filter(r => r.delta_place < 0);
const detailOtherDist = detail.reduce((a, r) => { const k = (r.items || []).length - (r.emblems || []).length; a[k] = (a[k] || 0) + 1; return a; }, {});

const emb76Key = Object.entries(keymap).find(([, v]) => v.equipId === 33076)[0];
let g76 = 0, max76 = 0; const teams76 = new Set();
fs.readdirSync(path.join(R, 'extra')).forEach(f => {
  const ex = j(path.join(R, 'extra', f));
  const cid = Number(f.replace('.json', ''));
  (ex.data.explorerDataList || []).forEach(ed => {
    ((ed.data || {}).unitEquips || []).forEach(u => {
      if (u.key === emb76Key) { g76++; teams76.add(cid); max76 = Math.max(max76, u.count); }
    });
  });
});
const detailCompEmb = new Set();
detail.forEach(r => (r.emblems || []).forEach(e => detailCompEmb.add(r.comp_id + '|' + kmByTrait[e.traitKey].id)));
let singleEmbRows = 0, singleMissing = 0;
fs.readdirSync(path.join(R, 'extra')).forEach(f => {
  const ex = j(path.join(R, 'extra', f));
  const cid = String(Number(f.replace('.json', '')));
  (ex.data.explorerDataList || []).forEach(ed => {
    ((ed.data || {}).unitEquips || []).forEach(u => {
      const ent = Object.entries(keymap).find(([k]) => k === u.key);
      if (!ent) return;
      singleEmbRows++;
      if (!detailCompEmb.has(cid + '|' + ent[1].equipId)) singleMissing++;
    });
  });
});

// ---------- traits / unlock / smeech ----------
const traitTeams = {};
Object.values(stratById).forEach(s => {
  if (!s || !s.conditions) return;
  JSON.parse(s.conditions).filterOptionResults.filter(x => x.type === 'trait').forEach(x => {
    const nm = traitNameByKey[x.key] || traitNameByKey[x.id];
    (traitTeams[nm] = traitTeams[nm] || []).push([Number(s.id), x.traitLevelText]);
  });
});
const rankById = Object.fromEntries(DATA.map(d => [d.id, d.rank]));
const TRAITROWS = Object.entries(traitTeams).map(([name, teams]) => ({ name, teams: teams.sort((a, b) => rankById[a[0]] - rankById[b[0]]) }))
  .sort((a, b) => (b.teams.length - a.teams.length) || a.name.localeCompare(b.name, 'zh'));
const traitCoverTeams = new Set([].concat(...TRAITROWS.map(t => t.teams.map(x => x[0]))));
const UNLOCK = [...unlockables].sort((a, b) => (a.cost - b.cost) || (a.chessId - b.chessId)).map(u => ({ id: u.chessId, name: u.name, price: u.cost, desc: u.unlockDesc }));
UNLOCK.forEach(u => {
  const h = h5Heroes[u.id];
  ok(!!h && h.displayName === u.name && h.unlockDesc === u.desc && Number(h.price) === u.price, 'h5 unlock mismatch ' + u.id);
});
const rule = smeechDoc.unlock;
const smeechTeams = DATA.filter(d => d.smeech).map(d => d.id);
const unlockTeams = DATA.filter(d => d.unlock.length).map(d => d.id);
const priceDist = UNLOCK.reduce((a, u) => { a[u.price] = (a[u.price] || 0) + 1; return a; }, {});

// ---------- derived display values ----------
const patch = PATCH;
const metaFile = path.join(COLLECTOR, 'normalized', 'datatft.meta.json');
let snapISO;
if (exists(metaFile) && j(metaFile).version === PATCH && j(metaFile).snapshot_at) {
  snapISO = j(metaFile).snapshot_at.replace(/\.\d{3}(?=(?:Z|[+-]\d{2}:\d{2})$)/, '');
} else {
  snapISO = fs.statSync(path.join(R, 'list.json')).mtime.toISOString();
}
const snapDisplay = snapISO.slice(0, 16).replace('T', ' ');
const countRaw = String(totalCount || listDoc.data.count);
const countDisplay = Number(countRaw).toLocaleString('en-US');
const teams = DATA.length;
const tierDist = DATA.reduce((a, d) => { a[d.tier] = (a[d.tier] || 0) + 1; return a; }, {});
const tierText = TIER_ORDER.map(t => tierDist[t] || 0).join(' / ');
const maxComp = DATA.reduce((a, d) => (d.pr > a.pr ? d : a), DATA[0]);
const maxShareText = (maxComp.pr / 8 * 100).toFixed(1);
const anomalyComp = DATA.find(d => d.anomaly) || null;
const anomShare = anomalyComp ? (+(anomalyComp.pr / 8 * 100).toFixed(3)) : null;
const lowTeams = DATA.filter(d => d.lowSample).map(d => ({ id: d.id, games: d.games }));
const lowListMeta = lowTeams.map(x => x.id + ' = ' + x.games + ' 局').join('、');
const lowListHint = lowTeams.map(x => x.id + '=' + x.games + ' 局').join('、');
const missingGames = DATA.filter(d => d.games === null).length;
const lowSentence = lowTeams.length
  ? '另有 <b>' + lowTeams.length + '</b> 套 comp 级局数 &lt;50（' + lowListMeta + '），标「小样本」；其余按份额&lt;0.25% 回退判定（' + (missingGames ? missingGames + ' 套无 base.count，按份额回退' : '本快照无缺失') + '）。'
  : '本快照无 comp 级局数 &lt;50 的套；' + (missingGames ? missingGames + ' 套无 base.count，按份额回退判定。' : '');
const anomNoteRaw = anomalyComp && notes.anomaly_notes && notes.anomaly_notes[String(anomalyComp.id)];
const anomNoteMeta = typeof anomNoteRaw === 'string' ? anomNoteRaw : (anomNoteRaw && anomNoteRaw.meta) || '与其余套量级不匹配，';
const anomalyMeta = anomalyComp
  ? 'S 档头名「' + anomalyComp.name + '」每局 <b>' + anomalyComp.pr + ' 人</b>（份额 ' + anomShare + '%）、前四 <b>' + anomalyComp.top4.toFixed(1) + '%</b>、登顶 <b>' + anomalyComp.wn.toFixed(1) + '%</b>、均名 <b>' + anomalyComp.pl.toFixed(2) + '</b>；' +
    anomNoteMeta + '疑似极小样本，不能当“版本答案”看。榜单名次按站点排序原样保留。'
  : '本快照未命中异常值规则（份额极低且前四/均名极端，或登顶异常高且份额很低）。';
const h5Update = new Date(Number(h5.databaseUpdateTime)).toISOString().replace(/\.\d{3}Z$/, 'Z');
const generatedDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
const priceText = Object.keys(priceDist).map(Number).sort((a, b) => a - b).map(k => k + ' 费 ×' + priceDist[k]).join('、');
const singleMissingPct = singleEmbRows ? +(singleMissing / singleEmbRows * 100).toFixed(1) : 0;
const zeroComp = DATA.find(d => d.id === notes.zero_example_id) || DATA.find(d => d.pr <= 0) || DATA[DATA.length - 1];
const zeroPlaceText = notes.zero_example_place || zeroComp.pl.toFixed(2);
const zeroCount = DATA.filter(d => d.pr <= 0).length;
const eligPairs = eligibleAgg.map(r => r[0] + '×' + r[1] + ' count ' + r[4]).join('、');
const eligDeltas = eligibleAgg.map(r => (r[5] >= 0 ? '+' : '') + r[5].toFixed(2)).join(' / ');
const allEligPos = eligibleAgg.length > 0 && eligibleAgg.every(r => r[5] > 0);
const eligText = eligibleAgg.length
  ? '聚合层达到 count≥50 的只有 <b>' + eligibleAgg.length + ' 行</b>（' + eligPairs + '），且' + (allEligPos ? '两行' : '这些行') + ' delta ' + (allEligPos ? '均为正' : '含负值') + '（' + eligDeltas + '）' + (allEligPos ? '，即纹章反而拉低名次。因此本快照没有可标「提升最大」的可靠正向记录，金框不会出现。' : '。') 
  : '聚合层没有 count≥50 的记录，因此本快照没有可标「提升最大」的可靠正向记录，金框不会出现。';

const rankText = rankProbe
  ? '取 <code>api.datatft.com/team/rank</code> 的 ' + rankUpdateTime + ' 快照显示顺序' +
    (rankVersion !== patch ? '（该接口的 version 字段滞后显示 ' + rankVersion + '，但 ' + rankCount() + ' 行阵容集合与统计口径一致；统计数值仍全部来自 ' + patch + ' 的 team/list）' : '（' + rankCount() + ' 行，统计数值仍全部来自 ' + patch + ' 的 team/list）')
  : '按 tier 降序 → score 降序 → place 升序的比较器复算（无匹配的 rank 快照；统计数值来自 ' + patch + ' 的 team/list）';
function rankCount() { return rankIds.length; }

// ---------- 机制节 HTML（供根页 #flow-body / #summary-body 渲染） ----------
const flowHtml = `<ol class="flow">
    <li><b>先查解锁。</b> 核心棋子是否在 ${unlockables.length} 个可解锁名单里？史密奇出现在 ${smeechTeams.length} 套阵中，前置最硬（9 级 + ≥9 非专属羁绊 + 纳什男爵人口 2）；没达成直接换线，不要硬等。→ <a href="#unlock">棋子解锁</a></li>
    <li><b>拿到纹章？</b> → 用<a href="#emblem">纹章筛选</a>查它在哪些阵容里 delta&lt;0 且 count 不过小；delta&gt;0 或 count&lt;50 的组合不要当理由。${patch} 聚合层只有 ${eligibleAgg.length} 行 count≥50${allEligPos ? '，且都为正向 delta，本轮没有可靠的纹章提升结论' : ''}。</li>
    <li><b>有门票羁绊层数</b>（如 7 离子火花、4 主宰、3+ 爵士乐）→ 用「门票羁绊」筛出同羁绊的阵，优先站点名次靠前的一套。</li>
    <li><b>2 阶段低费体系牌重复度高</b>（3+星核心，如 奥拉夫 / 卡特琳娜 / 妮蔻 / 凯南）→ 走 4/5 级或 6 级追三星；否则默认走速升 8 级，8 级再 D。</li>
    <li><b>评级只作参考。</b> 每局平均登场人数最高 ${maxComp.pr} 人（份额 ${maxShareText}%），样本天然稀薄；先确认开局信号与解锁，再比较均名与前四。</li>
  </ol>
  <div class="callout" style="border-left-color:var(--red)">
    <b style="color:var(--red)">3-2 是分水岭。</b> 解锁与开局信号要在 2 阶段确认完；之后换线成本陡增，你已经把经济结构锁在那条线上了。
  </div>`;

const summaryHtml = `<ol class="tk">
    <li><b>先解锁，再谈阵容。</b> S19 的 ${unlockables.length} 个可解锁棋子会直接决定部分阵容能否成立；史密奇 ${smeechTeams.length} 套阵的前置最硬（9 级 + ≥9 非专属羁绊 + 纳什男爵人口 2）。没解锁就换线，而不是硬等。</li>
    <li><b>阵容池是 ${patch} 的新快照。</b> 本页 ${teams} 套的名次、数值与 19.1b 页面不可直接比较；旧页面的评级与强弱结论都不要带进来。</li>
    <li><b>出场率极低仍是常态。</b> 每局平均最高 ${maxComp.pr} 人（份额 ${maxShareText}%），S 档头名 ${anomalyComp ? anomalyComp.pr + ' 人/局（份额 ' + anomShare + '%）' : '未见异常'}——没有“版本答案”，定阵靠开局信号与空位，不靠跟风。</li>
    <li><b>纹章样本在 ${patch} 进一步塌缩。</b> 聚合 ${EMBROWS.length} 行里 ${(smallAggRows / EMBROWS.length * 100).toFixed(1)}% 的 count&lt;50；明细 ${detail.length.toLocaleString('en-US')} 行里 ${(estats.count_lt_50_rows / estats.detail_rows * 100).toFixed(1)}% count&lt;50、${(estats.delta_positive_rows / estats.detail_rows * 100).toFixed(1)}% 的组合 delta&gt;0（合了反而更差）。先看 count，再看 delta；本轮没有可发布的纹章提升结论。</li>
    <li><b>评级与数值会背离。</b> 娑娜挂在 S 档但数据异常；${zeroCount} 套每局出场为 0 的阵容显示「-」（如${zeroComp.name}均名 ${zeroPlaceText}）。评级只说明“上限被认可”，别当稳分。</li>
    <li><b>数据是 API 可得子集。</b> 纹章组合被每弈子 200 条截断，未出现的组合 ≠ 不适用；本页宁可标“未出现 / 被截断”，也不猜一个值。</li>
  </ol>`;

const tplText = fs.readFileSync(TPL, 'utf8');
const toolsMatch = tplText.match(/<section id="tools">[\s\S]*?<\/section>/);
ok(!!toolsMatch, 'page_template missing <section id="tools">');
const gameshotHtml = toolsMatch ? toolsMatch[0] : '';

// ---------- 数据块（不含 DATA：datatft 单源榜单不再进根页） ----------
const itemIdSet = new Set();
EMBROWS.forEach(r => r[6].forEach(id => itemIdSet.add(String(id))));
const ITEMNAME = {};
[...itemIdSet].sort((a, b) => Number(a) - Number(b)).forEach(id => { ITEMNAME[id] = equipNameById[id]; });
const EMB_SINGLE = { '33076': { groups: g76, teams: teams76.size, maxCount: max76 } };

const LINE_ORDER = ['速升8级', '4/5级追三星', '6级追三星', '7/8级追三星', '6/7级追三星'];
const linesGrouped = LINE_ORDER.map(tag => ({
  tag,
  comps: DATA.filter(d => d.line === tag).sort((a, b) => a.rank - b.rank)
    .map(d => ({ id: d.id, name_cn: d.name, rank: d.rank, tier: d.tier })),
})).filter(g => g.comps.length);

const openSignals = {};
let signalMissing = 0;
for (const c of list) {
  const id = String(c.id);
  const sig = sigMap && typeof sigMap[id] === 'string' ? sigMap[id].trim() : '';
  if (sig) openSignals[id] = sig;
  else { openSignals[id] = '⚠ 待归纳（补丁已变）'; signalMissing++; }
}

// 史密奇阵容：按 19.1c roster 重算（不依赖 DATA 标记）
const smeechRosterTeams = list.filter(c => (c.heros || []).some(h => String(h.id) === String(rule.heroId))).map(c => Number(c.id));
{
  const A = new Set(smeechRosterTeams), B = new Set(smeechTeams);
  ok(A.size === B.size && [...A].every(x => B.has(x)), 'smeech roster-derived teams != DATA-derived teams');
}

ok(UNLOCK.length === 32, 'UNLOCK length != 32');
ok(Object.keys(EMBNAME).length === 22, 'EMBNAME keys != 22');
ok(smeechTeams.length >= 1, 'SMEECH_TEAMS empty');
ok(Object.keys(openSignals).length === list.length, 'open_signals count != comps');
ok(linesGrouped.reduce((s, g) => s + g.comps.length, 0) === list.length, 'lines coverage != comps');

const generatedAt = snapISO;
const counts = {
  unlock: UNLOCK.length,
  emblems: Object.keys(EMBNAME).length,
  emblem_rows: EMBROWS.length,
  trait_rows: TRAITROWS.length,
  smeech_teams: smeechTeams.length,
  signals: Object.keys(openSignals).length,
  signals_missing: signalMissing,
  lines_groups: linesGrouped.length,
  item_names: Object.keys(ITEMNAME).length,
};
const mechanics = {
  schema_version: 1,
  generated_at: generatedAt,
  patch,
  set: 19,
  counts,
  unlock: UNLOCK,
  smeech_rule: rule,
  smeech_teams: smeechTeams,
  emblem_names: EMBNAME,
  emblem_rows: EMBROWS,
  emblem_single: EMB_SINGLE,
  item_names: ITEMNAME,
  trait_rows: TRAITROWS,
  lines: linesGrouped,
  open_signals: openSignals,
  signals_pending: pendingAny,
  flow_html: flowHtml,
  summary_html: summaryHtml,
  gameshot_html: gameshotHtml,
};
ok(!('DATA' in mechanics), 'mechanics must not contain DATA');

if (errs.length) {
  console.error('ASSERTION FAILURES (' + errs.length + '):');
  errs.forEach(e => console.error(' - ' + e));
  process.exit(1);
}

// ---------- 史密奇解锁模拟器轻量数据（与 mechanics.json 同一份 S19 源数据） ----------
function buildSmeechData(picked = pickLatestH5()) {
  // 最新 h5（统一按 mtimeMs 降序，其次 databaseUpdateTime、文件名兜底）；与主流程严格同源
  const h5Fresh = picked.data;
  const freshFile = picked.file;
  const raceById = Object.fromEntries((h5Fresh.races19 || []).map(t => [String(t.raceId), t.key]));
  const jobById = Object.fromEntries((h5Fresh.jobs19 || []).map(t => [String(t.jobId), t.key]));
  const h5TraitByKey = Object.fromEntries([...(h5Fresh.races19 || []), ...(h5Fresh.jobs19 || [])].map(t => [t.key, t]));
  const heroBaseKeys = {};
  for (const h of h5Fresh.heros19 || []) {
    const rids = String(h.raceIds == null ? '' : h.raceIds).split(',').map(x => x.trim()).filter(Boolean);
    const jids = String(h.jobIds == null ? '' : h.jobIds).split(',').map(x => x.trim()).filter(Boolean);
    let keys = [...rids.map(id => raceById[id]), ...jids.map(id => jobById[id])].filter(Boolean);
    if (!keys.length) {
      // 回退：h5 英雄的 base races/jobs 名称
      const nameToKey = {};
      for (const t of [...(h5Fresh.races19 || []), ...(h5Fresh.jobs19 || [])]) nameToKey[(t.name || '') + '|' + (t.raceId ? 'race' : 'job')] = t.key;
      const n2k = {};
      for (const t of h5Fresh.races19 || []) n2k['race:' + t.name] = t.key;
      for (const t of h5Fresh.jobs19 || []) n2k['job:' + t.name] = t.key;
      keys = [...(h.races || []).map(n => n2k['race:' + n]), ...(h.jobs || []).map(n => n2k['job:' + n])].filter(Boolean);
      void nameToKey;
    }
    heroBaseKeys[h.chessId] = [...new Set(keys)];
  }
  const catTraitByKey = Object.fromEntries((catTraits || []).map(t => [t.key, t]));
  const baseHeroCount = {};
  for (const ks of Object.values(heroBaseKeys)) for (const k of ks) baseHeroCount[k] = (baseHeroCount[k] || 0) + 1;
  const allTraitKeys = new Set([...(catTraits || []).map(t => t.key), ...Object.keys(h5TraitByKey)]);
  const traitsOut = {};
  for (const key of [...allTraitKeys].sort()) {
    const h5t = h5TraitByKey[key] || {};
    const ct = catTraitByKey[key] || {};
    const levelsRaw = (ct.levels && ct.levels.length ? ct.levels.map(l => l.level) : (h5t.level || []).map(l => l.level)).map(Number).filter(Number.isFinite);
    const thresholds = [...new Set(levelsRaw)].sort((a, b) => a - b);
    const min_threshold = thresholds.length ? thresholds[0] : 1;
    const hero_count = baseHeroCount[key] || 0;
    const is_unique = hero_count <= 1;
    const row = {
      key,
      name_cn: ct.name || h5t.name || key,
      kind: ct.kind || (h5t.raceId != null ? 'race' : 'job'),
      min_threshold,
      thresholds,
      is_unique,
      hero_count,
      icon: 'assets/images/traits/' + key + '.svg',
    };
    const en = h5t.searchNames && h5t.searchNames.US && h5t.searchNames.US[0];
    if (en) row.name_en = en;
    if (ct.conditionalHero != null) row.conditional_hero = ct.conditionalHero;
    if (ct.dynamicCollab) row.dynamic_collab = true;
    traitsOut[key] = row;
  }
  const unlockIds = new Set(unlockables.map(u => String(u.chessId)));
  const conditionalByHero = {};
  for (const t of catTraits || []) {
    if (t.conditionalHero != null) {
      const hid = Number(t.conditionalHero);
      (conditionalByHero[hid] = conditionalByHero[hid] || []).push(t.key);
    }
  }
  const unitByChess = Object.fromEntries(units.map(u => [String(u.chessId), u]));
  const heroesOut = (h5Fresh.heros19 || []).map(h => {
    const cid = Number(h.chessId);
    const cat = unitByChess[String(cid)] || {};
    const h5hero = (h5.heros19 || []).find(x => x.chessId === cid) || {};
    const baseKeys = heroBaseKeys[cid] || [];
    const cond = conditionalByHero[cid] || [];
    const row = {
      chessId: cid,
      key: cat.key || h.key || null,
      tftCode: String(cat.tftCode || h.tftCode || '').padStart(3, '0'),
      name_cn: cat.name || h.displayName || h5hero.displayName || String(cid),
      cost: Number(cat.cost ?? h.price ?? h5hero.price ?? 1),
      pop: Number((rule.population && rule.population[String(cid)]) || 1),
      unlockable: unlockIds.has(String(cid)) || !!h.unlockDesc,
      traits: baseKeys,
      selectable: cid !== Number(rule.heroId),
    };
    if (cond.length) row.conditional_traits = cond.slice();
    if (h.unlockDesc) row.unlock_desc = h.unlockDesc;
    const en = h5hero.searchNames && h5hero.searchNames.US && h5hero.searchNames.US[0];
    if (en) row.name_en = en;
    return row;
  });
  const eligibleKeys = Object.keys(traitsOut).filter(k => !traitsOut[k].is_unique);
  const out = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    patch,
    set: 19,
    source_file: freshFile || h5File || null,
    rule: { heroId: Number(rule.heroId), level: Number(rule.level), traitCount: Number(rule.traitCount), population: rule.population || {} },
    counts: {
      heroes: heroesOut.length,
      selectable: heroesOut.filter(h => h.selectable).length,
      unlockable: heroesOut.filter(h => h.unlockable).length,
      traits_total: Object.keys(traitsOut).length,
      traits_eligible: eligibleKeys.length,
      traits_unique: Object.keys(traitsOut).length - eligibleKeys.length,
    },
    eligible_traits: eligibleKeys,
    traits: traitsOut,
    heroes: heroesOut,
  };
  out.counts.heroes_with_eligible_traits = heroesOut.filter(h => h.traits.some(k => traitsOut[k] && !traitsOut[k].is_unique)).length;
  return out;
}
const smeechData = buildSmeechData(h5Picked);

// ---------- 输出 mechanics.json + .gz（内容不变则不重写，保证幂等） ----------
const text = JSON.stringify(mechanics, null, 2) + '\n';
const buf = Buffer.from(text, 'utf8');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
let prevText = null;
try { prevText = fs.readFileSync(OUT, 'utf8'); } catch { /* 首次生成 */ }
if (prevText !== text) fs.writeFileSync(OUT, buf);
const gzPath = OUT + '.gz';
const gzFresh = exists(gzPath) && fs.statSync(gzPath).mtimeMs >= fs.statSync(OUT).mtimeMs && fs.statSync(gzPath).size > 0;
if (!gzFresh) fs.writeFileSync(gzPath, zlib.gzipSync(buf, { level: 6 }));

// ---------- 输出 smeech-data.json + .gz（与 mechanics.json 同目录，内容不变则不重写） ----------
const SM_PATH = path.join(path.dirname(OUT), 'smeech-data.json');
const smText = JSON.stringify(smeechData) + '\n';
const smBuf = Buffer.from(smText, 'utf8');
let smPrev = null;
try { smPrev = fs.readFileSync(SM_PATH, 'utf8'); } catch { /* 首次生成 */ }
// generated_at 变动不影响幂等判断：比较其余字段
try {
  if (smPrev && smPrev !== smText) {
    const a = JSON.parse(smPrev), b = JSON.parse(smText);
    delete a.generated_at; delete b.generated_at;
    if (JSON.stringify(a) === JSON.stringify(b)) smPrev = smText;
  }
} catch { /* 按原文比较 */ }
if (smPrev !== smText) fs.writeFileSync(SM_PATH, smBuf);
const smGz = SM_PATH + '.gz';
const smGzFresh = exists(smGz) && fs.statSync(smGz).mtimeMs >= fs.statSync(SM_PATH).mtimeMs && fs.statSync(smGz).size > 0;
if (!smGzFresh) fs.writeFileSync(smGz, zlib.gzipSync(smBuf, { level: 6 }));

// 登记到 manifest（根页据此判断机制节可渲染；只对默认输出路径生效）
if (path.resolve(OUT) === path.resolve(DEFAULT_OUT)) {
  const mfPath = path.join(SITE, 'www', 'data', 'manifest.json');
  if (exists(mfPath)) {
    const man = j(mfPath);
    if (Array.isArray(man.outputs)) {
      if (!man.outputs.includes('mechanics.json')) man.outputs.push('mechanics.json');
    } else {
      man.outputs = man.outputs || {};
      man.outputs['mechanics.json'] = { bytes: buf.length };
    }
    man.mechanics = { patch, generated_at: generatedAt, counts };
    if (!Array.isArray(man.outputs) && man.outputs) man.outputs['smeech-data.json'] = { bytes: smBuf.length };
    else if (Array.isArray(man.outputs) && !man.outputs.includes('smeech-data.json')) man.outputs.push('smeech-data.json');
    man.smeech_data = { patch, generated_at: smeechData.generated_at, counts: smeechData.counts };
    const manText = JSON.stringify(man, null, 2) + '\n';
    if (fs.readFileSync(mfPath, 'utf8') !== manText) fs.writeFileSync(mfPath, manText, 'utf8');
  }
}

if (pendingAny) console.log('SIGNALS_PENDING patch=' + patch + ' missing=' + pendingCount + ' comps; placeholder rendered');
console.log('mechanics built:', OUT, buf.length, 'bytes, patch', patch,
  'unlock', counts.unlock, 'embrows', counts.emblem_rows, 'embname', counts.emblems,
  'smeech', counts.smeech_teams, 'traits', counts.trait_rows, 'signals', pendingAny ? 'PENDING' : counts.signals);
console.log('smeech-data built:', SM_PATH, smBuf.length, 'bytes, heroes', smeechData.counts.heroes, 'selectable', smeechData.counts.selectable, 'eligible_traits', smeechData.counts.traits_eligible, 'h5', h5File);

// ---------- 多源纹章/转职推荐（独立文件 emblems-multi.json；失败仅告警不阻塞 mechanics/smeech） ----------
try {
  const wwwDataDir = path.dirname(OUT);
  buildEmblemsMulti({ collectorDir: COLLECTOR, wwwData: wwwDataDir, mechanics, write: true });
} catch (e) {
  console.warn('emblems-multi build skipped:', (e && e.message) || e);
}
