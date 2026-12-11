#!/usr/bin/env node
// Real-browser regression for the guide page via Chrome DevTools Protocol.
// Usage: node collector/guide/browser_test_guide.mjs [--page path]
// Requires Chrome (set CHROME_PATH on non-Windows).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const GUIDE = path.dirname(fileURLToPath(import.meta.url));
const SITE = path.resolve(GUIDE, '..', '..');
const arg = n => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
const PAGE = pathToFileURL(path.resolve(process.cwd(), arg('--page') || path.join(SITE, 'www', 'index.html'))).href;
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = Number(process.env.CDP_PORT || 9421);
const PROFILE = path.join(os.tmpdir(), 'tft-guide-chrome-' + process.pid);
const SHOTS = path.join(os.tmpdir(), 'tft-guide-shots-' + process.pid);
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  fs.rmSync(PROFILE, { recursive: true, force: true });
  const chrome = spawn(CHROME, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=' + PORT, '--user-data-dir=' + PROFILE, '--window-size=1280,1000', 'about:blank'], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch('http://127.0.0.1:' + PORT + '/json/list');
      const list = await res.json();
      const page = list.find(t => t.type === 'page');
      if (page) { wsUrl = page.webSocketDebuggerUrl; break; }
    } catch (e) {}
    await sleep(250);
  }
  if (!wsUrl) throw new Error('Chrome CDP not reachable');

  const ws = new WebSocket(wsUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  let seq = 0;
  const pending = new Map();
  const consoleErrors = [], exceptions = [], logErrors = [];
  ws.onmessage = ev => {
    const msg = JSON.parse(ev.data);
    if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
    if (msg.method === 'Runtime.exceptionThrown') exceptions.push(msg.params.exceptionDetails.text + ' ' + ((msg.params.exceptionDetails.exception && msg.params.exceptionDetails.exception.description) || ''));
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') consoleErrors.push(msg.params.args.map(a => a.value || a.description || '').join(' '));
    if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') logErrors.push(msg.params.entry.text + ' @ ' + (msg.params.entry.url || ''));
  };
  const send = (method, params) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, res);
    ws.send(JSON.stringify({ id, method, params: params || {} }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error('timeout ' + method)); } }, 20000);
  });
  const evalJS = async expr => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) throw new Error('eval error: ' + JSON.stringify(r.result.exceptionDetails));
    if (r.exceptionDetails) throw new Error('eval exception: ' + r.exceptionDetails.text);
    return r.result && r.result.result ? r.result.result.value : undefined;
  };
  const mouseClick = async expr => {
    const pt = await evalJS(`(() => { const el=${expr}; el.scrollIntoView({block:'center',inline:'center'}); const r=el.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
    await sleep(250);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pt.x, y: pt.y, button: 'left', clickCount: 1 });
    return pt;
  };

  await send('Runtime.enable');
  await send('Page.enable');
  await send('Log.enable');
  try { await send('Browser.grantPermissions', { origin: 'file://', permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }); } catch (e) {}
  await send('Page.navigate', { url: PAGE });
  for (let i = 0; i < 80; i++) {
    const ready = await evalJS('document.readyState').catch(() => null);
    const rows = await evalJS('document.querySelectorAll("#tb tr.row").length').catch(() => 0);
    if (ready === 'complete' && rows === 38) break;
    await sleep(250);
  }
  await sleep(1000);
  for (let i = 0; i < 60; i++) {
    const pendingImg = await evalJS('[...document.images].filter(i=>!i.complete).length').catch(() => 1);
    if (pendingImg === 0) break;
    await sleep(250);
  }
  await sleep(500);

  const results = [];
  const ck = (cond, label, detail) => results.push({ ok: !!cond, label, detail: detail === undefined ? '' : String(detail) });

  const initial = await evalJS(`(() => ({
    rows: document.querySelectorAll('#tb tr.row').length,
    ranks: [...document.querySelectorAll('#tb tr.row td.n.rk')].map(e=>parseInt(e.textContent)),
    emblems: document.querySelectorAll('#row-emblem .iconchip').length,
    traits: document.querySelectorAll('#row-trait .textchip').length,
    unlockCards: document.querySelectorAll('.ucard').length,
    unlockGroups: document.querySelectorAll('.ugroup').length,
    smeechLinks: document.querySelectorAll('#smeech-teams a').length,
    lineCards: document.querySelectorAll('#lines-grid .card').length,
    countText: document.getElementById('count').textContent,
    firstHref: document.querySelector('#tb tr.row a.ext').href,
    firstTarget: document.querySelector('#tb tr.row a.ext').target,
    firstRel: document.querySelector('#tb tr.row a.ext').rel,
    imgBroken: [...document.images].filter(i=>i.complete && i.naturalWidth===0).map(i=>i.src),
    imgPending: [...document.images].filter(i=>!i.complete).length,
    shareHeader: document.querySelector('th[data-k="share"]') && document.querySelector('th[data-k="share"]').textContent,
    codeButtons: document.querySelectorAll('#tb .copybtn').length,
    codesValid: [...document.querySelectorAll('#tb .copybtn')].every(b=>/^02[0-9a-f]{30}TFTSet19$/i.test(b.dataset.code||''))
  }))()`);
  ck(initial.rows === 38, '38 rows rendered', initial.rows);
  ck(JSON.stringify(initial.ranks) === JSON.stringify(Array.from({ length: 38 }, (_, i) => i + 1)), 'ranks 1..38 sequential', initial.ranks.join(','));
  ck(initial.emblems === 22, '22 emblem chips', initial.emblems);
  ck(initial.traits === 25, '25 trait chips', initial.traits);
  ck(initial.unlockCards === 32, '32 unlock cards', initial.unlockCards);
  ck(initial.unlockGroups === 6, '6 price groups', initial.unlockGroups);
  ck(initial.smeechLinks === 7, '7 Smeech team links', initial.smeechLinks);
  ck(initial.lineCards === 5, '5 rhythm-line cards', initial.lineCards);
  ck(initial.countText === '38 / 38 套', 'count text 38/38', initial.countText);
  ck(initial.shareHeader === '份额%', 'share column header present', initial.shareHeader);
  ck(/\u0023\d+$/.test(initial.firstHref.replace(/%23/, '#')) && /allinone/.test(initial.firstHref), 'row href to datatft detail', initial.firstHref);
  ck(initial.firstTarget === '_blank' && initial.firstRel.includes('noopener') && initial.firstRel.includes('noreferrer'), 'row link _blank + noopener noreferrer', initial.firstTarget + ' ' + initial.firstRel);
  ck(initial.imgBroken.length === 0, 'no broken icons at load', initial.imgBroken.join(','));
  ck(initial.imgPending === 0, 'all icons finished loading', initial.imgPending + ' pending');
  ck(initial.codeButtons === 38 && initial.codesValid, '38 copy buttons with valid 40-char codes', initial.codeButtons + ' valid=' + initial.codesValid);

  const pendingProbe = await evalJS(`(() => {
    const banner=[...document.querySelectorAll('.callout')].some(e=>e.textContent.includes('SIGNALS_PENDING'));
    const gates=[...document.querySelectorAll('#tb .gate')].map(e=>e.textContent);
    return {banner, placeholder:gates.filter(t=>t.includes('待归纳（补丁已变）')).length};
  })()`);
  if (pendingProbe.banner) ck(pendingProbe.placeholder === 38, 'SIGNALS_PENDING banner + 38 placeholders rendered', JSON.stringify(pendingProbe));

  await evalJS(`(() => { window.__openCalls = 0; window.__origOpen = window.open; window.open = function(){ window.__openCalls++; return null; }; })()`);
  const copyCodeVal = await evalJS(`document.querySelector('#tb .copybtn').dataset.code`);
  await mouseClick(`document.querySelector('#tb .copybtn')`);
  await sleep(500);
  const copied = await evalJS(`(async () => { const b=document.querySelector('#tb .copybtn'); let text='', err=''; try { text=await navigator.clipboard.readText(); } catch(e) { err=String(e); } return {text, err, btnText:b.textContent, cls:b.className, openCalls:window.__openCalls}; })()`);
  ck(copied.text === copyCodeVal && copied.btnText === '已复制' && /\bok\b/.test(copied.cls) && copied.openCalls === 0, 'real mouse copy writes exact code to clipboard, shows 已复制, no row open', JSON.stringify({ text: copied.text, btn: copied.btnText, open: copied.openCalls }));
  await sleep(1700);
  const copyRestored = await evalJS(`(() => { const b=document.querySelector('#tb .copybtn'); return {t:b.textContent,c:b.className}; })()`);
  ck(copyRestored.t === '复制阵容码' && !/\bok\b/.test(copyRestored.c), 'copy button text restores after feedback', JSON.stringify(copyRestored));
  await evalJS(`(() => { window.open = window.__origOpen; window.scrollTo(0,0); })()`);

  const fbCode = await evalJS(`(() => { const b=document.querySelectorAll('#tb .copybtn')[1]; window.__origWriteText = navigator.clipboard.writeText.bind(navigator.clipboard); Object.defineProperty(navigator.clipboard, 'writeText', { value: () => Promise.reject(new Error('forced')), configurable: true }); return b.dataset.code; })()`);
  await mouseClick(`document.querySelectorAll('#tb .copybtn')[1]`);
  await sleep(600);
  const fallbackRes = await evalJS(`(async () => { const b=document.querySelectorAll('#tb .copybtn')[1]; let text=''; try { text=await navigator.clipboard.readText(); } catch(e) {} Object.defineProperty(navigator.clipboard, 'writeText', { value: window.__origWriteText, configurable: true }); return {text, btnText:b.textContent, cls:b.className}; })()`);
  ck(fallbackRes.text === fbCode && fallbackRes.btnText === '已复制' && /\bok\b/.test(fallbackRes.cls), 'clipboard rejection falls back to execCommand and copies exact code', JSON.stringify({ text: fallbackRes.text, btn: fallbackRes.btnText }));

  const disabledLogic = await evalJS(`(() => { const html = codeBtnHTML({code:null, codeReason:'该阵容有 11 个唯一棋子，超过 10 个上限'}); const d=document.createElement('div'); d.innerHTML=html; const b=d.firstChild; return {disabled:b.disabled, title:b.getAttribute('title'), text:b.textContent, liveDisabled:document.querySelectorAll('#tb .copybtn:disabled').length}; })()`);
  ck(disabledLogic.disabled && /11/.test(disabledLogic.title) && disabledLogic.text === '无阵容码' && disabledLogic.liveDisabled === 0, '>10-unit code button is disabled with reason (none in 19.1c)', JSON.stringify(disabledLogic));

  const lines = await evalJS(`(() => { const cards=[...document.querySelectorAll('#lines-grid .card')]; return {n:cards.length, firstHasAnomaly:cards[0].textContent.includes('数据异常'), anomTags:document.querySelectorAll('#lines-grid .tag-anom').length}; })()`);
  ck(lines.n === 5 && lines.firstHasAnomaly && lines.anomTags >= 1, 'rhythm-line card flags anomalous best (#1 娑娜)', JSON.stringify(lines));

  const em1 = await evalJS(`(() => { document.querySelector('[data-emb="33056"]').click(); const rows=[...document.querySelectorAll('#pick-result .pick-row')]; const deltas=rows.map(r=>parseFloat(r.querySelector('.dl').textContent.replace('+',''))); return {n:rows.length, firstTeam:rows[0]&&rows[0].querySelector('.pick-name').textContent.trim(), deltas, sorted:deltas.every((v,i)=>i===0||deltas[i-1]<=v), allEmblems:[...document.images].filter(i=>i.complete&&i.naturalWidth===0).length}; })()`);
  ck(em1.n === 19, 'K/DA emblem -> 19 aggregated rows', em1.n);
  ck(em1.sorted, 'K/DA rows sorted by delta asc', em1.deltas.slice(0, 5).join(','));
  ck(em1.deltas[0] === -3.74, 'K/DA min delta -3.74', em1.deltas[0]);
  ck(/16373|亚索/.test(em1.firstTeam), 'K/DA first row is 真实伤害 亚索', em1.firstTeam);
  ck(em1.allEmblems === 0, 'no broken item icons after render', em1.allEmblems);

  const smallBest = await evalJS(`(() => { document.querySelector('[data-emb="33057"]').click(); const rows=[...document.querySelectorAll('#pick-result .pick-row')]; const first=rows[0]; return {n:rows.length, firstHasFlag:!!first.querySelector('.pick-flag'), firstSmall:!!first.querySelector('.cf0'), flagged:rows.filter(r=>r.querySelector('.pick-flag')).length, bestRows:document.querySelectorAll('#pick-result .pick-row.best').length}; })()`);
  ck(!smallBest.firstHasFlag && smallBest.firstSmall, 'small-sample best row is not labeled 提升最大', JSON.stringify(smallBest));
  ck(smallBest.flagged === 0 && smallBest.bestRows === 0, 'no 提升最大 gold frame in 19.1c', JSON.stringify(smallBest));

  const eligible = await evalJS(`(() => { document.querySelector('[data-emb="33071"]').click(); const rows=[...document.querySelectorAll('#pick-result .pick-row')]; const hi=rows.find(r=>/count 60/.test(r.querySelector('.pick-stats').textContent)); return {n:rows.length, hasHi:!!hi, hiSmall:hi?!!hi.querySelector('.cf0'):null, hiBad:hi?!!hi.querySelector('.dl-bad'):null, hiFlag:hi?!!hi.querySelector('.pick-flag'):null, bestRows:document.querySelectorAll('#pick-result .pick-row.best').length}; })()`);
  ck(eligible.hasHi && !eligible.hiSmall && eligible.hiBad && !eligible.hiFlag && eligible.bestRows === 0, 'count>=50 aggregate rendered without 小样本/提升最大 labels', JSON.stringify(eligible));

  const th = await evalJS(`(() => { document.querySelector('#pick .chip.sm[data-min="50"]').click(); const rows=[...document.querySelectorAll('#pick-result .pick-row')]; const counts=rows.map(r=>parseInt((r.querySelector('.pick-stats').textContent.match(/count (\\d+)/)||[])[1])); return {n:rows.length, counts, allGte:counts.every(c=>c>=50)}; })()`);
  ck(th.allGte && th.n === 1, 'threshold >=50 keeps the single eligible row', JSON.stringify(th));
  await evalJS(`document.querySelector('#pick .chip.sm[data-min="0"]').click()`);

  const em76 = await evalJS(`(() => { document.querySelector('[data-emb="33076"]').click(); const t=document.getElementById('pick-result').textContent; return {hasTrunc:t.includes('组合层被截断'), has3:t.includes('3 组'), hasTeams:t.includes('涉及 3 套阵容'), hasMax:t.includes('单件 count 最高 11'), rows:document.querySelectorAll('#pick-result .pick-row').length}; })()`);
  ck(em76.hasTrunc && em76.has3 && em76.hasTeams && em76.hasMax && em76.rows === 0, '33076 shows truncation explanation (3/3/11)', JSON.stringify(em76));

  const tr = await evalJS(`(() => { document.querySelector('[data-trait="花式射手"]').click(); const rows=[...document.querySelectorAll('#pick-result .pick-row')]; return {n:rows.length, stats:rows.map(r=>r.querySelector('.pick-stats').textContent.trim())}; })()`);
  ck(tr.n === 4, 'trait 花式射手 -> 4 teams', tr.n);
  ck(tr.stats.join(' ').includes('4 层') && tr.stats.join(' ').includes('2+ 层'), 'trait levels rendered', tr.stats.join(' | '));

  const search = await evalJS(`(() => { const q=document.getElementById('q'); const fire=v=>{q.value=v;q.dispatchEvent(new Event('input'));return [...document.querySelectorAll('#tb tr.row')].map(r=>r.querySelector('td.n.rk').textContent);}; const smeech=fire('史密奇'); const need=fire('需解锁'); const can=fire('可解锁'); const none=fire('不存在的关键词xyz'); q.value='';q.dispatchEvent(new Event('input')); return {smeech, need, can, none}; })()`);
  ck(search.smeech.length === 7, 'search 史密奇 -> 7 comps', search.smeech.join(','));
  ck(search.need.length === 31, 'search 需解锁 -> 31 comps', search.need.length);
  ck(search.can.length === 31, 'search 可解锁 -> 31 comps (roster-based)', search.can.length);
  ck(search.none.length === 0, 'search unknown -> 0', search.none.length);

  const sortTest = await evalJS(`(() => { const th=document.querySelector('th[data-k="pl"]'); th.click(); const a=[...document.querySelectorAll('#tb tr.row td.hl')].map(e=>parseFloat(e.textContent)); th.click(); const b=[...document.querySelectorAll('#tb tr.row td.hl')].map(e=>parseFloat(e.textContent)); th.click(); th.click(); document.querySelector('th[data-k="rank"]').click(); const c=[...document.querySelectorAll('#tb tr.row td.n.rk')].map(e=>parseInt(e.textContent)); return {asc:a.every((v,i)=>i===0||a[i-1]<=v), desc:b.every((v,i)=>i===0||b[i-1]>=v), back:c[0]===1&&c[37]===38}; })()`);
  ck(sortTest.asc, 'sort place ascending works');
  ck(sortTest.desc, 'sort place descending works');
  ck(sortTest.back, 'sort back to rank 1..38 works');

  const tierTest = await evalJS(`(() => { const sBtn=document.querySelector('#list .chip[data-tier="S"]'); sBtn.click(); const n1=document.querySelectorAll('#tb tr.row').length; const hasS=[...document.querySelectorAll('#tb tr.row .tier')].some(e=>e.textContent==='S'); sBtn.click(); const n2=document.querySelectorAll('#tb tr.row').length; return {n1, hasS, n2}; })()`);
  ck(tierTest.n1 === 36 && !tierTest.hasS && tierTest.n2 === 38, 'tier filter works', JSON.stringify(tierTest));

  const marks = await evalJS(`(() => { const row=[...document.querySelectorAll('#tb tr.row')].find(r=>r.querySelector('a.ext').href.endsWith('#16415')); const r17=[...document.querySelectorAll('#tb tr.row')].find(r=>r.querySelector('a.ext').href.endsWith('#16372')); return {anom:row?row.querySelectorAll('.tag-anom').length:0, smeech:row?row.querySelectorAll('.tag-smeech').length:0, unlock:row?row.querySelectorAll('.tag-unlock').length:0, r17smeech:r17?r17.querySelectorAll('.tag-smeech').length:0, unlockBadgeTotal:document.querySelectorAll('#tb .tag-unlock').length, prText:row?row.children[3].textContent:'', shareText:row?row.children[4].textContent:'', wonText:row?row.children[6].textContent:'', sampleCount:document.querySelectorAll('#tb .tag-sample').length, r24:[...document.querySelectorAll('#tb tr.row')].find(r=>r.querySelector('a.ext').href.endsWith('#16424'))?.querySelector('.tag-sample')?.textContent||'', r36:[...document.querySelectorAll('#tb tr.row')].find(r=>r.querySelector('a.ext').href.endsWith('#16360'))?.querySelector('.tag-sample')?.textContent||''}; })()`);
  ck(marks.anom === 1 && marks.smeech === 1 && marks.unlock === 1, '16415 has anomaly+smeech+unlock markers', JSON.stringify(marks));
  ck(marks.r17smeech === 1, '16372 has smeech marker (roster-based)', marks.r17smeech);
  ck(marks.unlockBadgeTotal === 31, 'unlock badges on 31 comps', marks.unlockBadgeTotal);
  ck(marks.prText === '0.07' && marks.shareText === '0.88', '16415 raw playRate 0.07 + share 0.88', marks.prText + '/' + marks.shareText);
  ck(marks.wonText === '45.9', '16415 win rate 45.9 shown', marks.wonText);
  ck(marks.sampleCount === 2 && marks.r24.includes('8 局') && marks.r36.includes('41 局'), '2 low-sample comps labeled with comp games (8 / 41)', JSON.stringify({ n: marks.sampleCount }));

  const zeroPr = await evalJS(`(() => { const row=[...document.querySelectorAll('#tb tr.row')].find(r=>r.querySelector('a.ext').href.endsWith('#16347')); return row?{pr:row.children[3].textContent, share:row.children[4].textContent}:''; })()`);
  ck(zeroPr.pr.trim() === '-' && zeroPr.share.trim() === '-', '16347 playRate 0 displays as - (raw + share)', JSON.stringify(zeroPr));

  const pickWarn = await evalJS(`(() => { document.querySelector('[data-emb="33056"]').click(); const rows=[...document.querySelectorAll('#pick-result .pick-row')]; const warn=rows.filter(r=>r.textContent.includes('解锁前置')).length; const names=[...document.querySelectorAll('#pick-result .itemline span:last-child')].slice(0,4).map(e=>e.textContent); const zero=rows.filter(r=>r.textContent.includes('三件全纹章')).length; const itemCounts=rows.map(r=>r.querySelectorAll('.itembox .itemline').length); return {n:rows.length, warn, names, zero, allTwo:itemCounts.every(c=>c===2)}; })()`);
  ck(pickWarn.warn > 0, 'pick rows carry smeech unlock warning', pickWarn.warn + '/' + pickWarn.n);
  ck(pickWarn.names.length > 0 && pickWarn.names.every(n => n && !/^DA_/.test(n)), 'item names rendered (no raw keys)', pickWarn.names.join(','));
  ck(pickWarn.zero === 0 && pickWarn.allTwo, 'all aggregate rows show their two other items', JSON.stringify({ zero: pickWarn.zero, allTwo: pickWarn.allTwo }));

  await evalJS(`(() => { document.querySelector('[data-emb="33056"]').click(); window.scrollTo(0,0); })()`);
  await sleep(800);

  const vis = await evalJS(`(() => {
    const rgb = s => { const m = (s || '').match(/[\\d.]+/g); return m ? m.map(Number) : null; };
    const L = c => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const l1 = L(a), l2 = L(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const bgOf = el => { const stack = []; let n = el; while (n && n.nodeType === 1) { const c = rgb(getComputedStyle(n).backgroundColor); if (c) stack.push(c); n = n.parentElement; } let base = [244, 240, 230]; for (let i = stack.length - 1; i >= 0; i--) { const c = stack[i]; const a = c.length > 3 ? c[3] : 1; if (a > 0) base = [c[0]*a + base[0]*(1-a), c[1]*a + base[1]*(1-a), c[2]*a + base[2]*(1-a)]; } return base; };
    const out = {};
    out.bodyLum = L(rgb(getComputedStyle(document.body).backgroundColor).slice(0, 3));
    const name = document.querySelector('#tb tr.row .name a.ext, #tb tr.row .name');
    out.fg = ratio(rgb(getComputedStyle(name).color).slice(0, 3), bgOf(name));
    const gate = document.querySelector('#tb tr.row .gate');
    out.dim = ratio(rgb(getComputedStyle(gate).color).slice(0, 3), bgOf(gate));
    const hl = document.querySelector('#tb .hl'); out.hl = hl ? ratio(rgb(getComputedStyle(hl).color).slice(0, 3), bgOf(hl)) : 0;
    const th = document.querySelector('th'); out.th = ratio(rgb(getComputedStyle(th).color).slice(0, 3), rgb(getComputedStyle(th).backgroundColor).slice(0, 3));
    const rk = document.querySelector('#tb tr.row td.n.rk'); out.rk = ratio(rgb(getComputedStyle(rk).color).slice(0, 3), bgOf(rk));
    const tiers = ['S','A','B','C','D'].map(k => { const el = document.querySelector('.tier.T-' + k); return el ? { k, color: getComputedStyle(el).color, ratio: ratio(rgb(getComputedStyle(el).color).slice(0, 3), bgOf(el)) } : null; });
    out.tiers = tiers;
    const tc = tiers.map(t => rgb(t.color).slice(0, 3)); out.tierMinDist = 999;
    for (let i = 0; i < tc.length; i++) for (let j = i + 1; j < tc.length; j++) out.tierMinDist = Math.min(out.tierMinDist, Math.hypot(tc[i][0]-tc[j][0], tc[i][1]-tc[j][1], tc[i][2]-tc[j][2]));
    return out;
  })()`);
  ck(vis.bodyLum >= 0.6, 'light theme: body luminance >= 0.6', vis.bodyLum.toFixed(3));
  ck(vis.fg >= 4.5 && vis.dim >= 4.5 && vis.th >= 4.5 && vis.rk >= 4.5 && vis.hl >= 4.5, 'text contrast AA >= 4.5 (name/gate/th/rk/hl)', JSON.stringify({ fg: +vis.fg.toFixed(2), dim: +vis.dim.toFixed(2), th: +vis.th.toFixed(2), rk: +vis.rk.toFixed(2), hl: +vis.hl.toFixed(2) }));
  ck(vis.tiers.every(t => t && t.ratio >= 4.5) && vis.tierMinDist >= 40, 'tier S/A/B/C/D each AA >= 4.5 and mutually distinguishable', JSON.stringify({ minDist: +vis.tierMinDist.toFixed(0) }));

  const delta = await evalJS(`(() => {
    const rgb = s => { const m = (s || '').match(/[\\d.]+/g); return m ? m.map(Number) : null; };
    const L = c => { const f = v => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
    const ratio = (a, b) => { const l1 = L(a), l2 = L(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
    const bgOf = el => { const stack = []; let n = el; while (n && n.nodeType === 1) { const c = rgb(getComputedStyle(n).backgroundColor); if (c) stack.push(c); n = n.parentElement; } let base = [244, 240, 230]; for (let i = stack.length - 1; i >= 0; i--) { const c = stack[i]; const a = c.length > 3 ? c[3] : 1; if (a > 0) base = [c[0]*a + base[0]*(1-a), c[1]*a + base[1]*(1-a), c[2]*a + base[2]*(1-a)]; } return base; };
    document.querySelector('[data-emb="33056"]').click();
    const good = document.querySelector('#pick-result .dl-good'); const bad = document.querySelector('#pick-result .dl-bad'); const out = {};
    if (good) out.good = ratio(rgb(getComputedStyle(good).color).slice(0, 3), bgOf(good));
    if (bad) out.bad = ratio(rgb(getComputedStyle(bad).color).slice(0, 3), bgOf(bad));
    out.goodColor = good ? getComputedStyle(good).color : ''; out.badColor = bad ? getComputedStyle(bad).color : '';
    out.differ = !!good && !!bad && out.goodColor !== out.badColor;
    document.querySelector('[data-emb="33056"]').click();
    return out;
  })()`);
  ck(delta.good >= 4.5 && delta.bad >= 4.5 && delta.differ, 'delta green/red AA >= 4.5 and distinct', JSON.stringify({ good: +delta.good.toFixed(2), bad: +delta.bad.toFixed(2), differ: delta.differ }));

  ck(exceptions.length === 0, 'no uncaught JS exceptions', exceptions.join(' | '));
  ck(consoleErrors.length === 0, 'no console.error calls', consoleErrors.join(' | '));
  const relevantLog = logErrors.filter(e => !/favicon/i.test(e) && !/net::ERR_/.test(e));
  ck(relevantLog.length === 0, 'no page error logs (excl favicon & net::ERR_* resource loads)', relevantLog.slice(0, 3).join(' | '));

  const pageH = await evalJS('document.documentElement.scrollHeight');
  const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: 1280, height: Math.min(pageH, 16000), scale: 1 } });
  fs.writeFileSync(path.join(SHOTS, 'full.png'), Buffer.from(shot.result.data, 'base64'));

  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenWidth: 390, screenHeight: 844 });
  await sleep(700);
  const mobileChk = await evalJS('({ w: innerWidth, sw: document.documentElement.scrollWidth })');
  ck(mobileChk.w <= 391 && mobileChk.sw <= mobileChk.w + 1, 'mobile (390px) no horizontal overflow', JSON.stringify(mobileChk));
  const mobBtnInfo = await evalJS(`(() => { const b=document.querySelector('#tb .copybtn'); b.scrollIntoView({block:'center',inline:'center'}); const r=b.getBoundingClientRect(); return {code:b.dataset.code,w:Math.round(r.width),h:Math.round(r.height),x:r.x+r.width/2,y:r.y+r.height/2,display:getComputedStyle(b).display,pe:getComputedStyle(b).pointerEvents,disabled:b.disabled}; })()`);
  await sleep(250);
  const mobRect = await evalJS(`(() => { const b=document.querySelector('#tb .copybtn'); const r=b.getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}; })()`);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: mobRect.x, y: mobRect.y, button: 'left', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: mobRect.x, y: mobRect.y, button: 'left', clickCount: 1 });
  await sleep(450);
  const mobCopy = await evalJS(`(async () => { let text=''; try { text=await navigator.clipboard.readText(); } catch(e) {} const b=document.querySelector('#tb .copybtn'); return {text, btnText:b.textContent}; })()`);
  ck(mobBtnInfo.w > 0 && mobBtnInfo.h > 0 && mobBtnInfo.display !== 'none' && mobBtnInfo.pe !== 'none' && !mobBtnInfo.disabled && mobCopy.text === mobBtnInfo.code && mobCopy.btnText === '已复制', 'mobile 390 copy button visible/clickable and copies exact code', JSON.stringify({ w: mobBtnInfo.w, h: mobBtnInfo.h, btn: mobCopy.btnText }));
  const mobShot = await send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync(path.join(SHOTS, 'mobile.png'), Buffer.from(mobShot.result.data, 'base64'));
  await send('Emulation.clearDeviceMetricsOverride');

  const failed = results.filter(r => !r.ok);
  console.log('=== BROWSER TEST ===');
  results.forEach(r => console.log((r.ok ? 'PASS ' : 'FAIL ') + r.label + (r.detail ? '  [' + r.detail + ']' : '')));
  console.log('screenshots: ' + SHOTS);
  console.log(failed.length ? ('FAILED ' + failed.length) : 'ALL BROWSER CHECKS PASSED');
  ws.close();
  chrome.kill();
  process.exit(failed.length ? 1 : 0);
}

main().catch(e => { console.error('TEST ERROR', e); process.exit(2); });