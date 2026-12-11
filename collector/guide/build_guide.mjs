#!/usr/bin/env node
// Build the S19 guide page (www/index.html) from collector snapshots.
// Usage:
//   node collector/guide/build_guide.mjs [--out www/index.html] [--patch 19.1c] [--signals path]
// Exit 0 always when the page is written; prints SIGNALS_PENDING when signals for the patch are missing.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUIDE = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.resolve(GUIDE, '..');
const SITE = path.resolve(COLLECTOR, '..');
const RAW = path.join(COLLECTOR, 'raw', 'datatft');
const CATALOG = path.join(COLLECTOR, 'catalog');
const DEFAULT_OUT = path.join(SITE, 'www', 'index.html');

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
const list = listDoc.data.list;
const listById = Object.fromEntries(list.map(x => [x.id, x]));
const units = j(path.join(CATALOG, 'units.json'));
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
const h5Files = exists(path.join(RAW, '_source')) ? fs.readdirSync(path.join(RAW, '_source')).filter(f => /^h5-data-cn-\d+-.*\.json$/.test(f)) : [];
if (!h5Files.length) throw new Error('no h5-data-cn-*.json in raw/datatft/_source');
const h5 = j(path.join(RAW, '_source', h5Files.sort().pop()));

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
const DATA = rankIds.map((id, i) => {
  const c = listById[id];
  const s = stratById[id];
  ok(!!c && !!s, 'missing comp/strategy ' + id);
  const conds = JSON.parse(s.conditions).filterOptionResults;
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
const countRaw = String(listDoc.data.count);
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

// ---------- page sections ----------
const pendingCallout = pendingAny
  ? '<div class="callout" style="border-left-color:var(--red)"><b style="color:var(--red)">SIGNALS_PENDING</b>：当前补丁 <b>' + patch + '</b> 还有 <b>' + pendingCount + '</b> 套没有开局信号归纳，榜单/纹章/解锁照常重建；开局信号列显示「待归纳（补丁已变）」，未沿用任何旧补丁信号。</div>'
  : '';

const title = '云顶之弈 S19 / ' + patch + ' · 强势阵容、纹章与棋子解锁';
const badges = `<div class="badges">
      <span class="badge gold">赛季 S19</span>
      <span class="badge gold">版本 ${patch}</span>
      <span class="badge">翡翠及以上 · 近 5 天</span>
      <span class="badge">榜单快照 ${snapDisplay}</span>
      <span class="badge">对局数 ${countDisplay}</span>
      <span class="badge">${teams} 套阵容</span>
    </div>`;
const h1 = `<h1>云顶之弈 <span class="accent">S19 · ${patch}</span><br>强势阵容、纹章与棋子解锁</h1>`;
const lede = `<p class="lede">个人学习笔记。数值取自云顶大数据 datatft.com 与站点 /comps 完全同口径的公开接口（版本 ${patch} · 翡翠及以上 · 近 5 天 · ${teams} 套 · 快照 ${snapDisplay} · data.count ${countDisplay}）。出场率一列保留源站 playRate 原值——它是每局平均登场人数（0–8），不是份额百分比；旁边另列按 playRate/8×100 换算的份额。优先级与结论是我自己归纳的，不代表原站观点。页面只保留可核实的条件、数字与游戏机制原文，不复述原站攻略行文。</p>`;

const metaSection = `<section id="meta">
  <h2>版本前提：${patch} 的口径与异常值</h2>
  <p class="sub">这一页所有数字的唯一口径如下；跨段位、跨补丁的数据不可直接比较，本页也不提供 19.1b→${patch} 的涨跌对比。</p>
  <div class="callout">
    <ul>
      <li><b>口径</b>：版本 <b>${patch}</b> · 段位 <b>翡翠及以上（emerald）</b> · 近 <b>5</b> 天 · 快照 <b>${snapISO}</b> · <code>data.count = ${countDisplay}</code>。完整请求体 <code>{"version":"${patch}","season":"19","tier":"emerald","time":5}</code>。data.count 据证据推定为窗口内对局数（extra.base.count ≈ playRate×data.count/8，中位比值 1.013），<b>不是源站声明的样本量</b>；源站不公开单套样本数。</li>
      <li><b>出场率口径</b>：源站 <code>playRate</code> 原值 = <b>每局平均登场人数（0–8）</b>，不是份额百分比。榜单保留原值，另列 <b>份额% = playRate / 8 × 100</b>。证据：站点卡片「出场率」显示裸值、无百分号（37/38 标题精确匹配）。</li>
      <li><b>规模</b>：<b>${teams}</b> 套阵容，tier 五档 S/A/B/C/D（<b>${tierText}</b>）。每局平均登场人数最高的一套「${maxComp.name}」为 <b>${maxComp.pr} 人/局</b>（份额 ${maxShareText}%）——没有“人人抢”的公共选择，开局仍是读开局信号、认领空位。</li>
      <li><b>异常值与小样本</b>：${anomalyMeta}${lowSentence}</li>
      <li><b>棋子解锁</b>：S19 有 <b>${unlockables.length}</b> 个棋子带解锁条件。其中史密奇出现在 <b>${smeechTeams.length}</b> 套榜单阵容里，定阵前必须先确认解锁前置，见<a href="#unlock">棋子解锁</a>一节。</li>
    </ul>
  </div>
</section>`;

const listSection = `<section id="list">
  <h2>完整阵容榜单</h2>
  <p class="sub">${teams} 套全部显示，默认按站点榜单名次（${rankProbe ? '直接采用 <code>/team/rank</code> 快照的显示顺序' : '按 tier → score → place 比较器复算'}，不按均名重排）。点表头改排序、点档位筛选、搜索框支持阵容名 / 开局信号 / 解锁棋子；点整行在新标签页打开该阵容的 datatft 详情页。</p>
${pendingCallout ? '  ' + pendingCallout + '\n' : ''}
  <div class="controls">
    <button class="chip on" data-tier="S">S</button>
    <button class="chip on" data-tier="A">A</button>
    <button class="chip on" data-tier="B">B</button>
    <button class="chip on" data-tier="C">C</button>
    <button class="chip on" data-tier="D">D</button>
    <input id="q" type="search" placeholder="筛选：阵容名 / 开局信号 / 解锁棋子，如 羊刀、法系、史密奇">
    <span class="count" id="count"></span>
  </div>

  <div class="tablewrap">
    <table>
      <thead><tr>
        <th class="n" data-k="rank" title="站点榜单名次">#</th>
        <th data-k="tier">级</th>
        <th data-k="name">阵容</th>
        <th class="n" data-k="pr" title="源站 playRate 原值：每局平均登场人数（0–8），不是份额百分比">场均人数</th>
        <th class="n" data-k="share" title="份额% = playRate / 8 × 100">份额%</th>
        <th class="n" data-k="top4">前四%</th>
        <th class="n" data-k="wn">登顶%</th>
        <th class="n" data-k="pl">均名</th>
        <th data-k="line">节奏线</th>
        <th data-k="diff">难度</th>
        <th>开局定阵信号</th>
        <th>标记 / 阵容码</th>
      </tr></thead>
      <tbody id="tb"></tbody>
    </table>
  </div>
  <p class="hint">点阵容名或整行 → 在<a href="https://www.datatft.com/comp/allinone" target="_blank" rel="noopener noreferrer">云顶大数据</a>新标签页打开完整详情页。<br>
  <b>出场率</b>：源站 <code>playRate</code> 原值为每局平均登场人数（0–8），「份额%」= 原值 ÷ 8 × 100；源站卡片上的「出场率」也是这个裸值、没有百分号，不要当成 0.07% 这样的份额。<br>
  <b>开局信号</b>取自 <code>team/strategy</code> 的 <code>open</code>（开局条件）与 <code>earlyDesc</code>（前期思路），由本页自行归纳成“开局出现 X 就选这套”的短语：保留关键强化名 / 英雄 / 装备类型 / 羁绊，去掉运营细节；不是原站原文，完整攻略以原站为准。open 缺失的阵容标「未标注」，不猜。<br>
  <b>标记</b>：「需解锁」按该套阵容的完整棋子名单（roster）与 ${unlockables.length} 个可解锁棋子取交集，列出最终阵容里需要解锁的弈子名（同名的阿卡丽双形态按「阿卡丽（K/DA）」「阿卡丽（真实伤害）」区分）；「史密奇」按阵容棋子名单判定（${smeechTeams.length} 套）并强制提示解锁前置；「小样本」按 comp 级局数（<code>extra.base.count</code>）&lt;50 判定（${lowListHint}）；「数据异常」只标已知的${anomalyComp ? anomalyComp.name.split(/\s+/).pop() : '异常'}一套。纹章相关内容只出现在下面的<a href="#pick">纹章筛选</a>里。</p>
</section>`;

const pickSection = `<section id="pick">
  <h2>纹章筛选：拿到纹章 → 哪套阵容的名次被拉高</h2>
  <p class="sub">点纹章图标，看它在哪些阵容的三件套里能提升名次、以及另外两件要配什么。数据换为 S19 ${patch}（${Object.keys(EMBNAME).length} 个纹章、${EMBROWS.length} 条阵容×纹章聚合记录）。</p>

  <div class="callout">
    <b>推理链</b>：数据取自每套阵容详情页的「三神装 → 纹章」栏（<code>team/strategy/extra</code>）。每行是一个「纹章 + 另两件装备」的三件组合，带登场次数 count 与组合平均名次。
    <b>差值 delta = 该组合平均名次 − 该弈子/条目基线的平均名次</b>，<u>负数代表名次被拉高，绝对值越大提升越多</u>。
    同一「阵容 × 纹章」只保留 delta 最优的一条；每行右侧标出另两件装备。<b>delta 为正会标红</b>：这个纹章在这套配装下反而更差，别这么合。<b>本快照截断很重，绝大多数最优行的 count 极小，结论必须先看 count。</b>
  </div>

  <div class="sig-groups">
    <div class="sig-group">
      <div class="sig-label">转职纹章 · ${Object.keys(EMBNAME).length} 种 <span>（33056–33077；${embIdsInRows.length} 种在三件组合层有数据，33076 只有单件统计，见下）</span></div>
      <div class="chiprow" id="row-emblem"></div>
      <div class="controls" style="margin-top:12px">
        <span class="mini-label">样本门槛（count）</span>
        <button class="chip sm on" data-min="0">全部</button>
        <button class="chip sm" data-min="50">≥50</button>
        <button class="chip sm" data-min="100">≥100</button>
        <button class="chip sm" data-min="200">≥200</button>
        <span class="count" id="emb-count"></span>
      </div>
    </div>
    <div class="sig-group">
      <div class="sig-label">门票羁绊 · ${TRAITROWS.length} 种 <span>（只覆盖 conditions 里带层数门槛的羁绊与 ${traitCoverTeams.size} 套阵容，不是完整羁绊构成）</span></div>
      <div class="chiprow" id="row-trait"></div>
    </div>
  </div>

  <div id="pick-result" class="pick-result"><p class="pick-empty">点上面任意一个纹章图标或门票羁绊查看结论。</p></div>

  <p class="covnote">
    <b>口径与边界（务必看）</b><br>
    · <b>这是 API 可得子集，不等于站点展示集。</b>已实证 extra 接口每弈子上限 <b>200 条</b>、按 count 降序截断：${teams} 套的 <b>${estats.entries}</b> 个条目里 <b>${estats.entries_at_200}</b> 个恰好 200 条。组合层共 <b>${detail.length.toLocaleString('en-US')}</b> 行明细、聚合 <b>${EMBROWS.length}</b> 行；单件纹章记录 <b>${singleEmbRows.toLocaleString('en-US')}</b> 条中有 <b>${singleMissingPct}%</b> 在该阵容的组合层找不到对应记录。所以「某纹章没出现在某阵容的三件组合里」≠ 不适用，可能只是被截断。<br>
    · <b>33076 高能流行纹章</b>在三件组合层 0 行，但单件统计存在（${g76} 组“阵容×弈子”单件记录、涉及 ${teams76.size} 套阵容、单件 count 最高 ${max76}）——组合层被截断，不是不适用；点它的图标可看专门说明。其余 ${embIdsInRows.length} 个纹章在组合层有数据。<br>
    · <b>33077 的 key 是占位符</b> <code>TFT_Emblem_CHANGEME</code>，实为<b>天才纹章</b>，已计入，不是脏数据。<br>
    · <b>样本分级</b>：聚合 ${EMBROWS.length} 行中 <b>${smallAggRows} 行（${(smallAggRows / EMBROWS.length * 100).toFixed(1)}%）count&lt;50</b>，这些行标「小样本」；全量明细 ${detail.length.toLocaleString('en-US')} 行中 count&lt;50 占 <b>${(estats.count_lt_50_rows / estats.detail_rows * 100).toFixed(1)}%</b>（${estats.count_lt_50_rows.toLocaleString('en-US')} 行）、delta&gt;0 占 <b>${(estats.delta_positive_rows / estats.detail_rows * 100).toFixed(1)}%</b>（${estats.delta_positive_rows} 行）、base 回退 ${estats.base_fallback_rows} 行。默认显示全部，可用上方 count 门槛收紧。<br>
    · <b>差值最优 ≠ 可靠结论</b>：${embIdsInRows.length} 个有数据的纹章里，<b>${bestSmall} 个</b>的差值最优行 count&lt;50；${eligText}明细层 count≥50 的 ${detailHigh.length} 行中有 ${detailHighNeg.length} 行 delta&lt;0，但它们是同一阵容×纹章下的具体配装，不能替代聚合最优。<br>
    · <b>另两件装备</b>：聚合 ${EMBROWS.length} 行全部为 2 件（最优行均来自单纹章组合）；明细层 0 / 1 / 2 件分别为 ${detailOtherDist['0'] || 0} / ${detailOtherDist['1'] || 0} / ${(detailOtherDist['2'] || 0).toLocaleString('en-US')} 行（0 件 = 三件全纹章）。<br>
    · 佩戴者里的两个别名已按源数据 name+id 配对还原：<code>DA_Seraphine19_Indie</code> = 萨勒芬妮、<code>DA_19_Ahri</code> = 阿狸。<br>
    · 羁绊名：${patch} 的 conditions 已改用目录名（旧 titleApi 仍可能带旧串），本页按已验证的 key→目录名统一；纹章图标已本地化自托管，原始来源 <code>static.datatft.com/images/equips/</code>，版权归原作者。
  </p>
</section>`;

const smeechCost = (unitByChess[String(rule.heroId)] || {}).cost;
const smeechDesc = (unitByChess[String(rule.heroId)] || {}).unlockDesc || '';
const unlockSection = `<section id="unlock">
  <h2>棋子解锁：S19 新增的 ${unlockables.length} 道前置条件</h2>
  <p class="sub">S19 里 ${unlockables.length} 个棋子带 <code>unlockDesc</code>（${Object.keys(priceDist).map(Number).sort((a, b) => a - b).join('/')} 费全覆盖）。除史密奇外，其余 ${unlockables.length - 1} 条都是自由文本，没有结构化前置字段——本页原样展示并标注来源，<b>不尝试解析成“等级/羁绊”硬字段</b>（会大量误判）。</p>

  <div class="smeech-card">
    <h3>史密奇（${smeechCost} 费 · chessId ${rule.heroId}）：唯一可计算的结构化规则</h3>
    <p style="margin:0;font-size:14.5px;color:var(--fg);line-height:1.8">unlockDesc 原文：「${smeechDesc}」</p>
    <div class="urule">
      站点 <code>seasonRules["19"].unlock</code> 结构化配置（${smeechDoc.source_file}）：<b>heroId ${rule.heroId} · level ${rule.level} · traitCount ≥ ${rule.traitCount} · population {${Object.keys(rule.population)[0]}: ${rule.population[Object.keys(rule.population)[0]]}}</b><br>
      即：<b>达到 ${rule.level} 级 + 激活至少 ${rule.traitCount} 个非专属羁绊 + 纳什男爵（${Object.keys(rule.population)[0]}）人口 ${rule.population[Object.keys(rule.population)[0]]}</b>。前两条与 unlockDesc 一致；「纳什男爵人口 2」只在结构化配置里出现，原文未提，但它是可计算的门槛。
    </div>
    <div class="steams" id="smeech-teams"></div>
    <p class="warn-line" style="margin-top:8px"><b>这些阵容的定阵建议必须挂解锁前置警示</b>：未达成史密奇解锁条件时，该棋子无法上场，阵容不成立。上面 ${smeechTeams.length} 套阵在榜单里的标记列也标了「史密奇」。</p>
  </div>

  <div id="unlock-groups"></div>

  <p class="covnote">
    <b>来源与边界</b>：<code>unlockDesc</code> 原样取自 datatft.com 的<b>游戏基础数据</b>（h5-data-cn-19，database_update_time ${h5Update}），并与本页 ${patch} 棋子目录逐条核对一致；它是游戏机制规则文本、版权归 Riot Games，不是站内攻略行文，未做改写或翻译。<br>
    · ${unlockables.length} 条中价格分布：${priceText}。<br>
    · <b>阿卡丽有两个同名单位</b>（919952 K/DA、919953 真实伤害），按 chessId 区分，不能按名反查唯一。<br>
    · <b>娑娜（919037）</b>的解锁描述同样原样展示；她的条件羁绊只在携带对应纹章时计入，本页既不按 conditions 反推，也不把自由文本解析成硬字段。<br>
    · 6 个乐器召唤物（砂槌 / 邦戈鼓 / 雨棍 / 尤克里里 / 钢鼓 / 排箫）没有 unlockDesc，不属于可解锁棋子。<br>
    · 除史密奇外，本页不对任何一条自由文本做机读解析；游戏内实际判定以客户端为准。
  </p>
</section>`;

const linesSection = `<section id="lines">
  <h2>节奏线：五类 tags 的分组</h2>
  <p class="sub">直接用源站 <code>tags</code> 分组。${teams} 套全部有标注。组内按榜单名次排序；同组不代表同强度，数值分化很大。</p>
  <div class="grid" id="lines-grid"></div>
  <p class="hint">组内「最优」指<b>站点名次最高</b>，不代表数值可靠：速升8级组的名次最高者${anomalyComp ? '「' + anomalyComp.name + '」是' : ''}<b>数据异常</b>样本（见版本前提），不能作为强度依据。</p>
</section>`;

const flowSection = `<section id="flow">
  <h2>定阵判断流程（我的归纳）</h2>
  <p class="sub">把榜单、纹章与解锁合成一条线；每一步都先确认“开局信号成立”，再谈评级。</p>
  <ol class="flow">
    <li><b>先查解锁。</b> 核心棋子是否在 ${unlockables.length} 个可解锁名单里？史密奇出现在 ${smeechTeams.length} 套阵中，前置最硬（9 级 + ≥9 非专属羁绊 + 纳什男爵人口 2）；没达成直接换线，不要硬等。→ <a href="#unlock">棋子解锁</a></li>
    <li><b>拿到纹章？</b> → 用<a href="#pick">纹章筛选</a>查它在哪些阵容里 delta&lt;0 且 count 不过小；delta&gt;0 或 count&lt;50 的组合不要当理由。${patch} 聚合层只有 ${eligibleAgg.length} 行 count≥50${allEligPos ? '，且都为正向 delta，本轮没有可靠的纹章提升结论' : ''}。</li>
    <li><b>有门票羁绊层数</b>（如 7 离子火花、4 主宰、3+ 爵士乐）→ 用「门票羁绊」筛出同羁绊的阵，优先站点名次靠前的一套。</li>
    <li><b>2 阶段低费体系牌重复度高</b>（3+星核心，如 奥拉夫 / 卡特琳娜 / 妮蔻 / 凯南）→ 走 4/5 级或 6 级追三星；否则默认走速升 8 级，8 级再 D。</li>
    <li><b>评级只作参考。</b> 每局平均登场人数最高 ${maxComp.pr} 人（份额 ${maxShareText}%），样本天然稀薄；先确认开局信号与解锁，再比较均名与前四。</li>
  </ol>
  <div class="callout" style="border-left-color:var(--red)">
    <b style="color:var(--red)">3-2 是分水岭。</b> 解锁与开局信号要在 2 阶段确认完；之后换线成本陡增，你已经把经济结构锁在那条线上了。
  </div>
</section>`;

const tkSection = `<section id="tk">
  <h2>游戏思路总结</h2>
  <ol class="tk">
    <li><b>先解锁，再谈阵容。</b> S19 的 ${unlockables.length} 个可解锁棋子会直接决定部分阵容能否成立；史密奇 ${smeechTeams.length} 套阵的前置最硬（9 级 + ≥9 非专属羁绊 + 纳什男爵人口 2）。没解锁就换线，而不是硬等。</li>
    <li><b>阵容池是 ${patch} 的新快照。</b> 本页 ${teams} 套的名次、数值与 19.1b 页面不可直接比较；旧页面的评级与强弱结论都不要带进来。</li>
    <li><b>出场率极低仍是常态。</b> 每局平均最高 ${maxComp.pr} 人（份额 ${maxShareText}%），S 档头名 ${anomalyComp ? anomalyComp.pr + ' 人/局（份额 ' + anomShare + '%）' : '未见异常'}——没有“版本答案”，定阵靠开局信号与空位，不靠跟风。</li>
    <li><b>纹章样本在 ${patch} 进一步塌缩。</b> 聚合 ${EMBROWS.length} 行里 ${(smallAggRows / EMBROWS.length * 100).toFixed(1)}% 的 count&lt;50；明细 ${detail.length.toLocaleString('en-US')} 行里 ${(estats.count_lt_50_rows / estats.detail_rows * 100).toFixed(1)}% count&lt;50、${(estats.delta_positive_rows / estats.detail_rows * 100).toFixed(1)}% 的组合 delta&gt;0（合了反而更差）。先看 count，再看 delta；本轮没有可发布的纹章提升结论。</li>
    <li><b>评级与数值会背离。</b> 娑娜挂在 S 档但数据异常；${zeroCount} 套每局出场为 0 的阵容显示「-」（如${zeroComp.name}均名 ${zeroPlaceText}）。评级只说明“上限被认可”，别当稳分。</li>
    <li><b>数据是 API 可得子集。</b> 纹章组合被每弈子 200 条截断，未出现的组合 ≠ 不适用；本页宁可标“未出现 / 被截断”，也不猜一个值。</li>
  </ol>
</section>`;

const footer = `<footer>
  <b>数据源与授权</b><br>
  阵容统计数值取自云顶大数据 datatft.com 的 <code>api.datatft.com/team/list</code>，请求体与站点 /comps 前端完全一致：<code>{"version":"${patch}","season":"19","tier":"emerald","time":5}</code>（版本 ${patch} · 翡翠及以上 · 近 5 天 · 快照 ${snapISO} · data.count ${countDisplay} · ${teams} 套）。<b>榜单名次</b>${rankText}。<code>data.count</code> 据证据推定为窗口内对局数（extra.base.count ≈ playRate×data.count/8），不是源站声明的样本量。<br>
  「出场率」列显示源站 <code>playRate</code> 原值（每局平均登场人数 0–8），「份额%」= playRate/8×100。「开局信号」列由 <code>team/strategy</code> 的 <code>open</code> / <code>earlyDesc</code> 归纳改写（非原文）；门票羁绊筛选取自 <code>conditions</code> 结构化字段；「需解锁」标记按阵容完整棋子名单与 ${unlockables.length} 个可解锁棋子取交集；纹章三件套与差值取自 <code>team/strategy/extra</code> 的 <code>explorerDataList / unitEquips</code>（每弈子上限 200 条、按 count 降序截断，数据为 API 可得子集；组合层明细 ${detail.length.toLocaleString('en-US')} 行、聚合 ${EMBROWS.length} 行，base 回退 ${estats.base_fallback_rows} 行）；棋子解锁原文取自站点<b>游戏基础数据</b>（h5-data-cn-19，${h5Update.slice(0, 10)} 更新），史密奇结构化规则取自 <code>${smeechDoc.source_file}</code> 的 <code>seasonRules["19"].unlock</code>。羁绊 / 装备 / 棋子中文名按已验证的 key / id 目录映射，不按英文 key 猜译。19.1b 的 extra.base 是更宽的过滤口径，与 ${patch} 的 comp 级局数不可比，本页不做跨补丁差值对比。<br>
  图标已本地化自托管，原始来源 <code>static.datatft.com/images/equips/</code>，版权归原作者。<br>
  <b>站内攻略行文的引用边界</b>：<code>core / midDesc / finalDesc / tips[].description</code> 等站内攻略行文未出现在本页；<code>open / earlyDesc</code> 仅作开局信号的归纳素材、未原样引用；<code>unlockDesc</code> 是游戏机制规则文本，原样展示并已标注来源。<b>未收录原站攻略原文。</b><br>
  免责声明：非商用、个人学习笔记，不含任何官方或站点背书；阵容名称、羁绊、装备与数值归属 Riot Games / 腾讯。生成于 ${generatedDate}。
</footer>`;

// ---------- serialize constants ----------
const line = (name, val) => 'const ' + name + '=' + val + ';';
const dataJs = 'const DATA=[\n' + DATA.map(d => JSON.stringify(d)).join(',\n') + '\n];';
const embJs = 'const EMBROWS=[\n' + EMBROWS.map(r => JSON.stringify(r)).join(',\n') + '\n];';
const embNameJs = line('EMBNAME', JSON.stringify(EMBNAME));
const itemIdSet = new Set();
EMBROWS.forEach(r => r[6].forEach(id => itemIdSet.add(String(id))));
const ITEMNAME = {};
[...itemIdSet].sort((a, b) => Number(a) - Number(b)).forEach(id => { ITEMNAME[id] = equipNameById[id]; });
const itemNameJs = line('ITEMNAME', JSON.stringify(ITEMNAME));
const EMB_SINGLE = { '33076': { groups: g76, teams: teams76.size, maxCount: max76 } };
const embSingleJs = line('EMB_SINGLE', JSON.stringify(EMB_SINGLE));
const traitJs = 'const TRAITROWS=[\n' + TRAITROWS.map(t => JSON.stringify(t)).join(',\n') + '\n];';
const unlockJs = 'const UNLOCK=[\n' + UNLOCK.map(u => JSON.stringify(u)).join(',\n') + '\n];';
const META = { version: patch, tier: 'emerald', time: 5, snapshot: snapISO, count: countRaw, teams: DATA.length, caliber: '与站点 /comps 前端同 body：{version:"' + patch + '",season:"19",tier:"emerald",time:5}' };
const smeechJs = line('SMEECH_TEAMS', JSON.stringify(smeechTeams)) + '\n' + line('SMEECH_RULE', JSON.stringify(rule));
const dataBlock = [line('META', JSON.stringify(META)), dataJs, embJs, embNameJs, itemNameJs, embSingleJs, traitJs, unlockJs, smeechJs].join('\n');

let html = fs.readFileSync(TPL, 'utf8');
const put = (token, val) => { if (!html.includes(token)) errs.push('template token missing: ' + token); else html = html.replace(token, () => val); };
put('<!--__TITLE__-->', '<title>' + title + '</title>');
put('<!--__BADGES__-->', badges);
put('<!--__H1__-->', h1);
put('<!--__LEDE__-->', lede);
for (const [id, val] of [['META', metaSection], ['LIST', listSection], ['PICK', pickSection], ['UNLOCK', unlockSection], ['LINES', linesSection], ['FLOW', flowSection], ['TK', tkSection]]) {
  put('<!--__SECTION_' + id + '__-->', val);
}
put('<!--__FOOTER__-->', footer);
put('/*__DATA_BLOCK__*/', dataBlock);
html = html.replace('@@PATCH@@', patch);

if (errs.length) {
  console.error('ASSERTION FAILURES (' + errs.length + '):');
  errs.forEach(e => console.error(' - ' + e));
  process.exit(1);
}
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, html, 'utf8');
if (pendingAny) console.log('SIGNALS_PENDING patch=' + patch + ' missing=' + pendingCount + ' comps; placeholder rendered');
console.log('guide built:', OUT, Buffer.byteLength(html, 'utf8'), 'bytes, patch', patch, 'comps', DATA.length, 'signals', pendingAny ? 'PENDING' : 'ok');