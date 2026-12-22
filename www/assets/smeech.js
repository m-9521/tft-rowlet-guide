/* 史密奇解锁模拟器：规则来自 mechanics.json（smeech_rule / unlock），英雄-羁绊与门槛来自 smeech-data.json（由 build_guide.mjs 从同源 S19 数据导出）。 */
(function () {
  'use strict';
  const el = (id) => document.getElementById(id);
  const E = window.TFT.esc;
  const MAX_LOCKS = 3;
  const LOCK_SVG = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5zm-3 8V7a3 3 0 1 1 6 0v3H9z"/></svg>';
  const COST_OPTIONS = [['all', '全部'], ['1', '1费'], ['2', '2费'], ['3', '3费'], ['4', '4费'], ['5', '5+费']];

  let MECH = null, SMD = null, RULE = null, LEVEL = 9, TARGET = 9, HERO_ID = 919958, POP_MAP = {};
  let TRAITS = {}, ELIGIBLE = [], ELIG_INDEX = {}, TH = [], TRAIT_NAME = {}, CAT_TRAITS = {};
  let HEROES = [], HERO_BY_ID = new Map();
  let N = 0, T = 0, SONA_ID = 919037, SONA_IDX = -1;
  let popArr, costArr, unlockArr, tarr, condarr, ntraitn, b0, b1, b2, candAll, byId;
  let hintTimer = null;
  let solveCache = new Map();
  let lastResult = null;

  const state = {
    selected: [],
    locked: new Set(),
    allowUnlock: true,
    q: '',
    cost: 'all',
    trait: 'all',
    sonaChoice: {},
  };

  function cssUrl(u) { return String(u || '').replace(/['"()\\]/g, (c) => ({ "'": '%27', '"': '%22', '(': '%28', ')': '%29', '\\': '%5C' }[c])); }
  function traitName(key) { return TRAIT_NAME[key] || key; }
  function traitIconUrl(key) {
    const c = CAT_TRAITS[key] || TRAITS[key] || {};
    return c.icon || ('assets/images/traits/' + key + '.svg');
  }
  function traitIconHTML(key, extraCls, title) {
    const u = cssUrl(traitIconUrl(key));
    return '<span class="sm-trait-ico' + (extraCls ? ' ' + extraCls : '') + '"' + (title ? ' title="' + E(title) + '"' : '') +
      ' style="-webkit-mask-image:url(\'' + u + '\');mask-image:url(\'' + u + '\')"></span>';
  }
  function heroPortrait(hero, cls) {
    return TFT.portrait(hero.chessId, hero.cost, hero.name_cn, cls || 'sm-ht-img');
  }
  function heroTraitKeys(hero, extraKey) {
    const keys = (hero.traits || []).slice();
    if (extraKey && ELIG_INDEX[extraKey] != null && keys.indexOf(extraKey) < 0) keys.push(extraKey);
    return keys;
  }
  function eligibleKeysOf(hero) {
    return (hero.traits || []).filter((k) => ELIG_INDEX[k] != null);
  }
  function condKeysOf(hero) {
    return (hero.conditional_traits || []).filter((k) => ELIG_INDEX[k] != null);
  }
  function showHint(msg) {
    const h = el('sm-hint');
    if (!h) return;
    h.textContent = msg;
    h.hidden = false;
    if (hintTimer) clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { h.hidden = true; }, 3200);
  }
  function costBucket(cost) { return Number(cost) >= 5 ? '5' : String(cost); }

  /* ================= 数据初始化 ================= */
  function init(D) {
    MECH = D.mechanics || {};
    SMD = D['smeech-data'] || {};
    RULE = MECH.smeech_rule || SMD.rule || null;
    if (!RULE || RULE.heroId == null || !Array.isArray(SMD.heroes) || !SMD.traits) {
      const rec = el('sm-rec');
      if (rec) rec.innerHTML = '<div class="sm-alert"><div class="sm-alert-title">史密奇解锁数据没有加载成功</div><div class="sm-alert-body">请确认 <code>data/mechanics.json</code> 与 <code>data/smeech-data.json</code> 已生成。</div></div>';
      return;
    }
    LEVEL = Number(RULE.level) || 9;
    TARGET = Number(RULE.traitCount) || 9;
    HERO_ID = Number(RULE.heroId);
    POP_MAP = RULE.population || {};
    const unlockDesc = new Map((MECH.unlock || []).map((u) => [String(u.id), u.desc || '']));
    TRAITS = SMD.traits || {};
    TRAIT_NAME = {};
    for (const [k, t] of Object.entries(TRAITS)) TRAIT_NAME[k] = t.name_cn || k;
    CAT_TRAITS = (TFT.data.catalog && TFT.data.catalog.traits) || {};
    ELIGIBLE = (SMD.eligible_traits || Object.keys(TRAITS).filter((k) => TRAITS[k] && !TRAITS[k].is_unique)).slice();
    ELIGIBLE = ELIGIBLE.filter((k) => TRAITS[k] && !TRAITS[k].is_unique);
    ELIGIBLE.sort((a, b) => (Number(TRAITS[a].min_threshold) - Number(TRAITS[b].min_threshold)) || String(TRAITS[a].name_cn).localeCompare(String(TRAITS[b].name_cn), 'zh'));
    ELIG_INDEX = {};
    ELIGIBLE.forEach((k, i) => { ELIG_INDEX[k] = i; });
    T = ELIGIBLE.length;
    TH = ELIGIBLE.map((k) => Number(TRAITS[k].min_threshold) || 1);

    HEROES = (SMD.heroes || [])
      .filter((h) => h && h.selectable !== false && Number(h.chessId) !== HERO_ID)
      .map((h) => {
        const cid = Number(h.chessId);
        const pop = Number(POP_MAP[String(cid)] || h.pop || 1);
        const desc = h.unlock_desc || unlockDesc.get(String(cid)) || '';
        return {
          chessId: cid,
          key: h.key || null,
          tftCode: String(h.tftCode || '').padStart(3, '0'),
          name_cn: h.name_cn || String(cid),
          name_en: h.name_en || '',
          cost: Number(h.cost) || 1,
          pop,
          unlockable: !!(h.unlockable || unlockDesc.has(String(cid))),
          unlock_desc: desc,
          traits: (h.traits || []).filter((k) => ELIG_INDEX[k] != null),
          conditional_traits: (h.conditional_traits || []).filter((k) => ELIG_INDEX[k] != null),
        };
      })
      .sort((a, b) => (a.cost - b.cost) || (a.chessId - b.chessId));
    HERO_BY_ID = new Map(HEROES.map((h) => [h.chessId, h]));
    initSolver();
    initShell(D);
    buildControls();
    bindEvents();
    renderAll();
  }

  function initSolver() {
    N = HEROES.length;
    byId = new Map(HEROES.map((h, i) => { h.idx = i; return [h.chessId, h]; }));
    tarr = new Array(N); condarr = new Array(N); ntraitn = new Array(N);
    popArr = new Array(N); costArr = new Array(N); unlockArr = new Array(N);
    b0 = new Int32Array(N); b1 = new Int32Array(N); b2 = new Int32Array(N);
    for (let i = 0; i < N; i++) {
      const h = HEROES[i];
      tarr[i] = h.traits.map((k) => ELIG_INDEX[k]).filter((x) => x != null);
      condarr[i] = h.conditional_traits.map((k) => ELIG_INDEX[k]).filter((x) => x != null);
      ntraitn[i] = tarr[i].length + (condarr[i].length ? 1 : 0);
      popArr[i] = h.pop; costArr[i] = h.cost; unlockArr[i] = h.unlockable ? 1 : 0;
      const w = i >> 5, bit = 1 << (i & 31);
      if (w === 0) b0[i] = bit; else if (w === 1) b1[i] = bit; else b2[i] = bit;
    }
    SONA_IDX = -1;
    for (let i = 0; i < N; i++) if (condarr[i].length) { SONA_IDX = i; SONA_ID = HEROES[i].chessId; break; }
    candAll = [];
    for (let i = 0; i < N; i++) if (ntraitn[i] > 0) candAll.push(i);
  }

  function initShell(D) {
    const man = D.manifest || {};
    TFT.applyPatchChrome(man);
    const srcs = man.sources || {};
    const order = ['datatft', 'tactics', 'opgg', 'metatft', 'tftlabs', 'lolchess', 'tftacademy'];
    const body = el('src-ver-body');
    if (body) {
      body.innerHTML = order.filter((s) => srcs[s]).map((s) =>
        '<div class="src-ver-row"><span class="src-ver-name">' + E(TFT.sourceName(s)) + '</span>' +
        '<span class="src-ver-patch">' + E(srcs[s].patch || '版本未提供') + '</span></div>').join('') +
        '<div class="src-ver-note">史密奇模拟器规则读取 <code>data/mechanics.json</code>，英雄/羁绊读取 <code>data/smeech-data.json</code>。</div>';
    }
    document.querySelectorAll('.topnav a[data-nav]').forEach((a) => {
      if (a.getAttribute('data-nav') === 'smeech') a.setAttribute('aria-current', 'page');
    });
    const special = Object.entries(POP_MAP).map(([id, p]) => {
      const h = HERO_BY_ID.get(Number(id));
      return (h ? h.name_cn : id) + ' ' + p + ' 人口';
    }).join('、');
    const kpis = el('sm-rule-kpis');
    if (kpis) {
      const withTraits = HEROES.filter((h) => h.traits.length > 0 || h.conditional_traits.length > 0).length;
      kpis.innerHTML =
        '<span class="sm-kpi gold">解锁条件 <b>' + LEVEL + ' 级</b></span>' +
        '<span class="sm-kpi">非专属羁绊 <b>≥ ' + TARGET + '</b></span>' +
        '<span class="sm-kpi">总人口 <b>≤ ' + LEVEL + '（推荐凑满）</b></span>' +
        (special ? '<span class="sm-kpi">特殊占格 <b>' + E(special) + '</b></span>' : '') +
        '<span class="sm-kpi">可计入羁绊 <b>' + T + '</b></span>' +
        '<span class="sm-kpi">可选英雄 <b>' + N + '</b>（已排除史密奇本体）</span>' +
        '<span class="sm-kpi">含可计羁绊英雄 <b>' + withTraits + '</b></span>';
    }
    TFT.renderFooter(
      '<div><b>史密奇解锁模拟器说明</b>：规则读取 <code>data/mechanics.json</code> 的 <code>smeech_rule</code> 与 <code>unlock</code>；英雄羁绊、费用、人口占格与羁绊门槛读取 <code>data/smeech-data.json</code>（由 <code>collector/guide/build_guide.mjs</code> 从生成 <code>mechanics.json</code> / 阵容编辑器的同一份 S19 源数据导出）。' +
      '仅统计非专属羁绊（单英雄独有的专属羁绊不计入；' + E(ELIGIBLE.length) + ' 个可计入）；史密奇本体（' + HERO_ID + '）不作为输入/补位候选。' +
      '求解在浏览器本地完成：先搜索完全保留解，无解或已选人口超过 ' + LEVEL + ' 时切换最大保留优化，并强制保留全部已锁定 C 位；阵容码按现有 TFTSet19 规则生成。</div>'
    );
  }

  /* ================= 控件与渲染：筛选 / 选中 ================= */
  function buildControls() {
    const costs = el('sm-costs');
    if (costs) {
      costs.innerHTML = COST_OPTIONS.map(([v, label]) =>
        '<button type="button" class="sm-cost-btn' + (v === state.cost ? ' on' : '') + '" data-cost="' + v + '" aria-pressed="' + (v === state.cost) + '">' + E(label) + '</button>').join('');
    }
    const sel = el('sm-trait-filter');
    if (sel) {
      const opts = ['<option value="all">全部羁绊</option>'].concat(ELIGIBLE.map((k) => {
        const t = TRAITS[k];
        return '<option value="' + E(k) + '">' + E(t.name_cn) + '（' + Number(t.min_threshold) + ' 人激活）</option>';
      }));
      sel.innerHTML = opts.join('');
      sel.value = state.trait;
    }
  }

  function filteredHeroes() {
    const q = String(state.q || '').trim().toLowerCase();
    return HEROES.filter((h) => {
      if (state.cost !== 'all' && costBucket(h.cost) !== state.cost) return false;
      if (state.trait !== 'all') {
        const keys = (h.traits || []).concat(h.conditional_traits || []);
        if (keys.indexOf(state.trait) < 0) return false;
      }
      if (q) {
        const names = (h.traits || []).concat(h.conditional_traits || []).map(traitName);
        const hay = [h.name_cn, h.name_en, h.key || '', String(h.chessId), names.join(' ')].join(' ').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function renderSelected() {
    const stats = el('sm-sel-stats');
    const host = el('sm-selected');
    const ids = state.selected;
    const selPop = ids.reduce((n, id) => n + (HERO_BY_ID.get(id)?.pop || 1), 0);
    const lockedCount = ids.filter((id) => state.locked.has(id)).length;
    if (stats) {
      const over = selPop > LEVEL;
      stats.innerHTML =
        '<span>已选棋子 <b>' + ids.length + '</b> 个</span>' +
        '<span>总人口 <b class="' + (over ? 'over' : '') + '">' + selPop + '/' + LEVEL + '</b>' + (over ? ' <span class="sm-stat-warn">超过 ' + LEVEL + ' 级上限</span>' : '') + '</span>' +
        '<span>已锁 C 位 <b>' + lockedCount + '/' + MAX_LOCKS + '</b>' + (lockedCount >= MAX_LOCKS ? ' <span class="sm-stat-warn">已满</span>' : '') + '</span>';
    }
    if (!host) return;
    if (!ids.length) {
      host.innerHTML = '<div class="sm-empty-sel">还没有已有棋子。点击下方英雄头像加入；或点击上方「示例：完全保留」「示例：锁C位最大保留」快速体验。</div>';
      return;
    }
    host.innerHTML = ids.map((id) => {
      const h = HERO_BY_ID.get(id);
      if (!h) return '';
      const locked = state.locked.has(id);
      const lockDisabled = !locked && lockedCount >= MAX_LOCKS;
      const cond = condKeysOf(h);
      const chosen = state.sonaChoice[id] || 'auto';
      const traitIcons = eligibleKeysOf(h).map((k) => traitIconHTML(k, 'gold', traitName(k) + '（' + TH[ELIG_INDEX[k]] + ' 人激活）')).join('');
      return '<div class="sm-sel-card' + (locked ? ' locked' : '') + '" data-hero="' + h.chessId + '">' +
        (locked ? '<span class="sm-c-flag" title="已锁定 C 位（任何方案中绝对保留）">' + LOCK_SVG + 'C</span>' : '') +
        '<span class="sm-sel-pic">' + heroPortrait(h, 'sm-sel-img') + '</span>' +
        '<span class="sm-sel-info"><b>' + E(h.name_cn) + '</b>' +
          '<small>' + h.cost + '费 · ' + h.pop + '人口' + (h.unlockable ? ' · 需解锁' : '') + '</small>' +
          '<span class="sm-sel-traits">' + traitIcons +
            (cond.length ? '<span class="sm-tri cond" title="可客串一个羁绊">客串</span>' : '') +
            (h.unlockable ? '<span class="sm-tri unlock" title="' + E('需解锁：' + (h.unlock_desc || '先完成解锁任务')) + '">需解锁</span>' : '') +
          '</span>' +
        '</span>' +
        '<button type="button" class="sm-lock-btn' + (locked ? ' on' : '') + (lockDisabled ? ' is-disabled' : '') + '" data-lock="' + h.chessId + '" aria-pressed="' + locked + '"' +
          (lockDisabled ? ' aria-disabled="true" title="最多锁定 ' + MAX_LOCKS + ' 个 C 位"' : ' title="' + (locked ? '取消 C 位锁定' : '锁定为 C 位（任何方案中绝对保留）') + '"') + '>' +
          LOCK_SVG + 'C</button>' +
        '<button type="button" class="sm-rm" data-remove="' + h.chessId + '" aria-label="移除 ' + E(h.name_cn) + '" title="移出当前已有棋子">×</button>' +
        (cond.length ? '<div class="sm-sona-row"><span>娑娜客串羁绊（五选一，只计 1 个）</span><select data-sona="' + h.chessId + '" aria-label="' + E(h.name_cn) + '客串羁绊">' +
          '<option value="auto"' + (chosen === 'auto' ? ' selected' : '') + '>自动选择最佳</option>' +
          '<option value="none"' + (chosen === 'none' ? ' selected' : '') + '>不选</option>' +
          cond.map((k) => '<option value="' + E(k) + '"' + (chosen === k ? ' selected' : '') + '>' + E(traitName(k)) + '</option>').join('') +
          '</select></div>' : '') +
        '</div>';
    }).join('');
  }

  function renderPicker() {
    const grid = el('sm-hero-grid');
    if (!grid) return;
    const list = filteredHeroes();
    const meta = el('sm-picker-meta');
    if (meta) meta.textContent = '显示 ' + list.length + ' / ' + N + ' 位英雄 · 已选 ' + state.selected.length + ' 位';
    const costs = el('sm-costs');
    if (costs) costs.querySelectorAll('.sm-cost-btn').forEach((b) => {
      const on = b.getAttribute('data-cost') === state.cost;
      b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on));
    });
    const sel = el('sm-trait-filter');
    if (sel) sel.value = state.trait;
    const allow = el('sm-allow-unlock');
    if (allow) allow.checked = state.allowUnlock;
    if (!list.length) {
      grid.innerHTML = '<div class="sm-picker-empty">没有匹配的英雄。可清空搜索/切换费用或羁绊筛选。</div>';
      return;
    }
    grid.innerHTML = list.map((h) => {
      const selected = state.selected.indexOf(h.chessId) >= 0;
      const locked = state.locked.has(h.chessId);
      const blockedUnlock = h.unlockable && !state.allowUnlock && !selected;
      const cond = condKeysOf(h);
      const baseEligible = eligibleKeysOf(h);
      const iconKeys = baseEligible.concat(cond.length ? [cond[0]] : []);
      const icons = iconKeys.slice(0, 4).map((k, idx) => {
        const isCond = baseEligible.indexOf(k) < 0;
        return traitIconHTML(k, isCond ? 'cond' : '', traitName(k) + (isCond ? '（客串）' : '') + ' · ' + (cond.length && isCond ? '客串' : TH[ELIG_INDEX[k]] + ' 人激活'));
      }).join('');
      const title = h.name_cn + ' · ' + h.cost + '费 · ' + h.pop + '人口' +
        (h.unlockable ? ' · 需解锁：' + (h.unlock_desc || '先完成解锁任务') : '') +
        (blockedUnlock ? '（已关闭允许解锁英雄）' : '');
      return '<button type="button" class="sm-hero-tile' + (selected ? ' on' : '') + (locked ? ' is-locked-sel' : '') + (blockedUnlock ? ' is-disabled' : '') + '"' +
        ' data-hero="' + h.chessId + '" data-cost="' + h.cost + '" aria-pressed="' + selected + '"' + (blockedUnlock ? ' aria-disabled="true"' : '') + ' title="' + E(title) + '">' +
        '<span class="sm-ht-pic">' + heroPortrait(h, 'sm-ht-img') +
          (selected ? '<span class="sm-ht-check" aria-hidden="true">✓</span>' : '') +
          (locked ? '<span class="sm-ht-c" aria-label="已锁定 C 位">C</span>' : (h.unlockable && !selected ? '<span class="sm-ht-lock" aria-hidden="true">' + LOCK_SVG + '</span>' : '')) +
        '</span>' +
        '<span class="sm-ht-name">' + E(h.name_cn) + '</span>' +
        '<span class="sm-ht-sub"><span>' + h.cost + '费</span>' + (h.pop > 1 ? '<span class="sm-tri pop2">' + h.pop + '人口</span>' : '') +
          (h.unlockable ? '<span class="sm-tri unlock">需解锁</span>' : '') + '</span>' +
        '<span class="sm-ht-traits">' + icons + (cond.length ? '<span class="sm-tri cond">客串</span>' : '') + '</span>' +
        '</button>';
    }).join('');
  }

  /* ================= 求解器（纯前端，位掩码 + Beam Search + 哈希去重） ================= */
  function hash3(a, b, c) {
    let h = Math.imul(a ^ (a >>> 16), 0x45d9f3b);
    h = Math.imul(h ^ b, 0x45d9f3b);
    h = Math.imul(h ^ c, 0x45d9f3b);
    return (h ^ (h >>> 16)) >>> 0;
  }
  function nextPow2(n) { let x = 1; while (x < n) x <<= 1; return x; }
  function popcount(x) {
    x = x - ((x >> 1) & 0x55555555);
    x = (x & 0x33333333) + ((x >> 2) & 0x33333333);
    return (((x + (x >> 4)) & 0x0f0f0f0f) * 0x01010101) >> 24;
  }
  function decodeMask(m0, m1, m2) {
    const out = [];
    for (let i = 0; i < N; i++) {
      const w = i >> 5, bit = 1 << (i & 31);
      if ((w === 0 ? m0 : w === 1 ? m1 : m2) & bit) out.push(i);
    }
    return out;
  }
  function freeCarryOptions(hero) { return (hero.conditional_traits || []).map((k) => ELIG_INDEX[k]).filter((x) => x != null); }
  function resolveSonaFixed(baseCounts, choice) {
    if (SONA_IDX < 0) return -1;
    const opts = condarr[SONA_IDX];
    if (!opts.length) return -1;
    if (choice === 'none') return -1;
    if (choice && ELIG_INDEX[choice] != null && opts.indexOf(ELIG_INDEX[choice]) >= 0) return ELIG_INDEX[choice];
    // auto：按当前已有计数的边际增益选择一项客串羁绊
    let best = opts[0], bestD = -Infinity;
    for (const ct of opts) {
      const t = TH[ct], c = baseCounts[ct];
      let d = 0;
      if (c < t) {
        const nc = c + 1;
        if (nc >= t) d = 100 * (1 - c / t) + 30;
        else d = 100 / t + (nc === t - 1 ? 8 : 0);
      }
      if (d > bestD) { bestD = d; best = ct; }
    }
    return best;
  }

  function solveSeeds(seedsSpec, opts) {
    opts = opts || {};
    const width = Math.max(1, Number(opts.width) || 30);
    const finalLimit = Number(opts.finalLimit) || 120;
    const noUnlock = !!opts.noUnlock;
    const condChoices = opts.condChoices || {};
    const cands = [];
    for (let i = 0; i < candAll.length; i++) {
      const ci = candAll[i];
      if (noUnlock && unlockArr[ci]) continue;
      cands.push(ci);
    }
    const C = cands.length;
    const tableSize = nextPow2(Math.max(1024, Math.ceil((width + seedsSpec.length + 8) * (C + 1) * 2.2)));
    const buckets = new Array(LEVEL + 1).fill(null);
    const ensureBucket = (p) => {
      let bk = buckets[p];
      if (!bk) { bk = { states: [], table: new Int32Array(tableSize).fill(-1) }; buckets[p] = bk; }
      return bk;
    };
    const addState = (p, st) => {
      const bk = ensureBucket(p);
      const tab = bk.table, mask = tableSize - 1;
      let slot = hash3(st.m0, st.m1, st.m2) & mask;
      while (true) {
        const idx = tab[slot];
        if (idx < 0) { tab[slot] = bk.states.length; bk.states.push(st); return true; }
        const o = bk.states[idx];
        if (o.m0 === st.m0 && o.m1 === st.m1 && o.m2 === st.m2) return false;
        slot = (slot + 1) & mask;
      }
    };
    for (const spec of seedsSpec) {
      const mand = spec.mandIds.map((id) => byId.get(Number(id))).filter(Boolean).map((h) => h.idx);
      const mandSet = new Set(mand);
      const blocked = new Set((spec.blockedIds || []).map((id) => byId.get(Number(id))).filter(Boolean).map((h) => h.idx));
      let m0 = 0, m1 = 0, m2 = 0, f0 = 0, f1 = 0, f2 = 0, basePop = 0, baseCost = 0, baseUnlock = 0, baseTriple = 0;
      const baseCounts = new Uint8Array(T);
      let ok = true;
      for (const i of mand) {
        m0 |= b0[i]; m1 |= b1[i]; m2 |= b2[i];
        basePop += popArr[i];
        if (basePop > LEVEL) { ok = false; break; }
        baseCost += costArr[i]; baseUnlock += unlockArr[i];
        if (ntraitn[i] >= 3) baseTriple++;
        for (const tr of tarr[i]) baseCounts[tr]++;
      }
      if (!ok) continue;
      for (const i of blocked) {
        if (mandSet.has(i)) continue;
        f0 |= b0[i]; f1 |= b1[i]; f2 |= b2[i];
      }
      let fixedSona = -1;
      if (mandSet.has(SONA_IDX)) {
        fixedSona = resolveSonaFixed(baseCounts, condChoices[SONA_ID] != null ? condChoices[SONA_ID] : (opts.sonaChoice != null ? opts.sonaChoice : 'auto'));
        if (fixedSona >= 0) baseCounts[fixedSona]++;
      }
      let active = 0, near = 0, prog = 0;
      for (let i = 0; i < T; i++) {
        const c = baseCounts[i], t = TH[i];
        if (c >= t) { active++; prog += 1; }
        else { if (c === t - 1) near++; prog += c / t; }
      }
      const st = { m0, m1, m2, f0, f1, f2, pop: basePop, counts: baseCounts, active, near, prog, cost: baseCost, unlock: baseUnlock, triple: baseTriple, sona: fixedSona };
      st.score = prog * 100 + active * 30 + near * 8 + baseTriple * 1.5 - baseCost * 0.15 - baseUnlock * 0.2;
      addState(basePop, st);
    }
    for (let p = 0; p <= LEVEL; p++) {
      const bk = buckets[p];
      if (!bk || !bk.states.length) continue;
      const arr = bk.states;
      arr.sort((a, b) => b.score - a.score);
      if (p === LEVEL) {
        const sols = arr.filter((s) => s.active >= TARGET);
        sols.sort((a, b) => (b.active - a.active) || (a.unlock - b.unlock) || (a.cost - b.cost) || (b.score - a.score));
        return { raw: sols.slice(0, finalLimit), total: sols.length };
      }
      const keep = arr.length > width ? arr.slice(0, width) : arr;
      for (let ki = 0; ki < keep.length; ki++) {
        const st = keep[ki];
        const c0 = st.m0, c1 = st.m1, c2 = st.m2;
        const occ0 = c0 | st.f0, occ1 = c1 | st.f1, occ2 = c2 | st.f2;
        const scounts = st.counts, sactive = st.active, snear = st.near, sprog = st.prog, scost = st.cost, sunlock = st.unlock, striple = st.triple;
        for (let ci = 0; ci < C; ci++) {
          const hi = cands[ci];
          const x0 = b0[hi], x1 = b1[hi], x2 = b2[hi];
          if ((x0 && (occ0 & x0)) || (x1 && (occ1 & x1)) || (x2 && (occ2 & x2))) continue;
          const np = p + popArr[hi];
          if (np > LEVEL) continue;
          const n0 = c0 | x0, n1 = c1 | x1, n2 = c2 | x2;
          const bk2 = ensureBucket(np);
          const tab = bk2.table, mask = tableSize - 1;
          let slot = hash3(n0, n1, n2) & mask, dup = false;
          while (true) {
            const idx = tab[slot];
            if (idx < 0) break;
            const o = bk2.states[idx];
            if (o.m0 === n0 && o.m1 === n1 && o.m2 === n2) { dup = true; break; }
            slot = (slot + 1) & mask;
          }
          if (dup) continue;
          let extraTr = -1;
          if (hi === SONA_IDX && condarr[hi].length) {
            let best = -1, bestD = -Infinity;
            for (const ct of condarr[hi]) {
              const t = TH[ct], c = scounts[ct];
              let d = 0;
              if (c < t) {
                const nc = c + 1;
                if (nc >= t) d = 100 * (1 - c / t) + 30;
                else d = 100 / t + (nc === t - 1 ? 8 : 0);
              }
              if (d > bestD) { bestD = d; best = ct; }
            }
            extraTr = best;
          }
          let nActive = sactive, nNear = snear, nProg = sprog;
          const trs = tarr[hi];
          for (let j = 0; j < trs.length; j++) {
            const tr = trs[j], c = scounts[tr], t = TH[tr];
            if (c >= t) continue;
            if (c === t - 1) nNear--;
            nProg -= c / t;
            const nc = c + 1;
            if (nc >= t) { nActive++; nProg += 1; }
            else { if (nc === t - 1) nNear++; nProg += nc / t; }
          }
          if (extraTr >= 0 && trs.indexOf(extraTr) < 0) {
            const c = scounts[extraTr], t = TH[extraTr];
            if (c < t) {
              if (c === t - 1) nNear--;
              nProg -= c / t;
              const nc = c + 1;
              if (nc >= t) { nActive++; nProg += 1; }
              else { if (nc === t - 1) nNear++; nProg += nc / t; }
            }
          }
          const counts = scounts.slice();
          for (let j = 0; j < trs.length; j++) counts[trs[j]]++;
          if (extraTr >= 0) counts[extraTr]++;
          const ncost = scost + costArr[hi], nun = sunlock + unlockArr[hi], nTrip = striple + (ntraitn[hi] >= 3 ? 1 : 0);
          const score = nProg * 100 + nActive * 30 + nNear * 8 + nTrip * 1.5 - ncost * 0.15 - nun * 0.2;
          const nst = { m0: n0, m1: n1, m2: n2, f0: st.f0, f1: st.f1, f2: st.f2, pop: np, counts, active: nActive, near: nNear, prog: nProg, cost: ncost, unlock: nun, triple: nTrip, score, sona: hi === SONA_IDX ? extraTr : st.sona };
          tab[slot] = bk2.states.length;
          bk2.states.push(nst);
        }
      }
      buckets[p] = null;
    }
    return { raw: [], total: 0 };
  }

  function choiceKey() {
    const keys = Object.keys(state.sonaChoice).sort();
    if (!keys.length) return '';
    return keys.map((k) => k + ':' + state.sonaChoice[k]).join('|');
  }
  function solveOneCached(mandIds, blockedIds, opts) {
    const key = 'one|' + mandIds.slice().sort((a, b) => a - b).join(',') + '|' + (blockedIds || []).slice().sort((a, b) => a - b).join(',') + '|' +
      opts.width + '|' + (opts.finalLimit || 120) + '|' + (opts.noUnlock ? 1 : 0) + '|' + choiceKey();
    if (solveCache.has(key)) return solveCache.get(key);
    const r = solveSeeds([{ mandIds, blockedIds: blockedIds || [] }], opts);
    if (solveCache.size > 80) solveCache.clear();
    solveCache.set(key, r);
    return r;
  }

  /* ================= 方案构建 / 差异化 / 排序 ================= */
  function activeTraitList(counts) {
    const out = [];
    for (let i = 0; i < T; i++) {
      if (counts[i] >= TH[i]) {
        const key = ELIGIBLE[i];
        out.push({ key, name: traitName(key), count: counts[i], threshold: TH[i] });
      }
    }
    out.sort((a, b) => (b.count - b.threshold) - (a.count - a.threshold) || (b.count - a.count) || a.name.localeCompare(b.name, 'zh'));
    return out;
  }
  function maskOfIds(ids) {
    let m0 = 0, m1 = 0, m2 = 0;
    for (const id of ids) {
      const h = HERO_BY_ID.get(id);
      if (!h) continue;
      m0 |= b0[h.idx]; m1 |= b1[h.idx]; m2 |= b2[h.idx];
    }
    return [m0, m1, m2];
  }
  function addedJaccard(a, b, selMask) {
    const a0 = a.m0 & ~selMask[0], a1 = a.m1 & ~selMask[1], a2 = a.m2 & ~selMask[2];
    const b0m = b.m0 & ~selMask[0], b1m = b.m1 & ~selMask[1], b2m = b.m2 & ~selMask[2];
    let inter = popcount(a0 & b0m) + popcount(a1 & b1m) + popcount(a2 & b2m);
    let uni = popcount(a0 | b0m) + popcount(a1 | b1m) + popcount(a2 | b2m);
    if (uni === 0) {
      inter = popcount(a.m0 & b.m0) + popcount(a.m1 & b.m1) + popcount(a.m2 & b.m2);
      uni = popcount(a.m0 | b.m0) + popcount(a.m1 | b.m1) + popcount(a.m2 | b.m2);
    }
    return uni ? inter / uni : 1;
  }
  function selectDiverse(raw, selMask, maxOut) {
    const out = [];
    for (const th of [0.55, 0.7, 0.82, 0.95]) {
      for (const s of raw) {
        if (out.length >= maxOut) break;
        if (out.indexOf(s) >= 0) continue;
        let ok = true;
        for (const o of out) { if (addedJaccard(o, s, selMask) > th) { ok = false; break; } }
        if (ok) out.push(s);
      }
      if (out.length >= maxOut) break;
    }
    return out.slice(0, maxOut);
  }
  function buildTeamCode(heroIds) {
    const codes = heroIds.slice(0, 10).map((id) => {
      const h = HERO_BY_ID.get(id);
      return String(h && h.tftCode ? h.tftCode : '').padStart(3, '0');
    }).join('');
    return '02' + codes.padEnd(30, '0') + 'TFTSet19';
  }
  function buildLineup(raw, selectedIds, lockedIds) {
    const idxs = decodeMask(raw.m0, raw.m1, raw.m2);
    const heroes = idxs.map((i) => HEROES[i]);
    const selectedSet = new Set(selectedIds);
    const lockedSet = new Set(lockedIds);
    const extras = {};
    if (SONA_IDX >= 0 && idxs.indexOf(SONA_IDX) >= 0 && raw.sona >= 0) extras[SONA_ID] = ELIGIBLE[raw.sona];
    const ids = heroes.map((h) => h.chessId);
    const keptIds = selectedIds.filter((id) => ids.indexOf(id) >= 0);
    const removedIds = selectedIds.filter((id) => ids.indexOf(id) < 0);
    const lockedKept = lockedIds.filter((id) => ids.indexOf(id) >= 0);
    const addedHeroes = heroes.filter((h) => !selectedSet.has(h.chessId));
    const newUnlockCount = addedHeroes.filter((h) => h.unlockable).length;
    const activeTraits = activeTraitList(raw.counts);
    const roleOf = (id) => lockedSet.has(id) ? 'locked' : (selectedSet.has(id) ? 'kept' : 'new');
    const ordered = heroes.slice().sort((a, b) => {
      const ra = roleOf(a.chessId), rb = roleOf(b.chessId);
      const rank = { locked: 0, kept: 1, new: 2 };
      return rank[ra] - rank[rb] || a.cost - b.cost || a.chessId - b.chessId;
    });
    const metaById = new Map();
    for (const h of heroes) {
      const extra = extras[h.chessId] || null;
      metaById.set(h.chessId, {
        role: roleOf(h.chessId),
        extraTrait: extra,
        traitKeys: heroTraitKeys(h, extra).map((k) => k),
      });
    }
    return {
      raw,
      heroIds: ordered.map((h) => h.chessId),
      heroOrder: ordered,
      metaById,
      keptIds, removedIds, lockedKept,
      newUnlockCount,
      activeTraits,
      totalCost: raw.cost,
      pop: raw.pop,
      extras,
      code: buildTeamCode(ordered.map((h) => h.chessId)),
    };
  }
  function sortLineups(list) {
    list.sort((a, b) => (b.keptIds.length - a.keptIds.length) || (b.activeTraits.length - a.activeTraits.length) ||
      (a.newUnlockCount - b.newUnlockCount) || (a.totalCost - b.totalCost) ||
      a.heroIds.join(',').localeCompare(b.heroIds.join(',')));
    return list;
  }
  function generateCombos(list, k, limit) {
    if (k <= 0) return [[]];
    const out = [];
    const cur = [];
    const rec = (start) => {
      if (out.length >= limit) return;
      if (cur.length === k) { out.push(cur.slice()); return; }
      for (let i = start; i < list.length; i++) {
        if (out.length >= limit) return;
        cur.push(list[i]);
        rec(i + 1);
        cur.pop();
      }
    };
    rec(0);
    return out;
  }
  function heroContribution(id) {
    const h = HERO_BY_ID.get(id);
    if (!h) return 0;
    let score = eligibleKeysOf(h).length * 10 + (condKeysOf(h).length ? 4 : 0);
    for (const k of eligibleKeysOf(h)) if (TH[ELIG_INDEX[k]] === 1) score += 4;
    score -= h.cost * 0.2;
    if (h.unlockable) score -= 1;
    return score;
  }
  function computeRecommendations() {
    const selectedIds = state.selected.slice();
    const lockedIds = selectedIds.filter((id) => state.locked.has(id));
    const selectedSet = new Set(selectedIds);
    const selPop = selectedIds.reduce((n, id) => n + (HERO_BY_ID.get(id)?.pop || 1), 0);
    const lockedPop = lockedIds.reduce((n, id) => n + (HERO_BY_ID.get(id)?.pop || 1), 0);
    const selMask = maskOfIds(selectedIds);
    const condChoices = {};
    for (const id of selectedIds) {
      const h = HERO_BY_ID.get(id);
      if (h && condKeysOf(h).length) condChoices[id] = state.sonaChoice[id] || 'auto';
    }
    const noUnlock = !state.allowUnlock;
    const t0 = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const base = {
      mode: 'none', selectedTotal: selectedIds.length, lockedTotal: lockedIds.length,
      lockedPop, selPop, removedSummary: '', lineups: [], ms: 0, reason: null,
    };
    if (lockedPop > LEVEL) {
      return Object.assign(base, {
        mode: 'impossible', reason: 'population',
        ms: ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0,
        message: '当前锁定的 C 位组合在 ' + LEVEL + ' 级无法解锁史密奇',
        detail: '人口超限：锁定 C 位总人口 ' + lockedPop + ' 已超过 ' + LEVEL + ' 级人口上限 ' + LEVEL + '。',
      });
    }
    // 特殊校验：只留锁定 C 位再补满 9 人口是否可能
    if (lockedIds.length) {
      let chk = solveOneCached(lockedIds, [], { width: 55, finalLimit: 8, noUnlock, condChoices });
      if (!chk.raw || !chk.raw.length) chk = solveOneCached(lockedIds, [], { width: 100, finalLimit: 8, noUnlock, condChoices });
      if (!chk.raw || !chk.raw.length) {
        const lSm = maskOfIds(lockedIds);
        let activeLocked = 0;
        const counts = new Uint8Array(T);
        for (const id of lockedIds) {
          const h = HERO_BY_ID.get(id);
          if (!h) continue;
          for (const tr of tarr[h.idx]) counts[tr]++;
          if (condarr[h.idx].length) {
            const fixed = resolveSonaFixed(counts, condChoices[id] || 'auto');
            if (fixed >= 0) counts[fixed]++;
          }
        }
        for (let i = 0; i < T; i++) if (counts[i] >= TH[i]) activeLocked++;
        void lSm;
        return Object.assign(base, {
          mode: 'impossible', reason: 'traits',
          ms: ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0,
          message: '当前锁定的 C 位组合在 ' + LEVEL + ' 级无法解锁史密奇',
          detail: '剩余空位不足以补齐 ' + TARGET + ' 羁绊：即使只留这些锁定 C 位再补满 ' + LEVEL + ' 人口，也无法凑够 ' + TARGET + ' 个非专属羁绊（锁定 C 位当前仅激活 ' + activeLocked + ' 个，剩余 ' + (LEVEL - lockedPop) + ' 人口）。',
        });
      }
    }
    // 模式 A：完全保留
    if (selPop <= LEVEL) {
      const r = solveOneCached(selectedIds, [], { width: 30, finalLimit: 140, noUnlock, condChoices });
      if (r.raw && r.raw.length) {
        const div = selectDiverse(r.raw, selMask, 8);
        const lineups = sortLineups(div.map((raw) => buildLineup(raw, selectedIds, lockedIds)));
        return Object.assign(base, {
          mode: 'A', lineups, retainedMax: selectedIds.length,
          ms: ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0,
        });
      }
    }
    // 模式 B：最大保留优化（按保留个数 k 从大到小枚举 O 子集；组合过多按单卡贡献排序截断）
    const O = selectedIds.filter((id) => !state.locked.has(id));
    const ranked = O.slice().sort((a, b) => heroContribution(b) - heroContribution(a) || a - b);
    const maxK = Math.min(O.length, LEVEL - lockedPop);
    for (let k = maxK; k >= 0; k--) {
      const combos = generateCombos(ranked, k, 120);
      const seeds = [];
      const seenSeed = new Set();
      for (const sub of combos) {
        const M = lockedIds.concat(sub);
        const popM = M.reduce((n, id) => n + (HERO_BY_ID.get(id)?.pop || 1), 0);
        if (popM > LEVEL) continue;
        const key = M.map((id) => byId.get(id)?.idx).filter((x) => x != null).sort((a, b) => a - b).join(',');
        if (seenSeed.has(key)) continue;
        seenSeed.add(key);
        const removed = O.filter((id) => sub.indexOf(id) < 0);
        seeds.push({ mandIds: M, blockedIds: removed });
      }
      if (!seeds.length) continue;
      const width = Math.max(30, Math.min(70, seeds.length * 2));
      const r = solveSeeds(seeds, { width, finalLimit: 200, noUnlock, condChoices });
      if (r.raw && r.raw.length) {
        const seen = new Set();
        const uniq = [];
        for (const s of r.raw) {
          const key = s.m0 + ',' + s.m1 + ',' + s.m2;
          if (seen.has(key)) continue;
          seen.add(key); uniq.push(s);
        }
        uniq.sort((a, b) => (b.active - a.active) || (a.unlock - b.unlock) || (a.cost - b.cost) || (b.score - a.score));
        const div = selectDiverse(uniq, selMask, 8);
        const lineups = sortLineups(div.map((raw) => buildLineup(raw, selectedIds, lockedIds)));
        const removedCount = lineups.length ? lineups[0].removedIds.length : O.length - k;
        return Object.assign(base, {
          mode: 'B', lineups, retainedMax: lockedIds.length + k, removedCount,
          ms: ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0,
        });
      }
    }
    return Object.assign(base, {
      mode: 'none',
      ms: ((typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now()) - t0,
    });
  }

  /* ================= 推荐区渲染 ================= */
  function heroTileTitle(h, meta) {
    const role = meta.role === 'locked' ? '已锁定 C 位（保留）' : meta.role === 'kept' ? '已保留的已有棋子' : '新补充的凑羁绊棋子';
    const traits = meta.traitKeys.map(traitName).join('、') || '无计入羁绊';
    return h.name_cn + ' · ' + h.cost + '费 · ' + h.pop + '人口 · ' + role + ' · ' + traits +
      (h.unlockable ? ' · 需解锁：' + (h.unlock_desc || '先完成解锁任务') : '');
  }
  function lineupHeroHTML(h, meta) {
    const extraKey = meta.extraTrait;
    const traitsAttr = meta.traitKeys.join(',');
    return '<div class="sm-lhero role-' + meta.role + '" data-hero-id="' + h.chessId + '" data-traits="' + E(traitsAttr) + '" title="' + E(heroTileTitle(h, meta)) + '">' +
      (meta.role === 'locked' ? '<span class="sm-c-flag" title="已锁定 C 位">' + LOCK_SVG + 'C</span>' : '') +
      (h.unlockable ? '<span class="sm-unlock-corner" title="' + E('需解锁：' + (h.unlock_desc || '先完成解锁任务')) + '">需解锁</span>' : '') +
      '<span class="sm-lhero-pic">' + heroPortrait(h, 'sm-lhero-img') + '</span>' +
      '<span class="sm-lhero-name">' + E(h.name_cn) + '</span>' +
      '<span class="sm-lhero-meta"><span>' + h.cost + '费</span>' +
        (h.pop > 1 ? '<span class="sm-pop">' + h.pop + '人口</span>' : '') +
        (extraKey ? '<span class="sm-extra" title="客串羁绊">客串 ' + E(traitName(extraKey)) + '</span>' : '') +
      '</span>' +
      ((meta.role === 'locked' || meta.role === 'kept') ? '<span class="sm-triangle" aria-hidden="true"></span><span class="sm-underline" aria-hidden="true"></span>' : '') +
      '</div>';
  }
  function lineupCardHTML(lineup, idx, mode, result) {
    const selectedTotal = result.selectedTotal;
    const lockedTotal = result.lockedTotal;
    const strip = mode === 'B'
      ? '<div class="sm-card-strip mode-b"><span class="sm-strip-tag">最大保留模式</span>' +
        '<span>保留 <b>' + lineup.keptIds.length + '/' + selectedTotal + '</b> 已有棋子</span>' +
        '<span>已锁 C 位 <b>' + lineup.lockedKept.length + '/' + lockedTotal + '</b></span>' +
        '<span class="sm-card-removed"><b>优化移出：</b>' + E(lineup.removedIds.length ? lineup.removedIds.map((id) => HERO_BY_ID.get(id)?.name_cn || id).join('、') : '无') + '</span></div>'
      : '<div class="sm-card-strip mode-a"><span class="sm-strip-tag">完全保留模式</span>' +
        '<span>保留 <b>' + lineup.keptIds.length + '/' + selectedTotal + '</b> 已有棋子</span>' +
        '<span>已锁 C 位 <b>' + lineup.lockedKept.length + '/' + lockedTotal + '</b></span></div>';
    const metrics = '<div class="sm-lineup-title"><span class="sm-lineup-no">方案 ' + (idx + 1) + '</span>' +
      '<span class="sm-metric-chip ' + (lineup.activeTraits.length >= TARGET ? 'good' : 'warn') + '">已激活羁绊 <b>' + lineup.activeTraits.length + '/' + TARGET + '</b></span>' +
      '<span class="sm-metric-chip">人口 <b>' + lineup.pop + '/' + LEVEL + '</b></span>' +
      '<span class="sm-metric-chip cyan">C 位保留 <b>' + lineup.lockedKept.length + '/' + lockedTotal + '</b></span>' +
      '<span class="sm-metric-chip ' + (lineup.newUnlockCount ? 'warn' : '') + '">补入需解锁 <b>' + lineup.newUnlockCount + '</b></span>' +
      '<span class="sm-metric-chip">总费用 <b>' + lineup.totalCost + '</b> 金币</span></div>';
    const heroTiles = lineup.heroOrder.map((h) => lineupHeroHTML(h, lineup.metaById.get(h.chessId))).join('');
    const pills = lineup.activeTraits.map((tr) =>
      '<button type="button" class="sm-trait-pill" data-trait="' + E(tr.key) + '" aria-pressed="false" title="' + E('已激活：' + tr.name + '（' + tr.count + '/' + tr.threshold + '）· 点击高亮提供该羁绊的棋子') + '">' +
      traitIconHTML(tr.key, '', tr.name) + '<span>' + E(tr.name) + '</span><b>' + tr.count + '/' + tr.threshold + '</b></button>').join('');
    const copyOk = TFT.codeValid ? TFT.codeValid(lineup.code) : (lineup.code.length === 40);
    return '<article class="sm-lineup-card" data-hero-count="' + lineup.heroIds.length + '" data-code="' + E(lineup.code) + '">' +
      '<header class="sm-lineup-head">' + strip + metrics + '</header>' +
      '<div class="sm-lineup-heroes">' + heroTiles + '</div>' +
      '<div class="sm-lineup-traits" role="group" aria-label="已激活羁绊（点击高亮提供该羁绊的棋子）">' + pills + '</div>' +
      '<footer class="sm-lineup-foot">' +
        (copyOk
          ? '<button type="button" class="copy-code sm-copy" data-copy-code="' + E(lineup.code) + '" title="仅含英雄名单（不含装备/星级/站位），按站点 TFTSet19 规则生成">复制阵容码</button>'
          : '<button type="button" class="copy-code sm-copy" disabled>阵容码不可用</button>') +
        '<span class="copy-status sm-copy-status"></span>' +
        '<code class="sm-code" title="长按/选中可手动复制">' + E(lineup.code) + '</code>' +
        '<span class="sm-lineup-cost">总费用 <b>' + lineup.totalCost + '</b> 金币 · 新增需解锁 <b class="' + (lineup.newUnlockCount ? 'sm-warn' : '') + '">' + lineup.newUnlockCount + '</b></span>' +
      '</footer></article>';
  }

  function renderRec(result) {
    const host = el('sm-rec');
    const note = el('sm-rec-note');
    if (!host) return;
    if (!result) return;
    lastResult = result;
    if (note) note.textContent = '纯前端求解 ' + result.ms.toFixed(1) + ' ms';
    if (result.mode === 'impossible') {
      host.innerHTML = '<div class="sm-alert" role="alert">' +
        '<div class="sm-alert-title">' + E(result.message || ('当前锁定的 C 位组合在 ' + LEVEL + ' 级无法解锁史密奇')) + '</div>' +
        '<div class="sm-alert-body">原因：' + E(result.detail || '') + '</div></div>';
      return;
    }
    if (result.mode === 'none' || !result.lineups.length) {
      host.innerHTML = '<div class="sm-empty-rec">当前条件下没有找到满足 ' + LEVEL + ' 级人口 ≤ ' + LEVEL + ' 且激活 ≥ ' + TARGET + ' 个非专属羁绊的解锁阵容。<br>可以尝试减少已有棋子、取消部分 C 位锁定或开启「允许推荐解锁英雄」。</div>';
      return;
    }
    const lineups = result.lineups;
    const lockedKeptAll = lineups[0].lockedKept.length;
    const keptMax = Math.max.apply(null, lineups.map((l) => l.keptIds.length));
    const modeA = result.mode === 'A';
    const modeLabel = modeA ? '完全保留模式' : '最大保留模式';
    const removedSets = new Set(lineups.map((l) => l.removedIds.slice().sort((a, b) => a - b).join(',')));
    let removedLine = '';
    if (!modeA) {
      if (removedSets.size === 1) {
        const names = lineups[0].removedIds.map((id) => HERO_BY_ID.get(id)?.name_cn || id);
        removedLine = '<div class="sm-banner-removed"><b>优化移出：</b>' + E(names.length ? names.join('、') : '无') + '</div>';
      } else {
        removedLine = '<div class="sm-banner-removed"><b>优化移出：</b>不同方案保留的已有棋子不同，逐套移出名单见各方案卡片顶部。</div>';
      }
    }
    const banner = '<div class="sm-banner ' + (modeA ? 'mode-a' : 'mode-b') + '">' +
      '<div class="sm-banner-main"><span class="sm-mode-tag">' + modeLabel + '</span>' +
      '<span>保留 <b>' + keptMax + '/' + result.selectedTotal + '</b> 已有棋子</span>' +
      '<span>已锁 C 位 <b>' + lockedKeptAll + '/' + result.lockedTotal + '</b></span>' +
      '<span>推荐方案 <b>' + lineups.length + '</b> 套</span>' +
      '<span class="sm-solve-ms">纯前端求解 ' + result.ms.toFixed(1) + ' ms</span></div>' + removedLine + '</div>';
    host.innerHTML = banner + '<div class="sm-lineups">' +
      lineups.map((l, i) => lineupCardHTML(l, i, result.mode, result)).join('') + '</div>';
  }

  function renderAll() {
    renderSelected();
    renderPicker();
    const res = computeRecommendations();
    renderRec(res);
    if (window.__smeechPage) {
      window.__smeechPage.ready = true;
      window.__smeechPage.mode = res.mode;
      window.__smeechPage.lineups = res.lineups ? res.lineups.length : 0;
      window.__smeechPage.selected = state.selected.length;
      window.__smeechPage.locked = state.locked.size;
      window.__smeechPage.solve_ms = Number(res.ms.toFixed(2));
      window.__smeechPage.allow_unlock = state.allowUnlock;
    }
  }

  /* ================= 事件 ================= */
  function toggleHero(id) {
    const h = HERO_BY_ID.get(Number(id));
    if (!h) return;
    const idx = state.selected.indexOf(h.chessId);
    if (idx >= 0) {
      state.selected.splice(idx, 1);
      state.locked.delete(h.chessId);
      delete state.sonaChoice[h.chessId];
      renderAll();
      return;
    }
    if (h.unlockable && !state.allowUnlock) {
      showHint('该英雄需先完成解锁任务；已关闭「允许推荐解锁英雄」。');
      return;
    }
    state.selected.push(h.chessId);
    if (!h.conditional_traits.length) delete state.sonaChoice[h.chessId];
    renderAll();
  }
  function clearSelection() {
    state.selected = [];
    state.locked = new Set();
    state.sonaChoice = {};
    renderAll();
  }
  function applyExample(which) {
    const byName = (name) => HEROES.find((h) => h.name_cn === name)?.chessId;
    const set = (names, lockNames) => {
      const ids = names.map(byName).filter((x) => x != null);
      state.selected = ids.slice();
      state.locked = new Set(lockNames.map(byName).filter((x) => x != null && ids.indexOf(x) >= 0));
      state.sonaChoice = {};
      state.allowUnlock = true;
      const q = el('sm-q'); if (q) q.value = '';
      state.q = ''; state.cost = 'all'; state.trait = 'all';
      const sel = el('sm-trait-filter'); if (sel) sel.value = 'all';
      const allow = el('sm-allow-unlock'); if (allow) allow.checked = true;
    };
    if (which === 'A') set(['吉格斯', '妮蔻', '卢锡安', '古拉加斯', '贾克斯'], ['吉格斯', '贾克斯']);
    else set(['吉格斯', '蕾欧娜', '阿木木', '萨勒芬妮', '纳什男爵', '娑娜', '阿利斯塔'], ['吉格斯', '蕾欧娜']);
    renderAll();
  }
  function bindEvents() {
    const grid = el('sm-hero-grid');
    if (grid) grid.addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('.sm-hero-tile[data-hero]') : null;
      if (!b) return;
      toggleHero(b.getAttribute('data-hero'));
    });
    const selHost = el('sm-selected');
    if (selHost) {
      selHost.addEventListener('click', (e) => {
        const lockBtn = e.target.closest ? e.target.closest('[data-lock]') : null;
        if (lockBtn) {
          const id = Number(lockBtn.getAttribute('data-lock'));
          if (state.locked.has(id)) {
            state.locked.delete(id);
            renderAll();
            return;
          }
          if (state.locked.size >= MAX_LOCKS) {
            showHint('最多锁定 ' + MAX_LOCKS + ' 个 C 位');
            return;
          }
          if (state.selected.indexOf(id) >= 0) { state.locked.add(id); renderAll(); }
          return;
        }
        const rm = e.target.closest ? e.target.closest('[data-remove]') : null;
        if (rm) {
          const id = Number(rm.getAttribute('data-remove'));
          const idx = state.selected.indexOf(id);
          if (idx >= 0) state.selected.splice(idx, 1);
          state.locked.delete(id);
          delete state.sonaChoice[id];
          renderAll();
        }
      });
      selHost.addEventListener('change', (e) => {
        const s = e.target.closest ? e.target.closest('select[data-sona]') : null;
        if (!s) return;
        const id = Number(s.getAttribute('data-sona'));
        state.sonaChoice[id] = s.value;
        renderAll();
      });
    }
    const q = el('sm-q');
    if (q) q.addEventListener('input', () => { state.q = q.value; renderPicker(); });
    const costs = el('sm-costs');
    if (costs) costs.addEventListener('click', (e) => {
      const b = e.target.closest ? e.target.closest('.sm-cost-btn[data-cost]') : null;
      if (!b) return;
      state.cost = b.getAttribute('data-cost');
      renderPicker();
    });
    const tf = el('sm-trait-filter');
    if (tf) tf.addEventListener('change', () => { state.trait = tf.value; renderPicker(); });
    const allow = el('sm-allow-unlock');
    if (allow) allow.addEventListener('change', () => {
      state.allowUnlock = !!allow.checked;
      renderPicker();
      const res = computeRecommendations();
      renderRec(res);
      if (window.__smeechPage) {
        window.__smeechPage.mode = res.mode;
        window.__smeechPage.lineups = res.lineups ? res.lineups.length : 0;
        window.__smeechPage.solve_ms = Number(res.ms.toFixed(2));
        window.__smeechPage.allow_unlock = state.allowUnlock;
      }
    });
    const ea = el('sm-example-a'); if (ea) ea.addEventListener('click', () => applyExample('A'));
    const eb = el('sm-example-b'); if (eb) eb.addEventListener('click', () => applyExample('B'));
    const cl = el('sm-clear'); if (cl) cl.addEventListener('click', clearSelection);
    const recHost = el('sm-rec');
    if (recHost) recHost.addEventListener('click', (e) => {
      const pill = e.target.closest ? e.target.closest('.sm-trait-pill') : null;
      if (!pill) return;
      const card = pill.closest('.sm-lineup-card');
      if (!card) return;
      const trait = pill.getAttribute('data-trait');
      const wasOn = card.classList.contains('sm-trait-focus') && card.getAttribute('data-focus-trait') === trait;
      card.classList.remove('sm-trait-focus');
      card.removeAttribute('data-focus-trait');
      card.querySelectorAll('.sm-trait-pill.on').forEach((p) => { p.classList.remove('on'); p.setAttribute('aria-pressed', 'false'); });
      card.querySelectorAll('.sm-lhero.sm-provider').forEach((t) => t.classList.remove('sm-provider'));
      if (wasOn) return;
      card.classList.add('sm-trait-focus');
      card.setAttribute('data-focus-trait', trait);
      pill.classList.add('on');
      pill.setAttribute('aria-pressed', 'true');
      card.querySelectorAll('.sm-lhero').forEach((tile) => {
        const keys = String(tile.getAttribute('data-traits') || '').split(',');
        if (keys.indexOf(trait) >= 0) tile.classList.add('sm-provider');
      });
    });
  }

  window.__smeechPage = { ready: false, page: 'smeech', mode: 'none', lineups: 0, selected: 0, locked: 0, solve_ms: 0, allow_unlock: true };
  TFT.boot(['manifest', 'mechanics', 'smeech-data', 'catalog'], init);
})();
