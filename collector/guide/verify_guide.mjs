#!/usr/bin/env node
// Independent post-build verification for www/index.html (guide).
// Usage: node collector/guide/verify_guide.mjs [--page path] [--patch 19.1c]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const GUIDE = path.dirname(fileURLToPath(import.meta.url));
const COLLECTOR = path.resolve(GUIDE, '..');
const SITE = path.resolve(COLLECTOR, '..');
const RAW = path.join(COLLECTOR, 'raw', 'datatft');
const CATALOG = path.join(COLLECTOR, 'catalog');
const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const exists = p => { try { return fs.existsSync(p); } catch { return false; } };
const j = p => JSON.parse(fs.readFileSync(p, 'utf8'));
function cmpPatch(a, b) {
  const pa = a.match(/^(\d+)\.(\d+)([a-z]?)$/), pb = b.match(/^(\d+)\.(\d+)([a-z]?)$/);
  if (!pa || !pb) return a.localeCompare(b);
  return (+pa[1] - +pb[1]) || (+pa[2] - +pb[2]) || (pa[3] || '').localeCompare(pb[3] || '');
}
const patch = arg('--patch') || process.env.TFT_PATCH || (() => {
  const dirs = fs.readdirSync(RAW, { withFileTypes: true }).filter(d => d.isDirectory() && exists(path.join(RAW, d.name, 'emerald', '5d', 'list.json'))).map(d => d.name).sort(cmpPatch);
  return dirs[dirs.length - 1];
})();
const R = path.join(RAW, patch, 'emerald', '5d');
const PAGE = path.resolve(process.cwd(), arg('--page') || path.join(SITE, 'www', 'index.html'));
const html = fs.readFileSync(PAGE, 'utf8');

function grab(name) {
  const start = html.indexOf('const ' + name + '=[');
  if (start < 0) throw new Error('block not found: ' + name);
  const end = html.indexOf('\n];', start);
  const src = html.slice(start + ('const ' + name + '=').length, end + 2);
  return eval('(' + src + ')');
}
function grabObj(name) {
  const start = html.indexOf('const ' + name + '={');
  if (start < 0) throw new Error('block not found: ' + name);
  const end = html.indexOf('};', start);
  return JSON.parse(html.slice(start + ('const ' + name + '=').length, end + 1));
}
const result = { pass: [], fail: [] };
const ck = (cond, label) => (cond ? result.pass : result.fail).push(label);

const list = j(path.join(R, 'list.json')).data.list;
const listById = Object.fromEntries(list.map(x => [x.id, x]));
let rankRows = null;
if (exists(path.join(RAW, '_probes'))) {
  const target = list.map(x => x.id).sort().join(',');
  const files = fs.readdirSync(path.join(RAW, '_probes')).filter(f => /^rank-.*\.json$/.test(f)).sort();
  for (let i = files.length - 1; i >= 0; i--) {
    const raw = j(path.join(RAW, '_probes', files[i]));
    const d = raw.data || raw;
    const ids = (d.list || []).map(x => x.id);
    if (ids.length === list.length && [...ids].sort().join(',') === target) { rankRows = d.list; break; }
  }
}
const TIER_ORDER = ['S', 'A', 'B', 'C', 'D'];
const rankIds = rankRows ? rankRows.map(x => x.id)
  : [...list].sort((a, b) => (TIER_ORDER.indexOf(a.tier) - TIER_ORDER.indexOf(b.tier)) || (b.score - a.score) || (a.place - b.place)).map(x => x.id);

const DATA = grab('DATA');
ck(DATA.length === list.length, 'DATA length ' + list.length + ' (got ' + DATA.length + ')');
let mismatch = [];
rankIds.forEach((id, i) => {
  const d = DATA[i], c = listById[id];
  if (!d || !c) { mismatch.push('missing ' + id); return; }
  const checks = { id, rank: i + 1, tier: c.tier, name: c.title, pr: c.playRate, top4: c.top4, wn: c.won, pl: c.place };
  for (const [k, v] of Object.entries(checks)) if (d[k] !== v) mismatch.push(k + ' ' + id);
});
ck(mismatch.length === 0, 'DATA matches rank order + list metrics (mismatches: ' + mismatch.length + ')');
ck(DATA.every((d, i) => d.rank === i + 1), 'embedded ranks 1..' + DATA.length + ' sequential in order');

const sample = j(path.join(R, 'derived', 'sample.json'));
const games = Object.fromEntries(Object.values(sample).map(c => [Number(c.comp_id), Math.max(...c.entries.map(e => e.base_count))]));
ck(DATA.every(d => d.games === games[d.id]), 'every comp games matches extra.base.count max');
const low = DATA.filter(d => d.games < 50).map(d => [d.id, d.games]).sort();
ck(JSON.stringify(low) === JSON.stringify([[16360, 41], [16424, 8]]), 'low-sample comps = 16360(41) / 16424(8)');

const catUnits = j(path.join(CATALOG, 'units.json'));
const catById = Object.fromEntries(catUnits.map(u => [String(u.chessId), u]));
let codeGenBad = 0;
rankIds.forEach((id, i) => {
  const ids = [...new Set((listById[id].heros || []).map(h => String(h.id)))];
  const gen = '02' + ids.map(x => String(catById[x].tftCode).padStart(3, '0')).join('').padEnd(30, '0') + 'TFTSet19';
  if (gen !== DATA[i].code) codeGenBad++;
});
ck(DATA.every(d => typeof d.code === 'string' && /^02[0-9a-f]{30}TFTSet19$/i.test(d.code)), 'all comps carry 40-char 02…TFTSet19 codes');
ck(codeGenBad === 0, 'embedded code == roster-generated code (' + codeGenBad + ' mismatches)');
ck(html.includes('标记 / 阵容码') && html.includes('function codeBtnHTML') && html.includes('navigator.clipboard.writeText') && html.includes("execCommand('copy')"), 'copy-code column + clipboard/fallback present');

const EMBROWS = grab('EMBROWS');
const derived = j(path.join(R, 'derived', 'emblem-rows.json'));
const keymap = j(path.join(CATALOG, 'emblem-keymap.json'));
const kmByTrait = {};
Object.entries(keymap).forEach(([k, v]) => { kmByTrait[v.traitKey] = String(v.equipId); });
ck(EMBROWS.length === derived.length, 'EMBROWS length == derived aggregate (' + EMBROWS.length + ')');
let embBad = 0;
derived.forEach(dr => {
  const eid = kmByTrait[dr.trait_key];
  const o = EMBROWS.find(r => r[0] === eid && r[1] === Number(dr.comp_id));
  if (!o) { embBad++; return; }
  if (Math.abs(o[3] - dr.best.place) > 1e-9 || o[4] !== dr.best.count || Math.abs(o[5] - dr.best.delta_place) > 1e-9 || Math.abs(o[7] - dr.best.base_place) > 1e-9 || o[2] !== dr.best.unit_name) embBad++;
});
ck(embBad === 0, 'EMBROWS matches derived aggregate row by row (mismatches: ' + embBad + ')');

const EMBNAME = grabObj('EMBNAME');
ck(Object.keys(EMBNAME).length === 22, 'EMBNAME 22 emblems (' + Object.keys(EMBNAME).length + ')');
ck(EMBNAME['33077'] === '天才纹章' && EMBNAME['33076'] === '高能流行纹章', '33077/33076 names');
const embInRows = new Set(EMBROWS.map(r => r[0]));
ck(embInRows.size === Object.keys(keymap).length - 1 && !embInRows.has('33076'), 'all but 33076 have combo rows (documented)');

const UNLOCK = grab('UNLOCK');
const srcU = catUnits.filter(u => u.unlockDesc);
ck(UNLOCK.length === srcU.length, 'UNLOCK count matches catalog (' + UNLOCK.length + ')');
const uById = Object.fromEntries(UNLOCK.map(u => [u.id, u]));
ck(srcU.every(u => uById[u.chessId] && uById[u.chessId].name === u.name && uById[u.chessId].price === u.cost && uById[u.chessId].desc === u.unlockDesc), 'UNLOCK fields match catalog');

const ITEMNAME = grabObj('ITEMNAME');
const itemIds = new Set([].concat(...EMBROWS.map(r => r[6])));
ck([...itemIds].every(id => ITEMNAME[id]) && Object.keys(ITEMNAME).length === itemIds.size, 'all other-item ids have names');

const TRAITROWS = grab('TRAITROWS');
const traitTeams = new Set([].concat(...TRAITROWS.map(t => t.teams.map(x => x[0]))));
ck(TRAITROWS.length === 25 && traitTeams.size === 37, 'trait chips 25 / cover 37 (' + TRAITROWS.length + '/' + traitTeams.size + ')');

const script = html.slice(html.indexOf('<script>'));
const s18Leak = ['"33019"', '"33025"', '"33036"', '"33047"', '16297', '16219', '16299'].filter(x => script.includes(x));
ck(s18Leak.length === 0, 'no S18 ids in embedded script');
ck(html.includes('1,922') && html.includes('96.9%') && html.includes('37.3%') && html.includes('365'), 'truncation/noise disclosures present');
ck(html.includes('每局平均登场人数') && html.includes('份额%') && !html.includes('>出场%</th>'), 'playRate semantics disclosed, raw + share columns');
ck(!/<script[^>]+src=/.test(html), 'single-file: no external scripts');
ck(!/<img[^>]*loading="lazy"/.test(html), 'no img uses loading="lazy"');
ck(html.includes('rel="noopener noreferrer"'), 'external links rel noopener noreferrer');
ck(html.includes("const IMG = id => 'assets/images/equips/'"), 'icons are local assets/');
ck((html.match(/href="(meta|diff|sources)\.html"/g) || []).length === 3, '3 nav links to meta/diff/sources');
ck((html.match(/releases\/download\/gameshot-v1\.0/g) || []).length === 2 && html.includes('gh-proxy.com'), 'GameShot GitHub + gh-proxy double link');
ck(html.includes('需解锁') && !html.includes('title="可解锁'), 'unlock badges use roster wording');
const SMEECH_TEAMS = JSON.parse(html.match(/const SMEECH_TEAMS=(\[[^\]]*\]);/)[1]);
ck(JSON.stringify(SMEECH_TEAMS) === JSON.stringify([16415, 16377, 16408, 16409, 16402, 16414, 16372]), 'SMEECH_TEAMS = 7 expected ids');
const SMEECH_RULE = JSON.parse(html.match(/const SMEECH_RULE=(\{.*?\});/)[1]);
ck(SMEECH_RULE.heroId === 919958 && SMEECH_RULE.level === 9 && SMEECH_RULE.traitCount === 9 && SMEECH_RULE.population['919981'] === 2, 'SMEECH_RULE 9/9/2');

console.log('PASS (' + result.pass.length + ')');
result.pass.forEach(x => console.log('  ok  ' + x));
if (result.fail.length) {
  console.log('FAIL (' + result.fail.length + ')');
  result.fail.forEach(x => console.log('  XX  ' + x));
  process.exit(1);
} else {
  console.log('ALL POST-BUILD CHECKS PASSED');
}